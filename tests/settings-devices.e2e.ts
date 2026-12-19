import Database from 'better-sqlite3';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	request,
	type Browser,
	type BrowserContext,
	type Page,
	type TestInfo
} from '@playwright/test';
import { expect, test } from './fixtures';
import { hydrated } from './helpers/hydration';
import { E2E_TOKEN } from '../playwright.config';
import { HOST_ARGS } from './helpers/host-args';

/**
 * SETTINGS › 08 — DEVICES' TV row, end to end, on two token installs of this
 * file's own (doc/WIFI.md, "Where they show").
 *
 * - `door`: an `ORIGIN` on a tailnet-like host, as `scripts/serve.ts` sets it,
 *   so a TV's paired cookie gets in and the row draws the six digits.
 * - `bare`: no `ORIGIN` at all, the shape of `yarn run dev`, `vite preview` and
 *   serve.ts's local mode, where the hook refuses every TV's cookie.
 *
 * Their own servers and databases, not the shared preview: the six digits
 * live in the server's memory, one code at a time, and `tv-pair.e2e.ts` spends
 * the shared server's. Both ports come from the OS at load, so nothing here
 * collides with the eight the gate assigns (doc/TESTING.md).
 *
 * Desktop only: the row is the same markup at every width, and every project
 * that loaded this file would otherwise stand up two more servers.
 *
 * 60 s a case, not 30: beside a whole parallel suite this file's cases,
 * 1.5 s alone, ran out the 30 s in page loads on two `vite preview` servers of
 * their own, as `works-flow`'s did on its one (doc/TESTING.md, "Load").
 */
test.describe.configure({ mode: 'serial', timeout: 60_000 });

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});

type Install = { base: string; db: string; server: ChildProcess | null };
const install = (port: number, name: string): Install => ({
	base: `http://localhost:${port}`,
	db: join(tmpdir(), `tsundoku-e2e-devices-${name}-${process.pid}.sqlite`),
	server: null
});
const door = install(await freePort(), 'door');
const bare = install(await freePort(), 'bare');
/**
 * A third, for 07 — BROWSE's EXTENSIONS row: the engine set up at an
 * address nothing answers, as start-flow's preview has it, so BROWSE and
 * EXTENSIONS exist and the counts are the database's.
 */
const engine = install(await freePort(), 'engine');

async function serve(at: Install, origin: string | null, extra: NodeJS.ProcessEnv = {}) {
	rmSync(at.db, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: at.db, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const env: NodeJS.ProcessEnv = {
		...process.env,
		DATABASE_PATH: at.db,
		TSUNDOKU_TOKEN: E2E_TOKEN,
		TSUNDOKU_ANILIST: 'off',
		LIBRARY_ROOT: join(tmpdir(), `tsundoku-e2e-devices-empty-${process.pid}`),
		TSUNDOKU_HOME: `${at.db}.home`
	};
	// Whatever the shell had, this install's ORIGIN is the one named here.
	delete env.ORIGIN;
	if (origin) env.ORIGIN = origin;
	Object.assign(env, extra);
	const port = new URL(at.base).port;
	at.server = spawn('npx', ['vite', 'preview', '--port', port, '--strictPort'], {
		env,
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(`${at.base}/manifest.webmanifest`)).ok) return;
		} catch {
			// Not up yet.
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error(`the ${at.base} preview never answered`);
}

const desktop = () => test.info().project.name === 'desktop';

test.beforeAll(async () => {
	if (!desktop()) return;
	// Two seeds and two `vite preview` starts: 30 s ran out at a load average
	// of 56-73; `serve` itself gives each up to 60 s.
	test.setTimeout(120_000);
	await Promise.all([
		// The tailnet name is let past vite's own host check, as playwright.config.ts
		// lets the shared preview's: a TV checks in at that name.
		serve(door, `http://tsundoku.test:${new URL(door.base).port}`, {
			__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: 'tsundoku.test'
		}),
		serve(bare, null),
		serve(engine, null, { ENGINE_URL: 'http://127.0.0.1:1', ENGINE_TOKEN: 'e2e-engine-token' })
	]);
});

test.afterAll(() => {
	for (const at of [door, bare, engine]) {
		at.server?.kill();
		at.server = null;
		rmSync(at.db, { force: true });
		rmSync(`${at.db}.home`, { recursive: true, force: true });
	}
});

test.beforeEach(() => {
	test.skip(!desktop(), 'the row is the same at every width');
});

/**
 * Every context a case opened, closed after it whatever happened. A close in
 * the case's own `finally` threw "Failed to find context" when the case had
 * timed out, and that error replaced the one that said why.
 */
const opened: BrowserContext[] = [];
test.afterEach(async () => {
	for (const context of opened.splice(0)) await context.close().catch(() => {});
});

/** SETTINGS on one install, signed in with the suite's token. */
async function settings(browser: Browser, info: TestInfo, at: Install) {
	const context = await browser.newContext({
		storageState: info.project.use.storageState as string,
		baseURL: at.base
	});
	opened.push(context);
	const page = await context.newPage();
	return { page };
}

/** The TV's code as the computer itself reads it (`/api/pair/tv`, localhost only). */
async function tvCode(page: Page) {
	const r = await page.request.get('/api/pair/tv');
	return (await r.json()) as { code: string | null; state: string };
}

/** A fresh live code, made the way a test makes one, not through the row. */
async function freshCode(page: Page) {
	await page.request.post('/api/pair/tv', { data: { action: 'code' } });
}

/** The six digits the row draws, or null when it draws none. */
async function shownDigits(page: Page) {
	const code = page.getByLabel('Pairing code for the app');
	if ((await code.count()) === 0) return null;
	return ((await code.textContent()) ?? '').replace(/\D/g, '');
}

/**
 * Wait for the row's next answer from `GET /settings/tv`, armed before the
 * event that should cause it. Without it, "the server's code is unchanged"
 * could be read before the refresh had even asked, and pass for that reason.
 * Armed before every synthetic event and every `runFor` that should ask
 *, so a case that fails says the row never asked, not that a
 * locator timed out.
 */
const rowAsks = (page: Page) =>
	page.waitForResponse((r) => new URL(r.url()).pathname === '/settings/tv');

/**
 * A TV with nothing but the computer's address types six digits on /pair/tv:
 * the form the code screen posts, with the same-origin header its own page sends. Not a
 * page of this browser: closing one hands the window's focus back to
 * SETTINGS, which is itself an event the row answers, and would refresh it
 * before the case under test could.
 */
async function typeOnTv(at: Install, codes: string[]) {
	const tv = await request.newContext({ baseURL: at.base });
	try {
		for (const code of codes) {
			const r = await tv.post('/pair/tv', {
				form: { code },
				// A form post, as the TV's WebView sends one: html, not an action's JSON.
				headers: { origin: at.base, accept: 'text/html' },
				maxRedirects: 0
			});
			// The action always answers with a redirect: paired, or the band's reason.
			expect(r.status()).toBe(303);
		}
	} finally {
		await tv.dispose();
	}
}

/**
 * Open the row with the page's timers stopped, so only the event under test
 * can refresh it. `install` alone lets the fake time flow, and the row's own
 * 5 s tick would then rescue a case whose event handler was missing; pausing
 * after the page is up races that flowing time under load ("cannot
 * fast-forward to the past"). So the clock is paused as soon as it is
 * installed, before the page loads, and only `runFor` moves it.
 *
 * And hydrated before it returns: the server-rendered row is visible
 * before `<svelte:window onfocus>` is attached, and with the clock paused no
 * 5 s tick makes up for a synthetic focus that found no listener.
 */
async function openFrozen(page: Page) {
	const at = Date.now();
	await page.clock.install({ time: at });
	// Paused a little ahead of the install, not at it: the installed clock
	// flows until this call, and under load that took long enough for pausing
	// at `at` itself to be "fast-forward to the past". Nothing
	// is loaded yet, so the jump fires nothing; 30 s ahead of the server's
	// clock leaves a fresh code's 10 minutes live.
	await page.clock.pauseAt(at + 30_000);
	await page.goto('/settings#s-devices');
	await hydrated(page);
	await expect(page.getByText('FOR THE APP · SIX DIGITS')).toBeVisible();
}

test('with no ORIGIN, DEVICES draws no six digits and no route makes them', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, bare);
	await page.goto('/settings#s-devices');
	await expect(page.getByText('08 — DEVICES').first()).toBeVisible();
	// The row is the token install's, and this one's TV cookie opens nothing.
	await expect(page.getByText('FOR THE APP · SIX DIGITS')).toHaveCount(0);
	await expect(page.getByLabel('Pairing code for the app')).toHaveCount(0);

	// NEW CODE's action and the row's refresh are refused as the load is: the
	// same check (tvBlockHere), asked from the page as its own button would.
	const answers = await page.evaluate(async () => {
		const action = await fetch('/settings?/tvCode', {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body: new FormData()
		});
		const refresh = await fetch('/settings/tv', { cache: 'no-store' });
		return { action: await action.json(), refresh: await refresh.json() };
	});
	expect(answers.action).toMatchObject({ type: 'failure', status: 403 });
	expect(answers.refresh).toEqual({ tv: null });
	// So the computer holds no TV code at all: nothing above made one.
	expect(await tvCode(page)).toMatchObject({ code: null, state: 'none' });

	// The same three routes with a tailnet ORIGIN do draw and make one, so the
	// refusals above are the check's, not the test's.
	const other = await settings(browser, info, door);
	await other.page.goto('/settings#s-devices');
	await expect(other.page.getByText('FOR THE APP · SIX DIGITS')).toBeVisible();
	expect(await shownDigits(other.page)).toMatch(/^\d{6}$/);
	expect(await tvCode(other.page)).toMatchObject({ state: 'live' });
});

test('a code a TV uses while SETTINGS is open turns USED when the window regains focus', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const code = await shownDigits(page);
	expect(code).toMatch(/^\d{6}$/);

	await typeOnTv(door, [code!]);
	await expect.poll(async () => (await tvCode(page)).state).toBe('used');
	// Nothing has told the page yet: this is the defect under test.
	expect(await shownDigits(page)).toBe(code);

	// The user comes back to the window. No NEW CODE press.
	const asked = rowAsks(page);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await asked;
	await expect(page.getByLabel('Pairing code for the app')).toHaveCount(0);
	await expect(page.locator('.pair-tv .tvcode.dim')).toHaveText('✓ USED');
	await expect(page.getByText('✓ USED · ONE DEVICE, ONCE')).toBeVisible();
});

/** Five wrong guesses from a TV, never the code itself: the last one burns it. */
async function burn(page: Page, code: string) {
	const wrong = code === '000000' ? '111111' : '000000';
	await typeOnTv(door, [wrong, wrong, wrong, wrong, wrong]);
	await expect.poll(async () => (await tvCode(page)).state).toBe('burned');
	// Nothing has told the page yet: it still draws the burned code as live.
	expect(await shownDigits(page)).toBe(code);
}

/** The row draws BURNED and no digits at all. */
async function showsBurned(page: Page) {
	await expect(page.getByText('NO TRIES LEFT · MAKE A NEW CODE')).toBeVisible();
	await expect(page.locator('.pair-tv .tvcode.dim')).toHaveText('BURNED');
	await expect(page.getByLabel('Pairing code for the app')).toHaveCount(0);
}

test('a code a TV burns while SETTINGS is open shows BURNED, and stays burned until NEW CODE', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const code = (await shownDigits(page))!;
	expect(code).toMatch(/^\d{6}$/);
	await burn(page, code);

	// The tab comes back into view: the row reads the code as it is.
	let asked = rowAsks(page);
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await asked;
	await showsBurned(page);
	expect(await tvCode(page)).toMatchObject({ code, state: 'burned' });

	// Time passes and the user comes back again. Neither may make a code:
	// a refresh that replaced a burned one would hand a guesser five more
	// tries every time the open page asked.
	await page.clock.runFor(15_000);
	asked = rowAsks(page);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await asked;
	await showsBurned(page);
	expect(await tvCode(page)).toMatchObject({ code, state: 'burned' });

	// NEW CODE is what brings a live code back.
	await page.getByRole('button', { name: 'NEW CODE' }).click();
	await expect.poll(() => shownDigits(page)).toMatch(/^\d{6}$/);
	const now = await tvCode(page);
	expect(now.state).toBe('live');
	expect(now.code).not.toBe(code);
	expect(await shownDigits(page)).toBe(now.code);
	await expect(page.getByText('NO TRIES LEFT · MAKE A NEW CODE')).toHaveCount(0);
});

test("the row's own tick shows a burned code as BURNED and makes no new one", async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const code = (await shownDigits(page))!;
	await burn(page, code);

	// No focus, no visibility change: SETTINGS stays in front, and only the
	// 5 s poll asks.
	const asked = rowAsks(page);
	await page.clock.runFor(5_000);
	await asked;
	await showsBurned(page);
	expect(await tvCode(page)).toMatchObject({ code, state: 'burned' });

	// And it stops asking once the row is not live: another 15 s, no request.
	let more = 0;
	page.on('request', (r) => {
		if (new URL(r.url()).pathname === '/settings/tv') more += 1;
	});
	await page.clock.runFor(15_000);
	// A request the fake 15 s fired reaches this runner a moment later: wait
	// for it before counting none. The one fixed wait here asserts
	// that nothing happens (doc/TESTING.md, "Load").
	await page.waitForTimeout(1_000);
	expect(more).toBe(0);
	expect(await tvCode(page)).toMatchObject({ code, state: 'burned' });
});

test('a code a TV uses while SETTINGS stays in front turns USED within a tick', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const code = await shownDigits(page);
	await typeOnTv(door, [code!]);
	await expect.poll(async () => (await tvCode(page)).state).toBe('used');
	expect(await shownDigits(page)).toBe(code);

	// No focus, no visibility change: the user never left the window while
	// typing on the TV. The row's own 5 s tick is what notices.
	const asked = rowAsks(page);
	await page.clock.runFor(5_000);
	await asked;
	await expect(page.locator('.pair-tv .tvcode.dim')).toHaveText('✓ USED');
});

test('the row asks every 5 s while live, and the 15 s countdown does not reset that', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const code = await shownDigits(page);
	let asked = 0;
	page.on('request', (r) => {
		if (new URL(r.url()).pathname === '/settings/tv') asked += 1;
	});
	// 30 s is six polls. An interval rebuilt by each 15 s countdown tick
	// starts over at 15 and 30, and loses one poll in three: four.
	await page.clock.runFor(30_000);
	await expect.poll(() => asked).toBe(6);
	// Asking changed nothing: the same live code, drawn and held.
	expect(await tvCode(page)).toMatchObject({ code, state: 'live' });
	expect(await shownDigits(page)).toBe(code);
});

/**
 * A refresh that lands after NEW CODE is about the old code. The row
 * asks on focus; the answer is held while NEW CODE makes a new code, then let
 * through. It names the old code burned, and drawing it would put BURNED back
 * over the live new digits until the next refresh.
 */
test('a refresh answered after NEW CODE leaves the new code live', async ({ browser }, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	await openFrozen(page);
	const old = (await shownDigits(page))!;
	await burn(page, old);

	// The row asks: the server answers for the burned old code, and the
	// answer is held back from the page.
	// Only the first ask is held: a later one (a real focus on a loaded run)
	// goes straight through and cannot stand in for the old answer.
	let release!: () => Promise<void>;
	let answer: unknown;
	const held = new Promise<void>((arrived) => {
		void page.route(
			'**/settings/tv',
			async (route) => {
				const response = await route.fetch();
				answer = await response.json();
				release = () => route.fulfill({ response });
				arrived();
			},
			{ times: 1 }
		);
	});
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await held;
	// The held answer is the one the guard is for: the old code, burned.
	expect(answer).toEqual({ tv: expect.objectContaining({ code: old, state: 'burned' }) });

	// NEW CODE, while that answer is still out.
	await page.getByRole('button', { name: 'NEW CODE' }).click();
	// The burned code is still drawn as live digits until the reload lands:
	// wait for other digits, not for any (a loaded run read the old ones).
	await expect.poll(() => shownDigits(page)).not.toBe(old);
	await expect.poll(() => shownDigits(page)).toMatch(/^\d{6}$/);
	const fresh = await tvCode(page);
	expect(fresh.state).toBe('live');
	expect(fresh.code).not.toBe(old);
	expect(await shownDigits(page)).toBe(fresh.code);

	// The old answer lands now. It must change nothing.
	const landed = rowAsks(page);
	await release();
	await landed;
	await page.unroute('**/settings/tv');
	// The answer's own handling is a microtask or two past its arrival: wait for
	// nothing to happen, then look (doc/TESTING.md, "Load").
	await page.waitForTimeout(1_000);
	expect(await shownDigits(page)).toBe(fresh.code);
	await expect(page.locator('.pair-tv .tvcode.dim')).toHaveCount(0);
	await expect(page.getByText('NO TRIES LEFT · MAKE A NEW CODE')).toHaveCount(0);
	expect(await tvCode(page)).toMatchObject({ code: fresh.code, state: 'live' });
});

/**
 * SETTINGS' EXTENSIONS row (doc/SETTINGS.md, "07 — BROWSE"): a second
 * link to BROWSE › EXTENSIONS, where Mihon's and Aniyomi's readers look
 * first. Its counts are the db spec's (tests/settings-extensions-db.spec.ts);
 * here, that the row is drawn in 07 with the seed's counts and its meta, and
 * that a tap lands on EXTENSIONS.
 */
test('07 — BROWSE has an EXTENSIONS row, and its tap lands on EXTENSIONS', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, engine);
	await page.goto('/settings#s-browse');
	const row = page.locator('#s-browse .row.extensions');
	await expect(row).toContainText('EXTENSIONS');
	// The seed installs nothing: real zeros, the engine being set up.
	await expect(row.locator('.name')).toHaveText('0 INSTALLED · 0 UPDATES');
	await expect(row.locator('.meta')).toHaveText('IN BROWSE › EXTENSIONS');
	await row.getByRole('link', { name: 'EXTENSIONS →' }).click();
	await expect(page).toHaveURL(/\/browse\/extensions$/);
	await expect(page.getByRole('navigation', { name: 'Extensions' })).toBeVisible();
});

test('with no engine, SETTINGS has no 07 and no EXTENSIONS row', async ({ browser }, info) => {
	const { page } = await settings(browser, info, bare);
	await page.goto('/settings');
	await expect(page.locator('#s-devices')).toBeVisible();
	await expect(page.locator('#s-browse')).toHaveCount(0);
	await expect(page.locator('.row.extensions')).toHaveCount(0);
});

/**
 * The TV reaches it: the `tv` project's own Chromium (playwright.config.ts:
 * 960x540, no pointer and no hover, told through Blink's settings at launch),
 * launched here because the shared preview the `tv` project runs against has
 * no engine, so no 07. The arrows walk down SETTINGS until the row's link has
 * the focus, and Enter opens EXTENSIONS.
 */
test('a TV walks to the EXTENSIONS row with the arrows and opens it', async ({
	playwright
}, info) => {
	const tv = await playwright.chromium.launch({
		args: [...HOST_ARGS, '--blink-settings=availablePointerTypes=none,availableHoverTypes=none']
	});
	try {
		const context = await tv.newContext({
			storageState: info.project.use.storageState as string,
			baseURL: engine.base,
			viewport: { width: 960, height: 540 },
			deviceScaleFactor: 1
		});
		const page = await context.newPage();
		await page.goto('/settings?section=browse');
		await hydrated(page);
		expect(await page.evaluate(() => matchMedia('(pointer: none)').matches)).toBe(true);
		const link = page.locator('#s-browse .row.extensions a');
		await expect(link).toBeVisible();
		// The TV adds no key or token and imports no file, so those cells are not
		// drawn there and are not stops on the walk.
		for (const name of ['ADD KEY', 'ADD TOKEN'])
			await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
		await expect(page.getByRole('link', { name: /^CHOOSE A FILE/ })).toHaveCount(0);
		const onLink = () => link.evaluate((a) => a === document.activeElement);
		// A bounded walk: SETTINGS opened at 07 has a few stops before the row.
		for (let i = 0; i < 40 && !(await onLink()); i += 1) await page.keyboard.press('ArrowDown');
		expect(await onLink()).toBe(true);
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/browse\/extensions$/);

		// A key and two tokens saved: other cells, and a form and a question behind
		// them, none of them a TV's. Saved straight into this install's settings,
		// since SAVE asks the service first. The TV has no way to press what it does
		// not draw, so each is pressed by script, to see what a phone's press would
		// leave on it.
		const db = new Database(engine.db);
		try {
			const put = db.prepare(
				`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
			);
			for (const key of ['tmdb_key', 'ranobe_token', 'kumiko_token']) put.run(key, 'made-up-0000');
			put.run('kumiko_deck', 'made-up');
		} finally {
			db.close();
		}
		// The forms REPLACE opens are left out: `.pw-form` is set later in the sheet
		// than the rule, so one would be drawn. No press a TV has opens one.
		const kept = page.locator('.not-tv:not(.pw-form)');
		const drawn = () =>
			kept.evaluateAll((all) =>
				all
					.filter((n) => getComputedStyle(n).display !== 'none')
					.map((n) => (n.textContent ?? '').replace(/\s+/g, ' ').trim())
			);
		const press = (name: string) =>
			page
				.locator('button.not-tv', { hasText: new RegExp(`^\\s*${name}\\s*$`) })
				.evaluateAll((all) => all.forEach((n) => (n as HTMLElement).click()));
		await page.goto('/settings');
		await hydrated(page);
		await expect(kept.filter({ hasText: /^\s*REPLACE\s*$/ })).toHaveCount(3);
		await expect(kept.filter({ hasText: /^\s*REMOVE\s*$/ })).toHaveCount(3);
		expect(await drawn()).toEqual([]);
		await press('REPLACE');
		await expect(page.locator('form.pw-form.not-tv')).toHaveCount(3);
		expect(await drawn()).toEqual([]);
		await press('REMOVE');
		await expect(kept.filter({ hasText: /^\s*KEEP\s*$/ })).toHaveCount(3);
		await expect(page.locator('form.cell-form.not-tv')).toHaveCount(3);
		expect(await drawn()).toEqual([]);
	} finally {
		await tv.close();
	}
});

/**
 * SIGN OUT on a token install ends the pairing, and the band says what it
 * leaves: a browser that typed the token stays signed in until the token
 * changes (doc/SIGN-IN.md). The TV pairs with the six digits and checks in at
 * the tailnet host its cookie opens, as the app does, so DEVICES has its row.
 */
test('SIGN OUT on a token install says a sign-in made with the token stays in', async ({
	browser
}, info) => {
	const { page } = await settings(browser, info, door);
	await freshCode(page);
	const { code } = await tvCode(page);
	const tv = await request.newContext({ baseURL: door.base });
	const tvId = '5160a7e0-0000-4000-8000-00000000d00e';
	try {
		const paired = await tv.post('/pair/tv', {
			form: { code: code! },
			headers: { origin: door.base, accept: 'text/html' },
			maxRedirects: 0
		});
		expect(paired.status()).toBe(303);
		const synced = await tv.post('/api/devices/sync', {
			headers: { host: `tsundoku.test:${new URL(door.base).port}` },
			data: { id: tvId, kind: 'tv', settings: {}, register: true }
		});
		expect(synced.status(), await synced.text()).toBe(200);
	} finally {
		await tv.dispose();
	}

	await page.goto('/settings#s-devices');
	await hydrated(page);
	const devices = page.locator('#s-devices');
	const signOut = devices.getByRole('button', { name: 'SIGN OUT' });
	await expect(signOut).toHaveCount(1);
	await expect(devices.locator('.band')).toHaveCount(0);
	await signOut.click();
	await expect(signOut).toHaveCount(0);
	const band = devices.locator('.band');
	await expect(band.locator('.title')).toHaveText(/^SIGNED OUT · \S/);
	await expect(band).toContainText(
		'A BROWSER SIGNED IN WITH THE TOKEN STAYS IN UNTIL TSUNDOKU_TOKEN CHANGES · DOC/SIGN-IN.MD'
	);
	// The password's words and button are a friend's install's, never a token's.
	await expect(band).not.toContainText('PASSWORD');
	await expect(page.getByRole('button', { name: 'CHANGE PASSWORD' })).toHaveCount(0);
	// What it says is true: this browser, signed in with the token, is still in.
	await page.reload();
	await expect(page.getByText('08 — DEVICES').first()).toBeVisible();
	await expect(page).toHaveURL(/\/settings/);
	// The band was the action's answer, not the page's: a reload has none.
	await expect(devices.locator('.band')).toHaveCount(0);
});
