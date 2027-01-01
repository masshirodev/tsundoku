/**
 * src/lib/cache/outbox.ts: the device's one outbox (doc/OFFLINE.md, "Writes
 * that wait"). What an answer means, one sender in order under one lock, the
 * reading doorstep taken in once, and each kind listing only its own. A Map
 * stands in for IndexedDB behind the same four calls; the reconnection itself
 * is the flow specs'.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxChange, OutboxItem, QueueStore } from '$lib/cache/outbox';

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

describe('saves on the outbox', () => {
	/** The form each POST carried, by URL. */
	let posted: { url: string; fields: Record<string, string> }[];
	let reply: (url: string) => Response | Promise<Response>;
	beforeEach(() => {
		posted = [];
		reply = () => json({ type: 'success', status: 204 });
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				posted.push({
					url,
					fields: Object.fromEntries(init.body as FormData) as Record<string, string>
				});
				return reply(url);
			})
		);
	});
	async function loadSaves() {
		const store = memory();
		const outbox = await import('$lib/cache/outbox');
		const saves = await import('$lib/cache/pending-saves');
		outbox.useOutboxStore(store);
		return { outbox, saves, store };
	}

	it('one item per field: a later save replaces the waiting one, so FAV on then off sends one, the last', async () => {
		const { outbox, saves, store } = await loadSaves();
		expect(await saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {})).toBe(
			true
		);
		expect(await saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '0' } }, {})).toBe(
			true
		);
		expect(
			await saves.queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {})
		).toBe(true);
		expect([...store.items.keys()].sort()).toEqual(['save:fav:5', 'save:rating:5']);
		await outbox.flushOutbox();
		expect(posted).toEqual([
			{ url: '/series/5?/favourite', fields: { on: '0' } },
			{ url: '/series/5?/rate', fields: { rating: '4' } }
		]);
		expect(store.items.size).toBe(0);
	});

	/** A BroadcastChannel that keeps what this tab posts to the others. */
	function channelPosts() {
		const posted: unknown[] = [];
		vi.stubGlobal(
			'BroadcastChannel',
			class {
				postMessage(m: unknown) {
					posted.push(m);
				}
				addEventListener() {}
			}
		);
		return posted;
	}

	it('the other tabs hear a pass’s sends by key and kind, and nothing of a put or a take-back', async () => {
		const posted = channelPosts();
		const { outbox, saves } = await loadSaves();
		const heard: OutboxChange[] = [];
		outbox.onOutboxChange((c) => heard.push(c));
		await saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
		await saves.queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await saves.takeBackSave('rating:5');
		// This tab's screens read again at each, and no change names a save.
		expect(heard).toEqual([
			{ sent: [], refused: [] },
			{ sent: [], refused: [] },
			{ sent: [], refused: [] }
		]);
		expect(posted).toEqual([]);
		heard.length = 0;
		await outbox.flushOutbox();
		const sent = [{ item: { key: 'save:fav:5', kind: 'save' }, answer: null }];
		expect(posted).toEqual([{ sent, refused: [] }]);
		expect(heard).toEqual([{ sent, refused: [] }]);
	});

	it('with no BroadcastChannel, a pass’s end names nothing and says anything may have gone, in this tab only', async () => {
		vi.stubGlobal('BroadcastChannel', undefined);
		const { outbox, saves } = await loadSaves();
		const heard: OutboxChange[] = [];
		outbox.onOutboxChange((c) => heard.push(c));
		await saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
		heard.length = 0;
		await outbox.flushOutbox();
		expect(heard).toEqual([
			{ sent: [{ item: { key: 'save:fav:5', kind: 'save' }, answer: null }], refused: [] },
			{ sent: [], refused: [], anyKey: true }
		]);
		// With one, the same pass says no such thing.
		vi.resetModules();
		channelPosts();
		const again = await loadSaves();
		const told: OutboxChange[] = [];
		again.outbox.onOutboxChange((c) => told.push(c));
		await again.saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
		await again.outbox.flushOutbox();
		expect(told.some((c) => 'anyKey' in c)).toBe(false);
	});

	it('taken back, it is never sent', async () => {
		const { outbox, saves, store } = await loadSaves();
		await saves.queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await saves.takeBackSave('rating:5');
		await outbox.flushOutbox();
		expect(posted).toEqual([]);
		expect(store.items.size).toBe(0);
	});

	it('a TAG added then taken off with nobody answering leaves nothing waiting and sends nothing; the other way round too', async () => {
		const { outbox, store } = await loadSaves();
		const { formSave, formSaveOrUndo } = await import('$lib/saves.svelte');
		// enhance's result for a POST that got no answer: an error with no status.
		const unanswered = { type: 'error', error: new TypeError('offline') } as const;
		const key = 'tag:5:genre%3ADrama';
		const add = { pick: 'genre:Drama' };
		const remove = { namespace: 'genre', value: 'Drama' };
		expect(await formSave(key, new AbortController())(unanswered, '/series/5?/tag', add, {})).toBe(
			'queued'
		);
		expect([...store.items.keys()]).toEqual([`save:${key}`]);
		// The screen's word: the tag is drawn only because its add waits.
		expect(
			await formSaveOrUndo(key, true, new AbortController())(
				unanswered,
				'/series/5?/untag',
				remove,
				{}
			)
		).toBe('undone');
		expect(store.items.size).toBe(0);
		// Stored, then taken off and added back offline: the add undoes the waiting removal.
		expect(
			await formSave(key, new AbortController())(unanswered, '/series/5?/untag', remove, {})
		).toBe('queued');
		expect(
			await formSaveOrUndo(key, true, new AbortController())(unanswered, '/series/5?/tag', add, {})
		).toBe('undone');
		expect(store.items.size).toBe(0);
		await outbox.flushOutbox();
		expect(posted).toEqual([]);
		// A press that undoes nothing waits as `formSave`'s does; one answered is the workstation's.
		expect(
			await formSaveOrUndo(key, false, new AbortController())(
				unanswered,
				'/series/5?/untag',
				remove,
				{}
			)
		).toBe('queued');
		expect(
			await formSaveOrUndo(key, true, new AbortController())(
				{ type: 'success', status: 204 },
				'/series/5?/tag',
				add,
				{}
			)
		).toBe(true);
		expect(store.items.size).toBe(0);
		expect(
			await formSaveOrUndo(key, true, new AbortController())(
				{ type: 'failure', status: 400 },
				'/series/5?/tag',
				add,
				{}
			)
		).toBe(false);
	});

	it('a NEW SHELF never waits: sent twice it would make two shelves; a chip of one that exists does', async () => {
		const { saves, store } = await loadSaves();
		expect(
			await saves.queueSave('shelf:5:new', '/series/5?/shelf', { form: { name: 'Later' } }, {})
		).toBe(false);
		expect(
			await saves.queueSave(
				'shelf:5:3',
				'/series/5?/shelf',
				{ form: { collection: '3', on: '1' } },
				{}
			)
		).toBe(true);
		expect([...store.items.keys()]).toEqual(['save:shelf:5:3']);
	});

	it('a NEW SHELF never waits at any of its doors, the library’s and the ADD band’s included', async () => {
		const { saves, store } = await loadSaves();
		for (const url of ['/?/newShelf', '/series/5?/newShelf', '/series/5?/newShelfAdded'])
			expect(await saves.queueSave('shelf:5:new', url, { form: { name: 'Later' } }, {})).toBe(
				false
			);
		// Nor a chip-shaped body sent to one: the address is what makes a shelf.
		expect(
			await saves.queueSave('shelf:5:3', '/?/newShelf', { form: { collection: '3', on: '1' } }, {})
		).toBe(false);
		expect(store.items.size).toBe(0);
	});

	it('a press over several series waits whole or not at all', async () => {
		const { outbox, saves, store } = await loadSaves();
		const item = (id: number, facts = {}) => ({
			key: `hide:${id}`,
			url: '/?/hideAll',
			body: { form: { id: String(id) } },
			facts
		});
		// One of them may not wait: none does.
		expect(await saves.queueSaves([item(1), item(2, { hidden: true })])).toBe(false);
		expect(store.items.size).toBe(0);
		// Each its own one-series request to the same action, sent oldest first.
		expect(await saves.queueSaves([item(1), item(2)])).toBe(true);
		expect([...store.items.keys()].sort()).toEqual(['save:hide:1', 'save:hide:2']);
		await outbox.flushOutbox();
		expect(posted).toEqual([
			{ url: '/?/hideAll', fields: { id: '1' } },
			{ url: '/?/hideAll', fields: { id: '2' } }
		]);
		expect(await saves.queueSaves([])).toBe(false);
	});

	it('a press over several series whose device keeps only some takes back the ones it put', async () => {
		const { saves, store } = await loadSaves();
		const put = store.put.bind(store);
		store.put = async (i) => {
			if (i.key === 'save:hide:2') throw new Error('quota');
			return put(i);
		};
		const item = (id: number) => ({
			key: `hide:${id}`,
			url: '/?/hideAll',
			body: { form: { id: String(id) } },
			facts: {}
		});
		expect(await saves.queueSaves([item(1), item(2), item(3)])).toBe(false);
		expect(store.items.size).toBe(0);
	});

	it('the refused are forgotten by whose band told them: a setting’s apart from a series’', async () => {
		const { outbox, saves, store } = await loadSaves();
		reply = () => json({ type: 'failure', status: 400, data: '[]' });
		await saves.queueSave(
			'setting:anime.audio',
			'/settings?/set',
			{ form: { id: 'anime.audio', v: '"x"' } },
			{}
		);
		await saves.queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await outbox.flushOutbox();
		expect((await saves.savesOnOutbox()).filter((s) => s.refused)).toHaveLength(2);
		await saves.forgetRefusedSaves((k) => k.startsWith('setting:'));
		expect([...store.items.keys()]).toEqual(['save:rating:5']);
	});

	it('a hidden series, reveal or incognito never leaves a save waiting', async () => {
		const { saves, store } = await loadSaves();
		for (const facts of [{ hidden: true }, { reveal: true }, { incognito: true }])
			expect(
				await saves.queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, facts)
			).toBe(false);
		expect(store.items.size).toBe(0);
	});

	it('reads an action’s answer: a redirect is taken, its 404 and its failure are refused and kept to be told, the rest wait', async () => {
		const { outbox, saves, store } = await loadSaves();
		const answers: Record<string, () => Response | Promise<Response>> = {
			// HIDE with reveal off ends on the library.
			'/series/1?/hide': () => json({ type: 'redirect', status: 303, location: '/' }),
			// `target()`'s error(404): the series gone, or hidden since.
			'/series/2?/rate': () => json({ type: 'error', error: { message: 'not found' } }, 404),
			// An action's own `fail(400)`: answered 200, with its status inside.
			'/series/3?/rate': () => json({ type: 'failure', status: 400, data: '[]' }),
			// The workstation's own failure, and no answer: both wait.
			'/series/4?/rate': () => new Response('down', { status: 503 }),
			'/series/6?/rate': () => Promise.reject(new TypeError('offline'))
		};
		reply = (url) => answers[url]();
		await saves.queueSave('hide:1', '/series/1?/hide', { form: { on: '1' } }, {});
		for (const id of [2, 3, 4, 6])
			await saves.queueSave(`rating:${id}`, `/series/${id}?/rate`, { form: { rating: '2' } }, {});
		const told: string[][] = [];
		outbox.onOutboxChange((c) => c.refused.length && told.push(c.refused.map((r) => r.key)));
		// A computer's pass ends at the first that waits; each pass after takes the next.
		for (let i = 0; i < 3; i++) await outbox.flushOutbox();
		const left = Object.fromEntries(
			[...store.items.values()].map((i) => [i.key, { refused: i.refused, tries: i.tries }])
		);
		expect(left).toEqual({
			'save:rating:2': { refused: 'gone', tries: 0 },
			'save:rating:3': { refused: 'refused', tries: 0 },
			'save:rating:4': { refused: null, tries: 3 },
			// Behind the one that waits: never asked yet.
			'save:rating:6': { refused: null, tries: 0 }
		});
		expect(told.flat().sort()).toEqual(['save:rating:2', 'save:rating:3']);
		expect((await saves.savesOnOutbox()).filter((s) => s.refused)).toHaveLength(2);
		await saves.forgetRefusedSaves();
		expect([...store.items.keys()].sort()).toEqual(['save:rating:4', 'save:rating:6']);
	});

	it('a HIDE answered 404 went: the series is hidden already (one sent again) or gone, and nothing is told', async () => {
		const { outbox, saves, store } = await loadSaves();
		reply = () => json({ type: 'error', error: { message: 'not found' } }, 404);
		await saves.queueSave('hide:7', '/series/7?/hide', { form: { on: '1' } }, {});
		const told: string[] = [];
		outbox.onOutboxChange((c) => told.push(...c.refused.map((r) => r.key)));
		await outbox.flushOutbox();
		expect(posted).toHaveLength(1);
		expect(store.items.size).toBe(0);
		expect(told).toEqual([]);
	});
});
