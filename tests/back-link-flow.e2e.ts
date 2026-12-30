import type { Page, Route } from '@playwright/test';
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

/**
 * Holds every page's data from now on, as a workstation not answering holds
 * it: the screen drawn included, so a way back that asked for anything would
 * stay waiting. `asked` counts the asks, `urls` names them by path, and
 * `delivered` counts the answers let go.
 */
async function holdEveryData(page: Page) {
	let release: () => void = () => {};
	const held = new Promise<void>((r) => (release = r));
	const counts = { asked: 0, delivered: 0, urls: [] as string[] };
	await page.route(
		(u) => u.pathname.endsWith('/__data.json'),
		async (route) => {
			counts.asked += 1;
			counts.urls.push(new URL(route.request().url()).pathname);
			await held;
			await route.continue().catch(() => undefined);
			counts.delivered += 1;
		}
	);
	return { release: () => release(), counts };
}

const pathOf = (page: Page) => new URL(page.url()).pathname;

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

test.describe('a series whose data is held', () => {
	// The series' data is held with page.route, and every __data.json is the
	// service worker's to answer once it controls the page, where the route
	// cannot hold it.
	test.use({ serviceWorkers: 'block' });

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
			// It lands on the library, and says so.
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('LIBRARY');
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

	test('after a back taken while the series loads, its ← steps back to the library it was opened from', async ({
		page
	}) => {
		await page.goto('/duplicates');
		await page.waitForLoadState('networkidle');
		await follow(page, '/');
		await page.waitForURL(/\/(\?.*)?$/);
		await expect(page.locator('.grid .tile').first()).toBeVisible();
		await page.waitForLoadState('networkidle');
		const library = await entry(page);
		const hold = await holdEveryData(page);
		const outline = page.locator('.series[aria-busy="true"]');
		try {
			await page.locator('.grid .tile').first().click();
			await expect(outline).toBeVisible();
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('LIBRARY');
			// A back while the series is on its way: SvelteKit runs no
			// beforeNavigate for it, the window moves to the duplicates' entry,
			// and the outline stays up, the series still being what is waited for.
			await page.evaluate(() => history.back());
			await expect.poll(() => pathOf(page)).toBe('/duplicates');
			await expect(outline).toBeVisible();
			const asked = hold.counts.asked;
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			await expect.poll(() => pathOf(page)).toBe('/');
			expect(await entry(page)).toEqual(library);
			expect(hold.counts.asked, 'the way back asked nothing').toBe(asked);
			await expect(page.locator('.grid .tile').first()).toBeVisible();
		} finally {
			hold.release();
		}
		// The series' answer and the duplicates', let go now, open nothing.
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(2);
		await page.waitForTimeout(500);
		expect(pathOf(page)).toBe('/');
		expect(await entry(page)).toEqual(library);
		await expect(page.locator('.series')).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});
	test('on an entry a hash link added, its ← ends the wait at one press, in place', async ({
		page
	}) => {
		await page.goto('/duplicates');
		await page.waitForLoadState('networkidle');
		await follow(page, '/');
		await page.waitForURL(/\/(\?.*)?$/);
		await expect(page.locator('.grid .tile').first()).toBeVisible();
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		// A link to a place on the same screen: the browser adds an entry, and
		// SvelteKit gives it the next index with no navigation, so nothing lands
		// and the library is still the screen drawn.
		await follow(page, '#x');
		await expect.poll(() => new URL(page.url()).hash).toBe('#x');
		await expect.poll(() => indexOf(page)).toBe(library! + 1);
		expect(pathOf(page)).toBe('/');
		const hashed = await entry(page);
		const hold = await holdEveryData(page);
		const outline = page.locator('.series[aria-busy="true"]');
		try {
			await page.locator('.grid .tile').first().click();
			await expect(outline).toBeVisible();
			const asked = hold.counts.asked;
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			expect(pathOf(page)).toBe('/');
			expect(new URL(page.url()).hash).toBe('#x');
			expect(await entry(page)).toEqual(hashed);
			expect(hold.counts.asked, 'the way back asked nothing').toBe(asked);
			await expect(page.locator('.grid .tile').first()).toBeVisible();
		} finally {
			hold.release();
		}
		// The series' answer, let go now, opens nothing.
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(1);
		await page.waitForTimeout(500);
		expect(pathOf(page)).toBe('/');
		expect(await entry(page)).toEqual(hashed);
		await expect(page.locator('.series')).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});
});

test.describe('after a search took go=1 off its address', () => {
	// The series is opened once first, for its address. Its data is then held
	// with page.route, and every __data.json is the service worker's to answer
	// once it controls the page, where the route cannot hold it.
	test.use({ serviceWorkers: 'block' });

	test('the ← on a series still loading stays on the search, and says BACK', async ({ page }) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await page.locator('.grid .tile').first().click();
		await page.waitForURL(/\/series\/\d+/);
		const href = new URL(page.url()).pathname;
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		// A search reached by the app's router, with a go it takes off its own
		// address (replaceState): the window then says /search?q=…, while the
		// page still draws …&go=1.
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const search = await indexOf(page);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let delivered = false;
		await page.route('**/series/*/__data.json**', async (route) => {
			await held;
			await route.continue().catch(() => undefined);
			delivered = true;
		});
		try {
			await follow(page, href);
			const outline = page.locator('.series[aria-busy="true"]');
			await expect(outline).toBeVisible();
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('BACK');
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			await expect.poll(() => new URL(page.url()).pathname).toBe('/search');
			expect(new URL(page.url()).searchParams.get('go')).toBeNull();
			expect(await indexOf(page)).toBe(search);
		} finally {
			release();
		}
		await expect.poll(() => delivered).toBe(true);
		await page.waitForTimeout(500);
		expect(new URL(page.url()).pathname).toBe('/search');
		expect(await indexOf(page)).toBe(search);
		await expect(page.locator('.series')).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	/** The series' address, from a first visit, then the library and a search that took go=1 off its address. */
	async function seriesFromSearch(page: Page) {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await page.locator('.grid .tile').first().click();
		await page.waitForURL(/\/series\/\d+/);
		const href = new URL(page.url()).pathname;
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		return href;
	}

	test('after a back taken while the series loads, its ← steps back to the search it was opened from', async ({
		page
	}) => {
		const href = await seriesFromSearch(page);
		const search = await entry(page);
		const hold = await holdEveryData(page);
		const outline = page.locator('.series[aria-busy="true"]');
		try {
			await follow(page, href);
			await expect(outline).toBeVisible();
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('BACK');
			// A back while the series is on its way: SvelteKit runs no
			// beforeNavigate for it, the window moves to the library's entry,
			// and the outline stays up, the series still being what is waited for.
			await page.evaluate(() => history.back());
			await expect.poll(() => pathOf(page)).toBe('/');
			await expect(outline).toBeVisible();
			const asked = hold.counts.asked;
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			await expect.poll(() => pathOf(page)).toBe('/search');
			expect(new URL(page.url()).searchParams.get('go')).toBeNull();
			expect(await entry(page)).toEqual(search);
			// The pointer over the ← preloads its own address, the library's
			// (`data-sveltekit-preload-data="hover"`, src/app.html): that ask is
			// the link's, not the way back's.
			expect(
				hold.counts.urls.slice(asked).filter((u) => u !== '/__data.json'),
				'the way back asked nothing'
			).toEqual([]);
		} finally {
			hold.release();
		}
		// The series' answer and the library's, let go now, open nothing.
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(2);
		await page.waitForTimeout(500);
		expect(pathOf(page)).toBe('/search');
		expect(await entry(page)).toEqual(search);
		await expect(page.locator('.series')).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	test('a back taken before the series’ outline shows: its ← names the search it steps back to', async ({
		page
	}) => {
		const href = await seriesFromSearch(page);
		const search = await entry(page);
		const hold = await holdEveryData(page);
		const outline = page.locator('.series[aria-busy="true"]');
		try {
			await follow(page, href);
			// The progress line says the series' navigation has begun (its
			// beforeNavigate ran). Then the back: with no tile to draw from, the
			// outline shows only from a second in, so it mounts with the window
			// already moved.
			await expect(page.getByRole('progressbar', { name: 'Loading' }).first()).toBeVisible();
			const upFirst = await page.evaluate(() => {
				const up = document.querySelector('.series[aria-busy="true"]') !== null;
				history.back();
				return up;
			});
			expect(upFirst, 'the back came before the outline').toBe(false);
			await expect.poll(() => pathOf(page)).toBe('/');
			await expect(outline).toBeVisible();
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('BACK');
			await outline.locator('a.cell.back').click();
			await expect(outline).toBeHidden();
			await expect.poll(() => pathOf(page)).toBe('/search');
			expect(await entry(page)).toEqual(search);
		} finally {
			hold.release();
		}
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	/**
	 * From `/search?q=a`, a tap to HISTORY whose data never comes, until the
	 * stalled band's ← BACK: it stays on the address the window shows, with no
	 * `go`, in the same entry, and still once the held answer arrives.
	 */
	async function stayFromSearch(page: Page) {
		const search = await indexOf(page);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let delivered = false;
		await page.route('**/history/__data.json*', async (route) => {
			await held;
			await route.continue().catch(() => undefined);
			delivered = true;
		});
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			await follow(page, '/history');
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			await page.getByRole('button', { name: '← BACK' }).click();
			await expect(stalled).toHaveCount(0);
			expect(new URL(page.url()).pathname).toBe('/search');
			expect(new URL(page.url()).search, 'no go= put back').toBe('?q=a');
			expect(await indexOf(page)).toBe(search);
		} finally {
			release();
		}
		// The stay replaced the stalled navigation: its answer, arriving, lands nowhere.
		await expect.poll(() => delivered).toBe(true);
		await page.waitForTimeout(500);
		expect(new URL(page.url()).pathname).toBe('/search');
		expect(new URL(page.url()).search).toBe('?q=a');
		expect(await indexOf(page)).toBe(search);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	}

	test('reached by the router, the stalled band’s ← BACK stays on its address, go and all left off', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		await stayFromSearch(page);
	});

	test('opened by address, the stalled band’s ← BACK stays on its address, go and all left off', async ({
		page
	}) => {
		test.setTimeout(45_000);
		// A whole load: the search takes go off a tick after it mounts.
		await page.goto('/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		await stayFromSearch(page);
	});

	test('on a back trip that stalls, the band’s ← BACK stays on the screen being left', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		await follow(page, '/history');
		await expect.poll(() => new URL(page.url()).pathname).toBe('/history');
		await page.waitForLoadState('networkidle');
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let delivered = false;
		await page.route('**/search/__data.json*', async (route) => {
			await held;
			await route.continue().catch(() => undefined);
			delivered = true;
		});
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			// Back: the window moves to the search's entry first, while the
			// history screen is still the one drawn.
			await page.evaluate(() => history.back());
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			expect(new URL(page.url()).pathname, 'the window is on its way').toBe('/search');
			await page.getByRole('button', { name: '← BACK' }).click();
			await expect(stalled).toHaveCount(0);
			await expect.poll(() => new URL(page.url()).pathname).toBe('/history');
		} finally {
			release();
		}
		await expect.poll(() => delivered).toBe(true);
		await page.waitForTimeout(500);
		expect(new URL(page.url()).pathname, 'the held search landed nowhere').toBe('/history');
		await expect(stalled).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	test('on a back trip that stalls, ← BACK steps back to HISTORY, and the same back then reaches the search', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const search = await indexOf(page);
		await follow(page, '/history');
		await expect.poll(() => pathOf(page)).toBe('/history');
		await page.waitForLoadState('networkidle');
		const before = await entry(page);
		const hold = await holdEveryData(page);
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			await page.evaluate(() => history.back());
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			expect(pathOf(page), 'the window is on the search’s entry').toBe('/search');
			const asked = hold.counts.asked;
			await page.getByRole('button', { name: '← BACK' }).click();
			await expect(stalled).toHaveCount(0);
			await expect.poll(() => pathOf(page)).toBe('/history');
			// HISTORY's own entry, by a step: nothing written over the search's,
			// and nothing asked of the workstation.
			expect(await entry(page)).toEqual(before);
			expect(hold.counts.asked, 'the way back asked nothing').toBe(asked);
		} finally {
			hold.release();
		}
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(1);
		await page.waitForTimeout(500);
		expect(pathOf(page), 'the held search landed nowhere').toBe('/history');
		expect(await entry(page)).toEqual(before);
		// The search's entry is still the search's: the same back reaches it now.
		await page.evaluate(() => history.back());
		await expect.poll(() => pathOf(page)).toBe('/search');
		expect(await indexOf(page)).toBe(search);
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	test('on a forward trip that stalls, ← BACK steps back to the search, and the same forward then reaches HISTORY', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const search = await indexOf(page);
		await follow(page, '/history');
		await expect.poll(() => pathOf(page)).toBe('/history');
		await page.waitForLoadState('networkidle');
		const historyAt = await indexOf(page);
		await page.evaluate(() => history.back());
		await expect.poll(() => pathOf(page)).toBe('/search');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const before = await entry(page);
		expect(before.index).toBe(search);
		const hold = await holdEveryData(page);
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			await page.evaluate(() => history.forward());
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			expect(pathOf(page), 'the window is on HISTORY’s entry').toBe('/history');
			const asked = hold.counts.asked;
			// Pressed again before the step lands, twice: before the window moves
			// (a second step would go one entry past the search), and on the
			// step's own popstate, the window on the search's entry and the
			// screen not yet drawn again (a stay in place there, asking nothing).
			await page.evaluate(() => {
				const back = [...document.querySelectorAll('button')].find(
					(b) => b.textContent === '← BACK'
				)!;
				addEventListener('popstate', () => back.click(), { once: true });
				back.click();
				back.click();
			});
			await expect(stalled).toHaveCount(0);
			await expect.poll(() => pathOf(page)).toBe('/search');
			expect(new URL(page.url()).search, 'no go= put back').toBe('?q=a');
			expect(await entry(page)).toEqual(before);
			expect(hold.counts.asked, 'the way back asked nothing').toBe(asked);
		} finally {
			hold.release();
		}
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(1);
		await page.waitForTimeout(500);
		expect(pathOf(page), 'the held HISTORY landed nowhere').toBe('/search');
		expect(await entry(page)).toEqual(before);
		// HISTORY's entry is still HISTORY's: the same forward reaches it now.
		await page.evaluate(() => history.forward());
		await expect.poll(() => pathOf(page)).toBe('/history');
		expect(await indexOf(page)).toBe(historyAt);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});

	test('after a back taken during the stall, the band’s ← BACK stays on the screen drawn', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const search = await indexOf(page);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let delivered = 0;
		const hold = async (route: Route) => {
			await held;
			await route.continue().catch(() => undefined);
			delivered += 1;
		};
		await page.route('**/history/__data.json*', hold);
		// The library's data, which the back below asks for and the base's stay
		// went on to: held too, as a workstation not answering holds it.
		await page.route((u) => u.pathname === '/__data.json', hold);
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			await follow(page, '/history');
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			// A back while the push is still in flight: SvelteKit runs no
			// beforeNavigate for it, and the window moves to the library's entry.
			await page.evaluate(() => history.back());
			await expect.poll(() => new URL(page.url()).pathname).toBe('/');
			await page.getByRole('button', { name: '← BACK' }).click();
			await expect(stalled).toHaveCount(0);
			await expect.poll(() => new URL(page.url()).pathname).toBe('/search');
			// By a step to the search's own entry: the library's entry is left the library's.
			expect(await indexOf(page)).toBe(search);
		} finally {
			release();
		}
		// Both held answers, arriving, land nowhere.
		await expect.poll(() => delivered).toBeGreaterThanOrEqual(2);
		await page.waitForTimeout(500);
		expect(new URL(page.url()).pathname).toBe('/search');
		expect(await indexOf(page)).toBe(search);
		await expect(stalled).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});
	test('on an entry a hash link added, the stalled band’s ← BACK ends the wait at one press, in place', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/search?q=a&go=1');
		await expect.poll(() => new URL(page.url()).search).toBe('?q=a');
		await page.waitForLoadState('networkidle');
		const search = await indexOf(page);
		// A link to a place on the same screen: the browser adds an entry, and
		// SvelteKit gives it the next index with no navigation, so nothing lands
		// and the search is still the screen drawn.
		await follow(page, '#x');
		await expect.poll(() => new URL(page.url()).hash).toBe('#x');
		await expect.poll(() => indexOf(page)).toBe(search! + 1);
		expect(pathOf(page)).toBe('/search');
		const hashed = await entry(page);
		const hold = await holdEveryData(page);
		const stalled = page.getByText('○ WORKSTATION NOT ANSWERING');
		try {
			await follow(page, '/history');
			await expect(stalled).toBeVisible({ timeout: 12_000 });
			const asked = hold.counts.asked;
			await page.getByRole('button', { name: '← BACK' }).click();
			await expect(stalled).toHaveCount(0);
			expect(pathOf(page)).toBe('/search');
			expect(new URL(page.url()).search, 'no go= put back').toBe('?q=a');
			expect(new URL(page.url()).hash).toBe('#x');
			// The entry the hash link added, in its place: none added, none left.
			expect(await entry(page)).toEqual(hashed);
			expect(hold.counts.asked, 'the way back asked nothing').toBe(asked);
		} finally {
			hold.release();
		}
		await expect.poll(() => hold.counts.delivered).toBeGreaterThanOrEqual(1);
		await page.waitForTimeout(500);
		expect(pathOf(page), 'the held HISTORY landed nowhere').toBe('/search');
		expect(await entry(page)).toEqual(hashed);
		await expect(stalled).toHaveCount(0);
		await page.unrouteAll({ behavior: 'ignoreErrors' });
	});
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
			// The step lands on the library, behind the series' entry: it says so.
			await expect(outline.locator('a.cell.back .back-label')).toHaveText('LIBRARY');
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

/**
 * The screens the sidebar and MORE open from anywhere (SETTINGS, WORDS,
 * HISTORY, HELP and a topic, GET STARTED): each ← is a back link, walked by
 * the four ways a screen is reached. A tap (here `follow`, the router's own
 * push), a plain link opened directly, a step back or forward through history,
 * and a whole load in the middle of the walk.
 */
test.describe('the screens the sidebar opens', () => {
	const screens = [
		{ path: '/settings', title: /^Settings · / },
		{ path: '/words', title: /^Words · / },
		{ path: '/history', title: /^History · / },
		{ path: '/help', title: /^Help · / },
		{ path: '/start', title: /^Get started · / }
	];
	const back = (page: Page) => page.locator('a.back').first();
	const onLibrary = async (page: Page) => {
		await page.waitForURL(/\/(\?.*)?$/);
		await expect(page).toHaveTitle('tsundoku');
		await expect(page.locator('.grid .tile').first()).toBeVisible();
	};

	for (const { path, title } of screens) {
		test(`${path}: tapped from the library, its ← LIBRARY is one step back, and stays one after a forward step and a reload`, async ({
			page
		}) => {
			await page.goto('/');
			await page.waitForLoadState('networkidle');
			const library = await indexOf(page);
			await follow(page, path);
			await expect(page).toHaveTitle(title);
			const at = await indexOf(page);
			expect(at).toBe(library! + 1);
			await expect(back(page).locator('[data-back-word]')).toHaveText('LIBRARY');
			await back(page).click();
			await onLibrary(page);
			expect(await indexOf(page)).toBe(library);

			// Forward again (a popstate), then ←: still the one step.
			await page.goForward();
			await expect(page).toHaveTitle(title);
			expect(await indexOf(page)).toBe(at);
			await back(page).click();
			await onLibrary(page);
			expect(await indexOf(page)).toBe(library);

			// Reloaded in the middle of the walk, the entry keeps what was behind it.
			await page.goForward();
			await expect(page).toHaveTitle(title);
			await page.reload();
			await page.waitForLoadState('networkidle');
			expect(await indexOf(page)).toBe(at);
			await expect(back(page).locator('[data-back-word]')).toHaveText('LIBRARY');
			await back(page).click();
			await onLibrary(page);
			expect(await indexOf(page)).toBe(library);
		});

		test(`${path}: opened directly, its ← opens the library in the entry’s place`, async ({
			page
		}) => {
			await page.goto(path);
			await page.waitForLoadState('networkidle');
			const start = await entry(page);
			await expect(back(page).locator('[data-back-word]')).toHaveText('LIBRARY');
			await back(page).click();
			await onLibrary(page);
			// The same entry, and no new one: nothing is behind the library to come back here by.
			expect(await entry(page)).toEqual(start);
		});
	}

	test('SETTINGS opened from a series says BACK, and steps back to the series', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await page.locator('.grid .tile').first().click();
		await page.waitForURL(/\/series\/\d+/);
		await page.waitForLoadState('networkidle');
		const series = page.url();
		const seriesAt = await indexOf(page);
		await follow(page, '/settings');
		await expect(page).toHaveTitle(/^Settings · /);
		await expect(back(page).locator('[data-back-word]')).toHaveText('BACK');
		await back(page).click();
		await page.waitForURL(series);
		expect(await indexOf(page)).toBe(seriesAt);
		await expect(page.getByRole('banner', { name: 'Series' })).toBeVisible();
	});

	test('HELP and its topics: ← steps back through what was walked, and never opens one from the other', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await follow(page, '/help');
		await expect(page).toHaveTitle(/^Help · /);
		const help = await indexOf(page);
		await page.locator('a.topic[href="/help/reading"]').click();
		await page.waitForURL(/\/help\/reading$/);
		const first = await indexOf(page);
		// The topic's → to the next one is a way on: a push.
		await page.locator('nav.near a.next').click();
		await page.waitForURL(/\/help\/downloading$/);
		expect(await indexOf(page)).toBe(first! + 1);

		// ← HELP from the second topic lands on the first, and says so: BACK.
		await expect(back(page).locator('[data-back-word]')).toHaveText('BACK');
		await back(page).click();
		await page.waitForURL(/\/help\/reading$/);
		expect(await indexOf(page)).toBe(first);
		// From the first, it is HELP behind.
		await expect(back(page).locator('[data-back-word]')).toHaveText('HELP');
		await back(page).click();
		await page.waitForURL(/\/help$/);
		expect(await indexOf(page)).toBe(help);
		// And HELP's ← LIBRARY leaves: no topic opens again.
		await expect(back(page).locator('[data-back-word]')).toHaveText('LIBRARY');
		await back(page).click();
		await onLibrary(page);
		expect(await indexOf(page)).toBe(library);
	});

	test('a topic opened directly: ← HELP opens HELP in its place, whose ← then opens the library', async ({
		page
	}) => {
		await page.goto('/help/reading');
		await page.waitForLoadState('networkidle');
		const start = await entry(page);
		await expect(back(page).locator('[data-back-word]')).toHaveText('HELP');
		await back(page).click();
		await page.waitForURL(/\/help$/);
		expect(await entry(page)).toEqual(start);
		await back(page).click();
		await onLibrary(page);
		expect(await entry(page)).toEqual(start);
	});

	test('HISTORY’s EARLIER is a step on the same screen: ← then steps back to the first page, saying BACK', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await follow(page, '/history');
		await expect(page).toHaveTitle(/^History · /);
		const first = await indexOf(page);
		// EARLIER → is a link to the same path with `?before=`; the seed reads
		// under 60 days, so it is followed by its address, as a tap on it is.
		await follow(page, '/history?before=2000-01-01&n=61');
		await page.waitForURL(/\/history\?before=/);
		expect(await indexOf(page)).toBe(first! + 1);
		await expect(back(page).locator('[data-back-word]')).toHaveText('BACK');
		await back(page).click();
		await page.waitForURL(/\/history$/);
		expect(await indexOf(page)).toBe(first);
		await expect(back(page).locator('[data-back-word]')).toHaveText('LIBRARY');
		await back(page).click();
		await onLibrary(page);
		expect(await indexOf(page)).toBe(library);
	});
});

test.describe('HELP in Portuguese', () => {
	test.use({ locale: 'pt-BR' });

	test('its ← names BIBLIOTECA with the library behind, and says VOLTAR, never BACK, when the step lands elsewhere', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/help');
		await page.waitForURL(/\/help$/);
		const word = page.locator('a.back').first().locator('[data-back-word]');
		await expect(word).toHaveText('BIBLIOTECA');
		await page.locator('a.topic[href="/help/reading"]').click();
		await page.waitForURL(/\/help\/reading$/);
		await page.locator('nav.near a.next').click();
		await page.waitForURL(/\/help\/downloading$/);
		await expect(word).toHaveText('VOLTAR');
		// GET STARTED, opened from a topic, says the same.
		await follow(page, '/start');
		await page.waitForURL(/\/start$/);
		await expect(word).toHaveText('VOLTAR');
	});
});

/**
 * SETTINGS' section index, on a wide screen that is not the desktop (where the
 * ← is drawn): a tap scrolls to its section and is no history entry.
 */
test.describe('SETTINGS’ index, wide', () => {
	// The service worker fetches a revisited page's data itself, where
	// `page.route` cannot see it: blocked, the refresh case holds the page's own.
	test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });

	test('three section taps, then ← LIBRARY: one step to the library, and the browser’s back agrees', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await follow(page, '/settings');
		await expect(page).toHaveTitle(/^Settings · /);
		const at = await entry(page);
		const index = page.getByRole('navigation', { name: 'Sections' });
		await expect(index).toBeVisible();
		const links = index.getByRole('link');
		for (const n of [3, 1, 4]) {
			const a = links.nth(n);
			const id = (await a.getAttribute('href'))!.slice(1);
			await a.click();
			await expect(page).toHaveURL(new RegExp(`#${id}$`));
			await expect
				.poll(() =>
					page.locator(`#${id}`).evaluate((el) => Math.round(el.getBoundingClientRect().top))
				)
				.toBeLessThan(400);
		}
		// The taps pushed nothing: the same entry, the same length.
		expect(await entry(page)).toEqual(at);
		await expect(page.locator('.bar a.back [data-back-word]')).toHaveText('LIBRARY');
		await page.locator('.bar a.back').click();
		await onLibraryWide(page);
		expect(await indexOf(page)).toBe(library);

		// The browser's back from the settings lands on the library too.
		await page.goForward();
		await expect(page).toHaveTitle(/^Settings · /);
		await page.goBack();
		await onLibraryWide(page);
		expect(await indexOf(page)).toBe(library);
	});

	test('a back press while SETTINGS’ refresh is answered still lands on the library', async ({
		page
	}) => {
		// The arrival's `renew` is answered while the library is still loading:
		// its refresh of SETTINGS must not take the navigation over.
		let releaseRenew!: () => void;
		const renewHeld = new Promise<void>((r) => (releaseRenew = r));
		let renewAsked = false;
		await page.route(
			(url) => url.pathname === '/settings' && url.search === '?/renew',
			async (route) => {
				renewAsked = true;
				await renewHeld;
				await route.continue();
			}
		);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		const library = await indexOf(page);
		await follow(page, '/settings');
		await expect(page).toHaveTitle(/^Settings · /);
		await expect.poll(() => renewAsked).toBe(true);

		let releaseLibrary!: () => void;
		const libraryHeld = new Promise<void>((r) => (releaseLibrary = r));
		let libraryAsked = false;
		await page.route(
			(url) => url.pathname === '/__data.json',
			async (route) => {
				libraryAsked = true;
				await libraryHeld;
				await route.continue();
			}
		);
		await page.locator('.bar a.back').click();
		await page.waitForURL(/\/(\?.*)?$/);
		await expect.poll(() => libraryAsked).toBe(true);
		const answered = page.waitForResponse(
			(r) => new URL(r.url()).pathname === '/settings' && r.request().method() === 'POST'
		);
		releaseRenew();
		await answered;
		// Time for the page to read the answer and decide on its refresh.
		await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
		releaseLibrary();
		await onLibraryWide(page);
		expect(await indexOf(page)).toBe(library);
	});

	test('?section= still opens the page at its section', async ({ page }) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/settings?section=watching');
		await expect(page).toHaveTitle(/^Settings · /);
		await expect
			.poll(() =>
				page.locator('#s-watching').evaluate((el) => Math.round(el.getBoundingClientRect().top))
			)
			.toBeLessThan(400);
	});
});

async function onLibraryWide(page: Page) {
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page).toHaveTitle('tsundoku');
}
