import { appendFileSync, mkdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { zip } from '../zip-write.ts';
import { imageType } from '../engine/protocol.ts';
import { pseAddress, manifestPages } from '../../opds/feed.ts';
import { askServer, ServerAway } from './client.ts';
import { liveAddress } from './servers.ts';
import { opdsBook, readWayOf, seriesFolder, type OpdsBook } from './library.ts';

/**
 * A server's book kept in the library (doc/OPDS.md, "Kept offline"; the
 * owner's answer 2): downloaded into the library's own folder (`OPDS/`, which
 * no scan reads), then read as any file is, at home or away.
 *
 * Two ways in, one file out, a CBZ:
 *
 * - **A book sent whole** (Calibre-Web) is downloaded to be read, and stays
 *   kept. It comes in pieces of 8 MB (`Range`), so a large file never crosses
 *   the fetcher as one message, which Chromium caps at 64 MB; a server that
 *   ignores the range sends it whole, once.
 * - **A book streamed by page** (KEEP OFFLINE) has its pages fetched one by
 *   one and written as a CBZ, so a CBR or a PDF the server pictures page by
 *   page is kept readable too.
 *
 * **A file is either whole or absent**: written beside as `.partial`, renamed
 * when complete, removed on a failure or CANCEL. A book bigger than the room
 * left (the browser's share, or the disk) is refused before anything is
 * written (TOO BIG FOR THIS BROWSER'S SHARE).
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

let piece = 8 * 1024 * 1024;
const jobs = new Map<number, KeepState & { stop: boolean }>();
const ends = new Map<number, Promise<void>>();

/**
 * The room left for kept books: the browser's share, in the web edition
 * (`navigator.storage.estimate()`, which a worker has), else the disk's.
 * Null when neither says.
 */
export async function room(
	dir: string
): Promise<{ free: number; quota: number | null; used: number | null } | null> {
	const storage = (
		globalThis as { navigator?: { storage?: { estimate?: () => Promise<StorageEstimate> } } }
	).navigator?.storage;
	if (storage?.estimate) {
		try {
			const e = await storage.estimate();
			if (typeof e.quota === 'number' && typeof e.usage === 'number')
				return { free: Math.max(0, e.quota - e.usage), quota: e.quota, used: e.usage };
		} catch {
			// Not measured: the disk's word, below.
		}
	}
	try {
		mkdirSync(dir, { recursive: true });
		const s = statfsSync(dir);
		return { free: Number(s.bavail) * Number(s.bsize), quota: null, used: null };
	} catch {
		return null;
	}
}

export function keepState(entryId: number): KeepState | null {
	const j = jobs.get(entryId);
	if (!j) return null;
	return {
		entryId: j.entryId,
		state: j.state,
		got: j.got,
		total: j.total,
		free: j.free,
		message: j.message
	};
}

/** CANCEL: the download stops at its next piece, and nothing of it is kept. */
export function cancelKeep(entryId: number): void {
	const j = jobs.get(entryId);
	if (j && j.state === 'running') j.stop = true;
}

/** Start keeping a book, or say how it goes: one download per book at a time. */
export function keepBook(entryId: number): KeepState | null {
	const running = jobs.get(entryId);
	if (running?.state === 'running') return keepState(entryId);
	const b = opdsBook(entryId);
	if (!b) return null;
	if (b.available) {
		jobs.set(entryId, {
			entryId,
			state: 'done',
			got: 0,
			total: null,
			free: null,
			message: '',
			stop: false
		});
		return keepState(entryId);
	}
	const job: KeepState & { stop: boolean } = {
		entryId,
		state: 'running',
		got: 0,
		total: null,
		free: null,
		message: '',
		stop: false
	};
	jobs.set(entryId, job);
	ends.set(
		entryId,
		run(b, job).finally(() => ends.delete(entryId))
	);
	return keepState(entryId);
}

class Stopped extends Error {}

async function run(b: OpdsBook, job: KeepState & { stop: boolean }): Promise<void> {
	const dir = seriesFolder(b.seriesKey);
	const name = `${b.entryId}.cbz`;
	const final = join(dir, name);
	const partial = `${final}.partial`;
	try {
		if (!b.server) throw new ServerAway('no server holding this book is added');
		const way = readWayOf(b);
		const space = await room(dir);
		job.free = space?.free ?? null;
		if (way.way === 'file') {
			job.total = way.file.size;
			if (way.file.size !== null && space && way.file.size > space.free) {
				job.state = 'too-big';
				return;
			}
			mkdirSync(dir, { recursive: true });
			await downloadFile(b, way.file.href, partial, job);
		} else if (way.way === 'pages') {
			mkdirSync(dir, { recursive: true });
			await downloadPages(b, partial, job, space?.free ?? null);
			if (job.state === 'too-big') return;
		} else {
			throw new Error('tsundoku reads no file of this book yet');
		}
		if (job.stop) throw new Stopped();
		renameSync(partial, final);
		const db = getDb();
		db.prepare(`UPDATE series SET path = ? WHERE id = ? AND path = ''`).run(dir, b.seriesId);
		db.prepare(
			`UPDATE entries SET available = 1, file = ?, bytes = ?, arrived_at = COALESCE(arrived_at, ?) WHERE id = ?`
		).run(name, job.got, Date.now(), b.entryId);
		job.state = 'done';
	} catch (e) {
		rmSync(partial, { force: true });
		if (e instanceof Stopped || job.stop) job.state = 'cancelled';
		else {
			job.state = 'failed';
			job.message = e instanceof Error ? e.message : String(e);
		}
	}
}

async function downloadFile(
	b: OpdsBook,
	href: string,
	partial: string,
	job: KeepState & { stop: boolean }
) {
	let at = 0;
	for (;;) {
		if (job.stop) throw new Stopped();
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
		if (job.stop) throw new Stopped();
		if (at === 0) writeFileSync(partial, bytes);
		else appendFileSync(partial, bytes);
		at += bytes.length;
		job.got = at;
		// Whole, at once: the server ignored the range.
		if (res.status === 200) return;
		const total = Number(/\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1]);
		if (Number.isFinite(total) && total > 0) job.total = total;
		if (bytes.length === 0 || (job.total !== null && at >= job.total)) return;
	}
}

async function downloadPages(
	b: OpdsBook,
	partial: string,
	job: KeepState & { stop: boolean },
	free: number | null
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
		if (job.stop) throw new Stopped();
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
		// The size grows as pages arrive: past the room left, stop before writing.
		if (free !== null && job.got > free) {
			job.state = 'too-big';
			return;
		}
	}
	writeFileSync(partial, zip(members));
}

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
		db.prepare(`UPDATE entries SET available = 0, file = '' WHERE id = ?`).run(id);
		jobs.delete(id);
		n++;
	}
	return n;
}

/** For tests: forget every download, and set the piece's size (small pieces walk the ranges). */
export function forgetKeeps(pieceBytes = 8 * 1024 * 1024): void {
	jobs.clear();
	piece = pieceBytes;
}

/**
 * KEEP OFFLINE on a series in the library (doc/OPDS.md, "Kept offline"):
 * every book of it the server serves and this library has no file of, one
 * after another, so a long series never opens fifty downloads at once. A
 * book that fails or is too big is passed, and the rest go on.
 */
const seriesJobs = new Map<number, { ids: number[]; at: number; stop: boolean }>();

export function keepSeries(seriesId: number, db = getDb()): void {
	if (seriesJobs.has(seriesId)) return;
	const ids = (
		db
			.prepare(
				`SELECT e.id FROM entries e JOIN opds_books b ON b.entry_id = e.id
				WHERE e.series_id = ? AND e.available = 0 AND e.shadowed = 0 ORDER BY e.position`
			)
			.all(seriesId) as { id: number }[]
	)
		.map((r) => r.id)
		.filter((id) => {
			const b = opdsBook(id, db);
			return !!b && readWayOf(b).way !== 'none';
		});
	if (!ids.length) return;
	const job = { ids, at: 0, stop: false };
	seriesJobs.set(seriesId, job);
	void (async () => {
		try {
			for (const id of ids) {
				if (job.stop) break;
				keepBook(id);
				await ends.get(id);
				job.at++;
			}
		} finally {
			seriesJobs.delete(seriesId);
		}
	})();
}

/** CANCEL on KEEP OFFLINE: the book downloading stops, and no other starts. */
export function cancelSeriesKeep(seriesId: number): void {
	const job = seriesJobs.get(seriesId);
	if (!job) return;
	job.stop = true;
	const now = job.ids[job.at];
	if (now !== undefined) cancelKeep(now);
}

/** How KEEP OFFLINE goes for a series: which book of how many, or null when it isn't running. */
export function seriesKeepState(
	seriesId: number
): { at: number; of: number; book: KeepState | null } | null {
	const job = seriesJobs.get(seriesId);
	if (!job) return null;
	const now = job.ids[job.at];
	return { at: job.at, of: job.ids.length, book: now === undefined ? null : keepState(now) };
}
