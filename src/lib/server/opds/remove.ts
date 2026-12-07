import { rmSync } from 'node:fs';
import { getDb } from '../db.ts';
import { remember, restoreRemembered } from '../import/picked.ts';
import { deleteServer, serverById, serverFor, type Server } from './servers.ts';
import { forgetServer, feedOf } from './client.ts';
import { addSeries, feedOfKey, seriesFolder } from './library.ts';
import { forgetOpdsPages } from './read.ts';

/**
 * REMOVE a server (doc/OPDS.md, "REMOVE"; the handoff's note n5). The
 * sign-in is deleted either way, and nothing on the server is touched.
 *
 * - **KEEP ITS SERIES** (the default): they stay, with what was read,
 *   ratings and shelves, as the folder's REMOVE keeps its series. Their books
 *   open again once a server holding them is added; books kept offline open
 *   now. Nothing is marked missing.
 * - **TAKE THEM OUT TOO**: each series is remembered by its key
 *   (`remembered_series`, as the folder's take-out remembers them,
 *   import/picked.ts), its kept books deleted, and the series taken out.
 *   Adding a server holding them again brings them back as they were
 *   (`bringBack`).
 */

/** Every series of the library this server holds, browsing records and hidden ones included. */
export function seriesOfServer(id: number, db = getDb()): { id: number; key: string }[] {
	const rows = db
		.prepare(`SELECT id, origin_key FROM series WHERE origin_key LIKE 'opds:%'`)
		.all() as { id: number; origin_key: string }[];
	return rows
		.filter((r) => {
			const f = feedOfKey(r.origin_key);
			return f ? serverFor(f.feed, db)?.id === id : false;
		})
		.map((r) => ({ id: r.id, key: r.origin_key }));
}

export function removeServer(id: number, takeOut: boolean, now = Date.now(), db = getDb()): number {
	const s = serverById(id, db);
	if (!s) return 0;
	const series = seriesOfServer(id, db);
	const out = db
		.transaction((): number => {
			let n = 0;
			if (takeOut) {
				const keep = db.prepare(
					`INSERT OR REPLACE INTO remembered_series (origin_key, remembered_at, state) VALUES (?, ?, ?)`
				);
				for (const x of series) {
					// A browsing record (READ without ADD) comes back as one, never
					// in the library: the memory says which it was.
					const inLibrary = (
						db.prepare(`SELECT in_library FROM series WHERE id = ?`).get(x.id) as {
							in_library: number;
						}
					).in_library;
					keep.run(
						x.key,
						now,
						JSON.stringify({ ...remember(db, x.id), browsing: inLibrary === 0 })
					);
					db.prepare(`DELETE FROM series WHERE id = ?`).run(x.id);
					n++;
				}
			}
			deleteServer(id, db);
			return n;
		})
		.immediate();
	// The books kept offline go with their series, once the rows are gone.
	if (takeOut)
		for (const x of series) rmSync(seriesFolder(x.key), { recursive: true, force: true });
	forgetServer(id);
	forgetOpdsPages();
	return out;
}

/** A series a take-out remembered, now that a server holding it is added: written again, then restored. */
export async function bringBack(s: Server, db = getDb()): Promise<number> {
	const rows = db
		.prepare(`SELECT origin_key, state FROM remembered_series WHERE origin_key LIKE 'opds:%'`)
		.all() as { origin_key: string; state: string }[];
	let n = 0;
	for (const r of rows) {
		const f = feedOfKey(r.origin_key);
		if (!f || serverFor(f.feed, db)?.id !== s.id) continue;
		try {
			const feed = await feedOf(s, f.feed);
			const browsing = (JSON.parse(r.state) as { browsing?: boolean }).browsing === true;
			addSeries(s, f.feed, feed, { alone: f.book, browsing }, db);
			if (restoreRemembered(db, r.origin_key)) n++;
		} catch {
			// The server no longer lists it, or isn't answering: the memory waits.
		}
	}
	return n;
}
