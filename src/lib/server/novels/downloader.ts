import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, posix } from '../fspath.ts';
import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { zip } from '../zip-write.ts';
import { listZip, readMember } from '../zip.ts';
import { publicFetch, readCapped } from '../net-guard.ts';
import { imageType } from '../engine/protocol.ts';
import { TSUNDOKU_DEVICE } from '../engine/device.ts';
import {
	failed,
	isPaused,
	nextUp,
	queueOf,
	queueRows,
	recover,
	waitFor,
	type QueueRow
} from '../engine/queue.ts';
import { edition, hasDisk } from '../edition.ts';
import { fits, isFull, readRoom, type Room } from '../../web/room.ts';
import { mihonFolderName } from '../../import/mihon-plan.ts';
import {
	CHAPTER_HREF,
	chapterDocument,
	IMAGE_HREF,
	NOVEL_MANIFEST,
	novelBookMembers,
	parseNovelManifest,
	tocLabel,
	type NovelBookChapter,
	type NovelManifest
} from '../../import/novel-book.ts';
import { parseNovelKey, type DownloadState, type FollowFacts } from '../../library/downloads.ts';
import { SOURCE_KINDS } from '../../library/kinds.ts';
import type { SeriesDownloads } from '../download-types.ts';
import type { PlannedTag } from '../../import/plan.ts';
import { chapterImages, chapterXhtml, hasText } from './chapter-html.ts';
import { entryOrigin, entryOriginSql } from '../season-facts.ts';
import { installedPlugins, novelHost, type InstalledPlugin } from './plugins.ts';

/**
 * The novel downloader (doc/NOVELS.md, "Downloading"): takes a
 * novel's chapters off the download queue, asks its plugin for each one
 * (`parseChapter`), and writes them into the novel's EPUB in tsundoku's
 * device folder, which the EPUB importer reads as it reads any book
 * (novel-book.ts says what makes it this series' own). As for manga, the
 * importer stays the one place a file becomes an entry.
 *
 * The book is rewritten whole, beside its place and renamed, so a reader
 * never meets half of one. To keep that from happening for every chapter of
 * a long ALL, a series' chapters are taken a batch at a time.
 */

/** Plugins downloading at once; one batch each. */
const LANES = 2;
/** A series' chapters fetched before its book is written. */
const BATCH = 10;
/** Between two chapters of one site: a reader's pace, not a crawler's. */
const PAUSE_MS = 1000;
/** A chapter's pictures: more than this is a gallery, not a chapter. */
const MAX_IMAGES = 40;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * What a tab and THIS PHONE wait for rather than fail at (doc/DOWNLOADS.md,
 * "In a tab"): as the engine's worker has (engine/worker.ts).
 */
export type NovelWaits = {
	/** The room the browser leaves; null when it won't say. */
	room: () => Promise<Room | null>;
	online: () => boolean;
};

export type ImageFetch = (url: string, referer: string) => Promise<Buffer | null>;

export type NovelDeps = {
	db: Database.Database;
	/** `$LIBRARY_ROOT`, where `devices/tsundoku/` goes. */
	library: string;
	now: () => number;
	fetchImage?: ImageFetch;
	/** Waits between two chapters; the specs don't. */
	pause?: () => Promise<void>;
	/** Each file written, as it lands: attached at once (engine/run.ts). */
	arrived?: (file: string) => void;
	/** Where the books share the browser's storage; none on a computer. */
	waits?: NovelWaits;
};

/** Why a chapter didn't download, in the queue's words (failure, as the engine's are). */
export type NovelFailure = 'source' | 'not-found' | 'not-at-source' | 'disk';

export class NovelDownloadError extends Error {
	readonly failure: NovelFailure;
	constructor(message: string, failure: NovelFailure, cause?: unknown) {
		super(message, { cause });
		this.failure = failure;
	}
}

const hash16 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** A chapter's document in the book, from its path at the source (novel-book.ts). */
export const chapterHref = (path: string) => `OEBPS/Text/c-${hash16(path)}.xhtml`;

type SeriesRow = {
	id: number;
	title: string;
	description: string;
	status: string;
	cover_url: string;
	origin_key: string;
};

export function seriesRow(db: Database.Database, seriesId: number): SeriesRow | null {
	return (
		(db
			.prepare(
				`SELECT id, title, description, status, cover_url, origin_key FROM series WHERE id = ?`
			)
			.get(seriesId) as SeriesRow | undefined) ?? null
	);
}

/**
 * A chapter's own novel key: its volume's in a series of volumes (each
 * keeps the key it had, `entry_origins`; doc/BOOKS.md, "Where a book's origin
 * lives"), else its series'. Null when it comes from no plugin.
 */
export function chapterNovelKey(
	db: Database.Database,
	entryId: number
): { key: string; plugin: string; path: string } | null {
	const key = entryOrigin(entryId, db);
	const k = parseNovelKey(key);
	return k && key ? { key, ...k } : null;
}

/** The novel keys a series' chapters come from: its own, or each of its volumes'. */
export function novelKeysOf(db: Database.Database, seriesId: number): string[] {
	const keys = new Set(
		(
			db
				.prepare(
					`SELECT DISTINCT ${entryOriginSql('e', 's')} AS k FROM entries e
					JOIN series s ON s.id = e.series_id WHERE e.series_id = ?`
				)
				.all(seriesId) as { k: string | null }[]
		).map((r) => r.k)
	);
	keys.add(seriesRow(db, seriesId)?.origin_key ?? null);
	return [...keys].filter((k): k is string => parseNovelKey(k) !== null);
}

export function pluginOf(id: string): InstalledPlugin | null {
	const p = installedPlugins().find((x) => x.id === id);
	return p && !p.failed ? p : null;
}

/**
 * Where a series' book is, under the library folder: fixed at its first
 * download (migration 45), `devices/tsundoku/Library/Novels/<Source>/<Title>.epub`,
 * and never another series' file.
 */
export function bookFile(db: Database.Database, seriesId: number, source: string): string {
	const known = db.prepare(`SELECT file FROM novel_series WHERE series_id = ?`).get(seriesId) as
		{ file: string } | undefined;
	if (known) return known.file;
	const s = seriesRow(db, seriesId)!;
	const dir = posix.join(
		'devices',
		TSUNDOKU_DEVICE,
		'Library',
		'Novels',
		mihonFolderName(source || 'Novels')
	);
	const taken = db.prepare(`SELECT 1 FROM novel_series WHERE file = ?`);
	const stem = mihonFolderName(s.title).slice(0, 200);
	let file = posix.join(dir, `${stem}.epub`);
	for (let n = 2; taken.get(file); n++) file = posix.join(dir, `${stem} (${n}).epub`);
	db.prepare(`INSERT INTO novel_series (series_id, file) VALUES (?, ?)`).run(seriesId, file);
	return file;
}

/**
 * Where one volume's book is, in a series of volumes (doc/NOVELS.md,
 * "Downloading"): each volume is still its own book under its own key, so the
 * import finds it by that key and puts its chapters back on the series. The
 * file its chapters already name (its book from before it joined, or one
 * written since), else a new one beside the other novels, under the volume's
 * own title. Never another series' book (`novel_series`), and never a file
 * whose manifest names another novel.
 */
async function volumeBook(
	d: NovelDeps,
	seriesId: number,
	own: { key: string; plugin: string; path: string },
	source: string,
	title: string
): Promise<string> {
	const held = d.db
		.prepare(
			`SELECT s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
			WHERE e.series_id = ? AND e.file LIKE '%.epub' AND ${entryOriginSql('e', 's')} = ? LIMIT 1`
		)
		.get(seriesId, own.key) as { path: string; file: string } | undefined;
	if (held?.path) return join(held.path, held.file);
	const dir = posix.join(
		'devices',
		TSUNDOKU_DEVICE,
		'Library',
		'Novels',
		mihonFolderName(source || 'Novels')
	);
	const taken = d.db.prepare(`SELECT 1 FROM novel_series WHERE file = ?`);
	const stem = mihonFolderName(title).slice(0, 200);
	for (let n = 1; ; n++) {
		const file = posix.join(dir, n === 1 ? `${stem}.epub` : `${stem} (${n}).epub`);
		if (taken.get(file)) continue;
		const path = join(d.library, file);
		if (!existsSync(path)) return path;
		const m = (await readBook(path)).manifest;
		if (m?.plugin === own.plugin && m.path === own.path) return path;
	}
}

/** What a book already holds: its chapters' documents and pictures, and its manifest. */
async function readBook(path: string): Promise<{
	manifest: NovelManifest | null;
	docs: Map<string, Buffer>;
	images: Map<string, Buffer>;
}> {
	const docs = new Map<string, Buffer>();
	const images = new Map<string, Buffer>();
	if (!existsSync(path)) return { manifest: null, docs, images };
	const fh = await open(path);
	try {
		const members = await listZip(fh, (await fh.stat()).size);
		let manifest: NovelManifest | null = null;
		for (const m of members) {
			if (CHAPTER_HREF.test(m.name)) docs.set(m.name, await readMember(fh, m));
			else if (IMAGE_HREF.test(m.name)) images.set(m.name, await readMember(fh, m));
			else if (m.name === NOVEL_MANIFEST)
				manifest = parseNovelManifest((await readMember(fh, m)).toString('utf8'));
		}
		return { manifest, docs, images };
	} finally {
		await fh.close();
	}
}

/** The fetch for a chapter's pictures: on the internet only, every redirect too (net-guard.ts). */
export const fetchImage: ImageFetch = async (url, referer) => {
	try {
		const res = await publicFetch(url, {
			headers: {
				'user-agent':
					'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36',
				referer,
				accept: 'image/webp,image/*,*/*;q=0.8'
			},
			signal: AbortSignal.timeout(20_000)
		});
		if (!res.ok) return null;
		return await readCapped(res, MAX_IMAGE_BYTES);
	} catch {
		return null;
	}
};

function dataImage(uri: string): Buffer | null {
	const m = /^data:image\/[\w.+-]+;base64,([\s\S]*)$/i.exec(uri);
	if (!m) return null;
	const b = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
	return b.length > 0 && b.length <= MAX_IMAGE_BYTES ? b : null;
}

export type FetchedChapter = {
	entryId: number;
	href: string;
	doc: string;
	images: Map<string, Buffer>;
};

/**
 * One chapter, from its plugin, as a document for the book and the pictures
 * it shows. Throws a NovelDownloadError (the queue counts the try).
 */
export async function fetchChapter(
	p: InstalledPlugin,
	e: { id: number; path: string; label: string; title: string },
	lang: string,
	get: ImageFetch
): Promise<FetchedChapter> {
	let got: { html?: unknown; url?: unknown };
	try {
		// Two minutes: the first request to a host behind a check waits on the
		// app's solve before the host can retry.
		got = await novelHost().chapter(p.file, e.path, 120_000);
	} catch (err) {
		throw new NovelDownloadError((err as Error).message, 'source');
	}
	const html = got?.html;
	if (typeof html !== 'string' || !hasText(html))
		throw new NovelDownloadError('The chapter came back empty', 'source');
	// A chapter's pictures are relative to the page it was read from. The host
	// answers the address its chapter request ended at, so a chapter URL that
	// redirects puts them where the site served them, in either fetch mode; the
	// plugin's site is the fallback when it asked for something else.
	let base: string;
	try {
		base =
			typeof got.url === 'string' && got.url
				? got.url
				: new URL(e.path, p.site || 'https://invalid.example/').toString();
	} catch {
		base = p.site;
	}
	const referer = (() => {
		try {
			return `${new URL(p.site).origin}/`;
		} catch {
			return '';
		}
	})();
	const images = new Map<string, Buffer>();
	const local = new Map<string, string>();
	for (const url of chapterImages(html, base).slice(0, MAX_IMAGES)) {
		const bytes = url.startsWith('data:') ? dataImage(url) : await get(url, referer);
		const type = bytes ? imageType(new Uint8Array(bytes)) : null;
		// EPUB's own picture types only (novel-book.ts): anything else is left out.
		if (!bytes || !type || !['jpg', 'png', 'gif', 'webp'].includes(type)) continue;
		const href = `OEBPS/Images/i-${hash16(bytes)}.${type}`;
		images.set(href, bytes);
		local.set(url, `../Images/${href.slice('OEBPS/Images/'.length)}`);
	}
	const name = tocLabel(e);
	return {
		entryId: e.id,
		href: chapterHref(e.path),
		doc: chapterDocument(name, chapterXhtml(html, base, local), lang),
		images
	};
}

export function seriesTags(db: Database.Database, seriesId: number): PlannedTag[] {
	return db
		.prepare(
			`SELECT t.namespace, t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
			WHERE st.series_id = ? AND t.namespace IN ('author', 'artist', 'genre', 'source')
			ORDER BY t.namespace, t.value`
		)
		.all(seriesId) as PlannedTag[];
}

/**
 * Writes [arrived] into the series' book, beside its place and renamed:
 * what it held already, the new chapters, and a manifest of every chapter
 * the series has now, in its order. Returns the book's path. In a series of
 * volumes, the book is the volume's that [arrived] belong to, with that
 * volume's chapters and key (`volumeBook`); a batch is one volume's.
 */
export async function writeBook(
	seriesId: number,
	p: InstalledPlugin,
	arrived: FetchedChapter[],
	d: NovelDeps
): Promise<string> {
	const s = seriesRow(d.db, seriesId);
	// Nothing arrived (FOLLOW rewriting the book's order): the series' own book.
	const own = parseNovelKey(s?.origin_key ?? null);
	const key = arrived.length
		? chapterNovelKey(d.db, arrived[0].entryId)
		: own && { key: s!.origin_key, ...own };
	if (!s || !key) throw new NovelDownloadError('Not a novel from a source', 'not-found');
	const volume = key.key !== s.origin_key;
	const named = volume
		? (d.db
				.prepare(
					`SELECT eo.source_title AS title, e.volume FROM entry_origins eo
					JOIN entries e ON e.id = eo.entry_id WHERE e.series_id = ? AND eo.origin_key = ? LIMIT 1`
				)
				.get(seriesId, key.key) as { title: string; volume: string } | undefined)
		: undefined;
	const title = (named && (named.title || named.volume)) || s.title;
	const path = volume
		? await volumeBook(d, seriesId, key, p.name, title)
		: join(d.library, bookFile(d.db, seriesId, p.name));
	const old = await readBook(path);
	const oldHref = new Map(
		(old.manifest?.chapters ?? []).filter((c) => c.href).map((c) => [c.path, c.href!])
	);
	const fresh = new Map(arrived.map((a) => [a.entryId, a]));
	const docs = new Map<string, string | Buffer>();
	const rows = d.db
		.prepare(
			`SELECT e.id, e.source_url, e.position, e.label, e.title, e.added_at FROM entries e
			JOIN series s ON s.id = e.series_id
			WHERE e.series_id = ? AND e.source_url != '' AND ${entryOriginSql('e', 's')} = ?
			ORDER BY e.position, e.id`
		)
		.all(seriesId, key.key) as {
		id: number;
		source_url: string;
		position: number;
		label: string;
		title: string;
		added_at: number;
	}[];
	const chapters: NovelBookChapter[] = rows.map((r) => {
		const got = fresh.get(r.id);
		let href: string | null = null;
		if (got) {
			href = got.href;
			docs.set(href, got.doc);
		} else {
			const was = oldHref.get(r.source_url);
			if (was && old.docs.has(was)) {
				href = was;
				docs.set(href, old.docs.get(was)!);
			}
		}
		return {
			path: r.source_url,
			position: r.position,
			label: r.label,
			title: r.title,
			addedAt: r.added_at,
			href
		};
	});
	// The pictures the book's documents still show.
	const images = new Map<string, Buffer>();
	const shown = [...docs.values()].map((v) => v.toString()).join('\n');
	for (const [href, bytes] of [...old.images, ...arrived.flatMap((a) => [...a.images])])
		if (shown.includes(href.slice('OEBPS/Images/'.length))) images.set(href, bytes);
	const manifest: NovelManifest = {
		format: 'tsundoku-novel',
		version: 1,
		plugin: key.plugin,
		path: key.path,
		source: p.name,
		title,
		lang: p.lang,
		description: s.description,
		status: s.status,
		coverUrl: s.cover_url,
		tags: seriesTags(d.db, seriesId),
		chapters
	};
	const book = zip(novelBookMembers(manifest, docs, images, new Date(d.now())));
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(`${path}.partial`, book);
		renameSync(`${path}.partial`, path);
	} catch (err) {
		// Half a book would hold the very room that was missing.
		if (d.waits)
			try {
				rmSync(`${path}.partial`, { force: true });
			} catch {
				// The same refusal: the next write goes over it.
			}
		throw new NovelDownloadError(
			`The book couldn’t be written: ${(err as Error).message}`,
			'disk',
			err
		);
	}
	const put = d.db.prepare(
		`INSERT OR REPLACE INTO novel_chapters (entry_id, downloaded_at) VALUES (?, ?)`
	);
	d.db.transaction(() => arrived.forEach((a) => put.run(a.entryId, d.now())))();
	return path;
}

type Job = { entryId: number; path: string; label: string; title: string };

/**
 * The series' chapters to fetch with [first]: the next ready ones of it in the
 * queue with [first]'s own key, a batch at most. One key, so one plugin and one
 * book: a series of volumes may hold volumes of several.
 */
function batchOf(
	db: Database.Database,
	first: number,
	now: number
): { seriesId: number; key: string | null; jobs: Job[] } {
	const head = db
		.prepare(`SELECT series_id, position FROM download_queue WHERE entry_id = ?`)
		.get(first) as { series_id: number; position: number };
	const key = entryOrigin(first, db);
	const jobs = db
		.prepare(
			`SELECT e.id AS entryId, e.source_url AS path, e.label, e.title FROM download_queue q
			JOIN entries e ON e.id = q.entry_id JOIN series s ON s.id = e.series_id
			WHERE q.series_id = ? AND (q.entry_id = ? OR (q.state = 'queued' AND q.next_at <= ?
				AND ${entryOriginSql('e', 's')} IS ?))
			ORDER BY q.entry_id = ? DESC, q.position LIMIT ?`
		)
		.all(head.series_id, first, now, key, first, BATCH) as Job[];
	return { seriesId: head.series_id, key, jobs };
}

/**
 * One series' batch: each chapter fetched in turn (marked DOWNLOADING as it
 * goes), then the book written with those that came, and they leave the
 * queue. A chapter that failed counts a try; if the book can't be written,
 * every chapter of the batch does. But for what `waits` says to wait for: no
 * network, and a write refused for want of room, spend none.
 */
async function runBatch(first: number, d: NovelDeps): Promise<number> {
	const { seriesId, key: own, jobs } = batchOf(d.db, first, d.now());
	// The chapter's own key: a volume's in a series of volumes, which has none.
	const key = parseNovelKey(own);
	const p = key ? pluginOf(key.plugin) : null;
	if (!p) {
		for (const j of jobs)
			failed(j.entryId, 'not-found', 'No installed plugin has this source', d.now(), d.db);
		return 0;
	}
	const mark = d.db.prepare(
		`UPDATE download_queue SET state = 'downloading', pages = 1, done_pages = ? WHERE entry_id = ?`
	);
	const get = d.fetchImage ?? fetchImage;
	const offline = () => d.waits !== undefined && !d.waits.online();
	// A picture that doesn't come is left out of the book for good. One the lost
	// network took must not be: the chapter is put back, and asked for whole.
	const image: ImageFetch = async (url, referer) => {
		const bytes = await get(url, referer);
		if (!bytes && offline()) throw new NovelDownloadError('The network went', 'source');
		return bytes;
	};
	const arrived: FetchedChapter[] = [];
	for (const [i, j] of jobs.entries()) {
		// PAUSE between chapters takes effect at once; what came is still written.
		if (i > 0 && isPaused()) break;
		if (i > 0) await (d.pause ?? (() => new Promise((r) => setTimeout(r, PAUSE_MS))))();
		if (offline()) break;
		mark.run(0, j.entryId);
		try {
			arrived.push(await fetchChapter(p, { ...j, id: j.entryId }, p.lang, image));
			mark.run(1, j.entryId);
		} catch (err) {
			if (offline()) {
				waitFor(j.entryId, 'down', d.now() + DOWN_WAIT_MS, d.db);
				break;
			}
			const f = err instanceof NovelDownloadError ? err.failure : 'source';
			failed(j.entryId, f, (err as Error).message, d.now(), d.db);
		}
	}
	if (arrived.length === 0) return 0;
	let file: string;
	try {
		file = await writeBook(seriesId, p, arrived, d);
	} catch (err) {
		if (d.waits && (isFull(err) || isFull((err as Error).cause))) {
			// Known before the rows say so: a full database can refuse those too.
			refused = { free: (await d.waits.room())?.free ?? 0, files: filesHere(d.db) };
			d.db.transaction(() => arrived.forEach((a) => waitFor(a.entryId, 'full', 0, d.db)))();
			return 0;
		}
		const f = err instanceof NovelDownloadError ? err.failure : 'disk';
		for (const a of arrived) failed(a.entryId, f, (err as Error).message, d.now(), d.db);
		return 0;
	}
	const done = d.db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`);
	d.db.transaction(() => arrived.forEach((a) => done.run(a.entryId)))();
	d.arrived?.(file);
	return arrived.length;
}

// ---- in a tab and on THIS PHONE -----------------------------------------------------------

/** How long a chapter waits for a network that went while it was asked for. */
const DOWN_WAIT_MS = 30_000;

/**
 * What a chapter adds to a book, until the book's own say more. Not
 * `UNKNOWN_CHAPTER`, which is a manga's: 25 MB each would ask 250 MB for a
 * batch of text. A chapter of text is tens of kilobytes, stored as it is, and
 * one with a few illustrations about this.
 */
const NOVEL_CHAPTER = 1024 * 1024;

/**
 * A write found no room, whatever the browser had said: what it said then, and
 * how many files were here. Null when none has.
 */
let refused: { free: number; files: number } | null = null;

const filesHere = (db: Database.Database): number =>
	(db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE available = 1`).get() as { n: number }).n;

/**
 * Whether the last refusal still stands: until the browser reports more room
 * than it did then, or a file here is removed. A book's bytes are in the
 * database, which keeps the size it had when they go, so a removal may never
 * show in the browser's number.
 */
function stillRefused(room: Room | null, db: Database.Database): boolean {
	if (!refused) return false;
	const files = filesHere(db);
	const removed = files < refused.files;
	refused.files = files;
	if (removed || (room !== null && room.free > refused.free + 1024 * 1024)) refused = null;
	return refused !== null;
}

/**
 * The room a batch needs: its whole book again, since the new one is written
 * beside the old before taking its place, and the chapters it adds, each as
 * large as those the book holds or `NOVEL_CHAPTER`, whichever is more.
 */
function likelyNeed(first: number, d: NovelDeps): number {
	const { seriesId, key, jobs } = batchOf(d.db, first, d.now());
	const held = d.db
		.prepare(
			`SELECT COUNT(c.entry_id) AS chapters,
				MAX(CASE WHEN e.file LIKE '%.epub' AND s.path != '' THEN s.path END) AS dir,
				MAX(CASE WHEN e.file LIKE '%.epub' THEN e.file END) AS file
			FROM entries e JOIN series s ON s.id = e.series_id
			LEFT JOIN novel_chapters c ON c.entry_id = e.id
			WHERE e.series_id = ? AND ${entryOriginSql('e', 's')} IS ?`
		)
		.get(seriesId, key) as { chapters: number; dir: string | null; file: string | null };
	// Written and not attached yet, the book is known by its place alone.
	const placed =
		key === seriesRow(d.db, seriesId)?.origin_key
			? (d.db.prepare(`SELECT file FROM novel_series WHERE series_id = ?`).get(seriesId) as
					{ file: string } | undefined)
			: undefined;
	const path = placed
		? join(d.library, placed.file)
		: held.dir && held.file
			? join(held.dir, held.file)
			: null;
	const book = path ? (statSync(path, { throwIfNoEntry: false })?.size ?? 0) : 0;
	return book + jobs.length * Math.max(NOVEL_CHAPTER, book / Math.max(1, held.chapters));
}

/** A chapter still waiting in the queue: the reader may have taken it out since it was picked. */
const stillQueued = (j: QueueRow, db: Database.Database): boolean =>
	db
		.prepare(`SELECT 1 FROM download_queue WHERE entry_id = ? AND state = 'queued'`)
		.get(j.entryId) !== undefined;

/**
 * One pass where the books share the browser's storage. The plugins take turns
 * here, so each batch's room is asked for after the last one's book is written.
 *
 * NO ROOM LEFT says the queue stands still, and the engine's worker shares the
 * mark: it clears it from every row when it starts a chapter. So a novel takes
 * the mark off novels only, and puts it on only when nothing went this pass and
 * no manga is going either. Otherwise the two would undo each other every few
 * seconds, and the band would come and go.
 */
async function runWaiting(d: NovelDeps, waits: NovelWaits): Promise<number> {
	let done = 0;
	let went = false;
	const held: QueueRow[] = [];
	for (const j of nextUp(LANES, d.now(), d.db, SOURCE_KINDS.lnreader)) {
		const room = await waits.room();
		if (isPaused() || !waits.online()) return done;
		if (!stillQueued(j, d.db)) continue;
		if (stillRefused(room, d.db) || (room && !fits(room, likelyNeed(j.entryId, d)))) {
			held.push(j);
			continue;
		}
		const clear = d.db.prepare(`UPDATE download_queue SET failure = '' WHERE entry_id = ?`);
		for (const r of queueOf(SOURCE_KINDS.lnreader, d.db))
			if (r.failure === 'full') clear.run(r.entryId);
		went = true;
		done += await runBatch(j.entryId, d);
	}
	const mangaGoing = queueOf(SOURCE_KINDS.mihon, d.db).some(
		(r) => r.state === 'downloading' || (r.state === 'queued' && r.failure !== 'full')
	);
	if (!went && !mangaGoing)
		for (const j of held) if (j.failure !== 'full') waitFor(j.entryId, 'full', 0, d.db);
	return done;
}

/**
 * One pass: a batch for each plugin that has chapters ready, LANES at once (in
 * turn where `waits` are). Returns how many chapters arrived.
 */
export async function runNovelOnce(d: NovelDeps): Promise<number> {
	if (isPaused()) return 0;
	if (d.waits) return d.waits.online() ? runWaiting(d, d.waits) : 0;
	const jobs = nextUp(LANES, d.now(), d.db, SOURCE_KINDS.lnreader);
	const done = await Promise.all(jobs.map((j) => runBatch(j.entryId, d)));
	return done.reduce((a, b) => a + b, 0);
}

// ---- running in the app -----------------------------------------------------------------

let loop: ReturnType<typeof setTimeout> | null = null;
let running = false;

/** As the engine's worker waits (engine/worker.ts), on THIS PHONE too. */
const siteWaits: NovelWaits = { room: () => readRoom(), online: () => navigator.onLine !== false };

/**
 * Starts the novel downloader in the app, once, beside the engine's
 * (engine/run.ts). [onArrived] gets the files that landed: attached at once
 * (engine/run.ts).
 */
export function startNovelWorker(
	library: string,
	onArrived: (files: string[]) => void,
	db: Database.Database = getDb()
): void {
	if (loop || running) return;
	recover(db, SOURCE_KINDS.lnreader);
	const d: NovelDeps = {
		db,
		library,
		now: Date.now,
		...(hasDisk(edition()) ? {} : { waits: siteWaits })
	};
	/** A pass ended without settling its rows: a full database refused even that. */
	let unsettled = false;
	const tick = async () => {
		running = true;
		try {
			if (unsettled) recover(db, SOURCE_KINDS.lnreader);
			unsettled = false;
			const written: string[] = [];
			d.arrived = (file) => written.push(file);
			if ((await runNovelOnce(d)) > 0) onArrived(written);
		} catch (err) {
			unsettled = d.waits !== undefined;
			console.warn(`tsundoku: novel downloader: ${(err as Error).message}`);
		} finally {
			running = false;
			loop = setTimeout(() => void tick(), 3000);
			loop.unref();
		}
	};
	loop = setTimeout(() => void tick(), 1000);
	loop.unref();
	const stop = () => {
		if (loop) clearTimeout(loop);
		loop = null;
	};
	process.once('SIGTERM', stop);
	process.once('SIGINT', stop);
}

// ---- the series screen ------------------------------------------------------------------

/** Whether a series is a novel from a plugin, or a series of such volumes: its downloads are this module's. */
export function isNovelSeries(seriesId: number, db: Database.Database = getDb()): boolean {
	return novelKeysOf(db, seriesId).length > 0;
}

/**
 * Where a novel's chapters stand, for its DOWNLOAD row and chapter rows, as
 * the engine's backend answers for a manga: from the queue, and from what
 * the worker wrote into the book that the import hasn't attached yet
 * (IMPORTING), and FOLLOW's state (novels/follow.ts). A plugin no longer
 * installed has no row.
 */
export function novelSeriesDownloads(
	seriesId: number,
	entries: { id: number; available: boolean }[],
	db: Database.Database = getDb()
): SeriesDownloads {
	const s = db
		.prepare(
			`SELECT s.origin_key, s.followed_at, c.checked_at FROM series s
			LEFT JOIN novel_checks c ON c.series_id = s.id WHERE s.id = ?`
		)
		.get(seriesId) as
		| { origin_key: string | null; followed_at: number | null; checked_at: number | null }
		| undefined;
	if (!s) return { kind: 'none' };
	// Each chapter's own plugin: a series of volumes has no key, its volumes each theirs.
	const keyOf = new Map(
		(
			db
				.prepare(
					`SELECT e.id, ${entryOriginSql('e', 's')} AS k FROM entries e
					JOIN series s ON s.id = e.series_id WHERE e.series_id = ?`
				)
				.all(seriesId) as { id: number; k: string | null }[]
		).map((r) => [r.id, parseNovelKey(r.k)])
	);
	const served = (id: number) => {
		const k = keyOf.get(id);
		return !!k && pluginOf(k.plugin) !== null;
	};
	if (![...keyOf.keys()].some(served) && !pluginOf(parseNovelKey(s.origin_key)?.plugin ?? ''))
		return { kind: 'none' };
	const written = new Set(
		(
			db
				.prepare(
					`SELECT c.entry_id FROM novel_chapters c JOIN entries e ON e.id = c.entry_id WHERE e.series_id = ?`
				)
				.all(seriesId) as { entry_id: number }[]
		).map((r) => r.entry_id)
	);
	const listed = new Set(
		(
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? AND source_url != ''`)
				.all(seriesId) as { id: number }[]
		).map((r) => r.id)
	);
	const rows = new Map(queueRows(db).map((r) => [r.entryId, r]));
	const states: Record<number, DownloadState> = {};
	for (const e of entries) {
		const q = rows.get(e.id);
		if (e.available) states[e.id] = { kind: 'have' };
		else if (written.has(e.id)) states[e.id] = { kind: 'importing' };
		else if (q?.state === 'queued') states[e.id] = { kind: 'queued', chapterId: e.id };
		else if (q?.state === 'downloading')
			states[e.id] = {
				kind: 'downloading',
				chapterId: e.id,
				page: q.donePages,
				pages: q.pages,
				fraction: q.pages > 0 ? q.donePages / q.pages : 0
			};
		else if (q?.state === 'failed')
			states[e.id] = { kind: 'failed', chapterId: e.id, tries: q.tries };
		else states[e.id] = { kind: 'none', chapterId: listed.has(e.id) && served(e.id) ? e.id : null };
	}
	const queuedElsewhere = [...rows.values()].filter(
		(r) => r.seriesId !== seriesId && r.state !== 'failed'
	).length;
	return {
		kind: 'ok',
		states,
		queuedElsewhere,
		// FOLLOW is a novel's (doc/BOOKS.md): a series of volumes has no one key
		// to ask, so it isn't offered, as a group of one-offs isn't.
		follow: {
			on: s.followed_at !== null,
			checked: s.checked_at,
			...(parseNovelKey(s.origin_key) ? {} : { askable: false })
		} as FollowFacts
	};
}

/** Chapters written into a book and not imported yet: a restart dropped their import. */
export const pendingNovelImports = (db: Database.Database = getDb()) =>
	(
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM novel_chapters c JOIN entries e ON e.id = c.entry_id WHERE e.available = 0`
			)
			.get() as { n: number }
	).n;
