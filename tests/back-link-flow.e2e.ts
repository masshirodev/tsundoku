import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { startTagWorld, type TagWorld } from './helpers/tag-world';

/**
 * The app's own ← buttons go back the way the browser's back does
 * (doc/NAVIGATION.md, "How a back link decides"), walked through the library,
 * the series screen, the reader, /links, the highlights and the duplicates:
 * one step back when the app is behind, saying the screen it names only when
 * the step lands there, and its own address in place of the entry when nothing
 * is behind (a page opened directly, or reloaded at the start of the tab).
 * Each press is asserted by where it lands and by SvelteKit's index of the
 * entry, never by an `href`. A `-flow` file, so it runs once, in
 * tablet-portrait, the size the flows walk; reading is incognito, so nothing
 * here writes a reading log on the shared database. The LINK case writes a
 * link, so it runs on a world of its own (tests/helpers/tag-world.ts).
 */

/** SvelteKit's index of the entry the page is on, and how long the tab's history is. */
const entry = (page: Page) =>
	page.evaluate(() => ({
		index: (history.state as Record<string, number> | null)?.['sveltekit:history'],
		length: history.length
	}));
const indexOf = async (page: Page) => (await entry(page)).index;

/** Follows an in-app link the way a tap on one does: SvelteKit's router takes it. */
const follow = (page: Page, path: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, path);

test.beforeEach(async ({ page }) => {
	await page
		.context()
		.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
});

/** The reader's chrome, shown by a tap at the top, as the reader does it. */
async function readerChrome(page: Page) {
	await page.waitForLoadState('networkidle');
	const vp = page.viewportSize()!;
	await page.touchscreen.tap(vp.width / 2, 30);
}

test('library, series, reader, and back by each ←: one step each, each saying the screen it lands on', async ({
	page
}) => {
	await page.goto('/');
	await page.waitForLoadState('networkidle');
	const library = await indexOf(page);
	await page.locator('.cont a').first().click();
	await page.waitForURL(/\/series\/\d+/);
	const series = page.url();
	const seriesAt = await indexOf(page);
	await page.locator('a.cta').click();
	await page.waitForURL(/\/read\//);
	await readerChrome(page);

	const toSeries = page.getByRole('banner', { name: 'Reader' }).locator('a.back');
	await expect(toSeries).toHaveAttribute('aria-label', 'Back to the series');
	await toSeries.click();
	await page.waitForURL(series);
	expect(await indexOf(page)).toBe(seriesAt);

	const toLibrary = page.getByRole('banner', { name: 'Series' }).locator('a.back');
	// Opened from a CONTINUE row it names that: CONTINUE · LIBRARY, the step's own screen.
	await expect(toLibrary.locator('[data-back-word]')).toHaveText(/LIBRARY$/);
	await toLibrary.click();
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	expect(await indexOf(page)).toBe(library);
});

test('CONTINUE’s ▶ into the reader: its ← is one step, back to the library, and says Back', async ({
	page
}) => {
	await page.goto('/');
	await page.waitForLoadState('networkidle');
	const library = await indexOf(page);
	await page
		.locator('.cont')
		.getByRole('button', { name: /^Resume / })
		.first()
		.click();
	await page.waitForURL(/\/read\//);
	await readerChrome(page);
	const back = page.getByRole('banner', { name: 'Reader' }).locator('a.back');
	// It names the series, and the step lands on the library: it says so.
	await expect(back).toHaveAttribute('aria-label', 'Back');
	await back.click();
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	expect(await indexOf(page)).toBe(library);
});

test('the highlights’ and the duplicates’ ← go back to the library they were opened from', async ({
	page
}) => {
	for (const path of ['/highlights', '/duplicates']) {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await follow(page, path);
		await page.waitForURL(new RegExp(`${path}$`));
		await page.waitForLoadState('networkidle');
		const back = page.locator('a.back').first();
		if (path === '/duplicates')
			await expect(back.locator('[data-back-word]')).toHaveText('LIBRARY');
		await back.click();
		await page.waitForURL(/\/(\?.*)?$/);
		await expect(page.locator('.grid .tile').first()).toBeVisible();
		expect(await indexOf(page), path).toBe(library);
	}
});

test('opened directly, or reloaded at the start of the tab, ← opens its address in the entry’s place', async ({
	page
}) => {
	await page.goto('/duplicates');
	await page.reload();
	await page.waitForLoadState('networkidle');
	const start = await entry(page);
	await page.locator('a.back').first().click();
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	// The same entry, and no new one: nothing is behind the library to come back here by.
	expect(await entry(page)).toEqual(start);
});

test('the ← on a series still loading stays on the screen being left, which is where the series’ own ← lands', async ({
	page
}) => {
	// An app screen first, so the library has an entry of the app behind it.
	await page.goto('/duplicates');
	await page.waitForLoadState('networkidle');
	await follow(page, '/');
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	await page.waitForLoadState('networkidle');
	const library = await indexOf(page);
	// The series' data held, so its outline stays up and no entry is pushed for it yet.
	let release: () => void = () => {};
	const held = new Promise<void>((r) => (release = r));
	let delivered = false;
	await page.route('**/series/*/__data.json**', async (route) => {
		await held;
		await route.continue().catch(() => undefined);
		delivered = true;
	});
	try {
		await page.locator('.grid .tile').first().click();
		const outline = page.locator('.series[aria-busy="true"]');
		await expect(outline).toBeVisible();
		await outline.locator('a.cell.back').click();
		await expect(outline).toBeHidden();
		expect(new URL(page.url()).pathname).toBe('/');
		expect(await indexOf(page)).toBe(library);
		await expect(page.locator('.grid .tile').first()).toBeVisible();
	} finally {
		release();
	}
	// The series' answer, let go now, opens nothing: its navigation was ended.
	// Delivered first, so the check below is after the thing that could move it.
	await expect.poll(() => delivered).toBe(true);
	await page.waitForTimeout(500);
	expect(new URL(page.url()).pathname).toBe('/');
	expect(await indexOf(page)).toBe(library);
	await expect(page.locator('.series')).toHaveCount(0);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('on a back or forward trip into a series', () => {
	// The app's service worker fetches a revisited page's data itself, where
	// `page.route` cannot see it; blocked, the page's own fetch is the one held.
	test.use({ serviceWorkers: 'block' });

	test('the ← on the series still loading steps back from the series’ own entry, as the series’ ← does', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await page.locator('.grid .tile').first().click();
		await page.waitForURL(/\/series\/\d+/);
		await page.waitForLoadState('networkidle');
		const series = await indexOf(page);
		await follow(page, '/duplicates');
		await page.waitForURL(/\/duplicates$/);
		await page.waitForLoadState('networkidle');
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let delivered = false;
		await page.route('**/series/*/__data.json**', async (route) => {
			await held;
			await route.continue().catch(() => undefined);
			delivered = true;
		});
		try {
			// Back into the series: the browser is on its entry while its data is held.
			await page.evaluate(() => history.back());
			const outline = page.locator('.series[aria-busy="true"]');
			await expect(outline).toBeVisible();
			expect(await indexOf(page)).toBe(series);
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			await expect.poll(() => new URL(page.url()).pathname).toBe('/');
			expect(await indexOf(page)).toBe(library);
			await expect(page.locator('.grid .tile').first()).toBeVisible();
		} finally {
			release();
		}
		// The held answer delivered, nothing moves: the trip into the series was ended.
		await expect.poll(() => delivered).toBe(true);
		await page.waitForTimeout(500);
		expect(new URL(page.url()).pathname).toBe('/');
		expect(await indexOf(page)).toBe(library);
		await expect(page.locator('.series')).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});
});

test.describe('after a LINK on /links', () => {
	let world: TagWorld;
	test.beforeAll(async () => {
		world = await startTagWorld('back-link-flow');
	});
	test.afterAll(async () => {
		await world?.stop();
	});

	test('the series it was opened from comes back by a step, its LISTS line and TO LINK count current', async ({
		page
	}) => {
		// The layout's own count, in the sidebar's foot: in the page at every size, drawn on the desktop.
		const toLink = page.locator('.side-foot a[href="/links"] .n');
		await page.goto(`${world.base}/?sort=title`);
		await page.waitForLoadState('networkidle');
		const before = Number(await toLink.textContent());
		expect(before).toBeGreaterThan(1);
		await page.locator('.grid .tile', { hasText: 'Return of the Mount Hua Sect' }).first().click();
		await page.waitForURL(/\/series\/\d+/);
		const series = page.url();
		const seriesAt = await indexOf(page);
		const anilist = page.locator('[data-row="lists"] [data-line="anilist"]');
		await expect(anilist.locator('.t')).toHaveText('Not linked');
		await anilist.getByRole('link', { name: 'FIND' }).click();
		await page.waitForURL(/\/links\?series=\d+/);
		await page.locator('.cand').first().click();
		await page.locator('.actions button').last().click();
		// One series: the decision ends the review and goes back to it, by a step.
		await page.waitForURL(series);
		expect(await indexOf(page)).toBe(seriesAt);
		await expect(anilist.locator('.t')).toHaveText('Return of the Blossoming Blade');
		await expect(toLink).toHaveText(String(before - 1));
	});
});
