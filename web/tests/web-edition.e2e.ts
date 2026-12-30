/**
 * The web edition in a real browser (doc/WEB-EDITION.md, "Testing"): the
 * built `build-web/` served as static files, with the app's server running
 * in the tab and the library in the browser's own storage. Each test is a
 * fresh browser context, so a fresh service worker and an empty OPFS: every
 * test is a first visit. Run in Chromium and Firefox (playwright.web.config.ts).
 *
 * Shelf names are invented; nothing here is a real library.
 */
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { zip } from '../../tests/helpers/zip-writer';
import { lostAnswer } from '../../src/lib/web/takeover';
import { highlightsArea } from '../../src/lib/server/data-dirs.ts';
import { climb } from '../../src/lib/server/db.ts';
import { sampleLibrary, T0 } from '../../src/lib/server/library-file/sample.ts';
import { saveLibrary } from '../../src/lib/server/library-file/write.ts';

// Each worker's own, made again for each case: a worker that ran one browser's
// cases and cleaned up may be handed the other's.
const scratch = join(process.cwd(), 'temp', `web-edition-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Opens the app: web/boot.js has handed over to it, and it has hydrated
 * (SvelteKit's route announcer, drawn once every component has mounted, the
 * main suite's `hydrated()`). `ready` alone is only the start: the app then
 * still loads its first screen's data through the relay.
 */
async function open(page: Page, path = '/') {
	await page.goto(path);
	await started(page);
}

async function started(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 30_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 30_000 });
}

/** The desktop sidebar's + NEW SHELF, a real form (now `use:enhance`). */
async function newShelf(page: Page, name: string) {
	await page.getByRole('link', { name: '+ NEW SHELF' }).click();
	const field = page.getByRole('textbox', { name: 'New shelf name' });
	await field.fill(name);
	await field.press('Enter');
	await expect(page).toHaveURL(/[?&]shelf=/);
}

const shelfTab = (page: Page, name: string) =>
	page.getByRole('link', { name: new RegExp(name, 'i') }).first();

test('opens on an empty library, its server and database in the tab', async ({ page }) => {
	await open(page);
	// The app's own service worker controls the tab: it is the relay now.
	expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? '')).toMatch(
		/\/service-worker\.js$/
	);
	// Read from tsundoku's own loaders, on a database that climbed every
	// migration in this browser a moment ago.
	await expect(page.getByText('GET STARTED').first()).toBeVisible();
	await expect(page.getByRole('link', { name: '+ NEW SHELF' })).toBeVisible();
});

test('writes through a form and keeps it across a reload', async ({ page }) => {
	await open(page);
	await newShelf(page, 'Invented Shelf');
	await expect(shelfTab(page, 'Invented Shelf')).toBeVisible();

	await page.reload();
	await started(page);
	await expect(shelfTab(page, 'Invented Shelf')).toBeVisible();
});

test('a second tab uses the first one’s server, and takes over when it closes', async ({
	context
}) => {
	const first = await context.newPage();
	await open(first);
	await newShelf(first, 'From The First Tab');

	// The second tab does not lead: it shows the same library, served by the first.
	const second = await context.newPage();
	await open(second);
	await expect(shelfTab(second, 'From The First Tab')).toBeVisible();

	// The leader closes; the second tab takes the lock, starts its own server
	// on the same database, and writes.
	await first.close();
	await open(second);
	await expect(shelfTab(second, 'From The First Tab')).toBeVisible({ timeout: 30_000 });
	await newShelf(second, 'After The Takeover');
	await second.reload();
	await started(second);
	await expect(shelfTab(second, 'After The Takeover')).toBeVisible();
	await expect(shelfTab(second, 'From The First Tab')).toBeVisible();
});

test('SETTINGS › SAVE saves the report, not the app’s page', async ({ page }) => {
	// A `download` link is a navigation to the service worker, which answers
	// screens with the shell: an /api/ file must still reach the server.
	await open(page, '/settings');
	const saved = page.waitForEvent('download');
	await page.locator('a[href="/api/report"]').click();
	const download = await saved;
	expect(download.suggestedFilename()).toMatch(/^tsundoku-report-\d{4}-\d{2}-\d{2}\.txt$/);
	const text = readFileSync((await download.path())!, 'utf8');
	expect(text).not.toContain('<!doctype html>');
	expect(text).toContain('tsundoku');
});

test('static files stay static: the server answers only the app’s own requests', async ({
	page
}) => {
	await open(page);
	// A file of static/ that is never kept for offline use goes to the
	// network, not to the in-tab server (which serves no files).
	const manifest = await page.evaluate(async () => {
		const r = await fetch('/manifest.webmanifest');
		return { status: r.status, type: r.headers.get('content-type') };
	});
	expect(manifest).toEqual({ status: 200, type: 'application/manifest+json' });
	// An endpoint is the server's, and answers as the self-hosted one would.
	const api = await page.evaluate(async () => (await fetch('/api/does-not-exist')).status);
	expect(api).toBe(404);
});

/**
 * The app's own files are in the browser, so a screen never opened yet opens
 * offline (copied from words.e2e.ts, whose helper this file must not import).
 */
const keptForOffline = (page: Page) =>
	expect
		.poll(
			() =>
				page.evaluate(async () => {
					const own = (await (await fetch('/server/files.json')).json()) as string[];
					for (const name of await caches.keys()) {
						if (!name.startsWith('tsundoku-shell-')) continue;
						const there = new Set(
							(await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)
						);
						if (own.every((f) => there.has(f))) return true;
					}
					return false;
				}),
			{ timeout: 120_000 }
		)
		.toBe(true);

test('offline, a no-store read of the tab’s own server is answered by it, and the host’s version is not', async ({
	page,
	context
}) => {
	// No route in this file: while a context routes, Firefox sends the page's own
	// requests past the service worker, and the case would pass or fail for that.
	await open(page);
	await keptForOffline(page);
	await context.setOffline(true);
	expect(await page.evaluate(() => navigator.onLine)).toBe(false);
	/** The page's own fetch (web/keepalive.js over it), as a screen asks: its status, or that it was refused. */
	const ask = (path: string, method = 'GET') =>
		page.evaluate(
			([p, m]) =>
				fetch(p, { cache: 'no-store', method: m }).then(
					(r) => r.status,
					(e: Error) => `refused: ${e.name}`
				),
			[path, method] as const
		);
	// SAVE THIS LIBRARY's progress, for a save nobody made: the tab's server says so.
	expect(await ask(`/api/library-file/${'0'.repeat(32)}?got=0`)).toBe(404);
	expect(await ask(`/api/library-file/${'0'.repeat(32)}`, 'HEAD')).toBe(404);
	// Updates are off in a tab, and the TV block is not drawn: answered all the same.
	expect(await ask('/api/updates')).toBe(404);
	expect(await ask('/settings/tv')).toBe(200);
	// The build's version is the host's, and no-store keeps the HTTP cache from answering it.
	expect(await ask('/_app/version.json')).toMatch(/^refused: /);
});

test('with no engine in the build, the tab says so and the library works without it', async ({
	page
}) => {
	test.skip(
		!!process.env.TSUNDOKU_ENGINE_JAR,
		'this build has an engine (web/tests/install.e2e.ts)'
	);
	await open(page);
	// test:web builds without TSUNDOKU_ENGINE_JAR (doc/WEB-EDITION.md, "The engine").
	await expect(page.locator('html')).toHaveAttribute('data-web-engine', 'off');
	await expect(page.getByRole('link', { name: '+ NEW SHELF' })).toBeVisible();
	// And the jar's address is not answered with the app's page, nor kept as a jar.
	const jar = await page.evaluate(async () => {
		const r = await fetch('/engine/engine-browser.jar', { headers: { range: 'bytes=0-0' } });
		return r.status;
	});
	expect(jar).toBe(404);
});

// ---- the edition's rules, where they are used ------------------------------

test('BROWSE, SETTINGS and HELP say what is true in a tab', async ({ page }) => {
	// BROWSE with nothing installed: plugins work here, so the novels' row says no NOT YET.
	await open(page, '/browse');
	await expect(page.locator('.hold', { hasText: 'NOVELS' })).toHaveText(
		/^\s*NOVELS\s*AN LNREADER PLUGIN REPOSITORY\s*$/
	);
	// A default is the library's: a tab's library has one device.
	await open(page, '/settings');
	await expect(page.getByText('DEFAULT · FOR THE LIBRARY').first()).toBeVisible();
	await expect(page.getByText('DEFAULT · EVERY DEVICE')).toHaveCount(0);
	// So is a value kept for every device: the scope cells and the legend say the library.
	await expect(page.getByText('FOR THE LIBRARY', { exact: true }).first()).toBeVisible();
	await expect(page.getByText('ALL DEVICES', { exact: true })).toHaveCount(0);
	// The legend, drawn under 1024px wide, names the word the rows draw.
	await page.setViewportSize({ width: 800, height: 900 });
	await expect(page.locator('.legend .lg-a').first()).toHaveText('FOR THE LIBRARY');
	await page.setViewportSize({ width: 1440, height: 900 });
	// YOUR PHONE is a computer's, and the queue is the tab's.
	await open(page, '/help/phone');
	await expect(page.locator('.not-here .a')).toHaveText(
		'NOT IN A TAB · THIS LIBRARY LIVES IN THIS BROWSER'
	);
	await open(page, '/help/downloading');
	await expect(page.getByText(/^Downloads run in this browser/)).toBeVisible();
	await expect(page.getByText(/^Downloads run on the computer/)).toHaveCount(0);
});

/** A comic of two plain pages, copied in by OPEN FILES: the series screen it lands on. */
async function aComic(page: Page): Promise<string> {
	const pages = await Promise.all(
		[1, 2].map((n) =>
			sharp({
				create: { width: 300, height: 450, channels: 3, background: { r: 60 * n, g: 90, b: 160 } }
			})
				.png()
				.toBuffer()
		)
	);
	const file = join(scratch, 'Kite Ledger Ch. 1.cbz');
	writeFileSync(file, zip(pages.map((data, i) => ({ name: `00${i + 1}.png`, data }))));
	await open(page);
	await page.locator('[data-open-files]').setInputFiles(file);
	await expect(page.getByText(/✓ 1 SERIES/)).toBeVisible({ timeout: 120_000 });
	await open(page, '/?shelf=all');
	await page.locator('.grid .tile:visible', { hasText: 'Kite Ledger' }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	return new URL(page.url()).pathname;
}

test('nothing reads a page’s words in a tab: no OCR row, and ?/ocr is refused', async ({
	page
}) => {
	test.setTimeout(240_000);
	const series = await aComic(page);
	// The series screen draws no OCR row where no edition but the self-hosted one runs it.
	await expect(page.locator('.panel-col').getByText('Kite Ledger').first()).toBeVisible();
	await expect(page.locator('.ocr-row')).toHaveCount(0);
	const asked = await page.evaluate(
		(at) =>
			fetch(`${at}?/ocr`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'x-sveltekit-action': 'true'
				},
				body: ''
			}).then((r) => r.json()),
		series
	);
	expect(asked).toMatchObject({ type: 'failure', status: 400 });
	expect(JSON.stringify(asked)).toContain('nothing here reads pages');
});

test('the end page’s DELETE says nothing of files the tab never downloaded', async ({ page }) => {
	test.setTimeout(240_000);
	await aComic(page);
	await page.locator('a[href^="/read/"]:visible').first().click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const end = page.locator('[data-end-page]');
	await expect(async () => {
		await page.keyboard.press('PageDown');
		await expect(end).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 60_000 });
	await end.getByRole('button', { name: 'DELETE', exact: true }).click();
	const sheet = page.locator('[data-end-sheet]').getByRole('dialog');
	await expect(sheet).toContainText('DELETE KITE LEDGER?');
	await expect(sheet).toContainText('ITS READING HISTORY GOES WITH IT.');
	// The copied-in CBZ is not one this edition downloaded (`erases` is false), so
	// no line of files: neither the workstation's trash nor this device's erasing.
	// The other branch, a chapter the tab downloaded, is downloads.e2e.ts' 'the end
	// page’s DELETE says nothing of files until the tab downloads a chapter, then
	// that they are erased'.
	await expect(sheet).not.toContainText('FILES');
});

/**
 * The next POST to an action whose URL ends in [action] gets the relay's own
 * answer for a server that went with its tab (`lostAnswer`), as the GroupSheet
 * case in words.e2e.ts does; the post itself never reaches the server.
 */
async function loseNext(page: Page, action: string) {
	const lost = lostAnswer(
		new Request(`http://x/series/1${action}`, {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body: ''
		})
	);
	await page.evaluate(
		({ action, body, status, type }) => {
			const real = window.fetch;
			window.fetch = (input, init) => {
				if (init?.method !== 'POST' || !String(input).endsWith(action)) return real(input, init);
				window.fetch = real;
				return Promise.resolve(new Response(body, { status, headers: { 'content-type': type } }));
			};
		},
		{
			action,
			body: await lost.text(),
			status: lost.status,
			type: lost.headers.get('content-type')!
		}
	);
}

test('the end page’s UNHIDE and DELETE lost with the tab are not denied', async ({ page }) => {
	test.setTimeout(240_000);
	const series = await aComic(page);
	// Hidden, and read under reveal, so the end page offers UNHIDE beside DELETE.
	await page.getByRole('button', { name: 'HIDE', exact: true }).first().click();
	await expect(page).not.toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
	await open(page, '/search');
	await page.getByRole('searchbox').fill('/reveal');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
	await open(page, series);
	await page.locator('a[href^="/read/"]:visible').first().click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const end = page.locator('[data-end-page]');
	await expect(async () => {
		await page.keyboard.press('PageDown');
		await expect(end).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 60_000 });
	const said = end.locator('.lib-err');
	const unsure = 'THE CHANGE IS NOT CONFIRMED · TSUNDOKU DID NOT ANSWER';

	await loseNext(page, '?/hide');
	await end.getByRole('button', { name: 'UNHIDE', exact: true }).click();
	await expect(said).toHaveText(unsure);
	await expect(end).not.toContainText('THE SERIES CHANGED');

	await loseNext(page, '?/delete');
	await end.getByRole('button', { name: 'DELETE', exact: true }).click();
	const sheet = page.locator('[data-end-sheet]').getByRole('dialog');
	await sheet.locator('button.go').click();
	await expect(sheet).toHaveCount(0);
	await expect(said).toHaveText(unsure);
	await expect(end).not.toContainText('COULD NOT SAVE');
});

test('the search’s selection bar does not deny a FAV lost with the tab', async ({ page }) => {
	test.setTimeout(240_000);
	await aComic(page);
	await open(page, '/search?q=Kite');
	await expect(page.locator('.hits .hit').first()).toBeVisible();
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await page.locator('.hits .hit', { hasText: 'Kite Ledger' }).first().click();
	await loseNext(page, '/?/bulk');
	await page.getByRole('button', { name: 'FAV', exact: true }).click();
	const said = page.locator('.fold-refused');
	await expect(said).toHaveText('THE CHANGE IS NOT CONFIRMED · TSUNDOKU DID NOT ANSWER');
	await expect(page.getByText('NOT DONE', { exact: true })).toHaveCount(0);
});

test('SAVE CLIP is a plain link to the clip as kept: no MP4 is made in a tab', async ({ page }) => {
	test.setTimeout(240_000);
	// A library a computer saved, its clip with it (the sample's clip, a made-up MKV).
	const area = join(scratch, `area-${test.info().project.name}`);
	mkdirSync(area, { recursive: true });
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	sampleLibrary(db, { hidden: false, area });
	const bytes = Buffer.from(
		await new Response(
			saveLibrary(db, {
				mode: 'all',
				pictures: true,
				area: highlightsArea({ HIGHLIGHTS_DIR: area }),
				by: { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 }
			})
		).arrayBuffer()
	);
	await open(page, '/import');
	await page.getByLabel('The backup file').setInputFiles({
		name: 'tsundoku-made-up-2026-03-03.tsundoku',
		mimeType: 'application/octet-stream',
		buffer: bytes
	});
	await page.getByRole('button', { name: /^OPEN [\d,]+ SERIES →$/ }).click({ timeout: 60_000 });
	await expect(page.getByText(/series opened into this library\.$/)).toBeVisible({
		timeout: 120_000
	});

	await open(page, '/highlights');
	await page.locator('a[href*="open="]', { hasText: 'Lamps Over Water' }).first().click();
	await expect(page).toHaveURL(/[?&]open=\d+/);
	const save = page.getByRole('link', { name: 'SAVE CLIP' });
	await expect(save).toHaveAttribute('download', '');
	await expect(page.getByRole('button', { name: 'SAVE CLIP' })).toHaveCount(0);
	const saved = page.waitForEvent('download');
	await save.click();
	const download = await saved;
	expect(readFileSync((await download.path())!)).toEqual(readFileSync(join(area, 'clips/3.mkv')));
});
