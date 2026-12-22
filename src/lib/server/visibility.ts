import type Database from 'better-sqlite3';

/**
 * The one rule for what is hidden (doc/LIBRARY.md, "Hidden means hidden"),
 * as SQL over `series s JOIN roots r`. Every read that honours reveal uses
 * these, and nothing else spells the rule out.
 *
 * A series is hidden when it is hidden itself, or when its root is hidden and
 * it hasn't been made public. UNHIDE on a series in a hidden root (all of
 * Hentoid, Mihon's local folder) sets `public`, so one book can come out
 * without the rest of the root following it.
 */
export const hiddenOf = (series: string, root: string) =>
	`(${series}.hidden = 1 OR (${root}.hidden = 1 AND ${series}.public = 0))`;

// A change to the rule needs a migration rung that re-creates the highlight
// and Work-cover triggers (db.ts): a shipped database keeps the text it ran.
export const HIDDEN_SQL = hiddenOf('s', 'r');
export const VISIBLE_SQL = `(s.hidden = 0 AND (r.hidden = 0 OR s.public = 1))`;

export const visibleWhere = (reveal: boolean) => (reveal ? '1' : VISIBLE_SQL);

/**
 * In the library, not a browsing record (doc/READING-ONLINE.md): a series
 * opened from a source's preview without ADD is on no shelf, in no count, never
 * searched, linked or suggested. HISTORY and the readers are the only places
 * that see one; every read that lists the library adds this.
 */
export const IN_LIBRARY_SQL = `s.in_library = 1`;

/** The library as the viewer may see it: visible, and in it rather than a browsing record. */
export const libraryWhere = (reveal: boolean) =>
	reveal ? IN_LIBRARY_SQL : `${VISIBLE_SQL} AND ${IN_LIBRARY_SQL}`;

/** A series the viewer may open by id: its id, its kind, and whether it is hidden. */
export type SeenSeries = { id: number; kind: string; hidden: boolean };

/**
 * The series behind an id, or null when the viewer may not see it: hidden
 * while reveal is off, or a merge's placeholder (`reserve_at`, an id UNGROUP
 * gives back, which is no series with reveal on as off). A browsing record
 * (`in_library = 0`) is found: the readers open one (doc/READING-ONLINE.md),
 * and whether a screen takes one is that screen's own question, asked after
 * this. Takes the connection, so this file imports nothing and `db.ts` can
 * build its triggers from the rule above.
 */
export function visibleSeries(
	db: Database.Database,
	id: number,
	reveal: boolean
): SeenSeries | null {
	const row = db
		.prepare(
			`SELECT s.id, s.kind, ${HIDDEN_SQL} AS hidden FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id = ? AND s.reserve_at IS NULL AND ${visibleWhere(reveal)}`
		)
		.get(id) as { id: number; kind: string; hidden: number } | undefined;
	return row ? { id: row.id, kind: row.kind, hidden: row.hidden === 1 } : null;
}

/** An entry the viewer may open by id, and its series. */
export type SeenEntry = { id: number; seriesId: number };

/** The entry behind an id, or null when its series is one `visibleSeries` refuses. */
export function visibleEntry(db: Database.Database, id: number, reveal: boolean): SeenEntry | null {
	const row = db
		.prepare(
			`SELECT e.id, e.series_id FROM entries e JOIN series s ON s.id = e.series_id
			JOIN roots r ON r.id = s.root_id
			WHERE e.id = ? AND s.reserve_at IS NULL AND ${visibleWhere(reveal)}`
		)
		.get(id) as { id: number; series_id: number } | undefined;
	return row ? { id: row.id, seriesId: row.series_id } : null;
}
