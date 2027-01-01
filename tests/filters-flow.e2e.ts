import Database from 'better-sqlite3';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/hydrated';
import { revealOn } from './helpers/reveal';
import { GRID_PAGE } from '../src/lib/library/paging';
import { markerPath } from '../src/lib/cache/policy';

/**
 * The FILTER panel and + NEW (doc/FILTERS.md), end to end on the seeded library.
 */

const filterCell = (page: Page) =>
	page.locator('summary', { hasText: 'FILTER' }).filter({ visible: true });
const panel = (page: Page) =>
	page.getByRole('group', { name: 'Filters' }).filter({ visible: true });
const rowOf = (page: Page, label: string) =>
	panel(page).locator('.row', { has: page.locator('.label', { hasText: label }) });

/**
 * Open the panel. It's a <details> and the element is the truth
 * (FilterPanel.svelte), so one click opens it whether or not the page has
 * hydrated yet: no wait, and no second click.
 */
async function openFilters(page: Page) {
	await filterCell(page).click();
	await expect(panel(page)).toBeVisible();
}

async function reveal(page: Page) {
	await revealOn(page.context());
}

test('a filter narrows the shelf: the URL, the label, the tab’s count and the cell all say so', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title');
	const tab = page.locator('nav[aria-label="Shelves"] .tab.on').filter({ visible: true });
	// A kind from the KIND band: the active tab says what it narrows, and
	// the label names it, but FILTER's badge leaves it to the band.
	const band = page.getByRole('group', { name: 'Kind' });
	await band.getByRole('link', { name: /^MANGA/ }).click();
	await expect(page).toHaveURL(/kind=manga/);
	await expect(page.getByText('02 — ALL · MANGA')).toBeVisible();
	await expect(filterCell(page).locator('.badge')).toHaveCount(0);
	await openFilters(page);
	await rowOf(page, 'FAV').getByRole('link', { name: 'NOT FAV' }).click();
	await expect(page).toHaveURL(/fav=0/);
	await expect(page.getByText('02 — ALL · MANGA · NOT FAV')).toBeVisible();
	await expect(filterCell(page)).toContainText('1');
	// The tab's "N OF M" is read from the same render as the grid, never against
	// a total read before the filter: ALL counts the shared database, and the
	// flows beside this one hide, delete and group series meanwhile
	// (library-flow, series-flow, delete-flow, volumes-flow), so the total read
	// at the first load was another library's by the filtered one. Red under
	// load, passing alone.
	// M is only bounded from below: the render states no total of ALL's to
	// compare it with, and a total read on another load is another library's.
	const shown = await page.locator('.grid .tile').count();
	await expect(tab).toContainText(new RegExp(`\\b${shown} OF \\d+`));
	const of = Number((await tab.textContent())!.match(/\d+ OF (\d+)/)![1]);
	expect(of, 'the filter narrows ALL').toBeGreaterThan(shown);
	// The band's MANGA counts what the grid shows: every filter but KIND.
	await expect(band.getByRole('link', { name: /^MANGA/ }).locator('.n')).toHaveText(String(shown));
	// No favourite is left on the grid.
	await expect(page.locator('.grid .tile', { hasText: 'FAV' })).toHaveCount(0);

	// Filters combine, and the panel stays open until DONE.
	await rowOf(page, 'DOWNLOADED').getByRole('link', { name: 'YES' }).click();
	await expect(page).toHaveURL(/fav=0.*dl=1|dl=1.*fav=0/);
	await expect(filterCell(page)).toContainText('2');
	await panel(page).getByRole('button', { name: 'DONE' }).click();
	await expect(panel(page)).toBeHidden();

	// CLEAR ALL clears what FILTER holds; the kind is the band's, and stays.
	await openFilters(page);
	await panel(page).getByRole('link', { name: '✕ CLEAR ALL' }).click();
	await expect(page).not.toHaveURL(/fav=|dl=/);
	await expect(page).toHaveURL(/kind=manga/);
});

test('RATING is one line: the blocks pick AT LEAST, UNRATED replaces it, ANY clears', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title');
	await openFilters(page);
	const rating = rowOf(page, 'RATING');
	await rating.getByRole('link', { name: 'At least 3+' }).click();
	await expect(page).toHaveURL(/min=6/);
	await expect(page.getByText('· RATED 3+')).toBeVisible();
	await expect(rating.getByRole('link', { name: 'AT LEAST', exact: true })).toHaveAttribute(
		'aria-current',
		'true'
	);
	await rating.getByRole('link', { name: 'UNRATED', exact: true }).click();
	await expect(page).toHaveURL(/rated=0/);
	await expect(page).not.toHaveURL(/min=/);
	await rating.getByRole('link', { name: 'ANY', exact: true }).click();
	await expect(page).not.toHaveURL(/rated=|min=/);
});

test('the retired shelves’ old links land on the same books, as filters', async ({ page }) => {
	await page.goto('/?shelf=favourites&sort=title');
	await expect(page).toHaveURL(/shelf=all.*fav=1|fav=1.*shelf=all/);
	await page.goto('/?shelf=rated4&min=7');
	await expect(page).toHaveURL(/min=7/);
	await expect(page).not.toHaveURL(/rated4/);
	await page.goto('/?shelf=downloaded');
	await expect(page).toHaveURL(/dl=1/);
	// And the KIND band's: SERIES and ONE-OFF are FORM, each kind's shelf the band's ?kind=.
	await page.goto('/?shelf=series&sort=title');
	await expect(page).toHaveURL(/shelf=all.*form=series/);
	await expect(page.getByText('02 — ALL · SERIES')).toBeVisible();
	await page.goto('/?shelf=oneoff');
	await expect(page).toHaveURL(/form=oneoff/);
	await page.goto('/?shelf=k:novel&sort=title');
	await expect(page).toHaveURL(/shelf=all.*kind=novel/);
	await expect(
		page.getByRole('group', { name: 'Kind' }).getByRole('link', { name: /^NOVELS/ })
	).toHaveAttribute('aria-current', 'true');
});

test('the old shelf links answer 308, a permanent move, with the filter in its place', async ({
	request
}) => {
	for (const [from, to] of [
		['/?shelf=k:manga', '/?shelf=all&kind=manga'],
		['/?shelf=series&sort=title', '/?shelf=all&sort=title&form=series'],
		['/?shelf=oneoff', '/?shelf=all&form=oneoff']
	]) {
		const res = await request.get(from, { maxRedirects: 0 });
		expect(res.status()).toBe(308);
		expect(res.headers().location).toBe(to);
	}
});

test('filters that leave nothing say so about the shelf, and one move clears them', async ({
	page
}) => {
	await page.goto('/?shelf=all&kind=novel&min=10&fav=0');
	await expect(page.getByText('Nothing on All matches these filters.')).toBeVisible();
	await page.getByRole('link', { name: /^✕ CLEAR · SHOW \d+$/ }).click();
	await expect(page).not.toHaveURL(/min=|fav=/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
});

test('PUBLIC SCORE: a step is a link, named on both scales, and ANY takes the row with it', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title&public=80');
	// The shared world has no public score (no fake catalogue answers AniList's
	// averageScore or TMDB's vote_average, and no key is set), so a step leaves
	// nothing, and the row is offered only because the filter is on. A scored
	// series written here would change the panel, the order and the series
	// screen the files beside this one read: library-db holds what passes.
	await expect(page.getByText('Nothing on All matches these filters.')).toBeVisible();
	await expect(page.getByText('· ANILIST 80%+ · TMDB 8+')).toBeVisible();
	await expect(filterCell(page).locator('.badge')).toHaveText('1');
	await openFilters(page);
	const row = rowOf(page, 'PUBLIC SCORE');
	await expect(row.getByRole('link', { name: '80% · 8' })).toHaveAttribute('aria-current', 'true');
	await expect(row.locator('[aria-current]')).toHaveCount(1);
	await row.getByRole('link', { name: 'ANY' }).click();
	await expect(page).not.toHaveURL(/public=/);
	// Off, with nothing scored, it is not offered.
	await expect(rowOf(page, 'PUBLIC SCORE')).toHaveCount(0);
	await expect(rowOf(page, 'RATING')).toHaveCount(1);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
});

/**
 * A visible series of the seed in no Work, with one of its real entries, read
 * from this run's database (read only; no title is named): its marker puts it
 * on CACHED, and an entry that exists is one no sweep takes the marker for.
 */
function looseSeriesEntry(): { id: number; entry: number } {
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
	try {
		return db
			.prepare(
				`SELECT s.id AS id,
					(SELECT e.id FROM entries e WHERE e.series_id = s.id ORDER BY e.position LIMIT 1) AS entry
				FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.hidden = 0 AND r.hidden = 0 AND s.in_library = 1
					AND NOT EXISTS (SELECT 1 FROM work_series ws WHERE ws.series_id = s.id)
					AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id)
				ORDER BY s.id LIMIT 1`
			)
			.get() as { id: number; entry: number };
	} finally {
		db.close();
	}
}

test('PUBLIC SCORE on CACHED: the device narrows its own shelf, so a series with no score is gone', async ({
	page
}) => {
	const { id, entry } = looseSeriesEntry();
	await page.goto('/?shelf=all&sort=title');
	// The marker a chapter's download leaves (src/lib/cache/policy.ts): all CACHED reads.
	// The context is the case's own, so it reaches no other case.
	await page.evaluate(
		async ([marker]) => (await caches.open('tsundoku-entries')).put(marker, new Response('1')),
		[markerPath(id, entry)]
	);
	try {
		// The control: the marker put the series, and only it, on CACHED.
		await page.goto('/?shelf=cached&sort=title');
		await expect(page.locator('.grid .tile')).toHaveCount(1);
		await page.goto('/?shelf=cached&sort=title&public=80');
		// CACHED lists every card unfiltered and the page narrows it, and a card
		// carries no score: the load's `publicScores` does. Nothing in the shared
		// world is scored, so that map is empty, and a card with no score fails
		// every step. Without the device's own score the tile would be drawn.
		await expect(page.getByText('Nothing on Cached matches these filters.')).toBeVisible();
		// The same words are drawn before the device has read its cache, with an empty
		// shelf: only the count of 1 says the read landed and the filter took the tile.
		await expect(page.getByText('The shelf holds 1.')).toBeVisible();
		await expect(page.locator('.grid .tile')).toHaveCount(0);
		await expect(filterCell(page).locator('.badge')).toHaveText('1');
		await openFilters(page);
		const row = rowOf(page, 'PUBLIC SCORE');
		await expect(row.getByRole('link', { name: '80% · 8' })).toHaveAttribute(
			'aria-current',
			'true'
		);
		await expect(row.locator('[aria-current]')).toHaveCount(1);
	} finally {
		await page.evaluate(
			async ([marker]) => (await caches.open('tsundoku-entries')).delete(marker),
			[markerPath(id, entry)]
		);
	}
});

test('hidden means hidden: no HIDDEN and no LANGUAGE while reveal is off', async ({ page }) => {
	await page.goto('/?shelf=all&hidden=1&lang=ja');
	// The language isn't on the visible shelf, so it drops; HIDDEN is never asked.
	await expect(page).not.toHaveURL(/lang=/);
	await openFilters(page);
	await expect(rowOf(page, 'HIDDEN')).toHaveCount(0);
	await expect(rowOf(page, 'LANGUAGE')).toHaveCount(0);
	await expect(page.locator('.grid .tile', { hasText: 'HIDDEN' })).toHaveCount(0);
});

test('with reveal on, LANGUAGE offers what the shelf holds and HIDDEN narrows to hidden', async ({
	page
}) => {
	await reveal(page);
	await page.goto('/?shelf=all&sort=title');
	await openFilters(page);
	await rowOf(page, 'LANGUAGE').getByRole('link', { name: 'JA' }).click();
	await expect(page).toHaveURL(/lang=ja/);
	await rowOf(page, 'HIDDEN').getByRole('link', { name: 'ONLY' }).click();
	await expect(page).toHaveURL(/hidden=1/);
	await expect(page.getByText('· JA · HIDDEN')).toBeVisible();
	const tiles = page.locator('.grid .tile');
	await expect(tiles.first()).toBeVisible();
	// A shelf without that language drops it rather than showing nothing.
	await page.goto('/?shelf=k:manhwa&lang=ja');
	await expect(page).not.toHaveURL(/lang=/);
});

test('the KIND band narrows any shelf to one kind, and FILTER has FORM instead of KIND', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title');
	const band = page.getByRole('group', { name: 'Kind' });
	await expect(band.getByRole('link', { name: /^ALL/ })).toHaveAttribute('aria-current', 'true');
	await band.getByRole('link', { name: /^MANHWA/ }).click();
	await expect(page).toHaveURL(/kind=manhwa/);
	await expect(page.getByText(/· MANHWA/)).toBeVisible();
	await expect(band.getByRole('link', { name: /^MANHWA/ })).toHaveAttribute('aria-current', 'true');
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	const manhwa = await page.locator('.grid .tile').count();
	await expect(band.getByRole('link', { name: /^MANHWA/ }).locator('.n')).toHaveText(
		String(manhwa)
	);
	// FILTER has no KIND here: the band is that choice. It has FORM.
	await openFilters(page);
	await expect(rowOf(page, 'KIND')).toHaveCount(0);
	await rowOf(page, 'FORM').getByRole('link', { name: 'SERIES' }).click();
	await expect(page).toHaveURL(/form=series/);
	await expect(page).toHaveURL(/kind=manhwa/);
	await expect(page.getByText(/· MANHWA · SERIES/)).toBeVisible();
	await rowOf(page, 'FORM').getByRole('link', { name: 'ANY' }).click();
	await expect(page).not.toHaveURL(/form=/);
	await panel(page).getByRole('button', { name: 'DONE' }).click();
	// ALL clears the kind.
	await band.getByRole('link', { name: /^ALL/ }).click();
	await expect(page).not.toHaveURL(/kind=/);
});

test('the kind is remembered across shelves, kept at 0 where a shelf has none, and ALL KINDS shows the shelf', async ({
	page
}) => {
	await page.goto('/?shelf=all&kind=novel&sort=title');
	const band = page.getByRole('group', { name: 'Kind' });
	await expect(band.getByRole('link', { name: /^NOVELS/ })).toHaveAttribute('aria-current', 'true');
	// TO FINISH holds manga and manhwa: the tab carries the kind there.
	const toFinish = page
		.locator('nav[aria-label="Shelves"]')
		.filter({ visible: true })
		.getByRole('link', { name: /^TO FINISH/ });
	const held = Number((await toFinish.locator('.n').textContent())!.trim());
	await toFinish.click();
	await expect(page).toHaveURL(/shelf=c(%3A|:)\d+.*kind=novel/);
	const novels = band.getByRole('link', { name: /^NOVELS/ });
	await expect(novels).toHaveAttribute('aria-current', 'true');
	await expect(novels).toHaveClass(/zero/);
	await expect(novels.locator('.n')).toHaveText('0');
	await expect(page.getByText('No novels on To finish.')).toBeVisible();
	await page.getByRole('link', { name: `✕ ALL KINDS · SHOW ${held}` }).click();
	await expect(page).not.toHaveURL(/kind=/);
	await expect(page.locator('.grid .tile')).toHaveCount(held);
	// Gone where the shelf has none of it, now nothing chose it.
	await expect(band.getByRole('link', { name: /^NOVELS/ })).toHaveCount(0);
});

test('+ NEW makes a shelf by name and lands on it, empty, with how to fill it', async ({
	page
}) => {
	await page.goto('/?shelf=all');
	await page.getByRole('link', { name: '+ NEW' }).filter({ visible: true }).click();
	await expect(page).toHaveURL(/new=shelf/);
	const sheet = page.getByRole('dialog', { name: 'New shelf' });
	const name = `Finished ${Date.now() % 100000}`;
	await sheet.getByLabel('Shelf name').fill(name);
	await sheet.getByRole('button', { name: `CREATE ${name.toUpperCase()}` }).click();
	await expect(page).toHaveURL(/shelf=c(%3A|:)\d+/);
	await expect(page.getByText(`Nothing on ${name} yet.`)).toBeVisible();
	// An empty shelf has nothing to filter.
	await expect(filterCell(page)).toHaveCount(0);

	// A kind carried here (the band keeps it across shelves): still the empty
	// shelf and how to fill it, not "no manga on it" with SHOW 0.
	const url = new URL(page.url());
	url.searchParams.set('kind', 'manga');
	await page.goto(url.pathname + url.search);
	await expect(page.getByText(`Nothing on ${name} yet.`)).toBeVisible();
	await expect(page.locator('.empty-shelf').getByRole('button', { name: 'SELECT' })).toBeVisible();
	await expect(page.getByText(/^No manga on/)).toHaveCount(0);
	await expect(page.getByText(/ALL KINDS · SHOW 0/)).toHaveCount(0);
});

test('without script, the panel still opens and every choice is a link', async ({ browser }) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto('/?shelf=k:manga');
	await openFilters(page);
	await rowOf(page, 'FAV').getByRole('link', { name: 'NOT FAV' }).click();
	await expect(page).toHaveURL(/fav=0/);
	await expect(page.getByText('02 — ALL · MANGA · NOT FAV')).toBeVisible();
	// The KIND band is links too: a kind without script.
	await page
		.getByRole('group', { name: 'Kind' })
		.getByRole('link', { name: /^MANHWA/ })
		.click();
	await expect(page).toHaveURL(/kind=manhwa.*fav=0|fav=0.*kind=manhwa/);
	await expect(page.getByText('02 — ALL · MANHWA · NOT FAV')).toBeVisible();
	await context.close();
});

test('a person’s page filters on the device, LANGUAGE included', async ({ page }) => {
	await reveal(page);
	await page.goto('/?tag=circle:Hakka%20Kousha');
	await openFilters(page);
	await rowOf(page, 'FAV').getByRole('button', { name: 'NOT FAV' }).click();
	await expect(page.getByText(/— BOOKS · NOT FAV/)).toBeVisible();
	await expect(rowOf(page, 'LANGUAGE')).toBeVisible();
	await panel(page).getByRole('button', { name: '✕ CLEAR ALL' }).click();
	await expect(page.getByText(/— BOOKS · NOT FAV/)).toHaveCount(0);
});

test('READING narrows hidden series too: unread, then read', async ({ page }) => {
	// Titles, not counts: other files add and remove hidden rows of their own in
	// this database while this runs (privacy-flow's, search-bulk-flow's...), so
	// a count read before UNREAD can be short of one read after it. A filter
	// that narrows splits the shelf into two lists with no title in both, and
	// every title in them is on ALL read before or after.
	const titles = () => page.locator('.grid .tile .title').allTextContents();
	await reveal(page);
	await page.goto('/?shelf=all&sort=title&hidden=1');
	await page.waitForLoadState('networkidle');
	const allBefore = await titles();
	// The shelf fits on one page, so each list below is whole.
	expect(allBefore.length).toBeGreaterThan(0);
	expect(allBefore.length).toBeLessThan(GRID_PAGE);

	await openFilters(page);
	const reading = rowOf(page, 'READING');
	await reading.getByRole('link', { name: 'UNREAD' }).click();
	await expect(page).toHaveURL(/progress=unread/);
	await expect(page.getByText('02 — ALL · UNREAD · HIDDEN')).toBeVisible();
	const unread = await titles();
	await reading.getByRole('link', { name: 'READ', exact: true }).click();
	await expect(page).toHaveURL(/progress=read(&|$)/);
	const begun = await titles();
	await reading.getByRole('link', { name: 'ANY' }).click();
	await expect(page).not.toHaveURL(/progress=/);
	const allAfter = await titles();
	expect(unread.filter((t) => begun.includes(t))).toEqual([]);
	const shelf = new Set([...allBefore, ...allAfter]);
	expect([...unread, ...begun].filter((t) => !shelf.has(t))).toEqual([]);
});
