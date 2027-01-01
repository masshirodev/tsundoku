import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	formSave,
	formSaveOrUndo,
	formSaves,
	postAction,
	refusedBand,
	refusedWords,
	rememberWords,
	saveAction,
	saveActions,
	notHiding,
	partsKnown,
	saveHeld,
	saveKeys,
	saves,
	selectionFacts,
	shelvesShown,
	stillShown,
	takenOff,
	tagsShown,
	type FailedSave,
	type SaveItem
} from '../src/lib/saves.svelte';
import {
	changed,
	flushOutbox,
	told,
	useOutboxStore,
	type OutboxItem,
	type QueueStore
} from '../src/lib/cache/outbox';
import { queueSave } from '../src/lib/cache/pending-saves';
import { ANSWER_MS } from '../src/lib/net/send';
import { coverSaveKey } from '../src/lib/library/cover-menu';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

/** Which edition the page is: the self-hosted app's, unless a case says a tab's. */
const here = vi.hoisted(() => ({ on: 'self' as 'self' | 'web' | 'local' }));
vi.mock('$lib/web/room', async (original) => ({
	...(await original<typeof import('$lib/web/room')>()),
	editionHere: () => here.on
}));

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
	overwriteGetLocale(() => 'en');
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
		expect(await formSave('shelf:5:3', new AbortController())(unanswered, url, fields, {})).toBe(
			'queued'
		);
		expect(items.get('save:shelf:5:3')).toMatchObject({ url, body: fields });
		expect(saves.waitingValue('shelf:5:3')).toEqual(fields);
		// Answered: the workstation speaking, never queued.
		expect(
			await formSave('hide:5', new AbortController())(
				{ type: 'error', status: 500, error: 'x' },
				'/series/5?/hide',
				{ on: '1' },
				{}
			)
		).toBe(false);
		expect(
			await formSave('shelf:5:4', new AbortController())(
				{ type: 'failure', status: 400 },
				url,
				{ collection: '4', on: '1' },
				{}
			)
		).toBe(false);
		// Hidden, reveal or incognito: nothing waits.
		expect(
			await formSave('hide:6', new AbortController())(
				unanswered,
				'/series/6?/hide',
				{ on: '1' },
				{ reveal: true }
			)
		).toBe(false);
		expect([...items.keys()]).toEqual(['save:shelf:5:3']);
		// A newer tap on the chip, answered: the waiting one is gone before it lands.
		const settle = formSave('shelf:5:3', new AbortController());
		expect(await settle({ type: 'success', status: 204 }, url, { ...fields, on: '0' }, {})).toBe(
			true
		);
		expect(items.size).toBe(0);
		// HIDE answers a redirect with reveal off: taken.
		expect(
			await formSave('hide:5', new AbortController())(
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

	describe('a newer press’s take-back is never read as a send', () => {
		/**
		 * The describe's items behind a store whose reads of everything, and
		 * whose removals, the case can hold: a held read takes its list when it
		 * is asked and answers when let go, as a read begun before a take-back
		 * and landing after it.
		 */
		function holdable() {
			const held = { reads: [] as (() => void)[], removes: [] as (() => void)[] };
			const on = { reads: false, removes: false };
			useOutboxStore({
				all: async () => {
					const list = [...items.values()].map((i) => structuredClone(i));
					if (on.reads) await new Promise<void>((r) => held.reads.push(r));
					return list;
				},
				get: async (k) => items.get(k),
				put: async (i) => void items.set(i.key, structuredClone(i)),
				remove: async (k) => {
					if (on.removes) await new Promise<void>((r) => held.removes.push(r));
					items.delete(k);
				}
			});
			const free = () => {
				on.reads = on.removes = false;
				for (const r of [...held.reads, ...held.removes]) r();
			};
			return { held, on, free };
		}
		/** Every change the outbox told has been read, and whatever it asked has run. */
		const quiet = () => new Promise((r) => setTimeout(r, 20));
		let reload: ReturnType<typeof vi.fn<() => Promise<void>>>;
		beforeEach(() => {
			reload = vi.fn(async () => {});
			saves.watch(reload);
		});
		afterEach(() => {
			// `watch` listens once for the module's life: later cases' changes still call it.
			saves.watch(async () => {});
		});
		/** A send the workstation answers is still one: the screen is read again, once. */
		async function sentIsRead() {
			reload.mockClear();
			vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
			await flushOutbox();
			await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
			expect(saves.waiting.size).toBe(0);
		}
		const unanswered = { type: 'error', error: new TypeError('offline') } as const;

		it('saveRequest: a read begun at the first press’s change lands after the second press took the key back', async () => {
			const h = holdable();
			try {
				vi.stubGlobal('fetch', nobody());
				h.on.reads = true;
				expect(await saveAction('fav:5', '/series/5?/favourite', { on: '1' }, {})).toBe('queued');
				// The change of the first press's put is being read: that read is held.
				await vi.waitFor(() => expect(h.held.reads).toHaveLength(1));
				h.on.reads = false;
				// The second press: its POST out and unanswered, its take-back's removal held.
				let lose = () => {};
				vi.stubGlobal(
					'fetch',
					vi.fn(() => new Promise((_, no) => (lose = () => no(new TypeError('offline')))))
				);
				h.on.removes = true;
				const second = saveAction('fav:5', '/series/5?/favourite', { on: '0' }, {});
				await vi.waitFor(() => expect(h.held.removes).toHaveLength(1));
				// The first read lands now, after `replacing` found nothing to let go of.
				h.held.reads[0]();
				await vi.waitFor(() => expect(saves.waitingValue('fav:5')).toEqual({ on: '1' }));
				h.on.removes = false;
				h.held.removes[0]();
				lose();
				expect(await second).toBe('queued');
				await vi.waitFor(() => expect(saves.waitingValue('fav:5')).toEqual({ on: '0' }));
				await quiet();
				expect(reload).not.toHaveBeenCalled();
				await sentIsRead();
			} finally {
				h.free();
			}
		});

		it('saveRequest: from the press the older value is no longer drawn, while the newer is out', async () => {
			vi.stubGlobal('fetch', nobody());
			expect(await saveAction('fav:5', '/series/5?/favourite', { on: '1' }, {})).toBe('queued');
			await vi.waitFor(() => expect(saves.waitingValue('fav:5')).toEqual({ on: '1' }));
			const second = saveAction('fav:5', '/series/5?/favourite', { on: '0' }, {});
			expect(saves.waiting.has('fav:5')).toBe(false);
			expect(await second).toBe('queued');
			await vi.waitFor(() => expect(saves.waitingValue('fav:5')).toEqual({ on: '0' }));
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			await sentIsRead();
		});

		it('formSave: a second press of a field that waits', async () => {
			const url = '/series/5?/shelf';
			expect(
				await formSave('shelf:5:3', new AbortController())(
					unanswered,
					url,
					{ collection: '3', on: '1' },
					{}
				)
			).toBe('queued');
			expect(saves.waitingValue('shelf:5:3')).toEqual({ collection: '3', on: '1' });
			const second = formSave('shelf:5:3', new AbortController());
			// From the press the older value is no longer drawn, while the newer is out.
			expect(saves.waiting.has('shelf:5:3')).toBe(false);
			expect(await second(unanswered, url, { collection: '3', on: '0' }, {})).toBe('queued');
			expect(saves.waitingValue('shelf:5:3')).toEqual({ collection: '3', on: '0' });
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			await sentIsRead();
		});

		it('formSaveOrUndo: a press that undoes what waits leaves nothing, and is no send either', async () => {
			const key = 'tag:5:genre%3ADrama';
			expect(
				await formSave(key, new AbortController())(
					unanswered,
					'/series/5?/tag',
					{ pick: 'genre:Drama' },
					{}
				)
			).toBe('queued');
			expect(saves.waiting.has(key)).toBe(true);
			const undo = formSaveOrUndo(key, true, new AbortController());
			expect(saves.waiting.has(key)).toBe(false);
			expect(
				await undo(unanswered, '/series/5?/untag', { namespace: 'genre', value: 'Drama' }, {})
			).toBe('undone');
			expect(saves.waiting.size).toBe(0);
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			// Nothing waits, so nothing is sent: a later wait of the field still is.
			await formSave(key, new AbortController())(
				unanswered,
				'/series/5?/tag',
				{ pick: 'genre:Drama' },
				{}
			);
			await sentIsRead();
		});

		it('formSaves: a second press over the same series', async () => {
			const item = (on: string): SaveItem => ({
				key: 'shelf:5:3',
				url: '/series/5?/shelf',
				fields: { collection: '3', on },
				facts: {}
			});
			expect(await formSaves(['shelf:5:3'], new AbortController())(unanswered, [item('1')])).toBe(
				'queued'
			);
			expect(saves.waiting.has('shelf:5:3')).toBe(true);
			const second = formSaves(['shelf:5:3'], new AbortController());
			expect(saves.waiting.has('shelf:5:3')).toBe(false);
			expect(await second(unanswered, [item('0')])).toBe('queued');
			expect(saves.waitingValue('shelf:5:3')).toEqual({ collection: '3', on: '0' });
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			await sentIsRead();
		});

		it('saveActions: a second settings press of the same value', async () => {
			const item = (v: string): SaveItem => ({
				key: 'setting:reader.zoom',
				url: '/settings?/set',
				fields: { id: 'reader.zoom', v },
				facts: {}
			});
			vi.stubGlobal('fetch', nobody());
			expect(
				await saveActions(
					'/settings?/set',
					[
						['id', 'reader.zoom'],
						['v', '1']
					],
					[item('1')]
				)
			).toBe('queued');
			expect(saves.waiting.has('setting:reader.zoom')).toBe(true);
			const second = saveActions(
				'/settings?/set',
				[
					['id', 'reader.zoom'],
					['v', '2']
				],
				[item('2')]
			);
			expect(saves.waiting.has('setting:reader.zoom')).toBe(false);
			expect(await second).toBe('queued');
			expect(saves.waitingValue('setting:reader.zoom')).toEqual({ id: 'reader.zoom', v: '2' });
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			await sentIsRead();
		});

		/** fav:5 waiting, as this tab last read it. */
		async function favWaits() {
			await queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
			await vi.waitFor(() => expect(saves.waiting.has('fav:5')).toBe(true));
			await quiet();
		}
		const sentFav = () => [{ item: { key: 'save:fav:5', kind: 'save' as const }, answer: null }];

		it('a key the outbox names as sent goes, though a read of another reason saw it leave first', async () => {
			await favWaits();
			// A pass took it off the device; a change of this tab's own is read before the pass says so.
			items.delete('save:fav:5');
			changed();
			await vi.waitFor(() => expect(saves.waiting.has('fav:5')).toBe(false));
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			// The pass's word names it: the screen is read again, once.
			told(sentFav());
			await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
		});

		it('a waiting band goes only when the outbox names its key, not when a read finds it gone', async () => {
			const done = vi.fn();
			await favWaits();
			saves.fail(failure('fav:5', { waits: true, done }));
			items.delete('save:fav:5');
			changed();
			await vi.waitFor(() => expect(saves.waiting.has('fav:5')).toBe(false));
			await quiet();
			expect(keys()).toEqual(['fav:5']);
			expect(done).not.toHaveBeenCalled();
			// Another key's send names not this one: the screen is read again for
			// it, a field another tab sent may be drawn here, but the band stays.
			told([{ item: { key: 'save:rating:5', kind: 'save' }, answer: null }]);
			await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
			await quiet();
			expect(keys()).toEqual(['fav:5']);
			expect(done).not.toHaveBeenCalled();
			reload.mockClear();
			told(sentFav());
			await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
			expect(keys()).toEqual([]);
			expect(reload).toHaveBeenCalledOnce();
		});

		it('a pass’s end with no BroadcastChannel names nothing, and any key that left has gone, as before', async () => {
			const done = vi.fn();
			await favWaits();
			saves.fail(failure('fav:5', { waits: true, done }));
			// Another tab sent it: this browser cannot say so, only read again.
			items.delete('save:fav:5');
			changed([], [], true);
			await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
			expect(reload).toHaveBeenCalledOnce();
			expect(keys()).toEqual([]);
		});

		/**
		 * fav:5 waiting on the device with this tab's own band, as the tile
		 * raises it once its press queued: `done` lets the tile's value go.
		 */
		async function bandWaits() {
			vi.stubGlobal('fetch', nobody());
			expect(await saveAction('fav:5', '/?/favourite', { id: '5', on: '1' }, {})).toBe('queued');
			await vi.waitFor(() => expect(saves.waiting.has('fav:5')).toBe(true));
			const done = vi.fn();
			saves.fail(failure('fav:5', { what: 'FAV NOT SAVED', waits: true, done }));
			await quiet();
			reload.mockClear();
			return done;
		}
		const stored = { type: 'success', status: 200 } as const;
		const favItem = (on: string): SaveItem => ({
			key: 'fav:5',
			url: '/?/favourite',
			fields: { id: '5', on },
			facts: {}
		});
		/** Stored by another door: nothing waits, no band, and no change named it, so no reload. */
		async function nothingLeft(done: ReturnType<typeof vi.fn>) {
			await quiet();
			expect(items.size).toBe(0);
			expect(saves.waiting.size).toBe(0);
			expect(keys()).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
			expect(reload).not.toHaveBeenCalled();
		}

		it('formSave: another door’s press of the field lets go of this tab’s waiting band and its value, and stored, leaves nothing', async () => {
			const done = await bandWaits();
			const press = formSave('fav:5', new AbortController());
			// At the press, before any answer: the band goes, and the control
			// that raised it stops drawing the value taken back.
			expect(keys()).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
			expect(await press(stored, '/?/favourite', { id: '5', on: '0' }, {})).toBe(true);
			await nothingLeft(done);
		});

		it('formSaveOrUndo: a press that undoes what waits lets go of its band too', async () => {
			const done = await bandWaits();
			const press = formSaveOrUndo('fav:5', true, new AbortController());
			expect(keys()).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
			expect(await press(stored, '/?/favourite', { id: '5', on: '0' }, {})).toBe(true);
			await nothingLeft(done);
		});

		it('formSaves: a press over several lets go of the waiting band of each key it presses', async () => {
			const done = await bandWaits();
			const press = formSaves(['fav:5'], new AbortController());
			expect(keys()).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
			expect(await press(stored, [favItem('0')])).toBe(true);
			await nothingLeft(done);
		});

		it('saveActions: a press of the same field lets go of its waiting band', async () => {
			const done = await bandWaits();
			vi.stubGlobal('fetch', answers({ type: 'success', status: 200 }));
			const press = saveActions(
				'/?/favourite',
				[
					['id', '5'],
					['on', '0']
				],
				[favItem('0')]
			);
			expect(keys()).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
			expect(await press).toBe(true);
			await nothingLeft(done);
		});

		it('another door’s newer press that waits in its turn: the band is the newer item’s, and goes, with one reload, when a pass names it', async () => {
			const done = await bandWaits();
			const press = formSave('fav:5', new AbortController());
			expect(await press(unanswered, '/?/favourite', { id: '5', on: '0' }, {})).toBe('queued');
			expect(saves.waitingValue('fav:5')).toEqual({ id: '5', on: '0' });
			// Never the older band's words for the newer item: the one band is rebuilt from what waits.
			expect(saves.bands.map((b) => [b.key, b.what, b.waits])).toEqual([
				['fav:5', 'UNFAV NOT SAVED', true]
			]);
			expect(done).toHaveBeenCalledOnce();
			await quiet();
			expect(reload).not.toHaveBeenCalled();
			await sentIsRead();
			expect(saves.bands).toEqual([]);
			expect(done).toHaveBeenCalledOnce();
		});

		it('an older read that lands after a newer one never puts back what the newer saw go', async () => {
			const h = holdable();
			try {
				await queueSave('fav:5', '/series/5?/favourite', { form: { on: '1' } }, {});
				await saves.reread();
				h.on.reads = true;
				const older = saves.reread();
				await vi.waitFor(() => expect(h.held.reads).toHaveLength(1));
				h.on.reads = false;
				items.delete('save:fav:5');
				await saves.reread();
				expect(saves.waiting.has('fav:5')).toBe(false);
				h.held.reads[0]();
				await older;
				expect(saves.waiting.has('fav:5')).toBe(false);
			} finally {
				h.free();
			}
		});
	});

	it('one builder makes every key, so each door of a field marks it alike', () => {
		expect(saveKeys.rating(5)).toBe('rating:5');
		expect(saveKeys.fav(5)).toBe('fav:5');
		expect(saveKeys.shelf(5, 3)).toBe('shelf:5:3');
		expect(saveKeys.hide(5)).toBe('hide:5');
		expect(saveKeys.tracking(5, 2)).toBe('tracking:5:2');
		// The series' one line, with no season: a season 0 is still a season.
		expect(saveKeys.tracking(5, null)).toBe('tracking:5:all');
		expect(saveKeys.tracking(5, undefined)).toBe('tracking:5:all');
		expect(saveKeys.tracking(5, 0)).toBe('tracking:5:0');
		expect(saveKeys.setting('anime.audio')).toBe('setting:anime.audio');
		expect(saveKeys.deviceSetting('d1', 'reader.zoom')).toBe('setting:d1:reader.zoom');
	});

	it('REMEMBER’s keys: the series’ direction or layout one field, a book of text’s direction another, the series second', () => {
		expect(saveKeys.direction(5)).toBe('direction:5');
		expect(saveKeys.textDirection(5)).toBe('text-direction:5');
		for (const k of [saveKeys.direction(5), saveKeys.textDirection(5)])
			expect(k.split(':')[1]).toBe('5');
		// Told on the series' band, refused for the series gone or hidden since.
		expect(refusedBand(saveKeys.direction(5))).toBe('series');
		expect(refusedBand(saveKeys.textDirection(5))).toBe('series');
	});

	it("a book's, a Work's and a TAG's keys keep the series apart, and a tag's own colon is encoded", () => {
		expect(saveKeys.bookRating(5, 41)).toBe('book-rating:5:41');
		expect(saveKeys.bookFav(5, 41)).toBe('book-fav:5:41');
		expect(saveKeys.workRating(9)).toBe('work-rating:9');
		expect(saveKeys.workFav(9)).toBe('work-fav:9');
		expect(saveKeys.tag(5, { namespace: 'genre', value: 'Slice of life' })).toBe(
			'tag:5:genre%3ASlice%20of%20life'
		);
		expect(saveKeys.tag(5, { namespace: '', value: 'isekai' })).toBe('tag:5:isekai');
		expect(saveKeys.bookTag(5, 41, { namespace: 'artist', value: 'A:B' })).toBe(
			'book-tag:5:41:artist%3AA%3AB'
		);
		// Split on `:` as every reader of the keys splits them: the series is the second part.
		for (const k of [
			saveKeys.bookRating(5, 41),
			saveKeys.tag(5, { namespace: 'genre', value: 'x:y' }),
			saveKeys.bookTag(5, 41, { namespace: 'genre', value: 'x:y' })
		])
			expect(k.split(':')[1]).toBe('5');
	});

	it('a band rebuilt for a book, a Work or a TAG is worded from its fields, never the tag or a title', async () => {
		await queueSave(
			'book-rating:5:41',
			'/series/5?/bookRate',
			{ form: { entry: '41', rating: '7' } },
			{}
		);
		await queueSave(
			'book-fav:5:41',
			'/series/5?/bookFavourite',
			{ form: { entry: '41', on: '0' } },
			{}
		);
		await queueSave('work-rating:9', '/work/9?/rate', { form: { rating: '3', made: '12' } }, {});
		await queueSave('work-fav:9', '/work/9?/favourite', { form: { on: '1', made: '12' } }, {});
		const secret = { namespace: 'genre', value: 'Secret words' };
		await queueSave(
			saveKeys.tag(5, secret),
			'/series/5?/tag',
			{ form: { pick: 'genre:Secret words' } },
			{}
		);
		await queueSave(
			saveKeys.bookTag(5, 41, secret),
			'/series/5?/bookUntag',
			{ form: { entry: '41', namespace: 'genre', value: 'Secret words' } },
			{}
		);
		await saves.reread();
		const what = (k: string) => saves.bands.find((b) => b.key === k)?.what;
		expect(what('book-rating:5:41')).toBe('RATING 7 NOT SAVED');
		expect(what('book-fav:5:41')).toBe('UNFAV NOT SAVED');
		expect(what('work-rating:9')).toBe('RATING 3 NOT SAVED');
		expect(what('work-fav:9')).toBe('FAV NOT SAVED');
		expect(what(saveKeys.tag(5, secret))).toBe('TAG ADDED · NOT SAVED');
		expect(what(saveKeys.bookTag(5, 41, secret))).toBe('TAG TAKEN OFF · NOT SAVED');
		for (const b of saves.bands) expect(b.what).not.toMatch(/secret/i);
	});

	it('the tags drawn are the stored ones less a waiting removal, with a waiting add after them, for that series or book alone', async () => {
		const stored = [
			{ namespace: 'genre', value: 'Drama' },
			{ namespace: '', value: 'mecha' }
		];
		await queueSave(
			saveKeys.tag(5, { namespace: 'genre', value: 'Drama' }),
			'/series/5?/untag',
			{ form: { namespace: 'genre', value: 'Drama' } },
			{}
		);
		await queueSave(
			saveKeys.tag(5, { namespace: 'genre', value: 'A: B' }),
			'/series/5?/tag',
			{ form: { pick: 'genre:A: B' } },
			{}
		);
		// An add of a tag already stored draws it once, not twice.
		await queueSave(
			saveKeys.tag(5, { namespace: '', value: 'mecha' }),
			'/series/5?/tag',
			{ form: { pick: 'mecha' } },
			{}
		);
		await queueSave(
			saveKeys.bookTag(5, 41, { namespace: '', value: 'own' }),
			'/series/5?/bookTag',
			{ form: { entry: '41', pick: 'own' } },
			{}
		);
		await saves.reread();
		expect(tagsShown(5, null, stored)).toEqual([
			{ namespace: '', value: 'mecha', waits: false },
			{ namespace: 'genre', value: 'A: B', waits: true }
		]);
		expect(tagsShown(5, 41, [])).toEqual([{ namespace: '', value: 'own', waits: true }]);
		expect(tagsShown(5, 42, [])).toEqual([]);
		expect(tagsShown(6, null, stored)).toEqual(stored.map((t) => ({ ...t, waits: false })));
	});

	it('a held value (the readers’): stored, it raises nothing; nobody answering, it waits with its band; answered, NOT SAVED with RETRY', async () => {
		const key = 'rating:5';
		const band = () => ({
			what: 'RATING 4 NOT SAVED',
			putBackLabel: 'PUT BACK 0',
			putBack: vi.fn()
		});
		const save = () => saveAction(key, '/series/5?/rate', { rating: '4' }, {});
		vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
		await saveHeld({ key, save, band, done: vi.fn() });
		expect(keys()).toEqual([]);
		vi.stubGlobal('fetch', nobody());
		const done = vi.fn();
		await saveHeld({ key, save, band, done });
		expect(saves.failed).toMatchObject([{ key, waits: true, done }]);
		expect(saves.waits(key)).toBe(true);
		expect([...items.keys()]).toEqual(['save:rating:5']);
		// Answered with a failure: the waiting item is taken back, and the band is NOT SAVED's.
		vi.stubGlobal('fetch', answers({ type: 'failure', status: 400 }));
		await saveHeld({ key, save, band, done });
		expect(saves.failed).toMatchObject([{ key }]);
		expect(saves.failed[0].waits).toBeUndefined();
		expect(saves.unsaved(key)).toBe(true);
		expect(saves.waits(key)).toBe(false);
		expect(items.size).toBe(0);
		// Its RETRY with nobody answering waits instead, and says so.
		vi.stubGlobal('fetch', nobody());
		await saves.retry(key);
		expect(saves.failed).toMatchObject([{ key, waits: true }]);
		expect([...items.keys()]).toEqual(['save:rating:5']);
	});

	it('the shelves drawn are the stored ones with each waiting shelf put on or taken off, for that series alone', async () => {
		await queueSave('shelf:5:3', '/series/5?/shelf', { form: { collection: '3', on: '1' } }, {});
		await queueSave('shelf:5:1', '/series/5?/shelf', { form: { collection: '1', on: '0' } }, {});
		await queueSave('shelf:6:4', '/series/6?/shelf', { form: { collection: '4', on: '1' } }, {});
		await saves.reread();
		expect([...shelvesShown(5, [1, 2])].sort()).toEqual([2, 3]);
		expect([...shelvesShown(6, [])]).toEqual([4]);
		expect([...shelvesShown(7, [1])]).toEqual([1]);
	});

	it('a band rebuilt for a list’s status or a setting has words of its own, never a title', async () => {
		await queueSave('tracking:5:all', '/series/5?/tracking', { form: { status: 'reading' } }, {});
		await queueSave(
			'setting:anime.audio',
			'/settings?/set',
			{ form: { id: 'anime.audio', v: '"ja"' } },
			{}
		);
		await saves.reread();
		const what = (k: string) => saves.bands.find((b) => b.key === k)?.what;
		expect(what('tracking:5:all')).toBe('LIST STATUS NOT SAVED');
		expect(what('setting:anime.audio')).toBe('SETTING NOT SAVED');
	});

	it('a band rebuilt for a REMEMBER says LAYOUT for a novel’s and DIRECTION otherwise, never the value', async () => {
		await queueSave('direction:5', '/series/5?/direction', { form: { direction: 'paged' } }, {});
		await queueSave('direction:6', '/series/6?/direction', { form: { direction: 'scroll' } }, {});
		await queueSave('direction:7', '/series/7?/direction', { form: { direction: 'ltr' } }, {});
		await queueSave('direction:8', '/series/8?/direction', { form: { direction: 'vertical' } }, {});
		await queueSave(
			'text-direction:9',
			'/read/41?/textDirection',
			{ form: { direction: 'rtl' } },
			{}
		);
		await saves.reread();
		const what = (k: string) => saves.bands.find((b) => b.key === k)?.what;
		expect(what('direction:5')).toBe('LAYOUT NOT SAVED');
		expect(what('direction:6')).toBe('LAYOUT NOT SAVED');
		expect(what('direction:7')).toBe('DIRECTION NOT SAVED');
		expect(what('direction:8')).toBe('DIRECTION NOT SAVED');
		expect(what('text-direction:9')).toBe('DIRECTION NOT SAVED');
		// The reader's own band says the same words: one function for both.
		expect(rememberWords('direction:5', 'scroll')).toBe('LAYOUT NOT SAVED');
		expect(rememberWords('direction:7', 'rtl')).toBe('DIRECTION NOT SAVED');
		// A book of text's DIRECTION is never a layout, whatever it posts.
		expect(rememberWords('text-direction:9', 'paged')).toBe('DIRECTION NOT SAVED');
		overwriteGetLocale(() => 'pt-BR');
		expect(rememberWords('direction:5', 'paged')).toBe('LAYOUT NÃO SALVO');
		expect(rememberWords('text-direction:9', 'rtl')).toBe('DIREÇÃO NÃO SALVA');
	});

	it('waits(key): read from the device, or this tab’s waiting band, never an answered failure', async () => {
		expect(saves.waits('rating:5')).toBe(false);
		saves.fail(failure('rating:5'));
		expect(saves.waits('rating:5')).toBe(false);
		saves.fail(failure('rating:5', { waits: true }));
		expect(saves.waits('rating:5')).toBe(true);
		saves.clear('rating:5');
		await queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await saves.reread();
		expect(saves.waits('rating:5')).toBe(true);
	});

	it('a press over several series posts once; with no answer it waits as one item each, or not at all', async () => {
		const unanswered = { type: 'error', error: new TypeError('offline') } as const;
		const item = (id: number, facts = {}) => ({
			key: `hide:${id}`,
			url: '/?/hideAll',
			fields: { id: String(id) },
			facts
		});
		expect(
			await formSaves(['hide:1', 'hide:2'], new AbortController())(unanswered, [item(1), item(2)])
		).toBe('queued');
		expect(items.get('save:hide:1')).toMatchObject({ url: '/?/hideAll', body: { id: '1' } });
		expect(items.get('save:hide:2')).toMatchObject({ url: '/?/hideAll', body: { id: '2' } });
		expect(saves.waits('hide:2')).toBe(true);
		// A newer press over one of them takes its waiting item back as it leaves.
		expect(
			await formSaves(['hide:2', 'hide:3'], new AbortController())(
				{ type: 'success', status: 204 },
				[item(2), item(3)]
			)
		).toBe(true);
		expect([...items.keys()]).toEqual(['save:hide:1']);
		// A hidden series among them: the whole press keeps its failure.
		expect(
			await formSaves(['hide:4', 'hide:5'], new AbortController())(unanswered, [
				item(4),
				item(5, { hidden: true })
			])
		).toBe(false);
		// Answered: the workstation speaking.
		expect(
			await formSaves(['hide:6'], new AbortController())({ type: 'failure', status: 400 }, [
				item(6)
			])
		).toBe(false);
		expect([...items.keys()]).toEqual(['save:hide:1']);
	});

	describe("an enhanced form's time limit: its POST given up at ANSWER_MS", () => {
		// The three helpers as a door calls them, in its submit function with
		// enhance's controller; `answer` is the callback's call once the POST
		// is answered.
		const doors = {
			formSave: (c: AbortController) => {
				const settle = formSave('shelf:5:3', c);
				return () => settle({ type: 'success', status: 204 }, '/series/5?/shelf', {}, {});
			},
			'formSaveOrUndo, an undo': (c: AbortController) => {
				const settle = formSaveOrUndo('tag:5:a', true, c);
				return () => settle({ type: 'success', status: 204 }, '/series/5?/tag', {}, {});
			},
			'formSaveOrUndo, no undo': (c: AbortController) => {
				const settle = formSaveOrUndo('tag:5:b', false, c);
				return () => settle({ type: 'success', status: 204 }, '/series/5?/untag', {}, {});
			},
			formSaves: (c: AbortController) => {
				const settle = formSaves(['hide:1', 'hide:2'], c);
				return () => settle({ type: 'success', status: 204 }, []);
			}
		};
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => {
			vi.useRealTimers();
			here.on = 'self';
		});

		for (const [name, press] of Object.entries(doors)) {
			it(`${name}: unanswered, the controller is aborted at the limit with a reason enhance calls back for`, async () => {
				const c = new AbortController();
				press(c);
				await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
				expect(c.signal.aborted).toBe(false);
				await vi.advanceTimersByTimeAsync(1);
				expect(c.signal.aborted).toBe(true);
				// enhance returns without its callback for an AbortError: the save
				// would never be settled. This one becomes its error with no status.
				const why = c.signal.reason as DOMException;
				expect(why).toBeInstanceOf(DOMException);
				expect(why.name).toBe('TimeoutError');
			});

			it(`${name}: answered before the limit, nothing aborts it afterwards`, async () => {
				const c = new AbortController();
				const answer = press(c);
				await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
				await answer();
				await vi.advanceTimersByTimeAsync(10 * ANSWER_MS);
				expect(c.signal.aborted).toBe(false);
			});
		}

		it('in a tab and on THIS PHONE no limit is started: the server there is the browser itself', async () => {
			for (const on of ['web', 'local'] as const) {
				here.on = on;
				for (const press of Object.values(doors)) {
					const c = new AbortController();
					press(c);
					await vi.advanceTimersByTimeAsync(10 * ANSWER_MS);
					expect(c.signal.aborted).toBe(false);
				}
			}
			// The same presses on the self-hosted app are given up: the edition is what spared them.
			here.on = 'self';
			const c = new AbortController();
			doors.formSave(c);
			await vi.advanceTimersByTimeAsync(ANSWER_MS);
			expect(c.signal.aborted).toBe(true);
		});

		it('an engine whose AbortSignal has no reason starts no limit: a plain abort would drop the answer unheard', async () => {
			const reason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'reason')!;
			delete (AbortSignal.prototype as { reason?: unknown }).reason;
			try {
				expect('reason' in AbortSignal.prototype).toBe(false);
				for (const press of Object.values(doors)) {
					const c = new AbortController();
					press(c);
					await vi.advanceTimersByTimeAsync(10 * ANSWER_MS);
					expect(c.signal.aborted).toBe(false);
				}
			} finally {
				Object.defineProperty(AbortSignal.prototype, 'reason', reason);
			}
			const c = new AbortController();
			doors.formSave(c);
			await vi.advanceTimersByTimeAsync(ANSWER_MS);
			expect(c.signal.aborted).toBe(true);
		});
	});

	describe('stillShown: the screen a late answer may act on', () => {
		afterEach(() => vi.unstubAllGlobals());
		const at = (pathname: string) => vi.stubGlobal('location', { pathname });

		it('is the screen that pressed until the address moves, or a push to another screen is on its way', () => {
			at('/series/5');
			const navigating: { to: { url: URL } | null } = { to: null };
			const shown = stillShown(navigating);
			expect(shown()).toBe(true);
			// A push to the same screen (its query changes) leaves it shown.
			navigating.to = { url: new URL('http://h/series/5?book=2') };
			expect(shown()).toBe(true);
			// A push on its way to another screen: the address has not moved yet.
			navigating.to = { url: new URL('http://h/series/5/edit') };
			expect(shown()).toBe(false);
			// Arrived there, or a popstate, whose address moves first.
			navigating.to = null;
			at('/series/5/edit');
			expect(shown()).toBe(false);
			// The screen is taken at the press, not when asked.
			expect(stillShown(navigating)()).toBe(true);
		});
	});

	it('a settings press over several values posts once with every pair, and with no answer waits one value each', async () => {
		const bodies: [string, string][][] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: RequestInit) => {
				bodies.push([...(init.body as FormData)] as [string, string][]);
				throw new TypeError('offline');
			})
		);
		const pairs: [string, string][] = [
			['id', 'a.one'],
			['v', '1'],
			['id', 'a.two'],
			['v', '2']
		];
		const each = [
			{ key: 'setting:a.one', url: '/settings?/set', fields: { id: 'a.one', v: '1' }, facts: {} },
			{ key: 'setting:a.two', url: '/settings?/set', fields: { id: 'a.two', v: '2' }, facts: {} }
		];
		expect(await saveActions('/settings?/set', pairs, each)).toBe('queued');
		expect(bodies).toEqual([pairs]);
		expect(items.get('save:setting:a.one')).toMatchObject({ body: { id: 'a.one', v: '1' } });
		expect(items.get('save:setting:a.two')).toMatchObject({ body: { id: 'a.two', v: '2' } });
		// A reset of one is an id with no value, under the same key: it replaces the set.
		expect(
			await saveActions(
				'/settings?/set',
				[['id', 'a.one']],
				[{ key: 'setting:a.one', url: '/settings?/set', fields: { id: 'a.one' }, facts: {} }]
			)
		).toBe('queued');
		expect(items.get('save:setting:a.one')).toMatchObject({ body: { id: 'a.one' } });
		// Incognito: nothing waits, and the caller is told nobody answered.
		expect(
			await saveActions(
				'/settings?/set',
				[['id', 'a.three']],
				[
					{
						key: 'setting:a.three',
						url: '/settings?/set',
						fields: { id: 'a.three' },
						facts: { incognito: true }
					}
				]
			)
		).toBe('lost');
		// Answered: stored, and nothing waits for it any longer.
		vi.stubGlobal('fetch', answers({ type: 'success', status: 204 }));
		expect(await saveActions('/settings?/set', pairs, each)).toBe(true);
		expect(items.size).toBe(0);
	});

	it('a refused setting is counted apart from a refused series’, and each band’s OK forgets only its own', async () => {
		vi.stubGlobal('fetch', answers({ type: 'failure', status: 400, data: '[]' }));
		await queueSave('setting:a.one', '/settings?/set', { form: { id: 'a.one', v: '1' } }, {});
		await queueSave(
			'setting:d1:a.two',
			'/settings?/device',
			{ form: { device: 'd1', key: 'a.two', v: '1' } },
			{}
		);
		await queueSave('rating:5', '/series/5?/rate', { form: { rating: '4' } }, {});
		await flushOutbox();
		await saves.reread();
		expect(saves.refused.settings).toBe(2);
		expect(saves.refused.series).toBe(1);
		await saves.forgetRefused('settings');
		expect(saves.refused.settings).toBe(0);
		expect(saves.refused.series).toBe(1);
		await saves.forgetRefused('series');
		expect(saves.refused.series).toBe(0);
		expect(items.size).toBe(0);
	});

	it('a refused Work’s RATING and FAV are counted on a band of their own, in words true of a Work, and each band’s OK forgets only its own', async () => {
		vi.stubGlobal('fetch', answers({ type: 'failure', status: 400, data: '[]' }));
		const refuse = async (keys: string[]) => {
			for (const key of keys) {
				const [field, id] = key.split(':');
				const url =
					field === 'setting'
						? '/settings?/set'
						: field.startsWith('work-')
							? `/work/${id}?/${field === 'work-fav' ? 'favourite' : 'rate'}`
							: `/series/${id}?/rate`;
				await queueSave(key, url, { form: { rating: '4', on: '1', made: '1' } }, {});
			}
			await flushOutbox();
			await saves.reread();
		};
		const left = () => [...items.keys()].sort();
		await refuse(['work-rating:3', 'work-fav:3', 'rating:5', 'setting:a.one']);
		expect(saves.refused).toEqual({ series: 1, work: 2, book: 0, settings: 1 });
		// The series' OK, with the Work's still there: the Work's stay, and are still counted.
		await saves.forgetRefused('series');
		expect(saves.refused).toEqual({ series: 0, work: 2, book: 0, settings: 1 });
		expect(left()).toEqual(['save:setting:a.one', 'save:work-fav:3', 'save:work-rating:3']);
		// The Work's OK, with a series' refused again beside it: only the Work's go.
		await refuse(['rating:5']);
		await saves.forgetRefused('work');
		expect(saves.refused).toEqual({ series: 1, work: 0, book: 0, settings: 1 });
		expect(left()).toEqual(['save:rating:5', 'save:setting:a.one']);
		await saves.forgetRefused('settings');
		expect(saves.refused).toEqual({ series: 1, work: 0, book: 0, settings: 0 });
		expect(left()).toEqual(['save:rating:5']);
		await saves.forgetRefused('series');
		expect(items.size).toBe(0);
	});

	it('a refused book’s rating, FAV and TAG are counted on the book’s band, and its OK forgets only those', async () => {
		vi.stubGlobal('fetch', answers({ type: 'failure', status: 400, data: '[]' }));
		const keys = [
			'book-rating:5:41',
			'book-fav:5:41',
			'book-tag:5:41:own',
			'rating:5',
			'work-fav:3'
		];
		for (const key of keys) {
			const [field, id] = key.split(':');
			const url = field.startsWith('work-') ? `/work/${id}?/favourite` : `/series/${id}?/x`;
			await queueSave(key, url, { form: { entry: '41', rating: '4', on: '1' } }, {});
		}
		await flushOutbox();
		await saves.reread();
		expect(saves.refused).toEqual({ series: 1, work: 1, book: 3, settings: 0 });
		await saves.forgetRefused('book');
		expect(saves.refused).toEqual({ series: 1, work: 1, book: 0, settings: 0 });
		expect([...items.keys()].sort()).toEqual(['save:rating:5', 'save:work-fav:3']);
		// The series' and the Work's OK leave a book's alone.
		await queueSave('book-rating:5:41', '/series/5?/bookRate', { form: { entry: '41' } }, {});
		await flushOutbox();
		await saves.forgetRefused('series');
		await saves.forgetRefused('work');
		expect(saves.refused).toEqual({ series: 0, work: 0, book: 1, settings: 0 });
		expect([...items.keys()]).toEqual(['save:book-rating:5:41']);
	});

	it('each refusal band says why in words true of its keys, in both languages', () => {
		expect(refusedBand('work-rating:3')).toBe('work');
		expect(refusedBand('work-fav:3')).toBe('work');
		expect(refusedBand('setting:a.one')).toBe('settings');
		expect(refusedBand('setting:d1:a.two')).toBe('settings');
		expect(refusedBand('book-rating:5:41')).toBe('book');
		expect(refusedBand('book-fav:5:41')).toBe('book');
		expect(refusedBand('book-tag:5:41:circle%3AX')).toBe('book');
		for (const key of ['rating:5', 'fav:5', 'hide:5', 'shelf:5:1', 'tracking:5:all', 'tag:5:x'])
			expect(refusedBand(key)).toBe('series');
		expect(refusedWords('work', 1)).toBe(
			'1 CHANGE NOT SAVED · THE WORK ENDED, WAS HIDDEN OR CHANGED'
		);
		expect(refusedWords('work', 2)).toBe(
			'2 CHANGES NOT SAVED · THE WORK ENDED, WAS HIDDEN OR CHANGED'
		);
		expect(refusedWords('series', 1)).toBe('1 CHANGE NOT SAVED · THE SERIES IS GONE OR HIDDEN');
		expect(refusedWords('book', 1)).toBe('1 CHANGE NOT SAVED · THE BOOK IS GONE, HIDDEN OR MOVED');
		expect(refusedWords('book', 3)).toBe('3 CHANGES NOT SAVED · THE BOOK IS GONE, HIDDEN OR MOVED');
		overwriteGetLocale(() => 'pt-BR');
		expect(refusedWords('work', 1)).toBe(
			'1 MUDANÇA NÃO SALVA · A OBRA ACABOU, FOI OCULTADA OU MUDOU'
		);
		expect(refusedWords('work', 2)).toBe(
			'2 MUDANÇAS NÃO SALVAS · A OBRA ACABOU, FOI OCULTADA OU MUDOU'
		);
		expect(refusedWords('book', 1)).toBe(
			'1 MUDANÇA NÃO SALVA · O LIVRO FOI APAGADO, OCULTADO OU MOVIDO'
		);
		expect(refusedWords('book', 3)).toBe(
			'3 MUDANÇAS NÃO SALVAS · O LIVRO FOI APAGADO, OCULTADO OU MOVIDO'
		);
		expect(refusedWords('series', 2)).toBe(
			'2 MUDANÇAS NÃO SALVAS · A SÉRIE FOI APAGADA OU OCULTADA'
		);
	});

	it('a waiting HIDE takes its series off what a page draws, with the parts of its Work, and TAKE OUT only the one', async () => {
		const cards = [
			{ id: 1, work: { id: 9 } },
			{ id: 2, work: { id: 9 } },
			{ id: 3 },
			{ id: 4, tile: { parts: [{ seriesId: 5 }, { seriesId: 6 }] } },
			{ id: 7 }
		];
		expect(partsKnown(cards, 1)).toEqual([1, 2]);
		expect(partsKnown(cards, 5)).toEqual([5, 4, 6]);
		expect(partsKnown(cards, 3)).toEqual([3]);
		expect(notHiding(cards)).toBe(cards);
		await queueSave('hide:1', '/?/hide', { form: { id: '1', on: '1' } }, {});
		await queueSave('hide:5', '/?/hideAll', { form: { id: '5' } }, {});
		await saves.reread();
		expect(notHiding(cards).map((c) => c.id)).toEqual([3, 7]);
		// TAKE OUT leaves the rest a Work, shown: only the series itself goes.
		items.clear();
		await queueSave('hide:2', '/series/2?/hidePart', { form: { id: '2' } }, {});
		await queueSave('hide:6', '/?/hideParts', { form: { id: '6' } }, {});
		await saves.reread();
		expect([...takenOff(cards).series].sort()).toEqual([2, 6]);
		expect([...takenOff(cards).works]).toEqual([]);
		expect(notHiding(cards).map((c) => c.id)).toEqual([1, 3, 4, 7]);
	});
});

describe('who may wait, for a series of a selection', () => {
	it('the page’s hidden-ness first, else the read’s, else hidden; reveal and incognito as the screen says', () => {
		const screen = { reveal: false, incognito: false };
		// Drawn on the page: the page says, whatever a read brought.
		expect(selectionFacts(false, true, screen).hidden).toBe(false);
		expect(selectionFacts(true, false, screen).hidden).toBe(true);
		// Not drawn (SELECT ALL's read brought it): the read says.
		expect(selectionFacts(undefined, false, screen).hidden).toBe(false);
		expect(selectionFacts(undefined, true, screen).hidden).toBe(true);
		// Neither can tell: taken as hidden, so it never waits.
		expect(selectionFacts(undefined, undefined, screen).hidden).toBe(true);
		expect(selectionFacts(false, undefined, { reveal: true, incognito: 'yes' })).toEqual({
			hidden: false,
			reveal: true,
			incognito: false
		});
		expect(selectionFacts(false, undefined, { incognito: true }).incognito).toBe(true);
	});
});
