import type Database from 'better-sqlite3';
import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { zip } from '../zip-write.ts';
import { imageType } from '../engine/protocol.ts';
import { pseAddress, manifestPages } from '../../opds/feed.ts';
import type { ReadWay } from '../../opds/formats.ts';
import { askServer, ServerAway } from './client.ts';
import { liveAddress } from './servers.ts';
import { opdsBook, readWayOf, seriesFolder, type OpdsBook } from './library.ts';
import {
	nextUp,
	notOpdsSql,
	putLast,
	queueOf,
	recover,
	retry,
	type QueueRow
} from '../engine/queue.ts';
import { diskRoom, laneOf, roomFor, settleTry, startLane, type Lane } from '../engine/lane.ts';
import { edition, hasDisk } from '../edition.ts';
import { fits, roomLeft, type Room } from '../../web/room.ts';
import { HIDDEN_SQL, visibleWhere } from '../visibility.ts';
import type { KeptBook } from '../../library/downloads.ts';

/**
 * A server's book kept in the library (doc/OPDS.md, "Kept offline"; the
 * owner's answer 2): downloaded into the library's own folder (`OPDS/`, which
 * no scan reads), then read as any file is, at home or away.
 *
 * Two ways in, each with the file it writes (`keptName`):
 *
 * - **A book sent whole** (Calibre-Web) is downloaded to be read, and stays
 *   kept: the server's own file, a CBZ, a CBR, a 7z or a PDF, under its own
 *   format's extension, read by its bytes as any comic is. It comes in pieces
 *   of 8 MB (`Range`), so a large file never crosses the fetcher as one
 *   message, which Chromium caps at 64 MB; a server that ignores the range
 *   sends it whole, once.
 * - **A book streamed by page** (KEEP OFFLINE) has its pages fetched one by
 *   one and written as a CBZ, so a CBR or a PDF the server pictures page by
 *   page is kept readable too.
 *
 * **Every book waits in the download queue** (`download_queue`, keyed by its
 * entry: a book is an entry), in a lane of its own run by the lanes' one shell
 * (engine/lane.ts): one book of a server at a time, a few servers at once, its
 * tries and backoff the queue's, and a restart resumes it. No column is added:
 * the bytes come and expected sit in `done_pages` and `pages`, as an
 * episode's per-mille does. Its rows are on no screen of the chapters' queue
 * (`queueRows`).
 *
 * **A file is either whole or absent**: written beside as `.partial`, renamed
 * when complete, removed on a failure or CANCEL. A book bigger than the room
 * downloads may use (the browser's share or the disk, less the reserve
 * `web/room.ts` keeps) is refused before anything is written (TOO BIG FOR THIS
 * BROWSER'S SHARE), at once and for good.
 */

export type KeepState = {
	entryId: number;
	state: 'running' | 'done' | 'failed' | 'cancelled' | 'too-big';
	got: number;
	/** Bytes in all, when known: the feed's size, or the server's Content-Range. */
	total: number | null;
	/** Room left, for TOO BIG's line. */
	free: number | null;
	message: string;
};

/** The lane's name in the shell, and its kind in the queue. */
const LANE = 'opds keep';
/** Servers downloading at once; a book each. */
const LANES = 3;
/** A failure the queue makes final at once: no retry makes a book fit. */
const TOO_BIG = 'too-big';

let piece = 8 * 1024 * 1024;
/** The download under way of each book, so CANCEL can stop it at its next piece. */
const running = new Map<number, AbortController>();
/**
 * What was said of a book that has no row: CANCELLED (CANCEL took it out), or
 * FAILED for a book nothing of which can be read here, which never went in.
 * Its page says so rather than nothing. Memory only, the page's words: after
 * a restart it offers the book again.
 */
const said = new Map<number, { state: 'cancelled' | 'failed'; message: string }>();
/** The last room a tab's lane read, for TOO BIG's line, which is asked without waiting. */
let lastRoom: Room | null = null;

/**
 * The room left for kept books: the browser's share in a tab and on THIS
 * PHONE, else the disk's (engine/lane.ts' `roomFor`, every lane's one
 * reader). Null when neither says.
 */
export async function room(dir: string): Promise<Room | null> {
	const r = await roomFor(dir);
	if (!hasDisk(edition())) lastRoom = r;
	return r;
}

/** What TOO BIG says is left: read again each time it is asked (the disk), or the tab's last reading. */
function freeSaid(b: OpdsBook | null): number | null {
	if (hasDisk(edition())) {
		const r = b ? diskRoom(seriesFolder(b.seriesKey)) : null;
		return r ? roomLeft(r) : null;
	}
	return lastRoom ? roomLeft(lastRoom) : null;
}

type Row = { state: QueueRow['state']; failure: string; error: string; got: number; total: number };

function rowOf(entryId: number, db: Database.Database): Row | null {
	return (
		(db
			.prepare(
				`SELECT state, failure, error, done_pages AS got, pages AS total FROM download_queue WHERE entry_id = ?`
			)
			.get(entryId) as Row | undefined) ?? null
	);
}

export function keepState(entryId: number, db = getDb()): KeepState | null {
	const r = rowOf(entryId, db);
	const b = opdsBook(entryId, db);
	if (r) {
		const size = b ? readWayOf(b) : null;
		const total = r.total > 0 ? r.total : size?.way === 'file' ? size.file.size : null;
		if (r.state === 'failed' && r.failure === TOO_BIG)
			return {
				entryId,
				state: 'too-big',
				got: 0,
				total,
				free: freeSaid(b),
				message: ''
			};
		return {
			entryId,
			// QUEUED behind another book of its server, or waiting out a backoff:
			// the book's page says it is on its way.
			state: r.state === 'failed' ? 'failed' : 'running',
			got: r.got,
			total,
			free: null,
			message: r.state === 'failed' ? r.error : ''
		};
	}
	if (b?.available) {
		const bytes = (
			db.prepare(`SELECT bytes FROM entries WHERE id = ?`).get(entryId) as { bytes: number }
		).bytes;
		return { entryId, state: 'done', got: bytes, total: bytes, free: null, message: '' };
	}
	const was = said.get(entryId);
	return was ? { entryId, ...was, got: 0, total: null, free: null } : null;
}

/**
 * The OPDS keep's door into the queue: books of a server this library holds,
 * with no file here, that tsundoku can read a file of. Not `enqueue`, whose
 * door is a source family's, which a server is not. Returns how many went in.
 */
export function enqueueBooks(entryIds: number[], now = Date.now(), db = getDb()): number {
	const ok: { id: number; seriesId: number }[] = [];
	for (const id of entryIds) {
		const b = opdsBook(id, db);
		if (!b || b.available || readWayOf(b).way === 'none') continue;
		ok.push({ id, seriesId: b.seriesId });
	}
	const n = putLast(ok, now, db);
	for (const r of ok) said.delete(r.id);
	if (n > 0) ensureKeepLane(db).wake();
	return n;
}

/** CANCEL: out of the queue at once, and the download under way stops at its next piece, keeping nothing. */
export function cancelKeep(entryId: number, db = getDb()): void {
	const r = rowOf(entryId, db);
	if (!r) return;
	db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(entryId);
	said.set(entryId, { state: 'cancelled', message: '' });
	const going = running.get(entryId);
	if (going) going.abort();
	else {
		const b = opdsBook(entryId, db);
		const way = b ? readWayOf(b) : null;
		// A book read neither way is never queued (keepBook, enqueueBooks), so it
		// left nothing to name; one whose files changed since it was queued may
		// leave a `.partial` under its old name, which a later start-up sweep
		// takes once it has lain still (partials.ts).
		if (b && way && way.way !== 'none')
			rmSync(`${join(seriesFolder(b.seriesKey), keptName(entryId, way))}.partial`, {
				force: true
			});
	}
}

/**
 * A kept book's file name in its series' folder, which its entry's row then
 * holds. A book sent whole is the server's own file, so it takes its own
 * format's extension (the reader tells it by its bytes all the same); a book
 * streamed by page is zipped page by page, so it is a CBZ whatever the server
 * calls its file. Its half-written copy is this name and `.partial`, renamed
 * to it once whole, so CANCEL can find it by the same name.
 */
function keptName(entryId: number, way: Exclude<ReadWay, { way: 'none' }>): string {
	return `${entryId}.${way.way === 'file' ? way.file.format : 'cbz'}`;
}

/** Start keeping a book, or say how it goes: one row per book, so asking twice changes nothing. */
export function keepBook(entryId: number, db = getDb()): KeepState | null {
	const b = opdsBook(entryId, db);
	if (!b) return null;
	if (b.available) return keepState(entryId, db);
	const r = rowOf(entryId, db);
	if (r?.state === 'failed') {
		// TRY AGAIN: its tries afresh, where it was.
		retry([entryId], db);
		said.delete(entryId);
		ensureKeepLane(db).wake();
	} else if (!r && readWayOf(b).way === 'none') {
		// Nothing of it can be read here: said as a failure, and never queued.
		said.set(entryId, { state: 'failed', message: 'tsundoku reads no file of this book yet' });
	} else if (!r) enqueueBooks([entryId], Date.now(), db);
	return keepState(entryId, db);
}

class Stopped extends Error {}
class TooBig extends Error {}

/** One book of the queue, downloaded; throws to be settled as a try, a wait or final. */
async function keepOne(row: QueueRow, db: Database.Database, stop: AbortSignal): Promise<void> {
	const b = opdsBook(row.entryId, db);
	if (!b || b.available) {
		db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(row.entryId);
		return;
	}
	const dir = seriesFolder(b.seriesKey);
	const way = readWayOf(b);
	if (!b.server) throw new ServerAway('no server holding this book is added');
	// Queued before its files changed to ones nothing here reads: nothing is written.
	if (way.way === 'none') throw new Error('tsundoku reads no file of this book yet');
	const name = keptName(b.entryId, way);
	const final = join(dir, name);
	const partial = `${final}.partial`;
	const progress = db.prepare(
		`UPDATE download_queue SET done_pages = ?, pages = ? WHERE entry_id = ?`
	);
	const job = {
		got: 0,
		total: 0,
		say() {
			progress.run(this.got, this.total, row.entryId);
		}
	};
	try {
		const space = await room(dir);
		if (way.way === 'file') {
			job.total = way.file.size ?? 0;
			job.say();
			if (way.file.size !== null && space && !fits(space, way.file.size))
				throw new TooBig(`${way.file.size} bytes, past the room downloads may use`);
			mkdirSync(dir, { recursive: true });
			await downloadFile(b, way.file.href, partial, job, stop);
		} else {
			mkdirSync(dir, { recursive: true });
			await downloadPages(b, partial, job, space ? roomLeft(space) : null, stop);
		}
		if (stop.aborted) throw new Stopped();
		renameSync(partial, final);
		db.transaction(() => {
			db.prepare(`UPDATE series SET path = ? WHERE id = ? AND path = ''`).run(dir, b.seriesId);
			db.prepare(
				`UPDATE entries SET available = 1, file = ?, bytes = ?, arrived_at = COALESCE(arrived_at, ?) WHERE id = ?`
			).run(name, job.got, Date.now(), b.entryId);
			db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(b.entryId);
		})();
	} catch (e) {
		rmSync(partial, { force: true });
		throw e;
	}
}

async function downloadFile(
	b: OpdsBook,
	href: string,
	partial: string,
	job: { got: number; total: number; say(): void },
	stop: AbortSignal
) {
	let at = 0;
	for (;;) {
		if (stop.aborted) throw new Stopped();
		const res = await askServer(b.server!, href, {
			accept: '*/*',
			range: [at, at + piece - 1],
			timeoutMs: 120_000
		});
		if (res.status === 416 && at > 0) {
			await res.body?.cancel().catch(() => {});
			return;
		}
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new ServerAway(`${b.server!.name} answered ${res.status}`);
		}
		const bytes = new Uint8Array(await res.arrayBuffer());
		if (stop.aborted) throw new Stopped();
		if (at === 0) writeFileSync(partial, bytes);
		else appendFileSync(partial, bytes);
		at += bytes.length;
		job.got = at;
		// Whole, at once: the server ignored the range.
		if (res.status === 200) return job.say();
		const total = Number(/\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1]);
		if (Number.isFinite(total) && total > 0) job.total = total;
		job.say();
		if (bytes.length === 0 || (job.total > 0 && at >= job.total)) return;
	}
}

async function downloadPages(
	b: OpdsBook,
	partial: string,
	job: { got: number; total: number; say(): void },
	free: number | null,
	stop: AbortSignal
) {
	let pages: string[];
	if (b.stream === 'pse') {
		pages = Array.from({ length: b.pageCount ?? 0 }, (_, i) => pseAddress(b.pagesHref, i));
	} else {
		const res = await askServer(b.server!, b.pagesHref, {
			accept: 'application/divina+json, application/json'
		});
		if (!res.ok) throw new ServerAway(`${b.server!.name} answered ${res.status}`);
		pages = manifestPages(await res.json(), res.url || liveAddress(b.server!, b.pagesHref));
	}
	if (!pages.length) throw new Error('the server lists no pages for this book');
	const members: { name: string; data: Buffer }[] = [];
	const width = String(pages.length).length;
	for (const [i, href] of pages.entries()) {
		if (stop.aborted) throw new Stopped();
		const res = await askServer(b.server!, href, { accept: 'image/*', timeoutMs: 60_000 });
		if (!res.ok) throw new ServerAway(`${b.server!.name} answered ${res.status}`);
		const bytes = Buffer.from(await res.arrayBuffer());
		const type = imageType(bytes);
		if (!type) throw new Error(`page ${i + 1} is not a picture`);
		members.push({
			name: `${String(i + 1).padStart(Math.max(3, width), '0')}.${type}`,
			data: bytes
		});
		job.got += bytes.length;
		job.say();
		// The size grows as pages arrive: past the room downloads may use, stop before writing.
		if (free !== null && job.got > free)
			throw new TooBig(`past the room downloads may use, at page ${i + 1}`);
	}
	writeFileSync(partial, zip(members));
}

/** Whether there is a network to ask with: a tab's or a phone's word; a computer always has one to try. */
const online = () => hasDisk(edition()) || globalThis.navigator?.onLine !== false;

/**
 * One pass of the OPDS lane: the next book of each server not already
 * downloading, up to LANES servers, each to its end. PAUSE is the chapters'
 * queue's and doesn't hold a book (doc/OPDS.md, "Kept offline"). Returns how
 * many books it took.
 */
export async function runKeepOnce(
	db: Database.Database = getDb(),
	now = Date.now()
): Promise<number> {
	if (!online()) return 0;
	const rows = nextUp(LANES, now, db, 'opds');
	if (rows.length === 0) return 0;
	const mark = db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`);
	for (const r of rows) mark.run(r.entryId);
	const ends = await Promise.allSettled(
		rows.map(async (r) => {
			const stop = new AbortController();
			running.set(r.entryId, stop);
			try {
				await keepOne(r, db, stop.signal);
			} catch (e) {
				// CANCEL took the row out already: nothing is written back.
				if (stop.signal.aborted || e instanceof Stopped) return;
				const message = e instanceof Error ? e.message : String(e);
				if (e instanceof TooBig) settleTry(r, TOO_BIG, message, null, Date.now(), db);
				else settleTry(r, 'source', message, online() ? null : 'down', Date.now(), db);
			} finally {
				running.delete(r.entryId);
			}
		})
	);
	const refused = ends.find((e) => e.status === 'rejected');
	if (refused) throw refused.reason;
	return rows.length;
}

/**
 * The OPDS lane, in the lanes' one shell: started with the server
 * (hooks.server.ts' `init`, in a tab's server worker too, with no engine
 * needed), and by the first KEEP if it isn't running.
 */
export function startKeepLane(db: Database.Database = getDb()): Lane {
	return startLane({
		name: LANE,
		recover: () => recover(db, 'opds'),
		// Book after book while any is ready: a series' next book needn't wait for the next tick.
		pass: async () => {
			while ((await runKeepOnce(db)) > 0);
		}
	});
}
const ensureKeepLane = (db: Database.Database): Lane => laneOf(LANE) ?? startKeepLane(db);

/** What the server's books keep in the library: SETTINGS' KEPT OFFLINE line. */
export function keptOffline(db = getDb()): { books: number; bytes: number } {
	return db
		.prepare(
			`SELECT COUNT(*) AS books, COALESCE(SUM(e.bytes), 0) AS bytes FROM opds_books b
			JOIN entries e ON e.id = b.entry_id WHERE e.available = 1`
		)
		.get() as { books: number; bytes: number };
}

/** Free space: every kept book of the server's taken back out of the library (REMOVE BOOKS KEPT OFFLINE). */
export function forgetKept(entryIds: number[], db = getDb()): number {
	let n = 0;
	for (const id of entryIds) {
		const r = db
			.prepare(
				`SELECT e.file, s.path FROM entries e JOIN series s ON s.id = e.series_id
				JOIN opds_books b ON b.entry_id = e.id WHERE e.id = ? AND e.available = 1`
			)
			.get(id) as { file: string; path: string } | undefined;
		if (!r) continue;
		rmSync(join(r.path, r.file), { force: true });
		// Taken back out as if never kept: its arrival goes too, so a later KEEP
		// OFFLINE writes a new one (the keep's COALESCE), seriesKeepState counts
		// the book in KEEPING BOOK n OF m, and an unread book that arrives again
		// is new on the library's card as any arrival is. A book kept again with
		// nothing forgotten keeps its first arrival.
		db.prepare(`UPDATE entries SET available = 0, file = '', arrived_at = NULL WHERE id = ?`).run(
			id
		);
		said.delete(id);
		n++;
	}
	return n;
}

/**
 * For tests: forget every download, the books waiting in the queue included,
 * and set the piece's size (small pieces walk the ranges).
 */
export function forgetKeeps(pieceBytes = 8 * 1024 * 1024, db = getDb()): void {
	// The next KEEP starts it again; a case that runs the passes itself queues with `putLast`.
	void laneOf(LANE)?.stop();
	for (const stop of running.values()) stop.abort();
	said.clear();
	lastRoom = null;
	for (const r of queueOf('opds', db))
		db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(r.entryId);
	piece = pieceBytes;
}

/**
 * KEEP OFFLINE on a series in the library (doc/OPDS.md, "Kept offline"):
 * every book of it the server serves and this library has no file of,
 * queued in order, so the series' server downloads them one after another. A
 * book that fails or is too big is passed, and the rest go on.
 */
export function keepSeries(seriesId: number, db = getDb()): void {
	const ids = (
		db
			.prepare(
				`SELECT e.id FROM entries e JOIN opds_books b ON b.entry_id = e.id
				WHERE e.series_id = ? AND e.available = 0 AND e.shadowed = 0 ORDER BY e.position`
			)
			.all(seriesId) as { id: number }[]
	).map((r) => r.id);
	enqueueBooks(ids, Date.now(), db);
}

/** CANCEL on KEEP OFFLINE: every book of the series out of the queue, the one under way stopped. */
export function cancelSeriesKeep(seriesId: number, db = getDb()): void {
	for (const r of queueOf('opds', db).filter((r) => r.seriesId === seriesId))
		cancelKeep(r.entryId, db);
}

/**
 * How KEEP OFFLINE goes for a series, or null when none of its books waits:
 * `of` is how many were queued together, `at` how many of them have left the
 * queue since (kept, or passed as failed), `book` the one under way or next.
 * Read from the rows and the entries alone, so it holds across a restart: the
 * books still waiting were queued at one time, a failed one of them is still a
 * row, and a kept one arrived since then.
 */
export function seriesKeepState(
	seriesId: number,
	db = getDb()
): { at: number; of: number; book: KeepState | null } | null {
	const rows = db
		.prepare(
			`SELECT q.entry_id, q.state, q.queued_at FROM download_queue q
			JOIN opds_books b ON b.entry_id = q.entry_id WHERE q.series_id = ? ORDER BY q.position`
		)
		.all(seriesId) as { entry_id: number; state: QueueRow['state']; queued_at: number }[];
	const waiting = rows.filter((r) => r.state !== 'failed');
	if (waiting.length === 0) return null;
	const since = Math.min(...waiting.map((r) => r.queued_at));
	const passed = rows.filter((r) => r.state === 'failed' && r.queued_at >= since).length;
	const kept = (
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM entries e JOIN opds_books b ON b.entry_id = e.id
				WHERE e.series_id = ? AND e.available = 1 AND e.arrived_at >= ?`
			)
			.get(seriesId, since) as { n: number }
	).n;
	const now = waiting.find((r) => r.state === 'downloading') ?? waiting[0];
	return {
		at: kept + passed,
		of: kept + passed + waiting.length,
		book: keepState(now.entry_id, db)
	};
}

/**
 * The books waiting in the queue as the downloads screen lists them
 * (doc/DOWNLOADS.md, "The queue"; doc/OPDS.md, "Kept offline"), in the
 * queue's order, each with its series and how KEEP OFFLINE goes for it
 * (`seriesKeepState`). Hidden means hidden, in the SQL: with reveal off a
 * hidden series' books are not read at all. A series need not be in the
 * library (a whole-file book read from a server's page is downloaded first,
 * and its series may be a browsing record), so it is not asked; `opens` says
 * whether its series page would show it. A book is told by its key, as
 * `queueRows(db, 'opds')` tells it, never by a kind's name.
 */
export function keptQueue(reveal: boolean, db = getDb()): KeptBook[] {
	const rows = db
		.prepare(
			`SELECT q.entry_id, q.series_id, q.state, q.tries, q.failure, q.done_pages, q.pages,
				e.label, e.title AS book, s.title, s.cover_at, s.hue, s.in_library,
				${HIDDEN_SQL} AS hidden
			FROM download_queue q JOIN entries e ON e.id = q.entry_id
			JOIN series s ON s.id = q.series_id JOIN roots r ON r.id = s.root_id
			WHERE NOT ${notOpdsSql('e', 's')} AND s.reserve_at IS NULL AND ${visibleWhere(reveal)}
			ORDER BY q.position`
		)
		.all() as {
		entry_id: number;
		series_id: number;
		state: QueueRow['state'];
		tries: number;
		failure: string;
		done_pages: number;
		pages: number;
		label: string;
		book: string;
		title: string;
		cover_at: number | null;
		hue: number;
		in_library: number;
		hidden: number;
	}[];
	const keeping = new Map<number, { at: number; of: number } | null>();
	return rows.map((r) => {
		if (!keeping.has(r.series_id)) {
			const k = seriesKeepState(r.series_id, db);
			keeping.set(r.series_id, k && { at: k.at, of: k.of });
		}
		return {
			entryId: r.entry_id,
			label: r.label,
			name: r.book,
			state:
				r.state === 'failed'
					? r.failure === TOO_BIG
						? 'too-big'
						: 'failed'
					: r.state === 'downloading'
						? 'downloading'
						: 'queued',
			tries: r.tries,
			got: r.done_pages,
			// What the lane set out to fetch (keepOne's `job.total`: the file's size, or what the server said).
			total: r.pages > 0 ? r.pages : null,
			series: {
				id: r.series_id,
				title: r.title,
				hidden: r.hidden === 1,
				cover: r.cover_at,
				hue: r.hue,
				opens: r.in_library === 1
			},
			keeping: keeping.get(r.series_id) ?? null
		};
	});
}
