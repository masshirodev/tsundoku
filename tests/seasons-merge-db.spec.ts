import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Merging seasons into one show, and putting them back (doc/WORKS.md,
 * "Per-season sources"). Three seasons -- one watched, one
 * partly, one streaming -- across the tables that name a series: their
 * episodes, log rows, progress, sources, folders, links, tracking, tags,
 * shelves, queue and Work. A merge is checked by what moved, and its UNDO by
 * dumping **every table** before the merge and after the undo; an id that
 * changed shows there.
 *
 * FOLLOW is run on the merged show against a stand-in source, because it asks
 * the **last** season (season-facts.ts, `followOrigin`) and writes what it
 * lists into that season.
 */

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const source = vi.hoisted(() => ({
	lists: new Map<string, { url: string; name: string; episode_number: number }[]>(),
	asked: [] as string[]
}));
vi.mock('$lib/server/engine/anime-source', async (original) => ({
	...(await original<typeof import('$lib/server/engine/anime-source')>()),
	fetchAnime: async (id: string) => {
		source.asked.push(id);
		const episodes = source.lists.get(id);
		if (!episodes) return null;
		return {
			sourceId: '7',
			details: {
				url: Buffer.from(id.split('~')[1], 'base64url').toString(),
				title: 'A show',
				description: '',
				status: 1
			},
			episodes
		};
	}
}));

const { getDb } = await import('$lib/server/db');
const books = await import('$lib/server/books');
const facts = await import('$lib/server/season-facts');
const { sourceMangaId } = await import('$lib/server/engine/backend');
const { checkAnime, followAnime } = await import('$lib/server/anime/follow');
const works = await import('$lib/server/works');
const library = await import('$lib/server/library');
const { dequeue } = await import('$lib/server/engine/queue');
const { episodeFile } = await import('$lib/server/anime/streams');
const { writeSeries } = await import('$lib/server/import/write');
const { prunePageless } = await import('$lib/server/import/index');
const { foldSeries } = await import('$lib/server/import/fold');
const { deleteBook, deleteSeries } = await import('$lib/server/delete');
const seriesDoors = await import('$lib/server/series');
const { readFacts, saveSeries } = await import('$lib/server/series-edit');
const { openedWith } = await import('$lib/library/series-edit');
import type { PlannedSeries } from '$lib/import/plan';

const db = getDb();

const at = (day: number) => Date.UTC(2026, 10, day, 12);
const NOW = at(9);

/** Every table, every row, canonically sorted: the round trip's measure. */
function dump(): Record<string, string[]> {
	const tables = (
		db
			.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
			)
			.all() as { name: string }[]
	).map((r) => r.name);
	const out: Record<string, string[]> = {};
	for (const table of tables) {
		const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[];
		out[table] = rows.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort();
	}
	return out;
}

/** Every table a merge must know about, walked from the schema, never listed. */
function seriesAndEntryTables(): { table: string; column: string; parent: string }[] {
	const tables = (
		db
			.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
			)
			.all() as { name: string }[]
	).map((r) => r.name);
	const out: { table: string; column: string; parent: string }[] = [];
	for (const table of tables)
		for (const fk of db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as {
			table: string;
			from: string;
		}[])
			if (fk.table === 'series' || fk.table === 'entries')
				out.push({ table, column: fk.from, parent: fk.table });
	return out;
}

let next = 0;
const insert = (sql: string, values: unknown[]) =>
	Number(db.prepare(sql).run(...(values as never[])).lastInsertRowid);
const bump = () => ++next + 100;

type Show = {
	id: number;
	key: string;
	folder: string;
	title: string;
	rating: number;
	favourite: number;
	addedAt: number;
	season: number;
	read: 'all' | 'some' | 'none';
};

function series(s: Show): number {
	return insert(
		`INSERT INTO series (id, root_id, title, kind, rating, favourite, hidden, hue, added_at,
			indexed_at, source, path, origin_key, public, in_library)
		VALUES (?, ?, ?, 'anime', ?, ?, 0, 1, ?, ?, 'Aniyomi', '', ?, 1, 1)`,
		[s.id, 1, s.title, s.rating, s.favourite, s.addedAt, s.addedAt, s.key]
	);
}

function episode(
	seriesId: number,
	season: number,
	number: number,
	read: 'yes' | 'some' | 'no'
): number {
	const id = bump();
	const readAt = read === 'yes' ? at(9) : null;
	insert(
		`INSERT INTO entries (id, series_id, position, label, title, added_at, source_url, season,
			episode_number, read_at, last_position, last_opened_at, duration_s)
		VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 1440)`,
		[
			id,
			seriesId,
			number,
			`Ep. ${number}`,
			at(1),
			`/watch/${seriesId}/${number}`,
			season,
			number,
			readAt,
			read === 'yes' ? 1440 : read === 'some' ? 600 : null,
			read === 'no' ? null : at(9)
		]
	);
	return id;
}

function seed() {
	// `works_ended` right after `works`: deleting a Work fills it (`work_ended_kept`,
	// stamped with SQLite's own clock to the second), and Work 5 is made again
	// below under the same moment and name. Left, every case after the first
	// would merge a Work already ended once, and its round trip would compare
	// two readings of the clock.
	db.exec(`
		DELETE FROM season_merges; DELETE FROM works; DELETE FROM works_ended;
		DELETE FROM roots; DELETE FROM tags;
		DELETE FROM collections; DELETE FROM scan_jobs; DELETE FROM tracker_accounts;
		DELETE FROM highlights;
	`);
	insert(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Aniyomi', '/lib/Anime', 0)`, []);
	insert(`INSERT INTO roots (id, name, path, hidden) VALUES (2, 'Hidden', '/lib/Hidden', 1)`, []);
	const shows: Show[] = [
		{
			id: 101,
			key: 'aniyomi:7:/frieren',
			folder: 'Anime/Frieren',
			title: "Frieren: Beyond Journey's End",
			rating: 6,
			favourite: 0,
			addedAt: at(1),
			season: 1,
			read: 'all'
		},
		{
			id: 102,
			key: 'aniyomi:7:/frieren-s2',
			folder: 'Anime/Frieren S2',
			title: "Frieren: Beyond Journey's End Season 2",
			rating: 9,
			favourite: 1,
			addedAt: at(2),
			season: 2,
			read: 'some'
		},
		{
			id: 103,
			key: 'aniyomi:7:/frieren-s3',
			folder: 'Anime/Frieren S3',
			title: "Frieren: Beyond Journey's End Season 3",
			rating: 7,
			favourite: 0,
			addedAt: at(3),
			season: 3,
			read: 'none'
		}
	];
	for (const s of shows) {
		series(s);
		insert(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`, [s.id, s.folder]);
		insert(`INSERT INTO anime_checks (series_id, checked_at) VALUES (?, ?)`, [s.id, at(8)]);
		insert(`INSERT INTO anime_episodes (entry_id, quality, downloaded_at) VALUES (?, 1080, ?)`, [
			episode(s.id, s.season, 1, s.read === 'all' ? 'yes' : s.read === 'some' ? 'yes' : 'no'),
			at(8)
		]);
		episode(s.id, s.season, 2, s.read === 'all' ? 'yes' : s.read === 'some' ? 'no' : 'no');
	}
	// Watched: a finished log and a mark on each episode; a flat row of the
	// series' own with no entry, as a close does.
	insert(
		`INSERT INTO reading_events (id, at, series_id, entry_id, kind, page)
		VALUES (?, ?, 101, NULL, 'close', NULL)`,
		[bump(), at(9)]
	);
	for (const e of db.prepare(`SELECT id FROM entries WHERE series_id = 101`).all() as {
		id: number;
	}[])
		insert(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 101, ?, 'finish', ?)`,
			[at(9), e.id, 1440]
		);
	// Partly watched: an open on season 2's second episode.
	const partly = (
		db.prepare(`SELECT id FROM entries WHERE series_id = 102 AND episode_number = 2`).get() as {
			id: number;
		}
	).id;
	insert(
		`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 102, ?, 'page', 600)`,
		[at(9), partly]
	);
	// A queued episode and a source that failed, on the streaming season.
	const streamed = (
		db
			.prepare(`SELECT id FROM entries WHERE series_id = 103 ORDER BY episode_number LIMIT 1`)
			.get() as {
			id: number;
		}
	).id;
	insert(
		`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
		VALUES (?, 103, 1, 'queued', ?)`,
		[streamed, at(9)]
	);
	insert(
		`INSERT INTO episode_failures (entry_id, series_id, first_at, last_at, tries)
		VALUES (?, 103, ?, ?, 2)`,
		[streamed, at(8), at(9)]
	);
	// Tags and a shelf across the seasons.
	insert(`INSERT INTO tags (id, namespace, value) VALUES (1, 'genre', 'fantasy')`, []);
	insert(`INSERT INTO tags (id, namespace, value) VALUES (2, 'studio', 'Madhouse')`, []);
	db.prepare(
		`INSERT INTO series_tags (series_id, tag_id) VALUES (101, 1), (102, 2), (103, 1)`
	).run();
	insert(`INSERT INTO collections (id, name, position) VALUES (1, 'Weekend', 0)`, []);
	db.prepare(
		`INSERT INTO collection_series (collection_id, series_id) VALUES (1, 102), (1, 103)`
	).run();
	// One Work of all three: merging it into one series ends it, and the undo
	// must bring the same Work back under the same id.
	insert(
		`INSERT INTO works (id, name, created_at, order_mode) VALUES (5, 'Frieren Run', ?, 'hand')`,
		[at(4)]
	);
	db.prepare(
		`INSERT INTO work_series (work_id, series_id, position) VALUES (5, 101, 1), (5, 102, 2), (5, 103, 3)`
	).run();
	// A link per season: seasons 1 and 2 their own rows, season 3 only a
	// legacy `series_links` row.
	insert(
		`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at)
		VALUES (101, 0, 1, 9001, 'exact', 'Frieren', ?)`,
		[at(5)]
	);
	insert(
		`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at)
		VALUES (102, 2, 1, 9002, 'exact', 'Frieren 2', ?)`,
		[at(5)]
	);
	insert(
		`INSERT INTO series_links (series_id, anilist_id, via, title, linked_at)
		VALUES (103, 9003, 'pasted', 'Frieren 3', ?)`,
		[at(5)]
	);
	// Tracking and the show's own player choice, which must come back exactly.
	insert(
		`INSERT INTO tracker_state (series_id, service, status, progress) VALUES (101, 'anilist', 'CURRENT', 2)`,
		[]
	);
	insert(
		`INSERT INTO season_tracker_state (series_id, season, part, service, status, progress)
		VALUES (102, 2, 1, 'anilist', 'CURRENT', 1)`,
		[]
	);
	insert(`INSERT INTO series_player (series_id, choice, chosen_at) VALUES (101, 'subs', ?)`, [
		at(6)
	]);
	// Highlights: one pointing at season 2's second episode, and one that lost
	// its entry on season 3 and waits to rejoin. `highlights` names a
	// series with no foreign key, so the merge's walk must ask its column.
	insert(
		`INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, season,
			series_title, series_kind, made_at, state, hidden, rejoin)
		VALUES (?, 'page', 102, ?, 'aniyomi:7:/frieren-s2', 2, 2, ?, 'anime', ?, 'ok', 0, 0)`,
		[bump(), partly, "Frieren: Beyond Journey's End Season 2", at(7)]
	);
	insert(
		`INSERT INTO highlights (id, kind, series_id, entry_id, origin_key, number, season,
			series_title, series_kind, made_at, state, hidden, rejoin)
		VALUES (?, 'page', 103, NULL, 'aniyomi:7:/frieren-s3', 1, 3, ?, 'anime', ?, 'orphan_entry', 0, 1)`,
		[bump(), "Frieren: Beyond Journey's End Season 3", at(7)]
	);
}

beforeEach(() => {
	source.lists.clear();
	source.asked = [];
	seed();
});

describe('merging three seasons', () => {
	it('moves every episode onto the first season, in the sheet’s order', () => {
		const before = dump();
		const made = books.mergeSeasons({
			seriesIds: [101, 102, 103],
			name: "Frieren: Beyond Journey's End",
			now: NOW
		});
		expect(made).toMatchObject({ seriesId: 101, seasons: 3 });
		const rows = db
			.prepare(
				`SELECT season, episode_number AS n, series_id FROM entries ORDER BY season, episode_number`
			)
			.all() as { season: number; n: number; series_id: number }[];
		expect(rows).toEqual([
			{ season: 1, n: 1, series_id: 101 },
			{ season: 1, n: 2, series_id: 101 },
			{ season: 2, n: 1, series_id: 101 },
			{ season: 2, n: 2, series_id: 101 },
			{ season: 3, n: 1, series_id: 101 },
			{ season: 3, n: 2, series_id: 101 }
		]);
		expect(dump()).not.toEqual(before);
		// One show; the absorbed ids are held by placeholder rows, which no
		// library listing sees.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE in_library = 1`).get()).toEqual({
			n: 1
		});
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM series WHERE reserve_at IS NOT NULL`).get()
		).toEqual({ n: 2 });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 1 });
	});

	it('keeps each season’s source, folder and title in the first season’s per-season rows', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const rows = facts.seasonFacts(101, db);
		expect(rows.map((r) => [r.season, r.originKey, r.folder, r.sourceTitle])).toEqual([
			[1, 'aniyomi:7:/frieren', 'Anime/Frieren', "Frieren: Beyond Journey's End"],
			[2, 'aniyomi:7:/frieren-s2', 'Anime/Frieren S2', "Frieren: Beyond Journey's End Season 2"],
			[3, 'aniyomi:7:/frieren-s3', 'Anime/Frieren S3', "Frieren: Beyond Journey's End Season 3"]
		]);
		// FOLLOW asks the last season, and the season number is its own.
		expect(facts.followOrigin(101, db)).toEqual({ key: 'aniyomi:7:/frieren-s3', season: 3 });
		// Each link is its own season's, and the legacy row became season 3's.
		const links = db
			.prepare(
				`SELECT season, part, anilist_id AS anilist FROM series_season_links ORDER BY season, part`
			)
			.all() as { season: number; part: number; anilist: number }[];
		expect(links).toEqual([
			{ season: 1, part: 1, anilist: 9001 },
			{ season: 2, part: 1, anilist: 9002 },
			{ season: 3, part: 1, anilist: 9003 }
		]);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series_links`).get()).toEqual({ n: 0 });
	});

	it('takes the highest rating, FAV if any, every tag and shelf, and the first season’s cover', () => {
		db.prepare(`UPDATE series SET cover_key = 'cover-101' WHERE id = 101`).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const s = db
			.prepare(`SELECT rating, favourite, cover_key AS cover FROM series WHERE id = 101`)
			.get();
		expect(s).toEqual({ rating: 9, favourite: 1, cover: 'cover-101' });
		expect(
			(
				db.prepare(`SELECT tag_id FROM series_tags ORDER BY tag_id`).all() as { tag_id: number }[]
			).map((r) => r.tag_id)
		).toEqual([1, 2]);
		expect(
			(
				db.prepare(`SELECT collection_id FROM collection_series`).all() as {
					collection_id: number;
				}[]
			).map((r) => r.collection_id)
		).toEqual([1]);
	});

	it('moves the log, the queue and the tracking state with the episodes', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const seriesIds = (
			db.prepare(`SELECT DISTINCT series_id AS id FROM reading_events`).all() as { id: number }[]
		).map((r) => r.id);
		expect(seriesIds).toEqual([101]);
		expect(db.prepare(`SELECT series_id FROM download_queue`).get()).toEqual({ series_id: 101 });
		expect(db.prepare(`SELECT series_id FROM episode_failures`).get()).toEqual({ series_id: 101 });
		expect(
			db.prepare(`SELECT season, service FROM season_tracker_state ORDER BY season`).all()
		).toEqual([{ season: 2, service: 'anilist' }]);
	});

	it('keeps every season’s number when REFRESH asks the show’s own key, a flat list', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The show's own source lists the first two seasons as one run: its
		// numbers are its own, and it says nothing of a season.
		source.lists.set(sourceMangaId('7', '/frieren'), [
			{ url: '/watch/102/1', name: 'Episode 2', episode_number: 2 },
			{ url: '/watch/101/1', name: 'Episode 1', episode_number: 1 }
		]);
		await checkAnime(101, NOW, db, {
			queue: false,
			origin: { key: 'aniyomi:7:/frieren', season: null }
		});
		const row = (url: string) =>
			db
				.prepare(
					`SELECT season, episode_number AS n, label FROM entries WHERE series_id = 101 AND source_url = ?`
				)
				.get(url);
		expect(row('/watch/101/1')).toEqual({ season: 1, n: 1, label: 'Ep. 1' });
		expect(row('/watch/102/1')).toEqual({ season: 2, n: 2, label: 'Ep. 2' });
	});

	it('runs FOLLOW on the merged show, asking the last season', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const url = '/frieren-s3';
		const ask = sourceMangaId('7', url);
		source.lists.set(ask, [{ url: `${url}/ep-3`, name: 'Episode 3', episode_number: 3 }]);
		const got = await checkAnime(101, NOW, db, { queue: false });
		expect(got).toEqual({ added: 1, queued: 0 });
		// The source asked is the last season's, not the show's own key.
		expect(source.asked).toEqual([ask]);
		expect(
			db
				.prepare(
					`SELECT season, episode_number AS n FROM entries
					WHERE series_id = 101 AND episode_number = 3`
				)
				.all()
		).toEqual([{ season: 3, n: 3 }]);
		expect(db.prepare(`SELECT checked_at FROM anime_checks WHERE series_id = 101`).get()).toEqual({
			checked_at: NOW
		});
	});

	it('answers a placeholder’s id 404 on the series screen and its forms, with reveal on', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const held = db
			.prepare(`SELECT id FROM series WHERE reserve_at IS NOT NULL ORDER BY id`)
			.pluck()
			.all() as number[];
		expect(held).toEqual([102, 103]);
		const prefs = await import('$lib/server/prefs');
		const jar = new Map<string, string>();
		const cookies = {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value),
			delete: (name: string) => void jar.delete(name)
		};
		prefs.setRevealed(cookies as never, true, false);
		expect(prefs.isRevealed(cookies as never)).toBe(true);
		const screen = await import('../src/routes/series/[id]/+page.server');
		const before = db.prepare(`SELECT * FROM series WHERE id = 102`).get();
		const event = (action: string) => {
			const body = new FormData();
			body.append('on', '1');
			return {
				request: new Request(`http://localhost/series/102?/${action}`, { method: 'POST', body }),
				params: { id: '102' },
				url: new URL(`http://localhost/series/102`),
				cookies,
				parent: async () => ({})
			};
		};
		type Handler = (e: unknown) => Promise<unknown>;
		await expect((screen.load as unknown as Handler)(event('load'))).rejects.toMatchObject({
			status: 404
		});
		await expect((screen.actions.hide as unknown as Handler)(event('hide'))).rejects.toMatchObject({
			status: 404
		});
		expect(db.prepare(`SELECT * FROM series WHERE id = 102`).get()).toEqual(before);
	});

	it('ends the Work of the seasons merged, and the undo brings it back', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The Work itself is gone; a placeholder row holds its id.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM works WHERE reserve_at IS NULL`).get()).toEqual({
			n: 0
		});
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM works WHERE reserve_at IS NOT NULL`).get()
		).toEqual({ n: 1 });
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT id, name, created_at FROM works`).get()).toEqual({
			id: 5,
			name: 'Frieren Run',
			created_at: at(4)
		});
		expect(db.prepare(`SELECT series_id FROM work_series ORDER BY position`).all()).toEqual([
			{ series_id: 101 },
			{ series_id: 102 },
			{ series_id: 103 }
		]);
	});

	it('keeps an end the Work had before through the merge and UNGROUP', () => {
		// The seed clears `works_ended`, so this is the one case that reaches the
		// merge's `keptEnded`: an end made before under Work 5's moment and name
		// (as an UNDO finds one) is not the merge's to take, though the merge's
		// own end writes over it. Stamped now, inside the week the trigger keeps
		// by SQLite's clock, which the fixture's November days are not.
		db.prepare(`INSERT INTO works_ended (created_at, name, ended_at) VALUES (?, ?, ?)`).run(
			at(4),
			'Frieren Run',
			Date.now()
		);
		const ended = () => db.prepare(`SELECT created_at, name FROM works_ended`).all();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM works WHERE reserve_at IS NULL`).get()).toEqual({
			n: 0
		});
		expect(ended()).toEqual([{ created_at: at(4), name: 'Frieren Run' }]);
		books.ungroupSeasons(101, NOW);
		expect(ended()).toEqual([{ created_at: at(4), name: 'Frieren Run' }]);
	});

	it('puts every table back exactly, every series under its own id', () => {
		const before = dump();
		const tables = seriesAndEntryTables();
		// The walk is this fixture's own claim: these tables name a series or an entry.
		for (const table of [
			'series',
			'entries',
			'anime_series',
			'anime_checks',
			'reading_events',
			'download_queue',
			'episode_failures',
			'series_tags',
			'collection_series',
			'work_series',
			'series_season_links',
			'series_links',
			'tracker_state',
			'season_tracker_state',
			'series_player',
			'series_season_facts'
		])
			expect(
				tables.some((t) => t.table === table),
				table
			).toBe(true);

		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		const merged = dump();
		expect(merged).not.toEqual(before);
		// The merge really moved rows: three series are one, two ids are held
		// open, and the journal is a row.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE in_library = 1`).get()).toEqual({
			n: 1
		});
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM series WHERE reserve_at IS NOT NULL`).get()
		).toEqual({ n: 2 });
		expect(merged.season_merges).toHaveLength(1);
		expect(merged.series_season_facts).toHaveLength(3);
		expect(merged.season_reservations).toHaveLength(3);
		// The merge orphaned the highlight without an entry, as it must: the
		// undo has to bring it back exactly.
		expect(
			db.prepare(`SELECT series_id, state, rejoin FROM highlights WHERE entry_id IS NULL`).get()
		).toEqual({ series_id: null, state: 'orphan_series', rejoin: 0 });

		expect(books.ungroupSeasons(101, NOW)).toEqual([101, 102, 103]);
		expect(dump()).toEqual(before);
		expect(books.mergeState(101)).toBeNull();
	});
});

describe('the refusals', () => {
	it('refuses a selection that is not all anime', () => {
		db.prepare(`UPDATE series SET kind = 'manga' WHERE id = 103`).run();
		expect(() => books.mergeSeasons({ seriesIds: [101, 102, 103] })).toThrow(/only anime/);
	});

	it('refuses mixed hidden and visible roots (alike)', () => {
		db.prepare(`UPDATE roots SET hidden = 1 WHERE id = 2`).run();
		db.prepare(`UPDATE series SET root_id = 2 WHERE id = 103`).run();
		expect(() => books.mergeSeasons({ seriesIds: [101, 102, 103] })).toThrow(/hidden and visible/);
	});

	// The roots alone are not the rule: in one root, a hidden series and a
	// visible one differ in effect (HIDDEN_SQL), and the journal's hide
	// baseline is the one effective state every merged season shares.
	it('refuses a hidden and a visible series in one visible root, and writes nothing', () => {
		db.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE id = 103`).run();
		const before = dump();
		expect(() => books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW })).toThrow(
			/hidden and visible/
		);
		expect(dump()).toEqual(before);
	});

	it('refuses, in a hidden root, a series made public beside one hidden only by its root', () => {
		db.prepare(`UPDATE roots SET hidden = 1 WHERE id = 1`).run();
		db.prepare(`UPDATE series SET hidden = 0, public = 0 WHERE id IN (101, 102, 103)`).run();
		expect(library.setHidden([101], false)).toBe(1);
		expect(db.prepare(`SELECT public FROM series WHERE id = 101`).get()).toEqual({ public: 1 });
		expect(() => books.mergeSeasons({ seriesIds: [101, 102], now: NOW })).toThrow(
			/hidden and visible/
		);
	});

	it('refuses to merge again (UNGROUP’s UNDO) once one of the split series was hidden', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.ungroupSeasons(101, NOW);
		library.setHidden([103], true);
		expect(() =>
			books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW })
		).toThrow(/hidden and visible/);
	});

	it('refuses the hidden-and-visible mix both ways round, so no take-out can reach it', () => {
		// The shape that once came out of a first-season take-out and UNGROUP
		// with a hidden season shown: it can no longer be merged at all.
		db.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE id IN (101, 103)`).run();
		db.prepare(`UPDATE series SET hidden = 0, public = 0 WHERE id = 102`).run();
		expect(() =>
			books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW })
		).toThrow(/hidden and visible/);
		db.prepare(`UPDATE series SET hidden = 0 WHERE id IN (101, 103)`).run();
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = 102`).run();
		expect(() =>
			books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW })
		).toThrow(/hidden and visible/);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 0 });
	});

	it('refuses a season already merged, and a show of one', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		insert(
			`INSERT INTO series (id, root_id, title, kind, rating, favourite, hidden, hue, added_at, indexed_at, source, path, origin_key, public, in_library)
			VALUES (104, 1, 'Another', 'anime', 0, 0, 0, 1, ?, ?, 'Aniyomi', '', 'aniyomi:7:/another', 1, 1)`,
			[at(9), at(9)]
		);
		expect(() => books.mergeSeasons({ seriesIds: [101, 104] })).toThrow(/already part/);
		expect(() => books.mergeSeasons({ seriesIds: [101] })).toThrow(/two seasons/);
	});

	// A merge holds each absorbed id with a placeholder row (`reserve_at`, out of
	// the library and hidden) for its UNGROUP. Two such rows in one visible root
	// pass every other refusal, and taken as seasons they would put one id in
	// two merges and make a placeholder a show. Only a hand-made `/?/group` can
	// name one: no screen lists it.
	it('refuses another show’s held ids as seasons, so no id is held by two merges, and writes nothing', () => {
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		fourth();
		books.mergeSeasons({ seriesIds: [103, 104], now: NOW + 1 });
		const held = () =>
			db.prepare(`SELECT merge, id, kind FROM season_reservations ORDER BY merge, kind, id`).all();
		const reservations = held();
		expect(reservations).toEqual([
			{ merge: 101, id: 102, kind: 'series' },
			{ merge: 103, id: 104, kind: 'series' }
		]);
		const before = dump();
		expect(() => books.mergeSeasons({ seriesIds: [102, 104], now: NOW + 2 })).toThrow(
			/a season no longer exists/
		);
		expect(held()).toEqual(reservations);
		expect(dump()).toEqual(before);
	});

	// A placeholder is out of the library too (`placeholderSeriesRow`), so either
	// half of the test refuses one as written; one counted in the library, a
	// shape no writer makes, shows the `reserve_at` half on its own.
	it('refuses a held id by its placeholder mark alone', () => {
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		fourth();
		books.mergeSeasons({ seriesIds: [103, 104], now: NOW + 1 });
		db.prepare(`UPDATE series SET in_library = 1 WHERE id IN (102, 104)`).run();
		expect(() => books.mergeSeasons({ seriesIds: [102, 104], now: NOW + 2 })).toThrow(
			/a season no longer exists/
		);
	});

	// A browsing record (`in_library = 0`) is no library series: FORGET would
	// clear the places of every episode a merge had moved onto it, and ADD TO A
	// SHOW refuses it by the same test.
	it('refuses a browsing record as a season, and writes nothing', () => {
		fourth();
		db.prepare(`UPDATE series SET in_library = 0, browsed_at = ? WHERE id = 104`).run(at(8));
		const before = dump();
		expect(() => books.mergeSeasons({ seriesIds: [103, 104], now: NOW })).toThrow(
			/a season no longer exists/
		);
		expect(dump()).toEqual(before);
	});

	it('refuses seasons in two Works', () => {
		db.prepare(`DELETE FROM work_series WHERE series_id IN (102, 103)`).run();
		insert(`INSERT INTO works (id, name, created_at, order_mode) VALUES (6, 'Other', ?, 'hand')`, [
			at(5)
		]);
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (6, 102, 1), (6, 103, 2)`
		).run();
		expect(() => books.mergeSeasons({ seriesIds: [101, 102, 103] })).toThrow(/two Works/);
	});

	it('refuses a series that already holds more than one season', () => {
		db.prepare(`UPDATE entries SET season = 2 WHERE series_id = 101 AND episode_number = 2`).run();
		expect(() => books.mergeSeasons({ seriesIds: [101, 102, 103] })).toThrow(
			/more than one season/
		);
	});
});

describe('taking one season out', () => {
	it('takes the last out, with its source, link, files and watched state, and renumbers', () => {
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		expect(books.takeOutSeason(101, 3, NOW)).toBe(103);
		const s = db
			.prepare(`SELECT id, title, rating, favourite FROM series WHERE id = 103`)
			.get() as Record<string, unknown>;
		expect(s).toEqual({
			id: 103,
			title: "Frieren: Beyond Journey's End Season 3",
			rating: 7,
			favourite: 0
		});
		expect(db.prepare(`SELECT folder FROM anime_series WHERE series_id = 103`).get()).toEqual({
			folder: 'Anime/Frieren S3'
		});
		// Its episodes are its own again, with the source's own season and order.
		expect(
			db
				.prepare(
					`SELECT season, episode_number AS n, position FROM entries WHERE series_id = 103 ORDER BY position`
				)
				.all()
		).toEqual([
			{ season: 3, n: 1, position: 1 },
			{ season: 3, n: 2, position: 2 }
		]);
		expect(db.prepare(`SELECT anilist_id FROM series_links WHERE series_id = 103`).get()).toEqual({
			anilist_id: 9003
		});
		// The show keeps two seasons, renumbered from 1.
		expect(facts.seasonFacts(101, db).map((f) => f.season)).toEqual([1, 2]);
		expect(
			db.prepare(`SELECT DISTINCT season FROM entries WHERE series_id = 101 ORDER BY season`).all()
		).toEqual([{ season: 1 }, { season: 2 }]);
		expect(books.mergeState(101)).toEqual({ seasons: 2, madeAt: NOW });
		expect(before).not.toEqual(dump());
	});

	it('takes the middle out and closes the gap', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(books.takeOutSeason(101, 2, NOW)).toBe(102);
		expect(facts.seasonFacts(101, db).map((f) => [f.season, f.originKey])).toEqual([
			[1, 'aniyomi:7:/frieren'],
			[2, 'aniyomi:7:/frieren-s3']
		]);
		expect(
			db
				.prepare(
					`SELECT season, episode_number AS n FROM entries WHERE series_id = 101 ORDER BY season, episode_number`
				)
				.all()
		).toEqual([
			{ season: 1, n: 1 },
			{ season: 1, n: 2 },
			{ season: 2, n: 1 },
			{ season: 2, n: 2 }
		]);
		expect(
			db.prepare(`SELECT series_id FROM series_season_links ORDER BY season, series_id`).all()
		).toEqual([{ series_id: 101 }, { series_id: 101 }, { series_id: 102 }]);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE in_library = 1`).get()).toEqual({
			n: 2
		});
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM series WHERE reserve_at IS NOT NULL`).get()
		).toEqual({ n: 1 });
	});

	it('takes the first out, handing the show to the next season', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		expect(books.takeOutSeason(101, 1, NOW)).toBe(101);
		// The first season is the series it was, with its own title and folder.
		expect(db.prepare(`SELECT title FROM series WHERE id = 101`).get()).toEqual({
			title: "Frieren: Beyond Journey's End"
		});
		expect(db.prepare(`SELECT folder FROM anime_series WHERE series_id = 101`).get()).toEqual({
			folder: 'Anime/Frieren'
		});
		// The show is season 2's row, under the name it was merged with, and its
		// seasons are 1 and 2 again.
		expect(db.prepare(`SELECT title FROM series WHERE id = 102`).get()).toEqual({
			title: 'One Show'
		});
		expect(facts.seasonFacts(102, db).map((f) => [f.season, f.originKey])).toEqual([
			[1, 'aniyomi:7:/frieren-s2'],
			[2, 'aniyomi:7:/frieren-s3']
		]);
		expect(
			db
				.prepare(
					`SELECT series_id, season FROM entries WHERE series_id = 102 ORDER BY season, episode_number`
				)
				.all()
		).toEqual([
			{ series_id: 102, season: 1 },
			{ series_id: 102, season: 1 },
			{ series_id: 102, season: 2 },
			{ series_id: 102, season: 2 }
		]);
		expect(books.mergeState(102)).toEqual({ seasons: 2, madeAt: NOW });
		expect(books.mergeState(101)).toBeNull();
	});

	it('taking the second-to-last out makes the last one an ordinary series', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.takeOutSeason(101, 1, NOW);
		books.takeOutSeason(102, 2, NOW);
		expect(books.mergeState(102)).toBeNull();
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 3 });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 0 });
		expect(
			db
				.prepare(
					`SELECT series_id, COUNT(*) AS n FROM entries GROUP BY series_id ORDER BY series_id`
				)
				.all()
		).toEqual([
			{ series_id: 101, n: 2 },
			{ series_id: 102, n: 2 },
			{ series_id: 103, n: 2 }
		]);
	});
});

describe('the episodes’ files, and the show’s folder', () => {
	/** A real folder per season, each holding `Episode 1.mkv`: the same name twice. */
	function giveFiles() {
		const root = mkdtempSync(join(tmpdir(), 'seasons-files-'));
		const dirs = ['One', 'Two', 'Three'].map((name) => {
			const dir = join(root, name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, 'Episode 1.mkv'), name);
			return dir;
		});
		[101, 102, 103].forEach((id, i) => {
			db.prepare(`UPDATE series SET path = ? WHERE id = ?`).run(dirs[i], id);
			// The season's own folder is the one on disk, so the importer's own
			// `isSeasonFolder` names a downloaded file against the show's folder.
			db.prepare(`UPDATE anime_series SET folder = ? WHERE series_id = ?`).run(dirs[i], id);
			db.prepare(
				`UPDATE entries SET file = 'Episode 1.mkv', available = 1
				WHERE series_id = ? AND episode_number = 1`
			).run(id);
		});
		return { root, dirs, cleanup: () => rmSync(root, { recursive: true, force: true }) };
	}
	/** The three episodes' ids, before the merge moves them. */
	const ids = (): Record<number, number> =>
		Object.fromEntries(
			[101, 102, 103].map((id) => [
				id,
				(
					db
						.prepare(`SELECT id FROM entries WHERE series_id = ? AND episode_number = 1`)
						.get(id) as { id: number }
				).id
			])
		);
	const own = (dirs: string[], seriesId: number) =>
		join(dirs[seriesId === 101 ? 0 : seriesId === 102 ? 1 : 2], 'Episode 1.mkv');

	it('names every moved episode from the show’s folder, and puts them back', () => {
		const files = giveFiles();
		const e = ids();
		try {
			expect(episodeFile(e[101])).toBe(own(files.dirs, 101));
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			// The same file name under three folders: each still resolves to its own.
			expect(episodeFile(e[101])).toBe(own(files.dirs, 101));
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			books.ungroupSeasons(101, NOW);
			expect(episodeFile(e[101])).toBe(own(files.dirs, 101));
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(e[102])).toEqual({
				file: 'Episode 1.mkv'
			});
		} finally {
			files.cleanup();
		}
	});

	it('names them from the taken-out season’s folder again on a take-out', () => {
		const files = giveFiles();
		const e = ids();
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			books.takeOutSeason(101, 2, NOW);
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			// The show keeps the others, named from its own folder.
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(e[103])).toEqual({
				file: '../Three/Episode 1.mkv'
			});
		} finally {
			files.cleanup();
		}
	});

	it('hands the show’s folder to the next season on a first-season take-out', () => {
		const files = giveFiles();
		const e = ids();
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			books.takeOutSeason(101, 1, NOW);
			expect(episodeFile(e[101])).toBe(own(files.dirs, 101));
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(e[103])).toEqual({
				file: '../Three/Episode 1.mkv'
			});
		} finally {
			files.cleanup();
		}
	});

	it('takes the first season folder that has one, so a streaming first season keeps files', () => {
		const files = giveFiles();
		const e = ids();
		try {
			db.prepare(`UPDATE series SET path = '' WHERE id = 101`).run();
			const before = db.prepare(`SELECT path FROM series WHERE id = 101`).get();
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			// The show takes season 2's folder: the moved files stay reachable,
			// rather than becoming no file under an empty first season.
			expect(db.prepare(`SELECT path FROM series WHERE id = 101`).get()).toEqual({
				path: files.dirs[1]
			});
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			books.ungroupSeasons(101, NOW);
			expect(db.prepare(`SELECT path FROM series WHERE id = 101`).get()).toEqual(before);
			expect(episodeFile(e[102])).toBe(own(files.dirs, 102));
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
		} finally {
			files.cleanup();
		}
	});

	it('hands a streaming first season’s show the next folder it finds, so later files survive', () => {
		const files = giveFiles();
		const e = ids();
		try {
			// The next season streams, while the last still holds a file.
			db.prepare(`UPDATE series SET path = '' WHERE id = 102`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 102`).run();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			books.takeOutSeason(101, 1, NOW);
			// The show takes the first remaining season that has a folder (3's),
			// not the next season's empty one, and names the files from it.
			expect(db.prepare(`SELECT path FROM series WHERE id = 102`).get()).toEqual({
				path: files.dirs[2]
			});
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(e[103])).toEqual({
				file: 'Episode 1.mkv',
				available: 1
			});
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			books.ungroupSeasons(102, NOW);
			expect(episodeFile(e[103])).toBe(own(files.dirs, 103));
			expect(db.prepare(`SELECT path FROM series WHERE id = 103`).get()).toEqual({
				path: files.dirs[2]
			});
		} finally {
			files.cleanup();
		}
	});
});

/** The ids of each season's first two episodes, before a merge moves them. */
function episodeIds(): Record<string, number> {
	const row = (seriesId: number, number: number) =>
		(
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? AND episode_number = ?`)
				.get(seriesId, number) as { id: number }
		).id;
	return { s1e1: row(101, 1), s2e1: row(102, 1), s2e2: row(102, 2), s3e1: row(103, 1) };
}

describe('what the show is used for while merged', () => {
	it('carries the log, the queue, the failures and the tracker state to the right series', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// Two finished episodes, one on season 2 and one on season 3, and the
		// show's own close (no entry).
		insert(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 101, ?, 'finish', 1440)`,
			[at(10), e.s2e1]
		);
		insert(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 101, ?, 'finish', 1440)`,
			[at(10), e.s3e1]
		);
		const close = insert(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 101, NULL, 'close', NULL)`,
			[at(10)]
		);
		insert(
			`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
			VALUES (?, 101, 1, 'queued', ?)`,
			[e.s2e1, at(10)]
		);
		// The seed already has a failure for season 3's first episode; writing it
		// while merged is an update to the row the merge moved.
		db.prepare(`UPDATE episode_failures SET tries = 3, last_at = ? WHERE entry_id = ?`).run(
			at(10),
			e.s3e1
		);
		db.prepare(`UPDATE tracker_state SET progress = 9 WHERE series_id = 101`).run();
		insert(
			`INSERT INTO season_tracker_state (series_id, season, part, service, status, progress)
			VALUES (101, 3, 1, 'anilist', 'CURRENT', 5)`,
			[]
		);

		books.ungroupSeasons(101, NOW);

		expect(
			db.prepare(`SELECT entry_id, series_id FROM reading_events ORDER BY entry_id, id`).all()
		).toEqual(
			expect.arrayContaining([
				{ entry_id: e.s2e1, series_id: 102 },
				{ entry_id: e.s3e1, series_id: 103 },
				{ entry_id: null, series_id: 101 }
			])
		);
		expect(db.prepare(`SELECT series_id FROM reading_events WHERE id = ?`).get(close)).toEqual({
			series_id: 101
		});
		expect(
			db.prepare(`SELECT series_id FROM download_queue WHERE entry_id = ?`).get(e.s2e1)
		).toEqual({
			series_id: 102
		});
		expect(
			db.prepare(`SELECT series_id FROM episode_failures WHERE entry_id = ?`).get(e.s3e1)
		).toEqual({ series_id: 103 });
		// The show's own tracker state keeps what was written while merged.
		expect(db.prepare(`SELECT progress FROM tracker_state WHERE series_id = 101`).get()).toEqual({
			progress: 9
		});
		expect(
			db
				.prepare(
					`SELECT series_id, season, progress FROM season_tracker_state WHERE series_id = 103`
				)
				.get()
		).toEqual({ series_id: 103, season: 3, progress: 5 });
	});

	it('sends an episode FOLLOW added to its season, with that season’s numbering', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const url = '/frieren-s3';
		const ask = sourceMangaId('7', url);
		source.lists.set(ask, [{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }]);
		expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
		const added = db
			.prepare(`SELECT id, season FROM entries WHERE episode_number = 9 AND series_id = 101`)
			.get() as { id: number; season: number };
		expect(added.season).toBe(3);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT series_id, season FROM entries WHERE id = ?`).get(added.id)).toEqual({
			series_id: 103,
			season: 3
		});
		// The receiving season put its episodes back in order.
		expect(
			(
				db
					.prepare(`SELECT position FROM entries WHERE series_id = 103 ORDER BY position`)
					.all() as { position: number }[]
			).map((r) => r.position)
		).toEqual([1, 2, 3]);
	});

	it('keeps an added episode through a take-out of another season, renumbered with the show', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const url = '/frieren-s3';
		const ask = sourceMangaId('7', url);
		source.lists.set(ask, [{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }]);
		await checkAnime(101, NOW, db, { queue: false });
		const added = (
			db.prepare(`SELECT id FROM entries WHERE episode_number = 9 AND series_id = 101`).get() as {
				id: number;
			}
		).id;
		books.takeOutSeason(101, 2, NOW);
		// Season 3 is season 2 of the show now, and the episode went with it.
		expect(db.prepare(`SELECT series_id, season FROM entries WHERE id = ?`).get(added)).toEqual({
			series_id: 101,
			season: 2
		});
	});
});

describe('FOLLOW is the last season’s', () => {
	const list = (url: string) => {
		const ask = sourceMangaId('7', url);
		source.lists.set(ask, [{ url: `${url}/ep-3`, name: 'Episode 3', episode_number: 3 }]);
		return ask;
	};

	it('follows the show when the last season is followed, and the undo gives each its own', async () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 103`).run(at(7));
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(7)
		});
		const ask = list('/frieren-s3');
		// Through FOLLOW's own due list, not `checkAnime` directly: the show is
		// due, the last season's source is asked, and its new episode is queued.
		expect(await followAnime(NOW, db)).toEqual({ series: 1, queued: 1 });
		expect(source.asked).toEqual([ask]);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: null
		});
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 103`).get()).toEqual({
			followed_at: at(7)
		});
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 102`).get()).toEqual({
			followed_at: null
		});
	});

	it('does not follow the show when only the first season is followed', async () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 101`).run(at(7));
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: null
		});
		expect(await followAnime(NOW, db)).toEqual({ series: 0, queued: 0 });
		expect(source.asked).toEqual([]);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(7)
		});
	});
});

describe('ids held open across a merge', () => {
	it('keeps absorbed series and Work ids from being reissued, then puts them back', () => {
		const before = db.prepare(`SELECT id FROM works WHERE id = 5`).get();
		expect(before).toEqual({ id: 5 });
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The placeholders are not library rows: the listing counts the show only.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE in_library = 1`).get()).toEqual({
			n: 1
		});
		// A series and a Work made while merged take ids past the reserved ones.
		const newSeries = insert(
			`INSERT INTO series (root_id, title, kind, added_at) VALUES (1, 'A new series', 'anime', ?)`,
			[at(10)]
		);
		const newSeries2 = insert(
			`INSERT INTO series (root_id, title, kind, added_at) VALUES (1, 'A new pair', 'anime', ?)`,
			[at(10)]
		);
		const newWork = insert(
			`INSERT INTO works (name, created_at, order_mode) VALUES ('A new Work', ?, 'hand')`,
			[at(10)]
		);
		// A Work of one cannot exist, so the newcomer holds two series and the
		// placeholder teardown's `series_deleted_ends_work` leaves it alone.
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, 1)`, [
			newWork,
			newSeries
		]);
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, 2)`, [
			newWork,
			newSeries2
		]);
		expect([101, 102, 103]).not.toContain(newSeries);
		expect(newSeries).toBeGreaterThan(103);
		expect(newWork).toBeGreaterThan(5);
		books.ungroupSeasons(101, NOW);
		expect(
			db.prepare(`SELECT id FROM series WHERE id IN (101, 102, 103) ORDER BY id`).all()
		).toEqual([{ id: 101 }, { id: 102 }, { id: 103 }]);
		expect(db.prepare(`SELECT id FROM works WHERE id = 5`).get()).toEqual({ id: 5 });
		// The newcomer is untouched, under its own id.
		expect(db.prepare(`SELECT title FROM series WHERE id = ?`).get(newSeries)).toEqual({
			title: 'A new series'
		});
		expect(db.prepare(`SELECT name FROM works WHERE id = ?`).get(newWork)).toEqual({
			name: 'A new Work'
		});
	});
});

describe('highlights and the walk', () => {
	it('restores a highlight the merge orphaned, and moves one made since', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(
			db.prepare(`SELECT series_id, state, rejoin FROM highlights WHERE entry_id IS NULL`).get()
		).toEqual({ series_id: null, state: 'orphan_series', rejoin: 0 });
		expect(
			db.prepare(`SELECT series_id, state FROM highlights WHERE entry_id IS NOT NULL`).get()
		).toEqual({ series_id: 101, state: 'ok' });
		// A highlight made while merged on season 2's episode follows it back.
		const made = insert(
			`INSERT INTO highlights (kind, series_id, entry_id, origin_key, number, season,
				series_title, series_kind, made_at)
			VALUES ('page', 101, ?, 'aniyomi:7:/frieren', 1, 2, 'Show', 'anime', ?)`,
			[e.s2e1, at(10)]
		);
		books.ungroupSeasons(101, NOW);
		// The seeded orphan is exactly what it was (the round-trip spec dumps
		// every table); the highlight made since follows its episode.
		expect(
			db.prepare(`SELECT series_id, state, rejoin FROM highlights WHERE entry_id IS NULL`).get()
		).toEqual({ series_id: 103, state: 'orphan_entry', rejoin: 1 });
		expect(db.prepare(`SELECT series_id FROM highlights WHERE id = ?`).get(made)).toEqual({
			series_id: 102
		});
	});

	it('walks every table that names a series, including the one with no foreign key', () => {
		const walk = books.seriesChildTables(db);
		expect(walk.filter((t) => t.via === 'column').map((t) => t.table)).toEqual(['highlights']);
		const tables = (
			db
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
				.all() as { name: string }[]
		).map((r) => r.name);
		const withSeriesId = tables
			.filter(
				(name) =>
					name !== 'series' &&
					(db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).some(
						(c) => c.name === 'series_id'
					)
			)
			.sort();
		expect(walk.map((t) => t.table).sort()).toEqual(withSeriesId);
	});
});

describe('the log across a take-out', () => {
	const totals = () => ({
		log: (db.prepare(`SELECT COUNT(*) AS n FROM reading_events`).get() as { n: number }).n,
		queue: (db.prepare(`SELECT COUNT(*) AS n FROM download_queue`).get() as { n: number }).n,
		failures: (db.prepare(`SELECT COUNT(*) AS n FROM episode_failures`).get() as { n: number }).n
	});
	const writeHistory = (e: Record<string, number>) => {
		for (const entry of [e.s1e1, e.s2e1, e.s3e1])
			insert(
				`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, 101, ?, 'finish', 1440)`,
				[at(10), entry]
			);
	};
	const cases: [string, number][] = [
		['the last', 3],
		['the middle', 2],
		['the first', 1]
	];
	for (const [name, season] of cases)
		it(`keeps every row when ${name} is taken out`, () => {
			const e = episodeIds();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			writeHistory(e);
			const before = totals();
			const taken = books.takeOutSeason(101, season, NOW);
			expect(totals()).toEqual(before);
			// The taken season's event went with it, and the others stayed.
			const moved = (
				db
					.prepare(`SELECT series_id FROM reading_events WHERE entry_id = ?`)
					.get(e[`s${season}e1` as 's1e1']) as { series_id: number }
			).series_id;
			expect(moved).toBe(taken);
		});

	it('keeps every row through a first take-out and then a second-to-last', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		writeHistory(e);
		const before = totals();
		books.takeOutSeason(101, 1, NOW);
		expect(totals()).toEqual(before);
		// The show is season 2's row now, and the first season is its own.
		expect(
			db.prepare(`SELECT series_id FROM reading_events WHERE entry_id = ?`).get(e.s3e1)
		).toEqual({ series_id: 102 });
		books.takeOutSeason(102, 2, NOW);
		expect(totals()).toEqual(before);
	});
});

/** A series that is not part of the merge: a Work's outside member, a newcomer. */
function outsider(id: number, title: string, key: string) {
	series({
		id,
		key,
		folder: `Anime/${title}`,
		title,
		rating: 0,
		favourite: 0,
		addedAt: at(1),
		season: 1,
		read: 'none'
	});
}

const workMembers = () =>
	db
		.prepare(`SELECT series_id, position FROM work_series WHERE work_id = 5 ORDER BY position`)
		.all();

describe('a Work with a member outside the merge', () => {
	it('keeps the outside member when the first season is in the Work', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (5, 101, 1), (5, 102, 2), (5, 9, 3)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.ungroupSeasons(101, NOW);
		expect(workMembers()).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 9, position: 3 }
		]);
	});

	it('keeps the outside member when only a later season is in the Work', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (5, 102, 1), (5, 9, 2)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.ungroupSeasons(101, NOW);
		expect(workMembers()).toEqual([
			{ series_id: 102, position: 1 },
			{ series_id: 9, position: 2 }
		]);
	});

	it('keeps the Work’s members and positions through a take-out', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position)
			VALUES (5, 101, 1), (5, 102, 2), (5, 103, 3), (5, 9, 4)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		books.takeOutSeason(101, 3, NOW);
		// The show (seasons 1 and 2) and the taken season keep their places; the
		// outside member never leaves.
		expect(workMembers()).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 103, position: 3 },
			{ series_id: 9, position: 4 }
		]);
	});
});

/** A plan the downloader's arrived hook hands to the importer, for one file. */
function filePlan(
	folder: string,
	seriesId: number,
	season: number,
	episode: number,
	file: string,
	url = `/watch/${seriesId}/${episode}`
): PlannedSeries {
	return {
		originKey: 'aniyomi:7:/frieren',
		source: 'Aniyomi',
		title: "Frieren: Beyond Journey's End",
		kind: 'anime',
		rating: 0,
		favourite: false,
		hidden: false,
		shelves: [],
		tags: [],
		description: '',
		status: '',
		direction: null,
		addedAt: at(1),
		sourceUrl: '',
		path: folder,
		entries: [
			{
				position: episode,
				label: `Ep. ${episode}`,
				title: '',
				sourceUrl: url,
				scanlator: '',
				available: true,
				file,
				bytes: 0,
				pageCount: 0,
				addedAt: at(1),
				readAt: null,
				lastPosition: null,
				lastOpenedAt: null,
				history: null,
				episode: { season, number: episode, note: '', durationS: null, thumbUrl: '' }
			}
		]
	};
}

describe('✕ on a season that was in a Work, then its UNDO', () => {
	/** ✕ on season `n` of the show, then the band's UNDO: S`n` again, in the show. */
	const roundTrip = (n: number) => {
		const taken = books.takeOutSeason(101, n, NOW);
		books.putSeasonBack(101, taken, n, NOW + 1);
		expect(facts.seasonFacts(101, db).map((f) => f.season)).toEqual([1, 2, 3]);
		expect(db.prepare(`SELECT series_id FROM season_merges`).pluck().all()).toEqual([101]);
		return taken;
	};
	const membersOf = (work: number) =>
		db
			.prepare(`SELECT series_id FROM work_series WHERE work_id = ? ORDER BY position`)
			.pluck()
			.all(work);

	it('the seed’s Work, every season of it merged', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		roundTrip(2);
		books.ungroupSeasons(101, NOW);
		expect(membersOf(5)).toEqual([101, 102, 103]);
	});

	it('a Work that holds the show and a member outside the merge', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position)
			VALUES (5, 101, 1), (5, 102, 2), (5, 103, 3), (5, 9, 4)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(membersOf(5)).toEqual([101, 9]);
		roundTrip(3);
		// Back in the show, so out of the Work again, which keeps the show as it had it.
		expect(membersOf(5)).toEqual([101, 9]);
		books.ungroupSeasons(101, NOW);
		expect(membersOf(5)).toEqual([101, 102, 103, 9]);
	});

	it('a Work of the show made while merged, and the season taken out into it', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const made = works.createWork({ seriesIds: [101, 9], name: 'Later', now: NOW + 1 }).work;
		roundTrip(2);
		expect(membersOf(made.id)).toEqual([101, 9]);
	});

	it('a Work that holds one season and a member outside the merge', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (5, 102, 1), (5, 9, 2)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const merged = membersOf(5);
		roundTrip(2);
		expect(membersOf(5)).toEqual(merged);
		books.ungroupSeasons(101, NOW);
		expect(membersOf(5)).toEqual([102, 9]);
	});

	it('refuses the season back from a Work made since around it, the merge’s own ended', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position)
			VALUES (5, 101, 1), (5, 102, 2), (5, 103, 3), (5, 9, 4)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(books.takeOutSeason(101, 3, NOW)).toBe(103);
		works.ungroup(5);
		works.createWork({ seriesIds: [103, 9], name: 'A stranger', now: NOW + 1 });
		expect(() => books.putSeasonBack(101, 103, 3, NOW + 2)).toThrow('is in a Work');
	});

	it('a Work ended while merged', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`DELETE FROM work_series WHERE work_id = 5`).run();
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position)
			VALUES (5, 101, 1), (5, 102, 2), (5, 103, 3), (5, 9, 4)`
		).run();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.ungroup(5);
		roundTrip(2);
		// Nothing to give the season back to: no live Work is made of the ended one.
		expect(
			db.prepare(`SELECT 1 FROM works WHERE id = 5 AND reserve_at IS NULL`).get()
		).toBeUndefined();
	});
});

describe('a file gained while merged', () => {
	const give = () => {
		const root = mkdtempSync(join(tmpdir(), 'seasons-gained-'));
		const dirs = ['One', 'Two', 'Three'].map((name) => {
			const dir = join(root, name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, 'Episode 1.mkv'), name);
			return dir;
		});
		[101, 102, 103].forEach((id, i) => {
			db.prepare(`UPDATE series SET path = ? WHERE id = ?`).run(dirs[i], id);
			db.prepare(`UPDATE anime_series SET folder = ? WHERE series_id = ?`).run(dirs[i], id);
			db.prepare(
				`UPDATE entries SET file = 'Episode 1.mkv', available = 1
				WHERE series_id = ? AND episode_number = 1`
			).run(id);
		});
		return { dirs, cleanup: () => rmSync(root, { recursive: true, force: true }) };
	};
	const entryOf = (seriesId: number, number = 1) =>
		(
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? AND episode_number = ?`)
				.get(seriesId, number) as { id: number }
		).id;
	const write = (
		folder: string,
		seriesId: number,
		season: number,
		file: string,
		number = 1,
		url?: string
	) => {
		writeFileSync(join(folder, file), 'x');
		return writeSeries(
			filePlan(folder, seriesId, season, number, file, url),
			{ rootId: 1, jobId: null, now: NOW, markMissing: false },
			db
		);
	};

	it('keeps a later season’s new file after an undo, on its own series', () => {
		const files = give();
		const e = entryOf(102);
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[1], 102, 2, 'Episode 2.mkv');
			// While merged it is named from the show's folder.
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(e)).toEqual({
				file: '../Two/Episode 2.mkv'
			});
			books.ungroupSeasons(101, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 2.mkv'));
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(e)).toEqual({
				file: 'Episode 2.mkv'
			});
		} finally {
			files.cleanup();
		}
	});

	it('keeps the first season’s new file after an undo', () => {
		const files = give();
		const e = entryOf(101);
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[0], 101, 1, 'Episode 3.mkv');
			books.ungroupSeasons(101, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[0], 'Episode 3.mkv'));
		} finally {
			files.cleanup();
		}
	});

	it('keeps a later season’s new file through a take-out', () => {
		const files = give();
		const e = entryOf(102);
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[1], 102, 2, 'Episode 2.mkv');
			books.takeOutSeason(101, 2, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 2.mkv'));
		} finally {
			files.cleanup();
		}
	});

	it('keeps the first season’s new file through a take-out', () => {
		const files = give();
		const e = entryOf(101);
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[0], 101, 1, 'Episode 3.mkv');
			books.takeOutSeason(101, 1, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[0], 'Episode 3.mkv'));
		} finally {
			files.cleanup();
		}
	});

	it('gives a season with no folder one of its own, so its file survives the undo', () => {
		// Every season streams, so the merge leaves the show with no folder.
		db.prepare(`UPDATE series SET path = '' WHERE id IN (101, 102, 103)`).run();
		const e = entryOf(102);
		const root = mkdtempSync(join(tmpdir(), 'seasons-first-'));
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			expect(db.prepare(`SELECT path FROM series WHERE id = 101`).get()).toEqual({ path: '' });
			// The download's arrived hook gives the show the folder it downloaded
			// into, because the show had none.
			write(root, 102, 2, 'Episode 1.mkv');
			expect(db.prepare(`SELECT path FROM series WHERE id = 101`).get()).toEqual({ path: root });
			expect(episodeFile(e)).toBe(join(root, 'Episode 1.mkv'));
			books.ungroupSeasons(101, NOW);
			// The season had no folder at merge, so it takes the file's own
			// directory rather than dropping the file.
			expect(db.prepare(`SELECT path FROM series WHERE id = 102`).get()).toEqual({ path: root });
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(e)).toEqual({
				file: 'Episode 1.mkv',
				available: 1
			});
			expect(episodeFile(e)).toBe(join(root, 'Episode 1.mkv'));
			// The first season's own empty path is the journal's, not the show's.
			expect(db.prepare(`SELECT path FROM series WHERE id = 101`).get()).toEqual({ path: '' });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('gives a season with no folder one on a take-out, so its file survives', () => {
		db.prepare(`UPDATE series SET path = '' WHERE id IN (101, 102, 103)`).run();
		const e = entryOf(102);
		const root = mkdtempSync(join(tmpdir(), 'seasons-first-'));
		try {
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(root, 102, 2, 'Episode 1.mkv');
			expect(episodeFile(e)).toBe(join(root, 'Episode 1.mkv'));
			books.takeOutSeason(101, 2, NOW);
			expect(db.prepare(`SELECT path FROM series WHERE id = 102`).get()).toEqual({ path: root });
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(e)).toEqual({
				file: 'Episode 1.mkv',
				available: 1
			});
			expect(episodeFile(e)).toBe(join(root, 'Episode 1.mkv'));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('keeps a streaming season’s file beside a season with a folder', () => {
		const files = give();
		const e = entryOf(102);
		try {
			// Season 2 streams: no folder and no files, while 1 and 3 have both.
			db.prepare(`UPDATE series SET path = '' WHERE id = 102`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 102`).run();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[1], 102, 2, 'Episode 1.mkv');
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 1.mkv'));
			books.ungroupSeasons(101, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 1.mkv'));
			expect(db.prepare(`SELECT path FROM series WHERE id = 102`).get()).toEqual({
				path: files.dirs[1]
			});
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(e)).toEqual({
				file: 'Episode 1.mkv',
				available: 1
			});
		} finally {
			files.cleanup();
		}
	});

	it('keeps a streaming season’s file beside a folder through a take-out', () => {
		const files = give();
		const e = entryOf(102);
		try {
			db.prepare(`UPDATE series SET path = '' WHERE id = 102`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 102`).run();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			write(files.dirs[1], 102, 2, 'Episode 1.mkv');
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 1.mkv'));
			books.takeOutSeason(101, 2, NOW);
			expect(episodeFile(e)).toBe(join(files.dirs[1], 'Episode 1.mkv'));
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(e)).toEqual({
				file: 'Episode 1.mkv',
				available: 1
			});
		} finally {
			files.cleanup();
		}
	});

	it('names an added episode, and its available, on a season with no folder', async () => {
		const files = give();
		try {
			db.prepare(`UPDATE series SET path = '' WHERE id = 102`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 102`).run();
			books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
			const url = '/frieren-s2';
			const ask = sourceMangaId('7', url);
			source.lists.set(ask, [{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }]);
			expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
			const added = (
				db.prepare(`SELECT id FROM entries WHERE episode_number = 9 AND series_id = 101`).get() as {
					id: number;
				}
			).id;
			write(files.dirs[1], 101, 2, 'Episode 9.mkv', 9, `${url}/ep-9`);
			expect(db.prepare(`SELECT file, available FROM entries WHERE id = ?`).get(added)).toEqual({
				file: '../Two/Episode 9.mkv',
				available: 1
			});
			books.ungroupSeasons(101, NOW);
			expect(
				db.prepare(`SELECT series_id, file, available FROM entries WHERE id = ?`).get(added)
			).toEqual({ series_id: 102, file: 'Episode 9.mkv', available: 1 });
			expect(episodeFile(added)).toBe(join(files.dirs[1], 'Episode 9.mkv'));
		} finally {
			files.cleanup();
		}
	});

	it('names an added episode, and its available, on a taken-out season with no folder', async () => {
		const files = give();
		try {
			db.prepare(`UPDATE series SET path = '' WHERE id = 103`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 103`).run();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			const url = '/frieren-s3';
			const ask = sourceMangaId('7', url);
			source.lists.set(ask, [{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }]);
			expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
			const added = (
				db.prepare(`SELECT id FROM entries WHERE episode_number = 9 AND series_id = 101`).get() as {
					id: number;
				}
			).id;
			write(files.dirs[2], 101, 3, 'Episode 9.mkv', 9, `${url}/ep-9`);
			expect(db.prepare(`SELECT file FROM entries WHERE id = ?`).get(added)).toEqual({
				file: '../Three/Episode 9.mkv'
			});
			books.takeOutSeason(101, 3, NOW);
			expect(
				db.prepare(`SELECT series_id, file, available FROM entries WHERE id = ?`).get(added)
			).toEqual({ series_id: 103, file: 'Episode 9.mkv', available: 1 });
			expect(episodeFile(added)).toBe(join(files.dirs[2], 'Episode 9.mkv'));
		} finally {
			files.cleanup();
		}
	});

	it('gives a taken-out season that streamed when merged the season’s folder, its files named under it', async () => {
		const files = give();
		const root = dirname(files.dirs[0]);
		try {
			// The third season streamed: no folder, no file, no anime_series row.
			db.prepare(`UPDATE series SET path = '' WHERE id = 103`).run();
			db.prepare(`DELETE FROM anime_series WHERE series_id = 103`).run();
			db.prepare(`UPDATE entries SET file = '', available = 0 WHERE series_id = 103`).run();
			books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
			// While merged the downloader gave the season a folder of its own, as
			// the library names one, and wrote an episode into its Season 03.
			db.prepare(
				`UPDATE series_season_facts SET folder = 'Anime/Frieren S3' WHERE series_id = 101 AND season = 3`
			).run();
			const url = '/frieren-s3';
			source.lists.set(sourceMangaId('7', url), [
				{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }
			]);
			expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
			const added = (
				db.prepare(`SELECT id FROM entries WHERE episode_number = 9 AND series_id = 101`).get() as {
					id: number;
				}
			).id;
			const onDisk = join(root, 'Anime', 'Frieren S3', 'Season 03', 'Episode 9.mkv');
			mkdirSync(dirname(onDisk), { recursive: true });
			writeFileSync(onDisk, 'x');
			db.prepare(`UPDATE entries SET file = ?, available = 1 WHERE id = ?`).run(
				relative(files.dirs[0], onDisk),
				added
			);

			books.takeOutSeason(101, 3, NOW);
			expect(db.prepare(`SELECT path FROM series WHERE id = 103`).get()).toEqual({
				path: join(root, 'Anime', 'Frieren S3')
			});
			expect(db.prepare(`SELECT folder FROM anime_series WHERE series_id = 103`).get()).toEqual({
				folder: 'Anime/Frieren S3'
			});
			expect(
				db.prepare(`SELECT series_id, file, available FROM entries WHERE id = ?`).get(added)
			).toEqual({ series_id: 103, file: 'Season 03/Episode 9.mkv', available: 1 });
			expect(episodeFile(added)).toBe(onDisk);
		} finally {
			files.cleanup();
		}
	});
});

describe('a finished download is not queued again', () => {
	it('does not put back a queue row a finished download removed', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM download_queue`).get()).toEqual({ n: 1 });
		// The queue's own writer removes the row (`dequeue`, the same DELETE the
		// downloader's end runs; that end needs ffmpeg, an engine and a loopback,
		// so it cannot run in a db spec).
		dequeue([e.s3e1], db);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM download_queue`).get()).toEqual({ n: 0 });
	});

	it('does not put back a failure that was cleared', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM episode_failures`).get()).toEqual({ n: 1 });
		// The only writer that clears a failure is a MOVE's `clearFailures`
		// (move.ts), which needs a candidate from the network and cannot run in a
		// db spec; the removal is the statement that writer runs.
		db.prepare(`DELETE FROM episode_failures WHERE entry_id = ?`).run(e.s3e1);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM episode_failures`).get()).toEqual({ n: 0 });
	});
});

describe('a Work id held across a take-out', () => {
	it('does not hand the ended Work’s id to a new Work', () => {
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		outsider(10, 'A Second Movie', 'aniyomi:7:/movie-2');
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(books.takeOutSeason(101, 3, NOW)).toBe(103);
		// The Work the merge ended still holds its id, reserved for the undo.
		expect(db.prepare(`SELECT id FROM works WHERE id = 5`).get()).toEqual({ id: 5 });
		expect(
			db.prepare(`SELECT 1 FROM season_reservations WHERE kind = 'works' AND id = 5`).get()
		).toBeTruthy();
		const newWork = insert(
			`INSERT INTO works (name, created_at, order_mode) VALUES ('Unrelated', ?, 'hand')`,
			[at(10)]
		);
		expect(newWork).toBeGreaterThan(5);
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, 9, 1)`, [newWork]);
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, 10, 2)`, [newWork]);
		books.ungroupSeasons(101, NOW);
		// Work 5 is the merge’s again; the newcomer is untouched.
		expect(
			db.prepare(`SELECT series_id FROM work_series WHERE work_id = 5 ORDER BY position`).all()
		).toEqual([{ series_id: 101 }, { series_id: 102 }, { series_id: 103 }]);
		expect(
			db
				.prepare(`SELECT series_id FROM work_series WHERE work_id = ? ORDER BY position`)
				.all(newWork)
		).toEqual([{ series_id: 9 }, { series_id: 10 }]);
	});
});

describe('a Work id reissued while merged', () => {
	const setup = () => {
		const folk: [number, string, string][] = [
			[9, 'A Movie', 'aniyomi:7:/movie'],
			[10, 'A Second Movie', 'aniyomi:7:/movie-2'],
			[11, 'A Short', 'aniyomi:7:/short'],
			[20, 'A Newcomer', 'aniyomi:7:/newcomer'],
			[21, 'Another Newcomer', 'aniyomi:7:/newcomer-2']
		];
		for (const [id, title, key] of folk) outsider(id, title, key);
		db.exec(`DELETE FROM works; DELETE FROM works_ended;`);
		const older = works.createWork({ seriesIds: [9, 10], name: 'Older', now: at(5) });
		const run = works.createWork({ seriesIds: [101, 102, 11], name: 'Run', now: at(6) });
		return { older: older.work.id, run: run.work.id };
	};

	it('does not put a Work ended while merged onto the stranger that took its id', () => {
		const { run } = setup();
		expect(run).toBe(2);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		// Its outside member keeps it live through the merge.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM work_series WHERE work_id = ?`).get(run)).toEqual({
			n: 2
		});
		works.ungroup(run);
		const newcomer = works.createWork({ seriesIds: [20, 21], name: 'Unrelated', now: at(10) });
		expect(newcomer.work.id).toBe(run);
		books.ungroupSeasons(101, NOW);
		// The newcomer is untouched, and the journal's Work is gone with its id.
		expect(db.prepare(`SELECT name FROM works WHERE id = ?`).get(run)).toEqual({
			name: 'Unrelated'
		});
		expect(
			db.prepare(`SELECT series_id FROM work_series WHERE work_id = ? ORDER BY position`).all(run)
		).toEqual([{ series_id: 20 }, { series_id: 21 }]);
	});

	it('does not put it back through a take-out that left the Work short of members', () => {
		const { run } = setup();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.takeOut(run, 11);
		expect(db.prepare(`SELECT 1 FROM works WHERE id = ?`).get(run)).toBeUndefined();
		const newcomer = works.createWork({ seriesIds: [20, 21], name: 'Unrelated', now: at(10) });
		expect(newcomer.work.id).toBe(run);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT name FROM works WHERE id = ?`).get(run)).toEqual({
			name: 'Unrelated'
		});
		expect(
			db.prepare(`SELECT series_id FROM work_series WHERE work_id = ? ORDER BY position`).all(run)
		).toEqual([{ series_id: 20 }, { series_id: 21 }]);
	});
});

describe('a hide made while merged', () => {
	const state = (id: number) =>
		db.prepare(`SELECT hidden, public FROM series WHERE id = ?`).get(id);

	it('keeps the hide on every season through the undo', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(library.setHidden([101], true)).toBe(1);
		books.ungroupSeasons(101, NOW);
		for (const id of [101, 102, 103]) expect(state(id)).toEqual({ hidden: 1, public: 0 });
	});

	it('keeps the hide on the season taken out, and on the show', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		library.setHidden([101], true);
		books.takeOutSeason(101, 3, NOW);
		expect(state(103)).toEqual({ hidden: 1, public: 0 });
		expect(state(101)).toEqual({ hidden: 1, public: 0 });
		books.ungroupSeasons(101, NOW);
		for (const id of [101, 102, 103]) expect(state(id)).toEqual({ hidden: 1, public: 0 });
	});

	it('keeps the hide through a first-season take-out', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		library.setHidden([101], true);
		books.takeOutSeason(101, 1, NOW);
		for (const id of [101, 102, 103]) expect(state(id)).toEqual({ hidden: 1, public: 0 });
	});

	it('keeps an unhide made while merged, with public following the root', () => {
		db.prepare(`UPDATE roots SET hidden = 1 WHERE id = 1`).run();
		library.setHidden([101, 102, 103], true);
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		library.setHidden([101], false);
		books.ungroupSeasons(101, NOW);
		for (const id of [101, 102, 103]) expect(state(id)).toEqual({ hidden: 0, public: 1 });
	});

	// The show handed on to a season that joined later (a take-out's UNDO, or
	// ADD TO A SHOW): that season's own snapshot is no picture of the show at
	// merge time, so the merge-time seasons must not be compared with it.
	const hidden = () =>
		db.prepare(`SELECT id, hidden FROM series WHERE id IN (101, 102, 103) ORDER BY id`).all();
	const handedToPutBack = (unhide: boolean) => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		library.setHidden([101], true);
		books.takeOutSeason(101, 2, NOW);
		books.putSeasonBack(101, 102, 2, NOW + 1);
		books.takeOutSeason(101, 1, NOW + 2); // the show is 102 now
		if (unhide) library.setHidden([102], false);
		books.ungroupSeasons(102, NOW);
	};
	const handedToAppended = (unhide: boolean) => {
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		library.setHidden([101], true);
		library.setHidden([103], true);
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		books.renumberSeasons(101, [1, 3, 2], NOW);
		books.takeOutSeason(101, 1, NOW); // the show is 103 now
		if (unhide) library.setHidden([103], false);
		books.ungroupSeasons(103, NOW);
	};
	const all = (h: number) => [101, 102, 103].map((id) => ({ id, hidden: h }));

	it('a hide made while merged reaches a merge-time season after the show passes to a put-back one', () => {
		handedToPutBack(false);
		expect(hidden()).toEqual(all(1));
	});

	it('a hide made while merged reaches a merge-time season after the show passes to an appended one', () => {
		handedToAppended(false);
		expect(hidden()).toEqual(all(1));
	});

	it('an unhide after the show passes to a put-back season brings every season out shown', () => {
		handedToPutBack(true);
		// S1 left the show hidden before the unhide: a series of its own since.
		expect(hidden()).toEqual([{ id: 101, hidden: 1 }, ...all(0).slice(1)]);
	});

	it('an unhide after the show passes to an appended season brings every season out shown', () => {
		handedToAppended(true);
		// S1 left the show hidden before the unhide: a series of its own since.
		expect(hidden()).toEqual([{ id: 101, hidden: 1 }, ...all(0).slice(1)]);
	});

	/**
	 * A journal as `mergeSeasons` wrote it before the hide state was kept on it
	 * (the base's, since the merge landed): no hide field at all.
	 */
	const asBefore = (show = 101) => {
		const row = db.prepare(`SELECT facts FROM season_merges WHERE series_id = ?`).get(show) as {
			facts: string;
		};
		const facts = JSON.parse(row.facts) as Record<string, unknown>;
		expect(facts.hiddenInEffect).toBeDefined();
		delete facts.hiddenInEffect;
		db.prepare(`UPDATE season_merges SET facts = ? WHERE series_id = ?`).run(
			JSON.stringify(facts),
			show
		);
	};
	const putBackThenHandOn = () => {
		books.takeOutSeason(101, 2, NOW);
		books.putSeasonBack(101, 102, 2, NOW + 1);
		books.takeOutSeason(101, 1, NOW + 2); // the show is 102 now
		books.ungroupSeasons(102, NOW);
	};

	it('a journal from before the hide state was kept: a hide made while merged still reaches all', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		asBefore();
		library.setHidden([101], true);
		putBackThenHandOn();
		expect(hidden()).toEqual(all(1));
	});

	it('a journal from before the hide state was kept: a show hidden when merged and shown since comes out shown', () => {
		library.setHidden([101, 102, 103], true);
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		asBefore();
		library.setHidden([101], false);
		putBackThenHandOn();
		expect(hidden()).toEqual(all(0));
	});

	// Seasons hidden in effect merge whatever their own flags say: in a hidden
	// root, one hidden by HIDE (hidden=1) and one hidden only by its root
	// (hidden=0, public=0) are alike to the merge. The baseline is that shared
	// effective state, so a show passing to a season whose flag differs is no
	// HIDE or UNHIDE.
	const HID = { hidden: 1, public: 0 };
	const BY_ROOT = { hidden: 0, public: 0 };
	const SHOWN = { hidden: 0, public: 1 };
	const mixedInHiddenRoot = (...byRoot: number[]) => {
		db.prepare(`UPDATE roots SET hidden = 1 WHERE id = 1`).run();
		db.prepare(`UPDATE series SET hidden = 1, public = 0 WHERE root_id = 1`).run();
		for (const id of byRoot)
			db.prepare(`UPDATE series SET hidden = 0, public = 0 WHERE id = ?`).run(id);
	};

	it('mixed flags in a hidden root: a first-season take-out and UNGROUP leave every season hidden', () => {
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.takeOutSeason(101, 1, NOW); // the show is 102 now
		books.ungroupSeasons(102, NOW);
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(BY_ROOT);
		expect(state(103)).toEqual(HID);
	});

	it('mixed flags in a hidden root: a later season taken out of the handed-on show comes out hidden', () => {
		// A season in a Work is no newcomer, and the put-back is an append.
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.takeOutSeason(101, 1, NOW); // the show is 102 now, of two
		books.putSeasonBack(102, 101, 1, NOW + 1); // of three again, 101 as S1
		expect(books.showSeasons(102).map((s) => s.seriesId)).toEqual([101, 102, 103]);
		books.takeOutSeason(102, 3, NOW + 2); // not the show's row: the idx > 0 path
		expect(state(103)).toEqual(HID);
		books.ungroupSeasons(102, NOW);
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(BY_ROOT);
	});

	it('mixed flags in a hidden root: an UNHIDE on a show whose own flag was already 0 still reaches every season', () => {
		// The show's raw flag is 0 before and after the UNHIDE (only `public`
		// moves), so the hide state that changed is the effective one.
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [102, 101, 103], name: 'One Show', now: NOW });
		expect(library.setHidden([102], false)).toBe(1);
		books.ungroupSeasons(102, NOW);
		for (const id of [101, 102, 103]) expect(state(id)).toEqual(SHOWN);
	});

	it('mixed flags in a hidden root: an UNHIDE after a first-season take-out reaches the seasons still in the show', () => {
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.takeOutSeason(101, 1, NOW); // the show is 102 now
		library.setHidden([102], false);
		books.ungroupSeasons(102, NOW);
		// S1 left the show hidden, before the unhide: a series of its own since.
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(SHOWN);
		expect(state(103)).toEqual(SHOWN);
	});

	it('mixed flags in a hidden root: a season appended with another flag than the show’s comes out hidden from its UNDO and the UNGROUP', () => {
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		fourth();
		mixedInHiddenRoot(102, 103, 104);
		books.mergeSeasons({ seriesIds: [101, 102, 104], name: 'One Show', now: NOW });
		// 103's flag is 0 where the show's (101) is 1; both are hidden in effect.
		const added = books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW + 1 });
		books.takeOutSeason(101, 1, NOW + 2); // the show is 102 now, its own flag 0
		expect(books.undoAppend(102, added.at, NOW + 3)).toEqual([103]);
		expect(state(103)).toEqual(BY_ROOT);
		books.ungroupSeasons(102, NOW);
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(BY_ROOT);
		expect(state(104)).toEqual(BY_ROOT);
	});

	it('a journal from before the hide state was kept, mixed flags in a hidden root: nothing comes out visible', () => {
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		asBefore();
		books.takeOutSeason(101, 1, NOW); // the show is 102 now
		books.ungroupSeasons(102, NOW);
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(BY_ROOT);
		expect(state(103)).toEqual(HID);
	});

	it('a journal from before the hide state was kept: a show hidden only by its root is hidden, so UNGROUP shows nothing', () => {
		// The fallback reads the first season's own flag with its root's: the
		// flag alone (0) would make the merge look visible and the UNGROUP
		// apply the show's 0, which in a hidden root makes a series public.
		mixedInHiddenRoot(102);
		books.mergeSeasons({ seriesIds: [102, 101, 103], name: 'One Show', now: NOW });
		asBefore(102);
		books.ungroupSeasons(102, NOW);
		expect(state(101)).toEqual(HID);
		expect(state(102)).toEqual(BY_ROOT);
		expect(state(103)).toEqual(HID);
	});
});

describe('a journal row whose entry is gone', () => {
	it('restores a log row without its entry instead of failing the undo', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const partly = (
			db
				.prepare(
					`SELECT id FROM entries WHERE series_id = 101 AND season = 2 AND episode_number = 2`
				)
				.get() as { id: number }
		).id;
		// No anime action deletes an episode (?/deleteBook's sheet is the
		// books'), so a direct DELETE makes this state, and the foreign key
		// nulls the live log row's reference.
		db.prepare(`DELETE FROM entries WHERE id = ?`).run(partly);
		expect(() => books.ungroupSeasons(101, NOW)).not.toThrow();
		expect(
			db
				.prepare(`SELECT entry_id FROM reading_events WHERE series_id = 102 AND kind = 'page'`)
				.all()
		).toEqual([{ entry_id: null }]);
	});
});

describe('a flat list and an episode added while merged', () => {
	const listOf = (url: string) => {
		const ask = sourceMangaId('7', url);
		source.lists.set(ask, [{ url: `${url}/ep-9`, name: 'Episode 9', episode_number: 9 }]);
		return ask;
	};

	it('sends an episode FOLLOW added to a flat list back without a season', async () => {
		db.prepare(`UPDATE entries SET season = NULL WHERE series_id = 102`).run();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		listOf('/frieren-s2');
		expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
		const added = db
			.prepare(`SELECT id, season FROM entries WHERE episode_number = 9 AND series_id = 101`)
			.get() as { id: number; season: number };
		expect(added.season).toBe(2);
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT series_id, season FROM entries WHERE id = ?`).get(added.id)).toEqual({
			series_id: 102,
			season: null
		});
		// The receiving flat list is in order again.
		expect(
			(
				db
					.prepare(`SELECT position FROM entries WHERE series_id = 102 ORDER BY position`)
					.all() as { position: number }[]
			).map((r) => r.position)
		).toEqual([1, 2, 3]);
	});

	it('sends an episode added while merged out with a flat-list season on a take-out', async () => {
		db.prepare(`UPDATE entries SET season = NULL WHERE series_id = 102`).run();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		listOf('/frieren-s2');
		expect(await checkAnime(101, NOW, db, { queue: false })).toEqual({ added: 1, queued: 0 });
		const added = (
			db.prepare(`SELECT id FROM entries WHERE episode_number = 9 AND series_id = 101`).get() as {
				id: number;
			}
		).id;
		// Two seasons: taking either out restores both, and the flat list's
		// episode is back with no season.
		books.takeOutSeason(101, 2, NOW);
		expect(db.prepare(`SELECT series_id, season FROM entries WHERE id = ?`).get(added)).toEqual({
			series_id: 102,
			season: null
		});
	});
});

/**
 * Every Work, its moment and each member's place: what the undo reads and
 * writes (the user-action table). A `LEFT JOIN` so a Work with no
 * members shows as one row, which is a state the undo must never leave.
 */
function workTable() {
	return db
		.prepare(
			`SELECT w.id AS work_id, w.name, w.created_at AS made, ws.series_id, ws.position
			FROM works w LEFT JOIN work_series ws ON ws.work_id = w.id
			ORDER BY w.id, ws.position, ws.series_id`
		)
		.all();
}

const membersOfWork = (workId: number) =>
	db
		.prepare(`SELECT series_id, position FROM work_series WHERE work_id = ? ORDER BY position`)
		.all(workId);

/** A series' own row, the columns a user action writes. */
function seriesRowOf(id: number) {
	return db
		.prepare(
			`SELECT id, title, rating, favourite, hidden, public, path, followed_at
			FROM series WHERE id = ?`
		)
		.get(id) as Record<string, unknown> | undefined;
}

const titlesOf = () =>
	db.prepare(`SELECT id, title FROM series WHERE id IN (101, 102, 103) ORDER BY id`).all();

/**
 * Two Works with an outside member each: Work 1 "Older" of two films, Work 2
 * "Run" of the first two seasons and a third series that is not part of the
 * merge.
 */
function twoWorks() {
	const folk: [number, string, string][] = [
		[9, 'A Movie', 'aniyomi:7:/movie'],
		[10, 'A Second Movie', 'aniyomi:7:/movie-2'],
		[11, 'A Short', 'aniyomi:7:/short'],
		[20, 'A Newcomer', 'aniyomi:7:/newcomer'],
		[21, 'Another Newcomer', 'aniyomi:7:/newcomer-2']
	];
	for (const [id, title, key] of folk) outsider(id, title, key);
	db.exec(`DELETE FROM works; DELETE FROM works_ended;`);
	const older = works.createWork({ seriesIds: [9, 10], name: 'Older', now: at(5) });
	const run = works.createWork({ seriesIds: [101, 102, 11], name: 'Run', now: at(6) });
	return { older: older.work.id, run: run.work.id, made: run.work.createdAt };
}

describe('a Work renamed while merged', () => {
	it('puts the absorbed season back into the Work the user renamed', () => {
		const { run, made } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.rename(run, 'Run, renamed', made);
		books.ungroupSeasons(101, NOW);
		// The name the user gave it while merged is theirs; the membership the
		// journal holds is the merge's.
		expect(db.prepare(`SELECT name FROM works WHERE id = ?`).get(run)).toEqual({
			name: 'Run, renamed'
		});
		expect(workTable()).toEqual([
			{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
			{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 },
			{ work_id: 2, name: 'Run, renamed', made: made, series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run, renamed', made: made, series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run, renamed', made: made, series_id: 11, position: 3 }
		]);
		expect(seriesRowOf(102)).toMatchObject({
			title: "Frieren: Beyond Journey's End Season 2",
			path: ''
		});
	});
});

describe('a season taken out after its Work was reissued', () => {
	it('does not put the taken season into the stranger that took the Work id', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.ungroup(run);
		const newcomer = works.createWork({ seriesIds: [20, 21], name: 'Unrelated', now: at(10) });
		expect(newcomer.work.id).toBe(run);
		expect(books.takeOutSeason(101, 2, NOW)).toBe(102);
		// The newcomer keeps exactly its own members and places.
		expect(membersOfWork(run)).toEqual([
			{ series_id: 20, position: 1 },
			{ series_id: 21, position: 2 }
		]);
		expect(db.prepare(`SELECT name FROM works WHERE id = ?`).get(run)).toEqual({
			name: 'Unrelated'
		});
		// The taken season is a series of its own again, with its own row.
		expect(seriesRowOf(102)).toMatchObject({
			title: "Frieren: Beyond Journey's End Season 2",
			path: ''
		});
		expect(db.prepare(`SELECT COUNT(*) AS n FROM work_series WHERE series_id = 102`).get()).toEqual(
			{
				n: 0
			}
		);
	});
});

describe('the user-action table', () => {
	it('puts a Work’s order back when the user reordered it while merged', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 11, position: 3 }
		]);
		works.reorder(run, [11, 101]);
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 }
		]);
	});

	it('leaves the show in the Work the user added it to while merged', () => {
		const { older, run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.addSeries(older, 101);
		// The add ended Work 2, and the outside member went with it.
		expect(db.prepare(`SELECT 1 FROM works WHERE id = ?`).get(run)).toBeUndefined();
		books.ungroupSeasons(101, NOW);
		// The user's add is theirs; the journal's Work comes back with the
		// members the user left it.
		expect(membersOfWork(run)).toEqual([
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 }
		]);
		expect(membersOfWork(older)).toEqual([
			{ series_id: 9, position: 1 },
			{ series_id: 10, position: 2 },
			{ series_id: 101, position: 3 }
		]);
	});

	it('puts the show back in its Work when the user took it out while merged', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.takeOut(run, 101);
		expect(db.prepare(`SELECT 1 FROM works WHERE id = ?`).get(run)).toBeUndefined();
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 }
		]);
	});

	it('puts the show back whole-hidden when the user took it out and hid it', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.takeOutAndHide([101]);
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 }
		]);
		// A Work is hidden whole: the outside member cannot be left visible
		// among the seasons the user hid.
		for (const id of [101, 102, 11]) expect(seriesRowOf(id)).toMatchObject({ hidden: 1 });
	});

	it('puts a Work’s rating back when the user rated it while merged', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		// The Work's parts must agree before it can be rated whole.
		library.setRating([11], 9);
		works.setWorkRating(run, 3);
		books.ungroupSeasons(101, NOW);
		expect(seriesRowOf(101)).toMatchObject({ rating: 6 });
		expect(seriesRowOf(102)).toMatchObject({ rating: 9 });
	});

	it('puts a Work’s FAV back when the user set it while merged', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		library.setFavourite([11], true);
		works.setWorkFavourite(run, false);
		books.ungroupSeasons(101, NOW);
		expect(seriesRowOf(101)).toMatchObject({ favourite: 0 });
		expect(seriesRowOf(102)).toMatchObject({ favourite: 1 });
	});

	it('keeps a Work hidden whole through the undo', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.hideWork(run, true);
		books.ungroupSeasons(101, NOW);
		for (const id of [101, 102, 11]) expect(seriesRowOf(id)).toMatchObject({ hidden: 1 });
	});

	it('keeps a Work shown whole through the undo', () => {
		const { run } = twoWorks();
		library.setHidden([9, 10, 101, 102, 11], true);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.hideWork(run, false);
		books.ungroupSeasons(101, NOW);
		for (const id of [101, 102, 11]) expect(seriesRowOf(id)).toMatchObject({ hidden: 0 });
	});

	it('drops a rename of the show, as the journal’s title wins', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		const show = readFacts(101)!;
		saveSeries(101, { title: { was: openedWith(show, 'title'), to: 'A New Name' } }, true);
		books.ungroupSeasons(101, NOW);
		expect(titlesOf()).toEqual([
			{ id: 101, title: "Frieren: Beyond Journey's End" },
			{ id: 102, title: "Frieren: Beyond Journey's End Season 2" },
			{ id: 103, title: "Frieren: Beyond Journey's End Season 3" }
		]);
	});

	it('drops a rating and a FAV of the show, as the journal’s win', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		library.setRating([101], 3);
		library.setFavourite([101], false);
		books.ungroupSeasons(101, NOW);
		expect(seriesRowOf(101)).toMatchObject({ rating: 6, favourite: 0 });
		expect(seriesRowOf(102)).toMatchObject({ rating: 9, favourite: 1 });
		expect(seriesRowOf(103)).toMatchObject({ rating: 7, favourite: 0 });
	});

	it('drops a tag and a shelf of the show, as the journal’s win', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		seriesDoors.addTag(101, { namespace: 'genre', value: 'isekai' });
		library.setInCollection([101], 1, true);
		books.ungroupSeasons(101, NOW);
		expect(
			db
				.prepare(
					`SELECT st.series_id, t.namespace, t.value FROM series_tags st
					JOIN tags t ON t.id = st.tag_id ORDER BY st.series_id, t.value`
				)
				.all()
		).toEqual([
			{ series_id: 101, namespace: 'genre', value: 'fantasy' },
			{ series_id: 102, namespace: 'studio', value: 'Madhouse' },
			{ series_id: 103, namespace: 'genre', value: 'fantasy' }
		]);
		expect(db.prepare(`SELECT series_id FROM collection_series ORDER BY series_id`).all()).toEqual([
			{ series_id: 102 },
			{ series_id: 103 }
		]);
	});

	it('keeps a MARK READ THROUGH made while merged on its own season', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		seriesDoors.markReadThrough(101, e.s2e2, at(10));
		books.ungroupSeasons(101, NOW);
		expect(db.prepare(`SELECT series_id, read_at FROM entries WHERE id = ?`).get(e.s2e2)).toEqual({
			series_id: 102,
			read_at: at(10)
		});
		// The log rides with the entry's season.
		expect(
			db
				.prepare(`SELECT series_id FROM reading_events WHERE entry_id = ? AND kind = 'mark_read'`)
				.all(e.s2e2)
		).toEqual([{ series_id: 102 }]);
	});

	it('keeps a reading event made while merged on its own season', () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		seriesDoors.recordReading({
			seriesId: 101,
			entryId: e.s3e1,
			kind: 'page',
			page: 300,
			now: at(10)
		});
		books.ungroupSeasons(101, NOW);
		expect(
			db
				.prepare(`SELECT series_id, page FROM reading_events WHERE entry_id = ? AND kind = 'page'`)
				.all(e.s3e1)
		).toEqual([{ series_id: 103, page: 300 }]);
		expect(
			db.prepare(`SELECT series_id, last_position FROM entries WHERE id = ?`).get(e.s3e1)
		).toEqual({
			series_id: 103,
			last_position: 300
		});
	});

	it('deletes the show and the ids it held, with no journal left to undo', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The series screen's DELETE: the journal cascades with the show, and the
		// reservations' trigger takes the placeholders away. There is nothing
		// left to undo, which is what DELETE says.
		await deleteSeries([101], true, { now: NOW });
		expect(
			db.prepare(`SELECT id FROM series WHERE id IN (101, 102, 103) ORDER BY id`).all()
		).toEqual([]);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get()).toEqual({ n: 0 });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM season_reservations`).get()).toEqual({ n: 0 });
	});

	it('buries every season’s own key with the show, so no scan of a season brings it back', async () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		await deleteSeries([101], true, { now: NOW });
		expect(
			db
				.prepare(
					`SELECT key FROM tombstones WHERE scope = '' AND key LIKE 'aniyomi:%' ORDER BY key`
				)
				.all()
		).toEqual([
			{ key: 'aniyomi:7:/frieren' },
			{ key: 'aniyomi:7:/frieren-s2' },
			{ key: 'aniyomi:7:/frieren-s3' }
		]);
	});

	it('opens an episode in the player from its own season’s source', async () => {
		// The third season comes from another source, which the engine names.
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES ('ext.other', 'Other', 'anime', 1, '1', 'lib', 'h', 0, 0)`
		).run();
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang) VALUES ('8', 'ext.other', 'Second Source', 'en')`
		).run();
		db.prepare(`UPDATE series SET origin_key = 'aniyomi:8:/frieren-s3' WHERE id = 103`).run();
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The seed's player choice is a stand-in for the table walk, not JSON.
		db.prepare(`DELETE FROM series_player`).run();
		const player = await import('../src/routes/read/[entry]/+page.server');
		type Load = (e: unknown) => Promise<{ source: { id: string; name: string } | null }>;
		const open = (entryId: number) =>
			(player.load as unknown as Load)({
				params: { entry: String(entryId) },
				url: new URL(`http://localhost/read/${entryId}`),
				cookies: { get: () => undefined }
			});
		const show = (await open(e.s1e1)).source;
		expect(show?.id).toBe('7');
		expect((await open(e.s3e1)).source).toEqual({ id: '8', name: 'Second Source' });
		expect((await open(e.s2e1)).source).toEqual(show);
	});

	it('leaves an episode deleted while merged gone, and the rest back', async () => {
		const e = episodeIds();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		// The series screen's DELETE on a book's sheet; no file moves, since the
		// seed's paths are empty.
		await deleteBook(101, e.s2e2, true, { now: NOW });
		expect(db.prepare(`SELECT 1 FROM entries WHERE id = ?`).get(e.s2e2)).toBeUndefined();
		expect(() => books.ungroupSeasons(101, NOW)).not.toThrow();
		expect(db.prepare(`SELECT 1 FROM entries WHERE id = ?`).get(e.s2e2)).toBeUndefined();
		expect(db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(e.s1e1)).toEqual({
			series_id: 101
		});
		expect(db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(e.s3e1)).toEqual({
			series_id: 103
		});
	});
});

/**
 * A Work the user makes while the show is merged is not the merge's: the undo
 * puts the journal's membership back only where the series is in no Work or
 * still in the Work the journal names. Taking a series out of a Work the user
 * made since would delete or break it.
 */
describe('a Work made while merged', () => {
	const olderRows = [
		{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
		{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 }
	];

	it('does not take the show’s outside member out of the Work the user made of it', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		const shorts = works.createWork({ seriesIds: [11, 20], name: 'Shorts', now: at(7) });
		expect(shorts.work.id).toBe(3);
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 3, name: 'Shorts', made: at(7), series_id: 11, position: 1 },
			{ work_id: 3, name: 'Shorts', made: at(7), series_id: 20, position: 2 }
		]);
		void run;
	});

	it('leaves a Work of three the user made around the show’s outsider whole', () => {
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		works.createWork({ seriesIds: [11, 20, 21], name: 'Shorts', now: at(7) });
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 3, name: 'Shorts', made: at(7), series_id: 11, position: 1 },
			{ work_id: 3, name: 'Shorts', made: at(7), series_id: 20, position: 2 },
			{ work_id: 3, name: 'Shorts', made: at(7), series_id: 21, position: 3 }
		]);
	});

	it('leaves a Work the user made around the show itself alone', () => {
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.createWork({ seriesIds: [101, 20], name: 'X', now: at(7) });
		books.ungroupSeasons(101, NOW);
		// The show goes back where the journal had it; the Work the user made
		// around the show keeps the series it holds.
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 },
			{ work_id: 3, name: 'X', made: at(7), series_id: 101, position: 1 },
			{ work_id: 3, name: 'X', made: at(7), series_id: 20, position: 2 }
		]);
	});
});

/**
 * The first-season take-out hands the show to the next season; a Work action
 * made while merged must not stop it (an ended Work would take the
 * reinserted membership with it and roll the whole undo back).
 */
describe('the first-season take-out after a Work action', () => {
	const olderRows = [
		{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
		{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 }
	];

	it('takes the first out after the user made a Work around the show', () => {
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.createWork({ seriesIds: [101, 20], name: 'X', now: at(7) });
		expect(() => books.takeOutSeason(101, 1, NOW)).not.toThrow();
		// The user's Work follows the show, as its shelves do: X holds the season
		// that now is the show, at the place the first season had, and 101 is in no
		// Work. Run cannot stay with one member (11), so it ends here for good:
		// the journal's next undo can only bring 11 back (102 is in X, the user's
		// Work), so the reservation holds an id nothing will use again.
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: null, position: null },
			{ work_id: 3, name: 'X', made: at(7), series_id: 102, position: 1 },
			{ work_id: 3, name: 'X', made: at(7), series_id: 20, position: 2 }
		]);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE series_id = 101`).get()).toBeUndefined();

		// Measured: the show's UNGROUP leaves Run gone and 11 in no Work. The
		// placeholder goes with the journal, and nothing was ever going to rebuild
		// it.
		books.ungroupSeasons(102, at(8));
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 3, name: 'X', made: at(7), series_id: 102, position: 1 },
			{ work_id: 3, name: 'X', made: at(7), series_id: 20, position: 2 }
		]);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE series_id = 11`).get()).toBeUndefined();
	});

	it('takes the first out after the user added the show to another Work', () => {
		const { older } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.addSeries(older, 101, at(5));
		expect(() => books.takeOutSeason(101, 1, NOW)).not.toThrow();
		// The Work the show was added to follows it too: Older keeps the show, as
		// the season that now holds it, in the same place.
		expect(workTable()).toEqual([
			{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
			{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 },
			{ work_id: 1, name: 'Older', made: at(5), series_id: 102, position: 3 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: null, position: null }
		]);
	});

	it('cannot be reached: a merged season is no series a Work may take', () => {
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.createWork({ seriesIds: [101, 20], name: 'X', now: at(7) });
		// The season that would hold the show after the take-out is a placeholder
		// while merged: out of the library and hidden, so neither createWork nor
		// addSeries will put it in a Work the user made. The follow's own guard
		// (a Work other than the journal's) is therefore not reachable that way;
		// this is the measurement, and the guard stays as a cheap refusal.
		expect(() => works.createWork({ seriesIds: [102, 21], name: 'Y', now: at(8) })).toThrow(
			/hidden and visible|browsing record/
		);
		expect(() => works.addSeries(3, 102, at(7))).toThrow(/browsing record|hidden and visible/);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE series_id = 102`).get()).toBeUndefined();
	});

	it('takes the first out after the user took the show out of its Work', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.takeOut(run, 101);
		expect(() => books.takeOutSeason(101, 1, NOW)).not.toThrow();
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 }
		]);
	});

	it('takes the first out after the user reordered the Work', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.reorder(run, [11, 101]);
		expect(() => books.takeOutSeason(101, 1, NOW)).not.toThrow();
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 }
		]);
	});

	it('takes the first out after the user renamed the Work', () => {
		const { run, made } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		works.rename(run, 'Run, renamed', made);
		expect(() => books.takeOutSeason(101, 1, NOW)).not.toThrow();
		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run, renamed', made, series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run, renamed', made, series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run, renamed', made, series_id: 11, position: 3 }
		]);
	});
});

/**
 * A season taken out of the journal is no longer the merge's; the show's later
 * UNGROUP must not reach it, nor a Work the user made of it.
 */
describe('a taken-out season and the journal', () => {
	it('is in no Work when the Work it comes back to is the placeholder the merge holds', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(books.takeOutSeason(101, 2, NOW)).toBe(102);
		// The take-out puts the season's own membership back onto the Work the
		// merge ended, which is a placeholder until UNGROUP: no Work to the user.
		expect(
			db
				.prepare(
					`SELECT ws.work_id, w.reserve_at IS NOT NULL AS held FROM work_series ws
					JOIN works w ON w.id = ws.work_id WHERE ws.series_id = 102`
				)
				.get()
		).toEqual({ work_id: 5, held: 1 });
		expect(works.workOfSeries(102)).toBeNull();
		expect(works.seriesWorkRow(102, true)).toBeNull();
		expect(works.workEndOf(102, true)).toBeNull();
		expect(works.workFeetFor([101, 102, 103], true).size).toBe(0);
		// Nor is it a Work to any list that names one: a tag page, the offer to a
		// newcomer whose title continues its name, a picker's "in" line.
		expect(works.worksOnTagPage([101, 102], true)).toEqual([]);
		outsider(30, 'Frieren Run 2', 'aniyomi:7:/run-2');
		expect(works.workOfferFor(30, true)).toBeNull();
		outsider(31, 'A Movie', 'aniyomi:7:/movie');
		outsider(32, 'A Second Movie', 'aniyomi:7:/movie-2');
		const other = works.createWork({ seriesIds: [31, 32], name: 'Movies', now: at(7) });
		expect(
			works.addableSeries(other.work.id, true).items.find((i) => i.seriesId === 102)
		).toMatchObject({ inWork: null });
		// And a form naming it, by hand, refuses as a Work that is no more.
		expect(() => works.addSeries(5, 30, at(4))).toThrow(works.StaleWorkError);
		expect(() => works.rename(5, 'Mine', at(4))).toThrow(works.StaleWorkError);
	});

	/** The merge holds Work 5 for 102 alone; 31 and 32 make another Work to move it into. */
	function heldSeasonAndAnotherWork() {
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		books.takeOutSeason(101, 2, NOW);
		outsider(31, 'A Movie', 'aniyomi:7:/movie');
		outsider(32, 'A Second Movie', 'aniyomi:7:/movie-2');
		return works.createWork({ seriesIds: [31, 32], name: 'Movies', now: at(7) }).work;
	}
	const heldRow = () => db.prepare(`SELECT name, reserve_at FROM works WHERE id = 5`).get();

	it('moves out of the placeholder into another Work without ending it, and back on UNDO', () => {
		const movies = heldSeasonAndAnotherWork();
		const added = works.addSeries(movies.id, 102, movies.createdAt);
		expect(added).toMatchObject({ former: { workId: 5, position: 2 }, ended: [] });
		expect(heldRow()).toEqual({ name: 'Frieren Run', reserve_at: NOW });
		expect(membersOfWork(5)).toEqual([]);
		// UNDO puts it back where it was: held by the placeholder, in no Work to
		// the user, and so in the Work UNGROUP brings back.
		works.undoAdd(added);
		expect(membersOfWork(5)).toEqual([{ series_id: 102, position: 2 }]);
		expect(works.workOfSeries(102)).toBeNull();
		books.ungroupSeasons(101, NOW);
		expect(heldRow()).toEqual({ name: 'Frieren Run', reserve_at: null });
		expect(membersOfWork(5)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 103, position: 3 }
		]);
	});

	it('leaves the placeholder standing when a new Work takes the season, and UNGROUP leaves it there', () => {
		heldSeasonAndAnotherWork();
		outsider(33, 'A Third', 'aniyomi:7:/third');
		const made = works.createWork({ seriesIds: [102, 33], name: 'Mine', now: at(8) });
		expect(made.ended).toEqual([]);
		expect(heldRow()).toEqual({ name: 'Frieren Run', reserve_at: NOW });
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(5)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 103, position: 3 }
		]);
		expect(membersOfWork(made.work.id)).toEqual([
			{ series_id: 102, position: 1 },
			{ series_id: 33, position: 2 }
		]);
	});

	it('does not pull it back out of the Work the user made of it', () => {
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		expect(books.takeOutSeason(101, 2, NOW)).toBe(102);
		const y = works.createWork({ seriesIds: [102, 21], name: 'Y', now: at(7) });
		expect(y.work.id).toBe(3);
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual([
			{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
			{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 },
			{ work_id: 3, name: 'Y', made: at(7), series_id: 102, position: 1 },
			{ work_id: 3, name: 'Y', made: at(7), series_id: 21, position: 2 }
		]);
	});

	it('does not carry a hide to a season the user grouped out of the show', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		books.takeOutSeason(101, 2, NOW);
		works.createWork({ seriesIds: [102, 21], name: 'Y', now: at(7) });
		// The user hides the show's Work while merged; a Work is hidden whole,
		// but the season the user grouped out of the show is not the show's.
		works.hideWork(run, true);
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(3)).toEqual([
			{ series_id: 102, position: 1 },
			{ series_id: 21, position: 2 }
		]);
		expect(seriesRowOf(102)).toMatchObject({ hidden: 0 });
		expect(seriesRowOf(21)).toMatchObject({ hidden: 0 });
		expect(seriesRowOf(101)).toMatchObject({ hidden: 1 });
		expect(seriesRowOf(11)).toMatchObject({ hidden: 1 });
	});

	it('does not put a taken-out season back into the Work the user removed it from', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102, 103], now: NOW });
		books.takeOutSeason(101, 2, NOW);
		works.takeOut(run, 102);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE series_id = 102`).get()).toBeUndefined();
		// The show's next undo still holds the journal of the merge, but the
		// season left it: it is not put back into the Work.
		books.takeOutSeason(101, 1, NOW);
		expect(workTable()).toEqual([
			{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
			{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 }
		]);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE series_id = 102`).get()).toBeUndefined();
	});
});

/**
 * A journal member whose series is gone at UNGROUP time. The journal holds what
 * was true at the merge, and a `deleteSeries` while merged takes the outsider's
 * row (and its `work_series` row, cascading). The undo cannot bring it back, so
 * counting it would put the Work back with one member, which the schema's own
 * trigger forbids.
 */
describe('a Work’s member deleted while merged', () => {
	const olderRows = [
		{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
		{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 }
	];

	it('leaves the Work ended when its only other member is gone', async () => {
		const { run } = twoWorks();
		// The user took the season out of its Work before the merge, so Run is
		// the show and one outside member: [101@1, 11@3].
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		await deleteSeries([11], true, { now: NOW });
		// The delete left Run with one member, so `series_deleted_ends_work` ended it.
		expect(db.prepare(`SELECT 1 FROM works WHERE id = ?`).get(run)).toBeUndefined();

		books.ungroupSeasons(101, NOW);

		expect(workTable()).toEqual(olderRows);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE work_id = ?`).all(run)).toEqual([]);
		expect(titlesOf()).toEqual([
			{ id: 101, title: "Frieren: Beyond Journey's End" },
			{ id: 102, title: "Frieren: Beyond Journey's End Season 2" },
			{ id: 103, title: "Frieren: Beyond Journey's End Season 3" }
		]);
	});

	it('brings a Work of four back with the three members that still exist', async () => {
		const { run } = twoWorks();
		works.addSeries(run, 20, at(6));
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 },
			{ series_id: 20, position: 4 }
		]);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		await deleteSeries([11], true, { now: NOW });
		// The outsider's row went with it; the show and the other outsider are two,
		// so the trigger left Run standing.
		expect(db.prepare(`SELECT 1 FROM works WHERE id = ?`).get(run)).toBeTruthy();

		books.ungroupSeasons(101, NOW);

		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 20, position: 4 }
		]);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 11`).get()).toBeUndefined();
	});

	// These two are **pins, not proofs**: a two-season merge
	// takes the `restoreAll` path, which ends a Work of one with the global
	// `endWorksOfOne`, so they pass with or without `planWorkMembers`' count.
	// They still pin the state a later change must not break.
	it('pins the Work ended through the later take-out', async () => {
		const { run } = twoWorks();
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		await deleteSeries([11], true, { now: NOW });
		expect(books.takeOutSeason(101, 2, NOW)).toBe(102);
		expect(workTable()).toEqual(olderRows);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 102`).get()).toBeTruthy();
	});

	it('pins the Work ended through the first-season take-out', async () => {
		const { run } = twoWorks();
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		await deleteSeries([11], true, { now: NOW });
		expect(books.takeOutSeason(101, 1, NOW)).toBe(101);
		// The show is now 102; the taken-out first season is alone, and Run cannot
		// come back: the only member it had left is the one just taken out.
		expect(workTable()).toEqual(olderRows);
		expect(db.prepare(`SELECT 1 FROM series WHERE id IN (101, 102)`).all()).toHaveLength(2);
	});

	it('leaves the Work ended when the outsider’s last book is deleted', async () => {
		const { run } = twoWorks();
		const ep = episode(11, 1, 1, 'no');
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		await deleteBook(11, ep, true, { now: NOW });
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 11`).get()).toBeUndefined();
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual(olderRows);
	});

	it('leaves the Work ended when the outsider is emptied by a take-out', () => {
		const { run } = twoWorks();
		const ep = episode(11, 1, 1, 'no');
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.takeOut(11, [ep], NOW);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 11`).get()).toBeUndefined();
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual(olderRows);
	});

	it('leaves the Work ended when the outsider is folded into another series', () => {
		const { run } = twoWorks();
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		foldSeries(db, 11, 9);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 11`).get()).toBeUndefined();
		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual(olderRows);
	});

	it('a rescan deletes neither a season nor a Work’s outsider', () => {
		const { run } = twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		// A re-import's `prunePageless` is the one place that deletes a row
		// without being asked: the absorbed season is a placeholder (rated 1,
		// favourite 1, out of the library) and the outsider is in a Work, so both
		// guards hold and neither is touched.
		prunePageless(db, 1, '/lib/Anime', new Set());
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 102`).get()).toBeTruthy();
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 11`).get()).toBeTruthy();
		books.ungroupSeasons(101, NOW);
		expect(membersOfWork(run)).toEqual([
			{ series_id: 101, position: 1 },
			{ series_id: 102, position: 2 },
			{ series_id: 11, position: 3 }
		]);
	});

	it('leaves the Work whole when a book outsider is grouped into another series', () => {
		const { run } = twoWorks();
		// A book outsider (GROUP itself binds books) and the series it would
		// join, both under the same root.
		for (const [id, title, key] of [
			[30, 'A Book', 'mihon:1:/book'],
			[31, 'A Book 2', 'mihon:1:/book-2']
		] as [number, string, string][])
			insert(
				`INSERT INTO series (id, root_id, title, kind, rating, favourite, hidden, hue, added_at,
					indexed_at, source, path, origin_key, public, in_library)
				VALUES (?, 1, ?, 'doujin', 0, 0, 0, 1, ?, ?, 'Hentoid', '', ?, 1, 1)`,
				[id, title, at(1), at(1), key]
			);
		insert(
			`INSERT INTO entries (id, series_id, position, label, title, added_at, source_url)
			VALUES (?, 30, 1, 'Book', '', ?, '/book/30')`,
			[bump(), at(1)]
		);
		insert(
			`INSERT INTO entries (id, series_id, position, label, title, added_at, source_url)
			VALUES (?, 31, 1, 'Book', '', ?, '/book/31')`,
			[bump(), at(1)]
		);
		works.addSeries(run, 30, at(6));
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.groupIntoSeries({ seriesIds: [30], into: 31, now: NOW });
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 30`).get()).toBeUndefined();

		books.ungroupSeasons(101, NOW);

		expect(workTable()).toEqual([
			...olderRows,
			{ work_id: 2, name: 'Run', made: at(6), series_id: 101, position: 1 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 102, position: 2 },
			{ work_id: 2, name: 'Run', made: at(6), series_id: 11, position: 3 }
		]);
	});
});

/**
 * A journal member that is a placeholder when the undo runs: a second merge
 * absorbed the outsider into its own show, and its row is held for that
 * merge's undo (`reserve_at` set, hidden, out of the library). It is no
 * series the undo may put back -- its own journal restores it -- so counting
 * it would rebuild a Work of one around a hidden placeholder.
 */
describe('a placeholder in a journal’s Work', () => {
	const olderRows = [
		{ work_id: 1, name: 'Older', made: at(5), series_id: 9, position: 1 },
		{ work_id: 1, name: 'Older', made: at(5), series_id: 10, position: 2 }
	];
	const runRows = (members: { series_id: number; position: number }[]) =>
		members.map((m) => ({ work_id: 2, name: 'Run', made: at(6), ...m }));
	/** No Work names a series held open for a merge: it is no library row. */
	const placeholderRows = () =>
		db
			.prepare(
				`SELECT ws.work_id, ws.series_id FROM work_series ws
				JOIN series s ON s.id = ws.series_id WHERE s.reserve_at IS NOT NULL`
			)
			.all();

	/** The setup: Run = [101, 11], the first show absorbs 102, then a second absorbs 11. */
	function secondShowTakesTheOutsider() {
		const { run } = twoWorks();
		db.prepare(`DELETE FROM work_series WHERE work_id = ? AND series_id = 102`).run(run);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.mergeSeasons({ seriesIds: [20, 11], now: at(6) });
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 20, position: 4 }
			])
		]);
		works.takeOut(run, 20, at(6));
		// Run is left with the show alone, so `series_deleted_ends_work` did not
		// fire and the take-out's own `endIfOne` ended it.
		expect(workTable()).toEqual(olderRows);
		return run;
	}

	it('keeps the Work ended until the second show’s UNGROUP gives its member back', () => {
		const run = secondShowTakesTheOutsider();
		books.ungroupSeasons(101, NOW);
		// 11 is the second show's placeholder: it is no member, so Run cannot come
		// back with two, and it must not come back with one.
		expect(workTable()).toEqual(olderRows);
		expect(db.prepare(`SELECT 1 FROM work_series WHERE work_id = ?`).all(run)).toEqual([]);
		expect(placeholderRows()).toEqual([]);

		books.ungroupSeasons(20, at(7));
		// 11 is a series again, and the second merge's journal puts its membership
		// back: Run is whole, at its places.
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 11, position: 3 }
			])
		]);
		expect(placeholderRows()).toEqual([]);
	});

	it('brings the Work back at the second show’s UNGROUP, in the other order', () => {
		secondShowTakesTheOutsider();
		books.ungroupSeasons(20, at(7));
		// The second merge's journal restores the Work it read and 11's place in it.
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 11, position: 3 }
			])
		]);
		expect(placeholderRows()).toEqual([]);

		books.ungroupSeasons(101, NOW);
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 11, position: 3 }
			])
		]);
		expect(placeholderRows()).toEqual([]);
	});

	it('never puts the placeholder into the Work when the Work was not ended', () => {
		// Run holds both seasons and the outsider at the first merge, so 102's own
		// snapshot is a member the undo puts back.
		twoWorks();
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.mergeSeasons({ seriesIds: [20, 11], now: at(6) });
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 20, position: 4 }
			])
		]);

		books.ungroupSeasons(101, NOW);

		// 102 comes back with its own snapshot row (it was in Run at the merge),
		// and 11 is still the second show's placeholder: the Work keeps three
		// real members and no placeholder.
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 102, position: 2 },
				{ series_id: 20, position: 4 }
			])
		]);
		expect(placeholderRows()).toEqual([]);
		expect(db.prepare(`SELECT hidden FROM series WHERE id = 11`).get()).toEqual({ hidden: 1 });

		books.ungroupSeasons(20, at(7));
		// 20 was in no Work before the second merge (that merge put it in Run), so
		// the journal's word takes it out again and 11 takes its place.
		expect(workTable()).toEqual([
			...olderRows,
			...runRows([
				{ series_id: 101, position: 1 },
				{ series_id: 102, position: 2 },
				{ series_id: 11, position: 3 }
			])
		]);
		expect(placeholderRows()).toEqual([]);
	});

	/** The row as it stands, every column: the placeholder is another journal's. */
	const rowOf = (id: number) => db.prepare(`SELECT * FROM series WHERE id = ?`).get(id);

	it('writes nothing onto the second show’s placeholder when the show is shown while merged', () => {
		// The same setup, with the show hidden at merge time so that a SHOW while
		// merged is the hide the journal carries (its `hiddenInEffect` is 1, the
		// live show's 0). 11 is the second merge's placeholder by then. Both
		// seasons are hidden: the merge refuses a hidden and a visible one.
		twoWorks();
		library.setHidden([101, 102], true);
		books.mergeSeasons({ seriesIds: [101, 102], now: NOW });
		books.mergeSeasons({ seriesIds: [20, 11], now: at(6) });
		library.setHidden([101], false);
		const placeholder = rowOf(11);
		expect(placeholder).toMatchObject({ hidden: 1, reserve_at: at(6), in_library: 0 });

		books.ungroupSeasons(101, NOW);
		// 11 is no series this journal may touch: it is out of the library, held
		// for the second merge's undo, and `applyHidden` would rewrite `public` on
		// a row that journal restores.
		expect(rowOf(11), 'the placeholder is the other journal’s row').toEqual(placeholder);

		books.ungroupSeasons(20, at(7));
		// And its own journal gives it back as it was: in the library, not hidden.
		expect(rowOf(11)).toMatchObject({
			hidden: 0,
			public: 1,
			reserve_at: null,
			in_library: 1
		});
	});
});

/**
 * The show line's read: the library and the search ask for
 * every tile they draw, so `showRowFacts` narrows to the kinds whose seasons
 * can merge before its per-tile queries. A manga is never a season.
 */
describe('the show line’s read', () => {
	it('answers only for a kind whose seasons can merge', () => {
		const manga = insert(
			`INSERT INTO series (id, root_id, title, kind, rating, favourite, hidden, hue, added_at,
				indexed_at, source, path, origin_key, public, in_library)
			VALUES (200, 1, 'A Manga', 'manga', 0, 0, 0, 1, ?, ?, 'Mihon', '', 'mihon:1:/m', 1, 1)`,
			[at(1), at(1)]
		);
		insert(
			`INSERT INTO entries (id, series_id, position, label, title, added_at, source_url, available)
			VALUES (?, 200, 1, 'Ch. 1', '', ?, '/m/1', 1)`,
			[bump(), at(1)]
		);
		expect(Object.keys(facts.showRowFacts([101, manga], true))).toEqual(['101']);
	});
});

/** A fourth season, its own series: one episode, watched, in its own folder. */
function fourth(over: Partial<Show> = {}): number {
	const s: Show = {
		id: 104,
		key: 'aniyomi:7:/harbor-lanterns-s4',
		folder: 'Anime/Harbor Lanterns S4',
		title: 'Harbor Lanterns Season 4',
		rating: 3,
		favourite: 0,
		addedAt: at(4),
		season: 4,
		read: 'all',
		...over
	};
	series(s);
	insert(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`, [s.id, s.folder]);
	episode(s.id, s.season, 1, 'yes');
	return s.id;
}

/** A seed series' own facts, read before a merge takes its row: no title repeated here. */
const own = (id: number) =>
	db.prepare(`SELECT title, origin_key AS key FROM series WHERE id = ?`).get(id) as {
		title: string;
		key: string;
	};

/**
 * ADD TO A SHOW (doc/WORKS.md, "Adding a season to a show"): seasons appended
 * to a show merged before. The fixture's Work is taken away first, since a
 * series in a Work is no newcomer; a fourth series is made-up, as every new
 * title in this public repository must be.
 */
describe('ADD TO A SHOW', () => {
	beforeEach(() => {
		// `works_ended` too, as the seed clears it: deleting Work 5 fills it.
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
	});

	it('appends a season last, keeps the show’s rating, FAV and name, and its UNDO puts back the merge exactly', () => {
		const before = dump();
		const third = {
			...own(103),
			...(db.prepare(`SELECT folder FROM anime_series WHERE series_id = 103`).get() as {
				folder: string;
			})
		};
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		const merged = dump();
		const made = books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		expect(made).toEqual({ seriesId: 101, added: [103], seasons: 3, at: NOW });
		// Its episodes are season 3 of the show, episode_number the source's.
		expect(
			db
				.prepare(
					`SELECT season, episode_number FROM entries WHERE series_id = 101 AND season = 3 ORDER BY episode_number`
				)
				.all()
		).toEqual([
			{ season: 3, episode_number: 1 },
			{ season: 3, episode_number: 2 }
		]);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 103 AND reserve_at IS NULL`).get()).toBe(
			undefined
		);
		expect(
			db
				.prepare(
					`SELECT season, origin_key, folder FROM series_season_facts WHERE series_id = 101 AND season = 3`
				)
				.get()
		).toEqual({ season: 3, origin_key: third.key, folder: third.folder });
		// The legacy link of season 3 is the show's season-3 link now.
		expect(
			db
				.prepare(`SELECT anilist_id FROM series_season_links WHERE series_id = 101 AND season = 3`)
				.get()
		).toEqual({ anilist_id: 9003 });
		// The show's own: the merge's highest rating and FAV, not season 3's 7 and 0.
		expect(
			db.prepare(`SELECT rating, favourite, title FROM series WHERE id = 101`).get()
		).toMatchObject({ rating: 9, favourite: 1 });
		// The shelf season 3 was on joins (season 2 brought it already), the queue follows.
		expect(db.prepare(`SELECT series_id FROM download_queue`).all()).toEqual([{ series_id: 101 }]);
		expect(books.appendsOf(101)).toEqual([{ at: NOW, seasons: [3] }]);
		expect(books.mergeState(101)?.seasons).toBe(3);

		expect(books.undoAppend(101, NOW, NOW)).toEqual([103]);
		expect(dump()).toEqual(merged);
		expect(books.ungroupSeasons(101, NOW)).toEqual([101, 102]);
		expect(dump()).toEqual(before);
	});

	it('the library tile counts the appended season, and stops counting it after the UNDO', () => {
		// The tile's `SEASONS · n` counts the show's live season rows
		// (library.ts's `ssum`), which the append writes and its UNDO takes away.
		fourth();
		const seasons = () =>
			(library.tilesOf([101], true).find((c) => c.id === 101) as { seasons?: { count: number } })
				?.seasons;
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		expect(seasons()).toMatchObject({ count: 2 });
		const added = books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW + 1 });
		expect(seasons(), 'the third season reaches the card').toMatchObject({ count: 3 });
		books.appendSeasons({ showId: 101, seriesIds: [104], now: NOW + 2 });
		expect(seasons()).toMatchObject({ count: 4 });
		books.undoAppend(101, added.at, NOW + 3);
		expect(seasons()).toMatchObject({ count: 3 });
		books.ungroupSeasons(101, NOW);
		expect(seasons(), 'a series again, no group').toBeUndefined();
	});

	it('UNGROUP after an append puts every series back, the appended one too', () => {
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		expect(books.ungroupSeasons(101, NOW)).toEqual([101, 102, 103]);
		expect(dump()).toEqual(before);
	});

	it('appends two in the order given, and its UNDO takes out both and the tags they brought', () => {
		fourth();
		insert(`INSERT INTO tags (id, namespace, value) VALUES (3, 'studio', 'Made Up')`, []);
		db.prepare(`INSERT INTO series_tags (series_id, tag_id) VALUES (104, 3)`).run();
		const titles = [101, 102, 103].map((id) => own(id).title);
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		const merged = dump();
		books.appendSeasons({ showId: 101, seriesIds: [104, 103], now: NOW + 1 });
		expect(
			db
				.prepare(
					`SELECT season, source_title FROM series_season_facts WHERE series_id = 101 ORDER BY season`
				)
				.all()
		).toEqual([
			{ season: 1, source_title: titles[0] },
			{ season: 2, source_title: titles[1] },
			{ season: 3, source_title: 'Harbor Lanterns Season 4' },
			{ season: 4, source_title: titles[2] }
		]);
		expect(
			db.prepare(`SELECT 1 FROM series_tags WHERE series_id = 101 AND tag_id = 3`).get()
		).toEqual({ 1: 1 });
		expect(books.undoAppend(101, NOW + 1, NOW)).toEqual([104, 103]);
		expect(dump()).toEqual(merged);
		books.ungroupSeasons(101, NOW);
		expect(dump()).toEqual(before);
	});

	it('FOLLOW follows the appended last season, and its UNDO gives the show its own back', () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 102`).run(at(6));
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 103`).run(at(7));
		// Read before the merge, which moves each season's key onto the show's rows.
		const [second, third] = [own(102).key, own(103).key];
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(6)
		});
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		// Followed, and now asking the newcomer's source: the show's own FOLLOW is kept.
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(6)
		});
		expect(facts.followOrigin(101, db).key).toBe(third);
		books.undoAppend(101, NOW, NOW);
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(6)
		});
		expect(facts.followOrigin(101, db).key).toBe(second);
	});

	it('a followed show stays followed when an unfollowed season joins, asking it now', () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 102`).run(at(6));
		const third = own(103).key;
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(6)
		});
		expect(facts.followOrigin(101, db)).toEqual({ key: third, season: 3 });
	});

	it('a show nobody followed takes the newcomer’s FOLLOW, and its UNDO leaves it unfollowed', () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 103`).run(at(7));
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: at(7)
		});
		books.undoAppend(101, NOW, NOW);
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 101`).get()).toEqual({
			followed_at: null
		});
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 103`).get()).toEqual({
			followed_at: at(7)
		});
	});

	it('a hide made while merged is the show’s: an UNHIDE after a hidden append reaches the appended season too', () => {
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		library.setHidden([101], true);
		library.setHidden([103], true);
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		library.setHidden([101], false);
		books.ungroupSeasons(101, NOW);
		expect(
			db.prepare(`SELECT id, hidden FROM series WHERE id IN (101, 102, 103) ORDER BY id`).all()
		).toEqual([
			{ id: 101, hidden: 0 },
			{ id: 102, hidden: 0 },
			{ id: 103, hidden: 0 }
		]);
	});

	it('a HIDE after an append reaches every season, through a take-out of the appended one as well', () => {
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW });
		library.setHidden([101], true);
		books.undoAppend(101, NOW, NOW);
		expect(db.prepare(`SELECT hidden FROM series WHERE id = 103`).get()).toEqual({ hidden: 1 });
	});

	it('its UNDO takes out only what is still in, and refuses to leave a show of one', () => {
		fourth();
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.appendSeasons({ showId: 101, seriesIds: [103, 104], now: NOW });
		// Season 3 (103) taken out by hand first: the UNDO takes 104 alone.
		books.takeOutSeason(101, 3, NOW);
		expect(books.appendsOf(101)).toEqual([{ at: NOW, seasons: [3] }]);
		expect(books.undoAppend(101, NOW, NOW)).toEqual([104]);
		expect(books.appendsOf(101)).toEqual([]);
		expect(() => books.undoAppend(101, NOW, NOW)).toThrow(/no longer in the show/);

		books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW + 5 });
		books.takeOutSeason(101, 2, NOW);
		expect(() => books.undoAppend(101, NOW + 5, NOW)).toThrow(/UNGROUP it instead/);
		expect(books.mergeState(101)?.seasons).toBe(2);
	});

	it('refuses what cannot join: a Work’s series, another visibility, a show that is not merged, itself', () => {
		fourth();
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		insert(`INSERT INTO works (id, name, created_at, order_mode) VALUES (6, 'Run', ?, 'hand')`, [
			at(4)
		]);
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (6, 103, 1), (6, 104, 2)`
		).run();
		expect(() => books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW })).toThrow(
			/in a Work/
		);
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		library.setHidden([103], true);
		expect(() => books.appendSeasons({ showId: 101, seriesIds: [103], now: NOW })).toThrow(
			/hidden and visible/
		);
		expect(() => books.appendSeasons({ showId: 104, seriesIds: [103], now: NOW })).toThrow(
			/not a merged show/
		);
		expect(() => books.appendSeasons({ showId: 101, seriesIds: [101], now: NOW })).toThrow(
			/already part of a merged show/
		);
		db.prepare(`UPDATE series SET kind = 'manga' WHERE id = 104`).run();
		expect(() => books.appendSeasons({ showId: 101, seriesIds: [104], now: NOW })).toThrow(
			/only anime/
		);
		expect(books.mergeState(101)?.seasons).toBe(2);
	});

	// The same test as GROUP AS ONE SHOW's (`isLiveSeries`): another show's held
	// id and a browsing record are no newcomers either.
	it('refuses another show’s held id and a browsing record as newcomers, and writes nothing', () => {
		fourth();
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.mergeSeasons({ seriesIds: [103, 104], name: 'Two Show', now: NOW + 1 });
		outsider(9, 'A Movie', 'aniyomi:7:/movie');
		db.prepare(`UPDATE series SET in_library = 0, browsed_at = ? WHERE id = 9`).run(at(8));
		const before = dump();
		for (const id of [104, 9])
			expect(() => books.appendSeasons({ showId: 101, seriesIds: [id], now: NOW + 2 })).toThrow(
				/a season no longer exists/
			);
		expect(dump()).toEqual(before);
	});
});

describe('the shows a selection can join', () => {
	beforeEach(() => {
		// `works_ended` too, as the seed clears it: deleting Work 5 fills it.
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
	});

	it('lists merged shows only, closest title first, then the one watched last', () => {
		// Two shows: 101 + 102, and a made-up pair whose title is far from season 3's.
		for (const [id, title, key] of [
			[201, 'Quiet Orchard', 'aniyomi:7:/orchard'],
			[202, 'Quiet Orchard Season 2', 'aniyomi:7:/orchard-s2']
		] as const) {
			series({
				id,
				key,
				folder: '',
				title,
				rating: 0,
				favourite: 0,
				addedAt: at(1),
				season: 1,
				read: 'none'
			});
			episode(id, id === 201 ? 1 : 2, 1, 'no');
		}
		const titles = [101, 102].map((id) => own(id).title);
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Quiet Orchard', now: NOW });
		// The orchard was watched later, but the seed's season 3 is closest to the first show.
		db.prepare(`UPDATE entries SET last_opened_at = ? WHERE series_id = 201`).run(at(20));
		expect(books.showsToJoin([103], true).map((s) => s.id)).toEqual([101, 201]);
		expect(books.showsToJoin([103], true)[0].seasons).toEqual([
			{ number: 1, title: titles[0] },
			{ number: 2, title: titles[1] }
		]);
		// A made-up newcomer close to neither: the one watched last leads.
		fourth({ title: 'Something Else Entirely' });
		expect(books.showsToJoin([104], true).map((s) => s.id)).toEqual([201, 101]);
		// A merged show is no newcomer; nor is a series in a Work: none to join.
		expect(books.showsToJoin([101], true)).toEqual([]);
		insert(`INSERT INTO works (id, name, created_at, order_mode) VALUES (6, 'Run', ?, 'hand')`, [
			at(4)
		]);
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (6, 103, 1), (6, 104, 2)`
		).run();
		expect(books.showsToJoin([103], true)).toEqual([]);
	});

	it('lists a hidden show to a hidden newcomer with reveal on, and nothing with reveal off', () => {
		books.mergeSeasons({ seriesIds: [101, 102], name: 'One Show', now: NOW });
		library.setHidden([101, 103], true);
		expect(books.showsToJoin([103], true).map((s) => s.id)).toEqual([101]);
		expect(books.showsToJoin([103], false)).toEqual([]);
		// A visible newcomer is offered no hidden show.
		library.setHidden([103], false);
		expect(books.showsToJoin([103], true)).toEqual([]);
		// With reveal off a hidden newcomer learns nothing: it joins only a show as
		// hidden as itself, and reveal off lists none.
		library.setHidden([101, 103], false);
		expect(books.showsToJoin([103], false).map((s) => s.id)).toEqual([101]);
		library.setHidden([103], true);
		db.prepare(`UPDATE series SET hidden = 0 WHERE id = 101`).run();
		expect(books.showsToJoin([103], false)).toEqual([]);
	});
});

/**
 * SEASONS · EDIT (doc/WORKS.md, "SEASONS · EDIT"): ↑ ↓ renumber, ✕ takes one
 * out, and the take-out's UNDO puts it back under the number it had. Each
 * case ends with UNGROUP and the whole database as it was before the merge:
 * what a renumber moved, the journal still knows.
 */
describe('renumbering seasons, and putting one back', () => {
	const seasonsOf = (id: number) =>
		db
			.prepare(
				`SELECT season, origin_key AS key FROM series_season_facts WHERE series_id = ? ORDER BY season`
			)
			.all(id) as { season: number; key: string }[];

	it('swaps two seasons with everything keyed by them, and UNGROUP still puts every series back', () => {
		const keys = [101, 102, 103].map((id) => own(id).key);
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.renumberSeasons(101, [2, 1, 3], NOW);
		expect(seasonsOf(101)).toEqual([
			{ season: 1, key: keys[1] },
			{ season: 2, key: keys[0] },
			{ season: 3, key: keys[2] }
		]);
		// The episodes moved with their season, and their places follow the numbering.
		expect(
			db
				.prepare(
					`SELECT season, COUNT(*) AS n, MIN(position) AS first FROM entries WHERE series_id = 101 GROUP BY season ORDER BY season`
				)
				.all()
		).toEqual([
			{ season: 1, n: 2, first: 1 },
			{ season: 2, n: 2, first: 3 },
			{ season: 3, n: 2, first: 5 }
		]);
		// The links and the tracking state keyed by season went too.
		expect(
			db
				.prepare(
					`SELECT season, anilist_id FROM series_season_links WHERE series_id = 101 ORDER BY season`
				)
				.all()
		).toEqual([
			{ season: 1, anilist_id: 9002 },
			{ season: 2, anilist_id: 9001 },
			{ season: 3, anilist_id: 9003 }
		]);
		expect(
			db.prepare(`SELECT season FROM season_tracker_state WHERE series_id = 101`).all()
		).toEqual([{ season: 1 }]);
		// A highlight on an episode follows it.
		expect(db.prepare(`SELECT season FROM highlights WHERE entry_id IS NOT NULL`).all()).toEqual([
			{ season: 1 }
		]);
		expect(books.showSeasons(101).map((s) => s.seriesId)).toEqual([102, 101, 103]);
		books.ungroupSeasons(101, NOW);
		expect(dump()).toEqual(before);
	});

	it('refuses an order that is not the show’s seasons', () => {
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		expect(() => books.renumberSeasons(101, [1, 2], NOW)).toThrow(/not the show’s/);
		expect(() => books.renumberSeasons(101, [1, 1, 3], NOW)).toThrow(/not the show’s/);
		expect(() => books.renumberSeasons(102, [1], NOW)).toThrow(/not a merged show/);
	});

	it('takes out the show’s own row after it was renumbered away from S1', () => {
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		books.renumberSeasons(101, [2, 1, 3], NOW);
		// The show's own row is S2 now; taking it out hands the show to S1's series.
		expect(books.takeOutSeason(101, 2, NOW)).toBe(101);
		expect(books.showSeasons(102).map((s) => s.seriesId)).toEqual([102, 103]);
		expect(db.prepare(`SELECT 1 FROM series WHERE id = 101 AND reserve_at IS NULL`).get()).toEqual({
			1: 1
		});
		books.ungroupSeasons(102, NOW);
		expect(dump()).toEqual(before);
	});

	it('takes out another series sitting at S1, and the show’s own row stays the show', () => {
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		// The show's own row last: S1 and S2 are other series.
		books.renumberSeasons(101, [2, 3, 1], NOW);
		expect(books.showSeasons(101).map((s) => s.seriesId)).toEqual([102, 103, 101]);
		expect(books.takeOutSeason(101, 1, NOW)).toBe(102);
		expect(books.showSeasons(101).map((s) => s.seriesId)).toEqual([103, 101]);
		expect(books.mergeState(101)?.seasons).toBe(2);
		books.ungroupSeasons(101, NOW);
		expect(dump()).toEqual(before);
	});

	it('puts a taken-out season back under the number it had, held Work and all', () => {
		// The fixture's Work 5 holds all three: the merge holds it for its undo,
		// and the take-out puts season 2's membership back into that held Work.
		const before = dump();
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		const merged = seasonsOf(101);
		books.takeOutSeason(101, 2, NOW);
		expect(db.prepare(`SELECT work_id FROM work_series WHERE series_id = 102`).get()).toEqual({
			work_id: 5
		});
		books.putSeasonBack(101, 102, 2, NOW);
		expect(seasonsOf(101)).toEqual(merged);
		expect(books.showSeasons(101).map((s) => s.seriesId)).toEqual([101, 102, 103]);
		// A put-back is no ADD TO A SHOW: no band offers it, and its UNDO is refused.
		expect(books.appendsOf(101)).toEqual([]);
		books.ungroupSeasons(101, NOW);
		expect(dump()).toEqual(before);
	});

	it('a put-back keeps the show’s FOLLOW unless it is the last season again', () => {
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 103`).run(at(7));
		books.mergeSeasons({ seriesIds: [101, 102, 103], name: 'One Show', now: NOW });
		const followed = () =>
			(db.prepare(`SELECT followed_at AS f FROM series WHERE id = 101`).get() as { f: number }).f;
		expect(followed()).toBe(at(7));
		books.takeOutSeason(101, 2, NOW);
		books.putSeasonBack(101, 102, 2, NOW);
		expect(followed()).toBe(at(7));
		books.takeOutSeason(101, 3, NOW);
		books.putSeasonBack(101, 103, 3, NOW);
		expect(followed()).toBe(at(7));
	});
});

/**
 * MIGHT BE SEASON N OF <SHOW> (doc/WORKS.md, "A season added later"): the
 * offer a series added later gets, and every reason it gets none. The shows
 * here are made up; the fixture's Work is taken away, since a series in a
 * Work is offered nothing.
 */
describe('MIGHT BE SEASON N OF <SHOW>', () => {
	const lantern = (id: number, title: string, key = `aniyomi:7:/hl-${id}`) => {
		series({
			id,
			key,
			folder: `Anime/HL ${id}`,
			title,
			rating: 0,
			favourite: 0,
			addedAt: at(id - 200),
			season: 1,
			read: 'none'
		});
		insert(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`, [id, `Anime/HL ${id}`]);
		episode(id, 1, 1, 'no');
		return id;
	};
	beforeEach(() => {
		// `works_ended` too, as the seed clears it: deleting Work 5 fills it.
		db.exec(`DELETE FROM work_series; DELETE FROM works; DELETE FROM works_ended;`);
		lantern(201, 'Harbor Lanterns');
		lantern(202, 'Harbor Lanterns Season 2');
	});

	it('offers a merged show its next season, with the reason the board words', () => {
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3');
		expect(books.seasonOfferFor(203, false)).toEqual({
			showId: 201,
			name: 'Harbor Lanterns',
			merged: true,
			season: 3,
			reason: 'SAME SOURCE · THE SAME TITLE WITH “SEASON 3” · THAT SHOW HAS 2 SEASONS, 2 EPISODES',
			key: 'show:aniyomi:7:/hl-201'
		});
		// The show itself, and a season inside it, are offered nothing.
		expect(books.seasonOfferFor(201, false)).toBeNull();
		expect(books.seasonOfferFor(202, false)).toBeNull();
	});

	it('offers an anime of one season its second, which GROUP AS ONE SHOW would merge', () => {
		expect(books.seasonOfferFor(202, false)).toEqual({
			showId: 201,
			name: 'Harbor Lanterns',
			merged: false,
			season: 2,
			reason: 'SAME SOURCE · THE SAME TITLE WITH “SEASON 2” · THAT SERIES HAS 1 SEASON, 1 EPISODE',
			key: 'show:aniyomi:7:/hl-201'
		});
		// Nothing is offered the other way round: the first season names no marker.
		expect(books.seasonOfferFor(201, false)).toBeNull();
	});

	it('takes an anime on its own for a first season only when its title names none', () => {
		db.prepare(`UPDATE series SET title = 'Harbor Lanterns Season 3' WHERE id = 201`).run();
		// "Season 2" does not follow a "Season 3" standing alone.
		expect(books.seasonOfferFor(202, false)).toBeNull();
	});

	it('offers nothing from another source, for another show, or past the next season', () => {
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3', 'aniyomi:9:/elsewhere');
		lantern(204, 'Harbor Lanterns of the North Season 3');
		lantern(205, 'Harbor Lanterns Season 5');
		expect(books.seasonOfferFor(203, false)).toBeNull();
		expect(books.seasonOfferFor(204, false)).toBeNull();
		expect(books.seasonOfferFor(205, false)).toBeNull();
	});

	it('offers nothing for a hidden series with reveal off, and only a show hidden the same way', () => {
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3');
		library.setHidden([203], true);
		expect(books.seasonOfferFor(203, false)).toBeNull();
		// Reveal on: a hidden newcomer cannot join a visible show.
		expect(books.seasonOfferFor(203, true)).toBeNull();
		library.setHidden([201], true);
		expect(books.seasonOfferFor(203, true)?.showId).toBe(201);
		expect(books.seasonOfferFor(203, false)).toBeNull();
	});

	it('offers nothing to a series in a Work, nor a show one of a Work', () => {
		lantern(203, 'Harbor Lanterns Season 2', 'aniyomi:7:/hl-203');
		const work = insert(`INSERT INTO works (name, created_at, order_mode) VALUES (?, ?, 'hand')`, [
			'Lanterns',
			NOW
		]);
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, 1)`, [work, 202]);
		expect(books.seasonOfferFor(202, false)).toBeNull();
		insert(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, 2)`, [work, 201]);
		expect(books.seasonOfferFor(203, false)).toBeNull();
	});

	it('NOT THIS never offers that show to that series again, and its UNDO brings it back', () => {
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3');
		const key = books.seasonOfferFor(203, false)!.key;
		books.declineSeasonOffer(203, key, NOW);
		expect(books.seasonOfferFor(203, false)).toBeNull();
		books.undoSeasonDecline(203, key);
		expect(books.seasonOfferFor(203, false)?.showId).toBe(201);
	});

	it('a source key longer than the library file keeps is cut, and NOT THIS still holds', () => {
		const long = `aniyomi:7:/${'x'.repeat(600)}`;
		db.prepare(`UPDATE series SET origin_key = ? WHERE id = 201`).run(long);
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3');
		const key = books.seasonOfferFor(203, false)!.key;
		// `tmdb_offers_declined.offer` is `text(500)` in the library file.
		expect(key).toBe(`show:${long.slice(0, 480)}`);
		books.declineSeasonOffer(203, key, NOW);
		expect(books.seasonOfferFor(203, false)).toBeNull();
	});

	it('ADD AS SEASON N makes the newcomer the season FOLLOW follows', () => {
		db.prepare(`UPDATE series SET followed_at = ? WHERE id = 202`).run(at(6));
		books.mergeSeasons({ seriesIds: [201, 202], name: 'Harbor Lanterns', now: NOW });
		lantern(203, 'Harbor Lanterns Season 3');
		const offer = books.seasonOfferFor(203, false)!;
		books.appendSeasons({ showId: offer.showId, seriesIds: [203], now: NOW });
		expect(facts.followOrigin(201, db)).toEqual({ key: 'aniyomi:7:/hl-203', season: 3 });
		expect(db.prepare(`SELECT followed_at FROM series WHERE id = 201`).get()).toEqual({
			followed_at: at(6)
		});
		// Once in the show, it is offered nothing.
		expect(books.seasonOfferFor(203, false)).toBeNull();
	});
});
