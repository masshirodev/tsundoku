import Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import { climb, getDb } from '$lib/server/db';
import type * as Books from '$lib/server/books';
import { KINDS } from '$lib/library/kinds';
import { HIDDEN_SQL, VISIBLE_SQL } from '$lib/server/visibility';

/**
 * Migrations that move data, run against a database stopped at the one before,
 * filled the way it was then.
 */
describe('migration 29: ratings out of 10', () => {
	const old = () => {
		const conn = new Database(':memory:');
		climb(conn, 28);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, rating) VALUES
				(1, 1, 'Five', 'manga', 1, 5), (2, 1, 'Three', 'manga', 1, 3), (3, 1, 'Unrated', 'manga', 1, 0);
			INSERT INTO entries (series_id, position, label, added_at, rating) VALUES (1, 1, 'Ch. 1', 1, 4);
			INSERT INTO series_links (series_id, via, linked_at, filled_rating) VALUES
				(1, 'mihon', 1, 5), (2, 'exact', 1, NULL);
		`);
		return conn;
	};

	it('doubles every rating exactly, and leaves unrated unrated', () => {
		const conn = old();
		climb(conn);
		expect(conn.prepare(`SELECT id, rating FROM series ORDER BY id`).all()).toEqual([
			{ id: 1, rating: 10 },
			{ id: 2, rating: 6 },
			{ id: 3, rating: 0 }
		]);
		expect(conn.prepare(`SELECT rating FROM entries`).get()).toEqual({ rating: 8 });
		// UNDO gives back what the link filled in, so that doubles too.
		expect(
			conn.prepare(`SELECT series_id, filled_rating FROM series_links ORDER BY series_id`).all()
		).toEqual([
			{ series_id: 1, filled_rating: 10 },
			{ series_id: 2, filled_rating: null }
		]);
	});

	it('refuses a rating past 10', () => {
		const conn = old();
		climb(conn);
		expect(() => conn.prepare(`UPDATE series SET rating = 11 WHERE id = 1`).run()).toThrow(/CHECK/);
		expect(() => conn.prepare(`UPDATE entries SET rating = 11`).run()).toThrow(/CHECK/);
	});
});

describe('migration 34: arrivals', () => {
	it('dates a series an import made by that import, and leaves chapters unknown', () => {
		const conn = new Database(':memory:');
		climb(conn, 33);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere');
			INSERT INTO scan_jobs (id, started_at, finished_at) VALUES (7, 5000, 6000);
			INSERT INTO series (id, root_id, title, kind, added_at, scan_job_id) VALUES
				(1, 1, 'Imported', 'manga', 1, 7), (2, 1, 'Seeded', 'manga', 1, NULL);
			INSERT INTO entries (series_id, position, label, added_at) VALUES (1, 1, 'Ch. 1', 1);
		`);
		climb(conn, 34);
		expect(conn.prepare(`SELECT id, arrived_at FROM series ORDER BY id`).all()).toEqual([
			{ id: 1, arrived_at: 5000 },
			{ id: 2, arrived_at: null }
		]);
		expect(conn.prepare(`SELECT arrived_at FROM entries`).get()).toEqual({ arrived_at: null });

		// Migration 35 takes that guess back: it put the first import's whole library on NEW.
		climb(conn);
		expect(
			conn.prepare(`SELECT COUNT(*) AS n FROM series WHERE arrived_at IS NOT NULL`).get()
		).toEqual({ n: 0 });
	});
});

describe('migration 36: an arrival already read is not new', () => {
	it('dates a series by its newest unread arrival, or not at all', () => {
		const conn = new Database(':memory:');
		climb(conn, 35);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, arrived_at) VALUES
				(1, 1, 'Mixed', 'manga', 1, 900), (2, 1, 'All read', 'manga', 1, 900);
			INSERT INTO entries (series_id, position, label, added_at, arrived_at, read_at) VALUES
				(1, 1, 'Ch. 1', 1, 500, NULL), (1, 2, 'Ch. 2', 1, 900, 950),
				(2, 1, 'Ch. 1', 1, 900, 950);
		`);
		climb(conn);
		expect(conn.prepare(`SELECT id, arrived_at FROM series ORDER BY id`).all()).toEqual([
			{ id: 1, arrived_at: 500 },
			{ id: 2, arrived_at: null }
		]);
	});
});

describe('migration 60: an episode’s marks', () => {
	it('keeps the source endings migration 47 already stored', () => {
		const conn = new Database(':memory:');
		climb(conn, 59);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Anime', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Show', 'anime', 1);
			INSERT INTO entries (series_id, position, label, added_at, ending_at) VALUES
				(1, 1, 'Ep. 1', 1, 1290), (1, 2, 'Ep. 2', 1, NULL);
		`);
		climb(conn);
		expect(
			conn
				.prepare(
					`SELECT entry_id, method, intro_start, ending_start, ending_end, tried_at
					FROM episode_marks ORDER BY entry_id`
				)
				.all()
		).toEqual([
			{
				entry_id: 1,
				method: 'source',
				intro_start: null,
				ending_start: 1290,
				ending_end: 1380,
				tried_at: 0
			}
		]);
	});
});

describe('migration 55: a season the series named, not its episodes', () => {
	it('stamps the episodes of an anime kept as its own season, and leaves the rest alone', () => {
		const conn = new Database(':memory:');
		climb(conn, 54);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Anime', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key) VALUES
				(1, 1, 'Honzuki no Gekokujou 3rd Season', 'anime', 1,
					'aniyomi:7:/ascendance-of-a-bookworm-season-3-d2a9'),
				(2, 1, 'Kaminaki Sekai no Kamisama Katsudou', 'anime', 1, 'aniyomi:7:/kamikatsu-f8e7'),
				(3, 1, 'Named per episode', 'anime', 1, 'aniyomi:7:/a-show-season-2');
			INSERT INTO entries (series_id, position, label, added_at, season) VALUES
				(1, 1, 'Ep. 1', 1, NULL), (1, 2, 'Ep. 2', 1, NULL),
				(2, 1, 'Ep. 1', 1, NULL),
				(3, 1, 'Ep. 1', 1, 1);
		`);
		climb(conn, 55);
		expect(
			conn
				.prepare(
					`SELECT series_id, COUNT(*) AS n, MAX(season) AS season FROM entries
					GROUP BY series_id ORDER BY series_id`
				)
				.all()
		).toEqual([
			{ series_id: 1, n: 2, season: 3 },
			{ series_id: 2, n: 1, season: null },
			{ series_id: 3, n: 1, season: 1 }
		]);
	});
});

describe('migration 61: Works', () => {
	it('adds the three tables and moves no row of the library', () => {
		const conn = new Database(':memory:');
		climb(conn, 60);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Library', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, rating, favourite, added_at) VALUES
				(1, 1, 'The Breaker', 'manhwa', 9, 1, 100),
				(2, 1, 'The Breaker: New Waves', 'manhwa', 0, 0, 200);
			INSERT INTO entries (series_id, position, label, added_at, read_at) VALUES
				(1, 1, 'Ch. 1', 100, 150), (2, 1, 'Ch. 1', 200, NULL);
			INSERT INTO series_links (series_id, anilist_id, via, linked_at, filled_rating)
				VALUES (1, 900001, 'mihon', 100, 9);
			INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (150, 1, 1, 'finish');
		`);
		const snapshot = () => ({
			series: conn.prepare(`SELECT * FROM series ORDER BY id`).all(),
			entries: conn.prepare(`SELECT * FROM entries ORDER BY id`).all(),
			links: conn.prepare(`SELECT * FROM series_links ORDER BY series_id`).all(),
			events: conn.prepare(`SELECT * FROM reading_events ORDER BY id`).all()
		});
		const before = snapshot();

		climb(conn, 61);
		expect(conn.pragma('user_version', { simple: true })).toBe(61);

		const sqlOf = (name: string) =>
			(
				conn
					.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?`)
					.get(name) as { sql: string } | undefined
			)?.sql;
		const columns = (name: string) =>
			(conn.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);

		expect(columns('works')).toEqual(['id', 'name', 'created_at', 'order_mode']);
		expect(columns('work_series')).toEqual(['work_id', 'series_id', 'position']);
		expect(columns('work_dismissals')).toEqual(['series_ids', 'dismissed_at']);
		expect(sqlOf('works')).toContain("order_mode IN ('hand', 'added', 'title')");
		// `series_id UNIQUE` is what makes a series belong to at most one Work,
		// and the cascade from series is deliberate.
		expect(sqlOf('work_series')).toContain('series_id INTEGER NOT NULL UNIQUE');
		expect(sqlOf('work_series')).toContain('REFERENCES series(id) ON DELETE CASCADE');
		expect(
			conn
				.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = 'work_series_work'`)
				.get()
		).toBeTruthy();

		// Nothing the migration did not name moved.
		expect(snapshot()).toEqual(before);
	});

	it('makes a series belong to one Work, refuses an order it doesn’t know, and cascades', () => {
		const conn = new Database(':memory:');
		climb(conn);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Library', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'The Breaker', 'manhwa', 100), (2, 1, 'New Waves', 'manhwa', 200),
				(3, 1, 'Other One', 'manhwa', 300), (4, 1, 'Other Two', 'manhwa', 400);
			INSERT INTO works (id, name, created_at, order_mode) VALUES
				(1, 'The Breaker', 100, 'hand'), (2, 'Other', 100, 'title');
			INSERT INTO work_series (work_id, series_id, position) VALUES (1, 1, 1);
			INSERT INTO work_series (work_id, series_id, position) VALUES (1, 2, 2);
			INSERT INTO work_series (work_id, series_id, position) VALUES (2, 3, 1);
			INSERT INTO work_series (work_id, series_id, position) VALUES (2, 4, 2);
		`);
		// A second Work cannot hold a series the first already has.
		expect(() =>
			conn.prepare(`INSERT INTO work_series (work_id, series_id, position) VALUES (2, 1, 1)`).run()
		).toThrow(/UNIQUE/);
		expect(() =>
			conn.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES ('X', 1, 'date')`).run()
		).toThrow(/CHECK/);
		// A dismissed offer is its own table, so the books' reader never sees one.
		conn
			.prepare(`INSERT INTO work_dismissals (series_ids, dismissed_at) VALUES ('work:1:2', 100)`)
			.run();
		// Deleting a series takes its membership with it, and the migration's trigger
		// ends the Work the delete leaves with one series: the cascade then takes
		// that last membership too. The row is gone because of the trigger, not
		// the FK, and `work_series` holding only the other Work is what proves both ran.
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT series_id FROM work_series ORDER BY series_id`).all()).toEqual([
			{ series_id: 3 },
			{ series_id: 4 }
		]);
		expect(conn.prepare(`SELECT id FROM works ORDER BY id`).all()).toEqual([{ id: 2 }]);
	});
});

describe('migration 66: IMPORT A BACKUP and its log', () => {
	it('adds the two tables to a v65 library and moves no row of it', () => {
		const conn = new Database(':memory:');
		climb(conn, 65);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/lib/Mihon');
			INSERT INTO scan_jobs (id, started_at, finished_at, source_label, series_found)
				VALUES (1, 100, 200, 'MIHON', 1);
			INSERT INTO series (id, root_id, title, kind, added_at, scan_job_id, origin_key)
				VALUES (1, 1, 'Drawing', 'manga', 100, 1, 'mihon:1:/a');
		`);
		const before = {
			series: conn.prepare(`SELECT * FROM series`).all(),
			jobs: conn.prepare(`SELECT * FROM scan_jobs`).all()
		};
		climb(conn, 66);
		expect(conn.pragma('user_version', { simple: true })).toBe(66);
		expect({
			series: conn.prepare(`SELECT * FROM series`).all(),
			jobs: conn.prepare(`SELECT * FROM scan_jobs`).all()
		}).toEqual(before);
		conn
			.prepare(
				`INSERT INTO imports (id, created_at, app, file_name, state, job_id) VALUES (1, 300, 'mihon', 'a.tachibk', 'done', 1)`
			)
			.run();
		conn
			.prepare(`INSERT INTO import_series (import_id, series_id, created) VALUES (1, 1, 1)`)
			.run();
		// A state the log does not know is refused.
		expect(() =>
			conn
				.prepare(`INSERT INTO imports (created_at, file_name, state) VALUES (1, 'x', 'gone')`)
				.run()
		).toThrow(/CHECK/);
		// A series deleted takes its import row with it; the import stays.
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT COUNT(*) n FROM import_series`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT COUNT(*) n FROM imports`).get()).toEqual({ n: 1 });
		// A job forgotten leaves the import, unlinked.
		conn.prepare(`DELETE FROM scan_jobs WHERE id = 1`).run();
		expect(conn.prepare(`SELECT job_id FROM imports`).get()).toEqual({ job_id: null });
	});
});

// Migration 67 has its own file, tests/aniskip-rung67-db.spec.ts, and
// migration 68 its own through the app's UI, tests/legacy-anime-rung68-db.spec.ts.
describe('migration 68: a link from before migration 62 becomes its season’s row', () => {
	it('moves an anime’s one link onto its first season and leaves a manga’s alone', () => {
		const conn = new Database(':memory:');
		climb(conn, 67);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Anime', '/a');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'Show', 'anime', 1), (2, 1, 'Book', 'manga', 1);
			INSERT INTO entries (id, series_id, position, label, added_at, season, episode_number) VALUES
				(1, 1, 1, 'S1E1', 1, 1, 1), (2, 1, 2, 'S2E1', 1, 2, 1);
			INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at, filled_rating, score) VALUES
				(1, 10, 20, 'review', 5, 7, 70), (2, 11, 21, 'mihon', 5, NULL, NULL);
		`);
		const mirror = conn.prepare(`SELECT * FROM series_links ORDER BY series_id`).all();
		climb(conn, 68);
		expect(conn.pragma('user_version', { simple: true })).toBe(68);
		expect(
			conn
				.prepare(
					`SELECT series_id, season, part, anilist_id, mal_id, via, filled_rating, score FROM series_season_links`
				)
				.all()
		).toEqual([
			{
				series_id: 1,
				season: 1,
				part: 1,
				anilist_id: 10,
				mal_id: 20,
				via: 'review',
				filled_rating: 7,
				score: 70
			}
		]);
		expect(conn.prepare(`SELECT * FROM series_links ORDER BY series_id`).all()).toEqual(mirror);
	});
});

describe('migration 69: a novel’s reading direction, its own column', () => {
	it('adds text_direction as NULL for every series and keeps every direction stored', () => {
		const conn = new Database(':memory:');
		climb(conn, 68);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Books', '/b');
			INSERT INTO series (id, root_id, title, kind, added_at, direction) VALUES
				(1, 1, 'Paged novel', 'novel', 1, 'paged'), (2, 1, 'Scrolled novel', 'novel', 1, 'scroll'),
				(3, 1, 'Unset novel', 'novel', 1, NULL), (4, 1, 'Manga', 'manga', 1, 'rtl'),
				(5, 1, 'Comic', 'manga', 1, 'ltr'), (6, 1, 'Manhwa', 'manhwa', 1, 'vertical');
		`);
		const before = conn.prepare(`SELECT id, direction FROM series ORDER BY id`).all();
		climb(conn, 69);
		expect(conn.pragma('user_version', { simple: true })).toBe(69);
		expect(conn.prepare(`SELECT id, direction FROM series ORDER BY id`).all()).toEqual(before);
		expect(
			conn.prepare(`SELECT COUNT(*) AS n FROM series WHERE text_direction IS NOT NULL`).get()
		).toEqual({ n: 0 });
	});

	it('takes L→R, R→L and NULL, and nothing else', () => {
		const conn = new Database(':memory:');
		climb(conn, 69);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Books', '/b');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Novel', 'novel', 1);
		`);
		const set = conn.prepare(`UPDATE series SET text_direction = ? WHERE id = 1`);
		for (const v of ['ltr', 'rtl', null]) expect(() => set.run(v)).not.toThrow();
		for (const v of ['vertical', 'paged', 'scroll', 'RTL', ''])
			expect(() => set.run(v)).toThrow(/CHECK constraint failed/);
	});
});

describe('migration 70: a comic’s link keeps its country and start year', () => {
	it('adds both as NULL to every link and moves nothing stored', () => {
		const conn = new Database(':memory:');
		climb(conn, 69);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Lib', '/l');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'Manhwa', 'manhwa', 1), (2, 1, 'Manga', 'manga', 1), (3, 1, 'Mihon only', 'manga', 1);
			INSERT INTO series_links (series_id, anilist_id, mal_id, via, title, cover_url, linked_at, resolved_at, filled_rating, score, format) VALUES
				(1, 85143, 122663, 'review', 'Tower of God', 'https://x/1.jpg', 10, 11, 8, 8.5, 'MANGA'),
				(2, 30013, NULL, 'pasted', 'One Piece', '', 20, 21, NULL, NULL, 'MANGA'),
				(3, NULL, 2, 'mihon', '', '', 30, NULL, NULL, NULL, NULL);
		`);
		const before = conn.prepare(`SELECT * FROM series_links ORDER BY series_id`).all();
		climb(conn, 70);
		expect(conn.pragma('user_version', { simple: true })).toBe(70);
		const after = conn.prepare(`SELECT * FROM series_links ORDER BY series_id`).all() as Record<
			string,
			unknown
		>[];
		// Every row as it was, with the two new columns NULL.
		expect(after).toEqual(
			(before as Record<string, unknown>[]).map((r) => ({ ...r, country: null, year: null }))
		);
	});
});

describe('migration 71: a job keeps the Works its folds dropped', () => {
	it('gives every job already stored an empty list, and moves nothing else', () => {
		const conn = new Database(':memory:');
		climb(conn, 70);
		conn.exec(`
			INSERT INTO scan_jobs (id, started_at, finished_at, bytes_done, bytes_total, series_found, source_label, step, steps, failed_files, dismissed_at) VALUES
				(1, 10, 20, 5, 5, 2, 'MIHON', 1, 1, 0, NULL),
				(2, 30, NULL, 0, 9, 0, 'MIHON BACKUP', 1, 1, 1, NULL),
				(3, 40, 50, 1, 1, 0, '', 1, 1, 0, 50);
		`);
		const before = conn.prepare(`SELECT * FROM scan_jobs ORDER BY id`).all();
		climb(conn, 71);
		expect(conn.pragma('user_version', { simple: true })).toBe(71);
		const after = conn.prepare(`SELECT * FROM scan_jobs ORDER BY id`).all();
		// Nothing recorded what an old job's folds dropped, so it lists none.
		expect(after).toEqual(
			(before as Record<string, unknown>[]).map((r) => ({ ...r, dropped: '[]' }))
		);
		// A job opened after the migration, which names no list, starts with none too.
		conn.exec(`INSERT INTO scan_jobs (started_at) VALUES (60)`);
		expect(conn.prepare(`SELECT dropped FROM scan_jobs WHERE started_at = 60`).get()).toEqual({
			dropped: '[]'
		});
		expect(() => conn.exec(`UPDATE scan_jobs SET dropped = NULL WHERE id = 1`)).toThrow(
			/NOT NULL constraint failed/
		);
	});
});

describe('migration 72: highlights, a copy and a pointer', () => {
	it('adds the table to a v71 library, moves no row of it, and nothing cascades into it', () => {
		const conn = new Database(':memory:');
		climb(conn, 71);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key) VALUES
				(1, 1, 'Hoshizora', 'novel', 1, 'lnreader:ranobe:/h');
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES (1, 1, 3, 'Ch. 3', 1);
		`);
		const before = [
			conn.prepare(`SELECT * FROM series`).all(),
			conn.prepare(`SELECT * FROM entries`).all()
		];
		climb(conn, 72);
		expect(conn.pragma('user_version', { simple: true })).toBe(72);
		expect([
			conn.prepare(`SELECT * FROM series`).all(),
			conn.prepare(`SELECT * FROM entries`).all()
		]).toEqual(before);
		const columns = (conn.prepare(`PRAGMA table_info(highlights)`).all() as { name: string }[]).map(
			(c) => c.name
		);
		// Main 05's record: kind, the pointer, the place, the snapshot, colour,
		// note, made_at, hidden, the copy's path and the pointer's state.
		for (const name of [
			'kind',
			'series_id',
			'entry_id',
			'origin_key',
			'number',
			'season',
			'block',
			'block_offset',
			'end_block',
			'end_offset',
			'page',
			'clip_in',
			'clip_out',
			'series_title',
			'series_kind',
			'cover',
			'entry_label',
			'colour',
			'note',
			'made_at',
			'hidden',
			'copy_path',
			'state'
		])
			expect(columns).toContain(name);
		// No foreign key at all: a delete can never take a highlight with it.
		expect(conn.prepare(`PRAGMA foreign_key_list(highlights)`).all()).toEqual([]);
		expect(
			(
				conn
					.prepare(
						`SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'highlights'`
					)
					.all() as { name: string }[]
			)
				.map((r) => r.name)
				.sort()
		).toEqual(['highlights_entry', 'highlights_lost', 'highlights_made', 'highlights_series']);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM highlights`).get()).toEqual({ n: 0 });
	});

	it('takes its three kinds and colours for quotes only, and refuses a series kind', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const put = (kind: string, colour: string | null) =>
			conn
				.prepare(
					`INSERT INTO highlights (kind, series_title, series_kind, colour, made_at) VALUES (?, 'T', 'novel', ?, 1)`
				)
				.run(kind, colour);
		expect(() => put('quote', 'yellow')).not.toThrow();
		expect(() => put('page', null)).not.toThrow();
		expect(() => put('clip', null)).not.toThrow();
		expect(() => put('novel', null)).toThrow(/CHECK constraint failed/);
		expect(() => put('page', 'blue')).toThrow(/CHECK constraint failed/);
		expect(() => put('quote', 'green')).toThrow(/CHECK constraint failed/);
		expect(() => conn.exec(`UPDATE highlights SET state = 'gone' WHERE kind = 'quote'`)).toThrow(
			/CHECK constraint failed/
		);
	});
});

describe('migration 73: an anime’s relation graph, cached', () => {
	it('adds the table to a v72 library empty, moves no row of it, and goes with its series', () => {
		const conn = new Database(':memory:');
		climb(conn, 72);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'Bookworm 3', 'anime', 1), (2, 1, 'Bookworm 2', 'anime', 1);
			INSERT INTO series_season_links (series_id, season, anilist_id, via, linked_at) VALUES
				(1, 3, 103, 'review', 1), (2, 2, 102, 'review', 1);
		`);
		const before = [
			conn.prepare(`SELECT * FROM series`).all(),
			conn.prepare(`SELECT * FROM series_season_links`).all()
		];
		climb(conn, 73);
		expect(conn.pragma('user_version', { simple: true })).toBe(73);
		expect([
			conn.prepare(`SELECT * FROM series`).all(),
			conn.prepare(`SELECT * FROM series_season_links`).all()
		]).toEqual(before);
		// Nothing was cached before: every anime waits for the next pass.
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_relations`).get()).toEqual({ n: 0 });
		expect(
			(conn.prepare(`PRAGMA table_info(series_relations)`).all() as { name: string }[]).map(
				(c) => c.name
			)
		).toEqual(['series_id', 'graph', 'fetched_at', 'tried_at']);
		conn
			.prepare(
				`INSERT INTO series_relations (series_id, graph, fetched_at, tried_at) VALUES (1, '{"nodes":{}}', 5, 5)`
			)
			.run();
		// A series deleted takes its cache with it.
		conn.exec(`DELETE FROM series WHERE id = 1`);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_relations`).get()).toEqual({ n: 0 });
	});

	it('refuses a graph without its moment, and a moment without a graph', () => {
		const conn = new Database(':memory:');
		climb(conn);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'B', 'anime', 1);
		`);
		const put = (graph: string | null, at: number | null) =>
			conn
				.prepare(
					`INSERT OR REPLACE INTO series_relations (series_id, graph, fetched_at, tried_at) VALUES (1, ?, ?, 1)`
				)
				.run(graph, at);
		expect(() => put(null, null)).not.toThrow();
		expect(() => put('{"nodes":{}}', 1)).not.toThrow();
		expect(() => put('{"nodes":{}}', null)).toThrow(/CHECK constraint failed/);
		expect(() => put(null, 1)).toThrow(/CHECK constraint failed/);
		expect(() =>
			conn.exec(`INSERT INTO series_relations (series_id, tried_at) VALUES (9, 1)`)
		).toThrow(/FOREIGN KEY constraint failed/);
	});
});

describe('migration 74: an anime keeps no mirror of its first season', () => {
	const link = (conn: Database.Database, id: number, anilist: number) =>
		conn
			.prepare(
				`INSERT INTO series_links (series_id, anilist_id, via, title, linked_at) VALUES (?, ?, 'review', 'T', 1)`
			)
			.run(id, anilist);
	const season = (conn: Database.Database, id: number, n: number, anilist: number) =>
		conn
			.prepare(
				`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at)
				VALUES (?, ?, 1, ?, 'review', 'T', 1)`
			)
			.run(id, n, anilist);

	it('takes only the rows that have a season row beside them', () => {
		const conn = new Database(':memory:');
		climb(conn, 73);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'Mirrored', 'anime', 1),
				(2, 1, 'Later season only', 'anime', 1),
				(3, 1, 'Before the seasons', 'anime', 1),
				(4, 1, 'Decided, never linked by season', 'anime', 1),
				(5, 1, 'A comic', 'manga', 1),
				(6, 1, 'A novel', 'novel', 1);
			INSERT INTO season_link_decisions (series_id, season, part, decision, at)
				VALUES (4, 2, 1, 'none', 1);
		`);
		link(conn, 1, 101);
		season(conn, 1, 1, 101);
		season(conn, 1, 2, 102);
		// Migration 68 left this row as it was even with its one link at season 2.
		link(conn, 2, 201);
		season(conn, 2, 2, 201);
		link(conn, 3, 301);
		link(conn, 4, 401);
		link(conn, 5, 501);
		link(conn, 6, 601);

		climb(conn, 74);

		const kept = () =>
			(
				conn.prepare(`SELECT series_id FROM series_links ORDER BY series_id`).all() as {
					series_id: number;
				}[]
			).map((r) => r.series_id);
		// The seasons' own rows are untouched: they are the links.
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_season_links`).get()).toEqual({ n: 3 });
		expect(kept()).toEqual([3, 4, 5, 6]);
		expect(conn.prepare(`SELECT anilist_id FROM series_links WHERE series_id = 3`).get()).toEqual({
			anilist_id: 301
		});
	});

	it('leaves a comic with a season row alone, whatever a bad row says', () => {
		// Nothing in the app writes a comic's season row; the migration still asks
		// the kind, so a row out of place cannot cost a comic its link.
		const conn = new Database(':memory:');
		climb(conn, 73);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'A comic', 'manhwa', 1);
		`);
		link(conn, 1, 11);
		season(conn, 1, 1, 11);
		climb(conn, 74);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_links`).get()).toEqual({ n: 1 });
	});
});

describe('migration 75: a series’ sources, a season at a time', () => {
	const stopped = () => {
		const conn = new Database(':memory:');
		climb(conn, 74);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key) VALUES
				(1, 1, 'A show', 'anime', 1, 'aniyomi:7:/show'),
				(2, 1, 'Another', 'anime', 1, 'aniyomi:7:/another');
			INSERT INTO anime_series (series_id, folder) VALUES (1, 'Anime/A show');
		`);
		return conn;
	};

	it('gives existing series no rows, and leaves what they hold as it was', () => {
		const conn = stopped();
		climb(conn, 75);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_season_facts`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT origin_key FROM series WHERE id = 1`).get()).toEqual({
			origin_key: 'aniyomi:7:/show'
		});
		expect(conn.prepare(`SELECT folder FROM anime_series WHERE series_id = 1`).get()).toEqual({
			folder: 'Anime/A show'
		});
	});

	it('holds no link: a season with a source and no AniList or MAL link is a row', () => {
		const conn = stopped();
		climb(conn, 75);
		conn
			.prepare(
				`INSERT INTO series_season_facts (series_id, season, origin_key, folder, source_title)
				VALUES (1, 2, 'aniyomi:9:/s2', 'Anime/S2', 'A show II')`
			)
			.run();
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_season_links`).get()).toEqual({ n: 0 });
		const columns = (conn.pragma('table_info(series_season_facts)') as { name: string }[]).map(
			(c) => c.name
		);
		expect(columns).toEqual(['series_id', 'season', 'origin_key', 'folder', 'source_title']);
	});

	it('lets two seasons share a key, and no two seasons share a folder', () => {
		const conn = stopped();
		climb(conn, 75);
		const put = conn.prepare(
			`INSERT INTO series_season_facts (series_id, season, origin_key, folder) VALUES (?, ?, ?, ?)`
		);
		put.run(1, 1, 'aniyomi:9:/both', 'Anime/One');
		put.run(1, 2, 'aniyomi:9:/both', null);
		put.run(2, 1, null, null);
		put.run(2, 2, null, null);
		expect(() => put.run(2, 3, null, 'Anime/One')).toThrow(/UNIQUE/);
	});

	it('goes with its series', () => {
		const conn = stopped();
		climb(conn, 75);
		conn.pragma('foreign_keys = ON');
		conn.prepare(`INSERT INTO series_season_facts (series_id, season) VALUES (1, 1), (2, 1)`).run();
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT series_id FROM series_season_facts`).all()).toEqual([
			{ series_id: 2 }
		]);
	});
});

describe('migration 77: what a merged show was', () => {
	const stopped = () => {
		const conn = new Database(':memory:');
		climb(conn, 76);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'A show', 'anime', 1),
				(2, 1, 'Another', 'anime', 1);
		`);
		return conn;
	};

	it('starts empty, so no library has a merge to restore', () => {
		const conn = stopped();
		climb(conn, 77);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 0 });
		const columns = (conn.pragma('table_info(season_merges)') as { name: string }[]).map(
			(c) => c.name
		);
		expect(columns).toEqual(['series_id', 'made_at', 'facts']);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM season_reservations`).get()).toEqual({ n: 0 });
		// The reservation's own columns: an id held open, and its merge.
		expect(
			(conn.pragma('table_info(season_reservations)') as { name: string }[]).map((c) => c.name)
		).toEqual(['merge', 'kind', 'id']);
		expect(
			(conn.pragma('table_info(series)') as { name: string }[]).some((c) => c.name === 'reserve_at')
		).toBe(true);
		expect(
			(conn.pragma('table_info(works)') as { name: string }[]).some((c) => c.name === 'reserve_at')
		).toBe(true);
	});

	it('keeps one journal a show, which goes with it', () => {
		const conn = stopped();
		climb(conn, 77);
		conn.pragma('foreign_keys = ON');
		conn
			.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (1, 5, '{"a":1}')`)
			.run();
		expect(() =>
			conn
				.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (1, 6, '{}')`)
				.run()
		).toThrow(/UNIQUE|PRIMARY/);
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 0 });
	});

	it('holds an absorbed id open, and lets it go when the merge does', () => {
		const conn = stopped();
		climb(conn, 77);
		conn.pragma('foreign_keys = ON');
		// The merge keeps a placeholder series and Work in the table so SQLite
		// cannot hand their ids to the next row added; the reservation binds
		// them to the journal.
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, added_at, in_library, hidden,
					favourite, rating, reserve_at)
				VALUES (3, 1, '', 'anime', 1, 0, 1, 1, 1, 5)`
			)
			.run();
		conn
			.prepare(
				`INSERT INTO works (id, name, created_at, order_mode, reserve_at)
				VALUES (9, '', 1, 'hand', 5)`
			)
			.run();
		conn.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (1, 5, '{}')`).run();
		conn
			.prepare(
				`INSERT INTO season_reservations (merge, kind, id) VALUES (1, 'series', 3), (1, 'works', 9)`
			)
			.run();
		// Deleting the show cascades the journal, which cascades the reservations,
		// whose own trigger takes the placeholders with them.
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT id FROM series ORDER BY id`).all()).toEqual([{ id: 2 }]);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM works`).get()).toEqual({ n: 0 });
	});
});

describe('migration 78: whether an extension uses a WebView', () => {
	it('adds the flag, unknown for what was installed before', () => {
		const conn = new Database(':memory:');
		climb(conn, 77);
		conn
			.prepare(
				`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
				VALUES ('a.b', 'A', 'anime', 1, '1', '16', 'h', 1, 1)`
			)
			.run();
		climb(conn, 78);
		expect(conn.prepare(`SELECT webview FROM engine_extensions`).get()).toEqual({ webview: null });
	});
});

describe('migration 79: films and shows are kinds', () => {
	it('widens series.kind, and takes both', () => {
		const conn = new Database(':memory:');
		climb(conn, 78);
		conn.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere')`).run();
		const add = (kind: string) =>
			conn
				.prepare(`INSERT INTO series (root_id, title, kind, added_at) VALUES (1, ?, ?, 1)`)
				.run(kind, kind);
		expect(() => add('movie')).toThrow(/CHECK/);
		expect(() => add('show')).toThrow(/CHECK/);
		climb(conn, 79);
		for (const kind of ['movie', 'show']) expect(() => add(kind), kind).not.toThrow();
	});
});

describe('migration 80: TMDB links have their own tables', () => {
	it('adds the link, the search and the candidates, gone with their series', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 79);
		conn.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere')`).run();
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Film', 'movie', 1)`
			)
			.run();
		climb(conn, 80);
		conn
			.prepare(
				`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, linked_at) VALUES (1, 9, 'movie', 'exact', 1)`
			)
			.run();
		conn.prepare(`INSERT INTO tmdb_link_searches (series_id, query) VALUES (1, 'Film')`).run();
		conn
			.prepare(
				`INSERT INTO tmdb_link_candidates (series_id, tmdb_id, rank, data) VALUES (1, 9, 0, '{}')`
			)
			.run();
		// AniList's tables are not where a film's link goes.
		expect(() =>
			conn
				.prepare(
					`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, linked_at) VALUES (1, 9, 'movie', 'mihon', 1)`
				)
				.run()
		).toThrow();
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		for (const t of ['series_tmdb_links', 'tmdb_link_searches', 'tmdb_link_candidates'])
			expect(conn.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
	});
});

describe('migration 81: what surrounds a TMDB entry', () => {
	it('caches per TMDB entry, and a declined offer goes with its series', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 80);
		conn.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere')`).run();
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Show', 'show', 1)`
			)
			.run();
		climb(conn, 81);
		conn
			.prepare(
				`INSERT INTO tmdb_surroundings (media, tmdb_id, data, fetched_at) VALUES ('tv', 5, '{}', 1)`
			)
			.run();
		expect(() =>
			conn
				.prepare(
					`INSERT INTO tmdb_surroundings (media, tmdb_id, data, fetched_at) VALUES ('movie', 5, '{}', 1)`
				)
				.run()
		).toThrow(/CHECK/);
		conn
			.prepare(`INSERT INTO tmdb_offers_declined (series_id, offer, at) VALUES (1, 'season:4', 1)`)
			.run();
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM tmdb_offers_declined`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM tmdb_surroundings`).get()).toEqual({ n: 1 });
	});
});

describe('migration 83: OCR per series and language pack', () => {
	const columns = (conn: Database.Database) =>
		(conn.pragma('table_info(series)') as { name: string }[]).map((c) => c.name);

	it('keeps every value as the Japanese pack’s, and a NULL as no row', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 82);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/nowhere');
			INSERT INTO series (id, root_id, title, kind, added_at, ocr) VALUES
				(1, 1, 'On', 'manga', 1, 1), (2, 1, 'Off', 'manga', 1, 0),
				(3, 1, 'By language', 'manga', 1, NULL), (4, 1, 'Odd', 'doujin', 1, 2);
		`);
		expect(columns(conn)).toContain('ocr');
		climb(conn);
		expect(conn.prepare(`SELECT * FROM series_ocr ORDER BY series_id`).all()).toEqual([
			{ series_id: 1, pack: 'ja', ocr: 1 },
			{ series_id: 2, pack: 'ja', ocr: 0 },
			// The rule read anything but 1 as off, so off it stays.
			{ series_id: 4, pack: 'ja', ocr: 0 }
		]);
		expect(columns(conn)).not.toContain('ocr');
		expect(() =>
			conn.prepare(`INSERT INTO series_ocr (series_id, pack, ocr) VALUES (3, 'ja', 2)`).run()
		).toThrow(/CHECK/);
		conn.prepare(`DELETE FROM series WHERE id = 1`).run();
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_ocr`).get()).toEqual({ n: 2 });
	});

	it('takes the column out of every merge journal, keeping a value set as a row', () => {
		const conn = new Database(':memory:');
		climb(conn, 82);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');`);
		// What snapshotSeries wrote at v82: each season's whole row, ocr included.
		const row = (id: number, ocr: number | null) => ({ id, root_id: 1, title: `S${id}`, ocr });
		const facts = {
			target: 1,
			order: [1, 2, 3],
			entries: [],
			works: [],
			workMembers: [],
			snapshots: {
				'1': { series: row(1, null), children: [] },
				'2': { series: row(2, 1), children: [{ table: 'series_tags', rows: [{ series_id: 2 }] }] },
				'3': { series: row(3, 0) }
			}
		};
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'S1', 'anime', 1)`
			)
			.run();
		conn
			.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (1, 5, ?)`)
			.run(JSON.stringify(facts));
		climb(conn);
		const after = JSON.parse(
			(conn.prepare(`SELECT facts FROM season_merges`).get() as { facts: string }).facts
		);
		expect(after.snapshots['1']).toEqual({
			series: { id: 1, root_id: 1, title: 'S1' },
			children: []
		});
		expect(after.snapshots['2']).toEqual({
			series: { id: 2, root_id: 1, title: 'S2' },
			children: [
				{ table: 'series_tags', rows: [{ series_id: 2 }] },
				{ table: 'series_ocr', rows: [{ series_id: 2, pack: 'ja', ocr: 1 }] }
			]
		});
		expect(after.snapshots['3']).toEqual({
			series: { id: 3, root_id: 1, title: 'S3' },
			children: [{ table: 'series_ocr', rows: [{ series_id: 3, pack: 'ja', ocr: 0 }] }]
		});
		expect(after.target).toBe(1);
	});

	describe('on the app’s own database', () => {
		// The warm-up: books' import graph, loaded cold, and the first getDb(),
		// which climbs every rung (nothing else in this file calls it). Inside
		// the case they took 1.3 to 2.4 s of its 1.35 to 2.5 s at
		// --maxWorkers=2, and the case once took 3.9 s under load, the shape the
		// hidden-rule matrix below failed two pushes in. Paid here, they leave
		// the case about 25 ms, and another case of this migration run by title
		// skips them. The limit holds the worst whole case seen, 3.9 s, times
		// 2.35 (how far a case stretched under load), 9.2 s, under two fifths
		// of it.
		let books: typeof Books;
		beforeAll(async () => {
			process.env.DATABASE_PATH = ':memory:';
			books = await import('$lib/server/books');
			getDb();
		}, 25_000);

		it('lets a show merged before it UNGROUP after it, each season’s setting back', () => {
			// The app's own database, so the merge and the UNGROUP are the real
			// ones; its first use, the climb, is the beforeAll above.
			const db = getDb();
			db.exec(`
				INSERT INTO roots (id, name, path) VALUES (1, 'Aniyomi', '/nowhere');
				INSERT INTO series (id, root_id, title, kind, added_at) VALUES
					(1, 1, 'S1', 'anime', 1), (2, 1, 'S2', 'anime', 1), (3, 1, 'S3', 'anime', 1);
				INSERT INTO series_ocr (series_id, pack, ocr) VALUES (2, 'ja', 1), (3, 'ja', 0);
			`);
			books.mergeSeasons({ seriesIds: [1, 2, 3], now: 5 });
			expect(db.prepare(`SELECT COUNT(*) AS n FROM series_ocr`).get()).toEqual({ n: 0 });

			// The database as v82 left it: the column, each journal's copy of it in the
			// season's row, and no table. The merge above wrote its journal through
			// snapshotSeries, which at v82 found the setting in the row.
			type Snap = {
				series: Record<string, unknown>;
				children: { table: string; rows: { ocr: number }[] }[];
			};
			const { facts } = db.prepare(`SELECT facts FROM season_merges WHERE series_id = 1`).get() as {
				facts: string;
			};
			const journal = JSON.parse(facts) as { snapshots: Record<string, Snap> };
			for (const snap of Object.values(journal.snapshots)) {
				snap.series.ocr = snap.children.find((g) => g.table === 'series_ocr')?.rows[0].ocr ?? null;
				snap.children = snap.children.filter((g) => g.table !== 'series_ocr');
			}
			expect(journal.snapshots['2'].series.ocr).toBe(1);
			expect(journal.snapshots['3'].series.ocr).toBe(0);
			db.exec(`ALTER TABLE series ADD COLUMN ocr INTEGER; DROP TABLE series_ocr;`);
			db.prepare(`UPDATE season_merges SET facts = ? WHERE series_id = 1`).run(
				JSON.stringify(journal)
			);
			db.pragma('user_version = 82');

			climb(db);
			expect(db.pragma('user_version', { simple: true })).toBe(108);
			books.ungroupSeasons(1, 10);
			expect(db.prepare(`SELECT id, title FROM series ORDER BY id`).all()).toEqual([
				{ id: 1, title: 'S1' },
				{ id: 2, title: 'S2' },
				{ id: 3, title: 'S3' }
			]);
			expect(db.prepare(`SELECT * FROM series_ocr ORDER BY series_id`).all()).toEqual([
				{ series_id: 2, pack: 'ja', ocr: 1 },
				{ series_id: 3, pack: 'ja', ocr: 0 }
			]);
		});
	});
});

describe('migration 84: a highlight’s id is never handed out again', () => {
	/** A v83 library with highlights: ids with gaps, one deleted, one with a note, one orphan. */
	function v83() {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 83);
		conn.exec(`
			INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', '/nowhere', 0);
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key) VALUES
				(1, 1, 'Hoshizora', 'novel', 1, 'k:1'), (2, 1, 'Kawabe', 'manga', 1, 'k:2');
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES
				(1, 1, 3, 'Ch. 3', 1), (2, 2, 1, 'Ch. 1', 1);
			INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, block, block_offset,
				end_block, end_offset, quote, colour, series_title, series_kind, made_at, note) VALUES
				(2, 'quote', 1, 1, 'k:1', 3.0, 0, 4, 0, 9, 'words', 'yellow', 'Hoshizora', 'novel', 10, 'a note');
			INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, page, series_title,
				series_kind, made_at, copy_path, copy_bytes, copy_width, copy_height, quality, deleted_at) VALUES
				(5, 'page', 2, 2, 'k:2', 1, 4, 'Kawabe', 'manga', 20, 'pages/5.webp', 1234, 600, 900, 'webp 90', 30);
			INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, page, series_title,
				series_kind, made_at, state, orphaned_at, rejoin) VALUES
				(9, 'page', NULL, NULL, 'k:gone', 7, 0, 'Gone', 'manga', 40, 'orphan_series', 50, 0);
			INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, page, series_title,
				series_kind, made_at) VALUES (12, 'page', 2, 2, 'k:2', 1, 5, 'Kawabe', 'manga', 60);
		`);
		// One deleted for good before the climb: the gap it leaves stays a gap.
		conn.exec(`DELETE FROM highlights WHERE id = 12`);
		return conn;
	}
	/** Every row's every column as SQLite quotes it: a REAL stays a REAL, a NULL a NULL. */
	const bytes = (conn: Database.Database) => {
		const cols = (conn.pragma('table_info(highlights)') as { name: string }[]).map((c) => c.name);
		return conn
			.prepare(
				`SELECT ${cols.map((c) => `quote("${c}")`).join(` || char(31) || `)} AS row FROM highlights ORDER BY id`
			)
			.pluck()
			.all();
	};
	type Schema = { type: string; name: string; tbl_name: string; sql: string };
	const schema = (conn: Database.Database) =>
		conn
			.prepare(
				`SELECT type, name, tbl_name, sql FROM sqlite_schema
				WHERE tbl_name = 'highlights' OR sql LIKE '%highlights%' ORDER BY type, name`
			)
			.all() as Schema[];

	it('keeps every row and column byte for byte, ids and gaps included', () => {
		const conn = v83();
		const before = bytes(conn);
		expect(before).toHaveLength(3);
		climb(conn, 84);
		expect(conn.pragma('user_version', { simple: true })).toBe(84);
		expect(bytes(conn)).toEqual(before);
		expect(conn.pragma('integrity_check', { simple: true })).toBe('ok');
		expect(conn.pragma('foreign_key_check')).toEqual([]);
	});

	it('changes only the table’s text, by AUTOINCREMENT and the quotes a RENAME adds; every index and trigger is there as it was', () => {
		const conn = v83();
		const before = schema(conn);
		climb(conn);
		const after = schema(conn);
		expect(after.map((r) => [r.type, r.name, r.tbl_name])).toEqual(
			before.map((r) => [r.type, r.name, r.tbl_name])
		);
		for (const b of before) {
			const a = after.find((r) => r.type === b.type && r.name === b.name)!;
			if (b.type === 'table' && b.name === 'highlights')
				expect(
					a.sql
						.replace('CREATE TABLE "highlights" (', 'CREATE TABLE highlights (')
						.replace('id INTEGER PRIMARY KEY AUTOINCREMENT,', 'id INTEGER PRIMARY KEY,')
						// The one column a later rung adds (105), where SQLite's ALTER writes it.
						.replace('deleted_at INTEGER, press_id TEXT,', 'deleted_at INTEGER,')
				).toBe(b.sql);
			else expect(a.sql, b.name).toBe(b.sql);
		}
		expect(after.find((r) => r.name === 'highlights')!.sql).toContain(
			'id INTEGER PRIMARY KEY AUTOINCREMENT,'
		);
		expect(
			before
				.filter((r) => r.type === 'index' && r.tbl_name === 'highlights')
				.map((r) => r.name)
				.sort()
		).toEqual(['highlights_entry', 'highlights_lost', 'highlights_made', 'highlights_series']);
		expect(before.filter((r) => r.type === 'trigger').map((r) => r.name)).toContain(
			'highlights_moved'
		);
		// Still no foreign key either way.
		expect(conn.prepare(`PRAGMA foreign_key_list(highlights)`).all()).toEqual([]);
	});

	it('every trigger still fires: an entry gone, a series hidden, a highlight moved', () => {
		const conn = v83();
		climb(conn);
		const row = (id: number) =>
			conn
				.prepare(
					`SELECT series_id, entry_id, origin_key, hidden, state FROM highlights WHERE id = ?`
				)
				.get(id);
		conn.exec(`DELETE FROM entries WHERE id = 1`);
		expect(row(2)).toMatchObject({ entry_id: null, state: 'orphan_entry' });
		conn.exec(`UPDATE series SET hidden = 1 WHERE id = 2`);
		expect(row(5)).toMatchObject({ hidden: 1 });
		conn.exec(`UPDATE series SET hidden = 0 WHERE id = 2`);
		expect(row(5)).toMatchObject({ hidden: 0 });
		// highlights_moved, the table's own trigger: the key and hidden follow.
		conn.exec(`UPDATE series SET hidden = 1 WHERE id = 1`);
		conn.exec(`UPDATE highlights SET series_id = 1 WHERE id = 5`);
		expect(row(5)).toMatchObject({ series_id: 1, origin_key: 'k:1', hidden: 1 });
	});

	it('the top row deleted, the next insert takes a new, higher id', () => {
		const conn = v83();
		climb(conn);
		const put = () =>
			Number(
				conn
					.prepare(
						`INSERT INTO highlights (kind, series_title, series_kind, made_at) VALUES ('page', 'T', 'manga', 1)`
					)
					.run().lastInsertRowid
			);
		// The sequence starts at the highest id stored, 9: the 12 deleted before
		// the climb was recorded nowhere, so 10 is the next.
		const a = put();
		expect(a).toBe(10);
		conn.prepare(`DELETE FROM highlights WHERE id = ?`).run(a);
		const b = put();
		expect(b).toBe(11);
		expect(conn.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'highlights'`).get()).toEqual(
			{
				seq: 11
			}
		);
	});

	it('climbed again over its own result, it changes nothing', () => {
		const conn = v83();
		climb(conn, 84);
		const once = [schema(conn), bytes(conn)];
		conn.pragma('user_version = 83');
		climb(conn, 84);
		expect(conn.pragma('user_version', { simple: true })).toBe(84);
		expect([schema(conn), bytes(conn)]).toEqual(once);
	});

	it('a library with no highlight climbs, and starts at 1', () => {
		const conn = new Database(':memory:');
		climb(conn, 83);
		climb(conn);
		expect(
			conn
				.prepare(
					`INSERT INTO highlights (kind, series_title, series_kind, made_at) VALUES ('page', 'T', 'manga', 1)`
				)
				.run().lastInsertRowid
		).toBe(1);
	});
});

describe('migration 85: an install that never chose BROWSE’s languages keeps en,ja', () => {
	/**
	 * A v84 library, with its BROWSE languages chosen or not. It holds a root and
	 * a series: an install that ever scanned, which the rung tells from a new
	 * database whose first climb stopped partway.
	 */
	function v84(chosen?: string, library: 'scanned' | 'root' | 'empty' = 'scanned') {
		const conn = new Database(':memory:');
		climb(conn, 84);
		if (library !== 'empty')
			conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'Library', '/nowhere')`);
		if (library === 'scanned')
			conn.exec(
				`INSERT INTO series (root_id, title, kind, added_at) VALUES (1, 'A Series', 'manga', 0)`
			);
		if (chosen !== undefined)
			conn.prepare(`INSERT INTO settings (key, value) VALUES ('browse_languages', ?)`).run(chosen);
		return conn;
	}
	const languages = (conn: Database.Database) =>
		conn.prepare(`SELECT key, value FROM settings WHERE key = 'browse_languages'`).all();

	it('writes en,ja on a library that never chose: what it read before, when that was the default', () => {
		const conn = v84();
		expect(languages(conn)).toEqual([]);
		climb(conn, 85);
		expect(conn.pragma('user_version', { simple: true })).toBe(85);
		expect(languages(conn)).toEqual([{ key: 'browse_languages', value: 'en,ja' }]);
	});

	it('keeps a choice the library made', () => {
		const conn = v84('en,pt-br');
		climb(conn, 85);
		expect(conn.pragma('user_version', { simple: true })).toBe(85);
		expect(languages(conn)).toEqual([{ key: 'browse_languages', value: 'en,pt-br' }]);
	});

	it('writes nothing on a fresh database, so its first BROWSE visit decides', () => {
		const conn = new Database(':memory:');
		climb(conn, 85);
		expect(conn.pragma('user_version', { simple: true })).toBe(85);
		expect(languages(conn)).toEqual([]);
		// Nor anything else: a fresh install's settings are all at their defaults.
		const settings = conn.prepare(`SELECT COUNT(*) AS n FROM settings`).get() as { n: number };
		expect(settings.n).toBe(0);
	});

	it('writes en,ja on an install with a root and no series yet: the reader had pointed it at a library', () => {
		const conn = v84(undefined, 'root');
		climb(conn, 85);
		expect(languages(conn)).toEqual([{ key: 'browse_languages', value: 'en,ja' }]);
	});

	it('writes nothing on a new database whose first climb stopped partway, so its first visit still decides', () => {
		const conn = new Database(':memory:');
		climb(conn, 83);
		expect(conn.pragma('user_version', { simple: true })).toBe(83);
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBeGreaterThan(85);
		expect(languages(conn)).toEqual([]);
		// The same from just below the rung, as a climb killed at 84 leaves it.
		const at84 = v84(undefined, 'empty');
		climb(at84, 85);
		expect(languages(at84)).toEqual([]);
	});

	it('climbed again over its own result, it changes nothing', () => {
		for (const conn of [v84(), v84('pt-br,pt,en')]) {
			climb(conn, 85);
			const once = conn.prepare(`SELECT key, value FROM settings ORDER BY key`).all();
			conn.pragma('user_version = 84');
			climb(conn, 85);
			expect(conn.pragma('user_version', { simple: true })).toBe(85);
			expect(conn.prepare(`SELECT key, value FROM settings ORDER BY key`).all()).toEqual(once);
		}
	});
});

describe('migration 86: the web edition’s picked folder, and the series REMOVE took out', () => {
	it('adds both tables, empty, to a v85 library, keeping what was there', () => {
		const conn = new Database(':memory:');
		climb(conn, 85);
		conn.prepare(`INSERT INTO settings (key, value) VALUES ('browse_languages', 'en')`).run();
		climb(conn, 86);
		expect(conn.pragma('user_version', { simple: true })).toBe(86);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM picked_folder`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM remembered_series`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT value FROM settings WHERE key = 'browse_languages'`).get()).toEqual(
			{
				value: 'en'
			}
		);
	});

	it('holds one folder, read one of four ways', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const put = conn.prepare(
			`INSERT INTO picked_folder (id, name, root, way, added_at) VALUES (?, 'Comics', '/folders/Comics', ?, 1)`
		);
		put.run(1, 'kept');
		expect(() => put.run(2, 'kept')).toThrow(/CHECK/);
		expect(() =>
			conn.prepare(`UPDATE picked_folder SET way = 'upload' WHERE id = 1`).run()
		).toThrow(/CHECK/);
		expect(conn.prepare(`SELECT not_read, series FROM picked_folder`).get()).toEqual({
			not_read: '[]',
			series: 0
		});
	});
});

describe('migration 87: servers of the reader’s own (OPDS), and what their books need to be read', () => {
	it('adds both tables, empty, to a v86 library, keeping what was there', () => {
		const conn = new Database(':memory:');
		climb(conn, 86);
		conn
			.prepare(
				`INSERT INTO picked_folder (id, name, root, way, added_at) VALUES (1, 'Comics', '/folders/Comics', 'kept', 1)`
			)
			.run();
		climb(conn, 87);
		expect(conn.pragma('user_version', { simple: true })).toBe(87);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM opds_servers`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM opds_books`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT name FROM picked_folder`).get()).toEqual({ name: 'Comics' });
	});

	it('holds a server signed in one of three ways, and a book that leaves with its entry', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const put = conn.prepare(
			`INSERT INTO opds_servers (name, catalog, version, sign_in, added_at) VALUES ('K', 'http://k/opds/v2/catalog', ?, ?, 1)`
		);
		put.run('2.0', 'basic');
		expect(() => put.run('3.0', 'none')).toThrow(/CHECK/);
		expect(() => put.run('1.2', 'oauth')).toThrow(/CHECK/);
		expect(conn.prepare(`SELECT pages, user_name, secret FROM opds_servers`).get()).toEqual({
			pages: null,
			user_name: '',
			secret: ''
		});
		conn.pragma('foreign_keys = ON');
		conn.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'OPDS', '/l/OPDS')`).run();
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, hue, added_at, indexed_at) VALUES (1, 1, 'S', 'manga', 0, 1, 1)`
			)
			.run();
		conn
			.prepare(
				`INSERT INTO entries (id, series_id, position, label, added_at, file) VALUES (1, 1, 0, '1', 1, '')`
			)
			.run();
		conn.prepare(`INSERT INTO opds_books (entry_id, stream, seen_at) VALUES (1, 'pse', 1)`).run();
		expect(() =>
			conn.prepare(`UPDATE opds_books SET stream = 'zip' WHERE entry_id = 1`).run()
		).toThrow(/CHECK/);
		conn.prepare(`DELETE FROM entries WHERE id = 1`).run();
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM opds_books`).get()).toEqual({ n: 0 });
	});
});

describe('migration 88: the web edition’s cloud services', () => {
	it('adds the table, empty, to a v87 library, keeping its picked folder', () => {
		const conn = new Database(':memory:');
		climb(conn, 87);
		conn
			.prepare(
				`INSERT INTO picked_folder (id, name, root, way, added_at) VALUES (1, 'Comics', '/folders/Comics', 'kept', 1)`
			)
			.run();
		climb(conn, 88);
		expect(conn.pragma('user_version', { simple: true })).toBe(88);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM cloud_source`).get()).toEqual({ n: 0 });
		expect(conn.prepare(`SELECT name FROM picked_folder`).get()).toEqual({ name: 'Comics' });
	});

	it('holds one row per service, read one of two ways', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const put = conn.prepare(`INSERT INTO cloud_source (service, way, added_at) VALUES (?, ?, 1)`);
		put.run('drive', 'cloud');
		put.run('dropbox', 'copy');
		expect(() => put.run('drive', 'copy')).toThrow(/UNIQUE|PRIMARY/);
		expect(() => put.run('box', 'cloud')).toThrow(/CHECK/);
		expect(() => put.run('onedrive', 'upload')).toThrow(/CHECK/);
		expect(
			conn
				.prepare(`SELECT picked, not_read, gone, missing FROM cloud_source WHERE service = 'drive'`)
				.get()
		).toEqual({ picked: '{}', not_read: '[]', gone: '[]', missing: '[]' });
	});
});

describe('migration 89: the subtitle size becomes the library’s look', () => {
	const LOOK = { color: 'white', bg: 60, outline: 'none', pos: 'bottom' };
	/** A v88 library, its settings and its series' kept choices as given. */
	const old = (settings: Record<string, string>, choices: Record<number, object> = {}) => {
		const conn = new Database(':memory:');
		climb(conn, 88);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'Anime', '/nowhere')`);
		const series = conn.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at) VALUES (?, 1, ?, 'anime', 1)`
		);
		const choice = conn.prepare(
			`INSERT INTO series_player (series_id, choice, chosen_at) VALUES (?, ?, 1)`
		);
		for (const [id, c] of Object.entries(choices)) {
			series.run(Number(id), `Show ${id}`);
			choice.run(Number(id), JSON.stringify(c));
		}
		const set = conn.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`);
		for (const [k, v] of Object.entries(settings)) set.run(k, v);
		return conn;
	};
	const setting = (conn: Database.Database, key: string) =>
		(
			conn.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
				{ value: string } | undefined
		)?.value;
	const lastOf = (subsize: string) =>
		JSON.stringify({
			audio: { v: 'JA', seriesId: 1, at: 5 },
			subsize: { v: subsize, seriesId: 1, at: 6 }
		});

	it('takes SETTINGS’ default size first, as S 80, M 100 or L 125', () => {
		for (const [size, step] of [
			['S', 80],
			['L', 125]
		] as const) {
			const conn = old({ anime_subsize_default: size, anime_last: lastOf('M') });
			climb(conn);
			expect(JSON.parse(setting(conn, 'anime_sub_look')!), size).toEqual({ size: step, ...LOOK });
			expect(setting(conn, 'anime_subsize_default')).toBeUndefined();
		}
	});

	it('else the player’s last size, and stores nothing for M, today’s whole look', () => {
		const conn = old({ anime_last: lastOf('L') });
		climb(conn);
		expect(JSON.parse(setting(conn, 'anime_sub_look')!)).toEqual({ size: 125, ...LOOK });
		// The last choice keeps its tracks and loses its size.
		expect(JSON.parse(setting(conn, 'anime_last')!)).toEqual({
			audio: { v: 'JA', seriesId: 1, at: 5 }
		});

		const m = old({ anime_subsize_default: 'M', anime_last: lastOf('L') });
		climb(m);
		expect(setting(m, 'anime_sub_look')).toBeUndefined();
		expect(setting(m, 'anime_subsize_default')).toBeUndefined();
	});

	it('takes the size from nowhere else: an unknown stored word is M', () => {
		const conn = old({ anime_subsize_default: 'XL', anime_last: '{not json' });
		climb(conn);
		expect(setting(conn, 'anime_sub_look')).toBeUndefined();
		// An unreadable last choice is left as it was.
		expect(setting(conn, 'anime_last')).toBe('{not json');
		// A last choice that held only the size goes with it.
		const only = old({ anime_last: JSON.stringify({ subsize: { v: 'S', seriesId: 1, at: 1 } }) });
		climb(only);
		expect(JSON.parse(setting(only, 'anime_sub_look')!)).toEqual({ size: 80, ...LOOK });
		expect(setting(only, 'anime_last')).toBeUndefined();
	});

	it('strips the size from every series, deleting a choice left empty', () => {
		const conn = old(
			{},
			{
				1: { audio: 'JA', subs: 'EN', subsize: 'L' },
				2: { subsize: 'S' },
				3: { subs: null },
				4: { subs: 'EN', subsize: 'M' }
			}
		);
		climb(conn);
		expect(
			conn.prepare(`SELECT series_id, choice FROM series_player ORDER BY series_id`).all()
		).toEqual([
			{ series_id: 1, choice: JSON.stringify({ audio: 'JA', subs: 'EN' }) },
			{ series_id: 3, choice: JSON.stringify({ subs: null }) },
			{ series_id: 4, choice: JSON.stringify({ subs: 'EN' }) }
		]);
		// A per-series size is not the library's: nothing was taken from them.
		expect(setting(conn, 'anime_sub_look')).toBeUndefined();
	});

	it('changes nothing on a v88 library that never chose, and keeps a look already set', () => {
		const conn = old({});
		climb(conn, 89);
		expect(conn.pragma('user_version', { simple: true })).toBe(89);
		expect(conn.prepare(`SELECT key FROM settings ORDER BY key`).all()).toEqual([]);
		expect(conn.prepare(`SELECT COUNT(*) AS n FROM series_player`).get()).toEqual({ n: 0 });

		const set = JSON.stringify({ size: 140, ...LOOK, color: 'cyan' });
		const kept = old({ anime_sub_look: set, anime_subsize_default: 'S' });
		climb(kept);
		expect(setting(kept, 'anime_sub_look')).toBe(set);
	});

	// Migration 94 is the top now: its own block says so.
	it('leaves a fresh database with no settings', () => {
		const conn = new Database(':memory:');
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(conn.prepare(`SELECT key FROM settings ORDER BY key`).all()).toEqual([]);
	});
});

describe('migration 90: chapter tombstones keyed by their series’ source', () => {
	/**
	 * A v89 library, its tombstones as v89's `bury` wrote them: a series delete
	 * puts the series' key, each grouped book's own key and its chapters' URLs
	 * in one call, under the series' title and one time; a bulk delete passes
	 * one time for every series; a book deleted alone writes its URL and its
	 * own key under the book's title, and no series key.
	 */
	const old = (rows: [key: string, title: string, at: number][]) => {
		const conn = new Database(':memory:');
		climb(conn, 89);
		const put = conn.prepare(`INSERT INTO tombstones (key, title, deleted_at) VALUES (?, ?, ?)`);
		for (const r of rows) put.run(...r);
		return conn;
	};
	const all = (conn: Database.Database) =>
		conn.prepare(`SELECT key, scope, title, deleted_at FROM tombstones ORDER BY key, scope`).all();
	const scopes = (conn: Database.Database, key: string) =>
		(
			conn.prepare(`SELECT scope FROM tombstones WHERE key = ? ORDER BY scope`).all(key) as {
				scope: string;
			}[]
		).map((r) => r.scope);

	it('gives a series delete’s chapter URLs its source, and keeps its key at no source', () => {
		const conn = old([
			['mihon:71:/series/walk', 'Invented Walk', 5],
			['/chapters/walk-1', 'Invented Walk', 5],
			['https://site.example/chapters/walk-2', 'Invented Walk', 5]
		]);
		climb(conn);
		expect(all(conn)).toEqual([
			{ key: '/chapters/walk-1', scope: 'mihon:71', title: 'Invented Walk', deleted_at: 5 },
			{
				key: 'https://site.example/chapters/walk-2',
				scope: 'mihon:71',
				title: 'Invented Walk',
				deleted_at: 5
			},
			{ key: 'mihon:71:/series/walk', scope: '', title: 'Invented Walk', deleted_at: 5 }
		]);
		// Every reader that asks by key alone still finds each one.
		for (const k of ['mihon:71:/series/walk', '/chapters/walk-1'])
			expect(conn.prepare(`SELECT 1 AS y FROM tombstones WHERE key = ?`).get(k)).toEqual({ y: 1 });
	});

	it('leaves a book deleted alone whose own key names no source at no source: nothing recorded its series', () => {
		const conn = old([
			['/g/900/', 'A Book Alone', 6],
			['hentoid:nhentai:/g/900/', 'A Book Alone', 6],
			// The same series' key deleted at another moment is not its delete.
			['mihon:71:/series/other', 'A Book Alone', 7]
		]);
		climb(conn);
		expect(scopes(conn, '/g/900/')).toEqual(['']);
		expect(scopes(conn, 'hentoid:nhentai:/g/900/')).toEqual(['']);
	});

	it('gives a book deleted alone whose own key names a source that source, whatever its series’ key was', () => {
		// deleteBook since migration 76: the book's own key and its URL, under the
		// book's title and one time. The rows cannot say its series' key named no
		// source, where today's deleteBook buries the URL at none.
		const conn = old([
			['mihon:71:/b/1/', 'A Grouped Book', 12],
			['/b/1/', 'A Grouped Book', 12]
		]);
		climb(conn);
		expect(scopes(conn, '/b/1/')).toEqual(['mihon:71']);
		expect(scopes(conn, 'mihon:71:/b/1/')).toEqual(['']);
	});

	it('gives a bulk delete of two same-titled series at two mirrors both sources', () => {
		const conn = old([
			['mihon:71:/series/twin', 'Twin', 8],
			['mihon:72:/series/twin', 'Twin', 8],
			['/chapters/twin-1', 'Twin', 8],
			['lnreader:novel.site:/n/twin', 'Twin Novel', 8],
			['/n/twin/1', 'Twin Novel', 8],
			['aniyomi:73:/a/twin', 'Twin Show', 8],
			['/a/twin/ep-1', 'Twin Show', 8]
		]);
		climb(conn);
		expect(scopes(conn, '/chapters/twin-1')).toEqual(['mihon:71', 'mihon:72']);
		expect(scopes(conn, '/n/twin/1')).toEqual(['lnreader:novel.site']);
		expect(scopes(conn, '/a/twin/ep-1')).toEqual(['aniyomi:73']);
		for (const k of ['mihon:71:/series/twin', 'mihon:72:/series/twin'])
			expect(scopes(conn, k)).toEqual(['']);
	});

	it('takes a grouped book’s own key for a series key, so a group with no key of its own gives its URLs its books’ source, and a key that names no source keeps its URLs everywhere', () => {
		const conn = old([
			['mihon:71:/g/1/', 'Grouped', 9],
			['mihon:71:/g/2/', 'Grouped', 9],
			['/g/1/', 'Grouped', 9],
			['/g/2/', 'Grouped', 9],
			// A download folder's series, an EPUB's and a Hentoid gallery's: no source.
			['mihon-dir:Mirror (EN)/Folded', 'Folded', 9],
			['https://mirror.example/chapters/folded-1', 'Folded', 9],
			['epub:Novels/Book.epub', 'Book', 9],
			['epub:Novels/Book.epub!ch1.xhtml', 'Book', 9],
			['hentoid:nhentai:/g/3/', 'Gallery', 9],
			['hentoid:nhentai:/g/3/#1', 'Gallery', 9]
		]);
		climb(conn);
		expect(scopes(conn, 'mihon:71:/g/2/')).toEqual(['']);
		expect(scopes(conn, '/g/1/')).toEqual(['mihon:71']);
		expect(scopes(conn, '/g/2/')).toEqual(['mihon:71']);
		for (const k of [
			'mihon-dir:Mirror (EN)/Folded',
			'https://mirror.example/chapters/folded-1',
			'epub:Novels/Book.epub!ch1.xhtml',
			'hentoid:nhentai:/g/3/#1'
		])
			expect(scopes(conn, k), k).toEqual(['']);
	});

	it('rebuilds a library with no tombstones as one with the new table, empty', () => {
		const conn = old([]);
		climb(conn);
		expect(all(conn)).toEqual([]);
		const cols = conn.prepare(`PRAGMA table_info(tombstones)`).all() as {
			name: string;
			pk: number;
		}[];
		expect(cols.map((c) => [c.name, c.pk])).toEqual([
			['key', 1],
			['scope', 2],
			['title', 0],
			['deleted_at', 0]
		]);
		// A writer that names no scope writes at none, as the specs that seed tombstones do.
		conn.prepare(`INSERT INTO tombstones (key, title, deleted_at) VALUES ('k', 't', 1)`).run();
		expect(scopes(conn, 'k')).toEqual(['']);
	});

	it('changes nothing when it runs again', () => {
		const conn = old([
			['mihon:71:/series/again', 'Again', 10],
			['mihon:72:/series/again', 'Again', 10],
			['/chapters/again-1', 'Again', 10],
			['/g/901/', 'Alone', 11]
		]);
		climb(conn);
		const once = all(conn);
		conn.pragma('user_version = 89');
		climb(conn);
		expect(all(conn)).toEqual(once);
	});
});

describe('migration 91: what a source last answered, for the web edition', () => {
	it('comes empty, and a row goes with its source', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 90);
		conn.exec(`
			INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, adult, handle, installed_at, updated_at)
				VALUES ('p', 'P', 'manga', 1, '1', '1.6', 0, 'h', 1, 1);
			INSERT INTO engine_sources (id, pkg, name, lang) VALUES ('7', 'p', 'P', 'en');
		`);
		climb(conn);
		const rows = () => conn.prepare(`SELECT source_id, what FROM kept_answers`).all();
		expect(rows()).toEqual([]);
		conn.exec(
			`INSERT INTO kept_answers (source_id, what, is_list, settings, answer, kept_at) VALUES ('7', 'popular', 1, 's', '[]', 1)`
		);
		expect(rows()).toEqual([{ source_id: '7', what: 'popular' }]);
		conn.exec(`DELETE FROM engine_extensions WHERE pkg = 'p'`);
		expect(rows()).toEqual([]);
	});

	it('changes nothing when it runs again', () => {
		const conn = new Database(':memory:');
		climb(conn);
		conn.pragma('user_version = 90');
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
	});
});

describe('migration 92: whose each of a series’ facts is', () => {
	/** A library as v`from` left it: `names` are the other names its renames left, in order. */
	const old = (from: number) => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, from);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/m')`);
		const series = (title: string, names: string | string[] = []) =>
			Number(
				conn
					.prepare(
						`INSERT INTO series (root_id, title, kind, added_at, alt_titles, description, status) VALUES (1, ?, 'manga', 0, ?, 'Words.', 'ongoing')`
					)
					.run(title, typeof names === 'string' ? names : JSON.stringify(names)).lastInsertRowid
			);
		const former = (id: number, dir: string) =>
			conn
				.prepare(
					`INSERT INTO series_former_keys (series_id, origin_key, source, left_at) VALUES (?, ?, 'mihon', 1)`
				)
				.run(id, `mihon-dir:A Source (EN)/${dir}`);
		return { conn, series, former };
	};
	const marks = (conn: Database.Database, id: number) =>
		conn
			.prepare(
				`SELECT title, title_set_at AS at, source_title AS source, seen_title AS seen, names_old AS old FROM series WHERE id = ?`
			)
			.get(id);
	const named = (...names: string[]) => JSON.stringify(names.map((name) => ({ name, at: 0 })));

	it.each([91, 90])('reads a rename of a v%i library from its other names', (from) => {
		const { conn, series, former } = old(from);
		const once = series('Mine', ['Came With']);
		const twice = series('Mine Again', ['Came With', 'Mine']);
		const back = series('Came With', ['Came With', 'Mine']);
		const never = series('Came With');
		const odd = series('Came With', 'not json');
		// A show named as it was grouped, one that wasn't, and one renamed since.
		const show = (title: string, names: string[] = []) => {
			const id = series(title, names);
			conn
				.prepare(
					`INSERT INTO series_season_facts (series_id, season, origin_key, source_title) VALUES (?, 1, ?, 'Tide S1')`
				)
				.run(id, `aniyomi:1:/${id}`);
			return id;
		};
		const another = (id: number, title: string) => {
			conn
				.prepare(
					`INSERT INTO series_season_facts (series_id, season, origin_key, source_title) VALUES (?, 2, ?, ?)`
				)
				.run(id, `aniyomi:1:/${id}/2`, title);
			return id;
		};
		const merged = show('Tide');
		// Grouped under its first season's own title, or renamed back to it, its name is still the reader's.
		const alike = another(show('Tide S1'), 'Tide S2');
		const alikeAgain = another(show('Tide S1', ['Tide S1', 'Tide']), 'Tide S2');
		const alikeRenamed = another(show('Tides', ['Tide S1']), 'Tide S2');
		// A MOVE of one season writes a row too, with no title: not a show.
		const seasonMoved = another(show('Tide S1'), '');
		const plain = show('Tide S1');
		const renamed = show('Tides', ['Tide']);
		// A backup's series a folder was folded into, its renamed title carried over, and one that wasn't.
		const survivor = series('My Folder');
		former(survivor, 'Folder_ One');
		const folded = series('Folder: One');
		former(folded, 'Folder_ One');

		const before = conn
			.prepare(`SELECT id, title, alt_titles, description, status FROM series`)
			.all();
		climb(conn);
		expect(marks(conn, once)).toEqual({
			title: 'Mine',
			at: 0,
			source: 'Came With',
			seen: 'Came With',
			old: named('Came With')
		});
		expect(marks(conn, twice)).toMatchObject({
			at: 0,
			source: 'Came With',
			old: named('Came With', 'Mine')
		});
		expect(marks(conn, back)).toMatchObject({ at: null, source: null });
		const unset = { title: 'Came With', at: null, source: null, seen: null, old: '[]' };
		expect(marks(conn, never)).toEqual(unset);
		expect(marks(conn, odd)).toEqual(unset);
		const unknown = { at: 0, source: null, seen: null };
		expect(marks(conn, merged)).toMatchObject(unknown);
		expect(marks(conn, plain)).toMatchObject({ at: null });
		const held = { at: 0, source: 'Tide S1', seen: 'Tide S1' };
		expect(marks(conn, alike)).toMatchObject({ title: 'Tide S1', ...held });
		expect(marks(conn, alikeAgain)).toMatchObject({ title: 'Tide S1', ...held });
		expect(marks(conn, alikeRenamed)).toMatchObject({ title: 'Tides', ...held });
		expect(marks(conn, seasonMoved)).toMatchObject({ at: null });
		expect(marks(conn, renamed)).toMatchObject(unknown);
		expect(marks(conn, survivor)).toMatchObject(unknown);
		expect(marks(conn, folded)).toMatchObject({ at: null });
		// What is shown doesn't move.
		expect(
			conn.prepare(`SELECT id, title, alt_titles, description, status FROM series`).all()
		).toEqual(before);
	});

	it('changes nothing when it runs again, whatever was set since', () => {
		const { conn, series } = old(91);
		series('Mine', ['Came With']);
		const id = series('Came With');
		climb(conn);
		// A title its source changed since, which a first run would read as a rename.
		conn
			.prepare(`UPDATE series SET title = 'Follows', alt_titles = '["Came With"]' WHERE id = ?`)
			.run(id);
		const rows = () => conn.prepare(`SELECT * FROM series`).all();
		const before = rows();
		conn.pragma('user_version = 91');
		climb(conn);
		expect(rows()).toEqual(before);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
	});
});

describe('migration 93: a cover that is a picture of its own', () => {
	it('leaves every cover as it was, a chosen page included, with nothing more chosen', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn, 92);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r');
			INSERT INTO series (id, root_id, title, kind, added_at, cover_key, cover_at) VALUES (1, 1, 'One', 'manga', 0, 'chosen:1:2', 5);
			INSERT INTO entries (id, series_id, position, label, added_at, cover_page) VALUES (1, 1, 1, 'Ch. 1', 0, 4);
			UPDATE series SET cover_entry = 1, cover_page = 2;`);
		climb(conn);
		expect(
			conn
				.prepare(
					`SELECT cover_entry, cover_page, cover_key, cover_at, cover_picture, cover_cut, cover_from, cover_set_at FROM series`
				)
				.get()
		).toEqual({
			cover_entry: 1,
			cover_page: 2,
			cover_key: 'chosen:1:2',
			cover_at: 5,
			cover_picture: '',
			cover_cut: null,
			cover_from: '',
			cover_set_at: null
		});
		expect(
			conn
				.prepare(
					`SELECT cover_page, cover_picture, cover_cut, cover_from, cover_set_at FROM entries`
				)
				.get()
		).toEqual({
			cover_page: 4,
			cover_picture: '',
			cover_cut: null,
			cover_from: '',
			cover_set_at: null
		});
	});
});

describe('migration 95: whose a series\u2019 kind is', () => {
	it('marks none, keeps every kind, and adds its columns once', () => {
		const conn = new Database(':memory:');
		climb(conn, 94);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r')`);
		for (const kind of KINDS)
			conn
				.prepare(`INSERT INTO series (root_id, title, kind, added_at) VALUES (1, ?, ?, 0)`)
				.run(kind, kind);
		climb(conn);
		const rows = () =>
			conn
				.prepare(`SELECT title, kind, kind_set_at AS at, source_kind AS source FROM series`)
				.all();
		const want = KINDS.map((k) => ({ title: k, kind: k, at: null, source: null }));
		expect(rows()).toEqual(want);
		conn.pragma('user_version = 94');
		climb(conn);
		expect(rows()).toEqual(want);
	});
});

describe('migration 96: a series whose catalogue asks before it links', () => {
	it('is none of those there were, and the column is added once', () => {
		const conn = new Database(':memory:');
		climb(conn, 95);
		conn.exec(`INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r');
			INSERT INTO series (root_id, title, kind, added_at, kind_set_at, source_kind) VALUES (1, 'One', 'show', 0, 5, 'anime')`);
		const asks = () => conn.prepare(`SELECT link_asks FROM series`).pluck().all();
		climb(conn);
		expect(asks()).toEqual([0]);
		conn.exec(`UPDATE series SET link_asks = 1`);
		conn.pragma('user_version = 95');
		climb(conn);
		expect(asks()).toEqual([1]);
	});
});

describe('migration 97: one Mihon root', () => {
	/** A v96 library with these roots, and a series under each named one. */
	function v96(roots: [id: number, name: string, path: string][]) {
		const conn = new Database(':memory:');
		climb(conn, 96);
		const root = conn.prepare(`INSERT INTO roots (id, name, path) VALUES (?, ?, ?)`);
		const series = conn.prepare(
			`INSERT INTO series (root_id, title, kind, added_at, origin_key, path) VALUES (?, ?, 'manga', 0, ?, ?)`
		);
		for (const [id, name, path] of roots) {
			root.run(id, name, path);
			series.run(id, `In ${id}`, `mihon-dir:Source (EN)/In ${id}`, `${path}/In ${id}`);
		}
		return conn;
	}
	const rootsOf = (conn: Database.Database) =>
		conn.prepare(`SELECT id, name, path FROM roots ORDER BY id`).all();
	const seriesOf = (conn: Database.Database) =>
		conn.prepare(`SELECT title, root_id AS root, path FROM series ORDER BY title`).all();

	it('moves a second Mihon root’s series onto the first, which takes the library’s own Mihon path, and nothing else moves', () => {
		// The rebuild order: the downloads made root 1 at their folder, a backup root 3 by path.
		const conn = v96([
			[1, 'Mihon', '/lib/devices/tsundoku/Mihon'],
			[2, 'Hentoid', '/lib/H/.Hentoid'],
			[3, 'Mihon', '/lib/Mihon'],
			[4, 'Mihon local', '/lib/Mihon/local']
		]);
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(rootsOf(conn)).toEqual([
			{ id: 1, name: 'Mihon', path: '/lib/Mihon' },
			{ id: 2, name: 'Hentoid', path: '/lib/H/.Hentoid' },
			{ id: 4, name: 'Mihon local', path: '/lib/Mihon/local' }
		]);
		// Every series kept, its own path untouched: only the root it is under moved.
		expect(seriesOf(conn)).toEqual([
			{ title: 'In 1', root: 1, path: '/lib/devices/tsundoku/Mihon/In 1' },
			{ title: 'In 2', root: 2, path: '/lib/H/.Hentoid/In 2' },
			{ title: 'In 3', root: 1, path: '/lib/Mihon/In 3' },
			{ title: 'In 4', root: 4, path: '/lib/Mihon/local/In 4' }
		]);
	});

	it('keeps the first root’s path when it is already the library’s own, and folds a third', () => {
		const conn = v96([
			[1, 'Mihon', '/lib/Mihon'],
			[2, 'Mihon', '/lib/devices/tsundoku/Mihon'],
			[3, 'Mihon', '/other/Mihon']
		]);
		climb(conn);
		expect(rootsOf(conn)).toEqual([{ id: 1, name: 'Mihon', path: '/lib/Mihon' }]);
		expect(seriesOf(conn).map((r) => (r as { root: number }).root)).toEqual([1, 1, 1]);
	});

	it('moves a lone Mihon root made at the downloads’ folder to the library’s own Mihon path, its series where they are', () => {
		const conn = v96([[1, 'Mihon', '/lib/devices/tsundoku/Mihon']]);
		climb(conn);
		expect(rootsOf(conn)).toEqual([{ id: 1, name: 'Mihon', path: '/lib/Mihon' }]);
		expect(seriesOf(conn)).toEqual([
			{ title: 'In 1', root: 1, path: '/lib/devices/tsundoku/Mihon/In 1' }
		]);
		// Windows' separators the same way.
		const win = v96([[1, 'Mihon', 'C:\\lib\\devices\\tsundoku\\Mihon']]);
		climb(win);
		expect(rootsOf(win)).toEqual([{ id: 1, name: 'Mihon', path: 'C:\\lib\\Mihon' }]);
	});

	it('changes nothing in a library with one Mihon root at its own folder, or none', () => {
		for (const roots of [
			[
				[1, 'Mihon', '/lib/Mihon'],
				[2, 'Hentoid', '/lib/H/.Hentoid']
			],
			[[1, 'Library', '/lib/Library']]
		] as [number, string, string][][]) {
			const conn = v96(roots);
			const before = [rootsOf(conn), seriesOf(conn)];
			climb(conn);
			expect([rootsOf(conn), seriesOf(conn)]).toEqual(before);
		}
	});

	it('climbed again over its own result, it changes nothing', () => {
		const conn = v96([
			[1, 'Mihon', '/lib/devices/tsundoku/Mihon'],
			[2, 'Mihon', '/lib/Mihon']
		]);
		climb(conn);
		const once = [rootsOf(conn), seriesOf(conn)];
		conn.pragma('user_version = 96');
		climb(conn);
		expect([rootsOf(conn), seriesOf(conn)]).toEqual(once);
	});
});

describe('migration 98: a season’s cover in its show', () => {
	it('gives every season there is none, and keeps what one has when it runs again', () => {
		const conn = new Database(':memory:');
		climb(conn, 97);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'One', 'anime', 0);
			INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (1, 1, 'aniyomi:7:/one');
		`);
		climb(conn, 98);
		const rows = () =>
			conn.prepare(`SELECT season, origin_key, cover_file FROM series_season_facts`).all();
		expect(rows()).toEqual([{ season: 1, origin_key: 'aniyomi:7:/one', cover_file: null }]);
		conn.exec(`UPDATE series_season_facts SET cover_file = 'a.webp'`);
		conn.pragma('user_version = 97');
		climb(conn, 98);
		expect(rows()).toEqual([{ season: 1, origin_key: 'aniyomi:7:/one', cover_file: 'a.webp' }]);
	});
});

describe('migration 99: what everyone gives an entry', () => {
	it('gives every link none, due at once, and keeps what one has when it runs again', () => {
		const conn = new Database(':memory:');
		climb(conn, 98);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES
				(1, 1, 'Comic', 'manga', 0), (2, 1, 'Show', 'anime', 0), (3, 1, 'Film', 'movie', 0);
			INSERT INTO series_links (series_id, anilist_id, via, linked_at) VALUES (1, 10, 'exact', 5);
			INSERT INTO series_season_links (series_id, season, part, anilist_id, via, linked_at) VALUES (2, 1, 1, 20, 'exact', 5);
			INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, title, linked_at) VALUES (3, 30, 'movie', 'review', 'Film', 5);
		`);
		const rows = () => [
			...['series_links', 'series_season_links'].map((t) =>
				conn.prepare(`SELECT linked_at, public_score, public_mean, public_at FROM ${t}`).get()
			),
			conn
				.prepare(`SELECT linked_at, public_score, public_votes, public_at FROM series_tmdb_links`)
				.get()
		];
		climb(conn, 99);
		expect(rows()).toEqual([
			{ linked_at: 5, public_score: null, public_mean: null, public_at: null },
			{ linked_at: 5, public_score: null, public_mean: null, public_at: null },
			{ linked_at: 5, public_score: null, public_votes: null, public_at: null }
		]);
		conn.exec(`
			UPDATE series_links SET public_score = 84, public_at = 6;
			UPDATE series_season_links SET public_mean = 70;
			UPDATE series_tmdb_links SET public_score = 7.8, public_votes = 12;
		`);
		const kept = rows();
		conn.pragma('user_version = 98');
		climb(conn, 99);
		expect(rows()).toEqual(kept);
	});
});

describe('migration 100: the id a device gives a reading event', () => {
	it('adds it empty, takes one id once and any number of none, and runs again to the same', () => {
		const conn = new Database(':memory:');
		climb(conn, 99);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Comic', 'manga', 0);
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES (1, 1, 1, 'Ch. 1', 0);
			INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms) VALUES
				(10, 1, 1, 'page', 1, 5), (10, 1, 1, 'page', 1, 5);
		`);
		climb(conn, 100);
		// Two rows already alike stay: nothing tells two reads from one sent twice.
		expect(conn.prepare(`SELECT at, client_id FROM reading_events ORDER BY id`).all()).toEqual([
			{ at: 10, client_id: null },
			{ at: 10, client_id: null }
		]);
		const put = conn.prepare(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, client_id) VALUES (?, 1, 1, 'page', ?)`
		);
		put.run(20, 'ab-1');
		expect(() => put.run(21, 'ab-1')).toThrow(/UNIQUE/);
		put.run(22, null);
		put.run(23, null);
		const kept = conn.prepare(`SELECT at, client_id FROM reading_events ORDER BY id`).all();
		expect(kept).toHaveLength(5);
		conn.pragma('user_version = 99');
		climb(conn, 100);
		expect(conn.prepare(`SELECT at, client_id FROM reading_events ORDER BY id`).all()).toEqual(
			kept
		);
		expect(
			conn
				.prepare(`SELECT name FROM pragma_index_list('reading_events') WHERE name = ?`)
				.pluck()
				.all('reading_events_client')
		).toEqual(['reading_events_client']);
	});
});

describe('migration 101: a language no importer gave a book', () => {
	it('goes with its book', () => {
		const conn = new Database(':memory:');
		conn.pragma('foreign_keys = ON');
		climb(conn);
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'Books', '/books');
			INSERT INTO series (id, root_id, title, kind, added_at) VALUES (1, 1, 'Paper Comet', 'doujin', 0);
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES (1, 1, 1, 'Book', 0);
			INSERT INTO language_found (entry_id, language, how, gallery, at) VALUES (1, 'english', 'copy', '1002', 0);
			DELETE FROM series;
		`);
		expect(conn.prepare(`SELECT COUNT(*) FROM language_found`).pluck().get()).toBe(0);
	});
});

describe('migration 102: the series a KEEP ends in', () => {
	it('leaves a decision made before it in the kept copy’s own series, run twice or once', () => {
		const conn = new Database(':memory:');
		climb(conn, 101);
		conn.exec(`INSERT INTO dupe_decisions (pair, decision, keep, at) VALUES ('1,2', 'keep', 1, 0)`);
		climb(conn);
		conn.pragma('user_version = 101');
		climb(conn);
		expect(conn.prepare(`SELECT keep, moves FROM dupe_decisions`).all()).toEqual([
			{ keep: 1, moves: 0 }
		]);
	});
});

describe('migration 103: the decisions settled together', () => {
	it('leaves a decision made before it on its own, run twice or once', () => {
		const conn = new Database(':memory:');
		climb(conn, 102);
		conn.exec(`INSERT INTO dupe_decisions (pair, decision, keep, at) VALUES ('1,2', 'keep', 1, 0)`);
		climb(conn);
		conn.pragma('user_version = 102');
		climb(conn);
		expect(conn.prepare(`SELECT keep, batch FROM dupe_decisions`).all()).toEqual([
			{ keep: 1, batch: null }
		]);
	});
});

describe('migration 104: a word Kumiko refused', () => {
	it('adds both empty to every word, whatever its status, run twice or once', () => {
		const conn = new Database(':memory:');
		climb(conn, 103);
		conn.exec(`
			INSERT INTO mined (lemma, status, decided_at) VALUES ('一', 'pending', 1);
			INSERT INTO mined (lemma, status, decided_at, note_id) VALUES ('東門', 'sent', 2, 'note-1');
			INSERT INTO mined (lemma, status, decided_at) VALUES ('本', 'rejected', 3);
		`);
		const words = () =>
			conn
				.prepare(
					`SELECT lemma, status, decided_at, note_id, failed_at, error FROM mined ORDER BY decided_at`
				)
				.all();
		const rows = [
			{
				lemma: '一',
				status: 'pending',
				decided_at: 1,
				note_id: null,
				failed_at: null,
				error: null
			},
			{
				lemma: '東門',
				status: 'sent',
				decided_at: 2,
				note_id: 'note-1',
				failed_at: null,
				error: null
			},
			{
				lemma: '本',
				status: 'rejected',
				decided_at: 3,
				note_id: null,
				failed_at: null,
				error: null
			}
		];
		climb(conn);
		expect(words()).toEqual(rows);
		conn.pragma('user_version = 103');
		climb(conn);
		expect(words()).toEqual(rows);
		const columns = conn.prepare(`SELECT name FROM pragma_table_info('mined')`).pluck().all();
		expect(columns.filter((c) => c === 'failed_at' || c === 'error')).toEqual([
			'failed_at',
			'error'
		]);
	});
});

describe('migration 105: the press a quote’s row was inserted by', () => {
	it('adds it empty to every highlight already there, of every kind, run twice or once', () => {
		const conn = new Database(':memory:');
		climb(conn, 104);
		conn.exec(`
			INSERT INTO highlights (kind, series_title, series_kind, block, block_offset, end_block,
				end_offset, quote, colour, note, made_at)
			VALUES ('quote', 'T', 'novel', 0, 2, 0, 9, 'the words', 'yellow', 'a note', 1);
			INSERT INTO highlights (kind, series_title, series_kind, page, made_at)
			VALUES ('page', 'T', 'manga', 4, 2);
		`);
		const rows = () =>
			conn.prepare(`SELECT id, kind, quote, note, press_id FROM highlights ORDER BY id`).all();
		const before = [
			{ id: 1, kind: 'quote', quote: 'the words', note: 'a note', press_id: null },
			{ id: 2, kind: 'page', quote: '', note: '', press_id: null }
		];
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(rows()).toEqual(before);
		conn.pragma('user_version = 104');
		climb(conn);
		expect(rows()).toEqual(before);
		const columns = conn.prepare(`SELECT name FROM pragma_table_info('highlights')`).pluck().all();
		expect(columns.filter((c) => c === 'press_id')).toEqual(['press_id']);
		// Nullable and with no index: one press may insert twice (its first row
		// moved, DETACHED or purged), and that second insert must not throw.
		conn.exec(`
			INSERT INTO highlights (kind, series_title, series_kind, block, block_offset, end_block,
				end_offset, quote, colour, made_at, press_id)
			VALUES ('quote', 'T', 'novel', 1, 0, 1, 4, 'a', 'yellow', 3, 'p'),
				('quote', 'T', 'novel', 2, 0, 2, 4, 'b', 'yellow', 4, 'p');
		`);
		expect(conn.prepare(`SELECT COUNT(*) FROM highlights WHERE press_id = 'p'`).pluck().get()).toBe(
			2
		);
	});
});

describe('migration 106: the key a thumbnail was made under, beside it', () => {
	it('stamps every kind that never merges, and takes a video row’s key, its file kept; run twice or once', () => {
		const conn = new Database(':memory:');
		climb(conn, 105);
		conn.exec(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', '/nowhere', 0)`);
		const add = conn.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at, cover_key, cover_at)
			VALUES (?, 1, ?, ?, 1, ?, ?)`
		);
		const shapes: [number, string, string, string, number | null][] = [
			[1, 'Lantern Row', 'manga', 'url:https://pictures.example/1.jpg', 10],
			[2, 'Paper Kite', 'manhwa', 'file:/lib/Paper Kite/cover.jpg', 11],
			[3, 'Slow River', 'manga', 'page:7:Ch. 1.cbz', 12],
			[4, 'Glass Field', 'novel', 'epub:/lib/Glass Field/v1.epub', 13],
			[5, 'Two Bells', 'doujin', 'book:9:p0', 14],
			[6, 'Night Ferry', 'anime', 'url:https://pictures.example/6.jpg', 15],
			[7, 'Low Tide', 'anime', 'link:anilist:4242', 16],
			[8, 'Far Shore', 'movie', 'link:tmdb:77', 17],
			[9, 'Bright Hall', 'show', 'url:https://pictures.example/9.jpg', 18],
			// A picture kept with no key, and a series with no thumbnail at all.
			[10, 'Quiet Yard', 'manga', '', 19],
			[11, 'Empty Lot', 'anime', '', null],
			[12, 'Bare Room', 'manga', '', null]
		];
		for (const s of shapes) add.run(...s);
		const rows = () =>
			conn
				.prepare(
					`SELECT id, cover_key AS key, cover_file_key AS stamp, cover_at AS at FROM series ORDER BY id`
				)
				.all();
		const after = shapes.map(([id, , kind, key, at]) => {
			const video = ['anime', 'movie', 'show'].includes(kind);
			return {
				id,
				key: video ? '' : key,
				stamp: !video && key !== '' ? key : null,
				at
			};
		});
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(rows()).toEqual(after);
		// The two choices in this world: marking every thumbnail unstamped would ask
		// all nine with a key again; stamping what can be proven asks the four video
		// ones' sites again, each at its next pass that may, and only an answer
		// replaces the picture drawn (covers-db, 'a picture nobody stamped…').
		expect(shapes.filter(([, , , key]) => key !== '')).toHaveLength(9);
		expect(after.filter((r, i) => r.key !== shapes[i][3])).toHaveLength(4);
		// A video row's pass makes it again, key and stamp together; a second run leaves it.
		const made = 'url:https://pictures.example/6.jpg';
		conn
			.prepare(`UPDATE series SET cover_key = ?, cover_file_key = ? WHERE id = 6`)
			.run(made, made);
		const again = after.map((r) => (r.id === 6 ? { ...r, key: made, stamp: made } : r));
		conn.pragma('user_version = 105');
		climb(conn);
		expect(rows()).toEqual(again);
		const columns = conn.prepare(`SELECT name FROM pragma_table_info('series')`).pluck().all();
		expect(columns.filter((c) => c === 'cover_file_key')).toEqual(['cover_file_key']);
	});
});

describe('the hidden rule in the highlight and Work-cover triggers, built from visibility.ts', () => {
	/** The eight triggers' text as rungs 72 and 94 wrote it: history, copied as it shipped. */
	const OLD_TRIGGERS: Record<string, string> = {
		highlights_entry_moved: `CREATE TRIGGER highlights_entry_moved AFTER UPDATE OF series_id ON entries
			WHEN NEW.series_id IS NOT OLD.series_id
		BEGIN
			UPDATE highlights SET series_id = NEW.series_id,
				origin_key = (SELECT origin_key FROM series WHERE id = NEW.series_id),
				hidden = COALESCE((SELECT CASE WHEN s.hidden = 1 OR (r.hidden = 1 AND s.public = 0) THEN 1 ELSE 0 END
					FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = NEW.series_id), hidden)
			WHERE entry_id = NEW.id;
		END;`,
		highlights_moved: `CREATE TRIGGER highlights_moved AFTER UPDATE OF series_id ON highlights
			WHEN NEW.series_id IS NOT NULL AND NEW.series_id IS NOT OLD.series_id
		BEGIN
			UPDATE highlights SET
				origin_key = (SELECT origin_key FROM series WHERE id = NEW.series_id),
				hidden = COALESCE((SELECT CASE WHEN s.hidden = 1 OR (r.hidden = 1 AND s.public = 0) THEN 1 ELSE 0 END
					FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = NEW.series_id), hidden)
			WHERE id = NEW.id;
		END;`,
		highlights_series_rekeyed: `CREATE TRIGGER highlights_series_rekeyed AFTER UPDATE OF origin_key ON series
			WHEN NEW.origin_key IS NOT NULL AND NEW.origin_key IS NOT OLD.origin_key
		BEGIN
			UPDATE highlights SET origin_key = NEW.origin_key WHERE series_id = NEW.id;
			UPDATE highlights SET series_id = NEW.id, state = 'orphan_entry', rejoin = 1,
				hidden = (SELECT CASE WHEN NEW.hidden = 1 OR (r.hidden = 1 AND NEW.public = 0) THEN 1 ELSE 0 END
					FROM roots r WHERE r.id = NEW.root_id)
			WHERE series_id IS NULL AND origin_key = NEW.origin_key AND NEW.in_library = 1;
			UPDATE highlights SET entry_id = (SELECT e.id FROM entries e WHERE e.series_id = NEW.id
					AND COALESCE(e.episode_number, e.position) = highlights.number AND e.season IS highlights.season
					ORDER BY e.id LIMIT 1),
				state = 'ok', rejoin = 0, orphaned_at = NULL
			WHERE rejoin = 1 AND entry_id IS NULL AND series_id = NEW.id AND EXISTS (SELECT 1 FROM entries e
				WHERE e.series_id = NEW.id AND COALESCE(e.episode_number, e.position) = highlights.number
					AND e.season IS highlights.season);
		END;`,
		highlights_series_back: `CREATE TRIGGER highlights_series_back AFTER INSERT ON series
			WHEN NEW.origin_key IS NOT NULL AND NEW.in_library = 1
		BEGIN
			UPDATE highlights SET series_id = NEW.id, state = 'orphan_entry', rejoin = 1,
				hidden = (SELECT CASE WHEN NEW.hidden = 1 OR (r.hidden = 1 AND NEW.public = 0) THEN 1 ELSE 0 END
					FROM roots r WHERE r.id = NEW.root_id)
			WHERE series_id IS NULL AND origin_key = NEW.origin_key;
			UPDATE highlights SET entry_id = (SELECT e.id FROM entries e WHERE e.series_id = NEW.id
					AND COALESCE(e.episode_number, e.position) = highlights.number AND e.season IS highlights.season
					ORDER BY e.id LIMIT 1),
				state = 'ok', rejoin = 0, orphaned_at = NULL
			WHERE rejoin = 1 AND entry_id IS NULL AND series_id = NEW.id AND EXISTS (SELECT 1 FROM entries e
				WHERE e.series_id = NEW.id AND COALESCE(e.episode_number, e.position) = highlights.number
					AND e.season IS highlights.season);
		END;`,
		highlights_series_added: `CREATE TRIGGER highlights_series_added AFTER UPDATE OF in_library ON series
			WHEN NEW.in_library = 1 AND OLD.in_library = 0 AND NEW.origin_key IS NOT NULL
		BEGIN
			UPDATE highlights SET series_id = NEW.id, state = 'orphan_entry', rejoin = 1,
				hidden = (SELECT CASE WHEN NEW.hidden = 1 OR (r.hidden = 1 AND NEW.public = 0) THEN 1 ELSE 0 END
					FROM roots r WHERE r.id = NEW.root_id)
			WHERE series_id IS NULL AND origin_key = NEW.origin_key;
			UPDATE highlights SET entry_id = (SELECT e.id FROM entries e WHERE e.series_id = NEW.id
					AND COALESCE(e.episode_number, e.position) = highlights.number AND e.season IS highlights.season
					ORDER BY e.id LIMIT 1),
				state = 'ok', rejoin = 0, orphaned_at = NULL
			WHERE rejoin = 1 AND entry_id IS NULL AND series_id = NEW.id AND EXISTS (SELECT 1 FROM entries e
				WHERE e.series_id = NEW.id AND COALESCE(e.episode_number, e.position) = highlights.number
					AND e.season IS highlights.season);
		END;`,
		highlights_series_hidden: `CREATE TRIGGER highlights_series_hidden AFTER UPDATE OF hidden, public, root_id ON series
		BEGIN
			UPDATE highlights SET hidden = (SELECT CASE WHEN NEW.hidden = 1 OR (r.hidden = 1 AND NEW.public = 0)
				THEN 1 ELSE 0 END FROM roots r WHERE r.id = NEW.root_id)
			WHERE series_id = NEW.id;
		END;`,
		highlights_root_hidden: `CREATE TRIGGER highlights_root_hidden AFTER UPDATE OF hidden ON roots
		BEGIN
			UPDATE highlights SET hidden = (SELECT CASE WHEN s.hidden = 1 OR (NEW.hidden = 1 AND s.public = 0)
				THEN 1 ELSE 0 END FROM series s WHERE s.id = highlights.series_id)
			WHERE series_id IN (SELECT id FROM series WHERE root_id = NEW.id);
		END;`,
		series_deleted_frees_cover: `CREATE TRIGGER series_deleted_frees_cover BEFORE DELETE ON series
		BEGIN
			UPDATE works SET cover_part = CASE
			WHEN OLD.hidden = 1 OR (OLD.public = 0 AND EXISTS (SELECT 1 FROM roots WHERE id = OLD.root_id AND hidden = 1))
			THEN -1 ELSE NULL END WHERE cover_part = OLD.id;
			UPDATE works_ended SET cover_part = CASE
			WHEN OLD.hidden = 1 OR (OLD.public = 0 AND EXISTS (SELECT 1 FROM roots WHERE id = OLD.root_id AND hidden = 1))
			THEN -1 ELSE NULL END WHERE cover_part = OLD.id;
		END;`
	};

	/**
	 * A climbed database whose eight triggers are the new text, or the old one
	 * put back in their place, with a hidden-able root (1), a spare root (2),
	 * and the rows each trigger acts on. The one way a world is made: `saved`
	 * keeps it as bytes, and the new case holds a copy equal to it.
	 */
	function world(old: boolean) {
		const conn = new Database(':memory:');
		climb(conn);
		conn.pragma('foreign_keys = ON');
		if (old)
			for (const [name, sql] of Object.entries(OLD_TRIGGERS)) {
				conn.exec(`DROP TRIGGER ${name}`);
				conn.exec(sql);
			}
		conn.exec(`
			INSERT INTO roots (id, name, path) VALUES (1, 'R', '/r'), (2, 'Gone', '/g');
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key) VALUES
				(10, 1, 'S', 'manga', 1, 'k:10'), (20, 1, 'Other', 'manga', 1, 'k:20'),
				(50, 1, 'Rekeyed', 'manga', 1, 'k:50'), (60, 2, 'In a root that goes', 'manga', 1, 'k:60');
			INSERT INTO series (id, root_id, title, kind, added_at, origin_key, in_library) VALUES
				(40, 1, 'Browsing', 'manga', 1, 'k:40', 0);
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES
				(100, 10, 1, 'Ch. 1', 1), (200, 20, 1, 'Ch. 1', 1);
		`);
		const hl = conn.prepare(
			`INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, series_title, series_kind, made_at)
			VALUES (?, 'page', ?, ?, ?, 1, 'S', 'manga', 1)`
		);
		hl.run(1, 20, 200, 'k:20'); // moves with its entry
		hl.run(2, 20, null, 'k:20'); // moved by itself
		hl.run(3, 10, 100, 'k:10'); // follows its series' and root's flags
		hl.run(4, null, null, 'k:30'); // finds a series made later
		hl.run(5, null, null, 'k:40'); // finds a browsing record ADDed
		hl.run(6, null, null, 'k:51'); // finds a series re-keyed to its key
		return conn;
	}

	/**
	 * `world(old)` as bytes. A climb runs every rung, so a case that climbs per
	 * cell spends its 5 s climbing; this climbs once, and each cell opens its
	 * own copy (better-sqlite3 copies the buffer on open, so no cell writes
	 * into another's).
	 */
	function saved(old: boolean): Buffer {
		const conn = world(old);
		const bytes = conn.serialize();
		conn.close();
		return bytes;
	}

	/** `OLD_TRIGGERS` as `sqlite_master` stores them: SQLite keeps no trailing `;`. */
	const STORED = Object.fromEntries(
		Object.entries(OLD_TRIGGERS).map(([name, sql]) => [name, sql.replace(/;$/, '')])
	);

	/** The eight triggers' text as `saved` bytes hold them, by name. */
	function texts(bytes: Buffer): Record<string, string> {
		const conn = new Database(bytes);
		const sql = conn.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).pluck();
		const out = Object.fromEntries(
			Object.keys(OLD_TRIGGERS).map((name) => [name, sql.get(name) as string])
		);
		conn.close();
		return out;
	}

	/** A world to run a cell on: a copy of `saved` bytes, or `{ old }` for a fresh climb. */
	function open(from: Buffer | { old: boolean }) {
		if (!Buffer.isBuffer(from)) return world(from.old);
		const conn = new Database(from);
		// A copy keeps what the file stores, not what was set on the connection:
		// the cascade below needs foreign keys, so they are asked for again.
		conn.pragma('foreign_keys = ON');
		return conn;
	}

	/** Every trigger fired once with the series' and root's flags at `f`; what each wrote. */
	function run(
		from: Buffer | { old: boolean },
		f: { sh: number; pub: number; rh: number; cover: boolean }
	) {
		const conn = open(from);
		const seen: unknown[] = [];
		const read = () =>
			seen.push(
				conn.prepare(`SELECT id, hidden FROM highlights ORDER BY id`).all(),
				conn.prepare(`SELECT id, cover_part FROM works ORDER BY id`).all(),
				conn.prepare(`SELECT name, cover_part FROM works_ended ORDER BY name`).all()
			);
		const flags = (id: number) =>
			conn.prepare(`UPDATE series SET hidden = ?, public = ? WHERE id = ?`).run(f.sh, f.pub, id);
		// The root first, then the series: highlights_root_hidden, then highlights_series_hidden.
		conn.prepare(`UPDATE roots SET hidden = ? WHERE id IN (1, 2)`).run(f.rh);
		read();
		for (const id of [10, 20, 40, 50, 60]) flags(id);
		read();
		// The root turned the other way and back: highlights_root_hidden over set flags.
		conn.prepare(`UPDATE roots SET hidden = ? WHERE id = 1`).run(1 - f.rh);
		read();
		conn.prepare(`UPDATE roots SET hidden = ? WHERE id = 1`).run(f.rh);
		read();
		conn.exec(`UPDATE entries SET series_id = 10 WHERE id = 200`); // highlights_entry_moved
		conn.exec(`UPDATE highlights SET series_id = 10 WHERE id = 2`); // highlights_moved
		read();
		conn
			.prepare(
				`INSERT INTO series (id, root_id, title, kind, added_at, origin_key, hidden, public)
				VALUES (30, 1, 'Back', 'manga', 1, 'k:30', ?, ?)`
			)
			.run(f.sh, f.pub); // highlights_series_back
		conn.exec(`UPDATE series SET in_library = 1 WHERE id = 40`); // highlights_series_added
		conn.exec(`UPDATE series SET origin_key = 'k:51' WHERE id = 50`); // highlights_series_rekeyed
		read();
		// A Work's cover taken from a part, then the part deleted: series_deleted_frees_cover.
		// Each Work has two members, so it outlives the first delete that reaches
		// it and ends at the second: 'Gone root' is still in works when its
		// part goes by cascade. The hand rows end now, by SQLite's own clock,
		// which work_ended_kept's week sweep reads, so they are there for both
		// deletes. Each delete then marks a row in works and one in works_ended.
		conn.exec(
			`INSERT INTO works (id, name, created_at, order_mode, cover_part) VALUES
				(1, 'W', 1, 'hand', ${f.cover ? 10 : 'NULL'}), (2, 'Gone root', 2, 'hand', ${f.cover ? 60 : 'NULL'});
			INSERT INTO work_series (work_id, series_id, position) VALUES (1, 10, 1), (1, 20, 2), (2, 60, 1), (2, 50, 2);
			INSERT INTO works_ended (created_at, name, ended_at, cover_part) VALUES
				(1, 'Ended', CAST(strftime('%s', 'now') AS INTEGER) * 1000, ${f.cover ? 10 : 'NULL'}),
				(2, 'Ended gone root', CAST(strftime('%s', 'now') AS INTEGER) * 1000, ${f.cover ? 60 : 'NULL'});`
		);
		conn.exec(`DELETE FROM series WHERE id = 10`);
		read();
		// A root deleted takes its series by cascade: the trigger runs with no root row to read.
		conn.exec(`DELETE FROM roots WHERE id = 2`);
		read();
		conn.close();
		return seen;
	}

	it('reads every column it builds on as NOT NULL', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const notNull = (table: string, column: string) =>
			(conn.pragma(`table_info(${table})`) as { name: string; notnull: number }[]).find(
				(c) => c.name === column
			)?.notnull;
		expect([
			notNull('series', 'hidden'),
			notNull('series', 'public'),
			notNull('roots', 'hidden')
		]).toEqual([1, 1, 1]);
		// VISIBLE_SQL is its own text: for every value of the three NOT NULL flags it is HIDDEN_SQL's complement.
		for (const sh of [0, 1])
			for (const pub of [0, 1])
				for (const rh of [0, 1]) {
					const row = conn
						.prepare(
							`SELECT ${HIDDEN_SQL} AS h, ${VISIBLE_SQL} AS v FROM (SELECT ? AS hidden, ? AS public) s, (SELECT ? AS hidden) r`
						)
						.get(sh, pub, rh) as { h: number; v: number };
					expect(row.h + row.v, `${sh}${pub}${rh}`).toBe(1);
				}
		conn.close();
	});

	it('writes the same hidden flags and cover marks as the shipped text, for every series, root and cover', () => {
		// Two climbs, one per rule; each of the 32 runs below opens a copy.
		const shipped = saved(true);
		const built = saved(false);
		// Each buffer holds the rule it stands for: the same rule twice would be
		// equal in every cell.
		expect(texts(shipped), 'shipped').toEqual(STORED);
		const stored = new Set(Object.values(STORED));
		for (const [name, sql] of Object.entries(texts(built)))
			expect(stored.has(sql), `built ${name}`).toBe(false);
		let sawHidden = false;
		let sawFreed = false;
		for (const sh of [0, 1])
			for (const pub of [0, 1])
				for (const rh of [0, 1])
					for (const cover of [false, true]) {
						const f = { sh, pub, rh, cover };
						const was = run(shipped, f);
						expect(run(built, f), JSON.stringify(f)).toEqual(was);
						const text = JSON.stringify(was);
						if (text.includes('"hidden":1')) sawHidden = true;
						if (text.includes('"cover_part":-1')) sawFreed = true;
					}
		// The matrix reached both answers of each rule, so equal is not equal-and-empty.
		expect([sawHidden, sawFreed]).toEqual([true, true]);
	});

	it('runs each cell on a copy that is the world a climb makes: the old copy holds the old text, and a cascade still frees a cover', () => {
		// The matrix compares a copy with a copy, so what both lost the same way
		// stays green there: this holds each copy against what it stands for.
		expect(texts(saved(true))).toEqual(STORED);
		// Deleting series 10 marks W in works and 'Ended' in works_ended (-1:
		// its root is hidden and it is not public). W falls to one member and
		// ends, copied with its mark; 'Gone root' keeps two and stays, still at
		// series 60's cover. Deleting root 2 then takes series 60 by cascade,
		// with the root row gone: its trigger marks 'Gone root' in works and
		// 'Ended gone root' in works_ended (NULL: no root row is left to call it
		// hidden), and 'Gone root', down to one member, ends with its mark. So
		// each branch is seen on each path. A copy with foreign keys off would
		// let the root go alone and keep both covers at 60, and the last line
		// goes red (better-sqlite3 turns them on for every connection, and
		// `open` asks again).
		const f = { sh: 0, pub: 0, rh: 1, cover: true };
		const climbed = run({ old: false }, f);
		// After the direct delete: works, then works_ended.
		expect(climbed.slice(-5, -3)).toEqual([
			[{ id: 2, cover_part: 60 }],
			[
				{ name: 'Ended', cover_part: -1 },
				{ name: 'Ended gone root', cover_part: 60 },
				{ name: 'W', cover_part: -1 }
			]
		]);
		// After the cascade.
		expect(climbed.slice(-2)).toEqual([
			[],
			[
				{ name: 'Ended', cover_part: -1 },
				{ name: 'Ended gone root', cover_part: null },
				{ name: 'Gone root', cover_part: null },
				{ name: 'W', cover_part: -1 }
			]
		]);
		expect(run(saved(false), f)).toEqual(climbed);
	});

	it('is the text a fresh climb stores: the new rule, not the old', () => {
		const conn = new Database(':memory:');
		climb(conn);
		const sql = (name: string) =>
			conn.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).pluck().get(name) as string;
		for (const name of Object.keys(OLD_TRIGGERS)) {
			expect(sql(name), name).not.toEqual(STORED[name]);
			expect(sql(name), name).toMatch(/\.hidden = 1 OR \(\w+\.hidden = 1 AND \w+\.public = 0\)\)/);
		}
		conn.close();
	});
});

describe('migration 107: a manga’s key loses the memo MOVE gave it, kept where it is asked by', () => {
	it('strips a key only where its memo is kept, skips a twin, keeps the url a series left; run twice or once', () => {
		const M = '|mangayomi-memo|eyJ4IjoxfQ';
		const conn = new Database(':memory:');
		climb(conn, 106);
		conn.exec(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', '/nowhere', 0)`);
		const add = conn.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at, origin_key, former_key, former_source, former_at)
			VALUES (?, 1, ?, ?, 1, ?, ?, ?, ?)`
		);
		const engine = conn.prepare(
			`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, ?, ?, 1)`
		);
		const remember = conn.prepare(
			`INSERT INTO series_former_keys (series_id, origin_key, source, left_at) VALUES (?, ?, ?, 5)`
		);
		// 1. MOVEd onto the memo source 520 from the plain 530: its key with the memo,
		// and a highlight that followed it.
		add.run(1, 'Moved Onto', 'manga', `mihon:520:/m1${M}`, 'mihon:530:/p1', 'Plain', 5);
		engine.run(1, '520', `/m1${M}`, 'Moved Onto');
		remember.run(1, 'mihon:530:/p1', 'Plain');
		// 2. Left a memo'd key for the plain source: the url it left goes into the column.
		add.run(2, 'Moved Away', 'manga', 'mihon:530:/p2', `mihon:520:/m2${M}`, 'Memo', 5);
		engine.run(2, '530', '/p2', 'Moved Away');
		remember.run(2, `mihon:520:/m2${M}`, 'Memo');
		// 3. A memo'd former key whose bare form is the key the series holds now.
		add.run(3, 'Came Back', 'manga', 'mihon:520:/m3', 'mihon:530:/p3', 'Plain', 5);
		engine.run(3, '520', `/m3${M}`, 'Came Back');
		remember.run(3, `mihon:520:/m3${M}`, 'Memo');
		remember.run(3, 'mihon:530:/p3', 'Plain');
		// 4 and 5. A twin: MOVE keyed 4 with the memo, BROWSE's ADD keyed 5 without.
		add.run(4, 'Twin Moved', 'manga', `mihon:520:/t${M}`, 'mihon:530:/p4', 'Plain', 5);
		engine.run(4, '520', `/t${M}`, 'Twin Moved');
		add.run(5, 'Twin Added', 'manga', 'mihon:520:/t', null, '', null);
		engine.run(5, '520', `/t${M}`, 'Twin Added');
		// 6. A memo'd former key, and no engine row to keep its url in.
		add.run(6, 'No Row', 'manga', 'mihon:530:/p6', `mihon:520:/m6${M}`, 'Memo', 5);
		remember.run(6, `mihon:520:/m6${M}`, 'Memo');
		// 7. An anime's key, which FOLLOW asks by, memo and all.
		add.run(7, 'Show Memo', 'anime', `aniyomi:300:/s7${M}`, null, '', null);
		engine.run(7, '300', `/s7${M}`, 'Show Memo');
		// 8. A group whose book kept a memo'd key and its engine url, and one whose book kept no url.
		add.run(8, 'The Group', 'doujin', null, null, '', null);
		conn.exec(`
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES (80, 8, 1, 'One', 1), (81, 8, 2, 'Two', 1);
			INSERT INTO entry_origins (entry_id, origin_key, source_title, engine_url) VALUES
				(80, 'mihon:520:/b80${M}', 'Book', '/b80${M}'),
				(81, 'mihon:520:/b81${M}', 'Book', NULL);
		`);
		// 9. A plain series, and an orphan highlight whose key carries a memo.
		add.run(9, 'Plain One', 'manga', 'mihon:530:/p9', null, '', null);
		engine.run(9, '530', '/p9', 'Plain One');
		// 10. A memo'd key whose engine row another source left (REFRESH keeps a row's
		// source), and 11 one whose row is its source's with no memo: neither keeps it.
		add.run(10, 'Other Row', 'manga', `mihon:520:/m10${M}`, null, '', null);
		engine.run(10, '540', `/elsewhere${M}`, 'Other Row');
		add.run(11, 'Bare Row', 'manga', `mihon:520:/m11${M}`, null, '', null);
		engine.run(11, '520', '/m11', 'Bare Row');
		// 12. A memo'd key whose bare form a book of another series holds.
		add.run(12, 'Book Twin', 'manga', `mihon:520:/b82${M}`, null, '', null);
		engine.run(12, '520', `/b82${M}`, 'Book Twin');
		conn.exec(`
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES (82, 8, 3, 'Three', 1);
			INSERT INTO entry_origins (entry_id, origin_key, source_title) VALUES (82, 'mihon:520:/b82', 'Book');
		`);
		// 13. A book of group 8 with a memo'd key and engine url, whose bare form a
		// book of another group holds; 14. two books of two groups holding two memo'd
		// forms of one key, each with its engine url. Every one keeps its key.
		const M2 = '|mangayomi-memo|eyJ5IjoyfQ';
		add.run(13, 'Other Group', 'doujin', null, null, '', null);
		add.run(14, 'Third Group', 'doujin', null, null, '', null);
		conn.exec(`
			INSERT INTO entries (id, series_id, position, label, added_at) VALUES
				(83, 8, 4, 'Four', 1), (84, 8, 5, 'Five', 1), (130, 13, 1, 'One', 1), (140, 14, 1, 'One', 1);
			INSERT INTO entry_origins (entry_id, origin_key, source_title, engine_url) VALUES
				(83, 'mihon:520:/b13${M}', 'Book', '/b13${M}'),
				(130, 'mihon:520:/b13', 'Book', NULL),
				(84, 'mihon:520:/b14${M}', 'Book', '/b14${M}'),
				(140, 'mihon:520:/b14${M2}', 'Book', '/b14${M2}');
		`);
		const mark = conn.prepare(
			`INSERT INTO highlights (kind, series_title, series_kind, page, made_at, series_id, origin_key)
			VALUES ('page', ?, 'manga', 1, 1, ?, ?)`
		);
		mark.run('Moved Onto', 1, `mihon:520:/m1${M}`);
		mark.run('Gone', null, `mihon:520:/m8${M}`);

		const keys = () =>
			conn
				.prepare(
					`SELECT s.id, s.origin_key AS key, s.former_key AS former, es.engine_url AS url,
						es.former_url AS left FROM series s LEFT JOIN engine_series es ON es.series_id = s.id
					ORDER BY s.id`
				)
				.all();
		const remembered = () =>
			conn
				.prepare(`SELECT series_id AS id, origin_key AS key FROM series_former_keys ORDER BY 1, 2`)
				.all();
		const books = () =>
			conn.prepare(`SELECT entry_id AS id, origin_key AS key FROM entry_origins ORDER BY 1`).all();
		const marks = () =>
			conn
				.prepare(`SELECT series_id AS id, origin_key AS key FROM highlights ORDER BY highlights.id`)
				.all();
		const after = {
			keys: [
				{ id: 1, key: 'mihon:520:/m1', former: 'mihon:530:/p1', url: `/m1${M}`, left: null },
				{ id: 2, key: 'mihon:530:/p2', former: 'mihon:520:/m2', url: '/p2', left: `/m2${M}` },
				{ id: 3, key: 'mihon:520:/m3', former: 'mihon:530:/p3', url: `/m3${M}`, left: null },
				{ id: 4, key: `mihon:520:/t${M}`, former: 'mihon:530:/p4', url: `/t${M}`, left: null },
				{ id: 5, key: 'mihon:520:/t', former: null, url: `/t${M}`, left: null },
				{ id: 6, key: 'mihon:530:/p6', former: `mihon:520:/m6${M}`, url: null, left: null },
				{ id: 7, key: `aniyomi:300:/s7${M}`, former: null, url: `/s7${M}`, left: null },
				{ id: 8, key: null, former: null, url: null, left: null },
				{ id: 9, key: 'mihon:530:/p9', former: null, url: '/p9', left: null },
				{ id: 10, key: `mihon:520:/m10${M}`, former: null, url: `/elsewhere${M}`, left: null },
				{ id: 11, key: `mihon:520:/m11${M}`, former: null, url: '/m11', left: null },
				{ id: 12, key: `mihon:520:/b82${M}`, former: null, url: `/b82${M}`, left: null },
				{ id: 13, key: null, former: null, url: null, left: null },
				{ id: 14, key: null, former: null, url: null, left: null }
			],
			remembered: [
				{ id: 1, key: 'mihon:530:/p1' },
				{ id: 2, key: 'mihon:520:/m2' },
				// 3's memo'd row is the key it holds now, so it goes (the current-one rule).
				{ id: 3, key: 'mihon:530:/p3' },
				{ id: 6, key: `mihon:520:/m6${M}` }
			],
			books: [
				{ id: 80, key: 'mihon:520:/b80' },
				{ id: 81, key: `mihon:520:/b81${M}` },
				{ id: 82, key: 'mihon:520:/b82' },
				{ id: 83, key: `mihon:520:/b13${M}` },
				{ id: 84, key: `mihon:520:/b14${M}` },
				{ id: 130, key: 'mihon:520:/b13' },
				{ id: 140, key: `mihon:520:/b14${M2}` }
			],
			// The highlight follows its series' key; the orphan's keeps its own.
			marks: [
				{ id: 1, key: 'mihon:520:/m1' },
				{ id: null, key: `mihon:520:/m8${M}` }
			]
		};
		const state = () => ({
			keys: keys(),
			remembered: remembered(),
			books: books(),
			marks: marks()
		});
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(state()).toEqual(after);
		// Every key the climb left with a memo has nowhere its memo is kept, or is a twin's.
		const memo = (k: unknown) => String(k).includes('|mangayomi-memo|');
		const withMemo = () => ({
			series: (keys() as { id: number; key: unknown; former: unknown }[])
				.filter((r) => memo(r.key) || memo(r.former))
				.map((r) => r.id),
			books: (books() as { id: number; key: unknown }[]).filter((r) => memo(r.key)).map((r) => r.id)
		});
		expect(withMemo()).toEqual({ series: [4, 6, 7, 10, 11, 12], books: [81, 83, 84, 140] });
		conn.pragma('user_version = 106');
		climb(conn);
		expect(state()).toEqual(after);
		const columns = conn
			.prepare(`SELECT name FROM pragma_table_info('engine_series')`)
			.pluck()
			.all();
		expect(columns.filter((c) => c === 'former_url')).toEqual(['former_url']);
	});
});

describe('migration 108: an ADD’s own moment, which a landing never moves', () => {
	// The top migration's own block says it is the top; the next one moves this line.
	it('is the top of a fresh database', () => {
		const conn = new Database(':memory:');
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
	});

	it('fills it from `arrived_at`, records included, so every claim reads as it did; a landing since leaves it; run twice or once', async () => {
		const conn = new Database(':memory:');
		climb(conn, 107);
		conn.exec(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', '/nowhere', 0)`);
		const add = conn.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at, arrived_at, in_library)
			VALUES (?, 1, ?, 'manga', ?, ?, ?)`
		);
		// 1. ADDed: `arrived_at` is the ADD's own moment.
		add.run(1, 'Lantern Row', 1000, 1500, 1);
		// 2. A browsing record, which carries the moment its first open wrote.
		add.run(2, 'Paper Kite', 2000, 2500, 0);
		// 3. A series no moment ever reached, as the seed writes one.
		add.run(3, 'Slow River', 3000, null, 1);
		const { addClaimOf } = await import('$lib/server/engine/backend');
		// Each claim as a band drawn before the upgrade carries it, built the old way.
		const before = (
			conn.prepare(`SELECT id, added_at, arrived_at FROM series ORDER BY id`).all() as {
				id: number;
				added_at: number;
				arrived_at: number | null;
			}[]
		).map((r) => `${r.added_at}.${r.arrived_at}`);
		expect(before).toEqual(['1000.1500', '2000.2500', '3000.null']);
		const rows = () =>
			conn.prepare(`SELECT id, arrived_at, add_claim_at FROM series ORDER BY id`).all();
		const after = [
			{ id: 1, arrived_at: 1500, add_claim_at: 1500 },
			{ id: 2, arrived_at: 2500, add_claim_at: 2500 },
			{ id: 3, arrived_at: null, add_claim_at: null }
		];
		climb(conn);
		expect(conn.pragma('user_version', { simple: true })).toBe(108);
		expect(rows()).toEqual(after);
		// Read the new way, by the function every UNDO asks: the same claims.
		expect([1, 2, 3].map((id) => addClaimOf(id, conn))).toEqual(before);
		// A chapter lands in the ADDed series, as import/write.ts writes it: NEW's
		// clock moves, and the claim does not.
		conn.prepare(`UPDATE series SET arrived_at = ? WHERE id = 1`).run(9000);
		expect(addClaimOf(1, conn)).toBe('1000.1500');
		const landed = after.map((r) => (r.id === 1 ? { ...r, arrived_at: 9000 } : r));
		expect(rows()).toEqual(landed);
		conn.pragma('user_version = 107');
		climb(conn);
		expect(rows()).toEqual(landed);
		expect(addClaimOf(1, conn)).toBe('1000.1500');
		const columns = conn.prepare(`SELECT name FROM pragma_table_info('series')`).pluck().all();
		expect(columns.filter((c) => c === 'add_claim_at')).toEqual(['add_claim_at']);
	});
});
