/**
 * src/lib/cache/outbox.ts: the device's one outbox (doc/OFFLINE.md, "Writes
 * that wait"). What an answer means, one sender in order under one lock, the
 * reading doorstep taken in once, and each kind listing only its own. A Map
 * stands in for IndexedDB behind the same four calls; the reconnection itself
 * is the flow specs'.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxItem, QueueStore } from '$lib/cache/outbox';

function memory(): QueueStore & { items: Map<string, OutboxItem> } {
	const items = new Map<string, OutboxItem>();
	return {
		items,
		all: async () => [...items.values()],
		get: async (k) => items.get(k),
		put: async (i) => void items.set(i.key, structuredClone(i)),
		remove: async (k) => void items.delete(k)
	};
}

const DOOR = 'tsundoku.pending';
let local: Map<string, string>;
const doorstep = () => JSON.parse(local.get(DOOR) ?? '[]') as string[];

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let sent: { url: string; body: string }[];
let answer: (url: string, body: string) => Response | Promise<Response>;

beforeEach(() => {
	local = new Map();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => local.get(k) ?? null,
		setItem: (k: string, v: string) => void local.set(k, v),
		removeItem: (k: string) => void local.delete(k)
	});
	sent = [];
	answer = (url) => (url.includes('/api/reading') ? json({ saved: true }) : json({}, 201));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const body = String(init.body);
			sent.push({ url, body });
			return answer(url, body);
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
	vi.useRealTimers();
});

/** The outbox with both kinds a page loads, on [store]. */
async function load(store = memory()) {
	const outbox = await import('$lib/cache/outbox');
	const reading = await import('$lib/cache/pending');
	const highlights = await import('$lib/cache/pending-highlights');
	highlights.useQueueStore(store as never);
	return { outbox, reading, highlights, store };
}

const event = (id: string, kind = 'page', at = 1) =>
	JSON.stringify({ id, seriesId: 1, entryId: 2, kind, page: 3, at });

describe('what an answer means, for every kind', () => {
	it('every status, in full', async () => {
		const { arrival } = await import('$lib/cache/outbox');
		const verb = (s: number | null, sourceTries = true) => arrival(s, 0, sourceTries).do;
		expect(verb(null)).toBe('stop');
		for (let s = 100; s < 600; s++) {
			const want =
				s >= 200 && s < 300
					? 'sent'
					: [401, 403, 408, 429].includes(s)
						? 'stop'
						: s === 502
							? 'later'
							: s >= 400 && s < 500
								? 'refused'
								: 'stop';
			expect(verb(s), String(s)).toBe(want);
			// A kind without a source to wait on reads a 502 as the workstation's own.
			expect(verb(s, false), `${s} without source tries`).toBe(want === 'later' ? 'stop' : want);
		}
		expect(arrival(404, 0)).toEqual({ do: 'refused', why: 'gone' });
		expect(arrival(410, 0)).toEqual({ do: 'refused', why: 'gone' });
		expect(arrival(400, 0)).toEqual({ do: 'refused', why: 'refused' });
	});

	it('the reading kind drops what is refused for good and keeps what is refused for now', async () => {
		const { refusedForGood } = await import('$lib/cache/pending');
		expect([400, 404, 410, 422].map(refusedForGood)).toEqual([true, true, true, true]);
		expect([null, 401, 403, 408, 429, 500, 502, 503].map(refusedForGood)).toEqual(
			Array(8).fill(false)
		);
	});

	it.each([408, 429])(
		'a %i keeps a highlight and a reading event, and the rest behind them',
		async (status) => {
			const { reading, highlights, store } = await load();
			await highlights.queueHighlight(
				{ key: '7:1:', url: '/api/highlights/pages', body: { page: 1 }, entry: 7, label: 'P. 1' },
				10
			);
			reading.queuePending(event('a1', 'page', 20));
			answer = () => json({ message: 'slow down' }, status);
			await reading.flushPending();
			// One ask, and nothing after the first refusal for now.
			expect(sent).toHaveLength(1);
			expect([...store.items.keys()].sort()).toEqual(['7:1:', 'reading:a1']);
			expect([...store.items.values()].every((i) => i.refused === null)).toBe(true);
		}
	);
});

describe('one sender, in order', () => {
	it('sends every kind oldest first, by when each was made', async () => {
		const { reading, highlights, store } = await load();
		await highlights.queueHighlight(
			{ key: '7:1:', url: '/api/highlights/pages', body: { page: 1 }, entry: 7, label: 'P. 1' },
			15
		);
		reading.queuePending(event('a1', 'page', 10));
		reading.queuePending(event('a2', 'finish', 20));
		expect(await reading.flushPending()).toBe(2);
		expect(
			sent.map((s) => (s.url.includes('reading') ? JSON.parse(s.body).id : 'highlight'))
		).toEqual(['a1', 'highlight', 'a2']);
		expect(store.items.size).toBe(0);
		expect(doorstep()).toEqual([]);
	});

	it('one tab sends at a time where the browser has a lock; the other asks nothing', async () => {
		const held = new Set<string>();
		vi.stubGlobal('navigator', {
			locks: {
				async request(name: string, _o: unknown, f: (lock: unknown) => Promise<void>) {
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
		const shared = memory();
		const one = await load(shared);
		vi.resetModules();
		const two = await load(shared);
		expect(two.reading).not.toBe(one.reading);
		one.reading.queuePending(event('a1'));
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		answer = async () => {
			await gate;
			return json({ saved: true });
		};
		const a = one.reading.flushPending();
		// Let the first tab take the lock and the doorstep.
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		const b = two.reading.flushPending();
		expect(await b).toBe(0);
		release();
		expect(await a).toBe(1);
		expect(sent).toHaveLength(1);
		expect(shared.items.size).toBe(0);
	});
});

describe('the reading doorstep', () => {
	it('is taken into the store once, and never twice by two passes', async () => {
		const { reading, store } = await load();
		reading.queuePending(event('a1', 'page', 1));
		reading.queuePending(event('a2', 'finish', 2));
		answer = () => {
			throw new TypeError('Failed to fetch');
		};
		await reading.flushPending();
		// Taken in, then the workstation didn't answer: the store keeps both,
		// and the doorstep is empty.
		expect([...store.items.keys()]).toEqual(['reading:a1', 'reading:a2']);
		expect(doorstep()).toEqual([]);
		// A second pass finds nothing new to take in, and sends each once.
		answer = () => json({ saved: true });
		sent.length = 0;
		await reading.flushPending();
		expect(sent.map((s) => JSON.parse(s.body).id)).toEqual(['a1', 'a2']);
		expect(store.items.size).toBe(0);
	});

	it('an event on the doorstep twice (a pass cut off between its put and its remove) is one item', async () => {
		const { reading, store } = await load();
		const e = event('a1');
		local.set(DOOR, JSON.stringify([e]));
		answer = () => {
			throw new TypeError('Failed to fetch');
		};
		await reading.flushPending();
		local.set(DOOR, JSON.stringify([e]));
		await reading.flushPending();
		expect([...store.items.keys()]).toEqual(['reading:a1']);
	});

	it('an event from before the outbox, with no id, goes all the same', async () => {
		const { reading, store } = await load();
		local.set(DOOR, JSON.stringify(['{"seriesId":1,"entryId":2,"kind":"finish","at":5}']));
		expect(await reading.flushPending()).toBe(1);
		expect(sent.map((s) => s.body)).toEqual(['{"seriesId":1,"entryId":2,"kind":"finish","at":5}']);
		expect(store.items.size).toBe(0);
		expect(doorstep()).toEqual([]);
	});

	it('at its bound keeps a FINISH in place of the newest page, and refuses another page', async () => {
		const { reading } = await load();
		const full = Array.from({ length: 2000 }, (_, i) => event(`p${i}`));
		local.set(DOOR, JSON.stringify(full));
		reading.queuePending(event('late'));
		expect(doorstep()).toHaveLength(2000);
		expect(doorstep().at(-1)).toBe(full.at(-1));
		reading.queuePending(event('done', 'finish'));
		expect(doorstep()).toHaveLength(2000);
		expect(doorstep().at(-1)).toBe(event('done', 'finish'));
		expect(doorstep()).not.toContain(full.at(-1));
		expect(doorstep()[0]).toBe(full[0]);
	});
});

describe('each kind lists only its own', () => {
	it('a reading event waiting beside a highlight is no waiting page', async () => {
		const { reading, highlights, store } = await load();
		await highlights.queueHighlight(
			{ key: '7:1:', url: '/api/highlights/pages', body: { page: 1 }, entry: 7, label: 'P. 1' },
			10
		);
		reading.queuePending(event('a1'));
		answer = (url) => {
			if (url.includes('/api/reading')) throw new TypeError('Failed to fetch');
			return json({}, 503);
		};
		await reading.flushPending();
		expect([...store.items.keys()].sort()).toEqual(['7:1:', 'reading:a1']);
		expect((await highlights.waitingHighlights()).map((i) => i.key)).toEqual(['7:1:']);
		expect(await highlights.refusedHighlights()).toEqual([]);
	});

	it('an item kept before the outbox had kinds is a highlight', async () => {
		const { highlights, store } = await load();
		store.items.set('7:2:', {
			key: '7:2:',
			url: '/api/highlights/pages',
			body: { page: 2 },
			at: 1,
			tries: 0,
			refused: null,
			...{ entry: 7, label: 'P. 2' }
		});
		expect((await highlights.waitingHighlights()).map((i) => i.key)).toEqual(['7:2:']);
	});

	it("a reading send is not told to the highlights' listeners", async () => {
		const { outbox, highlights } = await load();
		const heard: unknown[] = [];
		const off = highlights.onQueueChange((c) => heard.push(c));
		outbox.told([{ item: { key: 'reading:a1', kind: 'reading' }, answer: { saved: true } }]);
		// A change that names nothing (a write put, a take-back) is still told: screens re-read.
		outbox.changed();
		expect(heard).toEqual([{ sent: [], refused: [] }]);
		off();
	});
});

describe('mayQueue', () => {
	it('refuses a hidden series, reveal and incognito, each alone', async () => {
		const { mayQueue } = await import('$lib/cache/outbox');
		expect(mayQueue({})).toBe(true);
		expect(mayQueue({ hidden: false, reveal: false, incognito: false })).toBe(true);
		expect(mayQueue({ hidden: true })).toBe(false);
		expect(mayQueue({ reveal: true })).toBe(false);
		expect(mayQueue({ incognito: true })).toBe(false);
	});
});
