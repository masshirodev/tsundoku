/**
 * The web edition's engine plumbing (doc/WEB-EDITION.md, "The engine"): the
 * text frame both crossings speak, the server worker's fetch that sends
 * ENGINE_URL to the engine's worker, and the leading tab starting the engine
 * only once a fetcher answers. The engine itself (Java in CheerpJ) is stood in
 * for; tsundoku-engine tests its side, and `yarn run test:web` the whole chain.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	decodeAnswer,
	decodeHead,
	encodeAnswer,
	encodeHead,
	fromBase64,
	toBase64
} from '../../web/engine-frame.js';
import { ENGINE_ORIGIN, VIDEO_SLICE, enginePort } from '../../web/engine-port.js';
import { ENGINE_JAR, engineStarter, relay } from '../../web/engine-start.js';
import { timings } from '../../web/timing.js';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('the frame', () => {
	it('carries a request head and an answer both ways, bodies exact', () => {
		const head = encodeHead('POST', '/dalvik', [
			['content-type', 'application/json'],
			['authorization', 'Bearer x: y']
		]);
		expect(decodeHead(head)).toEqual({
			method: 'POST',
			url: '/dalvik',
			headers: [
				['content-type', 'application/json'],
				['authorization', 'Bearer x: y']
			]
		});
		const all = new Uint8Array(256).map((_, i) => i);
		const back = decodeAnswer(encodeAnswer(201, [['x-a', '1']], all));
		expect(back).toEqual({ status: 201, headers: [['x-a', '1']], body: all });
	});

	it('an answer with no headers and no body', () => {
		expect(decodeAnswer(encodeAnswer(204, [], new Uint8Array(0)))).toEqual({
			status: 204,
			headers: [],
			body: new Uint8Array(0)
		});
	});

	it('ERR, and anything that is not a frame, is an error with its words', () => {
		expect(decodeAnswer('ERR the site did not answer')).toEqual({
			error: 'the site did not answer'
		});
		expect(decodeAnswer('garbage')).toMatchObject({ error: /not an engine answer/ });
		expect(decodeAnswer('abc\n\n')).toMatchObject({ error: /not an engine status/ });
	});

	it('base64 of a body larger than one argument list', () => {
		const big = new Uint8Array(200_000).map((_, i) => i % 251);
		expect(fromBase64(toBase64(big))).toEqual(big);
	});
});

/** An engine worker stood in for: answers each request with `answer(head)`. */
function fakeEngine(answer: (head: string, body: string) => string) {
	const { port1, port2 } = new MessageChannel();
	const seen: { head: string; body: string }[] = [];
	port2.onmessage = ({ data }) => {
		seen.push({ head: data.head, body: data.body });
		port2.postMessage({ id: data.id, answer: answer(data.head, data.body) });
	};
	return { port: port1, seen, close: () => port2.close() };
}

describe('ENGINE_URL in the server worker', () => {
	it('leaves every other origin to the browser’s fetch', async () => {
		const browser = vi.fn(async () => new Response('site'));
		const e = enginePort(browser);
		expect(await (await e.fetch('https://example.org/x')).text()).toBe('site');
		expect(browser).toHaveBeenCalledOnce();
	});

	it('hands another origin’s request on as it was given, its headers not looked at', async () => {
		const browser = vi.fn(async () => new Response('site'));
		const init = { headers: { referer: 'https://a.example/' } };
		await enginePort(browser as unknown as typeof fetch).fetch('https://example.org/x', init);
		expect(browser).toHaveBeenCalledWith('https://example.org/x', init);
	});

	it('off: a call fails at once, as an engine that is down does', async () => {
		const e = enginePort(fetch);
		await expect(e.fetch(`${ENGINE_ORIGIN}/capabilities`)).rejects.toThrow(/engine is off/);
	});

	it('ready: the request crosses as a frame and the answer comes back a Response', async () => {
		const engine = fakeEngine(() =>
			encodeAnswer(200, [['content-type', 'application/json']], bytes('{"ok":1}'))
		);
		const e = enginePort(fetch);
		e.set({ state: 'ready' }, engine.port);
		const res = await e.fetch(`${ENGINE_ORIGIN}/dalvik?x=1`, {
			method: 'POST',
			headers: { authorization: 'Bearer t' },
			body: '{"method":"popular"}'
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: 1 });
		const { head, body } = engine.seen[0];
		expect(decodeHead(head)).toMatchObject({ method: 'POST', url: '/dalvik?x=1' });
		expect(decodeHead(head).headers).toContainEqual(['authorization', 'Bearer t']);
		expect(text(fromBase64(body))).toBe('{"method":"popular"}');
		engine.close();
	});

	it('starting: a call waits, and goes once the engine is ready', async () => {
		const engine = fakeEngine(() => encodeAnswer(200, [], bytes('hi')));
		const e = enginePort(fetch);
		e.set({ state: 'starting' }, engine.port);
		const call = e.fetch(`${ENGINE_ORIGIN}/dalvik`, { method: 'POST', body: '{}' });
		await new Promise((r) => setTimeout(r, 20));
		expect(engine.seen).toHaveLength(0);
		e.set({ state: 'ready' });
		expect(await (await call).text()).toBe('hi');
		engine.close();
	});

	it('starting: the app’s questions about the engine itself fail at once, and go once it is ready', async () => {
		const engine = fakeEngine(() => encodeAnswer(200, [], bytes('{}')));
		const e = enginePort(fetch);
		e.set({ state: 'starting' }, engine.port);
		for (const path of ['/challenges', '/capabilities', '/webview'])
			await expect(e.fetch(`${ENGINE_ORIGIN}${path}`), path).rejects.toThrow(/engine is starting/);
		e.set({ state: 'ready' });
		for (const path of ['/challenges', '/capabilities', '/webview'])
			expect((await e.fetch(`${ENGINE_ORIGIN}${path}`)).status, path).toBe(200);
		engine.close();
	});

	it('starting: the time a call allows its source does not run out while the engine starts', async () => {
		const engine = fakeEngine(() => encodeAnswer(200, [], bytes('late')));
		const e = enginePort(fetch);
		e.set({ state: 'starting' }, engine.port);
		const call = e.fetch(`${ENGINE_ORIGIN}/dalvik`, {
			method: 'POST',
			body: '{"method":"popular"}',
			signal: AbortSignal.timeout(10)
		});
		await new Promise((r) => setTimeout(r, 60));
		e.set({ state: 'ready' });
		expect(await (await call).text()).toBe('late');
		expect(text(fromBase64(engine.seen[0].body))).toBe('{"method":"popular"}');
		engine.close();
	});

	it('before the tab’s first word a call is held, and that word answers it', async () => {
		// As web/worker.js makes it: the tab is still looking for the jar and the fetcher.
		const held = () => {
			const e = enginePort(fetch);
			e.set({ state: 'starting', why: 'the tab has not said' });
			return { e, call: e.fetch(`${ENGINE_ORIGIN}/dalvik`, { method: 'POST', body: '{}' }) };
		};
		const engine = fakeEngine(() => encodeAnswer(200, [], bytes('hi')));
		const up = held();
		up.e.set({ state: 'starting' }, engine.port);
		up.e.set({ state: 'ready' });
		expect(await (await up.call).text()).toBe('hi');
		const none = held();
		none.e.set({ state: 'off', why: 'the fetcher is missing' });
		await expect(none.call).rejects.toThrow(/engine is off \(the fetcher is missing\)/);
		engine.close();
	});

	it('starting too long, or failing, fails the waiting call', async () => {
		const e = enginePort(fetch, { waitMs: 30 });
		e.set({ state: 'starting' }, new MessageChannel().port1);
		await expect(e.fetch(`${ENGINE_ORIGIN}/x`)).rejects.toThrow(/engine is starting/);
		const f = enginePort(fetch);
		f.set({ state: 'starting' }, new MessageChannel().port1);
		const call = f.fetch(`${ENGINE_ORIGIN}/x`);
		f.set({ state: 'failed', why: 'no memory' });
		await expect(call).rejects.toThrow(/engine is failed \(no memory\)/);
	});

	it('an engine that stops answers its calls in flight with an error', async () => {
		const { port1 } = new MessageChannel(); // nobody answers
		const e = enginePort(fetch);
		e.set({ state: 'ready' }, port1);
		const call = e.fetch(`${ENGINE_ORIGIN}/x`);
		await new Promise((r) => setTimeout(r, 10));
		e.set({ state: 'off', why: 'the tab closed' });
		await expect(call).rejects.toThrow(/the engine stopped: the tab closed/);
	});

	it('an ERR from the engine is a failed fetch; a 204 has no body', async () => {
		const engine = fakeEngine((head) =>
			decodeHead(head).url === '/a' ? 'ERR boom' : encodeAnswer(204, [], new Uint8Array(0))
		);
		const e = enginePort(fetch);
		e.set({ state: 'ready' }, engine.port);
		await expect(e.fetch(`${ENGINE_ORIGIN}/a`)).rejects.toThrow(/boom/);
		expect((await e.fetch(`${ENGINE_ORIGIN}/b`)).status).toBe(204);
		expect(e.state).toBe('ready');
		engine.close();
	});
});

/**
 * The engine's `/video/` over a host's file, as the real one answers
 * (tsundoku-engine, MihonVideoProxy): the host's status and Content-Range
 * passed on, no Content-Length, a playlist rewritten with the original's
 * Content-Range still on it.
 */
function videoHost(
	file: Uint8Array,
	{
		type = 'video/mp2t',
		ignoresRange = false,
		total = String(file.length),
		rewritten,
		answer
	}: {
		type?: string;
		ignoresRange?: boolean;
		total?: string;
		rewritten?: Uint8Array;
		/** Another answer to the `n`th call, from 1. */
		answer?: (n: number, range: string | null) => string | null;
	} = {}
) {
	const asked: (string | null)[] = [];
	const engine = fakeEngine((head) => {
		const range = decodeHead(head).headers.find(([k]) => k === 'range')?.[1] ?? null;
		asked.push(range);
		const own = answer?.(asked.length, range);
		if (own) return own;
		const whole: [string, string][] = [['content-type', type]];
		const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
		if (!m || ignoresRange) return encodeAnswer(200, whole, rewritten ?? file);
		const from = Number(m[1]);
		if (from >= file.length)
			return encodeAnswer(416, [['content-range', `bytes */${total}`]], bytes(''));
		const to = Math.min(m[2] ? Number(m[2]) : Infinity, file.length - 1);
		return encodeAnswer(
			206,
			[...whole, ['content-range', `bytes ${from}-${to}/${total}`]],
			rewritten ?? file.slice(from, to + 1)
		);
	});
	const e = enginePort(fetch);
	e.set({ state: 'ready' }, engine.port);
	return {
		asked,
		close: engine.close,
		get: (range?: string, path = '/video/t.ts') =>
			e.fetch(`${ENGINE_ORIGIN}${path}`, { headers: range ? { range } : {} })
	};
}

const bodyOf = async (r: Response) => new Uint8Array(await r.arrayBuffer());
const sha = async (b: Uint8Array) =>
	Buffer.from(await crypto.subtle.digest('SHA-256', b as BufferSource)).toString('hex');
/** Bytes that differ everywhere, so a slice out of place shows: made once, megabytes of them. */
const NOISE = (() => {
	const out = new Uint8Array(VIDEO_SLICE * 5);
	let x = 12345;
	for (let i = 0; i < out.length; i++) {
		x = (x * 1103515245 + 12345) & 0x7fffffff;
		out[i] = x >> 16;
	}
	return out;
})();
const noise = (length: number) => NOISE.slice(0, length);

// Megabytes through base64 and back: seconds on a busy machine.
describe('a video, a slice at a time', { timeout: 30_000 }, () => {
	const SLICE = VIDEO_SLICE;
	const end = SLICE - 1;

	it('an open range answers one slice with the file’s true length, and asks for no more', async () => {
		const file = noise(SLICE * 3);
		const v = videoHost(file, { type: 'video/mp4' });
		const r = await v.get('bytes=0-', '/video/t.mp4');
		expect(r.status).toBe(206);
		expect(r.headers.get('content-range')).toBe(`bytes 0-${end}/${file.length}`);
		expect((await bodyOf(r)).length).toBe(SLICE);
		expect((await v.get('bytes=7-', '/video/t.mp4')).headers.get('content-range')).toBe(
			`bytes 7-${7 + end}/${file.length}`
		);
		expect(v.asked).toEqual([`bytes=0-${end}`, `bytes=7-${7 + end}`]);
		v.close();
	});

	it.each([
		['shorter than a slice', 1000, 1],
		['exactly a slice', SLICE, 1],
		['a byte over', SLICE + 1, 2],
		['exactly two', SLICE * 2, 2],
		['several', SLICE * 2 + 345, 3]
	])('no range: a segment %s comes whole, every byte, as a 200', async (_n, length, calls) => {
		const file = noise(length);
		for (const total of [String(length), '*']) {
			const v = videoHost(file, { total });
			const r = await v.get();
			expect(r.status).toBe(200);
			expect(r.headers.get('content-range')).toBeNull();
			if (total !== '*') expect(r.headers.get('content-length')).toBe(String(length));
			expect(await sha(await bodyOf(r))).toBe(await sha(file));
			// With no length told, a full last slice is asked past.
			expect(v.asked).toHaveLength(calls + (total === '*' && length % SLICE === 0 ? 1 : 0));
			expect(v.asked[0]).toBe(`bytes=0-${end}`);
			v.close();
		}
	});

	it('a bounded range longer than a slice comes whole, as a 206 of what was asked', async () => {
		const file = noise(SLICE * 3);
		const v = videoHost(file);
		const to = 100 + SLICE * 2;
		const r = await v.get(`bytes=100-${to}`);
		expect(r.status).toBe(206);
		expect(r.headers.get('content-range')).toBe(`bytes 100-${to}/${file.length}`);
		expect(await sha(await bodyOf(r))).toBe(await sha(file.slice(100, to + 1)));
		expect(v.asked).toEqual([
			`bytes=100-${100 + end}`,
			`bytes=${100 + SLICE}-${100 + SLICE + end}`,
			`bytes=${100 + SLICE * 2}-${to}`
		]);
		// Past the file's end, what there is.
		const past = await v.get(`bytes=100-${SLICE * 9}`);
		expect(past.headers.get('content-range')).toBe(`bytes 100-${file.length - 1}/${file.length}`);
		expect((await bodyOf(past)).length).toBe(file.length - 100);
		// Within a slice, or a suffix: as it was asked.
		v.asked.length = 0;
		await v.get('bytes=10-20');
		await v.get('bytes=-500');
		expect(v.asked).toEqual(['bytes=10-20', 'bytes=-500']);
		v.close();
	});

	it('stops asking once the reader has gone, and asks nothing ahead of it', async () => {
		const v = videoHost(noise(SLICE * 5));
		const reader = (await v.get()).body!.getReader();
		expect((await reader.read()).value!.length).toBe(SLICE);
		await new Promise((r) => setTimeout(r, 20));
		expect(v.asked).toHaveLength(1);
		await reader.read();
		await reader.cancel();
		await new Promise((r) => setTimeout(r, 20));
		expect(v.asked).toHaveLength(2);
		v.close();
	});

	it('a host that ignores Range is passed on once, and never asked for a rest', async () => {
		const file = noise(SLICE * 2 + 5);
		const v = videoHost(file, { ignoresRange: true });
		const r = await v.get();
		expect(r.status).toBe(200);
		expect(await sha(await bodyOf(r))).toBe(await sha(file));
		expect((await v.get('bytes=0-')).status).toBe(200);
		expect(v.asked).toHaveLength(2);
		v.close();
	});

	it('a playlist keeps the body the engine rewrote, whatever its Content-Range says', async () => {
		const type = 'application/vnd.apple.mpegurl';
		const rewritten = bytes(`#EXTM3U\n${'/video/a-long-token-of-the-engine.ts\n'.repeat(50)}`);
		// No name says it is one: asked by range, answered rewritten.
		const v = videoHost(noise(300), { type, rewritten });
		const r = await v.get(undefined, '/video/t');
		expect(r.status).toBe(200);
		expect(r.headers.get('content-range')).toBeNull();
		expect(await bodyOf(r)).toEqual(rewritten);
		expect(v.asked).toHaveLength(1);
		// Named one: no range at all.
		await v.get(undefined, '/video/t.m3u8');
		expect(v.asked[1]).toBeNull();
		v.close();
		// Longer than a slice: the engine rewrote only its start, so it is asked whole.
		const long = videoHost(noise(SLICE + 9), { type, rewritten });
		expect(await bodyOf(await long.get(undefined, '/video/t'))).toEqual(rewritten);
		expect(long.asked).toEqual([`bytes=0-${end}`, null]);
		long.close();
	});

	it.each([
		['a refusal', () => encodeAnswer(403, [], bytes('no'))],
		['the whole file again', () => encodeAnswer(200, [], noise(SLICE * 3))],
		[
			'another place',
			() => encodeAnswer(206, [['content-range', `bytes 0-9/${SLICE * 3}`]], noise(10))
		],
		['nothing', () => encodeAnswer(206, [], bytes(''))],
		['an engine error', () => 'ERR the network went']
	])(
		'a later slice answered with %s ends the body in an error, not in silence',
		async (_n, bad) => {
			const v = videoHost(noise(SLICE * 3), { answer: (n) => (n === 2 ? bad() : null) });
			const r = await v.get();
			expect(r.status).toBe(200);
			await expect(r.arrayBuffer()).rejects.toThrow();
			expect(v.asked).toHaveLength(2);
			v.close();
		}
	);

	it('a refusal of the first slice keeps its status, and an empty file is empty', async () => {
		const no = videoHost(noise(10), { answer: () => encodeAnswer(403, [], bytes('no')) });
		expect((await no.get()).status).toBe(403);
		expect(no.asked).toHaveLength(1);
		no.close();
		const empty = videoHost(new Uint8Array());
		const r = await empty.get();
		expect([r.status, (await bodyOf(r)).length]).toEqual([200, 0]);
		empty.close();
	});
});

/** A server worker and an engine worker, stood in for. */
function tab(
	connection: () => Promise<unknown>,
	{
		jar = true,
		timing,
		hasJar = async () => jar,
		jarKept
	}: {
		jar?: boolean;
		timing?: ReturnType<typeof timings>;
		hasJar?: () => Promise<boolean>;
		jarKept?: () => Promise<boolean>;
	} = {}
) {
	const toServer: { message: Record<string, unknown>; ports: number }[] = [];
	const toWorker: Record<string, unknown>[] = [];
	const worker = {
		onmessage: null as ((e: { data: unknown }) => void) | null,
		postMessage: (m: Record<string, unknown>) => void toWorker.push(m),
		terminate: vi.fn()
	};
	const makeWorker = vi.fn(() => worker);
	const starter = engineStarter({
		server: {
			postMessage: (message, transfer) =>
				void toServer.push({
					message: message as Record<string, unknown>,
					ports: transfer?.length ?? 0
				})
		},
		connect: connection as never,
		makeWorker,
		hasJar,
		jarKept,
		origin: ENGINE_ORIGIN,
		timing,
		now: () => 1000
	});
	const fromWorker = (data: unknown) => worker.onmessage?.({ data });
	return { starter, toServer, toWorker, worker, makeWorker, fromWorker };
}

const fetcherAnswering = (r: {
	status: number;
	headers: [string, string][];
	body: Uint8Array;
}) => ({
	fetch: vi.fn(async () => r)
});

describe('starting the engine from the tab', () => {
	it('no jar in this build: off, and no worker', async () => {
		const t = tab(
			async () => ({
				state: 'ready',
				fetcher: fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() })
			}),
			{ jar: false }
		);
		await t.starter.attempt();
		expect(t.toServer[0].message).toMatchObject({ state: 'off', why: 'no engine in this build' });
		expect(t.makeWorker).not.toHaveBeenCalled();
	});

	it('no fetcher: off, saying which, and tried again later', async () => {
		let state = 'missing';
		const fetcher = fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() });
		const t = tab(async () => (state === 'ready' ? { state, fetcher } : { state }));
		await t.starter.attempt();
		expect(t.toServer[0].message).toMatchObject({ state: 'off', why: 'the fetcher is missing' });
		expect(t.starter.started).toBe(false);
		state = 'ready';
		await t.starter.attempt();
		expect(t.starter.started).toBe(true);
	});

	it('a fetcher: the server gets a port and `starting`, the worker the jar and the other port', async () => {
		const t = tab(async () => ({
			state: 'ready',
			fetcher: fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() })
		}));
		await t.starter.attempt();
		expect(t.toServer[0]).toMatchObject({
			message: { type: 'tsundoku-engine', state: 'starting' },
			ports: 1
		});
		expect(t.toWorker[0]).toMatchObject({
			type: 'engine-start',
			jar: ENGINE_JAR,
			origin: ENGINE_ORIGIN
		});
		// Started once: another attempt (a focus) does nothing.
		await t.starter.attempt();
		expect(t.makeWorker).toHaveBeenCalledOnce();

		t.fromWorker({ type: 'engine-state', state: 'ready', steps: { started: 7000 } });
		expect(t.toServer.at(-1)?.message).toEqual({
			type: 'tsundoku-engine',
			state: 'ready',
			steps: { started: 7000 }
		});
	});

	it('a failed start ends the worker, and the next attempt starts a new one', async () => {
		const t = tab(async () => ({
			state: 'ready',
			fetcher: fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() })
		}));
		await t.starter.attempt();
		t.fromWorker({ type: 'engine-state', state: 'failed', why: 'out of memory' });
		expect(t.worker.terminate).toHaveBeenCalled();
		expect(t.toServer.at(-1)?.message).toMatchObject({ state: 'failed', why: 'out of memory' });
		await t.starter.attempt();
		expect(t.makeWorker).toHaveBeenCalledTimes(2);
	});

	it('the engine’s web requests go through the fetcher and come back as frames', async () => {
		const fetcher = fetcherAnswering({
			status: 200,
			headers: [['content-type', 'text/html']],
			body: bytes('<p>hi</p>')
		});
		const t = tab(async () => ({ state: 'ready', fetcher }));
		await t.starter.attempt();
		t.fromWorker({
			type: 'engine-fetch',
			id: 7,
			head: encodeHead('POST', 'https://example.org/api', [['referer', 'https://example.org/']]),
			body: toBase64(bytes('q=1'))
		});
		await vi.waitFor(() => expect(t.toWorker).toHaveLength(2));
		expect(fetcher.fetch).toHaveBeenCalledWith({
			url: 'https://example.org/api',
			method: 'POST',
			headers: [['referer', 'https://example.org/']],
			body: bytes('q=1')
		});
		const reply = t.toWorker[1] as { type: string; id: number; answer: string };
		expect(reply).toMatchObject({ type: 'engine-fetched', id: 7 });
		const back = decodeAnswer(reply.answer);
		expect(back).toMatchObject({ status: 200, headers: [['content-type', 'text/html']] });
		expect(text((back as { body: Uint8Array }).body)).toBe('<p>hi</p>');
	});
});

describe('the timing log (web/timing.js)', () => {
	const fetchOnce = async (timing?: ReturnType<typeof timings>) => {
		const fetcher = fetcherAnswering({ status: 200, headers: [], body: bytes('abcdef') });
		const t = tab(async () => ({ state: 'ready', fetcher }), { timing });
		await t.starter.attempt();
		t.fromWorker({
			type: 'engine-fetch',
			id: 1,
			head: encodeHead('GET', 'https://example.org/list?token=secret', []),
			body: ''
		});
		await vi.waitFor(() => expect(t.toWorker).toHaveLength(2));
		t.fromWorker({
			type: 'engine-timing',
			timing: { kind: 'call', path: '/dalvik', waited: 3, ran: 40 }
		});
		return t;
	};

	it('records each site fetch and each engine call when on, never a query', async () => {
		const timing = timings({ on: true, now: () => 5 });
		const t = await fetchOnce(timing);
		expect(t.toWorker[0]).toMatchObject({ type: 'engine-start', timing: true });
		expect(timing.log).toEqual([
			{ kind: 'site', host: 'example.org', path: '/list', ms: 0, status: 200, bytes: 6, at: 5 },
			{ kind: 'call', path: '/dalvik', waited: 3, ran: 40, at: 5 }
		]);
	});

	it('tells the engine whether the jar was kept before the tab first asked for it', async () => {
		// The service worker keeps the whole jar the moment any range of it is
		// asked for (`engineFile`), so `hasJar` itself makes it kept.
		const kept = new Set<string>();
		const looked: string[] = [];
		let state = 'missing';
		const fetcher = fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() });
		const t = tab(async () => (state === 'ready' ? { state, fetcher } : { state }), {
			timing: timings({ on: true }),
			hasJar: async () => {
				looked.push('hasJar');
				kept.add(ENGINE_JAR);
				return true;
			},
			jarKept: async () => {
				looked.push('jarKept');
				return kept.has(ENGINE_JAR);
			}
		});
		// No fetcher yet: the jar is asked for, and no engine starts.
		await t.starter.attempt();
		expect(t.toWorker).toHaveLength(0);
		// The first engine this tab starts is cold all the same: the tab looked first.
		state = 'ready';
		await t.starter.attempt();
		expect(t.toWorker[0]).toMatchObject({ type: 'engine-start', timing: true, cold: true });
		expect(looked).toEqual(['jarKept', 'hasJar', 'hasJar']);
		// A start that fails and is tried again finds the jar the first one asked for.
		t.fromWorker({ type: 'engine-state', state: 'failed', why: 'out of memory' });
		await t.starter.attempt();
		expect(t.toWorker.at(-1)).toMatchObject({ type: 'engine-start', cold: false });
	});

	it('a tab that finds the jar kept starts a warm engine, and with the log off looks for nothing', async () => {
		const fetcher = fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() });
		const warm = tab(async () => ({ state: 'ready', fetcher }), {
			timing: timings({ on: true }),
			jarKept: async () => true
		});
		await warm.starter.attempt();
		expect(warm.toWorker[0]).toMatchObject({ type: 'engine-start', cold: false });
		const jarKept = vi.fn(async () => false);
		const off = tab(async () => ({ state: 'ready', fetcher }), {
			timing: timings({ on: false }),
			jarKept
		});
		await off.starter.attempt();
		expect(off.toWorker[0]).not.toHaveProperty('cold');
		expect(jarKept).not.toHaveBeenCalled();
	});

	it('records nothing, and tells the engine nothing, when off', async () => {
		const timing = timings({ on: false });
		const t = await fetchOnce(timing);
		expect(t.toWorker[0]).toMatchObject({ type: 'engine-start', timing: false });
		expect(timing.log).toEqual([]);
	});
});

describe('one web request of the engine’s', () => {
	it('a fetcher that fails answers ERR, which Java turns into a failed network', async () => {
		const fetcher = { fetch: async () => Promise.reject(new Error('network error')) };
		expect(await relay(fetcher, encodeHead('GET', 'https://example.org/', []), '')).toBe(
			'ERR network error'
		);
	});

	it('remembers a refusal of the reader’s own network on its way past, and answers ERR', async () => {
		const refused = { host: 'nas.lan', port: '8080', asked: true };
		const error = Object.assign(new Error('refused: nas.lan is on your own network'), { refused });
		const fetcher = { fetch: async () => Promise.reject(error) };
		const remembered: unknown[] = [];
		const answer = await relay(
			fetcher,
			encodeHead('GET', 'http://nas.lan:8080/', []),
			'',
			(r, message) => remembered.push([r, message])
		);
		expect(answer).toBe('ERR refused: nas.lan is on your own network');
		expect(remembered).toEqual([[refused, 'refused: nas.lan is on your own network']]);
		// Any other failure is not one.
		await relay(
			{ fetch: async () => Promise.reject(new Error('network error')) },
			encodeHead('GET', 'https://a.example/', []),
			'',
			(r) => remembered.push(r)
		);
		expect(remembered).toHaveLength(1);
	});

	it('a GET sends no body', async () => {
		const fetcher = fetcherAnswering({ status: 200, headers: [], body: new Uint8Array() });
		await relay(fetcher, encodeHead('GET', 'https://example.org/', []), '');
		expect(fetcher.fetch).toHaveBeenCalledWith(expect.objectContaining({ body: null }));
	});
});
