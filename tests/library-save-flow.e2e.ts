/**
 * SAVE THIS LIBRARY on the built self-hosted app (doc/LIBRARY-FILE.md, "The
 * screen"): from SETTINGS' row to a file on disk, read back here; the row after
 * it; hidden series put in and left out; a password; CANCEL; the TV, the phone
 * app, and every width it is drawn at, from the keyboard alone too. Saving
 * writes a setting, so it seeds and serves databases of its own on free ports,
 * once, in tablet-portrait: each case sets the width it draws.
 */
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { E2E_TOKEN } from '../playwright.config';
import { fromBlob } from '../src/lib/library-file/container.ts';
import { openLibraryFile } from '../src/lib/library-file/read.ts';
import { climb } from '../src/lib/server/db.ts';
import { pictureBytes, sampleLibrary } from '../src/lib/server/library-file/sample.ts';
import { stamp } from '../src/lib/backup/retention.ts';
import { expect, test, waitsForHydration } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { revealOn } from './helpers/reveal';

// In order and in one worker, but a red hides none after it: the next starts on a world of its own.
test.describe.configure({ mode: 'default', timeout: 90_000 });

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});

const scratch = join(tmpdir(), `tsundoku-e2e-library-save-${process.pid}`);
type Install = { base: string; home: string; db: string; server: ChildProcess | null };
const install = (name: string, port: number): Install => ({
	base: `http://localhost:${port}`,
	home: join(scratch, name),
	db: join(scratch, name, 'library.sqlite'),
	server: null
});
/** The seed's library, more than 20 series; then the same small one with and without its hidden half. */
const main = install('main', await freePort());
const withThem = install('with', await freePort());
const without = install('without', await freePort());
/** One whose only pictures are the covers somebody chose. */
const coversOnly = install('covers', await freePort());
/** A picture so a save takes long enough to be stopped, and the choice has a size. */
const PICTURE = 60 * 1024 * 1024;

async function serve(at: Install, fill: (db: Database.Database) => void) {
	mkdirSync(join(at.home, 'highlights', 'pages'), { recursive: true });
	mkdirSync(join(at.home, 'backups'), { recursive: true });
	mkdirSync(join(at.home, 'empty'), { recursive: true });
	const db = new Database(at.db);
	db.pragma('journal_mode = WAL');
	if (db.pragma('user_version', { simple: true }) === 0) climb(db);
	fill(db);
	db.close();
	await startPreview(
		() =>
			(at.server = spawnPreview(new URL(at.base).port, {
				...process.env,
				DATABASE_PATH: at.db,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off',
				TSUNDOKU_HOME: at.home,
				LIBRARY_ROOT: join(at.home, 'empty'),
				HIGHLIGHTS_DIR: join(at.home, 'highlights'),
				BACKUP_DIR: join(at.home, 'backups')
			})),
		at.base,
		`the library-save ${basename(at.home)} preview`
	);
}

test.beforeAll(async () => {
	test.setTimeout(180_000);
	rmSync(scratch, { recursive: true, force: true });
	mkdirSync(main.home, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: main.db, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const night = new Date();
	night.setHours(night.getHours() - 5);
	const before = new Date(night.getTime() - 24 * 3_600_000);
	await Promise.all([
		serve(main, (db) => {
			writeFileSync(join(main.home, 'highlights/pages/big.webp'), Buffer.alloc(PICTURE, 7));
			const id = db.prepare(`SELECT id FROM series WHERE hidden = 0 LIMIT 1`).pluck().get();
			db.prepare(
				`INSERT INTO highlights (series_id, kind, series_kind, series_title, made_at, number, copy_path, copy_bytes)
				VALUES (?, 'page', 'manga', 'x', 1, 901, 'pages/big.webp', ?)`
			).run(id, PICTURE);
			for (const at of [night, before])
				writeFileSync(join(main.home, 'backups', `library-${stamp(at)}.sqlite`), '');
		}),
		serve(withThem, (db) => {
			const area = join(withThem.home, 'highlights');
			sampleLibrary(db, { hidden: true, area });
			// The sample has a fingerprint on it, which /reveal would ask for.
			db.prepare(`DELETE FROM unlock_credentials`).run();
			const gone = db.prepare(`SELECT id FROM series WHERE hidden = 1`).pluck().all() as number[];
			writeFileSync(join(area, 'pages/secret.webp'), pictureBytes(5, 900_000));
			db.prepare(
				`INSERT INTO highlights (series_id, kind, series_kind, series_title, made_at, number, hidden, copy_path, copy_bytes)
				VALUES (?, 'page', 'manga', 'x', 1, 7, 1, 'pages/secret.webp', 900000)`
			).run(gone[0]);
			for (const s of gone)
				db.prepare(
					`UPDATE entries SET bytes = 70000000, available = 1, read_at = 5 WHERE series_id = ?`
				).run(s);
		}),
		serve(without, (db) =>
			sampleLibrary(db, { hidden: false, area: join(without.home, 'highlights') })
		),
		serve(coversOnly, (db) => {
			sampleLibrary(db, { hidden: false, covers: join(coversOnly.home, 'cover-pictures') });
			db.prepare(`DELETE FROM highlights`).run();
		})
	]);
});

test.afterAll(async () => {
	for (const at of [main, withThem, without, coversOnly]) {
		await stopPreview(at.server);
		at.server = null;
	}
	rmSync(scratch, { recursive: true, force: true });
});

const saveRow = (page: Page) => page.locator('[data-row="save"]');
const heading = (page: Page, name: string | RegExp) =>
	page.getByRole('heading', { level: 1, name });
const go = (page: Page) => page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ });

/** What a download holds, read by the reader itself. */
async function read(path: string, password?: string) {
	const library = await openLibraryFile(fromBlob(new Blob([readFileSync(path)])), { password });
	return library.checked();
}
async function pressed(page: Page, button: Locator) {
	const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
	return { name: download.suggestedFilename(), path: await download.path() };
}
/** Nothing is wider than the window, and nothing than the box it is in. */
async function fits(page: Page) {
	expect(
		await page.evaluate(() => {
			const wide = document.documentElement.scrollWidth - innerWidth;
			const out = [...document.querySelectorAll<HTMLElement>('.save *, [data-row="save"] *')]
				.filter((e) => e.offsetParent !== null && !e.closest('.sr, .s'))
				.filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5)
				.map((e) => e.className);
			return { wide, out };
		})
	).toEqual({ wide: 0, out: [] });
}

test.describe('the seed’s library', () => {
	test.use({ baseURL: main.base });

	// First, while it was never saved: more than 20 series, and no row anywhere.
	test('a computer’s library is never reminded about, at any width nor on its TV', async ({
		page,
		browser
	}) => {
		const none = async (on: Page, width: number) => {
			await on.goto('/');
			const wide =
				width >= 1024 && (await on.evaluate(() => matchMedia('(pointer: fine)').matches));
			if (!wide) await on.getByRole('button', { name: 'MORE', exact: true }).click();
			await expect(
				on.locator(
					wide ? '.side-foot a[href="/import/log"]' : '[role="dialog"] a[href="/import/log"]'
				)
			).toBeVisible();
			await expect(on.locator('[data-remind]')).toHaveCount(0);
		};
		for (const [width, height] of [
			[1440, 900],
			[800, 1280],
			[1280, 800],
			[412, 915],
			[360, 780]
		]) {
			await page.setViewportSize({ width, height });
			await none(page, width);
		}
		const context = await browser.newContext({
			baseURL: main.base,
			userAgent: 'Mozilla/5.0 TsundokuTV/1.0',
			storageState: test.info().project.use.storageState,
			viewport: { width: 960, height: 540 }
		});
		// A page of its own making waits for nothing unless told to.
		await none(waitsForHydration(await context.newPage()), 960);
		await context.close();
		expect(
			(await page.request.post('/api/library-file/reminder', { data: { act: 'stop' } })).status()
		).toBe(404);
		await page.goto('/settings');
		await expect(saveRow(page)).toContainText('NEVER SAVED');
		await expect(saveRow(page)).not.toContainText(/REMIND/);
	});

	test('SETTINGS’ row, the screen, the file on disk, and the row after it', async ({ page }) => {
		await page.goto('/settings');
		await expect(saveRow(page)).toContainText('NEVER SAVED');
		await expect(saveRow(page)).toContainText('WITH HIGHLIGHTS’ PICTURES AND CLIPS');
		await saveRow(page).getByRole('link', { name: 'SAVE TO A FILE →' }).click();
		await expect(page).toHaveURL(/\/settings\/save$/);
		await expect(heading(page, /^\d+ series, and everything read in them\.$/)).toBeVisible();
		const named = await page.locator('.file .a').textContent();
		const { name, path } = await pressed(page, go(page));
		expect(name).toBe(named);
		expect(name).toMatch(/^tsundoku-[a-z0-9-]+-\d{4}-\d\d-\d\d\.tsundoku$/);
		await expect(heading(page, 'Saved.')).toBeFocused();
		const { counts } = await read(path);
		expect(counts.pictures).toBe(1);
		expect(counts.hidden).toBe(0);
		await expect(page.locator('.file')).toContainText(`${counts.series} SERIES`);
		await page.getByRole('link', { name: 'BACK TO SETTINGS' }).click();
		await expect(page).toHaveURL(/\/settings$/);
		await page.reload();
		await expect(saveRow(page)).toContainText(/LAST SAVED \d+ [A-Z]+, \d\d:\d\d/);
		await expect(saveRow(page)).toContainText(`${counts.series} SERIES · ${name}`);
		await expect(saveRow(page)).not.toContainText('HIDDEN');
	});

	test('NIGHTLY COPY sits under it with nothing to press', async ({ page }) => {
		await page.goto('/settings');
		const row = page.locator('[data-row="nightly"]');
		await expect(row).toContainText('The computer copies its database every night');
		await expect(row).toContainText(join(main.home, 'backups'));
		await expect(row.locator('a, button')).toHaveCount(0);
		const labels = await page.locator('#s-library .rows .label').allTextContents();
		expect(labels.slice(0, 4).map((l) => l.trim())).toEqual([
			'BOOKS OPEN IN',
			'SAVE',
			'OPEN A FILE',
			'NIGHTLY COPY'
		]);
	});

	test('reveal on: the choice every number follows, and what the row says of each', async ({
		page,
		context
	}) => {
		await page.goto('/settings/save');
		const shown = Number(await page.locator('.nums b').first().textContent());
		await expect(page.getByRole('radiogroup')).toHaveCount(0);
		await revealOn(context, main.base);
		await page.goto('/settings/save');
		const choice = page.getByRole('radiogroup', { name: /^HIDDEN · \d+ SERIES$/ });
		await expect(choice.getByRole('radio', { name: 'Put them in, hidden' })).toBeChecked();
		const all = Number(await page.locator('.nums b').first().textContent());
		expect(all).toBeGreaterThan(shown);
		await expect(page.getByRole('switch', { name: 'Lock the file' })).toBeVisible();
		await expect(page.getByText('THE FILE WILL HOLD')).toBeVisible();
		const one = await read((await pressed(page, go(page))).path);
		expect(one.counts.series).toBe(all);
		expect(one.counts.hidden).toBe(all - shown);
		await page.goto('/settings');
		await expect(saveRow(page)).toContainText(`${shown} SERIES · ${all - shown} HIDDEN IN IT`);

		await page.goto('/settings/save');
		await choice.getByRole('radio', { name: 'Leave them out' }).click();
		await expect(page.locator('.nums b').first()).toHaveText(String(shown));
		await expect(page.getByText('THE FILE WILL HOLD')).toHaveCount(0);
		const two = await read((await pressed(page, go(page))).path);
		expect(two.counts.hidden).toBe(0);
		expect(two.counts.series).toBe(shown);
		await page.goto('/settings');
		await expect(saveRow(page)).toContainText(`${shown} SERIES · HIDDEN LEFT OUT`);
		// The same file, with reveal off: nothing said.
		await context.clearCookies({ name: 'tsundoku_reveal' });
		await page.reload();
		await expect(saveRow(page)).toContainText(`${shown} SERIES · tsundoku-`);
		await expect(saveRow(page)).not.toContainText('HIDDEN');
	});

	test('a password: off until both match, and it opens the file', async ({ page }) => {
		const bodies: string[] = [];
		page.on('request', (r) => bodies.push(`${r.method()} ${r.url()}`));
		await page.goto('/settings/save');
		await page.getByRole('switch', { name: 'Lock the file with a password' }).click();
		await expect(go(page)).toBeDisabled();
		await page.getByLabel('PASSWORD', { exact: true }).fill('a quiet word');
		await page.getByLabel('ONCE MORE').fill('a quiet wor');
		await expect(page.getByText('THE TWO PASSWORDS ARE DIFFERENT')).toBeVisible();
		await expect(go(page)).toBeDisabled();
		await page.getByLabel('ONCE MORE').fill('a quiet word');
		const { path } = await pressed(page, go(page));
		await expect(read(path)).rejects.toMatchObject({ refusal: { reason: 'locked' } });
		expect((await read(path, 'a quiet word')).counts.pictures).toBe(1);
		expect(bodies.join('\n')).not.toContain('quiet');
		// Sent, and kept nowhere on the page.
		await page.getByRole('button', { name: 'SAVE AGAIN' }).click();
		await expect(page.getByLabel('PASSWORD', { exact: true })).toHaveValue('');
		await expect(go(page)).toBeDisabled();
	});

	test('CANCEL while it is made, and leaving the screen: the server stops, and no file comes', async ({
		page
	}) => {
		let downloads = 0;
		page.on('download', () => downloads++);
		// A slow line, so that the file is still being made when it is stopped.
		const net = await page.context().newCDPSession(page);
		const slow = (bytes: number) =>
			net.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 0,
				downloadThroughput: bytes,
				uploadThroughput: -1
			});
		await net.send('Network.enable');
		const id = { now: '' };
		page.on('request', (r) => {
			const m = /library-file\/([0-9a-f]{32})/.exec(r.url());
			if (m) id.now = m[1];
		});
		const state = async () =>
			((await (await page.request.get(`/api/library-file/${id.now}`)).json()) as { state: string })
				.state;
		for (const leave of [
			() => page.getByRole('button', { name: 'CANCEL' }).click(),
			() => page.getByRole('link', { name: 'SETTINGS' }).first().click(),
			() => page.evaluate(() => history.back())
		]) {
			await page.goto('/settings');
			await saveRow(page).getByRole('link', { name: 'SAVE TO A FILE →' }).click();
			await slow(4 * 1024 * 1024);
			await go(page).click();
			await expect(heading(page, 'Making the file.')).toBeFocused();
			await expect(page.getByText(/\d+ OF \d+ SERIES/)).toBeVisible();
			expect(await state()).toBe('making');
			await leave();
			await expect.poll(state).toBe('stopped');
			await slow(-1);
			await expect(heading(page, 'Making the file.')).toHaveCount(0);
		}
		expect(downloads).toBe(0);
	});

	test('CANCEL once every byte is here, while the browser finishes the file: no download, and nothing called saved', async ({
		page
	}) => {
		let downloads = 0;
		page.on('download', () => downloads++);
		const said: string[] = [];
		page.on('request', (r) => {
			if (r.method() === 'POST' && /library-file\/[0-9a-f]{32}/.test(r.url())) said.push(r.url());
		});
		await page.goto('/settings/save');
		await waitsForHydration(page);
		await page.evaluate(() => {
			const w = window as unknown as { __whole: boolean; __letGo: () => void };
			w.__whole = false;
			const held = new Promise<void>((go) => (w.__letGo = go));
			const real = Response.prototype.blob;
			Response.prototype.blob = async function () {
				const whole = await real.call(this);
				w.__whole = true;
				await held;
				return whole;
			};
		});
		await go(page).click();
		await page.waitForFunction(() => (window as unknown as { __whole: boolean }).__whole);
		await page.getByRole('button', { name: 'CANCEL' }).click();
		await expect(go(page)).toBeVisible();
		await page.evaluate(() => (window as unknown as { __letGo: () => void }).__letGo());
		// A save after it, to its end: were the first still coming, it would have come by now.
		await pressed(page, go(page));
		await expect(heading(page, 'Saved.')).toBeVisible();
		await expect.poll(() => said.length).toBe(1);
		expect(downloads).toBe(1);
	});

	test('a file that breaks off is not a saved one, and TRY AGAIN saves it', async ({ page }) => {
		await page.goto('/settings/save');
		await page.route('**/api/library-file', (r) => r.abort());
		await go(page).click();
		await expect(page.getByText('THE FILE WASN’T MADE WHOLE')).toBeVisible();
		await expect(page.getByText('NO FILE WAS LEFT')).toBeVisible();
		await page.unroute('**/api/library-file');
		await pressed(page, page.getByRole('button', { name: 'TRY AGAIN' }));
		await expect(heading(page, 'Saved.')).toBeVisible();
	});

	test('no room: pictures start off with the number that was given, and can be chosen', async ({
		page
	}) => {
		await page.addInitScript(() => {
			navigator.storage.estimate = async () => ({ usage: 0, quota: 20_000_000 });
		});
		await page.goto('/settings/save');
		const pictures = page.getByRole('switch', { name: 'pictures and clips' });
		await expect(pictures).not.toBeChecked();
		await expect(page.getByText('NO ROOM HERE FOR 62.9 MB · 20 MB FREE')).toBeVisible();
		await pictures.click();
		await expect(pictures).toBeChecked();
	});

	test('HOW ? opens HELP on what a library file is', async ({ page }) => {
		for (const path of ['/settings', '/settings/save']) {
			await page.goto(path);
			await page.getByRole('button', { name: 'Help: a library file' }).click();
			await page.getByRole('link', { name: 'WHOLE TOPIC' }).click();
			await expect(page).toHaveURL(/\/help\/backups#library-file$/);
			await expect(page.getByText('A file holds the library as the screen shows it')).toBeVisible();
		}
	});

	test('from the keyboard alone, from SETTINGS to Saved', async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/settings');
		await saveRow(page).getByRole('link').focus();
		await page.keyboard.press('Enter');
		await expect(heading(page, /^\d+ series/)).toBeVisible();
		for (let i = 0; i < 60 && !(await go(page).evaluate((b) => b === document.activeElement)); i++)
			await page.keyboard.press('Tab');
		await expect(go(page)).toBeFocused();
		const download = page.waitForEvent('download');
		await page.keyboard.press('Enter');
		await download;
		await expect(heading(page, 'Saved.')).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(page.getByRole('link', { name: 'BACK TO SETTINGS' })).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/settings$/);
	});

	test('the TV and a phone app without the save door are told where to do it, with nothing to press', async ({
		browser
	}) => {
		for (const [agent, says] of [
			['Mozilla/5.0 TsundokuTV/1.0', 'THE TV NEVER SAVES A LIBRARY TO A FILE'],
			[
				'Mozilla/5.0 TsundokuApp/2026.12.01',
				'THE APP CAN’T SAVE A COMPUTER’S LIBRARY TO A FILE YET'
			]
		]) {
			const context = await browser.newContext({
				baseURL: main.base,
				userAgent: agent,
				storageState: test.info().project.use.storageState
			});
			const page = await context.newPage();
			await page.goto('/settings');
			await expect(saveRow(page)).toContainText(says);
			await expect(saveRow(page).locator('a, button')).toHaveCount(0);
			await page.goto('/settings/save');
			await expect(page.getByText(says)).toBeVisible();
			await expect(go(page)).toHaveCount(0);
			await context.close();
		}
	});

	test('a computer’s page inside an app with the save door: SAVE through Android’s sheet, and SAVE A REPORT too', async ({
		browser
	}) => {
		/**
		 * The app's door as SaveDoor.kt answers it (LocalHost.kt's saveCall over
		 * LibrarySaver): the six calls, the pieces kept for Node to read, a sheet
		 * that saves to Downloads under the name asked for. It differs from the
		 * app in that its sheet answers at once and it writes to no disk; the
		 * guard on who may call is SaveDoorTest.kt's.
		 */
		const app = {
			ops: [] as string[],
			pieces: [] as Buffer[],
			whole: [] as Buffer[],
			sheets: [] as string[]
		};
		const context = await browser.newContext({
			baseURL: main.base,
			// What an app with the door sends: its own token, then the door's word.
			userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile TsundokuApp/2026.12.01 TsundokuSave/1',
			storageState: test.info().project.use.storageState,
			viewport: { width: 412, height: 915 }
		});
		await context.exposeBinding('__saveSays', (_s, op: string, args: string[]) => {
			app.ops.push(op);
			switch (op) {
				case 'save-about':
					return JSON.stringify({ model: 'Pixel 8', free: 41_000_000_000 });
				case 'save-begin':
					app.pieces = [];
					return 'OK\nthe-save';
				case 'save-piece':
					if (args[0] !== 'the-save' || Number(args[1]) !== app.pieces.length)
						return 'ERR out of order';
					app.pieces.push(Buffer.from(args[2], 'base64'));
					return 'OK';
				case 'save-done':
					if (Number(args[1]) !== app.pieces.length) return 'ERR out of order';
					app.whole.push(Buffer.concat(app.pieces));
					return 'OK';
				case 'save-sheet':
					app.sheets.push(args[1]);
					return `SAVED\ndownloads\n${args[1]}`;
				default:
					return op.startsWith('save-') ? 'OK' : '';
			}
		});
		await context.addInitScript(() => {
			const w = window as unknown as {
				__saveSays: (op: string, args: string[]) => Promise<string>;
			};
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const [id, op, ...args] = text.split('\u0001');
					void w
						.__saveSays(op, args)
						.then((said) => port.onmessage?.({ data: `${id}\u0001${said}` }));
				}
			};
			Object.assign(window, { tsundokuSave: port });
		});
		const page = waitsForHydration(await context.newPage());
		let downloads = 0;
		page.on('download', () => downloads++);

		await page.goto('/settings');
		await expect(saveRow(page)).toContainText('ANDROID ASKS WHERE IT GOES');
		await expect(saveRow(page)).not.toContainText('THE APP CAN’T SAVE');
		await saveRow(page).getByRole('link', { name: 'SAVE TO A FILE →' }).click();
		await expect(page).toHaveURL(/\/settings\/save$/);
		// The computer's file keeps the computer's name: the phone's model is THIS PHONE's alone.
		const named = (await page.locator('.file .a').textContent())!;
		expect(named).toMatch(/^tsundoku-[a-z0-9-]+-\d{4}-\d\d-\d\d\.tsundoku$/);
		expect(named).not.toContain('pixel');
		await expect(page.locator('.file')).toContainText('ANDROID ASKS WHERE IT GOES');
		await go(page).click();
		await expect(heading(page, 'Saved.')).toBeFocused({ timeout: 60_000 });
		await expect(page.locator('.file')).toContainText(named);
		await expect(page.locator('.file')).toContainText('TO DOWNLOADS');
		expect(app.sheets).toEqual([named]);
		const made = app.ops.filter((op) => op !== 'save-about');
		expect(made[0]).toBe('save-begin');
		expect(made.slice(-2)).toEqual(['save-done', 'save-sheet']);
		expect(made.slice(1, -2).every((op) => op === 'save-piece')).toBe(true);
		const library = await openLibraryFile(fromBlob(new Blob([new Uint8Array(app.whole[0])])), {});
		expect((await library.checked()).counts.series).toBeGreaterThan(0);

		// SAVE A REPORT: a `download` link, which the app's WebView would leave doing nothing.
		await page.goto('/settings');
		await page.locator('a[href="/api/report"][download]').click();
		await expect.poll(() => app.sheets.length, { timeout: 30_000 }).toBe(2);
		expect(app.sheets[1]).toMatch(/^tsundoku-report-\d{4}-\d\d-\d\d\.txt$/);
		expect(app.whole[1].length).toBeGreaterThan(0);
		await expect(page).toHaveURL(/\/settings$/);
		expect(downloads).toBe(0);

		// A report the fetch never got: the page stays and says so, and the door hears nothing.
		const unsaved = page.locator('.bands .band', { hasText: 'COULD NOT FETCH THE FILE' });
		await expect(unsaved).toHaveCount(0);
		await page.route('**/api/report', (route) => route.abort());
		await page.locator('a[href="/api/report"][download]').click();
		await expect(unsaved).toBeVisible();
		await expect(unsaved).toContainText('NOTHING WAS SAVED · TRY AGAIN');
		await page.unroute('**/api/report');
		expect(app.sheets).toHaveLength(2);
		await expect(page).toHaveURL(/\/settings$/);
		expect(downloads).toBe(0);
		// It reports what happened, so ✕ puts it away.
		await unsaved.getByRole('button', { name: 'Dismiss this band' }).click();
		await expect(unsaved).toHaveCount(0);
		await context.close();
	});

	for (const [width, height] of [
		[1440, 900],
		[800, 1280],
		[1280, 800],
		[412, 915],
		[360, 780]
	])
		for (const theme of ['dark', 'light'])
			test(`every state fits at ${width} × ${height}, ${theme}`, async ({
				page,
				context
			}, info) => {
				await page.setViewportSize({ width, height });
				await context.addCookies([
					{ name: 'tsundoku_theme', value: theme, domain: 'localhost', path: '/' }
				]);
				await revealOn(context, main.base);
				const shot = async (name: string) => {
					await fits(page);
					await page.screenshot({
						path: info.outputPath(`${name}-${width}-${theme}.png`),
						fullPage: true
					});
				};
				await page.goto('/settings');
				await saveRow(page).scrollIntoViewIfNeeded();
				await shot('settings');
				await page.goto('/settings/save');
				await page.getByRole('switch', { name: 'Lock the file' }).click();
				await page.getByLabel('PASSWORD', { exact: true }).fill('abc');
				await page.getByLabel('ONCE MORE').fill('abc');
				await shot('before');
				const bar = (await page.locator('.confirm').boundingBox())!;
				expect(bar.y + bar.height).toBeCloseTo(height, 0);
				expect(bar.height).toBe(width < 600 ? 56 : 72);
				let letGo = () => {};
				const held = new Promise<void>((r) => (letGo = r));
				await page.route('**/api/library-file', async (r) => {
					await held;
					await r.abort();
				});
				await go(page).click();
				await expect(heading(page, 'Making the file.')).toBeVisible();
				await shot('making');
				letGo();
				await expect(page.getByText('NOTHING CHANGED')).toBeVisible();
				await shot('not-saved');
				await page.unroute('**/api/library-file');
				await page.getByRole('button', { name: 'TRY AGAIN' }).click();
				await page.getByRole('switch', { name: 'Lock the file' }).click();
				await pressed(page, go(page));
				await expect(heading(page, 'Saved.')).toBeVisible();
				await shot('saved');
			});
});

test.describe('a library whose only pictures are chosen covers', () => {
	test.use({ baseURL: coversOnly.base });

	test('is asked about them, and they go in or stay out as asked', async ({ page }) => {
		await page.goto('/settings/save');
		const pictures = page.getByRole('switch', { name: 'pictures and clips' });
		await expect(pictures).toBeChecked();
		// The switch says covers go with it: they are all this library has.
		await expect(pictures).toHaveAccessibleName(/, and chosen covers$/);
		// Its size and why, and never that there are none.
		await expect(page.getByText('NONE KEPT YET')).toHaveCount(0);
		await expect(
			page.getByText(/^[\d.]+ [KM]?B · THEY EXIST NOWHERE ELSE ONCE THE ORIGINAL IS GONE$/)
		).toBeVisible();
		const whole = await read((await pressed(page, go(page))).path);
		expect(whole.counts.pictures).toBeGreaterThan(0);
		await page.getByRole('button', { name: 'SAVE AGAIN' }).click();
		await pictures.click();
		await expect(pictures).not.toBeChecked();
		const bare = await read((await pressed(page, go(page))).path);
		expect(bare.counts).toMatchObject({ pictures: 0, missingPictures: 0 });
	});
});

test('reveal off: a library with hidden series draws what one without does', async ({ page }) => {
	const drawn = async (at: Install) => {
		const said: string[] = [];
		// The time, and the day it is, are the same for both.
		await page.clock.setFixedTime(new Date(2026, 11, 11, 22, 4));
		await page.goto(`${at.base}/settings`);
		said.push(await saveRow(page).innerText());
		await page.goto(`${at.base}/settings/save`);
		said.push(await page.locator('.save').innerText());
		const { name, path } = await pressed(page, go(page));
		await expect(heading(page, 'Saved.')).toBeVisible();
		said.push(name, await page.locator('.save').innerText());
		await page.goto(`${at.base}/settings`);
		said.push((await saveRow(page).innerText()).replace(/\d\d:\d\d/, 'NOW'));
		return { said, size: readFileSync(path).length };
	};
	const a = await drawn(without);
	const b = await drawn(withThem);
	expect(b.said).toEqual(a.said);
	// Each holds the moment it was saved, which deflates to a byte more or less; a
	// hidden picture alone is 900,000. To the byte, with one clock:
	// tests/library-file-hidden-db.spec.ts.
	expect(Math.abs(b.size - a.size)).toBeLessThan(32);
	expect(a.said[1]).toContain('A FILE HOLDS THE LIBRARY AS THIS SCREEN SHOWS IT');
	// With reveal on the two differ, so the comparison can fail.
	await revealOn(page.context(), withThem.base);
	await page.goto(`${withThem.base}/settings/save`);
	expect(await page.locator('.save').innerText()).not.toBe(a.said[1]);
});
