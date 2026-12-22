import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formSave, postAction, saveAction, saves, type FailedSave } from '../src/lib/saves.svelte';
import {
	flushOutbox,
	useOutboxStore,
	type OutboxItem,
	type QueueStore
} from '../src/lib/cache/outbox';
import { queueSave } from '../src/lib/cache/pending-saves';
import { ANSWER_MS } from '../src/lib/net/send';
import { coverSaveKey } from '../src/lib/library/cover-menu';

// The store behind the bands (doc/WAITING.md, "Writes that fail"): a list
// keyed by save, whose callers on the series screen and in the
// reader only ever pass one failure at a time.

const failure = (key: string, over: Partial<FailedSave> = {}): FailedSave => ({
	what: `${key} NOT SAVED`,
	putBackLabel: 'PUT BACK',
	key,
	retry: vi.fn(async () => false),
	putBack: vi.fn(),
	...over
});

/** A retry the test answers by hand, so it can act while it is out. */
function heldRetry() {
	let answer!: (ok: boolean) => void;
	const retry = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
	return { retry, answer: (ok: boolean) => answer(ok) };
}

const keys = () => saves.failed.map((f) => f.key);

afterEach(() => {
	for (const k of keys()) saves.clear(k);
});

describe('the list of failures', () => {
	it('starts empty, and holds one per key', () => {
		expect(saves.failed).toEqual([]);
		saves.fail(failure('fav:1'));
		saves.fail(failure('rating:1'));
		expect(keys()).toEqual(['fav:1', 'rating:1']);
		expect(saves.unsaved('fav:1')).toBe(true);
		expect(saves.unsaved('rating:1')).toBe(true);
		expect(saves.unsaved('rating:2')).toBe(false);
	});

	it('keeps only the newest of the same key, as the newest in line', () => {
		const old = failure('fav:1', { what: 'OLD' });
		const next = failure('fav:1', { what: 'NEW' });
		saves.fail(old);
		saves.fail(failure('rating:2'));
		saves.fail(next);
		expect(keys()).toEqual(['rating:2', 'fav:1']);
		expect(saves.failed[1]).toBe(next);
	});

	it('never reads one kind of key as another: a cover is not a rating', () => {
		saves.fail(failure('cover:12'));
		expect(saves.unsaved('cover:12')).toBe(true);
		expect(saves.unsaved('rating:12')).toBe(false);
		expect(saves.unsaved('fav:12')).toBe(false);
	});

	it('holds what it was given, so a failure can be known by identity', () => {
		const f = failure('fav:1');
		saves.fail(f);
		expect(saves.failed[0]).toBe(f);
	});
});

describe('retry(key)', () => {
	it('clears only its own failure when it lands', async () => {
		saves.fail(failure('fav:1', { retry: async () => true }));
		saves.fail(failure('fav:2'));
		await saves.retry('fav:1');
		expect(keys()).toEqual(['fav:2']);
	});

	it('leaves the failure when it does not land, and retries nothing else', async () => {
		const other = failure('fav:2');
		saves.fail(failure('fav:1'));
		saves.fail(other);
		await saves.retry('fav:1');
		expect(keys()).toEqual(['fav:1', 'fav:2']);
		expect(other.retry).not.toHaveBeenCalled();
	});

	it('does nothing for a key no failure holds', async () => {
		saves.fail(failure('fav:1'));
		await saves.retry('fav:9');
		expect(keys()).toEqual(['fav:1']);
	});

	it('a retry landing after another key failed keeps that failure', async () => {
		const held = heldRetry();
		saves.fail(failure('fav:1', { retry: held.retry }));
		const out = saves.retry('fav:1');
		saves.fail(failure('fav:2'));
		held.answer(true);
		await out;
		expect(keys()).toEqual(['fav:2']);
	});

	it('clear while its retry is out: the failure stays cleared when it lands', async () => {
		const held = heldRetry();
		saves.fail(failure('fav:1', { retry: held.retry }));
		const out = saves.retry('fav:1');
		saves.clear('fav:1');
		expect(keys()).toEqual([]);
		held.answer(false);
		await out;
		expect(keys()).toEqual([]);
	});

	it('clear, then the same key fails anew while the old retry is out: landing leaves the new one', async () => {
		const held = heldRetry();
		saves.fail(failure('fav:1', { retry: held.retry }));
		const out = saves.retry('fav:1');
		saves.clear('fav:1');
		const fresh = failure('fav:1', { what: 'NEWER' });
		saves.fail(fresh);
		held.answer(true);
		await out;
		expect(saves.failed).toEqual([fresh]);
	});

	it('a newer failure of the same key replaces it while the retry is out, and survives the landing', async () => {
		const held = heldRetry();
		saves.fail(failure('rating:1', { retry: held.retry }));
		const out = saves.retry('rating:1');
		const fresh = failure('rating:1', { what: 'RATING 9' });
		saves.fail(fresh);
		held.answer(true);
		await out;
		expect(saves.failed).toEqual([fresh]);
	});

	it('a second tap while the retry is out does not send it twice', async () => {
		const held = heldRetry();
		saves.fail(failure('fav:1', { retry: held.retry }));
		const first = saves.retry('fav:1');
		await saves.retry('fav:1');
		expect(held.retry).toHaveBeenCalledTimes(1);
		held.answer(true);
		await first;
		expect(keys()).toEqual([]);
	});

	it('a retry that throws lets the next one try, and keeps the failure', async () => {
		let calls = 0;
		const retry = async () => {
			calls++;
			if (calls === 1) throw new Error('lost');
			return true;
		};
		saves.fail(failure('fav:1', { retry }));
		await expect(saves.retry('fav:1')).rejects.toThrow('lost');
		expect(keys()).toEqual(['fav:1']);
		await saves.retry('fav:1');
		expect(calls).toBe(2);
		expect(keys()).toEqual([]);
	});
});

describe('putBack(key)', () => {
	it('puts back only its own failure, and ends only that one', () => {
		const a = failure('fav:1');
		const b = failure('fav:2');
		saves.fail(a);
		saves.fail(b);
		saves.putBack('fav:2');
		expect(b.putBack).toHaveBeenCalledTimes(1);
		expect(a.putBack).not.toHaveBeenCalled();
		expect(keys()).toEqual(['fav:1']);
	});

	it('does nothing for a key no failure holds', () => {
		const a = failure('fav:1');
		saves.fail(a);
		saves.putBack('fav:9');
		expect(a.putBack).not.toHaveBeenCalled();
		expect(keys()).toEqual(['fav:1']);
	});
});

describe('nudge', () => {
	it('tries each failure once, and loses none that does not land', async () => {
		const a = failure('fav:1');
		const b = failure('fav:2', { retry: vi.fn(async () => true) });
		const c = failure('rating:3');
		saves.fail(a);
		saves.fail(b);
		saves.fail(c);
		saves.nudge();
		await vi.waitFor(() => expect(keys()).toEqual(['fav:1', 'rating:3']));
		for (const f of [a, b, c]) expect(f.retry).toHaveBeenCalledTimes(1);
	});

	it('a nudge while one is still out does not double it, and still tries the rest', async () => {
		const held = heldRetry();
		const b = failure('fav:2');
		saves.fail(failure('fav:1', { retry: held.retry }));
		saves.fail(b);
		saves.nudge();
		saves.nudge();
		await vi.waitFor(() => expect(b.retry).toHaveBeenCalledTimes(1));
		expect(held.retry).toHaveBeenCalledTimes(1);
		// One still out, one settled: the next nudge tries the settled one only.
		await new Promise((r) => setTimeout(r, 0));
		saves.nudge();
		await vi.waitFor(() => expect(b.retry).toHaveBeenCalledTimes(2));
		expect(held.retry).toHaveBeenCalledTimes(1);
		held.answer(true);
		await vi.waitFor(() => expect(keys()).toEqual(['fav:2']));
	});

	it('does nothing with nothing held', () => {
		expect(() => saves.nudge()).not.toThrow();
		expect(saves.failed).toEqual([]);
	});
});

describe('clear(key)', () => {
	it('ends only that key', () => {
		saves.fail(failure('fav:1'));
		saves.fail(failure('fav:2'));
		saves.clear('fav:1');
		expect(keys()).toEqual(['fav:2']);
		expect(saves.unsaved('fav:1')).toBe(false);
	});
});

describe('a cover chosen from a page', () => {
	// The reader's and PageGrid's page menu (src/lib/library/cover-menu.ts).
	// Both used to key a failure `cover:<entry>`, so a failed SERIES COVER after
	// a failed BOOK COVER on one entry took the first's place, its RETRY and
	// PUT BACK lost while its value stayed drawn.
	it('keys a failure by what it writes, so a book and a series cover are two', () => {
		const book = coverSaveKey({ entryId: 7, book: 3 });
		const series = coverSaveKey({ entryId: 7, series: { entry: 7, page: 3 } });
		const both = coverSaveKey({ entryId: 7, book: 3, series: { entry: 7, page: 3 } });
		expect(new Set([book, series, both]).size).toBe(3);
		expect(coverSaveKey({ entryId: 8, book: 3 })).not.toBe(book);
		saves.fail(failure(book, { what: 'BOOK COVER NOT SAVED' }));
		saves.fail(failure(series, { what: 'SERIES COVER NOT SAVED' }));
		expect(saves.failed.map((f) => f.what)).toEqual([
			'BOOK COVER NOT SAVED',
			'SERIES COVER NOT SAVED'
		]);
	});

	it('keys an UNDO as the choice it undoes, which it replaces', () => {
		// Unset (null) is still a write to that cover.
		expect(coverSaveKey({ entryId: 7, book: null })).toBe(coverSaveKey({ entryId: 7, book: 3 }));
		expect(coverSaveKey({ entryId: 7, series: null })).toBe(
			coverSaveKey({ entryId: 7, series: { entry: 7, page: 3 } })
		);
	});
});

describe('a band naming its tile', () => {
	// A library band says which tile ("FAV NOT SAVED · FRIEREN"), the name kept
	// apart from its words so a HIDE since can take it off (saves.unname).
	it('names the tile until that series is hidden, then says its words alone', () => {
		saves.fail(
			failure('fav:41', { what: 'FAV NOT SAVED', about: { series: 41, name: 'FRIEREN' } })
		);
		saves.fail(failure('fav:42', { what: 'FAV NOT SAVED', about: { series: 42, name: 'MOB' } }));
		const words = () => saves.failed.map((f) => saves.words(f));
		expect(words()).toEqual(['FAV NOT SAVED · FRIEREN', 'FAV NOT SAVED · MOB']);
		saves.unname([41]);
		expect(words()).toEqual(['FAV NOT SAVED', 'FAV NOT SAVED · MOB']);
		// A failure raised later about the same series is not named either.
		saves.fail(
			failure('rating:41', { what: 'RATING 4 NOT SAVED', about: { series: 41, name: 'FRIEREN' } })
		);
		expect(saves.words(saves.failed.at(-1)!)).toBe('RATING 4 NOT SAVED');
	});

	it('says a band with no tile as it is', () => {
		saves.fail(failure('cover:book:7', { what: 'BOOK COVER NOT SAVED' }));
		expect(saves.words(saves.failed[0])).toBe('BOOK COVER NOT SAVED');
	});
});

describe('postAction', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('a save the workstation never answers is given up at the limit, not held for good', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(
				(_u: string, init?: RequestInit) =>
					new Promise((_, no) =>
						init?.signal?.addEventListener('abort', () =>
							no(new DOMException('aborted', 'AbortError'))
						)
					)
			)
		);
		let stored: boolean | null = null;
		void postAction('/series/1?/rate', { rating: '4' }).then((ok) => (stored = ok));
		await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
		expect(stored).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(stored).toBe(false);
	});

	it("reads the action's own type: success is stored, a failure is not", async () => {
		const answer = (body: unknown) =>
			vi.fn(
				async () =>
					new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
			);
		vi.stubGlobal('fetch', answer({ type: 'success', status: 200 }));
		expect(await postAction('/?/favourite', { on: '1' })).toBe(true);
		vi.stubGlobal('fetch', answer({ type: 'failure', status: 400 }));
		expect(await postAction('/?/favourite', { on: '1' })).toBe(false);
	});
});

describe('saves that wait on the device', () => {
	let items: Map<string, OutboxItem>;
	beforeEach(async () => {
		items = new Map();
		const store: QueueStore = {
			all: async () => [...items.values()],
			get: async (k) => items.get(k),
			put: async (i) => void items.set(i.key, structuredClone(i)),
			remove: async (k) => void items.delete(k)
		};
		useOutboxStore(store);
		await saves.reread();
	});
	afterEach(async () => {
		vi.unstubAllGlobals();
		items.clear();
		await saves.reread();
	});
	const nobody = () => vi.fn(async () => Promise.reject(new TypeError('offline')));
	const answers = (body: unknown) =>
		vi.fn(
			async () =>
				new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
		);

	it('a save nobody answers waits; one answered with a failure, or one that may leave nothing, does not', async () => {
		vi.stubGlobal('fetch', nobody());
		expect(await saveAction('rating:5', '/series/5?/rate', { rating: '4' }, {})).toBe('queued');
		expect([...items.keys()]).toEqual(['save:rating:5']);
		expect(
			await saveAction('fav:5', '/series/5?/favourite', { on: '1' }, { incognito: true })
		).toBe(false);
		vi.stubGlobal('fetch', answers({ type: 'failure', status: 400 }));
		expect(await saveAction('fav:6', '/series/6?/favourite', { on: '1' }, {})).toBe(false);
		expect([...items.keys()]).toEqual(['save:rating:5']);
	});

	it('a newer save of the field takes the waiting one back first', async () => {
		vi.stubGlobal('fetch', nobody());
		await saveAction('rating:5', '/series/5?/rate', { rating: '4' }, {});
		vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
		expect(await saveAction('rating:5', '/series/5?/rate', { rating: '2' }, {})).toBe(true);
		expect(items.size).toBe(0);
	});

	it("an enhanced form's save waits only when no answer came, and a newer one takes it back", async () => {
		const url = '/series/5?/shelf';
		const fields = { collection: '3', on: '1' };
		// enhance's result for a POST that got no answer: an error with no status.
		const unanswered = { type: 'error', error: new TypeError('offline') } as const;
		expect(await formSave('shelf:5:3')(unanswered, url, fields, {})).toBe('queued');
		expect(items.get('save:shelf:5:3')).toMatchObject({ url, body: fields });
		expect(saves.waitingValue('shelf:5:3')).toEqual(fields);
		// Answered: the workstation speaking, never queued.
		expect(
			await formSave('hide:5')(
				{ type: 'error', status: 500, error: 'x' },
				'/series/5?/hide',
				{ on: '1' },
				{}
			)
		).toBe(false);
		expect(
			await formSave('shelf:5:4')(
				{ type: 'failure', status: 400 },
				url,
				{ collection: '4', on: '1' },
				{}
			)
		).toBe(false);
		// Hidden, reveal or incognito: nothing waits.
		expect(
			await formSave('hide:6')(unanswered, '/series/6?/hide', { on: '1' }, { reveal: true })
		).toBe(false);
		expect([...items.keys()]).toEqual(['save:shelf:5:3']);
		// A newer tap on the chip, answered: the waiting one is gone before it lands.
		const settle = formSave('shelf:5:3');
		expect(await settle({ type: 'success', status: 204 }, url, { ...fields, on: '0' }, {})).toBe(
			true
		);
		expect(items.size).toBe(0);
		// HIDE answers a redirect with reveal off: taken.
		expect(
			await formSave('hide:5')(
				{ type: 'redirect', status: 303, location: '/' },
				'/series/5?/hide',
				{ on: '1' },
				{}
			)
		).toBe(true);
	});

	it('PUT BACK takes the waiting save off the outbox before it puts the value back', async () => {
		await queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await saves.reread();
		expect(saves.unsaved('rating:5')).toBe(true);
		let waitedThen: boolean | null = null;
		const putBack = vi.fn(() => (waitedThen = items.has('save:rating:5')));
		saves.fail(failure('rating:5', { waits: true, putBack }));
		await saves.putBack('rating:5');
		expect(putBack).toHaveBeenCalledOnce();
		expect(waitedThen).toBe(false);
		expect(saves.unsaved('rating:5')).toBe(false);
		// Nothing is left for a pass to send after the value was put back.
		vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
		await flushOutbox();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('after a reload, a waiting save still marks its field and has its band, worded from the item', async () => {
		await queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
		await saves.reread();
		expect(saves.failed).toEqual([]);
		expect(saves.unsaved('fav:5')).toBe(true);
		expect(saves.waitingValue('fav:5')).toEqual({ on: '1' });
		const band = saves.bands.find((b) => b.key === 'fav:5')!;
		expect(band).toMatchObject({ what: 'FAV NOT SAVED', waits: true });
		// The same band while the item is the same: a redraw scrolls nothing.
		expect(saves.bands.find((b) => b.key === 'fav:5')).toBe(band);
	});

	it('a waiting band goes once the outbox has sent it, after the screen is read again', async () => {
		const order: string[] = [];
		saves.watch(async () => void order.push('reload'));
		vi.stubGlobal('fetch', nobody());
		await saveAction('fav:5', '/series/5?/favourite', { on: '1' }, {});
		saves.fail(failure('fav:5', { waits: true, done: () => order.push('done') }));
		vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
		await flushOutbox();
		await vi.waitFor(() => expect(order).toEqual(['reload', 'done']));
		expect(keys()).toEqual([]);
		expect(saves.unsaved('fav:5')).toBe(false);
	});
});
