import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { E2E_TOKEN } from '../playwright.config';
import { sampleEpub } from '../src/lib/server/pages/sample-epub';
import { zip } from './helpers/zip-writer';
import { sheetMeta } from '../src/lib/library/labels';
import type { SeriesCard } from '../src/lib/library/types';

/**
 * A grouped series on a TV (doc/LIBRARY.md, "Grouped series"): a tile has no
 * caption at 960x540, so the badge and the stack carry it; the focus line
 * names a grouped novel's volume and chapter, and a merged show keeps its own
 * line, its other seasons' sheets behind it, each the cover kept for that
 * season or stripes (stripes here, where none was kept). A grouped novel's
 * line reads `NOVEL · 3 VOLUMES · VOL. 2 · CH. 1`, then the remote's
 * `HOLD OK · OPTIONS`.
 *
 * It seeds a database and serves the build on a port of its own: the `tv`
 * project shares one seeded database with the flow files, and a group made
 * there would take three novels off every other spec's grid.
 */

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const doc = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${esc(title)}</title></head>
<body>${body}</body></html>`;

/** An EPUB with no image at all: a volume whose file exists and whose cover route 404s. */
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

const root = mkdtempSync(join(tmpdir(), 'tsundoku-tv-grouped-'));
const dbPath = join(root, 'library.sqlite');
let server: ChildProcess | null = null;
let base = '';
let showId = 0;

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

test.beforeAll(async () => {
	test.setTimeout(120_000);
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	// A group of three, laid in the rows the importer and GROUP write: one
	// file a volume, `entries.volume` its title. No files on disk, so no cover
	// exists and every slot is stripes -- the state a sample library draws.
	const db = new Database(dbPath);
	const now = Date.now();
	const seriesId = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
					added_at, indexed_at, source, path, direction, description)
				 VALUES (1, 'Volumes on the TV', 'novel', 7, 0, 0, 1, 210, ?, ?, 'epub', 'sample:tv', NULL, '')`
			)
			.run(now, now).lastInsertRowid
	);
	const entry = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
			page_count, file, bytes, locator, volume, shadowed, matter, available)
		 VALUES (?, ?, ?, ?, NULL, ?, 0, ?, 0, ?, ?, 0, '', 0)`
	);
	for (let n = 1; n <= 3; n++)
		entry.run(
			seriesId,
			n,
			`Vol. ${n}`,
			now,
			// The owner is in the second volume's first chapter.
			n === 2 ? now : null,
			`v${n}.epub`,
			`OEBPS/ch1.xhtml`,
			`Volumes on the TV ${n}`
		);
	// A second group whose face really borrows a cover: V1's EPUB exists and
	// has no image, V2's has one (the two files the routes read).
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, 'tv-borrowed-1.epub'), coverless('Borrowed on the TV 1'));
	writeFileSync(
		join(root, 'tv-borrowed-2.epub'),
		sampleEpub({ title: 'Borrowed on the TV 2', hue: 30, chapters: ['Chapter 1'] })
	);
	const borrowedId = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
					added_at, indexed_at, source, path, direction, description)
				 VALUES (1, 'Borrowed on the TV', 'novel', 7, 0, 0, 1, 30, ?, ?, 'epub', ?, NULL, '')`
			)
			.run(now + 1, now + 1, root).lastInsertRowid
	);
	const borrowedEntry = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
			page_count, file, bytes, locator, volume, shadowed, matter, available)
		 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, ?, ?, 0, '', 1)`
	);
	for (const n of [1, 2])
		borrowedEntry.run(
			borrowedId,
			n,
			`Vol. ${n}`,
			now + 1,
			`tv-borrowed-${n}.epub`,
			'OEBPS/ch1.xhtml',
			`Borrowed on the TV ${n}`
		);
	// Favourited groups of two and ten volumes: FAV and the badge share the
	// face, the two-digit count is the widest badge.
	const favGroup = db.prepare(
		`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
			added_at, indexed_at, source, path, direction, description)
		 VALUES (1, ?, 'novel', 7, 1, 0, 1, 90, ?, ?, 'epub', 'sample:tv-fav', NULL, '')`
	);
	const favEntry = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
			page_count, file, bytes, locator, volume, shadowed, matter, available)
		 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, 'OEBPS/ch1.xhtml', ?, 0, '', 0)`
	);
	for (const [title, count] of [
		['Two on the TV', 2],
		['Ten on the TV', 10]
	] as const) {
		const id = Number(favGroup.run(title, now - 10, now - 10).lastInsertRowid);
		for (let n = 1; n <= count; n++)
			favEntry.run(id, n, `Vol. ${n}`, now - 10, `${title}-${n}.epub`, `${title} ${n}`);
	}
	// A favourited show merged from three seasons, by the app's own writer
	// (`mergeSeasons`, run against this world's database below): each season
	// an anime series of its own until then, one episode each.
	const season = db.prepare(
		`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
			added_at, indexed_at, source, path, direction, description)
		 VALUES (1, ?, 'anime', 7, ?, 0, 1, 160, ?, ?, 'epub', ?, NULL, '')`
	);
	const episode = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
			page_count, file, bytes, locator, volume, shadowed, matter, available)
		 VALUES (?, 1, 'Ep. 1', ?, NULL, NULL, 0, ?, 0, '', '', 0, '', 0)`
	);
	const seasons = ['Seasons on the TV', 'Seasons on the TV 2', 'Seasons on the TV 3'].map(
		(title, i) => {
			const id = Number(
				season.run(title, i === 0 ? 1 : 0, now - 20, now - 20, `sample:${title}`).lastInsertRowid
			);
			episode.run(id, now - 20, `${title}.mkv`);
			return id;
		}
	);
	db.close();
	showId = Number(
		execFileSync(
			process.execPath,
			[
				'--experimental-strip-types',
				'--input-type=module',
				'--eval',
				`const { mergeSeasons } = await import('./src/lib/server/books.ts');
				process.stdout.write(String(mergeSeasons({ seriesIds: JSON.parse(process.env.SEASONS) }).seriesId));`
			],
			{
				env: {
					...process.env,
					DATABASE_PATH: dbPath,
					NODE_NO_WARNINGS: '1',
					SEASONS: JSON.stringify(seasons)
				},
				encoding: 'utf8'
			}
		)
	);

	const started = await serve(
		{
			...process.env,
			DATABASE_PATH: dbPath,
			LIBRARY_ROOT: root,
			TSUNDOKU_HOME: join(root, 'home'),
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off'
		},
		'tv grouped'
	);
	base = started.base;
});

test.afterAll(async () => {
	await stopPreview(server);
	server = null;
	rmSync(root, { recursive: true, force: true });
});

test('the tile draws the stack, and the focus line names the group and the volume', async ({
	page
}) => {
	// The newest open, so it sorts to the grid's first cell.
	await page.goto(`${base}/?shelf=all&sort=recent`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Volumes on the TV' });
	await expect(tile).toBeVisible();
	// No caption: at 960x540 the title leaves the cell.
	await expect(tile.locator('.title')).toBeHidden();
	// Both words are in the badge; this cell is narrow, so the short one is
	// drawn, and the long one stays the tile's accessible name.
	await expect(tile.locator('.bdg.wb .long')).toHaveText('VOLUMES · 3');
	await expect(tile.locator('.bdg.wb .short')).toHaveText('VOL · 3');
	await expect(tile.locator('.bdg.wb .short')).toBeVisible();
	await expect(tile.locator('.open')).toHaveAccessibleName(/VOLUMES · 3\b/);
	// Three volumes, and every slot is stripes: the stack still draws two
	// behind the face, held off by the page gap.
	await expect(tile.locator('.stk > .s1')).toHaveCount(1);
	await expect(tile.locator('.stk > .s2')).toHaveCount(1);
	const bg = await tile
		.locator('.stk > .s1 .cover')
		.evaluate((node) => getComputedStyle(node).backgroundImage);
	expect(bg).toContain('repeating-linear-gradient');
	expect(bg).not.toContain('url(');

	// The remote's mark: the layer reads DOM focus, so focusing the tile is the
	// press a D-pad move makes (doc/FOCUS.md).
	await tile.locator('.open').focus();
	const line = page.getByTestId('focus-line');
	await expect(line.locator('.name')).toHaveText('Volumes on the TV');
	await expect(line.locator('.meta')).toHaveText('NOVEL · 3 VOLUMES · VOL. 2 · CH. 1');
	await expect(line.locator('.hints')).toContainText('HOLD OK');
	await expect(line.locator('.hints')).toContainText('OPTIONS');
});

test('a borrowed cover is no place for the stripes’ title, and the none state keeps it', async ({
	page
}) => {
	await page.goto(`${base}/?shelf=all&sort=title`);
	const borrowed = page.locator('.grid .tile.grouped', { hasText: 'Borrowed on the TV' });
	await expect(borrowed).toBeVisible({ timeout: 15_000 });
	const img = borrowed.locator('.stk > .face .borrowed');
	await expect
		.poll(() => img.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	// The TV has no caption, and the badge and the stack carry it.
	// With the borrowed art on screen, the stripes' title must be gone from the
	// cover, and the browser's own hit test at the cover's foot says so.
	await expect(borrowed.locator('.stripe-title')).toHaveCount(0);
	await borrowed.scrollIntoViewIfNeeded();
	const foot = await borrowed.locator('.stk > .face .cover').evaluate((node) => {
		const r = node.getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 8);
		return (hit as HTMLElement | null)?.className ?? '';
	});
	expect(foot).not.toContain('stripe-title');

	// The real none state keeps it: every volume answered with nothing, and the
	// stripes carry the name.
	const none = page.locator('.grid .tile.grouped', { hasText: 'Volumes on the TV' });
	const title = none.locator('.stripe-title');
	await expect(title).toHaveText('Volumes on the TV');
	await none.scrollIntoViewIfNeeded();
	const noneFoot = await none.locator('.stk > .face .cover').evaluate((node) => {
		const r = node.getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 8);
		return (hit as HTMLElement | null)?.className ?? '';
	});
	expect(noneFoot).toContain('stripe-title');
});

test('FAV and the count share a favourited tile’s face without meeting', async ({ page }) => {
	await page.goto(`${base}/?shelf=all&sort=title`);
	for (const [title, long, word, count] of [
		['Two on the TV', 'VOLUMES', 'VOL', 2],
		['Ten on the TV', 'VOLUMES', 'VOL', 10],
		['Seasons on the TV', 'SEASONS', 'SEAS', 3]
	] as const) {
		const tile = page.locator('.grid .tile.grouped', { hasText: title });
		await tile.scrollIntoViewIfNeeded();
		const badge = tile.locator('.bdg.wb');
		const fav = (await tile.locator('.badge.accent.top-right').boundingBox())!;
		const box = (await badge.boundingBox())!;
		const face = (await tile.locator('.stk > .face .cover').boundingBox())!;
		const shown = await badge.evaluate((node) =>
			[...node.querySelectorAll<HTMLElement>(':scope > .long, :scope > .short')]
				.filter((s) => s.getBoundingClientRect().width > 1.5)
				.map((s) => s.innerText)
		);
		const container = await tile.evaluate((n) => (n as HTMLElement).clientWidth - 20);
		console.log(
			`tv: ${title} face ${face.width.toFixed(1)} container ${container} badge "${shown}" ` +
				`${box.width.toFixed(1)} FAV ${fav.width.toFixed(1)} overlap ${(box.x + box.width - fav.x).toFixed(1)}`
		);
		expect(shown).toHaveLength(1);
		// The tile's width decides the word: a TV's cell is under the 135 px
		// container where the long words would meet FAV with two digits.
		expect(shown[0]).toBe(container < 135 ? `${word} · ${count}` : `${long} · ${count}`);
		const meet =
			box.x < fav.x + fav.width &&
			fav.x < box.x + box.width &&
			box.y < fav.y + fav.height &&
			fav.y < box.y + box.height;
		expect(meet, `${title}: FAV and the badge do not meet`).toBe(false);
	}
});

test('a merged show is one tile of striped sheets, and its focus line is the show’s own', async ({
	page
}) => {
	await page.goto(`${base}/?shelf=all&sort=title`);
	const tile = page.locator('.grid .tile.grouped', { hasText: 'Seasons on the TV' });
	await expect(tile).toHaveCount(1);
	await expect(tile.locator('.open')).toHaveAttribute('data-focus-id', `series-${showId}`);
	// The seasons merged into it are on no tile of their own.
	await expect(page.locator('.grid .tile', { hasText: 'Seasons on the TV 2' })).toHaveCount(0);
	await expect(tile.locator('.bdg.wb .long')).toHaveText('SEASONS · 3');
	await expect(tile.locator('.bdg.wb .short')).toHaveText('SEAS · 3');
	await expect(tile.locator('.open')).toHaveAccessibleName(/SEASONS · 3\b/);
	// Three seasons: two sheets behind the face, stripes, no picture asked.
	await expect(tile.locator('.stk > .s1')).toHaveCount(1);
	await expect(tile.locator('.stk > .s2')).toHaveCount(1);
	await expect(tile.locator('.stk img')).toHaveCount(0);
	const bg = await tile
		.locator('.stk > .s2 .cover')
		.evaluate((node) => getComputedStyle(node).backgroundImage);
	expect(bg).toContain('repeating-linear-gradient');

	// The focus line is the one the show had before it was grouped: its kind,
	// its episodes and how many are watched, then FAV -- no SEASONS in it.
	await tile.locator('.open').focus();
	const line = page.getByTestId('focus-line');
	await expect(line.locator('.name')).toHaveText('Seasons on the TV');
	const meta = sheetMeta({ kind: 'anime', entryCount: 3, readCount: 0, newCount: 0 } as SeriesCard);
	await expect(line.locator('.meta')).toHaveText(`${meta} · FAV`);
});
