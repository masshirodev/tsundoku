import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { withAppBridge } from './app-bridge-stub';
import { backup } from './helpers/mihon-fixture';
import { animationsDone } from './helpers/settled';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';

/**
 * A failed save's band stack covers nothing outside the library either
 * (doc/WAITING.md, "The stack covers nothing: sheets sit above it"): with a
 * band up, the series screen's bulk bar and the room under its list, its page
 * menu, and /highlights' open item, EXPORT and SAVE CLIP's sheet each sit on
 * the stack, and each one's last control is pressed as a finger presses it;
 * so do the footers pinned at the foot of /words, /duplicates,
 * /duplicates/many, /settings/save, ON THIS PHONE, the import preview and
 * /links, in its candidates and in THE SAME WORK FOR THESE?, with a FAV's
 * band carried in from the library. A control that writes or starts work is
 * pressed with `trial`, which runs Playwright's hit-target check (the band
 * taking the pointer fails it) and does nothing.
 *
 * /highlights needs highlights, and the shared seed has none, so this file
 * seeds the seed into a database of its own, adds a quote and a clip, and
 * serves the same build on a port the OS gives it (highlights-flow's
 * arrangement); it writes nothing to the shared database, and leaves nothing
 * in its own (the import preview's case removes the preview its upload
 * records). /links' THE SAME WORK FOR THESE? comes only after a Ranobe LINK,
 * which writes, and needs a token and candidates, so its case has a world of
 * its own (`siblingsWorld`). It runs once, in tablet-portrait (a
 * `*-flow.e2e.ts`), with a phone's width and the desktop's two panes as
 * describes of their own.
 */
test.describe.configure({ timeout: 60_000 });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const scratch = join(tmpdir(), `tsundoku-e2e-save-band-flow-${process.pid}`);
const dbPath = join(scratch, 'library.sqlite');
let server: ChildProcess | null = null;
let quoteId = 0;
let clipId = 0;

test.use({ baseURL: base });

test.beforeAll(async () => {
	test.setTimeout(90_000);
	rmSync(scratch, { recursive: true, force: true });
	mkdirSync(scratch, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	// The clip's copy, a real one: SAVE CLIP's sheet reads its tracks before it offers SAVE.
	mkdirSync(join(scratch, 'highlights', 'clips'), { recursive: true });
	execFileSync('ffmpeg', [
		...['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=5:duration=2'],
		...['-pix_fmt', 'yuv420p', join(scratch, 'highlights', 'clips', '0123abcd.mkv')]
	]);
	const db = new Database(dbPath);
	try {
		const put = (kind: string, extra: string, values: unknown[]) =>
			Number(
				db
					.prepare(
						`INSERT INTO highlights (kind, series_id, entry_id, number, block, block_offset, page,
							clip_in, clip_out, series_title, series_kind, entry_label, quote, paragraph, context,
							colour, note, made_at, copy_path)
						VALUES (?, NULL, NULL, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, '', NULL, '', ?, ?)`
					)
					.run(kind, ...values, extra).lastInsertRowid
			);
		quoteId = put('quote', '', [
			3,
			3,
			null,
			null,
			'Lantern Street',
			'novel',
			'Ch. 3',
			'A line kept',
			'A line kept, in its paragraph.',
			Date.now()
		]);
		// Older lines, enough that the list outruns a desktop's window: the open
		// item beside it is then as tall as the window (panelFit), which is
		// where its bar met the stack.
		for (let i = 1; i <= 40; i++)
			put('quote', '', [
				i,
				i,
				null,
				null,
				'Lantern Street',
				'novel',
				`Ch. ${i}`,
				`An older line, ${i}`,
				`An older line, ${i}, in its paragraph.`,
				Date.now() - i * 3_600_000
			]);
		// Two lines one search finds alone: a list shorter than a desktop's
		// window, whose column ends above the window (and above the stack's room).
		for (const i of [1, 2])
			put('quote', '', [
				i,
				i,
				null,
				null,
				'Tide Ledger',
				'novel',
				`Ch. ${i}`,
				`A saltmarsh line, ${i}`,
				`A saltmarsh line, ${i}, in its paragraph.`,
				Date.now() - (60 + i) * 86_400_000
			]);
		// A clip kept with a copy: the open item offers SAVE CLIP, and its sheet.
		clipId = put('clip', 'clips/0123abcd.mkv', [
			7,
			null,
			724,
			816,
			'Harbour Lights',
			'anime',
			'Ep. 7',
			'',
			'',
			Date.now() - 60_000
		]);
		manyWorld(db);
		wordsWaiting(db);
	} finally {
		db.close();
	}
	// Vite itself, not through npx, so the pid killed is the server's own.
	server = await startPreview(
		() =>
			spawn(
				process.execPath,
				['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'],
				{
					env: {
						...process.env,
						DATABASE_PATH: dbPath,
						TSUNDOKU_TOKEN: E2E_TOKEN,
						TSUNDOKU_ANILIST: 'off',
						LIBRARY_ROOT: join(scratch, 'library'),
						TSUNDOKU_HOME: join(scratch, 'home'),
						HIGHLIGHTS_DIR: join(scratch, 'highlights'),
						COVER_DIR: join(scratch, 'covers')
					},
					stdio: 'ignore'
				}
			),
		base,
		'the save-band-flow preview'
	);
});

/**
 * Twelve pairs of books, each a doujin and its copy, as dupes-many seeds
 * them (no files: the list reads the pairs, and SETTLE is never carried out
 * here): /duplicates/many is then longer than the window. Added beside the
 * seed's own pairs, which /duplicates reviews.
 */
function manyWorld(db: Database.Database) {
	const root = db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).pluck().get() as number;
	const now = Date.UTC(2026, 10, 6, 12, 0);
	db.prepare(
		`INSERT INTO tags (namespace, value) VALUES ('language', 'english') ON CONFLICT DO NOTHING`
	).run();
	const book = (title: string) => {
		const s = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, path, added_at, indexed_at, origin_key, in_library, cover_key, rating)
					VALUES (?, ?, 'doujin', 'hentoid', 0, '', ?, ?, ?, 1, '', 0)`
				)
				.run(root, title, now, now, `hentoid:${title}`).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO series_tags (series_id, tag_id) SELECT ?, id FROM tags WHERE namespace = 'language' AND value = 'english'`
		).run(s);
		return Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, language, added_at, file, bytes, page_count, available)
					VALUES (?, 1, 'Book', '', 'english', ?, ?, 40000000, 3, 1)`
				)
				.run(s, now, title).lastInsertRowid
		);
	};
	for (let i = 1; i <= 12; i++) {
		const n = String(i).padStart(2, '0');
		const [a, b] = [book(`Twin Book ${n}`), book(`Twin Book ${n} copy`)];
		db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 1, ?, ?)`).run(
			a,
			b,
			JSON.stringify({
				rows: [1, 2, 3].map((p) => ({ a: p, b: p })),
				sizes: { [a]: [1600, 2318], [b]: [1200, 1739] }
			}),
			now
		);
	}
}

/** Words looked up and waiting for review (japanese-flow's lookup), enough that /words runs past the window. */
function wordsWaiting(db: Database.Database) {
	const series = db
		.prepare(`SELECT id FROM series WHERE title = 'Hoshi no Umi no Tabibito'`)
		.pluck()
		.get() as number;
	const words = [
		'東門',
		'西門',
		'南門',
		'北門',
		'山道',
		'川岸',
		'海辺',
		'空港',
		'駅前',
		'橋下',
		'森林',
		'野原',
		'雪国',
		'花畑'
	];
	const put = db.prepare(
		`INSERT INTO lookups (at, series_id, entry_id, place, lemma, surface, reading, pos, sentence)
		 VALUES (?, ?, NULL, 'P. 14', ?, ?, NULL, '名詞', ?)`
	);
	words.forEach((w, i) =>
		put.run(Date.now() - i * 60_000, series, w, w, `明後日の十時に、${w}へ。`)
	);
}

test.afterAll(() => {
	server?.kill();
	server = null;
	rmSync(scratch, { recursive: true, force: true });
});

/** SaveBand's own stack: other screens draw a `.stack` of their own. */
const STACK = '.stack:has(> .band[role="alert"])';
const band = (page: Page) => page.locator('[role="alert"]');

/** One rating lost on the series screen, as a dropped connection loses it. */
async function raiseRating(page: Page) {
	await page.route('**/series/*?/rate', (route) => route.fulfill({ status: 500 }));
	const panel = page.getByRole('region', { name: 'About this series' });
	await panel.getByRole('button', { name: 'Rate 4 of 10' }).click();
	await expect(band(page)).toHaveCount(1);
	await expect(band(page)).toContainText('NOT SAVED');
}

/** One FAV lost on a library tile: the band rides along to the next screen in memory. */
const isFav = (u: URL) => u.pathname === '/' && u.search === '?/favourite';
async function raiseFav(page: Page) {
	await page.route(isFav, (route) => route.fulfill({ status: 500 }));
	await page.goto('/?shelf=all&sort=title');
	const tile = page.locator('.grid .tile', { hasText: 'Hoshi no Umi no Tabibito' });
	await expect(tile).toBeVisible();
	await page.waitForLoadState('networkidle');
	// The tile may be under where the stack will be; the stack is what is tested.
	await tile.getByRole('button', { name: 'Favourite' }).evaluate((b: HTMLElement) => b.click());
	await expect(band(page)).toHaveCount(1);
}

/** Two FAVs lost on two tiles: two bands, a stack twice as tall. */
async function raiseTwoFavs(page: Page) {
	await raiseFav(page);
	const tile = page.locator('.grid .tile', { hasText: 'Dungeon Meshi' });
	await tile.getByRole('button', { name: 'Favourite' }).evaluate((b: HTMLElement) => b.click());
	await expect(band(page)).toHaveCount(2);
}

/** PUT BACK, and the lost writes let through again. */
async function lowerBand(page: Page) {
	await band(page)
		.getByRole('button', { name: /PUT BACK/ })
		.click();
	await expect(band(page)).toHaveCount(0);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
}

/** The series screen, opened from the library: a click, so nothing in memory is lost. */
async function openSeries(page: Page, title: string) {
	await page.goto('/?shelf=all&sort=title');
	await page.locator('.grid .tile', { hasText: title }).first().click();
	await page.waitForURL(/\/series\/\d+/);
	await page.waitForLoadState('networkidle');
}

/**
 * /highlights as a person reaches it, by a click, so the band comes along:
 * MORE's row below the desktop, the sidebar's on it.
 */
async function toHighlights(page: Page, wide: boolean, bands = 1) {
	if (wide) {
		await page.locator('.side-foot > a', { hasText: /^HIGHLIGHTS/ }).click();
	} else {
		await page.getByRole('button', { name: 'MORE' }).click();
		await page
			.getByRole('dialog', { name: 'More' })
			.getByRole('link', { name: /^HIGHLIGHTS →/ })
			.click();
	}
	await expect(page).toHaveURL(/\/highlights$/);
	await expect(band(page)).toHaveCount(bands);
}

/** Where the stack is, read once `el` has finished rising (a read mid-rise is the animation's). */
async function stackAndBox(page: Page, el: Locator) {
	await el.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
	await animationsDone(page);
	const box = (await el.boundingBox())!;
	const got = await page.evaluate((sel) => {
		const s = document.querySelector(sel)!.getBoundingClientRect();
		return { top: s.top, end: s.bottom, height: s.height, vh: innerHeight };
	}, STACK);
	// The stack is up, a band tall, and whole on screen.
	expect(got.height).toBeGreaterThanOrEqual(76);
	expect(Math.abs(got.end - got.vh)).toBeLessThanOrEqual(1);
	return { box, stack: got };
}

/** Scrolled to the document's end once the page is idle and still. */
async function scrollToEnd(page: Page) {
	await page.waitForLoadState('networkidle');
	await animationsDone(page);
	await expect
		.poll(() =>
			page.evaluate(() => {
				const doc = document.documentElement;
				window.scrollTo(0, doc.scrollHeight);
				return doc.scrollHeight - (scrollY + innerHeight);
			})
		)
		.toBeLessThanOrEqual(1);
}

/** `el` ends where the stack starts: it sits on it, not under it. */
async function sitsOnStack(page: Page, el: Locator) {
	const { box, stack } = await stackAndBox(page, el);
	expect(Math.abs(box.y + box.height - stack.top)).toBeLessThanOrEqual(1);
	expect(box.y).toBeGreaterThanOrEqual(0);
}

/** `el` is wholly on screen and wholly above the stack. */
async function clearOfStack(page: Page, el: Locator) {
	const { box, stack } = await stackAndBox(page, el);
	expect(box.y + box.height).toBeLessThanOrEqual(stack.top + 1);
	expect(box.y).toBeGreaterThanOrEqual(0);
}

/** The last control `scope` draws, in the document's order. */
const lastControl = (scope: Locator) => scope.locator('button:visible, a:visible').last();

/**
 * A press on the middle of `el` lands on `el`: the hit test a click makes,
 * which a disabled cell (one that `click({ trial })` would wait on) still
 * answers. The band over it answers with itself.
 */
async function hitsItself(el: Locator) {
	const hit = await el.evaluate((n) => {
		const r = n.getBoundingClientRect();
		const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		return at ? n.contains(at) : false;
	});
	expect(hit, 'a press on its middle reaches it').toBe(true);
}

/**
 * The room the series screen keeps for SELECT's bar, as the browser resolved
 * it on `roomOf` (`.series.selecting` below 1024px, the list column from
 * 1024px), is the bar's border box and the stack under it, exactly. Layout
 * runs in 1/64 px, so a room laid from the bar's own fractional height
 * matches it to far within a hundredth, while one laid from a rounded
 * `offsetHeight` is short by the fraction, and one counting the stack twice
 * is long by a band. Polled: the bar's height is read by an observer, a
 * frame after the bar changes (a KEEP line drawn under its cells).
 */
async function roomIsBarAndStack(page: Page, roomOf: Locator, bar: Locator) {
	await expect
		.poll(
			async () => {
				const room = await roomOf.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom));
				const tall = await bar.evaluate((n) => n.getBoundingClientRect().height);
				const stack = await page.evaluate(
					(sel) => document.querySelector(sel)?.getBoundingClientRect().height ?? 0,
					STACK
				);
				return Math.abs(room - (tall + stack));
			},
			{ message: 'the room is the bar’s border box and the stack' }
		)
		.toBeLessThanOrEqual(0.01);
}

function seriesCases() {
	test('the series screen’s bulk bar sits on the band, and its last cell is pressed', async ({
		page
	}) => {
		await openSeries(page, 'Dungeon Meshi');
		await raiseRating(page);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await page.locator('.entry .entry-btn').first().click();
		const bar = page.locator('form.bulk');
		await expect(bar).toBeVisible();
		await sitsOnStack(page, bar);
		// Every cell writes or starts work, so none is pressed for real. The last
		// one is often dimmed (nothing of the tick to drop), so its hit test is
		// read directly; the last live one is pressed with trial, which runs the
		// same test and presses nothing.
		const last = lastControl(bar);
		await clearOfStack(page, last);
		await hitsItself(last);
		await bar.locator('button:not([disabled])').last().click({ trial: true, timeout: 5_000 });
		await expect(band(page)).toHaveCount(1);
		await lowerBand(page);
	});

	test('the room under the series screen’s list grows by the band, so its last row clears the bar', async ({
		page
	}) => {
		await openSeries(page, 'Return of the Mount Hua Sect');
		await raiseRating(page);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		const rows = page.locator('.entry .entry-btn');
		await rows.first().click();
		const bar = page.locator('form.bulk');
		await expect(bar).toBeVisible();
		// The room, as the browser resolved it, is the bar and the stack under it.
		await roomIsBarAndStack(page, page.locator('.series.selecting'), bar);
		await scrollToEnd(page);
		const lastRow = rows.last();
		await expect(lastRow).toBeInViewport();
		const row = (await lastRow.boundingBox())!;
		const barBox = (await bar.boundingBox())!;
		expect(row.y + row.height).toBeLessThanOrEqual(barBox.y + 1);
		// The last row ticks as a finger ticks it: neither the bar nor the band takes the press.
		await lastRow.click({ timeout: 5_000 });
		await expect(lastRow).toHaveAttribute('aria-pressed', 'true');
		await lowerBand(page);
	});
}

test.describe('the series screen', () => {
	seriesCases();

	test('the page menu sits on the band, and the band stays pressable while it is open', async ({
		page
	}) => {
		await openSeries(page, 'Natsu no Owari ni Kimi to');
		await raiseRating(page);
		const menu = await holdCell(page);
		const sheet = page.locator('.sheet[role="dialog"]');
		await sitsOnStack(page, sheet);
		const read = menu.getByRole('link', { name: /▶ READ FROM P\. \d+/ });
		await clearOfStack(page, read);
		// The band is not dimmed under the menu's scrim, and PUT BACK is its own
		// press: the menu stays open, and the rating is back as stored.
		await band(page)
			.getByRole('button', { name: /PUT BACK/ })
			.click({ timeout: 5_000 });
		await expect(band(page)).toHaveCount(0);
		await expect(menu).toBeVisible();
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await menu.getByRole('button', { name: 'Close' }).click();
		await expect(menu).toHaveCount(0);
	});

	test('the page menu’s last control, ▶ READ FROM, is pressed with the band up', async ({
		page
	}) => {
		await openSeries(page, 'Natsu no Owari ni Kimi to');
		await raiseRating(page);
		const menu = await holdCell(page);
		const read = menu.getByRole('link', { name: /▶ READ FROM P\. \d+/ });
		await expect(lastControl(menu)).toHaveText(/▶ READ FROM P\. \d+/);
		await clearOfStack(page, read);
		await read.click({ timeout: 5_000 });
		await page.waitForURL(/\/read\//);
		// The reader mounts no stack; the band is still held, and is back on the way back.
		await page.goBack();
		await page.waitForURL(/\/series\/\d+/);
		await expect(band(page)).toHaveCount(1);
		await lowerBand(page);
	});

	test.describe('on a phone', () => {
		test.use({ viewport: { width: 412, height: 915 } });
		seriesCases();
	});

	test.describe('on a desktop', () => {
		test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

		test('SELECT’s room is at the list column’s own foot: the page never scrolls, and the column’s end clears the bar, band or not', async ({
			page
		}) => {
			await openSeries(page, 'Return of the Mount Hua Sect');
			await raiseRating(page);
			await page.getByRole('button', { name: 'SELECT', exact: true }).click();
			const rows = page.locator('.entry .entry-btn');
			await rows.first().click();
			const bar = page.locator('form.bulk');
			await expect(bar).toBeVisible();
			const col = page.locator('.series.selecting .list-col');
			// While selecting the details column is not drawn: the list is the
			// frame's only column, and it scrolls inside itself.
			await expect(page.locator('.panel-col')).toHaveCount(0);
			await sitsOnStack(page, bar);
			const last = await columnEndClearsBar(page, col, rows, bar);
			await last.click({ timeout: 5_000 });
			await expect(last).toHaveAttribute('aria-pressed', 'true');
			// Without the band the room is the bar's alone, and the same holds.
			await lowerBand(page);
			const again = await columnEndClearsBar(page, col, rows, bar);
			await again.click({ timeout: 5_000 });
			await expect(again).toHaveAttribute('aria-pressed', 'false');
		});
	});

	// From 1024px the details column scrolls on its own beside the list, and
	// keeps the stack's room at its foot as the list does. 600 px tall, so the
	// column is longer than the window; at 1024 px the list beside it is at
	// its narrowest.
	for (const width of [1024, 1280]) {
		test.describe(`on a desktop ${width} px wide`, () => {
			test.use({ viewport: { width, height: 600 }, hasTouch: false, isMobile: false });

			test('from 1024px the details column keeps the stack’s room: its last control scrolls clear of the band, and is pressed', async ({
				page
			}) => {
				await openSeries(page, 'Return of the Mount Hua Sect');
				await raiseRating(page);
				// The desktop's two columns beside its sidebar, as a person sees them.
				await expect(page.locator('aside.sidebar')).toBeVisible();
				const col = page.locator('.panel-col');
				expect(
					await col.evaluate((n) => n.scrollHeight - n.clientHeight),
					'the column is longer than the window'
				).toBeGreaterThan(0);
				await page.waitForLoadState('networkidle');
				await animationsDone(page);
				await expect
					.poll(() =>
						col.evaluate((n) => {
							n.scrollTop = n.scrollHeight;
							return n.scrollHeight - (n.scrollTop + n.clientHeight);
						})
					)
					.toBeLessThanOrEqual(1);
				const last = lastControl(col);
				await clearOfStack(page, last);
				await hitsItself(last);
				await last.click({ trial: true, timeout: 5_000 });
				await lowerBand(page);
			});
		});
	}
});

/**
 * From 1024px, with the list scrolling in its own column: the room is the
 * column's (and none is the page's, so the window never scrolls), and once
 * the column is scrolled to its end its last row ends on or above the bar,
 * while its top is still clear of the sticky top bar. At the base the room
 * was the page's: the window ran past by the room, the column's end left the
 * last row under the bar, and the window's end slid the column's top under
 * the top bar by as much.
 */
async function columnEndClearsBar(page: Page, col: Locator, rows: Locator, bar: Locator) {
	await roomIsBarAndStack(page, col, bar);
	expect(
		await page.locator('.series.selecting').evaluate((n) => getComputedStyle(n).paddingBottom),
		'the page keeps no room of its own'
	).toBe('0px');
	await page.waitForLoadState('networkidle');
	await animationsDone(page);
	await expect
		.poll(() =>
			col.evaluate((n) => {
				n.scrollTop = n.scrollHeight;
				return n.scrollHeight - (n.scrollTop + n.clientHeight);
			})
		)
		.toBeLessThanOrEqual(1);
	// The window has nothing to scroll: one scroll, the column's, is the end.
	expect(
		await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
		'the page runs no further than the window'
	).toBe(0);
	expect(await page.evaluate(() => scrollY)).toBe(0);
	const lastRow = rows.last();
	await expect(lastRow).toBeInViewport();
	const row = (await lastRow.boundingBox())!;
	const barBox = (await bar.boundingBox())!;
	expect(row.y + row.height, 'the last row ends on or above the bar').toBeLessThanOrEqual(
		barBox.y + 1
	);
	await hitsItself(lastRow);
	// A wheel past the column's end chains to the window: with nothing to
	// scroll there, the column's top stays where it was.
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	const top = (await page.locator('.series.selecting > header.bar').boundingBox())!;
	const colBox = (await col.boundingBox())!;
	expect(colBox.y, 'the column starts under the top bar, not behind it').toBeGreaterThanOrEqual(
		top.y + top.height - 1
	);
	return lastRow;
}

/**
 * The phone app's keeper (phone-app-keep's `keeper`, copied), answering that
 * nothing of this computer's is kept and that `list` is kept on the phone: in
 * SELECT the bar then carries its KEEP line under its cells (`.bulk.noted`),
 * taller than a row, and ON THIS PHONE lists `list`. Nothing here is kept or
 * removed: KEEP and REMOVE are never pressed.
 */
async function keeper(page: Page, list: Record<string, unknown>[] = []) {
	await page.addInitScript((list) => {
		const meter = () => ({
			limit: 16_000_000_000,
			reserve: 2_000_000_000,
			kept: list.reduce((n, s) => n + Number(s.bytes), 0),
			free: 41_000_000_000,
			data: 'no',
			queue: { items: 0, done: 0, network: 'wifi' }
		});
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			keepState: () => JSON.stringify({ ...meter(), series: {} }),
			keepList: () => JSON.stringify({ ...meter(), series: list }),
			keep: () => '1',
			unkeep: () => '1',
			keepControl: () => '',
			keepSet: () => '',
			keepSweep: () => '0',
			holds: () => undefined,
			named: () => undefined
		};
	}, list);
	await withAppBridge(page);
}

/**
 * The room under the list, as the browser resolved it, is the bar and
 * whatever stack is under it, and at the scroll's end the last row ends
 * above the bar. That last read keeps a pixel: the page's scroll stops at a
 * whole `scrollHeight`, so with a bar of fractional height (119.39px with
 * its KEEP line) the scroll's end leaves the last row under the bar's top by
 * the fraction, 0.39px, however exact the room is. The room's own read is
 * exact.
 */
async function roomHoldsBar(page: Page, rows: Locator, bar: Locator) {
	await roomIsBarAndStack(page, page.locator('.series.selecting'), bar);
	await scrollToEnd(page);
	const lastRow = rows.last();
	await expect(lastRow).toBeInViewport();
	const row = (await lastRow.boundingBox())!;
	const barBox = (await bar.boundingBox())!;
	expect(row.y + row.height, 'the last row ends above the bar').toBeLessThanOrEqual(barBox.y + 1);
	return lastRow;
}

function tallBarCases() {
	test('a bar taller than its row, with its KEEP line, keeps its own height under the list, band or not', async ({
		page
	}) => {
		await keeper(page);
		await openSeries(page, 'Return of the Mount Hua Sect');
		await raiseRating(page);
		// The list's own SELECT: in the app, the PHONE row offers one too.
		await page
			.getByRole('region', { name: 'Chapters' })
			.getByRole('button', { name: 'SELECT', exact: true })
			.click();
		const rows = page.locator('.entry .entry-btn');
		await rows.first().click();
		const bar = page.locator('form.bulk');
		await expect(bar.locator('[data-keep-line]')).toBeVisible();
		await expect(bar).toHaveClass(/\bnoted\b/);
		const tall = await bar.evaluate((n) => n.getBoundingClientRect().height);
		expect(tall).toBeGreaterThan(76);
		await sitsOnStack(page, bar);
		// With the band: the bar's height and the stack's under the list.
		const last = await roomHoldsBar(page, rows, bar);
		await last.click({ timeout: 5_000 });
		await expect(last).toHaveAttribute('aria-pressed', 'true');
		// Without it the room is still the bar's own height, older than the band.
		await lowerBand(page);
		await expect(bar).toHaveClass(/\bnoted\b/);
		const again = await roomHoldsBar(page, rows, bar);
		await again.click({ timeout: 5_000 });
		await expect(again).toHaveAttribute('aria-pressed', 'false');
	});
}

test.describe('SELECT’s bar in the phone app', () => {
	tallBarCases();

	test.describe('on a phone', () => {
		test.use({ viewport: { width: 412, height: 915 } });
		tallBarCases();
	});
});

/**
 * Hold a cell of the PAGES grid until the page menu shows, then let go: the
 * long press (cover-menu-flow's). The cell may be under where the stack is,
 * so it is held where the grid's first row is on screen.
 */
async function holdCell(page: Page) {
	const cell = page.locator('[data-cell="0"]');
	await cell.scrollIntoViewIfNeeded();
	const box = (await cell.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 40));
	await page.mouse.down();
	const menu = page.getByRole('dialog', { name: /^Page \d+$/ });
	await expect(menu).toBeVisible();
	await page.mouse.up();
	return menu;
}

function highlightsCases(wide: boolean) {
	test('the open item’s bar sits clear of the band, and its last cell, DELETE, is pressed', async ({
		page
	}) => {
		await raiseFav(page);
		await toHighlights(page, wide);
		await page.locator(`a.hl[data-highlight="${quoteId}"]`).click();
		const open = page.locator('aside.open');
		await expect(open).toBeVisible();
		const bar = open.locator('.bar.b');
		if (!wide) await sitsOnStack(page, open);
		await clearOfStack(page, bar);
		const del = bar.getByRole('button', { name: 'DELETE', exact: true });
		await expect(lastControl(bar)).toHaveText('DELETE');
		// DELETE writes: trial presses nothing.
		await del.click({ trial: true, timeout: 5_000 });
		await lowerBand(page);
	});

	test('EXPORT sits on the band, and its last cell is pressed', async ({ page }) => {
		await raiseFav(page);
		await toHighlights(page, wide);
		// The disk line ends the page, so the page keeps the band's height under it.
		const exp = page.getByRole('button', { name: 'EXPORT →' });
		await scrollToEnd(page);
		await clearOfStack(page, page.locator('footer.disk'));
		await exp.click({ timeout: 5_000 });
		const panel = page.getByRole('dialog', { name: 'Export' });
		await expect(panel).toBeVisible();
		await sitsOnStack(page, panel);
		const save = panel.getByRole('link', { name: /^SAVE .*\.MD$/ });
		await expect(lastControl(panel)).toHaveText(/^SAVE .*\.MD$/);
		await clearOfStack(page, save);
		const file = page.waitForEvent('download');
		await save.click({ timeout: 5_000 });
		expect((await file).suggestedFilename()).toMatch(/\.md$/);
		await panel.getByRole('button', { name: 'Close' }).click({ timeout: 5_000 });
		await expect(panel).toHaveCount(0);
		await lowerBand(page);
	});
}

test.describe('/highlights', () => {
	highlightsCases(false);

	test('SAVE CLIP’s sheet sits on the band, and its last button is pressed', async ({ page }) => {
		await raiseFav(page);
		await toHighlights(page, false);
		await page.locator(`a.hl[data-highlight="${clipId}"]`).click();
		await page
			.locator('aside.open')
			.getByRole('button', { name: 'SAVE CLIP' })
			.click({ timeout: 5_000 });
		const sheet = page.getByRole('dialog', { name: 'Save clip' });
		await expect(sheet).toBeVisible();
		// Its tracks read, so SAVE is offered.
		await expect(sheet.locator('.go')).toBeVisible();
		await sitsOnStack(page, sheet);
		// SAVE starts a file or an MP4's work: trial presses nothing.
		const last = lastControl(sheet);
		await expect(last).toHaveText(/^SAVE /);
		await clearOfStack(page, last);
		await last.click({ trial: true, timeout: 5_000 });
		await sheet.getByRole('button', { name: 'Close' }).click({ timeout: 5_000 });
		await expect(sheet).toHaveCount(0);
		await lowerBand(page);
	});

	test.describe('on a desktop', () => {
		test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });
		highlightsCases(true);

		test('on a short list, the open item ends on the disk line, and the disk line on the band', async ({
			page
		}) => {
			await raiseFav(page);
			await toHighlights(page, true);
			const open = await shortList(page);
			await panelOnDiskLine(page);
			const bar = open.locator('.bar.b');
			await clearOfStack(page, bar);
			await expect(lastControl(bar)).toHaveText('DELETE');
			await bar
				.getByRole('button', { name: 'DELETE', exact: true })
				.click({ trial: true, timeout: 5_000 });
			await lowerBand(page);
		});

		test('PUT BACK on a short list gives the open item the band’s room back, with no scroll', async ({
			page
		}) => {
			await raiseFav(page);
			await toHighlights(page, true);
			await shortList(page);
			await panelOnDiskLine(page);
			const scrolled = await page.evaluate(() => scrollY);
			await lowerBand(page);
			// Nothing scrolled or resized: the band's going alone is what is heard.
			expect(await page.evaluate(() => scrollY)).toBe(scrolled);
			await panelOnDiskLine(page);
		});

		test('two bands: the open item is still drawn on the stack, and follows it when one goes', async ({
			page
		}) => {
			await raiseTwoFavs(page);
			await toHighlights(page, true, 2);
			const open = await shortList(page);
			await panelOnDiskLine(page);
			const tall = await stackAndBox(page, open);
			expect(tall.stack.height).toBeGreaterThanOrEqual(152);
			await clearOfStack(page, open.locator('.bar.b'));
			// One band goes: the stack shrinks, and the panel grows by as much.
			await band(page)
				.first()
				.getByRole('button', { name: /PUT BACK/ })
				.click();
			await expect(band(page)).toHaveCount(1);
			await panelOnDiskLine(page);
			const one = await stackAndBox(page, open);
			expect(one.box.height).toBeGreaterThan(tall.box.height + 60);
			await lowerBand(page);
		});
	});
});

/**
 * Two lines one search finds alone, opened: the search field submits as a
 * person types, so the band, which lives in memory, comes along.
 */
async function shortList(page: Page) {
	await page.locator('#hl-search').fill('saltmarsh');
	await expect(page).toHaveURL(/[?&]q=saltmarsh/);
	const rows = page.locator('a.hl');
	await expect(rows).toHaveCount(2);
	await rows.first().click();
	const open = page.locator('aside.open');
	await expect(open).toBeVisible();
	await expect(page).toHaveURL(/[?&]open=\d+/);
	return open;
}

/**
 * On a list shorter than the window, the open item ends where its column and
 * the disk line do, and the disk line where the stack starts, or on the
 * window's foot with no band: the stack is taken off the panel once.
 */
async function panelOnDiskLine(page: Page) {
	await animationsDone(page);
	await expect
		.poll(() =>
			page.evaluate((sel) => {
				const box = (q: string) => document.querySelector(q)!.getBoundingClientRect();
				const open = box('aside.open');
				const body = box('.hl-page .body');
				const disk = box('footer.disk');
				const stack = document.querySelector(sel);
				const foot = stack ? stack.getBoundingClientRect().top : innerHeight;
				const gap = (a: number, b: number) => (Math.abs(a - b) <= 1 ? 0 : Math.round(a - b));
				return {
					openToColumn: gap(open.bottom, body.bottom),
					openToDisk: gap(open.bottom, disk.top),
					diskToFoot: gap(disk.bottom, foot)
				};
			}, STACK)
		)
		.toEqual({ openToColumn: 0, openToDisk: 0, diskToFoot: 0 });
}

/**
 * A plain link to `path`, clicked (import-flow's `follow`): SvelteKit takes it
 * as a client navigation, so the band, which lives in memory, comes along to a
 * screen the library has no single link to.
 */
const follow = (page: Page, path: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, path);

/**
 * A footer pinned to the window's foot (`position: sticky`) with a band up.
 * While the page runs past the window, it sits on the stack; at the scroll's
 * end it is still clear of the stack, and the block above it (its previous
 * sibling) ends at or above its top: the screen keeps the stack's room under
 * the footer, so lifting it covers nothing. Then its last control is reached
 * by a press (the hit test; `trial` for the ones that write).
 *
 * A page shorter than the window (`long` false) never pins its footer there,
 * so the pinned half is read in a window 480px tall, which it runs past.
 */
async function footerOnStack(page: Page, footer: Locator, long: boolean) {
	await page.waitForLoadState('networkidle');
	await expect(footer).toBeVisible();
	const size = page.viewportSize()!;
	if (!long) await page.setViewportSize({ width: size.width, height: 480 });
	await page.evaluate(() => window.scrollTo(0, 0));
	const runs = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
	expect(runs, 'the page runs past the window').toBeGreaterThan(0);
	await sitsOnStack(page, footer);
	if (!long) await page.setViewportSize(size);
	await scrollToEnd(page);
	await clearOfStack(page, footer);
	const above = footer.locator('xpath=preceding-sibling::*[1]');
	const end = (await above.boundingBox())!;
	const foot = (await footer.boundingBox())!;
	expect(end.y + end.height, 'the block above the footer ends on or above it').toBeLessThanOrEqual(
		foot.y + 1
	);
	const last = lastControl(footer);
	await clearOfStack(page, last);
	await hitsItself(last);
	return last;
}

/** A world of `siblingsWorld`'s: its address and the first volume's id, filled in by its hook. */
type SiblingsWorld = { base: string; first: number };
let siblingsWorlds = 0;

/**
 * A describe's own world for /links' THE SAME WORK FOR THESE?, which the
 * file's world cannot reach: it needs a Ranobe token and a novel with Ranobe
 * candidates, and a novel with candidates leads the shared queue ("Ranobe
 * first", `src/routes/links/+page.server.ts`), which would move the
 * candidates cases off the item they read. LINK writes a link, too. So a
 * fresh seed, three made-up volumes of one work (the first with two
 * candidates, the other two waiting: its siblings), and a preview of the same
 * build with a dummy token and Ranobe and AniList off, as ranobe-flow's world
 * has, on a port the OS gives. `ownWorld` takes neither an environment nor a
 * seed of its own, so this is its shape with both. Each call makes its own
 * world, named by the call, and the budget is `ownWorld`'s, for its reasons
 * (`tests/helpers/own-world.ts`).
 */
function siblingsWorld(): SiblingsWorld {
	const name = `save-band-siblings-${++siblingsWorlds}`;
	const world: SiblingsWorld = { base: '', first: 0 };
	let work = '';
	let worldServer: ChildProcess | null = null;

	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.use({ baseURL: async ({}, use) => use(world.base) });

	test.beforeAll(async () => {
		test.setTimeout(90_000);
		const port = await new Promise<number>((resolve, reject) => {
			const probe = createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => resolve(port));
			});
		});
		world.base = `http://localhost:${port}`;
		work = mkdtempSync(join(tmpdir(), `tsundoku-e2e-world-${name}-`));
		mkdirSync(join(work, 'library'));
		const env = {
			...process.env,
			DATABASE_PATH: join(work, 'library.sqlite'),
			TSUNDOKU_HOME: join(work, 'home'),
			LIBRARY_ROOT: join(work, 'library')
		};
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...env, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		const db = new Database(env.DATABASE_PATH);
		try {
			const root = (
				db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number }
			).id;
			const now = Date.now();
			const volume = (n: number) => {
				const title = `Saltmarsh Cartographer, Vol. ${n}`;
				const id = Number(
					db
						.prepare(
							`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at) VALUES (?, ?, 'novel', 'epub', 200, ?, ?)`
						)
						.run(root, title, now, now).lastInsertRowid
				);
				for (let i = 1; i <= 3; i++)
					db.prepare(
						`INSERT INTO entries (series_id, position, label, added_at, file) VALUES (?, ?, ?, ?, ?)`
					).run(id, i, `Chapter ${i}`, now, `${title}.epub`);
				return id;
			};
			world.first = volume(2);
			volume(3);
			volume(5);
			const found = ['w9900001', 'w9900002'];
			db.prepare(
				`INSERT INTO ranobe_searches (series_id, query, searched_at, found) VALUES (?, ?, ?, ?)`
			).run(world.first, 'Saltmarsh Cartographer', now, found.length);
			found.forEach((w, rank) =>
				db
					.prepare(
						`INSERT INTO ranobe_candidates (series_id, work, rank, data) VALUES (?, ?, ?, ?)`
					)
					.run(
						world.first,
						w,
						rank,
						JSON.stringify({
							work: w,
							kind: 'light_novel',
							title: rank ? 'Saltmarsh Cartographer: Ledger Tales' : 'Saltmarsh Cartographer',
							matched: 'Saltmarsh Cartographer',
							status: 'ongoing',
							years: '2019–',
							units: { volume: 6 },
							cover: { url: `/nowhere/${w}.jpg`, sensitive: false }
						})
					)
			);
		} finally {
			db.close();
		}
		// Assigned inside `start`, so `afterAll` reaches it even while the poll waits.
		await startPreview(
			() =>
				(worldServer = spawnPreview(port, {
					...env,
					TSUNDOKU_TOKEN: E2E_TOKEN,
					RANOBE_TOKEN: 'rb_e2e_not_a_token',
					TSUNDOKU_RANOBE: 'off',
					TSUNDOKU_ANILIST: 'off'
				})),
			world.base,
			`the ${name} world’s preview`
		);
	});

	test.afterAll(async () => {
		await stopPreview(worldServer);
		worldServer = null;
		if (work) rmSync(work, { recursive: true, force: true });
		work = '';
	});

	return world;
}

/** From the library, with a FAV's band up, to `path` by a plain link. */
async function carryTo(page: Page, path: string, at: RegExp) {
	await raiseFav(page);
	await follow(page, path);
	await page.waitForURL(at);
	await expect(band(page)).toHaveCount(1);
}

/**
 * The import previews named `name` in this worker's world. The preview
 * server holds the database open, hence the busy timeout.
 */
function previewsNamed(name: string): { id: number; stored: string }[] {
	const db = new Database(dbPath);
	try {
		db.pragma('busy_timeout = 5000');
		return db
			.prepare(`SELECT id, stored FROM imports WHERE file_name = ? ORDER BY id`)
			.all(name) as { id: number; stored: string }[];
	} finally {
		db.close();
	}
}

/**
 * Removes the previews named `name` from this worker's world, each row and
 * the upload its `stored` names (no route deletes a preview, and only a day
 * clears one), and answers the paths it removed.
 */
function removePreviewsNamed(name: string): string[] {
	const db = new Database(dbPath);
	try {
		db.pragma('busy_timeout = 5000');
		const rows = db.prepare(`SELECT id, stored FROM imports WHERE file_name = ?`).all(name) as {
			id: number;
			stored: string;
		}[];
		for (const r of rows) {
			if (r.stored) rmSync(r.stored, { force: true });
			db.prepare(`DELETE FROM imports WHERE id = ?`).run(r.id);
		}
		return rows.map((r) => r.stored).filter(Boolean);
	} finally {
		db.close();
	}
}

function footerCases() {
	test('/words: SEND’s bar sits on the band, and its last row clears it at the end', async ({
		page
	}) => {
		await carryTo(page, '/words', /\/words$/);
		await expect(page.locator('.rows .row')).toHaveCount(14);
		const last = await footerOnStack(page, page.locator('form.actions'), true);
		// SEND writes; with nothing approved it is dimmed, so the hit test above is its press.
		await expect(last).toContainText(/SEND/);
		await lowerBand(page);
	});

	test('/duplicates: the actions sit on the band, and the pair’s end clears them', async ({
		page
	}) => {
		await carryTo(page, '/duplicates', /\/duplicates(\?.*)?$/);
		const last = await footerOnStack(page, page.locator('.review > .actions'), true);
		await last.click({ trial: true, timeout: 5_000 });
		await lowerBand(page);
	});

	test('/duplicates/many: SETTLE’s bar sits on the band; its question is a sheet, already on it', async ({
		page
	}) => {
		await carryTo(page, '/duplicates/many', /\/duplicates\/many$/);
		const bar = page.locator('.settle');
		const settle = await footerOnStack(page, bar, true);
		await expect(settle).toHaveText(/^SETTLE \d+…$/);
		// SETTLE asks first, which writes nothing.
		await settle.click({ timeout: 5_000 });
		const ask = page.getByRole('dialog');
		await expect(ask).toBeVisible();
		// Its foot sticks to the bottom of the sheet, and the sheet sits on the
		// stack: lifted once, not twice.
		await sitsOnStack(page, ask);
		const two = ask.locator('.two');
		await clearOfStack(page, two);
		const end = await two.evaluate((n) => n.getBoundingClientRect().bottom);
		const sheetEnd = await ask.evaluate((n) => n.getBoundingClientRect().bottom);
		expect(Math.abs(end - sheetEnd), 'its foot ends at the sheet’s end').toBeLessThanOrEqual(1);
		// Its last button carries the settling out: trial.
		await lastControl(two).click({ trial: true, timeout: 5_000 });
		await page.keyboard.press('Escape');
		await expect(ask).toHaveCount(0);
		await lowerBand(page);
	});

	test('/settings/save: SAVE’s bar sits on the band, and the file’s block clears it', async ({
		page
	}) => {
		await carryTo(page, '/settings/save', /\/settings\/save$/);
		const last = await footerOnStack(page, page.locator('.save > .confirm'), false);
		// SAVE writes a file and a setting: trial.
		await last.click({ trial: true, timeout: 5_000 });
		await lowerBand(page);
	});

	test('ON THIS PHONE: its foot sits on the band, and the kept list clears it', async ({
		page
	}) => {
		await keeper(page, keptList(30));
		await carryTo(page, '/settings/phone', /\/settings\/phone$/);
		await expect(page.locator('[data-phone-kept] li')).toHaveCount(30);
		const last = await footerOnStack(page, page.locator('.phone-list > .foot'), true);
		// REMOVE ALL asks first, but the asking is the app's: trial.
		await last.click({ trial: true, timeout: 5_000 });
		await lowerBand(page);
	});

	test('a backup’s preview: IMPORT’s bar sits on the band, and the preview clears it', async ({
		page
	}) => {
		const name = 'app.mihon_2026-11-04_09-00.tachibk';
		const file = join(scratch, name);
		expect(previewsNamed(name), 'no preview of this name before the upload').toEqual([]);
		writeFileSync(file, gzipSync(backup(), { level: 0 }));
		let stored: string[] = [];
		let cleanup: unknown = null;
		try {
			await carryTo(page, '/import', /\/import$/);
			await page.getByLabel('The backup file').setInputFiles(file);
			await page.waitForURL(/\/import\/\d+$/);
			await expect(band(page)).toHaveCount(1);
			const last = await footerOnStack(page, page.locator('form.confirm'), false);
			// IMPORT writes the library: trial. CANCEL beside it writes nothing.
			await expect(last).toHaveText(/^IMPORT \d+ SERIES →$/);
			await last.click({ trial: true, timeout: 5_000 });
			await lowerBand(page);
			// CANCEL is a plain link that discards nothing: it takes the page off
			// the preview before the case removes what the upload recorded.
			await page.locator('form.confirm').getByRole('link', { name: 'CANCEL' }).click();
			await page.waitForURL(/\/import$/);
			const rows = previewsNamed(name);
			expect(rows, 'the upload recorded one preview').toHaveLength(1);
			stored = rows.map((r) => r.stored);
			expect(stored[0], 'its upload kept under this world').toContain(scratch);
			expect(existsSync(stored[0]), 'its upload is on disk').toBe(true);
		} finally {
			// A red mid-case can leave a row too (the upload records it before the
			// URL changes), so this runs whatever happened; its own failure is
			// thrown below, so it never hides a red of the case's own steps.
			try {
				stored = [...stored, ...removePreviewsNamed(name)];
				rmSync(file, { force: true });
			} catch (e) {
				cleanup = e;
			}
		}
		if (cleanup) throw cleanup;
		expect(previewsNamed(name), 'no preview of this name left').toEqual([]);
		for (const path of stored) expect(existsSync(path), `${path} removed`).toBe(false);
		expect(existsSync(file), 'the backup written for the case removed').toBe(false);
	});

	test('/links: the actions sit on the band and the tools on them, and the candidates clear both', async ({
		page
	}) => {
		await raiseFav(page);
		await page.getByRole('link', { name: 'Review the series to link' }).click();
		await page.waitForURL(/\/links$/);
		await expect(band(page)).toHaveCount(1);
		const actions = page.locator('.review > .actions');
		const tools = page.locator('.review > .tools');
		await expect(tools).toBeVisible();
		// Pinned, in a window the review runs past, the tools sit on the actions.
		const size = page.viewportSize()!;
		await page.setViewportSize({ width: size.width, height: 480 });
		await page.evaluate(() => window.scrollTo(0, 0));
		await animationsDone(page);
		await sitsOnStack(page, actions);
		const pinned = { t: (await tools.boundingBox())!, a: (await actions.boundingBox())! };
		expect(
			Math.abs(pinned.t.y + pinned.t.height - pinned.a.y),
			'the tools on the actions'
		).toBeLessThanOrEqual(1);
		await page.setViewportSize(size);
		const last = await footerOnStack(page, actions, false);
		// LINK is dimmed until a candidate is tapped: the hit test is its press.
		await expect(last).toHaveText('TAP ONE TO LINK');
		// The tools sit on the actions, and the candidates end above the tools.
		const t = (await tools.boundingBox())!;
		const a = (await actions.boundingBox())!;
		expect(Math.abs(t.y + t.height - a.y)).toBeLessThanOrEqual(1);
		const above = (await tools.locator('xpath=preceding-sibling::*[1]').boundingBox())!;
		expect(above.y + above.height).toBeLessThanOrEqual(t.y + 1);
		await clearOfStack(page, lastControl(tools));
		await lastControl(tools).click({ trial: true, timeout: 5_000 });
		await lowerBand(page);
	});

	test.describe('/links, after a LINK that has siblings', () => {
		const world = siblingsWorld();

		test('THE SAME WORK FOR THESE?: its actions sit on the band, and the siblings clear them', async ({
			page
		}) => {
			await carryTo(
				page,
				`/links?series=${world.first}&service=ranobe`,
				/\/links\?series=\d+&service=ranobe$/
			);
			// LINK writes, in this describe's own world.
			await page.locator('.cand').first().click();
			await page.getByRole('button', { name: 'LINK A' }).click();
			await expect(page.locator('.sibq')).toHaveText('THE SAME WORK FOR THESE?');
			await expect(page.locator('.sib')).toHaveCount(2);
			// Still one band: the LINK was not refused (/links draws a refusal as an alert too).
			await expect(band(page)).toHaveCount(1);
			// The block above the actions is the siblings' panel.
			await expect(
				page.locator('.review > .actions').locator('xpath=preceding-sibling::*[1]')
			).toHaveClass(/\bsibs\b/);
			const last = await footerOnStack(page, page.locator('.review > .actions'), false);
			// With nothing ticked, the last action is dimmed: the hit test is its press.
			await expect(last).toHaveText('TAP THE ONES THAT ARE');
			await lowerBand(page);
		});
	});
}

/** What ON THIS PHONE lists: `n` series kept from one computer, largest first. */
const keptList = (n: number) =>
	Array.from({ length: n }, (_, i) => ({
		origin: 'http://a:1',
		server: 'A',
		id: i + 1,
		title: `Kept ${i + 1}`,
		kind: 'manga',
		kept: 3,
		bytes: (n - i) * 100_000_000
	}));

test.describe('footers pinned at the foot', () => {
	footerCases();

	test.describe('/links on a desktop', () => {
		test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

		test('the review keeps the band’s room: its actions sit on the stack while pinned, and clear it at the end', async ({
			page
		}) => {
			await raiseFav(page);
			await page.getByRole('link', { name: 'Review the series to link' }).click();
			await page.waitForURL(/\/links$/);
			await expect(band(page)).toHaveCount(1);
			const actions = page.locator('.review > .actions');
			const tools = page.locator('.review > .tools');
			await expect(tools).toBeVisible();
			// `height: 100dvh` here is a flex item's in a column as tall as its
			// content, so the review is as tall as what it holds or the window,
			// whichever is more: with its room, the page runs past the window by
			// at most the stack, and the actions pin on the stack's top.
			await page.evaluate(() => window.scrollTo(0, 0));
			const stack = await page.evaluate(
				(sel) => document.querySelector(sel)!.getBoundingClientRect().height,
				STACK
			);
			const runs = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
			expect(runs).toBeLessThanOrEqual(stack + 1);
			await sitsOnStack(page, actions);
			await scrollToEnd(page);
			await clearOfStack(page, actions);
			const t = (await tools.boundingBox())!;
			const a = (await actions.boundingBox())!;
			expect(Math.abs(t.y + t.height - a.y), 'the tools on the actions').toBeLessThanOrEqual(1);
			const above = (await tools.locator('xpath=preceding-sibling::*[1]').boundingBox())!;
			expect(above.y + above.height, 'the body ends above the tools').toBeLessThanOrEqual(t.y + 1);
			const last = lastControl(actions);
			await clearOfStack(page, last);
			await hitsItself(last);
			// The band goes: the room with it, and the actions are on the window's foot.
			await lowerBand(page);
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight))
				.toBe(0);
			await expect
				.poll(() =>
					actions.evaluate((n) => Math.round(innerHeight - n.getBoundingClientRect().bottom))
				)
				.toBe(0);
		});
	});

	test.describe('on a phone', () => {
		test.use({ viewport: { width: 412, height: 915 } });
		footerCases();
	});
});
