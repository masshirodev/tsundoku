import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { getSetting, setSetting } from '../settings.ts';
import { keyFamily, keyKind, sourceOfKey } from '../../library/downloads.ts';
import { downloadsHere, edition } from '../edition.ts';
import { SOURCE_KINDS, type SourceKind } from '../../library/kinds.ts';
import { entryOriginSql } from '../season-facts.ts';
import { dropPartials, episodePartials } from '../partials.ts';

/**
 * tsundoku's download queue (doc/DOWNLOADS.md): chapters, as
 * entries, waiting for the worker. Keyed by tsundoku's own rows; what a
 * source calls them is the worker's business (engine_series,
 * engine_chapters). A novel's chapters wait in the same queue (doc/NOVELS.md,
 * "Downloading"), so PAUSE, the queue screen, RETRY and ↑ TO THE
 * TOP are one; the novel worker takes those, the engine's the rest.
 */

/**
 * Which worker a queued row is for: a novel plugin's, the engine's for a
 * manga, the engine's episode lane for an anime (doc/ANIME.md), by its
 * series' key; or the OPDS keep's, for a server's book kept offline
 * (doc/OPDS.md, "Kept offline"), which is no source family and needs no engine.
 */
export type QueueKind = SourceKind | 'opds';

/**
 * A server's series key begins so: `OPDS_PREFIX` (opds/library.ts), not
 * imported, since that module reaches this one through the importer.
 * `tests/opds-keep-db.spec.ts` holds the two together.
 */
const OPDS_KEY = 'opds:';
const isOpdsKey = (key: string | null): boolean => !!key && key.startsWith(OPDS_KEY);

/**
 * The worker a queued row's series key sends it to: the OPDS keep for a
 * server's book, else its family's kind (`keyKind`, `SOURCE_KINDS`). Asked
 * for the OPDS key first, or a book would go to the Mihon worker and fail
 * there three times. A key that is no family's (Hentoid's, a folder's, an
 * EPUB's, none) never enters the queue (`enqueue` asks `sourceOfKey` first),
 * so one here is a series whose key changed after its chapter was queued; it
 * stays in the engine's lane, the Mihon worker's, which fails it as it fails
 * any chapter its source cannot be asked for.
 */
export const queueKindOf = (key: string | null): QueueKind =>
	isOpdsKey(key) ? 'opds' : (keyKind(key) ?? SOURCE_KINDS.mihon);
const ofKind = (r: QueueRow, kind: QueueKind | undefined) => kind === undefined || r.kind === kind;

/**
 * An OPDS book's lane: its server's, by the origin its series' key names, so
 * one server downloads one book at a time and several servers go side by side.
 */
function opdsLaneOf(key: string): string {
	const feed = key.slice(OPDS_KEY.length).split('#')[0];
	try {
		return `${OPDS_KEY}${new URL(feed).origin}`;
	} catch {
		return OPDS_KEY;
	}
}

/**
 * SQL that keeps a queue's row of a chapter, episode or novel and leaves a
 * server's book out: what every screen of the download queue reads, which
 * an OPDS book never reaches (it has its own, doc/OPDS.md). [e] and [s] name
 * the row's entry and series.
 */
export const notOpdsSql = (e: string, s: string) =>
	`COALESCE(${entryOriginSql(e, s)}, '') NOT LIKE '${OPDS_KEY}%'`;

/** After this many tries a chapter is FAILED and waits for RETRY. */
export const MAX_TRIES = 3;

export type QueueRow = {
	entryId: number;
	seriesId: number;
	sourceId: string;
	kind: QueueKind;
	state: 'queued' | 'downloading' | 'failed';
	tries: number;
	failure: string;
	/**
	 * A failed row's last error, as its lane wrote it. On a row waiting for room
	 * (`failure = 'full'`) it is the bytes its lane waits for, a whole number in
	 * text (`roomNeeded`), or empty where the lane said none: the novel lane, or
	 * a lane only a refused write holds (lane.ts' `laneHasRoom`).
	 */
	error: string;
	nextAt: number;
	donePages: number;
	pages: number;
	position: number;
};

/**
 * Queues [entryIds] after everything already queued, in the order given.
 * Only what can be downloaded: a chapter of a series from a source (a Mihon
 * one or a novel plugin's) whose family this edition downloads, with no file,
 * not queued already. Every door ends here, FOLLOW's step included. Returns
 * how many were queued.
 */
export function enqueue(
	entryIds: number[],
	now = Date.now(),
	db: Database.Database = getDb()
): number {
	const on = edition();
	const row = db.prepare(
		`SELECT e.id, e.series_id, ${entryOriginSql('e', 's')} AS origin_key
		FROM entries e JOIN series s ON s.id = e.series_id
		WHERE e.id = ? AND e.available = 0 AND e.source_url != ''
			AND NOT EXISTS (SELECT 1 FROM download_queue q WHERE q.entry_id = e.id)`
	);
	return db.transaction(() => {
		const ok: { id: number; seriesId: number }[] = [];
		for (const id of entryIds) {
			const r = row.get(id) as
				{ id: number; series_id: number; origin_key: string | null } | undefined;
			const family = keyFamily(r?.origin_key ?? null);
			if (!r || !family || !downloadsHere(on, family)) continue;
			ok.push({ id: r.id, seriesId: r.series_id });
		}
		return putLast(ok, now, db);
	})();
}

/**
 * Puts [rows] at the end of the queue, in the order given, each once. The
 * doors decide what may enter: `enqueue` for a source's chapters, the OPDS
 * keep's own for a server's books (opds/keep.ts).
 */
export function putLast(
	rows: { id: number; seriesId: number }[],
	now = Date.now(),
	db: Database.Database = getDb()
): number {
	const queued = db.prepare(`SELECT 1 FROM download_queue WHERE entry_id = ?`);
	const put = db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, queued_at) VALUES (?, ?, ?, ?)`
	);
	return db.transaction(() => {
		let at = (
			db.prepare(`SELECT COALESCE(MAX(position), 0) AS p FROM download_queue`).get() as {
				p: number;
			}
		).p;
		let n = 0;
		for (const r of rows) {
			if (queued.get(r.id)) continue;
			put.run(r.id, r.seriesId, ++at, now);
			n++;
		}
		return n;
	})();
}

/**
 * Takes [entryIds] out of the queue: ✕ and CANCEL. They stay NOT DOWNLOADED.
 * An episode taken out takes the `.partial` a stopped process left of it,
 * at once: the start-up sweep looks for one only beside a queued episode, so
 * none would look again (doc/DOWNLOADS.md, "What a stopped process left").
 * The sweep's hour does not apply: a row taken out here is not `downloading`,
 * so no lane of this process is writing its file. At a computer's launcher
 * handover the old process may still be (partials.ts), its row put back to
 * `queued` by the new process's `recover`; the file goes all the same, since
 * the episode is no longer wanted, and the old process's try then finds no
 * file to probe or rename, and fails.
 */
export function dequeue(entryIds: number[], db: Database.Database = getDb()): void {
	const del = db
		.prepare(
			`DELETE FROM download_queue WHERE entry_id = ? AND state != 'downloading' RETURNING entry_id`
		)
		.pluck();
	const gone = db.transaction(() => entryIds.filter((id) => del.get(id) !== undefined))();
	dropPartials(episodePartials(gone, db));
}

/** RETRY: a failed chapter back in the queue where it was, its tries counted afresh. */
export function retry(entryIds: number[], db: Database.Database = getDb()): void {
	const set = db.prepare(
		`UPDATE download_queue SET state = 'queued', tries = 0, failure = '', error = '', next_at = 0 WHERE entry_id = ? AND state = 'failed'`
	);
	db.transaction(() => entryIds.forEach((id) => set.run(id)))();
}

/** ↑ TO THE TOP: a series' queued chapters before everything else, in their own order. */
export function toTheTop(seriesId: number, db: Database.Database = getDb()): void {
	db.transaction(() => {
		const first = (
			db.prepare(`SELECT COALESCE(MIN(position), 0) AS p FROM download_queue`).get() as {
				p: number;
			}
		).p;
		const rows = db
			.prepare(`SELECT entry_id FROM download_queue WHERE series_id = ? ORDER BY position`)
			.all(seriesId) as { entry_id: number }[];
		const set = db.prepare(`UPDATE download_queue SET position = ? WHERE entry_id = ?`);
		rows.forEach((r, i) => set.run(first - rows.length + i, r.entry_id));
	})();
}

/**
 * The queue's rows, in its order. A server's book kept offline is in the same
 * table but on no screen of the queue's: left out unless [which] asks for
 * them (the OPDS keep's lane), so every reader of the chapters' queue (the
 * series screens, FOLLOW, DOWNLOADS) is unchanged by them.
 */
export function queueRows(
	db: Database.Database = getDb(),
	which: 'chapters' | 'opds' = 'chapters'
): QueueRow[] {
	return (
		db
			.prepare(
				`SELECT q.entry_id, q.series_id, ${entryOriginSql('e', 's')} AS origin_key, e.origin_source,
					q.state, q.tries, q.failure, q.error,
					q.next_at, q.done_pages, q.pages, q.position
				FROM download_queue q JOIN series s ON s.id = q.series_id
				JOIN entries e ON e.id = q.entry_id ORDER BY q.position`
			)
			.all() as {
			entry_id: number;
			series_id: number;
			origin_key: string;
			origin_source: string;
			state: QueueRow['state'];
			tries: number;
			failure: string;
			error: string;
			next_at: number;
			done_pages: number;
			pages: number;
			position: number;
		}[]
	)
		.filter((r) => isOpdsKey(r.origin_key) === (which === 'opds'))
		.map((r) => ({
			entryId: r.entry_id,
			seriesId: r.series_id,
			// A chapter kept from the source the series left downloads from there
			// (doc/MOVE.md), so its lane is that source's too. A server's book, its server's.
			sourceId: isOpdsKey(r.origin_key)
				? opdsLaneOf(r.origin_key)
				: r.origin_source || sourceOfKey(r.origin_key) || '',
			kind: queueKindOf(r.origin_key),
			state: r.state,
			tries: r.tries,
			failure: r.failure,
			error: r.error,
			nextAt: r.next_at,
			donePages: r.done_pages,
			pages: r.pages,
			position: r.position
		}));
}

/** One worker's chapters, in the queue's order. */
export const queueOf = (kind: QueueKind, db: Database.Database = getDb()): QueueRow[] =>
	queueRows(db, kind === 'opds' ? 'opds' : 'chapters').filter((r) => ofKind(r, kind));

/**
 * The chapters to start now: the first ready one of each source not already
 * downloading, up to [lanes] sources at once. One chapter per source at a
 * time, since the engine serialises calls into an extension anyway, and the
 * sites are kinder to a reader than to a crawler. [kind] keeps to one
 * worker's chapters.
 */
export function nextUp(
	lanes: number,
	now = Date.now(),
	db: Database.Database = getDb(),
	kind?: QueueKind
): QueueRow[] {
	const rows = kind === undefined ? queueRows(db) : queueOf(kind, db);
	const busy = new Set(rows.filter((r) => r.state === 'downloading').map((r) => r.sourceId));
	const picked: QueueRow[] = [];
	for (const r of rows) {
		if (busy.size + picked.length >= lanes) break;
		if (r.state !== 'queued' || r.nextAt > now || busy.has(r.sourceId)) continue;
		if (picked.some((p) => p.sourceId === r.sourceId)) continue;
		picked.push(r);
	}
	return picked;
}

/**
 * How long to wait before trying a chapter again: longer each time, and
 * longer for a site that asked to slow down or a WebView still coming.
 * Capped, so a chapter that failed overnight isn't still waiting at noon.
 */
export function backoffMs(tries: number, failure: string): number {
	// A WebView extension's browser downloads once, in a minute or so: asking
	// again every 15 s would only spend the chapter's tries on it.
	const base = failure === 'rate-limited' || failure === 'webview' ? 60_000 : 15_000;
	return Math.min(base * 2 ** Math.max(0, tries - 1), 30 * 60_000);
}

/** A try failed: back in the queue after its backoff, or FAILED once it has had its tries. */
export function failed(
	entryId: number,
	failure: string,
	error: string,
	now = Date.now(),
	db: Database.Database = getDb()
): void {
	const r = db.prepare(`SELECT tries FROM download_queue WHERE entry_id = ?`).get(entryId) as
		{ tries: number } | undefined;
	if (!r) return;
	const tries = r.tries + 1;
	// A chapter the source doesn't list won't appear by retrying, nor a book
	// bigger than the room left (opds/keep.ts) fit by trying again, nor an
	// episode sent in a way a tab doesn't keep yet (anime/download.ts) be kept.
	const final =
		tries >= MAX_TRIES ||
		failure === 'not-at-source' ||
		failure === 'too-big' ||
		failure === 'not-yet';
	db.prepare(
		`UPDATE download_queue SET state = ?, tries = ?, failure = ?, error = ?, next_at = ?, done_pages = 0 WHERE entry_id = ?`
	).run(
		final ? 'failed' : 'queued',
		tries,
		failure,
		error.slice(0, 500),
		final ? 0 : now + backoffMs(tries, failure),
		entryId
	);
}

/** What a chapter waits for, that is no fault of its own and spends no try. */
export type Wait =
	/** No room left (doc/DOWNLOADS.md, "A full device waits"). */
	| 'full'
	/** Nothing to ask with: no network, or no engine. */
	| 'down';

/**
 * How long a row waits for an engine or a network that isn't there, before
 * it is asked again: every lane's, so an engine restarting for an update
 * costs a queue no try anywhere (doc/DOWNLOADS.md, "Tries").
 */
export const DOWN_WAIT_MS = 30_000;

/** Puts a chapter back as it was, waiting for `why`: queued, its tries untouched. */
export function waitFor(
	entryId: number,
	why: Wait,
	nextAt = 0,
	db: Database.Database = getDb()
): void {
	db.prepare(
		`UPDATE download_queue SET state = 'queued', failure = ?, error = '', next_at = ?, done_pages = 0 WHERE entry_id = ?`
	).run(why, nextAt, entryId);
}

/**
 * What a row waiting for room waits for, said on it for the queue screen
 * (doc/DOWNLOADS.md, "A full device waits"): [need] bytes, or nothing when
 * the lane knows no size that holds it (0). Written in the row, not kept in
 * memory: a tab's lanes run in the tab that leads, and another tab's server
 * reads the same database but not that memory. Only a marked row takes it,
 * and only a change is written, so the queue's version moves only when the
 * size does.
 */
export function roomNeeded(entryId: number, need: number, db: Database.Database = getDb()): void {
	const said = need > 0 ? String(Math.ceil(need)) : '';
	db.prepare(
		`UPDATE download_queue SET error = ? WHERE entry_id = ? AND failure = 'full' AND error != ?`
	).run(said, entryId, said);
}

/** Whether the queue stands still for want of room, whichever chapter found it out. */
export const waitsForRoom = (db: Database.Database = getDb()): boolean =>
	db.prepare(`SELECT 1 FROM download_queue WHERE state = 'queued' AND failure = 'full'`).get() !==
	undefined;

/**
 * There is room again: no row waits for it any more; with [kind], none of that
 * lane's, since what fits one lane's write may not fit another's. The size a
 * row waited for goes with its mark (`roomNeeded`).
 */
export function roomCame(db: Database.Database = getDb(), kind?: QueueKind): void {
	if (kind === undefined) {
		db.prepare(`UPDATE download_queue SET failure = '', error = '' WHERE failure = 'full'`).run();
		return;
	}
	if (!db.prepare(`SELECT 1 FROM download_queue WHERE failure = 'full'`).get()) return;
	const clear = db.prepare(
		`UPDATE download_queue SET failure = '', error = '' WHERE entry_id = ? AND failure = 'full'`
	);
	for (const r of queueOf(kind, db)) if (r.failure === 'full') clear.run(r.entryId);
}

/**
 * PAUSE and RESUME, the setting Suwayomi's backend keeps
 * (`downloads_paused_at`), so the screens read one place whichever backend
 * runs.
 */
export const isPaused = () => getSetting('downloads_paused_at') !== '';
export const setPaused = (paused: boolean, now = Date.now()) =>
	setSetting('downloads_paused_at', paused ? String(now) : '');

/**
 * Anything left `downloading` by a process that stopped mid-chapter goes back
 * to the queue; with [kind], only that worker's.
 */
export function recover(db: Database.Database = getDb(), kind?: QueueKind): number {
	const rows =
		kind === undefined ? [...queueRows(db), ...queueRows(db, 'opds')] : queueOf(kind, db);
	const stuck = rows.filter((r) => r.state === 'downloading');
	const put = db.prepare(
		`UPDATE download_queue SET state = 'queued', done_pages = 0 WHERE entry_id = ? AND state = 'downloading'`
	);
	return db.transaction(() => stuck.reduce((n, r) => n + put.run(r.entryId).changes, 0))();
}
