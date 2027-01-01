import { execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { E2E_TOKEN } from '../playwright.config';
import { placeOnPage, storedPlace } from '../src/lib/reader/strip-place';
import { expect, test } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';

/**
 * Where ▶ CONTINUE opens a chapter (doc/TEXT-READER.md,
 * doc/SERIES.md): a chapter left midway resumes, in both readers. Runs in
 * tablet-portrait on a seeded database and an OS port of its own, the
 * `works-flow` arrangement, because every case here writes reading and marks
 * that a shared series' CONTINUE row, progress line and history would show.
 */
test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ serviceWorkers: 'block' });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const dbPath = join(tmpdir(), `tsundoku-e2e-resume-${process.pid}.sqlite`);
const wipe = () => {
	for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
};
let server: ChildProcess | null = null;
let db: Database.Database;

test.use({ baseURL: base });

test.beforeAll(async () => {
	// Seed, spawn and first answer: past the default 30 s on a loaded box.
	test.setTimeout(120_000);
	wipe();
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
				LIBRARY_ROOT: join(tmpdir(), `tsundoku-e2e-resume-empty-${process.pid}`),
				TSUNDOKU_HOME: join(tmpdir(), `tsundoku-e2e-resume-home-${process.pid}`)
			})),
		base,
		'the reader-resume preview',
		{ tries: 240, waitMs: 250 }
	);
	// Answering is not ready: the login page answering 200 is.
	for (let i = 0; i < 240; i++) {
		try {
			if ((await fetch(`${base}/login`)).ok) break;
		} catch {
			// Not ready yet.
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	db = new Database(dbPath, { readonly: true });
});

test.afterAll(async () => {
	db?.close();
	await stopPreview(server);
	wipe();
});

const row = (title: string, number: number) =>
	db
		.prepare(
			`SELECT e.id AS entry, s.id AS series, e.read_at AS readAt,
				e.last_position AS place, e.last_offset AS offset
			FROM entries e JOIN series s ON s.id = e.series_id
			WHERE s.title = ? AND e.position = ? AND e.shadowed = 0`
		)
		.get(title, number) as {
		entry: number;
		series: number;
		readAt: number | null;
		place: number | null;
		offset: number | null;
	};

const atOf = (page: Page) => new URL(page.url()).searchParams.get('at') ?? '';
const continueLink = (page: Page) => page.getByRole('link', { name: /▶ CONTINUE/ }).first();

async function openSeries(page: Page, series: number) {
	await page.goto(`/series/${series}`);
	await expect(continueLink(page)).toBeVisible();
}

/** ▶ CONTINUE, by the app's own button, from a document that holds nothing of the reader's. */
async function continueText(page: Page, series: number) {
	await openSeries(page, series);
	await continueLink(page).click();
	await page.waitForURL(/\/read\//);
	await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
}

/** The character `?at=b.o` names is on screen, inside the page's box. */
const onScreen = (page: Page, b: number) =>
	page.evaluate((b) => {
		const block = document.querySelector<HTMLElement>(`.blocks:not(.next) [data-b="${b}"]`);
		if (!block) return 'no block';
		const r = document.createRange();
		r.selectNodeContents(block);
		const c = r.getClientRects()[0];
		const box = document.querySelector('.page')!.getBoundingClientRect();
		return c.left + 1 >= box.left && c.left <= box.right && c.top >= box.top && c.top <= box.bottom
			? 'on screen'
			: `off screen at ${Math.round(c.left)},${Math.round(c.top)}`;
	}, b);

/** The top margin: always the controls, never a word. */
const middle = async (page: Page) => {
	const v = page.viewportSize()!;
	await page.mouse.click(v.width / 2, 30);
};

/** Larger type and half the page, the app's own settings: a seeded chapter of several pages. */
async function severalPages(page: Page) {
	await middle(page);
	await page.getByRole('button', { name: /^(PAGED|SCROLL) · / }).click();
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await sheet.getByRole('radio', { name: 'PAGED' }).click();
	for (let i = 0; i < 14; i++) {
		const larger = sheet.getByRole('button', { name: 'Larger' });
		if (await larger.isDisabled()) break;
		await larger.click();
	}
	await sheet
		.getByRole('radiogroup', { name: 'Width' })
		.getByRole('radio', { name: '50%', exact: true })
		.click();
	await sheet.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(page.locator('.text-reader')).not.toHaveClass(/scroll/);
}

/** How many pages the open chapter's flow lays out to, from the flow itself. */
const pagesNow = (page: Page) =>
	page.locator('.flow').evaluate((el: HTMLElement) => {
		const box = el.parentElement!;
		const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
		return Math.round((el.scrollWidth + gap) / (box.clientWidth + gap));
	});

async function turnForward(page: Page) {
	const where = () =>
		page.evaluate(() => document.querySelector<HTMLElement>('.flow')?.style.transform ?? '');
	const before = await where();
	const v = page.viewportSize()!;
	await page.mouse.click(v.width - 40, v.height / 2);
	await expect.poll(where).not.toBe(before);
}

/** The `?at=` the reader has settled on: unchanged for a moment past its own 800 ms wait. */
async function settledAt(page: Page) {
	await expect
		.poll(
			async () => {
				const first = atOf(page);
				await page.waitForTimeout(1000);
				return first !== '' && first === atOf(page);
			},
			{ timeout: 20_000 }
		)
		.toBe(true);
	return atOf(page);
}

test.describe('the text reader resumes the saved place', () => {
	test("the seed's novel in progress opens at its saved block, from a fresh context", async ({
		page
	}) => {
		const { series, place } = row('Mushoku Tensei', 13);
		expect(place).toBe(7);
		await continueText(page, series);
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe('7.0');
		await expect.poll(() => onScreen(page, 7)).toBe('on screen');
	});

	test('a place the reader saved midway is the one ▶ CONTINUE comes back to', async ({ page }) => {
		const { entry } = row('Villainess Level 99', 2);
		// From its top: one turn from the seed's block 7 can land on the last
		// page, which finishes the chapter.
		await page.goto(`/read/${entry}?at=0.0`);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await severalPages(page);
		await expect.poll(() => pagesNow(page)).toBeGreaterThan(2);
		const before = await settledAt(page);
		await turnForward(page);
		await expect.poll(() => atOf(page), { timeout: 10_000 }).not.toBe(before);
		const left = await settledAt(page);
		expect(left).not.toBe('0.0');
		await middle(page);
		await page.getByRole('link', { name: 'Back to the series' }).click();
		await expect(continueLink(page)).toBeVisible();
		// A fresh document: the place can come only from the server.
		await page.reload();
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe(left);
	});

	test('an explicit ?at=0.0 is a place: the top, whatever the server saved', async ({ page }) => {
		const { series, entry } = row('Tensei Shitara Ken Deshita', 2);
		await page.request.post(`${base}/api/reading`, {
			data: { seriesId: series, entryId: entry, kind: 'page', page: 7, offset: 0, total: 15 },
			headers: { origin: base }
		});
		expect(row('Tensei Shitara Ken Deshita', 2).place).toBe(7);
		await page.goto(`/read/${entry}?at=0.0`);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe('0.0');
		await expect.poll(() => onScreen(page, 0)).toBe('on screen');
	});

	test("a saved block past the chapter's end opens at the top and settles there", async ({
		page
	}) => {
		const { series, entry } = row('Tensei Shitara Ken Deshita', 1);
		await page.request.post(`${base}/api/reading`, {
			data: { seriesId: series, entryId: entry, kind: 'page', page: 999, offset: 0, total: 1 },
			headers: { origin: base }
		});
		expect(row('Tensei Shitara Ken Deshita', 1).place).toBe(999);
		await continueText(page, series);
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe('0.0');
		await expect.poll(() => onScreen(page, 0)).toBe('on screen');
		await expect.poll(() => row('Tensei Shitara Ken Deshita', 1).place).toBe(0);
	});
});

// ---- MARK UNREAD starts a read chapter from the top; UNDO of MARK READ THROUGH keeps the place -----

// A manga's row prints its number; a novel's row prints its label instead.
const rowOf = (page: Page, n: number) =>
	page.locator(
		`.entry:has(.num:text-is("${n}")) .entry-btn, .entry:has(:text-is("Vol. ${n}")) .entry-btn`
	);
const imageMeta = (page: Page) => page.locator('header[aria-label="Reader"] .meta');

/** A finished chapter folds with the ones before it: # opens the fold, as the app does. */
async function showRow(page: Page, n: number) {
	if ((await rowOf(page, n).count()) > 0) return;
	await page.getByRole('button', { name: 'Go to chapter number' }).click();
	await page.getByLabel('GO TO #').fill(String(n));
	await page.getByLabel('GO TO #').press('Enter');
	await expect(rowOf(page, n)).toBeVisible();
}

/** The bulk bar's MARK UNREAD on one chapter, as the app does it. */
async function markUnread(page: Page, series: number, n: number) {
	await page.goto(`/series/${series}`);
	await showRow(page, n);
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await rowOf(page, n).click();
	await page.getByRole('button', { name: /MARK UNREAD/ }).click();
	await expect
		.poll(() =>
			db
				.prepare(
					`SELECT read_at FROM entries e WHERE e.series_id = ? AND e.position = ? AND e.shadowed = 0`
				)
				.get(series, n)
		)
		.toEqual({ read_at: null });
}

/** The long press on a chapter row: its context menu, as tests/series-flow.e2e.ts presses it. */
async function markThrough(page: Page, series: number, n: number, label: string) {
	await page.goto(`/series/${series}`);
	await showRow(page, n);
	await rowOf(page, n).click({ button: 'right' });
	await expect(page.getByText(`MARKED READ THROUGH ${label}`)).toBeVisible();
}

/** The last page, which is what finishes an image chapter: `markFinished` on settling there. */
async function finishImage(page: Page, entry: number) {
	const finished = page.waitForRequest(
		(r) => r.url().endsWith('/api/reading') && r.postDataJSON()?.kind === 'finish'
	);
	await page.goto(`/read/${entry}?p=last`);
	await finished;
}

/** The scrubber's last page: arriving there is what sends a novel's `finish`. */
async function finishText(page: Page, entry: number) {
	const finished = page.waitForRequest(
		(r) => r.url().endsWith('/api/reading') && r.postDataJSON()?.kind === 'finish'
	);
	await page.goto(`/read/${entry}?at=0.0`);
	await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
	await severalPages(page);
	await expect.poll(() => pagesNow(page)).toBeGreaterThan(2);
	// severalPages left the controls up: the scrubber is there.
	const track = page.locator('[role="slider"][aria-label="Page in chapter"]');
	const box = (await track.boundingBox())!;
	await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
	await finished;
	await expect.poll(() => row('Mushoku Tensei', 13).readAt).not.toBeNull();
}

test.describe('MARK UNREAD starts a finished chapter from the top, in both readers', () => {
	test('an image chapter finished, then MARK UNREAD: ▶ CONTINUE opens page 1', async ({ page }) => {
		const { series, entry } = row('Hikaru ga Shinda Natsu', 29);
		await finishImage(page, entry);
		await expect.poll(() => row('Hikaru ga Shinda Natsu', 29).readAt).not.toBeNull();
		expect(row('Hikaru ga Shinda Natsu', 29).place).toBeGreaterThan(0);
		await markUnread(page, series, 29);
		await expect.poll(() => row('Hikaru ga Shinda Natsu', 29).place).toBeNull();
		await page.goto(`/series/${series}`);
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await page.keyboard.press('Escape');
		await expect(imageMeta(page)).toContainText('P. 1 OF');
	});

	test('an image chapter finished, MARK READ, then MARK UNREAD: ▶ CONTINUE opens page 1', async ({
		page
	}) => {
		const { series, entry } = row('Hikaru ga Shinda Natsu', 30);
		await finishImage(page, entry);
		await expect.poll(() => row('Hikaru ga Shinda Natsu', 30).readAt).not.toBeNull();
		// The reported case: MARK READ over a chapter already read changes nothing.
		const post = await page.request.post(`${base}/series/${series}?/mark`, {
			headers: { origin: base, 'x-sveltekit-action': 'true' },
			form: { read: '1', entry: String(entry) }
		});
		expect(post.ok()).toBe(true);
		expect(row('Hikaru ga Shinda Natsu', 30).place).toBeGreaterThan(0);
		await markUnread(page, series, 30);
		await expect.poll(() => row('Hikaru ga Shinda Natsu', 30).place).toBeNull();
		await page.goto(`/series/${series}`);
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await page.keyboard.press('Escape');
		await expect(imageMeta(page)).toContainText('P. 1 OF');
	});

	test('a novel finished, then MARK UNREAD: ▶ CONTINUE opens at its top', async ({ page }) => {
		const { series, entry } = row('Mushoku Tensei', 13);
		await finishText(page, entry);
		expect(row('Mushoku Tensei', 13).place).toBeGreaterThan(0);
		await markUnread(page, series, 13);
		await expect.poll(() => row('Mushoku Tensei', 13).place).toBeNull();
		await continueText(page, series);
		expect(new URL(page.url()).pathname).toBe(`/read/${entry}`);
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe('0.0');
		await expect.poll(() => onScreen(page, 0)).toBe('on screen');
	});
});

test.describe('UNDO of a long-press MARK READ THROUGH resumes the chapter', () => {
	test('an image chapter read halfway: UNDO, then ▶ CONTINUE opens the page it was left on', async ({
		page
	}) => {
		const { series, entry, place } = row('Lookism', 481);
		// The seed's in-progress chapter, on a page of its own.
		expect(place).toBe(11);
		await markThrough(page, series, 481, 'CH. 481');
		await expect.poll(() => row('Lookism', 481).readAt).not.toBeNull();
		await page.getByRole('button', { name: 'UNDO' }).click();
		await expect(page.getByText('MARKED READ THROUGH CH. 481')).toHaveCount(0);
		await expect.poll(() => row('Lookism', 481).readAt).toBeNull();
		await expect.poll(() => row('Lookism', 481).place).toBe(11);
		await page.reload();
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await page.keyboard.press('Escape');
		await expect(imageMeta(page)).toContainText('P. 12 OF');
	});

	test('a novel read halfway: UNDO, then ▶ CONTINUE resumes its block and character', async ({
		page
	}) => {
		const { series, entry, place, offset } = row('Villainess Level 99', 2);
		// Case 2 left it midway, through the reader itself.
		expect(place).toBeGreaterThan(0);
		await markThrough(page, series, 2, 'VOL. 2');
		await expect.poll(() => row('Villainess Level 99', 2).readAt).not.toBeNull();
		await page.getByRole('button', { name: 'UNDO' }).click();
		await expect.poll(() => row('Villainess Level 99', 2).readAt).toBeNull();
		await continueText(page, series);
		expect(new URL(page.url()).pathname).toBe(`/read/${entry}`);
		await expect.poll(() => atOf(page), { timeout: 10_000 }).toBe(`${place}.${offset ?? 0}`);
	});

	test('UNDO after a chapter was read on elsewhere leaves it, and says so', async ({ page }) => {
		const { series, entry } = row('Isekai Yakkyoku', 1);
		const posted = await page.request.post(`${base}/api/reading`, {
			data: { seriesId: series, entryId: entry, kind: 'page', page: 3, total: 24 },
			headers: { origin: base }
		});
		expect(posted.ok()).toBe(true);
		await markThrough(page, series, 1, 'CH. 1');
		await expect.poll(() => row('Isekai Yakkyoku', 1).readAt).not.toBeNull();
		// Another tab's reader, still open on it, posts a new place after the press.
		const later = await page.request.post(`${base}/api/reading`, {
			data: { seriesId: series, entryId: entry, kind: 'page', page: 9, total: 24 },
			headers: { origin: base }
		});
		expect(later.ok()).toBe(true);
		await page.getByRole('button', { name: 'UNDO' }).click();
		await expect(page.getByText('1 READ OR MARKED SINCE · LEFT AS IT IS')).toBeVisible();
		expect(row('Isekai Yakkyoku', 1).readAt).not.toBeNull();
		expect(row('Isekai Yakkyoku', 1).place).toBe(9);
	});
});

// ---- the vertical strip resumes inside the page it was left on --------------------------

/**
 * How far down page [index] of chapter [entry] the reading line falls (the
 * middle of the screen, where the strip reads the page being read), as a
 * fraction of the page's height; null while the page is not on the strip.
 */
const placeAtLine = (page: Page, entry: number, index: number) =>
	page.evaluate(
		([e, i]) => {
			const el = document.querySelector(`[data-entry="${e}"][data-index="${i}"]`);
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return (innerHeight / 2 - r.top) / r.height;
		},
		[entry, index] as const
	);

/** The place at the reading line, once it has stayed put a moment: pages and neighbours arrive first. */
async function settledPlace(page: Page, entry: number, index: number) {
	let last: number | null = null;
	await expect
		.poll(
			async () => {
				const now = await placeAtLine(page, entry, index);
				const still = now !== null && last !== null && Math.abs(now - last) < 0.001;
				last = now;
				return still;
			},
			{ timeout: 20_000, intervals: [500] }
		)
		.toBe(true);
	return last!;
}

/** The strip's place saved on [index] of [entry], as its settle sends it. */
async function leaveAt(page: Page, series: number, entry: number, index: number, place: number) {
	const res = await page.request.post(`${base}/api/reading`, {
		data: {
			seriesId: series,
			entryId: entry,
			kind: 'page',
			page: index,
			offset: storedPlace(index, place),
			durationMs: 0
		},
		headers: { origin: base }
	});
	expect(res.ok()).toBe(true);
}

/**
 * Every page size in a SvelteKit `__data.json` made 0 x 0. Its nodes are
 * devalue's flat arrays, where an object's values are indices into the same
 * array: each `{w, h}` is pointed at one 0 added at the end.
 */
function zeroSizes(text: string): string {
	return text
		.split('\n')
		.map((line) => {
			if (!line.trim()) return line;
			const json = JSON.parse(line) as { nodes?: unknown[]; data?: unknown[] };
			const fix = (node: unknown) => {
				const flat = (node as { data?: unknown } | null)?.data;
				if (!Array.isArray(flat)) return;
				let zero = -1;
				for (const o of flat.slice()) {
					if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
					const keys = Object.keys(o);
					if (keys.length !== 2 || !('w' in o) || !('h' in o)) continue;
					if (zero < 0) zero = flat.push(0) - 1;
					Object.assign(o, { w: zero, h: zero });
				}
			};
			json.nodes?.forEach(fix);
			fix(json);
			return JSON.stringify(json);
		})
		.join('\n');
}

/**
 * Chapter [entry] as a chapter read online draws it: no page has a size in
 * the reader's data (src/lib/server/pages/online.ts serves 0 x 0), so every
 * box is the strip's guess, and its images, a long-strip source's, are
 * 800 x 6000 and arrive [late] ms after they are asked for. Opened by ▶
 * CONTINUE, a navigation inside the app: a document load would wait behind
 * the held images for its own scripts, every connection to the server taken.
 * With [fails], page [fails.index]'s first request fails [fails.after] ms
 * after it is asked for; RETRY's own (PageImage's `retry=`) is served late.
 */
async function continueOnline(
	page: Page,
	series: number,
	entry: number,
	late: number,
	fails?: { index: number; after: number }
) {
	const tall = await sharp({
		create: { width: 800, height: 6000, channels: 3, background: { r: 40, g: 50, b: 70 } }
	})
		.png()
		.toBuffer();
	let failed = false;
	await page.route(`**/api/entries/${entry}/pages/*`, async (route) => {
		const url = new URL(route.request().url());
		if (
			fails &&
			!failed &&
			url.pathname.endsWith(`/pages/${fails.index}`) &&
			!url.searchParams.has('retry')
		) {
			failed = true;
			await new Promise((r) => setTimeout(r, fails.after));
			await route.abort();
			return;
		}
		await new Promise((r) => setTimeout(r, late));
		await route.fulfill({
			status: 200,
			headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store' },
			body: tall
		});
	});
	await page.route(`**/read/${entry}/__data.json*`, async (route) => {
		const res = await route.fetch();
		await route.fulfill({ response: res, body: zeroSizes(await res.text()) });
	});
	await openSeries(page, series);
	await continueLink(page).click();
	await page.waitForURL(new RegExp(`/read/${entry}`));
}

/** Whether page [index] of [entry] is still a guess, its image not in. */
const guessing = (page: Page, entry: number, index: number) =>
	page.locator(`[data-entry="${entry}"][data-index="${index}"] [data-guessing]`);

test.describe('the vertical strip resumes inside the page it was left on', () => {
	// The app's own zoom on the strip: each seeded page three screens tall, a
	// manhwa's long page. A fresh document reads it from the device's settings.
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => localStorage.setItem('tsundoku.reader.zoom.vertical.wide', '3'));
	});

	test('left partway down page 3: opening the chapter, a reload and a step back come back to that point', async ({
		page
	}) => {
		const { series, entry } = row('Lookism', 495);
		await page.goto(`/read/${entry}?p=3`);
		const third = page.locator(`[data-entry="${entry}"][data-index="2"]`);
		await expect(third).toBeVisible({ timeout: 15_000 });
		const tall = await third.evaluate((el) => el.getBoundingClientRect().height / innerHeight);
		expect(tall).toBeGreaterThan(2);
		await settledPlace(page, entry, 2);
		// Seven tenths down page 3, at the reading line: most of a page past its top.
		await page.evaluate(
			([e]) => {
				const r = document
					.querySelector(`[data-entry="${e}"][data-index="2"]`)!
					.getBoundingClientRect();
				scrollBy({ top: r.top + 0.7 * r.height - innerHeight / 2, behavior: 'instant' });
			},
			[entry] as const
		);
		expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);
		// Saved where the page is: the server's row, and the URL.
		await expect
			.poll(
				() => {
					// The settle at the page's top comes first; the one after the scroll replaces it.
					// Stored with its page (strip-place.ts), so the row names page 3 twice.
					const { place, offset } = row('Lookism', 495);
					const at = place === null ? null : placeOnPage(offset, place);
					return place === 2 && at !== null && Math.abs(at - 7000) <= 10;
				},
				{ timeout: 10_000 }
			)
			.toBe(true);
		await expect.poll(() => new URL(page.url()).searchParams.get('p')).toBe('3');
		expect(Number(new URL(page.url()).searchParams.get('in'))).toBeCloseTo(7000, -1);

		// A reload: the URL's place.
		await page.reload();
		await expect(third).toBeVisible({ timeout: 15_000 });
		expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);

		// Left for another document: the close on the way out keeps the place.
		await page.goto(`/series/${series}`);
		await expect(continueLink(page)).toBeVisible();
		await expect
			.poll(() => Math.abs((placeOnPage(row('Lookism', 495).offset, 2) ?? 0) - 7000))
			.toBeLessThanOrEqual(10);
		// ▶ CONTINUE opens the chapter with no ?p: the server's place.
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await expect(third).toBeVisible({ timeout: 15_000 });
		expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);

		// Out by the reader's ←, a step back in history, then the browser's
		// step into the reader again: a popstate, with SvelteKit's own scroll.
		await middle(page);
		await page.getByRole('link', { name: 'Back to the series' }).click();
		await expect(continueLink(page)).toBeVisible();
		await page.goForward();
		await expect(third).toBeVisible({ timeout: 15_000 });
		expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);
	});

	test.describe('a chapter read online', () => {
		// The page images are this test's own (`continueOnline`); a service worker
		// would answer them past `page.route`.
		test.use({ serviceWorkers: 'block' });

		test('left partway down a page read online: its image, far taller than the guess, keeps that point', async ({
			page
		}) => {
			const { series, entry } = row('Lookism', 492);
			await leaveAt(page, series, entry, 2, 7000);
			await continueOnline(page, series, entry, 2500);
			// Placed on a guess: page 3's box is the strip's, not its image's.
			await expect(guessing(page, entry, 2)).toBeAttached({ timeout: 15_000 });
			const guessed = await page
				.locator(`[data-entry="${entry}"][data-index="2"]`)
				.evaluate((el) => el.getBoundingClientRect().height / innerHeight);
			// Page 3 and the pages above it in, each far taller than the guess.
			// Page 1 ends up screens above the line, too far for a lazy image to
			// be asked for: asked for here, it arrives above the place, later.
			await expect(guessing(page, entry, 2)).toHaveCount(0, { timeout: 20_000 });
			await page
				.locator(`[data-entry="${entry}"][data-index="0"] img`)
				.evaluate((img: HTMLImageElement) => (img.loading = 'eager'));
			for (const i of [0, 1])
				await expect(guessing(page, entry, i)).toHaveCount(0, { timeout: 20_000 });
			const real = await page
				.locator(`[data-entry="${entry}"][data-index="2"]`)
				.evaluate((el) => el.getBoundingClientRect().height / innerHeight);
			expect(real).toBeGreaterThan(guessed * 3);
			expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);
			// Still for longer than both settles wait: what they sent is that point too.
			await page.waitForTimeout(1500);
			const { place, offset } = row('Lookism', 492);
			expect(place).toBe(2);
			expect(Math.abs(placeOnPage(offset, 2)! - 7000)).toBeLessThanOrEqual(10);
			expect(Number(new URL(page.url()).searchParams.get('in'))).toBeCloseTo(7000, -1);
		});

		test('while a page read online is a guess, what the strip sends is the place it opened at', async ({
			page
		}) => {
			// Three hundredths down page 1 of a chapter read alone (CHAPTERS: STOP AT
			// THE END), with nothing above its first page but the stop band: on the
			// guess, a box under three screens tall, the strip cannot scroll that
			// point down to the middle, and what the line crosses is not the place.
			await page.addInitScript(() =>
				localStorage.setItem('tsundoku.reader.chapters', JSON.stringify('stop'))
			);
			const { series, entry } = row('Lookism', 491);
			await leaveAt(page, series, entry, 0, 300);
			await continueOnline(page, series, entry, 8000);
			await expect(guessing(page, entry, 0)).toBeAttached({ timeout: 15_000 });
			const measured = await settledPlace(page, entry, 0);
			expect(
				measured,
				'the arrangement: the guess cannot bring the place to the line'
			).toBeGreaterThan(0.05);
			// The page's settle has run on the guess by now, and the image is still on its way.
			await page.waitForTimeout(1500);
			await expect(guessing(page, entry, 0)).toBeAttached();
			expect(row('Lookism', 491)).toMatchObject({ place: 0, offset: storedPlace(0, 300) });
			expect(new URL(page.url()).searchParams.get('in')).toBe('300');
			// Its image in, tall enough: the point at the line.
			await expect(guessing(page, entry, 0)).toHaveCount(0, { timeout: 20_000 });
			expect(await settledPlace(page, entry, 0)).toBeCloseTo(0.03, 2);
		});

		test('a reader who scrolls on before the image arrives is not pulled back to the place', async ({
			page
		}) => {
			const { series, entry } = row('Lookism', 488);
			await leaveAt(page, series, entry, 2, 7000);
			await continueOnline(page, series, entry, 5000);
			await expect(guessing(page, entry, 2)).toBeAttached({ timeout: 15_000 });
			expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);
			// Read on, by the wheel, while page 3 is still a guess.
			await page.mouse.move(400, 400);
			await page.mouse.wheel(0, 600);
			const readOn = await settledPlace(page, entry, 2);
			expect(readOn).toBeGreaterThan(0.75);
			await expect(guessing(page, entry, 2)).toHaveCount(0, { timeout: 20_000 });
			// Its image in, about seven times the guess: the strip keeps the page's
			// top where the reader left it, far from seven tenths down.
			expect(await settledPlace(page, entry, 2)).toBeLessThan(0.5);
		});

		// A pin of what the reader already does, not the proof of a fix: the
		// hold is set while page 3 is still loading, its failure does not end
		// it, and RETRY's press is on a page, which does not let it go. No
		// opening places a page whose image has already failed (each places
		// before any image can answer), so that case has no road to test.
		test('a page read online whose image failed keeps the place through its RETRY', async ({
			page
		}) => {
			const { series, entry } = row('Lookism', 493);
			await leaveAt(page, series, entry, 2, 7000);
			await continueOnline(page, series, entry, 2500, { index: 2, after: 0 });
			const third = page.locator(`[data-entry="${entry}"][data-index="2"]`);
			const alert = third.getByRole('alert');
			await expect(alert).toContainText('P. 3 DID NOT LOAD', { timeout: 15_000 });
			const guessed = await third.evaluate((el) => el.getBoundingClientRect().height / innerHeight);
			// Held while it has failed: the page above arrives and reshapes, and what
			// the settles send is exactly the place it opened at, never one measured.
			await expect(guessing(page, entry, 1)).toHaveCount(0, { timeout: 20_000 });
			await page.waitForTimeout(1500);
			expect(row('Lookism', 493)).toMatchObject({ place: 2, offset: storedPlace(2, 7000) });
			expect(new URL(page.url()).searchParams.get('in')).toBe('7000');
			await alert.getByRole('button', { name: 'RETRY' }).click();
			// Its image in at last, far taller than the guess, and the pages above.
			await expect(guessing(page, entry, 2)).toHaveCount(0, { timeout: 20_000 });
			await expect(alert).toHaveCount(0);
			await page
				.locator(`[data-entry="${entry}"][data-index="0"] img`)
				.evaluate((img: HTMLImageElement) => (img.loading = 'eager'));
			for (const i of [0, 1])
				await expect(guessing(page, entry, i)).toHaveCount(0, { timeout: 20_000 });
			const real = await third.evaluate((el) => el.getBoundingClientRect().height / innerHeight);
			expect(real).toBeGreaterThan(guessed * 3);
			expect(await settledPlace(page, entry, 2)).toBeCloseTo(0.7, 2);
			await page.waitForTimeout(1500);
			const { place, offset } = row('Lookism', 493);
			expect(place).toBe(2);
			expect(Math.abs(placeOnPage(offset, 2)! - 7000)).toBeLessThanOrEqual(10);
			expect(Number(new URL(page.url()).searchParams.get('in'))).toBeCloseTo(7000, -1);
		});
	});

	test('a strip scrolled on without a stop still sends each page it settles on, before it stops', async ({
		page
	}) => {
		const { entry } = row('Lookism', 490);
		const pages: number[] = [];
		page.on('request', (r) => {
			if (!r.url().includes('/api/reading')) return;
			const b = JSON.parse(r.postData() ?? '{}') as { kind?: string; page?: number };
			if (b.kind === 'page' && typeof b.page === 'number') pages.push(b.page);
		});
		await page.goto(`/read/${entry}?p=1`);
		await expect(page.locator(`[data-entry="${entry}"][data-index="2"]`)).toBeAttached({
			timeout: 15_000
		});
		await settledPlace(page, entry, 0);
		// A slow steady read, half a screen a second down pages three screens
		// tall: a page under the middle for several seconds each, and the strip
		// never still for the place's own settle.
		await page.evaluate(() => {
			const w = window as unknown as { scrolling: boolean };
			w.scrolling = true;
			const step = setInterval(() => scrollBy({ top: 15, behavior: 'instant' }), 20);
			setTimeout(() => {
				clearInterval(step);
				w.scrolling = false;
			}, 12_000);
		});
		await expect.poll(() => pages.some((p) => p >= 1), { timeout: 10_000 }).toBe(true);
		expect(await page.evaluate(() => (window as unknown as { scrolling: boolean }).scrolling)).toBe(
			true
		);
	});

	test('a chapter opened paged and switched to the strip opens its page at the top, not at the place left', async ({
		page
	}) => {
		// A series that opens R→L: the place was left on the strip, then the
		// chapter is opened in its own mode.
		const { series, entry } = row('Kusuriya no Hitorigoto', 22);
		await leaveAt(page, series, entry, 2, 7000);
		await openSeries(page, series);
		await continueLink(page).click();
		await page.waitForURL(new RegExp(`/read/${entry}`));
		await expect(page.locator('.reader')).not.toHaveClass(/vertical/);
		await expect.poll(() => new URL(page.url()).searchParams.get('p')).toBe('3');
		// The paged open sent no place, so the server keeps none.
		await expect.poll(() => row('Kusuriya no Hitorigoto', 22).offset).toBeNull();
		expect(row('Kusuriya no Hitorigoto', 22).place).toBe(2);

		// To the strip for this session, in the READING sheet (no REMEMBER:
		// the series' mode stays R→L for the rest of this serial file).
		await middle(page);
		await page.getByRole('button', { name: /R→L · / }).click();
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
		await sheet.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(page.locator('.reader')).toHaveClass(/vertical/);
		const third = page.locator(`[data-entry="${entry}"][data-index="2"]`);
		await expect(third).toBeVisible({ timeout: 15_000 });
		// Page 3, about three screens tall, with its top at the top of the
		// screen once the strip is still: not seven tenths down it at the middle.
		const top = () => third.evaluate((el) => el.getBoundingClientRect().top);
		let last: number | null = null;
		await expect
			.poll(
				async () => {
					const now = await top();
					const still = last !== null && Math.abs(now - last) < 0.5;
					last = now;
					return still;
				},
				{ timeout: 20_000, intervals: [500] }
			)
			.toBe(true);
		expect(
			await third.evaluate((el) => el.getBoundingClientRect().height / innerHeight)
		).toBeGreaterThan(2);
		expect(Math.abs(last!)).toBeLessThanOrEqual(2);
	});
});
