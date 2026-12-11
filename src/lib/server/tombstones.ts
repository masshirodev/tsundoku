import type Database from 'better-sqlite3';
import { KEY_PREFIX } from '../library/kinds.ts';

/**
 * Tombstones (doc/DELETING.md, "A tombstone keeps it gone"): what the reader
 * deleted, by the keys the importers find it by, a series' origin key and each
 * chapter's or book's source URL. A scan, a sync or a backup restore honours
 * them; an ADD the reader presses lifts them, for that series and its
 * chapters only, because pressing ADD is the reader changing their mind.
 *
 * A row is a key and a scope (migration 90). A series' key and a grouped
 * book's own key are buried at scope `''`: they name their source themselves.
 * A chapter's or book's URL does not: two sources that serve one site (mirrors,
 * two extensions of the same site) list the same paths. So a URL is buried at
 * the scope of the source its series came from (`scopeOf`), and keeps it gone
 * there, not at the mirror. A URL whose series named no source (a folder, a
 * Hentoid gallery, an EPUB, a server's book) stays at `''`, gone everywhere.
 */

const SOURCE_KEY = new RegExp(
	`^(${KEY_PREFIX.mihon}|${KEY_PREFIX.aniyomi}):(\\d+):.|^(${KEY_PREFIX.lnreader}):([A-Za-z0-9._-]+):.`
);

/**
 * The source a key names, as a tombstone's scope: `mihon:<source>`,
 * `aniyomi:<source>` or `lnreader:<plugin>`, the three families that download
 * from a source by its id (`keyFamily`, downloads.ts, whose parsers this
 * follows). `''` for every other key -- a Mihon download folder's
 * `mihon-dir:`, Hentoid's, an EPUB's, a folder's, a server's, a cloud's -- and
 * for no key: none of those can be a mirror of anything.
 */
export function scopeOf(key: string | null | undefined): string {
	const m = key ? SOURCE_KEY.exec(key) : null;
	if (!m) return '';
	return m[1] ? `${m[1]}:${m[2]}` : `${m[3]}:${m[4]}`;
}

/**
 * The scopes a deleted series' URLs are buried at: the source of each key the
 * series is found by (its origin key, its seasons' keys, the keys a MOVE left),
 * so a scan at any of them passes them by. `['']` when its own key names no
 * source: then its URLs are gone everywhere, as before scopes.
 */
export function scopesOf(own: string | null, others: (string | null)[] = []): string[] {
	const first = scopeOf(own);
	if (first === '') return [''];
	const out = new Set([first]);
	for (const k of others) {
		const s = scopeOf(k);
		if (s) out.add(s);
	}
	return [...out];
}

/** Buries `keys` under `title` at `scope` (a series' key at `''`): the next scan or restore passes them by. */
export function bury(
	db: Database.Database,
	keys: string[],
	title: string,
	now: number,
	scope = ''
): void {
	const put = db.prepare(
		`INSERT OR REPLACE INTO tombstones (key, scope, title, deleted_at) VALUES (?, ?, ?, ?)`
	);
	for (const k of keys) if (k) put.run(k, scope, title, now);
}

/**
 * Whether a key was deleted, for the plan whose key is `planKey`. A series'
 * key is always at `''`, so it answers the same for every plan. A URL is gone
 * when it was buried at `''` or at the plan's own source; a plan whose key
 * names no source (a folder rescanning what a source's series was deleted
 * with, a backup's `mihon-dir:` twin) cannot be a mirror, so a URL buried at
 * any source keeps it gone there too. The empty key never is: a chapter with
 * no URL has nothing to bury.
 */
export function buriedTest(
	db: Database.Database,
	planKey?: string | null
): (key: string) => boolean {
	const scope = scopeOf(planKey);
	if (scope === '') {
		const any = db.prepare(`SELECT 1 FROM tombstones WHERE key = ?`);
		return (key) => key !== '' && any.get(key) !== undefined;
	}
	const here = db.prepare(`SELECT 1 FROM tombstones WHERE key = ? AND scope IN ('', ?)`);
	return (key) => key !== '' && here.get(key, scope) !== undefined;
}

/**
 * Lifts the tombstones of exactly these keys at `''` and at `scope`, never at
 * another source's, and returns how many there were. What an ADD from one
 * source lifts: a delete at its mirror stays.
 */
export function lift(db: Database.Database, keys: string[], scope = ''): number {
	const del = db.prepare(`DELETE FROM tombstones WHERE key = ? AND scope IN ('', ?)`);
	let n = 0;
	for (const k of new Set(keys)) if (k) n += del.run(k, scope).changes;
	return n;
}

/**
 * Lifts a series' own tombstones: its origin key, the source URL of each of its
 * chapters or books, and each grouped book's own key, at `''` and at its own
 * source's scope. What ADD on a browsing record lifts (`keepOrPromote`), as the
 * record was opened past them.
 */
export function liftSeries(db: Database.Database, seriesId: number): number {
	const own = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(seriesId) as
		{ origin_key: string | null } | undefined;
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
		keys.map((r) => r.k ?? ''),
		scopeOf(own?.origin_key)
	);
}

/**
 * Whether a tombstone's key is a series' key (an origin key, or a grouped
 * book's own key) rather than a chapter's or book's URL: what migration 90
 * attributes a URL to. Only a key that names a source counts (`scopeOf`): a
 * URL is a bare path (`/g/123`), an address (`https://…`), an EPUB entry
 * (`epub:<file>!<locator>`), a folder's or a server's entry key (the series'
 * key with the file after it), or `<hentoid key>#<n>`, and none of those
 * parse as `mihon:<n>:…`, `aniyomi:<n>:…` or `lnreader:<plugin>:…`. A key that
 * names no source is never a candidate: its URLs stayed gone everywhere.
 */
export const isSourceSeriesKey = (key: string) => scopeOf(key) !== '';
