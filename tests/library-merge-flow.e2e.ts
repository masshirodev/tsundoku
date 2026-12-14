/**
 * OPEN A FILE into a library that has series, and REPLACE THIS LIBRARY, on the built
 * self-hosted app (doc/LIBRARY-FILE.md, "The merge"): the counts, what will change and
 * where they differ, the open, REPLACE's sheet with SAVE IT FIRST and back, UNDO with a
 * picture and a clip that return, and every drawn width. It serves a library of its own
 * on a free port, once, in tablet-portrait: each case sets the width it draws.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { E2E_TOKEN } from '../playwright.config';
import { highlightsArea } from '../src/lib/server/data-dirs.ts';
import { climb } from '../src/lib/server/db.ts';
import { sampleLibrary, T0 } from '../src/lib/server/library-file/sample.ts';
import { saveLibrary } from '../src/lib/server/library-file/write.ts';
import { expect, test } from './fixtures';
import { revealOn } from './helpers/reveal';

test.describe.configure({ mode: 'default', timeout: 120_000 });

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});

const scratch = join(tmpdir(), `tsundoku-e2e-library-merge-${process.pid}`);
type Install = { base: string; home: string; server: ChildProcess | null };
const install = async (name: string): Promise<Install> => ({
	base: `http://localhost:${await freePort()}`,
	home: join(scratch, name),
	server: null
});
/** A library with series, its hidden half and without; what each is filled with, again and again. */
const main = await install('main');

async function serve(at: Install) {
	mkdirSync(join(at.home, 'empty'), { recursive: true });
	const file = join(at.home, 'library.sqlite');
	const db = new Database(file);
	db.pragma('journal_mode = WAL');
	climb(db);
	const area = join(at.home, 'highlights');
	sampleLibrary(db, { hidden: true, area });
	// The sample has a fingerprint on it, which /reveal would ask for.
	db.exec(`DELETE FROM unlock_credentials`);
	here(db);
	db.close();
	at.server = spawn('npx', ['vite', 'preview', '--port', new URL(at.base).port, '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: file,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off',
			TSUNDOKU_IMPORT_COVERS: '0',
			TSUNDOKU_HOME: at.home,
			LIBRARY_ROOT: join(at.home, 'empty')
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			await fetch(`${at.base}/`, { redirect: 'manual' });
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	throw new Error(`${at.base} never answered`);
}

test.beforeAll(async () => {
	test.setTimeout(180_000);
	rmSync(scratch, { recursive: true, force: true });
	await Promise.all([main].map(serve));
});
test.afterAll(() => {
	for (const at of [main]) {
		at.server?.kill();
		at.server = null;
	}
	rmSync(scratch, { recursive: true, force: true });
});

/** Read less here than in the file, and one series read further. */
function here(db: Database.Database) {
	db.exec(`UPDATE series SET rating = 8 WHERE id IN (SELECT id FROM series WHERE hidden = 0 AND in_library = 1 ORDER BY id LIMIT 2);
		INSERT INTO series (root_id, title, kind, added_at, origin_key) SELECT MIN(id), 'Only On This Shelf', 'manga', 9, 'mihon:8:/only' FROM roots;`);
}
/** The same library read on elsewhere, with one series more, one shelf more and other ratings. */
function there(db: Database.Database) {
	db.exec(`UPDATE entries SET read_at = 1.7e12, last_opened_at = 1.7e12 WHERE series_id IN (SELECT id FROM series WHERE hidden = 0 AND in_library = 1);
		UPDATE series SET rating = 6, favourite = 1;
		DELETE FROM highlights;
		INSERT INTO series (root_id, title, kind, added_at, origin_key) SELECT MIN(id), 'New From There', 'manga', 9, 'mihon:8:/new' FROM roots;
		INSERT INTO collections (name, position) VALUES ('Commute', 90);
		INSERT INTO collection_series (collection_id, series_id) SELECT (SELECT MAX(id) FROM collections), id FROM series WHERE hidden = 0 AND in_library = 1;`);
}
async function saved() {
	const area = join(scratch, 'there');
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	sampleLibrary(db, { hidden: false, area });
	there(db);
	const stream = saveLibrary(db, {
		mode: 'all',
		pictures: true,
		area: highlightsArea({ HIGHLIGHTS_DIR: area }),
		by: { app: '2.1', install: 'made-up', edition: 'web', savedAt: T0 }
	});
	return {
		name: 'tsundoku-made-up-2026-03-03.tsundoku',
		mimeType: 'application/octet-stream',
		buffer: Buffer.from(await new Response(stream).arrayBuffer())
	};
}

/** The database's own rows, as another process reads them. */
const rows = (sql: string) => {
	const db = new Database(join(main.home, 'library.sqlite'), { readonly: true });
	try {
		return db.prepare(sql).all();
	} finally {
		db.close();
	}
};
const library = () => ({
	series: rows(`SELECT id, title, rating, favourite, hidden FROM series ORDER BY id`),
	reading: rows(`SELECT id, read_at, last_position FROM entries ORDER BY id`),
	shelves: rows(
		`SELECT c.name, x.series_id AS s FROM collections c LEFT JOIN collection_series x ON x.collection_id = c.id ORDER BY 1, 2`
	),
	highlights: rows(`SELECT id, note, copy_path, still_path FROM highlights ORDER BY id`),
	pictures: rows(
		`SELECT copy_path AS p FROM highlights WHERE copy_path != '' UNION SELECT still_path FROM highlights WHERE still_path != '' ORDER BY 1`
	)
		.map((r) => (r as { p: string }).p)
		.filter((p) => existsSync(join(main.home, 'highlights', p)))
});

const heading = (page: Page, name: string | RegExp) =>
	page.getByRole('heading', { level: 2, name });
const go = (page: Page) => page.getByRole('button', { name: 'OPEN INTO THIS LIBRARY →' });
const OPENED = /series opened into this library\.$/;
async function choose(page: Page) {
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(await saved());
	await expect(go(page)).toBeVisible({ timeout: 30_000 });
}
async function undoIt(page: Page, says: string | RegExp) {
	await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).first().click();
	const sheet = page.getByRole('dialog', { name: 'UNDO THIS OPEN' });
	await expect(sheet).toContainText(says);
	await sheet.getByRole('button', { name: 'UNDO THIS OPEN', exact: true }).click();
	await expect(heading(page, /^This library is as it was at /)).toBeVisible({ timeout: 30_000 });
}
/** Nothing is wider than the window, once the screen has come to rest. */
async function fits(page: Page) {
	// The width asked for: a page too wide for a phone widens `innerWidth` with it.
	const { width } = page.viewportSize()!;
	await expect
		.poll(() =>
			page.evaluate((width) => {
				const out = [...document.querySelectorAll<HTMLElement>('.imp *, [data-replace-sheet] *')]
					.filter((e) => e.offsetParent !== null && !e.closest('.s, .one, .mid, .file'))
					.filter((e) => e.getBoundingClientRect().right > width + 0.5)
					.map((e) => `${e.tagName}.${e.className}`);
				return { wide: document.documentElement.scrollWidth - width, out };
			}, width)
		)
		.toEqual({ wide: 0, out: [] });
	// And nothing is crushed inside it: words out of their bar, over one another, or
	// broken to one a line.
	expect(
		await page.evaluate(() => {
			const box = (q: string) => document.querySelector(q)?.getBoundingClientRect();
			const words = (e: Element) => {
				const r = document.createRange();
				r.selectNodeContents(e);
				return [...r.getClientRects()];
			};
			const bar = box('.confirm')!;
			return {
				bar: [...document.querySelectorAll('.confirm .sum > *')]
					.flatMap(words)
					.filter((r) => r.top < bar.top || r.bottom > bar.bottom).length,
				over: [...document.querySelectorAll('.pick')].filter((p) => {
					const to = words(p.querySelector('.to')!)[0];
					return words(p.querySelector('.tx')!).some(
						(r) => r.right > to.left && r.left < to.right && r.bottom > to.top && r.top < to.bottom
					);
				}).length,
				headings: [...document.querySelectorAll('.lab > span:first-child')].filter(
					(e) => e.getBoundingClientRect().height > 36
				).length,
				titles: [...document.querySelectorAll('.mt .t')].filter(
					(e) => e.getBoundingClientRect().width < 130
				).length
			};
		})
	).toEqual({ bar: 0, over: 0, headings: 0, titles: 0 });
}
const SIZES = [
	[1440, 900],
	[800, 1280],
	[1280, 800],
	[412, 915],
	[360, 780]
] as const;

test.use({ baseURL: main.base });

/** What an earlier case's open left is taken out, so each stands whatever ran before it. */
test.beforeEach(() => {
	const db = new Database(join(main.home, 'library.sqlite'), { timeout: 10_000 });
	db.pragma('foreign_keys = ON');
	db.exec(`DELETE FROM series WHERE origin_key = 'mihon:8:/new';
		DELETE FROM collections WHERE name = 'Commute';
		UPDATE entries SET read_at = NULL, last_opened_at = NULL WHERE read_at = 1.7e12;`);
	db.close();
});

test('the merge: what will change, the open, the same file again, and UNDO', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const before = library();
	expect(before.pictures.some((p) => p.startsWith('clips/'))).toBe(true);
	await choose(page);
	const imp = page.locator('.imp');
	await expect(heading(page, /^\d+ series\. \d+ of them are already here\.$/)).toBeVisible();
	await expect(imp).toContainText('NOTHING HERE IS LOST');
	await expect(imp).toContainText('SERIES HIDDEN IN THE FILE COME IN HIDDEN');
	const table = page.getByRole('table', { name: 'WHAT WILL CHANGE' });
	await expect(table).toContainText('NEW');
	await expect(table).toContainText('RATING STAYS 8');
	await expect(table).toContainText('ADDED TO COMMUTE');
	await expect(page.locator('[data-differ]')).toContainText('only in the file: Commute');
	// Every series by what happens to it.
	await page.getByRole('button', { name: /^SEE ALL/ }).click();
	await page.getByRole('tab', { name: /^NEW/ }).click();
	await expect(page.locator('.see .one')).toHaveText(['New From There']);

	// The rating's switch is said in the table it changes.
	const take = page.getByRole('switch', { name: /rated differently$/ });
	await expect(take).toHaveAttribute('aria-checked', 'false');
	await take.click();
	await expect(table).toContainText('RATING BECOMES 6');
	await take.click();

	await go(page).click();
	await expect(heading(page, OPENED)).toBeFocused({ timeout: 30_000 });
	const once = library();
	expect(once.series).toHaveLength(before.series.length + 1);
	expect(rows(`SELECT DISTINCT rating FROM series WHERE rating = 8`)).toEqual([{ rating: 8 }]);
	await page.goto('/import/log');
	await expect(page.locator('.entry').first()).toContainText('1 NEW');
	await expect(page.locator('.entry').first()).toContainText('READ FURTHER');

	await choose(page);
	await expect(heading(page, /All of them are already here\.$/)).toBeVisible();
	await go(page).click();
	await expect(heading(page, OPENED)).toBeVisible({ timeout: 30_000 });
	expect(library()).toEqual(once);
	// The last open's: nothing came in and nothing moved, so UNDO gives back the same.
	await undoIt(page, 'WHAT CAME IN GOES');
	expect(library()).toEqual(once);
});

test('REPLACE asks with the numbers, SAVE IT FIRST comes back, and UNDO brings every picture', async ({
	page,
	context
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const before = library();
	await choose(page);
	const url = page.url();
	await page.getByRole('button', { name: 'REPLACE THIS LIBRARY…' }).click();
	const sheet = page.getByRole('dialog', { name: 'REPLACE THIS LIBRARY' });
	await expect(sheet).toContainText(/Replace these \d+ series with the file’s \d+\?/);
	await expect(sheet).toContainText('SERIES ONLY HERE IS REMOVED');
	await expect(sheet).toContainText(/READS IN THIS LOG BECOME THE FILE’S/);
	// Never the first focus: a held Enter would press it.
	const replace = sheet.getByRole('button', { name: 'REPLACE', exact: true });
	await expect(replace).not.toBeFocused();
	// With reveal off, not a word of the hidden ones, which stay.
	const shown = rows(
		`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id WHERE s.in_library = 1 AND s.hidden = 0 AND (r.hidden = 0 OR s.public = 1)`
	) as { n: number }[];
	await expect(sheet).toContainText(`Replace these ${shown[0].n} series`);
	await expect(sheet).not.toContainText(/hidden/i);

	await sheet.getByRole('link', { name: 'SAVE IT FIRST →' }).click();
	await expect(page).toHaveURL(/\/settings\/save$/);
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ }).click()
	]);
	await download.path();
	await expect(page.getByRole('heading', { level: 1, name: 'Saved.' })).toBeVisible();
	await page.locator('a.back').click();
	await expect(page).toHaveURL(url);
	await page.getByRole('button', { name: 'REPLACE THIS LIBRARY…' }).click();
	await expect(sheet).toContainText('SAVED TO A FILE SINCE THIS ONE WAS CHOSEN');
	await replace.click();
	await expect(heading(page, OPENED)).toBeVisible({ timeout: 30_000 });
	const hidden = (l: ReturnType<typeof library>) =>
		(l.series as { hidden: number }[]).filter((s) => s.hidden === 1);
	expect(hidden(library())).toEqual(hidden(before));
	expect(library().series).not.toEqual(before.series);
	expect(library().pictures.length).toBeLessThan(before.pictures.length);
	await undoIt(page, 'WHAT IT REPLACED COMES BACK');
	expect(library()).toEqual(before);

	// With reveal on they are part of it, and the sheet counts them.
	await choose(page);
	const again = page.url();
	await revealOn(context, main.base);
	await page.goto(again);
	await page.getByRole('button', { name: 'REPLACE THIS LIBRARY…' }).click();
	await expect(sheet).not.toContainText(`Replace these ${shown[0].n} series`);
});

for (const theme of ['dark', 'light'])
	test(`the merge and its sheet fit every width in ${theme}`, async ({ page, context }) => {
		test.setTimeout(240_000);
		await context.addCookies([
			{ name: 'tsundoku_theme', value: theme, domain: 'localhost', path: '/' }
		]);
		for (const [width, height] of SIZES) {
			await page.setViewportSize({ width, height });
			await choose(page);
			await fits(page);
			await page.screenshot({
				path: test.info().outputPath(`merge-${width}-${theme}.png`),
				fullPage: true
			});
			await page.getByRole('button', { name: 'REPLACE THIS LIBRARY…' }).click();
			await expect(page.getByRole('dialog', { name: 'REPLACE THIS LIBRARY' })).toBeVisible();
			await fits(page);
			await page.waitForTimeout(400);
			await page.screenshot({ path: test.info().outputPath(`replace-${width}-${theme}.png`) });
			await page.getByRole('dialog').getByRole('button', { name: 'CANCEL' }).click();
			await go(page).click({ timeout: 10_000 });
			await expect(heading(page, OPENED)).toBeVisible({ timeout: 30_000 });
			await undoIt(page, 'READING MOVED FORWARD GOES BACK');
		}
	});
