/**
 * OPEN A FILE on the built self-hosted app (doc/LIBRARY-FILE.md, "Opening"): a
 * library file of each edition opened into an empty library, its result, what is
 * left to do, UNDO from the result and from the log, every refusal, a locked
 * file, and that nothing on any of it tells of hidden series. Opening fills a
 * library, so it serves databases of its own on free ports, once, in
 * tablet-portrait: each case sets the width it draws.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { E2E_TOKEN } from '../playwright.config';
import { highlightsArea } from '../src/lib/server/data-dirs.ts';
import { climb } from '../src/lib/server/db.ts';
import { sampleLibrary, T0 } from '../src/lib/server/library-file/sample.ts';
import { saveLibrary } from '../src/lib/server/library-file/write.ts';
import { expect, test, waitsForHydration } from './fixtures';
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

const scratch = join(tmpdir(), `tsundoku-e2e-library-open-${process.pid}`);
type Install = { base: string; home: string; server: ChildProcess | null };
const install = async (name: string): Promise<Install> => ({
	base: `http://localhost:${await freePort()}`,
	home: join(scratch, name),
	server: null
});
/** An empty library; and two that open the same library, with its hidden half and without. */
const main = await install('main');
const one = await install('one');
const two = await install('two');

async function serve(at: Install) {
	mkdirSync(join(at.home, 'empty'), { recursive: true });
	const file = join(at.home, 'library.sqlite');
	const db = new Database(file);
	db.pragma('journal_mode = WAL');
	climb(db);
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
	await Promise.all([main, one, two].map(serve));
});
test.afterAll(() => {
	for (const at of [main, one, two]) {
		at.server?.kill();
		at.server = null;
	}
	rmSync(scratch, { recursive: true, force: true });
});

type Saved = { name: string; mimeType: string; buffer: Buffer };
/** A library file as another install writes it, with `saveLibrary` itself. */
async function saved(
	opts: {
		edition?: 'self' | 'web' | 'local';
		hidden?: boolean;
		password?: string;
		app?: string;
		name?: string;
	} = {}
): Promise<Saved> {
	const edition = opts.edition ?? 'web';
	const area = join(scratch, `there-${edition}-${opts.hidden ?? false}`);
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	sampleLibrary(db, { hidden: opts.hidden ?? false, area });
	const stream = saveLibrary(db, {
		mode: 'all',
		pictures: true,
		password: opts.password,
		rounds: 1_000,
		area: highlightsArea({ HIGHLIGHTS_DIR: area }),
		by: { app: opts.app ?? '2.1', install: 'made-up', edition, savedAt: T0 }
	});
	return {
		name: opts.name ?? 'tsundoku-made-up-2026-03-03.tsundoku',
		mimeType: 'application/octet-stream',
		buffer: Buffer.from(await new Response(stream).arrayBuffer())
	};
}

const heading = (page: Page, name: string | RegExp) =>
	page.getByRole('heading', { level: 2, name });
async function choose(page: Page, file: Saved) {
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
}
const openButton = (page: Page) => page.getByRole('button', { name: /^OPEN [\d,]+ SERIES →$/ });
async function openIt(page: Page, file: Saved) {
	await choose(page, file);
	await openButton(page).click();
	await expect(heading(page, /series opened into this library\.$/)).toBeVisible({
		timeout: 30_000
	});
}
async function undoIt(page: Page) {
	await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).first().click();
	const sheet = page.getByRole('dialog', { name: 'UNDO THIS OPEN' });
	await expect(sheet).toContainText(/THE \d+ SERIES THAT CAME IN GO/);
	await expect(sheet).toContainText('EXTENSIONS INSTALLED AND SIGN-INS MADE SINCE STAY');
	await sheet.getByRole('button', { name: 'UNDO THIS OPEN', exact: true }).click();
	await expect(sheet).toBeHidden({ timeout: 30_000 });
}
/** Nothing is wider than the window, once the screen has come to rest. */
async function fits(page: Page) {
	// The width asked for: a page too wide for a phone widens `innerWidth` with it.
	const { width } = page.viewportSize()!;
	await expect
		.poll(() =>
			page.evaluate((width) => {
				const out = [...document.querySelectorAll<HTMLElement>('.imp *, [data-undo-sheet] *')]
					.filter((e) => e.offsetParent !== null && !e.closest('.s, .one, .mid, .file'))
					.filter((e) => e.getBoundingClientRect().right > width + 0.5)
					.map((e) => `${e.tagName}.${e.className}`);
				return { wide: document.documentElement.scrollWidth - width, out };
			}, width)
		)
		.toEqual({ wide: 0, out: [] });
}
const SIZES = [
	[1440, 900],
	[800, 1280],
	[1280, 800],
	[412, 915],
	[360, 780]
] as const;

test.describe('into an empty library', () => {
	test.use({ baseURL: main.base });

	for (const edition of ['self', 'web', 'local'] as const)
		test(`a file of the ${edition} edition opens, says what is left, and is undone`, async ({
			page
		}) => {
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto('/settings');
			const row = page.locator('.row', {
				has: page.locator('.label', { hasText: /^OPEN A FILE$/ })
			});
			await row.getByRole('link', { name: 'CHOOSE A FILE →' }).click();
			await expect(page).toHaveURL(/\/import$/);
			await page.getByLabel('The backup file').setInputFiles(await saved({ edition }));
			await expect(page.locator('.bar-title')).toContainText(
				{
					self: 'SAVED ON A COMPUTER, MADE-UP',
					web: 'SAVED IN THE WEB EDITION',
					local: 'SAVED ON A PHONE, MADE-UP'
				}[edition]
			);
			await expect(page.getByText('NOTHING WRITTEN YET')).toBeVisible();
			await expect(page.locator('.imp')).toContainText('SERIES HIDDEN IN THE FILE COME IN HIDDEN');
			await expect(page.locator('.imp')).toContainText('FILES ON THE OTHER DEVICE');
			await openButton(page).click();
			const title = heading(page, /series opened into this library\.$/);
			await expect(title).toBeVisible({ timeout: 30_000 });
			await expect(title).toBeFocused();
			const left = page.locator('[data-left] [data-row]');
			await expect(left.and(page.locator('[data-row="repositories"]'))).toHaveAttribute(
				'data-done',
				'true'
			);
			await expect(left.and(page.locator('[data-row="extensions"]'))).toHaveAttribute(
				'data-done',
				'false'
			);
			// The server's own form, its address there to check.
			await left.getByRole('link', { name: 'ADD THE SERVER →' }).first().click();
			await expect(page).toHaveURL(/\/browse\/server\/add\?/);
			await expect(page.locator('input[name="address"]').first()).toHaveValue(/^https?:\/\//);
			await page.goBack();
			await expect(title).toBeVisible();

			await undoIt(page);
			await expect(heading(page, /^This library is as it was at /)).toBeVisible();
			await page.goto('/settings');
			await expect(row).toContainText('NO IMPORT YET');
			await page.goto('/import/log');
			await expect(page.locator('.entry').first()).toContainText('LIBRARY FILE · UNDONE AT');
			await expect(page.getByRole('button', { name: 'UNDO THIS OPEN…' })).toHaveCount(0);
		});

	test('the log keeps the list, and UNDO is there too', async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await openIt(page, await saved());
		await page.getByRole('link', { name: 'IMPORT LOG →' }).first().click();
		const entry = page.locator('.entry').first();
		await expect(entry).toContainText(/LIBRARY FILE · \d+ SERIES/);
		await expect(entry).toContainText('LEFT TO DO');
		await entry.getByRole('button', { name: 'OPEN ↓' }).click();
		await expect(entry.locator('[data-left]')).toBeVisible();
		await expect(entry).toContainText('UNDO UNTIL THE NEXT OPEN, OR');
		await undoIt(page);
		await expect(entry).toContainText('LIBRARY FILE · UNDONE AT');
	});

	test('the result and the log, reached and left every way', async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/');
		await page.goto('/import');
		await openIt(page, await saved());
		const url = page.url();
		const title = heading(page, /series opened into this library\.$/);
		// A whole load.
		await page.reload();
		await expect(title).toBeVisible();
		// A plain link, then back, forward and the log's own ←.
		await page.getByRole('link', { name: 'IMPORT LOG →' }).first().click();
		await expect(page).toHaveURL(/\/import\/log$/);
		await page.goBack();
		await expect(page).toHaveURL(url);
		await expect(title).toBeVisible();
		await page.goForward();
		await expect(page).toHaveURL(/\/import\/log$/);
		await page.locator('.entry').first().getByRole('button', { name: 'OPEN ↓' }).click();
		await page.getByRole('link', { name: 'THE FULL RESULT →' }).click();
		await expect(page).toHaveURL(url);
		await expect(title).toBeVisible();
		await undoIt(page);
		// Undone while the sheet's page was the result: its ← still leaves.
		await page.locator('a.back').click();
		await expect(page).not.toHaveURL(url);
	});

	test('from SETTINGS to OPENED and back through UNDO, from the keyboard alone', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		/** Goes to one control by Tab alone, looking again after each. */
		const tabTo = async (to: Locator) => {
			for (let i = 0; i < 200 && !(await to.evaluate((e) => e === document.activeElement)); i++)
				await page.keyboard.press('Tab');
			await expect(to).toBeFocused();
		};
		// Asked for long before the key: the browser is told to hand its choosers over
		// a moment after, and one opened in that moment goes to nobody.
		const chooser = page.waitForEvent('filechooser');
		await page.goto('/settings');
		await tabTo(page.getByRole('link', { name: 'CHOOSE A FILE →' }));
		await page.keyboard.press('Enter');
		const pick = page.getByRole('button', { name: 'CHOOSE A FILE' });
		await expect(pick).toBeVisible();
		await tabTo(pick);
		await page.keyboard.press('Enter');
		await (await chooser).setFiles(await saved());
		await expect(openButton(page)).toBeVisible();
		await tabTo(openButton(page));
		await page.keyboard.press('Enter');
		await expect(heading(page, /series opened into this library\.$/)).toBeFocused({
			timeout: 30_000
		});
		const undo = page.getByRole('button', { name: 'UNDO THIS OPEN…' });
		for (let i = 0; i < 12 && !(await undo.evaluate((e) => e === document.activeElement)); i++)
			await page.keyboard.press('Tab');
		await expect(undo).toBeFocused();
		await page.keyboard.press('Enter');
		const sheet = page.getByRole('dialog', { name: 'UNDO THIS OPEN' });
		await expect(sheet).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		await expect(undo).toBeFocused();
		await page.keyboard.press('Enter');
		const yes = sheet.getByRole('button', { name: 'UNDO THIS OPEN', exact: true });
		await expect(yes).not.toBeFocused();
		for (let i = 0; i < 4 && !(await yes.evaluate((e) => e === document.activeElement)); i++)
			await page.keyboard.press('Tab');
		await page.keyboard.press('Enter');
		await expect(heading(page, /^This library is as it was at /)).toBeFocused({ timeout: 30_000 });
	});

	for (const theme of ['dark', 'light'])
		test(`every state fits its width in ${theme}, and a phone can press what opens it`, async ({
			page,
			context
		}) => {
			test.setTimeout(240_000);
			await context.addCookies([
				{ name: 'tsundoku_theme', value: theme, domain: 'localhost', path: '/' }
			]);
			for (const [width, height] of SIZES) {
				await page.setViewportSize({ width, height });
				await page.goto('/import');
				await fits(page);
				await page.getByLabel('The backup file').setInputFiles(await saved());
				await expect(openButton(page)).toBeVisible();
				await fits(page);
				await page.screenshot({
					path: test.info().outputPath(`preview-${width}-${theme}.png`),
					fullPage: true
				});
				await openButton(page).click({ timeout: 10_000 });
				await expect(heading(page, /series opened into this library\.$/)).toBeVisible({
					timeout: 30_000
				});
				await fits(page);
				await page.screenshot({
					path: test.info().outputPath(`result-${width}-${theme}.png`),
					fullPage: true
				});
				await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).click();
				await fits(page);
				await page.screenshot({ path: test.info().outputPath(`undo-${width}-${theme}.png`) });
				await page.keyboard.press('Escape');
				await page.goto('/import/log');
				await page.locator('.entry').first().getByRole('button', { name: 'OPEN ↓' }).click();
				await fits(page);
				await page.screenshot({
					path: test.info().outputPath(`log-${width}-${theme}.png`),
					fullPage: true
				});
				await page.getByRole('link', { name: 'THE FULL RESULT →' }).click();
				await undoIt(page);
				await fits(page);
			}
		});

	test('a locked file asks before it says anything, and a wrong password changes nothing', async ({
		page
	}) => {
		const file = await saved({ password: 'a made-up password' });
		await choose(page, file);
		await expect(heading(page, 'This file is locked with a password.')).toBeVisible();
		await expect(page.locator('.imp')).not.toContainText(/SERIES|SAVED|MADE-UP,/);
		const word = page.getByLabel('PASSWORD');
		await expect(word).toBeFocused();
		await word.fill('another');
		await page.getByRole('button', { name: 'OPEN →', exact: true }).click();
		await expect(page.getByText('THAT PASSWORD DOESN’T OPEN IT · NOTHING CHANGED')).toBeVisible();
		await expect(word).toHaveValue('');
		await expect(word).toBeFocused();
		await word.fill('a made-up password');
		await page.keyboard.press('Enter');
		await expect(openButton(page)).toBeVisible();
		expect(page.url()).not.toContain('password');
		await openButton(page).click();
		await expect(heading(page, /series opened into this library\.$/)).toBeVisible({
			timeout: 30_000
		});
		await undoIt(page);
	});

	test('each file it can’t open is refused with what to do, and nothing changes', async ({
		page
	}) => {
		const whole = await saved();
		const refused = async (file: Saved, ...says: (string | RegExp)[]) => {
			await choose(page, file);
			const alert = page.getByRole('alert');
			for (const s of says) await expect(alert).toContainText(s);
			await expect(alert).toContainText('NOTHING CHANGED');
			await expect(alert.getByRole('button', { name: 'CHOOSE ANOTHER' })).toBeVisible();
		};
		await refused(
			{
				name: 'notes.pdf',
				mimeType: 'application/pdf',
				buffer: Buffer.from('%PDF-1.7 just notes')
			},
			'NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS',
			'NOTES.PDF',
			'IT READS A .tsundoku FILE SAVED BY TSUNDOKU, MIHON’S OR ANIYOMI’S .tachibk, AND LNREADER’S .zip'
		);
		await refused(
			{ ...whole, buffer: whole.buffer.subarray(0, Math.floor(whole.buffer.length / 2)) },
			'THE FILE DIDN’T ARRIVE WHOLE',
			'ARRIVED · CUT OFF IN THE COPY',
			'COPY IT AGAIN FROM WHERE IT WAS SAVED'
		);
		const damaged = Buffer.from(whole.buffer);
		damaged[Math.floor(damaged.length / 2)] ^= 1;
		await refused({ ...whole, buffer: damaged }, 'THE FILE IS DAMAGED');
		const newer = Buffer.from(whole.buffer);
		newer[8] = 9;
		await refused({ ...whole, buffer: newer }, 'SAVED BY A NEWER TSUNDOKU', 'UPDATE THIS TSUNDOKU');
		await expect(page.getByRole('link', { name: 'HOW TO UPDATE →' })).toBeVisible();
		// A library file under any other name is still one.
		await choose(page, { ...whole, name: 'holiday.jpg' });
		await expect(openButton(page)).toBeVisible();
		await page.goto('/');
		await expect(page.locator('.imp')).toHaveCount(0);
		await page.goto('/import/log');
		await expect(page.locator('.entry').first()).toContainText('LIBRARY FILE · NOT READ');
	});

	test.describe('its own data held', () => {
		// /import/<id>/__data.json is delayed with page.route, which the service
		// worker would answer past the route.
		test.use({ serviceWorkers: 'block' });

		test('while it opens, the page follows it and ← leaves it', async ({ page }) => {
			// Held by its own data, so the state is there to look at.
			await page.route(/\/import\/\d+\/__data\.json/, async (route) => {
				await new Promise((r) => setTimeout(r, 300));
				await route.continue();
			});
			await choose(page, await saved());
			await openButton(page).click();
			await expect(heading(page, /series opened into this library\.$/)).toBeVisible({
				timeout: 30_000
			});
			await undoIt(page);
		});
	});
});

test.describe('with reveal off, a file with hidden series says what one without them does', () => {
	const said = async (page: Page) =>
		(await page.locator('body').innerText())
			.replace(/tsundoku-made-up-\S+/gi, 'FILE')
			.replace(/\/\S+\/empty\//g, '/LIBRARY/')
			// EXTENSIONS lists every repository added, whatever reveal is, so this count
			// is the library's own and not something a file gives away.
			.replace(/\b\d+ REPOSITORIES\b/g, 'REPOSITORIES')
			.replace(/\b[\d.,]+ (?:MB|KB|GB)\b/g, 'SIZE')
			.replace(/\b\d+ (?:SECONDS?|MINUTES?)\b/g, 'TIME')
			.replace(/\b\d\d:\d\d\b/g, 'HH:MM');

	test('on the preview, the result, the log and UNDO’s sheet; with it on, they differ', async ({
		browser
	}) => {
		test.setTimeout(240_000);
		const read = async (base: string, hidden: boolean) => {
			const context = await browser.newContext({
				baseURL: base,
				storageState: test.info().project.use.storageState,
				viewport: { width: 1440, height: 900 }
			});
			const page = waitsForHydration(await context.newPage());
			const off: Record<string, string> = {};
			await choose(page, await saved({ hidden }));
			await expect(openButton(page)).toBeVisible();
			off.preview = await said(page);
			await page.waitForLoadState('networkidle');
			await openButton(page).click();
			await expect(heading(page, /series opened into this library\.$/)).toBeVisible({
				timeout: 30_000
			});
			off.result = await said(page);
			const url = page.url();
			await page.getByRole('button', { name: 'UNDO THIS OPEN…' }).click();
			off.sheet = await page
				.getByRole('dialog')
				.innerText()
				.then((t) => t.replace(/\d\d:\d\d/g, 'HH:MM'));
			await page.keyboard.press('Escape');
			await page.goto('/import/log');
			await page.locator('.entry').first().getByRole('button', { name: 'OPEN ↓' }).click();
			off.log = await said(page);
			await page.goto('/start');
			off.start = await said(page);
			await revealOn(context, base);
			await page.goto(url);
			const on = await said(page);
			await context.close();
			return { off, on };
		};
		const with_ = await read(one.base, true);
		const without = await read(two.base, false);
		expect(with_.off).toEqual(without.off);
		expect(with_.off.preview).toContain('SERIES HIDDEN IN THE FILE COME IN HIDDEN');
		expect(with_.on).not.toEqual(without.on);
	});
});
