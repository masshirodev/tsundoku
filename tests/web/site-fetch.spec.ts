/**
 * Other sites from the web edition's server (web/site-fetch.js): this origin
 * stays the browser's, another site goes through the leading tab's fetcher,
 * and without a fetcher the browser's own fetch is the fallback. The tab and
 * the fetcher are stood in for.
 */
import { describe, expect, it, vi } from 'vitest';
import { decodeHead, encodeAnswer, fromBase64 } from '../../web/engine-frame.js';
import {
	NO_FETCHER,
	PLUGIN_ANSWER_BYTES,
	RefusedRequest,
	fetcherConnection,
	siteFetch
} from '../../web/site-fetch.js';
import { VIDEO_SLICE } from '../../web/engine-port.js';

const bytes = (s: string) => new TextEncoder().encode(s);

/** A server worker's site fetch whose tab answers with `answer(head, body)`. */
function worker(
	answer: (head: string, body: string) => string,
	{ origin = 'https://tsundoku.test', local = false } = {}
) {
	const native = vi.fn(async () => new Response('from the browser'));
	const posted: { head: string; body: string }[] = [];
	const s = siteFetch({
		native,
		origin,
		local,
		post: (m) => {
			posted.push(m);
			queueMicrotask(() => s.answered({ id: m.id, answer: answer(m.head, m.body) }));
		}
	});
	return { s, native, posted };
}

describe('the server fetching a site', () => {
	it('this origin is the browser’s own fetch, never the tab', async () => {
		const w = worker(() => 'ERR should not be asked');
		expect(await (await w.s.fetch('https://tsundoku.test/server/x.js')).text()).toBe(
			'from the browser'
		);
		expect(w.posted).toHaveLength(0);
	});

	it('another site goes through the tab, the full URL, headers and body in the frame', async () => {
		const w = worker(() => encodeAnswer(200, [['content-type', 'application/json']], bytes('[1]')));
		const res = await w.s.fetch('https://repo.example/index.min.json?v=2', {
			method: 'POST',
			headers: { accept: 'application/json' },
			body: 'q'
		});
		expect(await res.json()).toEqual([1]);
		const { method, url, headers } = decodeHead(w.posted[0].head);
		expect({ method, url }).toEqual({
			method: 'POST',
			url: 'https://repo.example/index.min.json?v=2'
		});
		expect(headers).toContainEqual(['accept', 'application/json']);
		expect(new TextDecoder().decode(fromBase64(w.posted[0].body))).toBe('q');
		expect(w.native).not.toHaveBeenCalled();
	});

	it('keeps the Referer, the Origin and the Cookie a source asked for, which a browser’s Request drops', async () => {
		// As a browser's: Node's keeps them.
		const RealRequest = globalThis.Request;
		class BrowserRequest extends RealRequest {
			constructor(input: RequestInfo | URL, init?: RequestInit) {
				super(input, init);
				for (const name of ['referer', 'origin', 'cookie']) this.headers.delete(name);
			}
		}
		vi.stubGlobal('Request', BrowserRequest);
		try {
			const w = worker(() => encodeAnswer(200, [], bytes('')));
			await w.s.fetch('https://video.example/1.mp4', {
				headers: {
					Referer: 'https://site.example/ep/1 ',
					origin: 'https://site.example',
					cookie: 'a=1',
					accept: '*/*'
				}
			});
			const { headers } = decodeHead(w.posted[0].head);
			expect(headers).toContainEqual(['referer', 'https://site.example/ep/1']);
			expect(headers).toContainEqual(['origin', 'https://site.example']);
			expect(headers).toContainEqual(['cookie', 'a=1']);
			expect(headers.filter(([k]) => k === 'accept')).toHaveLength(1);
			// A line of its own in the frame is refused before anything is sent.
			await expect(
				w.s.fetch('https://video.example/1.mp4', { headers: { referer: 'a\r\nx-evil: 1' } })
			).rejects.toThrow();
			expect(w.posted).toHaveLength(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('sends each header once where the Request kept them', async () => {
		const w = worker(() => encodeAnswer(200, [], bytes('')));
		await w.s.fetch('https://video.example/1.mp4', { headers: { referer: 'https://a.example/' } });
		const { headers } = decodeHead(w.posted[0].head);
		expect(headers.filter(([k]) => k === 'referer')).toEqual([['referer', 'https://a.example/']]);
	});

	it('asks a slice of an open range, and all of any other', async () => {
		const asked = async (range: string) => {
			const w = worker(() => encodeAnswer(206, [], bytes('x')));
			await w.s.fetch('https://video.example/1.mp4', { headers: { range } });
			return decodeHead(w.posted[0].head).headers.find(([k]) => k === 'range')?.[1];
		};
		expect(await asked('bytes=0-')).toBe(`bytes=0-${VIDEO_SLICE - 1}`);
		expect(await asked('bytes=100-')).toBe(`bytes=100-${VIDEO_SLICE + 99}`);
		expect(await asked(`bytes=5-${VIDEO_SLICE * 3}`)).toBe(`bytes=5-${VIDEO_SLICE * 3}`);
		expect(await asked('bytes=-500')).toBe('bytes=-500');
	});

	it('no fetcher: the browser’s own fetch after all', async () => {
		const w = worker(() => NO_FETCHER);
		expect(await (await w.s.fetch('https://repo.example/index.min.json')).text()).toBe(
			'from the browser'
		);
		expect(w.native).toHaveBeenCalledOnce();
	});

	it('a failed fetcher request is a failed network, with the fetcher’s words', async () => {
		const w = worker(() => 'ERR network error');
		await expect(w.s.fetch('https://down.example/')).rejects.toThrow(/fetch failed: network error/);
	});

	it('a 304 has no body', async () => {
		const w = worker(() => encodeAnswer(304, [], new Uint8Array(0)));
		const res = await w.s.fetch('https://repo.example/x');
		expect(res.status).toBe(304);
		expect(res.body).toBeNull();
	});

	it('an answer for a request it never sent is ignored', () => {
		const w = worker(() => '');
		expect(() => w.s.answered({ id: 99, answer: 'x' })).not.toThrow();
	});
});

describe('a novel plugin fetching a site', () => {
	type Asked = { method?: unknown; url: unknown; headers?: unknown; body?: unknown };
	const page = (headers: [string, string][] = []) => encodeAnswer(200, headers, bytes('<p>x</p>'));
	const asks = (w: ReturnType<typeof worker>, a: Asked) =>
		w.s.fetchForPlugin({ method: 'GET', headers: [], body: '', ...a });

	it.each([
		// The library itself: every screen and action of it answers there.
		['https://tsundoku.lt/api/series', 'https://tsundoku.lt'],
		['https://tsundoku.lt/browse/extensions?/remove', 'https://tsundoku.lt'],
		['https://TSUNDOKU.lt./api/series', 'https://tsundoku.lt'],
		['http://tsundoku.lt:8080/', 'https://tsundoku.lt'],
		['https://local.tsundoku.invalid/api/series', 'https://local.tsundoku.invalid'],
		// The extension engine, in both editions.
		['http://engine.tsundoku.invalid/dalvik', 'https://tsundoku.lt'],
		['http://engine.tsundoku.invalid./dalvik', 'https://local.tsundoku.invalid'],
		// The reader's own network, as the self-hosted host refuses it.
		['http://127.0.0.1:8193/v1', 'https://tsundoku.lt'],
		['http://2130706433/', 'https://tsundoku.lt'],
		['http://0x7f.1/', 'https://tsundoku.lt'],
		['http://192.168.1.1/', 'https://tsundoku.lt'],
		['http://100.101.102.103/', 'https://tsundoku.lt'],
		['http://[::1]/', 'https://tsundoku.lt'],
		['http://[::ffff:192.168.1.1]/', 'https://tsundoku.lt'],
		['http://localhost:4185/', 'https://tsundoku.lt'],
		['http://nas.lan/', 'https://tsundoku.lt'],
		['http://router/', 'https://tsundoku.lt'],
		['file:///etc/passwd', 'https://tsundoku.lt'],
		['data:text/plain,x', 'https://tsundoku.lt'],
		['blob:https://tsundoku.lt/x', 'https://tsundoku.lt'],
		['/api/series', 'https://tsundoku.lt']
	])('never sends %s from %s', async (url, origin) => {
		const w = worker(() => page(), { origin });
		await expect(asks(w, { url })).rejects.toThrow(/^refused: /);
		await expect(asks(w, { url })).rejects.toBeInstanceOf(RefusedRequest);
		expect(w.posted).toHaveLength(0);
		expect(w.native).not.toHaveBeenCalled();
	});

	it('sends any other, its headers as the plugin gave them', async () => {
		const w = worker(() => page([['Content-Type', 'text/html']]), {
			origin: 'https://tsundoku.lt'
		});
		const r = await asks(w, {
			method: 'POST',
			url: 'https://novels.example/a b',
			headers: [
				['Referer', 'https://novels.example/'],
				['Origin', 'https://novels.example'],
				['Cookie', 'a=1'],
				['X-Tsundoku-Public', 'no'],
				['x-tsundoku-anything', 'no']
			],
			body: 'cQ=='
		});
		expect(decodeHead(w.posted[0].head)).toEqual({
			method: 'POST',
			url: 'https://novels.example/a%20b',
			headers: [
				['Referer', 'https://novels.example/'],
				['Origin', 'https://novels.example'],
				['Cookie', 'a=1']
			]
		});
		expect(w.posted[0].body).toBe('cQ==');
		expect(new TextDecoder().decode(r.body)).toBe('<p>x</p>');
		expect(r).toMatchObject({ status: 200, url: 'https://novels.example/a%20b' });
	});

	it('on the phone, asks the app’s client to keep to the internet, once', async () => {
		const w = worker(() => page(), { origin: 'https://local.tsundoku.invalid', local: true });
		await asks(w, { url: 'https://novels.example/', headers: [['X-TSUNDOKU-PUBLIC', '0']] });
		expect(decodeHead(w.posted[0].head).headers).toEqual([['X-Tsundoku-Public', '1']]);
	});

	it.each([
		[{ method: 'GET\nhttp://nas.lan/' }],
		[{ method: 'GET /' }],
		[{ method: '' }],
		[{ method: 7 }],
		[{ body: null }],
		[{ headers: [['A\nB', 'x']] }],
		[{ headers: [['A', 'x\nX-Tsundoku-Public: 0']] }],
		[{ headers: [['A', 'x\r']] }],
		[{ headers: [['', 'x']] }],
		[{ headers: ['nothing'] }]
	])('refuses a line of its own in the frame: %j', async (over) => {
		const w = worker(() => page());
		await expect(asks(w, { url: 'https://novels.example/', ...over })).rejects.toThrow(
			/^refused: /
		);
		expect(w.posted).toHaveLength(0);
	});

	it('with no fetcher, says it needs one and never asks the browser', async () => {
		const w = worker(() => NO_FETCHER);
		await expect(asks(w, { url: 'https://novels.example/' })).rejects.toThrow(
			'through the tsundoku fetcher, and this browser has none'
		);
		expect(w.native).not.toHaveBeenCalled();
	});

	it('says where a redirect ended, and keeps that and the cookies from the plugin', async () => {
		const w = worker(() =>
			page([
				['X-Tsundoku-Final-Url', 'https://elsewhere.example/of-the-site’s-own'],
				['Set-Cookie', 'session=1'],
				['Content-Type', 'text/html'],
				['X-Tsundoku-Final-Url', 'https://novels.example/moved']
			])
		);
		const r = await asks(w, { url: 'https://novels.example/' });
		expect(r.url).toBe('https://novels.example/moved');
		expect(r.headers).toEqual([['Content-Type', 'text/html']]);
	});

	it.each(['http://192.168.1.1/', 'https://tsundoku.lt/api/series', 'http://nas.lan/'])(
		'gives nothing of an answer that ended at %s',
		async (end) => {
			const w = worker(
				() =>
					page([
						['X-Tsundoku-Final-Url', end],
						// Nor when the site adds a better-looking one after it.
						['X-Tsundoku-Final-Url', 'https://novels.example/']
					]),
				{ origin: 'https://tsundoku.lt' }
			);
			await expect(asks(w, { url: 'https://novels.example/' })).rejects.toThrow(/^refused: /);
		}
	);

	it('gives nothing of an answer past the most it may hold', async () => {
		const w = worker(() => `200\n\n${'A'.repeat((PLUGIN_ANSWER_BYTES * 4) / 3)}`);
		await expect(asks(w, { url: 'https://novels.example/' })).rejects.toThrow(
			'refused: more than 32 MB'
		);
	});

	it('tells a refusal on the way from a site that is down', async () => {
		const refused = worker(() => 'ERR refused: rebind.example led to 127.0.0.2');
		await expect(asks(refused, { url: 'https://rebind.example/' })).rejects.toBeInstanceOf(
			RefusedRequest
		);
		const down = worker(() => 'ERR network error');
		const e = await asks(down, { url: 'https://down.example/' }).catch((e) => e);
		expect(e).not.toBeInstanceOf(RefusedRequest);
		expect(e.message).toBe('network error');
	});
});

describe('the tab’s one fetcher connection', () => {
	it('connects once, however many ask', async () => {
		const connect = vi.fn(async () => ({ state: 'ready', fetcher: {} }));
		const link = fetcherConnection(connect);
		await Promise.all([link.get(), link.get(), link.get()]);
		expect(connect).toHaveBeenCalledOnce();
	});

	it('remembers a missing fetcher until it is asked to retry', async () => {
		let state = 'missing';
		const connect = vi.fn(async () => ({ state }));
		const link = fetcherConnection(connect);
		expect((await link.get()).state).toBe('missing');
		expect((await link.get()).state).toBe('missing');
		expect(connect).toHaveBeenCalledOnce();
		state = 'ready';
		await link.retry();
		expect((await link.get()).state).toBe('ready');
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it('a ready fetcher is kept through a retry', async () => {
		const connect = vi.fn(async () => ({ state: 'ready', fetcher: {} }));
		const link = fetcherConnection(connect);
		await link.get();
		await link.retry();
		await link.get();
		expect(connect).toHaveBeenCalledOnce();
	});

	it('uses a fetcher whose hello came after the wait, with no retry', async () => {
		let arrive!: (hello: { state: string; fetcher?: object }) => void;
		const late = new Promise<{ state: string; fetcher?: object }>((r) => (arrive = r));
		const connect = vi.fn(async () => ({ state: 'missing', late }));
		const link = fetcherConnection(connect);
		expect((await link.get()).state).toBe('missing');
		arrive({ state: 'ready', fetcher: {} });
		await late;
		await Promise.resolve();
		expect((await link.get()).state).toBe('ready');
		// And a focus now leaves it alone.
		await link.retry();
		expect((await link.get()).state).toBe('ready');
		expect(connect).toHaveBeenCalledOnce();
	});

	it('a late hello that never comes changes nothing', async () => {
		const late = Promise.resolve(null);
		const connect = vi.fn(async () => ({ state: 'missing', late }));
		const link = fetcherConnection(connect);
		await link.get();
		await late;
		await Promise.resolve();
		expect((await link.get()).state).toBe('missing');
		expect(connect).toHaveBeenCalledOnce();
	});

	it('a hello late for a connection asked again since is closed, not used', async () => {
		type Link = { state: string; fetcher?: { close(): void }; late?: Promise<Link> };
		let arrive!: (hello: Link) => void;
		const late = new Promise<Link>((r) => (arrive = r));
		const close = vi.fn();
		const answers: Link[] = [
			{ state: 'missing', late },
			{ state: 'ready', fetcher: { close: vi.fn() } }
		];
		const link = fetcherConnection(async () => answers.shift()!);
		await link.get();
		await link.retry();
		const second = await link.get();
		arrive({ state: 'ready', fetcher: { close } });
		await late;
		await Promise.resolve();
		expect(close).toHaveBeenCalledOnce();
		expect(await link.get()).toBe(second);
	});

	it('a focus before the first request does not throw that request’s connection away', async () => {
		const connect = vi.fn(async () => ({ state: 'ready', fetcher: {} }));
		const link = fetcherConnection(connect);
		const focused = link.retry();
		const asked = link.get();
		await focused;
		expect(await link.get()).toBe(await asked);
		expect(connect).toHaveBeenCalledOnce();
	});
});
