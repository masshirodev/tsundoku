/**
 * The browser's host for LNReader plugins (web/plugin-host.js,
 * web/plugin-worker.js; doc/NOVELS.md, "The browser host"). The runtime is the
 * build's own bundle, run in a real worker that can be ended: Node's
 * worker_threads stands in for the browser's Worker, and `box` below for
 * web/plugin-frame.html. What only a browser has, the box's policy and its
 * origin of nobody's, is web/tests/novels.e2e.ts'.
 *
 * The shims are copies of the self-hosted host's, so one plugin runs through
 * both here and the answers are compared.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { NovelHost } from '$lib/server/novels/host';
import { isRefusedCheck } from '../../src/routes/browse/[source]/refused-check';
import { pluginRuntime } from '../../web/adapter.js';
import { USER_AGENT, checkWords, isCheck, pluginHost } from '../../web/plugin-host.js';
import { RefusedRequest } from '../../web/site-fetch.js';

type Deps = Parameters<typeof pluginHost>[0];
type Fetch = Deps['fetch'];

let runtime = '';
let site: Server;
let base = '';
const store = mkdtempSync(join(tmpdir(), 'tsundoku-plugin-host-'));

/** A browser worker's global, as far as the runtime asks for it. */
const PRELUDE = `
	const { parentPort } = require('node:worker_threads');
	globalThis.self = globalThis;
	globalThis.addEventListener = () => {};
	process.on('unhandledRejection', () => {});
	parentPort.once('message', ({ port }) => globalThis.onmessage({ ports: [port] }));
	require = undefined;
`;

const workers = new Set<Worker>();
/** web/plugin-frame.html, in Node. `made` counts the workers it started. */
function box() {
	const made: number[] = [];
	const ended: number[] = [];
	const open = (control: MessagePort) => {
		const mine = new Map<number, Worker>();
		control.onmessage = ({ data, ports }: MessageEvent) => {
			if (data.do === 'end') {
				ended.push(data.key);
				void mine.get(data.key)?.terminate();
			} else {
				made.push(data.key);
				const w = new Worker(`${PRELUDE}${data.source}`, { eval: true });
				workers.add(w);
				mine.set(data.key, w);
				w.on('error', () => {});
				const port = ports[0] as unknown as import('node:worker_threads').MessagePort;
				w.postMessage({ port }, [port]);
			}
		};
		control.postMessage({ said: 'ready' });
	};
	return { open, made, ended };
}

const nothing: Fetch = async () => {
	throw new Error('nothing is asked in this test');
};

/** The site of this file, asked as it stands: the door's own rules are site-fetch.spec.ts'. */
const straight: Fetch = async ({ method, url, headers, body }) => {
	const sent = body ? Buffer.from(String(body), 'base64') : undefined;
	const res = await fetch(String(url), {
		method: String(method),
		headers: headers as [string, string][],
		body: sent
	});
	return {
		status: res.status,
		headers: [...res.headers] as [string, string][],
		body: new Uint8Array(await res.arrayBuffer()),
		url: res.url
	};
};

let hosts: { stop(): void }[] = [];
function host(code: Record<string, string>, deps: Partial<Deps> = {}) {
	const b = box();
	const h = pluginHost({
		open: b.open,
		runtime: async () => runtime,
		read: (file) => code[file],
		fetch: nothing,
		...deps
	});
	hosts.push(h);
	return { h, ...b };
}

/** A plugin of methods written out, in the shape LNReader's are built to. */
const plugin = (methods: string, top = '') =>
	`${top}; exports.default = { id: 'p', name: 'Lantern', site: 'https://novels.example/', version: '1.0.0', ${methods} };`;

beforeAll(async () => {
	runtime = await pluginRuntime();
	site = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://x');
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			const body = Buffer.concat(chunks);
			if (url.pathname === '/moved') return void res.writeHead(302, { location: '/at/last' }).end();
			if (url.pathname === '/missing') return void res.writeHead(404).end('no');
			if (url.pathname === '/echo') return void res.writeHead(200).end(body);
			if (url.pathname === '/said')
				return void res
					.writeHead(200, { 'content-type': 'application/json' })
					.end(
						JSON.stringify({ type: req.headers['content-type'] ?? '', body: body.toString('utf8') })
					);
			if (url.pathname === '/latin') return void res.writeHead(200).end(Buffer.from([0xe9]));
			res.writeHead(200, { 'content-type': 'text/html' }).end(`<p>${url.pathname}</p>`);
		});
	});
	await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
	base = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
}, 60_000);

afterEach(async () => {
	for (const h of hosts) h.stop();
	hosts = [];
	for (const w of workers) await w.terminate();
	workers.clear();
});
afterAll(() => {
	site.close();
	rmSync(store, { recursive: true, force: true });
});

describe('one plugin through both hosts', () => {
	let self: NovelHost;
	beforeAll(() => {
		self = new NovelHost({ store, allow: [new URL(base).host] });
	});
	afterAll(() => self.stop());

	/** The same file's answer to the same call, from each. */
	async function both(name: string, code: string, method = 'searchNovels', args: unknown[] = []) {
		const file = join(store, `${name}.js`);
		writeFileSync(file, code);
		const { h } = host({ [file]: code }, { fetch: straight });
		const settle = (p: Promise<unknown>) =>
			p.then(
				(value) => ({ value }),
				(e: Error) => ({ error: e.message })
			);
		return {
			node: await settle(self.call(file, method, args)),
			browser: await settle(h.call(file, method, args))
		};
	}

	it('lends the same things by the same names', async () => {
		const r = await both(
			'lent',
			plugin(`searchNovels: async () => {
				const shape = (v, deep) => v === null || (typeof v !== 'object' && typeof v !== 'function') ? v
					: typeof v === 'function' ? 'function'
					: deep ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k], deep - 1)]))
					: typeof v;
				const out = {};
				for (const n of ['@libs/fetch', '@libs/storage', '@libs/novelStatus', '@libs/defaultCover',
					'@libs/filterInputs', '@libs/isAbsoluteUrl', '@libs/pluginError', '@libs/aes', 'dayjs', 'htmlparser2'])
					out[n] = shape(require(n), 2);
				// cheerio's browser build leaves out what reads files and streams.
				const cheerio = require('cheerio');
				out.cheerio = ['load', 'contains', 'merge'].map((k) => typeof cheerio[k]);
				out.globals = ['fetch', 'setTimeout', 'clearInterval', 'URL', 'URLSearchParams', 'TextDecoder',
					'Headers', 'FormData', 'AbortController', 'atob', 'Buffer', 'console'].map((k) => typeof globalThis[k]);
				return out;
			}`)
		);
		expect(r.browser).toEqual(r.node);
		expect(Object.keys((r.node as { value: object }).value)).toHaveLength(12);
	});

	it('answers alike: pages parsed, dates, ciphers, errors, filters, storage', async () => {
		const r = await both(
			'used',
			plugin(`searchNovels: async () => {
				const E = require('@libs/pluginError');
				const caught = (fn) => { try { return fn() } catch (e) { return [e.name, e.code, e.message, e.status, e.url, E.isPluginError(e)] } };
				const res = (status, url) => ({ ok: status < 400, status, url });
				const { storage } = require('@libs/storage');
				storage.set('a', 1); storage.set('old', 2, Date.now() - 1);
				const $ = require('cheerio').load('<ul><li>one<li class=b>two</ul>');
				const text = [];
				const parser = new (require('htmlparser2').Parser)({ ontext: (t) => text.push(t) });
				parser.write('<p>a &amp; b</p>'); parser.end();
				const { gcm } = require('@libs/aes');
				return {
					codes: E.PluginError,
					thrown: [401, 403, 404, 418, 429, 500, 503].map((s) => caught(() => E.checkResponse(res(s, 'https://a.example/x')))),
					search: caught(() => E.checkResponse(res(404), { search: true }).status),
					missing: caught(() => E.checkResponse(res(404), { notFoundCode: E.PluginError.NovelNotFound })),
					challenge: ['Just a moment...', 'A Novel', 'Attention Required! | Cloudflare'].map((t) =>
						caught(() => E.assertNoChallenge('<title>' + t + '</title>', 'https://a.example', 'https://a.example/b'))),
					elsewhere: E.isChallengeHtml('<title>x</title>', 'https://a.example', 'https://b.example'),
					store: caught(() => E.assertNoChallenge('', '', 'https://play.google.com/x')),
					stored: [storage.get('a'), storage.get('old') ?? 'gone', storage.getAllKeys()],
					cheerio: [$('li').length, $('.b').text()],
					text,
					dayjs: require('dayjs')('2026-10-28').add(1, 'day').format('YYYY-MM-DD'),
					aes: Buffer.from(gcm(new Uint8Array(16), new Uint8Array(12)).encrypt(new Uint8Array([1, 2]))).toString('hex'),
					absolute: ['/a', 'https://a', '//a'].map(require('@libs/isAbsoluteUrl').isUrlAbsolute),
					cover: require('@libs/defaultCover').defaultCover,
					status: require('@libs/novelStatus').NovelStatus,
					filters: require('@libs/filterInputs').FilterTypes
				};
			}`)
		);
		expect(r.browser).toEqual(r.node);
		const said = (r.node as { value: { cheerio: unknown; thrown: unknown[][] } }).value;
		expect(said.cheerio).toEqual([2, 'two']);
		expect(said.thrown[1][1]).toBe('Cloudflare is blocking requests. Try again later.');
	});

	it('fetches alike: text, its encoding, a file, a form, a redirect’s end, a failure', async () => {
		const r = await both(
			'fetches',
			plugin(`searchNovels: async (base) => {
				const { fetchApi, fetchText, fetchFile, fetchProto } = require('@libs/fetch');
				const form = new FormData(); form.append('q', 'a b');
				const moved = await fetchApi(base + 'moved');
				const own = await fetchApi(base + 'a b');
				const said = async (body, headers) => (await fetchApi(base + 'said', { method: 'POST', body, headers })).json();
				const sentForm = await said(form);
				return {
					text: await fetchText(base + 'x'),
					latin: await fetchText(base + 'latin', undefined, 'latin1'),
					file: await fetchFile(base + 'latin'),
					missing: [await fetchText(base + 'missing'), await fetchFile(base + 'missing')],
					moved: [moved.status, new URL(moved.url).pathname, await moved.clone().text()],
					own: new URL(own.url).pathname,
					params: await said(new URLSearchParams({ q: 'a b' })),
					json: await said('{}', { 'Content-Type': 'application/json' }),
					plain: await said('x'),
					form: [sentForm.type.replace(/boundary=.*/, ''), sentForm.body.includes('name="q"')],
					proto: await fetchProto({ proto: 'syntax = "proto3"; message M { string a = 1; }', requestType: 'M',
						requestData: { a: 'lantern' }, responseType: 'M' }, base + 'echo')
				};
			}`),
			'searchNovels',
			[base]
		);
		expect(r.browser).toEqual(r.node);
		expect(r.node).toMatchObject({
			value: {
				proto: { a: 'lantern' },
				file: '6Q==',
				latin: 'é',
				moved: [200, '/at/last', '<p>/at/last</p>']
			}
		});
	});

	it('gives the filters’ own values to a list asked with none', async () => {
		const code =
			plugin(`filters: { sort: { type: 'Picker', label: 'Sort', value: 'new', options: [] } },
			popularNovels: async (page, opts) => ({ page, opts })`);
		const r = await both('filters', code, 'popularNovels', [2, { showLatestNovels: 1 }]);
		expect(r.browser).toEqual(r.node);
		expect(r.node).toEqual({
			value: {
				page: 2,
				opts: { showLatestNovels: true, filters: { sort: { type: 'Picker', value: 'new' } } }
			}
		});
	});

	it.each([
		['an unknown require', `searchNovels: async () => require('fs')`, 'searchNovels'],
		['a name every object has', `searchNovels: async () => require('toString')`, 'searchNovels'],
		['a method nobody has', `searchNovels: async () => []`, 'noSuch'],
		['pages it lacks', `searchNovels: async () => []`, 'parsePage'],
		[
			'an error of its own',
			`searchNovels: async () => { throw new Error('closed') }`,
			'searchNovels'
		],
		[
			'a refused site behind an empty list',
			`searchNovels: async (b) => { await require('@libs/fetch').fetchText(b + 'missing'); return [] }`,
			'searchNovels'
		]
	])('refuses in the same words: %s', async (name, methods, method) => {
		const r = await both(name.replace(/\W/g, '-'), plugin(methods), method, [base]);
		// The Node host finds `toString` on its list of libraries, and calls it.
		if (name === 'a name every object has')
			expect(r.browser).toEqual({ error: "A plugin can't require toString" });
		else {
			expect(r.browser).toHaveProperty('error');
			expect(r.browser).toEqual(r.node);
		}
	});

	it('keeps the copied section whole: each shim’s text is the Node host’s', () => {
		const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
		// From `class Storage` to the end of pluginError, without the types the
		// browser's copy has in comments of its own.
		const section = (text: string) => {
			const from = text.indexOf('class Storage {');
			const to = text.indexOf('isPluginError\n\t};\n})();', from);
			expect(from).toBeGreaterThan(0);
			expect(to).toBeGreaterThan(from);
			return text
				.slice(from, to)
				.replace(/\/\*\*[\s\S]*?\*\//g, '')
				.replace(/\s+/g, ' ');
		};
		expect(section(read('web/plugin-worker.js'))).toBe(
			section(read('src/lib/server/novels/plugin-host.cjs'))
		);
	});
});

describe('the clocks, kept outside the worker', () => {
	it('ends a plugin whose code loops while loading, and the others answer', async () => {
		const { h, made } = host(
			{ loop: 'for (;;) {}', good: plugin(`searchNovels: async () => ['ok']`) },
			{ limits: { loadMs: 400 } }
		);
		const loop = h.info('loop');
		await expect(h.call('good', 'searchNovels', [])).resolves.toEqual(['ok']);
		await expect(loop).rejects.toThrow('Script execution timed out after 400ms');
		// And is tried afresh, not remembered as ended.
		await expect(h.info('loop')).rejects.toThrow('timed out');
		expect(made).toHaveLength(3);
	});

	it('ends one that loops in a call; its own next call runs in a new worker', async () => {
		const { h, ended } = host({
			a: plugin(`searchNovels: async (q) => { if (q === 'loop') for (;;) {} return [q] }`),
			b: plugin(`searchNovels: async () => ['b']`)
		});
		await h.info('b');
		const stuck = h.call('a', 'searchNovels', ['loop'], 300);
		const queued = h.call('a', 'searchNovels', ['after'], 5_000);
		await expect(h.call('b', 'searchNovels', [])).resolves.toEqual(['b']);
		await expect(stuck).rejects.toThrow('The plugin did not answer in time');
		await expect(queued).resolves.toEqual(['after']);
		expect(ended).toHaveLength(1);
	});

	it('starts a call’s clock when it is sent, not while it waits behind another', async () => {
		const { h } = host({
			a: plugin(`searchNovels: (ms) => new Promise((r) => setTimeout(() => r([ms]), ms))`)
		});
		await h.info('a');
		const all = [300, 301, 302].map((ms) => h.call('a', 'searchNovels', [ms], 700));
		await expect(Promise.all(all)).resolves.toEqual([[300], [301], [302]]);
	});

	it('gives a request up at its limit, and says so for an empty answer', async () => {
		const { h } = host(
			{
				a: plugin(
					`searchNovels: async () => { await require('@libs/fetch').fetchText('https://novels.example/'); return [] }`
				)
			},
			{ fetch: () => new Promise(() => {}), limits: { requestMs: 100 } }
		);
		await expect(h.call('a', 'searchNovels', [])).rejects.toThrow(
			'novels.example did not answer (no answer in 0.1 s)'
		);
	});

	it('a box that never opens fails the call, and the next call has a new one', async () => {
		const real = box();
		let opened = 0;
		const { h } = host(
			{ a: plugin(`searchNovels: async () => ['ok']`) },
			{
				open: (port) => {
					if (opened++ > 0) real.open(port);
				},
				limits: { boxMs: 150 }
			}
		);
		await expect(h.info('a')).rejects.toThrow('The page novel sources run in did not open');
		await expect(h.call('a', 'searchNovels', [])).resolves.toEqual(['ok']);
	});

	it('a runtime that never arrives fails the call, and is asked for again', async () => {
		let asked = 0;
		const { h } = host(
			{ a: plugin(`searchNovels: async () => ['ok']`) },
			{
				runtime: () => (asked++ ? Promise.resolve(runtime) : new Promise<string>(() => {})),
				limits: { boxMs: 1_000 }
			}
		);
		await expect(h.info('a')).rejects.toThrow('What novel sources run on did not load');
		await expect(h.call('a', 'searchNovels', [])).resolves.toEqual(['ok']);
	});

	it('a runtime that does not start fails the call, not the ones after', async () => {
		let text = 'throw new Error("no")';
		const { h } = host(
			{ a: plugin(`searchNovels: async () => ['ok']`) },
			// The second call starts a real worker inside this limit, so it has to
			// hold on a busy machine: at 300 ms a push failed here three times.
			{ runtime: async () => text, limits: { upMs: 3_000 } }
		);
		await expect(h.info('a')).rejects.toThrow('The plugin host did not start');
		text = runtime;
		await expect(h.call('a', 'searchNovels', [])).resolves.toEqual(['ok']);
	}, 20_000);
});

describe('how many run', () => {
	it('keeps a worker between calls, ends it once idle, and starts it again', async () => {
		const { h, made, ended } = host(
			{ a: plugin(`searchNovels: async () => [(globalThis.n = (globalThis.n ?? 0) + 1)]`) },
			{ limits: { idleMs: 200 } }
		);
		expect(await h.call('a', 'searchNovels', [])).toEqual([1]);
		expect(await h.call('a', 'searchNovels', [])).toEqual([2]);
		await vi.waitFor(() => expect(ended).toHaveLength(1), { timeout: 3_000 });
		expect(await h.call('a', 'searchNovels', [])).toEqual([1]);
		expect(made).toHaveLength(2);
	});

	it('past the most it keeps, the one that rested longest goes, never one at work', async () => {
		const code = plugin(
			`searchNovels: (ms) => new Promise((r) => setTimeout(() => r(['ok']), ms))`
		);
		const { h, ended } = host({ a: code, b: code, c: code, d: code }, { limits: { live: 2 } });
		const busy = h.call('a', 'searchNovels', [2_000]);
		await h.info('b');
		await h.info('c');
		expect(ended).toHaveLength(1);
		const c = h.call('c', 'searchNovels', [1_000]);
		// Both at work: one more than the limit, and nobody's call is lost.
		await h.info('d');
		await expect(Promise.all([busy, c])).resolves.toEqual([['ok'], ['ok']]);
	});

	it('stop() fails what one plugin was asked, running and waiting, and leaves the rest', async () => {
		const slow = plugin(
			`searchNovels: (ms) => new Promise((r) => setTimeout(() => r(['ok']), ms))`
		);
		const { h } = host({ a: slow, b: slow });
		await Promise.all([h.info('a'), h.info('b')]);
		const running = h.call('a', 'searchNovels', [5_000]);
		const waiting = h.call('a', 'searchNovels', [1]);
		const other = h.call('b', 'searchNovels', [300]);
		const said = Promise.allSettled([running, waiting]);
		await new Promise((r) => setTimeout(r, 50));
		h.stop('a');
		for (const s of await said)
			expect(s).toMatchObject({ reason: { message: 'The plugin host stopped' } });
		await expect(other).resolves.toEqual(['ok']);
		await expect(h.call('a', 'searchNovels', [1])).resolves.toEqual(['ok']);
	});
});

describe('a worker’s word', () => {
	// Plugin code can reach the port by changing what every port inherits.
	const grab = `const real = MessagePort.prototype.postMessage; let port;
		MessagePort.prototype.postMessage = function (...a) { port = this; return real.apply(this, a) };
		const forge = (m) => real.call(port, typeof m === 'string' ? m : JSON.stringify(m));`;

	it('an answer to a call nobody made is nothing, and so is a second one', async () => {
		const { h } = host({
			a: plugin(
				`searchNovels: async (q) => { for (const id of [0, -1, 999, null, 'x']) forge({ id, ok: true, value: ['forged'] }); forge('not json'); forge('null'); forge({ up: true }); forge({ loaded: true }); return [q] }`,
				grab
			),
			b: plugin(`searchNovels: (ms) => new Promise((r) => setTimeout(() => r(['b']), 300))`)
		});
		await h.info('a');
		const b = h.call('b', 'searchNovels', []);
		await expect(h.call('a', 'searchNovels', ['mine'])).resolves.toEqual(['mine']);
		await expect(b).resolves.toEqual(['b']);
		await expect(h.call('a', 'searchNovels', ['still'])).resolves.toEqual(['still']);
	});

	it('one that floods, or says more than it may, is ended', async () => {
		const { h, ended } = host(
			{
				flood: plugin(
					`searchNovels: async () => { for (let i = 0; i < 1e4; i++) forge({ id: 0 }); return [] }`,
					grab
				),
				long: plugin(`searchNovels: async () => ['x'.repeat(5000)]`)
			},
			{ limits: { text: 4_000 } }
		);
		await expect(h.call('flood', 'searchNovels', [])).rejects.toThrow('more than it may');
		await expect(h.call('long', 'searchNovels', [])).rejects.toThrow('more than it may');
		await vi.waitFor(() => expect(ended).toHaveLength(2));
	});

	it('a request’s number is used once, and only so many wait', async () => {
		const asked: unknown[] = [];
		const { h } = host(
			{
				a: plugin(
					`searchNovels: async () => {
						const said = await Promise.all(Array.from({ length: 6 }, (_, i) =>
							fetch('https://novels.example/' + i).then((r) => r.status, (e) => e.message)));
						forge({ fetch: 1, method: 'GET', url: 'https://novels.example/again', headers: [], body: '' });
						forge({ fetch: 2.5, method: 'GET', url: 'https://novels.example/half', headers: [], body: '' });
						return said;
					}`,
					grab
				)
			},
			{
				fetch: async ({ url }) => {
					asked.push(url);
					await new Promise((r) => setTimeout(r, 50));
					return { status: 200, headers: [], body: new Uint8Array(0), url: String(url) };
				},
				limits: { requests: 2, waiting: 2 }
			}
		);
		const said = (await h.call('a', 'searchNovels', [])) as unknown[];
		expect(said.filter((s) => s === 200)).toHaveLength(asked.length);
		expect(said.filter((s) => s === 'refused: too many requests at once').length).toBe(
			6 - asked.length
		);
		expect(asked.length).toBeLessThan(6);
		expect(asked.join()).not.toMatch(/again|half/);
	});

	it('one that asks in a loop past the waiting line is ended, long before its call’s limit', async () => {
		let asked = 0;
		const { h, ended } = host(
			{
				// Asks without waiting for answers, a turn of the clock apart.
				loop: plugin(
					`searchNovels: async () => { for (;;) { fetch('https://novels.example/').catch(() => {}); await new Promise((r) => setTimeout(r, 0)) } }`
				),
				other: plugin(`searchNovels: async () => ['other']`)
			},
			{
				// The first request never answers, the second waits, the rest are refused.
				fetch: () => {
					asked++;
					return new Promise(() => {});
				},
				limits: { requests: 1, waiting: 1, strays: 3 }
			}
		);
		await h.info('other');
		const started = Date.now();
		// A limit with room: without the count the call runs to all of it.
		await expect(h.call('loop', 'searchNovels', [], 30_000)).rejects.toThrow(
			'The plugin asked for more than it may'
		);
		expect(Date.now() - started).toBeLessThan(20_000);
		await vi.waitFor(() => expect(ended).toHaveLength(1));
		expect(asked).toBe(1);
		await expect(h.call('other', 'searchNovels', [])).resolves.toEqual(['other']);
	}, 40_000);

	it('has no way to speak to the box', async () => {
		const { h } = host({
			a: plugin(`searchNovels: async () => [typeof postMessage, typeof onmessage]`)
		});
		const [post] = (await h.call('a', 'searchNovels', [])) as string[];
		expect(post).toBe('undefined');
	});
});

describe('its requests', () => {
	const answer = (over: object = {}) => ({
		status: 200,
		headers: [] as [string, string][],
		body: new TextEncoder().encode('<p>x</p>'),
		url: 'https://novels.example/',
		...over
	});

	it('a chapter says where its page ended; one that asked elsewhere says nothing', async () => {
		const { h } = host(
			{
				a: plugin(
					`parseChapter: async (path) => require('@libs/fetch').fetchText('https://novels.example/' + (path === 'c/2' ? 'api' : path))`
				)
			},
			{ fetch: async () => answer({ url: 'https://novels.example/moved/c/1' }) }
		);
		expect(await h.chapter('a', 'c/1')).toEqual({
			html: '<p>x</p>',
			url: 'https://novels.example/moved/c/1'
		});
		expect(await h.chapter('a', 'c/2')).toEqual({ html: '<p>x</p>', url: null });
	});

	it('a call’s trouble is its own, not the next one’s', async () => {
		const { h } = host(
			{
				a: plugin(
					`searchNovels: async (q) => { if (q) await require('@libs/fetch').fetchText('https://novels.example/'); return [] }`
				)
			},
			{ fetch: async () => answer({ status: 500 }) }
		);
		await expect(h.call('a', 'searchNovels', ['x'])).rejects.toThrow('novels.example answered 500');
		await expect(h.call('a', 'searchNovels', [''])).resolves.toEqual([]);
	});

	it('keeps a Referer and a Cookie, and an agent only when the plugin names one', async () => {
		const seen: [string, string][][] = [];
		const code = {
			a: plugin(
				`searchNovels: async (ua) => { await fetch('https://novels.example/', { headers: { Referer: 'https://novels.example/r', Cookie: 'a=1', ...(ua ? { 'User-Agent': ua } : {}) } }); return [] }`
			)
		};
		const fetch: Fetch = async ({ headers }) => {
			seen.push(headers as [string, string][]);
			return answer();
		};
		const tab = host(code, { fetch }).h;
		const phone = host(code, { fetch, local: true }).h;
		for (const h of [tab, phone]) {
			await h.call('a', 'searchNovels', ['Mine/1']);
			await h.call('a', 'searchNovels', ['']);
		}
		const sent = seen.map((h) => Object.fromEntries(h.map(([k, v]) => [k.toLowerCase(), v])));
		expect(sent[0]).toMatchObject({ referer: 'https://novels.example/r', cookie: 'a=1' });
		expect(sent.map((h) => h['user-agent'])).toEqual(['Mine/1', undefined, 'Mine/1', USER_AGENT]);
	});

	it('an aborted request fails with its signal', async () => {
		const { h } = host(
			{
				a: plugin(
					`searchNovels: async () => fetch('https://novels.example/', { signal: AbortSignal.timeout(50) }).then(() => ['no'], (e) => [e.name])`
				)
			},
			{ fetch: () => new Promise(() => {}) }
		);
		expect(await h.call('a', 'searchNovels', [])).toEqual(['TimeoutError']);
	});

	it('a refusal is the plugin’s error and the empty answer’s reason', async () => {
		const { h } = host(
			{
				a: plugin(
					`searchNovels: async (q) => q ? fetch('http://nas.lan/') : (await require('@libs/fetch').fetchText('http://nas.lan/'), [])`
				)
			},
			{
				fetch: async () => {
					throw new RefusedRequest('refused: nas.lan is not on the internet');
				}
			}
		);
		for (const q of ['x', ''])
			await expect(h.call('a', 'searchNovels', [q])).rejects.toThrow(
				'refused: nas.lan is not on the internet'
			);
	});
});

describe('a site’s browser check', () => {
	const r = (status: number, text: string, headers: [string, string][] = []) => ({
		status,
		headers,
		body: new TextEncoder().encode(text),
		url: 'https://novels.example/'
	});

	it('is known by its marker and its status together', () => {
		const page = '<script src="/cdn-cgi/challenge-platform/h/g/x"></script>';
		expect(isCheck(r(403, page))).toBe(true);
		expect(isCheck(r(503, 'window.__cf_chl_opt'))).toBe(true);
		expect(isCheck(r(403, '', [['CF-Mitigated', 'challenge']]))).toBe(true);
		expect(isCheck(r(200, page))).toBe(false);
		expect(
			isCheck(
				r(403, 'members only', [
					['cf-ray', 'x'],
					['server', 'cloudflare']
				])
			)
		).toBe(false);
	});

	it.each([
		['an empty list', `(await require('@libs/fetch').fetchText('https://novels.example/'), [])`],
		[
			'the plugin’s own words',
			`require('@libs/pluginError').checkResponse(await fetch('https://novels.example/'))`
		]
	])('is said as what the reader can do, over %s', async (_, body) => {
		const code = { a: plugin(`searchNovels: async () => ${body}`) };
		const fetch: Fetch = async () => r(403, '__cf_chl');
		await expect(host(code, { fetch }).h.call('a', 'searchNovels', [])).rejects.toThrow(
			'novels.example asks for a browser check: open it in a tab, pass it, then try again'
		);
		await expect(
			host(code, { fetch, local: true }).h.call('a', 'searchNovels', [])
		).rejects.toThrow("can't be passed on this phone yet");
	});

	it('is never worded as the one TRY AGAIN solves, and fits the band', () => {
		for (const local of [false, true]) {
			const words = checkWords('www.a-rather-long-novel-site.example', local);
			expect(isRefusedCheck(words)).toBe(false);
			expect(words.length).toBeLessThanOrEqual(140);
		}
	});

	it('leaves nothing to forget', async () => {
		const { h } = host({});
		expect(await h.forgetRefused()).toBe(0);
		expect(await h.pageHosts()).toEqual({});
	});
});
