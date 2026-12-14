/**
 * The reminder to save the library (doc/LIBRARY-FILE.md, "The reminder"), where
 * a library can be lost: a row in the sidebar's foot on a computer and first in
 * MORE on a phone and a tablet, ✕, STOP REMINDING and its way back, and gone once
 * a file is saved; in a tab of Chromium and Firefox, and on THIS PHONE.
 *
 * The library is an invented backup of more than 20 series, imported through the
 * app. The 30 days are tests/library-reminder.spec.ts's: a page's made-up clock
 * doesn't reach the server in its worker.
 */
import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Locator,
	type Page
} from '@playwright/test';
import { gzipSync } from 'node:zlib';
import { backup } from '../../tests/helpers/mihon-fixture';

test.describe.configure({ timeout: 300_000 });

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
		timeout: 120_000
	});
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}
async function library(context: BrowserContext, page: Page, baseURL: string, count = 24) {
	const origin = new URL(baseURL).origin;
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);
	await open(page, '/import');
	const more = Array.from({ length: count }, (_, i) => [
		[1, 2131019126180322627n],
		[2, `/series/lantern-${i}`],
		[3, `Paper Lantern ${i}`],
		[
			16,
			[
				[1, `/chapters/lantern-${i}`],
				[2, 'Chapter 1']
			]
		],
		[100, true]
	]);
	await page.getByLabel('The backup file').setInputFiles({
		name: 'app.mihon_2026-11-02_03-14.tachibk',
		mimeType: 'application/octet-stream',
		buffer: gzipSync(backup([], more as never))
	});
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 60_000 });
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 180_000
	});
}
const reminder = (page: Page) => page.locator('[data-remind]:visible');
const away = (page: Page) => reminder(page).getByRole('button', { name: 'Not now, for 30 days' });
const settings = (page: Page) => page.locator('[data-row="save"]');
const stop = (page: Page, name: string) => settings(page).getByRole('button', { name });
/** Goes to one control by Tab alone. */
async function tabTo(page: Page, to: Locator) {
	for (let i = 0; i < 80; i++) {
		if (await to.evaluate((e) => e === document.activeElement)) return;
		await page.keyboard.press('Tab');
	}
	throw new Error('Tab never reached it');
}

test('in the sidebar, from the keyboard alone: ✕, STOP and back, and gone once saved', async ({
	context,
	page,
	baseURL
}) => {
	await library(context, page, baseURL!);
	await open(page, '/');
	const row = reminder(page);
	await expect(row).toHaveText(/SAVE THIS LIBRARY\s*NEVER SAVED · \d+ SERIES/);
	// Above IMPORT LOG, and in no accent: its ring is the text's colour.
	const foot = await page
		.locator('.side-foot a:visible')
		.evaluateAll((all) => all.map((a) => a.getAttribute('href')));
	expect(foot.indexOf('/settings/save')).toBe(foot.indexOf('/import/log') - 1);
	const colours = await row.evaluate((e) => {
		const of = (x: Element) => getComputedStyle(x).color;
		return { ring: of(e.querySelector('[aria-hidden]')!), name: of(e.querySelector('a')!) };
	});
	expect(colours.ring).toBe(colours.name);
	const box = (await row.boundingBox())!;
	// A line of it wraps where the browser's letters are wider; nothing is cut.
	expect(box.width).toBe(247);
	expect(box.height).toBeGreaterThanOrEqual(56);
	expect(await row.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);

	// The link goes to the screen, and ✕ is a stop of its own after it.
	await tabTo(page, row.getByRole('link'));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/settings\/save$/);
	await open(page, '/');
	await tabTo(page, row.getByRole('link'));
	await page.keyboard.press('Tab');
	await expect(away(page)).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(row).toHaveCount(0);
	await expect(page.locator('.side-foot a[href="/import/log"]')).toBeFocused();
	await open(page, '/');
	await expect(page.locator('.side-foot a[href="/import/log"]')).toBeVisible();
	await expect(row).toHaveCount(0);

	// Put away is not stopped. STOP is, and REMIND ME brings it back at once.
	await open(page, '/settings');
	await expect(page.locator('[data-row="cleared"]')).toContainText(
		'NO OTHER COPY · NEVER SAVED TO A FILE'
	);
	await stop(page, 'STOP REMINDING').focus();
	await page.keyboard.press('Enter');
	await expect(stop(page, 'REMIND ME')).toBeFocused();
	await expect(row).toHaveCount(0);
	await page.keyboard.press('Enter');
	await expect(stop(page, 'STOP REMINDING')).toBeVisible();
	await expect(row).toBeVisible();

	await row.getByRole('link').click();
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('button', { name: 'SAVE TO A FILE →' }).click()
	]);
	await download.path();
	await expect(page.getByRole('heading', { name: 'Saved.' })).toBeVisible();
	await expect(row).toHaveCount(0);
	await page.getByRole('link', { name: 'BACK TO SETTINGS' }).click();
	await expect(page.locator('[data-row="cleared"]')).toContainText(
		/NO OTHER COPY · SAVED \d+ [A-Z]+/
	);
	await expect(stop(page, 'STOP REMINDING')).toHaveCount(0);
});

test('first in MORE on a phone and a tablet, and gone with ✕', async ({
	context,
	page,
	baseURL
}) => {
	await library(context, page, baseURL!);
	for (const [width, height] of [
		[360, 780],
		[412, 915],
		[800, 1280]
	]) {
		await page.setViewportSize({ width, height });
		await open(page, '/');
		await expect(reminder(page)).toHaveCount(0);
		await page.getByRole('button', { name: 'MORE', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'More' });
		await expect(reminder(page)).toContainText(/NEVER SAVED · \d+ SERIES/);
		expect(await sheet.locator('a[href]').evaluateAll((all) => all[0].getAttribute('href'))).toBe(
			'/settings/save'
		);
		const box = (await reminder(page).boundingBox())!;
		expect(box.x + box.width).toBeLessThanOrEqual(width);
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
	}
	await away(page).focus();
	await page.keyboard.press('Enter');
	await expect(reminder(page)).toHaveCount(0);
	// Still in the sheet, on the row after it.
	expect(
		await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)
	).toBe(true);
	await open(page, '/');
	await page.getByRole('button', { name: 'MORE', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible();
	await expect(reminder(page)).toHaveCount(0);
});

test('a small library just made has none, and a TV has none of any size', async ({
	context,
	page,
	baseURL,
	browserName
}, info) => {
	await library(context, page, baseURL!, 2);
	await open(page, '/');
	await expect(page.locator('.side-foot a[href="/import/log"]')).toBeVisible();
	await expect(reminder(page)).toHaveCount(0);
	test.skip(browserName !== 'chromium', 'the TV app’s WebView is a Chromium');
	// A TV imports nothing, so its 24 series are brought in before the same profile
	// is opened again as the TV's. Its server lives in that browser, and is the TV's.
	const profile = info.outputPath('tv');
	const filled = await chromium.launchPersistentContext(profile, { baseURL });
	await library(filled, await filled.newPage(), baseURL!);
	await filled.close();
	const tv = await chromium.launchPersistentContext(profile, {
		baseURL,
		userAgent: 'Mozilla/5.0 Chrome/153 TsundokuTV/1.0'
	});
	const screen = await tv.newPage();
	await open(screen, '/');
	await expect(screen.locator('.grid .tile').first()).toBeVisible();
	await expect(screen.locator('.side-foot a[href="/import/log"]')).toBeVisible();
	await expect(reminder(screen)).toHaveCount(0);
	await open(screen, '/settings');
	await expect(settings(screen)).toContainText('THE TV NEVER SAVES A LIBRARY TO A FILE');
	await expect(settings(screen).getByRole('button')).toHaveCount(0);
	await tv.close();
});

test('on THIS PHONE, first in MORE', async ({ context, page, baseURL, browserName }) => {
	test.skip(browserName !== 'chromium', "the phone app's WebView is a Chromium");
	await page.setViewportSize({ width: 412, height: 915 });
	// The app as LOCAL's origin sees it: its bridge is there, and answers nothing.
	await context.addInitScript(() => {
		const port = {
			onmessage: null as ((e: { data: string }) => void) | null,
			postMessage(text: string) {
				const id = text.split('\u0001')[0];
				queueMicrotask(() => port.onmessage?.({ data: `${id}\u0001ERR nothing in this test` }));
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
	await library(context, page, baseURL!);
	await open(page, '/');
	await page.getByRole('button', { name: 'MORE', exact: true }).click();
	await expect(reminder(page)).toContainText(/NEVER SAVED · \d+ SERIES/);
	await away(page).click();
	await expect(reminder(page)).toHaveCount(0);
});
