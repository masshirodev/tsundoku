import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { createServer as tcp, type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { E2E_TOKEN } from '../playwright.config';
import { zip } from '../src/lib/server/zip-write';
import { expect, test } from './fixtures';
import { revealOn } from './helpers/reveal';

/**
 * The cover picker end to end (doc/COVERS.md, "The four ways"): a cover set each
 * way on a manga, a novel of volumes and an anime; the cut by pointer, touch and
 * keys, held against the pixels served; a book's and a volume's own; UNDO from the
 * band and from the reader's menu; what is refused, in words; and a hidden series.
 * It writes, so it runs once (a `-flow`, tablet-portrait), on a seeded database, a
 * preview and a picture site of its own, on ports the OS gives; each case has a
 * series of its own. What every path does to a choice is
 * tests/series-cover-db.spec.ts'.
 *
 * The server asks `pics.example`, which a module loaded before it sends to the
 * stand-in: its own guard still runs, on a public address.
 */
const work = mkdtempSync(
	join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-cover-')
);
const dbPath = join(work, 'cover.sqlite');
const library = join(work, 'library');
const PICTURES = join(work, 'home', 'cover-pictures');
const RED = [224, 32, 32];
const GREEN = [32, 192, 64];
const BLUE = [32, 64, 224];
let preview: ChildProcess | null = null;
let site: Server;
let BASE = '';
const asked: string[] = [];

const freePort = () =>
	new Promise<number>((ok) => {
		const s = tcp();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => ok(port));
		});
	});

/** A picture in even bands of colour, along its longer side. */
function bands(w: number, h: number, colours: number[][]) {
	const raw = Buffer.alloc(w * h * 3);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const at = w >= h ? x / w : y / h;
			raw.set(colours[Math.floor(at * colours.length)], (y * w + x) * 3);
		}
	return sharp(raw, { raw: { width: w, height: h, channels: 3 } });
}
const png = (w: number, h: number, colours: number[][]) => bands(w, h, colours).png().toBuffer();
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 45);
const nameOf = (c: number[]) =>
	near(c, RED) ? 'red' : near(c, GREEN) ? 'green' : near(c, BLUE) ? 'blue' : `rgb(${c.join()})`;

function db<T>(use: (d: Database.Database) => T): T {
	const d = new Database(dbPath);
	d.pragma('busy_timeout = 5000');
	try {
		return use(d);
	} finally {
		d.close();
	}
}
type Row = Record<string, string | number | null>;
const row = (id: number) =>
	db((d) => d.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as Row);
const entriesOf = (id: number) =>
	db(
		(d) =>
			d.prepare(`SELECT * FROM entries WHERE series_id = ? ORDER BY position, id`).all(id) as Row[]
	);

let made = 0;
function series(title: string, kind: string, files: Row[], over: Row = {}): number {
	const dir = join(library, `made-${made}`);
	return db((d) => {
		const root =
			(d.prepare(`SELECT id FROM roots WHERE path = ?`).get(library) as { id: number } | undefined)
				?.id ??
			Number(
				d.prepare(`INSERT INTO roots (name, path) VALUES ('Made', ?)`).run(library).lastInsertRowid
			);
		const all: Row = {
			root_id: root,
			title,
			kind,
			hue: 40,
			added_at: Date.now(),
			path: dir,
			...over
		};
		const put = (table: string, r: Row) =>
			Number(
				d
					.prepare(
						`INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map((n) => `@${n}`)})`
					)
					.run(r).lastInsertRowid
			);
		const id = put('series', all);
		files.forEach((f, i) =>
			put('entries', { series_id: id, position: i + 1, added_at: 0, available: 1, ...f })
		);
		return id;
	});
}
const folder = () => {
	const dir = join(library, `made-${++made}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};
/** Two chapters of three pages: blue, then red over green, then green. */
async function manga(title: string, kind = 'manga', over: Row = {}) {
	const dir = folder();
	const pages = [
		await png(200, 290, [BLUE]),
		await png(200, 1160, [RED, GREEN]),
		await png(200, 290, [GREEN])
	];
	for (const n of [1, 2])
		writeFileSync(
			join(dir, `${n}.cbz`),
			zip(pages.map((data, i) => ({ name: `00${i + 1}.png`, data })))
		);
	return series(
		title,
		kind,
		[1, 2].map((n) => ({
			label: kind === 'manga' ? `Ch. ${n}` : `Book ${n}`,
			title: kind === 'manga' ? '' : `The book ${n}`,
			file: `${n}.cbz`,
			page_count: 3,
			bytes: 1000 + n
		})),
		over
	);
}
/** A novel of three volumes, each EPUB with a cover of one colour. */
async function novel(title: string) {
	const dir = folder();
	const files: Row[] = [];
	for (const [i, c] of [RED, GREEN, BLUE].entries()) {
		const x = `application/xhtml+xml`;
		writeFileSync(
			join(dir, `v${i + 1}.epub`),
			zip([
				{ name: 'mimetype', data: 'application/epub+zip' },
				{
					name: 'META-INF/container.xml',
					data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
				},
				{
					name: 'c.opf',
					data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}${i}</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="${x}"/><item id="b" href="b.xhtml" media-type="${x}"/><item id="p" href="p.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`
				},
				...['a', 'b'].map((n) => ({
					name: `${n}.xhtml`,
					data: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${n}</title></head><body><p>${n}</p></body></html>`
				})),
				{ name: 'p.png', data: await png(200, 290, [c]) }
			])
		);
		for (const n of ['a', 'b'])
			files.push({
				label: `Ch. ${files.length + 1}`,
				file: `v${i + 1}.epub`,
				volume: `${title}, part ${i + 1}`,
				locator: `${n}.xhtml`,
				source_url: `epub:${title}${i}!${n}.xhtml`
			});
	}
	return series(title, 'novel', files);
}
function anime(title: string) {
	const dir = folder();
	for (const n of [1, 2])
		execFileSync('ffmpeg', [
			...['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=5:duration=4'],
			...['-pix_fmt', 'yuv420p', join(dir, `${n}.mkv`)]
		]);
	return series(
		title,
		'anime',
		[1, 2].map((n) => ({ label: `Ep. ${n}`, file: `${n}.mkv`, episode_number: n, duration_s: 4 })),
		{ cover_url: 'https://pics.example/auto.png' }
	);
}

test.beforeAll(async () => {
	test.setTimeout(180_000);
	const wide = await png(1600, 900, [RED, GREEN, BLUE]);
	const auto = await png(400, 580, [GREEN]);
	site = createServer((req, res) => {
		asked.push(req.url!);
		const send = (type: string, body: Buffer | string) =>
			res.writeHead(200, { 'content-type': type }).end(body);
		if (req.url === '/wide.png') return send('image/png', wide);
		if (req.url === '/auto.png') return send('image/png', auto);
		if (req.url === '/page') return send('text/html', '<!doctype html><title>a page</title>');
		if (req.url === '/fake.png')
			return send('image/png', '<svg xmlns="http://www.w3.org/2000/svg"/>');
		res.writeHead(403).end('no');
	});
	await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
	const sitePort = (site.address() as AddressInfo).port;
	// A worker can run this file twice, and the folder goes after each run.
	mkdirSync(library, { recursive: true });
	const preload = join(work, 'pics.mjs');
	writeFileSync(
		preload,
		`import { createRequire, syncBuiltinESMExports } from 'node:module';
		const dns = createRequire(import.meta.url)('node:dns/promises');
		const { lookup } = dns;
		dns.lookup = async (host, o) => host === 'pics.example' ? [{ address: '93.184.215.14', family: 4 }] : lookup(host, o);
		syncBuiltinESMExports();
		const real = globalThis.fetch;
		globalThis.fetch = (url, init) => {
			const u = new URL(typeof url === 'object' && 'url' in url ? url.url : url);
			if (u.hostname !== 'pics.example') return real(url, init);
			const { dispatcher: _, ...rest } = init ?? {};
			return real('http://127.0.0.1:${sitePort}' + u.pathname, rest);
		};`
	);
	const env = { ...process.env, DATABASE_PATH: dbPath, LIBRARY_ROOT: library };
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const port = await freePort();
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...env,
			NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			COVER_PICTURES_DIR: PICTURES,
			BACKUP_DIR: join(work, 'backups'),
			TSUNDOKU_ANILIST: 'off'
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(BASE, { redirect: 'manual' })).status) return;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	throw new Error('the cover preview never answered');
});
test.afterAll(async () => {
	preview?.kill();
	site.closeAllConnections();
	await new Promise((ok) => site.close(ok));
	rmSync(work, { recursive: true, force: true });
});

// ---- the screens ---------------------------------------------------------------------------

const picker = (page: Page) => page.locator('[data-cover-picker]');
const group = (page: Page) => page.locator('#edit-cover');
const lines = (page: Page) => page.locator('[data-cover-lines]');
const save = (page: Page) => page.getByRole('button', { name: /^SAVE( \d)?$/ });
const use = (page: Page) => picker(page).getByRole('button', { name: 'USE THIS COVER' });
const frame = (page: Page) => picker(page).getByRole('slider');
const place = async (page: Page) => Number(await frame(page).getAttribute('aria-valuenow'));
const band = (page: Page, text: string) => page.locator('.band', { hasText: text });
const onSeries = (page: Page, id: number) =>
	expect(page).toHaveURL(new RegExp(`/series/${id}(\\?.*)?$`));

async function open(page: Page, id: number) {
	await page.goto(`${BASE}/series/${id}/edit`);
	await expect(page.locator('[data-cover-change]')).toBeEnabled();
}
async function change(page: Page, way?: string) {
	await page.locator('[data-cover-change]').click();
	await expect(picker(page)).toBeVisible();
	if (way) await picker(page).locator(`[data-way="${way}"]`).click();
}
async function choose(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
	const chooser = page.waitForEvent('filechooser');
	await picker(page)
		.getByRole('button', { name: /CHOOSE A FILE|ANOTHER/ })
		.click();
	await (await chooser).setFiles(file);
}
const file = (buffer: Buffer, name = 'scan 1.png') => ({ name, mimeType: 'image/png', buffer });
async function saved(page: Page, id: number, text = 'EDITED · COVER') {
	await use(page).click();
	await expect(picker(page)).toHaveCount(0);
	await expect(lines(page)).toContainText('PICKED HERE · NOT SAVED YET');
	await save(page).click();
	await onSeries(page, id);
	await expect(band(page, text)).toBeVisible();
}
async function undo(page: Page) {
	await band(page, 'EDITED · ').getByRole('button', { name: 'UNDO' }).click();
	await expect(band(page, 'PUT BACK · ')).toBeVisible();
}
/** A served thumbnail's colour, at a share of its width and height. */
async function served(page: Page, path: string, x = 0.5, y = 0.5) {
	const r = await page.request.get(`${BASE}${path}`);
	expect(r.status(), path).toBe(200);
	const { data, info } = await sharp(await r.body())
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const at =
		(Math.floor(y * (info.height - 1)) * info.width + Math.floor(x * (info.width - 1))) * 3;
	return nameOf([...data.subarray(at, at + 3)]);
}
const tile = (page: Page, id: number, x?: number, y?: number) =>
	served(page, `/api/series/${id}/cover`, x, y);
const drawn = (page: Page) => page.locator('.ident, .panel').locator('.cover').first();

// ---- the four ways ---------------------------------------------------------------------------

test('a manga: a picture, an address, one it has and a page, each saved, shown and undone', async ({
	page
}) => {
	test.setTimeout(90_000);
	const id = await manga('Four Ways', 'manga', { cover_url: 'https://pics.example/auto.png' });
	const before = row(id);
	await open(page, id);
	await expect(lines(page)).toContainText('NOTHING PICKED HERE');

	// A picture of yours.
	await change(page);
	await expect(use(page)).toBeDisabled();
	await choose(page, file(await png(1600, 1600, [RED])));
	await expect(picker(page)).toContainText('scan 1.png');
	await expect(picker(page)).toContainText(/PNG · 1600 × 1600 · [\d.]+ KB · FROM THIS DEVICE/);
	await use(page).click();
	await expect(lines(page)).toContainText('NOW A PICTURE OF YOURS');
	await expect(lines(page)).toContainText('AUTOMATIC WOULD GIVE THE SOURCE’S COVER');
	await expect(band(page, '1 CHANGE NOT SAVED')).toContainText('COVER');
	await save(page).click();
	await onSeries(page, id);
	await expect(band(page, 'EDITED · COVER')).toContainText('WAS AUTOMATIC COVER');
	expect(row(id)).toMatchObject({ cover_from: 'mine', cover_cut: null });
	expect(await tile(page, id)).toBe('red');
	await undo(page);
	await expect(band(page, 'PUT BACK · THE COVER')).toContainText('NOTHING ELSE CHANGED');
	expect(row(id)).toMatchObject({ cover_picture: before.cover_picture, cover_set_at: null });
	// And what automatic gives is its site's, asked for behind the answer.
	await expect.poll(() => tile(page, id)).toBe('green');

	// An address.
	await open(page, id);
	await change(page, 'address');
	await picker(page).getByLabel('ADDRESS').fill('https://pics.example/wide.png?key=SECRET');
	await picker(page).getByRole('button', { name: 'FETCH' }).click();
	await expect(picker(page)).toContainText('FETCHED FROM PICS.EXAMPLE · PNG · 1600 × 900');
	await saved(page, id);
	expect(row(id).cover_from).toBe('web:pics.example');
	// Wide, so cut from its middle.
	expect(await tile(page, id)).toBe('green');
	await undo(page);
	expect(row(id).cover_picture).toBe('');

	// One it has: its source's, and its first page.
	await open(page, id);
	await change(page, 'has');
	const cells = picker(page).locator('[data-option]');
	await expect(cells).toHaveCount(2);
	await expect(cells.first()).toContainText('NOW · THE SOURCE’S');
	await cells.nth(1).click();
	await expect(cells.nth(1)).toHaveAttribute('aria-pressed', 'true');
	await saved(page, id);
	expect(row(id).cover_from).toBe('first:CH. 1');
	expect(await tile(page, id)).toBe('blue');
	await undo(page);

	// A page of its second chapter.
	await open(page, id);
	await change(page, 'page');
	const second = entriesOf(id)[1].id as number;
	await picker(page).getByLabel('CHAPTER').selectOption(String(second));
	await expect(picker(page)).toContainText('CH. 2 · 3 PAGES');
	await picker(page).locator('[data-page-cell="3"]').click();
	await saved(page, id);
	expect(row(id)).toMatchObject({ cover_entry: second, cover_page: 2, cover_picture: '' });
	expect(await tile(page, id)).toBe('green');
	await open(page, id);
	await expect(lines(page)).toContainText('NOW CH. 2 · P. 3');
	await expect(group(page)).toContainText('SET HERE');

	// BACK TO AUTOMATIC, and its UNDO.
	await group(page).getByRole('button', { name: 'BACK TO AUTOMATIC' }).click();
	await expect(lines(page)).toContainText('AUTOMATIC · THE SOURCE’S COVER');
	await save(page).click();
	await onSeries(page, id);
	await expect(band(page, 'EDITED · COVER')).toContainText('WAS CH. 2 · P. 3');
	expect(row(id).cover_page).toBeNull();
	await undo(page);
	expect(row(id)).toMatchObject({ cover_entry: second, cover_page: 2 });
	expect(asked.some((u) => u.includes('SECRET'))).toBe(false);
});

test('a novel: its tile by a picture, an address and a volume’s EPUB; a volume’s own; its pages are text', async ({
	page
}) => {
	test.setTimeout(90_000);
	const id = await novel('Paper Lanterns');
	const [v1, , v2] = entriesOf(id).map((e) => e.id as number);
	await open(page, id);
	const which = page.locator('[data-cover-which]');
	await expect(which.getByRole('button', { name: /THE NOVEL’S TILE/ })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await change(page);
	await expect(picker(page)).toContainText('CHANGING THE NOVEL’S TILE · NOT A VOLUME’S');
	const pages = picker(page).locator('[data-way="page"]');
	await expect(pages).toBeDisabled();
	await expect(pages).toContainText('A NOVEL’S ARE TEXT');
	await picker(page).locator('[data-way="has"]').click();
	const cells = picker(page).locator('[data-option]');
	await expect(cells).toHaveCount(3);
	await expect(cells.nth(1)).toContainText('VOL. 2’S EPUB');
	await cells.nth(1).click();
	await saved(page, id);
	expect(row(id).cover_from).toBe('epub:VOL. 2');
	expect(await tile(page, id)).toBe('green');
	// Its volumes are as they were.
	expect(await served(page, `/series/volume-cover/${v1}`)).toBe('red');
	await undo(page);
	expect(await tile(page, id)).toBe('red');

	for (const way of ['picture', 'address']) {
		await open(page, id);
		await change(page, way);
		if (way === 'picture') await choose(page, file(await png(500, 500, [BLUE])));
		else {
			await picker(page).getByLabel('ADDRESS').fill('https://pics.example/wide.png');
			await page.keyboard.press('Enter');
		}
		await expect(frame(page)).toBeVisible();
		await saved(page, id);
		expect(await tile(page, id)).toBe(way === 'picture' ? 'blue' : 'green');
		await undo(page);
	}

	// One volume's own, and the series' in the same SAVE.
	await open(page, id);
	await which.getByRole('button', { name: /ONE VOLUME/ }).click();
	await page.getByLabel('VOLUME', { exact: true }).selectOption(String(v2));
	await change(page);
	await expect(picker(page)).toContainText('CHANGING VOL. 2’S OWN COVER');
	await choose(page, file(await png(500, 500, [RED])));
	await use(page).click();
	await which.getByRole('button', { name: /THE NOVEL’S TILE/ }).click();
	await expect(lines(page)).toContainText('NOTHING PICKED HERE');
	await change(page);
	await choose(page, file(await png(500, 500, [BLUE])));
	await use(page).click();
	await expect(band(page, '1 CHANGE NOT SAVED')).toBeVisible();
	await save(page).click();
	await onSeries(page, id);
	await expect(band(page, 'VOL. 2’S COVER')).toContainText('COVER');
	const art = page.locator('li.volume img').nth(1);
	await expect(art).toHaveAttribute('src', /\?v=[0-9a-f]+/);
	expect(await served(page, `/series/volume-cover/${v2}`)).toBe('red');
	expect(await tile(page, id)).toBe('blue');
	await undo(page);
	expect(await served(page, `/series/volume-cover/${v2}`)).toBe('green');
	expect(await tile(page, id)).toBe('red');
});

test('an anime: a picture, an address, its source’s and a frame of an episode at its full size', async ({
	page
}) => {
	test.setTimeout(120_000);
	const id = anime('Paper Trains');
	await open(page, id);
	await change(page, 'frame');
	await expect(picker(page)).toContainText('2 EPISODES');
	const episodes = picker(page).locator('[data-episode]');
	await expect(episodes).toHaveCount(2);
	await episodes.nth(1).click();
	await expect(frame(page)).toBeVisible({ timeout: 30_000 });
	await saved(page, id);
	const kept = row(id);
	expect(kept.cover_from).toBe('frame:EP. 2');
	// The episode's own size, not the list's 320 × 180.
	const { width } = await sharp(join(PICTURES, String(kept.cover_picture))).metadata();
	expect(width).toBe(1280);
	await undo(page);
	for (const way of ['picture', 'address', 'has']) {
		await open(page, id);
		await change(page, way);
		if (way === 'picture') await choose(page, file(await png(500, 700, [RED])));
		else if (way === 'address') {
			await picker(page).getByLabel('ADDRESS').fill('https://pics.example/wide.png');
			await picker(page).getByRole('button', { name: 'FETCH' }).click();
		} else await picker(page).locator('[data-option="source"]').click();
		await expect(frame(page)).toBeVisible();
		await saved(page, id);
		expect(await tile(page, id)).toBe(way === 'picture' ? 'red' : 'green');
		await undo(page);
		expect(row(id).cover_picture).toBe('');
	}
});

test('a single doujin is one tile; a book of a series has its own', async ({ page }) => {
	const id = await manga('Two Books', 'doujin');
	const [first, second] = entriesOf(id).map((e) => e.id as number);
	await open(page, id);
	await page
		.locator('[data-cover-which]')
		.getByRole('button', { name: /ONE BOOK/ })
		.click();
	await page.getByLabel('BOOK', { exact: true }).selectOption(String(second));
	await change(page, 'page');
	// Its own pages alone.
	await expect(picker(page).getByLabel('CHAPTER')).toHaveCount(0);
	await picker(page).locator('[data-page-cell="3"]').click();
	await saved(page, id, 'BOOK 2’S COVER');
	expect(entriesOf(id).map((e) => e.cover_page)).toEqual([null, 2]);
	expect(await served(page, `/api/entries/${second}/cover`)).toBe('green');
	expect(await served(page, `/api/entries/${first}/cover`)).toBe('blue');
	expect(await tile(page, id)).toBe('blue');
	await undo(page);
	expect(entriesOf(id).map((e) => e.cover_page)).toEqual([null, null]);
});

// ---- the cut -----------------------------------------------------------------------------------

test('the cut moves by pointer, by the cells and by keys, and the tile served is the one drawn', async ({
	page
}) => {
	const id = await manga('Cut To Fit');
	await open(page, id);
	await change(page);
	await choose(page, file(await png(1500, 500, [RED, GREEN, BLUE])));
	await expect(frame(page)).toBeVisible();
	expect(await place(page)).toBe(50);
	const box = (await frame(page).boundingBox())!;
	const y = box.y + box.height / 2;
	await page.mouse.move(box.x + box.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 + 400, y, { steps: 5 });
	await page.mouse.up();
	expect(await place(page)).toBe(100);
	await expect(picker(page).getByRole('button', { name: '→ RIGHT' })).toBeDisabled();
	await picker(page).getByRole('button', { name: '← LEFT' }).click();
	expect(await place(page)).toBe(95);
	await picker(page).getByRole('button', { name: 'RESET THE CUT' }).click();
	expect(await place(page)).toBe(50);
	await frame(page).focus();
	for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
	expect(await place(page)).toBe(0);
	// The arrows of the other way leave it, as on any slider.
	await page.keyboard.press('ArrowDown');
	await expect(frame(page)).not.toBeFocused();
	expect(await place(page)).toBe(0);
	await frame(page).focus();
	for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
	// What the page draws, and what the server then makes: the same pixels.
	const drawing = await sharp(
		await picker(page).locator('[data-cover-tile]').screenshot({ animations: 'disabled' })
	)
		.resize(40, 58, { fit: 'fill' })
		.removeAlpha()
		.raw()
		.toBuffer();
	await saved(page, id);
	expect(row(id).cover_cut).toBe(0.2);
	const made = await sharp(await (await page.request.get(`${BASE}/api/series/${id}/cover`)).body())
		.resize(40, 58, { fit: 'fill' })
		.removeAlpha()
		.raw()
		.toBuffer();
	const off = made.reduce((n, v, i) => n + Math.abs(v - drawing[i]), 0) / made.length;
	expect(off).toBeLessThan(8);
	await expect(drawn(page)).toBeVisible();

	// Opened again, the same picture's cut can be moved alone.
	await open(page, id);
	await change(page);
	expect(await place(page)).toBe(20);
	await picker(page).getByRole('button', { name: '→ RIGHT' }).click();
	await saved(page, id);
	expect(row(id)).toMatchObject({ cover_cut: 0.25, cover_from: 'mine' });
	await undo(page);
	expect(row(id).cover_cut).toBe(0.2);
});

test.describe('by touch', () => {
	test.use({ viewport: { width: 412, height: 892 }, hasTouch: true, isMobile: true });
	test('a drag moves the frame of a tall picture, and not the sheet under it', async ({
		page,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', 'the touch is sent through the DevTools protocol');
		const id = await manga('Touched');
		await open(page, id);
		await change(page);
		await choose(page, file(await png(300, 1800, [RED, GREEN, BLUE])));
		await expect(frame(page)).toHaveAttribute('aria-orientation', 'vertical');
		expect(await place(page)).toBe(0);
		await frame(page).scrollIntoViewIfNeeded();
		const scrolled = () =>
			picker(page)
				.locator('.scroll')
				.evaluate((n) => n.scrollTop);
		const top = await scrolled();
		const box = (await frame(page).boundingBox())!;
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const cdp = await page.context().newCDPSession(page);
		const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: number) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: type === 'touchEnd' ? [] : [{ x, y: at }]
			});
		await touch('touchStart', y);
		for (let i = 1; i <= 10; i++) await touch('touchMove', y + i * 30);
		await touch('touchEnd', y);
		expect(await place(page)).toBe(100);
		expect(await scrolled()).toBe(top);
		await saved(page, id);
		expect(await tile(page, id)).toBe('blue');
	});
});

// ---- what is said when it goes wrong -------------------------------------------------------------

test('says why a file or an address is no cover, and keeps the pick there was', async ({
	page
}) => {
	const id = await manga('Refused');
	await open(page, id);
	await change(page);
	const says = (text: string) => expect(picker(page).locator('.err')).toContainText(text);
	await choose(page, {
		name: 'notes.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from('%PDF-1.7 x')
	});
	await says('NOTES.PDF IS NOT A PICTURE · PNG, JPEG, WEBP, AVIF OR GIF');
	await choose(page, file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'fake.png'));
	await says('FAKE.PNG IS NOT A PICTURE');
	await choose(page, file((await png(400, 400, [RED])).subarray(0, 400), 'half.png'));
	await says('HALF.PNG IS CUT SHORT, OR DAMAGED');
	await choose(page, file(Buffer.alloc(20 * 1024 * 1024 + 1), 'big.png'));
	// The limit is 20 MiB, said as a round 20 MB; the file's own size is decimal,
	// so a file past the limit always reads above it.
	await says('BIG.PNG IS 21 MB · A COVER IS READ TO 20 MB');
	await expect(use(page)).toBeDisabled();
	// Past one request's size, which the release's server refuses whole.
	const noise = Buffer.from(Array.from({ length: 1_200_000 }, (_, i) => (i * i * 31) % 251));
	const large = await sharp(noise, { raw: { width: 800, height: 500, channels: 3 } })
		.png({ compressionLevel: 0 })
		.toBuffer();
	expect(large.length).toBeGreaterThan(1024 * 1024);
	await choose(page, file(large, 'large.png'));
	await expect(picker(page)).toContainText('large.png');
	await choose(page, {
		name: 'notes.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from('%PDF')
	});
	await says('NOTES.PDF');
	await expect(use(page)).toBeEnabled();

	await picker(page).locator('[data-way="address"]').click();
	for (const [address, text] of [
		['https://pics.example/page', 'IS A WEB PAGE, NOT A PICTURE'],
		['https://pics.example/fake.png', 'WHAT PICS.EXAMPLE SENT IS NOT A PICTURE'],
		['https://pics.example/nothing', 'PICS.EXAMPLE REFUSED IT · IT ANSWERED 403'],
		['http://127.0.0.1:1/a.png', '127.0.0.1 ISN’T ON THE INTERNET']
	]) {
		await picker(page).getByLabel('ADDRESS').fill(address);
		await picker(page).getByRole('button', { name: 'FETCH' }).click();
		await says(text);
	}
	await expect(use(page)).toBeDisabled();
});

test('takes a picture pasted, and one dropped', async ({ page }) => {
	const id = await manga('Pasted');
	await open(page, id);
	await change(page, 'address');
	const bytes = [...(await png(300, 300, [GREEN]))];
	const give = (type: 'paste' | 'drop') =>
		page.evaluate(
			([bytes, type]) => {
				const data = new DataTransfer();
				data.items.add(
					new File([new Uint8Array(bytes as number[])], 'given.png', { type: 'image/png' })
				);
				const on = document.querySelector('[data-cover-picker] .drop') ?? window;
				on.dispatchEvent(
					type === 'paste'
						? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
						: new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })
				);
			},
			[bytes, type] as const
		);
	// Pasted over the address, it is the first way's.
	await give('paste');
	await expect(picker(page)).toContainText('given.png');
	await expect(picker(page).locator('[data-way="picture"]')).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await picker(page).getByRole('button', { name: 'CANCEL' }).click();
	await change(page);
	await give('drop');
	await expect(picker(page)).toContainText('given.png');
	await saved(page, id);
	expect(await tile(page, id)).toBe('green');
});

// ---- leaving, and UNDO -----------------------------------------------------------------------------

test('CANCEL, Escape and back drop the picker’s pick alone; a pick not saved is asked about', async ({
	page
}) => {
	const id = await manga('Left Open');
	await page.goto(`${BASE}/series/${id}`);
	await page
		.locator('header[aria-label="Series"]')
		.getByRole('link', { name: /^Edit its/ })
		.click();
	await expect(page.locator('[data-cover-change]')).toBeEnabled();
	const ways: [string, () => Promise<unknown>][] = [
		['CANCEL', () => picker(page).getByRole('button', { name: 'CANCEL' }).click()],
		['Escape', () => page.keyboard.press('Escape')],
		['back', () => page.goBack()]
	];
	for (const [name, leave] of ways) {
		await change(page, 'page');
		await picker(page).locator('[data-page-cell="2"]').click();
		await expect(use(page)).toBeEnabled();
		await leave();
		await expect(picker(page), name).toHaveCount(0);
		await expect(page).toHaveURL(`${BASE}/series/${id}/edit`);
		await expect(save(page), name).toBeDisabled();
	}
	await change(page, 'page');
	await picker(page).locator('[data-page-cell="2"]').click();
	await use(page).click();
	// Back with the picker open again closes it, with the first pick still there.
	await change(page);
	await page.goBack();
	await expect(picker(page)).toHaveCount(0);
	await expect(lines(page)).toContainText('NOW CH. 1 · P. 2');
	await page.goBack();
	const asks = page.getByRole('dialog', { name: /NOT SAVED/ });
	await expect(asks).toContainText('COVER');
	await asks.getByRole('button', { name: 'LEAVE WITHOUT SAVING' }).click();
	await onSeries(page, id);
	expect(row(id).cover_page).toBeNull();
});

test('the reader’s menu over a picture of yours says so, and its UNDO brings the picture back', async ({
	page
}) => {
	const id = await manga('Menu Over');
	await open(page, id);
	await change(page);
	await choose(page, file(await png(400, 1600, [RED, GREEN, BLUE])));
	await picker(page).getByRole('button', { name: '↓ DOWN' }).click();
	await saved(page, id);
	const was = row(id);
	const entry = entriesOf(id)[0].id;
	await page.goto(`${BASE}/read/${entry}`);
	const shown = page.locator('[data-page="1"]').first();
	await expect(shown).toBeVisible();
	await page.waitForLoadState('networkidle');
	const box = (await shown.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	const menu = page.getByRole('dialog', { name: 'Page 1' });
	await expect(menu).toContainText('NOW A PICTURE OF YOURS · CHOSEN');
	await page.mouse.up();
	await menu.getByRole('button', { name: /SET AS SERIES COVER/ }).click();
	await expect(menu).toHaveCount(0);
	const undoBand = page.locator('.cover-band');
	await expect(undoBand).toContainText('WAS A PICTURE OF YOURS, CHOSEN');
	await expect.poll(() => row(id).cover_page).toBe(0);
	// The page's own UNDO would now leave this later choice: the menu's is what undoes it.
	await undoBand.getByRole('button', { name: 'UNDO' }).click();
	await expect.poll(() => row(id).cover_picture).toBe(was.cover_picture);
	expect(row(id)).toMatchObject({ cover_cut: was.cover_cut, cover_from: 'mine', cover_page: null });
	await expect.poll(() => tile(page, id)).toBe('red');
});

test('another device’s choice stops SAVE, and either can be kept', async ({ page }) => {
	const id = await manga('Two Devices');
	await open(page, id);
	await change(page, 'page');
	await picker(page).locator('[data-page-cell="3"]').click();
	await use(page).click();
	const entry = entriesOf(id)[0].id as number;
	const there = () =>
		page.request.post(`${BASE}/api/covers`, {
			data: { entryId: entry, series: { entry, page: 0 } }
		});
	expect((await there()).ok()).toBe(true);
	await save(page).click();
	const conflict = page.locator('[data-conflict="cover"]');
	await expect(conflict).toContainText('COVER CHANGED ON ANOTHER DEVICE');
	expect(row(id).cover_page).toBe(0);
	await conflict.getByRole('button', { name: 'KEEP THIS ONE' }).click();
	await save(page).click();
	await onSeries(page, id);
	expect(row(id).cover_page).toBe(2);
});

test('a hidden series has its picker with reveal on, and none of its pictures with it off', async ({
	page,
	context
}) => {
	const id = await manga('Kept Quiet', 'manga', { hidden: 1 });
	await revealOn(context, BASE);
	await open(page, id);
	await change(page);
	await choose(page, file(await png(333, 333, [GREEN])));
	await saved(page, id);
	const { cover_picture } = row(id);
	const whole = `${BASE}/api/series/${id}/cover/picture/${cover_picture}`;
	expect((await page.request.get(whole)).status()).toBe(200);
	await context.clearCookies({ name: 'tsundoku_reveal' });
	for (const url of [
		whole,
		`${BASE}/api/series/${id}/cover`,
		`${BASE}/api/series/${id}/cover/pick?way=has`
	])
		expect((await page.request.get(url)).status(), url).toBe(404);
	expect(readdirSync(PICTURES)).toContain(cover_picture);
});

test.describe('what a device kept from before', () => {
	test.use({ serviceWorkers: 'block' });
	test('a series of books kept before there were chosen pictures draws them, and a page still has its menu', async ({
		page
	}) => {
		const id = await manga('Kept Before', 'doujin');
		let older = 0;
		await page.route('**/series/*/__data.json*', async (route) => {
			const r = await route.fetch();
			const text = await r.text();
			older += text.split('"own":').length - 1;
			await route.fulfill({ response: r, body: text.replaceAll('"own":', '"before":') });
		});
		await page.goto(`${BASE}/series/${id}/edit`);
		await page.getByRole('link', { name: 'CANCEL' }).click();
		await onSeries(page, id);
		const books = page.locator('li.cell[data-index]');
		await expect(books).toHaveCount(2);
		expect(older).toBeGreaterThan(0);
		await books.first().getByRole('button').first().click();
		const cell = page.locator('[data-cell="0"]');
		await expect(cell).toBeVisible();
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await expect(page.getByRole('dialog', { name: 'Page 1', exact: true })).toBeVisible();
		await page.mouse.up();
	});
});

test('without script the page still saves its other facts, and no cover', async ({
	browser,
	context: own
}) => {
	const id = await manga('Plain Form');
	const context = await browser.newContext({
		javaScriptEnabled: false,
		storageState: await own.storageState()
	});
	const page = await context.newPage();
	await page.goto(`${BASE}/series/${id}/edit`);
	await expect(page.locator('[data-cover-change]')).toBeDisabled();
	await page.getByLabel('TITLE', { exact: true }).fill('Plain Form Saved');
	await page.getByRole('button', { name: 'SAVE' }).click();
	await onSeries(page, id);
	expect(row(id)).toMatchObject({ title: 'Plain Form Saved', cover_picture: '' });
	await context.close();
});
