import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { revealOn } from './helpers/reveal';
import { withAppBridge } from './app-bridge-stub';
import { E2E_TOKEN } from '../playwright.config';
import { sampleEpub } from '../src/lib/server/pages/sample-epub';
import { zip } from './helpers/zip-writer';
import { samplePage } from '../src/lib/server/pages/sample';

/**
 * The grouped tile in a real browser, for a series grouped from volumes and a
 * show merged from seasons (doc/LIBRARY.md, "Grouped series"): the stack and
 * its offsets, the face a coverless group borrows, HIDDEN and `↓ n` on the
 * face, and the badge's two forms against FAV, measured at nine widths in
 * every mode.
 *
 * Generated from the design's mock, and checked in deliberately. These assert
 * the frame and the measurements -- the part visual review reliably misses.
 * The numbers are hand-set in the mock and do not round to a spacing ladder,
 * so a later pass that tidies them would silently redraw the screen. That is
 * what this is here to stop; it is not pedantry.
 *
 * Regenerating overwrites this file. The preamble that seeds a database and
 * serves it on a port of its own, and the hand-written state cases after the
 * generated one, are hand edits (doc/TESTING.md, "Regenerating the frame
 * spec"); the generated case is the one named `region5`.
 */

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const doc = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${esc(title)}</title></head>
<body>${body}</body></html>`;

/** An EPUB with no image at all: a first volume whose file exists and whose route 404s. */
function coverless(title: string): Buffer {
	return zip([
		{ name: 'mimetype', data: 'application/epub+zip' },
		{
			name: 'META-INF/container.xml',
			data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
		},
		{
			name: 'OEBPS/content.opf',
			data: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">e2e:${esc(title)}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:language>en</dc:language></metadata>
<manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="ch1"/></spine>
</package>`
		},
		{ name: 'OEBPS/ch1.xhtml', data: doc('Chapter 1', '<h1>Chapter 1</h1><p>One.</p>') }
	]);
}

// Drawn at the board's own 800x1280, which is `tablet-portrait`; every other
// device project skips itself, and the hook never starts a preview there.
test.use({ viewport: { width: 800, height: 1280 } });

const root = mkdtempSync(join(tmpdir(), 'tsundoku-grouped-frame-'));
const library = join(root, 'Library');
const dbPath = join(root, 'library.sqlite');
const home = join(root, 'home');
let server: ChildProcess | null = null;
let base = '';
let frameId = 0;
let borrowedId = 0;
let borrowedFirst = 0;
let borrowedSecond = 0;
let pairId = 0;
let tenId = 0;
let plainFavId = 0;
let resetFirst = 0;
let resetThird = 0;
let pairShowId = 0;
let trioShowId = 0;

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});

/**
 * Serves the build on a port the OS hands out, through the suite's guarded
 * start. It sets `server` inside `start`, so `afterAll` reaches the child even
 * while the poll waits.
 */
async function serve(env: NodeJS.ProcessEnv, what: string) {
	const port = await freePort();
	const url = `http://localhost:${port}`;
	await startPreview(() => (server = spawnPreview(port, env)), url, what);
	return { base: url };
}

test.describe.configure({ mode: 'serial' });

// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
test.beforeAll(async ({}, info) => {
	test.skip(info.project.name !== 'tablet-portrait', 'drawn at tablet portrait');
	test.setTimeout(120_000);
	mkdirSync(library, { recursive: true });
	mkdirSync(home, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	// One volume with a real cover, on disk: the "face borrows the first that
	// has one" state is one the routes must answer, not a picture. Its first
	// volume is a real 404: the EPUB exists and has no image.
	writeFileSync(join(library, 'borrowed-v1.epub'), coverless('Borrowed Volumes 1'));
	writeFileSync(
		join(library, 'borrowed-v2.epub'),
		sampleEpub({ title: 'Borrowed Volumes 2', hue: 120, chapters: ['Chapter 1'] })
	);
	const db = new Database(dbPath);
	const now = Date.now();
	const series = db.prepare(
		`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
			added_at, indexed_at, source, path, direction, description, cover_key, cover_at)
		 VALUES (1, ?, ?, ?, ?, 0, 1, ?, ?, ?, 'epub', ?, NULL, '', ?, NULL)`
	);
	const entry = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
			page_count, file, bytes, locator, volume, shadowed, matter, available)
		 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, ?, ?, 0, '', ?)`
	);
	// The three states this file measures: a group with no files (stripes on
	// stripes), and one whose first volume is gone and whose second has a cover.
	// Favourited: FAV is the one control this file measures against the face.
	frameId = Number(
		series.run('Frame Volumes', 'novel', 0, 1, 210, now, now, 'sample:frame', '').lastInsertRowid
	);
	for (let n = 1; n <= 3; n++)
		entry.run(
			frameId,
			n,
			`Vol. ${n}`,
			now,
			`f${n}.epub`,
			`OEBPS/ch${n}.xhtml`,
			`Frame Volumes ${n}`,
			0
		);
	borrowedId = Number(
		series.run('Borrowed Volumes', 'novel', 0, 0, 120, now - 1000, now - 1000, library, '')
			.lastInsertRowid
	);
	for (let n = 1; n <= 3; n++) {
		const id = Number(
			entry.run(
				borrowedId,
				n,
				`Vol. ${n}`,
				now - 1000,
				n <= 2 ? `borrowed-v${n}.epub` : `missing-v${n}.epub`,
				`OEBPS/ch${n}.xhtml`,
				`Borrowed Volumes ${n}`,
				n <= 2 ? 1 : 0
			).lastInsertRowid
		);
		if (n === 1) borrowedFirst = id;
		if (n === 2) borrowedSecond = id;
	}
	// The two-volume group: one sheet behind, so a badge off the face would
	// stand over the empty page. Its own added_at keeps Frame Volumes first in
	// the grid (the generated region5 case names the first grouped tile).
	pairId = Number(
		series.run('Pair Volumes', 'novel', 0, 1, 30, now - 500, now - 500, 'sample:pair', '')
			.lastInsertRowid
	);
	for (let n = 1; n <= 2; n++)
		entry.run(
			pairId,
			n,
			`Vol. ${n}`,
			now - 500,
			`pair-v${n}.epub`,
			`OEBPS/ch${n}.xhtml`,
			`Pair Volumes ${n}`,
			0
		);
	// Ten volumes, for the badge a phone has the least room for: VOLUMES · 10.
	tenId = Number(
		series.run('Ten Volumes', 'novel', 0, 1, 60, now - 600, now - 600, 'sample:ten', '')
			.lastInsertRowid
	);
	for (let n = 1; n <= 10; n++)
		entry.run(
			tenId,
			n,
			`Vol. ${n}`,
			now - 600,
			`ten-v${n}.epub`,
			`OEBPS/ch${n}.xhtml`,
			`Ten Volumes ${n}`,
			0
		);
	// A plain favourited tile: its face fills the tile, so FAV was always at
	// the corner and must stay there.
	plainFavId = Number(
		series.run('Plain Favourite', 'manga', 8, 1, 0, now - 2000, now - 2000, 'sample:plain', '')
			.lastInsertRowid
	);
	entry.run(plainFavId, 1, 'Chapter 1', now - 2000, 'Chapter 1.cbz', '', 'Plain Favourite 1', 0);
	// A series with no cover whose every volume has one: the face borrows V1,
	// and a later reload changes only the third volume's spot.
	for (const n of [1, 2, 3])
		writeFileSync(
			join(library, `reset-v${n}.epub`),
			sampleEpub({ title: `Reset Volumes ${n}`, hue: 40 * n, chapters: ['Chapter 1'] })
		);
	const resetId = Number(
		series.run('Reset Volumes', 'novel', 0, 0, 90, now - 3000, now - 3000, library, '')
			.lastInsertRowid
	);
	for (const n of [1, 2, 3]) {
		const id = Number(
			entry.run(
				resetId,
				n,
				`Vol. ${n}`,
				now - 3000,
				`reset-v${n}.epub`,
				`OEBPS/ch${n}.xhtml`,
				`Reset Volumes ${n}`,
				1
			).lastInsertRowid
		);
		if (n === 1) resetFirst = id;
		if (n === 3) resetThird = id;
	}
	// Two favourited shows merged from seasons, two and three deep. Each season
	// is an anime series of its own until the app's own writer merges them
	// (`mergeSeasons`, run against this world's database below), so the
	// season rows the tile counts are the ones a merge really leaves.
	const seasonsOf = (title: string, n: number, at: number) =>
		Array.from({ length: n }, (_, i) => {
			const name = i === 0 ? title : `${title} ${i + 1}`;
			const id = Number(
				series.run(name, 'anime', 0, i === 0 ? 1 : 0, 150 + 20 * i, at, at, `sample:${name}`, '')
					.lastInsertRowid
			);
			entry.run(id, 1, 'Ep. 1', at, `${name}.mkv`, '', '', 0);
			return id;
		});
	const pairSeasons = seasonsOf('Pair Seasons', 2, now - 700);
	const trioSeasons = seasonsOf('Trio Seasons', 3, now - 800);
	// The third has a cover as the covers pass leaves one; the others have none.
	mkdirSync(join(home, 'covers'), { recursive: true });
	writeFileSync(join(home, 'covers', `${trioSeasons[2]}.webp`), samplePage(120, 1));
	db.prepare(`UPDATE series SET cover_key = 'made', cover_at = ? WHERE id = ?`).run(
		now,
		trioSeasons[2]
	);
	db.close();
	const merged = execFileSync(
		process.execPath,
		[
			'--experimental-strip-types',
			'--input-type=module',
			'--eval',
			`const { mergeSeasons } = await import('./src/lib/server/books.ts');
			const out = JSON.parse(process.env.SHOWS).map((ids) => mergeSeasons({ seriesIds: ids }).seriesId);
			process.stdout.write(JSON.stringify(out));`
		],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_HOME: home,
				NODE_NO_WARNINGS: '1',
				SHOWS: JSON.stringify([pairSeasons, trioSeasons])
			},
			encoding: 'utf8'
		}
	);
	[pairShowId, trioShowId] = JSON.parse(merged) as number[];
	const started = await serve(
		{
			...process.env,
			DATABASE_PATH: dbPath,
			LIBRARY_ROOT: root,
			TSUNDOKU_HOME: home,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off'
		},
		'grouped-tile'
	);
	base = started.base;
});

test.afterAll(async () => {
	await stopPreview(server);
	server = null;
	rmSync(root, { recursive: true, force: true });
});

const SEL = {
	// The generated map's one region is the grouped tile; two are drawn (the
	// borrowing one is a state case below), so the first is the frame's.
	region5: '.grid > .tile.grouped >> nth=0'
};

/**
 * What the browser really painted inside a clip, decoded in the page's own
 * canvas. A hit test cannot see a transparent box, so the
 * claim about the unselected check is read as pixels.
 */
async function clipPixels(
	page: Page,
	clip: { x: number; y: number; width: number; height: number }
) {
	const shot = await page.screenshot({ clip });
	return page.evaluate(
		async (src) => {
			const img = new Image();
			img.src = src;
			await img.decode();
			const canvas = document.createElement('canvas');
			canvas.width = img.naturalWidth;
			canvas.height = img.naturalHeight;
			const ctx = canvas.getContext('2d')!;
			ctx.drawImage(img, 0, 0);
			const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
			const pixels: [number, number, number][] = [];
			for (let i = 0; i < data.length; i += 4) pixels.push([data[i], data[i + 1], data[i + 2]]);
			return pixels;
		},
		`data:image/png;base64,${shot.toString('base64')}`
	);
}

const rgb = (css: string): [number, number, number] => {
	const m = css.match(/\d+/g)!;
	return [Number(m[0]), Number(m[1]), Number(m[2])];
};
const near = (a: [number, number, number], b: [number, number, number]) =>
	a.every((n, i) => Math.abs(n - b[i]) <= 2);

test('screen: region5 matches the handoff', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.region5)).toBeVisible();

	const region5Style = await page.locator(SEL.region5).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display,
			flexDirection: cs.flexDirection,
			rowGap: cs.rowGap,
			columnGap: cs.columnGap,
			paddingTop: cs.paddingTop,
			paddingRight: cs.paddingRight,
			paddingBottom: cs.paddingBottom,
			paddingLeft: cs.paddingLeft
		};
	});
	expect(region5Style.display).toBe('flex');
	expect(region5Style.flexDirection).toBe('column');
	expect(region5Style.rowGap).toBe('8px');
	expect(region5Style.columnGap).toBe('8px');
	expect(region5Style.paddingTop).toBe('10px');
	expect(region5Style.paddingRight).toBe('10px');
	expect(region5Style.paddingBottom).toBe('10px');
	expect(region5Style.paddingLeft).toBe('10px');
});

// ---- the grouped tile's states, measured on the tile the app renders ----

test('the stack holds the Work’s offsets, each held off by its page gap', async ({ page }) => {
	await page.goto(`${base}/`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Frame Volumes' });
	await expect(tile).toBeVisible();
	const box = async (sel: string) =>
		(await tile.locator(sel).boundingBox()) as { x: number; y: number; width: number };
	const face = await box('.stk > .face');
	const s1 = await box('.stk > .s1');
	const s2 = await box('.stk > .s2');
	// The two volumes behind sit at 5px and 10px up and to the right, as a
	// Work's sheets do, and the stack leaves the tile's right edge room for them.
	expect(Math.round(s1.x - face.x)).toBe(5);
	expect(Math.round(s1.y - face.y)).toBe(-5);
	expect(Math.round(s2.x - face.x)).toBe(10);
	expect(Math.round(s2.y - face.y)).toBe(-10);
	expect(Math.round(face.width)).toBe(Math.round(s1.width));
});

/**
 * A badge's top-right corner against the face's, in CSS px. The FAV control
 * belongs on the face, as a Work draws it, and the stack's offsets move the
 * face without moving an absolutely positioned `.fav`.
 */
async function cornerOf(tile: Locator, badge: string) {
	const box = (await tile.locator(badge).boundingBox())!;
	const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
	return {
		dx: box.x + box.width - (face.x + face.width),
		dy: box.y - face.y
	};
}

const groupedTile = (page: Page, title: string) =>
	page
		.locator('.grid .tile.grouped')
		.filter({ has: page.locator('.title', { hasText: new RegExp(`^${title}$`) }) });

test('FAV sits on a grouped tile’s face, and SELECT does not move it', async ({ page }) => {
	await page.goto(`${base}/`);

	// Three volumes, favourited in the seed: the badge is the face's corner,
	// not the stack's outer one.
	const three = groupedTile(page, 'Frame Volumes');
	await expect(three).toBeVisible();
	const before = await cornerOf(three, '.fav .badge');
	expect(
		Math.abs(before.dx),
		'three volumes: the badge’s right edge is the face’s'
	).toBeLessThanOrEqual(0.5);
	expect(Math.abs(before.dy), 'three volumes: the badge’s top is the face’s').toBeLessThanOrEqual(
		0.5
	);

	// Two volumes: only one sheet stands behind, so a badge past the face would
	// stand over the empty page.
	const two = groupedTile(page, 'Pair Volumes');
	await expect(two).toBeVisible();
	const pair = await cornerOf(two, '.fav .badge');
	expect(
		Math.abs(pair.dx),
		'two volumes: the badge’s right edge is the face’s'
	).toBeLessThanOrEqual(0.5);
	expect(Math.abs(pair.dy), 'two volumes: the badge’s top is the face’s').toBeLessThanOrEqual(0.5);

	// The ghost star of an unfavourited group is the same control, in the same
	// corner.
	const ghost = await cornerOf(groupedTile(page, 'Borrowed Volumes'), '.fav .ghost');
	expect(Math.abs(ghost.dx), 'the ghost star’s right edge is the face’s').toBeLessThanOrEqual(0.5);
	expect(Math.abs(ghost.dy), 'the ghost star’s top is the face’s').toBeLessThanOrEqual(0.5);

	// A plain favourited tile is unchanged: its face fills the tile.
	const plain = page
		.locator('.grid .tile:not(.grouped):not(.work)')
		.filter({ has: page.locator('.title', { hasText: /^Plain Favourite$/ }) });
	await expect(plain).toBeVisible();
	const plainCorner = await cornerOf(plain, '.fav .badge');
	expect(Math.abs(plainCorner.dx), 'a plain tile still reads 0, 0').toBeLessThanOrEqual(0.5);
	expect(Math.abs(plainCorner.dy), 'a plain tile still reads 0, 0').toBeLessThanOrEqual(0.5);

	// SELECT takes `editable` off, so the badge moves inside Cover. It must not
	// move: the same corner before and after.
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	const after = await cornerOf(three, '.stk > .face .badge.top-right');
	expect(Math.abs(after.dx), 'in SELECT the badge’s right edge is the face’s').toBeLessThanOrEqual(
		0.5
	);
	expect(Math.abs(after.dy), 'in SELECT the badge’s top is the face’s').toBeLessThanOrEqual(0.5);
	expect(
		Math.abs(after.dx - before.dx),
		'SELECT does not move the badge sideways'
	).toBeLessThanOrEqual(0.5);
	expect(
		Math.abs(after.dy - before.dy),
		'SELECT does not move the badge up or down'
	).toBeLessThanOrEqual(0.5);
});

test('select mode rings the face only; the stack stays outside it', async ({ page }) => {
	await page.goto(`${base}/`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Frame Volumes' });
	await expect(tile).toBeVisible();
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	// A plain tile's unselected check is unchanged: still transparent.
	const plain = page.locator('.grid .tile:not(.grouped):not(.work) .check').first();
	await expect(plain).toBeVisible();
	expect(
		await plain.evaluate((node) => getComputedStyle(node).backgroundColor),
		'a plain tile’s unselected check is still transparent'
	).toBe('rgba(0, 0, 0, 0)');
	// The unselected grouped check is opaque: the VOLUMES badge sits under it,
	// so a transparent box would take the badge's colour for its border and
	// show its text through the box. Read the pixels inside the
	// box at the badge's height -- a hit test cannot see a transparent box.
	const check = tile.locator('.check');
	await expect(check).toBeVisible();
	await check.scrollIntoViewIfNeeded();
	const box = (await check.boundingBox())!;
	const pageBg = rgb(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
	const badgeBg = rgb(
		await tile.locator('.bdg.wb').evaluate((node) => getComputedStyle(node).backgroundColor)
	);
	const inside = await clipPixels(page, {
		x: box.x + 4,
		y: box.y + 4,
		width: 18,
		height: 10
	});
	expect(inside.length, 'the clip painted something').toBeGreaterThan(0);
	expect(
		inside.every((p) => near(p, pageBg)),
		'the unselected box paints the page, not the badge'
	).toBe(true);
	expect(
		inside.some((p) => near(p, badgeBg)),
		'no pixel inside the box is the badge’s background'
	).toBe(false);
	// The tick is drawn over the VOLUMES badge (z-index 3 to
	// the badge's 2), and the browser, not the CSS, says which is on top.
	const tickOver = () =>
		check.evaluate((node) => {
			const r = node.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 3);
			return hit === node || !!(hit as HTMLElement | null)?.closest?.('.check');
		});
	expect(await tickOver(), 'an unselected check').toBe(true);
	await tile.locator('.open').click();
	await expect(tile.locator('.check'), 'the tile is picked').toHaveClass(/\bon\b/);
	expect(await tickOver(), 'a selected check').toBe(true);
	const shadow = (sel: string) =>
		tile.locator(sel).evaluate((node) => getComputedStyle(node).boxShadow);
	expect(await shadow('.stk > .face .cover')).not.toBe('none');
	expect(await shadow('.stk > .s1 .cover')).toBe('none');
	expect(await shadow('.stk > .s2 .cover')).toBe('none');
	// The same on a borrowing tile: the face is the volume's art, and the tick
	// still sits over its VOLUMES badge.
	const borrowing = page.locator('.grid .tile.grouped', { hasText: 'Borrowed Volumes' });
	await borrowing.locator('.open').click();
	await expect(borrowing.locator('.check'), 'the borrowing tile is picked').toHaveClass(/\bon\b/);
	const borrowTick = await borrowing.locator('.check').evaluate((node) => {
		const r = node.getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 3);
		return hit === node || !!(hit as HTMLElement | null)?.closest?.('.check');
	});
	expect(borrowTick, 'a selected check on a borrowing face').toBe(true);
});

test('hidden in reveal: HIDDEN sits bottom-left, as on a Work', async ({ page, context }) => {
	const db = new Database(dbPath);
	db.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE id = ?`).run(frameId);
	db.close();
	await revealOn(context, base);
	await page.goto(`${base}/`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Frame Volumes' });
	await expect(tile).toBeVisible();
	const badge = tile.locator('.badge.reveal');
	await expect(badge).toHaveText('HIDDEN');
	const corner = await badge.evaluate((node) => {
		const cs = getComputedStyle(node);
		return { bottom: cs.bottom, left: cs.left, right: cs.right };
	});
	expect(corner.bottom).toBe('0px');
	expect(corner.left).toBe('0px');
	expect(corner.right).not.toBe('0px');
	const db2 = new Database(dbPath);
	db2.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(frameId);
	db2.close();
	await context.clearCookies({ name: 'tsundoku_reveal' });
});

test('KEEP ON PHONE’s ↓ n sits in the face’s own corner, not the stack’s', async ({ page }) => {
	// The phone app's keeper, answering that this computer keeps two chapters
	// of the grouped series on the phone (tests/phone-app-keep.e2e.ts's shape).
	await page.addInitScript((id: number) => {
		const meter = {
			limit: 16_000_000_000,
			reserve: 2_000_000_000,
			kept: 40_000_000,
			free: 41_000_000_000,
			data: 'no',
			queue: { items: 0, done: 0, network: 'wifi' }
		};
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			keepState: () =>
				JSON.stringify({
					...meter,
					series: { [id]: { kept: 2, bytes: 40_000_000, queued: 2, done: 2 } }
				}),
			keepList: () => JSON.stringify({ ...meter, series: [] }),
			keep: () => '1',
			unkeep: () => '1',
			keepControl: () => '',
			keepSet: () => '',
			keepSweep: () => '0',
			holds: () => undefined,
			named: () => undefined
		};
	}, frameId);
	await withAppBridge(page);
	await page.goto(`${base}/`);
	const tile = groupedTile(page, 'Frame Volumes');
	await expect(tile).toBeVisible();
	const kept = tile.locator('.stk > .face .badge.accent.bottom-right');
	await expect(kept).toHaveText('↓ 2');
	const box = (await kept.boundingBox())!;
	const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
	expect(
		Math.abs(box.x + box.width - (face.x + face.width)),
		'its right edge is the face’s'
	).toBeLessThanOrEqual(0.5);
	expect(
		Math.abs(box.y + box.height - (face.y + face.height)),
		'its foot is the face’s'
	).toBeLessThanOrEqual(0.5);
});

test('a series with no cover borrows the first volume that has one', async ({ page }) => {
	await page.goto(`${base}/`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Borrowed Volumes' });
	await expect(tile).toBeVisible();
	// V1's EPUB exists and has no image, so its route really answers 404; the
	// face's own image fails and V2's cover loads in the stack and moves to the
	// face.
	expect(
		(await page.request.get(`${base}/series/volume-cover/${borrowedFirst}`)).status(),
		'V1 is a real 404, not an absent file'
	).toBe(404);
	const borrowed = tile.locator('.stk > .face .borrowed');
	await expect(borrowed).toHaveAttribute(
		'src',
		new RegExp(`/series/volume-cover/${borrowedSecond}$`),
		{ timeout: 15000 }
	);
	await expect
		.poll(() => borrowed.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	// Nothing stands behind the last volume it borrowed: V3 has no file, so it
	// is the one striped slot left, and no second one is drawn.
	await expect(tile.locator('.stk > .s1')).toHaveCount(1);
	await expect(tile.locator('.stk > .s2')).toHaveCount(0);
});

test('a reload that changes a later spot keeps a loaded borrowed face, not the stripes', async ({
	page
}) => {
	await page.goto(`${base}/`);
	const tile = groupedTile(page, 'Reset Volumes');
	await expect(tile).toBeVisible();
	const face = tile.locator('.stk > .face .borrowed');
	await expect
		.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${resetFirst}$`));
	await expect(tile.locator('.stk > .face .stripe-title'), 'art, so no title').toHaveCount(0);
	// The same image element must survive the reload: its src does not change,
	// so it fires no second onload.
	await face.evaluate((i: HTMLImageElement) => (i.dataset.kept = '1'));
	// The third volume's file goes, so the card's spots change under the tile
	// mounted here; FAV is the write whose turn reloads the list.
	const write = new Database(dbPath);
	write.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(resetThird);
	write.close();
	try {
		const reloaded = page.waitForResponse(
			(r) => r.url().includes('__data.json') && r.status() === 200
		);
		await tile.locator('.fav').click();
		await reloaded;
		await expect(tile.locator('.fav')).toHaveAttribute('aria-pressed', 'true');
		await expect(tile.locator('.stk > .s2'), 'the reload reached the tile').toHaveCount(1);
		await expect
			.poll(() => tile.locator('.stk > .s2 .slot').count(), 'V3 is no longer asked')
			.toBe(0);
		await expect(face, 'the same image, still loaded').toHaveAttribute('data-kept', '1');
		await expect(
			tile.locator('.stk > .face .stripe-title'),
			'the loaded face keeps its art: no title over it'
		).toHaveCount(0);
	} finally {
		const back = new Database(dbPath);
		back.prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(resetThird);
		back.prepare(`UPDATE series SET favourite = 0 WHERE title = 'Reset Volumes'`).run();
		back.close();
	}
});

// The phone is where FAV and VOLUMES have the least room. The case is the
// same corner at that width, and logs the two badges' boxes.
test.describe('at a phone’s width', () => {
	test.use({ viewport: { width: 360, height: 780 } });

	test('FAV stays on the face beside VOLUMES · 10', async ({ page }) => {
		await page.goto(`${base}/`);
		const tile = groupedTile(page, 'Ten Volumes');
		await expect(tile).toBeVisible();
		const fav = (await tile.locator('.fav .badge').boundingBox())!;
		const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
		expect(
			Math.abs(fav.x + fav.width - (face.x + face.width)),
			'a phone: the badge’s right edge is the face’s'
		).toBeLessThanOrEqual(0.5);
		expect(Math.abs(fav.y - face.y), 'a phone: the badge’s top is the face’s').toBeLessThanOrEqual(
			0.5
		);
		const volumes = (await tile.locator('.bdg.wb').boundingBox())!;
		const overlapX =
			Math.min(fav.x + fav.width, volumes.x + volumes.width) - Math.max(fav.x, volumes.x);
		const overlapY =
			Math.min(fav.y + fav.height, volumes.y + volumes.height) - Math.max(fav.y, volumes.y);
		console.log(
			`phone 360: FAV x ${fav.x}-${fav.x + fav.width} y ${fav.y}-${fav.y + fav.height}; ` +
				`VOLUMES x ${volumes.x}-${volumes.x + volumes.width} y ${volumes.y}-${volumes.y + volumes.height}; ` +
				`overlap ${overlapX} x ${overlapY}`
		);
	});
});

test('a merged show stands a sheet behind its own face for each season past the first: the cover kept for it, or stripes', async ({
	page
}) => {
	const asked: string[] = [];
	page.on('request', (r) => {
		const { pathname } = new URL(r.url());
		if (pathname.startsWith('/series/season-cover/')) asked.push(pathname);
	});
	await page.goto(`${base}/`);
	for (const [title, id, deep] of [
		['Pair Seasons', pairShowId, 1],
		['Trio Seasons', trioShowId, 2]
	] as const) {
		const tile = groupedTile(page, title);
		await expect(tile).toHaveCount(1);
		// The merge's first season is the show, under its own title and id.
		await expect(tile.locator('.open')).toHaveAttribute('data-focus-id', `series-${id}`);
		await expect(tile.locator('.stk > .s1')).toHaveCount(1);
		await expect(tile.locator('.stk > .s2')).toHaveCount(deep - 1);
		// The sheets are backgrounds over stripes, never an image of their own.
		await expect(tile.locator('.stk > .s1 img, .stk > .s2 img, .stk img.slot')).toHaveCount(0);
		// The face is the show's own: with no cover, its stripes and its title.
		await expect(tile.locator('.stk > .face img.borrowed')).toHaveCount(0);
		const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
		const s1 = (await tile.locator('.stk > .s1 .cover').boundingBox())!;
		// The Work's offsets: the next sheet 5 px right and up of the face.
		expect(s1.x - face.x).toBeCloseTo(5, 0);
		expect(face.y - s1.y).toBeCloseTo(5, 0);
		await expect(tile.locator('.bdg.wb .long')).toHaveText(`SEASONS · ${deep + 1}`);
	}
	// Only the season that had a cover has one to ask for, and it answers.
	const sheet = (title: string, at: string) =>
		groupedTile(page, title)
			.locator(`.stk > ${at} .cover`)
			.evaluate((el) => getComputedStyle(el).backgroundImage);
	expect(await sheet('Pair Seasons', '.s1')).not.toContain('url(');
	expect(await sheet('Trio Seasons', '.s1')).not.toContain('url(');
	const art = (await sheet('Trio Seasons', '.s2')).match(/url\("([^"]+)"\)/)![1];
	expect(art).toContain(`/series/season-cover/${trioShowId}/3?v=`);
	const res = await page.request.get(art);
	expect(res.status()).toBe(200);
	expect(res.headers()['cache-control']).toContain('immutable');
	expect(Buffer.from(await res.body()).equals(samplePage(120, 1))).toBe(true);
	expect((await page.request.get(`${art}x`)).headers()['cache-control']).toBe('private, no-cache');
	await expect.poll(() => asked).toEqual([`/series/season-cover/${trioShowId}/3`]);
	// Seasons merged away are on no tile of their own.
	await expect(page.locator('.grid .tile .title', { hasText: /^Pair Seasons 2$/ })).toHaveCount(0);
});

/**
 * FAV and the badge share a grouped tile's face: FAV in the top-right corner,
 * the count in the top-left. Under a container width the badge says the short
 * word (`VOL · n`), so FAV never covers the count. Asserted by the boxes the
 * browser laid out, with the tile really favourited, for one and two digits.
 */
type Box = { x: number; y: number; width: number; height: number };
const meets = (a: Box, b: Box) =>
	a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The badge's shown words, the box it paints (its padding included) and the
 * box of the shown words' glyphs: the long words stay in the accessible tree
 * when the short ones are drawn, clipped to a pixel, so what is shown is the
 * span that has a box.
 */
async function shownBadge(tile: Locator) {
	return tile.locator('.bdg.wb').evaluate((node) => {
		const spans = [...node.querySelectorAll<HTMLElement>(':scope > .long, :scope > .short')];
		const shown = spans.filter((s) => s.getBoundingClientRect().width > 1.5);
		const el = shown.length === 1 ? shown[0] : (node as HTMLElement);
		const box = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
		return {
			text: el.innerText,
			// Svelte adds its scope class beside the one this reads.
			form: shown.length !== 1 ? 'none' : shown[0].classList.contains('short') ? 'short' : 'long',
			box: box(node.getBoundingClientRect()),
			glyphs: box(el.getBoundingClientRect()),
			container: (node.closest('.tile') as HTMLElement).clientWidth - 20
		};
	});
}

/** Each favourited grouped tile: its title, the long and short words, and its count. */
const FAVOURITED = [
	['Pair Volumes', 'VOLUMES', 'VOL', 2],
	['Frame Volumes', 'VOLUMES', 'VOL', 3],
	['Ten Volumes', 'VOLUMES', 'VOL', 10],
	['Pair Seasons', 'SEASONS', 'SEAS', 2],
	['Trio Seasons', 'SEASONS', 'SEAS', 3]
] as const;

/**
 * The tile width under which the badge says the short word: the container's
 * 135 px, where the full two-digit `VOLUMES · 10` (94 px) and FAV (31 px)
 * fill a 125 px face. CoverTile.svelte's `@container` rule says the same.
 */
const SHORT_BELOW = 135;

/**
 * Where even the short word meets FAV, as measured: at 360 px the face is
 * 89.3 px, and the short one-digit badge (59 px) overlaps FAV's 31 px by
 * 0.7 px of padding, the two-digit one (66 px) by 7.7 px over the count's
 * last glyph; at 600 px (69.2 px) by 20.8 and 27.8 px; at 1024 px (82.9 px)
 * by 7.1 and 14.1 px. Neither a third word nor moving FAV is this file's to
 * choose (doc/LIBRARY.md, "Limits"), so these widths are pinned as they are.
 */
const MEETS_AT = new Set([360, 600, 1024]);

for (const width of [360, 393, 412, 800, 480, 600, 1024, 1280, 1440]) {
	test.describe(`at ${width} px`, () => {
		test.use({ viewport: { width, height: width === 800 ? 1280 : 900 } });

		test('FAV never covers the count on a favourited grouped tile, in any mode', async ({
			page,
			context
		}) => {
			const check = async (mode: string, fav: (tile: Locator) => Locator) => {
				for (const [title, long, word, count] of FAVOURITED) {
					const tile = groupedTile(page, title);
					await tile.scrollIntoViewIfNeeded();
					const favBox = (await fav(tile).boundingBox())!;
					const shown = await shownBadge(tile);
					const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
					// One read, taken with the boxes: a web-first check would wait for
					// the class itself, and the numbers could be the editable tile's.
					expect(
						await tile.evaluate((n) => n.classList.contains('dimmed')),
						`${width} ${mode}, ${title}: dimmed only offline, with nothing cached`
					).toBe(mode === 'offline');
					console.log(
						`${width} ${mode}: ${title} face ${face.width.toFixed(1)} container ${shown.container} ` +
							`badge "${shown.text}" ${shown.box.width.toFixed(1)} FAV ${favBox.width.toFixed(1)} ` +
							`room ${(face.width - favBox.width).toFixed(1)} ` +
							`overlap ${(shown.box.x + shown.box.width - favBox.x).toFixed(1)}`
					);
					const short = shown.container < SHORT_BELOW;
					expect(shown.form, `${width} ${mode}, ${title}: the form for the width`).toBe(
						short ? 'short' : 'long'
					);
					expect(shown.text).toBe(short ? `${word} · ${count}` : `${long} · ${count}`);
					// The long words are the name a screen reader says, whatever is drawn.
					await expect(tile.locator('.open')).toHaveAccessibleName(
						new RegExp(`${long} · ${count}\\b`)
					);
					await expect(tile.locator('.open')).not.toHaveAccessibleName(new RegExp(`${word} · `));
					expect(
						meets(shown.box, favBox),
						`${width} ${mode}, ${title}: FAV and the badge ${MEETS_AT.has(width) ? 'still meet' : 'do not meet'}`
					).toBe(MEETS_AT.has(width));
				}
			};
			await page.goto(`${base}/`);
			await check('editable', (tile) => tile.locator('.fav .badge'));
			// Offline, FAV is still the control (a tap waits on the device): drawn as when editable.
			await context.setOffline(true);
			try {
				await expect(groupedTile(page, 'Frame Volumes').locator('.fav')).toHaveCount(1);
				// The page knows it is offline once its banner says so, and only then draws the tile offline.
				await expect(page.getByText('CACHED STILL OPENS')).toBeVisible();
				await check('offline', (tile) => tile.locator('.fav .badge'));
			} finally {
				await context.setOffline(false);
			}
			// SELECT draws it inside the cover.
			await page.getByRole('button', { name: 'SELECT', exact: true }).click();
			await expect(groupedTile(page, 'Frame Volumes').locator('.check')).toBeVisible();
			await check('select', (tile) => tile.locator('.stk > .face .badge.accent.top-right'));
		});
	});
}
