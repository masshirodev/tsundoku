import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { withAppBridge } from './app-bridge-stub';

/**
 * The library's top on a TV (doc/LIBRARY.md, "Sort and direction" and "The
 * top bar"): SORT's menu walked by the remote alone. The `tv` project
 * has no pointer, so every press is a key. BACK from deep in the grid lands
 * at the top and stays there, sampled every frame for 2 s. OK on a
 * shelf tab keeps the mark on the tab row (a remote meets the tabs at
 * the top, so the case guards the mark, not the scroll). Sorting and shelves
 * only change the URL:
 * nothing here writes to the database the flow files share.
 */

const focused = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		return (a?.getAttribute('aria-label') ?? a?.textContent ?? '').trim();
	});

/**
 * From the screen's start to SORT's cell, the way a remote gets there. The
 * tabs take the width and FILTER is the KIND band's last cell, at the
 * right edge under SORT: down to the band, along it to FILTER, then up.
 * The walk stops at FILTER by its name, not where the pad stops moving: →
 * from FILTER goes on to whatever stands right of its edge higher up, and on
 * the shared seed that is the SERIES TO LINK band's ✕, whose up is MORE.
 */
async function toSort(page: Page) {
	await page.keyboard.press('ArrowDown'); // the screen's start, the first CONTINUE card
	await page.keyboard.press('ArrowDown'); // the shelf tabs
	await page.keyboard.press('ArrowDown'); // the KIND band
	await expect.poll(() => focused(page)).toMatch(/^ALL/);
	// Along the band to its last cell, FILTER ("Filter", or "Filter, n on").
	for (let i = 0; i < 12 && !/^Filter(,|$)/.test(await focused(page)); i++) {
		await page.keyboard.press('ArrowRight');
	}
	await expect.poll(() => focused(page)).toMatch(/^Filter(,|$)/);
	// Up lands in the SORT block: on SORT, or on ↓ / ↑ beside it, then left.
	// The tabs run under SORT once the flow files beside this one have made
	// shelves enough on the shared database, so up may stop on them first.
	for (let i = 0; i < 3; i++) {
		await page.keyboard.press('ArrowUp');
		if (/^Sort, |^Reverse order$/.test(await focused(page))) break;
	}
	await expect.poll(() => focused(page)).toMatch(/^Sort, |^Reverse order$/);
	if ((await focused(page)) === 'Reverse order') await page.keyboard.press('ArrowLeft');
	await expect.poll(() => focused(page)).toMatch(/^Sort, /);
}

/** Whether the focused element is what the page draws at its own centre, nothing over it. */
const drawnAtCentre = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement;
		if (!a) return false;
		const r = a.getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		return !!hit && a.contains(hit);
	});

test('the remote reaches SORT, OK opens it on the choice in use, and the pad walks every choice', async ({
	page
}) => {
	await page.goto('/?sort=title');
	await toSort(page);
	const menu = page.getByRole('menu', { name: 'Sort' });

	await page.keyboard.press('Enter');
	await expect(menu).toBeVisible();
	await expect.poll(() => focused(page)).toBe('TITLE');
	// Up to the first, then down through every one, in SORTS' order.
	for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
	await expect.poll(() => focused(page)).toBe('RECENTLY READ');
	const walked = [await focused(page)];
	const drawn = [await drawnAtCentre(page)];
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('ArrowDown');
		walked.push(await focused(page));
		drawn.push(await drawnAtCentre(page));
	}
	// Each choice the mark is on is what the screen draws there: the KIND
	// band (9 on a TV) steps under the open list.
	expect(drawn).toEqual(walked.map(() => true));
	expect(walked).toEqual([
		'RECENTLY READ',
		'RECENTLY ADDED',
		'PROGRESS',
		'TITLE',
		'RATING',
		'PUBLIC SCORE',
		'RANDOM'
	]);
	// The list keeps the pad: past the last there is nowhere, and the screen
	// under it takes nothing.
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => focused(page)).toBe('RANDOM');
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => focused(page)).toBe('RANDOM');

	// BACK closes it without choosing, and the mark is on the cell again.
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect.poll(() => focused(page)).toBe('Sort, TITLE');
	expect(page.url()).toMatch(/sort=title/);

	// OK picks: RATING, and focus comes back to the cell, which now says so.
	await page.keyboard.press('Enter');
	await expect.poll(() => focused(page)).toBe('TITLE');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/sort=rating/);
	await expect(menu).toBeHidden();
	await expect.poll(() => focused(page)).toBe('Sort, RATING');
});

test('OK on another shelf tab keeps the mark on the tab row', async ({ page }) => {
	// A remote meets the tabs at the screen's start (BACK from the grid climbs
	// past the pinned band to the first CONTINUE card), so what a TV needs is
	// that the shelf's links scrolling to the top keep the mark. The page is at
	// 0 before OK as well as after, so the scrollY read below cannot fail on
	// the scroll change (it passes with noscroll put back,
	// measured): this case guards keepfocus. The scroll is the device
	// projects' (library-top-scroll.e2e.ts).
	await page.goto('/?sort=title');
	const onTab = () =>
		page.evaluate(() => document.activeElement?.getAttribute('data-focus-id') ?? '');
	await page.keyboard.press('ArrowDown'); // the screen's start
	await page.keyboard.press('ArrowDown'); // the shelf tabs
	await expect.poll(onTab).toMatch(/^shelf-/);
	await page.keyboard.press('ArrowRight');
	await expect.poll(onTab).toMatch(/^shelf-(?!all$)/);
	const picked = await onTab();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/shelf=/);
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
	await expect.poll(onTab).toBe(picked);
});

test('← from the first collection’s tab reaches ALL', async ({ page }) => {
	// Suspected as a layer bug: ← from the first collection staying on it while
	// the second's reached the first. It does not: measured, ALL's box is
	// 49-144 and the first collection's starts at 144, so the layer's
	// half-pixel slack already reads it as "left of it" (`isInDirection`,
	// geometry.ts). This case keeps the walk, so the state cannot come back
	// silently.
	await page.goto('/?sort=title');
	const onTab = () =>
		page.evaluate(() => document.activeElement?.getAttribute('data-focus-id') ?? '');
	await page.keyboard.press('ArrowDown'); // the screen's start
	await page.keyboard.press('ArrowDown'); // the shelf tabs
	await expect.poll(onTab).toMatch(/^shelf-/);
	// Back along the row to ALL wherever the CONTINUE row put the mark, then one
	// right: the first collection even if this seed's rows land elsewhere.
	for (let i = 0; i < 8 && (await onTab()) !== 'shelf-all'; i++)
		await page.keyboard.press('ArrowLeft');
	await expect.poll(onTab).toBe('shelf-all');
	await page.keyboard.press('ArrowRight');
	const picked = await onTab();
	expect(picked).toMatch(/^shelf-c:/);
	// The first collection, not one further along: no collection before it in
	// the row a TV draws (the desktop sidebar's own tabs are in the DOM too).
	const order = await page.evaluate((id) => {
		const row = [...document.querySelectorAll<HTMLElement>('.tabs nav')].find(
			(nav) => nav.getBoundingClientRect().width > 0
		);
		const ids = [...(row?.querySelectorAll<HTMLElement>('.tab') ?? [])].map(
			(t) => t.dataset.focusId
		);
		return { at: ids.indexOf(id), first: ids.findIndex((k) => k?.startsWith('shelf-c:')) };
	}, picked);
	expect(order.at).toBe(order.first);
	// OK picks it, and ← goes back to ALL.
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/shelf=c/);
	await expect.poll(onTab).toBe(picked);
	await page.keyboard.press('ArrowLeft');
	await expect.poll(onTab).toBe('shelf-all');
});

/**
 * The outline is drawn instead of the grid (`{#if outlined}`), so a
 * tile that holds the mark when a filter starts is unmounted and the mark
 * falls to `<body>`. The library page notes the tile and gives it back, or the
 * KIND band's chosen cell when the filter takes the tile away. Each step
 * is asserted, so a setup that never put the mark on a tile cannot pass.
 */
test.describe('a tile focused while the grid becomes an outline', () => {
	test.use({ serviceWorkers: 'block' });

	/** Hold the library's data (for a KIND filter, or the bare URL), from now on, once. */
	async function holdData(page: Page, pattern: string) {
		let release: () => void = () => undefined;
		const held = new Promise<void>((r) => (release = r));
		await page.route(pattern, async (route) => {
			await held;
			await route.continue().catch(() => undefined);
		});
		return { release };
	}

	const mark = (page: Page) =>
		page.evaluate(() => document.activeElement?.getAttribute('data-focus-id') ?? '');

	/** From the screen's start, past the tabs and the KIND band, to the grid's first tile. */
	async function toFirstTile(page: Page, url: string) {
		await page.goto(url);
		await page.keyboard.press('ArrowDown'); // the screen's start
		await page.keyboard.press('ArrowDown'); // the shelf tabs
		await page.keyboard.press('ArrowDown'); // the KIND band
		await page.keyboard.press('ArrowDown'); // the first tile
		await expect.poll(() => mark(page)).toMatch(/^(series|work)-/);
		return mark(page);
	}

	test('a KIND filter chosen under a focused tile gives the mark back', async ({ page }) => {
		// At DOUJINS, so the first tile is a doujin, and ALL keeps it: the
		// give-back's first branch, the tile itself.
		const tile = await toFirstTile(page, '/?shelf=all&kind=doujin&sort=title');
		// ALL's link from a kind shelf is the bare library URL.
		const { release } = await holdData(page, '**/__data.json*');

		// A press on a band cell starts the navigation without moving the mark
		// off the tile (the pad's own cell keeps the mark only when it is the
		// pad that presses it; a pointer's tap focuses nothing on a TV, and an
		// element-made click is that tap's path).
		await page.evaluate(() =>
			(document.querySelector('[data-focus-id="kind-all"]') as HTMLElement | null)?.click()
		);
		// Still on the tile until the outline draws: the navigation has not
		// unmounted the grid yet.
		expect(await mark(page)).toBe(tile);
		// The outline is the library's own waiting state: LOADING beside SORT,
		// and the real tiles gone (SORT stays drawn; the grid is outline).
		await expect(page.getByText('LOADING', { exact: true })).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.grid .tile .open')).toHaveCount(0);
		// The red: nothing else is left to hold it.
		expect(await mark(page)).toBe('');
		release();
		await expect(page).not.toHaveURL(/kind=/);
		await expect(page).toHaveURL(/sort=title/);
		await expect(page.locator('.grid .tile .open').first()).toBeVisible();
		// The tile the filter kept is where the mark goes back.
		await expect.poll(() => mark(page)).toBe(tile);
	});

	test('a KIND filter that takes the tile away leaves the mark on its cell', async ({ page }) => {
		// At MANGA, so the first tile is a manga and NOVELS takes it away.
		const tile = await toFirstTile(page, '/?shelf=all&kind=manga&sort=title');
		const { release } = await holdData(page, '**/__data.json?*kind=novel*');
		await page.evaluate(() =>
			(document.querySelector('[data-focus-id="kind-novel"]') as HTMLElement | null)?.click()
		);
		expect(await mark(page)).toBe(tile);
		await expect(page.getByText('LOADING', { exact: true })).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.grid .tile .open')).toHaveCount(0);
		expect(await mark(page)).toBe('');
		release();
		await expect(page).toHaveURL(/kind=novel/);
		await expect(page.locator('.grid .tile .open').first()).toBeVisible();
		await expect(page.locator(`[data-focus-id="${tile}"]`)).toHaveCount(0);
		await expect.poll(() => mark(page)).toBe('kind-novel');
	});
});

test.describe('a sort that takes past 1 s', () => {
	// The service worker answers `__data.json` itself once it controls the
	// page, past page.route (doc/TESTING.md, "Load").
	test.use({ serviceWorkers: 'block' });

	/** Hold the library's data for `ms` when the URL asks for `query`. */
	const slow = (page: Page, query: string, ms: number) =>
		page.route(`**/__data.json?*${query}*`, async (route) => {
			await new Promise((r) => setTimeout(r, ms));
			await route.continue().catch(() => undefined);
		});

	/** From now on, every frame: whether the label says LOADING, and whether the mark is in SORT. */
	const watchFocus = (page: Page) =>
		page.evaluate(() => {
			const w = window as unknown as { seen: { loading: boolean; inSort: boolean }[] };
			w.seen = [];
			const frame = () => {
				const loading = [...document.querySelectorAll('.right')].some((r) =>
					r.textContent?.includes('LOADING')
				);
				w.seen.push({ loading, inSort: !!document.activeElement?.closest('.sort') });
				if (w.seen.length < 100_000) requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
		});
	const framesSeen = (page: Page) =>
		page.evaluate(
			() => (window as unknown as { seen: { loading: boolean; inSort: boolean }[] }).seen
		);

	test('SORT stays drawn under the outline’s LOADING, and the mark never leaves it', async ({
		page
	}) => {
		// What loaded runs did to `:49` 4 times in 10, forced: the outline goes
		// up at 1 s with the cell focused. LOADING in SORT's place would take the
		// focused cell off the page and leave the mark on the body until SORT
		// came back.
		await page.goto('/?sort=title');
		await toSort(page);
		await slow(page, 'sort=rating', 2500);
		await page.keyboard.press('Enter');
		await expect.poll(() => focused(page)).toBe('TITLE');
		await page.keyboard.press('ArrowDown');
		await watchFocus(page);
		await page.keyboard.press('Enter');
		await expect(page.getByText('LOADING', { exact: true })).toBeVisible();
		// Drawn, dimmed, and the cell with the mark: OK or ↓ now still lands.
		await expect(page.locator('.sort')).toHaveCount(1);
		await expect(page.locator('.sort')).toHaveAttribute('aria-busy', 'true');
		await expect(page).toHaveURL(/sort=rating/);
		await expect(page.locator('.sort')).not.toHaveAttribute('aria-busy', 'true');
		await expect.poll(() => focused(page)).toBe('Sort, RATING');
		const sorting = await framesSeen(page);
		expect(sorting.filter((f) => f.loading).length, 'frames under LOADING').toBeGreaterThan(0);
		expect(
			sorting.filter((f) => !f.inSort),
			'frames with the mark off SORT'
		).toEqual([]);

		// ↓ / ↑ beside it, the same way.
		await page.keyboard.press('ArrowRight');
		await expect.poll(() => focused(page)).toBe('Reverse order');
		await slow(page, 'dir=', 2500);
		await watchFocus(page);
		await page.keyboard.press('Enter');
		await expect(page.getByText('LOADING', { exact: true })).toBeVisible();
		await expect(page).toHaveURL(/dir=/);
		await expect(page.locator('.sort')).not.toHaveAttribute('aria-busy', 'true');
		await expect.poll(() => focused(page)).toBe('Reverse order');
		const turning = await framesSeen(page);
		expect(turning.filter((f) => f.loading).length, 'frames under LOADING').toBeGreaterThan(0);
		expect(
			turning.filter((f) => !f.inSort),
			'frames with the mark off SORT'
		).toEqual([]);
	});
});

/**
 * How far the focused cover's ring (7px outside it, `--focus-ring`) is clear
 * of every bar pinned over that column: the top bar, the KIND band and the
 * focus line. Negative is covered.
 */
const ringClear = (page: Page) =>
	page.evaluate(() => {
		const cover = document.activeElement?.querySelector('.cover');
		if (!cover) return null;
		const c = cover.getBoundingClientRect();
		const pinned = [
			...document.querySelectorAll<HTMLElement>('header.bar, .tabs, .kinds, .focus-line')
		]
			.filter((el) => ['sticky', 'fixed'].includes(getComputedStyle(el).position))
			.map((el) => el.getBoundingClientRect())
			.filter((r) => r.width > 0 && r.left < c.right && r.right > c.left && r.top < c.top);
		const under = Math.max(0, ...pinned.map((r) => r.bottom));
		return c.top - 7 - under;
	});

test('the pinned bars never cover the first row’s focus ring, and BACK from deep in the grid is back at the top', async ({
	page
}) => {
	// About twenty-five key presses after a cold load: measured at 34.6 s in a
	// loaded run (load ~55: the goto 11.5 s, hydration 3.3 s, each press
	// 0.1-0.8 s), every step on the right state, against the default 30 s.
	test.setTimeout(60_000);
	await page.goto('/?sort=title');
	await page.keyboard.press('ArrowDown'); // the screen's start
	await page.keyboard.press('ArrowDown'); // the shelf tabs
	await page.keyboard.press('ArrowDown'); // the KIND band: one stop more
	await page.keyboard.press('ArrowDown'); // the first row
	const firstRow = await page.evaluate(
		() => document.activeElement?.closest('.tile')?.getBoundingClientRect().top
	);
	expect(await ringClear(page)).toBeGreaterThanOrEqual(0);

	// Down three rows and back up to the first: still clear of the bars.
	for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
	expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
	for (let i = 0; i < 3; i++) {
		await page.keyboard.press('ArrowUp');
		expect(await ringClear(page)).toBeGreaterThanOrEqual(0);
	}
	expect(firstRow).toBeDefined();

	// A TV needs no BACK TO TOP: one BACK from the bottom of the grid
	// is at the top of the screen, on its first CONTINUE card.
	for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
	expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
	await expect(page.getByRole('button', { name: 'BACK TO TOP ↑' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect.poll(() => focused(page)).toMatch(/^Resume /);
	// And it comes to rest there: every frame for 2 s, not one read. A
	// single poll passed the first time it caught the top, so it could not see
	// a page that went on moving (0, 0, 3, 0, 0, 3… was measured here).
	// Within a few pixels of the top, as before, since the flow files beside
	// this one hide and restore series on the same grid (2px once, under a
	// loaded run); but the same few pixels all the way.
	const frames = await stillFor(page, 2_000);
	expect(frames.length, 'frames sampled in 2 s').toBeGreaterThan(20);
	expect([...new Set(frames)], 'scrollY over 2 s after BACK').toHaveLength(1);
	expect(frames[0]).toBeLessThanOrEqual(8);
	await expect.poll(() => focused(page)).toMatch(/^Resume /);
});

/**
 * The loaded runs' red, made on purpose: ↓ on the last row has no stop
 * below it. Left to the browser, that key's scroll is animated: BACK pressed
 * while it is still moving puts the page at the top (`climb()`'s instant
 * `scrollTo(0)`), and then the animation's remaining distance is applied from
 * there: 33 px in one loaded run, 2 in another. On a TV the layer scrolls for
 * that key itself, instantly.
 */
test('BACK pressed while ↓ past the last row still scrolls lands at the top and stays', async ({
	page
}) => {
	test.setTimeout(60_000);
	await page.goto('/?sort=title');
	for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
	// To the last row: ↓ until focus stops moving.
	let last = '';
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('ArrowDown');
		const now = await focused(page);
		if (now === last) break;
		last = now;
	}
	// Room below for the key to scroll into, as the loaded runs had.
	await page.evaluate(() => scrollBy({ top: -200, behavior: 'instant' }));
	const before = await page.evaluate(() => scrollY);
	expect(before).toBeGreaterThan(200);
	// ↓ with nothing below, then BACK at once: no wait between the two.
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Escape');
	await expect.poll(() => focused(page)).toMatch(/^Resume /);
	const frames = await stillFor(page, 2_000);
	expect([...new Set(frames)], 'scrollY over 2 s after BACK').toEqual([0]);
});

/**
 * The climb's other half: a start out of any pinned bar counts as the top
 * whenever it is in full view, the page scrolled or not. Focus is put on a
 * first-row tile by script, with no scroll, because a key into the grid
 * scrolls far enough to put the first CONTINUE card under the pinned bar; the
 * page is then scrolled a little, past the pixel of slack and short of the
 * top bar's foot.
 */
test('on a page scrolled a little, with its start whole and in no pinned bar, BACK from a tile is left to the app at once', async ({
	page
}) => {
	const N = 40;
	await page.goto('/?sort=title');
	const tile = page.locator('.grid[data-back-climb] .tile button.open').first();
	await expect(tile).toBeVisible();
	await tile.evaluate((el) => el.focus({ preventScroll: true }));
	await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), N);

	const premise = await page.evaluate(() => {
		const inView = (el: Element) => {
			const r = el.getBoundingClientRect();
			return (
				r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth
			);
		};
		// Nothing drawn over it: each corner, a pixel in, hits the element itself.
		const uncovered = (el: Element) => {
			const r = el.getBoundingClientRect();
			return [
				[r.left + 1, r.top + 1],
				[r.right - 1, r.top + 1],
				[r.left + 1, r.bottom - 1],
				[r.right - 1, r.bottom - 1]
			].every(([x, y]) => {
				const hit = document.elementFromPoint(x, y);
				return !!hit && el.contains(hit);
			});
		};
		const pinned = (el: Element) => {
			for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
				const p = getComputedStyle(n).position;
				if (p === 'sticky' || p === 'fixed') return true;
			}
			return false;
		};
		// The climb's start: the first declared start on screen.
		const start = [...document.querySelectorAll('[data-focus-start]')].find(
			(el) => el.getBoundingClientRect().width > 0 && inView(el)
		);
		const chosen = document.querySelector('.kinds .kc.on');
		return {
			scrollY: window.scrollY,
			startInContinue: !!start?.closest('.cont'),
			startInView: !!start && inView(start),
			startUncovered: !!start && uncovered(start),
			startPinned: !!start && pinned(start),
			focusOnTile: !!document.activeElement?.closest('.grid[data-back-climb] .tile'),
			chosenInFullView: !!chosen && inView(chosen) && uncovered(chosen)
		};
	});
	expect(premise).toEqual({
		scrollY: N,
		startInContinue: true,
		startInView: true,
		startUncovered: true,
		startPinned: false,
		focusOnTile: true,
		// So the grid's own climb to it falls through to the start.
		chosenInFullView: true
	});

	const before = await page.evaluateHandle(() => document.activeElement);
	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
	expect(await page.evaluate((t) => document.activeElement === t, before)).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(N);
});

/** `scrollY` at every frame for `ms`, read in the page so no sample is missed between round trips. */
const stillFor = (page: Page, ms: number) =>
	page.evaluate(
		(ms) =>
			new Promise<number[]>((done) => {
				const seen: number[] = [];
				const until = performance.now() + ms;
				const frame = () => {
					seen.push(scrollY);
					if (performance.now() < until) requestAnimationFrame(frame);
					else done(seen);
				};
				requestAnimationFrame(frame);
			}),
		ms
	);

test('the library keeps the TV’s own bottom safe margin, and the last row ends above it', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title');
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	const { padding, safe } = await page.evaluate(() => {
		const lib = document.querySelector('.library') as HTMLElement;
		return {
			padding: getComputedStyle(lib).paddingBottom,
			safe: getComputedStyle(lib).getPropertyValue('--safe-y').trim()
		};
	});
	expect(safe).toBe('28px');
	expect(padding).toBe(safe);

	// Scrolled to the end, the last tile sits clear of the TV's overscan edge.
	await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
	await expect
		.poll(() =>
			page.evaluate(() => {
				const tiles = document.querySelectorAll('.grid .tile');
				const last = tiles[tiles.length - 1].getBoundingClientRect().bottom;
				return last - (innerHeight - 28);
			})
		)
		.toBeLessThanOrEqual(0.5);
});

/**
 * Two stops per CONTINUE card: ▶ (the first stop, what BACK climbs
 * to) and the band, which opens the entry. A trip to the series and back
 * returns to the stop it left (doc/FOCUS.md, "Going back").
 */
test('a CONTINUE card has two stops: ← from ▶ reaches the band, OK opens it, BACK returns to it', async ({
	page
}) => {
	await page.goto('/');
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => focused(page)).toMatch(/^Resume /);
	await page.keyboard.press('ArrowLeft');
	const band = page.locator('.cont > .row').first().locator('a.band');
	await expect(band).toBeFocused();
	const href = (await band.getAttribute('href'))!;
	expect(href).toMatch(/^\/series\/\d+\?from=continue$/);
	await page.keyboard.press('Enter');
	await page.waitForURL((u) => u.pathname + u.search === href);
	await page.goBack();
	await page.waitForURL((u) => u.pathname === '/');
	await expect(page.locator('.cont > .row').first().locator('a.band')).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => focused(page)).toMatch(/^Resume /);
});

test('left by a key from something with no focus id, BACK does not bring back a card an earlier visit left from', async ({
	page
}) => {
	await page.goto('/');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowLeft');
	const band = page.locator('.cont > .row').first().locator('a.band');
	await expect(band).toBeFocused();
	// The card, its series and BACK: the library's URL now remembers the card.
	await page.keyboard.press('Enter');
	await page.waitForURL((u) => u.pathname.startsWith('/series/'));
	await page.goBack();
	await page.waitForURL((u) => u.pathname === '/');
	await expect(band).toBeFocused();
	// Then left by OK on SERIES TO LINK's REVIEW →, which has no id to remember.
	// The way back holds the band for a while (restoreFocus), and a remote's
	// first key ends that hold; a script's focus is no key, so the hold took
	// the band back from REVIEW → within a frame, and OK opened the card's
	// series instead. A remote reaches REVIEW → by keys: one key first (→ to
	// ▶, the card's other stop), as a person's would be.
	await page.keyboard.press('ArrowRight');
	await expect(page.locator('.cont > .row').first().locator('button.go')).toBeFocused();
	const review = page.getByRole('link', { name: 'Review the series to link' });
	await review.focus();
	// A few frames on, nothing has taken it back.
	for (let i = 0; i < 5; i++) await page.evaluate(() => new Promise(requestAnimationFrame));
	expect(await review.evaluate((el) => el === document.activeElement)).toBe(true);
	await page.keyboard.press('Enter');
	await page.waitForURL((u) => u.pathname === '/links');
	await page.goBack();
	await page.waitForURL((u) => u.pathname === '/');
	await expect(page.locator('.cont > .row').first()).toBeVisible();
	// Every frame for a while: the restore would take the card within its first frames.
	for (let i = 0; i < 30; i++) {
		expect(
			await page.evaluate(() => !!document.activeElement?.closest('.cont')),
			`no CONTINUE card took the pad, frame ${i}`
		).toBe(false);
		await page.evaluate(() => new Promise(requestAnimationFrame));
	}
});

test('▶❚❚ on the band resumes, as it does on ▶', async ({ page }) => {
	// Incognito, so resuming writes nothing to the shared database.
	await page
		.context()
		.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
	await page.goto('/');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowLeft');
	await expect(page.locator('.cont > .row').first().locator('a.band')).toBeFocused();
	await page.evaluate(() =>
		document.activeElement!.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'MediaPlayPause', cancelable: true, bubbles: true })
		)
	);
	await page.waitForURL(/\/read\/\d+/);
});

test('each stop draws the ring inside the card, and ▶ is a visible cell', async ({ page }) => {
	await page.goto('/');
	const row = page.locator('.cont > .row').first();
	const box = (await row.boundingBox())!;
	const go = row.locator('.go');
	const cell = (await go.boundingBox())!;
	expect(cell.width).toBe(48);
	expect(Math.round(cell.height)).toBe(Math.round(box.height));
	expect(Math.abs(cell.x + cell.width - (box.x + box.width))).toBeLessThanOrEqual(1);
	await expect(go.locator('svg')).toBeVisible();

	await page.keyboard.press('ArrowDown');
	await expect(go).toBeFocused();
	const ring = (n: Element) => getComputedStyle(n).boxShadow;
	expect(await go.evaluate(ring)).toContain('inset');
	await page.keyboard.press('ArrowLeft');
	const band = row.locator('a.band');
	await expect(band).toBeFocused();
	expect(await band.evaluate(ring)).toContain('inset');
});

/**
 * The bar's ON <NAME> cell at the TV's 960 px, in the TV's own type. The
 * APK's bridge, stood up as `tests/tv-servers.e2e.ts` does (the message
 * transport, tests/app-bridge-stub.ts), with this page's
 * own origin as the server in use, as `inUseOf` finds it. ARCHLINUX is a
 * real computer's name, and 20 characters the longest case.
 */
test.describe('the bar names the server in use', () => {
	const cell = (page: Page) => page.locator('[data-focus-id="library-server"]');

	async function onServer(page: Page, name: string) {
		await page.addInitScript((shown) => {
			const list = [
				{ origin: location.origin, name: shown, tvName: '', opened: 2, shown, inUse: true },
				{
					origin: 'http://192.168.1.61:42143',
					name: 'STUDIO',
					tvName: '',
					opened: 1,
					shown: 'STUDIO',
					inUse: false
				}
			];
			(window as unknown as { TsundokuTV: object }).TsundokuTV = {
				servers: () => JSON.stringify(list),
				open: () => undefined,
				probe: () => undefined,
				forgetServer: () => '[]'
			};
		}, name);
		await withAppBridge(page);
		await page.goto('/');
		await expect(cell(page)).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
	}

	/** The drawn width of the name's text, and of the box that shows it. */
	const measure = (page: Page) =>
		cell(page)
			.locator('.srv-name')
			.evaluate((el) => {
				const range = document.createRange();
				range.selectNodeContents(el);
				const face = getComputedStyle(el).fontFamily.split(',')[0].replace(/"/g, '');
				return {
					text: range.getBoundingClientRect().width,
					shown: el.getBoundingClientRect().width,
					scroll: el.scrollWidth,
					client: el.clientWidth,
					face,
					// The face really drawn, not only the one asked for.
					loaded: [...document.fonts].some(
						(f) => f.family.replace(/"/g, '') === face && f.status === 'loaded'
					)
				};
			});

	test('ARCHLINUX reads whole, in the frame the design draws', async ({ page }) => {
		await onServer(page, 'ARCHLINUX');
		const m = await measure(page);
		expect(m.face).toBe('IBM Plex Mono');
		expect(m.loaded, 'IBM Plex Mono drew it, not a fallback').toBe(true);
		expect(m.text, 'the name has a width at all').toBeGreaterThan(90);
		expect(m.scroll, 'nothing of the name is cut').toBeLessThanOrEqual(m.client);
		expect(m.text).toBeLessThanOrEqual(m.shown + 0.5);

		const brand = (await page.locator('header .brand').boundingBox())!;
		const box = (await cell(page).boundingBox())!;
		const search = (await page.locator('header .search-hint').boundingBox())!;
		expect(box.x).toBeCloseTo(brand.x + brand.width, 0);
		expect(box.width).toBeLessThanOrEqual(200);
		expect(search.x).toBeGreaterThanOrEqual(box.x + box.width);
		await expect(cell(page)).toHaveCSS('padding-left', '22px');
		await expect(cell(page)).toHaveCSS('padding-right', '22px');
	});

	test('a 20-character name ends in an ellipsis at the end of the cell', async ({ page }) => {
		await onServer(page, 'ABCDEFGHIJKLMNOPQRST');
		const m = await measure(page);
		const box = (await cell(page).boundingBox())!;
		const name = (await cell(page).locator('.srv-name').boundingBox())!;
		expect(m.scroll, 'the name is wider than its box').toBeGreaterThan(m.client);
		await expect(cell(page).locator('.srv-name')).toHaveCSS('text-overflow', 'ellipsis');
		await expect(cell(page).locator('.srv-name')).toHaveText('ABCDEFGHIJKLMNOPQRST');
		expect(box.width).toBe(200);
		// What the name is given: the cell less its rule, ON, the gap and 22 px a side.
		expect(name.width).toBeGreaterThanOrEqual(120);
		expect(box.x + box.width - (name.x + name.width)).toBeCloseTo(22, 0);
	});
});

/**
 * A held OK on a CONTINUE card opens the entry's options, on both of its
 * stops (doc/FOCUS.md, 'OK held'): the sheet is only read, so nothing
 * here writes, and the plain OK that resumes is incognito.
 */
test.describe('a held OK on a CONTINUE card', () => {
	const rowOf = (page: Page) => page.locator('.cont > .row').first();

	async function holdOk(page: Page) {
		await page.keyboard.down('Enter');
		await page.waitForTimeout(550); // past the layer's 450 ms hold
		await page.keyboard.up('Enter');
	}

	async function onResume(page: Page) {
		await page
			.context()
			.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
		await page.goto('/');
		await page.keyboard.press('ArrowDown');
		await expect.poll(() => focused(page)).toMatch(/^Resume /);
		return (await rowOf(page).locator('.title').textContent())!.trim();
	}

	test('on ▶ it opens the options, not the reader; BACK returns to ▶; a plain OK still resumes', async ({
		page
	}) => {
		const title = await onResume(page);
		await holdOk(page);
		const sheet = page.getByRole('dialog', { name: title });
		await expect(sheet).toBeVisible();
		expect(new URL(page.url()).pathname, 'the hold did not resume').toBe('/');
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect.poll(() => focused(page)).toMatch(/^Resume /);
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/read\/\d+/);
	});

	test('on the band it opens the options, not the series; a plain OK still opens it', async ({
		page
	}) => {
		const title = await onResume(page);
		await page.keyboard.press('ArrowLeft');
		const band = rowOf(page).locator('a.band');
		await expect(band).toBeFocused();
		const href = (await band.getAttribute('href'))!;
		await holdOk(page);
		const sheet = page.getByRole('dialog', { name: title });
		await expect(sheet).toBeVisible();
		expect(new URL(page.url()).pathname, 'the hold did not follow the band').toBe('/');
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		await expect(band).toBeFocused();
		await page.keyboard.press('Enter');
		await page.waitForURL((u) => u.pathname + u.search === href);
	});

	test('MENU opens the same sheet at once', async ({ page }) => {
		const title = await onResume(page);
		await page.keyboard.press('ContextMenu');
		await expect(page.getByRole('dialog', { name: title })).toBeVisible();
		expect(new URL(page.url()).pathname).toBe('/');
	});
});
