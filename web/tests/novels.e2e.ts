/**
 * LNReader plugins in the web edition (doc/NOVELS.md, "The browser host"), in
 * Chromium and Firefox, with made-up plugins from a repository of this test's
 * own:
 *
 * - a hostile plugin tries every way out of its box it can name, storage,
 *   the network around the guard and the network through it, and reports each
 *   try, while servers of this test count what arrives; with no policy from
 *   the host, as tsundoku.lt serves the edition today, and under the enforced
 *   ones (web/tests/csp-server.ts);
 * - a reader's walk with an honest one: installed, browsed, read in the text
 *   reader, added, and there after a reload; then updated and put back,
 *   searched, refreshed, used from a second tab, and removed;
 * - a plugin that fails as it loads, whose preview must not end the start;
 * - a site that answers with its browser check, a tab with no fetcher, and the
 *   phone's own library, its app stood in for.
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
import sharp from 'sharp';
import { decodeHead, encodeAnswer } from '../engine-frame.js';
import { startCspServer } from './csp-server';
import { extensionRow, fetcherBrowser, type FakeSite } from './extension';

const scratch = join(process.cwd(), 'temp', `web-novels-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The made-up site, by a name that is nobody's (RFC 2606). */
const HOST = 'lantern-novels.example';
const SITE = `https://${HOST}/`;

type Answer = { status?: number; headers?: Record<string, string>; body?: string | Buffer };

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
): Promise<FakeSite & { address: string; answer: (url: URL) => Required<Answer> }> {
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
						// As its own code says, so a case updates a plugin by its code alone.
						version: /version = "([\d.]+)"/.exec(plugins[id])?.[1] ?? '1.0.0',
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
		answer,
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
						// The stuck answer ends with the call's own words in both browsers:
						// the leader's `awake` keeps the service worker passing it on alive
						// past Firefox's 30 s (doc/WEB-EDITION.md, "Kept awake while it
						// answers"). Its next call, waiting behind the stuck one, is what
						// says the worker was ended.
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

// ---- a reader's walk -----------------------------------------------------------

/** What the made-up site holds, changed by a case as a site changes. */
type Shelf = { chapters: number; checked: boolean; moved: boolean };
const WORDS = ['tide', 'lamp', 'harbour', 'letter', 'comet'];
const CHECK = '<html><head><title>Just a moment...</title></head><body>__cf_chl_opt</body></html>';
const PICTURE = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#357' } })
	.png()
	.toBuffer();

/**
 * The made-up site's pages. Where the site has `moved`, a chapter's address
 * redirects to another folder, and its picture is relative to where it ended,
 * as on sites that renumber. Chromium's answers come through Playwright's
 * routing, which answers no request a redirect makes, so there it has not.
 */
const lanternSite =
	(shelf: Shelf) =>
	(url: URL): Answer | undefined => {
		const path = url.pathname;
		if (path.endsWith('.png'))
			return path === '/cover.png' ||
				path === (shelf.moved ? '/read/comet/moon.png' : '/c/moon.png')
				? { headers: { 'content-type': 'image/png' }, body: PICTURE }
				: undefined;
		if (shelf.checked) return { status: 403, body: CHECK };
		const listed = `<div class="n"><a href="/novel/paper-comet"><img src="${SITE}cover.png">Paper Comet</a></div>`;
		if (path === '/list')
			return { body: url.searchParams.get('page') === '1' ? listed : '<p>no more</p>' };
		if (path === '/search')
			return { body: /comet/i.test(url.searchParams.get('q') ?? '') ? listed : '<p>none</p>' };
		if (path === '/novel/paper-comet')
			return {
				body: `<h1>Paper Comet</h1><i class="by">A. Writer</i><ol>${Array.from(
					{ length: shelf.chapters },
					(_, i) => `<li><a href="/c/${i + 1}">Chapter ${i + 1}: The ${WORDS[i]}</a></li>`
				).join('')}</ol>`
			};
		const asked = /^\/c\/(\d+)$/.exec(path);
		if (asked && shelf.moved)
			return { status: 302, headers: { location: `/read/comet/${asked[1]}` } };
		const n = shelf.moved ? /^\/read\/comet\/(\d+)$/.exec(path) : asked;
		if (n)
			return {
				body: `<div id="text"><p>The ${WORDS[Number(n[1]) - 1]} came in at night. (${n[1]})</p><p><img src="moon.png"></p><script>track()</script></div>`
			};
	};

/** A plugin as LNReader's are built: cheerio over what fetchText brought. */
const lantern = (version: string, name = 'Lantern Novels') => `
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
var cheerio_1 = require("cheerio");
var fetch_1 = require("@libs/fetch");
var novelStatus_1 = require("@libs/novelStatus");
function Lantern() { this.id = "lantern"; this.name = ${JSON.stringify(name)}; this.site = ${JSON.stringify(SITE)}; this.version = "${version}"; }
Lantern.prototype.list = async function (path) {
	var $ = (0, cheerio_1.load)(await (0, fetch_1.fetchText)(this.site + path));
	return $(".n a").map(function (_, a) { return { name: $(a).text(), path: $(a).attr("href"), cover: $(a).find("img").attr("src") } }).get();
};
Lantern.prototype.popularNovels = function (page) { return this.list("list?page=" + page) };
Lantern.prototype.searchNovels = function (q, page) { return page > 1 ? [] : this.list("search?q=" + encodeURIComponent(q)) };
Lantern.prototype.parseNovel = async function (path) {
	var html = await (0, fetch_1.fetchText)(new URL(path, this.site).href);
	var $ = (0, cheerio_1.load)(html);
	return { path: path, name: $("h1").text(), author: $(".by").text(), status: novelStatus_1.NovelStatus.Ongoing,
		chapters: $("li a").map(function (i, a) { return { name: $(a).text(), path: $(a).attr("href"), chapterNumber: i + 1 } }).get() };
};
Lantern.prototype.parseChapter = async function (path) {
	return (0, cheerio_1.load)(await (0, fetch_1.fetchText)(new URL(path, this.site).href))("#text").html() || "";
};
exports.default = new Lantern();`;

const tile = (page: Page) => page.locator('.grid .tile', { hasText: 'Paper Comet' });
/** A chapter's row on the series screen, by its title. */
const chapter = (page: Page, title: string) => page.locator('[id^="entry-"]', { hasText: title });
const NOVEL = `/downloads/source/ln:lantern~${Buffer.from('/novel/paper-comet').toString('base64url')}`;

/** INSTALL in AVAILABLE, pressed as a reader does. */
async function install(page: Page) {
	await open(page, '/browse/extensions?tab=available&kind=novels');
	const row = extensionRow(page, 'Lantern Novels');
	await row.getByRole('button', { name: 'INSTALL' }).click();
	await expect(row).toContainText('INSTALLED ✓', { timeout: 60_000 });
}

/** The chapter on screen: its own text and its picture, and nothing of the site's page. */
async function reads(page: Page, n: number) {
	await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 60_000 });
	const text = page.locator('.blocks');
	await expect(text).toContainText(`The ${WORDS[n - 1]} came in at night. (${n})`, {
		timeout: 60_000
	});
	await expect(text).not.toContainText('track()');
	await expect
		.poll(() =>
			text
				.locator('img')
				.first()
				.evaluate((i) => (i as HTMLImageElement).naturalWidth)
		)
		.toBe(60);
}

test('a plugin is installed, browsed, opened, read and added, and the series is there after a reload', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const world = await novelWorld(
		{ lantern: lantern('1.0.0') },
		lanternSite({ chapters: 3, checked: false, moved: browserName === 'firefox' })
	);
	const browser = await fetcherBrowser(baseURL, 'novels-walk', browserName, world);
	try {
		const { page } = browser;
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await install(page);
		await expect(page.locator('[data-not-yet]')).toHaveCount(0);

		// INSTALLED lists it as any other, and its page its novels.
		await open(page, '/browse/extensions');
		const row = extensionRow(page, 'Lantern Novels');
		await expect(row).toContainText('1 SOURCE');
		await expect(row).not.toContainText('SELF-HOSTED');
		await open(page, '/browse/ln:lantern');
		await expect(tile(page)).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('[data-not-yet]')).toHaveCount(0);

		// The preview, and its first chapter, read before anything is added.
		await tile(page).click();
		await expect(page.getByRole('heading', { name: 'Paper Comet' })).toBeVisible();
		await expect(page.locator('.list .head')).toContainText('3');
		await expect(page.locator('[data-not-yet="novels"]')).toHaveCount(0);
		await page.locator('.cta-go .cta').click();
		await reads(page, 1);
		expect(world.asked).toContain(
			browserName === 'firefox' ? '/read/comet/moon.png' : '/c/moon.png'
		);

		// A whole load of the preview, then ADD.
		await open(page, NOVEL);
		await page.getByRole('button', { name: /^\+ ADD/ }).click();
		await expect(page).toHaveURL(/\/series\/\d+/);
		const series = new URL(page.url()).pathname;
		await page.reload();
		await open(page, series);
		await expect(page.getByRole('heading', { name: 'Paper Comet' }).first()).toBeVisible();
		await chapter(page, 'The lamp').locator('.entry-btn').click();
		await reads(page, 2);
		// The chapter itself loaded whole: a start whose first screen waits on a plugin.
		await page.reload();
		await reads(page, 2);
		await open(page, '/?shelf=all');
		await expect(page.locator('.grid .tile:visible', { hasText: 'Paper Comet' })).toBeVisible();
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		world.close();
	}
});

test('what a reader does with a plugin later: update, back, search, refresh, a second tab, remove', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	const shelf = { chapters: 3, checked: false, moved: false };
	const plugins = { lantern: lantern('1.0.0') };
	const world = await novelWorld(plugins, lanternSite(shelf));
	const browser = await fetcherBrowser(baseURL, 'novels-later', browserName, world);
	try {
		const { page, context } = browser;
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await install(page);
		const row = extensionRow(page, 'Lantern Novels');

		// A newer version in the repository: UPDATE, then BACK TO.
		plugins.lantern = lantern('1.0.1');
		expect((await posts(page, '/browse/extensions?/check', {})).type).toBe('success');
		await open(page, '/browse/extensions');
		await row.getByRole('button', { name: 'UPDATE', exact: true }).click();
		await expect(row.getByRole('button', { name: 'BACK TO 1.0.0' })).toBeVisible();
		await row.getByRole('button', { name: 'BACK TO 1.0.0' }).click();
		await expect(row.getByRole('button', { name: 'UPDATE', exact: true })).toBeVisible();

		// SEARCH THE SOURCES, from a tab that does not lead: the first one's host answers.
		await open(page, NOVEL);
		await page.getByRole('button', { name: /^\+ ADD/ }).click();
		await expect(page).toHaveURL(/\/series\/\d+/);
		const series = new URL(page.url()).pathname;
		const second = await context.newPage();
		second.setDefaultTimeout(60_000);
		await open(second, '/downloads/search?q=comet');
		await expect(second.locator('a.hit', { hasText: 'Paper Comet' })).toContainText('IN LIBRARY');
		await open(second, '/browse/ln:lantern?q=comet');
		await expect(tile(second)).toBeVisible({ timeout: 60_000 });
		expect(await second.locator('iframe').count()).toBe(0);
		expect(await page.locator('iframe').count()).toBe(1);

		// REFRESH brings the chapter the site has since.
		shelf.chapters = 4;
		await open(second, series);
		await expect(chapter(second, 'The harbour')).toBeVisible();
		await expect(chapter(second, 'The letter')).toHaveCount(0);
		await second.locator('.panel-col').getByRole('button', { name: 'REFRESH' }).click();
		await expect(chapter(second, 'The letter')).toBeVisible({ timeout: 60_000 });

		// The tab that led closes: the other takes over, with a box of its own.
		await page.close();
		await expect(async () => {
			await open(second, '/browse/ln:lantern');
			await expect(tile(second)).toBeVisible({ timeout: 20_000 });
		}).toPass({ timeout: 120_000 });
		expect(await second.locator('iframe').count()).toBe(1);

		// REMOVE: gone, its series kept.
		await open(second, '/browse/extensions?remove=ln:lantern');
		await second
			.getByRole('button', { name: /^REMOVE/ })
			.last()
			.click();
		await expect(extensionRow(second, 'Lantern Novels')).toHaveCount(0);
		await open(second, series);
		await expect(second.getByRole('heading', { name: 'Paper Comet' }).first()).toBeVisible();
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		world.close();
	}
});

/**
 * A preview whose source failed, on a tab that still works: the start was not
 * taken for a broken one (web/boot.js, `handOver`), which ends the library's
 * worker while the app draws on. `open()` can't tell: it waits for the mark
 * that comes just before. So the mark is read again once the failure is drawn,
 * and then the library is asked, by a link and with no other load.
 */
async function failsAlone(page: Page) {
	await expect(page.locator('.preview')).toContainText('THE SOURCE DID NOT ANSWER');
	// A refusal nobody waited for is reported a task later; a start it broke says so at once.
	await page.waitForTimeout(500);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready');
	await page.evaluate(() => ((window as unknown as { same: boolean }).same = true));
	await page.locator('a[href="/browse"]:visible').first().click();
	await expect(page).toHaveURL(/\/browse$/, { timeout: 15_000 });
	// Its source's row, a link only while its plugin loads.
	await expect(page.locator('.screen').getByText('Lantern Novels').first()).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
}

test('a plugin that fails as it loads: its preview, loaded whole, says so and the library still answers', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const world = await novelWorld({ lantern: 'throw new Error("broken");' });
	const browser = await fetcherBrowser(baseURL, 'novels-broken', browserName, world);
	try {
		const { page } = browser;
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await posts(page, '/browse/extensions?/install', { pkg: 'ln:lantern' });
		await open(page, '/browse/extensions');
		await expect(extensionRow(page, 'Lantern Novels')).toContainText('FAILED TO LOAD · BROKEN');
		// The failure races the page's first draw, so once is not enough.
		for (let i = 0; i < 4; i++) {
			await open(page, NOVEL);
			await failsAlone(page);
		}
		// The reason is kept for whoever reads the log.
		expect(browser.report()).toContain('No installed plugin has this source');
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		world.close();
	}
});

test('a site that answers with its browser check says what to do, and TRY AGAIN works once it is passed', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const shelf = { chapters: 3, checked: true, moved: false };
	const world = await novelWorld({ lantern: lantern('1.0.0') }, lanternSite(shelf));
	const browser = await fetcherBrowser(baseURL, 'novels-check', browserName, world);
	try {
		const { page } = browser;
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await install(page);
		await open(page, '/browse/ln:lantern');
		const screen = page.locator('.screen');
		await expect(screen).toContainText(
			`${HOST.toUpperCase()} ASKS FOR A BROWSER CHECK: OPEN IT IN A TAB, PASS IT, THEN TRY AGAIN`,
			{ timeout: 60_000 }
		);
		// What the self-hosted app's solver can do is not offered here.
		await expect(screen).not.toContainText('SOLVES THE CHECK');

		// Its preview by a whole load while it fails: the tab still starts.
		await open(page, NOVEL);
		await failsAlone(page);

		await open(page, '/browse/ln:lantern');
		const again = page.getByRole('link', { name: /TRY AGAIN/ });
		await expect(again).toBeVisible({ timeout: 60_000 });
		shelf.checked = false;
		await again.click();
		await expect(tile(page)).toBeVisible({ timeout: 60_000 });

		// The same failure reached by a link from the list, by back and by forward.
		shelf.checked = true;
		const failed = page.locator('.preview', { hasText: 'THE SOURCE DID NOT ANSWER' });
		await tile(page).click();
		await expect(failed).toBeVisible();
		await page.goBack();
		await expect(page).toHaveURL(/\/browse\/ln:lantern/);
		await page.goForward();
		await expect(failed).toBeVisible();
		await failsAlone(page);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		world.close();
	}
});

test('with no fetcher a source says it needs one, and its site is not asked by the browser', async ({
	context,
	page
}) => {
	test.setTimeout(300_000);
	const world = await novelWorld(
		{ lantern: lantern('1.0.0') },
		lanternSite({ chapters: 3, checked: false, moved: false })
	);
	try {
		// A repository that allows any site to read it, as GitHub's raw files do.
		await world.route(context);
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await install(page);
		await open(page, '/browse/ln:lantern');
		await expect(page.locator('.screen')).toContainText(
			'A NOVEL SOURCE IS READ THROUGH THE TSUNDOKU FETCHER, AND THIS BROWSER HAS NONE',
			{ timeout: 60_000 }
		);
		expect(world.asked).toEqual([]);
	} finally {
		world.close();
	}
});

/**
 * THIS PHONE, as far as a browser can stand in for it: the app's native side
 * answered by this test, as local-start.e2e.ts does. It differs from the app
 * in what matters most: the app's HTTP client refuses a private address when
 * asked to (NativeFetch.kt, PublicAddressTest.kt), and this one refuses
 * nothing, so what is held here is that it is asked. Chromium only, as the
 * app's WebView is one.
 */
test('on the phone: installed and read through the app’s own client, each request marked', async ({
	context,
	page,
	browserName
}) => {
	test.skip(browserName !== 'chromium', "the phone app's WebView is a Chromium");
	test.setTimeout(300_000);
	const shelf = { chapters: 3, checked: false, moved: true };
	const world = await novelWorld({ lantern: lantern('1.0.0') }, lanternSite(shelf));
	const heads: { url: URL; headers: Map<string, string> }[] = [];
	try {
		await context.exposeFunction('__appFetch', (head: string) => {
			const { url, headers } = decodeHead(head);
			let at = new URL(url);
			heads.push({ url: at, headers: new Map(headers.map(([k, v]) => [k.toLowerCase(), v])) });
			let a = world.answer(at);
			// Redirects are the client's to follow, as OkHttp's and the app's own are.
			while (a.status === 302) a = world.answer((at = new URL(a.headers.location, at)));
			const moved: [string, string][] = at.href === url ? [] : [['X-Tsundoku-Final-Url', at.href]];
			return encodeAnswer(
				a.status,
				[...Object.entries(a.headers), ...moved],
				new Uint8Array(Buffer.from(a.body))
			);
		});
		await context.addInitScript(() => {
			const SEP = '\u0001';
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const [id, op, ...args] = text.split(SEP);
					const reply = (answer: string) => port.onmessage?.({ data: id + SEP + answer });
					const ask = (window as unknown as { __appFetch(h: string): Promise<string> }).__appFetch;
					if (op === 'fetch') void ask(args[0]).then(reply);
					else reply('ERR no engine in this test');
				}
			};
			// The app gives it to its own origin's main frame alone.
			if (window === top) (window as unknown as { tsundokuNative: unknown }).tsundokuNative = port;
		});
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await addRepository(page, world.address);
		await install(page);
		await open(page, '/browse/ln:lantern');
		await expect(tile(page)).toBeVisible({ timeout: 60_000 });
		await tile(page).click();
		await page.locator('.cta-go .cta').click();
		await reads(page, 1);

		const marked = (h: (typeof heads)[number]) => h.headers.get('x-tsundoku-public') === '1';
		const plugin = heads.filter((h) => h.url.hostname === HOST && !h.url.pathname.endsWith('.png'));
		expect(plugin.length).toBeGreaterThan(2);
		expect(plugin.every(marked)).toBe(true);
		expect(plugin.every((h) => /Android/.test(h.headers.get('user-agent') ?? ''))).toBe(true);
		// The repository the reader typed may be on their own network.
		const typed = heads.filter((h) => h.url.hostname === '127.0.0.1');
		expect(typed.length).toBeGreaterThan(1);
		expect(typed.some(marked)).toBe(false);

		shelf.checked = true;
		await open(page, '/browse/ln:lantern?q=moth');
		await expect(page.locator('.screen')).toContainText("CAN'T BE PASSED ON THIS PHONE YET", {
			timeout: 60_000
		});
	} finally {
		world.close();
	}
});
