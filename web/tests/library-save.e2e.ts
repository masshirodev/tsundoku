/**
 * SAVE THIS LIBRARY where the server is in the tab (doc/LIBRARY-FILE.md, "Each
 * edition's way out"): the real download in Chromium and Firefox, CANCEL really
 * ending the server's work, a takeover while a file is half made; and THIS PHONE,
 * whose file goes through the app.
 *
 * The app is stood in for, in the page, as web/app-bridge.js sees it, and keeps
 * the pieces it is sent so that Node reads the file back. It differs from
 * LibrarySave.kt in that its sheet answers what a case says, at once, and it
 * writes to no disk: the order of pieces, the cache and the sheet itself are
 * LibrarySaveTest.kt's and a person's (doc/ANDROID.md, "Saving the library").
 *
 * Every series is invented. Nothing is asked of another site.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { backup } from '../../tests/helpers/mihon-fixture';
import { fromBlob } from '../../src/lib/library-file/container.ts';
import { openLibraryFile } from '../../src/lib/library-file/read.ts';

/**
 * A backup of invented series beside the fixture's, the first chapter of each
 * read. `heavy`, a word
 * for their titles: sixty chapters each, whose names are long and don't deflate.
 */
function file(count: number, heavy: string): Buffer {
	const name = (n: number) =>
		heavy ? `Chapter ${n}: ${randomBytes(2_850).toString('base64')}` : `Chapter ${n}`;
	const more = Array.from({ length: count }, (_, i) => [
		[1, 2131019126180322627n],
		[2, `/series/lantern-${heavy}${i}`],
		[3, `Paper Lantern ${heavy}${String(i).padStart(4, '0')}`],
		...Array.from({ length: heavy ? 60 : 2 }, (_, c) => [
			16,
			[
				[1, `/chapters/lantern-${heavy}${i}-${c}`],
				[2, name(c + 1)],
				[9, { f32: c + 1 }],
				[4, c === 0]
			]
		]),
		[100, true]
	]);
	return gzipSync(backup([], more as never));
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
		timeout: 120_000
	});
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}
async function library(
	context: BrowserContext,
	page: Page,
	baseURL: string,
	count: number,
	heavy = ''
) {
	const origin = new URL(baseURL).origin;
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);
	await open(page, '/import');
	await page.getByLabel('The backup file').setInputFiles({
		name: 'app.mihon_2026-11-02_03-14.tachibk',
		mimeType: 'application/octet-stream',
		buffer: file(count, heavy)
	});
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 120_000 });
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 300_000
	});
}
const go = (page: Page) => page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ });
const heading = (page: Page, name: string | RegExp) =>
	page.getByRole('heading', { level: 1, name });
const row = (page: Page) => page.locator('[data-row="save"]');
const read = async (bytes: Buffer) =>
	(await openLibraryFile(fromBlob(new Blob([new Uint8Array(bytes)])), {})).checked();

test.describe.configure({ timeout: 300_000 });
/** The server starts with each page here, and beside the other workers a save waits for it. */
const SOON = { timeout: 60_000 };

test('SETTINGS’ row, under KEPT and CLEARED BY, to a file on disk and back', async ({
	context,
	page,
	baseURL,
	browserName
}) => {
	await library(context, page, baseURL!, 30);
	await open(page, '/settings');
	await expect(row(page)).toContainText(/NEVER SAVED · \d+ SERIES · ABOUT [\d.]+ KB/);
	await expect(row(page)).toContainText('THE FILE GOES TO THIS BROWSER’S DOWNLOADS');
	await expect(page.locator('[data-row="nightly"]')).toHaveCount(0);
	await expect(page.locator('[data-row="kept"]')).toBeVisible();
	const rows = await page
		.locator('#s-library [data-row]')
		.evaluateAll((all) => all.map((e) => e.getAttribute('data-row')));
	expect(rows.slice(0, 4)).toEqual(['books-open-in', 'kept', 'cleared', 'save']);
	await row(page).getByRole('link').click();
	await expect(page.getByText('NAMED FOR THIS BROWSER AND TODAY')).toBeVisible();
	const [download] = await Promise.all([page.waitForEvent('download'), go(page).click()]);
	expect(download.suggestedFilename()).toMatch(
		new RegExp(
			`^tsundoku-web-${browserName === 'firefox' ? 'firefox' : 'chrome'}-\\d{4}-\\d\\d-\\d\\d\\.tsundoku$`
		)
	);
	const { counts, manifest } = await read(readFileSync(await download.path()));
	expect(manifest.edition).toBe('web');
	expect(counts.series).toBeGreaterThanOrEqual(30);
	await expect(heading(page, 'Saved.')).toBeFocused(SOON);
	await expect(page.locator('.file')).toContainText('IN THIS BROWSER’S DOWNLOADS');
	await page.getByRole('link', { name: 'BACK TO SETTINGS' }).click();
	await expect(row(page)).toContainText(
		`${counts.series} SERIES · ${download.suggestedFilename()}`
	);
});

/**
 * Holds the page's reading of the file after its first piece, so that it is still
 * being made while a case looks, until `letGo` lets it read on at its own pace.
 */
const letGo = (page: Page) =>
	page.evaluate(() => (window as unknown as { __letGo: () => void }).__letGo());
const held = (page: Page) =>
	page.addInitScript(() => {
		const real = window.fetch;
		const held = new Promise<void>((go) => Object.assign(window, { __letGo: go }));
		window.fetch = async (input, init) => {
			const res = await real(input, init);
			if (init?.method !== 'POST' || String(input) !== '/api/library-file') return res;
			const reader = res.body!.getReader();
			let first = true;
			return new Response(
				new ReadableStream({
					async pull(c) {
						if (!first) await held;
						first = false;
						const { done, value } = await reader.read();
						if (done) c.close();
						else c.enqueue(value);
					}
				}),
				{ status: res.status, headers: res.headers }
			);
		};
	});
/** The id of the page's save, from what it asks. */
function follows(page: Page) {
	const seen = { id: '' };
	page.on('request', (r) => {
		const m = /library-file\/([0-9a-f]{32})/.exec(r.url());
		if (m) seen.id = m[1];
	});
	return seen;
}
const progress = (page: Page, id: string) =>
	page.evaluate(async (i) => {
		const r = await fetch(`/api/library-file/${i}`);
		return r.ok ? ((await r.json()) as { state: string; series: number; bytes: number }) : null;
	}, id);

// About 11 MB of file, in two backups. The server makes 8 MB past what the page has and waits, so
// with the page held it is still being made, however fast the machine.
test('a file half made: CANCEL and leaving end the work, and a takeover saves nothing', async ({
	context,
	page,
	baseURL
}) => {
	// Two imports of megabytes into a tab, which are most of it.
	test.setTimeout(900_000);
	await held(page);
	for (const batch of ['One ', 'Two ']) await library(context, page, baseURL!, 34, batch);
	const save = follows(page);
	for (const leave of ['cancel', 'back'] as const) {
		await open(page, '/settings');
		await row(page).getByRole('link').click();
		await go(page).click();
		await expect(heading(page, 'Making the file.')).toBeFocused();
		await expect.poll(() => save.id).not.toBe('');
		if (leave === 'cancel') await page.getByRole('button', { name: 'CANCEL' }).click();
		else {
			// Waiting for the page: it made what it may, and no more.
			await expect
				.poll(async () => (await progress(page, save.id))!.bytes, { timeout: 60_000 })
				.toBeGreaterThanOrEqual(8 * 1024 * 1024);
			expect((await progress(page, save.id))!.state).toBe('making');
			await page.evaluate(() => history.back());
			await expect(page).toHaveURL(/\/settings$/);
		}
		await expect.poll(async () => (await progress(page, save.id))!.state).toBe('stopped');
		// It ends the block it was on, a megabyte at most; then nothing more is read for
		// it, however long it is left.
		await page.waitForTimeout(2_000);
		const at = (await progress(page, save.id))!;
		expect(at.series).toBeLessThan(68);
		await page.waitForTimeout(2_000);
		expect(await progress(page, save.id)).toEqual(at);
		save.id = '';
	}

	// The tab with the server goes while another's file is half made.
	const other = await context.newPage();
	await held(other);
	const asked = follows(other);
	await open(other, '/settings/save');
	await go(other).click();
	await expect.poll(() => asked.id).not.toBe('');
	await expect
		.poll(async () => (await progress(other, asked.id))!.bytes, { timeout: 60_000 })
		.toBeGreaterThanOrEqual(8 * 1024 * 1024);
	expect((await progress(other, asked.id))!.state).toBe('making');
	await page.close();
	await letGo(other);
	await expect(other.getByText('THE FILE WASN’T MADE WHOLE')).toBeVisible({ timeout: 90_000 });
	await expect(other.getByText('NO FILE WAS LEFT')).toBeVisible();
	await open(other, '/settings');
	await expect(row(other)).toContainText('NEVER SAVED');

	// The new tab's server makes it whole, with nothing held: the largest saved in a tab here.
	const third = await context.newPage();
	await open(third, '/settings/save');
	const [download] = await Promise.all([
		third.waitForEvent('download', { timeout: 120_000 }),
		go(third).click()
	]);
	const bytes = readFileSync(await download.path());
	expect(bytes.length).toBeGreaterThan(10_000_000);
	expect((await read(bytes)).counts.series).toBeGreaterThan(68);
});

test.describe('on THIS PHONE', () => {
	test.skip(
		({ browserName }) => browserName !== 'chromium',
		"the phone app's WebView is a Chromium"
	);
	test.use({ viewport: { width: 412, height: 915 } });

	/** The app's process: what it was sent, and what its sheet answers. */
	function theApp() {
		const app = {
			model: 'Pixel 8',
			free: 41_000_000_000,
			sheet: 'SAVED\ndownloads\n',
			pieces: [] as Buffer[],
			whole: null as Buffer | null,
			sheets: [] as string[],
			ops: [] as string[],
			/** Set to hold the sheet open until it is called. */
			answer: null as ((said: string) => void) | null,
			hold: false,
			/** A provider that gives the file no name. */
			nameless: false,
			async call(op: string, args: string[]): Promise<string> {
				if (!op.startsWith('save-')) return 'ERR nothing in this test';
				app.ops.push(op);
				switch (op) {
					case 'save-about':
						return JSON.stringify({ model: app.model, free: app.free });
					case 'save-begin':
						app.pieces = [];
						app.whole = null;
						return 'OK\nthe-save';
					case 'save-piece':
						if (args[0] !== 'the-save' || Number(args[1]) !== app.pieces.length)
							return 'ERR out of order';
						app.pieces.push(Buffer.from(args[2], 'base64'));
						return 'OK';
					case 'save-done':
						if (Number(args[1]) !== app.pieces.length) return 'ERR out of order';
						app.whole = Buffer.concat(app.pieces);
						return 'OK';
					case 'save-sheet': {
						app.sheets.push(args[1]);
						if (app.hold) return new Promise((r) => (app.answer = r));
						return app.sheet.startsWith('SAVED') && !app.nameless ? app.sheet + args[1] : app.sheet;
					}
					default:
						return 'OK';
				}
			}
		};
		return app;
	}
	async function inTheApp(context: BrowserContext, app: ReturnType<typeof theApp>) {
		await context.exposeBinding('__appSays', (_s, op: string, args: string[]) =>
			app.call(op, args)
		);
		await context.addInitScript(() => {
			const w = window as unknown as {
				__appSays: (op: string, args: string[]) => Promise<string>;
			};
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const [id, op, ...args] = text.split('\u0001');
					void w
						.__appSays(op, args)
						.then((said) => port.onmessage?.({ data: `${id}\u0001${said}` }));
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
	}

	test('the sheet, saved under the phone’s model, and the row after it', async ({
		context,
		page,
		baseURL
	}) => {
		const app = theApp();
		app.hold = true;
		await inTheApp(context, app);
		await library(context, page, baseURL!, 12);
		let downloads = 0;
		page.on('download', () => downloads++);
		await open(page, '/settings');
		await expect(row(page)).toContainText('UNINSTALLING THE APP DELETES THE LIBRARY ON THIS PHONE');
		await expect(row(page)).toContainText('ANDROID ASKS WHERE IT GOES');
		await row(page).getByRole('link').click();
		await expect(page.locator('.file .a')).toHaveText(
			/^tsundoku-pixel-8-\d{4}-\d\d-\d\d\.tsundoku$/
		);
		await go(page).click();
		await expect(heading(page, 'Choose where it goes.')).toBeFocused(SOON);
		await expect(page.getByText('CLOSING THE SHEET SAVES NOTHING')).toBeVisible();
		await expect.poll(() => app.answer !== null).toBe(true);
		const [name] = app.sheets;
		expect(name).toMatch(/^tsundoku-pixel-8-/);
		// Android found one of that name there already.
		const really = name.replace('.tsundoku', ' (1).tsundoku');
		app.answer!(`SAVED\ndownloads\n${really}`);
		await expect(heading(page, 'Saved.')).toBeFocused(SOON);
		await expect(page.locator('.file')).toContainText(really);
		await expect(page.locator('.file')).toContainText('TO DOWNLOADS');
		const { manifest, counts } = await read(app.whole!);
		expect(manifest).toMatchObject({ edition: 'local', install: 'Pixel 8' });
		expect(counts.series).toBeGreaterThanOrEqual(12);
		expect(downloads).toBe(0);
		await page.getByRole('link', { name: 'BACK TO SETTINGS' }).click();
		await expect(row(page)).toContainText(really);

		// Somewhere that isn't Android's downloads is not named.
		app.hold = false;
		app.sheet = 'SAVED\n\n';
		await open(page, '/settings/save');
		await go(page).click();
		await expect(heading(page, 'Saved.')).toBeVisible(SOON);
		await expect(page.locator('.file')).not.toContainText('DOWNLOADS');

		// Nor does a place that gives no name leave the file without one.
		app.nameless = true;
		await open(page, '/settings/save');
		await go(page).click();
		await expect(heading(page, 'Saved.')).toBeVisible(SOON);
		const asked = app.sheets.at(-1)!;
		await expect(page.locator('.file')).toContainText(asked);
		await open(page, '/settings');
		await expect(row(page)).toContainText(asked);
	});

	test('closed, no room, nobody to ask, a file left behind or an earlier one lost: nothing is called saved', async ({
		context,
		page,
		baseURL
	}) => {
		const app = theApp();
		await inTheApp(context, app);
		await library(context, page, baseURL!, 12);
		for (const [sheet, says, left] of [
			['CLOSED', 'ANDROID’S SHEET WAS CLOSED', 'NO FILE WAS PUT ANYWHERE'],
			['FULL', 'THERE IS NO ROOM FOR THE FILE', 'NO FILE WAS LEFT'],
			['FULL\nleft', 'THERE IS NO ROOM FOR THE FILE', 'PART OF THE FILE MAY STILL BE THERE'],
			['NOBODY', 'NO APP HERE CAN KEEP A FILE', 'NO FILE WAS LEFT'],
			['ERR SecurityException', 'THE FILE COULDN’T BE WRITTEN THERE', 'NO FILE WAS LEFT']
		]) {
			app.sheet = sheet;
			app.free = 120_000_000;
			await open(page, '/settings/save');
			await go(page).click();
			await expect(page.getByText(says)).toBeVisible(SOON);
			await expect(page.getByText(left)).toBeVisible();
			await expect(page.getByText('NOTHING CHANGED', { exact: true })).toBeVisible();
			await expect(page.getByText('THE EARLIER FILE IS GONE')).toHaveCount(0);
			if (sheet === 'FULL') await expect(page.getByText('120 MB IS FREE')).toBeVisible();
			await open(page, '/settings');
			await expect(row(page)).toContainText('NEVER SAVED');
		}
		// The person chose an earlier file, and the app wrote over it before failing: that
		// file is lost, which NOTHING CHANGED would deny. The library itself is as it was.
		for (const [sheet, left] of [
			['ERR IOException\ngone', 'NO FILE WAS LEFT · THE LIBRARY IS AS IT WAS'],
			[
				'FULL\nleft\ngone',
				'PART OF THE FILE MAY STILL BE THERE · DELETE IT · THE LIBRARY IS AS IT WAS'
			]
		]) {
			app.sheet = sheet;
			await open(page, '/settings/save');
			await go(page).click();
			await expect(page.getByText('THE EARLIER FILE IS GONE', { exact: true })).toBeVisible(SOON);
			await expect(page.getByText('NOTHING CHANGED')).toHaveCount(0);
			await expect(page.locator('.fail')).toContainText(left);
			await open(page, '/settings');
			await expect(row(page)).toContainText('NEVER SAVED');
		}
		// And SAVE AGAIN after a closed sheet is a whole new file.
		app.sheet = 'CLOSED';
		await open(page, '/settings/save');
		await go(page).click();
		await expect(page.getByText('ANDROID’S SHEET WAS CLOSED')).toBeVisible(SOON);
		app.sheet = 'SAVED\ndownloads\n';
		await page.getByRole('button', { name: 'SAVE AGAIN →' }).click();
		await expect(heading(page, 'Saved.')).toBeVisible(SOON);
		expect((await read(app.whole!)).counts.series).toBeGreaterThanOrEqual(12);
	});

	test('SAVE A REPORT goes through the app’s sheet too, where a download would do nothing', async ({
		context,
		page
	}) => {
		const app = theApp();
		await inTheApp(context, app);
		let downloads = 0;
		page.on('download', () => downloads++);
		await open(page, '/settings');
		await page.locator('a[href="/api/report"][download]').click();
		await expect.poll(() => app.sheets.length, SOON).toBe(1);
		expect(app.sheets[0]).toMatch(/^tsundoku-report-\d{4}-\d\d-\d\d\.txt$/);
		expect(app.ops).toEqual(['save-begin', 'save-piece', 'save-done', 'save-sheet']);
		expect(app.whole!.toString('utf8')).toContain('tsundoku');
		await expect(page).toHaveURL(/\/settings$/);
		expect(downloads).toBe(0);
	});

	test('an app that has no such calls: not saved, and the name stays a phone’s', async ({
		context,
		page,
		baseURL
	}) => {
		const app = theApp();
		app.call = async () => '';
		await inTheApp(context, app);
		await library(context, page, baseURL!, 12);
		await open(page, '/settings/save');
		await expect(page.locator('.file .a')).toHaveText(/^tsundoku-phone-/);
		await go(page).click();
		await expect(page.getByText('THE FILE COULDN’T BE WRITTEN THERE')).toBeVisible(SOON);
	});
});
