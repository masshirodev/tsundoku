/**
 * A server of your own (doc/OPDS.md; handoff `web-edition-opds`), in the
 * self-hosted build: ADD A SERVER from its address, the sign-in only once the
 * server asks, FOUND and ADD THE SERVER, its page in BROWSE, a series and ADD,
 * READ page by page in the reader, a book a server sends only whole
 * downloaded first, SETTINGS' row and REMOVE, and the library's series page:
 * READ FROM the server, KEEP OFFLINE, and a whole file's row downloading it.
 * Against the fake servers (tests/helpers/opds-server.ts), never a real one,
 * with invented titles.
 *
 * The self-hosted app reaches the server itself, so its step 01 (the
 * fetcher's ALLOW) is not drawn. The web edition's ALLOW has no end-to-end
 * spec yet (doc/OPDS.md, "What is not done").
 */
import type { Locator, Page, Route } from '@playwright/test';
import { expect, hydrated, test } from './fixtures';
import { resetEngine } from './browse-world';
import {
	KAVITA_KEY,
	OPDS_PASSWORD,
	OPDS_USER,
	startOpdsServer,
	type OpdsServer
} from './helpers/opds-server';

let komga: OpdsServer;
let kavita: OpdsServer;
let calibre: OpdsServer;

test.beforeAll(async () => {
	[komga, kavita, calibre] = await Promise.all([
		startOpdsServer({ flavour: 'komga' }),
		startOpdsServer({ flavour: 'kavita' }),
		startOpdsServer({ flavour: 'calibre' })
	]);
});
test.afterAll(async () => {
	await Promise.all([komga.close(), kavita.close(), calibre.close()]);
	// SETTINGS, where each case's servers are removed, asks the engine what it
	// can do; the next file reads the engine's calls as its own.
	await resetEngine();
});

const hostOf = (s: OpdsServer) => new URL(s.url).host;

/**
 * Every server this file added goes again, so a rerun starts from none. The
 * setup's own (Frame Shelf, tests/browse-setup.ts) stays for the frame specs.
 */
async function removeEvery(page: Page) {
	await page.goto('/settings#servers');
	const remove = page.getByRole('button', { name: /^Remove (?!Frame Shelf)/ });
	for (let i = 0; i < 10 && (await remove.count()) > 0; i++) {
		await remove.first().click();
		const sheet = page.getByRole('dialog');
		await sheet.getByRole('radio', { name: /TAKE THEM OUT TOO/ }).check();
		await sheet.getByRole('button', { name: /^REMOVE / }).click();
		await expect(sheet).toHaveCount(0);
	}
}

test.afterEach(async ({ page }) => {
	await removeEvery(page);
});

/**
 * A book the library's series page cannot read yet: its row says NOT READ YET
 * in ink, as the server's own page does, and its button is off. Whether it
 * offers a ↓ is not asked here: a server's series downloads nothing on that
 * page, so no row of it draws one and the check could not fail.
 */
async function saysNotReadYet(row: Locator) {
	await expect(row.locator('.status')).toHaveText(/NOT READ YET/);
	await expect(row).not.toContainText('ONLINE');
	await expect(row.locator('.entry-btn')).toHaveAttribute('aria-disabled', 'true');
	// In ink, not the accent and not dimmed: the colour a probe in --text-1 takes.
	const [ink, drawn] = await row.locator('.status').evaluate((n) => {
		const probe = document.createElement('span');
		probe.style.color = 'var(--text-1)';
		n.append(probe);
		const out = [getComputedStyle(probe).color, getComputedStyle(n).color];
		probe.remove();
		return out;
	});
	expect(drawn).toBe(ink);
}

/**
 * Takes a series' books out of the queue, as CANCEL N on `/downloads` does. A
 * held fake's books never land: closed, it refuses them, and after the
 * queue's tries they stay FAILED, listed under KEPT OFFLINE for every later
 * case of the world (browse-flow.e2e.ts reads that screen's words).
 */
async function cancelKeep(page: Page, seriesId: string | undefined) {
	if (!seriesId) return;
	const at = new URL(page.url()).origin;
	if (!at.startsWith('http')) return;
	await page.request.post('/downloads?/keepCancel', {
		form: { series: seriesId },
		headers: { origin: at }
	});
}

/**
 * Searches a server's page for a term. ADD THE SERVER lands there by a whole
 * page load (its form posts and is redirected), which the fixture's waits do
 * not cover. A term typed before hydration is kept now (the case "a term typed
 * in a server's search before the page runs…" holds it), but Enter before
 * hydration is the form's own GET, a whole load the case's next steps would
 * race; so the page is let run first.
 */
async function searchServer(page: Page, term: string) {
	await expect(page).toHaveURL(/\/browse\/server\/\d+/);
	await hydrated(page);
	await page.getByRole('searchbox').fill(term);
	await page.getByRole('searchbox').press('Enter');
	await expect(page).toHaveURL(new RegExp(`[?&]q=${term}(&|$)`));
}

/**
 * A press that must open nothing: over a whole window, nothing is asked of
 * /read/ and the page stays where it was. A wait for the network to go quiet
 * passes before a navigation started late (a timer, a promise) has begun, so
 * the window is watched instead. `expect.poll` stops at its first pass, so it
 * is asked for an answer that only comes once the window is over, and a move
 * inside it is an answer that never changes back.
 */
async function staysPut(page: Page, asked: string[], here: string, ms = 1000) {
	const until = Date.now() + ms;
	await expect
		.poll(
			() => {
				if (asked.length) return `asked ${asked.join(' ')}`;
				if (page.url() !== here) return `moved to ${page.url()}`;
				return Date.now() >= until ? 'stayed' : 'watching';
			},
			{ timeout: ms + 5_000, intervals: [100] }
		)
		.toBe('stayed');
}

/**
 * Opens a row that does read and checks the watch saw it: so the silence
 * `staysPut` heard on a refused press meant something, and anything asked of
 * /read/ since was this row's own, never a refused one's arriving late.
 */
async function opensOnly(page: Page, asked: string[], row: Locator) {
	const id = Number((await row.getAttribute('id'))!.replace('entry-', ''));
	await row.locator('.entry-btn').click();
	await expect(page).toHaveURL(new RegExp(`/read/${id}(/download)?$`));
	expect(asked.length).toBeGreaterThan(0);
	expect(asked.filter((u) => !new RegExp(`^/read/${id}(/|$)`).test(new URL(u).pathname))).toEqual(
		[]
	);
	return id;
}

async function addKomga(page: Page) {
	await page.goto('/browse/server/add');
	await page.getByLabel('ADDRESS').fill(hostOf(komga));
	// A host on this computer is on the reader's own network, by the fetcher's rules.
	await expect(page.locator('[data-where="own"]')).toBeVisible();
	await page.getByRole('button', { name: 'CHECK →' }).click();
	// It answered 401: the sign-in, never before.
	await expect(page.getByText('Komga asks for a sign-in.')).toBeVisible();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	const found = page.getByRole('region', { name: 'FOUND' });
	await expect(found).toBeVisible();
	await expect(found).toContainText('REACHED BY THIS COMPUTER');
	await expect(found).toContainText(`SIGNED IN AS ${OPDS_USER}`);
	await expect(found).toContainText('2 LIBRARIES · 3 SERIES · SEARCH');
	// The password is never shown again.
	await expect(page.locator('body')).not.toContainText(OPDS_PASSWORD);
	await found.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	await expect(page).toHaveURL(/\/browse\/server\/\d+\?added=1/);
}

test.describe('a server’s search before its page runs', () => {
	// The service worker answers the app script past `page.route`, and this
	// case holds the page's start by that script: once the worker from an
	// earlier page has taken over, the hold would never see the request.
	test.use({ serviceWorkers: 'block' });

	test('a term typed in a server’s search before the page runs is the one Enter searches for', async ({
		page,
		context
	}) => {
		await addKomga(page);
		const at = new URL(page.url());
		at.searchParams.delete('added');
		// A page of its own, without the fixture's wait for hydration, whose app
		// script is held: what a slow device shows while it is still arriving.
		const slow = await context.newPage();
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		await slow.route('**/_app/immutable/entry/app.*.js', async (route) => {
			asked = true;
			await held;
			await route.continue();
		});
		try {
			await slow.goto(at.href, { waitUntil: 'domcontentloaded' });
			await expect.poll(() => asked, { message: 'the app script was asked for' }).toBe(true);
			const box = slow.getByRole('searchbox');
			await box.pressSequentially('orchard');
			expect(
				await slow.evaluate(() => !!document.querySelector('#svelte-announcer')),
				'typed before the page ran'
			).toBe(false);
			release();
			await hydrated(slow);
			await expect(box, 'the term outlives hydration').toHaveValue('orchard');
			await box.press('Enter');
			await expect(slow).toHaveURL(/[?&]q=orchard(&|$)/);
			await expect(slow.locator('a.row', { hasText: 'Quiet Orchard' })).toBeVisible();
			// The same mount follows the address after that: back to the page with
			// no search, and the box is empty again.
			await slow.goBack();
			await expect(slow).not.toHaveURL(/[?&]q=/);
			await expect(box, 'the box follows the search it is on').toHaveValue('');
		} finally {
			release();
			await slow.close();
		}
	});
});

test('ADD A SERVER: the sign-in only once it asks, FOUND, then its page in BROWSE', async ({
	page
}) => {
	await page.goto('/browse/server/add');
	// The self-hosted app has no fetcher's step: two steps, reach and read.
	await expect(page.locator('.step')).toHaveCount(2);
	// A refused sign-in keeps nothing and says so.
	await page.getByLabel('ADDRESS').fill(hostOf(komga));
	await page.getByRole('button', { name: 'CHECK →' }).click();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill('wrong');
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	await expect(page.getByRole('alert')).toContainText('REFUSED THIS NAME AND PASSWORD');

	await addKomga(page);
	await expect(
		page.getByRole('tab', { name: 'HOME' }).or(page.getByRole('link', { name: 'HOME' }))
	).toBeVisible();
	// HOME: the root's groups as the cover grid, its links as rows.
	await expect(page.getByText('01 — KEEP READING')).toBeVisible();
	await expect(page.getByRole('link', { name: /Lantern Harbor Vol\. 01/ }).first()).toBeVisible();
	// BROWSE lists it under 01 — YOUR SERVERS.
	await page.goto('/browse');
	await expect(page.getByText('01 — YOUR SERVERS')).toBeVisible();
	await expect(page.getByRole('link', { name: /Komga/ }).first()).toBeVisible();
});

test('Kavita, its key in the address: no sign-in asked, the key shown by its last four', async ({
	page
}) => {
	await page.goto('/browse/server/add');
	await page.getByLabel('ADDRESS').fill(kavita.url);
	await page.getByRole('button', { name: 'CHECK →' }).click();
	const found = page.getByRole('region', { name: 'FOUND' });
	await expect(found).toContainText('SIGNED IN BY THE KEY IN THE ADDRESS');
	await expect(found).toContainText(KAVITA_KEY.slice(-4));
	await expect(found).not.toContainText(KAVITA_KEY);
	await found.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	await expect(page).toHaveURL(/\/browse\/server\/\d+/);
	// Nothing the browser shows carries the key: not the page, not a link.
	expect(page.url()).not.toContain(KAVITA_KEY);
	const hrefs = await page
		.locator('a')
		.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
	expect(hrefs.filter((h) => h.includes(KAVITA_KEY))).toEqual([]);
});

test('a series from a server: ADD keeps it, READ opens the reader page by page', async ({
	page
}) => {
	await addKomga(page);
	await page
		.getByRole('link', { name: /Lantern Harbor Vol\. 01/ })
		.first()
		.click();
	await expect(page.getByRole('heading', { name: 'Lantern Harbor' })).toBeVisible();
	await expect(page.getByText('PAGES FROM THE SERVER').first()).toBeVisible();
	// A CBR streamed by page reads here too.
	await expect(page.getByText(/A CBR READS HERE/)).toBeVisible();
	await page.getByRole('button', { name: '+ ADD TO LIBRARY' }).click();
	await expect(page.getByText('ADDED TO THE LIBRARY · FROM Komga')).toBeVisible();
	await expect(page.getByRole('link', { name: 'IN LIBRARY →' })).toBeVisible();
	await page.getByRole('button', { name: '▶ READ' }).first().click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.locator('img').first()).toBeVisible();
	// The reader asked the server for pages, with its sign-in.
	const pages = komga.requests.filter((r) => /\/books\/b11\/pages\//.test(r.url));
	expect(pages.length).toBeGreaterThan(0);
	expect(pages.every((r) => r.headers.authorization)).toBe(true);
});

test('a server that sends whole files: the book downloads first, then opens', async ({ page }) => {
	await page.goto('/browse/server/add');
	await page.getByLabel('ADDRESS').fill(`${hostOf(calibre)}/opds`);
	await page.getByRole('button', { name: 'CHECK →' }).click();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	// Its search is a template (Calibre-Web's): a series' row opens its page.
	await searchServer(page, 'orchard');
	await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
	await expect(page.getByText('THIS SERVER SENDS FILES, NOT PAGES')).toBeVisible();
	// A CBR sent whole is downloaded first, then read, as a CBZ is: it has its READ.
	const cbr = page.locator('.book', { hasText: 'Quiet Orchard Vol. 2' });
	await expect(cbr).toContainText('DOWNLOADED FIRST, THEN READ');
	await expect(cbr).not.toContainText('NOT READ YET');
	await expect(cbr.getByRole('button')).toHaveCount(1);
	// An EPUB, which the text reader does not take from a server yet, is listed,
	// NOT READ YET, with no READ.
	const epub = page.locator('.book', { hasText: 'Quiet Orchard Vol. 4' });
	await expect(epub).toContainText('NOT READ YET');
	await expect(epub.getByRole('button')).toHaveCount(0);
	// A book in two formats reads the one tsundoku can.
	await expect(page.locator('.book', { hasText: 'Quiet Orchard Vol. 3' })).toContainText(
		'THE CBZ IS READ'
	);
	await page.locator('.book', { hasText: 'Quiet Orchard Vol. 1' }).getByRole('button').click();
	await expect(page).toHaveURL(/\/read\/\d+$/, { timeout: 15_000 });
	await expect(page.locator('img').first()).toBeVisible();
});

test('a server away from home: its page waits with TRY AGAIN, and nothing is marked gone', async ({
	page
}) => {
	await addKomga(page);
	const here = page.url().replace(/\?.*$/, '');
	komga.setDown(true);
	try {
		await page.goto(`${here}?again=1`);
		await expect(page.getByRole('alert')).toContainText('Komga ISN’T ANSWERING');
		await expect(page.getByRole('link', { name: 'TRY AGAIN' })).toBeVisible();
	} finally {
		komga.setDown(false);
	}
	await page.getByRole('link', { name: 'TRY AGAIN' }).click();
	await expect(page.getByText('01 — KEEP READING')).toBeVisible();
});

test('SETTINGS › 05 — LIBRARY: the server’s row, and REMOVE keeps its series by default', async ({
	page
}) => {
	await addKomga(page);
	await page.goto('/settings#servers');
	const row = page.locator('[data-server]', { hasText: 'Komga' });
	await expect(row).toContainText(`SIGNED IN AS ${OPDS_USER}`);
	await expect(row).toContainText('/opds/v2/catalog');
	await expect(row).not.toContainText(OPDS_PASSWORD);
	await row.getByRole('button', { name: /^Remove / }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toContainText('Remove Komga from tsundoku?');
	await expect(sheet.getByRole('radio', { name: /KEEP ITS/ })).toBeChecked();
	await sheet.getByRole('button', { name: 'KEEP THE SERVER' }).click();
	await expect(row).toBeVisible();
});

test('in the library: READ FROM the server, its rows read online, and KEEP OFFLINE keeps every book', async ({
	page
}) => {
	await addKomga(page);
	await page
		.getByRole('link', { name: /Lantern Harbor Vol\. 01/ })
		.first()
		.click();
	// An earlier case took this series out with its server; adding the server
	// again brings it back (doc/OPDS.md, "REMOVE"), so it may be in already.
	const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
	const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
	await expect(add.or(inLibrary)).toBeVisible();
	if (await add.isVisible()) await add.click();
	await inLibrary.click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	const strip = page.locator('[data-opds-strip]');
	await expect(strip).toContainText('READ FROM KOMGA');
	await expect(strip).toContainText('0 OF 3 KEPT OFFLINE');
	// Nothing is downloaded: every row reads from the server.
	await expect(page.locator('.entry', { hasText: 'ONLINE' })).toHaveCount(3);
	await strip.getByRole('button', { name: 'KEEP OFFLINE' }).click();
	await expect(strip).toContainText('ALL KEPT OFFLINE', { timeout: 20_000 });
	await expect(page.locator('.entry', { hasText: 'ONLINE' })).toHaveCount(0);
});

test.describe('a poll while KEEP OFFLINE runs', () => {
	// The screen behind is held with `page.route`, which never sees what the
	// service worker asks for.
	test.use({ serviceWorkers: 'block' });

	test('in the library: KEEP OFFLINE’s poll never takes over ← or the system’s back on their way to a slow screen', async ({
		page
	}) => {
		// A Calibre-Web of the case's own that holds every ranged request (a
		// book's download, piece by piece) until `release`, so KEEP OFFLINE stays
		// running as long as the case needs. The file's own Calibre-Web is never
		// held: the other cases download from it. Its own address also makes ADD
		// A SERVER add a server no other case has.
		const held = await startOpdsServer({ flavour: 'calibre', hold: true });
		let keptId: string | undefined;
		try {
			await page.goto('/browse/server/add');
			await page.getByLabel('ADDRESS').fill(`${hostOf(held)}/opds`);
			await page.getByRole('button', { name: 'CHECK →' }).click();
			await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
			await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
			await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
			await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
			await searchServer(page, 'orchard');
			await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
			const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
			const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
			await expect(add.or(inLibrary)).toBeVisible();
			if (await add.isVisible()) await add.click();
			await inLibrary.click();
			await expect(page).toHaveURL(/\/series\/\d+$/);
			const seriesUrl = page.url();
			const seriesPath = new URL(seriesUrl).pathname;
			keptId = seriesPath.split('/').pop();
			await hydrated(page);
			const strip = page.locator('[data-opds-strip]');
			await strip.getByRole('button', { name: 'KEEP OFFLINE' }).click();
			// The first book's download is held: KEEP OFFLINE runs, and its strip asks again.
			await expect(strip).toContainText('KEEPING BOOK 1 OF', { timeout: 15_000 });
			await expect.poll(() => held.held(), { timeout: 15_000 }).toBeGreaterThan(0);
			const polled: number[] = [];
			page.on('request', (r) => {
				if (new URL(r.url()).pathname === `${seriesPath}/__data.json`) polled.push(Date.now());
			});
			await expect.poll(() => polled.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

			// Every other screen's data takes three seconds: three of the poll's
			// intervals, so a poll that took over a navigation would have its turn.
			const slow = async (route: Route) => {
				if (new URL(route.request().url()).pathname === `${seriesPath}/__data.json`)
					return route.continue();
				await new Promise((r) => setTimeout(r, 3000));
				await route.continue().catch(() => {});
			};
			await page.route(/\/__data\.json/, slow);

			// The screen's ←, whatever its way (a back step or a push).
			await page.locator('header.bar a.cell.back').click();
			await expect(page).not.toHaveURL(seriesUrl, { timeout: 10_000 });
			await expect(strip).toHaveCount(0, { timeout: 10_000 });
			// It stays where it landed: no late refresh draws the series again.
			const landed = page.url();
			await page.waitForTimeout(1500);
			expect(page.url()).toBe(landed);
			await expect(strip).toHaveCount(0);

			// The system's back (Esc, a phone's back) is a popstate, which moves the
			// address before the screen behind loads. From the series again, its
			// KEEP OFFLINE still running.
			await page.unroute(/\/__data\.json/, slow);
			await page.goto(seriesUrl);
			await hydrated(page);
			await expect(strip).toContainText('KEEPING BOOK 1 OF');
			const ticks = polled.length;
			await expect.poll(() => polled.length, { timeout: 10_000 }).toBeGreaterThan(ticks + 1);
			await page.route(/\/__data\.json/, slow);
			await page.goBack();
			await expect(page).toHaveURL(landed, { timeout: 10_000 });
			await expect(strip).toHaveCount(0, { timeout: 10_000 });
			await page.waitForTimeout(1500);
			expect(page.url()).toBe(landed);
			await expect(strip).toHaveCount(0);
		} finally {
			await page.unrouteAll({ behavior: 'ignoreErrors' });
			await cancelKeep(page, keptId);
			held.release();
			await held.close();
		}
	});
});

test.describe('the downloads screen lists a server’s books kept offline', () => {
	test('KEEP OFFLINE’s books on /downloads: KEEPING BOOK 1 OF 3, the first downloading and the next two QUEUED, and CANCEL 3 empties it', async ({
		page
	}) => {
		// A Calibre-Web of the case's own, holding each book's download until
		// `release`, so the first book stays DOWNLOADING while the screen is read.
		// Its Quiet Orchard keeps three books, the CBR Vol. 2 among them: Vol. 4
		// (an EPUB) alone reads nowhere.
		const held = await startOpdsServer({ flavour: 'calibre', hold: true });
		let keptId: string | undefined;
		try {
			await page.goto('/browse/server/add');
			await page.getByLabel('ADDRESS').fill(`${hostOf(held)}/opds`);
			await page.getByRole('button', { name: 'CHECK →' }).click();
			await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
			await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
			await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
			await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
			await searchServer(page, 'orchard');
			await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
			const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
			const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
			await expect(add.or(inLibrary)).toBeVisible();
			if (await add.isVisible()) await add.click();
			await inLibrary.click();
			await expect(page).toHaveURL(/\/series\/\d+$/);
			const seriesId = new URL(page.url()).pathname.split('/').pop()!;
			keptId = seriesId;
			await hydrated(page);
			const strip = page.locator('[data-opds-strip]');
			await strip.getByRole('button', { name: 'KEEP OFFLINE' }).click();
			await expect(strip).toContainText('KEEPING BOOK 1 OF 3', { timeout: 15_000 });
			await expect.poll(() => held.held(), { timeout: 15_000 }).toBeGreaterThan(0);

			await page.goto('/downloads');
			// This series' group alone, by its cover's link (a series in the library
			// opens from it): another case's server may hold a Quiet Orchard too.
			const kept = page.locator('.groups.kept > .group').filter({
				has: page.locator(`a.g-cov[href="/series/${seriesId}"]`)
			});
			await expect(page.getByText(/^\d\d — KEPT OFFLINE$/)).toBeVisible();
			await expect(kept).toHaveCount(1);
			await expect(kept.locator('.g-t')).toHaveText('Quiet Orchard');
			await expect(kept.locator('.g-m')).toContainText('DOWNLOADING');
			await expect(kept.locator('.g-m')).toContainText('KEEPING BOOK 1 OF 3');

			await kept.getByRole('link', { name: 'MORE ↓' }).click();
			await expect(page).toHaveURL(new RegExp(`[?&]open=${seriesId}(&|$)`));
			const rows = kept.locator('.g-ch');
			await expect(rows).toHaveCount(3);
			await expect(rows.locator('.c-t')).toHaveText([
				'Quiet Orchard Vol. 1',
				'Quiet Orchard Vol. 2',
				'Quiet Orchard Vol. 3'
			]);
			await expect(rows.nth(0).locator('.c-s')).toHaveText(/^\d+(\.\d)? OF [\d.]+ (B|KB|MB)$/);
			await expect(rows.nth(1).locator('.c-s')).toHaveText('QUEUED');
			await expect(rows.nth(2).locator('.c-s')).toHaveText('QUEUED');
			// One action: no ↑ TO THE TOP, RETRY or ✕ on a book.
			await expect(kept.locator('.g-acts button')).toHaveText(['CANCEL 3']);

			await kept.getByRole('button', { name: 'CANCEL 3' }).click();
			await expect(kept).toHaveCount(0);
			// The series page says nothing is being kept any more.
			await page.goto(`/series/${seriesId}`);
			await expect(strip).not.toContainText('KEEPING BOOK');
		} finally {
			// Only if a step above failed before CANCEL 3: it already left none.
			await cancelKeep(page, keptId);
			held.release();
			await held.close();
		}
	});
});

test('in the library: START reads an unkept book from the server, as its row does, and offline it opens nothing', async ({
	page,
	context
}) => {
	await addKomga(page);
	await page
		.getByRole('link', { name: /Lantern Harbor Vol\. 01/ })
		.first()
		.click();
	// The cases above took this series out with their server; adding it again
	// may have brought it back, so it may be in already.
	const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
	const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
	await expect(add.or(inLibrary)).toBeVisible();
	if (await add.isVisible()) await add.click();
	await inLibrary.click();
	await expect(page).toHaveURL(/\/series\/\d+$/);
	await hydrated(page);
	await expect(page.locator('[data-opds-strip]')).toContainText('0 OF 3 KEPT OFFLINE');
	// The cell lands on a book nothing has kept, and reads it as its row does.
	const cta = page.locator('a.cta');
	await expect(cta).toHaveAttribute('href', /\/read\/\d+$/);
	const id = Number((await cta.getAttribute('href'))!.match(/\/read\/(\d+)$/)![1]);
	await expect(page.locator(`#entry-${id}`)).toContainText('ONLINE');
	await expect(cta).not.toContainText('NOT DOWNLOADED');
	await expect(cta).not.toContainText('NO FILE');
	await expect(cta).not.toHaveAttribute('aria-disabled', 'true');
	// The top bar's ▶, once the cell has scrolled away, goes to the same book.
	const tall = page.viewportSize()!;
	await page.setViewportSize({ width: 800, height: 420 });
	await page.locator('.entry').last().scrollIntoViewIfNeeded();
	await page.mouse.wheel(0, 3000);
	const bar = page.locator('header.bar');
	await expect(bar).toHaveClass(/compact/);
	const go = bar.locator('a.cell.go');
	await expect(go).toBeVisible();
	await expect(go).toHaveAttribute('href', `/read/${id}`);
	await expect(go).not.toHaveText(/NO FILE/);
	// Offline nothing reads from the server, so both cells are dimmed and open nothing.
	await context.setOffline(true);
	try {
		await expect(go).toHaveText(/^▶\s+NO FILE$/);
		await expect(go).not.toHaveAttribute('href');
		await expect(cta).toHaveAttribute('aria-disabled', 'true');
		await expect(cta).not.toHaveAttribute('href');
	} finally {
		await context.setOffline(false);
	}
	await expect(go).toHaveAttribute('href', `/read/${id}`);
	await page.setViewportSize(tall);
	await page.locator('a.cta').scrollIntoViewIfNeeded();
	const before = komga.requests.filter((r) => /\/books\/b1\d\/pages\//.test(r.url)).length;
	await cta.click();
	await expect(page).toHaveURL(new RegExp(`/read/${id}$`));
	await expect(page.locator('img').first()).toBeVisible();
	// Page by page from the server, with its sign-in.
	const pages = komga.requests.filter((r) => /\/books\/b1\d\/pages\//.test(r.url)).slice(before);
	expect(pages.length).toBeGreaterThan(0);
	expect(pages.every((r) => r.headers.authorization)).toBe(true);
});

test('a book sent whole, from the library’s series page: its row downloads it, then the reader opens, and the EPUB read nowhere yet says NOT READ YET', async ({
	page
}) => {
	await page.goto('/browse/server/add?from=start');
	await page.getByLabel('ADDRESS').fill(`${hostOf(calibre)}/opds`);
	await page.getByRole('button', { name: 'CHECK →' }).click();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	// Added from GET STARTED, it goes back there.
	await expect(page).toHaveURL(/\/start$/);
	await page.goto('/browse');
	await page.locator('a.row', { hasText: 'Calibre' }).first().click();
	await searchServer(page, 'orchard');
	await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
	// The case above read Vol. 1, so the series is a browsing record: adding
	// the server again brought it back as one, not into the library.
	await page.getByRole('button', { name: '+ ADD TO LIBRARY' }).click();
	await page.getByRole('link', { name: 'IN LIBRARY →' }).click();
	await expect(page).toHaveURL(/\/series\/\d+$/);
	// Vol. 4 is an EPUB the server sends whole: nothing here reads it yet. Its
	// row says so and opens nothing.
	const epub = page.locator('.entry', { hasText: /Vol\. 4\b/ });
	await saysNotReadYet(epub);
	// It alone: every other book of the series is one its row downloads.
	await expect(
		page.locator('.entry').filter({ has: page.locator('.status', { hasText: 'NOT READ YET' }) })
	).toHaveCount(1);
	const here = page.url();
	const asked: string[] = [];
	page.on('request', (r) => {
		if (new URL(r.url()).pathname.startsWith('/read/')) asked.push(r.url());
	});
	await epub.locator('.entry-btn').click({ force: true });
	await staysPut(page, asked, here);
	const opened = await opensOnly(page, asked, page.locator('.entry', { hasText: /Vol\. 1\b/ }));
	await expect(page).toHaveURL(new RegExp(`/read/${opened}$`), { timeout: 15_000 });
	await expect(page.locator('img').first()).toBeVisible();
});

test('a CBR sent whole, from the library’s series page: its row downloads the server’s file, and the reader draws its pages', async ({
	page
}) => {
	await page.goto('/browse/server/add');
	await page.getByLabel('ADDRESS').fill(`${hostOf(calibre)}/opds`);
	await page.getByRole('button', { name: 'CHECK →' }).click();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	await searchServer(page, 'orchard');
	await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
	// The case above kept Vol. 1 and read it, so the series may be back as a
	// browsing record or in already.
	const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
	const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
	await expect(add.or(inLibrary)).toBeVisible();
	if (await add.isVisible()) await add.click();
	await inLibrary.click();
	await expect(page).toHaveURL(/\/series\/\d+$/);
	await hydrated(page);
	// Vol. 2, the CBR the server sends whole, is a book its row downloads.
	const cbr = page.locator('.entry', { hasText: /Vol\. 2\b/ });
	const id = Number((await cbr.getAttribute('id'))!.replace('entry-', ''));
	await expect(cbr.locator('.status')).not.toHaveText(/NOT READ YET/);
	await expect(cbr.locator('.entry-btn')).not.toHaveAttribute('aria-disabled', 'true');
	const asked: string[] = [];
	page.on('request', (r) => {
		const path = new URL(r.url()).pathname;
		if (path.startsWith('/read/')) asked.push(path);
	});
	const before = calibre.requests.length;
	await cbr.locator('.entry-btn').click();
	// The download's page first (a book this small is often kept before it
	// loads, which then hands over to the reader at once), then the reader.
	await expect(page).toHaveURL(new RegExp(`/read/${id}$`), { timeout: 15_000 });
	expect(asked.some((p) => p.startsWith(`/read/${id}/download`))).toBe(true);
	// The server was asked for the CBR, every time with the sign-in.
	const files = calibre.requests.slice(before).filter((r) => r.url.includes('/file/'));
	expect(files.length).toBeGreaterThan(0);
	expect(files.every((r) => r.url.endsWith('/books/b32/file/cbr'))).toBe(true);
	expect(files.every((r) => r.headers.authorization)).toBe(true);
	// A page drew: its picture has a width, and no refusal stands in its place.
	const picture = page.locator('.page img').first();
	await expect
		.poll(() => picture.evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0)), {
			timeout: 15_000
		})
		.toBeGreaterThan(0);
	await expect(page.getByText(/THIS CBR/)).toHaveCount(0);
});

test.describe('a book sent whole, from CONTINUE', () => {
	// The bar's press holds its download back with `page.route`, which never
	// sees what the service worker asks for.
	test.use({ serviceWorkers: 'block' });

	test('CONTINUE on a book sent whole: the cell and the compact bar’s ▶ start its download, as its row does, then the reader opens', async ({
		page
	}) => {
		await page.goto('/browse/server/add');
		await page.getByLabel('ADDRESS').fill(`${hostOf(calibre)}/opds`);
		await page.getByRole('button', { name: 'CHECK →' }).click();
		await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
		await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
		await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
		await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
		await searchServer(page, 'orchard');
		await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
		const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
		const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
		await expect(add.or(inLibrary)).toBeVisible();
		if (await add.isVisible()) await add.click();
		await inLibrary.click();
		await expect(page).toHaveURL(/\/series\/\d+$/);
		await hydrated(page);
		// Vol. 2 read through: CONTINUE lands on Vol. 3, whose CBZ the server sends
		// whole and which no case here keeps before this one (the case above kept
		// Vol. 2 and read its first page).
		const vol3 = page.locator('.entry', { hasText: /Vol\. 3\b/ });
		const id = Number((await vol3.getAttribute('id'))!.replace('entry-', ''));
		await page
			.locator('.entry', { hasText: /Vol\. 2\b/ })
			.locator('.entry-btn')
			.click({ button: 'right' });
		await expect(page.getByText(/MARKED READ THROUGH/)).toBeVisible();
		const cta = page.locator('a.cta');
		// Without the page's script the link is the download's own page, never a reader with nothing to show.
		await expect(cta).toHaveAttribute('href', `/read/${id}/download`);
		await expect(cta).not.toContainText('NOT DOWNLOADED');
		await page.setViewportSize({ width: 800, height: 420 });
		await page.locator('.entry').last().scrollIntoViewIfNeeded();
		await page.mouse.wheel(0, 3000);
		const go = page.locator('header.bar').locator('a.cell.go');
		await expect(go).toBeVisible();
		await expect(go).toHaveAttribute('href', `/read/${id}/download`);
		const keeps: string[] = [];
		// What was asked, in order: the download, then its page's data. A page
		// preloaded on the press, before the download was asked, would say it
		// never started.
		const order: string[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			if (r.method() === 'POST' && u.search.includes('opdsKeepOne')) {
				keeps.push(r.postData() ?? '');
				order.push('keep');
			}
			if (u.pathname === `/read/${id}/download/__data.json`) order.push('page');
		});
		// The bar's ▶ first, its download held back so the book is still unkept
		// for the panel's cell after: the download is asked for, as a tap on its
		// row asks, and the download's page opens.
		await page.route(/[?&]\/opdsKeepOne/, (r) =>
			r.fulfill({
				status: 200,
				contentType: 'application/json',
				body: '{"type":"success","status":200}'
			})
		);
		await go.click();
		await expect(page).toHaveURL(new RegExp(`/read/${id}/download$`));
		expect(keeps).toHaveLength(1);
		expect(keeps[0]).toContain(String(id));
		expect(order[0]).toBe('keep');
		expect(order).toContain('page');
		await page.unroute(/[?&]\/opdsKeepOne/);
		await page.goBack();
		await expect(page).toHaveURL(/\/series\/\d+$/);
		await hydrated(page);
		await page.locator('a.cta').scrollIntoViewIfNeeded();
		order.length = 0;
		await cta.click();
		// The panel's cell: its download starts, and once the book is kept the
		// reader opens on its pages. A book this small is often kept before its
		// page loads, which then hands over to the reader at once, so the page
		// is pinned by the bar's held press above, not here.
		await expect(page).toHaveURL(new RegExp(`/read/${id}$`), { timeout: 15_000 });
		expect(keeps).toHaveLength(2);
		expect(keeps[1]).toContain(String(id));
		expect(order[0]).toBe('keep');
		expect(order).toContain('page');
		await expect(page.locator('img').first()).toBeVisible();
	});
});

test('CONTINUE on a book read nowhere yet: the compact bar’s ▶ says NOT READ YET and opens nothing, as the panel’s cell does', async ({
	page
}) => {
	await page.goto('/browse/server/add');
	await page.getByLabel('ADDRESS').fill(`${hostOf(calibre)}/opds`);
	await page.getByRole('button', { name: 'CHECK →' }).click();
	await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
	await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
	await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
	await page.getByRole('button', { name: 'ADD THE SERVER →' }).click();
	await searchServer(page, 'orchard');
	await page.locator('a.row', { hasText: 'Quiet Orchard' }).click();
	// The cases above read it, so it may be back as a browsing record or in already.
	const add = page.getByRole('button', { name: '+ ADD TO LIBRARY' });
	const inLibrary = page.getByRole('link', { name: 'IN LIBRARY →' });
	await expect(add.or(inLibrary)).toBeVisible();
	if (await add.isVisible()) await add.click();
	await inLibrary.click();
	await expect(page).toHaveURL(/\/series\/\d+$/);
	// Vol. 3 read through (the case above read Vol. 2 through and kept Vol. 3):
	// CONTINUE lands on Vol. 4, the EPUB the server sends whole.
	await page
		.locator('.entry', { hasText: /Vol\. 3\b/ })
		.locator('.entry-btn')
		.click({ button: 'right' });
	await expect(page.getByText(/MARKED READ THROUGH/)).toBeVisible();
	const cta = page.locator('a.cta');
	await expect(cta.locator('.short')).toHaveText('NOT READ YET');
	await expect(cta).toHaveAttribute('aria-disabled', 'true');
	await expect(cta).not.toHaveAttribute('href');
	// Four books are less than a tall screen: a short one lets the cell scroll away.
	await page.setViewportSize({ width: 800, height: 420 });
	await page.locator('.entry').last().scrollIntoViewIfNeeded();
	await page.mouse.wheel(0, 3000);
	const bar = page.locator('header.bar');
	await expect(bar).toHaveClass(/compact/);
	const go = bar.locator('a.cell.go');
	await expect(go).toBeVisible();
	await expect(go).toHaveText(/^▶\s+NOT READ YET$/);
	await expect(go).toHaveAttribute('aria-disabled', 'true');
	await expect(go).not.toHaveAttribute('href');
	const here = page.url();
	const asked: string[] = [];
	page.on('request', (r) => {
		if (new URL(r.url()).pathname.startsWith('/read/')) asked.push(r.url());
	});
	await go.click();
	await staysPut(page, asked, here);
	// Vol. 1 still opens from its row, and nothing else was asked on the way.
	await opensOnly(page, asked, page.locator('.entry', { hasText: /Vol\. 1\b/ }));
});
