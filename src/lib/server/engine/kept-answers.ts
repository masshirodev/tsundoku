import { createHash } from 'node:crypto';
import { getDb } from '../db.ts';
import type { EngineManga } from './backend.ts';

/**
 * What a source last answered, kept in the library for the web edition
 * (doc/BROWSE.md, "While the engine starts"). Its engine starts again on every
 * visit, so the first seconds of a source's page have nothing of the source's
 * to draw; what it said last time is drawn until it answers.
 *
 * The first page of POPULAR and of LATEST, and a previewed series' title. Never
 * a search or a filtered list, which say what someone looked for. The rows are
 * the source's own words, never the results made from them: what is hidden, in
 * the library or added since is worked out when they are drawn. No cover is
 * kept: its address is the engine's own, so asking for it would wait on the
 * very start these rows are drawn through.
 *
 * Whether to keep is the caller's word (a route's: the edition, and never in
 * incognito). An extension installed again, updated or removed takes its rows
 * with it, since its sources' rows go (`ON DELETE CASCADE`).
 */

export type KeptList = 'popular' | 'latest';

/** At most this many of each, the oldest going first. */
export const MAX_LISTS = 60;
export const MAX_TITLES = 200;
/** A list longer than this is not worth the storage it takes. */
const MAX_BYTES = 256 * 1024;
/** How long the same answer again is not written again: a visit's reloads. */
const SAME_MS = 60 * 60 * 1000;

/** What an answer was asked with: a setting changes what a source lists. Hashed, since a setting can be a password. */
const stamp = (settings: string) => createHash('sha256').update(settings).digest('hex');

/**
 * Puts one answer away, and lets the oldest past `max` go, in one transaction:
 * in a tab each commit is a write to the browser's storage. The same answer
 * again within the hour writes nothing. Never fails its caller, whose own answer is the point:
 * an extension removed while its source was answering has no row to hang from.
 */
function put(
	sourceId: string,
	what: string,
	settings: string,
	answer: unknown,
	max: number,
	now: number
) {
	const db = getDb();
	const text = JSON.stringify(answer);
	if (text.length > MAX_BYTES) return;
	const key = stamp(settings);
	const list = what.startsWith('series:') ? 0 : 1;
	try {
		const same = db
			.prepare(
				`SELECT 1 FROM kept_answers WHERE source_id = ? AND what = ? AND settings = ? AND answer = ? AND kept_at > ?`
			)
			.get(sourceId, what, key, text, now - SAME_MS);
		if (same) return;
		db.transaction(() => {
			db.prepare(
				`INSERT INTO kept_answers (source_id, what, is_list, settings, answer, kept_at) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (source_id, what) DO UPDATE SET settings = excluded.settings,
					answer = excluded.answer, kept_at = excluded.kept_at`
			).run(sourceId, what, list, key, text, now);
			db.prepare(
				`DELETE FROM kept_answers WHERE is_list = @list AND (source_id, what) IN (
					SELECT source_id, what FROM kept_answers WHERE is_list = @list
					ORDER BY kept_at DESC, rowid DESC LIMIT -1 OFFSET @max)`
			).run({ list, max });
		})();
	} catch (e) {
		console.warn(`tsundoku: a source's answer was not kept: ${(e as Error).message}`);
	}
}

function read<T>(sourceId: string, what: string, settings: string): T | null {
	const row = getDb()
		.prepare(`SELECT answer FROM kept_answers WHERE source_id = ? AND what = ? AND settings = ?`)
		.get(sourceId, what, stamp(settings)) as { answer: string } | undefined;
	return row ? (JSON.parse(row.answer) as T) : null;
}

export function keepList(
	sourceId: string,
	list: KeptList,
	settings: string,
	rows: EngineManga[],
	now = Date.now()
) {
	put(
		sourceId,
		list,
		settings,
		rows.map(({ url, title, author, status }) => ({ url, title, author, status })),
		MAX_LISTS,
		now
	);
}

export const keptList = (sourceId: string, list: KeptList, settings: string) =>
	read<EngineManga[]>(sourceId, list, settings);

export const keepTitle = (
	sourceId: string,
	id: string,
	settings: string,
	title: string,
	now = Date.now()
) => put(sourceId, `series:${id}`, settings, title, MAX_TITLES, now);

export const keptTitle = (sourceId: string, id: string, settings: string) =>
	read<string>(sourceId, `series:${id}`, settings);

/** A source's settings changed, or its version: nothing it said before stands. */
export function forgetKept(sourceId: string): void {
	getDb().prepare(`DELETE FROM kept_answers WHERE source_id = ?`).run(sourceId);
}
