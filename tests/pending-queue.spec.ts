import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storedPlace } from '$lib/reader/strip-place';

/**
 * The reader's offline progress queue (src/lib/cache/pending.ts; doc/OFFLINE.md,
 * "Reading offline doesn't lose stats"). The first flush after a reconnection
 * often meets a workstation still starting, and that answer must keep the queue.
 */

const KEY = 'tsundoku.pending';
let store: Map<string, string>;

beforeEach(() => {
	store = new Map();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

const queued = () => JSON.parse(store.get(KEY) ?? '[]') as string[];

/** The server's answer: JSON, as /api/reading gives. */
const json = (status: number) =>
	new Response(status === 204 ? null : '{"saved":true}', {
		status,
		headers: { 'content-type': 'application/json' }
	});

/** A fresh module with three events waiting, and fetch answering each call from `answers`. */
async function withQueue(answers: (number | 'network')[]) {
	const { flushPending, queuePending } = await import('$lib/cache/pending');
	for (const n of [1, 2, 3]) queuePending(`{"n":${n}}`);
	const sent: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url: string, init: RequestInit) => {
			sent.push(String(init.body));
			const a = answers.shift() ?? 200;
			if (a === 'network') throw new TypeError('Failed to fetch');
			return json(a);
		})
	);
	return { flushPending, sent };
}

describe('flushPending', () => {
	it('sends everything when the workstation takes it', async () => {
		const { flushPending, sent } = await withQueue([200, 200, 200]);
		await flushPending();
		expect(sent).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
		expect(store.has(KEY)).toBe(false);
	});

	it.each([500, 502, 503, 504])('keeps every event on a %i', async (status) => {
		const { flushPending, sent } = await withQueue([status]);
		await flushPending();
		expect(sent).toHaveLength(1);
		expect(queued()).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
	});

	it('keeps every event when nothing answers', async () => {
		const { flushPending } = await withQueue(['network']);
		await flushPending();
		expect(queued()).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
	});

	it.each([401, 403, 408, 429])('keeps every event on a %i', async (status) => {
		const { flushPending } = await withQueue([status]);
		await flushPending();
		expect(queued()).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
	});

	it.each([400, 404, 410])('drops only the event a %i refuses, and goes on', async (status) => {
		const { flushPending, sent } = await withQueue([200, status, 200]);
		await flushPending();
		expect(sent).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
		expect(store.has(KEY)).toBe(false);
	});

	it('stops at a 503 after sending what went before, keeping the rest in order', async () => {
		const { flushPending } = await withQueue([200, 503]);
		await flushPending();
		expect(queued()).toEqual(['{"n":2}', '{"n":3}']);
	});
});

describe('the web edition, whose server goes with the tab (postReading, closeReading)', () => {
	/** fetch that waits for `release` before answering `status`, and records what it sent. */
	async function held(status: number | 'network' = 200) {
		const mod = await import('$lib/cache/pending');
		const sent: string[] = [];
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: RequestInit) => {
				sent.push(String(init.body));
				await gate;
				if (status === 'network') throw new TypeError('Failed to fetch');
				return json(status);
			})
		);
		return { ...mod, sent, release };
	}

	it('keeps an event from before it is sent until the server has it', async () => {
		const { postReading, sent, release } = await held(200);
		const answer = postReading('{"finish":1}', true);
		// The tab could close now: the event is already kept.
		expect(queued()).toEqual(['{"finish":1}']);
		release();
		expect((await answer)?.ok).toBe(true);
		expect(sent).toEqual(['{"finish":1}']);
		expect(store.has(KEY)).toBe(false);
	});

	it('leaves it kept when no answer came, for the next start', async () => {
		const { postReading, release } = await held('network');
		const answer = postReading('{"finish":1}', true);
		release();
		expect(await answer).toBeNull();
		expect(queued()).toEqual(['{"finish":1}']);
	});

	it('lets go of one the server refuses for good, and keeps one it could not take yet', async () => {
		const refused = await held(404);
		const a = refused.postReading('{"gone":1}', true);
		refused.release();
		await a;
		expect(store.has(KEY)).toBe(false);
		vi.resetModules();
		const busy = await held(503);
		const b = busy.postReading('{"later":1}', true);
		busy.release();
		await b;
		expect(queued()).toEqual(['{"later":1}']);
	});

	it('never sends an event twice from one tab: a flush leaves the one on its way', async () => {
		const { postReading, flushPending, queuePending, sent, release } = await held(200);
		queuePending('{"older":1}');
		const answer = postReading('{"finish":1}', true);
		const flushed = flushPending();
		release();
		await answer;
		expect(await flushed).toBe(1);
		expect(sent.filter((b) => b === '{"finish":1}')).toHaveLength(1);
		expect(sent).toContain('{"older":1}');
		expect(store.has(KEY)).toBe(false);
	});

	it('keeps the close for the next start, with no beacon to a server that is going', async () => {
		const { closeReading } = await import('$lib/cache/pending');
		const beacon = vi.fn(() => true);
		vi.stubGlobal('navigator', { sendBeacon: beacon });
		closeReading('{"close":1}', true, true);
		expect(beacon).not.toHaveBeenCalled();
		expect(queued()).toEqual(['{"close":1}']);
	});

	it('beacons as before in the self-hosted app, keeping it only when that fails', async () => {
		const { closeReading } = await import('$lib/cache/pending');
		const beacon = vi.fn(() => true);
		vi.stubGlobal('navigator', { sendBeacon: beacon });
		closeReading('{"close":1}', true, false);
		expect(beacon).toHaveBeenCalledOnce();
		expect(store.has(KEY)).toBe(false);
		beacon.mockReturnValue(false);
		closeReading('{"close":2}', true, false);
		expect(queued()).toEqual(['{"close":2}']);
		closeReading('{"close":3}', false, false);
		expect(queued()).toEqual(['{"close":2}', '{"close":3}']);
	});

	// On a computer too: an answer that stalls, or a page closed before it
	// came, would otherwise take the event with it.
	it('keeps an event from before it is sent in the self-hosted app too, until the server has it', async () => {
		const ok = await held(200);
		const a = ok.postReading('{"page":1}', false);
		expect(queued()).toEqual(['{"page":1}']);
		ok.release();
		await a;
		expect(store.has(KEY)).toBe(false);
		vi.resetModules();
		const down = await held('network');
		const b = down.postReading('{"page":2}', false);
		expect(queued()).toEqual(['{"page":2}']);
		down.release();
		expect(await b).toBeNull();
		expect(queued()).toEqual(['{"page":2}']);
	});

	// Firefox sends a keepalive request past the service worker, and a static
	// host answers it with the app's page, 200 (web/keepalive.js). That took
	// nothing, and must not let go of the event.
	it('keeps an event answered with a page instead of the server', async () => {
		const { postReading, flushPending, queuePending } = await import('$lib/cache/pending');
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response('<!doctype html><html></html>', {
						status: 200,
						headers: { 'content-type': 'text/html' }
					})
			)
		);
		await postReading('{"finish":1}', true);
		expect(queued()).toEqual(['{"finish":1}']);
		queuePending('{"older":1}');
		expect(await flushPending()).toBe(0);
		expect(queued()).toEqual(['{"finish":1}', '{"older":1}']);
	});

	it('sends no keepalive request in the web edition', async () => {
		const { postReading } = await import('$lib/cache/pending');
		const seen: RequestInit[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: string, init: RequestInit) => {
				seen.push(init);
				return json(200);
			})
		);
		await postReading('{"page":1}', true);
		await postReading('{"page":2}', false);
		expect(seen.map((i) => i.keepalive)).toEqual([false, true]);
	});
});

describe('an answer that never comes, two tabs and the timer', () => {
	afterEach(() => vi.useRealTimers());

	/** fetch that never answers unless aborted, as a workstation stopped mid-answer. */
	const stalled = vi.fn(
		(_url: string, init: RequestInit) =>
			new Promise<Response>((_, reject) =>
				init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
			)
	);

	it('gives a stalled send up after its time, keeps the event, and the next flush still runs', async () => {
		vi.useFakeTimers();
		const { ANSWER_MS } = await import('$lib/cache/pending-highlights');
		const { postReading, flushPending } = await import('$lib/cache/pending');
		vi.stubGlobal('fetch', stalled);
		const answer = postReading('{"finish":1}', false);
		await vi.advanceTimersByTimeAsync(ANSWER_MS);
		expect(await answer).toBeNull();
		expect(queued()).toEqual(['{"finish":1}']);
		// The queue's own send stalls the same way, and lets go of the flag after its time.
		const first = flushPending();
		await vi.advanceTimersByTimeAsync(ANSWER_MS);
		expect(await first).toBe(0);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => json(200))
		);
		expect(await flushPending()).toBe(1);
		expect(store.has(KEY)).toBe(false);
	});

	it('sends a waiting event on its timer, with no online event', async () => {
		vi.useFakeTimers();
		const { RETRY_MS } = await import('$lib/cache/pending-highlights');
		const { postReading } = await import('$lib/cache/pending');
		const sent: string[] = [];
		let up = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: string, init: RequestInit) => {
				sent.push(String(init.body));
				if (!up) throw new TypeError('Failed to fetch');
				return json(200);
			})
		);
		await postReading('{"page":1}', false);
		expect(queued()).toEqual(['{"page":1}']);
		up = true;
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(sent).toEqual(['{"page":1}', '{"page":1}']);
		expect(store.has(KEY)).toBe(false);
		// Nothing left: the timer stops.
		await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
		expect(sent).toHaveLength(2);
	});

	it('lets one tab send at a time where the browser has a lock', async () => {
		// One holder per name, as navigator.locks gives with ifAvailable.
		const held = new Set<string>();
		vi.stubGlobal('navigator', {
			locks: {
				async request(
					name: string,
					_o: { ifAvailable: boolean },
					f: (lock: unknown) => Promise<void>
				) {
					if (held.has(name)) return f(null);
					held.add(name);
					try {
						return await f({ name });
					} finally {
						held.delete(name);
					}
				}
			}
		});
		const one = await import('$lib/cache/pending');
		vi.resetModules();
		const two = await import('$lib/cache/pending');
		expect(two).not.toBe(one);
		one.queuePending('{"finish":1}');
		const sent: string[] = [];
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: string, init: RequestInit) => {
				sent.push(String(init.body));
				await gate;
				return json(200);
			})
		);
		const a = one.flushPending();
		const b = two.flushPending();
		expect(await b).toBe(0);
		release();
		expect(await a).toBe(1);
		expect(sent).toEqual(['{"finish":1}']);
		expect(store.has(KEY)).toBe(false);
	});

	it('counts an event the server already had as nothing new', async () => {
		const { flushPending, queuePending } = await import('$lib/cache/pending');
		queuePending('{"id":"a1","finish":1}');
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response('{"saved":true,"repeat":true}', {
						headers: { 'content-type': 'application/json' }
					})
			)
		);
		expect(await flushPending()).toBe(0);
		expect(store.has(KEY)).toBe(false);
	});
});

describe('eventId', () => {
	it('is 32 hex digits, made without crypto.randomUUID, and a new one each time', async () => {
		vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(crypto) });
		const { eventId } = await import('$lib/cache/pending');
		const a = eventId();
		expect(a).toMatch(/^[0-9a-f]{32}$/);
		expect(eventId()).not.toBe(a);
	});
});

describe('sendProgress, the readers’ and the player’s one send', () => {
	const fields = { seriesId: 3, entryId: 7, page: 120, length: 1440, durationMs: 15_000 };

	it('posts the event with its moment and its own id, kept until the server has it', async () => {
		const { sendProgress } = await import('$lib/cache/pending');
		const seen: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: string, init: RequestInit) => {
				seen.push(String(init.body));
				expect(queued()).toEqual([String(init.body)]);
				return json(200);
			})
		);
		const before = Date.now();
		const res = await sendProgress('finish', fields);
		expect(res?.ok).toBe(true);
		const body = JSON.parse(seen[0]) as Record<string, unknown>;
		expect(body).toMatchObject({ ...fields, kind: 'finish' });
		expect(body.id).toMatch(/^[0-9a-f]{32}$/);
		expect(body.at).toBeGreaterThanOrEqual(before);
		expect(store.has(KEY)).toBe(false);
	});

	it('keeps a FINISH that found no workstation, on a computer as in a tab', async () => {
		const { sendProgress } = await import('$lib/cache/pending');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('Failed to fetch');
			})
		);
		expect(await sendProgress('finish', fields)).toBeNull();
		expect(queued().map((b) => JSON.parse(b).kind)).toEqual(['finish']);
	});

	it('posts a close that is not the page going, and beacons only the one that is', async () => {
		const { sendProgress } = await import('$lib/cache/pending');
		const beacon = vi.fn(() => true);
		vi.stubGlobal('navigator', { sendBeacon: beacon, onLine: true });
		const posted = vi.fn(async () => json(200));
		vi.stubGlobal('fetch', posted);
		await sendProgress('close', fields);
		expect(posted).toHaveBeenCalledOnce();
		expect(beacon).not.toHaveBeenCalled();
		expect(await sendProgress('close', fields, { leaving: true })).toBeNull();
		expect(beacon).toHaveBeenCalledOnce();
		expect(posted).toHaveBeenCalledOnce();
		expect(store.has(KEY)).toBe(false);
	});
	// Pins the transport the strip's place already had (it passes on the queue
	// as it stood before the strip sent one): the event's body is kept and sent
	// whole. That the strip's place reaches a send at all is
	// tests/reader-resume-flow.e2e.ts', through the reader's own `send`.
	it('keeps the strip’s place in the page with a close left offline, and sends it with the event', async () => {
		const { sendProgress, flushPending } = await import('$lib/cache/pending');
		vi.stubGlobal('navigator', { sendBeacon: vi.fn(() => true), onLine: false });
		// Stored with its page, as the reader sends it.
		const offset = storedPlace(2, 7001);
		const strip = { seriesId: 3, entryId: 7, page: 2, offset, durationMs: 4_000 };
		expect(await sendProgress('close', strip, { leaving: true })).toBeNull();
		expect(queued().map((b) => JSON.parse(b))).toMatchObject([{ kind: 'close', page: 2, offset }]);
		const sent: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: string, init: RequestInit) => {
				sent.push(String(init.body));
				return json(200);
			})
		);
		vi.stubGlobal('navigator', { onLine: true });
		await flushPending();
		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0])).toMatchObject({ ...strip, kind: 'close' });
		expect(store.has(KEY)).toBe(false);
	});
});
