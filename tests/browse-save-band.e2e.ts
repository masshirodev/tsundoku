import { type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { animationsDone } from './helpers/settled';
import { PAPER, SECOND, TITLES, startSelectWorld, type SelectWorld } from './helpers/select-world';

/**
 * A failed save's band stack covers none of BROWSE's bulk bars (doc/WAITING.md,
 * "The stack covers nothing: sheets sit above it"): /browse and a catalog
 * save nothing themselves, so the band is one carried in from the library,
 * and with it up a catalog's and /browse's bar (PressBar) and
 * /browse/extensions' bar sit on the stack, each one's last control is
 * pressed as a finger presses it, and the room each screen keeps under its
 * rows grows by the stack. In the `browse` project (its name), on a world of
 * its own (tests/helpers/select-world.ts), since a catalog in SELECT needs
 * stand-in sources; nothing here adds, installs or switches anything, so it
 * restores nothing but the band.
 */

let world: SelectWorld;
test.beforeAll(async () => {
	test.setTimeout(120_000);
	world = await startSelectWorld('save-band');
});
test.afterAll(async () => {
	await world?.stop();
});

const url = (path: string) => `${world.base}${path}`;
/** SaveBand's own stack: other screens draw a `.stack` of their own. */
const STACK = '.stack:has(> .band[role="alert"])';
const band = (page: Page) => page.locator('[role="alert"]');
const pressBar = (page: Page) => page.getByRole('toolbar', { name: 'Add the selection' });
const tick = (page: Page, title: string) =>
	page.getByRole('button', { name: new RegExp(`^${title}`) }).and(page.locator('.grid .tile'));

/** One FAV lost on a library tile, as a dropped connection loses it: its band is up. */
const isFav = (u: URL) => u.pathname === '/' && u.search === '?/favourite';
async function raiseBand(page: Page) {
	await page.route(isFav, (route) => route.abort());
	await page.goto(url('/?shelf=all&sort=title'));
	const tile = page.locator('.grid .tile', { hasText: 'Hoshi no Umi no Tabibito' });
	await expect(tile).toBeVisible();
	await page.waitForLoadState('networkidle');
	// The tile may be under where the stack will be; the stack is what is tested.
	await tile.getByRole('button', { name: 'Favourite' }).evaluate((b: HTMLElement) => b.click());
	await expect(band(page)).toHaveCount(1);
}

/** PUT BACK, and the lost writes let through again. */
async function lowerBand(page: Page) {
	await band(page)
		.getByRole('button', { name: /PUT BACK/ })
		.click({ timeout: 5_000 });
	await expect(band(page)).toHaveCount(0);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
}

/**
 * BROWSE as a person reaches it, by clicks, so the band (held in the page's
 * memory) comes along: the library's BROWSE cell on a tablet, the empty
 * search's ALL SOURCES on a phone, which has no cell.
 */
async function toBrowse(page: Page) {
	const cell = page.locator('a.browse-cell');
	if (await cell.isVisible()) {
		await cell.click();
	} else {
		await page.getByRole('link', { name: 'Search' }).first().click();
		await page.waitForURL(/\/search/);
		await page.locator('a.to-sources.all').click();
	}
	await expect(page).toHaveURL(url('/browse'));
	await expect(band(page)).toHaveCount(1);
}

/** A catalog in SELECT, one result ticked, with the band carried in. */
async function catalogSelecting(page: Page) {
	await raiseBand(page);
	await toBrowse(page);
	await page
		.getByRole('link', { name: new RegExp(PAPER.name) })
		.first()
		.click();
	await expect(page).toHaveURL(new RegExp(`/browse/${PAPER.id}`));
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await tick(page, TITLES['/a/3']).click();
	await expect(tick(page, TITLES['/a/3'])).toHaveAttribute('aria-pressed', 'true');
	await expect(pressBar(page)).toBeVisible();
	await expect(band(page)).toHaveCount(1);
}

/** Where the stack is, read once `el` has finished rising (a read mid-rise is the animation's). */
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

/** `el` ends where the stack starts: it sits on it, not under it. */
async function sitsOnStack(page: Page, el: Locator) {
	const { box, stack } = await stackAndBox(page, el);
	expect(Math.abs(box.y + box.height - stack.top)).toBeLessThanOrEqual(1);
	expect(box.y).toBeGreaterThanOrEqual(0);
}

/** `el` is wholly on screen and wholly above the stack. */
async function clearOfStack(page: Page, el: Locator) {
	const { box, stack } = await stackAndBox(page, el);
	expect(box.y + box.height).toBeLessThanOrEqual(stack.top + 1);
	expect(box.y).toBeGreaterThanOrEqual(0);
}

/**
 * A press on the middle of `el` lands on `el`: the hit test a click makes,
 * which a disabled cell (one that `click({ trial })` would wait on) still
 * answers. The band over it answers with itself.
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
 * The room `screen` keeps under its rows holds the bar and the stack under it:
 * its bottom padding, as the browser resolved it, is at least the distance
 * from the bar's top to the screen's foot. A list shorter than the screen
 * never reaches the bar, so this is what says a longer one would not either.
 * Then the page scrolled to its end (a catalog asks for its next page as the
 * end nears, so until its height holds): `last` ends on or above `bar`, and a
 * press on it reaches it.
 */
async function endClearsBar(page: Page, screen: Locator, last: Locator, bar: Locator) {
	await animationsDone(page);
	const room = await screen.evaluate((n) => parseFloat(getComputedStyle(n).paddingBottom));
	const under = await bar.evaluate((n) => innerHeight - n.getBoundingClientRect().top);
	expect(room).toBeGreaterThanOrEqual(under - 1);
	let height = -1;
	for (let i = 0; i < 10; i++) {
		const now = await page.evaluate(() => document.documentElement.scrollHeight);
		if (now === height) break;
		height = now;
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await page.waitForLoadState('networkidle');
	}
	await animationsDone(page);
	const row = (await last.boundingBox())!;
	const b = (await bar.boundingBox())!;
	expect(row.y + row.height).toBeLessThanOrEqual(b.y + 1);
	await hitsItself(last);
}

function cases() {
	test('a catalog’s bar sits on the band, and its last cell, ADD + ALL, is pressed', async ({
		page
	}) => {
		await catalogSelecting(page);
		const bar = pressBar(page);
		await sitsOnStack(page, bar);
		const all = bar.getByRole('button', { name: /^ADD \+ ALL/ });
		await expect(bar.locator('button:visible, a:visible').last()).toHaveText(/^ADD \+ ALL/);
		// ADD + ALL asks first: the press opens the question, which writes nothing.
		await all.click({ timeout: 5_000 });
		const ask = page.getByRole('dialog', { name: 'Add and download all' });
		await expect(ask).toBeVisible();
		await sitsOnStack(page, ask);
		await ask.getByRole('button', { name: 'CANCEL' }).click({ timeout: 5_000 });
		await expect(ask).toHaveCount(0);
		await expect(band(page)).toHaveCount(1);
		await lowerBand(page);
	});

	test('a catalog keeps the band’s room under its grid, so its last tile clears the bar', async ({
		page
	}) => {
		await catalogSelecting(page);
		await endClearsBar(
			page,
			page.locator('.screen.selecting'),
			page.locator('.grid .tile').last(),
			pressBar(page)
		);
		await lowerBand(page);
	});

	test('/browse’s bar sits on the band, with its room under the sources', async ({ page }) => {
		await catalogSelecting(page);
		// BROWSE by the browser's back (the selecting bar has no ←): a client-side
		// way, so the selection and the band ride along.
		for (let i = 0; i < 10 && page.url() !== url('/browse'); i++) await page.goBack();
		await expect(page).toHaveURL(url('/browse'));
		const bar = pressBar(page);
		await expect(bar).toBeVisible();
		await expect(band(page)).toHaveCount(1);
		await sitsOnStack(page, bar);
		const last = bar.locator('button:visible, a:visible').last();
		await clearOfStack(page, last);
		await hitsItself(last);
		await endClearsBar(
			page,
			page.locator('.screen.selecting'),
			page.getByRole('link', { name: new RegExp(PAPER.name) }).last(),
			bar
		);
		await lowerBand(page);
	});

	test('EXTENSIONS’ bar sits on the band, its last cell is pressed, and its rows clear it', async ({
		page
	}) => {
		await raiseBand(page);
		await toBrowse(page);
		await page.locator('a.cell.ext').click();
		await expect(page).toHaveURL(/\/browse\/extensions/);
		await page.locator('.cell.sel').click();
		const bar = page.locator('.bulk');
		await expect(bar).toBeVisible();
		await expect(page.locator('.cell.count')).toHaveText('0 SELECTED');
		const rows = page.locator('.rows .row');
		await rows.first().click();
		await expect(page.locator('.cell.count')).toHaveText('1 SELECTED');
		await expect(band(page)).toHaveCount(1);
		await sitsOnStack(page, bar);
		// Its cells switch, update or remove: none is pressed for real. The last
		// is read by its hit test (it may be dimmed), the last live one with trial.
		const last = bar.locator('.swc:visible').last();
		await clearOfStack(page, last);
		await hitsItself(last);
		await bar
			.locator('button.swc:not([disabled]):visible')
			.last()
			.click({ trial: true, timeout: 5_000 });
		await endClearsBar(page, page.locator('.screen.selecting'), rows.last(), bar);
		await lowerBand(page);
	});
}

cases();
test.describe('on a phone', () => {
	test.use({ viewport: { width: 412, height: 915 } });
	cases();
});

/**
 * Chapters for the world's series IN LIBRARY, listed at its source and not
 * downloaded: its source has an extension, so the series screen's SELECT
 * offers DOWNLOAD, and under 600px its five cells take two rows. Written
 * into this world's own database, once, before the screen reads it.
 */
function chaptersAtSource() {
	const db = new Database(world.db);
	try {
		const id = db
			.prepare(`SELECT id FROM series WHERE origin_key = ?`)
			.pluck()
			.get(`mihon:${PAPER.id}:/a/1`) as number;
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, available, source_url)
			 SELECT ?, ?, ?, ?, 0, 0, ? WHERE NOT EXISTS
			   (SELECT 1 FROM entries WHERE series_id = ? AND source_url = ?)`
		);
		for (let i = 1; i <= 30; i++) {
			const at = `/a/1/c${i}`;
			put.run(id, i, `Ch. ${i}`, `Chapter ${i}`, at, id, at);
		}
	} finally {
		db.close();
	}
}

test.describe('the series screen’s SELECT on a phone', () => {
	test.use({ viewport: { width: 412, height: 915 } });

	test('a bar of two rows, DOWNLOAD among its cells, keeps its height under the list, band or not', async ({
		page
	}) => {
		chaptersAtSource();
		await raiseBand(page);
		// The series by a click on its tile, so the band comes along.
		await page.locator('.grid .tile', { hasText: TITLES['/a/1'] }).first().click();
		await page.waitForURL(/\/series\/\d+/);
		await page.waitForLoadState('networkidle');
		await expect(band(page)).toHaveCount(1);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		const rows = page.locator('.entry .entry-btn');
		await rows.first().click();
		const bar = page.locator('form.bulk');
		await expect(bar.getByRole('button', { name: /^DOWNLOAD/ })).toBeVisible();
		await expect(bar).toHaveClass(/\bwrap\b/);
		expect(await bar.evaluate((n) => n.getBoundingClientRect().height)).toBeGreaterThan(76);
		await sitsOnStack(page, bar);
		const screen = page.locator('.series.selecting');
		// With the band: the bar's two rows and the stack under the list.
		await endClearsBar(page, screen, rows.last(), bar);
		await rows.last().click({ timeout: 5_000 });
		await expect(rows.last()).toHaveAttribute('aria-pressed', 'true');
		// Without it, still the bar's own height: the room is older than the band.
		await lowerBand(page);
		await endClearsBar(page, screen, rows.last(), bar);
		await rows.last().click({ timeout: 5_000 });
		await expect(rows.last()).toHaveAttribute('aria-pressed', 'false');
	});
});

/**
 * A plain link to `path`, clicked (import-flow's `follow`): SvelteKit takes it
 * as a client navigation, so the band, which lives in memory, comes along.
 */
const follow = (page: Page, path: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, path);

/** The world's twin, whose source is the second: MOVE offers the first. */
function twinId() {
	const db = new Database(world.db, { readonly: true });
	try {
		return db
			.prepare(`SELECT id FROM series WHERE origin_key = ?`)
			.pluck()
			.get(`mihon:${SECOND.id}:/b/twin`) as number;
	} finally {
		db.close();
	}
}

/**
 * MOVE's comparison with the band carried in: the twin's screen by a plain
 * link, its MOVE →, a search the stand-in engine answers ("solo"), and a
 * candidate picked.
 */
async function moveComparing(page: Page) {
	await raiseBand(page);
	await follow(page, `/series/${twinId()}`);
	await page.waitForURL(/\/series\/\d+$/);
	await page.waitForLoadState('networkidle');
	// On a phone the SOURCE row is folded behind DETAILS.
	const details = page.locator('[data-row="details"]');
	if ((await details.isVisible()) && (await details.getAttribute('aria-expanded')) === 'false')
		await details.click();
	await page
		.getByRole('region', { name: 'About this series' })
		.getByRole('link', { name: 'MOVE →' })
		.click();
	await page.waitForURL(/\/move/);
	const q = page.locator('form.qform input[name="q"]');
	await q.fill('solo');
	await q.press('Enter');
	await page.waitForURL(/q=solo/);
	await page.locator('a.cand', { hasText: TITLES['/a/s1'] }).first().click();
	await page.waitForURL(/to=/);
	const confirm = page.locator('form.confirm');
	await expect(confirm).toBeVisible();
	await page.waitForLoadState('networkidle');
	await expect(band(page)).toHaveCount(1);
	return confirm;
}

/**
 * The comparison pushes nothing sideways: the page is as wide as the window,
 * with the bar's MOVE TO as the world draws it, and with a source name too
 * long for the window (written into the cell, which is `white-space:
 * nowrap`, as a long name would be), which `.cmp`'s clip keeps in. Read
 * against the root's own width and the window set, not `innerWidth`: a
 * mobile browser (this project's emulation too) widens its layout viewport
 * to what overflows, so `innerWidth` grows with the overflow it should show.
 */
async function noSideways(page: Page, go: Locator) {
	const width = page.viewportSize()!.width;
	const wide = () =>
		page.evaluate((width) => {
			const root = document.documentElement;
			return Math.max(root.scrollWidth, root.clientWidth) - width;
		}, width);
	expect(await wide(), 'nothing sideways').toBe(0);
	const was = await go.evaluate((n) => {
		const t = n.textContent!;
		n.textContent = 'MOVE TO A SOURCE WHOSE NAME IS LONGER THAN ANY PHONE →';
		return t;
	});
	try {
		expect(await wide(), 'nothing sideways with a long source name').toBe(0);
	} finally {
		await go.evaluate((n, t) => (n.textContent = t), was);
	}
}

function moveCases() {
	test('MOVE’s comparison ends clear of the band, its MOVE is pressed, and CANCEL', async ({
		page
	}) => {
		const confirm = await moveComparing(page);
		// One pane: at the page's end the confirm ends the comparison, and the
		// page keeps the stack's room under it (its own margin), so the stack
		// covers none of the comparison.
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await clearOfStack(page, confirm);
		const body = (await page.locator('.cmp-body').boundingBox())!;
		const c = (await confirm.boundingBox())!;
		expect(body.y + body.height, 'the comparison ends above the confirm').toBeLessThanOrEqual(
			c.y + 1
		);
		const go = confirm.getByRole('button', { name: /^MOVE TO / });
		await expect(confirm.locator('button:visible, a:visible').last()).toHaveText(/^MOVE TO /);
		await clearOfStack(page, go);
		// MOVE moves the series: trial. CANCEL writes nothing, and is pressed.
		await go.click({ trial: true, timeout: 5_000 });
		await confirm.getByRole('link', { name: /CANCEL/ }).click({ timeout: 5_000 });
		await expect(page).not.toHaveURL(/to=/);
		await expect(band(page)).toHaveCount(1);
		await lowerBand(page);
	});
}

test.describe('MOVE', () => {
	moveCases();

	test.describe('on a phone', () => {
		test.use({ viewport: { width: 412, height: 915 } });
		moveCases();

		test('a comparison longer than the window: MOVE’s bar is pinned on the band as it scrolls, and on the window’s foot when it goes', async ({
			page
		}) => {
			const confirm = await moveComparing(page);
			const go = confirm.getByRole('button', { name: /^MOVE TO / });
			// The world's comparison is about a window tall; SHOW ALL opens the
			// map's fold in place (every row of the plan, nothing written), and
			// then it runs well past the window.
			await page.locator('details.more > summary').click();
			await expect(page.locator('details.more')).toHaveAttribute('open', '');
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight))
				.toBeGreaterThan(300);
			await noSideways(page, go);
			// At the page's top and mid-scroll the bar is on the stack, and its
			// MOVE TO clear of it (MOVE moves the series: trial).
			for (const at of [0, 0.5]) {
				await page.evaluate(
					(at) => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * at),
					at
				);
				if (at) expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);
				await sitsOnStack(page, confirm);
				await clearOfStack(page, go);
				await go.click({ trial: true, timeout: 5_000 });
			}
			// At its end the comparison ends above the bar, which the stack covers none of.
			await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
			await clearOfStack(page, confirm);
			const body = (await page.locator('.cmp-body').boundingBox())!;
			const c = (await confirm.boundingBox())!;
			expect(body.y + body.height, 'the comparison ends above the bar').toBeLessThanOrEqual(
				c.y + 1
			);
			// The band goes: mid-scroll the bar is on the window's foot.
			await lowerBand(page);
			await page.evaluate(() =>
				window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2)
			);
			expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);
			await expect
				.poll(() =>
					confirm.evaluate((n) => Math.round(innerHeight - n.getBoundingClientRect().bottom))
				)
				.toBe(0);
			// The narrowest phone: still nothing sideways.
			await page.setViewportSize({ width: 360, height: 915 });
			await noSideways(page, go);
		});
	});

	test.describe('on a desktop', () => {
		test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

		test('MOVE’s two panes end on the band, once, and on the window’s foot when it goes', async ({
			page
		}) => {
			const confirm = await moveComparing(page);
			// The frame is the window's height less the stack: both panes and
			// the confirm end on the stack's top, and the page does not scroll.
			const frame = page.locator('.frame');
			await sitsOnStack(page, frame);
			await sitsOnStack(page, page.locator('.cands'));
			await sitsOnStack(page, confirm);
			expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(
				0
			);
			const go = confirm.getByRole('button', { name: /^MOVE TO / });
			await clearOfStack(page, go);
			await go.click({ trial: true, timeout: 5_000 });
			// The band goes: the frame is the window's again, to its foot.
			await lowerBand(page);
			await expect
				.poll(() =>
					frame.evaluate((n) => Math.round(innerHeight - n.getBoundingClientRect().bottom))
				)
				.toBe(0);
		});
	});
});

/**
 * The world's FILTER panel is one group of two rows, so in any real window
 * it ends well above the window's foot and its foot never pins: a real
 * source's panel runs past the window. A window 340px tall puts this panel's
 * foot where a band's top is, which a longer panel does at any height.
 */
test.describe('a catalog’s FILTER panel, in a window it runs past', () => {
	test.use({ viewport: { width: 800, height: 340 } });

	test('its foot sits on the band, and APPLY is pressed', async ({ page }) => {
		await raiseBand(page);
		await follow(page, `/browse/${PAPER.id}`);
		await expect(page).toHaveURL(new RegExp(`/browse/${PAPER.id}`));
		await page
			.getByRole('link', { name: /FILTER/ })
			.first()
			.click();
		const foot = page.locator('form .foot');
		await expect(foot).toBeVisible();
		await page.waitForLoadState('networkidle');
		await expect(band(page)).toHaveCount(1);
		await sitsOnStack(page, foot);
		const apply = foot.getByRole('button', { name: /^APPLY/ });
		await expect(foot.locator('button:visible, a:visible').last()).toHaveText(/^APPLY/);
		await clearOfStack(page, apply);
		// APPLY is a GET: pressed for real, and the band rides along.
		await apply.click({ timeout: 5_000 });
		await expect(page).toHaveURL(/tab=filtered|mode=filtered|filtered/);
		await expect(band(page)).toHaveCount(1);
		await lowerBand(page);
	});
});
