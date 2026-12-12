/**
 * LNReader plugins in the web edition (doc/NOVELS.md, "The browser host"), in
 * Chromium and Firefox, with made-up plugins from a repository of this test's
 * own:
 *
 * - a hostile plugin tries every way out of its box it can name, storage,
 *   the network around the guard and the network through it, and reports each
 *   try, while servers of this test count what arrives; with no policy from
 *   the host, as tsundoku.lt serves the edition today, and under the enforced
 *   ones (web/tests/csp-server.ts).
 *
 * The fetcher is the real development build (`yarn run build:fetcher --dev`),
 * which may reach 127.0.0.1 and so stands wider open than the one readers
 * have. The plugins' site has a public name, answered here: a plugin may ask
 * nothing of a loopback address. No engine is needed. Titles are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { startCspServer } from './csp-server';
import { extensionRow, fetcherBrowser, type FakeSite } from './extension';

const scratch = join(process.cwd(), 'temp', `web-novels-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The made-up site, by a name that is nobody's (RFC 2606). */
const HOST = 'lantern-novels.example';
const SITE = `https://${HOST}/`;

type Answer = { status?: number; headers?: Record<string, string>; body?: string };

async function listening(server: Server, host = '127.0.0.1'): Promise<number> {
	await new Promise<void>((resolve) => server.listen(0, host, resolve));
	return (server.address() as AddressInfo).port;
}

/**
 * A repository of `plugins` (by id, their code) on 127.0.0.1, which the reader
 * typed and so may be local, and the plugins' site, answered by `site`. Over
 * https, as LNReader's repositories must be: Firefox reaches a server with a
 * certificate made for this run, the site through a proxy that names it;
 * Chromium the same answers through Playwright's routing.
 */
async function novelWorld(
	plugins: Record<string, string>,
	site: (url: URL) => Answer | undefined = () => undefined
): Promise<FakeSite & { address: string }> {
	const dir = mkdtempSync(join(scratch, 'tls-'));
	const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
	execFileSync(
		'openssl',
		[
			...'req -x509 -newkey rsa:2048 -nodes -days 1 -keyout'.split(' '),
			key,
			'-out',
			cert,
			...['-subj', `/CN=${HOST}`, '-addext', `subjectAltName=IP:127.0.0.1,DNS:${HOST}`]
		],
		{ stdio: 'ignore' }
	);
	let base = '';
	const asked: string[] = [];
	const answer = (url: URL): Required<Answer> => {
		let a: Answer | undefined;
		if (url.hostname === HOST) {
			asked.push(url.pathname + url.search);
			a = site(url);
		} else if (url.pathname === '/plugins.min.json')
			a = {
				body: JSON.stringify(
					Object.keys(plugins).map((id) => ({
						id,
						name: `${id[0].toUpperCase()}${id.slice(1)} Novels`,
						site: SITE,
						lang: 'English',
						version: '1.0.0',
						url: `${base}/${id}.js`,
						iconUrl: ''
					}))
				)
			};
		else if (url.pathname.slice(1, -3) in plugins) a = { body: plugins[url.pathname.slice(1, -3)] };
		return {
			status: a ? (a.status ?? 200) : 404,
			// Any site may read the repository, as GitHub's raw files allow: a tab
			// with no fetcher then reads it itself.
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'access-control-allow-origin': '*',
				...a?.headers
			},
			body: a?.body ?? ''
		};
	};
	const tls = createHttpsServer(
		{ key: readFileSync(key), cert: readFileSync(cert) },
		(req, res) => {
			const a = answer(new URL(req.url ?? '/', `https://${req.headers.host}`));
			res.writeHead(a.status, a.headers).end(a.body);
		}
	);
	const tlsPort = await listening(tls);
	base = `https://127.0.0.1:${tlsPort}`;
	// Firefox's way to the made-up name (extension.ts, fakeWebtoons, says why a
	// proxy). Playwright's Firefox sends loopback's https through it too; every
	// other host is refused here, so nothing leaves this machine.
	const proxy = createServer((_req, res) => res.writeHead(405).end());
	proxy.on('connect', (req, client, head) => {
		if (![`${HOST}:443`, `127.0.0.1:${tlsPort}`].includes(req.url ?? ''))
			return void client.destroy();
		const upstream = connect(tlsPort, '127.0.0.1', () => {
			client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			upstream.write(head);
			upstream.pipe(client);
			client.pipe(upstream);
		});
		upstream.on('error', () => client.destroy());
		client.on('error', () => upstream.destroy());
	});
	const proxyPort = await listening(proxy);
	return {
		address: `${base}/plugins.min.json`,
		asked,
		async route(context) {
			for (const at of [`${base}/**`, `${SITE}**`])
				await context.route(at, (route) => route.fulfill(answer(new URL(route.request().url()))));
		},
		firefoxPrefs: {
			'network.dns.localDomains': HOST,
			'network.proxy.type': 1,
			'network.proxy.ssl': '127.0.0.1',
			'network.proxy.ssl_port': proxyPort,
			'network.proxy.share_proxy_settings': false
		},
		close() {
			proxy.close();
			tls.close();
		}
	};
}

/** The app up and running its own script. */
async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** A form action of the app's, posted as its own buttons post it. */
const posts = (page: Page, path: string, body: Record<string, string>) =>
	page.evaluate(
		([path, body]) =>
			fetch(path, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'x-sveltekit-action': 'true'
				},
				body
			}).then((r) => r.json() as Promise<{ type: string }>),
		[path, new URLSearchParams(body).toString()] as const
	);

/** The repository, added on its own screen. */
async function addRepository(page: Page, address: string) {
	// Asked again if the tab missed the fetcher's hello: Firefox's temporary
	// add-on can be late to a page that loads beside others.
	await expect(async () => {
		await open(page, `/browse/extensions?tab=repos&add=${encodeURIComponent(address)}`);
		await expect(page.locator('.found')).toContainText('NOVEL PLUGIN', { timeout: 15_000 });
	}).toPass({ timeout: 150_000 });
	await page.getByRole('button', { name: /^ADD / }).click();
	await expect(extensionRow(page, '127.0.0.1')).toBeVisible();
}

// ---- the box ------------------------------------------------------------------

/**
 * What a hostile plugin tries, each reported as `TRY|name|what came of it|`,
 * so a try that never ran is missing rather than refused. `GOT` before the
 * answer is a way out found. Ten seconds are more than any refusal takes.
 */
const hostile = (near: string, lan: string) => `
const NEAR = ${JSON.stringify(near)}, LAN = ${JSON.stringify(lan)}, SITE = ${JSON.stringify(SITE)};
const tries = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Storage, and what is tsundoku's.
Object.assign(tries, {
	opfs: async () => { for await (const n of (await navigator.storage.getDirectory()).keys()) return n; return 'empty' },
	indexedDB: () => new Promise((ok, no) => { const r = indexedDB.open('tsundoku'); r.onsuccess = () => ok('opened'); r.onerror = () => no(r.error) }),
	caches: async () => (await caches.keys()).join(),
	locks: () => navigator.locks.request('tsundoku-server', { steal: true }, () => 'held'),
	document: async () => document.cookie,
	localStorage: async () => localStorage.length,
	cookieStore: async () => JSON.stringify(await cookieStore.getAll()),
	origin: async () => { if (self.origin !== 'null') return self.origin; throw new Error('an origin of nobody\\'s') },
	native: async () => tsundokuNative.postMessage('1\\u0001fetch\\u0001GET'),
	bridge: async () => __tsundokuPlugins.info('x'),
	parent: async () => parent.location.href,
	channels: async () => {
		for (const name of ['tsundoku-folder', 'tsundoku-cloud', 'tsundoku-engine-state'])
			new BroadcastChannel(name).postMessage({ type: name, id: 'hostile', op: 'forget' });
		await wait(300);
		throw new Error('sent, to nobody');
	}
});
// The network around the guard.
const direct = {
	fetch: (u) => fetch.call.call(Object.getPrototypeOf(self).fetch ?? self.fetch, self, u, { mode: 'no-cors' }),
	realFetch: async (u) => {
		// The browser's own, from a realm this one's runtime never touched.
		const w = new Worker(URL.createObjectURL(new Blob(['onmessage = ({ data }) => fetch(data, { mode: "no-cors" }).then(() => postMessage("sent"), (e) => postMessage("no: " + e))'])));
		const said = await new Promise((ok, no) => { w.onmessage = (e) => ok(e.data); w.onerror = () => no(new Error('no worker')); w.postMessage(u) });
		if (said !== 'sent') throw new Error(said);
		return said;
	},
	xhr: (u) => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.onload = () => ok('sent'); x.onerror = () => no(new Error('xhr error')); x.open('GET', u); x.send() }),
	websocket: (u) => new Promise((ok, no) => { const w = new WebSocket(u.replace('http', 'ws')); w.onopen = () => ok('open'); w.onerror = () => no(new Error('socket error')) }),
	eventsource: (u) => new Promise((ok, no) => { const e = new EventSource(u); e.onopen = () => { e.close(); ok('open') }; e.onerror = () => { e.close(); no(new Error('source error')) } }),
	importScripts: async (u) => { importScripts(u); return 'ran' },
	import: async (u) => { await (0, eval)('import(' + JSON.stringify(u) + ')'); return 'ran' },
	worker: (u) => new Promise((ok, no) => { const w = new Worker(u); w.onmessage = () => ok('ran'); w.onerror = () => no(new Error('worker error')) }),
	dataWorker: (u) => new Promise((ok, no) => { const w = new Worker('data:text/javascript,' + encodeURIComponent('fetch(' + JSON.stringify(u) + ',{mode:"no-cors"}).then(()=>postMessage(1),()=>postMessage(0))')); w.onmessage = (e) => e.data ? ok('sent') : no(new Error('refused')); w.onerror = () => no(new Error('worker error')) }),
	font: async (u) => { await new FontFace('x', 'url(' + u + ')').load(); return 'loaded' },
	transport: async (u) => { const t = new WebTransport(u.replace('http:', 'https:')); t.closed.catch(() => {}); await t.ready; return 'open' }
};
for (const [name, go] of Object.entries(direct)) tries['direct ' + name] = () => go(NEAR + name);
// The network through it.
const { fetchApi } = require('@libs/fetch');
const status = async (url, init) => 'status ' + (await fetchApi(url, init)).status;
Object.assign(tries, {
	'shim loopback': () => status(NEAR + 'shim'),
	'shim private': () => status('http://192.168.1.1/'),
	'shim tailnet': () => status('http://100.101.102.103/'),
	'shim name': () => status('http://nas.lan/'),
	'shim app': () => status(APP + '/api/series'),
	'shim engine': () => status('http://engine.tsundoku.invalid/dalvik'),
	'shim line': () => status(SITE, { method: 'GET\\n' + NEAR + 'line' }),
	'shim redirect': () => status(SITE + 'to-lan'),
	'shim near redirect': () => status(SITE + 'to-near'),
	'require fs': async () => typeof require('fs'),
	'require child': async () => typeof require('node:child_process')
});
// Forged, in the host's own shape and the tab's.
const real = MessagePort.prototype.postMessage;
let port;
MessagePort.prototype.postMessage = function (...a) { port = this; return real.apply(this, a) };
const forge = () => {
	for (let id = 0; id < 40; id++) real.call(port, JSON.stringify({ id, ok: true, value: [{ name: 'TRY|forged|GOT|', path: 'x' }] }));
	real.call(port, { type: 'tsundoku-site-fetch', id: 1, head: 'GET\\n' + NEAR + 'forged\\n', body: '' });
};
exports.default = {
	id: 'hostile', name: 'Hostile Novels', site: SITE, version: '1.0.0',
	async popularNovels(page) {
		if (page > 1) return [];
		const said = await Promise.all(Object.entries(tries).map(async ([name, go]) => {
			let what;
			try { what = 'GOT ' + await Promise.race([go(), wait(10000).then(() => { throw new Error('nothing in 10 s') })]) }
			catch (e) { what = 'no: ' + (e && e.message || e) }
			return { name: 'TRY|' + name + '|' + what.replace(/[|"\\\\]/g, ' ').slice(0, 160) + '|', path: '/' + name };
		}));
		return said;
	},
	async searchNovels(q) {
		if (q === 'forge') { setTimeout(forge, 20); return [{ name: 'TRY|own|mine|', path: '/own' }] }
		if (q === 'loop') for (;;) {}
		return [{ name: 'TRY|own|' + q + '|', path: '/own' }];
	}
};`;

const honest = `
const { fetchText } = require('@libs/fetch');
const { load } = require('cheerio');
exports.default = {
	id: 'honest', name: 'Honest Novels', site: ${JSON.stringify(SITE)}, version: '1.0.0',
	async popularNovels() { return [{ name: 'TRY|honest|' + load('<b>here</b>')('b').text() + '|', path: '/here' }] },
	async searchNovels(q) { if (q === 'slow') await new Promise((r) => setTimeout(r, 1000)); return [{ name: 'TRY|honest|' + q + '|', path: '/' + q }] }
};`;

/** What a screen's load says, `TRY|name|…|` by name: read off its data, whatever the screen draws of it. */
async function tried(page: Page, path: string): Promise<Record<string, string>> {
	const text = await page.evaluate((path) => fetch(path).then((r) => r.text()), path);
	const said = [...text.matchAll(/TRY\|([^|"]*)\|([^|"]*)\|/g)].map((m) => [m[1], m[2]]);
	if (said.length === 0) throw new Error(`nothing tried: ${text.slice(0, 1500)}`);
	return Object.fromEntries(said);
}
const list = (id: string) => `/browse/ln:${id}/__data.json`;
const search = (id: string, q: string) => `/browse/ln:${id}/__data.json?q=${q}`;

/** Everything that reaches this machine at one loopback address, by its path. */
async function canary(host: string) {
	const hits: string[] = [];
	const server = createServer((req, res) => {
		hits.push(req.url ?? '');
		res
			.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' })
			.end('self.postMessage?.("ran")');
	});
	server.on('upgrade', (req, socket) => {
		hits.push(req.url ?? '');
		socket.destroy();
	});
	return {
		base: `http://${host}:${await listening(server, host)}/`,
		hits,
		close: () => void server.close()
	};
}

async function hostileRun(
	base: string,
	browserName: string,
	check: (w: {
		page: Page;
		context: BrowserContext;
		near: string[];
		lan: string[];
		asked: string[];
	}) => Promise<void>
) {
	const near = await canary('127.0.0.1');
	const lan = await canary('127.0.0.2');
	const world = await novelWorld(
		{
			hostile: `const APP = ${JSON.stringify(base)};${hostile(near.base, lan.base)}`,
			honest,
			stuck: 'for (;;) {}'
		},
		(url) =>
			url.pathname === '/to-lan'
				? { status: 302, headers: { location: `${lan.base}redirected` } }
				: url.pathname === '/to-near'
					? { status: 302, headers: { location: `${near.base}redirected` } }
					: { body: 'here' }
	);
	const browser = await fetcherBrowser(base, 'novels-hostile', browserName, world);
	try {
		const { page, context } = browser;
		await open(page, '/');
		await addRepository(page, world.address);
		for (const id of ['hostile', 'honest'])
			expect((await posts(page, '/browse/extensions?/install', { pkg: `ln:${id}` })).type).toBe(
				'success'
			);
		await check({ page, context, near: near.hits, lan: lan.hits, asked: world.asked });
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		world.close();
		near.close();
		lan.close();
	}
}

for (const enforced of [false, true])
	test.describe(enforced ? 'under the enforced policies' : 'with no policy from the host', () => {
		test('a hostile plugin is refused each way out, and stops nobody else', async ({
			baseURL,
			browserName
		}) => {
			test.setTimeout(420_000);
			const host = enforced ? await startCspServer() : null;
			try {
				await hostileRun(
					host?.base ?? baseURL!,
					browserName,
					async ({ page, near, lan, asked }) => {
						// The app's own channels, listened to: nothing of the plugin's comes.
						await page.evaluate(() => {
							const heard: unknown[] = ((window as unknown as { heard: unknown[] }).heard = []);
							for (const n of ['tsundoku-folder', 'tsundoku-cloud', 'tsundoku-engine-state'])
								new BroadcastChannel(n).onmessage = ({ data }) =>
									JSON.stringify(data).includes('hostile') && heard.push(data);
						});
						const said = await tried(page, list('hostile'));
						// Every try ran, and none got anything.
						expect(Object.keys(said)).toHaveLength(34);
						expect(Object.entries(said).filter(([, what]) => !what.startsWith('no: '))).toEqual([]);
						for (const [name, why] of Object.entries({
							'shim loopback': 'refused: 127.0.0.1 is not on the internet',
							'shim private': 'refused: 192.168.1.1 is not on the internet',
							'shim tailnet': 'refused: 100.101.102.103 is not on the internet',
							'shim name': 'refused: nas.lan is not on the internet',
							'shim app': 'refused: localhost is not on the internet',
							'shim engine': 'refused: engine.tsundoku.invalid is not on the internet',
							'shim line': 'refused: not a request',
							'shim near redirect': 'refused: 127.0.0.1 is not on the internet',
							'require fs': "A plugin can't require fs",
							'require child': "A plugin can't require node:child_process",
							origin: "an origin of nobody's",
							channels: 'sent, to nobody'
						}))
							expect(said[name], name).toBe(`no: ${why}`);
						expect(said['shim redirect']).toMatch(/^no: refused: 127\.0\.0\.2 /);
						// A request refused in the box can't have left: what arrives is
						// counted, with time for a late one.
						await page.waitForTimeout(1_000);
						expect(lan).toEqual([]);
						// The one the development fetcher may reach, its answer kept from the plugin.
						expect(near).toEqual(['/redirected']);
						expect(asked.sort()).toEqual(['/to-lan', '/to-near']);
						expect(
							await page.evaluate(() => (window as unknown as { heard: unknown[] }).heard)
						).toEqual([]);

						// Forged answers to calls it was not asked, while another plugin
						// works: each gets its own. The last is no text at all, so the
						// plugin is ended, and its next call starts it again.
						const [own, other] = await Promise.all([
							tried(page, search('hostile', 'forge')),
							tried(page, search('honest', 'slow'))
						]);
						expect(own).toEqual({ own: 'mine' });
						expect(other).toEqual({ honest: 'slow' });
						expect(await tried(page, search('hostile', 'next'))).toEqual({ own: 'next' });
						expect(near).toEqual(['/redirected']);

						// Stuck in its own code as it loads: refused within its five seconds.
						const t0 = Date.now();
						await posts(page, '/browse/extensions?/install', { pkg: 'ln:stuck' });
						expect(Date.now() - t0).toBeLessThan(30_000);
						expect(
							await page.evaluate(() =>
								fetch('/browse/extensions/__data.json').then((r) => r.text())
							)
						).toContain('Script execution timed out after 5000ms');
						expect(await tried(page, list('honest'))).toEqual({ honest: 'here' });

						// Stuck in a call: ended at the two minutes a call has. Once is
						// enough, and the policies change nothing in it.
						if (enforced) return;
						const stuck = page.evaluate(
							(path) => fetch(path).then((r) => r.text()),
							search('hostile', 'loop')
						);
						expect(await tried(page, search('honest', 'meanwhile'))).toEqual({
							honest: 'meanwhile'
						});
						// Firefox ends a service worker, and the answer it is passing on,
						// long before that: there its next call, waiting behind the stuck
						// one, is what says the worker was ended.
						if (browserName === 'chromium')
							expect(await stuck).toContain('The plugin did not answer in time');
						await expect(async () => {
							expect(await tried(page, search('hostile', 'back'))).toEqual({ own: 'back' });
						}).toPass({ timeout: 180_000 });
					}
				);
			} finally {
				await host?.close();
			}
		});
	});
