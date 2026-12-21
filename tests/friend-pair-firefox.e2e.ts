import { expect, test } from './fixtures';
import {
	devices,
	type APIRequestContext,
	type Browser,
	type BrowserContextOptions,
	type Page
} from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { connect, createServer as tcpServer, type AddressInfo, type Socket } from 'node:net';
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeLogin, writeLogin } from '../src/lib/server/login.ts';
import { FRIEND_HOME, FRIEND_PORT } from './friend-world';

/**
 * A pairing link opened by a real browser (doc/WIFI.md, "Signing in
 * over Wi-Fi"): the friend's phone, Firefox for Android, saw the tab "opening
 * and closing". The pair route is not a no-op on a second GET (it redeems the
 * code once and sends a repeat to `/login?pair=used`), so every request the
 * computer sees is logged and counted, and so is every main-frame
 * navigation the browser commits.
 *
 * What sees the requests: a logging relay on the computer's own home
 * address, in front of the friend install's real Wi-Fi listener. It records
 * each connection's first bytes (a TLS ClientHello is an https attempt, which
 * it passes on to the plain-http listener untouched, so the browser meets
 * exactly the refusal it would meet there) and each plain request's method,
 * path and answer. The Host is rewritten to the listener's own, which the
 * DNS-rebinding guard requires; the redirects are relative, so nothing else
 * needs rewriting.
 *
 * Firefox, in the friend project's Chromium run, as
 * tests/browse-player-pip-firefox.e2e.ts does, by `test.use` per describe:
 * Playwright's own Firefox profile turns HTTPS-First off
 * (`pref("dom.security.https_first", false)` in its playwright.cfg), so the
 * cases name the prefs: as Playwright ships it, HTTPS-First on with
 * Firefox's own defaults for the rest, and HTTPS-First on with its two
 * exemptions turned off (local addresses, custom ports). Then a Chromium
 * phone (Pixel 7 emulation). In the friend
 * project, whose one worker runs its files in order, so WI-FI is switched on
 * here and off again before friend-wifi.e2e.ts expects it off, and every
 * phone paired here is signed out again.
 */
test.describe.configure({ mode: 'serial' });

const local = `http://localhost:${FRIEND_PORT}`;
type Wifi = { on: boolean; phone: string | null; code: { url: string; state: string } | null };

/** A fresh code through the computer's own NEW CODE (POST /api/wifi), and the phone's address. */
async function freshCode(request: APIRequestContext): Promise<{ phone: string; code: string }> {
	const r = await request.post(`${local}/api/wifi`, { data: { action: 'code' } });
	expect(r.ok()).toBe(true);
	const w = (await r.json()) as Wifi;
	expect(w.code?.state).toBe('live');
	return { phone: w.phone!, code: new URL(w.code!.url).pathname };
}

type Relay = { origin: string; seen: string[]; close(): Promise<void> };

/** The logging relay, on the listener's own address and a port from the OS. */
async function relay(target: URL): Promise<Relay> {
	const seen: string[] = [];
	const sockets = new Set<Socket>();
	const plain = httpServer((req, res) => {
		const paired = /tsundoku_paired/.test(req.headers.cookie ?? '') ? ' +paired-cookie' : '';
		const asked = `${req.method} ${req.url}${paired}`;
		const up = httpRequest(
			{
				host: target.hostname,
				port: Number(target.port),
				method: req.method,
				path: req.url,
				headers: { ...req.headers, host: target.host }
			},
			(r) => {
				const to = r.headers.location ? ` ${r.headers.location}` : '';
				seen.push(`${asked} -> ${r.statusCode}${to}`);
				res.writeHead(r.statusCode ?? 502, r.headers);
				r.pipe(res);
			}
		);
		up.on('error', () => {
			seen.push(`${asked} -> relay error`);
			res.destroy();
		});
		req.pipe(up);
	});
	const tcp = tcpServer((sock) => {
		sockets.add(sock);
		sock.on('close', () => sockets.delete(sock));
		sock.on('error', () => sock.destroy());
		sock.once('data', (first) => {
			if (first[0] === 0x16) {
				// A TLS record: the browser tried https on this port first.
				seen.push('TLS ClientHello (https attempt)');
				const up = connect(Number(target.port), target.hostname);
				sockets.add(up);
				up.on('close', () => sockets.delete(up));
				up.on('error', () => sock.destroy());
				up.write(first);
				sock.pipe(up).pipe(sock);
				return;
			}
			sock.pause();
			sock.unshift(first);
			plain.emit('connection', sock);
			sock.resume();
		});
	});
	await new Promise<void>((ok) => tcp.listen(0, target.hostname, ok));
	const port = (tcp.address() as { port: number }).port;
	return {
		origin: `http://${target.hostname}:${port}`,
		seen,
		close: () =>
			new Promise<void>((ok) => {
				for (const s of sockets) s.destroy();
				tcp.close(() => ok());
			})
	};
}

/**
 * Opens a pair link the way a scanned code does, a new tab with nothing in
 * its jar, and returns the main-frame URLs it committed and the requests the
 * computer saw. The window after the welcome screen is the one measured wait:
 * Firefox's HTTPS-First sends its plain-http fallback on a 3000 ms timer
 * (`dom.security.https_only_fire_http_request_background_timer_ms`), so a
 * reload it caused would land inside 4 s of the page settling.
 */
async function openPairLink(
	browser: Browser,
	request: APIRequestContext,
	options: BrowserContextOptions = {}
) {
	const { phone, code } = await freshCode(request);
	const r = await relay(new URL(phone));
	const ctx = await browser.newContext({
		viewport: { width: 412, height: 915 },
		locale: 'en-US',
		...options,
		storageState: { cookies: [], origins: [] }
	});
	const tab = await ctx.newPage();
	const at = (u: string) => new URL(u).pathname + new URL(u).search;
	// Document requests the tab made (each one a load the person sees), and
	// every URL the main frame committed, same-document history entries included.
	const documents: string[] = [];
	const navigations: string[] = [];
	tab.on('request', (q) => {
		if (q.isNavigationRequest() && q.frame() === tab.mainFrame()) documents.push(at(q.url()));
	});
	tab.on('framenavigated', (f) => {
		if (f === tab.mainFrame()) navigations.push(at(f.url()));
	});
	try {
		await tab.goto(`${r.origin}${code}`);
		await expect(tab).toHaveURL(/\/welcome$/);
		await expect(tab.locator('main.welcome h1')).toBeVisible();
		// `load`, not `networkidle`: with HTTPS-First on, Firefox's own https try
		// at the plain-http port is a TLS hello the relay passes on untouched,
		// and the listener waits on it for good, so the network never goes idle
		// (a 90 s timeout). The 4 s after it are the measurement.
		await tab.waitForLoadState('load');
		await tab.waitForTimeout(4000);
		const secure = await tab.evaluate(() => ({
			secureContext: window.isSecureContext,
			serviceWorker: 'serviceWorker' in navigator,
			// The one document load the tab made, and how it was made.
			loads: performance
				.getEntriesByType('navigation')
				.map((n) => (n as PerformanceNavigationTiming).type)
		}));
		// Signed in: the library answers this tab, not the sign-in page.
		const library = await ctx.request.get(`${r.origin}/`, { maxRedirects: 0 });
		return {
			tab,
			documents,
			navigations,
			seen: [...r.seen],
			secure,
			libraryStatus: library.status(),
			finalUrl: tab.url(),
			done: async () => {
				await ctx.close();
				await r.close();
			}
		};
	} catch (e) {
		await ctx.close();
		await r.close();
		throw e;
	}
}

/** What the measurement asserts, and prints so the notes quote the run, not an expectation. */
function judge(label: string, m: Awaited<ReturnType<typeof openPairLink>>) {
	console.log(`[pair-firefox] ${label}: document requests ${JSON.stringify(m.documents)}`);
	console.log(`[pair-firefox] ${label}: main-frame commits ${JSON.stringify(m.navigations)}`);
	// The assets are the page's own; the requests that matter are the rest.
	const asset = /^GET \/(_app|icons|favicon|manifest)/;
	const assets = m.seen.filter((l) => asset.test(l));
	for (const line of m.seen.filter((l) => !asset.test(l)))
		console.log(`[pair-firefox] ${label}: seen ${line}`);
	console.log(
		`[pair-firefox] ${label}: seen ${assets.length} asset requests, ${assets.filter((l) => !/-> 200$/.test(l)).length} not 200`
	);
	console.log(`[pair-firefox] ${label}: ${JSON.stringify(m.secure)}, library ${m.libraryStatus}`);
	// The link is asked for once, and only once: a second GET would be a redeem of a used code.
	expect(m.seen.filter((l) => /^GET \/pair\//.test(l))).toHaveLength(1);
	// One navigation: the link, its one redirect, the welcome screen. No reload,
	// no bounce, no second document. A same-document commit (SvelteKit's own
	// history.replaceState as it starts, which Firefox reports as a frame
	// navigation, and so does Chromium) is not a load.
	expect(m.documents).toEqual([
		new URL(m.seen.find((l) => /^GET \/pair\//.test(l))!.split(' ')[1], 'http://x').pathname,
		'/welcome'
	]);
	expect(new Set(m.navigations)).toEqual(new Set(['/welcome']));
	expect(
		m.seen.filter((l) => /^(GET|POST) \/(login|pair)/.test(l) && !/-> 303 \/welcome$/.test(l))
	).toHaveLength(0);
	// Plain http over a home address: no service worker to reload or hand off the tab.
	expect(m.secure).toEqual({
		secureContext: false,
		serviceWorker: false,
		loads: ['navigate']
	});
	expect(m.libraryStatus).toBe(200);
}

test.beforeAll(async ({ request }) => {
	writeLogin(FRIEND_HOME, makeLogin(null));
	const r = await request.post(`${local}/api/wifi`, { data: { action: 'on' } });
	expect(r.ok()).toBe(true);
	await expect
		.poll(async () => ((await (await request.get(`${local}/api/wifi`)).json()) as Wifi).phone, {
			timeout: 15_000
		})
		.toMatch(/^http:\/\//);
});

test.afterAll(async ({ browser, request }) => {
	// Every phone paired here off again, through the computer's own SIGN OUT,
	// then WI-FI off: friend-wifi.e2e.ts starts from OFF with no paired row.
	const page: Page = await browser.newPage({ storageState: { cookies: [], origins: [] } });
	try {
		await page.goto(`${local}/settings#s-devices`);
		const out = page.getByRole('button', { name: 'SIGN OUT' });
		for (let n = await out.count(); n > 0; n = await out.count()) {
			await out.first().click();
			await expect(out).toHaveCount(n - 1);
		}
	} finally {
		await page.close();
		await request.post(`${local}/api/wifi`, { data: { action: 'off' } });
	}
});

/**
 * A friend's install of this case's own, served as tests/friend-setup.ts
 * serves the shared one (scripts/serve.ts, local mode, no password), on a
 * port from the OS with its own database: 04 counts every phone that has
 * checked in, DEVICES has no button that forgets one, and the shared install
 * has had phones by the time this runs again (`--repeat-each`, or another
 * file's). Stopped and removed after the case, by its own handle.
 */
async function ownInstall() {
	const port = await new Promise<number>((ok, no) => {
		const probe = tcpServer();
		probe.once('error', no);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => ok(port));
		});
	});
	const db = join(tmpdir(), `tsundoku-e2e-start-pair-${port}.sqlite`);
	const home = `${db}.home`;
	rmSync(db, { force: true });
	rmSync(home, { recursive: true, force: true });
	mkdirSync(join(home, 'library'), { recursive: true });
	writeLogin(home, makeLogin(null));
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: db, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const server = spawn(
		process.execPath,
		['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'scripts/serve.ts'],
		{
			env: {
				...process.env,
				TSUNDOKU_LOGIN: 'password',
				TSUNDOKU_SERVE: 'local',
				// The "phone" is this machine on its own home address.
				TSUNDOKU_LAN_SELF_REACHES: '1',
				TSUNDOKU_SNAPSHOT: 'off',
				TSUNDOKU_PROJECT_ENV: 'off',
				PORT: String(port),
				TSUNDOKU_TOKEN: '',
				TSUNDOKU_UPDATES: 'off',
				DATABASE_PATH: db,
				TSUNDOKU_HOME: home,
				LIBRARY_ROOT: join(home, 'library'),
				BACKUP_DIR: join(home, 'backups'),
				ENGINE_URL: 'http://127.0.0.1:1',
				TSUNDOKU_ANILIST: 'off'
			},
			stdio: 'ignore'
		}
	);
	const base = `http://localhost:${port}`;
	const stop = () => {
		server.kill();
		rmSync(db, { force: true });
		rmSync(home, { recursive: true, force: true });
	};
	for (let i = 0; i < 120; i++) {
		try {
			const r = await fetch(`${base}/manifest.webmanifest`);
			if (r.ok && ((await r.json()) as { short_name?: string }).short_name === 'tsundoku')
				return { base, stop };
		} catch {
			// Not up yet.
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	stop();
	throw new Error(`the install on ${port} never answered`);
}

/**
 * GET STARTED's 04 on the computer, open while a phone pairs
 * (doc/ONBOARDING.md, "What ticks a step without a reload"). Pairing writes
 * the `paired_devices` row 04 counts (`/pair/<code>`, `addPaired`), so the
 * server has it at once; what kept the friend's 04 open was the list itself,
 * read by the layout's load, which nothing reran. The phone is paired through
 * the real link over the real Wi-Fi listener, never a row written by hand,
 * and the computer's page is never reloaded: it asks by itself.
 */
test("a phone paired over Wi-Fi ticks 04 on the computer's open GET STARTED, without a reload", async ({
	page,
	browser,
	request
}) => {
	test.setTimeout(90_000);
	const at = await ownInstall();
	try {
		const on = await request.post(`${at.base}/api/wifi`, { data: { action: 'on' } });
		expect(on.ok()).toBe(true);
		let w: Wifi | null = null;
		await expect
			.poll(
				async () => (w = (await (await request.get(`${at.base}/api/wifi`)).json()) as Wifi).phone,
				{
					timeout: 15_000
				}
			)
			.toMatch(/^http:\/\//);
		await page.goto(`${at.base}/start`);
		const four = page.locator('.step[data-step="phone"]');
		await expect(four).toBeVisible();
		await expect(four).not.toHaveClass(/\bdone\b/);
		const reloads: string[] = [];
		page.on('request', (q) => {
			if (q.isNavigationRequest() && q.frame() === page.mainFrame()) reloads.push(q.url());
		});

		const ctx = await browser.newContext({
			...devices['Pixel 7'],
			storageState: { cookies: [], origins: [] }
		});
		try {
			const tab = await ctx.newPage();
			await tab.goto(w!.code!.url);
			await expect(tab).toHaveURL(/\/welcome$/);
			// Within one 5 s ask and its answer, with room for a loaded box.
			await expect(four).toHaveClass(/\bdone\b/, { timeout: 15_000 });
			await expect(four).toContainText('Done · a phone or tablet reads here', {
				ignoreCase: true
			});
			expect(reloads).toEqual([]);
		} finally {
			await ctx.close();
		}
	} finally {
		at.stop();
	}
});

type Launch = { name: string; browser: 'firefox' | 'chromium'; prefs?: Record<string, boolean> };

/**
 * Each browser launched by the case itself, through the `playwright` fixture:
 * a `browserName` or `launchOptions` in a describe would force a worker of its
 * own, which Playwright refuses there.
 */
const LAUNCHES: { launch: Launch; options?: BrowserContextOptions; title: string }[] = [
	{
		title: 'Firefox as Playwright ships it (HTTPS-First off): the link lands once, signed in',
		launch: { name: 'firefox, https_first off', browser: 'firefox' }
	},
	{
		title:
			'Firefox with HTTPS-First on and its own exemptions as they are, in Portuguese: the link lands once, signed in',
		launch: {
			name: 'firefox, https_first on',
			browser: 'firefox',
			prefs: { 'dom.security.https_first': true }
		},
		options: { locale: 'pt-BR' }
	},
	{
		title:
			'Firefox with HTTPS-First on and its local-address and custom-port exemptions off: the link still lands once',
		launch: {
			name: 'firefox, https_first on, no exemptions',
			browser: 'firefox',
			prefs: {
				'dom.security.https_first': true,
				'dom.security.https_first_for_local_addresses': true,
				'dom.security.https_first_for_custom_ports': true
			}
		}
	},
	{
		title: 'Chromium as a Pixel 7: the link lands once, signed in',
		launch: { name: 'chromium pixel 7', browser: 'chromium' },
		// Its context options, as Playwright's documentation spreads a device.
		options: devices['Pixel 7']
	}
];

for (const { title, launch, options } of LAUNCHES)
	test(title, async ({ playwright, request }) => {
		// A browser of its own launched, networkidle, then the measured 4 s:
		// 18 s alone, and past the default 30 s under a full run's load.
		test.setTimeout(90_000);
		const browser = await playwright[launch.browser].launch(
			launch.prefs ? { firefoxUserPrefs: launch.prefs } : {}
		);
		try {
			const m = await openPairLink(browser, request, options);
			try {
				judge(launch.name, m);
			} finally {
				await m.done();
			}
		} finally {
			await browser.close();
		}
	});

/**
 * The control: the relay does see an https attempt when Firefox makes one.
 * HTTPS-Only mode (a setting Firefox for Android offers, off by default)
 * with local addresses included sends a TLS ClientHello to the plain-http
 * port and, with nothing to fall back to without a press, shows its own
 * error page: the link is never asked for over http, so the code stays live.
 * Without this case, "no ClientHello" above could mean the relay is blind.
 */
test('the relay sees an https attempt: Firefox in HTTPS-Only mode never asks for the link over http', async ({
	playwright,
	request
}) => {
	const browser = await playwright.firefox.launch({
		firefoxUserPrefs: {
			'dom.security.https_only_mode': true,
			'dom.security.https_only_mode.upgrade_local': true
		}
	});
	const { phone, code } = await freshCode(request);
	const r = await relay(new URL(phone));
	try {
		const tab = await browser.newPage();
		await tab.goto(`${r.origin}${code}`).catch(() => undefined);
		await expect.poll(() => r.seen.some((l) => l.startsWith('TLS ClientHello'))).toBe(true);
		await tab.waitForLoadState('load').catch(() => undefined);
		for (const line of r.seen) console.log(`[pair-firefox] firefox, https_only: seen ${line}`);
		console.log(`[pair-firefox] firefox, https_only: tab at ${tab.url()}`);
		expect(r.seen.filter((l) => /^GET \/pair\//.test(l))).toHaveLength(0);
		const w = (await (await request.get(`${local}/api/wifi`)).json()) as Wifi;
		expect(w.code?.state).toBe('live');
	} finally {
		await browser.close();
		await r.close();
	}
});
