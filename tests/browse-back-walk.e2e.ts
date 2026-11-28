import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { resetEngine } from './browse-world';
import { SOURCE, previewId, startTagWorld, type TagWorld } from './helpers/tag-world';

/**
 * Walks through BROWSE and back by each screen's own ←, which goes back the
 * way the browser's back does (doc/NAVIGATION.md, "How a back link decides"):
 * one step back when the app is behind, its own address in place of the
 * entry when nothing is. Each press is asserted by where it lands (the URL and
 * the screen drawn), never by an `href`, and the whole walk back is one list
 * of screens, so a pair of ←s that open each other cannot pass. A `browse-*`
 * file, so it runs in the `browse` project: BROWSE's catalog and its LATEST
 * list need the browse world's fake engine, and a tag on a preview needs the
 * tag world's (tests/helpers/tag-world.ts), which this file starts itself.
 */

/** SvelteKit's index of the entry the page is on, and how long the tab's history is. */
const entry = (page: Page) =>
	page.evaluate(() => ({
		index: (history.state as Record<string, number> | null)?.['sveltekit:history'],
		length: history.length
	}));

/** Which screen is drawn, by its address and by what it shows. */
async function screen(page: Page): Promise<string> {
	const u = new URL(page.url());
	if (u.pathname === '/') {
		await expect(page.locator('.grid .tile').first()).toBeVisible();
		return 'library';
	}
	if (u.pathname === '/browse') {
		await expect(page.locator('.title', { hasText: 'BROWSE' }).first()).toBeVisible();
		return 'BROWSE';
	}
	if (u.pathname.startsWith('/downloads/source/')) {
		await expect(page.locator('.preview h1, .preview h2').first()).toBeVisible();
		return 'preview';
	}
	if (/^\/browse\/\d+$/.test(u.pathname)) {
		// The list the address names, drawn: a popstate moves the address before
		// the list it names arrives, so wait for the tab to agree with it.
		const tab = u.searchParams.has('q')
			? 'SEARCH'
			: (u.searchParams.get('tab') ?? 'popular').toUpperCase();
		await expect(page.locator('nav[aria-label="Lists"] .tab.on')).toHaveText(tab);
		return `catalog ${tab}${u.searchParams.has('from') ? ' (from a tag)' : ''}`;
	}
	return u.pathname;
}

/** The screen's own ←: the bar's back cell on every screen this walk reaches. */
const back = (page: Page) => page.locator('header.bar a.back').first();

/** Presses ← until the library, noting each screen and what its ← said. */
async function walkBack(page: Page): Promise<{ screens: string[]; said: string[] }> {
	const screens = [await screen(page)];
	const said: string[] = [];
	for (let i = 0; i < 10 && screens.at(-1) !== 'library'; i++) {
		const was = page.url();
		const b = back(page);
		said.push(`${(await b.textContent())?.trim()} [${await b.getAttribute('aria-label')}]`);
		await b.click();
		await expect(page).not.toHaveURL(was);
		await page.waitForLoadState('networkidle');
		screens.push(await screen(page));
	}
	return { screens, said };
}

test.describe('through a tag search', () => {
	test.describe.configure({ mode: 'serial' });
	let world: TagWorld;
	test.beforeAll(async () => {
		world = await startTagWorld('back-walk');
	});
	test.afterAll(async () => {
		await world?.stop();
	});

	test('library, BROWSE, a source, a preview, a tag, a preview, and back by each ← in turn', async ({
		page
	}) => {
		await page.goto(`${world.base}/`);
		await page.waitForLoadState('networkidle');
		const library = await entry(page);
		await page.locator('.browse-cell').click();
		await expect(page).toHaveURL(/\/browse$/);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('link', { name: new RegExp(SOURCE.name) })
			.first()
			.click();
		await expect(page).toHaveURL(new RegExp(`/browse/${SOURCE.id}$`));
		await page.waitForLoadState('networkidle');
		await page.locator('.grid a.tile', { hasText: 'Found By Tag' }).click();
		await expect(page.getByRole('heading', { name: 'Preview Me Tagged' })).toBeVisible();
		await page.waitForLoadState('networkidle');
		// A tag: a whole page load (its route is a server's redirect).
		await page.getByRole('link', { name: 'Romance', exact: true }).click();
		await expect(page).toHaveURL(/tab=filtered/);
		await page.waitForLoadState('networkidle');
		await page.locator('.grid a.tile', { hasText: 'Found By Tag' }).click();
		await expect(page.getByRole('heading', { name: 'Preview Me Tagged' })).toBeVisible();
		await page.waitForLoadState('networkidle');

		const { screens, said } = await walkBack(page);
		expect(screens).toEqual([
			'preview',
			'catalog FILTERED (from a tag)',
			'preview',
			'catalog POPULAR',
			'BROWSE',
			'library'
		]);
		// Back in history all the way, across the tag page's whole load: the
		// library's own entry, and no screen opened on top of the walk.
		// (History keeps the entries ahead, so only the index can say it.)
		expect((await entry(page)).index).toBe(library.index);
		// Every step landed on the screen its ← names, so each kept its name.
		expect(said).toEqual([
			'←BROWSE [null]',
			'← [Back to the preview]',
			'←BROWSE [null]',
			'← [Back to BROWSE]',
			'← [Back to the library]'
		]);
	});

	test('opened at a tag search, with nothing behind: each ← opens its address in place, and the walk ends', async ({
		page
	}) => {
		const preview = `/downloads/source/${previewId}?from=${encodeURIComponent(`/browse/${SOURCE.id}`)}`;
		await page.goto(
			`${world.base}/browse/${SOURCE.id}?q=Gourmet&from=${encodeURIComponent(preview)}`
		);
		await page.waitForLoadState('networkidle');
		const start = await entry(page);
		const { screens } = await walkBack(page);
		expect(screens).toEqual([
			'catalog SEARCH (from a tag)',
			'preview',
			'catalog POPULAR',
			'BROWSE',
			'library'
		]);
		// Each one took the entry's place: no new entry, so none of them is behind another.
		expect(await entry(page)).toEqual(start);
	});
});

test.describe('inside a catalog', () => {
	test.beforeEach(async () => {
		await resetEngine();
	});

	test('POPULAR, then LATEST, then a preview: ← steps back through both lists, saying BACK where it lands on another screen', async ({
		page
	}) => {
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await page.locator('.browse-cell').click();
		await expect(page).toHaveURL(/\/browse$/);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('link', { name: /Open Source/ })
			.first()
			.click();
		await expect(page).toHaveURL(/\/browse\/100$/);
		await page.waitForLoadState('networkidle');
		await page.locator('nav[aria-label="Lists"]').getByRole('link', { name: 'LATEST' }).click();
		await expect(page.locator('nav[aria-label="Lists"] .tab.on')).toHaveText('LATEST');
		await page.waitForLoadState('networkidle');
		await page.locator('.grid a.tile[href^="/downloads/source/"]').first().click();
		await expect(page).toHaveURL(/\/downloads\/source\//);
		await page.waitForLoadState('networkidle');

		const { screens, said } = await walkBack(page);
		expect(screens).toEqual(['preview', 'catalog LATEST', 'catalog POPULAR', 'BROWSE', 'library']);
		expect(said).toEqual([
			'←BROWSE [null]',
			// One step from LATEST is POPULAR, not BROWSE: it says so.
			'← [Back]',
			'← [Back to BROWSE]',
			'← [Back to the library]'
		]);
	});
});
