import type Database from 'better-sqlite3';
import { settingGoesBack } from '../../library-file/putback.ts';
import { ENTRY_CHILDREN, SERIES_CHILDREN } from '../../library-file/records.ts';
import { pairKey } from '../../library/dupes.ts';
import { scopeOf } from '../tombstones.ts';
import { insertFrom } from './tables.ts';

/**
 * Moves a filled library (attached as `opened`, fill.ts) into this one, in the
 * caller's transaction (doc/LIBRARY-FILE.md, "Opening"). Set by set rather than
 * row by row: it holds every request, and another process' write, while it runs.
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

/** A picture's final place, from the one it waits in: named by the highlight's id in both. */
export const finalPath = (path: string, above: number): string =>
	path.replace(/(\d+)(\.[a-z]+)$/, (_, id: string, end: string) => `${Number(id) + above}${end}`);

export type Took = {
	/** Shelves made here for it. */
	shelves: string[];
	/** Of the ALL DEVICES rows. */
	settings: number;
	top: { series: number; entries: number };
};

export function takeIn(
	db: Database.Database,
	above: Above,
	job: { importId: number; jobId: number }
): Took {
	const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
	const all = <T>(sql: string) => db.prepare(sql).all() as T[];
	// `series.cover_entry` and `entries.edition_of` point ahead: asked at the end.
	db.pragma('defer_foreign_keys = ON');

	const series = (col: string) => `${col} + ${above.series}`;
	const entry = (col: string) => `${col} + ${above.entries}`;

	// Opening a file is asking for what is in it, as ADD is: deleted here once,
	// it comes in (doc/DELETING.md, "A tombstone keeps it gone").
	liftOpened(db);

	run(
		`INSERT OR IGNORE INTO main.roots (name, path, hidden) SELECT name, path, hidden FROM opened.roots`
	);
	run(
		insertFrom(db, 'series', `opened.series t ORDER BY t.id`, {
			id: series('t.id'),
			root_id: `(SELECT m.id FROM main.roots m JOIN opened.roots o ON o.path = m.path WHERE o.id = t.root_id)`,
			scan_job_id: String(job.jobId),
			cover_entry: entry('t.cover_entry')
		})
	);
	run(
		insertFrom(db, 'entries', `opened.entries t ORDER BY t.id`, {
			id: entry('t.id'),
			series_id: series('t.series_id'),
			edition_of: entry('t.edition_of')
		})
	);
	for (const { table } of SERIES_CHILDREN)
		run(insertFrom(db, table, `opened.${table} t`, { series_id: series('t.series_id') }));
	for (const { table } of ENTRY_CHILDREN)
		run(insertFrom(db, table, `opened.${table} t`, { entry_id: entry('t.entry_id') }));

	run(
		`INSERT OR IGNORE INTO main.tags (namespace, value) SELECT namespace, value FROM opened.tags ORDER BY id`
	);
	for (const [table, owner, id] of [
		['series_tags', 'series_id', series('t.series_id')],
		['entry_tags', 'entry_id', entry('t.entry_id')]
	])
		run(
			`INSERT INTO main.${table} (${owner}, tag_id) SELECT ${id}, m.id FROM opened.${table} t
			JOIN opened.tags o ON o.id = t.tag_id
			JOIN main.tags m ON m.namespace = o.namespace AND m.value = o.value`
		);

	run(
		insertFrom(db, 'reading_events', `opened.reading_events t ORDER BY t.id`, {
			id: null,
			series_id: series('t.series_id'),
			entry_id: entry('t.entry_id')
		})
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
		SELECT m.id, ${series('t.series_id')} FROM opened.collection_series t
		JOIN opened.collections o ON o.id = t.collection_id JOIN main.collections m ON m.name = o.name`
	);

	const works = highest(db, `SELECT MAX(id) AS n FROM main.works`);
	run(insertFrom(db, 'works', `opened.works t ORDER BY t.id`, { id: `t.id + ${works}` }));
	run(
		insertFrom(db, 'work_series', `opened.work_series t`, {
			work_id: `t.work_id + ${works}`,
			series_id: series('t.series_id')
		})
	);
	run(insertFrom(db, 'person_favourites', `opened.person_favourites t`, {}, 'OR IGNORE'));
	answers(db, above);

	// After the series and their entries, whose triggers give an orphan here the
	// series that came back: these already know theirs.
	const path = (col: string) =>
		`CASE WHEN t.${col} = '' THEN '' ELSE substr(t.${col}, 1, instr(t.${col}, '/'))
			|| (t.id + ${above.highlights}) || substr(t.${col}, instr(t.${col}, '.')) END`;
	run(
		insertFrom(db, 'highlights', `opened.highlights t ORDER BY t.id`, {
			id: `t.id + ${above.highlights}`,
			series_id: series('t.series_id'),
			entry_id: entry('t.entry_id'),
			copy_path: path('copy_path'),
			still_path: path('still_path')
		})
	);

	run(insertFrom(db, 'engine_repos', `opened.engine_repos t`, { id: null }, 'OR IGNORE'));
	run(insertFrom(db, 'novel_repos', `opened.novel_repos t`, { id: null }, 'OR IGNORE'));
	// What was read there was told there: it is not news to Ranobe from here.
	run(
		`INSERT OR IGNORE INTO main.ranobe_units (unit, work, read_at, sent_at)
		SELECT e.ranobe_unit, l.work, MAX(e.read_at), MAX(e.read_at) FROM opened.entries e
		JOIN opened.ranobe_links l ON l.series_id = e.series_id
		WHERE e.ranobe_unit IS NOT NULL AND e.read_at IS NOT NULL GROUP BY e.ranobe_unit`
	);

	const settings = all<{ key: string; value: string }>(
		`SELECT key, value FROM opened.settings`
	).filter((s) => settingGoesBack(s.key));
	for (const { key, value } of settings)
		run(
			`INSERT INTO main.settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			key,
			value
		);

	run(
		`INSERT INTO main.import_series (import_id, series_id, created)
		SELECT ?, ${series('id')}, 1 FROM opened.series WHERE in_library = 1`,
		job.importId
	);
	return {
		shelves,
		settings: settings.filter((s) => !s.key.startsWith('source.')).length,
		top: {
			series: highest(db, `SELECT MAX(id) AS n FROM main.series`),
			entries: highest(db, `SELECT MAX(id) AS n FROM main.entries`)
		}
	};
}

/** The reader's answers about several series or books, whose keys are their ids as text. */
function answers(db: Database.Database, above: Above): void {
	const all = <T>(sql: string) => db.prepare(sql).all() as T[];
	const group = db.prepare(
		`INSERT OR IGNORE INTO main.suggestion_dismissals (series_ids, dismissed_at) VALUES (?, ?)`
	);
	for (const d of all<{ series_ids: string; dismissed_at: number }>(
		`SELECT series_ids, dismissed_at FROM opened.suggestion_dismissals`
	))
		group.run(
			d.series_ids
				.split(',')
				.map((id) => Number(id) + above.series)
				.sort((a, b) => a - b)
				.join(','),
			d.dismissed_at
		);
	const part = db.prepare(
		`INSERT OR IGNORE INTO main.work_dismissals (series_ids, dismissed_at) VALUES (?, ?)`
	);
	for (const d of all<{ series_ids: string; dismissed_at: number }>(
		`SELECT series_ids, dismissed_at FROM opened.work_dismissals`
	)) {
		const [what, moment, id] = d.series_ids.split(':');
		part.run(`${what}:${moment}:${Number(id) + above.series}`, d.dismissed_at);
	}
	const pair = db.prepare(
		`INSERT OR IGNORE INTO main.dupe_decisions (pair, decision, at, applied_at) VALUES (?, ?, ?, ?)`
	);
	for (const d of all<{ pair: string; decision: string; at: number; applied_at: number }>(
		`SELECT pair, decision, at, applied_at FROM opened.dupe_decisions`
	)) {
		const [a, b] = d.pair.split(',').map((id) => Number(id) + above.entries);
		pair.run(pairKey(a, b), d.decision, d.at, d.applied_at);
	}
}

/** Lifts the tombstones of what is in the file, each at no source's scope or at its series' own. */
function liftOpened(db: Database.Database): void {
	const buried = db
		.prepare(
			`SELECT t.key, t.scope, k.own FROM main.tombstones t JOIN (
				SELECT origin_key AS key, origin_key AS own FROM opened.series WHERE origin_key IS NOT NULL
				UNION SELECT e.source_url, s.origin_key FROM opened.entries e
					JOIN opened.series s ON s.id = e.series_id WHERE e.source_url != ''
				UNION SELECT o.origin_key, s.origin_key FROM opened.entry_origins o
					JOIN opened.entries e ON e.id = o.entry_id JOIN opened.series s ON s.id = e.series_id
			) k ON k.key = t.key`
		)
		.all() as { key: string; scope: string; own: string | null }[];
	const lift = db.prepare(`DELETE FROM main.tombstones WHERE key = ? AND scope = ?`);
	for (const b of buried)
		if (b.scope === '' || b.scope === scopeOf(b.own)) lift.run(b.key, b.scope);
}
