import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { BrowserContext, Page, Route } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, hydrated, readerReady, test, waitsForHydration } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { ANSWER_MS, RETRY_MS } from '../src/lib/cache/pending-highlights';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { withAppBridge } from './app-bridge-stub';
import { ENTRIES } from '../src/lib/cache/buckets/entries';
import { ownId } from './helpers/own-id';

/**
 * A page kept offline waits on the device and is sent at the next connection
 * (doc/HIGHLIGHTS.md and doc/OFFLINE.md): the band says so and DON'T SEND
 * undoes it, two presses are one, closing the app loses nothing, and the
 * layout sends it from any screen with no further press; a page the
 * workstation refuses on arrival is told at the next reader. Writes highlights,
 * so it seeds a database of its own on a port the OS gives it (the
 * highlights-manga-flow arrangement); a `*-flow.e2e.ts`, so it runs once, in
 * tablet-portrait.
 */
test.describe.configure({ mode: 'serial', timeout: 90_000 });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const scratch = join(
	process.env.TMPDIR ?? join(process.cwd(), 'temp'),
	`tsundoku-e2e-highlights-queue-${process.pid}`
);
const dbPath = join(scratch, 'library.sqlite');
let server: ChildProcess | null = null;

test.use({ baseURL: base, serviceWorkers: 'block' });

test.beforeAll(async () => {
	test.setTimeout(120_000);
	rmSync(scratch, { recursive: true, force: true });
	mkdirSync(scratch, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	await startPreview(
		() =>
			(server = spawnPreview(PORT, {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off',
				LIBRARY_ROOT: join(scratch, 'library'),
				TRASH_DIR: join(scratch, 'trash'),
				TSUNDOKU_HOME: join(scratch, 'home')
			})),
		base,
		'the highlights queue preview'
	);
});

test.afterAll(async () => {
	await stopPreview(server);
	server = null;
	rmSync(scratch, { recursive: true, force: true });
});

function sql<T>(q: string, ...args: unknown[]): T[] {
	const db = new Database(dbPath, { readonly: true });
	try {
		return db.prepare(q).all(...args) as T[];
	} finally {
		db.close();
	}
}
const firstEntry = (title: string) =>
	sql<{ id: number }>(
		`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?
		ORDER BY e.position LIMIT 1`,
		title
	)[0].id;
const keptPages = (entry: number) =>
	sql<{ page: number }>(
		`SELECT page FROM highlights WHERE entry_id = ? AND deleted_at IS NULL ORDER BY page`,
		entry
	).map((r) => r.page);

/** The workstation's own state changes under the reader: what a HIDE elsewhere leaves. */
function hide(title: string, v: number) {
	const db = new Database(dbPath);
	try {
		db.prepare('UPDATE series SET hidden = ? WHERE title = ?').run(v, title);
	} finally {
		db.close();
	}
}

const PAGES = '**/api/highlights/pages';
/** The app's own command box, as privacy-flow reaches reveal. */
async function command(page: Page, text: string) {
	await page.goto('/search');
	await page.getByRole('searchbox').fill(text);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
}
const onLine = (page: Page) => page.evaluate(() => navigator.onLine);

const banner = (page: Page) => page.getByRole('banner', { name: 'Reader' });
async function controls(page: Page) {
	const vp = page.viewportSize()!;
	await page.mouse.move(vp.width / 2, vp.height / 2);
	await expect(async () => {
		if (!(await banner(page).count())) await page.keyboard.press('Escape');
		await expect(banner(page)).toBeVisible({ timeout: 1_000 });
	}).toPass();
}
/** [p] is the URL's: 1-based, where a kept row's `page` counts from 0. */
async function readAt(page: Page, entry: number, p: number) {
	await page.goto(`/read/${entry}?p=${p}`);
	await readerReady(page);
	await page.waitForLoadState('networkidle');
	await controls(page);
}
const cell = (page: Page) => page.locator('footer[aria-label="Reader controls"] .cell.hl');
const band = (page: Page) => page.locator('.hl-band');

/**
 * The device's own queue, read from IndexedDB as the app wrote it, at whatever
 * version the app left it: reading it never upgrades it, so the older-build
 * case below sees the app's own version.
 */
const queued = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ key: string; refused: string | null }[]>((ok, no) => {
				const r = indexedDB.open('tsundoku.highlights-queue');
				r.onupgradeneeded = () =>
					r.result.objectStoreNames.contains('items') ||
					r.result.createObjectStore('items', { keyPath: 'key' });
				r.onerror = () => no(r.error);
				r.onsuccess = () => {
					const q = r.result.transaction('items').objectStore('items').getAll();
					q.onsuccess = () => {
						r.result.close();
						ok(q.result);
					};
				};
			})
	);

/**
 * The version the outbox's database is at, or null before anything made it.
 * Read from the list of databases, which opens none: an open at a version
 * would upgrade the database itself and hide an app that never did.
 */
const version = (page: Page) =>
	page.evaluate(
		async () =>
			(await indexedDB.databases()).find((d) => d.name === 'tsundoku.highlights-queue')?.version ??
			null
	);

function countAsks(page: Page) {
	const asks: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && r.url().endsWith('/api/highlights/pages'))
			asks.push(r.postData() ?? '');
	});
	return asks;
}

async function keepOffline(page: Page, context: BrowserContext) {
	await context.setOffline(true);
	await expect(cell(page)).toHaveText('○ HIGHLIGHT');
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	await expect(cell(page)).toHaveText('KEEPING…');
}

test('a page kept offline waits, and two presses are one; it is sent at the next connection with no press', async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 6);
	const asks = countAsks(page);
	await keepOffline(page, context);
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	// Waiting: on the device, and the workstation has been asked nothing.
	expect(await queued(page)).toHaveLength(1);
	expect(asks).toEqual([]);
	expect(keptPages(entry)).toEqual([]);

	await context.setOffline(false);
	await expect.poll(() => keptPages(entry), { timeout: 15_000 }).toEqual([5]);
	expect(asks).toHaveLength(1);
	await expect(cell(page)).toHaveText('✓ HIGHLIGHTED', { timeout: 10_000 });
	await expect.poll(() => queued(page)).toEqual([]);
});

test("DON'T SEND before it is sent: nothing is asked and nothing is kept", async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 8);
	const asks = countAsks(page);
	await keepOffline(page, context);
	await band(page).getByRole('button', { name: "DON'T SEND" }).click();
	await expect.poll(() => queued(page)).toEqual([]);
	await expect(cell(page)).toHaveText('○ HIGHLIGHT');
	await context.setOffline(false);
	// The other half: this same reader, connected, is one that would have sent it.
	await expect(cell(page)).toHaveText('HIGHLIGHT');
	expect(asks).toEqual([]);
	expect(keptPages(entry)).not.toContain(7);
});

// ---- An older build's scripts and the outbox's store ---------------------------------------------
//
// A build from before the outbox opened this database at version 1 and read
// every item as a highlight. The outbox opens it at version 2, so that open
// fails, and the upgrade keeps the highlights an older build left waiting.

/** A comic's first entry, by place in the seed (no title): pages past the other cases'. */
const aComicEntry = () =>
	sql<{ id: number }>(
		`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind = 'manga'
		ORDER BY s.id, e.position LIMIT 1`
	)[0].id;

test('an older build cannot open the outbox once this one has, and what waits is still sent', async ({
	page,
	context
}) => {
	const entry = aComicEntry();
	await readAt(page, entry, 3);
	await keepOffline(page, context);
	await expect.poll(async () => (await queued(page)).length).toBe(1);
	// The exact open of every build before the outbox.
	const old = await page.evaluate(
		() =>
			new Promise<string | undefined>((ok) => {
				const r = indexedDB.open('tsundoku.highlights-queue', 1);
				r.onsuccess = () => {
					r.result.close();
					ok('opened');
				};
				r.onerror = () => ok(r.error?.name);
			})
	);
	expect(old).toBe('VersionError');
	await context.setOffline(false);
	await expect.poll(() => keptPages(entry), { timeout: 15_000 }).toContain(2);
	await expect.poll(() => queued(page)).toEqual([]);
});

test('highlights an older build left waiting survive the upgrade, and are sent', async ({
	page,
	context
}) => {
	const entry = aComicEntry();
	// Written by version 1 before any script of this build runs, as an older
	// build left it on the device.
	await page.addInitScript((e) => {
		const r = indexedDB.open('tsundoku.highlights-queue', 1);
		// Once this build has upgraded it, the older open fails: nothing more to seed.
		r.onerror = () => undefined;
		r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'key' });
		r.onsuccess = () => {
			const t = r.result.transaction('items', 'readwrite');
			t.objectStore('items').put({
				key: `${e}:6:`,
				url: '/api/highlights/pages',
				body: { entry: e, page: 6, pageEnd: null, rtl: false },
				entry: e,
				label: 'P. 7',
				at: 1,
				tries: 0,
				refused: null
			});
			t.oncomplete = () => r.result.close();
		};
	}, entry);
	// Held unanswered at first, so it can be seen waiting in the upgraded store.
	await page.route(PAGES, (route) => route.abort());
	await page.goto('/settings');
	await expect.poll(async () => (await queued(page)).map((i) => i.key)).toEqual([`${entry}:6:`]);
	// The listing above reads the store at whatever version it finds, so it
	// passes at version 1 too, before or without this build's open. Only once
	// this build has opened it at 2 does the store still holding the key show
	// that the upgrade kept it.
	await expect.poll(() => version(page)).toBe(2);
	expect((await queued(page)).map((i) => i.key)).toEqual([`${entry}:6:`]);
	expect(keptPages(entry)).not.toContain(6);
	await page.unroute(PAGES);
	await context.setOffline(true);
	await context.setOffline(false);
	await expect.poll(() => keptPages(entry), { timeout: 15_000 }).toContain(6);
	await expect.poll(() => queued(page)).toEqual([]);
});

test('the app closed while it waits: the next open of any screen sends it', async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 10);
	await keepOffline(page, context);
	await page.close();
	await context.setOffline(false);
	const again = await context.newPage();
	expect(keptPages(entry)).not.toContain(9);
	await again.goto('/');
	await expect.poll(() => keptPages(entry), { timeout: 15_000 }).toContain(9);
	await again.goto('/highlights');
	await expect(again.locator('body')).toContainText('Chainsaw Man');
});

test('refused on arrival: the next reader says so, and DISMISS forgets it', async ({
	page,
	context
}) => {
	const entry = firstEntry('Dungeon Meshi');
	await readAt(page, entry, 3);
	await keepOffline(page, context);
	// The workstation's own refusal: hidden since, so it no longer finds the entry.
	hide('Dungeon Meshi', 1);
	try {
		await page.goto('about:blank');
		await context.setOffline(false);
		await page.goto('/');
		await expect
			.poll(async () => (await queued(page)).map((q) => q.refused), { timeout: 15_000 })
			.toEqual(['gone']);
		expect(keptPages(entry)).toEqual([]);
		expect(JSON.stringify(await queued(page))).not.toMatch(/dungeon meshi/i);
	} finally {
		hide('Dungeon Meshi', 0);
	}
	await readAt(page, firstEntry('Chainsaw Man'), 2);
	await expect(band(page)).toContainText('NOT KEPT');
	await expect(band(page)).toContainText('GONE');
	// A 404 is hidden as well as gone, and this reader is another series'.
	await expect(band(page)).not.toContainText(/dungeon meshi/i);
	await band(page).getByRole('button', { name: 'DISMISS' }).click();
	await expect.poll(() => queued(page)).toEqual([]);
	await page.reload();
	await readerReady(page);
	await expect(band(page)).toHaveCount(0);
});

test('incognito keeps nothing, online or off', async ({ page, context }) => {
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	const entry = firstEntry('Yofukashi no Uta');
	await readAt(page, entry, 5);
	await expect(cell(page)).toHaveText('INCOGNITO');
	await context.setOffline(true);
	await page.keyboard.press('h');
	await page.waitForTimeout(300);
	expect(await queued(page)).toEqual([]);
	await context.setOffline(false);
	expect(keptPages(entry)).toEqual([]);
});

test('a hidden series or reveal keeps nothing on the device, where a public page does', async ({
	page,
	context
}) => {
	// The other half first: the same press, public and with reveal off, writes a row.
	await readAt(page, firstEntry('Chainsaw Man'), 14);
	await keepOffline(page, context);
	expect(await queued(page)).toHaveLength(1);
	await band(page).getByRole('button', { name: "DON'T SEND" }).click();
	await expect.poll(() => queued(page)).toEqual([]);
	await context.setOffline(false);

	hide('Dungeon Meshi', 1);
	try {
		await command(page, '/reveal');
		await readAt(page, firstEntry('Dungeon Meshi'), 5);
		await context.setOffline(true);
		await expect(cell(page)).toHaveText('○ HIGHLIGHT');
		await cell(page).click();
		await expect(band(page)).toContainText('HIGHLIGHT NEEDS THE WORKSTATION');
		expect(await queued(page)).toEqual([]);
		await context.setOffline(false);

		// The other way to the queue: online, and the POST comes back with nothing.
		await expect(cell(page)).toHaveText('HIGHLIGHT');
		await page.route(PAGES, (r) => r.abort('connectionrefused'));
		await cell(page).click();
		await expect(band(page)).toContainText('THE WORKSTATION DID NOT ANSWER');
		expect(await queued(page)).toEqual([]);
		await page.unroute(PAGES);

		// Reveal on and a public series: what the device keeps is reveal's rule too.
		await readAt(page, firstEntry('Chainsaw Man'), 16);
		await context.setOffline(true);
		await expect(cell(page)).toHaveText('○ HIGHLIGHT');
		await cell(page).click();
		await expect(band(page)).toContainText('HIGHLIGHT NEEDS THE WORKSTATION');
		expect(await queued(page)).toEqual([]);
	} finally {
		await context.setOffline(false);
		hide('Dungeon Meshi', 0);
	}
});

/** The page menu, held open on the page in the middle of the screen. */
async function pageMenu(page: Page) {
	await expect(async () => {
		if (await banner(page).count()) await page.keyboard.press('Escape');
		await expect(banner(page)).toHaveCount(0, { timeout: 1_000 });
	}).toPass();
	const vp = page.viewportSize()!;
	await page.mouse.move(vp.width / 2, vp.height / 3);
	await page.mouse.down();
	const menu = page.getByRole('dialog', { name: /^Page \d+$/ });
	await expect(menu).toBeVisible();
	await page.mouse.up();
	return menu;
}

test('offline, the page menu’s HIGHLIGHT THIS PAGE waits on the device as the cell does', async ({
	page,
	context
}) => {
	await readAt(page, firstEntry('Chainsaw Man'), 22);
	await context.setOffline(true);
	try {
		// The page's own word, not the cell's: the controls come and go on their own.
		await expect.poll(() => onLine(page)).toBe(false);
		const menu = await pageMenu(page);
		// Only the covers need the workstation: the highlight can wait for it.
		await expect(menu.locator('.off')).toContainText('COVERS NEED THE WORKSTATION');
		await expect(menu.locator('.off')).not.toContainText('HIGHLIGHTS');
		const row = menu.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ });
		await expect(row).toBeEnabled();
		await row.click();
		await expect(band(page)).toContainText('WAITING TO BE SENT');
		expect(await queued(page)).toHaveLength(1);
		// It leaves nothing waiting behind for the next case's connection.
		await band(page).getByRole('button', { name: "DON'T SEND" }).click();
		await expect.poll(() => queued(page)).toEqual([]);
	} finally {
		await context.setOffline(false);
	}
});

test('offline under reveal, the page menu’s HIGHLIGHT THIS PAGE is off, and says why', async ({
	page,
	context
}) => {
	await command(page, '/reveal');
	await readAt(page, firstEntry('Chainsaw Man'), 22);
	await context.setOffline(true);
	try {
		// The page's own word, not the cell's: the controls come and go on their own.
		await expect.poll(() => onLine(page)).toBe(false);
		const menu = await pageMenu(page);
		await expect(menu.locator('.off')).toContainText('HIGHLIGHTS AND COVERS NEED THE WORKSTATION');
		await expect(menu.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ })).toBeDisabled();
		expect(await queued(page)).toEqual([]);
	} finally {
		await context.setOffline(false);
	}
});

test('several refused: the band counts them and names no series', async ({ page }) => {
	const entry = firstEntry('Yofukashi no Uta');
	let answer = 0;
	await page.route(PAGES, (r) =>
		answer ? r.fulfill({ status: answer, json: { error: 'not found' } }) : r.abort('failed')
	);
	await readAt(page, entry, 3);
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	await readAt(page, entry, 7);
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	answer = 404;
	await page.goto('/');
	await expect
		.poll(async () => (await queued(page)).map((q) => q.refused), { timeout: 40_000 })
		.toEqual(['gone', 'gone']);
	await readAt(page, firstEntry('Chainsaw Man'), 4);
	await expect(band(page)).toContainText('2 PAGES NOT KEPT');
	await expect(band(page)).not.toContainText(/yofukashi/i);
});

test('the workstation does not answer and the device says online: it waits, and goes by itself', async ({
	page
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 12);
	expect(await onLine(page)).toBe(true);
	await page.route(PAGES, (r) => r.abort('connectionrefused'));
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	await expect.poll(() => queued(page)).toHaveLength(1);
	expect(keptPages(entry)).not.toContain(11);

	// A press with the retry running is the one item, as it was.
	const [before] = await queued(page);
	await expect(cell(page)).toHaveText('KEEPING…');
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	expect(await queued(page)).toEqual([before]);

	await page.unroute(PAGES);
	expect(await onLine(page)).toBe(true);
	await expect.poll(() => keptPages(entry), { timeout: 40_000 }).toContain(11);
	await expect(cell(page)).toHaveText('✓ HIGHLIGHTED', { timeout: 10_000 });
	await expect.poll(() => queued(page)).toEqual([]);
});

test('a workstation that takes the POST and never answers: the press waits on the device, and the row arrives once', async ({
	page
}) => {
	// ANSWER_MS for the press, then up to a retry and another ANSWER_MS for the queue.
	test.setTimeout(150_000);
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 23);
	// Earlier cases keep other pages of this chapter: page 23 is this one's alone.
	const before = keptPages(entry);
	expect(before).not.toContain(22);
	const after = [...before, 22].sort((a, b) => a - b);
	// A stopped peer: the request is taken and nothing ever comes back.
	await page.route(PAGES, () => {});
	try {
		await cell(page).click();
		await expect(cell(page)).toHaveText('KEEPING…');
		await expect(band(page)).toContainText('WAITING TO BE SENT', {
			timeout: ANSWER_MS + 10_000
		});
		expect(await queued(page)).toHaveLength(1);
		expect(keptPages(entry)).toEqual(before);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	}
	// Answering again: a send still out gives up in its turn, and the next goes.
	await expect
		.poll(() => keptPages(entry), { timeout: 2 * ANSWER_MS + RETRY_MS + 10_000 })
		.toEqual(after);
	await expect.poll(() => queued(page), { timeout: 10_000 }).toEqual([]);
	expect(keptPages(entry)).toEqual(after);
});

test('a press sent by another tab: this tab draws it kept without a reload', async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	const before = keptPages(entry);
	expect(before).not.toContain(20);
	// The tab that will send it, on the same page of the same chapter.
	const sender = await context.newPage();
	try {
		await readAt(sender, entry, 21);
		await readAt(page, entry, 21);
		await keepOffline(page, context);
		// This tab can't reach the workstation: only the other one can send it.
		await page.route(PAGES, (r) => r.abort('connectionrefused'));
		await context.setOffline(false);
		await expect
			.poll(() => keptPages(entry), { timeout: RETRY_MS + 15_000 })
			.toEqual([...before, 20].sort((a, b) => a - b));
		// Read with the controls up: a hidden cell would say nothing either way.
		// The other tab's pass hands on the page's answer, the kept row, so this
		// tab draws it kept, as if it had sent it itself.
		await expect(async () => {
			await controls(page);
			await expect(cell(page)).toHaveText('✓ HIGHLIGHTED', { timeout: 1_000 });
		}).toPass({ timeout: 10_000 });
		expect(await queued(page)).toEqual([]);
		// Kept once: the tab that pressed it sent nothing of its own.
		expect(
			sql(
				`SELECT id FROM highlights WHERE entry_id = ? AND page = 20 AND deleted_at IS NULL`,
				entry
			)
		).toHaveLength(1);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await context.setOffline(false);
		await sender.close();
	}
});

/** The series' entry at [n] by position, 0 the first: chapters no other case presses. */
const entryAt = (title: string, n: number) =>
	sql<{ id: number }>(
		`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?
		ORDER BY e.position LIMIT 1 OFFSET ?`,
		title,
		n
	)[0].id;
const rowsOf = (entry: number) =>
	sql<{ id: number }>(
		`SELECT id FROM highlights WHERE entry_id = ? AND deleted_at IS NULL`,
		entry
	).map((r) => r.id);
/** What a case kept goes through the app's own DELETE, so the next run starts clean. */
async function forget(page: Page, entries: number[]) {
	for (const entry of entries)
		for (const id of rowsOf(entry))
			expect((await page.request.delete(`/api/highlights/${id}`)).ok()).toBe(true);
}
/** The tab stays the one document it was: a mark on `window` outlives no reload. */
const markDocument = (page: Page) =>
	page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));
const sameDocument = (page: Page) =>
	page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed === true);
/** The paged reader's own way on, by key: a turn at a time, and past the end page. */
async function turnTo(page: Page, entry: number, p: number) {
	const there = new RegExp(`/read/${entry}\\?p=${p}$`);
	await expect(async () => {
		if (!there.test(page.url())) await page.keyboard.press('PageDown');
		await expect(page).toHaveURL(there, { timeout: 1_000 });
	}).toPass({ timeout: 20_000 });
	await readerReady(page);
}
/** The cell of the page on screen, read with the controls up. */
async function cellSays(page: Page, text: string) {
	await expect(async () => {
		await controls(page);
		await expect(cell(page)).toHaveText(text, { timeout: 1_000 });
	}).toPass({ timeout: 10_000 });
}

// A page another tab's pass sends is heard by every tab, reading any chapter.
// A tab reading another chapter must not take that one row for the whole of
// the chapter it names: it reads that chapter's list from its own load.
for (const sends of ['the pressing tab', 'the reading tab'] as const) {
	test(`a page sent while this tab reads another chapter, by ${sends}: that chapter, reached without a reload, keeps its earlier highlights`, async ({
		page,
		context
	}) => {
		// Two chapters of a series by position, its first left to the other cases.
		const [from, to] =
			sends === 'the pressing tab'
				? [entryAt('Chainsaw Man', 1), entryAt('Chainsaw Man', 2)]
				: [entryAt('Chainsaw Man', 3), entryAt('Chainsaw Man', 4)];
		expect(keptPages(from)).toEqual([]);
		expect(keptPages(to)).toEqual([]);
		const presser = await context.newPage();
		try {
			// An earlier highlight of [to], kept online through the app.
			await readAt(presser, to, 2);
			await expect(cell(presser)).toHaveText('HIGHLIGHT');
			await cell(presser).click();
			await expect(cell(presser)).toHaveText('✓ HIGHLIGHTED');
			expect(keptPages(to)).toEqual([1]);

			// This tab reads the chapter before, at its last page.
			await readAt(page, from, 24);
			await markDocument(page);
			// The press waits on the device, in a tab of its own on [to]'s page 3.
			await readAt(presser, to, 3);
			await keepOffline(presser, context);
			// One tab can't reach the workstation, so the other one sends it.
			const quiet = sends === 'the pressing tab' ? page : presser;
			await quiet.route(PAGES, (r) => r.abort('connectionrefused'));
			await context.setOffline(false);
			await expect.poll(() => keptPages(to), { timeout: RETRY_MS + 15_000 }).toEqual([1, 2]);
			await expect.poll(() => queued(page), { timeout: 10_000 }).toEqual([]);

			// On into [to] the reader's own way, past the end page: no reload.
			await turnTo(page, to, 1);
			expect(await sameDocument(page)).toBe(true);
			await turnTo(page, to, 2);
			await cellSays(page, '✓ HIGHLIGHTED');
			await turnTo(page, to, 3);
			await cellSays(page, '✓ HIGHLIGHTED');
			expect(await sameDocument(page)).toBe(true);
		} finally {
			await page.unrouteAll({ behavior: 'ignoreErrors' });
			await presser.unrouteAll({ behavior: 'ignoreErrors' });
			await context.setOffline(false);
			await presser.close();
			await forget(page, [from, to]);
		}
	});
}

test('a press answered after the reader has moved to the next chapter: its chapter keeps its earlier highlights', async ({
	page,
	context
}) => {
	const [at, next] = [entryAt('Chainsaw Man', 5), entryAt('Chainsaw Man', 6)];
	expect(keptPages(at)).toEqual([]);
	// The page's answer, seen in the page as its body is read (`send` reads it as
	// text): `keep()` draws from it right after, so once this says so and the
	// workstation has the row, the answer has been handled.
	await page.addInitScript(() => {
		const text = Response.prototype.text;
		Response.prototype.text = function (this: Response) {
			const p = text.call(this);
			if (this.url.endsWith('/api/highlights/pages'))
				void p.then(() => ((window as unknown as { answered: number }).answered = 1));
			return p;
		};
	});
	const other = await context.newPage();
	let release = () => {};
	try {
		// An earlier highlight of [at], kept from another tab: this tab draws it
		// from its load, never from a press of its own.
		await readAt(other, at, 24);
		await cell(other).click();
		await expect(cell(other)).toHaveText('✓ HIGHLIGHTED');
		expect(keptPages(at)).toEqual([23]);

		const held = new Promise<void>((ok) => (release = ok));
		await page.route(PAGES, async (r) => {
			await held;
			await r.continue();
		});
		await readAt(page, at, 23);
		await markDocument(page);
		await cell(page).click();
		await expect(cell(page)).toHaveText('KEEPING…');
		// On to the next chapter while the answer is out.
		await turnTo(page, next, 1);
		release();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { answered?: number }).answered))
			.toBe(1);
		expect(keptPages(at)).toEqual([22, 23]);
		// And back, the reader's own way: a turn back from the first page.
		await expect(async () => {
			if (!/\?p=last$|\?p=24$/.test(page.url())) await page.keyboard.press('PageUp');
			await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=(last|24)$`), { timeout: 1_000 });
		}).toPass({ timeout: 20_000 });
		await readerReady(page);
		expect(await sameDocument(page)).toBe(true);
		await cellSays(page, '✓ HIGHLIGHTED');
		await page.keyboard.press('PageUp');
		await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=23$`));
		await cellSays(page, '✓ HIGHLIGHTED');
		expect(await sameDocument(page)).toBe(true);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await other.close();
		await forget(page, [at, next]);
	}
});

/** Back into [entry] the reader's own way, a turn at a time from the next chapter's first page. */
async function backInto(page: Page, entry: number) {
	await expect(async () => {
		if (!/\?p=last$|\?p=24$/.test(page.url())) await page.keyboard.press('PageUp');
		await expect(page).toHaveURL(new RegExp(`/read/${entry}\\?p=(last|24)$`), { timeout: 1_000 });
	}).toPass({ timeout: 20_000 });
	await readerReady(page);
}

// One reader serves every chapter it turns to. A chapter whose list it wrote
// (a press there) and came back to without a reload takes the list its load
// brings from the workstation, which has what another tab or device kept
// meanwhile; a load the device answers from its own kept copy may be older
// than what this reader wrote, and leaves that standing.
/** As a link inside the app goes: the router takes the click, and the reader stays mounted. */
async function follow(page: Page, href: string) {
	await page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		a.textContent = 'a link';
		document.body.append(a);
		a.click();
		a.remove();
	}, href);
}

for (const way of ['a turn back', 'a link inside the app', 'a step back'] as const) {
	test(`a chapter this reader kept a page of, come back to by ${way} without a reload, draws a page another tab kept meanwhile`, async ({
		page,
		context
	}) => {
		const [at, next] = [entryAt('Chainsaw Man', 7), entryAt('Chainsaw Man', 8)];
		expect(keptPages(at)).toEqual([]);
		const other = await context.newPage();
		try {
			await readAt(page, at, 23);
			await markDocument(page);
			await cell(page).click();
			await expect(cell(page)).toHaveText('✓ HIGHLIGHTED');
			if (way === 'a turn back') await turnTo(page, next, 1);
			else {
				// A push, so that a step back returns to [at]'s p. 23.
				await follow(page, `/read/${next}?p=1`);
				await expect(page).toHaveURL(new RegExp(`/read/${next}\\?p=1$`));
				await readerReady(page);
			}
			// p. 24 kept in another tab while this one reads the next chapter.
			await readAt(other, at, 24);
			await cell(other).click();
			await expect(cell(other)).toHaveText('✓ HIGHLIGHTED');
			expect(keptPages(at)).toEqual([22, 23]);

			if (way === 'a turn back') await backInto(page, at);
			else if (way === 'a link inside the app') {
				await follow(page, `/read/${at}?p=24`);
				await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=24$`));
				await readerReady(page);
			} else {
				await page.evaluate(() => history.back());
				await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=23$`));
				await readerReady(page);
				await cellSays(page, '✓ HIGHLIGHTED');
				await page.keyboard.press('PageDown');
				await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=24$`));
			}
			expect(await sameDocument(page)).toBe(true);
			await cellSays(page, '✓ HIGHLIGHTED');
			if (way !== 'a step back') {
				await page.keyboard.press('PageUp');
				await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=23$`));
				await cellSays(page, '✓ HIGHLIGHTED');
			}
			expect(await sameDocument(page)).toBe(true);
		} finally {
			await other.close();
			await forget(page, [at, next]);
		}
	});
}

test('a chapter this reader kept a page of, come back to from the device’s kept copy, still draws that page kept', async ({
	page
}) => {
	const [at, next] = [entryAt('Chainsaw Man', 7), entryAt('Chainsaw Man', 8)];
	expect(keptPages(at)).toEqual([]);
	// The copy the device keeps of this chapter's data, made before p. 23 is
	// kept: this file blocks service workers, so the return's data request is
	// answered from it by a route, as the worker answers it from Cache Storage
	// when the workstation is out. Asked as the turn back asks it (`?p=last`),
	// so the return lands where an online one does.
	const copy = await page.request.get(`/read/${at}/__data.json?p=last`);
	expect(copy.ok()).toBe(true);
	const kept = await copy.body();
	try {
		await readAt(page, at, 23);
		await markDocument(page);
		await cell(page).click();
		await expect(cell(page)).toHaveText('✓ HIGHLIGHTED');
		await turnTo(page, next, 1);

		await page.route(`**/read/${at}/__data.json*`, (r) =>
			r.fulfill({ status: 200, contentType: 'application/json', body: kept })
		);
		// The device says the workstation is out (`offline.serverOut`); the
		// network stays up, so the page's picture still draws.
		await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		await backInto(page, at);
		expect(await sameDocument(page)).toBe(true);
		await page.keyboard.press('PageUp');
		await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=23$`));
		await cellSays(page, '✓ HIGHLIGHTED');
		expect(await sameDocument(page)).toBe(true);
	} finally {
		await page.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {});
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await forget(page, [at, next]);
	}
});

// A load asked before a press is answered can land after it, for the chapter
// it pressed: that list lacks the row, and the press is made again on top.
test('a press answered while the reader turns back into its chapter: the list that chapter’s load read before the row was made does not undraw it', async ({
	page
}) => {
	const [before, at] = [entryAt('Chainsaw Man', 12), entryAt('Chainsaw Man', 13)];
	expect(keptPages(at)).toEqual([]);
	// The page's answer, seen in the page as its body is read (`send` reads it
	// as text): `keep()` draws from it right after.
	await page.addInitScript(() => {
		const text = Response.prototype.text;
		Response.prototype.text = function (this: Response) {
			const p = text.call(this);
			if (this.url.endsWith('/api/highlights/pages'))
				void p.then(() => ((window as unknown as { answered: number }).answered = 1));
			return p;
		};
	});
	let answer = () => {};
	const answerHeld = new Promise<void>((ok) => (answer = ok));
	let deliver = () => {};
	const loadHeld = new Promise<void>((ok) => (deliver = ok));
	let read = 0;
	try {
		await page.route(PAGES, async (r) => {
			await answerHeld;
			await r.continue();
		});
		await readAt(page, at, 1);
		await markDocument(page);
		await cell(page).click();
		await expect(cell(page)).toHaveText('KEEPING…');
		// Back to the chapter before while the answer is out.
		await expect(async () => {
			if (!page.url().includes(`/read/${before}?`)) await page.keyboard.press('PageUp');
			await expect(page).toHaveURL(new RegExp(`/read/${before}\\?p=(last|24)$`), {
				timeout: 1_000
			});
		}).toPass({ timeout: 20_000 });
		await readerReady(page);
		// The way back into [at]: its load is read from the workstation before
		// the row is made, and reaches the page only after the answer has.
		await page.route(
			(u) =>
				u.pathname === `/read/${at}/__data.json` && u.searchParams.has('x-sveltekit-invalidated'),
			async (r) => {
				const response = await r.fetch();
				read++;
				await loadHeld;
				await r.fulfill({ response }).catch(() => {});
			}
		);
		await expect(async () => {
			if (!read) await page.keyboard.press('PageDown');
			expect(read).toBeGreaterThan(0);
		}).toPass({ timeout: 20_000 });
		answer();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { answered?: number }).answered))
			.toBe(1);
		expect(keptPages(at)).toEqual([0]);
		deliver();
		await expect(page).toHaveURL(new RegExp(`/read/${at}\\?p=1$`));
		await readerReady(page);
		expect(await sameDocument(page)).toBe(true);
		await cellSays(page, '✓ HIGHLIGHTED');
	} finally {
		answer();
		deliver();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await forget(page, [before, at]);
	}
});

const stripMenu = (page: Page) => page.getByRole('dialog', { name: /^Page \d+$/ });
/**
 * Hold the left button without moving until the menu shows, then let go (as
 * cover-menu-flow's `hold`): the release waits on the page's own state, never
 * on the runner's clock.
 */
async function hold(page: Page, x: number, y: number) {
	await page.mouse.move(x, y);
	await page.mouse.down();
	await expect(stripMenu(page)).toBeVisible();
	await page.mouse.up();
}
const entryLabel = (entry: number) =>
	sql<{ label: string }>(`SELECT label FROM entries WHERE id = ?`, entry)[0].label;
/** The strip at [first]'s last page, with the first page of [next], the chapter below, on it. */
async function stripInto(page: Page, first: number, next: number) {
	await page.goto(`/read/${first}?p=last`);
	await readerReady(page);
	await expect(page.locator('.reader')).toHaveClass(/vertical/);
	const slot = page.locator(`[data-role="page"][data-entry="${next}"][data-index="0"]`);
	await expect(slot).toHaveCount(1, { timeout: 15_000 });
	await page.waitForLoadState('networkidle');
	return slot;
}
/**
 * The page menu on [slot], a page of the chapter below, held in its part below
 * the middle of the screen. Scrolled by hand so that the page starts below the
 * middle: a page of another chapter that crosses the middle moves the reader
 * into that chapter (doc/READER.md, "Across a band"), and the menu would then
 * be the chapter shown's.
 */
async function holdBelow(page: Page, slot: ReturnType<Page['locator']>) {
	await expect(async () => {
		if (await banner(page).count()) await page.keyboard.press('Escape');
		await expect(banner(page)).toHaveCount(0, { timeout: 1_000 });
	}).toPass();
	const vp = page.viewportSize()!;
	await expect(async () => {
		await slot.evaluate(
			(el, h) => window.scrollBy(0, el.getBoundingClientRect().top - h * 0.65),
			vp.height
		);
		const box = (await slot.boundingBox())!;
		expect(box.y).toBeGreaterThan(vp.height * 0.6);
		expect(box.y).toBeLessThan(vp.height * 0.7);
	}).toPass();
	const box = (await slot.boundingBox())!;
	await hold(page, box.x + box.width / 2, (box.y + vp.height) / 2);
	return stripMenu(page);
}

// In the strip the page menu opens on a page of the chapter above or below
// too, and knows that chapter's kept pages: read as the chapter joins the
// strip, and again once a press there is answered.
test('the strip: the page menu on the next chapter’s page says a page kept there before the reader opened is kept', async ({
	page
}) => {
	const [first, next] = [entryAt('Tower of God', 0), entryAt('Tower of God', 1)];
	expect(keptPages(next)).toEqual([]);
	try {
		const r = await page.request.post('/api/highlights/pages', { data: { entry: next, page: 0 } });
		expect(r.status()).toBe(201);
		const slot = await stripInto(page, first, next);
		const menu = await holdBelow(page, slot);
		// Where it is: still the first chapter, the menu the next one's.
		await expect(page).toHaveURL(new RegExp(`/read/${first}(\\?|$)`));
		await expect(menu.locator('.meta').first()).toContainText(
			`${entryLabel(next).toUpperCase()} · 2 OF`
		);
		await expect(menu.getByRole('button', { name: /✓ HIGHLIGHTED/ })).toContainText('OPEN');
	} finally {
		await forget(page, [first, next]);
	}
});

test('the strip: HIGHLIGHT THIS PAGE on the next chapter’s page, and its menu then says it is kept, and OPEN shows it', async ({
	page
}) => {
	const [first, next] = [entryAt('Tower of God', 2), entryAt('Tower of God', 3)];
	expect(keptPages(next)).toEqual([]);
	const here = new RegExp(`/read/${first}(\\?|$)`);
	try {
		const slot = await stripInto(page, first, next);
		const menu = await holdBelow(page, slot);
		await expect(page).toHaveURL(here);
		await expect(menu.locator('.meta').first()).toContainText(
			`${entryLabel(next).toUpperCase()} · 4 OF`
		);
		const answered = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/api/highlights/pages')
		);
		await menu.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ }).click();
		expect((await answered).status()).toBe(201);
		expect(keptPages(next)).toEqual([0]);
		await expect(menu).toHaveCount(0);

		const again = await holdBelow(page, slot);
		await expect(page).toHaveURL(here);
		const row = again.getByRole('button', { name: /✓ HIGHLIGHTED/ });
		await expect(row).toContainText('OPEN');
		await row.click();
		const sheet = page.getByRole('dialog', { name: 'Highlight' });
		await expect(sheet).toBeVisible();
		await expect(sheet.locator('.h')).toHaveText(/P\. 1$/);
		await expect(page).toHaveURL(here);
	} finally {
		await forget(page, [first, next]);
	}
});

/** `hold()` on the middle of the part of [slot] on the screen, where it is now. */
async function holdWhere(page: Page, slot: ReturnType<Page['locator']>) {
	await expect(async () => {
		if (await banner(page).count()) await page.keyboard.press('Escape');
		await expect(banner(page)).toHaveCount(0, { timeout: 1_000 });
	}).toPass();
	const box = (await slot.boundingBox())!;
	const vp = page.viewportSize()!;
	const top = Math.max(box.y, 0);
	const bottom = Math.min(box.y + box.height, vp.height);
	await hold(page, box.x + box.width / 2, (top + bottom) / 2);
	return stripMenu(page);
}

/**
 * `stripInto`, for a case that holds one of the opening's reads: [first] at its
 * last page, opened by the page itself rather than the fixture's `goto`. That
 * `goto` waits for the network to go quiet, for `QUIET_MS` (15 s) at most, and
 * a held read never lets it: the wait would spend most of `send`'s `ANSWER_MS`
 * (20 s) before the case let the read go, and a read past it is given up. The
 * route is armed before this, since the strip asks for [next]'s list as [next]
 * joins it, during the opening. Hydration is waited for as the fixture would.
 */
async function openStripHeld(page: Page, first: number, next: number) {
	// Whole, so it opens from a page of another origin too (`about:blank`).
	await page.evaluate((u) => location.assign(u), `${base}/read/${first}?p=last`);
	await page.waitForURL(new RegExp(`/read/${first}(\\?|$)`));
	await hydrated(page);
	await readerReady(page);
	await expect(page.locator('.reader')).toHaveClass(/vertical/);
	const slot = page.locator(`[data-role="page"][data-entry="${next}"][data-index="0"]`);
	await expect(slot).toHaveCount(1, { timeout: 15_000 });
	return slot;
}

// A chapter's list read for the strip can answer after the reader has crossed
// into that chapter and its own load has landed: the read was asked first, and
// lacks what was kept since, so it must not replace the load's list.
test('the strip: a read of the next chapter’s list that answers after the crossing into it does not undo its load’s list', async ({
	page
}) => {
	const [first, next] = [entryAt('Tower of God', 4), entryAt('Tower of God', 5)];
	expect(keptPages(next)).toEqual([]);
	// The read's answer, marked once the page has read its body (`send` reads it as text).
	await page.addInitScript((entry) => {
		const text = Response.prototype.text;
		Response.prototype.text = function (this: Response) {
			const p = text.call(this);
			if (this.url.includes(`/api/highlights/pages?entry=${entry}`))
				void p.then(() => ((window as unknown as { lateRead: boolean }).lateRead = true));
			return p;
		};
	}, next);
	let fetched = () => {};
	const answered = new Promise<void>((ok) => (fetched = ok));
	let letGo = () => {};
	const held = new Promise<void>((ok) => (letGo = ok));
	// When the strip's first read of [next] reached the route, and how many
	// reads of [next] had by its release, written on the run's report.
	let askedAt = 0;
	let reads = 0;
	const release = () => {
		if (askedAt) {
			const gap = Date.now() - askedAt;
			test.info().annotations.push({
				type: 'held read',
				description: `released ${gap} ms after it was asked; reads of the chapter: ${reads}`
			});
			askedAt = 0;
		}
		letGo();
	};
	try {
		// [next]'s read, answered by the workstation and held from the page.
		await page.route(
			(u) => u.pathname === '/api/highlights/pages' && u.searchParams.get('entry') === String(next),
			async (r) => {
				if (r.request().method() !== 'GET') return r.fallback();
				if (++reads === 1) askedAt = Date.now();
				const response = await r.fetch();
				fetched();
				await held;
				await r.fulfill({ response }).catch(() => {});
			}
		);
		// Opened without the fixture's `goto` (`openStripHeld`): its wait for a
		// quiet network, which the held read never gives, would spend most of the
		// time `send` gives that read before it is let go.
		const slot = await openStripHeld(page, first, next);
		await answered;
		await markDocument(page);
		// Kept now, after the read was answered without it.
		const r = await page.request.post('/api/highlights/pages', { data: { entry: next, page: 0 } });
		expect(r.status()).toBe(201);

		// Into [next] the strip's own way: its first page across the middle.
		// The strip's settled place rides beside the page (doc/READER.md, "The place in the page").
		const atNext = new RegExp(`/read/${next}\\?p=\\d+(&in=\\d+)?$`);
		const vp = page.viewportSize()!;
		await expect(async () => {
			await slot.evaluate(
				(el, h) => window.scrollBy(0, el.getBoundingClientRect().top - h * 0.3),
				vp.height
			);
			await expect(page).toHaveURL(atNext, { timeout: 1_000 });
		}).toPass({ timeout: 20_000 });
		await readerReady(page);
		expect(await sameDocument(page)).toBe(true);
		// Its load brought the row.
		const menu = await holdWhere(page, slot);
		await expect(menu.getByRole('button', { name: /✓ HIGHLIGHTED/ })).toContainText('OPEN');
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);

		// The read asked before the crossing lands now, well inside the time
		// `send` gives it: past `ANSWER_MS` it would be given up, never read.
		expect(Date.now() - askedAt).toBeLessThan(ANSWER_MS);
		release();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { lateRead?: boolean }).lateRead))
			.toBe(true);
		const again = await holdWhere(page, slot);
		await expect(again.getByRole('button', { name: /✓ HIGHLIGHTED/ })).toContainText('OPEN');
		await expect(page).toHaveURL(atNext);
		expect(await sameDocument(page)).toBe(true);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await forget(page, [first, next]);
	}
});

// A change this reader made to a list is kept, to be made again on top of an
// answer asked before it, until nothing asked before it can still answer: the
// last navigation's load, and every read of a list still out. Here a press on
// the chapter below is answered while that chapter's first read is out, so the
// reader does not hold its list and the change waits; the reader crosses up a
// chapter and back, two loads landing, and only then does that read land,
// without the row.
test('the strip: a press on the next chapter answered while its first read is out is still drawn when that read lands after two crossings', async ({
	page
}) => {
	const [above, at, next] = [
		entryAt('Tower of God', 7),
		entryAt('Tower of God', 8),
		entryAt('Tower of God', 9)
	];
	expect(keptPages(next)).toEqual([]);
	// The first read's answer, marked once the page has read its body (`send`
	// reads it as text). The reads after it are held to the end.
	await page.addInitScript((entry) => {
		const text = Response.prototype.text;
		Response.prototype.text = function (this: Response) {
			const p = text.call(this);
			if (this.url.includes(`/api/highlights/pages?entry=${entry}`))
				void p.then(() => ((window as unknown as { firstRead: boolean }).firstRead = true));
			return p;
		};
	}, next);
	let fetched = () => {};
	const answered = new Promise<void>((ok) => (fetched = ok));
	let releaseFirst = () => {};
	const firstHeld = new Promise<void>((ok) => (releaseFirst = ok));
	let releaseRest = () => {};
	const restHeld = new Promise<void>((ok) => (releaseRest = ok));
	let reads = 0;
	const here = (id: number) => new RegExp(`/read/${id}\\?p=\\d+(&|$)`);
	try {
		// Every read of [next]'s list, answered by the workstation as it is asked
		// and held from the page: the first before the row is made, the ones
		// after with it, which would bring the row whatever was kept.
		await page.route(
			(u) => u.pathname === '/api/highlights/pages' && u.searchParams.get('entry') === String(next),
			async (r) => {
				if (r.request().method() !== 'GET') return r.fallback();
				const first = ++reads === 1;
				const response = await r.fetch();
				if (first) fetched();
				await (first ? firstHeld : restHeld);
				await r.fulfill({ response }).catch(() => {});
			}
		);
		const slot = await openStripHeld(page, at, next);
		await answered;
		await markDocument(page);

		// HIGHLIGHT THIS PAGE on [next]'s first page, from [at].
		const menu = await holdBelow(page, slot);
		await expect(page).toHaveURL(new RegExp(`/read/${at}(\\?|$)`));
		const made = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/api/highlights/pages')
		);
		await menu.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ }).click();
		expect((await made).status()).toBe(201);
		expect(keptPages(next)).toEqual([0]);
		await expect(menu).toHaveCount(0);
		// The answer asks [next]'s list again, since the reader holds none: held.
		await expect.poll(() => reads).toBe(2);

		// Up into [above], its last page across the middle: its load lands, and
		// [next] leaves the strip, which is three chapters.
		const vp = page.viewportSize()!;
		const aboveLast = page.locator(`[data-role="page"][data-entry="${above}"]`).last();
		await expect(async () => {
			await aboveLast.evaluate(
				(el, h) => window.scrollBy(0, el.getBoundingClientRect().bottom - h * 0.7),
				vp.height
			);
			await expect(page).toHaveURL(here(above), { timeout: 1_000 });
		}).toPass({ timeout: 20_000 });
		await readerReady(page);
		await expect(slot).toHaveCount(0);

		// Back down into [at], its first page across the middle: its load lands,
		// and [next] joins the strip again, its list asked again: held.
		const atFirst = page.locator(`[data-role="page"][data-entry="${at}"][data-index="0"]`);
		await expect(async () => {
			await atFirst.evaluate(
				(el, h) => window.scrollBy(0, el.getBoundingClientRect().top - h * 0.3),
				vp.height
			);
			await expect(page).toHaveURL(here(at), { timeout: 1_000 });
		}).toPass({ timeout: 20_000 });
		await readerReady(page);
		await expect(slot).toHaveCount(1, { timeout: 15_000 });
		await expect.poll(() => reads).toBe(3);
		// No list of [next] has reached the reader yet.
		const before = await holdBelow(page, slot);
		await expect(before.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(before).toHaveCount(0);

		// The read asked before the press lands now, without the row: the press
		// is made again on top of it.
		releaseFirst();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { firstRead?: boolean }).firstRead))
			.toBe(true);
		const again = await holdBelow(page, slot);
		await expect(again.getByRole('button', { name: /✓ HIGHLIGHTED/ })).toContainText('OPEN');
		await expect(page).toHaveURL(here(at));
		expect(await sameDocument(page)).toBe(true);
	} finally {
		releaseFirst();
		releaseRest();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await forget(page, [above, at, next]);
	}
});

// A press on the chapter below, its answer still out, and the strip crosses
// into that chapter: the crossing's load is read before the row is made and
// lands after the answer, and the press is made again on top of its list.
test('the strip: a press on the next chapter whose answer is out as the strip crosses into it is still drawn once that chapter’s load lands', async ({
	page
}) => {
	const [at, next] = [entryAt('Tower of God', 10), entryAt('Tower of God', 11)];
	expect(keptPages(next)).toEqual([]);
	// The press's answer, seen in the page as its body is read (`send` reads it
	// as text): `keep()` draws from it right after.
	await page.addInitScript(() => {
		const text = Response.prototype.text;
		Response.prototype.text = function (this: Response) {
			const p = text.call(this);
			if (this.url.endsWith('/api/highlights/pages'))
				void p.then(() => ((window as unknown as { answered: number }).answered = 1));
			return p;
		};
	});
	let answer = () => {};
	const answerHeld = new Promise<void>((ok) => (answer = ok));
	let deliver = () => {};
	const loadHeld = new Promise<void>((ok) => (deliver = ok));
	let read = 0;
	try {
		// [next]'s list, read as it joins the strip: this reader holds it.
		const joined = page.waitForResponse((r) =>
			r.url().includes(`/api/highlights/pages?entry=${next}`)
		);
		const slot = await openStripHeld(page, at, next);
		await joined;
		await markDocument(page);
		// The press waits before the workstation: no row until the answer.
		await page.route(PAGES, async (r) => {
			if (r.request().method() !== 'POST') return r.fallback();
			await answerHeld;
			await r.continue();
		});
		const menu = await holdBelow(page, slot);
		await expect(page).toHaveURL(new RegExp(`/read/${at}(\\?|$)`));
		await menu.getByRole('button', { name: /HIGHLIGHT THIS PAGE/ }).click();
		await expect(menu).toHaveCount(0);
		expect(keptPages(next)).toEqual([]);

		// Into [next] the strip's own way: its load is read from the workstation
		// before the row is made, and reaches the page only after the answer has.
		// The load is SvelteKit's, with `x-sveltekit-invalidated`; the device's
		// copy of the chapter for offline (`readerPages`) asks the same path bare.
		await page.route(
			(u) =>
				u.pathname === `/read/${next}/__data.json` && u.searchParams.has('x-sveltekit-invalidated'),
			async (r) => {
				const response = await r.fetch();
				read++;
				await loadHeld;
				await r.fulfill({ response }).catch(() => {});
			}
		);
		const vp = page.viewportSize()!;
		await expect(async () => {
			if (!read)
				await slot.evaluate(
					(el, h) => window.scrollBy(0, el.getBoundingClientRect().top - h * 0.3),
					vp.height
				);
			expect(read).toBeGreaterThan(0);
		}).toPass({ timeout: 20_000 });
		answer();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { answered?: number }).answered))
			.toBe(1);
		expect(keptPages(next)).toEqual([0]);
		deliver();
		await expect(page).toHaveURL(new RegExp(`/read/${next}\\?p=\\d+(&|$)`));
		await readerReady(page);
		expect(await sameDocument(page)).toBe(true);
		const kept = await holdWhere(page, slot);
		await expect(kept.getByRole('button', { name: /✓ HIGHLIGHTED/ })).toContainText('OPEN');
		expect(keptPages(next)).toEqual([0]);
		expect(await sameDocument(page)).toBe(true);
	} finally {
		answer();
		deliver();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await forget(page, [at, next]);
	}
});

test('/highlights open in another tab: a page kept offline appears there when it is sent, with no reload', async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	expect(keptPages(entry)).not.toContain(18);
	await page.goto('/highlights');
	// Hydrated, and so listening, before anything is pressed.
	await page.waitForLoadState('networkidle');
	const reader = await context.newPage();
	try {
		await readAt(reader, entry, 19);
		await keepOffline(reader, context);
		await context.setOffline(false);
		await expect.poll(() => keptPages(entry), { timeout: 20_000 }).toContain(18);
		const [{ id }] = sql<{ id: number }>(
			`SELECT id FROM highlights WHERE entry_id = ? AND page = 18 AND deleted_at IS NULL`,
			entry
		);
		// The list was drawn before it was kept, and nothing has reloaded it.
		await expect(page.locator(`[data-highlight="${id}"]`)).toBeVisible({ timeout: 10_000 });
	} finally {
		await context.setOffline(false);
		await reader.close();
	}
});

test('/highlights open in another tab: a send while a chip is on its way does not drop the tap', async ({
	page,
	context
}) => {
	// A chapter of its own, by position: the other cases' first one is left alone.
	const entry = entryAt('Chainsaw Man', 9);
	expect(keptPages(entry)).toEqual([]);
	const reader = await context.newPage();
	// One page kept online first, so the list has rows and its chips are drawn.
	await readAt(reader, entry, 2);
	await cell(reader).click();
	await expect(cell(reader)).toHaveText('✓ HIGHLIGHTED');
	await page.goto('/highlights');
	// Hydrated, and so listening, before anything is pressed.
	await page.waitForLoadState('networkidle');
	const chip = page.locator('nav[aria-label="Filters"] a.chip', { hasText: /^PAGES/ });
	await expect(chip).not.toHaveClass(/\bon\b/);
	let release = () => {};
	const held = new Promise<void>((ok) => (release = ok));
	let asked = 0;
	try {
		await readAt(reader, entry, 17);
		await keepOffline(reader, context);
		// The screen's own reads wait until the send has landed.
		await page.route('**/highlights/__data.json*', async (r) => {
			asked++;
			await held;
			await r.continue();
		});
		// A tap on the screen's own route: its navigation is on its way.
		await chip.click();
		await expect.poll(() => asked).toBeGreaterThan(0);
		await context.setOffline(false);
		await expect.poll(() => keptPages(entry), { timeout: 20_000 }).toContain(16);
		release();
		// The tap lands: the address and the chip are the chip's.
		await expect(page).toHaveURL(/[?&]kind=page(&|$)/);
		await expect(chip).toHaveClass(/\bon\b/);
		const [{ id }] = sql<{ id: number }>(
			`SELECT id FROM highlights WHERE entry_id = ? AND page = 16 AND deleted_at IS NULL`,
			entry
		);
		// And the list it lands on was read after the send.
		await expect(page.locator(`[data-highlight="${id}"]`)).toBeVisible({ timeout: 10_000 });
	} finally {
		release();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await context.setOffline(false);
		await reader.close();
		await forget(page, [entry]);
	}
});

// The send's own refresh is skipped while the screen's navigation is on its
// way, and that navigation's list can have been read before the row was
// made: the screen reads the list again once the navigation lands. Each
// order is forced: the workstation answers the list first, the send lands
// and is heard, and only then is the answer delivered.
for (const way of ['a chip', 'a step back'] as const) {
	test(`/highlights open in another tab: a send heard while ${way} is on its way, its list read before the row was made, shows once it lands`, async ({
		page,
		context
	}) => {
		const entry = entryAt('Chainsaw Man', way === 'a chip' ? 10 : 11);
		expect(keptPages(entry)).toEqual([]);
		const reader = await context.newPage();
		// One page kept online first, so the list has rows and its chips are drawn.
		await readAt(reader, entry, 2);
		await cell(reader).click();
		await expect(cell(reader)).toHaveText('✓ HIGHLIGHTED');
		await page.goto('/highlights');
		// Hydrated, and so listening, before anything is pressed.
		await page.waitForLoadState('networkidle');
		const chip = page.locator('nav[aria-label="Filters"] a.chip', { hasText: /^PAGES/ });
		if (way === 'a step back') {
			// The step back is from the chip's filter to the whole list.
			await chip.click();
			await expect(page).toHaveURL(/[?&]kind=page(&|$)/);
			await expect(chip).toHaveClass(/\bon\b/);
		}
		await markDocument(page);
		// Every send the other tabs hear, heard after the app's own channel
		// (made first) has heard it; a pass of this screen's own calls the app's
		// listeners before it posts, so this hears it after them too.
		await page.evaluate(() => {
			const w = window as unknown as { heard: number };
			w.heard = 0;
			new BroadcastChannel('tsundoku.highlights-queue').addEventListener('message', (e) => {
				if ((e.data as { sent?: unknown[] }).sent?.length) w.heard++;
			});
		});
		let back = () => {};
		const online = new Promise<void>((ok) => (back = ok));
		let fetched = () => {};
		const answered = new Promise<void>((ok) => (fetched = ok));
		let release = () => {};
		const held = new Promise<void>((ok) => (release = ok));
		let asked = 0;
		try {
			await readAt(reader, entry, 17);
			await keepOffline(reader, context);
			// The send waits until the screen's list has been read without it:
			// either tab's pass may be the one that sends.
			await context.route(PAGES, async (r) => {
				await answered;
				await r.continue();
			});
			// The workstation answers the screen's read once the network is back;
			// the answer reaches the screen only once the send has landed.
			await page.route('**/highlights/__data.json*', async (r) => {
				asked++;
				await online;
				const response = await r.fetch();
				fetched();
				await held;
				await r.fulfill({ response });
			});
			if (way === 'a chip') await chip.click();
			else await page.evaluate(() => history.back());
			await expect.poll(() => asked).toBeGreaterThan(0);
			await context.setOffline(false);
			back();
			await expect.poll(() => keptPages(entry), { timeout: 15_000 }).toContain(16);
			await expect
				.poll(() => page.evaluate(() => (window as unknown as { heard: number }).heard))
				.toBeGreaterThan(0);
			release();
			// The navigation lands where it was going.
			if (way === 'a chip') {
				await expect(page).toHaveURL(/[?&]kind=page(&|$)/);
				await expect(chip).toHaveClass(/\bon\b/);
			} else {
				await expect(page).toHaveURL(/\/highlights$/);
				await expect(chip).not.toHaveClass(/\bon\b/);
			}
			const [{ id }] = sql<{ id: number }>(
				`SELECT id FROM highlights WHERE entry_id = ? AND page = 16 AND deleted_at IS NULL`,
				entry
			);
			// And the row is in the list, with no reload.
			await expect(page.locator(`[data-highlight="${id}"]`)).toBeVisible({ timeout: 10_000 });
			expect(await sameDocument(page)).toBe(true);
		} finally {
			back();
			fetched();
			release();
			await page.unrouteAll({ behavior: 'ignoreErrors' });
			await context.unrouteAll({ behavior: 'ignoreErrors' });
			await context.setOffline(false);
			await reader.close();
			await forget(page, [entry]);
		}
	});
}

// A clip still being cut is listed as KEEPING, and the screen reads its list
// again once the clip is made. A refresh would take over a navigation on its
// way and drop it, so that read waits for the navigation to land, as a send's
// does. No clip is cut in this file's world: the poll is answered by a
// stand-in, and the row the made clip stands for is a page kept online from
// another tab, so that it passes the PAGES chip's filter.
for (const way of ['a chip', 'a step back'] as const) {
	test(`/highlights: a clip made while ${way} is on its way does not drop it, and its row shows once it lands`, async ({
		page,
		context
	}) => {
		const entry = entryAt('Chainsaw Man', way === 'a chip' ? 14 : 15);
		expect(keptPages(entry)).toEqual([]);
		const reader = waitsForHydration(await context.newPage());
		// One page kept online first, so the list has rows and its chips are drawn.
		await readAt(reader, entry, 2);
		await cell(reader).click();
		await expect(cell(reader)).toHaveText('✓ HIGHLIGHTED');
		let jobs: unknown[] = [
			{
				id: 'j-held',
				entryId: entry,
				seriesId: 1,
				seriesTitle: 'T',
				entryLabel: 'Ep. 5',
				from: 1,
				to: 3,
				streamed: true,
				step: 'cutting',
				percent: 40,
				why: null,
				stoppedAt: null,
				highlightId: null,
				finishedAt: null
			}
		];
		let polls = 0;
		await page.route('**/api/highlights/clips', (r) => {
			if (r.request().method() !== 'GET') return r.fallback();
			polls++;
			return r.fulfill({ json: jobs });
		});
		let fetched = () => {};
		const answered = new Promise<void>((ok) => (fetched = ok));
		let release = () => {};
		const held = new Promise<void>((ok) => (release = ok));
		let asked = 0;
		try {
			await page.goto('/highlights');
			await page.waitForLoadState('networkidle');
			const keeping = page.locator('[data-keeping]');
			await expect(keeping).toBeVisible();
			const chip = page.locator('nav[aria-label="Filters"] a.chip', { hasText: /^PAGES/ });
			if (way === 'a step back') {
				// The step back is from the chip's filter to the whole list.
				await chip.click();
				await expect(page).toHaveURL(/[?&]kind=page(&|$)/);
				await expect(chip).toHaveClass(/\bon\b/);
			} else await expect(chip).not.toHaveClass(/\bon\b/);
			await markDocument(page);
			await readAt(reader, entry, 17);
			// The workstation answers the navigation's read at once, before the
			// row is made; the answer reaches the screen only once the clip is made.
			await page.route('**/highlights/__data.json*', async (r) => {
				asked++;
				const response = await r.fetch();
				fetched();
				await held;
				await r.fulfill({ response });
			});
			if (way === 'a chip') await chip.click();
			else await page.evaluate(() => history.back());
			await expect.poll(() => asked).toBeGreaterThan(0);
			await answered;
			await cell(reader).click();
			await expect(cell(reader)).toHaveText('✓ HIGHLIGHTED');
			await expect.poll(() => keptPages(entry)).toContain(16);
			// The clip is made: the next poll finds no job, and the line goes.
			const before = polls;
			jobs = [];
			await expect.poll(() => polls, { timeout: 10_000 }).toBeGreaterThan(before);
			await expect(keeping).toHaveCount(0);
			release();
			// The navigation lands where it was going.
			if (way === 'a chip') {
				await expect(page).toHaveURL(/[?&]kind=page(&|$)/);
				await expect(chip).toHaveClass(/\bon\b/);
			} else {
				await expect(page).toHaveURL(/\/highlights$/);
				await expect(chip).not.toHaveClass(/\bon\b/);
			}
			const [{ id }] = sql<{ id: number }>(
				`SELECT id FROM highlights WHERE entry_id = ? AND page = 16 AND deleted_at IS NULL`,
				entry
			);
			// And the row is in the list, with no reload.
			await expect(page.locator(`[data-highlight="${id}"]`)).toBeVisible({ timeout: 10_000 });
			expect(await sameDocument(page)).toBe(true);
		} finally {
			fetched();
			release();
			await page.unrouteAll({ behavior: 'ignoreErrors' });
			await reader.close();
			await forget(page, [entry]);
		}
	});
}

test('a connection back that still cannot reach it: the item goes when it can', async ({
	page,
	context
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 18);
	await keepOffline(page, context);
	let asked = 0;
	await page.route(PAGES, (r) => {
		asked++;
		return r.abort('connectionrefused');
	});
	await context.setOffline(false);
	await expect.poll(() => asked, { timeout: 40_000 }).toBeGreaterThan(0);
	expect(await queued(page)).toHaveLength(1);
	expect(keptPages(entry)).not.toContain(17);
	await page.unroute(PAGES);
	await expect.poll(() => keptPages(entry), { timeout: 40_000 }).toContain(17);
	await expect.poll(() => queued(page)).toEqual([]);
});

test('a reload while the workstation is away: the row stays and the trying starts again', async ({
	page
}) => {
	const entry = firstEntry('Chainsaw Man');
	await readAt(page, entry, 20);
	await page.route(PAGES, (r) => r.abort('connectionrefused'));
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	await page.reload();
	await readerReady(page);
	expect(await queued(page)).toHaveLength(1);
	await page.unroute(PAGES);
	await expect.poll(() => keptPages(entry), { timeout: 40_000 }).toContain(19);
	await expect.poll(() => queued(page)).toEqual([]);
});

test('two tabs trying at once leave one highlight', async ({ page, context }) => {
	const entry = firstEntry('Hikaru ga Shinda Natsu');
	let asked = 0;
	await context.route(PAGES, (r) => {
		asked++;
		return r.abort('connectionrefused');
	});
	await readAt(page, entry, 4);
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	const other = await context.newPage();
	await other.goto('/');
	// The press was the first ask, so this is the second tab's own: both are trying now.
	await expect.poll(() => asked, { timeout: 40_000 }).toBeGreaterThan(1);
	await context.unroute(PAGES);
	await expect.poll(() => keptPages(entry), { timeout: 40_000 }).toEqual([3]);
	await expect.poll(() => queued(page)).toEqual([]);
	expect(keptPages(entry)).toEqual([3]);
	await other.close();
});

test("DON'T SEND with the retry running: it stops asking, and nothing is kept", async ({
	page
}) => {
	const entry = firstEntry('Hikaru ga Shinda Natsu');
	await readAt(page, entry, 16);
	const asks = countAsks(page);
	await page.route(PAGES, (r) => r.abort('connectionrefused'));
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	// More than the press itself: the timer is what is being stopped.
	await expect.poll(() => asks.length, { timeout: 40_000 }).toBeGreaterThan(1);
	await expect(cell(page)).toHaveText('KEEPING…');
	await cell(page).click();
	await band(page).getByRole('button', { name: "DON'T SEND" }).click();
	await expect.poll(() => queued(page)).toEqual([]);
	await page.unroute(PAGES);
	const after = asks.length;
	// A full turn of the timer, connected: asking now would keep the page.
	await page.waitForTimeout(16_000);
	expect(asks).toHaveLength(after);
	expect(keptPages(entry)).not.toContain(15);
});

test('incognito on at the retry: nothing is kept, it stays, and it goes when incognito ends', async ({
	page,
	context
}) => {
	const entry = firstEntry('Hikaru ga Shinda Natsu');
	await page.route(PAGES, (r) => r.abort('connectionrefused'));
	await readAt(page, entry, 8);
	await cell(page).click();
	await expect(band(page)).toContainText('WAITING TO BE SENT');
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	const refused = page.waitForResponse((r) => r.url().endsWith('/api/highlights/pages'), {
		timeout: 40_000
	});
	await page.unroute(PAGES);
	// The retry ran, and incognito answered it: the assertion below is not about nothing.
	expect((await refused).status()).toBe(403);
	expect(keptPages(entry)).not.toContain(7);
	expect(await queued(page)).toHaveLength(1);
	await context.clearCookies({ name: 'tsundoku_incognito' });
	await expect.poll(() => keptPages(entry), { timeout: 40_000 }).toContain(7);
});

test('a page now kept online is not told as refused any more', async ({ page, context }) => {
	const entry = firstEntry('Hikaru ga Shinda Natsu');
	await readAt(page, entry, 12);
	await page.route(PAGES, (r) => r.fulfill({ status: 404, json: { error: 'not found' } }));
	await keepOffline(page, context);
	await context.setOffline(false);
	await expect
		.poll(async () => (await queued(page)).map((q) => q.refused), { timeout: 40_000 })
		.toEqual(['gone']);
	await page.unroute(PAGES);
	await expect(cell(page)).toHaveText('HIGHLIGHT');
	await cell(page).click();
	await expect.poll(() => keptPages(entry)).toContain(11);
	await expect.poll(() => queued(page)).toEqual([]);
});

// ---- Saves on the outbox -----------------------------------------------------
//
// A rating or FAV made while the workstation can't be reached waits on the
// device beside the highlights (doc/OFFLINE.md, "Saves on it"). Each case
// takes a series of its own from the seed, by its place, never its title.

/** The [n]th visible, unrated, unfaved comic of the seed: one per case, so none sees another's save. */
const plainSeries = (n: number) =>
	sql<{ id: number }>(
		`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind IN ('manga', 'manhwa')
		AND s.rating = 0 AND s.favourite = 0 ORDER BY s.id LIMIT 1 OFFSET ?`,
		n
	)[0].id;
const stored = (id: number) =>
	sql<{ rating: number; favourite: number }>(
		'SELECT rating, favourite FROM series WHERE id = ?',
		id
	)[0];
function setHidden(id: number, v: number) {
	const db = new Database(dbPath);
	try {
		db.prepare('UPDATE series SET hidden = ? WHERE id = ?').run(v, id);
	} finally {
		db.close();
	}
}
/**
 * The seed's rating and FAV back on [id]: a red that sent a value would
 * otherwise leave the series out of `plainSeries`' pool and move every later
 * case's pick.
 */
function unrate(id: number) {
	const db = new Database(dbPath, { timeout: 30_000 });
	try {
		db.prepare('UPDATE series SET rating = 0, favourite = 0 WHERE id = ?').run(id);
	} finally {
		db.close();
	}
}
/** Each whole load of [page]'s main frame from now on, by the address it loaded. */
function loadsOf(page: Page) {
	const loads: string[] = [];
	page.on('framenavigated', (f) => {
		if (f === page.mainFrame()) loads.push(f.url());
	});
	return loads;
}
/**
 * `waitingFields`, or the address the page was loaded whole as: read on the
 * browser's own offline page, the outbox is a SecurityError that names nothing.
 */
const fieldsOrLoad = (page: Page): Promise<Record<string, unknown>> =>
	page.url().startsWith('http')
		? waitingFields(page)
		: Promise.resolve({ 'loaded whole': page.url() });
const aboutPanel = (page: Page) => page.getByRole('region', { name: 'About this series' });
const saveBands = (page: Page) => page.locator('.stack .band');
const savesWaiting = async (page: Page) =>
	(await queued(page)).map((i) => i.key).filter((k) => k.startsWith('save:'));

/** A rating and FAV made with the device offline: both wait, and the screen draws them. */
async function rateAndFavOffline(page: Page, context: BrowserContext, id: number, rating: number) {
	await page.goto(`/series/${id}`);
	const panel = aboutPanel(page);
	await expect(panel.getByRole('button', { name: 'FAV', exact: true })).toBeVisible();
	await context.setOffline(true);
	await panel.getByRole('button', { name: `Rate ${rating} of 10` }).click();
	await panel.getByRole('button', { name: 'FAV', exact: true }).click();
	await expect(saveBands(page)).toHaveCount(2);
	await expect(saveBands(page).first()).toContainText('WAITS ON THIS DEVICE');
	await expect
		.poll(() => savesWaiting(page))
		.toEqual(expect.arrayContaining([`save:rating:${id}`, `save:fav:${id}`]));
	expect(stored(id)).toEqual({ rating: 0, favourite: 0 });
	await expectRatingWaits(page, rating);
}

/** The rating label says it waits, not that it failed, and its blocks stay drawn. */
async function expectRatingWaits(page: Page, rating: number) {
	const slider = aboutPanel(page).locator('.rate-here');
	await expect(slider.locator('.lab-top')).toHaveText('WAITING TO SEND');
	await expect(slider.locator('.num')).toHaveText(String(rating));
	await expect(slider.locator('.half.on')).toHaveCount(rating);
}

test('a rating and FAV made offline wait on the device, and are sent when it is back online', async ({
	page,
	context
}) => {
	const id = plainSeries(0);
	await rateAndFavOffline(page, context, id, 7);
	await context.setOffline(false);
	await expect
		.poll(() => stored(id), { timeout: RETRY_MS * 2 })
		.toEqual({ rating: 7, favourite: 1 });
	await expect(saveBands(page)).toHaveCount(0);
	await expect.poll(() => savesWaiting(page)).toEqual([]);
	await expect(aboutPanel(page).getByRole('button', { name: 'FAV ✓' })).toBeVisible();
});

test('closed with them waiting, they are sent by the next open of any screen', async ({
	page,
	context
}) => {
	const id = plainSeries(1);
	await rateAndFavOffline(page, context, id, 4);
	await page.close();
	await context.setOffline(false);
	const next = await context.newPage();
	await next.goto('/settings');
	await expect
		.poll(() => stored(id), { timeout: RETRY_MS * 2 })
		.toEqual({ rating: 4, favourite: 1 });
	await expect.poll(() => savesWaiting(next)).toEqual([]);
});

test('reloaded while it waits, the screen still draws the value dashed, with its band', async ({
	page,
	context
}) => {
	const id = plainSeries(2);
	await rateAndFavOffline(page, context, id, 5);
	// Kept from going while the page reloads: the workstation answers nothing.
	const stall = (u: URL) =>
		u.pathname === `/series/${id}` && /^\?\/(rate|favourite)$/.test(u.search);
	await page.route(stall, (route) => route.abort());
	await context.setOffline(false);
	await page.reload();
	const panel = aboutPanel(page);
	await expect(panel.getByRole('button', { name: 'FAV ✓' })).toHaveClass(/unsaved/);
	await expect(saveBands(page)).toHaveCount(2);
	await expect(saveBands(page).filter({ hasText: 'RATING 5 NOT SAVED' })).toBeVisible();
	// Read from the device after the reload, with no band of this tab's: still waiting, not failed.
	await expectRatingWaits(page, 5);
	// PUT BACK takes it off the device: it is never sent.
	await saveBands(page)
		.filter({ hasText: 'FAV NOT SAVED' })
		.getByRole('button', { name: 'PUT BACK' })
		.click();
	await expect(panel.getByRole('button', { name: 'FAV', exact: true })).toBeVisible();
	await expect.poll(() => savesWaiting(page)).toEqual([`save:rating:${id}`]);
	await page.unroute(stall);
	await saveBands(page).getByRole('button', { name: 'RETRY' }).click();
	await expect.poll(() => stored(id)).toEqual({ rating: 5, favourite: 0 });
	await expect(saveBands(page)).toHaveCount(0);
});

test('a waiting save the workstation refuses is told once, with no title', async ({
	page,
	context
}) => {
	const id = plainSeries(3);
	await rateAndFavOffline(page, context, id, 9);
	await page.goto('/settings').catch(() => undefined);
	setHidden(id, 1);
	try {
		await context.setOffline(false);
		await page.goto('/settings');
		const told = saveBands(page).filter({ hasText: 'NOT SAVED · THE SERIES IS GONE OR HIDDEN' });
		await expect(told).toHaveText(/2 CHANGES NOT SAVED · THE SERIES IS GONE OR HIDDEN/, {
			timeout: RETRY_MS * 2
		});
		expect(stored(id)).toEqual({ rating: 0, favourite: 0 });
		await told.getByRole('button', { name: 'OK' }).click();
		await expect(told).toHaveCount(0);
		await expect.poll(() => queued(page)).toEqual([]);
	} finally {
		setHidden(id, 0);
	}
});

test('two tabs: made in one, sent by the other, and the first tab’s mark clears', async ({
	page,
	context
}) => {
	const id = plainSeries(4);
	await page.goto(`/series/${id}`);
	const panel = aboutPanel(page);
	await expect(panel.getByRole('button', { name: 'FAV', exact: true })).toBeVisible();
	// Only this tab's network fails: the other tab still reaches the workstation.
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/favourite';
	await page.route(lose, (route) => route.abort());
	await panel.getByRole('button', { name: 'FAV', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'FAV ✓' })).toHaveClass(/unsaved/);
	await expect.poll(() => savesWaiting(page)).toEqual([`save:fav:${id}`]);
	const other = await context.newPage();
	await other.goto('/settings');
	await expect.poll(() => stored(id).favourite).toBe(1);
	await expect(panel.getByRole('button', { name: 'FAV ✓' })).not.toHaveClass(/unsaved/);
	await expect(saveBands(page)).toHaveCount(0);
	await other.close();
});

test('FAV tapped twice on the series screen with the device offline: one waiting item, the last, the screen never loaded whole, and that value is sent', async ({
	page,
	context
}) => {
	// The pool is what the cases above left unrated and unfaved (each one that
	// stores a value takes its series out of it), so the first is one none of
	// them holds a value on.
	const id = plainSeries(0);
	const panel = aboutPanel(page);
	const fav = panel.getByRole('button', { name: 'FAV', exact: true });
	const faved = panel.getByRole('button', { name: 'FAV ✓' });
	try {
		await page.goto(`/series/${id}`);
		await expect(fav).toBeVisible();
		await context.setOffline(true);
		await expect.poll(() => onLine(page)).toBe(false);
		const loads = loadsOf(page);
		await fav.click();
		await expect(faved).toHaveClass(/unsaved/);
		// The first waits before the second tap: a person's pace, not a double click.
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [`save:fav:${id}`]: { on: '1' } });
		await faved.click();
		await expect(fav).toHaveClass(/unsaved/);
		// One item per field: the newer tap took the older one's place.
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [`save:fav:${id}`]: { on: '0' } });
		await expect(saveBands(page)).toHaveCount(1);
		await expect(saveBands(page)).toContainText('WAITS ON THIS DEVICE');
		// The first item's take-back is not a send: the screen was not read again, so not loaded whole.
		expect(loads).toEqual([]);

		const sent = postsTo(page, (u) => u.pathname === `/series/${id}` && u.search === '?/favourite');
		await context.setOffline(false);
		await expect.poll(() => sent.length, { timeout: RETRY_MS * 2 }).toBeGreaterThan(0);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await expect(saveBands(page)).toHaveCount(0);
		// Multipart, as the outbox posts a form's fields: only the last value ever left.
		expect(sent.map((body) => /name="on"\r\n\r\n(\d)/.exec(body)?.[1])).toEqual(
			sent.map(() => '0')
		);
		expect(stored(id)).toEqual({ rating: 0, favourite: 0 });
		await expect(fav).not.toHaveClass(/unsaved/);
	} finally {
		await context.setOffline(false);
		if (!page.url().startsWith('http')) await page.goto(`/series/${id}`);
		await expect
			.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 })
			.toEqual([])
			.catch(() => undefined);
		unrate(id);
	}
});

test('two tabs: one reads the device while the other’s newer FAV is out, and does not take the take-back for a send', async ({
	page,
	context
}) => {
	// The second left in the pool: the case above puts its own back first.
	const id = plainSeries(1);
	const panel = aboutPanel(page);
	const other = waitsForHydration(await context.newPage());
	const otherPanel = aboutPanel(other);
	const fav = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/favourite';
	const rate = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/rate';
	let answer = () => {};
	try {
		// The first tab's FAV gets no answer, and waits on the device.
		await page.goto(`/series/${id}`);
		await expect(panel.getByRole('button', { name: 'FAV', exact: true })).toBeVisible();
		await page.route(fav, (route) => route.abort());
		await panel.getByRole('button', { name: 'FAV', exact: true }).click();
		await expect.poll(() => waitingFields(page)).toEqual({ [`save:fav:${id}`]: { on: '1' } });
		await page.unroute(fav);
		// The second tab opens now: it reads the device, and draws that FAV
		// waiting. Its own pass at the open gets no answer for it either, or
		// it would send it.
		await other.route(fav, (route) => route.abort());
		await other.goto(`/series/${id}`);
		await expect(otherPanel.getByRole('button', { name: 'FAV ✓' })).toHaveClass(/unsaved/);

		// The first tab's FAV again, its POST out and held: its take-back left the device.
		const held = new Promise<void>((r) => (answer = r));
		await page.route(fav, async (route) => {
			await held;
			await route.continue().catch(() => undefined);
		});
		// Neither tab's rating is answered, so no pass of either sends the second tab's.
		await page.route(rate, (route) => route.abort());
		await panel.getByRole('button', { name: 'FAV ✓' }).click();
		await expect.poll(() => waitingFields(page)).toEqual({});

		// The second tab reads the device for a press of its own, with the
		// workstation answering none of its reads: a read of the screen loads it whole.
		const loads = loadsOf(other);
		await other.route(rate, (route) => route.abort());
		await other.route('**/__data.json*', (route) => route.abort());
		await otherPanel.getByRole('button', { name: 'Rate 3 of 10' }).click();
		await expect
			.poll(() => fieldsOrLoad(other))
			.toEqual({ [`save:rating:${id}`]: { rating: '3' } });
		await other.waitForTimeout(1_000);
		expect(loads).toEqual([]);

		// The first tab's POST answered, well inside its time limit: stored, and nothing of it waits.
		await other.unroute('**/__data.json*');
		const answered = page.waitForResponse(
			(r) => r.request().method() === 'POST' && fav(new URL(r.url()))
		);
		answer();
		await answered;
		await expect(panel.getByRole('button', { name: 'FAV', exact: true })).toBeVisible();
		expect(stored(id).favourite).toBe(0);
		// The rating is sent by a pass, and neither tab has anything left waiting.
		await page.unroute(rate);
		await other.unroute(rate);
		await expect.poll(() => stored(id).rating, { timeout: RETRY_MS * 2 }).toBe(3);
		await expect.poll(() => waitingFields(page)).toEqual({});
		await expect.poll(() => waitingFields(other)).toEqual({});
	} finally {
		answer();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await other.unrouteAll({ behavior: 'ignoreErrors' });
		await other.close();
		unrate(id);
	}
});

// + SHELF to a shelf that exists, and HIDE, on the series screen: the same
// outbox. A shelf here is the test's own, made on the workstation's file.

/**
 * A shelf of the test's own, last in the library's order, or [first]: the
 * band draws six chips, so by a late case a shelf put last has fallen past them.
 */
function shelfNamed(name: string, first = false): number {
	const db = new Database(dbPath);
	try {
		const p = (
			db
				.prepare(
					first
						? 'SELECT COALESCE(MIN(position), 0) - 1 AS p FROM collections'
						: 'SELECT COALESCE(MAX(position), 0) + 1 AS p FROM collections'
				)
				.get() as { p: number }
		).p;
		return Number(
			db.prepare('INSERT INTO collections (name, position) VALUES (?, ?)').run(name, p)
				.lastInsertRowid
		);
	} finally {
		db.close();
	}
}
/**
 * The [n]th visible comic already rated, in no Work (whose HIDE asks first),
 * from the last: apart from `plainSeries`' picks, one per case.
 */
const ratedSolo = (n: number) =>
	sql<{ id: number }>(
		`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind IN ('manga', 'manhwa', 'doujin')
		AND s.rating > 0 AND s.id NOT IN (SELECT series_id FROM work_series)
		ORDER BY s.id DESC LIMIT 1 OFFSET ?`,
		n
	)[0].id;
const onShelf = (id: number, shelf: number) =>
	sql('SELECT 1 FROM collection_series WHERE series_id = ? AND collection_id = ?', id, shelf)
		.length === 1;
const hiddenNow = (id: number) =>
	sql<{ hidden: number }>('SELECT hidden FROM series WHERE id = ?', id)[0].hidden;
/** The just-added band's chip for [shelf]: the strip + SHELF draws after an ADD. */
const chip = (page: Page, shelf: number) =>
	page
		.locator('.added-shelves form')
		.filter({ has: page.locator(`input[name="collection"][value="${shelf}"]`) })
		.getByRole('button');
const openAdded = (page: Page, id: number) => page.goto(`/series/${id}?added=source~e2e`);

test('+ SHELF and HIDE made offline wait: the device takes the series off, and the next open sends both, oldest first', async ({
	page,
	context
}) => {
	const id = ratedSolo(0);
	const shelf = shelfNamed('Kept offline');
	try {
		await openAdded(page, id);
		await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'false');
		await context.setOffline(true);
		await chip(page, shelf).click();
		// Drawn on, dashed: not stored yet.
		await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'true');
		await expect(chip(page, shelf)).toHaveClass(/waits/);
		await expect(saveBands(page).filter({ hasText: 'ON A SHELF · NOT SAVED' })).toContainText(
			'WAITS ON THIS DEVICE'
		);
		// The library's data is held unanswered, so the page stays to be asked
		// what waits. (Let go offline, the browser's own error page would take
		// over, and Chromium's offline emulation lets the leaving page's
		// requests through.)
		let leaving: (() => Promise<void>) | null = null;
		await page.route(
			(u) => u.pathname === '/__data.json',
			(route) => void (leaving = () => route.abort())
		);
		await aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		// The screen leaves as a hidden series' does with reveal off: to the library.
		await expect.poll(() => leaving !== null).toBe(true);
		await expect
			.poll(async () => (await savesWaiting(page)).sort())
			.toEqual([`save:hide:${id}`, `save:shelf:${id}:${shelf}`]);
		expect(onShelf(id, shelf)).toBe(false);
		expect(hiddenNow(id)).toBe(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await context.setOffline(false);
		await page.goto('/settings');
		await expect.poll(() => hiddenNow(id), { timeout: RETRY_MS * 2 }).toBe(1);
		// Oldest first: had HIDE gone before it, the shelf would have been refused.
		expect(onShelf(id, shelf)).toBe(true);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
	} finally {
		setHidden(id, 0);
	}
});

test('a shelf change the workstation refuses after it waited is told, with no title', async ({
	page,
	context
}) => {
	const id = ratedSolo(1);
	const shelf = shelfNamed('Refused offline');
	await openAdded(page, id);
	await expect(chip(page, shelf)).toBeVisible();
	await context.setOffline(true);
	await chip(page, shelf).click();
	await expect.poll(() => savesWaiting(page)).toEqual([`save:shelf:${id}:${shelf}`]);
	await page.goto('/settings').catch(() => undefined);
	setHidden(id, 1);
	try {
		await context.setOffline(false);
		await page.goto('/settings');
		const told = saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' });
		await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN/, {
			timeout: RETRY_MS * 2
		});
		expect(onShelf(id, shelf)).toBe(false);
		await told.getByRole('button', { name: 'OK' }).click();
		await expect.poll(() => queued(page)).toEqual([]);
	} finally {
		setHidden(id, 0);
	}
});

test('two tabs: a shelf chip made in one is sent by the other, and its dashes clear', async ({
	page,
	context
}) => {
	const id = ratedSolo(2);
	const shelf = shelfNamed('Two tabs');
	await openAdded(page, id);
	await expect(chip(page, shelf)).toBeVisible();
	// Only this tab's chip goes unanswered: the other tab still reaches the workstation.
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf');
	await page.route(lose, (route) => route.abort());
	await chip(page, shelf).click();
	await expect(chip(page, shelf)).toHaveClass(/waits/);
	const other = await context.newPage();
	await other.goto('/settings');
	await expect.poll(() => onShelf(id, shelf)).toBe(true);
	await expect(chip(page, shelf)).not.toHaveClass(/waits/);
	await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'true');
	await expect(saveBands(page)).toHaveCount(0);
	await other.close();
});

/** The series screen's HIDE alone: `?/hideWork` and `?/hidePart` start with `?/hide` too. */
const hidePost = (id: number) => (u: URL) =>
	u.pathname === `/series/${id}` && /^\?\/hide(&|$)/.test(u.search);

test('a workstation that takes a + SHELF chip’s POST and never answers: the chip waits on the device, and is sent', async ({
	page
}) => {
	// ANSWER_MS for the press, then up to a retry and another ANSWER_MS for the outbox.
	test.setTimeout(150_000);
	const id = ratedSolo(7);
	const shelf = shelfNamed('Never answered', true);
	await openAdded(page, id);
	await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'false');
	// A stopped peer: the POST is taken and nothing ever comes back.
	await page.route(
		(u) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf'),
		() => {}
	);
	try {
		await chip(page, shelf).click();
		await expect(chip(page, shelf)).toHaveClass(/waits/, { timeout: ANSWER_MS + 10_000 });
		await expect(saveBands(page).filter({ hasText: 'ON A SHELF · NOT SAVED' })).toContainText(
			'WAITS ON THIS DEVICE'
		);
		expect(await savesWaiting(page)).toEqual([`save:shelf:${id}:${shelf}`]);
		expect(onShelf(id, shelf)).toBe(false);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	}
	// The outbox's first send met the held route too, and gives up in its turn.
	await expect
		.poll(() => onShelf(id, shelf), { timeout: 2 * ANSWER_MS + RETRY_MS + 10_000 })
		.toBe(true);
	await expect(chip(page, shelf)).not.toHaveClass(/waits/);
	await expect(saveBands(page)).toHaveCount(0);
	await expect.poll(() => savesWaiting(page)).toEqual([]);
});

test('a workstation that takes the series screen’s HIDE and never answers: it waits on the device, the screen leaves, and it is sent', async ({
	page
}) => {
	test.setTimeout(150_000);
	const id = ratedSolo(8);
	try {
		await page.goto(`/series/${id}`);
		const hide = aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true });
		await expect(hide).toBeVisible();
		await page.route(hidePost(id), () => {});
		try {
			await hide.click();
			// Given up at the limit: the device takes the series off, as an answered HIDE does.
			await page.waitForURL((u) => u.pathname === '/', { timeout: ANSWER_MS + 10_000 });
			await expect.poll(() => savesWaiting(page)).toEqual([`save:hide:${id}`]);
			expect(hiddenNow(id)).toBe(0);
		} finally {
			await page.unrouteAll({ behavior: 'ignoreErrors' });
		}
		await expect.poll(() => hiddenNow(id), { timeout: 2 * ANSWER_MS + RETRY_MS + 10_000 }).toBe(1);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
	} finally {
		setHidden(id, 0);
	}
});

test('a HIDE nobody answers, and the screen left by a link before the limit: it still waits, and the reader stays where it went', async ({
	page
}) => {
	test.setTimeout(150_000);
	// The + SHELF case's series: what it left (a shelf) is not what this one asks.
	const id = ratedSolo(7);
	const edit = (u: URL) => u.pathname === `/series/${id}/edit`;
	try {
		await page.goto(`/series/${id}`);
		const hide = aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true });
		await expect(hide).toBeVisible();
		await page.route(hidePost(id), () => {});
		try {
			await hide.click();
			// A push, the HIDE's POST still out.
			await page.locator('header.bar a.edit-cell').click();
			await page.waitForURL(edit);
			await expect
				.poll(() => savesWaiting(page), { timeout: ANSWER_MS + 10_000 })
				.toEqual([`save:hide:${id}`]);
			expect(hiddenNow(id)).toBe(0);
		} finally {
			await page.unrouteAll({ behavior: 'ignoreErrors' });
		}
		await expect.poll(() => hiddenNow(id), { timeout: 2 * ANSWER_MS + RETRY_MS + 10_000 }).toBe(1);
		// Long past the answer: a screen effect of the HIDE would have moved it by now.
		await expect(page).toHaveURL(edit);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
	} finally {
		setHidden(id, 0);
	}
});

test('incognito, a + SHELF chip nobody answers cannot wait: given up after the screen was left, it puts no error page over the next one', async ({
	page,
	context
}) => {
	test.setTimeout(90_000);
	// The HIDE case's series, put back: nothing here can be stored or wait.
	const id = ratedSolo(8);
	const shelf = shelfNamed('Incognito, never answered', true);
	const edit = (u: URL) => u.pathname === `/series/${id}/edit`;
	const shelfPost = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf');
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	try {
		await openAdded(page, id);
		await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'false');
		await page.route(shelfPost, () => {});
		const givenUp = page.waitForEvent('requestfailed', {
			predicate: (r) => shelfPost(new URL(r.url())),
			timeout: ANSWER_MS + 10_000
		});
		await chip(page, shelf).click();
		await page.locator('header.bar a.edit-cell').click();
		await page.waitForURL(edit);
		// The limit gave the POST up: its error, which nothing may keep, is answered now.
		await givenUp;
		// Its `update` would draw the error page within a frame or two; a second
		// shows it never came.
		await page.waitForTimeout(1_000);
		// Both error pages draw the status as a heading (the edit page has its own).
		await expect(page.getByRole('heading', { name: '500', exact: true })).toHaveCount(0);
		await expect(page).toHaveURL(edit);
		expect(await savesWaiting(page)).toEqual([]);
		expect(onShelf(id, shelf)).toBe(false);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await context.clearCookies({ name: 'tsundoku_incognito' });
	}
});

/**
 * Something the device keeps of each of [ids] that `forget` drops: an EPUB
 * copy in the entries bucket, named by its path alone (`idsInPath`).
 */
const epubPath = (id: number) => `/api/series/${id}/epub`;
async function keepOnDevice(page: Page, ids: number[]) {
	await page.evaluate(
		async ({ bucket, paths }) => {
			const c = await caches.open(bucket);
			for (const p of paths) await c.put(p, new Response('kept'));
		},
		{ bucket: ENTRIES, paths: ids.map(epubPath) }
	);
}
/** Which of [ids] the device still keeps something of. */
async function keptOnDevice(page: Page, ids: number[]): Promise<number[]> {
	const kept = await page.evaluate(
		async ({ bucket, paths }) => {
			const c = await caches.open(bucket);
			return Promise.all(paths.map(async (p) => (await c.match(p)) !== undefined));
		},
		{ bucket: ENTRIES, paths: ids.map(epubPath) }
	);
	return ids.filter((_, i) => kept[i]);
}

test('the bulk bar: a HIDE nobody answers takes off the device the series it was pressed on, not the ones selected by the time it is given up', async ({
	page
}) => {
	// Nothing reaches the workstation here: the press and the outbox's sends are held.
	const [a, b, c] = [...bulkPair(4), bulkPair(6)[0]];
	expect(new Set([a, b, c]).size).toBe(3);
	await openShelfOf(page, [a, b, c], 'Selection changed');
	await keepOnDevice(page, [a, b, c]);
	const tile = (id: number) =>
		page.locator(`.grid .tile button.open[data-focus-id="series-${id}"]`);
	await page.route(libraryPost('bulk|hide'), () => {});
	try {
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await tile(a).click();
		await tile(b).click();
		await expect(page.getByText('2 SELECTED')).toBeVisible();
		await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		// The POST still out: B let go, C taken.
		await tile(b).click();
		await tile(c).click();
		await expect(tile(b)).toHaveAttribute('aria-pressed', 'false');
		await expect(tile(c)).toHaveAttribute('aria-pressed', 'true');
		await expect
			.poll(async () => (await savesWaiting(page)).sort(), { timeout: ANSWER_MS + 10_000 })
			.toEqual([`save:hide:${a}`, `save:hide:${b}`].sort());
		// The pressed series' copies go with the waiting HIDE; C, selected since, keeps its own.
		await expect.poll(() => keptOnDevice(page, [a, b, c])).toEqual([c]);
		expect([a, b, c].map(hiddenNow)).toEqual([0, 0, 0]);
	} finally {
		for (const id of [a, b, c]) setHidden(id, 0);
	}
});

/** The seed's Work's parts, in order, and its search hit for each (a part, never the Work's own row). */
const workParts = () =>
	sql<{ id: number; title: string }>(
		`SELECT s.id, s.title FROM work_series ws JOIN series s ON s.id = ws.series_id
		WHERE ws.work_id = (SELECT MIN(work_id) FROM work_series) ORDER BY ws.position`
	);
const partHit = (page: Page, title: string) => page.locator('.hit:not(.work)', { hasText: title });

for (const pressed of ['HIDE ALL', 'TAKE OUT'] as const)
	test(`the bulk bar on /search: ${pressed} over one part of a Work, with nobody answering, takes off the device ${pressed === 'HIDE ALL' ? 'every part the page knows' : 'the part pressed alone'}`, async ({
		page
	}) => {
		const parts = workParts();
		expect(parts.length).toBeGreaterThanOrEqual(3);
		const [first] = parts;
		const ids = parts.map((p) => p.id);
		// The Work's name is in every part's title: the search draws each part as a hit.
		await page.goto(`/search?q=${encodeURIComponent(first.title.split(':')[0])}`);
		for (const p of parts) await expect(partHit(page, p.title)).toBeVisible();
		await keepOnDevice(page, ids);
		// Nothing reaches the workstation here: the press and the outbox's sends are held.
		await page.route(libraryPost('hideAll|hideParts'), () => {});
		try {
			await page.getByRole('button', { name: 'SELECT', exact: true }).click();
			await partHit(page, first.title).click();
			await expect(page.locator('.selected-count').first()).toHaveText('1 SELECTED');
			await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
			const sheet = page.getByRole('dialog', { name: 'Hide' });
			await sheet
				.getByRole('button', { name: pressed === 'HIDE ALL' ? /^HIDE ALL/ : /^TAKE OUT/ })
				.click();
			await expect
				.poll(() => savesWaiting(page), { timeout: ANSWER_MS + 10_000 })
				.toEqual([`save:hide:${first.id}`]);
			// At once, before any send: HIDE ALL hides the Work whole, TAKE OUT the part alone.
			await expect
				.poll(() => keptOnDevice(page, ids))
				.toEqual(pressed === 'HIDE ALL' ? [] : ids.slice(1));
			expect(ids.map(hiddenNow)).toEqual(ids.map(() => 0));
		} finally {
			for (const id of ids) setHidden(id, 0);
		}
	});

test('the bulk bar on /search: HIDE ALL put away and another search drawn before it is given up still takes off every part it was pressed over', async ({
	page
}) => {
	const parts = workParts();
	const [first] = parts;
	const ids = parts.map((p) => p.id);
	await page.goto(`/search?q=${encodeURIComponent(first.title.split(':')[0])}`);
	for (const p of parts) await expect(partHit(page, p.title)).toBeVisible();
	await keepOnDevice(page, ids);
	const held = libraryPost('hideAll');
	await page.route(held, () => {});
	try {
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await partHit(page, first.title).click();
		await expect(page.locator('.selected-count').first()).toHaveText('1 SELECTED');
		await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'Hide' });
		const out = page.waitForRequest((r) => r.method() === 'POST' && held(new URL(r.url())));
		await sheet.getByRole('button', { name: /^HIDE ALL/ }).click();
		await out;
		// The POST still out: the sheet put away, and a search that finds none of the parts.
		await sheet.getByRole('button', { name: 'CANCEL', exact: true }).click();
		await expect(sheet).toHaveCount(0);
		const box = page.getByRole('searchbox');
		await box.fill('Isekai');
		await box.press('Enter');
		await page.waitForURL(/[?&]q=Isekai/);
		for (const p of parts) await expect(partHit(page, p.title)).toHaveCount(0);
		await expect
			.poll(() => savesWaiting(page), { timeout: ANSWER_MS + 10_000 })
			.toEqual([`save:hide:${first.id}`]);
		await expect.poll(() => keptOnDevice(page, ids)).toEqual([]);
	} finally {
		for (const id of ids) setHidden(id, 0);
	}
});

test('the bulk bar: SELECT ALL over series the grid never drew, then a HIDE with nobody answering, waits for every one of them', async ({
	page,
	context
}) => {
	const ids = [
		ownSeries('Unseen Selection One'),
		ownSeries('Unseen Selection Two'),
		ownSeries('Unseen Selection Three')
	];
	// A page of two: the third is never drawn, only read by id behind SELECT ALL.
	await context.addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const pages = (u: URL) => u.pathname === '/api/library' && !u.searchParams.has('ids');
	await page.route(pages, (route) =>
		route.request().method() === 'GET' ? route.abort() : route.fallback()
	);
	try {
		await openShelfOfSome(page, ids, 'Unseen selection', 2);
		await page.route(libraryPost('bulk|hide'), () => {});
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await page.getByRole('button', { name: 'SELECT ALL' }).click();
		await expect(page.getByText('3 SELECTED')).toBeVisible();
		await expect(page.locator('.grid .tile')).toHaveCount(2);
		await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		// Taken as not hidden from SELECT ALL's read, the one the page never drew waits too.
		await expect
			.poll(async () => (await savesWaiting(page)).sort(), { timeout: ANSWER_MS + 10_000 })
			.toEqual(ids.map((id) => `save:hide:${id}`).sort());
		expect(ids.map(hiddenNow)).toEqual([0, 0, 0]);
	} finally {
		await context.clearCookies({ name: 'tsundoku_grid_page' });
		for (const id of ids) deleteNow(id);
	}
});

/**
 * The phone app's keeper, keeping nothing: the series screen then lets go of
 * what it keeps of a series hidden, and each `unkeep` is logged. Keeping
 * nothing, the layout's sweep after each screen unkeeps nothing, so the log
 * holds only what the screen's `onhidden` sends. Returns the logged ids.
 */
async function stubKeeper(page: Page): Promise<() => Promise<string[]>> {
	await page.addInitScript(() => {
		const asked: unknown[][] = [];
		(window as unknown as { __keep: unknown[][] }).__keep = asked;
		const meter = {
			limit: 16_000_000_000,
			reserve: 2_000_000_000,
			kept: 0,
			free: 41_000_000_000,
			data: 'no',
			queue: { items: 0, done: 0, network: 'wifi' }
		};
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			keepState: () => JSON.stringify({ ...meter, series: {} }),
			keepList: () => JSON.stringify({ ...meter, series: [] }),
			unkeep: (...a: unknown[]) => {
				asked.push(['unkeep', ...a]);
				return '1';
			},
			holds: () => undefined,
			named: () => undefined
		};
	});
	await withAppBridge(page);
	return () =>
		page.evaluate(() =>
			((window as unknown as { __keep?: unknown[][] }).__keep ?? []).map((a) => String(a[2]))
		);
}

test('the series screen: a TAKE OUT nobody answers, then the next part by its link: the device lets go of the part pressed, not the one shown', async ({
	page
}) => {
	const [p1, p2] = sql<{ id: number }>(
		'SELECT series_id AS id FROM work_series ORDER BY work_id, position LIMIT 2'
	).map((r) => r.id);
	const unkept = await stubKeeper(page);
	const hidePart = (u: URL) =>
		u.pathname === `/series/${p1}` && /^\?\/hidePart(&|$)/.test(u.search);
	try {
		await page.goto(`/series/${p1}`);
		await keepOnDevice(page, [p1, p2]);
		// Nothing reaches the workstation: the press and the outbox's send are held.
		await page.route(hidePart, () => {});
		await aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'Hide' });
		await sheet.getByRole('button', { name: 'TAKE OUT', exact: true }).click();
		// The POST still out: the sheet put away, and the Work's next part opened
		// by its link, which reuses this screen for the other series.
		await sheet.getByRole('button', { name: 'CANCEL', exact: true }).click();
		await expect(sheet).toHaveCount(0);
		await page.locator('a.pn', { hasText: '→' }).click();
		await page.waitForURL((u) => u.pathname === `/series/${p2}`);
		await expect
			.poll(() => savesWaiting(page), { timeout: ANSWER_MS + 10_000 })
			.toEqual([`save:hide:${p1}`]);
		await expect.poll(() => keptOnDevice(page, [p1, p2])).toEqual([p2]);
		await expect.poll(unkept).toEqual([String(p1)]);
		await expect(page).toHaveURL((u) => u.pathname === `/series/${p2}`);
		expect(hiddenNow(p1)).toBe(0);
	} finally {
		setHidden(p1, 0);
	}
});

test('the series screen: a TAKE OUT answered after the next part’s link was followed: the phone lets go of the part pressed, and the reader stays', async ({
	page
}) => {
	// A Work of three of the case's own: TAKE OUT leaves a Work of two, which
	// `dropWork` takes whole (a Work of two would end, and leave its ended row).
	const [a, b, c] = [
		ownSeries('Lantern Ferry One'),
		ownSeries('Lantern Ferry Two'),
		ownSeries('Lantern Ferry Three')
	];
	const work = workOf('Lantern Ferry', [a, b, c]);
	const unkept = await stubKeeper(page);
	const hidePart = (u: URL) => u.pathname === `/series/${a}` && /^\?\/hidePart(&|$)/.test(u.search);
	// The real action answers, with reveal off its redirect to the library's
	// band, but only once the reader has gone to the next part.
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route(hidePart, async (route) => {
		await held;
		await route.continue();
	});
	try {
		await page.goto(`/series/${a}`);
		await aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'Hide' });
		const out = page.waitForRequest((r) => r.method() === 'POST' && hidePart(new URL(r.url())));
		const pressedAt = Date.now();
		await sheet.getByRole('button', { name: 'TAKE OUT', exact: true }).click();
		await out;
		await sheet.getByRole('button', { name: 'CANCEL', exact: true }).click();
		await expect(sheet).toHaveCount(0);
		await page.locator('a.pn', { hasText: '→' }).click();
		await page.waitForURL((u) => u.pathname === `/series/${b}`);
		// Answered before the limit: past it the POST is given up and waits,
		// which is the case above.
		expect(Date.now() - pressedAt).toBeLessThan(ANSWER_MS);
		const answered = page.waitForResponse(
			(r) => r.request().method() === 'POST' && hidePart(new URL(r.url()))
		);
		release();
		await answered;
		// The phone lets go of the part pressed, on the redirect as on a success.
		await expect.poll(unkept).toEqual([String(a)]);
		expect(await savesWaiting(page)).toEqual([]);
		expect(hiddenNow(a)).toBe(1);
		// The redirect is the screen's, and the screen was left: it is not followed.
		await page.waitForTimeout(1_000);
		await expect(page).toHaveURL((u) => u.pathname === `/series/${b}`);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		dropWork(work);
		for (const id of [a, b, c]) deleteNow(id);
	}
});

test('the bulk bar: a FAV answered with an error after the reader left for /search by the bar’s link puts no error page over the search', async ({
	page
}) => {
	const ids = [ownSeries('Quiet Orchard One'), ownSeries('Quiet Orchard Two')];
	const held = libraryPost('bulk');
	// The bytes an action that throws answers. On another screen a success only
	// reads the page again and a failure is not applied; an error draws the
	// error page, so it is the answer that shows whether the screen's part ran.
	let release = () => {};
	const left = new Promise<void>((r) => (release = r));
	await page.route(held, async (route) => {
		await left;
		await route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ type: 'error', error: { message: 'Internal Error' } })
		});
	});
	try {
		await openShelfOf(page, ids, 'Left for the search');
		await selectAll(page, 2);
		const out = page.waitForRequest((r) => r.method() === 'POST' && held(new URL(r.url())));
		const pressedAt = Date.now();
		// FAV can wait (`bulkWaits`), so its answer goes through the guard.
		await bar(page).getByRole('button', { name: 'FAV', exact: true }).click();
		await out;
		// The bar's way to the search, a push: SELECT stays on across it.
		await page.locator('a.to-tick').click();
		await page.waitForURL((u) => u.pathname === '/search');
		// An answer, before the limit: given up at it, nothing reaches `bulkAnswer`.
		expect(Date.now() - pressedAt).toBeLessThan(ANSWER_MS);
		const answered = page.waitForResponse(
			(r) => r.request().method() === 'POST' && held(new URL(r.url()))
		);
		release();
		expect((await answered).status()).toBe(500);
		// The library's `bulkAnswer` would draw the error page within a frame or two.
		await page.waitForTimeout(1_000);
		await expect(errorPage(page)).toHaveCount(0);
		await expect(page).toHaveURL((u) => u.pathname === '/search');
		expect(await savesWaiting(page)).toEqual([]);
		expect(ids.map((id) => stored(id).favourite)).toEqual([0, 0]);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		for (const id of ids) deleteNow(id);
	}
});

for (const pressed of ['HIDE ALL', 'TAKE OUT'] as const)
	test(`the bulk bar on /search: ${pressed} over a part of a Work, then another series ticked in its place before the limit, takes off the device ${pressed === 'HIDE ALL' ? 'the Work pressed' : 'the part pressed'}, not the series ticked since`, async ({
		page
	}) => {
		// All of the case's own, one phrase in every title: the search draws each
		// part and the loose one as a hit of its own.
		const phrase = pressed === 'HIDE ALL' ? 'Velvet Compass' : 'Velvet Lantern';
		const [x, y, z] = [
			ownSeries(`${phrase} North`),
			ownSeries(`${phrase} South`),
			ownSeries(`${phrase} Stray`)
		];
		const work = workOf(phrase, [x, y]);
		const hit = (id: number) =>
			partHit(page, `${phrase} ${id === x ? 'North' : id === y ? 'South' : 'Stray'}`);
		// Nothing reaches the workstation here: the press and the outbox's sends are held.
		const held = libraryPost(pressed === 'HIDE ALL' ? 'hideAll' : 'hideParts');
		await page.route(held, () => {});
		try {
			await page.goto(`/search?q=${encodeURIComponent(phrase)}`);
			for (const id of [x, y, z]) await expect(hit(id)).toBeVisible();
			await keepOnDevice(page, [x, y, z]);
			await page.getByRole('button', { name: 'SELECT', exact: true }).click();
			await hit(x).click();
			await expect(page.locator('.selected-count').first()).toHaveText('1 SELECTED');
			await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
			const sheet = page.getByRole('dialog', { name: 'Hide' });
			const out = page.waitForRequest((r) => r.method() === 'POST' && held(new URL(r.url())));
			await sheet
				.getByRole('button', { name: pressed === 'HIDE ALL' ? /^HIDE ALL/ : /^TAKE OUT/ })
				.click();
			await out;
			await sheet.getByRole('button', { name: 'CANCEL', exact: true }).click();
			await expect(sheet).toHaveCount(0);
			// The POST still out: the part pressed let go, the loose series ticked,
			// outside the Work, so what the selection names now is another series.
			await hit(x).click();
			await hit(z).click();
			await expect(hit(x)).toHaveAttribute('aria-checked', 'false');
			await expect(hit(z)).toHaveAttribute('aria-checked', 'true');
			await expect
				.poll(() => savesWaiting(page), { timeout: ANSWER_MS + 10_000 })
				.toEqual([`save:hide:${x}`]);
			// HIDE ALL takes the Work pressed from the device whole, TAKE OUT the part
			// alone; the loose one ticked since keeps its own either way.
			await expect
				.poll(() => keptOnDevice(page, [x, y, z]))
				.toEqual(pressed === 'HIDE ALL' ? [z] : [y, z]);
			expect([x, y, z].map(hiddenNow)).toEqual([0, 0, 0]);
		} finally {
			await page.unrouteAll({ behavior: 'ignoreErrors' });
			dropWork(work);
			for (const id of [x, y, z]) deleteNow(id);
		}
	});

// ---- The library's sheets, and HIDE ALL on a Work ----------------------------
//
// The library's SeriesSheet, the bulk bar's + SHELF and the series screen's
// HIDE ALL n wait the same way (doc/OFFLINE.md, "Saves on it"). The device
// stays online and only the save's POST goes unanswered: the sheet's own read
// and the pages still load, as when the workstation drops a write.

function putOnShelf(ids: number[], shelf: number) {
	const db = new Database(dbPath);
	try {
		for (const id of ids)
			db.prepare('INSERT INTO collection_series (collection_id, series_id) VALUES (?, ?)').run(
				shelf,
				id
			);
	} finally {
		db.close();
	}
}
/** A shelf holding only [ids], opened: its tiles are the grid's only ones, found by place, not title. */
async function openShelfOf(page: Page, ids: number[], name: string) {
	const shelf = shelfNamed(name);
	putOnShelf(ids, shelf);
	await page.goto(`/?shelf=c:${shelf}`);
	await expect(page.locator('.grid .tile')).toHaveCount(ids.length);
	// Hydrated before the first right-click: one before it opens nothing.
	await page.waitForLoadState('networkidle');
	return shelf;
}
/** [openShelfOf] for a shelf longer than the grid's page: [drawn] of its tiles come first. */
async function openShelfOfSome(page: Page, ids: number[], name: string, drawn: number) {
	const shelf = shelfNamed(name);
	putOnShelf(ids, shelf);
	await page.goto(`/?shelf=c:${shelf}`);
	await expect(page.locator('.grid .tile')).toHaveCount(drawn);
	await page.waitForLoadState('networkidle');
	return shelf;
}
/** The library's long-press sheet on the grid's only tile. */
async function holdOnly(page: Page) {
	const sheet = page.getByRole('dialog');
	// A right-click before hydration opens nothing: asked again until it does.
	await expect(async () => {
		await page.locator('.grid .tile .open').first().click({ button: 'right' });
		await expect(sheet.getByRole('switch')).toBeVisible({ timeout: 2_000 });
	}).toPass({ timeout: 20_000 });
	return sheet;
}
/**
 * The [n]th visible novel in no Work, by id: the library draws each as a tile
 * of its own (a Work's part is drawn as its Work), and no case above takes one.
 */
const looseNovel = (n: number) =>
	sql<{ id: number }>(
		`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind = 'novel'
		AND s.id NOT IN (SELECT series_id FROM work_series) ORDER BY s.id LIMIT 1 OFFSET ?`,
		n
	)[0].id;
/** The library's save actions, at `/`: [names] go unanswered until let go. */
const libraryPost = (names: string) => (u: URL) =>
	u.pathname === '/' && new RegExp(`^\\?/(${names})$`).test(u.search);

test('the library sheet: a rating and FAV the workstation does not answer wait, drawn dashed, and are sent when it answers', async ({
	page
}) => {
	const id = looseNovel(0);
	const before = stored(id);
	const rating = before.rating === 3 ? 5 : 3;
	await openShelfOf(page, [id], 'Sheet rating');
	const lose = libraryPost('rate|favourite');
	await page.route(lose, (route) => route.abort());
	const sheet = await holdOnly(page);
	await sheet.getByRole('button', { name: `Rate ${rating} of 10` }).click();
	await expect(sheet.locator('.lab-top')).toHaveText('WAITING TO SEND');
	await expect(sheet.getByRole('button', { name: `Rate ${rating} of 10` })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await sheet.getByRole('switch').click();
	await expect(sheet.getByRole('switch')).toHaveAttribute(
		'aria-checked',
		String(!before.favourite)
	);
	await expect
		.poll(async () => (await savesWaiting(page)).sort())
		.toEqual([`save:fav:${id}`, `save:rating:${id}`]);
	// The sheet stayed: no error page took the screen.
	await expect(sheet).toBeVisible();
	expect(stored(id)).toEqual(before);
	await page.keyboard.press('Escape');
	// The tile draws the same waiting values, under the same keys.
	const tile = page.locator('.grid .tile').first();
	await expect(tile.getByRole('img')).toHaveAttribute('aria-label', `Rated ${rating} of 10`);
	await page.unroute(lose);
	await expect
		.poll(() => stored(id), { timeout: RETRY_MS * 2 })
		.toEqual({ rating, favourite: before.favourite ? 0 : 1 });
	await expect.poll(() => savesWaiting(page)).toEqual([]);
	await expect(saveBands(page)).toHaveCount(0);
});

test('the library sheet: a HIDE that waits takes the tile off at once, and the next open sends it after the app was closed', async ({
	page,
	context
}) => {
	const [id, beside] = [looseNovel(1), looseNovel(0)];
	await openShelfOf(page, [id, beside], 'Sheet hide');
	await page.route(libraryPost('hide'), (route) => route.abort());
	// The first tile by the shelf's order: whichever it is, the other stays.
	const tiles = page.locator('.grid .tile');
	const sheet = await holdOnly(page);
	const held = Number(
		await sheet.locator('form[action="/?/hide"] input[name="id"]').getAttribute('value')
	);
	expect([id, beside]).toContain(held);
	await sheet.getByRole('button', { name: 'HIDE', exact: true }).click();
	await expect(sheet).toBeHidden();
	await expect(tiles).toHaveCount(1);
	await expect.poll(() => savesWaiting(page)).toEqual([`save:hide:${held}`]);
	expect(hiddenNow(held)).toBe(0);
	await page.close();
	const next = await context.newPage();
	try {
		await next.goto('/settings');
		await expect.poll(() => hiddenNow(held), { timeout: RETRY_MS * 2 }).toBe(1);
		await expect.poll(() => savesWaiting(next)).toEqual([]);
		expect(hiddenNow(held === id ? beside : id)).toBe(0);
	} finally {
		setHidden(held, 0);
	}
});

test('the bulk bar: + SHELF over two series waits as two saves, their chips dashed on the series screen until both are sent', async ({
	page
}) => {
	const ids = [looseNovel(2), looseNovel(3)];
	// Made before the page reads its shelves, so the picker lists it.
	const to = shelfNamed('Bulk to');
	await openShelfOf(page, ids, 'Bulk from');
	const lose = (u: URL) =>
		(u.pathname === '/' && u.search === '?/shelf') ||
		(u.pathname.startsWith('/series/') && u.search === '?/shelf');
	await page.route(lose, (route) => route.abort());
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const t of await page.locator('.grid .tile').all()) await t.click();
	await expect(page.getByText('2 SELECTED')).toBeVisible();
	await page.getByRole('button', { name: '+ SHELF', exact: true }).click();
	await page
		.getByRole('dialog', { name: 'Add to shelf' })
		.getByRole('button', { name: 'BULK TO', exact: true })
		.click();
	await expect
		.poll(async () => (await savesWaiting(page)).sort())
		.toEqual(ids.map((id) => `save:shelf:${id}:${to}`).sort());
	expect(ids.map((id) => onShelf(id, to))).toEqual([false, false]);
	// Each its own one-series request, the chip's field: drawn on, dashed, on the series screen.
	await openAdded(page, ids[1]);
	await expect(chip(page, to)).toHaveAttribute('aria-pressed', 'true');
	await expect(chip(page, to)).toHaveClass(/waits/);
	await page.unroute(lose);
	await expect
		.poll(() => ids.map((id) => onShelf(id, to)), { timeout: RETRY_MS * 2 })
		.toEqual([true, true]);
	await expect(chip(page, to)).not.toHaveClass(/waits/);
	await expect(chip(page, to)).toHaveAttribute('aria-pressed', 'true');
});

test('the series screen: HIDE ALL n waits, leaves for the library, and a Work changed since is refused and told once', async ({
	page
}) => {
	const id = sql<{ id: number }>(
		'SELECT series_id AS id FROM work_series ORDER BY work_id, position LIMIT 1'
	)[0].id;
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/hideWork';
	await page.route(lose, (route) => route.abort());
	await page.goto(`/series/${id}`);
	await aboutPanel(page).getByRole('button', { name: 'HIDE', exact: true }).click();
	await page
		.getByRole('dialog', { name: 'Hide' })
		.getByRole('button', { name: /^HIDE ALL/ })
		.click();
	await expect(page).toHaveURL(/\/$/);
	await expect.poll(() => savesWaiting(page)).toEqual([`save:hide:${id}`]);
	expect(hiddenNow(id)).toBe(0);
	// The Work was made again since: `?/hideWork` answers its `fail(400, { stale })`.
	await page.unroute(lose);
	let asked = 0;
	await page.route(lose, (route) => {
		asked++;
		return route.fulfill({
			json: { type: 'failure', status: 400, data: '[{"message":1,"stale":2},"STALE",true]' }
		});
	});
	const told = saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' });
	await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN/, {
		timeout: RETRY_MS * 2
	});
	expect(asked).toBe(1);
	expect(hiddenNow(id)).toBe(0);
	await told.getByRole('button', { name: 'OK' }).click();
	await expect(told).toHaveCount(0);
	await expect.poll(() => queued(page)).toEqual([]);
	// Told once: nothing is asked again.
	expect(asked).toBe(1);
});

test('the SHELVES sheet: a row and the band’s chip of one shelf replace each other, and only the last is sent', async ({
	page
}) => {
	const id = ratedSolo(3);
	const shelf = shelfNamed('Row and chip', true);
	await openAdded(page, id);
	await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'false');
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf');
	await page.route(lose, (route) => route.abort());
	// The band's chip puts it on: waits.
	await chip(page, shelf).click();
	await expect(chip(page, shelf)).toHaveClass(/waits/);
	// The sheet's row of the same shelf draws it, waiting, and takes it off.
	await page.locator('.added-shelves').getByRole('button', { name: '+ NEW SHELF' }).click();
	const sheet = page.getByRole('dialog', { name: 'Shelves and tags' });
	const row = sheet.getByRole('checkbox', { name: /Row and chip/ });
	await expect(row).toHaveAttribute('aria-checked', 'true');
	await expect(row).toHaveClass(/waits/);
	await row.click();
	await expect(row).toHaveAttribute('aria-checked', 'false');
	await expect(chip(page, shelf)).toHaveAttribute('aria-pressed', 'false');
	// One item for the field, the row's: the chip's was taken back as it left.
	await expect
		.poll(async () =>
			(await queued(page))
				.filter((i) => i.key.startsWith('save:'))
				.map((i) => [i.key, (i as unknown as { body: { on: string } }).body.on])
		)
		.toEqual([[`save:shelf:${id}:${shelf}`, '0']]);
	const sent: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && lose(new URL(r.url()))) sent.push(r.postData() ?? '');
	});
	await page.unroute(lose);
	await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
	expect(onShelf(id, shelf)).toBe(false);
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatch(/name="on"\r\n\r\n0/);
	await expect(row).not.toHaveClass(/waits/);
});

// A list's STATUS: the TRACKING sheet's, one season at a time. The show and its
// seasons' links are this file's own rows; the sign-in is a row too, and
// TSUNDOKU_ANILIST=off keeps every send here from leaving the workstation.

/**
 * A show of two seasons, each linked to an entry of its own, signed in to
 * AniList. [tag] keys its origin, which is unique: a second show made in the
 * same millisecond needs its own.
 */
function linkedShow(tag = String(Date.now())): number {
	const db = new Database(dbPath);
	try {
		const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.now();
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library, cover_key)
					VALUES (?, 'Queue Status Show', 'anime', 'aniyomi', 210, ?, ?, ?, 1, '')`
				)
				.run(root, now, now, `aniyomi:1:/queue-status-${tag}`).lastInsertRowid
		);
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, season, episode_number, added_at, file, bytes, page_count, available, source_url)
			VALUES (?, ?, ?, ?, ?, ?, '', 0, 0, 0, ?)`
		);
		const link = db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at, resolved_at, format, episodes)
			VALUES (?, ?, 1, ?, 'pasted', ?, ?, ?, 'TV', 3)`
		);
		let position = 0;
		for (const s of [1, 2]) {
			for (let e = 1; e <= 3; e++)
				put.run(id, ++position, `Episode ${e}`, s, e, now, `/q/${id}/${s}/${e}`);
			link.run(id, s, 9900 + s, `Queue Status Show ${s}`, now, now);
		}
		db.prepare(
			`INSERT OR REPLACE INTO tracker_accounts (service, user_id, user_name, access_token, signed_in_at)
			VALUES ('anilist', '7', 'e2e', 'e2e-token', ?)`
		).run(now);
		return id;
	} finally {
		db.close();
	}
}
function signOut() {
	const db = new Database(dbPath);
	try {
		db.prepare(`DELETE FROM tracker_accounts WHERE service = 'anilist'`).run();
	} finally {
		db.close();
	}
}
const statusWanted = (id: number) =>
	sql<{ season: number; status: string }>(
		'SELECT season, status FROM season_tracker_sends WHERE series_id = ? ORDER BY season',
		id
	);
/** The TRACKING sheet on [season]'s tab, opened from the line being watched. */
async function trackingOn(page: Page, id: number, season: number) {
	await page.goto(`/series/${id}`);
	await page
		.locator('[data-row="lists"] [data-line="s1"]')
		.getByRole('button', { name: 'EDIT' })
		.click();
	const sheet = page.getByRole('dialog', { name: 'Tracking' });
	await sheet.locator('.tab', { hasText: `S${season}` }).click();
	await expect(sheet.locator('.tab.on .no')).toHaveText(`S${season}`);
	return sheet;
}

test('a list’s STATUS with nobody answering waits for its own season, and is sent to it', async ({
	page
}) => {
	const id = linkedShow();
	try {
		const sheet = await trackingOn(page, id, 2);
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/tracking');
		await page.route(lose, (route) => route.abort());
		const done = sheet.getByRole('button', { name: 'COMPLETED', exact: true });
		await done.click();
		// Pressed and dashed: not stored yet.
		await expect(done).toHaveAttribute('aria-pressed', 'true');
		await expect(done).toHaveClass(/waits/);
		await expect.poll(() => savesWaiting(page)).toEqual([`save:tracking:${id}:2`]);
		await expect(saveBands(page).filter({ hasText: 'LIST STATUS NOT SAVED' })).toContainText(
			'WAITS ON THIS DEVICE'
		);
		expect(statusWanted(id)).toEqual([]);
		// S1's tab draws its own status, not the one waiting for S2.
		await sheet.locator('.tab', { hasText: 'S1' }).click();
		await expect(sheet.getByRole('button', { name: 'COMPLETED', exact: true })).toHaveAttribute(
			'aria-pressed',
			'false'
		);
		await page.unroute(lose);
		await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
		expect(statusWanted(id)).toEqual([{ season: 2, status: 'completed' }]);
	} finally {
		signOut();
		setHidden(id, 1);
	}
});

test('a list’s STATUS that waited for a series hidden since is refused and told, with no title', async ({
	page
}) => {
	const id = linkedShow();
	try {
		const sheet = await trackingOn(page, id, 1);
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/tracking');
		await page.route(lose, (route) => route.abort());
		await sheet.getByRole('button', { name: 'ON HOLD', exact: true }).click();
		await expect.poll(() => savesWaiting(page)).toEqual([`save:tracking:${id}:1`]);
		setHidden(id, 1);
		await page.unroute(lose);
		await page.goto('/settings');
		const told = saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' });
		await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN/, {
			timeout: RETRY_MS * 2
		});
		await expect(told).not.toContainText(/Queue Status Show/i);
		expect(statusWanted(id)).toEqual([]);
		await told.getByRole('button', { name: 'OK' }).click();
		await expect.poll(() => queued(page)).toEqual([]);
	} finally {
		signOut();
		setHidden(id, 1);
	}
});

// SETTINGS kept on the workstation: a library value, one item per value.

const settingRow = (page: Page, label: string) =>
	page.locator('.row', { has: page.locator('.label', { hasText: new RegExp(`^${label}$`) }) });
const storedSetting = (key: string) =>
	sql<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)[0]?.value ?? null;
function unsetSetting(key: string) {
	const db = new Database(dbPath);
	try {
		db.prepare('DELETE FROM settings WHERE key = ?').run(key);
	} finally {
		db.close();
	}
}
const SET = (u: URL) => u.pathname === '/settings' && u.search.startsWith('?/set');

test('a setting the workstation keeps waits with nobody answering, and a second tab sends it', async ({
	page,
	context
}) => {
	unsetSetting('anime_download_quality');
	try {
		await page.goto('/settings');
		const at = settingRow(page, 'EPISODES AT');
		await expect(at.getByRole('button', { name: '1080P' })).toHaveAttribute('aria-pressed', 'true');
		await page.route(SET, (route) => route.abort());
		await at.getByRole('button', { name: '720P' }).click();
		// Pressed and dashed: not stored yet.
		await expect(at.getByRole('button', { name: '720P' })).toHaveAttribute('aria-pressed', 'true');
		await expect(at.getByRole('button', { name: '720P' })).toHaveClass(/waits/);
		await expect.poll(() => savesWaiting(page)).toEqual(['save:setting:dl.quality']);
		await expect(saveBands(page).filter({ hasText: 'SETTING NOT SAVED' })).toContainText(
			'WAITS ON THIS DEVICE'
		);
		expect(storedSetting('anime_download_quality')).toBeNull();
		// Reloaded, the page draws what waits, not what is stored.
		await page.reload();
		await expect(settingRow(page, 'EPISODES AT').getByRole('button', { name: '720P' })).toHaveClass(
			/waits/
		);
		// The other tab still reaches the workstation: its outbox sends it.
		const other = await context.newPage();
		await other.goto('/settings');
		await expect
			.poll(() => storedSetting('anime_download_quality'), { timeout: RETRY_MS * 2 })
			.toMatch(/720/);
		await expect(
			settingRow(page, 'EPISODES AT').getByRole('button', { name: '720P' })
		).not.toHaveClass(/waits/);
		await expect(
			settingRow(page, 'EPISODES AT').getByRole('button', { name: '720P' })
		).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await other.close();
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		unsetSetting('anime_download_quality');
	}
});

test('a setting refused after it waited is told on a band of its own, not as a series’ change', async ({
	page
}) => {
	unsetSetting('anime_download_quality');
	try {
		await page.goto('/settings');
		const at = settingRow(page, 'EPISODES AT');
		await page.route(SET, (route) => route.abort());
		await at.getByRole('button', { name: '360P' }).click();
		await expect.poll(() => savesWaiting(page)).toEqual(['save:setting:dl.quality']);
		// The workstation answers the send with an action's fail(400).
		await page.unroute(SET);
		await page.route(SET, (route) =>
			route.fulfill({
				status: 200,
				json: { type: 'failure', status: 400, data: '[{"message":1},"dl.quality can\'t be that"]' }
			})
		);
		await page.goto('/settings');
		const told = saveBands(page).filter({ hasText: 'SETTING NOT SAVED' });
		await expect(told).toHaveText(/1 SETTING NOT SAVED · THE WORKSTATION REFUSED IT/, {
			timeout: RETRY_MS * 2
		});
		await expect(saveBands(page).filter({ hasText: 'CHANGE NOT SAVED' })).toHaveCount(0);
		expect(storedSetting('anime_download_quality')).toBeNull();
		await expect(
			settingRow(page, 'EPISODES AT').getByRole('button', { name: '1080P' })
		).toHaveAttribute('aria-pressed', 'true');
		await told.getByRole('button', { name: 'OK' }).click();
		await expect(told).toHaveCount(0);
		await expect.poll(() => queued(page)).toEqual([]);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		unsetSetting('anime_download_quality');
	}
});

test('another device’s setting set from here waits with nobody answering, and goes to that device', async ({
	page
}) => {
	const id = 'e2e0aaaa-0000-4000-8000-00000000cafe';
	const db = new Database(dbPath);
	try {
		db.prepare(
			`INSERT OR REPLACE INTO devices (id, kind, label, seen_at, settings) VALUES (?, 'phone', 'Queue Phone', ?, '{}')`
		).run(id, Date.now());
	} finally {
		db.close();
	}
	const kept = () =>
		JSON.parse(
			sql<{ settings: string }>('SELECT settings FROM devices WHERE id = ?', id)[0].settings
		) as Record<string, { v: unknown }>;
	const DEVICE = (u: URL) => u.pathname === '/settings' && u.search.startsWith('?/device');
	try {
		await page.goto('/settings');
		await page
			.locator('.row.device', { has: page.locator('.name', { hasText: /^Queue Phone$/ }) })
			.getByRole('button', { name: 'SHOW', exact: true })
			.click();
		await expect(page.locator('.topband.stays')).toBeVisible();
		const spreads = settingRow(page, 'SPREADS');
		await expect(spreads.getByRole('button', { name: 'OFF' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await page.route(DEVICE, (route) => route.abort());
		await spreads.getByRole('button', { name: 'ON' }).click();
		// That device's value, drawn pressed and dashed here; this device's own is untouched.
		await expect(spreads.getByRole('button', { name: 'ON' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await expect(spreads.getByRole('button', { name: 'ON' })).toHaveClass(/waits/);
		await expect
			.poll(() => savesWaiting(page))
			.toEqual([`save:setting:${id}:tsundoku.reader.spreads`]);
		expect(kept()['tsundoku.reader.spreads']).toBeUndefined();
		expect(await page.evaluate(() => localStorage.getItem('tsundoku.reader.spreads'))).not.toBe(
			'true'
		);
		await page.unroute(DEVICE);
		await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
		expect(kept()['tsundoku.reader.spreads']?.v).toBe(true);
		await expect(spreads.getByRole('button', { name: 'ON' })).not.toHaveClass(/waits/);
		await expect(spreads.getByRole('button', { name: 'ON' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		const d = new Database(dbPath);
		try {
			d.prepare('DELETE FROM devices WHERE id = ?').run(id);
		} finally {
			d.close();
		}
	}
});

test('+ NEW SHELF with nobody answering, at each of its three doors, leaves nothing waiting and makes no shelf', async ({
	page
}) => {
	const shelves = () => sql<{ n: number }>('SELECT COUNT(*) AS n FROM collections')[0].n;
	const before = shelves();
	const nameOf = (door: string) => `Never waits ${door}`;
	const made = (door: string) =>
		sql('SELECT 1 FROM collections WHERE name = ?', nameOf(door)).length > 0;
	// The series screen: its band's + NEW SHELF opens the EDIT sheet on the name.
	const id = ratedSolo(4);
	await openAdded(page, id);
	const series = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf');
	await page.route(series, (route) => route.abort());
	await page.locator('.added-shelves').getByRole('button', { name: '+ NEW SHELF' }).click();
	const edit = page.getByRole('dialog', { name: 'Shelves and tags' });
	await edit.getByRole('textbox', { name: 'New shelf name' }).fill(nameOf('edit'));
	const asked = page.waitForRequest((r) => r.method() === 'POST' && series(new URL(r.url())));
	await edit.getByRole('button', { name: 'ADD' }).click();
	await asked;
	// It keeps its failure, as a press nobody answered does (SvelteKit's error
	// page): settled, and not taken onto the outbox.
	await expect(page.locator('section.error')).toBeVisible();
	await page.unroute(series);
	expect(await savesWaiting(page)).toEqual([]);
	// The library's sheet: its + after the name.
	const novel = looseNovel(2);
	await openShelfOf(page, [novel], 'New shelf door');
	const shelf = libraryPost('shelf');
	await page.route(shelf, (route) => route.abort());
	const sheet = await holdOnly(page);
	await sheet.getByRole('button', { name: '+ ADD' }).click();
	await sheet.getByRole('textbox', { name: 'New shelf name' }).fill(nameOf('sheet'));
	const asked2 = page.waitForRequest((r) => r.method() === 'POST' && shelf(new URL(r.url())));
	// Settled, it reads the sheet's series again: a press taken onto the outbox would not.
	const reread = page.waitForRequest(
		(r) => r.method() === 'GET' && new URL(r.url()).pathname === `/api/series/${novel}`
	);
	await sheet.locator('form.new-shelf').getByRole('button', { name: '+' }).click();
	await asked2;
	await reread;
	await page.unroute(shelf);
	expect(await savesWaiting(page)).toEqual([]);
	// The library's own NEW SHELF sheet (`?new=shelf`).
	const newShelf = libraryPost('newShelf');
	await page.goto('/?new=shelf');
	await page.route(newShelf, (route) => route.abort());
	const own = page.getByRole('dialog', { name: 'New shelf' });
	await own.getByRole('textbox', { name: 'Shelf name' }).fill(nameOf('library'));
	const asked3 = page.waitForRequest((r) => r.method() === 'POST' && newShelf(new URL(r.url())));
	await own.getByRole('textbox', { name: 'Shelf name' }).press('Enter');
	await asked3;
	await expect(page.locator('section.error')).toBeVisible();
	await page.unroute(newShelf);
	// Nothing waits, so nothing is sent at the next open: no shelf is made, at any door.
	expect(await savesWaiting(page)).toEqual([]);
	await page.goto('/settings');
	await expect.poll(() => queued(page)).toEqual([]);
	for (const door of ['edit', 'sheet', 'library']) expect(made(door)).toBe(false);
	// The one shelf more is the one this case put the novel on, made on the file.
	expect(shelves()).toBe(before + 1);
});

/** A press that got no answer and could not wait: said beside its control (`lostWords`). */
const NOT_SAVED = 'NOT SAVED · THE WORKSTATION DID NOT ANSWER';

test('incognito, a setting the workstation keeps cannot wait: offline its rows dim and say so, and a press nobody answered leaves nothing and no error page, and says so', async ({
	page,
	context
}) => {
	unsetSetting('anime_download_quality');
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	try {
		await page.goto('/settings');
		const at = settingRow(page, 'EPISODES AT');
		await expect(at.getByRole('button', { name: '1080P' })).toHaveAttribute('aria-pressed', 'true');
		// The workstation answers nothing: the press can't wait, and the page is not read again.
		await page.route(SET, (route) => route.abort());
		// The page's data too: a read of the page now would put the error page up.
		const DATA = (u: URL) => u.pathname === '/settings/__data.json';
		await page.route(DATA, (route) => route.abort());
		const asked = page.waitForRequest((r) => r.method() === 'POST' && SET(new URL(r.url())));
		await at.getByRole('button', { name: '720P' }).click();
		await asked;
		await expect(at.getByRole('button', { name: '720P' })).toBeVisible();
		// Nothing kept and nothing to send: the row says so, as no band would.
		await expect(at.locator('.scope .lost')).toHaveText(NOT_SAVED);
		await expect(page.locator('section.error')).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(storedSetting('anime_download_quality')).toBeNull();
		await page.unroute(SET);
		await page.unroute(DATA);
		// Offline, the rows that can't wait are dimmed, as before anything could wait.
		await context.setOffline(true);
		try {
			await expect(page.locator('.topband')).toContainText(
				"'S ROWS STILL CHANGE, AND REACH THE WORKSTATION WHEN IT'S BACK"
			);
			await expect(at).toHaveClass(/dim/);
			await expect(at.locator('.scope .sa')).toHaveText('○ ALL DEVICES · NEEDS THE WORKSTATION');
			await expect(at.getByRole('button', { name: '720P' })).toBeDisabled();
		} finally {
			await context.setOffline(false);
		}
	} finally {
		await context.clearCookies({ name: 'tsundoku_incognito' });
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		unsetSetting('anime_download_quality');
	}
});

test('reveal on, a setting press nobody answered cannot wait either: its row says so, and the next press takes the word back', async ({
	page
}) => {
	unsetSetting('anime_download_quality');
	try {
		await command(page, '/reveal');
		await page.goto('/settings');
		const at = settingRow(page, 'EPISODES AT');
		await expect(at.getByRole('button', { name: '1080P' })).toHaveAttribute('aria-pressed', 'true');
		await page.route(SET, (route) => route.abort());
		const DATA = (u: URL) => u.pathname === '/settings/__data.json';
		await page.route(DATA, (route) => route.abort());
		const asked = page.waitForRequest((r) => r.method() === 'POST' && SET(new URL(r.url())));
		await at.getByRole('button', { name: '720P' }).click();
		await asked;
		await expect(at.locator('.scope .lost')).toHaveText(NOT_SAVED);
		await expect(page.locator('section.error')).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(storedSetting('anime_download_quality')).toBeNull();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		// Answered this time: stored, and the word for the lost press goes.
		await at.getByRole('button', { name: '720P' }).click();
		await expect.poll(() => storedSetting('anime_download_quality')).not.toBeNull();
		await expect(at.locator('.scope .lost')).toHaveCount(0);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		unsetSetting('anime_download_quality');
	}
});

/** A Work of these series, in this order; gone with `dropWork`. */
function workOf(name: string, ids: number[]): number {
	const db = new Database(dbPath);
	try {
		const work = ownId();
		db.prepare(`INSERT INTO works (id, name, created_at, order_mode) VALUES (?, ?, ?, 'hand')`).run(
			work,
			name,
			Date.now()
		);
		const put = db.prepare(
			'INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)'
		);
		ids.forEach((id, n) => put.run(work, id, n + 1));
		return work;
	} finally {
		db.close();
	}
}
/** The Work, and the ended row its delete leaves (`work_ended_kept`). */
function dropWork(work: number) {
	const db = new Database(dbPath);
	try {
		const row = db.prepare('SELECT name, created_at AS made FROM works WHERE id = ?').get(work) as
			{ name: string; made: number } | undefined;
		db.prepare('DELETE FROM work_series WHERE work_id = ?').run(work);
		db.prepare('DELETE FROM works WHERE id = ?').run(work);
		if (row)
			db.prepare('DELETE FROM works_ended WHERE created_at = ? AND name = ?').run(
				row.made,
				row.name
			);
	} finally {
		db.close();
	}
}

test('incognito, a list’s STATUS cannot wait: offline it is off and the line offers OPEN ↗, and a tap nobody answered leaves nothing and no error page, and says so under STATUS and on the season’s line', async ({
	page,
	context
}) => {
	const id = linkedShow();
	// The next part of a Work with it: another series this screen opens in-page.
	const other = linkedShow(`next-${id}`);
	const work = workOf('Queue Status Run', [id, other]);
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	try {
		const sheet = await trackingOn(page, id, 2);
		const done = sheet.getByRole('button', { name: 'COMPLETED', exact: true });
		await expect(done).toBeEnabled();
		// The workstation out: nothing may wait, so STATUS is off, as before anything could.
		await context.setOffline(true);
		try {
			await expect(done).toBeDisabled();
		} finally {
			await context.setOffline(false);
		}
		await expect(done).toBeEnabled();
		// Nobody answers the tap, nor a read of the page: it can't wait, and
		// SvelteKit's `update` is not let put the error page up.
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/tracking');
		const DATA = (u: URL) => u.pathname === `/series/${id}/__data.json`;
		await page.route(lose, (route) => route.abort());
		await page.route(DATA, (route) => route.abort());
		const asked = page.waitForRequest((r) => r.method() === 'POST' && lose(new URL(r.url())));
		const failed = page.waitForEvent('requestfailed', (r) => lose(new URL(r.url())));
		await done.click();
		await asked;
		await failed;
		await expect(sheet).toBeVisible();
		// Under STATUS, the sheet says the tap was not saved; nothing will send it.
		await expect(sheet.getByRole('status')).toHaveText(NOT_SAVED);
		await expect(done).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('section.error')).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(statusWanted(id)).toEqual([]);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await sheet.getByRole('button', { name: 'DONE' }).click();
		// The sheet closed, the row says it on the season tapped (S2's tab), not
		// on S1, where EDIT was pressed and the show is being watched.
		const line = (n: number) => page.locator(`[data-row="lists"] [data-line="s${n}"]`);
		await expect(sheet).toBeHidden();
		await expect(line(2).getByRole('status')).toBeVisible();
		await expect(line(2).getByRole('status')).toHaveText(NOT_SAVED);
		await expect(line(1).getByRole('status')).toHaveCount(0);
		// Offline, the line keeps no EDIT: OPEN ↗, as at the base.
		await context.setOffline(true);
		try {
			const s1 = page.locator('[data-row="lists"] [data-line="s1"]');
			await expect(s1.getByRole('link', { name: 'OPEN ↗' })).toBeVisible();
			await expect(s1.getByRole('button', { name: 'EDIT' })).toHaveCount(0);
			// S2 has no EDIT either, and still says it: the word is the season's, not EDIT's.
			await expect(line(2).getByRole('link', { name: 'OPEN ↗' })).toBeVisible();
			await expect(line(2).getByRole('button', { name: 'EDIT' })).toHaveCount(0);
			await expect(line(2).getByRole('status')).toHaveText(NOT_SAVED);
		} finally {
			await context.setOffline(false);
		}
		await expect(page.locator('section.error')).toHaveCount(0);
		// The Work's next part by its link reuses this screen: the word is this
		// series', and does not follow to the other's S2.
		await page.locator('a.pn', { hasText: '→' }).click();
		await page.waitForURL((u) => u.pathname === `/series/${other}`);
		// Only the next part has a part before it.
		await expect(page.locator('a.pn', { hasText: '←' })).toBeVisible();
		await expect(line(2)).toBeVisible();
		await expect(line(2).getByRole('status')).toHaveCount(0);
		await expect(page.getByText(NOT_SAVED)).toHaveCount(0);
		// And back: this tab still knows the tap was lost, until STATUS is tapped again.
		await page.locator('a.pn', { hasText: '←' }).click();
		await page.waitForURL((u) => u.pathname === `/series/${id}`);
		await expect(page.locator('a.pn', { hasText: '→' })).toBeVisible();
		await expect(line(2).getByRole('status')).toHaveText(NOT_SAVED);
		await expect(line(1).getByRole('status')).toHaveCount(0);
		await expect(page.locator('section.error')).toHaveCount(0);
	} finally {
		await context.clearCookies({ name: 'tsundoku_incognito' });
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		dropWork(work);
		signOut();
		setHidden(id, 1);
		setHidden(other, 1);
	}
});

test('the library sheet stays open when a waiting FAV is replaced with the workstation out, and only the last is sent', async ({
	page
}) => {
	const id = looseNovel(0);
	const db = new Database(dbPath);
	try {
		db.prepare('UPDATE series SET favourite = 0 WHERE id = ?').run(id);
	} finally {
		db.close();
	}
	await openShelfOf(page, [id], 'Fav twice');
	const sheet = await holdOnly(page);
	// Read with the workstation up; now it answers nothing, the sheet's read included.
	const fav = libraryPost('favourite');
	const READ = (u: URL) => u.pathname.startsWith('/api/series/');
	await page.route(fav, (route) => route.abort());
	await page.route(READ, (route) => route.abort());
	const toggle = sheet.getByRole('switch');
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	await expect.poll(() => savesWaiting(page)).toEqual([`save:fav:${id}`]);
	// The second press takes the first item back as it leaves: the sheet must not read then.
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	await expect
		.poll(async () =>
			(await queued(page))
				.filter((i) => i.key.startsWith('save:'))
				.map((i) => [i.key, (i as unknown as { body: { on: string } }).body.on])
		)
		.toEqual([[`save:fav:${id}`, '0']]);
	await expect(sheet).toBeVisible();
	await expect(toggle).toBeVisible();
	const sent: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && fav(new URL(r.url()))) sent.push(r.postData() ?? '');
	});
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatch(/name="on"\r\n\r\n0/);
	expect(stored(id).favourite).toBe(0);
	await expect(sheet).toBeVisible();
});

// The readers' rating and FAV: the series screen's keys, posted to its
// actions, so a value set in a reader and one set on the series screen
// offline are one waiting item.

const seriesNamed = (title: string) =>
	sql<{ id: number }>('SELECT id FROM series WHERE title = ?', title)[0].id;
const lastEntryOf = (id: number) =>
	sql<{ id: number }>(
		'SELECT id FROM entries WHERE series_id = ? ORDER BY position DESC LIMIT 1',
		id
	)[0].id;
/** What a waiting save posts, read from the device: its fields, by the screens' key. */
const waitingFields = async (page: Page) =>
	Object.fromEntries(
		(await queued(page))
			.filter((i) => i.key.startsWith('save:') && !i.refused)
			.map((i) => [i.key, (i as unknown as { body: Record<string, string> }).body])
	);
/** Every POST [page] makes to [match], by its form's fields. */
function postsTo(page: Page, match: (u: URL) => boolean) {
	const sent: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && match(new URL(r.url()))) sent.push(r.postData() ?? '');
	});
	return sent;
}
/** The image reader's end page of the series' last chapter, where it is rated. */
async function endOf(page: Page, id: number) {
	await page.goto(`/read/${lastEntryOf(id)}?p=last`);
	await readerReady(page);
	await page.waitForLoadState('networkidle');
	const end = page.locator('[data-end-page]');
	const vp = page.viewportSize()!;
	await expect(async () => {
		// A manga reads right to left: forward is a tap on the left.
		if (!(await end.isVisible())) await page.touchscreen.tap(vp.width * 0.05, vp.height / 2);
		await expect(end.locator('.rate-block')).toBeVisible({ timeout: 2_000 });
	}).toPass();
	return end;
}
const endLabel = (end: ReturnType<Page['locator']>) => end.locator('.rate-block .lab-top');

test('the image reader: a rating and FAV made offline wait, WAITING TO SEND on the end page, and are sent when it is back online', async ({
	page,
	context
}) => {
	const id = seriesNamed('Sousou no Frieren');
	const was = stored(id);
	const end = await endOf(page, id);
	const rating = was.rating === 6 ? 5 : 6;
	await context.setOffline(true);
	await end.getByRole('button', { name: `Rate ${rating} of 10` }).click();
	await end.getByRole('switch').click();
	await expect(end.getByRole('switch')).toHaveAttribute('aria-checked', String(!was.favourite));
	await expect
		.poll(() => waitingFields(page))
		.toEqual({
			[`save:rating:${id}`]: { rating: String(rating) },
			[`save:fav:${id}`]: { on: was.favourite ? '0' : '1' }
		});
	await expect(endLabel(page.locator('[data-end-page]'))).toHaveText('WAITING TO SEND');
	await expect(end.locator('.rate-block .num')).toHaveText(String(rating));
	await expect(end.locator('.track.waits')).toHaveCount(1);
	expect(stored(id)).toEqual(was);
	await context.setOffline(false);
	await expect
		.poll(() => stored(id), { timeout: RETRY_MS * 2 })
		.toEqual({ rating, favourite: was.favourite ? 0 : 1 });
	await expect.poll(() => savesWaiting(page)).toEqual([]);
	// Sent: the end page draws the stored value, unmarked.
	await expect(endLabel(end)).not.toHaveText('WAITING TO SEND');
	await expect(end.locator('.rate-block .num')).toHaveText(String(rating));
	await expect(end.locator('.track.waits')).toHaveCount(0);
	await expect(end.getByRole('switch')).toHaveAttribute('aria-checked', String(!was.favourite));
});

test('the image reader’s rating, only its POST lost, is one item with the series screen’s: a second tab’s rating replaces it, and only that is sent', async ({
	page,
	context
}) => {
	const id = seriesNamed('Drawing: Saikyou Mangaka wa Oekaki Skill de Isekai Musou Suru');
	const was = stored(id);
	const [first, last] = was.rating === 3 ? [4, 9] : [3, 9];
	const end = await endOf(page, id);
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/rate';
	await page.route(lose, (route) => route.abort());
	await end.getByRole('button', { name: `Rate ${first} of 10` }).click();
	await expect
		.poll(() => waitingFields(page))
		.toEqual({ [`save:rating:${id}`]: { rating: String(first) } });
	await expect(endLabel(end)).toHaveText('WAITING TO SEND');
	expect(await page.evaluate(() => navigator.onLine)).toBe(true);
	const other = await context.newPage();
	await other.route(lose, (route) => route.abort());
	await other.goto(`/series/${id}`);
	await other.waitForLoadState('networkidle');
	await expect(aboutPanel(other).getByRole('button', { name: /^FAV/ })).toBeVisible();
	await aboutPanel(other)
		.getByRole('button', { name: `Rate ${last} of 10` })
		.click();
	await expect
		.poll(() => waitingFields(other))
		.toEqual({ [`save:rating:${id}`]: { rating: String(last) } });
	const sent = [...[page, other].map((p) => postsTo(p, lose))];
	await page.unroute(lose);
	await other.unroute(lose);
	await expect.poll(() => stored(id).rating, { timeout: RETRY_MS * 2 }).toBe(last);
	await expect.poll(() => savesWaiting(page)).toEqual([]);
	expect(sent.flat()).toHaveLength(1);
	expect(sent.flat()[0]).toMatch(new RegExp(`name="rating"\\r\\n\\r\\n${last}\\r\\n`));
	// The reader, read again once it went, draws what the workstation has.
	await expect(end.locator('.rate-block .num')).toHaveText(String(last));
	await expect(endLabel(end)).not.toHaveText('WAITING TO SEND');
	await other.close();
});

test('the text reader: FAV made offline waits, and the next open sends it after the app was closed', async ({
	page,
	context
}) => {
	const id = seriesNamed('Honzuki no Gekokujou');
	const was = stored(id).favourite;
	await page.goto(`/read/${firstEntry('Honzuki no Gekokujou')}`);
	await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
	await page.waitForLoadState('networkidle');
	const fav = page.locator('header button.fav');
	await expect(async () => {
		const v = page.viewportSize()!;
		if (!(await fav.isVisible())) await page.mouse.click(v.width / 2, 30);
		await expect(fav).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await context.setOffline(true);
	await fav.click();
	await expect(fav).toHaveAttribute('aria-pressed', String(!was));
	await expect(fav).toHaveClass(/waits/);
	await expect
		.poll(() => waitingFields(page))
		.toEqual({ [`save:fav:${id}`]: { on: was ? '0' : '1' } });
	await page.close();
	await context.setOffline(false);
	const next = await context.newPage();
	await next.goto('/settings');
	await expect.poll(() => stored(id).favourite, { timeout: RETRY_MS * 2 }).toBe(was ? 0 : 1);
	await expect.poll(() => savesWaiting(next)).toEqual([]);
});

test('a rating from the reader refused after it waited is told by the next screen out of the reader, once', async ({
	page,
	context
}) => {
	const id = seriesNamed('Dungeon Meshi');
	const was = stored(id);
	const rating = was.rating === 2 ? 1 : 2;
	const end = await endOf(page, id);
	await context.setOffline(true);
	await end.getByRole('button', { name: `Rate ${rating} of 10` }).click();
	await expect(endLabel(end)).toHaveText('WAITING TO SEND');
	// The workstation answers the resend as for a series deleted or hidden since.
	const rate = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/rate';
	await page.route(rate, (route) => route.fulfill({ status: 404, body: '' }));
	await context.setOffline(false);
	await expect
		.poll(async () => (await queued(page)).map((i) => [i.key, i.refused]), {
			timeout: RETRY_MS * 2
		})
		.toEqual([[`save:rating:${id}`, 'gone']]);
	// The reader has no band: the refusal waits on the device to be told.
	await expect(saveBands(page)).toHaveCount(0);
	await page.unroute(rate);
	await page.goto('/');
	const told = saveBands(page).filter({ hasText: 'NOT SAVED · THE SERIES IS GONE OR HIDDEN' });
	await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN/);
	await told.getByRole('button', { name: 'OK' }).click();
	await expect(told).toHaveCount(0);
	await expect.poll(() => queued(page)).toEqual([]);
	expect(stored(id)).toEqual(was);
});

test('incognito, the reader’s rating with no answer leaves nothing waiting and says NOT SAVED', async ({
	page,
	context
}) => {
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	const id = seriesNamed('Sousou no Frieren');
	const was = stored(id);
	const rating = was.rating === 4 ? 3 : 4;
	const end = await endOf(page, id);
	const rate = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/rate';
	const sent = postsTo(page, rate);
	await page.route(rate, (route) => route.abort());
	await end.getByRole('button', { name: `Rate ${rating} of 10` }).click();
	await expect(endLabel(end)).toHaveText('NOT SAVED');
	// Pressed, and not dropped: the POST left, and nothing was kept.
	expect(sent).toHaveLength(1);
	await page.waitForTimeout(300);
	expect(await queued(page)).toEqual([]);
	expect(stored(id)).toEqual(was);
	await context.clearCookies({ name: 'tsundoku_incognito' });
});

// The readers' REMEMBER: the image reader's DIRECTION and a novel's LAYOUT
// write one column through the series screen's `?/direction`, so they wait
// under one key, `direction:<series>`; a book of text's DIRECTION writes
// another through the reader's own `?/textDirection`, `text-direction:<series>`.

/** The first visible manga the seed leaves on its kind's direction, R→L, and its first chapter. */
const rtlManga = () =>
	sql<{ id: number; entry: number }>(
		`SELECT s.id, (SELECT e.id FROM entries e WHERE e.series_id = s.id ORDER BY e.position LIMIT 1)
		AS entry FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind = 'manga' AND s.direction IS NULL
		ORDER BY s.id LIMIT 1`
	)[0];
type Directions = { direction: string | null; text_direction: string | null };
const directions = (id: number) =>
	sql<Directions>('SELECT direction, text_direction FROM series WHERE id = ?', id)[0];
/** Put a series' two columns back as they were: `endOf` reads on by a tap on the left. */
function setDirections(id: number, v: Directions) {
	const db = new Database(dbPath);
	try {
		db.prepare('UPDATE series SET direction = ?, text_direction = ? WHERE id = ?').run(
			v.direction,
			v.text_direction,
			id
		);
	} finally {
		db.close();
	}
}
const readingSheet = (page: Page) => page.getByRole('dialog', { name: 'Reading settings' });
/** The waiting mark on a note: Index's text tag, its underline dashed. */
const marked = (note: ReturnType<Page['locator']>) =>
	note.evaluate((el) => {
		const s = getComputedStyle(el);
		return s.textDecorationLine.includes('underline') && s.textDecorationStyle === 'dashed';
	});
/** The image reader's READING sheet, from the controls' cell, which starts with the mode. */
async function imageSheet(page: Page, mode: string) {
	await controls(page);
	await page.getByRole('button', { name: new RegExp(`${mode} · FIT SCREEN`) }).click();
	await expect(readingSheet(page)).toBeVisible();
	return readingSheet(page);
}
/** The text reader, open on [entry] with its text drawn. */
async function openText(page: Page, entry: number) {
	await page.goto(`/read/${entry}`);
	await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
	await page.waitForLoadState('networkidle');
}
/** The text reader's READING sheet: the top margin brings the controls, and its cell opens it. */
async function textSheet(page: Page, cell: RegExp) {
	const button = page.getByRole('button', { name: cell });
	await expect(async () => {
		const v = page.viewportSize()!;
		if (!(await button.isVisible())) await page.mouse.click(v.width / 2, 30);
		await expect(button).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await button.click();
	await expect(readingSheet(page)).toBeVisible();
	return readingSheet(page);
}
const rememberButtons = (sheet: ReturnType<Page['locator']>, names: string) =>
	sheet.getByRole('button', { name: new RegExp(`^REMEMBER (${names})$`) });

test('the image reader: REMEMBER on DIRECTION made offline waits, its note marked, and is sent and read back on the next open', async ({
	page,
	context
}) => {
	const { id, entry } = rtlManga();
	const was = directions(id);
	try {
		await readAt(page, entry, 1);
		let sheet = await imageSheet(page, 'R→L');
		await expect(sheet.getByText('SERIES DEFAULT R→L')).toBeVisible();
		expect(await marked(sheet.getByText('SERIES DEFAULT R→L'))).toBe(false);
		await context.setOffline(true);
		await sheet.getByRole('radio', { name: 'L→R' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER L→R' }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [`save:direction:${id}`]: { direction: 'ltr' } });
		const note = sheet.getByText('SERIES DEFAULT L→R');
		await expect(note).toBeInViewport();
		await expect.poll(() => marked(note)).toBe(true);
		await expect(rememberButtons(sheet, 'R→L|L→R|VERTICAL')).toHaveCount(0);
		expect(directions(id)).toEqual(was);
		await context.setOffline(false);
		await expect.poll(() => directions(id).direction, { timeout: RETRY_MS * 2 }).toBe('ltr');
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		// Sent: the reader was read again, and the note draws the stored value, unmarked.
		await expect.poll(() => marked(note)).toBe(false);
		await expect(note).toBeVisible();
		// The next open reads in it, and says so plainly.
		await page.reload();
		await readerReady(page);
		sheet = await imageSheet(page, 'L→R');
		await expect(sheet.getByText('SERIES DEFAULT L→R')).toBeVisible();
		expect(await marked(sheet.getByText('SERIES DEFAULT L→R'))).toBe(false);
		await expect(rememberButtons(sheet, 'R→L|L→R|VERTICAL')).toHaveCount(0);
	} finally {
		setDirections(id, was);
	}
});

test('the text reader: REMEMBER on DIRECTION and on LAYOUT made offline wait as two items, each note marked, and are sent and read back on the next open', async ({
	page,
	context
}) => {
	const id = seriesNamed('Honzuki no Gekokujou');
	const was = directions(id);
	try {
		await openText(page, firstEntry('Honzuki no Gekokujou'));
		const sheet = await textSheet(page, /^PAGED · /);
		await expect(sheet.getByText('SERIES DEFAULT PAGED')).toBeVisible();
		await expect(sheet.getByText('SERIES DEFAULT L→R')).toBeVisible();
		await context.setOffline(true);
		// DIRECTION first: SCROLL dims its row, whose note then says PAGED ONLY.
		await sheet.getByRole('radio', { name: 'R→L' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER R→L' }).click();
		const direction = sheet.getByText('SERIES DEFAULT R→L');
		await expect(direction).toBeInViewport();
		await expect.poll(() => marked(direction)).toBe(true);
		expect(await marked(sheet.getByText('SERIES DEFAULT PAGED'))).toBe(false);
		await sheet.getByRole('radio', { name: 'SCROLL' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER SCROLL' }).click();
		const layout = sheet.getByText('SERIES DEFAULT SCROLL');
		await expect(layout).toBeInViewport();
		await expect.poll(() => marked(layout)).toBe(true);
		await expect
			.poll(() => waitingFields(page))
			.toEqual({
				[`save:text-direction:${id}`]: { direction: 'rtl' },
				[`save:direction:${id}`]: { direction: 'scroll' }
			});
		expect(directions(id)).toEqual(was);
		await context.setOffline(false);
		await expect
			.poll(() => directions(id), { timeout: RETRY_MS * 2 })
			.toEqual({ direction: 'scroll', text_direction: 'rtl' });
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await expect.poll(() => marked(layout)).toBe(false);
		// The next open: SCROLL, and R→L once PAGED is picked for the session.
		await page.reload();
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.text-reader')).toHaveClass(/\bscroll\b/);
		const again = await textSheet(page, /^SCROLL · /);
		await expect(again.getByText('SERIES DEFAULT SCROLL')).toBeVisible();
		expect(await marked(again.getByText('SERIES DEFAULT SCROLL'))).toBe(false);
		await again.getByRole('radio', { name: 'PAGED' }).click();
		await expect(again.getByText('SERIES DEFAULT R→L')).toBeVisible();
		expect(await marked(again.getByText('SERIES DEFAULT R→L'))).toBe(false);
		await expect(rememberButtons(again, 'R→L|L→R')).toHaveCount(0);
		await expect(page.locator('.flow')).toHaveClass(/\brtl\b/);
	} finally {
		setDirections(id, was);
	}
});

test('a REMEMBER that waits is where the reader starts when another screen opens it, and a whole load starts where the workstation is', async ({
	page
}) => {
	const { id, entry } = rtlManga();
	const was = directions(id);
	// Only the POST is lost: the device stays online, so the series screen loads.
	const remember = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/direction';
	await page.route(remember, (route) => route.abort());
	try {
		await readAt(page, entry, 1);
		const sheet = await imageSheet(page, 'R→L');
		await sheet.getByRole('radio', { name: 'L→R' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER L→R' }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [`save:direction:${id}`]: { direction: 'ltr' } });
		await page.goto(`/series/${id}`);
		await page.getByRole('link', { name: /^▶ / }).first().click();
		await page.waitForURL(/\/read\//);
		await readerReady(page);
		// Pushed to from the series screen: the layout had read the outbox long before.
		let opened = await imageSheet(page, 'L→R');
		await expect(opened.getByText('SERIES DEFAULT L→R')).toBeVisible();
		await expect.poll(() => marked(opened.getByText('SERIES DEFAULT L→R'))).toBe(true);
		await expect(rememberButtons(opened, 'R→L|L→R|VERTICAL')).toHaveCount(0);
		expect(directions(id)).toEqual(was);
		// A whole load starts before the outbox is read: the stored mode, the
		// waiting one still said and marked, and REMEMBER offering the session's.
		await page.reload();
		await readerReady(page);
		opened = await imageSheet(page, 'R→L');
		await expect(opened.getByText('SERIES DEFAULT L→R')).toBeVisible();
		await expect.poll(() => marked(opened.getByText('SERIES DEFAULT L→R'))).toBe(true);
		await expect(opened.getByRole('button', { name: 'REMEMBER R→L' })).toBeVisible();
		expect(await waitingFields(page)).toEqual({ [`save:direction:${id}`]: { direction: 'ltr' } });
		expect(directions(id)).toEqual(was);
	} finally {
		setDirections(id, was);
	}
});

test('the text reader opened from another screen starts in a LAYOUT and a DIRECTION that wait, each note marked', async ({
	page
}) => {
	const id = seriesNamed('Honzuki no Gekokujou');
	const was = directions(id);
	const entry = firstEntry('Honzuki no Gekokujou');
	const lost = (u: URL) =>
		(u.pathname === `/series/${id}` && u.search === '?/direction') ||
		(u.pathname === `/read/${entry}` && u.search === '?/textDirection');
	await page.route(lost, (route) => route.abort());
	try {
		await openText(page, entry);
		const sheet = await textSheet(page, /^PAGED · /);
		await sheet.getByRole('radio', { name: 'R→L' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER R→L' }).click();
		await sheet.getByRole('radio', { name: 'SCROLL' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER SCROLL' }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({
				[`save:text-direction:${id}`]: { direction: 'rtl' },
				[`save:direction:${id}`]: { direction: 'scroll' }
			});
		await page.goto(`/series/${id}`);
		await page.locator('a[href^="/read/"]:visible').first().click();
		await page.waitForURL(/\/read\//);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.text-reader')).toHaveClass(/\bscroll\b/);
		const opened = await textSheet(page, /^SCROLL · /);
		await expect.poll(() => marked(opened.getByText('SERIES DEFAULT SCROLL'))).toBe(true);
		await expect(rememberButtons(opened, 'PAGED|SCROLL')).toHaveCount(0);
		await opened.getByRole('radio', { name: 'PAGED' }).click();
		await expect.poll(() => marked(opened.getByText('SERIES DEFAULT R→L'))).toBe(true);
		await expect(rememberButtons(opened, 'R→L|L→R')).toHaveCount(0);
		await expect(page.locator('.flow')).toHaveClass(/\brtl\b/);
		expect(directions(id)).toEqual(was);
	} finally {
		setDirections(id, was);
	}
});

/** Leave a save waiting on the device as another door, or another kind of series, could have. */
const leaveWaiting = (page: Page, key: string, url: string, body: Record<string, string>) =>
	page.evaluate(
		([key, url, body]) =>
			new Promise<void>((ok, no) => {
				const r = indexedDB.open('tsundoku.highlights-queue');
				r.onerror = () => no(r.error);
				r.onsuccess = () => {
					const t = r.result.transaction('items', 'readwrite');
					t.objectStore('items').put({
						key: `save:${key}`,
						kind: 'save',
						url,
						body,
						at: Date.now(),
						tries: 0,
						refused: null
					});
					t.oncomplete = () => {
						r.result.close();
						ok();
					};
					t.onerror = () => no(t.error);
				};
			}),
		[key, url, body] as const
	);

test('a value waiting under REMEMBER’s key that a reader has no name for is not drawn: each starts in what the workstation has', async ({
	page
}) => {
	// `series.direction` holds a comic's mode and a novel's layout: one that
	// waited while the series' kind was changed elsewhere is the other's.
	const manga = rtlManga();
	const novel = seriesNamed('Honzuki no Gekokujou');
	const lost = (u: URL) =>
		(u.pathname === `/series/${manga.id}` || u.pathname === `/series/${novel}`) &&
		u.search === '?/direction';
	await page.route(lost, (route) => route.abort());
	await readAt(page, manga.entry, 1);
	await leaveWaiting(page, `direction:${manga.id}`, `/series/${manga.id}?/direction`, {
		direction: 'scroll'
	});
	await leaveWaiting(page, `direction:${novel}`, `/series/${novel}?/direction`, {
		direction: 'vertical'
	});
	await page.goto(`/series/${manga.id}`);
	await page.getByRole('link', { name: /^▶ / }).first().click();
	await page.waitForURL(/\/read\//);
	await readerReady(page);
	const sheet = await imageSheet(page, 'R→L');
	await expect(sheet.getByText('SERIES DEFAULT R→L')).toBeVisible();
	await page.goto(`/series/${novel}`);
	await page.locator('a[href^="/read/"]:visible').first().click();
	await page.waitForURL(/\/read\//);
	await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
	await expect(page.locator('.text-reader')).not.toHaveClass(/\bscroll\b/);
	const text = await textSheet(page, /^PAGED · /);
	await expect(text.getByText('SERIES DEFAULT PAGED')).toBeVisible();
	// Both still wait: drawing nothing of them takes nothing back.
	expect(Object.keys(await waitingFields(page)).sort()).toEqual(
		[`save:direction:${manga.id}`, `save:direction:${novel}`].sort()
	);
});

test('incognito, the readers’ REMEMBER with no answer leaves nothing waiting', async ({
	page,
	context
}) => {
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
	const manga = rtlManga();
	const novel = seriesNamed('Honzuki no Gekokujou');
	const was = [directions(manga.id), directions(novel)] as const;
	const novelEntry = firstEntry('Honzuki no Gekokujou');
	const lost = (u: URL) =>
		((u.pathname === `/series/${manga.id}` || u.pathname === `/series/${novel}`) &&
			u.search === '?/direction') ||
		(u.pathname === `/read/${novelEntry}` && u.search === '?/textDirection');
	const sent = postsTo(page, lost);
	await page.route(lost, (route) => route.abort());
	try {
		// The image reader's DIRECTION.
		await readAt(page, manga.entry, 1);
		const sheet = await imageSheet(page, 'R→L');
		await sheet.getByRole('radio', { name: 'L→R' }).click();
		await sheet.getByRole('button', { name: 'REMEMBER L→R' }).click();
		// Pressed, and not dropped: the POST left, nothing was kept, and the
		// note is marked as not stored.
		await expect.poll(() => sent.length).toBe(1);
		await expect.poll(() => marked(sheet.getByText('SERIES DEFAULT L→R'))).toBe(true);
		await page.waitForTimeout(300);
		expect(await queued(page)).toEqual([]);
		// The text reader's DIRECTION, then its LAYOUT.
		await openText(page, novelEntry);
		const text = await textSheet(page, /^PAGED · /);
		await text.getByRole('radio', { name: 'R→L' }).click();
		await text.getByRole('button', { name: 'REMEMBER R→L' }).click();
		await expect.poll(() => sent.length).toBe(2);
		await expect.poll(() => marked(text.getByText('SERIES DEFAULT R→L'))).toBe(true);
		await text.getByRole('radio', { name: 'SCROLL' }).click();
		await text.getByRole('button', { name: 'REMEMBER SCROLL' }).click();
		await expect.poll(() => sent.length).toBe(3);
		await expect.poll(() => marked(text.getByText('SERIES DEFAULT SCROLL'))).toBe(true);
		await page.waitForTimeout(300);
		expect(await queued(page)).toEqual([]);
		expect([directions(manga.id), directions(novel)]).toEqual(was);
	} finally {
		setDirections(manga.id, was[0]);
		setDirections(novel, was[1]);
		await context.clearCookies({ name: 'tsundoku_incognito' });
	}
});

// A book's own rating and FAV, in a series of books: the book sheet's and the
// reader's are one field, `book-rating:<series>:<entry>`.

function setRootHidden(series: number, v: number) {
	const db = new Database(dbPath);
	try {
		db.prepare(
			'UPDATE roots SET hidden = ? WHERE id = (SELECT root_id FROM series WHERE id = ?)'
		).run(v, series);
	} finally {
		db.close();
	}
}
const bookStored = (entry: number) =>
	sql<{ rating: number; favourite: number }>(
		'SELECT rating, favourite FROM entries WHERE id = ?',
		entry
	)[0];

test('the PAGES grid: a second BOOK COVER nobody answers replaces the first on the device, and the screen is never loaded whole', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	const book = lastEntryOf(id);
	const coverOf = () =>
		sql<{ cover_page: number | null }>('SELECT cover_page FROM entries WHERE id = ?', book)[0]
			.cover_page;
	const was = coverOf();
	const key = `save:cover:book:${book}`;
	const corner = (n: number) => page.locator(`[data-cell="${n}"] .is-cover`);
	/** BOOK COVER on the grid's cell [n], held as a finger holds it. */
	const choose = async (n: number) => {
		const cell = page.locator(`[data-cell="${n}"]`);
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await hold(page, box.x + box.width / 2, box.y + box.height / 2);
		await stripMenu(page)
			.getByRole('button', { name: /SET AS BOOK COVER/ })
			.click();
		await expect(stripMenu(page)).toHaveCount(0);
	};
	// The seed's one series of books sits in a hidden folder, and a hidden series leaves nothing.
	setRootHidden(id, 0);
	try {
		await page.goto(`/series/${id}?book=${book}`);
		await expect(page.locator('[data-cell="5"]')).toBeVisible();
		// Nobody answers a cover. The device is online, so the menu's rows are live:
		// with the device offline they are off, and nothing is chosen.
		await page.route('**/api/covers', (route) => route.abort());
		await choose(3);
		await expect(saveBands(page)).toHaveCount(1);
		await expect(saveBands(page)).toContainText('WAITS ON THIS DEVICE');
		await expect.poll(() => savesWaiting(page)).toEqual([key]);
		await expect(corner(3)).toHaveText('COVER');

		// A second choice, with the workstation answering no read of the screen either.
		const loads = loadsOf(page);
		await page.route('**/__data.json*', (route) => route.abort());
		await choose(4);
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [key]: { entryId: book, book: 4 } });
		await page.waitForTimeout(1_000);
		// The first choice's take-back is not a send: nothing read the screen again.
		expect(loads).toEqual([]);
		await expect(saveBands(page)).toHaveCount(1);
		await expect(corner(4)).toHaveText('COVER');
		await expect(corner(3)).toHaveCount(0);

		// The workstation back, and a third choice stored: the waiting one's band goes with it.
		await page.unroute('**/__data.json*');
		await page.unroute('**/api/covers');
		await choose(5);
		await expect.poll(coverOf).toBe(5);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await expect(saveBands(page)).toHaveCount(0);
		await expect(corner(5)).toHaveText('COVER');
		// A fourth choice nobody answers waits, and the third's UNDO stays up beside it.
		await page.route('**/api/covers', (route) => route.abort());
		await choose(2);
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [key]: { entryId: book, book: 2 } });
		await expect(saveBands(page)).toHaveCount(1);
		const undo = page.getByRole('button', { name: 'UNDO' });
		await expect(undo).toBeVisible();
		// UNDO, answered, puts back what the workstation had and takes the
		// waiting choice back with it: its band goes at the press.
		await page.unroute('**/api/covers');
		await undo.click();
		await expect.poll(coverOf).toBe(was);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await expect(saveBands(page)).toHaveCount(0);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		if (coverOf() !== was) {
			const db = new Database(dbPath, { timeout: 30_000 });
			try {
				db.prepare('UPDATE entries SET cover_page = ? WHERE id = ?').run(was, book);
			} finally {
				db.close();
			}
		}
		setRootHidden(id, 1);
	}
});

test('the image reader: a second BOOK COVER nobody answers replaces the first on the device, and the reader is never loaded whole', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	const book = lastEntryOf(id);
	const coverOf = () =>
		sql<{ cover_page: number | null }>('SELECT cover_page FROM entries WHERE id = ?', book)[0]
			.cover_page;
	const was = coverOf();
	const key = `save:cover:book:${book}`;
	/** The page menu's row [name] on the page in the middle. */
	const choose = async (name: RegExp) => {
		const menu = await pageMenu(page);
		await menu.getByRole('button', { name }).click();
		await expect(menu).toHaveCount(0);
	};
	setRootHidden(id, 0);
	try {
		// Opened from the series screen by a tap, so the step back stays in the
		// page: a whole load would start the app's saves over.
		await page.goto(`/series/${id}?book=${book}`);
		await page.locator('[data-cell="2"]').click();
		await page.waitForURL(/\/read\//);
		await readerReady(page);
		await page.waitForLoadState('networkidle');
		// Nobody answers a cover, with the device online: the menu's rows are live.
		await page.route('**/api/covers', (route) => route.abort());
		await choose(/SET AS BOOK COVER/);
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [key]: { entryId: book, book: 2 } });

		// A second choice of the same cover, with no read of the screen answered either.
		const loads = loadsOf(page);
		await page.route('**/__data.json*', (route) => route.abort());
		await choose(/BACK TO AUTOMATIC/);
		await expect.poll(() => fieldsOrLoad(page)).toEqual({ [key]: { entryId: book, book: null } });
		await page.waitForTimeout(1_000);
		expect(loads).toEqual([]);

		// The workstation back, and a third choice stored: nothing waits, and
		// the screen stepped back to draws no band for it.
		await page.unroute('**/__data.json*');
		await page.unroute('**/api/covers');
		await choose(/SET AS BOOK COVER/);
		await expect.poll(coverOf).toBe(2);
		await expect.poll(() => savesWaiting(page)).toEqual([]);

		// A fourth choice, its POST held, and its UNDO pressed while it is out:
		// the UNDO posts once the choice is answered. Nobody answers it, so it
		// waits, its band raised after the press; the UNDO, stored, takes it back.
		const held: Route[] = [];
		await page.route('**/api/covers', (route) =>
			held.length === 0 ? void held.push(route) : route.fallback()
		);
		await choose(/BACK TO AUTOMATIC/);
		await expect.poll(() => held.length).toBe(1);
		await page.locator('.cover-band').getByRole('button', { name: 'UNDO' }).click();
		const undone = page.waitForResponse(
			(r) => r.url().endsWith('/api/covers') && r.request().method() === 'POST'
		);
		await held[0].abort();
		expect((await undone).ok()).toBe(true);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		await page.waitForTimeout(1_000);
		expect(coverOf()).toBe(2);
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`/series/${id}\\?book=${book}$`));
		await expect(page.locator('[data-cell="2"] .is-cover')).toHaveText('COVER');
		await expect(saveBands(page)).toHaveCount(0);
	} finally {
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		if (coverOf() !== was) {
			const db = new Database(dbPath, { timeout: 30_000 });
			try {
				db.prepare('UPDATE entries SET cover_page = ? WHERE id = ?').run(was, book);
			} finally {
				db.close();
			}
		}
		setRootHidden(id, 1);
	}
});

test('a book rated on its sheet with nobody answering, then in the reader, is one waiting item, its tile drawing it, and only the last is sent', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	// The seed's one series of books sits in a hidden folder, and a hidden series leaves nothing.
	setRootHidden(id, 0);
	try {
		const book = lastEntryOf(id);
		const was = bookStored(book);
		const [first, last] = was.rating === 3 ? [4, 5] : [3, 5];
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/bookRate';
		await page.route(lose, (route) => route.abort());
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		const books = page.getByRole('region', { name: 'Books' });
		const tile = books.getByRole('button', { name: /Festival Duty/ });
		await tile.click({ button: 'right' });
		const sheet = page.getByRole('dialog', { name: /Festival Duty/ });
		await sheet.getByRole('button', { name: `Rate ${first} of 10` }).click();
		const key = `save:book-rating:${id}:${book}`;
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), rating: String(first) } });
		await expect(sheet.locator('.lab-top')).toHaveText('WAITING TO SEND');
		await expect(sheet.getByRole('button', { name: `Rate ${first} of 10` })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect(tile.getByRole('img', { name: `Rated ${first} of 10` })).toBeVisible();
		// Not stored yet: the tile's bars are marked as the library tile marks them.
		const bars = tile.locator('.rating-plain.unsaved');
		await expect(bars.getByRole('img')).toHaveAttribute('aria-label', `Rated ${first} of 10`);
		expect(await bars.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('dashed');
		await expect(tile.locator('.fav-plain.unsaved')).toHaveCount(0);
		// The reader of the same book: the same field, so one item, the later value.
		const end = await endOf(page, id);
		await expect(end.locator('.rate-block .num')).toHaveText(String(first));
		await expect(endLabel(end)).toHaveText('WAITING TO SEND');
		await end.getByRole('button', { name: `Rate ${last} of 10` }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), rating: String(last) } });
		const sent = postsTo(page, lose);
		await page.unroute(lose);
		await expect.poll(() => bookStored(book).rating, { timeout: RETRY_MS * 2 }).toBe(last);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatch(new RegExp(`name="rating"\\r\\n\\r\\n${last}\\r\\n`));
		// The series is not rated by its book.
		expect(stored(id).rating).toBe(0);
		// Stored, the tile draws it plain once the screen is read again.
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		await expect(tile.getByRole('img', { name: `Rated ${last} of 10` })).toBeVisible();
		await expect(tile.locator('.rating-plain.unsaved')).toHaveCount(0);
	} finally {
		setRootHidden(id, 1);
	}
});

test('a book’s FAV tapped on its sheet with nobody answering is drawn on its tile, marked, on and off, until it is sent', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	setRootHidden(id, 0);
	const book = lastEntryOf(id);
	const was = bookStored(book);
	const setFav = (on: number) => {
		const db = new Database(dbPath);
		try {
			db.prepare('UPDATE entries SET favourite = ? WHERE id = ?').run(on, book);
		} finally {
			db.close();
		}
	};
	// Stored off, so the first tap turns it on.
	setFav(0);
	try {
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/bookFavourite';
		await page.route(lose, (route) => route.abort());
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		const books = page.getByRole('region', { name: 'Books' });
		const tile = books.getByRole('button', { name: /Festival Duty/ });
		const sheet = page.getByRole('dialog', { name: /Festival Duty/ });
		const corner = tile.locator('.fav-plain.unsaved');
		const key = `save:book-fav:${id}:${book}`;
		await expect(tile.getByText('FAV', { exact: true })).toHaveCount(0);
		await tile.click({ button: 'right' });
		await sheet.getByRole('button', { name: 'FAV' }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), on: '1' } });
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		// On, and not stored: the badge, marked.
		await expect(corner).toContainText('FAV');
		expect(await corner.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('dashed');
		await expect(tile.locator('.rating-plain.unsaved')).toHaveCount(0);
		// Off again with it still waiting: no badge to carry the mark, so the
		// corner draws a ghost of it.
		await tile.click({ button: 'right' });
		await sheet.getByRole('button', { name: /FAV/ }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), on: '0' } });
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect(corner).not.toContainText('FAV');
		await expect(corner.locator('.ghost')).toHaveText('☆');
		expect(await corner.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('dashed');
		// On once more, and sent: stored, and the mark gone.
		await tile.click({ button: 'right' });
		await sheet.getByRole('button', { name: 'FAV' }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), on: '1' } });
		await page.keyboard.press('Escape');
		const sent = postsTo(page, lose);
		await page.unroute(lose);
		await expect.poll(() => bookStored(book).favourite, { timeout: RETRY_MS * 2 }).toBe(1);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
		expect(sent).toHaveLength(1);
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		await expect(tile.getByText('FAV', { exact: true })).toBeVisible();
		await expect(corner).toHaveCount(0);
	} finally {
		setFav(was.favourite);
		setRootHidden(id, 1);
	}
});

/**
 * [book] moved out of its series behind the page's back, into a series of the
 * case's own: what MOVE TO leaves for the old series' actions, which match a
 * book by its series. The answer puts it back exactly, then deletes that
 * series; call it in `finally`.
 */
function moveAway(book: number): () => void {
	const home = sql<{ series: number; position: number }>(
		'SELECT series_id AS series, position FROM entries WHERE id = ?',
		book
	)[0];
	const away = ownSeries('Where The Book Went');
	const put = (series: number, position: number) => {
		const db = new Database(dbPath);
		try {
			db.prepare('UPDATE entries SET series_id = ?, position = ? WHERE id = ?').run(
				series,
				position,
				book
			);
		} finally {
			db.close();
		}
	};
	put(away, 1);
	return () => {
		put(home.series, home.position);
		deleteNow(away);
	};
}

test('a book’s rating that waited, its book moved to another series before it was sent, is refused and told once on the book’s band', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	// The seed's one series of books sits in a hidden folder, and a hidden series leaves nothing.
	setRootHidden(id, 0);
	let putBack = () => {};
	try {
		const book = lastEntryOf(id);
		const was = bookStored(book);
		const rating = was.rating === 3 ? 4 : 3;
		const lose = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/bookRate';
		await page.route(lose, (route) => route.abort());
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('region', { name: 'Books' })
			.getByRole('button', { name: /Festival Duty/ })
			.click({ button: 'right' });
		const sheet = page.getByRole('dialog', { name: /Festival Duty/ });
		await sheet.getByRole('button', { name: `Rate ${rating} of 10` }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({
				[`save:book-rating:${id}:${book}`]: { entry: String(book), rating: String(rating) }
			});
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		putBack = moveAway(book);
		let asked = 0;
		page.on('request', (r) => {
			if (r.method() === 'POST' && lose(new URL(r.url()))) asked++;
		});
		await page.unroute(lose);
		const told = saveBands(page).filter({ hasText: 'THE BOOK IS GONE, HIDDEN OR MOVED' });
		await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE BOOK IS GONE, HIDDEN OR MOVED/, {
			timeout: RETRY_MS * 2
		});
		await expect(saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' })).toHaveCount(
			0
		);
		expect(asked).toBe(1);
		expect(bookStored(book)).toEqual(was);
		await told.getByRole('button', { name: 'OK' }).click();
		await expect(told).toHaveCount(0);
		await expect.poll(() => queued(page)).toEqual([]);
		expect(asked).toBe(1);
		expect(bookStored(book)).toEqual(was);
	} finally {
		putBack();
		setRootHidden(id, 1);
	}
});

test('a book’s sheet left open while its book moved to another series: a rating or FAV tap is refused and said in the sheet, in sight, with no error page and nothing written', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	setRootHidden(id, 0);
	let putBack = () => {};
	try {
		const book = lastEntryOf(id);
		const was = bookStored(book);
		const rating = was.rating === 3 ? 4 : 3;
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		const books = page.getByRole('region', { name: 'Books' });
		await books.getByRole('button', { name: /Festival Duty/ }).click({ button: 'right' });
		const sheet = page.getByRole('dialog', { name: /Festival Duty/ });
		await expect(sheet).toBeVisible();
		putBack = moveAway(book);
		const rate = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/bookRate';
		const answered = page.waitForResponse((r) => rate(new URL(r.url())));
		await sheet.getByRole('button', { name: `Rate ${rating} of 10` }).click();
		// The action's own refusal, in the body: a failure the workstation answered.
		expect(await (await answered).json()).toMatchObject({ type: 'failure', status: 400 });
		const band = page.getByRole('status').filter({ hasText: 'THAT BOOK IS NOT IN THIS SERIES' });
		await expect(band).toBeVisible();
		await expect(band).toContainText('NOTHING CHANGED');
		// Drawn at once, with the sheet still open over it; the sheet draws the stored value.
		await expect(sheet).toBeVisible();
		await expect(sheet.locator('.lab-top')).toHaveText('RATING');
		await expect(sheet.getByRole('button', { name: `Rate ${rating} of 10` })).toHaveAttribute(
			'aria-pressed',
			'false'
		);
		// Said where the tap was made, and in sight: the screen's band is at the top
		// of the page, under the sheet's scrim.
		const said = sheet.getByText('THAT BOOK IS NOT IN THIS SERIES · NOTHING CHANGED');
		await expect(said).toBeInViewport();
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(bookStored(book)).toEqual(was);
		// The next tap takes the line back as it goes out. Held, and the sheet
		// closed and another book's opened before the refusal comes back: it is
		// said on the screen's band, never in that other book's sheet.
		const fav = (u: URL) => u.pathname === `/series/${id}` && u.search === '?/bookFavourite';
		let release = () => {};
		const held = new Promise<void>((r) => (release = r));
		await page.route(fav, async (route) => {
			await held;
			await route.continue();
		});
		const favAnswered = page.waitForResponse((r) => fav(new URL(r.url())));
		await sheet.getByRole('button', { name: /^FAV/ }).click();
		await expect(said).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		const other = page.getByRole('dialog', { name: /Night Duty/ });
		await books.getByRole('button', { name: /Night Duty/ }).click({ button: 'right' });
		await expect(other).toBeVisible();
		release();
		expect(await (await favAnswered).json()).toMatchObject({ type: 'failure', status: 400 });
		await page.unroute(fav);
		// Nothing on the screen changes once a refusal is settled (the band already
		// says it): two frames after the answer, its callback has run and drawn.
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		await expect(other.getByText('THAT BOOK IS NOT IN THIS SERIES')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(other).toHaveCount(0);
		expect(bookStored(book)).toEqual(was);
		// Closed with no line up, nothing is read; the moved book is still drawn.
		// Refused once more, then closed, the screen is read again and the moved
		// book leaves Books, as the base's re-read after its 200 did, and the next
		// book's sheet starts with no line.
		await books.getByRole('button', { name: /Festival Duty/ }).click({ button: 'right' });
		await expect(sheet).toBeVisible();
		const favAgain = page.waitForResponse((r) => fav(new URL(r.url())));
		await sheet.getByRole('button', { name: /^FAV/ }).click();
		expect(await (await favAgain).json()).toMatchObject({ type: 'failure', status: 400 });
		await expect(said).toBeInViewport();
		await expect(sheet.getByRole('button', { name: /^FAV/ })).toHaveAttribute(
			'aria-pressed',
			'false'
		);
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect(books.getByRole('button', { name: /Festival Duty/ })).toHaveCount(0);
		await books.getByRole('button', { name: /Night Duty/ }).click({ button: 'right' });
		await expect(other).toBeVisible();
		await expect(other.getByText('THAT BOOK IS NOT IN THIS SERIES')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(other).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(bookStored(book)).toEqual(was);
	} finally {
		putBack();
		setRootHidden(id, 1);
	}
});

// The Work screen's RATING and FAV: every part at once, posting the Work's
// moment of making, under the Work's own keys.

test('the Work screen: RATING with nobody answering waits, and once the Work was made again it is refused and told once', async ({
	page
}) => {
	const work = sql<{ id: number; made: number }>(
		'SELECT id, created_at AS made FROM works ORDER BY id LIMIT 1'
	)[0];
	const parts = sql<{ id: number }>(
		'SELECT series_id AS id FROM work_series WHERE work_id = ? ORDER BY position',
		work.id
	).map((p) => p.id);
	const before = parts.map((p) => stored(p).rating);
	expect(new Set(before).size).toBe(1);
	const rating = before[0] === 6 ? 7 : 6;
	const setMade = (made: number) => {
		const db = new Database(dbPath);
		try {
			db.prepare('UPDATE works SET created_at = ? WHERE id = ?').run(made, work.id);
		} finally {
			db.close();
		}
	};
	const rate = (u: URL) => u.pathname === `/work/${work.id}` && u.search === '?/rate';
	try {
		await page.route(rate, (route) => route.abort());
		await page.goto(`/work/${work.id}`);
		await page.waitForLoadState('networkidle');
		const row = page.locator('.rrow');
		await row.getByRole('button', { name: `Rate ${rating} of 10` }).click();
		await expect
			.poll(() => waitingFields(page))
			.toEqual({
				[`save:work-rating:${work.id}`]: { made: String(work.made), rating: String(rating) }
			});
		await expect(row.locator('.lab-top')).toHaveText('WAITING TO SEND');
		await expect(row.locator('.num')).toHaveText(String(rating));
		// No error page: the screen and its cells are still there.
		await expect(row.getByRole('button', { name: /^FAV/ })).toBeVisible();
		// The Work under this id is made again: its moment no longer matches.
		setMade(work.made + 1);
		let asked = 0;
		page.on('request', (r) => {
			if (r.method() === 'POST' && rate(new URL(r.url()))) asked++;
		});
		await page.unroute(rate);
		// Told on the Work's own band, in a Work's words: never the series'.
		const told = saveBands(page).filter({ hasText: 'THE WORK ENDED, WAS HIDDEN OR CHANGED' });
		await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE WORK ENDED, WAS HIDDEN OR CHANGED/, {
			timeout: RETRY_MS * 2
		});
		await expect(saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' })).toHaveCount(
			0
		);
		expect(asked).toBe(1);
		expect(parts.map((p) => stored(p).rating)).toEqual(before);
		await told.getByRole('button', { name: 'OK' }).click();
		await expect(told).toHaveCount(0);
		await expect.poll(() => queued(page)).toEqual([]);
		expect(asked).toBe(1);
	} finally {
		setMade(work.made);
	}
	// A part hidden, reveal off: the page sees some parts, its cells are off, and nothing can wait.
	setHidden(parts[0], 1);
	try {
		await page.goto(`/work/${work.id}`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('.rrow').getByRole('button', { name: /^FAV/ })).toBeDisabled();
		await expect(page.locator('.rrow .rs-form button').first()).toBeDisabled();
	} finally {
		setHidden(parts[0], 0);
	}
});

// The Work screen with the device offline: opened from the copy the service
// worker kept (`tsundoku-screens`), as any screen is, so the worker is let in
// here, where the rest of the file blocks it.
test.describe('the Work screen, opened offline', () => {
	test.use({ serviceWorkers: 'allow' });

	test('the Work screen opens offline from its kept copy, and a RATING made there waits and is sent once the device is back online', async ({
		page,
		context
	}) => {
		// The worker precaches the whole build before it is in charge (offline-flow's `controlled`).
		test.setTimeout(180_000);
		const work = sql<{ id: number; made: number; name: string }>(
			'SELECT id, created_at AS made, name FROM works ORDER BY id LIMIT 1'
		)[0];
		const parts = sql<{ id: number }>(
			'SELECT series_id AS id FROM work_series WHERE work_id = ? ORDER BY position',
			work.id
		).map((p) => p.id);
		const before = parts.map((p) => stored(p).rating);
		expect(new Set(before).size).toBe(1);
		const rating = before[0] === 8 ? 9 : 8;
		const path = `/work/${work.id}`;
		const keptScreens = () =>
			page.evaluate(async () =>
				(await (await caches.open('tsundoku-screens')).keys()).map((k) => new URL(k.url).pathname)
			);
		try {
			await page.goto(path);
			await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
				timeout: 90_000
			});
			// The first load came before the worker was in charge: this one passes through it.
			await page.goto(path);
			await page.waitForLoadState('networkidle');
			await expect.poll(keptScreens, { timeout: 30_000 }).toContain(path);

			await context.setOffline(true);
			await page.reload();
			await expect(page.getByRole('heading', { name: work.name })).toBeVisible();
			const row = page.locator('.rrow');
			await row.getByRole('button', { name: `Rate ${rating} of 10` }).click();
			await expect
				.poll(() => waitingFields(page))
				.toEqual({
					[`save:work-rating:${work.id}`]: { made: String(work.made), rating: String(rating) }
				});
			await expect(row.locator('.lab-top')).toHaveText('WAITING TO SEND');
			await expect(row.locator('.num')).toHaveText(String(rating));
			expect(parts.map((p) => stored(p).rating)).toEqual(before);

			await context.setOffline(false);
			await expect
				.poll(() => parts.map((p) => stored(p).rating), { timeout: RETRY_MS * 2 })
				.toEqual(parts.map(() => rating));
			await expect.poll(() => savesWaiting(page)).toEqual([]);
		} finally {
			await context.setOffline(false);
			const db = new Database(dbPath);
			try {
				for (const [i, p] of parts.entries())
					db.prepare('UPDATE series SET rating = ? WHERE id = ?').run(before[i], p);
			} finally {
				db.close();
			}
		}
	});
});

// DETAILS' shelves line and TAGS: what the EDIT sheet leaves waiting is drawn
// there too, dashed; a TAG is an item per tag, and one that only undoes what
// waits leaves nothing.

const details = (page: Page, label: RegExp) =>
	page.locator('.panel .row:visible', { has: page.locator('.label', { hasText: label }) });
async function openDetails(page: Page, id: number) {
	await page.goto(`/series/${id}`);
	await page.waitForLoadState('networkidle');
	const fold = page.locator('[data-row="details"]');
	if (await fold.isVisible())
		await expect(async () => {
			if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
			await expect(fold).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
		}).toPass();
	await expect(details(page, /^TAGS$/)).toHaveCount(1);
}
const tagsOf = (id: number) =>
	sql<{ t: string }>(
		`SELECT t.namespace || ':' || t.value AS t FROM series_tags st JOIN tags t ON t.id = st.tag_id
		 WHERE st.series_id = ? ORDER BY t`,
		id
	).map((r) => r.t);

test('DETAILS’ shelves line draws a shelf the SHELVES sheet left waiting, dashed, until it is sent', async ({
	page
}) => {
	const id = ratedSolo(5);
	const shelf = shelfNamed('Details line', true);
	const lose = (u: URL) => u.pathname === `/series/${id}` && u.search.startsWith('?/shelf');
	await page.route(lose, (route) => route.abort());
	await openDetails(page, id);
	const line = details(page, /^SHELVES$/);
	await expect(line.locator('.chip', { hasText: 'Details line' })).toHaveCount(0);
	await line.getByRole('button', { name: 'EDIT', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Shelves and tags' });
	await sheet.getByRole('checkbox', { name: /Details line/ }).click();
	await expect
		.poll(async () => (await savesWaiting(page)).filter((k) => k.startsWith('save:shelf:')))
		.toEqual([`save:shelf:${id}:${shelf}`]);
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	const drawn = line.locator('.chip', { hasText: 'Details line' });
	await expect(drawn).toHaveClass(/waits/);
	// After a reload too: it is read from the device.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(drawn).toHaveClass(/waits/);
	await page.unroute(lose);
	await expect.poll(() => onShelf(id, shelf), { timeout: RETRY_MS * 2 }).toBe(true);
	await expect(drawn).not.toHaveClass(/waits/);
	await expect(drawn).toHaveCount(1);
});

test('TAGS with nobody answering: an add waits, drawn on DETAILS; one added then taken off leaves nothing and sends nothing', async ({
	page
}) => {
	const id = ratedSolo(6);
	const before = tagsOf(id);
	const lose = (u: URL) =>
		u.pathname === `/series/${id}` && (u.search === '?/tag' || u.search === '?/untag');
	await page.route(lose, (route) => route.abort());
	await openDetails(page, id);
	const line = details(page, /^TAGS$/);
	await line.getByRole('button', { name: 'EDIT', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Shelves and tags' });
	const field = sheet.getByRole('textbox', { name: 'Add a tag, as namespace:value' });
	for (const raw of ['genre:waiting kept', 'genre:waiting dropped']) {
		await field.fill(raw);
		await field.press('Enter');
		await expect(field).toHaveValue('');
	}
	const kept = `save:tag:${id}:${encodeURIComponent('genre:waiting kept')}`;
	const dropped = `save:tag:${id}:${encodeURIComponent('genre:waiting dropped')}`;
	await expect
		.poll(async () => waitingFields(page))
		.toEqual({
			[kept]: { pick: 'genre:waiting kept' },
			[dropped]: { pick: 'genre:waiting dropped' }
		});
	const chipOf = (v: string) => sheet.locator('form.chip', { hasText: v });
	await expect(chipOf('waiting kept')).toHaveClass(/waits/);
	await expect(chipOf('waiting dropped')).toHaveClass(/waits/);
	// The ✕ of a tag drawn only because its add waits: nothing is left to send.
	await sheet.getByRole('button', { name: 'Remove genre:waiting dropped' }).click();
	await expect(chipOf('waiting dropped')).toHaveCount(0);
	await expect.poll(async () => Object.keys(await waitingFields(page))).toEqual([kept]);
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	const drawn = line.getByRole('link', { name: 'waiting kept' });
	await expect(drawn).toHaveClass(/waits/);
	await expect(line.getByRole('link', { name: 'waiting dropped' })).toHaveCount(0);
	// No error page at any press.
	await expect(line).toBeVisible();
	const sent = postsTo(page, lose);
	await page.unroute(lose);
	await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
	expect(tagsOf(id)).toEqual([...before, 'genre:waiting kept'].sort());
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatch(/name="pick"\r\n\r\ngenre:waiting kept\r\n/);
	await expect(drawn).not.toHaveClass(/waits/);
});

const bookTags = (entry: number) =>
	sql<{ t: string }>(
		`SELECT t.namespace || ':' || t.value AS t FROM entry_tags et JOIN tags t ON t.id = et.tag_id
		 WHERE et.entry_id = ? ORDER BY t`,
		entry
	).map((r) => r.t);
function tagBook(series: number, entry: number, namespace: string, value: string) {
	const db = new Database(dbPath);
	try {
		const tag = Number(
			(
				db
					.prepare(
						`INSERT INTO tags (namespace, value) VALUES (?, ?)
						 ON CONFLICT (namespace, value) DO UPDATE SET value = excluded.value RETURNING id`
					)
					.get(namespace, value) as { id: number }
			).id
		);
		db.prepare('INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)').run(entry, tag);
		db.prepare('INSERT OR IGNORE INTO series_tags (series_id, tag_id) VALUES (?, ?)').run(
			series,
			tag
		);
	} finally {
		db.close();
	}
}

test('a book’s TAG taken off with nobody answering waits under the book; put back, nothing waits; taken off again, it is sent', async ({
	page
}) => {
	const id = seriesNamed('Kaori Mama');
	setRootHidden(id, 0);
	try {
		const book = lastEntryOf(id);
		// A people tag, so the book's own sheet draws it as a line of its own:
		// `author` sorts between the seed's `artist` and `circle`, and only two are drawn.
		tagBook(id, book, 'author', 'e2e-book-off');
		const lose = (u: URL) =>
			u.pathname === `/series/${id}` && (u.search === '?/bookTag' || u.search === '?/bookUntag');
		await page.route(lose, (route) => route.abort());
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		const books = page.getByRole('region', { name: 'Books' });
		const tile = books.getByRole('button', { name: /Festival Duty/ });
		const bookSheet = page.getByRole('dialog', { name: /Festival Duty/ });
		const tags = page.getByRole('dialog', { name: 'Book tags' });
		const people = bookSheet.locator('.head .person');
		const line = people.filter({ hasText: 'author · e2e-book-off' });
		// The book's sheet again, once Book tags is put away: TAGS closed it.
		const sheetAgain = async () => {
			await tags.getByRole('button', { name: 'DONE' }).click();
			await expect(tags).toHaveCount(0);
			await tile.click({ button: 'right' });
			await expect(bookSheet).toBeVisible();
		};
		await tile.click({ button: 'right' });
		await expect(people).toHaveText(['artist · Aoi Rin', 'author · e2e-book-off']);
		await expect(line).not.toHaveClass(/waits/);
		await bookSheet.getByRole('button', { name: 'TAGS' }).click();
		const chipOf = tags.locator('form.chip', { hasText: 'e2e-book-off' });
		await expect(chipOf).toBeVisible();
		const key = `save:book-tag:${id}:${book}:${encodeURIComponent('author:e2e-book-off')}`;
		const off = { entry: String(book), namespace: 'author', value: 'e2e-book-off' };
		await tags.getByRole('button', { name: 'Remove author:e2e-book-off' }).click();
		await expect(chipOf).toHaveCount(0);
		await expect.poll(() => waitingFields(page)).toEqual({ [key]: off });
		// The sheet leaves out a tag whose removal waits, as TAGS does, and the
		// next one comes up in its place.
		await sheetAgain();
		await expect(people).toHaveText(['artist · Aoi Rin', 'circle · Hakka Kousha']);
		await bookSheet.getByRole('button', { name: 'TAGS' }).click();
		// Put back while its removal waits, and stored: nothing is left to send.
		const field = tags.getByRole('textbox', { name: /Add a tag/ });
		await field.fill('author:e2e-book-off');
		await field.press('Enter');
		await expect(field).toHaveValue('');
		await expect(chipOf).toBeVisible();
		await expect(chipOf).not.toHaveClass(/waits/);
		await expect.poll(() => waitingFields(page)).toEqual({});
		await sheetAgain();
		await expect(people).toHaveText(['artist · Aoi Rin', 'author · e2e-book-off']);
		await expect(line).not.toHaveClass(/waits/);
		// Taken off again: it waits, and is the one sent.
		await bookSheet.getByRole('button', { name: 'TAGS' }).click();
		await tags.getByRole('button', { name: 'Remove author:e2e-book-off' }).click();
		await expect.poll(() => waitingFields(page)).toEqual({ [key]: off });
		const sent = postsTo(page, lose);
		await page.unroute(lose);
		await expect.poll(() => savesWaiting(page), { timeout: RETRY_MS * 2 }).toEqual([]);
		expect(bookTags(book)).not.toContain('author:e2e-book-off');
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatch(/name="value"\r\n\r\ne2e-book-off\r\n/);

		// Added with nobody answering: the sheet draws it, marked, where it will
		// sit once stored, not after the stored ones (where the two-line cut drops it).
		await page.route(lose, (route) => route.abort());
		await page.goto(`/series/${id}`);
		await page.waitForLoadState('networkidle');
		await tile.click({ button: 'right' });
		await expect(people).toHaveText(['artist · Aoi Rin', 'circle · Hakka Kousha']);
		await bookSheet.getByRole('button', { name: 'TAGS' }).click();
		await field.fill('author:e2e-book-off');
		await field.press('Enter');
		await expect(field).toHaveValue('');
		await expect(chipOf).toHaveClass(/waits/);
		await expect
			.poll(() => waitingFields(page))
			.toEqual({ [key]: { entry: String(book), pick: 'author:e2e-book-off' } });
		await sheetAgain();
		await expect(people).toHaveText(['artist · Aoi Rin', 'author · e2e-book-off']);
		await expect(line).toHaveClass(/waits/);
		// Taken off before it was sent: undone on the device, nothing sent.
		await bookSheet.getByRole('button', { name: 'TAGS' }).click();
		await tags.getByRole('button', { name: 'Remove author:e2e-book-off' }).click();
		await expect.poll(() => waitingFields(page)).toEqual({});
		await page.unroute(lose);
		expect(bookTags(book)).not.toContain('author:e2e-book-off');
	} finally {
		setRootHidden(id, 1);
	}
});

// The bulk bar's RATE, FAV and plain HIDE (`?/bulk`): the press posts once;
// nobody answering, it waits as one item per series, each the tile's own
// one-series request.

/** Two visible, rated comics in no Work, by id from the [n]th: none of `ratedSolo`'s. */
const bulkPair = (n: number) =>
	sql<{ id: number }>(
		`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.hidden = 0 AND r.hidden = 0 AND s.kind IN ('manga', 'manhwa', 'doujin')
		AND s.rating > 0 AND s.id NOT IN (SELECT series_id FROM work_series)
		ORDER BY s.id LIMIT 2 OFFSET ?`,
		n
	).map((r) => r.id);
async function selectAll(page: Page, n: number) {
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const t of await page.locator('.grid .tile').all()) await t.click();
	await expect(page.getByText(`${n} SELECTED`)).toBeVisible();
}
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection actions' });

test('the bulk bar: RATE and FAV over two series with nobody answering wait as one item each, the tiles drawing them, and are sent', async ({
	page
}) => {
	const ids = bulkPair(0);
	expect(ids).toHaveLength(2);
	const before = ids.map(stored);
	const rating = before.some((b) => b.rating === 7) ? 9 : 7;
	await openShelfOf(page, ids, 'Bulk rate');
	const lose = libraryPost('bulk|rate|favourite');
	await page.route(lose, (route) => route.abort());
	await selectAll(page, 2);
	await bar(page)
		.getByRole('button', { name: `Rate ${rating} of 10` })
		.click();
	await bar(page).getByRole('button', { name: 'FAV', exact: true }).click();
	await expect
		.poll(() => waitingFields(page))
		.toEqual(
			Object.fromEntries(
				ids.flatMap((id) => [
					[`save:rating:${id}`, { id: String(id), rating: String(rating) }],
					[`save:fav:${id}`, { id: String(id), on: '1' }]
				])
			)
		);
	// No error page: the bar and the tiles are still there, each drawing the waiting rating.
	await expect(bar(page)).toBeVisible();
	for (const t of await page.locator('.grid .tile').all())
		await expect(t.getByRole('img')).toHaveAttribute('aria-label', `Rated ${rating} of 10`);
	expect(ids.map(stored)).toEqual(before);
	const sent = postsTo(page, lose);
	await page.unroute(lose);
	await expect
		.poll(() => ids.map(stored), { timeout: RETRY_MS * 2 })
		.toEqual(ids.map(() => ({ rating, favourite: 1 })));
	await expect.poll(() => savesWaiting(page)).toEqual([]);
	// Four one-series sends, none of them `?/bulk`.
	expect(sent).toHaveLength(4);
	expect(sent.every((b) => (b.match(/name="id"/g) ?? []).length === 1)).toBe(true);
	await expect(saveBands(page)).toHaveCount(0);
});

test('the bulk bar: a plain HIDE over two series with nobody answering takes both tiles off at once, and is sent as two', async ({
	page
}) => {
	const ids = bulkPair(2);
	expect(ids).toHaveLength(2);
	await openShelfOf(page, ids, 'Bulk hide');
	const lose = libraryPost('bulk|hide');
	await page.route(lose, (route) => route.abort());
	try {
		await selectAll(page, 2);
		await bar(page).getByRole('button', { name: 'HIDE', exact: true }).click();
		await expect(page.locator('.grid .tile')).toHaveCount(0);
		await expect
			.poll(async () => (await savesWaiting(page)).sort())
			.toEqual(ids.map((id) => `save:hide:${id}`).sort());
		expect(ids.map(hiddenNow)).toEqual([0, 0]);
		await page.unroute(lose);
		await expect.poll(() => ids.map(hiddenNow), { timeout: RETRY_MS * 2 }).toEqual([1, 1]);
		await expect.poll(() => savesWaiting(page)).toEqual([]);
	} finally {
		for (const id of ids) setHidden(id, 0);
	}
});

/** The bar's line for a press nobody answered that could not wait (`notRead`), on the self-hosted app. */
const NOT_SHOWN = 'NOT SHOWN · THE WORKSTATION DID NOT ANSWER · TRY AGAIN';

test('the bulk bar: UNHIDE with nobody answering leaves nothing waiting, under reveal as it must', async ({
	page
}) => {
	const ids = bulkPair(2);
	for (const id of ids) setHidden(id, 1);
	try {
		await command(page, '/reveal');
		await openShelfOf(page, ids, 'Bulk unhide');
		const lose = libraryPost('bulk');
		await page.route(lose, (route) => route.abort());
		await selectAll(page, 2);
		let asked = 0;
		page.on('request', (r) => {
			if (r.method() === 'POST' && lose(new URL(r.url()))) asked++;
		});
		await bar(page).getByRole('button', { name: 'UNHIDE', exact: true }).click();
		await expect.poll(() => asked).toBe(1);
		// Said over the bar, as the bar's other refusals are, once the press has
		// settled: never SvelteKit's error page.
		await expect(page.locator('.fold-refused')).toHaveText(NOT_SHOWN);
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(ids.map(hiddenNow)).toEqual([1, 1]);
		// SELECT stays on: only a success ends it.
		await expect(bar(page)).toBeVisible();
		await expect(page.getByText('2 SELECTED')).toBeVisible();
		// The workstation back: UNHIDE again shows both, and SELECT ends.
		await page.unroute(lose);
		await bar(page).getByRole('button', { name: 'UNHIDE', exact: true }).click();
		await expect.poll(() => ids.map(hiddenNow)).toEqual([0, 0]);
		await expect(bar(page)).toHaveCount(0);
		await expect(errorPage(page)).toHaveCount(0);
		expect(asked).toBe(2);
	} finally {
		for (const id of ids) setHidden(id, 0);
	}
});

test('the bulk bar: after UNHIDE’s NOT SHOWN, the next press’s own refusal is the line drawn', async ({
	page
}) => {
	const id = ownSeries('Hidden Then Gone Under The Bar');
	setHidden(id, 1);
	try {
		await command(page, '/reveal');
		await openShelfOf(page, [id], 'Unhide then gone');
		const lose = libraryPost('bulk');
		await page.route(lose, (route) => route.abort());
		await selectAll(page, 1);
		await bar(page).getByRole('button', { name: 'UNHIDE', exact: true }).click();
		await expect(page.locator('.fold-refused')).toHaveText(NOT_SHOWN);
		// Deleted elsewhere, then a RATE the workstation answers with its refusal.
		await page.unroute(lose);
		deleteNow(id);
		const answered = page.waitForResponse((r) => lose(new URL(r.url())));
		await bar(page).getByRole('button', { name: 'Rate 6 of 10' }).click();
		expect((await (await answered).json()).status).toBe(404);
		await expect(page.locator('.fold-refused')).toHaveText('THE SERIES IS GONE OR HIDDEN');
		await expect(bar(page)).toBeVisible();
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
	} finally {
		deleteNow(id);
	}
});

test('the bulk bar: a Work’s UNHIDE (every part hidden) with nobody answering says so over the bar, and answered, shows the Work whole', async ({
	page
}) => {
	const work = sql<{ id: number }>('SELECT id FROM works ORDER BY id LIMIT 1')[0].id;
	const parts = sql<{ id: number }>(
		'SELECT series_id AS id FROM work_series WHERE work_id = ? ORDER BY position',
		work
	).map((p) => p.id);
	expect(parts.length).toBeGreaterThan(1);
	for (const p of parts) setHidden(p, 1);
	try {
		await command(page, '/reveal');
		// The Work's one tile, standing for every part on the shelf.
		await openShelfOfSome(page, parts, 'Work unhide', 1);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await page.locator('.grid .tile').click();
		await expect(page.getByText(`${parts.length} SELECTED`)).toBeVisible();
		// The UNHIDE drawn for a Work's parts is the Work's own cell.
		const cell = bar(page).getByRole('button', { name: 'UNHIDE', exact: true });
		await expect(cell).toHaveAttribute('formaction', '/?/showAll');
		const lose = libraryPost('showAll');
		await page.route(lose, (route) => route.abort());
		let asked = 0;
		page.on('request', (r) => {
			if (r.method() === 'POST' && lose(new URL(r.url()))) asked++;
		});
		await cell.click();
		await expect.poll(() => asked).toBe(1);
		await expect(page.locator('.fold-refused')).toHaveText(NOT_SHOWN);
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		expect(parts.map(hiddenNow)).toEqual(parts.map(() => 1));
		await expect(bar(page)).toBeVisible();
		await page.unroute(lose);
		await cell.click();
		await expect.poll(() => parts.map(hiddenNow)).toEqual(parts.map(() => 0));
		await expect(bar(page)).toHaveCount(0);
		await expect(errorPage(page)).toHaveCount(0);
	} finally {
		for (const p of parts) setHidden(p, 0);
	}
});

test('the bulk bar: a FAV that cannot wait (reveal on) with nobody answering says NOT SAVED over the bar, with no error page and nothing kept', async ({
	page
}) => {
	const ids = bulkPair(2);
	const before = ids.map(stored);
	await command(page, '/reveal');
	await openShelfOf(page, ids, 'Bulk fav under reveal');
	const lose = libraryPost('bulk|favourite');
	await page.route(lose, (route) => route.abort());
	await selectAll(page, 2);
	let asked = 0;
	page.on('request', (r) => {
		if (r.method() === 'POST' && lose(new URL(r.url()))) asked++;
	});
	await bar(page).getByRole('button', { name: 'FAV', exact: true }).click();
	await expect.poll(() => asked).toBe(1);
	await expect(page.locator('.fold-refused')).toHaveText(
		'NOT SAVED · THE WORKSTATION DID NOT ANSWER'
	);
	await expect(errorPage(page)).toHaveCount(0);
	await expect(bar(page)).toBeVisible();
	expect(await savesWaiting(page)).toEqual([]);
	expect(ids.map(stored)).toEqual(before);
});

/**
 * A series of the case's own, made beside a loose novel of the seed (its root),
 * so deleting it shifts no other case's pick: the seed's own are found by place.
 */
function ownSeries(title: string): number {
	const id = ownId();
	const db = new Database(dbPath);
	try {
		const { root } = db
			.prepare('SELECT root_id AS root FROM series WHERE id = ?')
			.get(looseNovel(0)) as { root: number };
		const now = Date.now();
		db.prepare(
			`INSERT INTO series (id, root_id, title, kind, hue, added_at, indexed_at)
			VALUES (?, ?, ?, 'novel', 0, ?, ?)`
		).run(id, root, title, now, now);
	} finally {
		db.close();
	}
	return id;
}
/** Deleted on the workstation behind the page's back, its shelves and the rest going with it. */
function deleteNow(id: number) {
	const db = new Database(dbPath);
	try {
		db.pragma('foreign_keys = ON');
		db.prepare('DELETE FROM series WHERE id = ?').run(id);
	} finally {
		db.close();
	}
}
/** SvelteKit's error page, drawn by `+error.svelte` over the screen for any status. */
const errorPage = (page: Page) => page.locator('section.error');

test('the library sheet: a rating that waited for a series deleted since is refused when sent, and the band says so', async ({
	page
}) => {
	const id = ownSeries('Deleted While Its Rating Waited');
	try {
		await openShelfOf(page, [id], 'Gone since');
		const lose = libraryPost('rate');
		await page.route(lose, (route) => route.abort());
		const sheet = await holdOnly(page);
		await sheet.getByRole('button', { name: 'Rate 6 of 10' }).click();
		await expect(sheet.locator('.lab-top')).toHaveText('WAITING TO SEND');
		await expect.poll(() => savesWaiting(page)).toEqual([`save:rating:${id}`]);
		await page.keyboard.press('Escape');
		deleteNow(id);
		const sent = postsTo(page, lose);
		await page.unroute(lose);
		await page.goto('/settings');
		const told = saveBands(page).filter({ hasText: 'THE SERIES IS GONE OR HIDDEN' });
		await expect(told).toHaveText(/1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN/, {
			timeout: RETRY_MS * 2
		});
		// It was sent and refused, not dropped unsent.
		expect(sent.length).toBeGreaterThan(0);
		await told.getByRole('button', { name: 'OK' }).click();
		await expect.poll(() => queued(page)).toEqual([]);
		await expect(saveBands(page)).toHaveCount(0);
	} finally {
		deleteNow(id);
	}
});

test('the library sheet and the bulk bar: a press for a series deleted in another tab puts no error page up', async ({
	page
}) => {
	const [one, two] = [ownSeries('Deleted Under The Sheet'), ownSeries('Deleted Under The Bar')];
	try {
		// The sheet: open on the tile, the series deleted elsewhere, then RATE.
		await openShelfOf(page, [one], 'Gone under the sheet');
		const sheet = await holdOnly(page);
		deleteNow(one);
		const answered = page.waitForResponse((r) => libraryPost('rate')(new URL(r.url())));
		await sheet.getByRole('button', { name: 'Rate 6 of 10' }).click();
		// A 404, in the body (a failure) or as the answer's own status (an error).
		const answer = await answered;
		expect((await answer.json()).status ?? answer.status()).toBe(404);
		// It reads the series again, finds it gone and closes; the list drops the tile.
		await expect(sheet).toBeHidden();
		await expect(page.locator('.grid .tile')).toHaveCount(0);
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);

		// The bar: the series selected, deleted elsewhere, then RATE over the selection.
		await openShelfOf(page, [two], 'Gone under the bar');
		await selectAll(page, 1);
		deleteNow(two);
		await bar(page).getByRole('button', { name: 'Rate 6 of 10' }).click();
		await expect(page.locator('.fold-refused')).toContainText('THE SERIES IS GONE OR HIDDEN');
		await expect(bar(page)).toBeVisible();
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
	} finally {
		deleteNow(one);
		deleteNow(two);
	}
});

test('the library tile: a FAV or rating tap for a series deleted in another tab raises no band, drops the tile, and is not sent again', async ({
	page
}) => {
	const [one, two] = [
		ownSeries('Deleted Under The Tile Fav'),
		ownSeries('Deleted Under The Tile Rating')
	];
	try {
		await openShelfOf(page, [one, two], 'Gone under the tiles');
		const tiles = page.locator('.grid .tile');
		const asked = libraryPost('favourite|rate');
		// FAV on the first: deleted elsewhere, then tapped; the workstation answers 404.
		deleteNow(one);
		const favAnswer = page.waitForResponse((r) => libraryPost('favourite')(new URL(r.url())));
		await tiles
			.filter({ hasText: /Deleted Under The Tile Fav/i })
			.getByRole('button', { name: 'Favourite' })
			.click();
		await favAnswer;
		await expect(tiles).toHaveCount(1);
		// The rating on the second, the same way.
		deleteNow(two);
		const rateAnswer = page.waitForResponse((r) => libraryPost('rate')(new URL(r.url())));
		const left = tiles.filter({ hasText: /Deleted Under The Tile Rating/i });
		await left.getByRole('button', { name: /^Rate, / }).click();
		await left.getByRole('button', { name: 'Rate 6 of 10' }).click();
		await rateAnswer;
		await expect(tiles).toHaveCount(0);
		// It answered: no NOT SAVED band, and nothing says it did not.
		await expect(saveBands(page).filter({ hasText: 'NOT SAVED' })).toHaveCount(0);
		await expect(page.getByText(/DID NOT ANSWER/)).toHaveCount(0);
		await expect(errorPage(page)).toHaveCount(0);
		expect(await savesWaiting(page)).toEqual([]);
		// A move inside the app (not a load, which would empty the tab's memory)
		// nudges every failed save: nothing is left to send again.
		const again = postsTo(page, asked);
		await page.locator('a.search-hint').click();
		await page.waitForURL(/\/search$/);
		// The nudge runs in `afterNavigate`, just after the address moves, and
		// `networkidle` is the first load's, not this move's: the old code's
		// RETRY was sent within that moment, so the absence is read after it.
		await page.waitForTimeout(3_000);
		expect(again).toEqual([]);
		await expect(saveBands(page).filter({ hasText: 'NOT SAVED' })).toHaveCount(0);
	} finally {
		deleteNow(one);
		deleteNow(two);
	}
});
