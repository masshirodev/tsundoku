import type Database from 'better-sqlite3';

/**
 * Tombstones (doc/DELETING.md, "A tombstone keeps it gone"): what the reader
 * deleted, by the keys the importers find it by, a series' origin key and each
 * chapter's or book's source URL. A scan, a sync or a backup restore honours
 * them; an ADD the reader presses lifts them, for that series and its
 * chapters only, because pressing ADD is the reader changing their mind.
 */

/** Buries `keys` under `title`: the next scan or restore passes them by. */
export function bury(db: Database.Database, keys: string[], title: string, now: number): void {
	const put = db.prepare(
		`INSERT OR REPLACE INTO tombstones (key, title, deleted_at) VALUES (?, ?, ?)`
	);
	for (const k of keys) if (k) put.run(k, title, now);
}

/** Whether a key was deleted here. The empty key never is: a chapter with no URL has nothing to bury. */
export function buriedTest(db: Database.Database): (key: string) => boolean {
	const get = db.prepare(`SELECT 1 FROM tombstones WHERE key = ?`);
	return (key) => key !== '' && get.get(key) !== undefined;
}

/** Lifts the tombstones of exactly these keys, and returns how many there were. */
export function lift(db: Database.Database, keys: string[]): number {
	const del = db.prepare(`DELETE FROM tombstones WHERE key = ?`);
	let n = 0;
	for (const k of new Set(keys)) if (k) n += del.run(k).changes;
	return n;
}

/**
 * Lifts a series' own tombstones: its origin key, the source URL of each of its
 * chapters or books, and each grouped book's own key. What ADD on a browsing
 * record lifts (`keepOrPromote`), as the record was opened past them.
 */
export function liftSeries(db: Database.Database, seriesId: number): number {
	const keys = db
		.prepare(
			`SELECT origin_key AS k FROM series WHERE id = ?
			UNION ALL SELECT source_url FROM entries WHERE series_id = ?
			UNION ALL SELECT eo.origin_key FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
				WHERE e.series_id = ?`
		)
		.all(seriesId, seriesId, seriesId) as { k: string | null }[];
	return lift(
		db,
		keys.map((r) => r.k ?? '')
	);
}
