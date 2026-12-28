/**
 * `sourceUse()` (src/lib/server/library-sources.ts) keeps for a minute how many
 * of each source's series the library holds and how many are hidden: BROWSE's
 * source list, the novel sources and `libraryIndex().nameable` read it. Every
 * writer of a series' hidden flag forgets it, so HIDE and UNHIDE show at the
 * next read, not a minute later; so does every season move (a merge, ADD TO A
 * SHOW, a take-out, their UNDOs and UNGROUP), which changes how many series a
 * source holds. No clock: without the forget, the read straight after returns
 * the map kept before the write.
 */
import { beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { sourceUse, forgetSourceUse } = await import('$lib/server/library-sources');
const library = await import('$lib/server/library');
const works = await import('$lib/server/works');
const books = await import('$lib/server/books');

const db = getDb();

beforeEach(() => {
	db.exec(`DELETE FROM season_merges; DELETE FROM works; DELETE FROM series; DELETE FROM roots;
		INSERT INTO roots (id, name, path, hidden) VALUES (1, 'R', '/r', 0)`);
	forgetSourceUse();
});

let serial = 0;
/** A series in the library from source 8800 (`mihon:` or `aniyomi:`), with one entry. */
const add = (title: string, kind: 'manga' | 'anime' = 'manga') => {
	const family = kind === 'anime' ? 'aniyomi' : 'mihon';
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, hidden, public, in_library, origin_key, indexed_at)
				VALUES (1, ?, ?, ?, 0, 0, 1, ?, 1)`
			)
			.run(title, kind, ++serial, `${family}:8800:/s${serial}`).lastInsertRowid
	);
	db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, season, episode_number) VALUES (?, 1, 'One', 1, ?, 1)`
	).run(id, kind === 'anime' ? 1 : null);
	return id;
};
/** The kept count of source 8800, read the way BROWSE reads it. */
const use = () => sourceUse().get('8800');

describe('the minute’s count of a source’s hidden series', () => {
	it('shows HIDE and UNHIDE through setHidden at once', () => {
		const a = add('One');
		add('Two');
		expect(use()).toEqual({ series: 2, hidden: 0 });
		library.setHidden([a], true);
		expect(use()).toEqual({ series: 2, hidden: 1 });
		library.setHidden([a], false);
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('shows a Work hidden whole through setHiddenWhole at once', () => {
		const a = add('Part one');
		const b = add('Part two');
		add('Beside it');
		works.createWork({ name: 'Whole', seriesIds: [a, b] });
		expect(use()).toEqual({ series: 3, hidden: 0 });
		// Hiding one part hides the Work whole: both parts count.
		works.setHiddenWhole([a], true);
		expect(use()).toEqual({ series: 3, hidden: 2 });
		works.setHiddenWhole([b], false);
		expect(use()).toEqual({ series: 3, hidden: 0 });
	});

	it('shows a season taken out of a hidden show hidden at once (applyHidden)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const three = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two, three] });
		library.setHidden([one], true);
		// One show, its seasons' keys counted once at this source.
		expect(use()).toEqual({ series: 1, hidden: 1 });
		// Hidden while merged: the season comes out hidden with the show
		// (books.ts, `applyHidden`). The take-out forgets the count as well, so
		// what this pins is the hidden flag the season comes out with.
		expect(books.takeOutSeason(one, 3)).toBe(three);
		expect(db.prepare(`SELECT hidden FROM series WHERE id = ?`).pluck().get(three)).toBe(1);
		expect(use()).toEqual({ series: 2, hidden: 2 });
	});

	it('shows a show put back hidden by UNGROUP at once (applyHidden)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		books.mergeSeasons({ seriesIds: [one, two] });
		library.setHidden([one], true);
		expect(use()).toEqual({ series: 1, hidden: 1 });
		books.ungroupSeasons(one);
		expect(db.prepare(`SELECT hidden FROM series WHERE id = ?`).pluck().get(two)).toBe(1);
		expect(use()).toEqual({ series: 2, hidden: 2 });
	});
});

// Every show here is visible, so no hide changes and `applyHidden` forgets
// nothing: each count read straight after a door is held by that door's own
// forget. Each case warms the count just before its door, so an earlier
// door's forget cannot hold it either.
describe('the minute’s count of a source’s series after a season move', () => {
	/** Ask the count again now, and check it, so the next read is the kept one. */
	const warm = (want: { series: number; hidden: number }) => {
		forgetSourceUse();
		expect(use()).toEqual(want);
	};

	it('counts three shows merged into one as one at once (mergeSeasons)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const three = add('Show 3', 'anime');
		warm({ series: 3, hidden: 0 });
		books.mergeSeasons({ seriesIds: [one, two, three] });
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});

	it('changes only the source the merge folds (mergeSeasons)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const elsewhere = add('Show 3', 'anime');
		db.prepare(`UPDATE series SET origin_key = 'aniyomi:8801:/other' WHERE id = ?`).run(elsewhere);
		warm({ series: 2, hidden: 0 });
		expect(sourceUse().get('8801')).toEqual({ series: 1, hidden: 0 });
		books.mergeSeasons({ seriesIds: [one, two, elsewhere] });
		expect(use()).toEqual({ series: 1, hidden: 0 });
		// The show's third season keeps its key at 8801: still one series there.
		expect(sourceUse().get('8801')).toEqual({ series: 1, hidden: 0 });
	});

	it('counts a season taken out of a three-season show at once (takeOutSeason)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const three = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two, three] });
		warm({ series: 1, hidden: 0 });
		expect(books.takeOutSeason(one, 3)).toBe(three);
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('counts both seasons of a two-season show taken apart by a take-out at once (takeOutSeason)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		books.mergeSeasons({ seriesIds: [one, two] });
		warm({ series: 1, hidden: 0 });
		expect(books.takeOutSeason(one, 2)).toBe(two);
		expect(books.mergeState(one)).toBeNull();
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('counts every season UNGROUP puts back at once (ungroupSeasons)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const three = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two, three] });
		warm({ series: 1, hidden: 0 });
		books.ungroupSeasons(one);
		expect(use()).toEqual({ series: 3, hidden: 0 });
	});

	it('counts a season ADD TO A SHOW brings at once (appendSeasons)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const newcomer = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two] });
		warm({ series: 2, hidden: 0 });
		books.appendSeasons({ showId: one, seriesIds: [newcomer] });
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});

	it('counts the season ADD TO A SHOW’s UNDO takes out at once (undoAppend)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const newcomer = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two] });
		books.appendSeasons({ showId: one, seriesIds: [newcomer] });
		const [{ at }] = books.appendsOf(one);
		warm({ series: 1, hidden: 0 });
		expect(books.undoAppend(one, at)).toEqual([newcomer]);
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('counts a season a take-out’s UNDO puts back at once (putSeasonBack)', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		const three = add('Show 3', 'anime');
		books.mergeSeasons({ seriesIds: [one, two, three] });
		expect(books.takeOutSeason(one, 3)).toBe(three);
		warm({ series: 2, hidden: 0 });
		books.putSeasonBack(one, three, 3);
		expect(books.showSeasons(one).map((s) => s.seriesId)).toEqual([one, two, three]);
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});
});
