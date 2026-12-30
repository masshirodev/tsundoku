import { expect, test } from './fixtures';
import { focusedControl } from './helpers/focused';

/**
 * The series screen on a TV. It opens Boku no Kokoro no Yabai Yatsu, which no
 * flow file writes: the flow files run beside the `tv` project on the shared
 * preview's one database (doc/TESTING.md, "The readers beside the flows"). The
 * RATING cases move the rating one half-bar down and back, take the series to
 * unrated, and tap it a half-bar down, each put back in a `finally`, so the
 * series ends where it started (8), and the FAV test presses FAV twice, so it
 * ends as it started. The block's DOWNLOAD and FOLLOW panels need a series with a
 * source, which the seed has none of: those open Lindenborough Heir on the
 * browse world's server (tv-move's), and only read.
 */

const TITLE = 'Boku no Kokoro no Yabai Yatsu';

async function open(page: import('@playwright/test').Page) {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: TITLE }).click();
	await page.waitForURL(/\/series\/\d+/);
	await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
}

/**
 * MORE: on a TV the rows the block leaves out are in the header's panel, one
 * stop and OK away. A remote reaches it, so does this.
 */
async function openMore(page: import('@playwright/test').Page) {
	await page.locator('header[aria-label="Series"] [data-more]').focus();
	await page.keyboard.press('Enter');
	await expect(morePanel(page)).toBeVisible();
}
const morePanel = (page: import('@playwright/test').Page) =>
	page.getByRole('dialog', { name: 'MORE', exact: true });

test('the first arrow lands on ▶ CONTINUE', async ({ page }) => {
	await open(page);
	await page.keyboard.press('ArrowDown');
	const onContinue = await page.evaluate(() => document.activeElement?.closest('.cta') !== null);
	expect(onContinue).toBe(true);
});

/**
 * A band over the screen (incognito's, here) takes its height from the
 * viewport. The two columns are sized to what is left, so walking the list
 * scrolls the list and never the page, and BACK from the list finds ▶ CONTINUE
 * where it was, in full view: the app's at once, with nothing moved.
 */
test('under a top band the list walks without moving the page, and BACK from it is left to the app', async ({
	page
}) => {
	await page
		.context()
		.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
	await open(page);
	await expect(page.locator('.main .band.dashed')).toBeVisible();
	await page.keyboard.press('ArrowDown'); // ▶ CONTINUE, in the panel
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('.cta')))
		.toBe(true);
	await page.keyboard.press('ArrowRight'); // the list, on the chapter being read
	// Up to the fold of read chapters and open it, so the list is longer than its column.
	const onFold = () => page.evaluate(() => !!document.activeElement?.closest('li.fold'));
	for (let i = 0; i < 6 && !(await onFold()); i++) await page.keyboard.press('ArrowUp');
	expect(await onFold()).toBe(true);
	await page.keyboard.press('Enter');
	await expect(page.locator('.list-col li.fold')).toHaveCount(0);
	// The fold's row goes with its press: the walk starts on the first row.
	const first = page.locator('.list-col .entry-btn').first();
	await first.evaluate((el) => el.focus({ preventScroll: true }));
	expect(await page.evaluate(() => window.scrollY)).toBe(0);

	// Past where a row's foot reaches the screen's edge (the sixth, at a 48px band).
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('ArrowDown');
		expect(await page.evaluate(() => window.scrollY), `scrollY after ↓ ${i + 1}`).toBe(0);
	}
	const list = await page.evaluate(
		() => (document.querySelector('.list-col') as HTMLElement).scrollTop
	);
	expect(list, 'the list scrolled instead').toBeGreaterThan(0);
	const row = await page.evaluateHandle(() => document.activeElement);
	expect(await page.evaluate((r) => !!(r as Element)?.closest('.list-col'), row)).toBe(true);

	// ▶ CONTINUE is the climb's start, and it is in full view: nothing to climb to.
	const cta = page.locator('.panel-col .cta');
	const ctaWhole = () =>
		cta.evaluate((el) => {
			const r = el.getBoundingClientRect();
			if (r.top < 0 || r.bottom > innerHeight) return false;
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 1);
			return !!hit && el.contains(hit);
		});
	expect(await ctaWhole()).toBe(true);
	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
	expect(await page.evaluate((r) => document.activeElement === r, row)).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	expect(
		await page.evaluate(() => (document.querySelector('.list-col') as HTMLElement).scrollTop)
	).toBe(list);
});

/** Which half-cell is the chosen one: its index is the value less one, -1 unrated. */
const chosenOf = (halves: import('@playwright/test').Locator) =>
	halves.evaluateAll((cells) => cells.findIndex((c) => c.getAttribute('aria-pressed') === 'true'));

/** The block's half that has focus, by its name, or '' when focus is elsewhere. */
const focusedHalf = (page: import('@playwright/test').Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		return a?.matches('.tv-block .half') ? (a.getAttribute('aria-label') ?? '') : '';
	});

/** The series' rating set through its screen's own action, as the slider posts it. */
async function rateBy(page: import('@playwright/test').Page, series: string, n: number) {
	const status = await page.evaluate(
		async ([url, value]) => {
			const body = new FormData();
			body.set('rating', value);
			const r = await fetch(url, {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			return r.status;
		},
		[`${series}?/rate`, String(n)]
	);
	expect(status).toBe(200);
}

/**
 * OK on the focused half: the click reaches it (so the silence after means
 * something), and nothing is posted to `?/rate` over a whole window.
 */
async function okPostsNothing(page: import('@playwright/test').Page) {
	const posts: string[] = [];
	const onRequest = (r: import('@playwright/test').Request) => {
		if (r.method() === 'POST' && r.url().endsWith('?/rate')) posts.push(r.postData() ?? '');
	};
	page.on('request', onRequest);
	await page.evaluate(() => {
		const w = window as unknown as { __okClicks: string[] };
		w.__okClicks = [];
		document.addEventListener(
			'click',
			(e) => {
				const t = e.target as HTMLElement;
				if (t.matches('.tv-block .half')) w.__okClicks.push(t.getAttribute('aria-label') ?? '');
			},
			{ capture: true, once: true }
		);
	});
	const on = await focusedHalf(page);
	await page.keyboard.press('Enter');
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { __okClicks: string[] }).__okClicks))
		.toEqual([on]);
	const until = Date.now() + 1500;
	await expect
		.poll(
			() => (posts.length ? `posted ${posts.length}` : Date.now() >= until ? 'quiet' : 'watching'),
			{ timeout: 7_500, intervals: [100] }
		)
		.toBe('quiet');
	page.off('request', onRequest);
}

test.describe('RATING', () => {
	// One series, its rating moved and put back: these run in order, never beside each other.
	test.describe.configure({ mode: 'default' });

	test('RATING keeps ← →: the value moves, the mark does not walk the halves', async ({ page }) => {
		await open(page);
		// On a TV the slider is the block's copy, under CONTINUE (the other is hidden).
		const halves = page.locator('.tv-block .rs .half');
		// Which half-cell is the chosen one: its index is the value, in half-bars.
		const chosen = () =>
			halves.evaluateAll((cells) =>
				cells.findIndex((c) => c.getAttribute('aria-pressed') === 'true')
			);
		const before = await chosen();
		expect(before).toBeGreaterThan(0);
		await expect(page.locator('.rs:visible')).toHaveCount(1);
		// ↓ from CONTINUE enters the block on RATING, as the board's hint says, on
		// the chosen half (its index is the value less one).
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		const first = halves.nth(before);
		await expect(first).toHaveAttribute('aria-pressed', 'true');
		expect(await first.evaluate((n) => n === document.activeElement)).toBe(true);
		// The row says it owns ← → (src/lib/focus/dom.ts, keepsArrow).
		expect(
			await page
				.locator('.tv-block .rs .track')
				.evaluate((n) => n.hasAttribute('data-focus-adjust'))
		).toBe(true);

		await page.keyboard.press('ArrowLeft');
		// One half-bar down, and focus stayed on the half-cell it was on.
		await expect.poll(chosen).toBe(before - 1);
		expect(await first.evaluate((n) => n === document.activeElement)).toBe(true);

		const back = page.waitForResponse(
			(r) =>
				r.url().endsWith('?/rate') &&
				r.request().method() === 'POST' &&
				// The chosen half's index is the value less one ("Rate 1 of 10" is the first).
				r
					.request()
					.postData()
					?.includes(`\r\n\r\n${before + 1}\r\n`) === true
		);
		await page.keyboard.press('ArrowRight');
		// And back: the series is as it was, and stored so (the page is not left mid-save).
		await expect.poll(chosen).toBe(before);
		expect(await first.evaluate((n) => n === document.activeElement)).toBe(true);
		expect((await back).ok()).toBe(true);
	});

	test('↓ ↓ from arrival lands on the chosen half, and OK there leaves the rating as it was', async ({
		page
	}) => {
		await open(page);
		const halves = page.locator('.tv-block .rs .half');
		const before = await chosenOf(halves);
		expect(before).toBeGreaterThan(0);
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await expect(focusedHalf(page)).resolves.toBe(`Rate ${before + 1} of 10`);
		// OK, the board's OK OR BACK DONE: it reaches the half, and posts nothing.
		await okPostsNothing(page);
		await expect.poll(() => chosenOf(halves)).toBe(before);
		await expect(focusedHalf(page)).resolves.toBe(`Rate ${before + 1} of 10`);
		await page.reload();
		await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
		await expect.poll(() => chosenOf(halves)).toBe(before);
	});

	test('unrated, ↓ ↓ lands on the first half, and OK there does not rate it 1', async ({
		page
	}) => {
		await open(page);
		const halves = page.locator('.tv-block .rs .half');
		const before = await chosenOf(halves);
		expect(before).toBeGreaterThan(0);
		const series = new URL(page.url()).pathname;
		// Unrated through the screen's own action, and put back the same way.
		await rateBy(page, series, 0);
		try {
			await page.reload();
			await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
			await expect.poll(() => chosenOf(halves)).toBe(-1);
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('ArrowDown');
			await expect(focusedHalf(page)).resolves.toBe('Rate 1 of 10');
			await okPostsNothing(page);
			await expect.poll(() => chosenOf(halves)).toBe(-1);
			await page.reload();
			await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
			await expect.poll(() => chosenOf(halves)).toBe(-1);
			// ← → still rate: → takes it to 1, ← back to unrated.
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('ArrowDown');
			await expect(focusedHalf(page)).resolves.toBe('Rate 1 of 10');
			const one = page.waitForResponse(
				(r) =>
					r.url().endsWith('?/rate') && r.request().postData()?.includes('\r\n\r\n1\r\n') === true
			);
			await page.keyboard.press('ArrowRight');
			expect((await one).ok()).toBe(true);
			await expect.poll(() => chosenOf(halves)).toBe(0);
			const none = page.waitForResponse(
				(r) =>
					r.url().endsWith('?/rate') && r.request().postData()?.includes('\r\n\r\n0\r\n') === true
			);
			await page.keyboard.press('ArrowLeft');
			expect((await none).ok()).toBe(true);
			await expect.poll(() => chosenOf(halves)).toBe(-1);
		} finally {
			await rateBy(page, series, before + 1);
		}
		await page.reload();
		await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
		await expect.poll(() => chosenOf(halves)).toBe(before);
	});

	test('a pointer’s tap on a half still rates on a TV', async ({ page }) => {
		await open(page);
		const halves = page.locator('.tv-block .rs .half');
		const before = await chosenOf(halves);
		expect(before).toBeGreaterThan(0);
		const series = new URL(page.url()).pathname;
		try {
			// A mouse plugged into the TV: a tap on the half below the chosen one rates it.
			const lower = page.waitForResponse(
				(r) =>
					r.url().endsWith('?/rate') &&
					r.request().postData()?.includes(`\r\n\r\n${before}\r\n`) === true
			);
			await halves.nth(before - 1).click();
			expect((await lower).ok()).toBe(true);
			await expect.poll(() => chosenOf(halves)).toBe(before - 1);
		} finally {
			await rateBy(page, series, before + 1);
		}
		await page.reload();
		await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
		await expect.poll(() => chosenOf(halves)).toBe(before);
	});
});

/**
 * The Work screen's RATING is the slider's other kind of half, a submit button
 * in a form, which posts on any click. The seed's Work (Kamome Tetsudou: every
 * part unrated, so its rating is settable) is shared with the frame specs, so
 * its `?/rate` is answered here and never reaches the database, even if OK
 * did post.
 */
test('the Work screen’s RATING: OK on a half or the 0 posts nothing on a TV', async ({ page }) => {
	const posts: string[] = [];
	await page.route(
		(u) => /^\/work\/\d+$/.test(u.pathname) && u.search === '?/rate',
		async (route) => {
			posts.push(route.request().postData() ?? '');
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: '{"type":"success","status":200}'
			});
		}
	);
	await page.goto('/?sort=title');
	await page.locator('.grid .tile.work', { hasText: 'Kamome Tetsudou' }).click();
	await expect(page).toHaveURL(/\/work\/\d+$/);
	await expect(page.locator('.rrow .rs .lab-top')).toHaveText('UNRATED');
	for (const cell of [
		page.locator('.rrow .rs .half').first(),
		page.locator('.rrow .rs .zero'),
		page.locator('.rrow .rs .half').nth(6)
	]) {
		await expect(cell).toBeVisible();
		await cell.focus();
		// Heard first, then pressed: so the silence after is OK's, not a press that never came.
		await cell.evaluate((n) => {
			const w = window as unknown as { __okHit: boolean };
			w.__okHit = false;
			n.addEventListener('click', () => (w.__okHit = true), { once: true });
		});
		await page.keyboard.press('Enter');
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { __okHit: boolean }).__okHit))
			.toBe(true);
		const until = Date.now() + 1500;
		await expect
			.poll(
				() =>
					posts.length ? `posted ${posts.join(' | ')}` : Date.now() >= until ? 'quiet' : 'watching',
				{ timeout: 7_500, intervals: [100] }
			)
			.toBe('quiet');
	}
	await expect(page.locator('.rrow .rs .lab-top')).toHaveText('UNRATED');
	await expect(page).toHaveURL(/\/work\/\d+$/);
});

test('every row of the column fits its 352px, nothing sits over ▶ CONTINUE, and MORE’s rows fit its panel', async ({
	page
}) => {
	await open(page);
	// On a real TV the rows must not take the tablet's full-width layout,
	// where cells run past the column and over CONTINUE and labels are cut.
	// The column, then MORE's panel with every row it holds, against its own box.
	const SELECTOR =
		'.row, .lc, .label, .lcs, [data-row="lists"], [data-row="lists"] .c, [data-row="lists"] .tag, .tv-block, .tb-rate, .tb';
	const report = (within: 'section.panel' | '[data-tv-panel="more"]') =>
		page.evaluate(
			({ within, SELECTOR }) => {
				const root = document.querySelector(within)!;
				const box = root.getBoundingClientRect();
				const cta = document.querySelector('.panel .cta')!.getBoundingClientRect();
				const out: string[] = [];
				for (const el of root.querySelectorAll<HTMLElement>(SELECTOR)) {
					const r = el.getBoundingClientRect();
					if (r.width === 0 || getComputedStyle(el).display === 'none') continue;
					const name = `${el.className} "${el.textContent?.trim().slice(0, 20)}"`;
					if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`outside: ${name}`);
					if (
						within === 'section.panel' &&
						!el.closest('.cta') &&
						r.bottom > cta.top + 1 &&
						r.top < cta.bottom - 1
					)
						out.push(`over CONTINUE: ${name}`);
					if (
						el.scrollWidth > el.clientWidth + 1 &&
						(el.classList.contains('label') ||
							el.classList.contains('tag') ||
							el.classList.contains('tb'))
					)
						out.push(`cut: ${name}`);
				}
				return out;
			},
			{ within, SELECTOR }
		);
	expect(await report('section.panel')).toEqual([]);
	await openMore(page);
	await expect(morePanel(page).locator('[data-row="lists"]')).toBeVisible();
	await morePanel(page).evaluate((n) =>
		Promise.all(n.getAnimations({ subtree: true }).map((a) => a.finished))
	);
	expect(await report('[data-tv-panel="more"]')).toEqual([]);
});

test('LISTS on the TV: a strip, 56px lines with no meta, and ← → between a line’s cells', async ({
	page
}) => {
	await open(page);
	await openMore(page);
	// The design: the label is a 36px strip, the tag 56, the line 56, the
	// title 16 and the cells 15; a line drops its meta (one OK away, in EDIT).
	const row = morePanel(page).locator('[data-row="lists"]');
	const line = row.locator('[data-line="anilist"]');
	await expect(row.locator('.strip')).toBeVisible();
	expect((await row.locator('.strip').boundingBox())!.height).toBe(36);
	expect((await line.locator('.tag').boundingBox())!.width).toBe(56);
	expect((await line.locator('.ln').boundingBox())!.height).toBeGreaterThanOrEqual(56);
	await expect(line.locator('.t')).toHaveCSS('font-size', '16px');
	await expect(line.locator('.m')).toBeHidden();
	// Not linked here: FIND and PASTE A LINK, dropped under the line in equal columns.
	const cells = line.locator('.drop .c');
	await expect(cells).toHaveText(['FIND', 'PASTE A LINK']);
	await expect(cells.first()).toHaveCSS('font-size', '15px');
	// The house's inset focus mark, never the accent (focus.css, data-focus-mark="in").
	await expect(cells.first()).toHaveAttribute('data-focus-mark', 'in');
	const active = () => focusedControl(page);
	await cells.first().focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(active).toBe('PASTE A LINK');
	await page.keyboard.press('ArrowLeft');
	await expect.poll(active).toBe('FIND');
	// ↓ leaves the line for the next row, never sideways inside it.
	await page.keyboard.press('ArrowDown');
	await expect
		.poll(() => page.evaluate(() => !document.activeElement?.closest('[data-line="anilist"]')))
		.toBe(true);
});

// ---- the block (TV-Series' `acts`) ------------------------------------------------

const box = async (page: import('@playwright/test').Page, sel: string) =>
	(await page.locator(sel).boundingBox())!;

/** A panel rises from the right: measure it once its motion has ended. */
const settled = (panel: import('@playwright/test').Locator) =>
	panel.evaluate((n) => Promise.all(n.getAnimations({ subtree: true }).map((a) => a.finished)));

test('the block sits under ▶ CONTINUE, one closed box, its two rows in the board’s three columns', async ({
	page
}) => {
	await open(page);
	const block = page.locator('.tv-block');
	await expect(block).toBeVisible();
	const cta = await box(page, '.panel .cta');
	const b = await box(page, '.tv-block');
	// Under CONTINUE, the column's width, closed by its hairline.
	expect(b.y).toBeGreaterThan(cta.y + cta.height);
	expect(b.width).toBe(352);
	await expect(block).toHaveCSS('border-top-width', '1px');
	await expect(block).toHaveCSS('border-bottom-width', '1px');
	// RATING | FAV, then SHELVES | DOWNLOAD | FOLLOW, in the DOM's order.
	const rs = await box(page, '.tv-block .tb-rate');
	const fav = await box(page, '.tv-block .rs .fav');
	const cells = await page
		.locator('.tv-block .tb')
		.evaluateAll((ns) => ns.map((n) => n.getBoundingClientRect().toJSON() as DOMRect));
	await expect(page.locator('.tv-block .tb')).toHaveText(['SHELVES', 'DOWNLOAD', /^FOLLOW/]);
	expect(cells).toHaveLength(3);
	// The second row under the first, three equal columns.
	for (const c of cells) expect(Math.round(c.y)).toBe(Math.round(rs.y + rs.height + 1));
	for (const c of cells) expect(Math.round(c.width)).toBe(Math.round(cells[0].width));
	// FAV is the third column, RATING the first two: their edges are the cells'.
	expect(Math.round(fav.x)).toBe(Math.round(cells[2].x));
	expect(Math.round(fav.width)).toBe(Math.round(cells[2].width));
	expect(Math.round(rs.x)).toBe(Math.round(cells[0].x));
	// Nothing of it runs out of the box.
	expect(Math.round(cells[2].x + cells[2].width)).toBe(Math.round(b.x + b.width - 1));
	// The identity carries the rating as read-only bars, the slider having moved below.
	await expect(page.locator('.identity .tv-rb [role="img"]')).toHaveAttribute(
		'aria-label',
		/^Rated \d+ of 10$/
	);
	// The seed's series has no DOWNLOAD row: DOWNLOAD and FOLLOW are dim and inert, never missing.
	await expect(page.locator('[data-tb="download"]')).toBeDisabled();
	await expect(page.locator('[data-tb="follow"]')).toBeDisabled();
	await expect(page.locator('[data-tb="shelves"]')).toBeEnabled();
});

test('FAV toggles from the block and reads FAV ✓, and back', async ({ page }) => {
	await open(page);
	const fav = page.locator('.tv-block .rs .fav');
	const was = (await fav.getAttribute('aria-pressed')) === 'true';
	const words = (on: boolean) => (on ? 'FAV ✓' : 'FAV');
	// Each press posts; the next waits for its answer, so a reload never cuts one off.
	const saved = () =>
		page.waitForResponse((r) => r.url().endsWith('?/favourite') && r.request().method() === 'POST');
	// On, FAV is the block's accent cell (TV-Series' `acts`: --accent on --on-accent).
	const tokens = await page.evaluate(() => {
		const probe = document.createElement('i');
		document.body.appendChild(probe);
		probe.style.color = 'var(--accent)';
		const accent = getComputedStyle(probe).color;
		probe.style.color = 'var(--on-accent)';
		const on = getComputedStyle(probe).color;
		probe.remove();
		return { accent, on };
	});
	const looks = () =>
		fav.evaluate((n) => ({
			bg: getComputedStyle(n).backgroundColor,
			fg: getComputedStyle(n).color
		}));
	const accented = async (on: boolean) => {
		const l = await looks();
		if (on) expect(l).toEqual({ bg: tokens.accent, fg: tokens.on });
		else expect(l.bg).not.toBe(tokens.accent);
	};
	await accented(was);
	await fav.focus();
	let answer = saved();
	await page.keyboard.press('Enter');
	await expect(fav).toHaveText(words(!was));
	await expect(fav).toHaveAttribute('aria-pressed', String(!was));
	await accented(!was);
	expect(await fav.evaluate((n) => n === document.activeElement)).toBe(true);
	expect((await answer).ok()).toBe(true);
	// Stored: a reload reads it back. Then put back, and read back again.
	await page.reload();
	await expect(page.locator('.tv-block .rs .fav')).toHaveText(words(!was));
	await page.locator('.tv-block .rs .fav').focus();
	answer = saved();
	await page.keyboard.press('Enter');
	await expect(page.locator('.tv-block .rs .fav')).toHaveText(words(was));
	expect((await answer).ok()).toBe(true);
	await page.reload();
	await expect(page.locator('.tv-block .rs .fav')).toHaveText(words(was));
});

test('SHELVES opens its 420px panel with the row, and BACK puts the focus back on the cell', async ({
	page
}) => {
	await open(page);
	const cell = page.locator('[data-tb="shelves"]');
	await cell.focus();
	await page.keyboard.press('Enter');
	const panel = page.getByRole('dialog', { name: 'SHELVES', exact: true });
	await expect(panel).toBeVisible();
	await settled(panel);
	expect(Math.round((await panel.boundingBox())!.width)).toBe(420);
	await expect(panel.locator('.sh-title .t')).toHaveText('SHELVES');
	await expect(panel.locator('.row .label')).toHaveText(['SHELVES']);
	// Focus is in the panel, on the row's EDIT.
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')))
		.toBe(true);
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect.poll(() => cell.evaluate((n) => n === document.activeElement)).toBe(true);
});

test('SHELVES’ EDIT opens its sheet over the panel: BACK closes that onto EDIT, then the panel onto the cell', async ({
	page
}) => {
	await open(page);
	const cell = page.locator('[data-tb="shelves"]');
	await cell.focus();
	await page.keyboard.press('Enter');
	const panel = page.getByRole('dialog', { name: 'SHELVES', exact: true });
	const editCell = panel.getByRole('button', { name: 'EDIT', exact: true });
	await expect(editCell).toBeFocused();
	await page.keyboard.press('Enter');
	const edit = page.getByRole('dialog', { name: 'Shelves and tags' });
	await expect(edit).toBeVisible();
	await expect(panel).toBeVisible();
	// One BACK is the edit sheet's alone, though both sheets hear its Escape.
	await page.keyboard.press('Escape');
	await expect(edit).toHaveCount(0);
	await expect(panel).toBeVisible();
	await expect(editCell).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect.poll(() => cell.evaluate((n) => n === document.activeElement)).toBe(true);
});

test.describe('the block on a series with a source', () => {
	const BROWSE = `http://localhost:${process.env.PLAYWRIGHT_BROWSE_PORT ?? '4194'}`;
	const LINDEN = 'Lindenborough Heir';
	test.use({ baseURL: BROWSE });

	async function openLinden(page: import('@playwright/test').Page) {
		await page.goto('/?sort=title');
		await page.locator('.grid .tile', { hasText: LINDEN }).first().click();
		await page.waitForURL(/\/series\/\d+/);
		await expect(page.getByRole('heading', { name: LINDEN })).toBeVisible();
	}

	for (const which of ['download', 'follow'] as const)
		test(`${which.toUpperCase()} opens its 420px panel with the DOWNLOAD row's own words, and BACK puts the focus back`, async ({
			page
		}) => {
			await openLinden(page);
			const cell = page.locator(`[data-tb="${which}"]`);
			await expect(cell).toBeEnabled();
			await cell.focus();
			await page.keyboard.press('Enter');
			const panel = page.getByRole('dialog', { name: which.toUpperCase(), exact: true });
			await expect(panel).toBeVisible();
			await settled(panel);
			expect(Math.round((await panel.boundingBox())!.width)).toBe(420);
			// Drawn with the row: its label, its state line, its cells.
			const row = panel.locator('.dl-row');
			await expect(row).toHaveCount(1);
			// DOWNLOAD's label carries its ? (HelpMark), as the row does in the column.
			await expect(row.locator('.label')).toHaveText(new RegExp(`^${which.toUpperCase()}`));
			await expect(row.locator('.lk-a')).not.toBeEmpty();
			const cells = panel.locator('.lcs.stack .lc');
			if (which === 'follow') await expect(cells).toHaveText([/^(FOLLOW|FOLLOWING ✓)$/]);
			else await expect(cells.filter({ hasText: /^REFRESH$/i })).toHaveCount(1);
			// Every row ends inside the screen's 48px margin.
			for (const r of await panel
				.locator('.row, .lcs.stack')
				.evaluateAll((ns) => ns.map((n) => n.getBoundingClientRect().right)))
				expect(r).toBeLessThanOrEqual(960 - 48);
			await page.keyboard.press('Escape');
			await expect(panel).toHaveCount(0);
			await expect.poll(() => cell.evaluate((n) => n === document.activeElement)).toBe(true);
		});

	test('DOWNLOAD’s ? opens HELP over its panel, and BACK walks back out one sheet at a time', async ({
		page
	}) => {
		await openLinden(page);
		const cell = page.locator('[data-tb="download"]');
		await cell.focus();
		await page.keyboard.press('Enter');
		const panel = page.getByRole('dialog', { name: 'DOWNLOAD', exact: true });
		const ask = panel.getByRole('button', { name: 'Help: downloading' });
		await ask.focus();
		await page.keyboard.press('Enter');
		const help = page.getByRole('dialog', { name: 'Help', exact: true });
		await expect(help).toBeVisible();
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(help).toHaveCount(0);
		await expect(ask).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect.poll(() => cell.evaluate((n) => n === document.activeElement)).toBe(true);
	});
});
