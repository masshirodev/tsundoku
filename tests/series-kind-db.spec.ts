import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tsundoku-kind-'));
process.env.LIBRARY_ROOT = work;
process.env.COVER_DIR = join(work, 'covers');
process.env.COVER_PICTURES_DIR = join(work, 'cover-pictures');

/**
 * A series' kind, set on the edit page (doc/KINDS.md, "What may become what"):
 * what may be saved as its entries are now, whose it is afterwards, and its
 * UNDO. The paths that read a source again are tests/series-edit-db.spec.ts'.
 */
const { getDb } = await import('$lib/server/db');
const { readFacts, saveSeries, undoSave, kindRefusal } = await import('$lib/server/series-edit');
const { kindOffers } = await import('$lib/server/kind-switch');
const { readChoice, writeChoice } = await import('$lib/server/series-covers');
const { foldSeries, adoptFormer } = await import('$lib/server/import/fold');
const { remember, restoreRemembered } = await import('$lib/server/import/picked');
const { groupIntoSeries, isSingleton } = await import('$lib/server/books');
const { AUTOMATIC, coverSign } = await import('$lib/library/cover-pick');
const { KINDS } = await import('$lib/library/kinds');
const { postedKind, undoOf } = await import('../src/routes/series/[id]/edit/posted-kind');
import type { Kind } from '$lib/library/kinds';
import type { SeriesUndo } from '$lib/library/series-edit';
import type { PlannedSeries } from '$lib/import/plan';

const db = getDb();
db.prepare(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', ?, 0)`).run(work);
afterAll(() => rmSync(work, { recursive: true, force: true }));

let now = 1_000;
let made = 0;
/** A series of this kind, with this many entries. */
function series(kind: Kind, entries = 1, over: Record<string, unknown> = {}) {
	const row = {
		root_id: 1,
		title: `Made Up ${++made}`,
		kind,
		added_at: 0,
		origin_key: `mihon:1:/${made}`,
		...over
	};
	const cols = Object.keys(row);
	const id = Number(
		db.prepare(`INSERT INTO series (${cols}) VALUES (${cols.map((c) => `@${c}`)})`).run(row)
			.lastInsertRowid
	);
	const ids = Array.from({ length: entries }, (_, i) =>
		Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, source_url, page_count, available) VALUES (?, ?, ?, 0, ?, 9, 1)`
				)
				.run(id, i + 1, `Ch. ${i + 1}`, `/${id}/${i + 1}`).lastInsertRowid
		)
	);
	return { id, entries: ids };
}
const kindOf = (id: number) => readFacts(id)!.kind!;
const set = (id: number, to: Kind, was = kindOf(id).is) =>
	saveSeries(id, { kind: { was, to } }, false, ++now);
function saved(id: number, to: Kind): SeriesUndo {
	const s = set(id, to);
	if (s?.kind !== 'saved') throw new Error(JSON.stringify(s));
	return s.undo;
}
/** As the band posts it back. */
const undo = (u: SeriesUndo) =>
	undoSave(undoOf(JSON.parse(JSON.stringify(u)), u.seriesId)!, false)!;
const refused = { kind: 'refused', refusals: [{ fact: 'kind', why: 'kind' }] };

describe('a comic made another', () => {
	it.each([
		['manga', 'manhwa'],
		['manhwa', 'manga'],
		['manga', 'doujin'],
		['manhwa', 'doujin'],
		['doujin', 'manga'],
		['doujin', 'manhwa']
	] as const)('%s to %s: set here over what it was, and its UNDO', (from, to) => {
		const { id, entries } = series(from, 1, { direction: null });
		const before = db.prepare(`SELECT * FROM series WHERE id = ?`).get(id);
		const rows = db.prepare(`SELECT * FROM entries WHERE series_id = ?`).all(id);
		const u = saved(id, to);
		expect(kindOf(id)).toEqual({ is: to, set: now, source: from });
		// Its reading direction is the kind's, so nothing is written for it.
		expect(db.prepare(`SELECT * FROM series WHERE id = ?`).get(id)).toEqual({
			...(before as object),
			kind: to,
			kind_set_at: now,
			source_kind: from
		});
		expect(db.prepare(`SELECT * FROM entries WHERE id = ?`).all(entries[0])).toEqual(rows);
		expect(isSingleton(id)).toBe(to === 'doujin');
		expect(undo(u)).toMatchObject({ back: ['kind'], not: [], already: false });
		expect(db.prepare(`SELECT * FROM series WHERE id = ?`).get(id)).toEqual(before);
		expect(undo(u)).toMatchObject({ back: [], not: [], already: true });
	});

	it('back to the one it came with is nobody’s choice, through a third too', () => {
		const { id } = series('manga');
		saved(id, 'manhwa');
		saved(id, 'doujin');
		expect(kindOf(id)).toMatchObject({ is: 'doujin', source: 'manga' });
		const u = saved(id, 'manga');
		expect(kindOf(id)).toEqual({ is: 'manga', set: null, source: null });
		expect(undo(u).back).toEqual(['kind']);
		expect(kindOf(id)).toMatchObject({ is: 'doujin', source: 'manga' });
		expect(set(id, 'doujin')?.kind).toBe('same');
	});

	it('saves with the page’s other facts, and one UNDO puts them all back', () => {
		const { id } = series('manga', 12);
		const { title } = readFacts(id)!;
		const s = saveSeries(
			id,
			{
				kind: { was: 'manga', to: 'manhwa' },
				title: { was: { value: title, set: null }, to: 'Mine' }
			},
			false,
			++now
		);
		expect(s).toMatchObject({ kind: 'saved', changed: ['title', 'kind'] });
		const { undo: u } = s as { undo: SeriesUndo };
		expect(undo(u).back).toEqual(['title', 'kind']);
		expect(readFacts(id)).toMatchObject({ title, kind: { is: 'manga', set: null } });
	});

	it('changed on another device since: both are named, and nothing is written', () => {
		const { id } = series('manga');
		const first = saved(id, 'manhwa');
		const at = now;
		expect(set(id, 'doujin', 'manga')).toEqual({
			kind: 'conflict',
			conflicts: [{ fact: 'kind', yours: 'doujin', theirs: 'manhwa', at }]
		});
		expect(kindOf(id).is).toBe('manhwa');
		// The same one on both is no change.
		expect(set(id, 'manhwa', 'manga')?.kind).toBe('same');
		// An UNDO of a kind somebody changed since leaves it.
		saved(id, 'doujin');
		expect(undo(first)).toMatchObject({ back: [], not: ['kind'] });
		expect(kindOf(id).is).toBe('doujin');
		// Two saves in one moment are two.
		const two = series('manga');
		const early = saved(two.id, 'manhwa');
		for (const to of ['doujin', 'manhwa'] as const) {
			now -= 1;
			saved(two.id, to);
		}
		expect(undo(early).not).toEqual(['kind']);
	});
});

describe('a doujin’s entries are books', () => {
	it('so a manga or a manhwa of other than one chapter isn’t one', () => {
		for (const from of ['manga', 'manhwa'] as const) {
			for (const n of [0, 2, 12]) {
				const { id } = series(from, n);
				expect(set(id, 'doujin')).toEqual(refused);
				expect(kindRefusal(id, from, 'doujin')).toEqual({ why: n ? 'chapters' : 'none', n });
				expect(kindOf(id)).toEqual({ is: from, set: null, source: null });
				// Between the two it is light, whatever it holds.
				expect(set(id, from === 'manga' ? 'manhwa' : 'manga')?.kind).toBe('saved');
			}
		}
	});

	it('nor one that is followed, whose next chapter would be a book nobody grouped', () => {
		const { id } = series('manga', 1, { followed_at: 5 });
		expect(kindRefusal(id, 'manga', 'doujin')).toEqual({ why: 'followed', n: 1 });
		expect(set(id, 'doujin')).toEqual(refused);
		expect(set(id, 'manhwa')?.kind).toBe('saved');
	});

	it('and a series of books, or a book with an edition or an extra beside it, is no manga', () => {
		const a = series('doujin');
		const b = series('doujin');
		const { seriesId } = groupIntoSeries({ seriesIds: [a.id, b.id], name: 'Both' });
		const edition = series('doujin', 2);
		db.prepare(`UPDATE entries SET shadowed = 1, edition_of = ? WHERE id = ?`).run(
			edition.entries[0],
			edition.entries[1]
		);
		const extra = series('doujin', 2);
		db.prepare(`UPDATE entries SET matter = 'back' WHERE id = ?`).run(extra.entries[1]);
		for (const id of [seriesId, edition.id, extra.id])
			for (const to of ['manga', 'manhwa'] as const) {
				expect(kindRefusal(id, 'doujin', to)).toEqual({ why: 'books', n: 2 });
				expect(set(id, to)).toEqual(refused);
			}
	});

	it('so its UNDO stays where it is once a second chapter came', () => {
		const { id } = series('doujin');
		const u = saved(id, 'manga');
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 2, 'Ch. 2', 0)`
		).run(id);
		expect(undo(u)).toMatchObject({ back: [], not: ['kind'] });
		expect(kindOf(id).is).toBe('manga');
	});

	it('and its one book wears the cover chosen for the series, until the UNDO', () => {
		const choice = { ...AUTOMATIC, picture: `${'a'.repeat(32)}.webp`, at: 7 };
		const a = series('manga');
		writeChoice(a.id, null, choice, db);
		const u = saved(a.id, 'doujin');
		expect(readChoice(a.id, a.entries[0], db)).toEqual(choice);
		undo(u);
		expect(readChoice(a.id, a.entries[0], db)).toEqual(AUTOMATIC);
		expect(readChoice(a.id, null, db)).toEqual(choice);

		// A page is the book's when it is of that one; nothing chosen gives nothing.
		const b = series('manga');
		writeChoice(b.id, null, { ...AUTOMATIC, entry: b.entries[0], page: 3, at: 8 }, db);
		saved(b.id, 'doujin');
		expect(readChoice(b.id, b.entries[0], db)).toMatchObject({ page: 3 });
		const c = series('manga');
		expect(saved(c.id, 'doujin').kind).not.toHaveProperty('book');

		// Saved with another cover, the UNDO goes the whole way back for both.
		const d = series('manga');
		const page = { ...AUTOMATIC, entry: d.entries[0], page: 3, at: 9 };
		writeChoice(d.id, null, page, db);
		const s = saveSeries(
			d.id,
			{
				kind: { was: 'manga', to: 'doujin' },
				cover: [{ of: null, was: coverSign(page), to: { ...page, page: 2 } }]
			},
			false,
			++now
		) as { undo: SeriesUndo };
		const worn = () => [null, d.entries[0]].map((of) => readChoice(d.id, of, db)?.page);
		expect(worn()).toEqual([2, 2]);
		expect(undo(s.undo).back).toEqual(['cover', 'kind']);
		expect(worn()).toEqual([3, null]);
	});
});

describe('every other pair', () => {
	it('is refused by a save, whatever is posted', () => {
		for (const from of KINDS)
			for (const to of KINDS) {
				const comics = ['manga', 'manhwa', 'doujin'];
				if (from === to || (comics.includes(from) && comics.includes(to))) continue;
				const { id } = series(from);
				expect(set(id, to), `${from} to ${to}`).toEqual(refused);
			}
	});

	it('is offered with what it would take, or why it can’t be', () => {
		const say = (id: number) =>
			Object.fromEntries(kindOffers(id, db, work).map((o) => [o.kind, o.refused?.why ?? o.change]));
		expect(say(series('manga', 3).id)).toEqual({
			manga: 'now',
			manhwa: 'light',
			doujin: 'chapters',
			novel: 'medium',
			anime: 'medium',
			movie: 'medium',
			show: 'medium'
		});
		expect(say(series('novel').id)).toMatchObject({ manga: 'medium', novel: 'now' });
		expect(say(series('show', 8, { origin_key: 'aniyomi:1:/s' }).id)).toMatchObject({
			movie: 'episodes',
			show: 'now',
			manga: 'medium'
		});
		const film = kindOffers(series('movie', 1, { origin_key: 'aniyomi:1:/f' }).id, db, work);
		expect(film.find((o) => o.kind === 'show')).toMatchObject({ change: 'files', refused: null });
		expect(film.find((o) => o.kind === 'show')!.plan).not.toBeNull();
		expect(kindOffers(-1, db, work)).toEqual([]);
	});

	it('says how each would read: the series’ own direction over the kind’s', () => {
		const reads = (over: object) =>
			Object.fromEntries(
				kindOffers(series('manga', 1, { ...over }).id, db, work).map((o) => [o.kind, o.reads])
			);
		expect(reads({})).toMatchObject({ manga: 'rtl', manhwa: 'vertical', doujin: 'rtl' });
		expect(reads({ direction: 'ltr' })).toMatchObject({ manga: 'ltr', manhwa: 'ltr' });
		db.prepare(`INSERT INTO settings (key, value) VALUES ('mode_manhwa', 'ltr')`).run();
		expect(reads({})).toMatchObject({ manhwa: 'ltr' });
		db.prepare(`DELETE FROM settings WHERE key = 'mode_manhwa'`).run();
	});
});

describe('a kind set here, through what brings a series back', () => {
	const take = (id: number) => {
		const state = JSON.stringify(remember(db, id));
		const { key } = db.prepare(`SELECT origin_key AS key FROM series WHERE id = ?`).get(id) as {
			key: string;
		};
		db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
		const back = series('manga', 1, { origin_key: key });
		return { key, back: back.id, state };
	};
	const restore = (key: string, state: string) => {
		db.prepare(
			`INSERT INTO remembered_series (origin_key, remembered_at, state) VALUES (?, 1, ?)`
		).run(key, state);
		restoreRemembered(db, key);
	};

	it('a folder taken out and added again', () => {
		const { id } = series('manga');
		saved(id, 'manhwa');
		const was = kindOf(id);
		const { key, back, state } = take(id);
		restore(key, state);
		expect(kindOf(back)).toEqual(was);
		// Remembered before a kind was kept: the kind alone comes back, as it did.
		const old = JSON.parse(state) as { facts: { kind?: unknown } };
		delete old.facts.kind;
		const again = take(back);
		restore(key, JSON.stringify(old));
		expect(kindOf(again.back)).toEqual({ is: 'manhwa', set: null, source: null });
	});

	it('a fold: it is carried, unless the other side’s was set later or it would change its entries', () => {
		const folded = (from: number, into: number) => {
			foldSeries(db, from, into);
			return kindOf(into);
		};
		const a = series('manga');
		saved(a.id, 'manhwa');
		const at = now;
		expect(folded(a.id, series('manga', 3).id)).toEqual({ is: 'manhwa', set: at, source: 'manga' });

		// Onto one that came as that kind it is no choice any more.
		const same = series('manga');
		saved(same.id, 'manhwa');
		expect(folded(same.id, series('manhwa').id)).toEqual({
			is: 'manhwa',
			set: null,
			source: null
		});

		const b = series('manga');
		const later = series('manhwa');
		saved(b.id, 'manhwa');
		saved(later.id, 'manga');
		expect(folded(b.id, later.id)).toMatchObject({ is: 'manga', source: 'manhwa' });

		const c = series('manga');
		saved(c.id, 'doujin');
		expect(folded(c.id, series('manga', 3).id)).toEqual({ is: 'manga', set: null, source: null });
	});

	it('a renamed folder’s series, whose kind goes with its name only where neither was set', () => {
		const dir = 'mihon-dir:A Source (EN)/Some Folder';
		const plan = (key: string): PlannedSeries =>
			({ originKey: key, formerKey: dir, entries: [], sourceUrl: '', direction: null }) as never;
		const meet = (folder: Kind, own: Kind, setOn: 'folder' | 'own' | null, to: Kind) => {
			const f = series(folder, 1, { origin_key: dir, title: 'Renamed By Me' });
			const o = series(own, 1);
			const { key } = db.prepare(`SELECT origin_key AS key FROM series WHERE id = ?`).get(o.id) as {
				key: string;
			};
			if (setOn) saved(setOn === 'folder' ? f.id : o.id, to);
			adoptFormer(db, plan(key), ++now);
			db.prepare(`DELETE FROM series_former_keys`).run();
			return kindOf(o.id);
		};
		expect(meet('manhwa', 'manga', null, 'manga')).toEqual({
			is: 'manhwa',
			set: null,
			source: null
		});
		expect(meet('manga', 'manga', 'folder', 'manhwa')).toMatchObject({
			is: 'manhwa',
			source: 'manga'
		});
		expect(meet('manga', 'manga', 'own', 'manhwa')).toMatchObject({
			is: 'manhwa',
			source: 'manga'
		});
	});
});

describe('what the page and the band post', () => {
	let u: SeriesUndo;
	beforeEach(() => {
		u = saved(series('manga').id, 'manhwa');
	});
	it('is a kind read whole, or nothing', () => {
		expect(postedKind(undefined)).toBeUndefined();
		expect(postedKind({ was: 'manga', to: 'manhwa', more: 1 })).toEqual({
			was: 'manga',
			to: 'manhwa'
		});
		for (const v of [null, 'manga', {}, { was: 'manga' }, { was: 'manga', to: 'x' }])
			expect(postedKind(v), JSON.stringify(v)).toBeNull();
	});

	it('is an UNDO of this series alone, refused whole when any of it isn’t right', () => {
		const post = (over: object) =>
			undoOf({ ...JSON.parse(JSON.stringify(u)), ...over }, u.seriesId);
		expect(post({})?.kind).toEqual(u.kind);
		expect(undoOf(u, u.seriesId + 1)).toBeNull();
		const k = u.kind!;
		for (const kind of [
			null,
			{},
			{ ...k, now: undefined },
			{ ...k, was: { ...k.was, is: 'x' } },
			{ ...k, was: { ...k.was, set: -1 } },
			{ ...k, was: { ...k.was, source: 'x' } },
			{ ...k, book: { entry: 1 } }
		])
			expect(post({ kind }), JSON.stringify(kind)).toBeNull();
		// A fact beside it that isn't whole is not dropped.
		expect(post({ told: { title: { was: 1 } } })).toBeNull();
		expect(post({ at: 'x' })).toBeNull();
		expect(post({ kind: undefined })).toBeNull();
		const book = { entry: 4, was: AUTOMATIC };
		expect(post({ kind: { ...k, book } })?.kind?.book).toEqual(book);
	});
});
