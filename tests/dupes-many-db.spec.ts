import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/covers', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/covers')>()),
	refreshCovers: vi.fn(async () => ({ made: 0, kept: 0, none: 0, failed: 0 }))
}));
/** A delete that waits for the test, or fails as a disk does, and the series each was asked for. */
const disk = vi.hoisted(() => ({
	hold: null as Promise<void> | null,
	bad: new Set<number>(),
	asked: [] as number[][]
}));
vi.mock('$lib/server/delete', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/server/delete')>();
	return {
		...real,
		deleteSeries: async (ids: number[], ...rest: [boolean, number]) => {
			disk.asked.push(ids);
			await disk.hold;
			if (ids.some((id) => disk.bad.has(id))) throw new Error('permission denied');
			return real.deleteSeries(ids, ...rest);
		}
	};
});
process.env.DATABASE_PATH = ':memory:';
const { getDb } = await import('$lib/server/db');
const { applyPending, decide, openQueue, reviewQueue, settleWaiting, undoDecision } =
	await import('$lib/server/dupes');
const { manyList, moveNow, moveSeen, settleMany, undoBatch, waitingNow } =
	await import('$lib/server/dupes-many');

/** Many duplicates settled together (doc/DUPLICATE-BOOKS.md, "Many at once"). */
const db = getDb();
const rootOf = (name: string, hidden: number) =>
	Number(
		db
			.prepare(`INSERT INTO roots (name, path, hidden) VALUES (?, ?, ?)`)
			.run(name, `/${name}`, hidden).lastInsertRowid
	);
const root = rootOf('Books', 0);
const hiddenRoot = rootOf('Hidden', 1);

const seriesOf = new Map<number, number>();
function book(title: string, over: { root?: number; pages?: number; rating?: number } = {}) {
	const s = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public, rating) VALUES (?, ?, 'doujin', '', 1, 0, ?, ?)`
			)
			.run(over.root ?? root, title, over.root ? 0 : 1, over.rating ?? 0).lastInsertRowid
	);
	const e = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, available) VALUES (?, 1, 'Book', '', ?, ?, 1)`
			)
			.run(s, s, over.pages ?? 4).lastInsertRowid
	);
	seriesOf.set(e, s);
	return e;
}
function pair(a: number, b: number) {
	const rows = [1, 2, 3, 4].map((n) => ({ a: n, b: n }));
	db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, 1)`).run(
		a,
		b,
		JSON.stringify({ rows, sizes: { [a]: [100, 100], [b]: [100, 100] } })
	);
}
const twins = (title: string, over = {}): [number, number] => {
	const ids: [number, number] = [book(title, over), book(`${title} again`, over)];
	pair(...ids);
	return ids;
};
const there = (id: number) => !!db.prepare(`SELECT 1 FROM entries WHERE id = ?`).get(id);
const decisions = () => db.prepare(`SELECT COUNT(*) FROM dupe_decisions`).pluck().get() as number;
const settled = () => vi.waitFor(() => expect(moveNow(true)?.running ?? false).toBe(false));

beforeEach(async () => {
	disk.hold = null;
	disk.bad.clear();
	await applyPending();
	await settled();
	moveSeen();
	disk.asked.length = 0;
	for (const t of ['dupe_decisions', 'dupe_pairs', 'entries', 'series'])
		db.prepare(`DELETE FROM ${t}`).run();
});

describe('settling', () => {
	it('records the batch and moves nothing until it is carried out', async () => {
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		const at = Date.UTC(2026, 8, 25);
		const { batch, rowsRefused } = await settleMany(
			[
				{ stay: a, goes: [b] },
				{ stay: d, goes: [c] }
			],
			true,
			at
		);
		expect(rowsRefused).toEqual([]);
		expect([a, b, c, d].every(there)).toBe(true);
		expect(waitingNow(true)).toEqual({ batch, pair: null, at, books: 2, copies: 2 });
		expect(manyList(true).rows).toEqual([]);

		await settleWaiting();
		await settled();
		expect([a, b, c, d].map(there)).toEqual([true, false, false, true]);
		expect(moveNow(true)).toMatchObject({ running: false, total: 2, gone: 2, books: 2 });
		expect(waitingNow(true)).toBeNull();
		moveSeen();
		expect(moveNow(true)).toBeNull();
	});

	it('takes the whole batch back with one UNDO', async () => {
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		const rows = [
			{ stay: a, goes: [b] },
			{ stay: c, goes: [d] }
		];
		const at = Date.UTC(2026, 8, 25);
		const { batch } = await settleMany(rows, true, at);
		expect(undoBatch(batch!, at)).toBe(true);
		expect(decisions()).toBe(0);
		expect(manyList(true).rows).toHaveLength(2);
		// And it can be settled again.
		expect((await settleMany(rows, true)).batch).not.toBeNull();
	});

	it('a batch number used again after an UNDO is not the first batch: its UNDO is refused, and the second waits', async () => {
		const { RELINKED, SeasonUndoRefused } = await import('$lib/server/season-links');
		const T1 = Date.UTC(2026, 8, 25);
		const T2 = T1 + 1;
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		const rows = [
			{ stay: a, goes: [b] },
			{ stay: c, goes: [d] }
		];
		const first = await settleMany(rows, true, T1);
		// Another tab's UNDO, then SETTLE again: the number is the first's again.
		expect(undoBatch(first.batch!, T1)).toBe(true);
		const second = await settleMany(rows, true, T2);
		expect(second.batch).toBe(first.batch);
		// The first tab's band still names the first batch.
		expect(() => undoBatch(first.batch!, T1)).toThrow(SeasonUndoRefused);
		expect(() => undoBatch(first.batch!, T1)).toThrow(RELINKED);
		expect(decisions()).toBe(2);
		expect(waitingNow(true)).toMatchObject({ batch: second.batch, at: T2 });
		// Its own band takes it back; a second press finds nothing.
		expect(undoBatch(second.batch!, T2)).toBe(true);
		expect(undoBatch(second.batch!, T2)).toBe(false);
	});

	it('a one-pair decision undone from the list is taken back only while it is the one the list showed', async () => {
		const { RELINKED } = await import('$lib/server/season-links');
		const T1 = Date.UTC(2026, 8, 25);
		const T2 = T1 + 1;
		const [a, b] = twins('One');
		const key = `${a},${b}`;
		await decide(key, 'keep', a, true, T1);
		const shown = waitingNow(true)!;
		expect(shown).toMatchObject({ batch: null, pair: key, at: T1 });
		// Another tab took it back and decided the pair again.
		expect(undoDecision(key, T1)).toBe(true);
		await decide(key, 'keep', b, true, T2);
		expect(() => undoDecision(shown.pair!, shown.at)).toThrow(RELINKED);
		expect(waitingNow(true)).toMatchObject({ pair: key, at: T2 });
		expect(db.prepare(`SELECT keep FROM dupe_decisions WHERE pair = ?`).pluck().get(key)).toBe(b);
	});

	it('has one kept copy take over from two that go', async () => {
		const [a, b, c] = [book('One'), book('One b', { rating: 3 }), book('One c', { rating: 5 })];
		pair(a, b);
		pair(a, c);
		pair(b, c);
		expect(manyList(true).rows).toHaveLength(1);
		await settleMany([{ stay: a, goes: [b, c] }], true);
		expect(waitingNow(true)).toMatchObject({ books: 1, copies: 2 });
		expect(openQueue(true)).toEqual([]);
		await settleWaiting();
		await settled();
		expect([a, b, c].map(there)).toEqual([true, false, false]);
		expect(db.prepare(`SELECT rating FROM series WHERE id = ?`).pluck().get(seriesOf.get(a))).toBe(
			5
		);
	});

	it('leaves out a row the library no longer has, and settles the rest', async () => {
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		db.prepare(`DELETE FROM dupe_pairs WHERE a = ?`).run(c);
		const r = await settleMany(
			[
				{ stay: a, goes: [b] },
				{ stay: c, goes: [d] },
				{ stay: b, goes: [a] }
			],
			true
		);
		expect(r.rowsRefused.map((x) => x.stay)).toEqual([c, b]);
		expect(decisions()).toBe(1);
	});

	it('never settles a hidden pair while reveal is off, nor speaks of one', async () => {
		const [a, b] = twins('Hidden', { root: hiddenRoot });
		expect(manyList(false).rows).toEqual([]);
		expect((await settleMany([{ stay: a, goes: [b] }], false)).batch).toBeNull();
		await settleMany([{ stay: a, goes: [b] }], true);
		expect(waitingNow(false)).toBeNull();
		await settleWaiting();
		await settled();
		expect(moveNow(true)).not.toBeNull();
		expect(moveNow(false)).toBeNull();
	});
});

describe('the move', () => {
	it('goes on by itself, and UNDO ends when it begins', async () => {
		const [a, b] = twins('One');
		const at = Date.UTC(2026, 8, 25);
		const { batch } = await settleMany([{ stay: a, goes: [b] }], true, at);
		let go = () => {};
		disk.hold = new Promise((resolve) => (go = resolve));
		// Answers at once: a hundred books' files would hold the library's load.
		await settleWaiting();
		expect(moveNow(true)).toMatchObject({ running: true, total: 1, done: 0 });
		expect(undoBatch(batch!, at)).toBe(false);
		expect(undoDecision(`${a},${b}`, at)).toBe(false);
		expect(waitingNow(true)).toBeNull();
		// A second load neither waits for it nor moves the same files again.
		await settleWaiting();
		expect(moveNow(true)).toMatchObject({ total: 1 });
		go();
		await settled();
		expect(there(b)).toBe(false);
	});

	it('carries out a decision made meanwhile after it, once', async () => {
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		await settleMany([{ stay: a, goes: [b] }], true);
		let go = () => {};
		disk.hold = new Promise((resolve) => (go = resolve));
		const at = Date.UTC(2026, 8, 25);
		await decide(`${c},${d}`, 'keep', c, true, at);
		// The move has begun, and the decision just made still has its UNDO.
		expect(moveNow(true)).toMatchObject({ running: true, total: 1 });
		expect(undoDecision(`${c},${d}`, at)).toBe(true);
		await decide(`${c},${d}`, 'keep', c, true);
		await settleWaiting();
		go();
		await settled();
		expect([a, b, c, d].map(there)).toEqual([true, false, true, false]);
		expect(moveNow(true)).toMatchObject({ total: 2, gone: 2 });
	});

	it('says which rows came back and which still wait, and tries those again', async () => {
		const [a, b] = twins('Fine');
		const [c, d] = twins('Stuck');
		const [e, f] = twins('Refused');
		await settleMany(
			[
				{ stay: a, goes: [b] },
				{ stay: c, goes: [d] },
				{ stay: e, goes: [f] }
			],
			true
		);
		disk.bad.add(seriesOf.get(d)!);
		// A Work that is all visible can't take a hidden book: KEEP refuses.
		const { createWork } = await import('$lib/server/works');
		const other = book('Other');
		createWork({ name: 'A Work', seriesIds: [seriesOf.get(f)!, seriesOf.get(other)!] });
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(seriesOf.get(e));
		vi.spyOn(console, 'error').mockImplementation(() => {});

		await settleWaiting();
		await settled();
		const now = moveNow(true)!;
		expect(now).toMatchObject({ total: 3, gone: 1, books: 1 });
		expect(now.refused.map((r) => r.pair)).toEqual([`${e},${f}`]);
		expect(now.failed).toEqual([
			{ pair: `${c},${d}`, title: 'Stuck', reason: 'permission denied' }
		]);
		// The refused one is in the review again; the stuck one still waits, with no UNDO.
		expect(reviewQueue(true).map((p) => p.key)).toEqual([`${e},${f}`]);
		expect(waitingNow(true)).toBeNull();

		// A screen that only loads leaves it; TRY AGAIN and the next decision don't.
		disk.bad.clear();
		await settleWaiting(false);
		expect(there(d)).toBe(true);
		expect(moveNow(true)).toMatchObject({ running: false });
		await settleWaiting();
		await settled();
		expect(there(d)).toBe(false);
		expect(moveNow(true)).toMatchObject({ total: 3, gone: 2, books: 2, failed: [] });
	});

	it('is not used for one decision: it is carried out before the answer', async () => {
		const [a, b] = twins('One');
		const at = Date.UTC(2026, 8, 25);
		await decide(`${a},${b}`, 'keep', a, true, at);
		expect(waitingNow(true)).toEqual({
			batch: null,
			pair: `${a},${b}`,
			at,
			books: 1,
			copies: 1
		});
		await settleWaiting();
		expect(there(b)).toBe(false);
		expect(moveNow(true)).toBeNull();
	});
});

describe('one carrying-out at a time', () => {
	it('a carry-out asked while one is out waits for it, and one that fails frees the next', async () => {
		const [a, b] = twins('One');
		const [c, d] = twins('Two');
		const [e, f] = twins('Three');
		await decide(`${a},${b}`, 'keep', a, true);
		let go = () => {};
		disk.hold = new Promise((resolve) => (go = resolve));
		disk.bad.add(seriesOf.get(d)!);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const turns = async () => {
			for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
		};
		const wait = db.prepare(
			`INSERT INTO dupe_decisions (pair, decision, keep, moves, at) VALUES (?, 'keep', ?, 0, 1)`
		);
		// Each asked a few turns after the one before, never in the same turn:
		// vitest hands the module itself, not this file's stand-in, to all but
		// the first of several dynamic imports made at once (dupes.ts'
		// `deleting()`), so carry-outs started together would miss the hold.
		const one = applyPending();
		let two: ReturnType<typeof applyPending> | undefined;
		let three: ReturnType<typeof applyPending> | undefined;
		try {
			await vi.waitFor(() => expect(disk.asked).toHaveLength(1));
			// Written straight in: `decide` would itself wait behind the one held.
			wait.run(`${c},${d}`, c);
			two = applyPending();
			await turns();
			wait.run(`${e},${f}`, e);
			three = applyPending();
			// Turns enough for both to reach their deletes, were they not in line.
			await turns();
			expect(disk.asked).toEqual([[seriesOf.get(b)]]);
		} finally {
			go();
			await Promise.allSettled([one, two, three]);
		}
		expect(await one).toEqual({ applied: 1, refused: [], failed: [] });
		expect(await two).toEqual({
			applied: 0,
			refused: [],
			failed: [{ pair: `${c},${d}`, decision: 'keep', error: 'permission denied' }]
		});
		expect(await three).toEqual({ applied: 1, refused: [], failed: [] });
		expect(disk.asked).toEqual([[seriesOf.get(b)], [seriesOf.get(d)], [seriesOf.get(f)]]);
		expect([a, b, c, d, e, f].map(there)).toEqual([true, false, true, true, true, false]);
	});
});
