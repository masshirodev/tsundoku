import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Browser, TestInfo } from '@playwright/test';
import { expect, hydrated, test } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { revealOn } from './helpers/reveal';
import { E2E_TOKEN } from '../playwright.config';
import { zip } from './helpers/zip-writer';
import { samplePage } from '../src/lib/server/pages/sample';

/**
 * A series grouped from volumes draws as one tile in the library
 * (doc/LIBRARY.md, "Grouped series"): the Work's offsets filled with the next
 * volumes' own covers, `VOLUMES · 3` in the badge's cell and the series'
 * rating bars for a foot. Three real EPUBs are imported -- one whose cover is
 * a page, one with none and one with a manifest cover -- and grouped through
 * the app, so the tile reads what the importer and GROUP really wrote.
 *
 * It runs in `tablet-portrait`, writes, and so seeds a database and serves the
 * build on a port of its own (the `works-flow` arrangement): the flow files
 * share one seeded database, and a group made there would take three novels
 * off every other spec's grid.
 */

const root = mkdtempSync(join(tmpdir(), 'tsundoku-grouped-flow-'));
const library = join(root, 'Library');
const dbPath = join(root, 'library.sqlite');
const home = join(root, 'home');
let server: ChildProcess | null = null;
let base = '';
let groupId = 0;
let borrowedGroup = 0;
let fourthGroup = 0;
let bareGroup = 0;
let heldGroup = 0;
let wideGroup = 0;

/** A port the OS hands out, for the preview this file serves on. */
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

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const doc = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${esc(title)}</title></head>
<body>${body}</body></html>`;

/** A small EPUB; `cover: 'none'` is a volume that carries no image at all. */
function book(o: { title: string; cover: 'page' | 'manifest' | 'none' }): Buffer {
	const items = [
		`<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
		`<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>`,
		`<item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>`,
		o.cover === 'none'
			? ''
			: `<item id="plate" href="images/cover.png" media-type="image/png"${o.cover === 'manifest' ? ' properties="cover-image"' : ''}/>`,
		`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`
	];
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
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">e2e:${esc(o.title)}</dc:identifier><dc:title>${esc(o.title)}</dc:title><dc:language>en</dc:language></metadata>
<manifest>${items.filter(Boolean).join('\n')}</manifest>
<spine toc="ncx"><itemref idref="cover"/><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>`
		},
		{
			name: 'OEBPS/toc.ncx',
			data: `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="p0" playOrder="1"><navLabel><text>Cover</text></navLabel><content src="cover.xhtml"/></navPoint><navPoint id="p1" playOrder="2"><navLabel><text>Chapter 1</text></navLabel><content src="ch1.xhtml"/></navPoint><navPoint id="p2" playOrder="3"><navLabel><text>Chapter 2</text></navLabel><content src="ch2.xhtml"/></navPoint></navMap></ncx>`
		},
		{
			name: 'OEBPS/cover.xhtml',
			data: doc('Cover', '<p><img src="images/cover.png" alt="Cover"/></p>')
		},
		{ name: 'OEBPS/ch1.xhtml', data: doc('Chapter 1', '<h1>Chapter 1</h1><p>One.</p>') },
		{ name: 'OEBPS/ch2.xhtml', data: doc('Chapter 2', '<h2>Chapter 2</h2><p>Two.</p>') },
		...(o.cover === 'none' ? [] : [{ name: 'OEBPS/images/cover.png', data: plate() }])
	]);
}

/** A real PNG for the cover, made by the app's own sample-page writer. */
const plate = () => samplePage(40, 1);

/** A page of this file's own, signed in as the suite's token signs in. */
async function signedIn(browser: Browser, info: TestInfo) {
	const context = await browser.newContext({
		storageState: info.project.use.storageState as string,
		baseURL: base
	});
	const page = await context.newPage();
	return { page, close: () => context.close() };
}

const db = () => new Database(dbPath, { readonly: true });

/** Groups the named series through the app's own GROUP sheet, as the owner would. */
async function groupThroughApp(browser: Browser, info: TestInfo, titles: string[], name: string) {
	const { page, close } = await signedIn(browser, info);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	await hydrated(page);
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const title of titles)
		await page
			.locator('.grid .tile')
			.filter({ has: page.locator('.title', { hasText: new RegExp(`^${title}$`) }) })
			.click();
	await expect(page.getByText(`${titles.length} SELECTED`)).toBeVisible();
	await page.getByRole('button', { name: /GROUP/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Group into a series' });
	await expect(sheet.getByText('ONE SERIES · VOLUMES')).toBeVisible();
	await sheet.getByRole('button', { name: 'BY TITLE' }).click();
	await sheet.getByRole('textbox', { name: 'Series name' }).fill(name);
	await sheet
		.getByRole('button', { name: new RegExp(`CREATE SERIES · ${titles.length} VOLUMES`) })
		.click();
	await page.waitForURL(/\/series\/\d+\?created=\d+/);
	const id = Number(/\/series\/(\d+)/.exec(page.url())?.[1]);
	await close();
	return id;
}

test.beforeAll(async ({ browser }, info) => {
	// Seeds, imports, serves the build and groups through the app; every step
	// on a loaded box's own clock, so the hook's budget is the whole of them.
	test.setTimeout(240_000);
	mkdirSync(library, { recursive: true });
	mkdirSync(home, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	// The group the first cases read: a cover, none, and a manifest cover.
	writeFileSync(
		join(library, 'Grouped Vol A.epub'),
		book({ title: 'Grouped Vol A', cover: 'page' })
	);
	writeFileSync(
		join(library, 'Grouped Vol B.epub'),
		book({ title: 'Grouped Vol B', cover: 'none' })
	);
	writeFileSync(
		join(library, 'Grouped Vol C.epub'),
		book({ title: 'Grouped Vol C', cover: 'manifest' })
	);
	// The real 404 path: V1 has a file and no image, so its route 404s and the
	// face walks to V2, which has one.
	writeFileSync(
		join(library, 'Borrowed Vol A.epub'),
		book({ title: 'Borrowed Vol A', cover: 'none' })
	);
	writeFileSync(
		join(library, 'Borrowed Vol B.epub'),
		book({ title: 'Borrowed Vol B', cover: 'page' })
	);
	// Past the first three: V1 to V3 have no image, V4 has one.
	for (const [title, cover] of [
		['Fourth Vol A', 'none'],
		['Fourth Vol B', 'none'],
		['Fourth Vol C', 'none'],
		['Fourth Vol D', 'page']
	] as const)
		writeFileSync(join(library, `${title}.epub`), book({ title, cover }));
	// None at all: the walk settles at the last spot.
	writeFileSync(join(library, 'Bare Vol A.epub'), book({ title: 'Bare Vol A', cover: 'none' }));
	writeFileSync(join(library, 'Bare Vol B.epub'), book({ title: 'Bare Vol B', cover: 'none' }));
	// V2 and V3 have art, so a later answer can arrive before an earlier one;
	// V1 has none, so the face really loses its own image first.
	writeFileSync(join(library, 'Held Vol A.epub'), book({ title: 'Held Vol A', cover: 'none' }));
	writeFileSync(join(library, 'Held Vol B.epub'), book({ title: 'Held Vol B', cover: 'page' }));
	writeFileSync(join(library, 'Held Vol C.epub'), book({ title: 'Held Vol C', cover: 'page' }));
	// A group whose volumes carry no image, more of them than the card carries
	// spots.
	for (const letter of ['A', 'B', 'C', 'D', 'E', 'F'])
		writeFileSync(
			join(library, `Wide Vol ${letter}.epub`),
			book({ title: `Wide Vol ${letter}`, cover: 'none' })
		);
	// The importer the app's START SCAN runs, in a process of its own so this
	// runner's own database is never the one it reads.
	const out = execFileSync(
		process.execPath,
		[
			'--experimental-strip-types',
			'--input-type=module',
			'-e',
			`const { runImport } = await import('./src/lib/server/import/index.ts');
			 const r = await runImport(${JSON.stringify(root)});
			 console.log(JSON.stringify(r));`
		],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				LIBRARY_ROOT: root,
				TSUNDOKU_HOME: home,
				NODE_NO_WARNINGS: '1'
			},
			stdio: 'pipe'
		}
	);
	if (!/seriesCreated":11/.test(out.toString())) console.log('import:', out.toString());
	const check = new Database(dbPath, { readonly: true });
	const imported = check
		.prepare(`SELECT COUNT(*) AS n FROM series WHERE path LIKE ?`)
		.get(`${root}%`) as { n: number };
	check.close();
	if (imported.n < 11) throw new Error(`the import wrote ${imported.n} of 11 volumes`);
	const started = await serve(
		{
			...process.env,
			DATABASE_PATH: dbPath,
			LIBRARY_ROOT: root,
			TSUNDOKU_HOME: home,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off'
		},
		'grouped-volumes'
	);
	base = started.base;

	// The groups are made through the app, as the owner would: SELECT, GROUP,
	// BY TITLE, a name, CREATE SERIES.
	groupId = await groupThroughApp(
		browser,
		info,
		['Grouped Vol A', 'Grouped Vol B', 'Grouped Vol C'],
		'Grouped Volumes'
	);
	borrowedGroup = await groupThroughApp(
		browser,
		info,
		['Borrowed Vol A', 'Borrowed Vol B'],
		'Borrowed Volumes'
	);
	fourthGroup = await groupThroughApp(
		browser,
		info,
		['Fourth Vol A', 'Fourth Vol B', 'Fourth Vol C', 'Fourth Vol D'],
		'Fourth Volume'
	);
	bareGroup = await groupThroughApp(browser, info, ['Bare Vol A', 'Bare Vol B'], 'Bare Volumes');
	heldGroup = await groupThroughApp(
		browser,
		info,
		['Held Vol A', 'Held Vol B', 'Held Vol C'],
		'Held Volumes'
	);
	wideGroup = await groupThroughApp(
		browser,
		info,
		['Wide Vol A', 'Wide Vol B', 'Wide Vol C', 'Wide Vol D', 'Wide Vol E', 'Wide Vol F'],
		'Wide Bare Volumes'
	);
	expect(groupId).toBeGreaterThan(0);
	expect(borrowedGroup).toBeGreaterThan(0);
	expect(fourthGroup).toBeGreaterThan(0);
	expect(bareGroup).toBeGreaterThan(0);
	expect(heldGroup).toBeGreaterThan(0);
	expect(wideGroup).toBeGreaterThan(0);
});

test.afterAll(async () => {
	await stopPreview(server);
	server = null;
	rmSync(root, { recursive: true, force: true });
});

/** The group's volumes in reading order, with the first entry the route may be asked for. */
function volumes(group = groupId) {
	return db()
		.prepare(
			`SELECT file, MIN(position) AS p FROM entries
			 WHERE series_id = ? GROUP BY file ORDER BY p`
		)
		.all(group) as { file: string }[];
}

/** An entry of a volume: the id the cover route is asked for. */
function entryOf(file: string, group = groupId) {
	return (
		db()
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND file = ? ORDER BY position LIMIT 1`)
			.get(group, file) as { id: number }
	).id;
}

test.describe.configure({ mode: 'serial' });

test('the tile is the stack: the next volumes behind the face, VOLUMES · 3, rating bars', async ({
	page
}) => {
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Grouped Volumes$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	// Both words are in the badge; this cell is narrow, so the short one is
	// drawn, and the long one stays the tile's accessible name.
	await expect(tile.locator('.bdg.wb .long')).toHaveText('VOLUMES · 3');
	await expect(tile.locator('.bdg.wb .short')).toHaveText('VOL · 3');
	await expect(tile.locator('.bdg.wb .short')).toBeVisible();
	await expect(tile.locator('.open')).toHaveAccessibleName(/VOLUMES · 3\b/);
	// The series' title, not any volume's.
	await expect(tile.locator('.title')).toHaveText('Grouped Volumes');
	// No Work: no PART foot and no frames class.
	await expect(tile.locator('.seg')).toHaveCount(0);
	await expect(tile.locator('.ft')).toHaveCount(0);
	await expect(tile.locator('.rating, .rating-plain')).toHaveCount(1);

	const files = volumes();
	expect(files.map((f) => f.file)).toEqual([
		'Grouped Vol A.epub',
		'Grouped Vol B.epub',
		'Grouped Vol C.epub'
	]);
	// Three volumes, the series' own cover in front (its cover page): exactly
	// two stand behind, each asking for its own volume's entry.
	await expect(tile.locator('.stk > .s1')).toHaveCount(1);
	await expect(tile.locator('.stk > .s2')).toHaveCount(1);
	const background = (sel: string) =>
		tile.locator(sel).evaluate((node) => getComputedStyle(node).backgroundImage);
	// The stripes are painted under every cover, so a volume with no cover is a
	// striped slot rather than a broken image: the state before any answer.
	const striped = (image: string) => /repeating-linear-gradient/.test(image);
	expect(striped(await background('.stk > .face .cover'))).toBe(true);
	expect(striped(await background('.stk > .s1 .cover'))).toBe(true);
	expect(striped(await background('.stk > .s2 .cover'))).toBe(true);
	// V2 (no cover) is the near one and answers 404, so its image goes; V3 the
	// far, and its own cover draws there. The route test below says which of
	// them really answers 200.
	const v1 = entryOf('Grouped Vol A.epub');
	const v2 = entryOf('Grouped Vol B.epub');
	const v3 = entryOf('Grouped Vol C.epub');
	// The series' own cover was made from V1 (which has one), so the face is
	// its own and the two behind carry their volume's cover in the slot.
	expect(await background('.stk > .s1 .cover')).toContain(`/series/volume-cover/${v2}`);
	expect(await background('.stk > .s2 .cover')).toContain(`/series/volume-cover/${v3}`);
	expect(v1).toBeGreaterThan(0);
});

test('each volume’s cover route answers for a volume that has one, and 404s for one with none', async ({
	page,
	context
}) => {
	for (const [file, ok] of [
		['Grouped Vol A.epub', true],
		['Grouped Vol B.epub', false],
		['Grouped Vol C.epub', true]
	] as const) {
		const res = await context.request.get(`${base}/series/volume-cover/${entryOf(file)}`);
		expect(res.status(), file).toBe(ok ? 200 : 404);
		if (ok) expect(res.headers()['content-type']).toBe('image/webp');
	}
	await page.goto(`${base}/`);
});

test('a hidden group is not listed while reveal is off, and its covers are 404s', async ({
	page,
	context
}) => {
	const id = (
		db()
			.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
			.get(groupId) as { id: number }
	).id;
	const write = new Database(dbPath);
	write.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE id = ?`).run(groupId);
	write.close();
	await context.clearCookies({ name: 'tsundoku_reveal' });
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	await expect(page.locator('.grid .tile').filter({ hasText: 'Grouped Volumes' })).toHaveCount(0);
	expect(
		(await context.request.get(`${base}/series/volume-cover/${id}`)).status(),
		'reveal off, hidden: the route leaks nothing'
	).toBe(404);

	// Reveal on: the tile is drawn, marked, and its stack may ask again.
	await revealOn(context, base);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Grouped Volumes$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	await expect(tile.locator('.badge.reveal')).toHaveText('HIDDEN');
	expect((await context.request.get(`${base}/series/volume-cover/${id}`)).status()).toBe(200);

	await context.clearCookies({ name: 'tsundoku_reveal' });
	const back = new Database(dbPath);
	back.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(groupId);
	back.close();
});

test('a query naming only a volume finds the series, once', async ({ page }) => {
	await page.goto(`${base}/search?q=Grouped+Vol+B`);
	const hits = page.locator('.hits .hit', { hasText: 'Grouped Volumes' });
	await expect(hits).toHaveCount(1, { timeout: 15_000 });
	await expect(hits.locator('.why')).toContainText('NOVEL · VOLUME Grouped Vol B');
	await expect(page.locator('.hits .hit')).toHaveCount(1);
});

test('CONTINUE says the volume and counts the chapter inside it', async ({ page }) => {
	const row = db()
		.prepare(
			`SELECT id, file, position FROM entries WHERE series_id = ? AND file = ?
			 AND shadowed = 0 AND matter = '' ORDER BY position LIMIT 1`
		)
		.get(groupId, 'Grouped Vol B.epub') as { id: number };
	const write = new Database(dbPath);
	write
		.prepare(`UPDATE entries SET read_at = NULL, last_opened_at = ? WHERE id = ?`)
		.run(Date.now(), row.id);
	// The import band hides CONTINUE while it is up (a scan just finished);
	// this case is the row, so put the band away first.
	write.prepare(`UPDATE scan_jobs SET dismissed_at = ? WHERE dismissed_at IS NULL`).run(Date.now());
	write.close();
	await page.goto(`${base}/`);
	const line = page.locator('.cont .row', { hasText: 'Grouped Volumes' });
	await expect(line).toBeVisible({ timeout: 15_000 });
	await expect(line.locator('.meta')).toHaveText(/^NOVEL · VOL\. 2 · CH\. 1 OF 2$/);
	// A single cover: the row is not a stack.
	await expect(line.locator('.cover .cover')).toHaveCount(1);
});

test('an opened front-matter entry says only the volume', async ({ page }) => {
	// The importer writes the EPUB's cover page as `matter = 'front'`
	// (src/lib/epub/epub.ts:358), and the series screen lists it: opening it is
	// being before the first chapter, so there is no chapter to name.
	const front = db()
		.prepare(
			`SELECT id FROM entries WHERE series_id = ? AND file = ? AND matter = 'front'
			 ORDER BY position, id LIMIT 1`
		)
		.get(groupId, 'Grouped Vol B.epub') as { id: number } | undefined;
	expect(front, 'the import wrote a front-matter cover').toBeTruthy();
	const write = new Database(dbPath);
	write
		.prepare(`UPDATE entries SET read_at = NULL, last_opened_at = ? WHERE id = ?`)
		.run(4_000_000_000_000, front!.id);
	write.close();
	await page.goto(`${base}/`);
	const line = page.locator('.cont .row', { hasText: 'Grouped Volumes' });
	await expect(line).toBeVisible({ timeout: 15_000 });
	await expect(line.locator('.meta')).toHaveText('NOVEL · VOL. 2');
	// The TV's focus line on the tile names the volume, and no `CH. 0`.
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Grouped Volumes$/ }) });
	await expect(tile.locator('.open')).toHaveAttribute(
		'data-focus-meta',
		'NOVEL · 3 VOLUMES · VOL. 2'
	);
});

test('offline, the grouped row says NOT CACHED rather than the volume', async ({
	page,
	context
}) => {
	// The row this case needs, made by this case: a chapter of V2 opened.
	const first = db()
		.prepare(
			`SELECT id FROM entries WHERE series_id = ? AND file = ? AND shadowed = 0 AND matter = ''
			 ORDER BY position, id LIMIT 1`
		)
		.get(groupId, 'Grouped Vol B.epub') as { id: number };
	const write = new Database(dbPath);
	write
		.prepare(`UPDATE entries SET read_at = NULL, last_opened_at = ? WHERE id = ?`)
		.run(Date.now(), first.id);
	write.prepare(`UPDATE scan_jobs SET dismissed_at = ? WHERE dismissed_at IS NULL`).run(Date.now());
	write.close();
	await page.goto(`${base}/`);
	const line = page.locator('.cont .row', { hasText: 'Grouped Volumes' });
	await expect(line.locator('.meta')).toHaveText(/^NOVEL · VOL\. 2/);
	// The offline state the device specs use: the browser itself goes offline,
	// and the page reacts to its own `offline` event.
	await context.setOffline(true);
	await expect(line.locator('.meta')).toHaveText('NOVEL · NOT CACHED');
	await expect(line).toHaveClass(/unavailable/);
	await context.setOffline(false);
});

test('a face whose first volume 404s borrows the second, from real EPUBs', async ({
	page,
	context
}) => {
	const asked: number[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (path.startsWith('/series/volume-cover/')) asked.push(Number(path.split('/').pop()));
	});
	const v1 = entryOf('Borrowed Vol A.epub', borrowedGroup);
	const v2 = entryOf('Borrowed Vol B.epub', borrowedGroup);
	const mine = () =>
		[...new Set(asked.filter((id) => id === v1 || id === v2))].sort((a, b) => a - b);
	// V1's EPUB exists and has no image: the route really answers 404 for it.
	expect((await context.request.get(`${base}/series/volume-cover/${v1}`)).status()).toBe(404);
	expect((await context.request.get(`${base}/series/volume-cover/${v2}`)).status()).toBe(200);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Borrowed Volumes$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	const face = tile.locator('.stk > .face .borrowed');
	await expect
		.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v2}$`));
	// Both volumes were really asked: V1 answered 404, V2 answered the cover.
	await expect.poll(mine).toEqual([v1, v2].sort((a, b) => a - b));
	// The face's element is reused when the walk moves on, so V1's answer can
	// land on it after it already asks V2 (seen under load: V1's error queued
	// behind the read-back that moved the face). That late error is V1's, not
	// V2's: the face keeps V2's cover.
	await face.evaluate((i: HTMLImageElement) => i.dispatchEvent(new Event('error')));
	await expect(face).toHaveCount(1);
	await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v2}$`));
	expect(
		await face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth))
	).toBeGreaterThan(0);
	await expect(tile.locator('.stripe-title')).toHaveCount(0);
	// The walk is rebuilt on a second paint, and finds the same cover again.
	await page.reload();
	await expect
		.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v2}$`));
});

test('reveal on: a hidden borrowing face still finds its cover', async ({ page, context }) => {
	const write = new Database(dbPath);
	write.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE id = ?`).run(borrowedGroup);
	write.close();
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Borrowed Volumes$/ }) });
	await context.clearCookies({ name: 'tsundoku_reveal' });
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	await expect(tile).toHaveCount(0);
	await revealOn(context, base);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	await expect(tile).toBeVisible({ timeout: 15_000 });
	await expect(tile.locator('.badge.reveal')).toHaveText('HIDDEN');
	const face = tile.locator('.stk > .face .borrowed');
	await expect
		.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	await context.clearCookies({ name: 'tsundoku_reveal' });
	const back = new Database(dbPath);
	back.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(borrowedGroup);
	back.close();
});

test('a face looks past three empty volumes and finds the fourth', async ({ page, context }) => {
	const asked: number[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (path.startsWith('/series/volume-cover/')) asked.push(Number(path.split('/').pop()));
	});
	const v4 = entryOf('Fourth Vol D.epub', fourthGroup);
	const fourth = volumes(fourthGroup).map((v) => entryOf(v.file, fourthGroup));
	const mine = () => [...new Set(asked.filter((id) => fourth.includes(id)))].sort((a, b) => a - b);
	expect((await context.request.get(`${base}/series/volume-cover/${v4}`)).status()).toBe(200);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Fourth Volume$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	const face = tile.locator('.stk > .face .borrowed');
	await expect
		.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
		.toBeGreaterThan(0);
	await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v4}$`));
	// It walked through all four: V1 to V3 answered 404 and V4 was really asked,
	// not predicted. It stops at the last spot, so nothing stands behind it.
	await expect(tile.locator('.stk > .s1')).toHaveCount(0);
	await expect.poll(mine).toEqual([...fourth].sort((a, b) => a - b));
});

test('a later volume that answers first waits for the volume before it', async ({ context }) => {
	// A page of its own: the fixture's `goto` waits for network idle, and a
	// held cover request is exactly what this case needs in flight.
	const page = await context.newPage();
	try {
		const asked: number[] = [];
		page.on('request', (r) => {
			const path = new URL(r.url()).pathname;
			if (path.startsWith('/series/volume-cover/')) asked.push(Number(path.split('/').pop()));
		});
		const v1 = entryOf('Held Vol A.epub', heldGroup);
		const v2 = entryOf('Held Vol B.epub', heldGroup);
		const v3 = entryOf('Held Vol C.epub', heldGroup);
		// V1's EPUB exists and has no image; V2 and V3 really answer with art.
		expect((await context.request.get(`${base}/series/volume-cover/${v1}`)).status()).toBe(404);
		expect((await context.request.get(`${base}/series/volume-cover/${v2}`)).status()).toBe(200);
		expect((await context.request.get(`${base}/series/volume-cover/${v3}`)).status()).toBe(200);
		// V2's answer is held while V3's arrives: the browser really sees them
		// out of order, which is what a large V2 does on the owner's box.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(new RegExp(`/series/volume-cover/${v2}$`), async (route) => {
			await held;
			await route.continue();
		});
		const third = page.waitForResponse(
			(r) => r.url().endsWith(`/series/volume-cover/${v3}`) && r.status() === 200
		);
		await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
		await hydrated(page);
		const tile = page
			.locator('.grid .tile')
			.filter({ has: page.locator('.title', { hasText: /^Held Volumes$/ }) });
		await expect(tile).toBeVisible({ timeout: 15_000 });
		await third;
		// V3's art has loaded somewhere (its slot), and the browser has painted it.
		await page.waitForFunction(
			(id) =>
				[...document.querySelectorAll('img')].some(
					(i) => i.src.endsWith(`/series/volume-cover/${id}`) && i.naturalWidth > 0
				),
			v3
		);
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		const face = tile.locator('.stk > .face .borrowed');
		// V2 has not answered yet, so V3 may not be promoted over it: the face
		// keeps the stripes until the spot before V3 has answered with nothing.
		await expect(face, 'V3 answered before V2: the face keeps the stripes').toHaveCount(0);
		// Release V2: the first volume with a cover takes the face.
		release();
		await expect
			.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
			.toBeGreaterThan(0);
		await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v2}$`));
		// Each spot was asked once, and only the three the group holds: the raw
		// list, not a Set, so a second ask cannot hide.
		const ours = () => asked.filter((id) => [v1, v2, v3].includes(id));
		await expect.poll(() => ours().length).toBe(3);
		// A second ask could still land after the third: once the face has
		// settled, let the network go quiet and read the raw list again.
		await page.waitForLoadState('networkidle');
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		expect(ours(), 'none asked after the face settled').toHaveLength(3);
		expect([...ours()].sort((a, b) => a - b)).toEqual([v1, v2, v3].sort((a, b) => a - b));
	} finally {
		await page.close();
	}
});

test('a volume held and then answering with nothing lets the next be the face', async ({
	context
}) => {
	const page = await context.newPage();
	try {
		const v1 = entryOf('Held Vol A.epub', heldGroup);
		const v2 = entryOf('Held Vol B.epub', heldGroup);
		const v3 = entryOf('Held Vol C.epub', heldGroup);
		expect((await context.request.get(`${base}/series/volume-cover/${v1}`)).status()).toBe(404);
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(new RegExp(`/series/volume-cover/${v2}$`), async (route) => {
			await held;
			// V2 answers with nothing, as a volume with no image does.
			await route.fulfill({ status: 404, body: '' });
		});
		const third = page.waitForResponse(
			(r) => r.url().endsWith(`/series/volume-cover/${v3}`) && r.status() === 200
		);
		await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
		await hydrated(page);
		const tile = page
			.locator('.grid .tile')
			.filter({ has: page.locator('.title', { hasText: /^Held Volumes$/ }) });
		await expect(tile).toBeVisible({ timeout: 15_000 });
		await third;
		const face = tile.locator('.stk > .face .borrowed');
		await page.waitForFunction(
			(id) =>
				[...document.querySelectorAll('img')].some(
					(i) => i.src.endsWith(`/series/volume-cover/${id}`) && i.naturalWidth > 0
				),
			v3
		);
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		await expect(face, 'V3 answered before V2: the face keeps the stripes').toHaveCount(0);
		// V2 answers 404: the spots before V3 have now all answered with nothing,
		// so V3 is the first that has a cover.
		release();
		await expect(face).toHaveAttribute('src', new RegExp(`/series/volume-cover/${v3}$`));
		await expect
			.poll(() => face.evaluate((i: HTMLImageElement) => (i.hidden ? 0 : i.naturalWidth)))
			.toBeGreaterThan(0);
	} finally {
		await page.close();
	}
});

test('a coverless group of six asks its four spots once and settles', async ({ page }) => {
	const asked: number[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (path.startsWith('/series/volume-cover/')) asked.push(Number(path.split('/').pop()));
	});
	const six = volumes(wideGroup).map((v) => entryOf(v.file, wideGroup));
	const mine = () => asked.filter((id) => six.includes(id));
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Wide Bare Volumes$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	// The card carries four spots, so a group of six is asked for four: the
	// walk's last place is the fourth, not the group's count.
	// Both words are in the badge; this cell is narrow, so the short one is
	// drawn, and the long one stays the tile's accessible name.
	await expect(tile.locator('.bdg.wb .long')).toHaveText('VOLUMES · 6');
	await expect(tile.locator('.bdg.wb .short')).toHaveText('VOL · 6');
	await expect(tile.locator('.bdg.wb .short')).toBeVisible();
	await expect(tile.locator('.open')).toHaveAccessibleName(/VOLUMES · 6\b/);
	await expect(tile.locator('.stk > .face .borrowed')).toHaveCount(0);
	await expect
		.poll(() => [...new Set(mine())].sort((a, b) => a - b))
		.toEqual(six.slice(0, 4).sort((a, b) => a - b));
	expect(mine()).toHaveLength(4);
	const settled = mine().length;
	await page.waitForTimeout(400);
	expect(mine(), 'nothing is asked after the walk settles').toHaveLength(settled);
	// A failed spot is not drawn again, so nothing is left trying.
	await expect(tile.locator('.slot')).toHaveCount(0);
});

test('a group with no cover anywhere asks each volume once and settles', async ({ page }) => {
	const asked: number[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (path.startsWith('/series/volume-cover/')) asked.push(Number(path.split('/').pop()));
	});
	const v1 = entryOf('Bare Vol A.epub', bareGroup);
	const v2 = entryOf('Bare Vol B.epub', bareGroup);
	const mine = () => asked.filter((id) => id === v1 || id === v2);
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page
		.locator('.grid .tile')
		.filter({ has: page.locator('.title', { hasText: /^Bare Volumes$/ }) });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	// Both answered with nothing: no image is left trying, and the face keeps
	// the stripes (the "none" state).
	await expect(tile.locator('.stk > .face .borrowed')).toHaveCount(0);
	await expect(tile.locator('.slot')).toHaveCount(0);
	// Two spots, two asks: no request loop, and no more than the spots hold.
	expect([...new Set(mine())].sort((a, b) => a - b)).toEqual([v1, v2].sort((a, b) => a - b));
	expect(mine()).toHaveLength(2);
	const settled = mine().length;
	await page.waitForTimeout(400);
	expect(mine(), 'the walk settles at the last spot').toHaveLength(settled);
});

test('a Work whose face part is grouped keeps the summed focus line', async ({ page }) => {
	// The part the Work wears is the grouped novel; the Work is not a group.
	const other = (
		db()
			.prepare(`SELECT id FROM series WHERE title = ? AND id <> ?`)
			.get('Mushoku Tensei', groupId) as {
			id: number;
		}
	).id;
	const last = db()
		.prepare(
			`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 AND matter = ''
			 ORDER BY position DESC, id DESC LIMIT 1`
		)
		.get(groupId) as { id: number };
	const write = new Database(dbPath);
	write
		.prepare(`UPDATE entries SET last_opened_at = ? WHERE id = ?`)
		.run(4_100_000_000_000, last.id);
	write.close();
	const made = execFileSync(
		process.execPath,
		[
			'--experimental-strip-types',
			'--input-type=module',
			'-e',
			`const { createWork } = await import('./src/lib/server/works.ts');
			 const r = createWork({ seriesIds: [${groupId}, ${other}], name: 'Grouped Work', order: 'hand' });
			 console.log(JSON.stringify(r.work));`
		],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				LIBRARY_ROOT: root,
				TSUNDOKU_HOME: home,
				NODE_NO_WARNINGS: '1'
			},
			stdio: 'pipe'
		}
	);
	expect(made.toString()).toContain('Grouped Work');
	await page.goto(`${base}/?shelf=all&kind=novel&sort=title`);
	const tile = page.locator('.grid .tile.work', { hasText: 'Grouped Work' });
	await expect(tile).toBeVisible({ timeout: 15_000 });
	const sums = db()
		.prepare(
			`SELECT SUM(e.shadowed = 0 AND e.matter = '') AS entry,
				SUM(e.shadowed = 0 AND e.matter = '' AND e.read_at IS NOT NULL) AS read
			 FROM entries e WHERE e.series_id IN (?, ?)`
		)
		.get(groupId, other) as { entry: number; read: number };
	const meta = await tile.locator('.open').getAttribute('data-focus-meta');
	// The base's summed line over every part, not the face's `VOLUMES · 3`.
	expect(meta).toMatch(
		new RegExp(`^NOVEL · ${sums.entry} VOL · ${sums.read} READ( · \\+\\d+ NEW)?$`)
	);
	expect(meta).not.toContain('VOLUMES ·');
});
