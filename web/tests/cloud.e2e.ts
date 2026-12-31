/**
 * The web edition's cloud storage (doc/WEB-CLOUD.md), in the browser, with
 * every service stood in for: nothing here reaches Google, Dropbox or
 * Microsoft. The test build carries made-up public values
 * (playwright.web.config.ts, `CLOUD_TEST_ENV`), and the context answers each
 * service's addresses itself:
 *
 * - **Google's sign-in** (`accounts.google.com`) sends the popup straight
 *   back to `/oauth/callback` with a token in the fragment, or with the
 *   refusal a case asks for, as Google's window does once the reader answers.
 * - **Google's picker** (`apis.google.com/js/api.js`) is a script that
 *   answers the pick the case set in `window.__nextPick`, with the picker's
 *   own field names.
 * - **Drive v3** (`www.googleapis.com/drive/v3`) answers from a small Drive
 *   in the test: `about`, a folder's name, a file's size, and its bytes, a
 *   Range at a time or whole. A file the case marks gone answers 404.
 *
 * The frame of the Drive screens is asserted by measurement (doc/TESTING.md,
 * "The web edition"; HANDOFF's "Verify what eyes cannot"): the heights and
 * widths the handoff draws (Drive-Pick-Tablet, Drive-Back-Tablet), so a later
 * pass that tidies them onto other values fails here rather than quietly
 * redrawing the screen.
 *
 * Series titles are invented; CBZs come from the zip writer, their pages are
 * real PNGs, and a chapter counts as read only when its image has drawn.
 */
import {
	expect,
	test,
	type BrowserContext,
	type Locator,
	type Page,
	type Route
} from '@playwright/test';
import { gzipSync } from 'node:zlib';
import { CLOUD_TEST_ENV } from '../../playwright.web.config';
import { backup } from '../../tests/helpers/mihon-fixture';
import {
	ACCOUNT,
	CORS,
	cbz,
	chapterRows,
	drawn,
	height,
	minHeight,
	openSeries,
	ready,
	width
} from './cloud-helpers';

/** The Drive every case reads: a folder of two chapters, a loose volume, and a PDF that is only its header, which the scan names as not read. */
type DriveFile = { name: string; parentId: string | null; bytes: Buffer; mime: string };
const FILES: Record<string, DriveFile> = {
	hl1: { name: 'Harbor Lights Ch. 1.cbz', parentId: 'fHL', bytes: cbz(2), mime: 'application/zip' },
	hl2: { name: 'Harbor Lights Ch. 2.cbz', parentId: 'fHL', bytes: cbz(2), mime: 'application/zip' },
	tk1: { name: 'Tin Kite Vol. 1.cbz', parentId: 'fHidden', bytes: cbz(3), mime: 'application/zip' },
	pdf: {
		name: 'Tide Charts.pdf',
		parentId: 'fHL',
		bytes: Buffer.from('%PDF-1.4'),
		mime: 'application/pdf'
	}
};
/** Folders Drive names to the app under `drive.file`; `fHidden` it won't. */
const FOLDERS: Record<string, string> = { fHL: 'Harbor Lights' };

/** The picker's answer for these files, in its own field names. */
const pickOf = (ids: string[]) => ({
	action: 'picked',
	docs: ids.map((id) => ({
		id,
		name: FILES[id]!.name,
		mimeType: FILES[id]!.mime,
		sizeBytes: FILES[id]!.bytes.length,
		lastEditedUtc: 1_700_000_000_000,
		parentId: FILES[id]!.parentId ?? undefined,
		type: 'file'
	}))
});

/** Google's picker, as a page sees `gapi` and `google.picker`, answering `window.__nextPick`. */
const PICKER_JS = `
window.gapi = {
	load(name, done) {
		const chain = function () { return this; };
		class DocsView { setIncludeFolders() { return this; } setSelectFolderEnabled() { return this; } setMode() { return this; } }
		class PickerBuilder {
			constructor() { this.seen = {}; }
			addView() { return this; }
			enableFeature() { return this; }
			setOAuthToken(t) { this.seen.token = t; return this; }
			setDeveloperKey(k) { this.seen.key = k; return this; }
			setAppId(a) { this.seen.appId = a; return this; }
			setOrigin(o) { this.seen.origin = o; return this; }
			setCallback(cb) { this.cb = cb; return this; }
			build() {
				const b = this;
				return { setVisible() {
					window.__pickerSeen = b.seen;
					setTimeout(() => b.cb(window.__nextPick || { action: 'cancel' }), 0);
				} };
			}
		}
		void chain;
		window.google = window.google || {};
		window.google.picker = {
			DocsView, PickerBuilder,
			ViewId: { DOCS: 'all' }, DocsViewMode: { LIST: 'list' },
			Feature: { MULTISELECT_ENABLED: 'multiselect', SUPPORT_DRIVES: 'drives' }
		};
		done();
	}
};`;

/** What the fake services saw, and what a case changes in them. */
type Google = {
	authorize: URL[];
	reads: { id: string; range: string | null; token: string | null }[];
	/** The answer Google's window gives: a token, or an error. */
	answer: 'token' | 'access_denied';
	gone: Set<string>;
};

async function standInForGoogle(context: BrowserContext, baseURL: string): Promise<Google> {
	const g: Google = { authorize: [], reads: [], answer: 'token', gone: new Set() };
	await context.route('https://accounts.google.com/**', async (route) => {
		const url = new URL(route.request().url());
		g.authorize.push(url);
		const state = url.searchParams.get('state') ?? '';
		const back = new URL(url.searchParams.get('redirect_uri') ?? `${baseURL}/oauth/callback`);
		back.hash =
			g.answer === 'token'
				? `state=${state}&access_token=e2e-drive-token&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.file')}`
				: `state=${state}&error=${g.answer}`;
		await route.fulfill({ status: 302, headers: { location: back.href } });
	});
	await context.route('https://apis.google.com/js/api.js', (route) =>
		route.fulfill({ status: 200, contentType: 'text/javascript', body: PICKER_JS })
	);
	await context.route('https://www.googleapis.com/drive/v3/**', (route) => drive(route, g));
	return g;
}

async function drive(route: Route, g: Google) {
	const req = route.request();
	if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
	const url = new URL(req.url());
	const auth = req.headers()['authorization'] ?? null;
	const json = (v: unknown, status = 200) =>
		route.fulfill({
			status,
			headers: CORS,
			contentType: 'application/json',
			body: JSON.stringify(v)
		});
	if (auth !== 'Bearer e2e-drive-token') return json({ error: { code: 401 } }, 401);
	const path = url.pathname.replace('/drive/v3', '');
	if (path === '/about') return json({ user: { emailAddress: ACCOUNT, displayName: 'Reader' } });
	const id = decodeURIComponent(path.replace(/^\/files\//, ''));
	if (url.searchParams.get('fields') === 'name')
		return FOLDERS[id] ? json({ name: FOLDERS[id] }) : json({ error: { code: 404 } }, 404);
	const f = FILES[id];
	if (!f || g.gone.has(id)) return json({ error: { code: 404 } }, 404);
	if (url.searchParams.get('fields') === 'size,modifiedTime,trashed')
		return json({ size: String(f.bytes.length), modifiedTime: '2024-01-01T00:00:00.000Z' });
	if (url.searchParams.get('alt') === 'media') {
		const range = req.headers()['range'] ?? null;
		g.reads.push({ id, range, token: auth });
		const m = /^bytes=(\d+)-(\d+)?$/.exec(range ?? '');
		if (!m)
			return route.fulfill({ status: 200, headers: CORS, contentType: f.mime, body: f.bytes });
		const start = Number(m[1]);
		const end = Math.min(f.bytes.length - 1, m[2] ? Number(m[2]) : f.bytes.length - 1);
		return route.fulfill({
			status: 206,
			headers: {
				...CORS,
				'content-range': `bytes ${start}-${end}/${f.bytes.length}`
			},
			contentType: f.mime,
			body: f.bytes.subarray(start, end + 1)
		});
	}
	return json({ error: { code: 400 } }, 400);
}

/** Google's hosts, which `standInForGoogle` answers for. */
const GOOGLE = new Set(['accounts.google.com', 'apis.google.com', 'www.googleapis.com']);

/**
 * Refuses every request that leaves the app's origin, but Google's, which
 * the stand-ins registered before this answer (import.e2e's `alone`).
 */
async function refuseOtherSites(context: BrowserContext, baseURL: string) {
	const origin = new URL(baseURL).origin;
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => (GOOGLE.has(new URL(route.request().url()).host) ? route.fallback() : route.abort())
	);
}

/** SaveBand's own stack (save-band-flow's): other screens draw a `.stack` of their own. */
const STACK = '.stack:has(> .band[role="alert"])';
const band = (page: Page) => page.locator('[role="alert"]');

/**
 * Where the stack is, read once `el` has finished rising (save-band-flow's
 * `stackAndBox`, copied: a web spec imports no main-suite spec).
 */
async function stackAndBox(page: Page, el: Locator) {
	await el.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
	await page
		.locator(STACK)
		.evaluate((n) => Promise.all(n.getAnimations({ subtree: true }).map((a) => a.finished)));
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

/** GET STARTED's Drive row, its sheet, and Google's window: on to Drive-Pick. */
async function signInToDrive(page: Page, g: Google) {
	const row = page.locator('[data-cloud-service="drive"]');
	await expect(row).toContainText('Google Drive');
	await expect(row).toContainText('SEES ONLY THE FILES YOU PICK');
	await row.locator('[data-cloud-sign-in="drive"]').click();
	const sheet = page.locator('[data-cloud-sheet="drive"]');
	await expect(sheet).toBeVisible();
	const popup = page.context().waitForEvent('page');
	await sheet.locator('[data-cloud-continue]').click();
	// The popup opens, goes to Google, comes back to the callback and closes.
	const win = await popup;
	await win.waitForEvent('close', { timeout: 30_000 });
	const asked = g.authorize.at(-1)!;
	expect(asked.searchParams.get('client_id')).toBe(CLOUD_TEST_ENV.TSUNDOKU_GOOGLE_CLIENT_ID);
	expect(asked.searchParams.get('response_type')).toBe('token');
	expect(asked.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
}

/** Signed in, these files picked and read from the cloud: the library has them. */
async function readFromDrive(page: Page, g: Google, ids: string[]) {
	await page.goto('/');
	await ready(page);
	await signInToDrive(page, g);
	await expect(page.locator('[data-drive-pick]')).toBeVisible();
	await page.evaluate((p) => {
		(window as unknown as { __nextPick: unknown }).__nextPick = p;
	}, pickOf(ids));
	await page.locator('[data-open-picker]').click();
	await expect(page.locator('[data-drive-picked]')).toBeVisible();
	await page.locator('[data-cloud-read]').click();
	await expect(page.locator('[data-cloud-row="drive"]')).toContainText('READ JUST NOW', {
		timeout: 120_000
	});
}

test.describe('Google Drive', () => {
	let g: Google;
	test.beforeEach(async ({ context, baseURL }) => {
		g = await standInForGoogle(context, baseURL!);
	});

	test('sign in, pick in Google’s picker, read the files; a chapter downloads once and draws', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await page.goto('/');
		await ready(page);

		// GET STARTED: the three services, then this device's own files.
		await expect(page.locator('[data-cloud-start]')).toBeVisible();
		await expect(page.locator('[data-cloud-service]')).toHaveCount(3);
		await signInToDrive(page, g);

		// Drive-Pick: signed in, what to do in the picker said before it opens.
		await expect(page).toHaveURL(/\/cloud\/drive$/);
		await expect(page.locator('[data-drive-pick]')).toBeVisible();
		await expect(page.locator('[data-cloud-page="drive"]')).toContainText(ACCOUNT.toUpperCase());
		// Its frame, as the handoff draws it: the 72px bar and the foot's 60px buttons.
		expect(await height(page, '[data-cloud-page] .bar')).toBe(72);
		expect(await height(page, '[data-cloud-page] .foot button')).toBe(60);

		// The picker: what it was given, and what it hands back.
		await page.evaluate(
			(p) => {
				(window as unknown as { __nextPick: unknown }).__nextPick = p;
			},
			pickOf(['hl1', 'hl2', 'tk1', 'pdf'])
		);
		await page.locator('[data-open-picker]').click();
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						(window as unknown as { __pickerSeen?: Record<string, string> }).__pickerSeen ?? null
				)
			)
			.toMatchObject({
				token: 'e2e-drive-token',
				key: CLOUD_TEST_ENV.TSUNDOKU_GOOGLE_PICKER_API_KEY,
				appId: CLOUD_TEST_ENV.TSUNDOKU_GOOGLE_PROJECT_NUMBER
			});

		// Drive-Back: by folder (named when Drive says), the loose files last. A PDF
		// is read, so it is counted in its folder and never named before the scan.
		const picked = page.locator('[data-drive-picked]');
		await expect(picked).toBeVisible();
		await expect(picked).toContainText('Harbor Lights');
		await expect(picked).toContainText('3 FILES');
		await expect(picked).toContainText('Loose files');
		await expect(page.getByText('PICKED · LISTED AT THE END AS NOT READ YET')).toHaveCount(0);
		// Its rows: at least 60px, the keep choice's 64px, with a 56px check cell and a 22px box.
		expect(await minHeight(page, '[data-drive-picked] .row')).toBe('60px');
		expect(await minHeight(page, '.row.choice')).toBe('64px');
		expect(await height(page, '[data-drive-picked] .row')).toBeGreaterThanOrEqual(60);
		expect(await width(page, '[data-way="cloud"]')).toBe(56);
		expect(await width(page, '[data-way="cloud"] .box')).toBe(22);
		// A computer reads from the cloud by default.
		await expect(page.locator('[data-way="cloud"]')).toHaveAttribute('aria-checked', 'true');

		await page.locator('[data-cloud-read]').click();
		await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 30_000 });

		// The scan read through the mount, a range at a time: nothing was downloaded whole.
		const row = page.locator('[data-cloud-row="drive"]');
		await expect(row).toContainText('Google Drive', { timeout: 120_000 });
		await expect(row).toContainText('READ JUST NOW', { timeout: 120_000 });
		expect(g.reads.length).toBeGreaterThan(0);
		expect(g.reads.every((r) => r.range !== null)).toBe(true);
		expect(g.reads.every((r) => r.token === 'Bearer e2e-drive-token')).toBe(true);

		// A chapter: held for its download, kept, then it opens and draws.
		await page.goto('/?shelf=all');
		await ready(page);
		await page.locator('.grid .tile:visible', { hasText: 'Harbor Lights' }).first().click();
		await expect(page).toHaveURL(/\/series\/\d+/);
		const before = g.reads.filter((r) => r.range === null).length;
		await page.locator('a[href^="/read/"]:visible').first().click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 30_000 });
		await drawn(page);
		const whole = g.reads.filter((r) => r.range === null);
		expect(whole.length).toBe(before + 1);

		// Opened again: kept in this browser, so Drive is not asked for it again.
		await page.goBack();
		await expect(page).toHaveURL(/\/series\/\d+/);
		const asked = g.reads.length;
		await page.locator('a[href^="/read/"]:visible').first().click();
		await drawn(page);
		expect(g.reads.filter((r) => r.id === whole.at(-1)!.id).length).toBe(
			g.reads.slice(0, asked).filter((r) => r.id === whole.at(-1)!.id).length
		);
	});

	/*
	 * A failed save's band over the Drive screens, a real one: the test build's
	 * switch (doc/TESTING.md, "The web edition") makes the tab's own server
	 * refuse saves, which no `page.route` can do, since the page
	 * reaches that server through its service worker. The cloud page saves
	 * nothing itself, so the band is raised on the library, by a FAV, and
	 * carried to Drive-Pick in memory, through SETTINGS' sign-in
	 * (doc/WAITING.md, "The stack covers nothing").
	 */
	test('a failed save’s band: the foot sits on it, short page or pinned, its buttons are pressed through it, and PUT BACK lets it go', async ({
		page,
		context,
		baseURL
	}) => {
		test.setTimeout(180_000);
		const foot = page.locator('[data-cloud-page] .foot');
		const footEnd = async () => (await foot.boundingBox())!.y + (await foot.boundingBox())!.height;
		const innerHeight = () => page.evaluate(() => innerHeight);
		const hitsItself = async (button: Locator) => {
			const hit = await button.evaluate((n) => {
				const r = n.getBoundingClientRect();
				const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
				return at ? n.contains(at) : false;
			});
			expect(hit, 'a press on its middle reaches it').toBe(true);
			await button.click({ trial: true });
		};

		// A save needs a series, and a series read from Drive would leave
		// Drive-Pick behind: a backup imported puts its series in this tab's
		// library with nothing picked. What an import asks of other sites
		// (links, covers) is refused, as import.e2e's `alone` refuses it;
		// Google's stand-ins answer as before.
		await refuseOtherSites(context, baseURL!);
		await page.goto('/import');
		await ready(page);
		await page.getByLabel('The backup file').setInputFiles({
			name: 'app.mihon_2026-11-04_09-00.tachibk',
			mimeType: 'application/octet-stream',
			buffer: gzipSync(backup(), { level: 0 })
		});
		await page.getByRole('button', { name: /^IMPORT \d+ SERIES →$/ }).click({ timeout: 60_000 });
		await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
			timeout: 60_000
		});

		// The band: a FAV the tab's server refuses (500, as a refusing workstation
		// answers). Armed from this tab, which saves next: a page load starts the
		// server again, and its switch with it. It refuses until disarmed, so
		// the save each click sends again (`saves.nudge`) is refused too, and
		// the band stays up on the way.
		await page.goto('/?shelf=all');
		await ready(page);
		const tile = page.locator('.grid .tile:visible').first();
		await expect(tile).toBeVisible();
		expect(
			await page.evaluate(() =>
				fetch('/__tsundoku-test/refuse-saves', { method: 'POST' }).then((r) => r.status)
			),
			'the test build’s switch armed'
		).toBe(204);
		// The tile may be under where the stack will be; the stack is what is tested.
		await tile.getByRole('button', { name: 'Favourite' }).evaluate((b: HTMLElement) => b.click());
		await expect(band(page)).toHaveCount(1);
		await expect(band(page)).toContainText('NOT SAVED');
		// On to Drive-Pick without a page load, so the band comes along: the
		// sidebar's SETTINGS, its Drive row's SIGN IN (the sidebar draws a
		// service's row only once it has files picked, and GET STARTED offers
		// the services only while the library is empty), and a sign-in goes on
		// to picking.
		await page
			.getByRole('complementary', { name: 'Shelves' })
			.getByRole('link', { name: 'SETTINGS' })
			.click();
		await expect(page).toHaveURL(/\/settings$/);
		await expect(band(page)).toHaveCount(1);
		await signInToDrive(page, g);
		await expect(page).toHaveURL(/\/cloud\/drive$/);
		await expect(page.locator('[data-drive-pick]')).toBeVisible();
		await expect(band(page)).toHaveCount(1);

		// Drive-Pick: a page shorter than the window, so the foot ends the frame, on the stack.
		const { stack } = await stackAndBox(page, foot);
		expect(await page.evaluate(() => scrollY)).toBe(0);
		expect(Math.abs((await footEnd()) - stack.top)).toBeLessThanOrEqual(1);
		expect(
			await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
			'the band’s room makes no scroll'
		).toBeLessThanOrEqual(0);
		await hitsItself(page.locator('[data-open-picker]'));

		// Drive-Back, in a window it runs past: pinned on the band, then clear of it at the end.
		await page.evaluate(
			(p) => {
				(window as unknown as { __nextPick: unknown }).__nextPick = p;
			},
			pickOf(['hl1', 'hl2', 'tk1', 'pdf'])
		);
		await page.locator('[data-open-picker]').click();
		await expect(page.locator('[data-drive-picked]')).toBeVisible();
		await page.setViewportSize({ width: 1440, height: 480 });
		await page.evaluate(() => window.scrollTo(0, 0));
		expect(
			await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
			'the page runs past the window'
		).toBeGreaterThan(0);
		const pinned = await stackAndBox(page, foot);
		expect(Math.abs((await footEnd()) - pinned.stack.top)).toBeLessThanOrEqual(1);
		await expect
			.poll(() =>
				page.evaluate(() => {
					window.scrollTo(0, document.documentElement.scrollHeight);
					return document.documentElement.scrollHeight - (scrollY + innerHeight);
				})
			)
			.toBeLessThanOrEqual(1);
		expect(await footEnd()).toBeLessThanOrEqual(pinned.stack.top + 1);
		const body = (await page.locator('[data-cloud-page] .body').boundingBox())!;
		expect(body.y + body.height, 'the body ends on or above the foot').toBeLessThanOrEqual(
			(await foot.boundingBox())!.y + 1
		);
		await hitsItself(page.locator('[data-open-picker]'));
		await hitsItself(page.locator('[data-cloud-read]'));

		// PUT BACK, a real one, with the switch disarmed first, so nothing the
		// band's going sends is refused again: the band goes, and the foot is
		// back on the window's foot.
		expect(
			await page.evaluate(() =>
				fetch('/__tsundoku-test/accept-saves', { method: 'POST' }).then((r) => r.status)
			),
			'the test build’s switch disarmed'
		).toBe(204);
		await band(page)
			.getByRole('button', { name: /PUT BACK/ })
			.click();
		await expect(band(page)).toHaveCount(0);
		await page.evaluate(() => window.scrollTo(0, 0));
		await expect
			.poll(async () => Math.abs((await footEnd()) - (await innerHeight())))
			.toBeLessThanOrEqual(1);
	});

	test('refused in Google’s window: the band says so and nothing is kept', async ({ page }) => {
		g.answer = 'access_denied';
		await page.goto('/');
		await ready(page);
		await page.locator('[data-cloud-sign-in="drive"]').click();
		const popup = page.context().waitForEvent('page');
		await page.locator('[data-cloud-sheet="drive"] [data-cloud-continue]').click();
		await (await popup).waitForEvent('close', { timeout: 30_000 });
		await expect(page.getByText('○ GOOGLE DRIVE WASN’T ALLOWED · NOTHING WAS READ')).toBeVisible();
		await expect(page).not.toHaveURL(/\/cloud\//);
		await expect(page.locator('[data-cloud-row]')).toHaveCount(0);
	});

	test('the browser blocks the window: the band offers this tab instead', async ({ page }) => {
		await page.goto('/');
		await ready(page);
		await page.evaluate(() => {
			window.open = () => null;
		});
		await page.locator('[data-cloud-sign-in="drive"]').click();
		await page.locator('[data-cloud-sheet="drive"] [data-cloud-continue]').click();
		await expect(page.getByText('○ THE BROWSER BLOCKED GOOGLE’S WINDOW')).toBeVisible();

		// SIGN IN IN THIS TAB: Google in this tab, back to where the reader was, then on to Drive-Pick.
		await page.getByRole('button', { name: /^SIGN IN IN THIS TAB/ }).click();
		await expect(page).toHaveURL(/\/cloud\/drive$/, { timeout: 60_000 });
		await ready(page);
		await expect(page.locator('[data-drive-pick]')).toBeVisible();
	});

	test('the scan’s end, SETTINGS’ rows, SIGN OUT, and REMOVE keeping the series', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await readFromDrive(page, g, ['hl1', 'hl2', 'pdf']);

		// The scan's end in the library: where it read from, the PDF that doesn't open named.
		const done = page.locator('[data-cloud-done="drive"]');
		await expect(done).toContainText('✓ 1 SERIES · 1 FILE NOT READ');
		await expect(done).toContainText('FROM GOOGLE DRIVE · READ FROM THE CLOUD');
		await done.getByRole('button', { name: 'SHOW THE 1 →' }).click();
		await expect(page.locator('[data-not-read]')).toContainText('Harbor Lights/Tide Charts.pdf');
		await expect(page.locator('[data-not-read]')).toContainText(
			'THE PDF DOESN’T OPEN WHOLE · COPY IT AGAIN'
		);
		await page.locator('[data-not-read]').getByRole('button', { name: 'CLOSE' }).click();

		// SETTINGS › LIBRARY: the account, what was picked, how it is kept; the
		// services not signed in offered beside it.
		await page.goto('/settings');
		await ready(page);
		const account = page.locator('[data-row="cloud-drive"]');
		await expect(account).toContainText(ACCOUNT);
		await expect(account).toContainText('SIGNED IN · AN HOUR AT A TIME, RENEWED QUIETLY');
		// Picked counts every file chosen, the PDF too.
		await expect(page.locator('[data-row="cloud-drive-picked"]')).toContainText('3 files');
		await expect(page.locator('[data-row="cloud-drive-picked"]')).toContainText(
			'FROM HARBOR LIGHTS · 1 SERIES'
		);
		await expect(page.locator('[data-row="cloud-drive-kept"]')).toContainText(
			'Read from Google Drive'
		);
		await expect(page.locator('[data-row="cloud-dropbox"]')).toContainText('SIGN IN →');
		await expect(page.locator('[data-row="cloud-not-read"]')).toContainText('1 file');

		// SIGN OUT keeps the picks: the row says so, and offers SIGN IN.
		await account.getByRole('button', { name: 'SIGN OUT' }).click();
		await expect(account).toContainText('SIGNED OUT · KEPT CHAPTERS STILL OPEN');
		await expect(account.getByRole('button', { name: 'SIGN IN →' })).toBeVisible();

		// REMOVE, keeping the series: the service is gone from SETTINGS and the
		// sidebar, its series stay in the library.
		await account.locator('[data-cloud-remove="drive"]').click();
		const sheet = page.locator('[data-remove-cloud="drive"]');
		await expect(sheet).toContainText('What happens to its 1 series?');
		await expect(sheet.locator('input[value="keep"]')).toBeChecked();
		await sheet.locator('[data-cloud-remove-go]').click();
		await expect(page.locator('[data-row="cloud-drive"]')).toContainText('SIGN IN →');
		await expect(page.locator('[data-cloud-row]')).toHaveCount(0);
		await page.goto('/?shelf=all');
		await ready(page);
		await expect(page.locator('.grid .tile:visible', { hasText: 'Harbor Lights' })).toBeVisible();
	});

	test('RESCAN finds a file gone: listed, then TAKE IT OUT', async ({ page }) => {
		test.setTimeout(240_000);
		await readFromDrive(page, g, ['hl1', 'hl2']);
		g.gone.add('hl2');
		await page.locator('[data-cloud-rescan="drive"]').click();
		const row = page.locator('[data-cloud-row="drive"]');
		await expect(row).toContainText('○ 1 FILE GONE · SHOW', { timeout: 120_000 });
		await row.locator('[data-cloud-gone-show="drive"]').click();
		const sheet = page.locator('[data-cloud-gone="drive"]');
		await expect(sheet).toContainText('1 FILE GONE FROM GOOGLE DRIVE');
		await expect(sheet).toContainText('Harbor Lights Ch. 2.cbz');
		await expect(sheet.getByRole('link', { name: 'PICK IT AGAIN →' })).toHaveAttribute(
			'href',
			'/cloud/drive'
		);
		await sheet.locator('[data-cloud-take-out]').click();
		await expect(row).toContainText('READ', { timeout: 30_000 });
		await expect(row).not.toContainText('GONE');
		// One chapter left in the series' CHAPTERS.
		await openSeries(page, 'Harbor Lights');
		await expect(chapterRows(page)).toHaveCount(1);
	});

	test('a sign-in that ran out: the ▶ asks, then the chapter downloads and draws', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await readFromDrive(page, g, ['hl1', 'hl2']);
		// An hour later: the token this browser keeps has run out.
		await page.evaluate(
			() =>
				new Promise<void>((resolve, reject) => {
					const r = indexedDB.open('tsundoku-cloud');
					r.onsuccess = () => {
						const tx = r.result.transaction('services', 'readwrite');
						const store = tx.objectStore('services');
						const get = store.get('drive');
						get.onsuccess = () =>
							store.put({ ...get.result, token: { ...get.result.token, expiresAt: 0 } }, 'drive');
						tx.oncomplete = () => resolve();
						tx.onerror = () => reject(tx.error);
					};
				})
		);
		await openSeries(page, 'Harbor Lights');
		await expect(page.locator('[data-cloud-row="drive"]')).toContainText(
			'○ SIGN IN AGAIN · ASKED ON THE NEXT ▶'
		);
		const signIns = g.authorize.length;
		await page.locator('a[href^="/read/"]:visible').first().click();
		const again = page.locator('[data-cloud-again]');
		await expect(again).toContainText('Google wants you to sign in again.');
		const popup = page.context().waitForEvent('page');
		await again.getByRole('button', { name: 'SIGN IN AGAIN AND READ →' }).click();
		await (await popup).waitForEvent('close', { timeout: 30_000 });
		expect(g.authorize.length).toBe(signIns + 1);
		expect(g.authorize.at(-1)!.searchParams.get('login_hint')).toBe(ACCOUNT);
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 30_000 });
		await drawn(page);
	});
});

test.describe('THIS PHONE', () => {
	// The app's WebView is a Chromium, and the phone app never runs in Firefox.
	test.skip(
		({ browserName }) => browserName !== 'chromium',
		"the phone app's WebView is a Chromium"
	);

	/**
	 * The phone app as LOCAL's origin sees it, copied from local-start.e2e.ts
	 * with what this case needs: `tsundokuNative`, which makes the tab's server
	 * LOCAL, answering no site request, and `TsundokuTV` listing LOCAL alone.
	 */
	async function asTheApp(context: BrowserContext) {
		await context.addInitScript(() => {
			const SEP = '\u0001';
			const port: {
				onmessage: ((e: { data: string }) => void) | null;
				postMessage: (t: string) => void;
			} = {
				onmessage: null,
				postMessage(text: string) {
					const [id] = text.split(SEP);
					port.onmessage?.({ data: id + SEP + 'ERR nothing answers in this test' });
				}
			};
			(window as unknown as { tsundokuNative: unknown }).tsundokuNative = port;
			const here = {
				origin: location.origin,
				name: '',
				tvName: '',
				shown: '',
				opened: 1,
				inUse: true,
				local: true,
				series: 0,
				bytes: 0,
				free: 41_000_000_000
			};
			(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
				servers: (which?: string) => JSON.stringify(which === 'local' ? [here] : []),
				welcome: () => undefined,
				open: () => undefined,
				holds: () => undefined,
				named: () => undefined
			};
		});
	}

	test('SETTINGS’ cloud rows say NOT YET with the reason, and offer no SIGN IN', async ({
		context,
		page
	}) => {
		test.setTimeout(120_000);
		await asTheApp(context);
		await page.goto('/settings');
		await ready(page);
		// The build offers all three (CLOUD_TEST_ENV): only the phone holds them back.
		for (const service of ['drive', 'dropbox', 'onedrive']) {
			const row = page.locator(`[data-row="cloud-${service}"]`);
			await expect(row).toContainText(
				'NOT YET ON THIS PHONE · NO SERVICE KNOWS THE APP’S OWN ADDRESS, SO A SIGN-IN HAS NOWHERE TO COME BACK TO'
			);
			await expect(row.locator(`[data-cloud-sign-in="${service}"]`)).toHaveCount(0);
		}
	});
});
