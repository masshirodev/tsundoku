/**
 * `sourceUse()` (src/lib/server/library-sources.ts) keeps for a minute how many
 * of each source's series the library holds and how many are hidden: BROWSE's
 * source list, the novel sources and `libraryIndex().nameable` read it. Every
 * writer of a series' hidden flag forgets it, so HIDE and UNHIDE show at the
 * next read, not a minute later; so does every season move (a merge, ADD TO A
 * SHOW, a take-out, their UNDOs and UNGROUP), every book door (GROUP, a
 * take-out, MOVE TO…, FOLD and UNFOLD) and DELETE, which change how many
 * series a source holds: `removeSeries` forgets for every way out, and a door
 * that moves a book's key without removing a series forgets after its commit.
 * No clock: without the forget, the read straight after returns the map kept
 * before the write.
 */
import { beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { sourceUse, forgetSourceUse } = await import('$lib/server/library-sources');
const library = await import('$lib/server/library');
const works = await import('$lib/server/works');
const books = await import('$lib/server/books');
const { deleteBook, deleteSeries } = await import('$lib/server/delete');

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
/** Ask the count of [source] again now, and check it, so the next read is the kept one. */
const warm = (want: { series: number; hidden: number }, source = '8800') => {
	forgetSourceUse();
	expect(sourceUse().get(source)).toEqual(want);
};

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

// A book door moves keys through `entry_origins`: a group of one-offs has no
// key of its own and counts once at each source its books' keys name, and a
// book taken out gets its key back as its own series'. Every series here is
// visible and in the library, so no hide forgets; each case warms the count
// just before its door and reads it straight after, so only that door's own
// forget (or `removeSeries`', for a door that removes a series) can hold it.
describe('the minute’s count of a source’s series after a book door or a DELETE', () => {
	/** A gallery one-off from [source], as ADD writes it: its key is the series'. */
	const doujin = (source = '8800', language?: string) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, hidden, public, in_library, origin_key, indexed_at)
					VALUES (1, ?, 'doujin', ?, 0, 0, 1, ?, 1)`
				)
				.run(`Gallery ${++serial}`, serial, `mihon:${source}:/g/${serial}`).lastInsertRowid
		);
		const entry = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 1, 'One', 1)`
				)
				.run(id).lastInsertRowid
		);
		if (language) {
			db.prepare(`INSERT OR IGNORE INTO tags (namespace, value) VALUES ('language', ?)`).run(
				language
			);
			db.prepare(
				`INSERT INTO series_tags (series_id, tag_id)
				SELECT ?, id FROM tags WHERE namespace = 'language' AND value = ?`
			).run(id, language);
		}
		return { id, entry };
	};
	/** A novel ADDed from LNReader plugin 8800 with nothing downloaded: one volume, of the chapters `chapterOf` gives it. */
	const novel = () =>
		Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, hidden, public, in_library, origin_key, indexed_at)
					VALUES (1, ?, 'novel', ?, 0, 0, 1, ?, 1)`
				)
				.run(`Volume ${++serial}`, serial, `lnreader:8800:/novel/${serial}`).lastInsertRowid
		);
	const chapterOf = (seriesId: number) =>
		Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, available) VALUES (?, 1, 'One', 1, 0)`
				)
				.run(seriesId).lastInsertRowid
		);
	/** A novel's plugin counts under its own name (`sourceOfKey`). */
	const LN = 'ln:8800';

	it('counts two one-offs grouped into one series as one at once (groupIntoSeries)', () => {
		const [a, b] = [doujin(), doujin()];
		warm({ series: 2, hidden: 0 });
		books.groupIntoSeries({ seriesIds: [a.id, b.id], name: 'Grouped' });
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});

	it('counts two volumes grouped into one novel as one at once (groupIntoSeries)', () => {
		const [a, b] = [novel(), novel()];
		chapterOf(a);
		chapterOf(b);
		warm({ series: 2, hidden: 0 }, LN);
		books.groupIntoSeries({ seriesIds: [a, b], name: 'Whole Novel' });
		expect(sourceUse().get(LN)).toEqual({ series: 1, hidden: 0 });
	});

	it('counts a volume taken out of a novel at once (takeOutVolumes)', () => {
		const [a, b] = [novel(), novel()];
		const first = chapterOf(a);
		chapterOf(b);
		const { seriesId } = books.groupIntoSeries({ seriesIds: [a, b], name: 'Whole Novel' });
		warm({ series: 1, hidden: 0 }, LN);
		console.log(
			'DEBUG0',
			JSON.stringify(
				db
					.prepare(
						`SELECT s.id, s.title, s.origin_key, e.id AS e, e.volume, e.file, e.available FROM series s LEFT JOIN entries e ON e.series_id = s.id`
					)
					.all()
			)
		);
		expect(books.takeOutVolumes(seriesId, [first])).toHaveLength(1);
		console.log(
			'DEBUG',
			JSON.stringify(
				db
					.prepare(
						`SELECT s.id, s.title, s.origin_key, s.kind, e.id AS e, e.volume, eo.origin_key AS eo FROM series s LEFT JOIN entries e ON e.series_id = s.id LEFT JOIN entry_origins eo ON eo.entry_id = e.id`
					)
					.all()
			)
		);
		expect(sourceUse().get(LN)).toEqual({ series: 2, hidden: 0 });
	});

	it('counts a book taken out of a group at once (takeOut)', () => {
		const [a, b] = [doujin(), doujin()];
		const { seriesId } = books.groupIntoSeries({ seriesIds: [a.id, b.id], name: 'Grouped' });
		warm({ series: 1, hidden: 0 });
		expect(books.takeOut(seriesId, [a.entry])).toHaveLength(1);
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('counts a book moved to another source’s one-off at once (moveBook)', () => {
		const [a, b] = [doujin(), doujin()];
		const elsewhere = doujin('8801');
		const { seriesId } = books.groupIntoSeries({ seriesIds: [a.id, b.id], name: 'Grouped' });
		warm({ series: 1, hidden: 0 });
		// The book's key follows its entry: the one-off now holds a book of 8800 too.
		books.moveBook(seriesId, a.entry, elsewhere.id);
		expect(use()).toEqual({ series: 2, hidden: 0 });
		expect(sourceUse().get('8801')).toEqual({ series: 1, hidden: 0 });
	});

	it('counts a book folded into another as its edition at once (foldEditions)', () => {
		const [a, b] = [doujin('8800', 'english'), doujin('8800', 'japanese')];
		warm({ series: 2, hidden: 0 });
		expect(books.foldEditions(a.id, [b.id], () => [])).toEqual([b.entry]);
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});

	it('counts an edition unfolded into a book of its own at once (unfoldEditions)', () => {
		const [a, b] = [doujin('8800', 'english'), doujin('8800', 'japanese')];
		books.foldEditions(a.id, [b.id], () => []);
		warm({ series: 1, hidden: 0 });
		expect(books.unfoldEditions(a.id, () => 0)).toHaveLength(1);
		expect(use()).toEqual({ series: 2, hidden: 0 });
	});

	it('counts a series DELETE at once (deleteSeries)', async () => {
		const a = add('One');
		add('Two');
		warm({ series: 2, hidden: 0 });
		expect(await deleteSeries([a], false)).toMatchObject({ series: 1 });
		expect(use()).toEqual({ series: 1, hidden: 0 });
	});

	it('counts the DELETE of a grouped book whose source had no other at once (deleteBook)', async () => {
		const [a, b] = [doujin(), doujin('8801')];
		const { seriesId } = books.groupIntoSeries({ seriesIds: [a.id, b.id], name: 'Grouped' });
		warm({ series: 1, hidden: 0 });
		expect(await deleteBook(seriesId, a.entry, false)).toMatchObject({ seriesGone: false });
		expect(use()).toBeUndefined();
		expect(sourceUse().get('8801')).toEqual({ series: 1, hidden: 0 });
	});
});
