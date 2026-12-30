import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AnchorChange, QuoteBody, TextSpan } from '$lib/library/highlights';
import type { QueuedHighlight, QueueStore } from '$lib/cache/pending-highlights';

// Before anything imports db.ts: getDb() reads these once.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-highlight-quotes-'));
process.env.HIGHLIGHTS_DIR = join(work, 'highlights');
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.TRASH_DIR = join(work, 'trash');
process.env.COVER_DIR = join(work, 'covers');

const { getDb } = await import('$lib/server/db');
const hl = await import('$lib/server/highlights');
const { keepQuote, quoteHighlights, QuoteError, setAnchors, validQuote } =
	await import('$lib/server/highlights/quotes');
const { POST: quotePost } = await import('../src/routes/api/highlights/quotes/+server');
const { DELETE: rowDelete } = await import('../src/routes/api/highlights/[id]/+server');
const queue = await import('$lib/cache/pending-highlights');
// A second tab of the app: a module instance of the queue of its own, with its
// own flags and records, over the one store a case hands both.
vi.resetModules();
const otherTab = await import('$lib/cache/pending-highlights');

/**
 * Highlights, the store's half (doc/HIGHLIGHTS.md, "Quotes"):
 * what the reader's HIGHLIGHT reaches. The body is the shape `TextReader`
 * posts; the rules that read the book are in `highlights-domain.spec.ts`.
 */

const NOW = Date.UTC(2026, 10, 9, 12);
const db = getDb();
let root = 0;
afterAll(() => rmSync(work, { recursive: true, force: true }));
beforeAll(() => {
	root = Number(
		db.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Library', '/l', 0)`).run()
			.lastInsertRowid
	);
});

let next = 0;
function novel(opts: { hidden?: boolean; record?: boolean } = {}) {
	next++;
	const series = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, path, added_at, indexed_at, origin_key,
					hidden, in_library)
				VALUES (?, ?, 'novel', 'mihon', ?, ?, ?, ?, ?, ?)`
			)
			.run(
				root,
				`Novel ${next}`,
				`/l/n${next}`,
				NOW,
				NOW,
				`key:${next}`,
				opts.hidden ? 1 : 0,
				opts.record ? 0 : 1
			).lastInsertRowid
	);
	const entry = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, available, file)
				VALUES (?, 3, 'Ch. 3', 'The Lamp', ?, 1, 'a.epub')`
			)
			.run(series, NOW).lastInsertRowid
	);
	return { series, entry };
}

const span = (a: number, b: number, block = 0, endBlock = block): TextSpan => ({
	block,
	offset: a,
	endBlock,
	endOffset: b
});
const body = (entry: number, s: TextSpan, over: Partial<QuoteBody> = {}): QuoteBody => ({
	entry,
	...s,
	quote: `words ${s.block}.${s.offset}-${s.endBlock}.${s.endOffset}`,
	before: 'before',
	after: 'after',
	paragraph: 'a paragraph',
	context: 'the one before',
	colour: 'yellow',
	note: '',
	...over
});
const at = (n: number) => () => NOW + n;
const count = (entry: number) =>
	(
		db.prepare(`SELECT COUNT(*) AS n FROM highlights WHERE entry_id = ?`).get(entry) as {
			n: number;
		}
	).n;

describe('keepQuote', () => {
	it('keeps the words and the snapshot, with the kind its own', () => {
		const { entry, series } = novel();
		const { highlight, made } = keepQuote(body(entry, span(2, 9), { colour: 'orange' }), false, {
			db,
			now: at(0)
		});
		expect(made).toBe(true);
		expect(highlight).toMatchObject({
			block: 0,
			offset: 2,
			endOffset: 9,
			colour: 'orange',
			state: 'ok',
			quote: 'words 0.2-0.9',
			madeAt: NOW
		});
		const row = hl.getHighlight(highlight.id, false, db)!;
		expect(row).toMatchObject({
			kind: 'quote',
			seriesId: series,
			entryId: entry,
			seriesKind: 'novel',
			entryLabel: 'Ch. 3',
			entryTitle: 'The Lamp',
			paragraph: 'a paragraph',
			context: 'the one before',
			hidden: false
		});
		// A quote keeps no file.
		expect(row.copyPath).toBe('');
		expect(row.copyBytes).toBe(0);
	});

	it('the same place twice is one highlight: a queue may resend', () => {
		const { entry } = novel();
		const b = body(entry, span(4, 12));
		const first = keepQuote(b, false, { db, now: at(0) });
		const again = keepQuote({ ...b, colour: 'blue', quote: 'other words' }, false, {
			db,
			now: at(1000)
		});
		expect(again.made).toBe(false);
		expect(again.highlight.id).toBe(first.highlight.id);
		// An answer of what was there, and nothing written.
		expect(again.highlight.colour).toBe('yellow');
		expect(again.highlight.note).toBe('');
		expect(again.highlight.quote).toBe(first.highlight.quote);
		expect(count(entry)).toBe(1);
	});

	describe('a press sent twice, its first answer lost: the repeat is told the row is its own', () => {
		// Two presses' ids, as `eventId` makes them.
		const A = 'a'.repeat(32);
		const B = '0123456789abcdef'.repeat(2);
		const pressOf = (id: number) =>
			db.prepare(`SELECT press_id FROM highlights WHERE id = ?`).pluck().get(id);

		it('the press that inserted it: `made`, the same row, and nothing written', () => {
			const { entry } = novel();
			const b = body(entry, span(4, 12), { press: A });
			const first = keepQuote(b, false, { db, now: at(0) });
			expect(first.made).toBe(true);
			expect(pressOf(first.highlight.id)).toBe(A);
			const changes = db.prepare('SELECT total_changes() AS n').pluck();
			const before = changes.get();
			const again = keepQuote(b, false, { db, now: at(1000) });
			expect(again.made).toBe(true);
			expect(again.highlight.id).toBe(first.highlight.id);
			expect(again.folded).toEqual([]);
			expect(changes.get()).toBe(before);
			expect(count(entry)).toBe(1);
		});

		it('its repeat still writes a note the row lacks, and is still its own', () => {
			const { entry } = novel();
			const first = keepQuote(body(entry, span(4, 12), { press: A }), false, { db, now: at(0) });
			const again = keepQuote(
				body(entry, span(4, 12), { press: A, note: 'typed meanwhile' }),
				false,
				{
					db,
					now: at(1000)
				}
			);
			expect(again.made).toBe(true);
			expect(again.highlight).toMatchObject({ id: first.highlight.id, note: 'typed meanwhile' });
			expect(count(entry)).toBe(1);
		});

		it('the same place pressed by another press, or by a body with no id: `made: false`', () => {
			const { entry } = novel();
			const first = keepQuote(body(entry, span(4, 12), { press: A }), false, { db, now: at(0) });
			const other = keepQuote(body(entry, span(4, 12), { press: B }), false, { db, now: at(1) });
			expect(other.made).toBe(false);
			expect(other.highlight.id).toBe(first.highlight.id);
			const none = keepQuote(body(entry, span(4, 12)), false, { db, now: at(2) });
			expect(none.made).toBe(false);
			// The row keeps the press that inserted it, whoever asks after.
			expect(pressOf(first.highlight.id)).toBe(A);
		});

		it('a row inserted with no id (before the rung, or by an older client) is no press’s own', () => {
			const { entry } = novel();
			const old = keepQuote(body(entry, span(4, 12)), false, { db, now: at(0) });
			expect(pressOf(old.highlight.id)).toBeNull();
			const again = keepQuote(body(entry, span(4, 12), { press: A }), false, { db, now: at(1) });
			expect(again.made).toBe(false);
			expect(pressOf(old.highlight.id)).toBeNull();
		});

		it('a fold and a covering row stay `made: false`, even under the id of the row they meet', () => {
			const { entry } = novel();
			// A body that takes the row in: the row is rewritten to the body's span.
			const inner = keepQuote(body(entry, span(2, 9), { press: A }), false, { db, now: at(0) });
			const fold = keepQuote(body(entry, span(0, 20), { press: A }), false, { db, now: at(1) });
			expect(fold.highlight.id).toBe(inner.highlight.id);
			expect(fold.made).toBe(false);
			// A body inside a row: that row answers it.
			const { entry: other } = novel();
			const outer = keepQuote(body(other, span(0, 20), { press: B }), false, { db, now: at(0) });
			const covered = keepQuote(body(other, span(2, 9), { press: B }), false, { db, now: at(1) });
			expect(covered.highlight.id).toBe(outer.highlight.id);
			expect(covered.made).toBe(false);
		});

		it('its own row set aside and brought back inside the window by that press is its own again', () => {
			const { entry } = novel();
			const b = body(entry, span(1, 7), { press: A });
			const first = keepQuote(b, false, { db, now: at(0) }).highlight;
			hl.deleteHighlight(first.id, false, NOW + 1000, db);
			const back = keepQuote(b, false, { db, now: at(2000) });
			expect(back.highlight.id).toBe(first.id);
			expect(back.made).toBe(true);
			// Another press's revive of it is not.
			hl.deleteHighlight(first.id, false, NOW + 3000, db);
			const theirs = keepQuote({ ...b, press: B }, false, { db, now: at(4000) });
			expect(theirs.highlight.id).toBe(first.id);
			expect(theirs.made).toBe(false);
		});

		it('the id is kept, and never answered: not by the POST, the reader’s list or a row', () => {
			const { entry } = novel();
			const kept = keepQuote(body(entry, span(4, 12), { press: A }), false, { db, now: at(0) });
			const again = keepQuote(body(entry, span(4, 12), { press: A }), false, { db, now: at(1) });
			const answers = [kept.highlight, again.highlight, ...quoteHighlights(entry, false, db)];
			for (const a of answers) expect(JSON.stringify(a)).not.toContain(A);
			expect(JSON.stringify(hl.getHighlight(kept.highlight.id, false, db))).not.toContain(A);
		});

		it('the route answers the press’s own repeat 201, as its first, and another’s 200', async () => {
			const { entry } = novel();
			const post = async (b: QuoteBody) => {
				const res = (await quotePost({
					request: new Request('http://t/api/highlights/quotes', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(b)
					}),
					cookies: { get: () => undefined }
				} as never)) as Response;
				return { status: res.status, made: ((await res.json()) as { made: boolean }).made };
			};
			const b = body(entry, span(4, 12), { press: A });
			expect(await post(b)).toEqual({ status: 201, made: true });
			expect(await post(b)).toEqual({ status: 201, made: true });
			expect(await post({ ...b, press: B })).toEqual({ status: 200, made: false });
			expect(count(entry)).toBe(1);
		});
	});

	describe('a note in the body is never dropped', () => {
		it('same place: the row with none takes it, and the resend writes nothing', () => {
			const { entry } = novel();
			const first = keepQuote(body(entry, span(4, 12)), false, { db, now: at(0) }).highlight;
			const b = body(entry, span(4, 12), { note: 'written while it waited' });
			const told = keepQuote(b, false, { db, now: at(1000) });
			expect(told.made).toBe(false);
			expect(told.highlight).toMatchObject({ id: first.id, note: 'written while it waited' });
			expect(quoteHighlights(entry, false, db)[0].note).toBe('written while it waited');
			// A resend of that same body: nothing written, and no note twice.
			const changes = db.prepare('SELECT total_changes() AS n').pluck();
			const before = changes.get();
			const again = keepQuote(b, false, { db, now: at(2000) });
			expect(changes.get()).toBe(before);
			expect(again.highlight.note).toBe('written while it waited');
		});
		it('same place, both have one: the row’s, then the new, a blank line between', () => {
			const { entry } = novel();
			keepQuote(body(entry, span(4, 12), { note: 'the first' }), false, { db, now: at(0) });
			const told = keepQuote(body(entry, span(4, 12), { note: 'the second' }), false, {
				db,
				now: at(1)
			});
			expect(told.highlight.note).toBe('the first\n\nthe second');
			const again = keepQuote(body(entry, span(4, 12), { note: 'the second' }), false, {
				db,
				now: at(2)
			});
			expect(again.highlight.note).toBe('the first\n\nthe second');
		});
		it('same place, a true resend of an unchanged body is a no-op', () => {
			const { entry } = novel();
			const b = body(entry, span(4, 12), { note: 'the same' });
			const first = keepQuote(b, false, { db, now: at(0) }).highlight;
			const again = keepQuote(b, false, { db, now: at(1) });
			expect(again.highlight).toEqual(first);
		});
		it('a fold: the note written while it waited joins the oldest note there is', () => {
			const { entry } = novel();
			const a = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
			keepQuote(body(entry, span(8, 12)), false, { db, now: at(1) });
			const joined = keepQuote(body(entry, span(0, 12), { note: 'written waiting' }), false, {
				db,
				now: at(2)
			});
			expect(joined.highlight).toMatchObject({ id: a.id, note: 'written waiting' });
		});
		it('a revive: the note written while it waited joins the row’s', () => {
			const { entry } = novel();
			const b = body(entry, span(1, 7), { note: 'kept note' });
			const first = keepQuote(b, false, { db, now: at(0) }).highlight;
			hl.deleteHighlight(first.id, false, NOW + 1000, db);
			const again = keepQuote({ ...b, note: 'and this' }, false, { db, now: at(2000) });
			expect(again.highlight).toMatchObject({ id: first.id, note: 'kept note\n\nand this' });
		});
		it('a revive of a row with none takes it', () => {
			const { entry } = novel();
			const first = keepQuote(body(entry, span(1, 7)), false, { db, now: at(0) }).highlight;
			hl.deleteHighlight(first.id, false, NOW + 1000, db);
			const again = keepQuote(body(entry, span(1, 7), { note: 'only now' }), false, {
				db,
				now: at(2000)
			});
			expect(again.highlight.note).toBe('only now');
		});
		it('a revive of a row set aside DETACHED comes back on the words just asked', () => {
			const { entry } = novel();
			const first = keepQuote(body(entry, span(1, 7)), false, { db, now: at(0) }).highlight;
			setAnchors(entry, [{ id: first.id, state: 'detached' }], false, db);
			hl.deleteHighlight(first.id, false, NOW + 1000, db);
			const again = keepQuote(body(entry, span(1, 7), { quote: 'the words now' }), false, {
				db,
				now: at(2000)
			});
			expect(again.highlight).toMatchObject({
				id: first.id,
				state: 'ok',
				quote: 'the words now'
			});
		});
	});

	it('the same words at two places are two highlights', () => {
		const { entry } = novel();
		keepQuote(body(entry, span(0, 4), { quote: 'lamp' }), false, { db, now: at(0) });
		const other = keepQuote(body(entry, span(40, 44), { quote: 'lamp' }), false, {
			db,
			now: at(1)
		});
		expect(other.made).toBe(true);
		expect(count(entry)).toBe(2);
	});

	it('a span taking in highlights folds them: one row, the oldest, its note and colour', () => {
		const { entry } = novel();
		const a = keepQuote(body(entry, span(0, 5), { note: 'mine', colour: 'blue' }), false, {
			db,
			now: at(0)
		}).highlight;
		const b = keepQuote(body(entry, span(8, 12), { note: 'newer' }), false, {
			db,
			now: at(1)
		}).highlight;
		const joined = keepQuote(body(entry, span(0, 12), { quote: 'the union' }), false, {
			db,
			now: at(2)
		});
		expect(joined.made).toBe(false);
		expect(joined.highlight.id).toBe(a.id);
		expect(joined.folded).toEqual([b.id]);
		expect(joined.highlight).toMatchObject({
			quote: 'the union',
			offset: 0,
			endOffset: 12,
			note: 'mine',
			colour: 'blue',
			madeAt: NOW
		});
		expect(count(entry)).toBe(1);
		// The answer a resend of that join gets is the same row.
		const resend = keepQuote(body(entry, span(0, 12), { quote: 'the union' }), false, {
			db,
			now: at(3)
		});
		expect(resend.highlight.id).toBe(a.id);
		expect(resend.folded).toEqual([]);
		expect(count(entry)).toBe(1);
	});

	it('a fold keeps the oldest note there is: an older row with none loses nothing', () => {
		const { entry } = novel();
		const older = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		const newer = keepQuote(body(entry, span(8, 12), { note: 'the newer one' }), false, {
			db,
			now: at(1)
		}).highlight;
		const joined = keepQuote(body(entry, span(0, 12)), false, { db, now: at(2) });
		expect(joined.highlight.id).toBe(older.id);
		expect(joined.folded).toEqual([newer.id]);
		expect(joined.highlight.note).toBe('the newer one');
		expect(quoteHighlights(entry, false, db)[0].note).toBe('the newer one');
	});

	it('of three, the oldest with a note wins, whichever row survives', () => {
		const { entry } = novel();
		const a = keepQuote(body(entry, span(0, 3)), false, { db, now: at(0) }).highlight;
		keepQuote(body(entry, span(5, 7), { note: 'second' }), false, { db, now: at(1) });
		keepQuote(body(entry, span(9, 11), { note: 'third' }), false, { db, now: at(2) });
		const joined = keepQuote(body(entry, span(0, 11)), false, { db, now: at(3) });
		expect(joined.highlight).toMatchObject({ id: a.id, note: 'second' });
	});

	it('across blocks: a row between the two ends folds', () => {
		const { entry } = novel();
		const inner = keepQuote(body(entry, span(3, 9, 2)), false, { db, now: at(0) }).highlight;
		const joined = keepQuote(
			body(entry, { block: 1, offset: 4, endBlock: 3, endOffset: 1 }),
			false,
			{
				db,
				now: at(1)
			}
		);
		expect(joined.highlight.id).toBe(inner.id);
		expect(joined.highlight).toMatchObject({ block: 1, offset: 4, endBlock: 3, endOffset: 1 });
	});

	it('a row only partly inside stands apart: its words could not be made here', () => {
		const { entry } = novel();
		const a = keepQuote(body(entry, span(0, 10)), false, { db, now: at(0) }).highlight;
		const b = keepQuote(body(entry, span(5, 15)), false, { db, now: at(1) });
		expect(b.made).toBe(true);
		expect(b.highlight.id).not.toBe(a.id);
		expect(count(entry)).toBe(2);
	});

	it('the join arriving first: a body inside it is that row, its span and its note kept', () => {
		const { entry } = novel();
		// The join's POST reached the workstation first, so its row is there
		// before the waiting quote's own body.
		const join = keepQuote(
			body(entry, span(0, 20), { quote: 'the union', note: 'the join’s note' }),
			false,
			{ db, now: at(0) }
		);
		expect(join.made).toBe(true);
		const waiting = keepQuote(
			body(entry, span(2, 9), { quote: 'the waiting words', note: 'written while waiting' }),
			false,
			{ db, now: at(1) }
		);
		expect(waiting.made).toBe(false);
		expect(waiting.highlight.id).toBe(join.highlight.id);
		expect(waiting.folded).toEqual([]);
		// The join's own span and words are not shrunk to the body's.
		expect(waiting.highlight).toMatchObject({
			block: 0,
			offset: 0,
			endBlock: 0,
			endOffset: 20,
			quote: 'the union'
		});
		expect(waiting.highlight.note).toBe('the join’s note\n\nwritten while waiting');
		expect(quoteHighlights(entry, false, db)).toHaveLength(1);
	});

	it('the join arriving first with no note takes the body’s', () => {
		const { entry } = novel();
		const join = keepQuote(body(entry, span(0, 20), { quote: 'the union' }), false, {
			db,
			now: at(0)
		}).highlight;
		const waiting = keepQuote(body(entry, span(2, 9), { note: 'only now' }), false, {
			db,
			now: at(1)
		});
		expect(waiting.highlight.id).toBe(join.id);
		expect(waiting.highlight.note).toBe('only now');
	});

	it('a body inside a live row answers it, not a revive of a deleted row', () => {
		const { entry } = novel();
		const gone = keepQuote(body(entry, span(2, 9)), false, { db, now: at(0) }).highlight;
		hl.deleteHighlight(gone.id, false, NOW + 1000, db);
		const join = keepQuote(body(entry, span(0, 20), { quote: 'the union' }), false, {
			db,
			now: at(2000)
		}).highlight;
		const waiting = keepQuote(body(entry, span(2, 9)), false, { db, now: at(3000) });
		expect(waiting.made).toBe(false);
		expect(waiting.highlight.id).toBe(join.id);
		expect(quoteHighlights(entry, false, db)).toHaveLength(1);
	});

	it('the join deleted before the waiting body arrives: the body makes a row again', () => {
		const { entry } = novel();
		// The window the queue can be in: the join's DELETE landed, and only then
		// did the waiting quote's POST reach the workstation. The body is inside a
		// deleted row, so there is nothing to answer it with.
		const join = keepQuote(body(entry, span(0, 20), { quote: 'the union' }), false, {
			db,
			now: at(0)
		}).highlight;
		hl.deleteHighlight(join.id, false, NOW + 1000, db);
		const waiting = keepQuote(
			body(entry, span(2, 9), { quote: 'the waiting words', note: 'written while waiting' }),
			false,
			{ db, now: at(2000) }
		);
		expect(waiting.made).toBe(true);
		expect(waiting.highlight.id).not.toBe(join.id);
		expect(waiting.highlight).toMatchObject({
			offset: 2,
			endOffset: 9,
			note: 'written while waiting'
		});
		expect(quoteHighlights(entry, false, db)).toHaveLength(1);
	});

	it('a DETACHED row is not folded: its numbers are where the words used to be', () => {
		const { entry } = novel();
		const a = keepQuote(body(entry, span(2, 6)), false, { db, now: at(0) }).highlight;
		setAnchors(entry, [{ id: a.id, state: 'detached' }], false, db);
		const b = keepQuote(body(entry, span(0, 20)), false, { db, now: at(1) });
		expect(b.made).toBe(true);
		expect(b.folded).toEqual([]);
		expect(hl.getHighlight(a.id, false, db)!.state).toBe('detached');
	});

	it('deleted and kept again inside the window: the same one back, with its note', () => {
		const { entry } = novel();
		const b = body(entry, span(1, 7), { note: 'kept note' });
		const first = keepQuote(b, false, { db, now: at(0) }).highlight;
		hl.deleteHighlight(first.id, false, NOW + 1000, db);
		const again = keepQuote({ ...b, colour: 'orange', note: '' }, false, { db, now: at(2000) });
		expect(again.made).toBe(false);
		expect(again.highlight.id).toBe(first.id);
		expect(again.highlight).toMatchObject({ note: 'kept note', colour: 'orange' });
		expect(count(entry)).toBe(1);
	});

	it('kept again after the window: a new one', () => {
		const { entry } = novel();
		const b = body(entry, span(1, 7), { note: 'gone note' });
		const first = keepQuote(b, false, { db, now: at(0) }).highlight;
		hl.deleteHighlight(first.id, false, NOW, db);
		const later = NOW + hl.UNDO_MS + 1;
		const again = keepQuote({ ...b, note: '' }, false, { db, now: () => later });
		expect(again.made).toBe(true);
		expect(again.highlight.note).toBe('');
		expect(count(entry)).toBe(1);
	});

	it('a window edge: exactly UNDO_MS ago is still inside it', () => {
		const { entry } = novel();
		const b = body(entry, span(2, 9));
		const first = keepQuote(b, false, { db, now: at(0) }).highlight;
		hl.deleteHighlight(first.id, false, NOW, db);
		const again = keepQuote(b, false, { db, now: () => NOW + hl.UNDO_MS });
		expect(again.highlight.id).toBe(first.id);
		expect(again.made).toBe(false);
	});

	it('hidden is copied from the series and kept, and a hidden entry is 404 without reveal', () => {
		const { entry } = novel({ hidden: true });
		expect(() => keepQuote(body(entry, span(0, 3)), false, { db })).toThrow(QuoteError);
		const k = keepQuote(body(entry, span(0, 3)), true, { db }).highlight;
		expect(hl.getHighlight(k.id, false, db)).toBeNull();
		expect(hl.getHighlight(k.id, true, db)!.hidden).toBe(true);
		expect(quoteHighlights(entry, false, db)).toEqual([]);
		expect(quoteHighlights(entry, true, db)).toHaveLength(1);
	});

	it('a browsing record makes none: it is on no shelf, as it has no rating', () => {
		const { entry } = novel({ record: true });
		expect(() => keepQuote(body(entry, span(0, 3)), true, { db })).toThrow(QuoteError);
		expect(count(entry)).toBe(0);
	});

	it('no such entry is the same 404', () => {
		expect(() => keepQuote(body(999_999, span(0, 3)), false, { db })).toThrow(QuoteError);
	});
});

/** The queue's store, a Map behind the same four calls (as highlights-queue.spec's). */
function memory(): QueueStore & { items: Map<string, QueuedHighlight> } {
	const items = new Map<string, QueuedHighlight>();
	return {
		items,
		all: async () => [...items.values()],
		get: async (k) => items.get(k),
		put: async (i) => void items.set(i.key, i),
		remove: async (k) => void items.delete(k)
	};
}

describe('both ends: the queue’s repeat whose first answer was lost, its quote taken back during it', () => {
	afterEach(() => {
		// A timer the pass left behind is not the next case's.
		queue.useQueueStore(memory());
		vi.unstubAllGlobals();
	});
	const cookies = { get: () => undefined };

	it('the repeat is answered as the press’s own, and its DELETE sets the row aside', async () => {
		// Node has the outbox's lock, as a secure context does: one sender is sure,
		// so the pass sends the press's id.
		expect(navigator.locks).toBeDefined();
		const store = memory();
		queue.useQueueStore(store);
		const { entry } = novel();
		const s = span(3, 11);
		const key = queue.quoteKey(entry, s.block, s.offset, s.endBlock, s.endOffset);
		const b = body(entry, s, { press: 'c'.repeat(32) });
		await queue.queueHighlight({
			key,
			url: '/api/highlights/quotes',
			body: b as unknown as Record<string, unknown>,
			entry,
			label: '¶ 1'
		});
		const posts: QuoteBody[] = [];
		const deletes: string[] = [];
		// The app's own routes on this database: the queue's fetch reaches them,
		// and only the answers are dropped or held.
		vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
			const u = new URL(url, 'http://t');
			if (u.pathname === '/api/highlights/quotes' && init.method === 'POST') {
				posts.push(JSON.parse(String(init.body)));
				const res = (await quotePost({
					request: new Request(u, { method: 'POST', body: init.body }),
					cookies
				} as never)) as Response;
				// The first try made the row, and its answer never came back.
				if (posts.length === 1) throw new TypeError('Failed to fetch');
				// The reader takes the quote back while the repeat is out.
				await queue.takeBackHighlight(key);
				return res;
			}
			const row = /^\/api\/highlights\/(\d+)$/.exec(u.pathname);
			if (row && init.method === 'DELETE') {
				deletes.push(u.pathname);
				return (await rowDelete({ params: { id: row[1] }, cookies } as never)) as Response;
			}
			throw new Error(`not this case's: ${init.method} ${url}`);
		});
		const rows = () =>
			db
				.prepare(`SELECT id, deleted_at FROM highlights WHERE entry_id = ? AND kind = 'quote'`)
				.all(entry) as { id: number; deleted_at: number | null }[];

		await queue.flushHighlights();
		// No answer is `stop`: the item waits, and the row is there.
		expect(posts).toHaveLength(1);
		expect(store.items.has(key)).toBe(true);
		const [made] = rows();
		expect(made.deleted_at).toBeNull();

		await queue.flushHighlights();
		expect(posts).toHaveLength(2);
		expect(posts[1].press).toBe(posts[0].press);
		expect(store.items.size).toBe(0);
		// The repeat's end found the quote gone, and set aside what its press made.
		expect(deletes).toEqual([`/api/highlights/${made.id}`]);
		expect(rows()).toEqual([{ id: made.id, deleted_at: expect.any(Number) }]);
		expect(quoteHighlights(entry, false, db)).toEqual([]);
	});
});

// No lock (a plain-http address: `navigator.locks` needs a secure context),
// so two tabs pass at once and both send the one queued quote. The answer read
// second finds the item gone, landed by the other tab, which is no take-back.
describe('two tabs without the outbox’s lock send one queued quote at once', () => {
	afterEach(() => {
		queue.useQueueStore(memory());
		otherTab.useQueueStore(memory());
		vi.unstubAllGlobals();
	});
	const cookies = { get: () => undefined };

	it('the answer read second, after the other tab landed it, deletes nothing, and the row stands', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		// Each tab finds out by its own pass, as one with no channel does.
		vi.stubGlobal('BroadcastChannel', undefined);
		const store = memory();
		queue.useQueueStore(store);
		otherTab.useQueueStore(store);
		const { entry } = novel();
		const s = span(3, 11);
		const key = queue.quoteKey(entry, s.block, s.offset, s.endBlock, s.endOffset);
		await queue.queueHighlight({
			key,
			url: '/api/highlights/quotes',
			body: body(entry, s, { press: 'e'.repeat(32) }) as unknown as Record<string, unknown>,
			entry,
			label: '¶ 1'
		});
		const posts: QuoteBody[] = [];
		const deletes: string[] = [];
		let bothIn = () => {};
		const both = new Promise<void>((ok) => (bothIn = ok));
		vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
			const u = new URL(url, 'http://t');
			if (u.pathname === '/api/highlights/quotes' && init.method === 'POST') {
				const n = posts.push(JSON.parse(String(init.body)));
				const res = (await quotePost({
					request: new Request(u, { method: 'POST', body: init.body }),
					cookies
				} as never)) as Response;
				// Both POSTs reach the workstation before either answer goes back.
				if (n === 2) bothIn();
				await both;
				// The second answer goes back once the first has landed its tab's item.
				if (n === 2)
					await vi.waitFor(
						() => {
							if (store.items.size) throw new Error('not landed yet');
						},
						{ timeout: 5000, interval: 5 }
					);
				return res;
			}
			const row = /^\/api\/highlights\/(\d+)$/.exec(u.pathname);
			if (row && init.method === 'DELETE') {
				deletes.push(u.pathname);
				return (await rowDelete({ params: { id: row[1] }, cookies } as never)) as Response;
			}
			throw new Error(`not this case's: ${init.method} ${url}`);
		});

		await Promise.all([queue.flushHighlights(), otherTab.flushHighlights()]);
		expect(posts).toHaveLength(2);
		expect(store.items.size).toBe(0);
		// Nobody took the quote back: the highlight just kept stays kept.
		expect(deletes).toEqual([]);
		const rows = db
			.prepare(`SELECT id, deleted_at FROM highlights WHERE entry_id = ? AND kind = 'quote'`)
			.all(entry) as { id: number; deleted_at: number | null }[];
		expect(rows).toEqual([{ id: expect.any(Number), deleted_at: null }]);
		expect(quoteHighlights(entry, false, db).map((q) => q.id)).toEqual([rows[0].id]);
		// What kept it: with no lock, neither POST carried the press's id.
		expect(posts.map((p) => p.press)).toEqual([undefined, undefined]);
	});
});

describe('validQuote: what a body from outside must be', () => {
	const ok = body(5, span(1, 3));
	it('passes a good one, its note trimmed', () => {
		expect(validQuote({ ...ok, note: '  hi  ' })).toEqual({ ...ok, note: 'hi' });
	});
	it('an unknown colour is the default', () => {
		expect(validQuote({ ...ok, colour: 'green' as never }).colour).toBe('yellow');
	});
	it('keeps a press’s id of the shape the reader makes', () => {
		const press = '0123456789abcdef'.repeat(2);
		expect(validQuote({ ...ok, press })).toEqual({ ...ok, press });
	});
	it.each([
		['upper-case', 'A'.repeat(32)],
		['one digit short', 'a'.repeat(31)],
		['one digit long', 'a'.repeat(33)],
		['not hex', 'g'.repeat(32)],
		['empty', ''],
		['a number', 7],
		['an object', { id: 'a'.repeat(32) }],
		['null', null]
	])('drops a press’s id that is %s, and keeps the rest', (_, press) => {
		const kept = validQuote({ ...ok, press } as never);
		expect(kept).toEqual(ok);
		expect('press' in kept).toBe(false);
	});
	it.each([
		['null', null],
		['no entry', { ...ok, entry: 0 }],
		['a fractional offset', { ...ok, offset: 1.5 }],
		['a negative block', { ...ok, block: -1 }],
		['an end before its start', { ...ok, offset: 9, endOffset: 3 }],
		['an empty span', { ...ok, offset: 3, endOffset: 3 }],
		['an end block before its start', { ...ok, block: 2, endBlock: 1 }],
		['no words', { ...ok, quote: '   ' }],
		['a quote too long', { ...ok, quote: 'x'.repeat(20_001) }],
		['a side too long', { ...ok, before: 'x'.repeat(257) }],
		['a paragraph too long', { ...ok, paragraph: 'x'.repeat(40_001) }]
	])('%s is refused', (_, b) => {
		expect(() => validQuote(b as never)).toThrow(QuoteError);
	});
	it('the limits themselves are allowed', () => {
		expect(() =>
			validQuote({
				...ok,
				quote: 'x'.repeat(20_000),
				before: 'x'.repeat(256),
				paragraph: 'x'.repeat(40_000)
			})
		).not.toThrow();
	});
});

describe('setAnchors: what a chapter opened found', () => {
	it('moves it, detaches it, and brings it back', () => {
		const { entry } = novel();
		const k = keepQuote(body(entry, span(2, 6)), false, { db, now: at(0) }).highlight;
		expect(
			setAnchors(
				entry,
				[{ id: k.id, state: 'ok', block: 4, offset: 1, endBlock: 4, endOffset: 5 }],
				false,
				db
			)
		).toBe(1);
		expect(hl.getHighlight(k.id, false, db)).toMatchObject({ block: 4, offset: 1, state: 'ok' });
		setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db);
		const gone = hl.getHighlight(k.id, false, db)!;
		// Its words and its place stay: the way back opens the paragraph where it was.
		expect(gone).toMatchObject({ state: 'detached', block: 4, quote: 'words 0.2-0.6' });
		setAnchors(
			entry,
			[{ id: k.id, state: 'ok', block: 0, offset: 2, endBlock: 0, endOffset: 6 }],
			false,
			db
		);
		expect(hl.getHighlight(k.id, false, db)).toMatchObject({ state: 'ok', block: 0 });
	});
	it('a note on a detached highlight, and its colour', () => {
		const { entry } = novel();
		const k = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db);
		hl.setNote(k.id, 'still mine', false, db);
		hl.setColour(k.id, 'blue', false, db);
		expect(hl.getHighlight(k.id, false, db)).toMatchObject({
			state: 'detached',
			note: 'still mine',
			colour: 'blue'
		});
	});
	it('UNDO of a DELETE after the text changed comes back as it was, for the next open to find', () => {
		const { entry } = novel();
		const k = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		hl.deleteHighlight(k.id, false, NOW, db);
		// While it is set aside a chapter opened tells nothing about it.
		expect(setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db)).toBe(0);
		expect(hl.undoDeleteHighlight(k.id, false, db)).toBe(true);
		expect(hl.getHighlight(k.id, false, db)!.state).toBe('ok');
		setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db);
		expect(hl.getHighlight(k.id, false, db)!.state).toBe('detached');
	});
	it('an orphan is left alone: it has no entry to be re-found in', () => {
		const { entry, series } = novel();
		const k = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		db.prepare(`DELETE FROM series WHERE id = ?`).run(series);
		expect(hl.getHighlight(k.id, false, db)!.state).toBe('orphan_series');
		expect(setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db)).toBe(0);
		expect(hl.getHighlight(k.id, false, db)!.state).toBe('orphan_series');
	});
	it('a hidden series is the same nothing without reveal', () => {
		const { entry } = novel({ hidden: true });
		const k = keepQuote(body(entry, span(0, 5)), true, { db, now: at(0) }).highlight;
		expect(setAnchors(entry, [{ id: k.id, state: 'detached' }], false, db)).toBe(0);
		expect(setAnchors(entry, [{ id: k.id, state: 'detached' }], true, db)).toBe(1);
	});
	it('only its own entry, and a bad span is not written', () => {
		const a = novel();
		const b = novel();
		const k = keepQuote(body(a.entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		expect(setAnchors(b.entry, [{ id: k.id, state: 'detached' }], false, db)).toBe(0);
		expect(
			setAnchors(
				a.entry,
				[{ id: k.id, state: 'ok', block: -1, offset: 0, endBlock: 0, endOffset: 1 }],
				false,
				db
			)
		).toBe(0);
		expect(hl.getHighlight(k.id, false, db)).toMatchObject({ state: 'ok', block: 0 });
	});
	it('lists DETACHED too, for the reader to search again, and no deleted one', () => {
		const { entry } = novel();
		const a = keepQuote(body(entry, span(0, 5)), false, { db, now: at(0) }).highlight;
		const b = keepQuote(body(entry, span(9, 12)), false, { db, now: at(1) }).highlight;
		setAnchors(entry, [{ id: a.id, state: 'detached' }], false, db);
		hl.deleteHighlight(b.id, false, NOW, db);
		expect(quoteHighlights(entry, false, db).map((q) => [q.id, q.state])).toEqual([
			[a.id, 'detached']
		]);
	});

	it('an element that is not an object is skipped, not a server error', () => {
		const { entry } = novel();
		expect(setAnchors(entry, [null as unknown as AnchorChange], false, db)).toBe(0);
	});
});
