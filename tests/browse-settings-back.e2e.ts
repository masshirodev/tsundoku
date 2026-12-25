import Database from 'better-sqlite3';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices, type Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test, waitsForHydration } from './fixtures';
import { resetEngine, SOURCES } from './browse-world';
import { freePort } from './helpers/tag-world';

/**
 * A source's SETTINGS knows where it was opened from (doc/NAVIGATION.md,
 * "From a source"). Opened from EXTENSIONS' SETTINGS cell, its ← says Back to
 * EXTENSIONS and goes back there, through history when the list is a few entries
 * back (so the list comes back as it was left), else by the address it was given,
 * in the settings' place (a new tab, a bookmark). Opened from the source's own page, ← is the
 * source's, as before. A forged `from` is ignored. Runs in the `browse` project
 * because EXTENSIONS and a source's settings exist only against the browse world's
 * fake engine; desktop and phone are set per `describe`. CHANGE ▾ is drawn for a
 * list of more than four, which that engine has none of, so those cases have a
 * source, an engine and a preview of their own.
 */

const OPEN = SOURCES.open;
const SETTINGS = `/browse/${OPEN.id}/settings`;
const LIST = '/browse/extensions?tab=installed';
const fromList = `${SETTINGS}?from=${encodeURIComponent(LIST)}`;

/** SvelteKit's index of the history entry the page is on: the witness that ← went back, not forward. */
const entry = (page: Page) =>
	page.evaluate(() => (history.state as Record<string, number> | null)?.['sveltekit:history']);
const settingsCell = (page: Page) =>
	page.locator('.rows .row', { hasText: OPEN.name }).getByRole('link', { name: 'SETTINGS' });

test.beforeEach(async () => {
	await resetEngine();
});

const VIEWPORTS = [
	{
		name: 'desktop',
		use: {
			viewport: { width: 1440, height: 900 },
			userAgent: devices['Desktop Chrome'].userAgent,
			hasTouch: false,
			isMobile: false,
			deviceScaleFactor: 1
		}
	},
	{
		name: 'phone',
		use: (({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch }) => ({
			viewport,
			userAgent,
			deviceScaleFactor,
			isMobile,
			hasTouch
		}))(devices['Pixel 7'])
	}
];

for (const v of VIEWPORTS)
	test.describe(`on a ${v.name}`, () => {
		test.use(v.use);

		test('EXTENSIONS › a source’s SETTINGS › ← goes back to EXTENSIONS, on its tab', async ({
			page
		}) => {
			await page.goto(LIST);
			const listEntry = await entry(page);
			await expect(settingsCell(page)).toHaveAttribute('href', fromList);
			await settingsCell(page).click();
			await expect(page).toHaveURL(new RegExp(`${SETTINGS}\\?from=`));
			await expect(page.locator('.title .name')).toHaveText('SETTINGS');
			const link = page.getByRole('link', { name: 'Back to EXTENSIONS' });
			await expect(link).toBeVisible();
			await expect(link).toHaveAttribute('href', LIST);
			// A switch saved here is not a step away: ← still goes back to the list.
			const saver = page.locator('form.set', { hasText: 'Data saver' });
			const was = await saver.getByRole('switch').getAttribute('aria-checked');
			await saver.getByRole('switch').click();
			await expect(saver).toHaveClass(/\bsaved\b/);
			await link.click();
			await expect(page).toHaveURL(LIST);
			await expect(page.locator('.rows .row', { hasText: OPEN.name })).toBeVisible();
			// Back in history to the entry it came from, not a new one on top.
			expect(await entry(page)).toBe(listEntry);
			// Put the switch back, for whoever reads the source's settings next.
			await settingsCell(page).click();
			await page.locator('form.set', { hasText: 'Data saver' }).getByRole('switch').click();
			await expect(
				page.locator('form.set', { hasText: 'Data saver' }).getByRole('switch')
			).toHaveAttribute('aria-checked', was!);
		});

		test('a reload of SETTINGS keeps the way back to EXTENSIONS, through history', async ({
			page
		}) => {
			await page.goto(LIST);
			const listEntry = await entry(page);
			await settingsCell(page).click();
			await expect(page).toHaveURL(new RegExp(`${SETTINGS}\\?from=`));
			await page.reload();
			await page.getByRole('link', { name: 'Back to EXTENSIONS' }).click();
			await expect(page).toHaveURL(LIST);
			expect(await entry(page)).toBe(listEntry);
		});

		test('SETTINGS replaced by its own question (?ask=conceal) still goes back to EXTENSIONS', async ({
			page
		}) => {
			await page.goto(LIST);
			await settingsCell(page).click();
			await expect(page).toHaveURL(new RegExp(`${SETTINGS}\\?from=`));
			// The no-script question's address, as a reload or a link without script lands on it;
			// the page then replaces it with its own (`closeAsk`) or leaves it, and ← is the list's either way.
			await page.goto(`${fromList}&ask=conceal`);
			await page.keyboard.press('Escape');
			await page.getByRole('link', { name: 'Back to EXTENSIONS' }).click();
			await expect(page).toHaveURL(LIST);
		});

		test('opened in a new tab, or from a bookmark, ← opens EXTENSIONS by its address, in place', async ({
			page,
			context
		}) => {
			// A new tab: no history behind it. The fixtures wrap only `page`, so
			// without the wrap this tab's `goto` returns at `load`, before
			// hydration, and the ← is the server's plain link: clicked then, it
			// loads the list as a new document, pushed on top.
			const tab = waitsForHydration(await context.newPage());
			await tab.goto(fromList);
			await expect(tab.getByRole('link', { name: 'Back to EXTENSIONS' })).toHaveAttribute(
				'href',
				LIST
			);
			const first = await entry(tab);
			const length = await tab.evaluate(() => history.length);
			await tab.getByRole('link', { name: 'Back to EXTENSIONS' }).click();
			await expect(tab).toHaveURL(LIST);
			await expect(tab.locator('.rows .row', { hasText: OPEN.name })).toBeVisible();
			// In the settings' place, not on top of it: nothing is behind the list
			// for its own ← to come back here by, so the two cannot open each other.
			expect(await entry(tab)).toBe(first);
			expect(await tab.evaluate(() => history.length)).toBe(length);
			await tab.close();

			// A bookmark, opened after another screen: ← is EXTENSIONS, not that screen.
			await page.goto('/browse');
			await page.goto(fromList);
			await page.getByRole('link', { name: 'Back to EXTENSIONS' }).click();
			await expect(page).toHaveURL(LIST);
		});

		test('the source’s own SETTINGS cell keeps ← to the source', async ({ page }) => {
			await page.goto(`/browse/${OPEN.id}`);
			const sourceEntry = await entry(page);
			await page.locator('a.cell.settings').click();
			await expect(page).toHaveURL(SETTINGS);
			await expect(page.getByRole('link', { name: 'Back to EXTENSIONS' })).toHaveCount(0);
			const link = page.getByRole('link', { name: `Back to ${OPEN.name}` });
			await expect(link).toHaveAttribute('href', `/browse/${OPEN.id}`);
			await link.click();
			// The entry as it was left: a tall screen loaded a second page (`?pages=2`) there.
			await expect(page).toHaveURL(new RegExp(`/browse/${OPEN.id}(\\?pages=\\d+)?$`));
			await expect(page.locator('.grid .tile').first()).toBeVisible();
			expect(await entry(page)).toBe(sourceEntry);
		});

		test('a forged origin is ignored: ← is the source’s', async ({ page }) => {
			for (const forged of [
				'https://evil.example/browse/extensions',
				'//evil.example/browse/extensions',
				'/browse/x/../extensions',
				'/browse/x/%2e%2e/extensions',
				'/%2F%2Fevil.example/browse/extensions',
				'/browse/extensions%5C',
				'/browse/extensions/'
			]) {
				await page.goto(`${SETTINGS}?from=${encodeURIComponent(forged)}`);
				await expect(page.getByRole('link', { name: 'Back to EXTENSIONS' }), forged).toHaveCount(0);
				await expect(
					page.getByRole('link', { name: `Back to ${OPEN.name}` }),
					forged
				).toHaveAttribute('href', `/browse/${OPEN.id}`);
			}
			// And the switches' own posts don't carry it on either.
			await expect(page.locator('form.own').first()).toHaveAttribute('action', `${SETTINGS}?/flag`);
		});
	});

/** A source whose settings are a list too long for cells and a line of text, kept as they are set. */
async function longListWorld() {
	const work = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-settings-back-'));
	const dbPath = join(work, 'library.sqlite');
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
		VALUES ('e2e.long', 'Long List', 'manga', 1, '1', '1', ?, 0, 0, '')`
	).run('e2e.long'.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('700', 'e2e.long', 'Long List', 'en', 'https://long.example')`
	).run();
	db.close();
	const names = ['Server A', 'Server B', 'Server C', 'Server D', 'Server E'];
	const engine = createServer((req, res) => {
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const { method } = JSON.parse(raw || '{}') as { method?: string };
			const answer =
				req.url === '/challenges'
					? { solving: {}, solved: {} }
					: method === 'preferencesManga'
						? [
								{
									key: 'server',
									listPreference: {
										title: 'Server',
										summary: '',
										valueIndex: 0,
										entries: names,
										entryValues: names
									}
								},
								{
									key: 'blocked',
									editTextPreference: { title: 'Blocked groups', summary: '', value: '', text: '' }
								}
							]
						: null;
			res
				.writeHead(answer ? 200 : 404, { 'content-type': 'application/json' })
				.end(JSON.stringify(answer ?? { error: 'unknown', code: 404 }));
		});
	});
	const enginePort = await freePort();
	await new Promise<void>((ok) => engine.listen(enginePort, '127.0.0.1', ok));
	const port = await freePort();
	const base = `http://localhost:${port}`;
	const preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			ENGINE_URL: `http://127.0.0.1:${enginePort}`,
			ENGINE_TOKEN: 'e2e-engine-token',
			TSUNDOKU_ANILIST: 'off',
			TSUNDOKU_HOME: join(work, 'home'),
			LIBRARY_ROOT: join(work, 'library'),
			COVER_DIR: join(work, 'covers'),
			ENGINE_STORE: join(work, 'store'),
			BACKUP_DIR: join(work, 'backups')
		},
		stdio: 'ignore'
	});
	await expect
		.poll(
			() =>
				fetch(base, { redirect: 'manual' })
					.then((r) => r.status)
					.catch(() => 0),
			{
				timeout: 60_000
			}
		)
		.toBeGreaterThan(0);
	return {
		base,
		stop: async () => {
			preview.kill();
			engine.closeAllConnections();
			await new Promise((ok) => engine.close(ok));
			rmSync(work, { recursive: true, force: true });
		}
	};
}

test.describe('settings changed on the way', () => {
	let world: Awaited<ReturnType<typeof longListWorld>>;
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		world = await longListWorld();
	});
	test.afterAll(() => world?.stop());

	for (const v of VIEWPORTS)
		test.describe(`on a ${v.name}`, () => {
			test.use(v.use);
			test('EXTENSIONS › SETTINGS › CHANGE ▾ and a pick, then a text’s SAVE, and ← is still EXTENSIONS', async ({
				page,
				context
			}) => {
				await context.addCookies([{ name: 'tsundoku_token', value: E2E_TOKEN, url: world.base }]);
				await page.goto(`${world.base}${LIST}`);
				const listEntry = await entry(page);
				await page
					.locator('.rows .row', { hasText: 'Long List' })
					.getByRole('link', { name: 'SETTINGS' })
					.click();
				const list = page.locator('form.set', { hasText: 'Server' });
				await list.getByRole('link', { name: 'CHANGE ▾' }).click();
				await expect(page).toHaveURL(/[?&]change=server/);
				await expect(page).toHaveURL(/[?&]from=/);
				await list.getByRole('radio', { name: 'SERVER D' }).click();
				await expect(list).toHaveClass(/\bsaved\b/);
				const text = page.locator('form.set', { hasText: 'Blocked groups' });
				await text.getByRole('textbox').fill(`Group ${v.name}`);
				await text.getByRole('button', { name: 'SAVE' }).click();
				await expect(text).toHaveClass(/\bsaved\b/);
				// CHANGE ▾ is an entry of its own, so the first ← only closes it (one
				// step, "Back"), its address EXTENSIONS' all along; the next one, named
				// again, goes to the list's own entry, not a new one on top.
				const back = page.getByRole('banner', { name: /^Settings for/ }).getByRole('link');
				await expect(back).toHaveAttribute('href', LIST);
				await expect(back).toHaveAccessibleName('Back');
				await back.click();
				await expect(page).not.toHaveURL(/[?&]change=/);
				await expect(back).toHaveAccessibleName('Back to EXTENSIONS');
				await expect(back).toHaveAttribute('href', LIST);
				await back.click();
				await expect(page).toHaveURL(`${world.base}${LIST}`);
				await expect(page.locator('.rows .row', { hasText: 'Long List' })).toBeVisible();
				expect(await entry(page)).toBe(listEntry);
			});
		});
});
