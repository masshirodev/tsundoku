/**
 * `sourceUse()` (src/lib/server/library-sources.ts) keeps for a minute how many
 * of each source's series the library holds and how many are hidden: BROWSE's
 * source list, the novel sources and `libraryIndex().nameable` read it. Every
 * writer of a series' hidden flag forgets it, so HIDE and UNHIDE show at the
 * next read, not a minute later. No clock: without the forget, the read
 * straight after returns the map kept before the write.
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
		// (books.ts, `applyHidden`), and that write alone forgets the count.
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
