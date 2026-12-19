/**
 * The edit page where the server is in the tab (doc/SERIES.md, "The edit page"):
 * a library imported from a backup, one series edited, saved, undone and left, in
 * Chromium and Firefox; with the network off, which stops nothing, since no other
 * machine is asked; a change made in another tab; and the same on THIS PHONE.
 *
 * The app is stood in for in the page, as web/app-bridge.js sees it, and answers
 * nothing: the edit page asks nothing of it. No phone has drawn this.
 *
 * Every series is invented. Nothing is asked of another site.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gzipSync } from 'node:zlib';
import { backup } from '../../tests/helpers/mihon-fixture';

test.describe.configure({ timeout: 300_000 });
/** The server starts with each page here, and waits its turn beside the other workers'. */
const SOON = { timeout: 60_000 };
const TITLE = 'Paper Lantern';

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
		timeout: 120_000
	});
	await expect(page.locator('#svelte-announcer')).toBeAttached(SOON);
}

/** Nothing is asked of another site. */
const othersRefused = (context: BrowserContext, origin: string) =>
	context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);

/**
 * The network off. The route goes first: while a context routes, Firefox
 * sends the page's own requests past the service worker, to a network that is
 * off, so nothing would reach the server in the tab whatever the app did
 * (measured: a plain GET of the page's own data refused). Offline, no other
 * site is reached anyway.
 */
async function networkOff(page: Page) {
	await page.context().unrouteAll();
	await page.context().setOffline(true);
}
async function networkOn(page: Page) {
	await page.context().setOffline(false);
	await othersRefused(page.context(), new URL(page.url()).origin);
}

async function library(context: BrowserContext, page: Page, baseURL: string) {
	await othersRefused(context, new URL(baseURL).origin);
	const lantern = [
		[1, 2131019126180322627n],
		[2, '/series/lantern'],
		[3, TITLE],
		[6, 'Lanterns, of paper.'],
		[8, 1],
		[
			16,
			[
				[1, '/chapters/lantern-1'],
				[2, 'Chapter 1'],
				[9, { f32: 1 }]
			]
		],
		[100, true]
	];
	await open(page, '/import');
	await page.getByLabel('The backup file').setInputFiles({
		name: 'app.mihon_2026-11-02_03-14.tachibk',
		mimeType: 'application/octet-stream',
		buffer: gzipSync(backup([], [lantern] as never))
	});
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 120_000 });
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 120_000
	});
}

/** This build's shell and server whole in the cache, which a first visit fills behind the screen (words.e2e.ts). */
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

const heading = (page: Page) => page.locator('.panel h1');
const save = (page: Page) => page.getByRole('button', { name: /^SAVE( \d)?$/ });
const titleField = (page: Page) => page.getByLabel('TITLE', { exact: true });
const way = (page: Page) =>
	page.locator('header[aria-label="Series"]').getByRole('link', { name: /^Edit its title/ });

/** To the series, as a reader goes: the library, then its tile. */
async function toSeries(page: Page, title = TITLE) {
	await open(page, '/?sort=title');
	await page.locator('.grid .tile', { hasText: title }).first().click();
	// The outline says the title too, and its EDIT would leave with the library behind.
	await expect(page).toHaveURL(/\/series\/\d+/, SOON);
	await expect(heading(page)).toHaveText(title, SOON);
}

/**
 * With the network off, in both browsers. SvelteKit posts every form with
 * `cache: 'no-store'`, and Firefox refuses such a request while it is offline
 * before the service worker, so before the server in this tab, is asked: the
 * page's fetch sends the tab's own with the default mode (web/keepalive.js), or no form
 * of the app's would save there then.
 */
async function editsAndUndoes(page: Page, offline: boolean) {
	await toSeries(page);
	await way(page).click();
	await expect(titleField(page)).toHaveValue(TITLE, SOON);
	await titleField(page).fill('Paper Lantern, Mine');
	await page.getByLabel('ANOTHER NAME').fill('Chochin');
	await page.getByLabel('ANOTHER NAME').press('Enter');
	await page.locator('#edit-description-field').fill('Mine.');
	await page.locator('[data-kind="manhwa"]').click();
	await page.locator('[data-status-cells]').getByRole('button', { name: 'ON HIATUS' }).click();
	// The network is none of this server's: nothing here waits for it.
	if (offline) {
		await keptForOffline(page);
		await networkOff(page);
	}
	await expect(page.getByText(/OFFLINE · CHANGES/)).toHaveCount(0);
	await expect(save(page)).toBeEnabled();
	await save(page).click();
	await expect(heading(page)).toHaveText('Paper Lantern, Mine', SOON);
	if (offline) await networkOn(page);
	const band = page.locator('.band', {
		hasText: 'EDITED · TITLE, OTHER NAMES, MANGA → MANHWA, SYNOPSIS, STATUS'
	});
	await expect(band).toContainText('WAS PAPER LANTERN · THE OTHER NAMES');
	await band.getByRole('button', { name: 'UNDO' }).click();
	await expect(page.locator('.band', { hasText: 'PUT BACK · PAPER LANTERN' })).toContainText(
		'NOTHING ELSE CHANGED',
		SOON
	);
	await expect(heading(page)).toHaveText(TITLE);
	await expect(page.locator('.band', { hasText: 'PUT BACK · ' })).toContainText(', MANGA,');

	// Kept for good when it isn't undone, saved offline too, through a reload with
	// the network back that starts the server again.
	await way(page).click();
	await titleField(page).fill('Paper Lantern, Kept');
	if (offline) await networkOff(page);
	await save(page).click();
	await expect(heading(page)).toHaveText('Paper Lantern, Kept', SOON);
	if (offline) await networkOn(page);
	await page.reload();
	await expect(heading(page)).toHaveText('Paper Lantern, Kept', SOON);
	await expect(page.locator('.band', { hasText: 'EDITED · ' })).toHaveCount(0);
}

async function leavesAsking(page: Page, title: string) {
	await toSeries(page, title);
	await way(page).click();
	await expect(titleField(page)).toHaveValue(title, SOON);
	await titleField(page).fill('Dropped');
	await page.evaluate(() => history.back());
	const sheet = page.getByRole('dialog', { name: /NOT SAVED/ });
	await sheet.getByRole('button', { name: 'KEEP EDITING' }).click();
	await expect(titleField(page)).toHaveValue('Dropped');
	await page.evaluate(() => history.back());
	await sheet.getByRole('button', { name: 'LEAVE WITHOUT SAVING' }).click();
	await expect(heading(page)).toHaveText(title, SOON);
}

test('in a tab: edits, saves with no network, undoes and leaves', async ({
	context,
	page,
	baseURL
}) => {
	await library(context, page, baseURL!);
	await editsAndUndoes(page, true);
	await leavesAsking(page, 'Paper Lantern, Kept');
});

test('a change made in another tab stops that fact alone, with both values', async ({
	context,
	page,
	baseURL
}) => {
	await library(context, page, baseURL!);
	await toSeries(page);
	await way(page).click();
	await expect(titleField(page)).toHaveValue(TITLE, SOON);
	await titleField(page).fill('Typed Here');
	await page.locator('#edit-description-field').fill('Typed here.');
	const address = page.url();

	const other = await context.newPage();
	await open(other, address);
	await titleField(other).fill('Typed There');
	await save(other).click();
	await expect(heading(other)).toHaveText('Typed There', SOON);
	await other.close();

	await expect(titleField(page)).toHaveValue('Typed Here');
	await save(page).click();
	const box = page.locator('[data-conflict="title"]');
	await expect(box).toContainText('Typed There', SOON);
	await box.getByRole('button', { name: 'KEEP THIS ONE' }).click();
	await save(page).click();
	await expect(heading(page)).toHaveText('Typed Here', SOON);
	await expect(page.locator('.band', { hasText: 'EDITED · TITLE, SYNOPSIS' })).toBeVisible();
});

test.describe('on THIS PHONE', () => {
	// The app is Android's WebView: Chromium, never Firefox.
	test.skip(({ browserName }) => browserName !== 'chromium', 'the app is a Chromium WebView');
	test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });

	test('the same page, at 360 px', async ({ context, page, baseURL }) => {
		await context.addInitScript(() => {
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const [id] = text.split('\u0001');
					setTimeout(() => port.onmessage?.({ data: `${id}\u0001ERR nothing in this test` }));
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
		// The import's own button is covered at this width (a fault of that screen's), so the library
		// is filled at a computer's.
		await page.setViewportSize({ width: 1280, height: 800 });
		await library(context, page, baseURL!);
		await page.setViewportSize({ width: 360, height: 780 });
		await editsAndUndoes(page, true);
		await leavesAsking(page, 'Paper Lantern, Kept');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360
		);
	});
});
