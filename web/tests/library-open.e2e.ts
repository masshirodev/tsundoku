/**
 * OPEN A FILE where the server is in the tab (doc/LIBRARY-FILE.md, "Opening"):
 * a file a tab really saved opened on THIS PHONE, one THIS PHONE saved opened in
 * a tab, and one Node wrote opened in both, each read back by the server's own
 * code on Node; UNDO; and a tab closed halfway, which changes nothing and is said
 * once.
 *
 * The app is stood in for as library-save.e2e.ts does: it keeps the pieces of a
 * saved file and answers at once. Its file sheet is not: Playwright gives the
 * input its file, where FileChooser.kt would (doc/ANDROID.md, "Choosing a file").
 *
 * Every series is invented. Nothing is asked of another site.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { fromBlob } from '../../src/lib/library-file/container.ts';
import { openLibraryFile } from '../../src/lib/library-file/read.ts';
import { highlightsArea } from '../../src/lib/server/data-dirs.ts';
import { climb } from '../../src/lib/server/db.ts';
import { fillLibrary } from '../../src/lib/server/library-file/fill.ts';
import { rootsUnder } from '../../src/lib/server/library-file/roots.ts';
import { sampleLibrary, T0 } from '../../src/lib/server/library-file/sample.ts';
import { saveLibrary } from '../../src/lib/server/library-file/write.ts';

test.describe.configure({ timeout: 300_000 });
const SOON = { timeout: 120_000 };

const database = () => {
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	return db;
};
/** The sample, as a computer saves it; with `many`, that many series more. */
async function nodeFile(area: string, many = 0): Promise<Buffer> {
	const db = database();
	mkdirSync(area, { recursive: true });
	sampleLibrary(db, { hidden: false, area });
	db.transaction(() => {
		const series = db.prepare(
			`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (1, ?, 'manga', ?, ?)`
		);
		const entry = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, read_at) VALUES (?, ?, ?, 1, 5)`
		);
		for (let i = 0; i < many; i++) {
			const id = series.run(`Paper Boat ${i}`, T0 + i, `mihon:77:/boat/${i}`).lastInsertRowid;
			for (let c = 0; c < 8; c++) entry.run(id, c, `Ch. ${c}`);
		}
	})();
	const stream = saveLibrary(db, {
		mode: 'all',
		pictures: true,
		area: highlightsArea({ HIGHLIGHTS_DIR: area }),
		by: { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 }
	});
	return Buffer.from(await new Response(stream).arrayBuffer());
}
/** What a file fills on Node, as its titles, its reading and its shelves. */
async function onNode(bytes: Buffer) {
	const db = database();
	const file = await openLibraryFile(fromBlob(new Blob([new Uint8Array(bytes)])));
	// The pictures' bytes are counted as they come, and thrown away.
	const { manifest } = await fillLibrary(db, file, {
		rootFor: rootsUnder('/library'),
		pictures: ({ highlight, what, type }) => ({
			write: () => {},
			end: () => `${what === 'still' ? 'stills' : 'pages'}/${highlight}.${type}`,
			abort: () => {}
		})
	});
	const all = (sql: string) => db.prepare(sql).all();
	return {
		edition: manifest.edition,
		library: {
			series: all(
				`SELECT title, kind, origin_key, rating, favourite, added_at FROM series ORDER BY title`
			),
			entries: all(
				`SELECT s.title, e.label, e.position, e.read_at, e.last_position FROM entries e
				JOIN series s ON s.id = e.series_id ORDER BY s.title, e.position, e.label`
			),
			log: all(`SELECT at, kind, page, day FROM reading_events ORDER BY at, kind`),
			shelves: all(
				`SELECT c.name, s.title FROM collections c LEFT JOIN collection_series x ON x.collection_id = c.id
				LEFT JOIN series s ON s.id = x.series_id ORDER BY c.position, s.title`
			),
			highlights: all(
				`SELECT kind, quote, note, made_at, copy_bytes FROM highlights ORDER BY made_at`
			)
		}
	};
}

async function started(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', SOON);
	await expect(page.locator('#svelte-announcer')).toBeAttached(SOON);
}
async function open(page: Page, path: string) {
	await page.goto(path);
	await started(page);
}
async function alone(context: BrowserContext, baseURL: string) {
	const origin = new URL(baseURL).origin;
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);
}
const heading = (page: Page, level: 1 | 2, name: string | RegExp) =>
	page.getByRole('heading', { level, name });
const OPENED = /series opened into this library\.$/;
async function openFile(page: Page, buffer: Buffer, name = 'tsundoku-made-up-2026-03-03.tsundoku') {
	await open(page, '/import');
	await page
		.getByLabel('The backup file')
		.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
	const go = page.getByRole('button', { name: /^OPEN [\d,]+ SERIES →$/ });
	await expect(go).toBeVisible(SOON);
	await go.click();
}

/** The app around the page: what it was sent to save, whole. */
async function inTheApp(context: BrowserContext) {
	const app = { pieces: [] as Buffer[] };
	await context.exposeBinding('__appSays', (_s, op: string, args: string[]) => {
		if (op === 'save-about') return JSON.stringify({ model: 'Pixel 8', free: 50_000_000_000 });
		if (op === 'save-begin') {
			app.pieces = [];
			return 'OK\nthe-save';
		}
		if (op === 'save-piece') app.pieces.push(Buffer.from(args[2], 'base64'));
		if (op === 'save-sheet') return `SAVED\ndownloads\n${args[1]}`;
		return op.startsWith('save-') ? 'OK' : 'ERR nothing in this test';
	});
	await context.addInitScript(() => {
		const w = window as unknown as { __appSays: (op: string, args: string[]) => Promise<string> };
		const port = {
			onmessage: null as ((e: { data: string }) => void) | null,
			postMessage(text: string) {
				const [id, op, ...args] = text.split('\u0001');
				void w.__appSays(op, args).then((said) => port.onmessage?.({ data: `${id}\u0001${said}` }));
			}
		};
		Object.assign(window, {
			tsundokuNative: port,
			TsundokuTV: {
				servers: () => '[]',
				welcome: () => undefined,
				open: () => undefined,
				holds: () => undefined,
				named: () => undefined
			}
		});
	});
	return app;
}
async function savedByTab(page: Page): Promise<Buffer> {
	await open(page, '/settings/save');
	const [download] = await Promise.all([
		page.waitForEvent('download', SOON),
		page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ }).click()
	]);
	return readFileSync(await download.path());
}
async function savedByPhone(page: Page, app: { pieces: Buffer[] }): Promise<Buffer> {
	await open(page, '/settings/save');
	await page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ }).click();
	await expect(heading(page, 1, 'Saved.')).toBeVisible(SOON);
	return Buffer.concat(app.pieces);
}

test('from a computer to a tab, to THIS PHONE, and back to a tab: the same library', async ({
	browser,
	browserName,
	baseURL
}, info) => {
	// THIS PHONE is a WebView, which is Chromium.
	test.skip(browserName !== 'chromium');
	test.setTimeout(600_000);
	const first = await nodeFile(info.outputPath('area'));
	const want = await onNode(first);

	const tab = await browser.newContext({ baseURL });
	await alone(tab, baseURL!);
	const page = await tab.newPage();
	await openFile(page, first);
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	const byTab = await savedByTab(page);
	await tab.close();
	expect(await onNode(byTab)).toEqual({ edition: 'web', library: want.library });

	const phone = await browser.newContext({
		baseURL,
		viewport: { width: 360, height: 780 },
		hasTouch: true,
		isMobile: true
	});
	await alone(phone, baseURL!);
	const app = await inTheApp(phone);
	const local = await phone.newPage();
	// GET STARTED's own way in, on a library with nothing in it.
	await open(local, '/');
	await expect(local.getByText('A LIBRARY YOU SAVED')).toBeVisible(SOON);
	await local.getByRole('link', { name: 'OPEN →' }).click();
	await expect(local).toHaveURL(/\/import$/);
	// Android greys out a file whose ending it has no type for.
	await expect(local.getByLabel('The backup file')).not.toHaveAttribute('accept');
	await openFile(local, byTab);
	await expect(heading(local, 2, OPENED)).toBeVisible(SOON);
	await expect(local.locator('.imp')).toContainText('THIS PHONE OPENS NO FOLDER YET');
	const byPhone = await savedByPhone(local, app);
	await phone.close();
	expect(await onNode(byPhone)).toEqual({ edition: 'local', library: want.library });

	const other = await browser.newContext({ baseURL });
	await alone(other, baseURL!);
	const last = await other.newPage();
	await openFile(last, byPhone);
	await expect(last.locator('.bar-title')).toContainText('SAVED ON A PHONE, PIXEL 8');
	await expect(heading(last, 2, OPENED)).toBeVisible(SOON);
	expect((await onNode(await savedByTab(last))).library).toEqual(want.library);
	await other.close();
});

test('opened, there after a reload, and undone', async ({ context, page, baseURL }, info) => {
	await alone(context, baseURL!);
	await openFile(page, await nodeFile(info.outputPath('area')));
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	await page.reload();
	await started(page);
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).click();
	const sheet = page.getByRole('dialog', { name: 'UNDO THIS OPEN' });
	await expect(sheet).toContainText(/THE \d+ SERIES THAT CAME IN GO/);
	await sheet.getByRole('button', { name: 'UNDO THIS OPEN', exact: true }).click();
	await expect(heading(page, 2, /^This library is as it was at /)).toBeFocused(SOON);
	await open(page, '/import/log');
	await expect(page.locator('.entry').first()).toContainText('LIBRARY FILE · UNDONE AT', SOON);
	await open(page, '/');
	await expect(page.locator('.grid .tile')).toHaveCount(0);
});

test('into a library with series: merged, the same file again, REPLACE, and UNDO with its pictures', async ({
	context,
	page,
	baseURL
}, info) => {
	await alone(context, baseURL!);
	const first = await nodeFile(info.outputPath('area'));
	await openFile(page, first);
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	const had = await onNode(await savedByTab(page));
	expect((had.library.highlights as { copy_bytes: number }[]).some((h) => h.copy_bytes > 0)).toBe(
		true
	);

	const choose = async (file: Buffer) => {
		await open(page, '/import');
		await page.getByLabel('The backup file').setInputFiles({
			name: 'again.tsundoku',
			mimeType: 'application/octet-stream',
			buffer: file
		});
		await expect(page.getByRole('button', { name: 'OPEN INTO THIS LIBRARY →' })).toBeVisible(SOON);
	};
	await choose(first);
	await expect(heading(page, 2, /All of them are already here\.$/)).toBeVisible();
	await page.getByRole('button', { name: 'OPEN INTO THIS LIBRARY →' }).click();
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	expect((await onNode(await savedByTab(page))).library).toEqual(had.library);

	// Another library in its place: none of this one's highlights are in it.
	const there = database();
	there.exec(`INSERT INTO roots (name, path) VALUES ('r', '/r');
		INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (1, 'Another Library', 'manga', 1, 'mihon:5:/another')`);
	const other = Buffer.from(
		await new Response(
			saveLibrary(there, {
				mode: 'all',
				pictures: true,
				area: highlightsArea({ HIGHLIGHTS_DIR: info.outputPath('none') }),
				by: { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 }
			})
		).arrayBuffer()
	);
	await choose(other);
	await page.getByRole('button', { name: 'REPLACE THIS LIBRARY…' }).click();
	await page
		.getByRole('dialog', { name: 'REPLACE THIS LIBRARY' })
		.getByRole('button', { name: 'REPLACE', exact: true })
		.click();
	await expect(heading(page, 2, OPENED)).toBeVisible(SOON);
	const url = page.url();
	const now = (await onNode(await savedByTab(page))).library;
	expect(now.series).toHaveLength(1);
	expect(now.highlights).toEqual([]);
	await open(page, url);
	await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).click();
	const sheet = page.getByRole('dialog', { name: 'UNDO THIS OPEN' });
	await expect(sheet).toContainText('WHAT IT REPLACED COMES BACK');
	await sheet.getByRole('button', { name: 'UNDO THIS OPEN', exact: true }).click();
	await expect(heading(page, 2, /^This library is as it was at /)).toBeVisible(SOON);
	// Every picture's bytes are in the file again, so the files are back too.
	expect((await onNode(await savedByTab(page))).library).toEqual(had.library);
});

test('a tab closed halfway changes nothing, and the next visit says so once', async ({
	context,
	page,
	baseURL
}, info) => {
	await alone(context, baseURL!);
	await openFile(page, await nodeFile(info.outputPath('area'), 6_000));
	// It had really begun, and was nowhere near its end.
	await expect(page.locator('.imp')).toContainText(/\b[1-9][\d,]* OF 6,0\d\d\b/, SOON);
	await page.close();

	const next = await context.newPage();
	// The page says it was drawn; leaving before the answer would have it said again.
	const told = next.waitForResponse((r) => r.url().includes('/seenOpen'), SOON);
	await open(next, '/');
	const band = next.getByText('THE LAST OPEN DIDN’T FINISH · NOTHING CHANGED');
	await expect(band).toBeVisible(SOON);
	await expect(next.getByText(/THE TAB CLOSED AT [\d,]+ OF 6,0\d\d SERIES/)).toBeVisible();
	await expect(next.locator('.grid .tile')).toHaveCount(0);
	await told;
	// Once: the visit after says nothing, and the log keeps it.
	await open(next, '/');
	await expect(next.locator('#svelte-announcer')).toBeAttached();
	await expect(band).toHaveCount(0);
	await open(next, '/import/log');
	await expect(next.locator('.entry').first()).toContainText('LIBRARY FILE · STOPPED', SOON);
	// Its file is still here: opened again, whole.
	await next.locator('.entry').first().getByRole('button', { name: 'OPEN ↓' }).click();
	await next.getByRole('link', { name: 'THE FULL RESULT →' }).click();
	await next.getByRole('button', { name: 'OPEN IT AGAIN →' }).click();
	await next.getByRole('button', { name: /^OPEN [\d,]+ SERIES →$/ }).click(SOON);
	await expect(heading(next, 2, OPENED)).toBeVisible({ timeout: 240_000 });
});
