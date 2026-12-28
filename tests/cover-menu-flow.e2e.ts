import { type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, readerReady, test } from './fixtures';
import { animationsDone } from './helpers/settled';

/**
 * The page menu end to end (Page Menu, doc/COVERS.md, "Chosen").
 * Serial, tablet-portrait only. This file owns Omniscient Reader's Viewpoint
 * (a manhwa, read in the vertical strip) and the covers of Kōhai no Himitsu
 * Nikki (a hidden single), and puts both back to automatic. Not Rakugaki
 * Collection Vol. 3: duplicates-flow owns it and sends it to the trash
 * mid-test, which failed this file whenever the two ran together. For the
 * cases that need two entries in one grid, it puts an extra beside Kaori
 * Mama's books and removes it after, and it puts Kaori Mama's series cover
 * back to automatic once a case has chosen one.
 */
test.describe.configure({ mode: 'serial' });

const menu = (page: Page) => page.getByRole('dialog', { name: /^Page \d+$/ });

/**
 * Hold the left button without moving until the menu shows, then let go: the
 * desktop long press. The release waits on the page's own state, not on the
 * runner's clock: the reader opens the menu from a 450 ms timer started
 * on pointerdown and cancelled on pointerup (`HOLD_MS`, ImageReader.svelte),
 * and a starved page handled a release sent after 600 ms of the runner's time
 * before that timer's task, so the menu never opened. Every caller expects the
 * menu, so a press that should open none must not use this.
 */
async function hold(page: Page, x: number, y: number) {
	await page.mouse.move(x, y);
	await page.mouse.down();
	await expect(menu(page)).toBeVisible();
	await page.mouse.up();
}

/** The strip's page slot under a point of the screen, found by its chapter and index. */
async function slotAt(page: Page, x: number, y: number) {
	const at = await page.evaluate(
		([x, y]) => {
			const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-role="page"]');
			return el ? { entry: el.dataset.entry!, index: el.dataset.index! } : null;
		},
		[x, y]
	);
	expect(at, 'a page slot under the press').not.toBeNull();
	return page.locator(`[data-role="page"][data-entry="${at!.entry}"][data-index="${at!.index}"]`);
}

/** `hold()` on the middle of the part of `slot` that is on the screen. */
async function holdOn(page: Page, slot: Locator) {
	await slot.scrollIntoViewIfNeeded();
	const box = (await slot.boundingBox())!;
	const vp = page.viewportSize()!;
	const top = Math.max(box.y, 0);
	const bottom = Math.min(box.y + box.height, vp.height);
	await hold(page, box.x + box.width / 2, (top + bottom) / 2);
}

/** The failed saves' stack, while a band is up (SaveBand.svelte). */
const STACK = '.stack:has(> .band[role="alert"])';

/**
 * Where the stack is, read once `el` has finished rising (a read mid-rise is
 * the animation's). Copied from save-band-flow.
 */
async function stackAndBox(page: Page, el: Locator) {
	await el.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
	await animationsDone(page);
	const box = (await el.boundingBox())!;
	const got = await page.evaluate((sel) => {
		const s = document.querySelector(sel)!.getBoundingClientRect();
		return { top: s.top, end: s.bottom, height: s.height, vh: innerHeight };
	}, STACK);
	// The stack is up, a band tall, and whole on screen.
	expect(got.height).toBeGreaterThanOrEqual(76);
	expect(Math.abs(got.end - got.vh)).toBeLessThanOrEqual(1);
	return { box, stack: got };
}

/**
 * Scrolled to the end once the page is idle and still: the document's, or,
 * given `scroller`, that element's own (the series screen's list column from
 * 1024px, which scrolls by itself). From save-band-flow's `scrollToEnd`.
 */
async function scrollToEnd(page: Page, scroller?: Locator) {
	await page.waitForLoadState('networkidle');
	await animationsDone(page);
	const left = scroller
		? () =>
				scroller.evaluate((el) => {
					el.scrollTo(0, el.scrollHeight);
					return el.scrollHeight - (el.scrollTop + el.clientHeight);
				})
		: () =>
				page.evaluate(() => {
					const doc = document.documentElement;
					window.scrollTo(0, doc.scrollHeight);
					return doc.scrollHeight - (scrollY + innerHeight);
				});
	await expect.poll(left).toBeLessThanOrEqual(1);
}

/** `el` is wholly on screen and wholly above the stack. Copied from save-band-flow. */
async function clearOfStack(page: Page, el: Locator) {
	const { box, stack } = await stackAndBox(page, el);
	expect(box.y + box.height).toBeLessThanOrEqual(stack.top + 1);
	expect(box.y).toBeGreaterThanOrEqual(0);
}

/**
 * A press on the middle of `el` lands on `el`: the hit test a click makes. The
 * band over it answers with itself. Copied from save-band-flow.
 */
async function hitsItself(el: Locator) {
	const hit = await el.evaluate((n) => {
		const r = n.getBoundingClientRect();
		const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		return at ? n.contains(at) : false;
	});
	expect(hit, 'a press on its middle reaches it').toBe(true);
}

/**
 * The extra's link at the end of the list, as a finger meets it with a failed
 * save's band up: clear of the stack, and a press on its middle lands on it.
 * Both are read before the click, because Playwright's click scrolls again at
 * other alignments when its target is covered, and so passes wherever the page
 * has room to scroll past what a finger at the end lands on.
 */
async function extraLinkClear(page: Page, scroller?: Locator) {
	const link = page.locator('a[data-extra]');
	await scrollToEnd(page, scroller);
	await clearOfStack(page, link);
	await hitsItself(link);
	return link;
}

/**
 * An extra beside Kaori Mama's books, as books-flow makes one: no seed series
 * has one. Its link (`?book=`) keeps the series screen in its book branch, so
 * the same grid draws both entries. `drop` removes it.
 */
function putExtra() {
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
	const { series, book } = db
		.prepare(
			`SELECT s.id AS series, e.id AS book FROM series s JOIN entries e ON e.series_id = s.id
			WHERE s.title = 'Kaori Mama' AND e.title = 'Kaori Mama on Bath Duty'`
		)
		.get() as { series: number; book: number };
	const extra = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file, bytes, matter, available)
				VALUES (?, 99, 'Extra', 'A Cover Menu Extra', 0, 10, '', 0, 'front', 1)`
			)
			.run(series).lastInsertRowid
	);
	const drop = () => {
		db.prepare(`DELETE FROM entries WHERE id = ?`).run(extra);
		db.close();
	};
	return { series, book, extra, drop };
}

test('a long press on a manhwa page: the series row only, then the band', async ({ page }) => {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: "Omniscient Reader's Viewpoint" }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page
		.getByRole('link', { name: /▶ (CONTINUE|START|READ AGAIN)/ })
		.first()
		.click();
	await readerReady(page);
	await expect(page.locator('[data-role="page"] img:not(.hidden)').first()).toBeVisible();
	const vp = page.viewportSize()!;

	// The strip's slot under this point, pressed both times, so the second
	// press below is on the page the first chose: the strip grows and shifts
	// as its chapters' images arrive, and under load a second press at the
	// same point of the screen landed on Ch. 213's P. 12 after the first had
	// chosen Ch. 214's.
	const slot = await slotAt(page, vp.width / 2, vp.height / 3);
	await holdOn(page, slot);
	await expect(menu(page)).toBeVisible();
	// The release that ended the press didn't bring the controls up.
	await expect(page.getByRole('banner', { name: 'Reader' })).toHaveCount(0);
	await expect(menu(page)).toContainText(/PAGE · P\. \d+ OF \d+/);
	await expect(menu(page).locator('.label')).toHaveText(['SERIES']);
	await expect(menu(page)).toContainText('MANHWA ·');

	await menu(page)
		.getByRole('button', { name: /SET AS SERIES COVER/ })
		.click();
	await expect(menu(page)).toHaveCount(0);
	await expect(page.locator('.cover-band')).toContainText(/SERIES COVER · P\. \d+/);

	// Pressed again, on the same page, the row says so and offers the way back.
	await holdOn(page, slot);
	await expect(menu(page)).toContainText('✓ THIS PAGE');
	await menu(page)
		.getByRole('button', { name: /BACK TO AUTOMATIC/ })
		.click();
	await expect(page.locator('.cover-band')).toContainText('SERIES COVER · AUTOMATIC');
});

test('Esc and the scrim close the menu, and nothing reaches the page meanwhile', async ({
	page
}) => {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: "Omniscient Reader's Viewpoint" }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page
		.getByRole('link', { name: /▶ (CONTINUE|START|READ AGAIN)/ })
		.first()
		.click();
	await readerReady(page);
	const vp = page.viewportSize()!;
	await hold(page, vp.width / 2, vp.height / 3);
	await expect(menu(page)).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu(page)).toHaveCount(0);
	await hold(page, vp.width / 2, vp.height / 3);
	// Away from the top edge, where a resting mouse brings the controls up by design.
	await page.mouse.click(vp.width / 2, 200);
	await expect(menu(page)).toHaveCount(0);
	await expect(page.getByRole('banner', { name: 'Reader' })).toHaveCount(0);
});

test('the PAGES grid: long-press a cell, COVER, and the corner that marks it', async ({ page }) => {
	await page.goto('/search');
	await page.getByRole('searchbox').fill('/reveal');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Kōhai no Himitsu Nikki' }).first().click();
	await page.waitForURL(/\/series\/\d+/);
	const cell = page.locator('[data-cell="2"]');
	await cell.scrollIntoViewIfNeeded();
	const box = (await cell.boundingBox())!;
	await hold(page, box.x + box.width / 2, box.y + box.height / 2);
	await expect(menu(page)).toBeVisible();
	await expect(menu(page).locator('.label')).toHaveText(['COVER']);
	await expect(menu(page).getByRole('link', { name: '▶ READ FROM P. 3' })).toBeVisible();

	await menu(page)
		.getByRole('button', { name: /SET AS COVER/ })
		.click();
	await expect(page.getByText('COVER · P. 3')).toBeVisible();
	await expect(cell.locator('.is-cover')).toHaveText('COVER');
	await page.getByRole('button', { name: 'UNDO' }).click();
	await expect(cell.locator('.is-cover')).toHaveCount(0);
});

test('the PAGES grid draws a COVER the workstation did not take, until PUT BACK; UNDO says when it is not put back', async ({
	page
}) => {
	const alert = page.locator('[role="alert"]');
	await page.goto('/search');
	await page.getByRole('searchbox').fill('/reveal');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Kōhai no Himitsu Nikki' }).first().click();
	await page.waitForURL(/\/series\/\d+/);
	const cell = page.locator('[data-cell="3"]');
	// Measured at each press: the save band coming and going moves the page.
	// Each press waits for the last menu to have gone, or `hold` sees it leaving.
	const press = async () => {
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await hold(page, box.x + box.width / 2, box.y + box.height / 2);
		await expect(menu(page)).toBeVisible();
	};

	// No answer: the choice is drawn at once and stays, with PUT BACK.
	await page.route('**/api/covers', (route) => route.abort());
	await press();
	await menu(page)
		.getByRole('button', { name: /SET AS COVER/ })
		.click();
	await expect(menu(page)).toHaveCount(0);
	await expect(alert).toContainText('COVER NOT SAVED');
	await expect(cell.locator('.is-cover')).toHaveText('COVER');
	await alert.getByRole('button', { name: /PUT BACK/ }).click();
	await expect(alert).toHaveCount(0);
	await expect(cell.locator('.is-cover')).toHaveCount(0);

	// Stored, then an UNDO with no answer: it says so, and LEAVE IT draws what is kept.
	await page.unroute('**/api/covers');
	await press();
	await menu(page)
		.getByRole('button', { name: /SET AS COVER/ })
		.click();
	await expect(menu(page)).toHaveCount(0);
	await expect(page.getByText('COVER · P. 4')).toBeVisible();
	await expect(cell.locator('.is-cover')).toHaveText('COVER');
	await page.route('**/api/covers', (route) => route.abort());
	await page.getByRole('button', { name: 'UNDO' }).click();
	await expect(alert).toContainText('COVER NOT PUT BACK');
	await expect(cell.locator('.is-cover')).toHaveCount(0);
	await alert.getByRole('button', { name: 'LEAVE IT' }).click();
	await expect(alert).toHaveCount(0);
	await expect(cell.locator('.is-cover')).toHaveText('COVER');

	// Back to automatic, as this file leaves it.
	await page.unroute('**/api/covers');
	await press();
	await menu(page)
		.getByRole('button', { name: /BACK TO AUTOMATIC/ })
		.click();
	await expect(menu(page)).toHaveCount(0);
	await expect(cell.locator('.is-cover')).toHaveCount(0);
	await page.reload();
	await expect(page.locator('[data-cell="3"] .is-cover')).toHaveCount(0);
});

test('the image reader’s UNDO not put back: its band shows on the screen left to, LEAVE IT ends it, and the reader opened again names the stored cover', async ({
	page
}) => {
	test.setTimeout(90_000);
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
	const { id, entry } = db
		.prepare(
			`SELECT s.id AS id, e.id AS entry FROM series s JOIN entries e ON e.series_id = s.id
			WHERE s.title = 'Kōhai no Himitsu Nikki'`
		)
		.get() as { id: number; entry: number };
	const stored = () =>
		db.prepare('SELECT cover_entry, cover_page FROM series WHERE id = ?').get(id) as {
			cover_entry: number | null;
			cover_page: number | null;
		};
	const alert = page.locator('[role="alert"]');
	const band = page.locator('.cover-band');
	const read = page.getByRole('link', { name: 'Read from page 3', exact: true });
	// Opened from the series screen and left by a step back, so the trip stays in
	// the page: a whole load would start the app's saves over.
	const openReader = async () => {
		await read.click();
		await page.waitForURL(/\/read\//);
		await readerReady(page);
		await page.waitForLoadState('networkidle');
		const vp = page.viewportSize()!;
		await hold(page, vp.width / 2, vp.height / 2);
		await expect(menu(page)).toHaveAccessibleName('Page 3');
	};
	try {
		// A paged book that is hidden: under reveal nothing waits on the device,
		// so a POST with no answer is a plain failure.
		await page.goto('/search');
		await page.getByRole('searchbox').fill('/reveal');
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/$/);
		await page.goto(`/series/${id}`);

		// Chosen in the reader, and stored.
		await openReader();
		await menu(page)
			.getByRole('button', { name: /SET AS COVER/ })
			.click();
		await expect(band).toContainText('COVER · P. 3');
		await expect.poll(stored).toEqual({ cover_entry: entry, cover_page: 2 });

		// UNDO at once, before the band's own time is up, with no answer: the
		// reader draws no save band, and the choice is still stored.
		let lost = 0;
		await page.route('**/api/covers', (route) => {
			lost++;
			return route.abort();
		});
		await band.getByRole('button', { name: 'UNDO' }).click();
		await expect.poll(() => lost).toBeGreaterThan(0);
		await expect(alert).toHaveCount(0);
		expect(stored()).toEqual({ cover_entry: entry, cover_page: 2 });

		// The screen left to says so (the step back retries it once, still lost),
		// and LEAVE IT ends it.
		await page.goBack();
		await page.waitForURL(new RegExp(`/series/${id}$`));
		await expect(alert).toContainText('COVER NOT PUT BACK');
		await alert.getByRole('button', { name: 'LEAVE IT' }).click();
		await expect(alert).toHaveCount(0);
		await page.unroute('**/api/covers');

		// The reader opened again draws what the workstation has: the chosen page.
		await openReader();
		await expect(menu(page)).toContainText('✓ THIS PAGE');
		await expect(menu(page).getByRole('button', { name: /BACK TO AUTOMATIC/ })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);
		expect(stored()).toEqual({ cover_entry: entry, cover_page: 2 });
	} finally {
		await page.unroute('**/api/covers');
		// Back to automatic through the workstation, which makes the picture again.
		expect(
			(
				await page.request.post('/api/covers', {
					data: { entryId: entry, book: null, series: null }
				})
			).ok()
		).toBe(true);
		db.close();
	}
});

test('the series screen holds still under the PAGES grid’s menu, and scrolls once it closes', async ({
	page
}) => {
	const width = page.viewportSize()!.width;
	await page.setViewportSize({ width, height: 600 });
	await page.goto('/search');
	await page.getByRole('searchbox').fill('/reveal');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Kōhai no Himitsu Nikki' }).first().click();
	await page.waitForURL(/\/series\/\d+/);
	const cell = page.locator('[data-cell="2"]');
	await cell.scrollIntoViewIfNeeded();
	const box = (await cell.boundingBox())!;
	await hold(page, box.x + box.width / 2, box.y + box.height / 2);
	const before = await page.evaluate(() => window.scrollY);

	// Over the scrim, above the sheet: where a finger would be.
	await page.mouse.move(width / 2, 40);
	await page.mouse.wheel(0, 600);
	// The lock itself, since a wheel alone can't speak for a touch drag on the phone.
	expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe(
		'hidden'
	);
	await page.waitForTimeout(150);
	expect(await page.evaluate(() => window.scrollY)).toBe(before);

	await page.keyboard.press('Escape');
	await expect(menu(page)).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('');
	await page.mouse.wheel(0, 600);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
});

test('a BOOK COVER not saved stays with its book: another entry of the grid does not wear it', async ({
	page
}) => {
	test.setTimeout(90_000);
	const { series, book, extra, drop } = putExtra();
	const alert = page.locator('[role="alert"]');
	const corner = page.locator('.grid .is-cover');
	const press = async (n: number) => {
		const cell = page.locator(`[data-cell="${n}"]`);
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await hold(page, box.x + box.width / 2, box.y + box.height / 2);
	};
	try {
		await page.goto('/search');
		await page.getByRole('searchbox').fill('/reveal');
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/$/);
		await page.goto(`/series/${series}?book=${book}`);
		await expect(page.locator('a[data-extra]')).toHaveText([/A Cover Menu Extra/]);

		// No answer: book A draws its choice, with PUT BACK.
		await page.route('**/api/covers', (route) => route.abort());
		await press(3);
		await menu(page)
			.getByRole('button', { name: /SET AS BOOK COVER/ })
			.click();
		await expect(menu(page)).toHaveCount(0);
		await expect(alert).toContainText('COVER NOT SAVED');
		await expect(page.locator('[data-cell="3"] .is-cover')).toHaveText('COVER');

		// The extra, in the same grid: not A's corner, and not A's choice in its menu.
		// Its link is pressed as a finger presses it, with A's band up: the list
		// keeps the stack's room at its foot (doc/WAITING.md, "The stack covers nothing").
		await (await extraLinkClear(page)).click({ timeout: 5_000 });
		await expect(page).toHaveURL(new RegExp(`[?&]book=${extra}(&|$)`));
		await expect(page.locator('[data-cell="9"]')).toBeVisible();
		await expect(corner).toHaveCount(0);
		await press(3);
		await expect(menu(page).getByRole('button', { name: /SET AS BOOK COVER/ })).toBeVisible();
		await expect(menu(page).getByRole('button', { name: /BACK TO AUTOMATIC/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);

		// Back to A while its band is up: its choice is drawn again, and PUT BACK takes it away.
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`[?&]book=${book}(&|$)`));
		await expect(page.locator('[data-cell="3"] .is-cover')).toHaveText('COVER');
		await alert.getByRole('button', { name: /PUT BACK/ }).click();
		await expect(alert).toHaveCount(0);
		await expect(corner).toHaveCount(0);
		await page.unroute('**/api/covers');
	} finally {
		drop();
	}
});

test('two SERIES COVERs not put back to automatic in one grid: PUT BACK on the first leaves the second drawn', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { series, book, extra, drop } = putExtra();
	const alert = page.locator('[role="alert"]');
	// Each press waits for the last menu to have gone, or `hold` sees it leaving
	// and lets go before the long press has opened the next.
	const press = async (n: number) => {
		await expect(menu(page)).toHaveCount(0);
		const cell = page.locator(`[data-cell="${n}"]`);
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await hold(page, box.x + box.width / 2, box.y + box.height / 2);
	};
	const seriesRow = () =>
		menu(page)
			.locator('.row', { has: page.locator('.label', { hasText: /^SERIES$/ }) })
			.getByRole('button');
	const close = async () => {
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);
	};
	const stored = () => {
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
		try {
			return db.prepare('SELECT cover_entry, cover_page FROM series WHERE id = ?').get(series) as {
				cover_entry: number | null;
				cover_page: number | null;
			};
		} finally {
			db.close();
		}
	};
	try {
		// Under reveal nothing waits on the device, so a POST with no answer is a
		// plain failure, never one sent later.
		await page.goto('/search');
		await page.getByRole('searchbox').fill('/reveal');
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/$/);
		await page.goto(`/series/${series}?book=${book}`);
		await expect(page.locator('a[data-extra]')).toHaveText([/A Cover Menu Extra/]);

		// A series cover stored first: dropping a drawn automatic over an automatic
		// one would draw automatic either way.
		await press(3);
		await seriesRow().filter({ hasText: 'SET AS SERIES COVER' }).click();
		await expect(menu(page)).toHaveCount(0);
		await expect.poll(stored).toEqual({ cover_entry: book, cover_page: 3 });

		// From here on no cover is stored. Each navigation retries a failed save
		// once, so it stays so until both bands are put back.
		await page.route('**/api/covers', (route) => route.abort());

		// The first: back to automatic on the book.
		await press(3);
		await seriesRow().filter({ hasText: 'BACK TO AUTOMATIC' }).click();
		await expect(alert).toHaveCount(1);
		await expect(alert).toContainText('SERIES COVER NOT SAVED');

		// The second, from the extra in the same grid: a page chosen, then back to
		// automatic, whose band takes the chosen one's place (one key per entry).
		await (await extraLinkClear(page)).click({ timeout: 5_000 });
		await expect(page).toHaveURL(new RegExp(`[?&]book=${extra}(&|$)`));
		await expect(page.locator('[data-cell="9"]')).toBeVisible();
		await press(2);
		await seriesRow().filter({ hasText: 'SET AS SERIES COVER' }).click();
		await expect(alert).toHaveCount(2);
		await press(2);
		await seriesRow().filter({ hasText: 'BACK TO AUTOMATIC' }).click();
		await expect(menu(page)).toHaveCount(0);
		await expect(alert).toHaveCount(2);
		await expect(alert.nth(1)).toContainText('SERIES COVER NOT SAVED');

		// PUT BACK on the first (the stack is oldest first): it takes back only its own.
		await alert
			.first()
			.getByRole('button', { name: /PUT BACK/ })
			.click();
		await expect(alert).toHaveCount(1);

		// On the book, the second's automatic is still drawn: the stored page does not show through.
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`[?&]book=${book}(&|$)`));
		await press(3);
		await expect(seriesRow()).toContainText('SET AS SERIES COVER');
		await close();

		// And PUT BACK on the second takes its own: the stored choice is drawn again.
		await alert.getByRole('button', { name: /PUT BACK/ }).click();
		await expect(alert).toHaveCount(0);
		await press(3);
		await expect(seriesRow()).toContainText('BACK TO AUTOMATIC');
		await close();
		expect(stored()).toEqual({ cover_entry: book, cover_page: 3 });
	} finally {
		drop();
		await page.unroute('**/api/covers');
		// Through the workstation, which makes the series' picture again (SQL would not).
		expect(
			(await page.request.post('/api/covers', { data: { entryId: book, series: null } })).ok()
		).toBe(true);
	}
});

test('from 1024px wide the book view’s list column keeps the stack’s room, so its extra’s link is pressed with a band up', async ({
	page
}) => {
	test.setTimeout(90_000);
	// The column scrolls on its own from 1024px, and the window does not; low
	// enough that the column runs past the window with the band up.
	await page.setViewportSize({ width: 1280, height: 600 });
	const { series, book, extra, drop } = putExtra();
	const alert = page.locator('[role="alert"]');
	const column = page.locator('.list-col');
	try {
		await page.goto('/search');
		await page.getByRole('searchbox').fill('/reveal');
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/$/);
		await page.goto(`/series/${series}?book=${book}`);
		await expect(page.locator('a[data-extra]')).toHaveText([/A Cover Menu Extra/]);

		// A band up: a BOOK COVER with no answer.
		await page.route('**/api/covers', (route) => route.abort());
		const cell = page.locator('[data-cell="3"]');
		await cell.scrollIntoViewIfNeeded();
		const box = (await cell.boundingBox())!;
		await hold(page, box.x + box.width / 2, box.y + box.height / 2);
		await menu(page)
			.getByRole('button', { name: /SET AS BOOK COVER/ })
			.click();
		await expect(alert).toContainText('COVER NOT SAVED');

		// The state: the column scrolls, the window does not.
		expect(
			await column.evaluate((el) => {
				const doc = document.documentElement;
				return {
					column: el.scrollHeight > el.clientHeight,
					window: doc.scrollHeight > innerHeight + 1
				};
			})
		).toEqual({ column: true, window: false });
		await (await extraLinkClear(page, column)).click({ timeout: 5_000 });
		await expect(page).toHaveURL(new RegExp(`[?&]book=${extra}(&|$)`));

		await alert.getByRole('button', { name: /PUT BACK/ }).click();
		await expect(alert).toHaveCount(0);
	} finally {
		await page.unroute('**/api/covers');
		drop();
	}
});
