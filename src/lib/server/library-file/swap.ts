import type Database from 'better-sqlite3';
import { readAfter, ratingAfter, marked } from '../../library-file/merge.ts';
import { settingGoesBack } from '../../library-file/putback.ts';
import { ENTRY_CHILDREN, SERIES_CHILDREN } from '../../library-file/records.ts';
import { SETTINGS_IN, SOURCE_SWITCHES } from '../../library-file/settings.ts';
import { pairKey } from '../../library/dupes.ts';
import { reconcileDuplicates } from '../duplicates.ts';
import { scopeOf } from '../tombstones.ts';
import { HIDDEN_SQL } from '../visibility.ts';
import { markUnmarked } from '../db.ts';
import { factsOf, matcher } from './facts.ts';
import { goesIn } from './rule.ts';
import { insertFrom } from './tables.ts';
import { addressInFile } from './write.ts';

/**
 * Moves a filled library (attached as `opened`, fill.ts) into this one, in the
 * caller's transaction (doc/LIBRARY-FILE.md, "The open" and "The merge"). Into an
 * empty library everything is new; into one with series, library-file/merge.ts
 * says what happens to each, as it did for the preview.
 *
 * Each file row is first given the id it has or will have here, in `temp.map_*`;
 * the rest is set by set: it holds every request, and another process' write,
 * while it runs.
 */

/** Ids are given from above these: the highest ever used here, in UNDO's copy, or by an open before. */
export type Above = { series: number; entries: number; highlights: number };

const highest = (db: Database.Database, sql: string) =>
	(db.prepare(sql).get() as { n: number | null }).n ?? 0;

/**
 * A device keeps chapters by their entry's id, so one that meant another
 * chapter would be opened from its cache. `series.id` and `entries.id` are given
 * again once the highest is gone; a highlight's never is.
 */
export function idsAbove(
	db: Database.Database,
	copy: string | null,
	tops: { series: number; entries: number }[]
): Above {
	const in_ = ['main', ...(copy ? [copy] : [])];
	const of = (table: string) =>
		Math.max(...in_.map((s) => highest(db, `SELECT MAX(id) AS n FROM ${s}.${table}`)));
	return {
		series: Math.max(of('series'), ...tops.map((t) => t.series)),
		entries: Math.max(of('entries'), ...tops.map((t) => t.entries)),
		highlights: Math.max(
			of('highlights'),
			highest(db, `SELECT seq AS n FROM main.sqlite_sequence WHERE name = 'highlights'`)
		)
	};
}

export type How = {
	/** REPLACE THIS LIBRARY: what SAVE would put in a file goes first. */
	replace: boolean;
	/** The viewer's, when they pressed: what they weren't shown is never changed without a word. */
	reveal: boolean;
	takeRatings: boolean;
	takeSettings: boolean;
};

export type Took = {
	/** Shelves made here for it. */
	shelves: string[];
	/** Of the ALL DEVICES rows. */
	settings: number;
	/** Series here that are read further than they were. */
	moved: number[];
	/** Series that show here and were hidden in the file: counted with reveal on alone. */
	apart: number[];
	top: { series: number; entries: number };
};

/** Where each picture waiting goes, by its highlight's number in the file: one already here needs none. */
export type Pictures = { was: number; id: number }[];

type Run = (sql: string, ...args: unknown[]) => Database.RunResult;
/** Of a season of the file's, in `f`, and a series made here, in `m`: one of its entries came to it. */
const CAME = `EXISTS (SELECT 1 FROM opened.entries o JOIN temp.map_entry e ON e.was = o.id
	WHERE o.series_id = f.series_id AND o.season IS f.season AND e.series = m.id)`;
const runner =
	(db: Database.Database): Run =>
	(sql, ...args) =>
		db.prepare(sql).run(...args);
const reader =
	(db: Database.Database) =>
	<T>(sql: string, ...args: unknown[]) =>
		db.prepare(sql).all(...args) as T[];

// ---- who is who ------------------------------------------------------------------------

export type Plan = {
	how: How;
	above: Above;
	/** What each series here becomes: its rating, its FAV. */
	series: { id: number; rating: number; favourite: boolean; promote: number | null }[];
	entries: { id: number; was: number; now: ReturnType<typeof readAfter>['now'] }[];
	/** REPLACE's: the ones that go, and the ones whose reading is cleared for the file's. */
	gone: number[];
	cleared: number[];
	moved: number[];
	apart: number[];
	/** Series the viewer was shown: the only ones TAKE THE FILE'S reaches. */
	counted: number[];
	pictures: Pictures;
	/** Highlights REPLACE takes away. */
	unmarked: number[];
};

/** What a made series is of the file's: all of it, or only the seasons nobody here holds. */
const PART = { whole: 0, withItsOwn: 1, without: 2 } as const;

/**
 * Who every row of the file is here, written to `temp.map_*`. Asked just before the
 * transaction, with nothing let in between, since the pictures are named by it.
 *
 * A show of the file's can be two rows of `map_series`: the series here that has one
 * of its seasons, and one made for the seasons nobody here holds (`part`), which
 * takes the key of its first (`key`) where the show's own season is elsewhere.
 * `main` is the one that stands for it where only one can: the one with that season.
 */
export function planOpen(db: Database.Database, above: Above, how: How): Plan {
	const rule = goesIn(how.reveal ? 'all' : 'shown');
	const here = factsOf(db, 'main', rule);
	const file = factsOf(db, 'opened');
	const { match } = matcher(here, how.reveal);
	// `map_entry.season` is the number an entry has here, which NULL can be (a flat list).
	// `map_season`: a season of the file's that stands here, on `id`, under another number.
	db.exec(`DROP TABLE IF EXISTS temp.map_series; DROP TABLE IF EXISTS temp.map_entry; DROP TABLE IF EXISTS temp.map_high;
		DROP TABLE IF EXISTS temp.map_season;
		CREATE TEMP TABLE map_series (was INTEGER, id INTEGER, made INTEGER, own INTEGER, part INTEGER, main INTEGER, key TEXT);
		CREATE INDEX temp.map_series_was ON map_series (was);
		CREATE TEMP TABLE map_entry (was INTEGER PRIMARY KEY, id INTEGER, series INTEGER, made INTEGER, season INTEGER);
		CREATE TEMP TABLE map_high (was INTEGER PRIMARY KEY, id INTEGER, series INTEGER, entry INTEGER, how TEXT);
		CREATE TEMP TABLE map_season (was INTEGER, season INTEGER, id INTEGER, now INTEGER, PRIMARY KEY (was, season));`);
	const putSeries = db.prepare(`INSERT INTO temp.map_series VALUES (?, ?, ?, ?, ?, ?, ?)`);
	const putEntry = db.prepare(`INSERT INTO temp.map_entry VALUES (?, ?, ?, ?, ?)`);
	const putSeason = db.prepare(`INSERT INTO temp.map_season VALUES (?, ?, ?, ?)`);
	const plan: Plan = {
		how,
		above,
		series: [],
		entries: [],
		gone: [],
		cleared: [],
		moved: [],
		apart: [],
		counted: [],
		pictures: [],
		unmarked: []
	};
	const met = new Set<number>();
	const facts = new Map<number, { rating: number; favourite: boolean; promote: number | null }>();
	const moved = new Set<number>();
	db.transaction(() => {
		for (const f of file.values()) {
			const m = match(f);
			const made = f.id + above.series;
			if (!m) {
				putSeries.run(f.id, made, 1, 1, PART.whole, 1, null);
				f.entryIds.forEach((e, i) =>
					putEntry.run(e, e + above.entries, made, 1, f.marks[i].season)
				);
				continue;
			}
			// Not the viewer's to replace: each stays exactly as it is, and takes nothing.
			const still = new Set(
				how.replace && !how.reveal ? m.rows.flatMap((r) => (r.hidden ? [r.id] : [])) : []
			);
			const rows = m.rows.filter((r) => !still.has(r.id));
			for (const r of rows) met.add(r.id);
			let leftover = false;
			/** The seasons nobody here holds, each by its key, with its number. */
			const unheld = new Map<string, number>();
			f.marks.forEach((mark, i) => {
				const at = m.pairs[i];
				const was = f.entryIds[i];
				const lands = m.lands[i];
				if (lands !== null && still.has(lands)) return;
				if (at !== null) {
					const to = m.entries[at];
					putEntry.run(was, to.id, to.series, 0, m.seasons[i]);
					const before = m.facts.marks[at];
					if (how.replace) plan.entries.push({ id: to.id, was, now: mark });
					else if (marked(mark)) {
						const after = readAfter(before, mark);
						plan.entries.push({ id: to.id, was, now: after.now });
						if (after.moved) moved.add(to.series);
					}
					return;
				}
				const to = lands ?? made;
				if (lands === null) {
					leftover = true;
					if (mark.home !== null) unheld.set(mark.home, mark.season ?? 0);
				} else if (mark.readAt !== null || mark.position !== null) moved.add(to);
				// Into a season here: under the number that season has here.
				putEntry.run(was, was + above.entries, to, 1, m.seasons[i]);
			});
			// Every part of it is hidden here: nothing of it is for them.
			if (rows.length === 0 && !leftover) continue;
			if (m.split) {
				if (leftover) putSeries.run(f.id, made, 1, 1, PART.whole, 1, null);
				else putSeries.run(f.id, m.to.id, 0, 0, PART.whole, 1, null);
				continue;
			}
			const withItsOwn = f.key !== null && unheld.has(f.key);
			if (rows.length > 0) {
				putSeries.run(f.id, m.to.id, 0, 1, PART.whole, withItsOwn ? 0 : 1, null);
				// Its seasons' links and answers follow their seasons, as the entries do.
				for (const [home, season] of f.seasons) {
					const n = season === null ? null : m.numberHere(home, season);
					if (n && n.id === m.to.id) putSeason.run(f.id, season, n.id, n.season);
				}
			}
			if (leftover)
				putSeries.run(
					f.id,
					made,
					1,
					1,
					withItsOwn ? PART.withItsOwn : PART.without,
					withItsOwn || rows.length === 0 ? 1 : 0,
					withItsOwn ? null : ([...unheld].sort((a, b) => a[1] - b[1])[0]?.[0] ?? null)
				);
			if (rows.length === 0) continue;
			const counted = how.reveal || (!f.hidden && !m.to.hidden);
			if (f.hidden && !m.to.hidden) plan.apart.push(m.to.id);
			if (counted) plan.counted.push(m.to.id);
			const now = facts.get(m.to.id) ?? {
				rating: how.replace ? 0 : m.to.rating,
				favourite: how.replace ? false : m.to.favourite,
				promote: null
			};
			facts.set(m.to.id, {
				rating: ratingAfter(now.rating, f.rating, how.takeRatings && counted),
				favourite: now.favourite || f.favourite,
				// Only browsed here, and in the library there: in it.
				promote: now.promote ?? (!m.to.inLibrary && f.inLibrary ? f.id : null)
			});
		}
	})();
	plan.moved = how.replace ? [] : [...moved];
	plan.series = [...facts].map(([id, f]) => ({ id, ...f }));
	if (how.replace)
		for (const s of here.values())
			if (s.saved) (met.has(s.id) ? plan.cleared : plan.gone).push(s.id);
	highlights(db, plan, rule.highlight);
	return plan;
}

/** A highlight carries no id: it is the same one when it marks the same place, made at the same moment. */
function highlights(db: Database.Database, plan: Plan, shown: string): void {
	const all = reader(db);
	type High = { id: number; same: string; copy: string; hidden: number };
	const same = `json_array(h.kind, h.made_at, h.number, h.season, h.page, h.clip_in, h.block, h.block_offset, h.quote)`;
	const here = new Map<string, High>();
	for (const h of all<High>(
		`SELECT h.id, ${same} AS same, h.copy_path AS copy, h.hidden FROM main.highlights h ORDER BY h.id`
	))
		if (!here.has(h.same)) here.set(h.same, h);
	const put = db.prepare(`INSERT INTO temp.map_high VALUES (?, ?, ?, ?, ?)`);
	const met = new Set<number>();
	db.transaction(() => {
		for (const h of all<High & { series: number | null; entry: number | null; kept: number }>(
			`SELECT h.id, ${same} AS same, h.copy_path AS copy, h.hidden, COALESCE(e.series, s.id) AS series, e.id AS entry,
				((h.series_id IS NULL OR s.id IS NOT NULL) AND (h.entry_id IS NULL OR e.id IS NOT NULL)) AS kept
			FROM opened.highlights h LEFT JOIN temp.map_series s ON s.was = h.series_id AND s.main = 1
			LEFT JOIN temp.map_entry e ON e.was = h.entry_id ORDER BY h.id`
		)) {
			if (!h.kept) continue;
			const was = here.get(h.same);
			// What REPLACE doesn't show stays exactly as it is.
			const still = plan.how.replace && !plan.how.reveal && was?.hidden === 1;
			const how = !was ? 'new' : was.copy === '' && h.copy !== '' && !still ? 'fill' : 'same';
			const id = was?.id ?? h.id + plan.above.highlights;
			if (was) met.add(was.id);
			put.run(h.id, id, h.series, h.entry, how);
			if (how !== 'same' && h.copy !== '') plan.pictures.push({ was: h.id, id });
		}
	})();
	if (!plan.how.replace) return;
	const on = new Set([...plan.gone, ...plan.cleared]);
	plan.unmarked = all<{ id: number; series: number | null }>(
		`SELECT h.id, h.series_id AS series FROM main.highlights h WHERE ${shown}`
	)
		.filter((h) => !met.has(h.id) && (h.series === null || on.has(h.series)))
		.map((h) => h.id);
}

// ---- REPLACE's first half --------------------------------------------------------------

const list = (db: Database.Database, name: string, ids: number[]) => {
	db.exec(`DROP TABLE IF EXISTS temp.${name}; CREATE TEMP TABLE ${name} (id INTEGER PRIMARY KEY);`);
	const put = db.prepare(`INSERT INTO temp.${name} VALUES (?)`);
	for (const id of ids) put.run(id);
};

/**
 * Takes away what SAVE in the viewer's mode would have put in a file. A series both
 * have keeps its row and its files, with its reading cleared: what follows is then
 * the merge, and it has the file's.
 */
function clearFor(db: Database.Database, plan: Plan): void {
	const run = runner(db);
	const rule = goesIn(plan.how.reveal ? 'all' : 'shown');
	list(db, 'gone', plan.gone);
	list(db, 'cleared', plan.cleared);
	list(db, 'unmarked', plan.unmarked);
	// Before the series that carry them go. `standsFor`'s own rule, for a person.
	run(
		plan.how.reveal
			? `DELETE FROM main.person_favourites`
			: `DELETE FROM main.person_favourites AS p WHERE EXISTS (
				SELECT 1 FROM main.tags t JOIN (
					SELECT tag_id, series_id FROM main.series_tags
					UNION SELECT et.tag_id, e.series_id FROM main.entry_tags et JOIN main.entries e ON e.id = et.entry_id
				) x ON x.tag_id = t.id JOIN main.series s ON s.id = x.series_id JOIN main.roots r ON r.id = s.root_id
				WHERE t.namespace = p.namespace AND t.value = p.value AND s.in_library = 1 AND ${rule.series})`
	);
	run(`DELETE FROM main.highlights WHERE id IN temp.unmarked`);
	const both = `(SELECT id FROM temp.gone UNION ALL SELECT id FROM temp.cleared)`;
	run(`DELETE FROM main.reading_events WHERE series_id IN ${both}`);
	run(`DELETE FROM main.history_removed WHERE series_id IN ${both}`);
	run(`DELETE FROM main.collection_series WHERE series_id IN ${both}`);
	run(`DELETE FROM main.work_series WHERE series_id IN ${both}`);
	run(
		`DELETE FROM main.works WHERE reserve_at IS NULL
			AND (SELECT COUNT(*) FROM main.work_series ws WHERE ws.work_id = works.id) < 2`
	);
	run(`DELETE FROM main.entries WHERE series_id IN temp.gone`);
	run(`DELETE FROM main.series WHERE id IN temp.gone`);
	// What REPLACE promises of a series both have: the file's, backwards too.
	run(
		`UPDATE main.entries SET read_at = NULL, unread_at = NULL, last_opened_at = NULL, last_position = NULL,
			last_offset = NULL, rating = 0, favourite = 0 WHERE series_id IN temp.cleared`
	);
	// A shelf a hidden series is still on stays, and says nothing of why.
	run(
		`DELETE FROM main.collections WHERE id NOT IN (SELECT collection_id FROM main.collection_series)
			AND name NOT IN (SELECT name FROM opened.collections)`
	);
}

// ---- the write -------------------------------------------------------------------------

/**
 * Empty here, so the file fills it. What a reader answers or edits is never
 * filled: a synopsis emptied here, or a status, is one (`setHere`), and stays as
 * it was set. One that is filled brings whose it is in the file with it, so a
 * source's next answer doesn't take a reader's words for its own.
 */
const FILLS = {
	series: ['status', 'description', 'source_url', 'cover_url', 'source'],
	entries: ['title', 'scanlator', 'volume', 'language', 'duration_s', 'thumb_url', 'ranobe_unit']
} as const;

/** The filled ones that say whose they are. */
const WHOSE = ['description', 'status'] as const;

/** A link and the answer that there is none: whichever this library has, it keeps. */
const INSTEAD: Record<string, string> = {
	series_links: 'link_decisions',
	link_decisions: 'series_links',
	series_season_links: 'season_link_decisions',
	season_link_decisions: 'series_season_links',
	series_tmdb_links: 'tmdb_link_searches',
	tmdb_link_searches: 'series_tmdb_links',
	ranobe_links: 'ranobe_decisions',
	ranobe_decisions: 'ranobe_links'
};

/** What else of a show's is said of its own season, by its key. */
const ITS_OWN = ['tmdb_offers_declined', 'series_former_keys'];

export function takeIn(
	db: Database.Database,
	plan: Plan,
	job: { importId: number; jobId: number }
): Took {
	const run = runner(db);
	const all = reader(db);
	// `series.cover_entry` and `entries.edition_of` point ahead: asked at the end.
	db.pragma('defer_foreign_keys = ON');
	if (plan.how.replace) clearFor(db, plan);
	// A file saved before whose each fact is was kept says it of none: its renames are read as ours were.
	markUnmarked(db, 'opened');

	const entryOf = (col: string) => `(SELECT m.id FROM temp.map_entry m WHERE m.was = ${col})`;
	/** The same, of an entry that went to the series itself: another's is nothing it can point at. */
	const ownEntryOf = (col: string) =>
		`(SELECT x.id FROM temp.map_entry x WHERE x.was = ${col} AND x.series = m.id)`;
	// What is a group's own goes to none of the series its books are here.
	const ofSeries = (table: string, made = false) =>
		`opened.${table} t JOIN temp.map_series m ON m.was = t.series_id AND m.${made ? 'made' : 'own'} = 1`;
	const ofEntry = (table: string) =>
		`opened.${table} t JOIN temp.map_entry m ON m.was = t.entry_id`;

	// Opening a file is asking for what is in it, as ADD is: deleted here once,
	// it comes in (doc/DELETING.md, "A tombstone keeps it gone").
	liftOpened(db);

	run(
		`INSERT OR IGNORE INTO main.roots (name, path, hidden) SELECT name, path, hidden FROM opened.roots
		WHERE id IN (SELECT root_id FROM opened.series s JOIN temp.map_series m ON m.was = s.id WHERE m.made = 1)`
	);
	const root = `(SELECT r.id FROM main.roots r JOIN opened.roots o ON o.path = r.path WHERE o.id = t.root_id)`;
	run(
		insertFrom(
			db,
			'series',
			`opened.series t JOIN temp.map_series m ON m.was = t.id WHERE m.made = 1 ORDER BY t.id`,
			{
				id: 'm.id',
				root_id: root,
				scan_job_id: String(job.jobId),
				cover_entry: ownEntryOf('t.cover_entry'),
				// One season of a show is known by that season's name, where the file has it.
				title: `CASE WHEN m.part = ${PART.whole} THEN t.title ELSE COALESCE((SELECT MAX(NULLIF(f.source_title, ''))
					FROM opened.series_season_facts f WHERE f.series_id = t.id AND ${CAME} HAVING COUNT(*) = 1), t.title) END`,
				// The address of the season that is elsewhere.
				source_url: `CASE WHEN m.part = ${PART.without} THEN '' ELSE t.source_url END`,
				// A group some of whose books were here already keeps no key of theirs.
				origin_key: `CASE WHEN m.part = ${PART.without} THEN m.key
					WHEN EXISTS (SELECT 1 FROM main.series x WHERE x.origin_key = t.origin_key) THEN NULL ELSE t.origin_key END`
			}
		)
	);
	const promote = db.prepare(
		`UPDATE main.series SET in_library = 1, scan_job_id = ?, hidden = MAX(hidden, (SELECT hidden FROM opened.series WHERE id = ?)),
			added_at = (SELECT added_at FROM opened.series WHERE id = ?) WHERE id = ?`
	);
	const settle = db.prepare(`UPDATE main.series SET rating = ?, favourite = ? WHERE id = ?`);
	for (const s of plan.series) {
		if (s.promote !== null) promote.run(job.jobId, s.promote, s.promote, s.id);
		settle.run(s.rating, s.favourite ? 1 : 0, s.id);
	}
	run(
		insertFrom(
			db,
			'entries',
			`opened.entries t JOIN temp.map_entry m ON m.was = t.id WHERE m.made = 1 ORDER BY t.id`,
			{
				id: 'm.id',
				series_id: 'm.series',
				edition_of: entryOf('t.edition_of'),
				season: 'm.season'
			}
		)
	);
	const read = db.prepare(
		`UPDATE main.entries SET read_at = ?, unread_at = ?, last_opened_at = ?, last_position = ?, last_offset = ? WHERE id = ?`
	);
	for (const { id, now } of plan.entries)
		read.run(now.readAt, now.unreadAt, now.openedAt, now.position, now.offset, id);
	list(db, 'counted', [...new Set(plan.counted)]);
	const take = `e.rating = 0${plan.how.takeRatings ? ' OR e.series_id IN temp.counted' : ''}`;
	run(
		`UPDATE main.entries AS e SET rating = CASE WHEN f.rating != 0 AND (${take}) THEN f.rating ELSE e.rating END,
			favourite = MAX(e.favourite, f.favourite)
		FROM (SELECT m.id AS at, t.rating, t.favourite FROM opened.entries t JOIN temp.map_entry m ON m.was = t.id
			WHERE m.made = 0 AND (t.rating != 0 OR t.favourite = 1)) f WHERE e.id = f.at`
	);
	for (const [table, map] of [
		['series', 'map_series'],
		['entries', 'map_entry']
	] as const) {
		const own = table === 'series' ? ' AND m.own = 1' : '';
		const whose = table === 'series' ? WHOSE : [];
		const setHere = (c: string) =>
			(whose as readonly string[]).includes(c) ? ` AND h.${c}_set_at IS NULL` : '';
		const empty = (c: string) => `(COALESCE(h.${c}, '') = ''${setHere(c)})`;
		const marks = whose.flatMap((c) =>
			[`${c}_set_at`, `source_${c}`, `seen_${c}`].map(
				(m) => `${m} = CASE WHEN ${empty(c)} THEN f.${m} ELSE h.${m} END`
			)
		);
		run(
			`UPDATE main.${table} AS h SET ${FILLS[table]
				.map((c) => `${c} = CASE WHEN ${empty(c)} THEN COALESCE(f.${c}, h.${c}) ELSE h.${c} END`)
				.concat(marks)
				.join(', ')}
			FROM (SELECT m.id AS at, t.* FROM opened.${table} t JOIN temp.${map} m ON m.was = t.id WHERE m.made = 0${own}) f
			WHERE h.id = f.at AND (${FILLS[table].map((c) => `(${empty(c)} AND COALESCE(f.${c}, '') != '')`).join(' OR ')})`
		);
	}

	covers(db, entryOf, ownEntryOf);

	for (const { table } of SERIES_CHILDREN) {
		// What makes a show of seasons is this library's for one that is here.
		const made = table === 'series_season_facts';
		const instead = INSTEAD[table];
		const seasonal = table.startsWith('series_season_') || table.startsWith('season_');
		/** A season's link or answer, which goes to the number its season has here (`map_season`). */
		const mapped = seasonal && !made;
		/** The number its season's entries are at here, NULL for a flat list. */
		const season = mapped ? `CASE WHEN n.was IS NULL THEN t.season ELSE n.now END` : 't.season';
		/** The row's own season: a flat list's is 0, as an anime's own link is read (db.ts). */
		const row = mapped
			? `CASE WHEN n.was IS NULL THEN t.season ELSE COALESCE(n.now, 0) END`
			: 't.season';
		const answered =
			instead &&
			`(m.made = 1 OR NOT EXISTS (SELECT 1 FROM main.${instead} i WHERE i.series_id = m.id
				${seasonal ? `AND i.season = ${row} AND i.part = t.part` : ''}
				${instead === 'tmdb_link_searches' ? 'AND i.decision IS NOT NULL' : ''}))`;
		const where = [
			answered,
			seasonal &&
				`((m.made = 1 AND m.part = ${PART.whole}) OR EXISTS (SELECT 1 FROM main.entries e WHERE e.series_id = m.id AND e.season IS ${season}))`,
			// The same number here can be another season: one that is a series of its own.
			seasonal &&
				!made &&
				`(m.made = 1 OR NOT EXISTS (SELECT 1 FROM opened.series_season_facts f
					WHERE f.series_id = t.series_id AND f.season = t.season AND (
						EXISTS (SELECT 1 FROM main.series x WHERE x.origin_key = f.origin_key AND x.id != m.id)
						OR EXISTS (SELECT 1 FROM main.series_season_facts x WHERE x.origin_key = f.origin_key AND x.series_id != m.id))))`,
			// A link, an answer and a key it left are its own season's, wherever that is.
			!seasonal &&
				(instead || ITS_OWN.includes(table)) &&
				`(m.part != ${PART.without} AND (m.main = 1 OR m.made = 1))`,
			// A key some series here has is not one another left.
			table === 'series_former_keys' &&
				`t.origin_key NOT IN (SELECT origin_key FROM main.series WHERE origin_key IS NOT NULL)`
		].filter(Boolean);
		const from = mapped
			? `${ofSeries(table)} LEFT JOIN temp.map_season n ON n.was = t.series_id AND n.season = t.season AND n.id = m.id`
			: ofSeries(table, made);
		run(
			insertFrom(
				db,
				table,
				`${from}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`,
				mapped ? { series_id: 'm.id', season: row } : { series_id: 'm.id' },
				'OR IGNORE'
			)
		);
	}
	for (const { table } of ENTRY_CHILDREN)
		run(insertFrom(db, table, ofEntry(table), { entry_id: 'm.id' }, 'OR IGNORE'));

	run(
		`INSERT OR IGNORE INTO main.tags (namespace, value) SELECT namespace, value FROM opened.tags ORDER BY id`
	);
	for (const [table, owner, map] of [
		['series_tags', 'series_id', '(SELECT * FROM temp.map_series WHERE own = 1)'],
		['entry_tags', 'entry_id', 'temp.map_entry']
	])
		// Tags are the reader's to edit: the file's only where there are none.
		run(
			`INSERT OR IGNORE INTO main.${table} (${owner}, tag_id) SELECT m.id, g.id FROM opened.${table} t
			JOIN ${map} m ON m.was = t.${owner} JOIN opened.tags o ON o.id = t.tag_id
			JOIN main.tags g ON g.namespace = o.namespace AND g.value = o.value
			WHERE m.made = 1 OR NOT EXISTS (SELECT 1 FROM main.${table} x WHERE x.${owner} = m.id)`
		);

	// The same entry, kind and moment is the same reading: joined, never twice.
	run(
		insertFrom(
			db,
			'reading_events',
			`opened.reading_events t JOIN temp.map_series m ON m.was = t.series_id AND m.main = 1
				LEFT JOIN temp.map_entry e ON e.was = t.entry_id
			WHERE (t.entry_id IS NULL OR e.was IS NOT NULL)
				AND ((m.made = 1 AND (e.was IS NULL OR e.made = 1)) OR NOT EXISTS (SELECT 1 FROM main.reading_events r
					WHERE r.series_id = COALESCE(e.series, m.id) AND r.at = t.at AND r.kind = t.kind AND r.entry_id IS e.id))
			ORDER BY t.id`,
			{ id: null, series_id: 'COALESCE(e.series, m.id)', entry_id: 'e.id' }
		)
	);

	const shelves = all<{ name: string }>(
		`SELECT name FROM opened.collections WHERE name NOT IN (SELECT name FROM main.collections)
		ORDER BY position, id`
	).map((s) => s.name);
	for (const name of shelves)
		run(
			`INSERT INTO main.collections (name, position)
			SELECT ?, COALESCE(MAX(position), -1) + 1 FROM main.collections`,
			name
		);
	run(
		`INSERT OR IGNORE INTO main.collection_series (collection_id, series_id)
		SELECT c.id, m.id FROM ${ofSeries('collection_series')}
		JOIN opened.collections o ON o.id = t.collection_id JOIN main.collections c ON c.name = o.name`
	);
	works(db);
	run(insertFrom(db, 'person_favourites', `opened.person_favourites t`, {}, 'OR IGNORE'));
	answers(db);

	// After the series and their entries, whose triggers give an orphan here the
	// series that came back: these already know theirs.
	const path = (col: string) =>
		`CASE WHEN t.${col} = '' THEN '' ELSE substr(t.${col}, 1, instr(t.${col}, '/'))
			|| m.id || substr(t.${col}, instr(t.${col}, '.')) END`;
	run(
		insertFrom(
			db,
			'highlights',
			`opened.highlights t JOIN temp.map_high m ON m.was = t.id WHERE m.how = 'new' ORDER BY t.id`,
			{
				id: 'm.id',
				series_id: 'm.series',
				entry_id: 'm.entry',
				copy_path: path('copy_path'),
				still_path: path('still_path'),
				// On a series hidden here, hidden as it is, whatever the file said.
				hidden: `MAX(t.hidden, COALESCE((SELECT ${HIDDEN_SQL} FROM main.series s JOIN main.roots r ON r.id = s.root_id
					WHERE s.id = m.series), 0))`
			}
		)
	);
	run(
		`UPDATE main.highlights AS h SET copy_path = f.copy, still_path = f.still, copy_bytes = f.copy_bytes
		FROM (SELECT m.id AS at, ${path('copy_path')} AS copy, ${path('still_path')} AS still, t.copy_bytes
			FROM opened.highlights t JOIN temp.map_high m ON m.was = t.id WHERE m.how = 'fill') f WHERE h.id = f.at`
	);
	if (plan.how.replace)
		run(
			`UPDATE main.highlights AS h SET note = f.note, colour = f.colour, deleted_at = NULL
			FROM (SELECT m.id AS at, t.note, t.colour FROM opened.highlights t JOIN temp.map_high m ON m.was = t.id
				WHERE m.how != 'new') f WHERE h.id = f.at${plan.how.reveal ? '' : ' AND h.hidden = 0'}`
		);

	const asSaved = addressInFile(db);
	for (const [table, address] of [
		['engine_repos', 'base'],
		['novel_repos', 'url']
	]) {
		const had = new Set(
			all<{ a: string }>(`SELECT ${address} AS a FROM main.${table}`).flatMap((r) => [
				r.a,
				asSaved(r.a)
			])
		);
		for (const r of all<{ id: number; a: string }>(
			`SELECT id, ${address} AS a FROM opened.${table} ORDER BY id`
		))
			if (!had.has(r.a))
				run(insertFrom(db, table, `opened.${table} t WHERE t.id = ?`, { id: null }), r.id);
	}
	// What was read there was told there: it is not news to Ranobe from here.
	run(
		`INSERT OR IGNORE INTO main.ranobe_units (unit, work, read_at, sent_at)
		SELECT e.ranobe_unit, l.work, MAX(e.read_at), MAX(e.read_at) FROM opened.entries e
		JOIN opened.ranobe_links l ON l.series_id = e.series_id JOIN temp.map_entry m ON m.was = e.id
		WHERE e.ranobe_unit IS NOT NULL AND e.read_at IS NOT NULL GROUP BY e.ranobe_unit`
	);
	const settings = takeSettings(db, plan);

	run(
		`INSERT OR IGNORE INTO main.import_series (import_id, series_id, created)
		SELECT ?, m.id, m.made FROM temp.map_series m JOIN opened.series s ON s.id = m.was
		WHERE s.in_library = 1`,
		job.importId
	);
	// Only browsed here before: to its reader it came in new.
	for (const s of plan.series)
		if (s.promote !== null)
			run(
				`UPDATE main.import_series SET created = 1 WHERE import_id = ? AND series_id = ?`,
				job.importId,
				s.id
			);
	// Two scanlators' copies of one chapter, now that each side's are in.
	const grown = all<{ id: number }>(
		`SELECT DISTINCT e.series AS id FROM temp.map_entry e WHERE e.made = 1
			AND e.series NOT IN (SELECT id FROM temp.map_series WHERE made = 1)`
	).map((s) => s.id);
	if (grown.length > 0) reconcileDuplicates(grown, db);
	db.exec(
		`DROP TABLE temp.map_series; DROP TABLE temp.map_entry; DROP TABLE temp.map_high; DROP TABLE temp.map_season;`
	);
	return {
		shelves,
		settings,
		moved: plan.moved,
		apart: plan.apart,
		top: {
			series: highest(db, `SELECT MAX(id) AS n FROM main.series`),
			entries: highest(db, `SELECT MAX(id) AS n FROM main.entries`)
		}
	};
}

/**
 * A cover chosen in the file, where none ever was here (BACK TO AUTOMATIC is a
 * choice too): the picture may exist nowhere else. A choice is several columns,
 * and goes over whole or not at all. A volume's is on any entry of its file, so
 * one chosen here on another of them stands.
 */
function covers(
	db: Database.Database,
	entryOf: (col: string) => string,
	ownEntryOf: (col: string) => string
): void {
	const run = runner(db);
	const rest = ['cover_picture', 'cover_cut', 'cover_from', 'cover_set_at'];
	const set = rest.map((c) => `${c} = f.${c}`).join(', ');
	run(
		`UPDATE main.series AS h SET cover_entry = f.at_entry, cover_page = f.cover_page, ${set}
		FROM (SELECT m.id AS at, ${ownEntryOf('t.cover_entry')} AS at_entry, t.cover_page, ${rest.map((c) => `t.${c}`).join(', ')}
			FROM opened.series t JOIN temp.map_series m ON m.was = t.id WHERE m.made = 0 AND m.own = 1) f
		WHERE h.id = f.at AND h.cover_picture = '' AND h.cover_entry IS NULL AND h.cover_set_at IS NULL
			AND (f.cover_picture != '' OR (f.at_entry IS NOT NULL AND f.cover_page IS NOT NULL))`
	);
	run(
		`UPDATE main.entries AS h SET cover_page = f.cover_page, ${set}
		FROM (SELECT m.id AS at, t.cover_page, ${rest.map((c) => `t.${c}`).join(', ')}
			FROM opened.entries t JOIN temp.map_entry m ON m.was = t.id WHERE m.made = 0) f
		WHERE h.id = f.at AND h.cover_picture = '' AND h.cover_page IS NULL AND h.cover_set_at IS NULL
			AND (f.cover_picture != '' OR f.cover_page IS NOT NULL)
			AND NOT EXISTS (SELECT 1 FROM main.entries x WHERE x.series_id = h.series_id AND x.file = h.file
				AND x.file != '' AND x.id != h.id AND (x.cover_picture != '' OR x.cover_set_at IS NOT NULL))`
	);
}

/** ALL DEVICES' rows only when asked; a source's switches only for one this library doesn't know. */
function takeSettings(db: Database.Database, plan: Plan): number {
	const all = reader(db);
	const put = db.prepare(
		`INSERT INTO main.settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
	);
	const known = new Set([
		...all<{ id: string }>(
			`SELECT id FROM main.engine_sources UNION SELECT 'ln:' || id FROM main.novel_plugins`
		).map((s) => s.id),
		...all<{ key: string }>(`SELECT key FROM main.settings WHERE key LIKE 'source.%'`).map((s) =>
			s.key.slice(s.key.indexOf(':') + 1)
		)
	]);
	let n = 0;
	for (const { key, value } of all<{ key: string; value: string }>(
		`SELECT key, value FROM opened.settings`
	)) {
		if (!settingGoesBack(key)) continue;
		const source = SOURCE_SWITCHES.find((s) => key.startsWith(s.prefix));
		if (source ? known.has(key.slice(source.prefix.length)) : !plan.how.takeSettings) continue;
		put.run(key, value);
		if (SETTINGS_IN.includes(key)) n++;
	}
	return n;
}

/**
 * The series here that a Work's cover was taken from in the file. One this open
 * leaves alone (hidden here) is said by -1: the cover was its, and isn't shown.
 */
const COVER_PART = `CASE WHEN t.cover_part IS NULL THEN NULL ELSE COALESCE((SELECT m.id FROM temp.map_series m WHERE m.was = t.cover_part AND m.main = 1), -1) END`;

/**
 * A Work comes in when none of its parts is in one here. Where its parts are in
 * one, and only one, the parts that came in new join it at its end; any other is as
 * the reader left it.
 */
function works(db: Database.Database): void {
	const run = runner(db);
	const all = reader(db);
	const base = highest(db, `SELECT MAX(id) AS n FROM main.works`);
	const parts = Map.groupBy(
		all<{ work: number; was: number; id: number; made: number; on: number | null }>(
			`SELECT t.work_id AS work, t.series_id AS was, m.id, m.made, w.work_id AS "on" FROM opened.work_series t
			JOIN temp.map_series m ON m.was = t.series_id LEFT JOIN main.work_series w ON w.series_id = m.id
			ORDER BY t.work_id, t.position, m.main DESC`
		),
		(p) => p.work
	);
	for (const [work, of] of parts) {
		const ids = [...new Set(of.map((p) => p.id))];
		const on = new Set(of.flatMap((p) => p.on ?? []));
		if (on.size === 0) {
			// Two of the file's parts, and not one show that came in as two.
			if (new Set(of.map((p) => p.was)).size < 2 || ids.length < 2) continue;
			run(
				insertFrom(db, 'works', `opened.works t WHERE t.id = ?`, {
					id: `t.id + ${base}`,
					cover_part: COVER_PART
				}),
				work
			);
			ids.forEach((id, i) =>
				run(
					`INSERT INTO main.work_series (work_id, series_id, position) VALUES (?, ?, ?)`,
					work + base,
					id,
					i + 1
				)
			);
		} else if (on.size === 1) {
			const [to] = on;
			// Its picture may exist nowhere else: taken where none was ever chosen here.
			run(
				`UPDATE main.works AS h SET cover_picture = f.cover_picture, cover_cut = f.cover_cut,
					cover_from = f.cover_from, cover_set_at = f.cover_set_at, cover_part = f.part
				FROM (SELECT t.*, ${COVER_PART} AS part FROM opened.works t WHERE t.id = ?) f
				WHERE h.id = ? AND h.cover_picture = '' AND h.cover_set_at IS NULL AND f.cover_picture != ''`,
				work,
				to
			);
			for (const p of of)
				if (p.made === 1 && p.on === null)
					run(
						`INSERT OR IGNORE INTO main.work_series (work_id, series_id, position)
						SELECT ?, ?, COALESCE(MAX(position), 0) + 1 FROM main.work_series WHERE work_id = ?`,
						to,
						p.id,
						to
					);
		}
	}
}

/** The reader's answers about several series or books, whose keys are their ids as text. */
function answers(db: Database.Database): void {
	const all = reader(db);
	const ids = (map: string) =>
		new Map(
			all<{ was: number; id: number }>(
				`SELECT was, id FROM temp.${map}${map === 'map_series' ? ' WHERE main = 1' : ''}`
			).map((m) => [m.was, m.id])
		);
	const series = ids('map_series');
	const group = db.prepare(
		`INSERT OR IGNORE INTO main.suggestion_dismissals (series_ids, dismissed_at) VALUES (?, ?)`
	);
	for (const d of all<{ series_ids: string; dismissed_at: number }>(
		`SELECT series_ids, dismissed_at FROM opened.suggestion_dismissals`
	)) {
		const was = d.series_ids.split(',').map(Number);
		const now = [...new Set(was.flatMap((id) => series.get(id) ?? []))].sort((a, b) => a - b);
		if (now.length === was.length) group.run(now.join(','), d.dismissed_at);
	}
	const part = db.prepare(
		`INSERT OR IGNORE INTO main.work_dismissals (series_ids, dismissed_at) VALUES (?, ?)`
	);
	for (const d of all<{ series_ids: string; dismissed_at: number }>(
		`SELECT series_ids, dismissed_at FROM opened.work_dismissals`
	)) {
		const [what, moment, id] = d.series_ids.split(':');
		const now = series.get(Number(id));
		if (now !== undefined) part.run(`${what}:${moment}:${now}`, d.dismissed_at);
	}
	const settled = all<{ pair: string; decision: string; at: number; applied_at: number }>(
		`SELECT pair, decision, at, applied_at FROM opened.dupe_decisions`
	);
	if (settled.length === 0) return;
	const entries = ids('map_entry');
	const pair = db.prepare(
		`INSERT OR IGNORE INTO main.dupe_decisions (pair, decision, at, applied_at) VALUES (?, ?, ?, ?)`
	);
	for (const d of settled) {
		const [a, b] = d.pair.split(',').map((id) => entries.get(Number(id)));
		if (a !== undefined && b !== undefined && a !== b)
			pair.run(pairKey(a, b), d.decision, d.at, d.applied_at);
	}
}

/** Lifts the tombstones of what comes in, each at no source's scope or at its series' own. */
function liftOpened(db: Database.Database): void {
	const buried = db
		.prepare(
			`SELECT t.key, t.scope, k.own FROM main.tombstones t JOIN (
				SELECT s.origin_key AS key, s.origin_key AS own FROM opened.series s
					JOIN temp.map_series m ON m.was = s.id WHERE s.origin_key IS NOT NULL
				UNION SELECT e.source_url, s.origin_key FROM opened.entries e JOIN temp.map_entry m ON m.was = e.id
					JOIN opened.series s ON s.id = e.series_id WHERE e.source_url != ''
				UNION SELECT o.origin_key, s.origin_key FROM opened.entry_origins o
					JOIN temp.map_entry m ON m.was = o.entry_id JOIN opened.entries e ON e.id = o.entry_id JOIN opened.series s ON s.id = e.series_id
			) k ON k.key = t.key`
		)
		.all() as { key: string; scope: string; own: string | null }[];
	const lift = db.prepare(`DELETE FROM main.tombstones WHERE key = ? AND scope = ?`);
	for (const b of buried)
		if (b.scope === '' || b.scope === scopeOf(b.own)) lift.run(b.key, b.scope);
}
