import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * Waiting (doc/WAITING.md): the screens between a tap and the next one, with
 * the network slowed on purpose. Nothing here writes to the database: every
 * save it makes is refused by the workstation (`refuse`), so none is stored
 * and none waits on the device.
 */
test.describe.configure({ mode: 'serial' });
// Three cases slow a screen's `__data.json` with page.route, and the service
// worker answers every `__data.json` itself once it controls the page, past the
// route (src/service-worker.ts; doc/TESTING.md, "Load"). Nothing here reads
// offline; offline-flow owns that.
test.use({ serviceWorkers: 'block' });

/**
 * Refuse a save as the workstation does when its action throws: a 500 with
 * SvelteKit's own body. Not `abort()`: a save nobody answers waits on the
 * self-hosted app's device (doc/OFFLINE.md, "What waits: no answer only"), and
 * this file means a failure the workstation answered. The body is the one an
 * action that throws sends, so `send` and `enhance` both read it as an answer.
 */
const refuse = (route: Route) =>
	route.fulfill({ status: 500, json: { type: 'error', error: { message: 'Internal Error' } } });

/** Hold a screen's data for `ms` before letting it through. */
async function slow(page: Page, pattern: string, ms: number) {
	await page.route(pattern, async (route) => {
		await new Promise((r) => setTimeout(r, ms));
		await route.continue().catch(() => undefined);
	});
}

test('a slow shelf: the tab is pressed, then the line, then the grid in outline', async ({
	page
}) => {
	await page.goto('/?sort=title');
	// The KIND band's MANGA, which asks `?kind=manga`: the sidebar's
	// MANGA shelf, `?shelf=k:manga`, is gone, and a route on it matched nothing.
	await slow(page, '**/__data.json?*kind=manga*', 2500);
	const tab = page
		.getByRole('group', { name: 'Kind' })
		.getByRole('link', { name: /^MANGA/ })
		.filter({ visible: true });
	await tab.click();
	await expect(tab).toHaveClass(/nav-pressed/);
	await expect(page.getByRole('progressbar', { name: 'Loading' }).first()).toBeVisible();
	// From 1 s: CONTINUE and the tabs stay, the grid goes to outline.
	await expect(page.getByText('LOADING', { exact: true })).toBeVisible({ timeout: 3000 });
	await expect(page.locator('.grid .tile .cover').first()).toBeVisible();
	await expect(page.locator('.grid .tile', { hasText: 'Dungeon Meshi' })).toHaveCount(0);
	// And the real shelf lands in its place.
	await expect(page.locator('.grid .tile', { hasText: 'Dungeon Meshi' })).toBeVisible({
		timeout: 5000
	});
	await expect(page.getByRole('progressbar', { name: 'Loading' })).toHaveCount(0);
	await expect(page.locator('.nav-pressed')).toHaveCount(0);
});

test('a slow series opens at once with what the tile knew', async ({ page }) => {
	await page.goto('/?sort=title');
	await page.waitForLoadState('networkidle');
	await slow(page, '**/series/*/__data.json*', 2500);
	await page.locator('.grid .tile', { hasText: 'Dungeon Meshi' }).click();
	// The title, the rating and the list's counts are the tile's; the rest is outline.
	await expect(page.getByRole('heading', { name: 'Dungeon Meshi' })).toBeVisible({ timeout: 1000 });
	await expect(page.getByText('97 · 97 READ')).toBeVisible();
	await expect(page.locator('[aria-busy="true"]')).toBeVisible();
	// CONTINUE can't open until its chapter is known.
	await expect(page.locator('.cta')).toHaveAttribute('aria-disabled', 'true');
	await page.waitForURL(/\/series\/\d+/, { timeout: 5000 });
	await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
	await expect(page.locator('.cta')).toHaveAttribute('aria-disabled', 'false');
});

test('a workstation that doesn’t answer says so, and ← BACK stays put', async ({ page }) => {
	test.setTimeout(40_000);
	await page.goto('/?sort=title');
	await page.waitForLoadState('networkidle');
	await slow(page, '**/history/__data.json*', 30_000);
	await page
		.getByRole('link', { name: /HISTORY/ })
		.first()
		.click();
	await expect(page.getByText('○ WORKSTATION NOT ANSWERING')).toBeVisible({ timeout: 12_000 });
	await expect(page.getByText(/^ASKED \d+ S AGO · STILL ASKING$/)).toBeVisible();
	await page.getByRole('button', { name: '← BACK' }).click();
	await expect(page.getByText('○ WORKSTATION NOT ANSWERING')).toHaveCount(0);
	await expect(page).toHaveURL(/\/\?sort=title$/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
});

test('a rating that doesn’t save stays, dashed, until PUT BACK', async ({ page }) => {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Dungeon Meshi' }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page.route('**/series/*?/rate', refuse);
	const panel = page.getByRole('region', { name: 'About this series' });
	await expect(panel.getByRole('button', { name: 'Rate 10 of 10' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await panel.getByRole('button', { name: 'Rate 4 of 10' }).click();
	await expect(page.getByText('RATING 4 NOT SAVED')).toBeVisible();
	await expect(panel.getByText('NOT SAVED', { exact: true })).toBeVisible();
	await expect(panel.getByRole('button', { name: 'Rate 4 of 10' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	// RETRY still can't reach it; PUT BACK shows what's stored.
	await page.getByRole('button', { name: 'RETRY' }).click();
	await expect(page.getByText('RATING 4 NOT SAVED')).toBeVisible();
	await page.getByRole('button', { name: 'PUT BACK 10' }).click();
	await expect(page.getByText('RATING 4 NOT SAVED')).toHaveCount(0);
	await expect(panel.getByRole('button', { name: 'Rate 10 of 10' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
});

/**
 * The failed-save stack on a phone (doc/WAITING.md, "Writes that fail"): it is
 * pinned to the bottom, oldest first, and scrolls past 60dvh, so the newest
 * band must be scrolled into view when it lands, and a band's long title is
 * clamped. Phone width, under the 599 px query. Eight FAVs on library tiles,
 * each refused by the workstation (`refuse`), overflow 60dvh of 740 px (a band
 * is 76 px or more).
 */
test.describe('the save band stack on a phone', () => {
	test.use({ viewport: { width: 360, height: 740 } });

	/** SaveBand's own stack: other screens draw a `.stack` of their own. */
	const STACK = '.stack:has(> .band[role="alert"])';
	const LONG = 'Drawing: Saikyou Mangaka wa Oekaki Skill de Isekai Musou Suru';

	/** Where a band sits against the stack's visible box and the viewport. */
	const place = (page: Page, i: number) =>
		page.evaluate(
			([i, sel]) => {
				const stack = document.querySelector(sel)!;
				const band = stack.querySelectorAll('.band')[i].getBoundingClientRect();
				const box = stack.getBoundingClientRect();
				const inStack = band.top >= box.top - 1 && band.bottom <= box.bottom + 1;
				const inViewport = band.top >= 0 && band.bottom <= window.innerHeight + 1;
				return { inStack, inViewport, overflows: stack.scrollHeight > stack.clientHeight };
			},
			[i, STACK] as const
		);

	test('the newest failure is scrolled into view, an older one re-failed comes back into it, and a long title takes two lines', async ({
		page
	}) => {
		const isFav = (u: URL) => u.pathname === '/' && u.search === '?/favourite';
		const posted: string[] = [];
		await page.route(isFav, (route) => {
			posted.push(route.request().postData() ?? '');
			return refuse(route);
		});
		await page.goto('/?shelf=all&sort=title');
		const tiles = page.locator('.grid .tile:not(.work)');
		await expect(tiles.first()).toBeVisible();
		const long = tiles.filter({ hasText: LONG });
		await expect(long).toHaveCount(1);
		const others = tiles.filter({ hasNotText: LONG });
		// The long title first, so it is the oldest band and scrolls out.
		const order = [long, ...[0, 1, 2, 3, 4, 5, 6].map((i) => others.nth(i))];
		const bands = page.locator(STACK).locator('.band');
		// A tile under the stack cannot take a pointer; the stack is what is tested.
		const tap = (tile: (typeof order)[number]) =>
			tile.getByRole('button', { name: 'Favourite' }).evaluate((b: HTMLElement) => b.click());
		for (const [i, tile] of order.entries()) {
			await tap(tile);
			await expect(bands).toHaveCount(i + 1);
		}
		// One POST a tap: a refused save is tried again only by a navigation's
		// nudge, and nothing waits on the device to be sent again.
		expect(posted).toHaveLength(8);

		// Past 60dvh the stack scrolls, and the newest is in view, the oldest not.
		const newest = await place(page, 7);
		expect(newest.overflows).toBe(true);
		expect(newest).toMatchObject({ inStack: true, inViewport: true });
		expect((await place(page, 0)).inStack).toBe(false);

		// Scrolled up to the oldest, a band taken away (PUT BACK) does not pull
		// the stack down: only a band that was not there before moves it.
		await page.locator(STACK).evaluate((s) => (s.scrollTop = 0));
		expect((await place(page, 0)).inStack).toBe(true);
		await bands
			.nth(7)
			.getByRole('button', { name: /PUT BACK/ })
			// Not `click()`: Playwright would scroll the stack to reach it.
			.evaluate((b: HTMLElement) => b.click());
		await expect(bands).toHaveCount(7);
		expect((await place(page, 0)).inStack).toBe(true);

		// The oldest key fails again: it becomes the newest band, at the end and in view.
		await tap(long);
		await expect(bands).toHaveCount(7);
		await expect(bands.last()).toContainText(LONG.toUpperCase());
		expect(posted).toHaveLength(9);
		await expect(bands.first()).not.toContainText(LONG.toUpperCase());
		await expect.poll(async () => (await place(page, 6)).inStack).toBe(true);
		expect((await place(page, 6)).inViewport).toBe(true);

		// Its words are clamped to two lines, by height against line-height,
		// and still whole for a screen reader and as the band's title.
		const what = bands.last().locator('.what');
		const box = await what.evaluate((el) => {
			const lh = Number.parseFloat(getComputedStyle(el).lineHeight);
			return { h: el.clientHeight, full: el.scrollHeight, lh };
		});
		expect(box.lh).toBeGreaterThan(0);
		expect(box.h).toBeLessThanOrEqual(2 * box.lh + 1);
		// It would take more than two lines unclamped: the clamp is doing the work.
		expect(box.full).toBeGreaterThan(2 * box.lh + 1);
		await expect(what).toHaveAttribute('title', new RegExp(`· ${LONG.toUpperCase()}$`));
		expect(await bands.last().textContent()).toContain(LONG.toUpperCase());

		// Nothing was stored: every band put back, the route lifted.
		while ((await bands.count()) > 0)
			await bands
				.first()
				.getByRole('button', { name: /PUT BACK/ })
				.click();
		await page.unroute(isFav);
	});
});
