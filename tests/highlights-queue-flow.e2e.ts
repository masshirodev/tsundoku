import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, readerReady, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { ANSWER_MS, RETRY_MS } from '../src/lib/cache/pending-highlights';
import { startPreview } from './highlights-preview';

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
	server = await startPreview(
		() =>
			spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
				env: {
					...process.env,
					DATABASE_PATH: dbPath,
					TSUNDOKU_TOKEN: E2E_TOKEN,
					TSUNDOKU_ANILIST: 'off',
					LIBRARY_ROOT: join(scratch, 'library'),
					TRASH_DIR: join(scratch, 'trash'),
					TSUNDOKU_HOME: join(scratch, 'home')
				},
				stdio: 'ignore'
			}),
		base,
		'the highlights queue preview'
	);
});

test.afterAll(() => {
	server?.kill();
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

/** The device's own queue, read from IndexedDB as the app wrote it. */
const queued = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ key: string; refused: string | null }[]>((ok, no) => {
				const r = indexedDB.open('tsundoku.highlights-queue', 1);
				r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'key' });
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
