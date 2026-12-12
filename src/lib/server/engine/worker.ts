import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { join } from '../fspath.ts';
import { gzipSync } from 'node:zlib';
import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { zip } from '../zip-write.ts';
import { comicInfoXml } from '../../import/comicinfo.ts';
import { encodeBackup, type MihonBackup, type MihonManga } from '../../import/mihon-backup.ts';
import { mihonFolderName } from '../../import/mihon-plan.ts';
import { parseKey } from '../../library/downloads.ts';
import { SOURCE_KINDS } from '../../library/kinds.ts';
import { call, engineMediaPath, fetchProxied, EngineError, MAX_PAGE_BYTES } from './client.ts';
import { engineAuth } from './auth.ts';
import { readCapped } from '../net-guard.ts';
import { extensionFor, preferences } from './extensions.ts';
import { imageType, USER_AGENT } from './protocol.ts';
import {
	absoluteUrl,
	backupName,
	chapterFile,
	chapterName,
	matchSourceChapters,
	namesOf,
	sourceDir,
	TSUNDOKU_DEVICE,
	type SourceChapter
} from './device.ts';
import { failed, isPaused, nextUp, recover, roomCame, waitFor, type QueueRow } from './queue.ts';
import { edition } from '../edition.ts';
import { fits, isFull, readRoom, UNKNOWN_CHAPTER, type Room } from '../../web/room.ts';
import { bookOrigin, entryOriginSql } from '../season-facts.ts';

/**
 * The downloader (doc/DOWNLOADS.md): takes chapters off the
 * queue, has the engine fetch their pages through each source's own client,
 * writes them as Mihon would into `devices/tsundoku/Mihon/`, with a backup
 * that names them by tsundoku's own keys, and has the importer read that as
 * it reads any device.
 */

/** How hard this edition downloads. */
export type Pace = {
	/** Sources downloading at once; one chapter each. */
	lanes: number;
	/** A chapter's pages fetched at once. */
	pages: number;
};
/** Six pages were fine in the spike, 200 pages in 15 s. */
const PACE: Pace = { lanes: 3, pages: 6 };
/**
 * In a tab the engine takes one call at a time, so more would only wait in
 * its line, each holding a page in memory: one page comes while the one before
 * it is written (doc/DOWNLOADS.md, "In a tab").
 */
const TAB_PACE: Pace = { lanes: 1, pages: 2 };
/** A series' chapter list is asked again after this. */
const RESOLVE_TTL = 6 * 60 * 60 * 1000;

type Deps = {
	db: Database.Database;
	/** `$LIBRARY_ROOT`, where `devices/tsundoku/` goes. */
	library: string;
	now: () => number;
	/** Each file written, as it lands: attached at once (engine/run.ts). */
	arrived?: (file: string) => void;
	pace?: Pace;
	/**
	 * Where what the worker runs on can run out or go away, the tab: it waits
	 * for both, where a computer's downloader counts a try.
	 */
	waits?: Waits;
};

/** What the tab's downloader asks before a chapter, and when one fails. */
export type Waits = {
	/** The room the browser leaves this site; null where it doesn't say. */
	room: () => Promise<Room | null>;
	/** Whether there is a network at all. */
	online: () => boolean;
};

const mihonDir = (d: Deps) => join(d.library, 'devices', TSUNDOKU_DEVICE, 'Mihon');

type SeriesRow = { id: number; title: string; origin_key: string };
type SourceInfo = { name: string; lang: string; base_url: string };

function sourceInfo(db: Database.Database, sourceId: string): SourceInfo | null {
	return (
		(db.prepare(`SELECT name, lang, base_url FROM engine_sources WHERE id = ?`).get(sourceId) as
			SourceInfo | undefined) ?? null
	);
}

type Manga = {
	url: string;
	title: string;
	artist?: string;
	author?: string;
	description?: string;
	genre?: string;
	status?: number;
	thumbnail_url?: string;
};

/** What one ask at a source is about: a series, or one book of a group. */
type Asked = {
	sourceId: string;
	/** The URL the source last knew it by. */
	url: string;
	title: string;
	/** Every name it has gone by, for reading the source's chapter names. */
	names: string[];
	/** Its chapters here, by what the source calls them. */
	local: { id: number; url: string; position: number; scanlator: string }[];
	/** Keep what the source said. */
	save: (engineUrl: string, matched: Iterable<[number, SourceChapter]>) => void;
};

/**
 * What the source calls it and its chapters now. A details call first, on the
 * URL last known: Toonily's extension answers an old URL with its new one (and
 * refuses the old one after, until the engine restarts, so the new one is kept
 * and used from then on). The chapter list is matched onto the entries
 * (matchSourceChapters); the key and the entries' URLs never move. Returns the
 * chapters no entry is: new ones.
 */
async function askSource(
	a: Asked,
	ext: NonNullable<ReturnType<typeof extensionFor>>,
	db: Database.Database
): Promise<SourceChapter[]> {
	const opts = { sourceId: a.sourceId, preferences: preferences(a.sourceId, db) };
	const details = await call<Manga>(
		ext,
		'getDetailsManga',
		{ mangaData: { url: a.url, title: a.title } },
		opts
	);
	// A 1.6 source may give back a blank URL (Mangahere): the one asked stays.
	const engineUrl = details.url || a.url;
	const chapters = await call<SourceChapter[]>(
		ext,
		'getChapterList',
		{ mangaData: { ...details, url: engineUrl, title: details.title || a.title } },
		opts
	);
	const { matched, unmatched } = matchSourceChapters(a.names, a.local, chapters);
	a.save(engineUrl, matched);
	return unmatched;
}

/** Writes the chapters a source listed, keyed by their entries. */
function putChapters(db: Database.Database, matched: Iterable<[number, SourceChapter]>) {
	const put = db.prepare(
		`INSERT OR REPLACE INTO engine_chapters (entry_id, engine_url, name) VALUES (?, ?, ?)`
	);
	for (const [entryId, c] of matched) put.run(entryId, c.url, c.name);
}

/** What the source calls [seriesId] and its chapters now (`askSource`). */
export async function resolveSeries(
	seriesId: number,
	d: Pick<Deps, 'db' | 'now'>,
	force = false
): Promise<SourceChapter[]> {
	const s = d.db
		.prepare(`SELECT id, title, alt_titles, origin_key FROM series WHERE id = ?`)
		.get(seriesId) as (SeriesRow & { alt_titles: string }) | undefined;
	const key = parseKey(s?.origin_key ?? null);
	if (!s || !key) throw new EngineError('Not a series from a source', 'not-found');
	const ext = extensionFor(key.sourceId, d.db);
	if (!ext) throw new EngineError('No installed extension has this source', 'not-found');
	const known = d.db
		.prepare(`SELECT engine_url, title, resolved_at FROM engine_series WHERE series_id = ?`)
		.get(seriesId) as { engine_url: string; title: string; resolved_at: number | null } | undefined;
	if (known && !force && known.resolved_at && d.now() - known.resolved_at < RESOLVE_TTL) return [];

	return askSource(
		{
			sourceId: key.sourceId,
			url: known?.engine_url ?? key.url,
			title: s.title,
			// By every name it has had: the source may still name chapters after the
			// title it gave the series, which the reader has since renamed.
			names: namesOf(s.title, s.alt_titles),
			// A book in this series with a key of its own is that key's to ask.
			local: d.db
				.prepare(
					`SELECT id, source_url AS url, position, scanlator FROM entries
					WHERE series_id = ? AND source_url != ''
						AND id NOT IN (SELECT entry_id FROM entry_origins)`
				)
				.all(seriesId) as Asked['local'],
			save: (engineUrl, matched) =>
				d.db.transaction(() => {
					d.db
						.prepare(
							`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, ?, ?, ?)
						ON CONFLICT (series_id) DO UPDATE SET engine_url = excluded.engine_url, resolved_at = excluded.resolved_at`
						)
						.run(seriesId, key.sourceId, engineUrl, known?.title ?? s.title, d.now());
					putChapters(d.db, matched);
				})()
		},
		ext,
		d.db
	);
}

/**
 * What the source calls one book of a group and its chapter now: `resolveSeries`
 * for a book that holds its own key (`entry_origins`, migration 76). Its
 * engine columns are that book's `engine_series`: its URL, the title that names
 * its download folder (fixed at the first ask), and when it was asked.
 */
export async function resolveBook(
	entryId: number,
	d: Pick<Deps, 'db' | 'now'>,
	force = false
): Promise<SourceChapter[]> {
	const book = bookOrigin(entryId, d.db);
	const key = parseKey(book?.key ?? null);
	if (!book || !key) throw new EngineError('Not a book from a source', 'not-found');
	const ext = extensionFor(key.sourceId, d.db);
	if (!ext) throw new EngineError('No installed extension has this source', 'not-found');
	if (!force && book.resolvedAt && d.now() - book.resolvedAt < RESOLVE_TTL) return [];
	const e = d.db
		.prepare(`SELECT source_url AS url, position, scanlator, title FROM entries WHERE id = ?`)
		.get(entryId) as { url: string; position: number; scanlator: string; title: string };
	const title = book.sourceTitle || e.title;
	return askSource(
		{
			sourceId: key.sourceId,
			url: book.engineUrl ?? key.url,
			title,
			names: namesOf(title, '[]'),
			local: e.url
				? [{ id: entryId, url: e.url, position: e.position, scanlator: e.scanlator }]
				: [],
			save: (engineUrl, matched) =>
				d.db.transaction(() => {
					d.db
						.prepare(
							`UPDATE entry_origins SET engine_url = ?, engine_title = COALESCE(engine_title, ?),
								resolved_at = ? WHERE entry_id = ?`
						)
						.run(engineUrl, title, d.now(), entryId);
					putChapters(d.db, matched);
				})()
		},
		ext,
		d.db
	);
}

/** Runs [work] over [items], [lanes] at a time, keeping their order in the result. */
async function pooled<T, R>(
	items: T[],
	lanes: number,
	work: (t: T, i: number) => Promise<R>
): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(lanes, items.length) }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await work(items[i], i);
			}
		})
	);
	return out;
}

/**
 * A chapter at its source, right now: the entry, its source and extension, and
 * the page list the engine hands out for it (asked fresh: page tokens die with
 * an engine restart). What a download zips and what reading online shows
 * (doc/READING-ONLINE.md, "Manga online").
 */
export async function chapterAtSource(entryId: number, d: Pick<Deps, 'db' | 'now'>) {
	const e = d.db
		.prepare(
			`SELECT e.id, e.series_id, e.label, e.title, e.scanlator, e.position, e.source_url, e.origin_source,
				${entryOriginSql('e', 's')} AS origin_key
			FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(entryId) as
		| {
				id: number;
				series_id: number;
				label: string;
				title: string;
				scanlator: string;
				position: number;
				source_url: string;
				origin_source: string;
				origin_key: string;
		  }
		| undefined;
	const key = parseKey(e?.origin_key ?? null);
	if (!e || !key) throw new EngineError('Not a chapter from a source', 'not-found');
	// A chapter kept from the source the series left asks that source, not the
	// series' new one (doc/MOVE.md): its address and its extension are there.
	const sourceId = e.origin_source || key.sourceId;
	const ext = extensionFor(sourceId, d.db);
	const source = sourceInfo(d.db, sourceId);
	if (!ext || !source) throw new EngineError('No installed extension has this source', 'not-found');

	let chapter = d.db
		.prepare(`SELECT engine_url, name FROM engine_chapters WHERE entry_id = ?`)
		.get(entryId) as { engine_url: string; name: string } | undefined;
	const isBook = bookOrigin(entryId, d.db) !== null;
	if (!chapter) {
		if (isBook) await resolveBook(entryId, d, true);
		else await resolveSeries(e.series_id, d, true);
		chapter = d.db
			.prepare(`SELECT engine_url, name FROM engine_chapters WHERE entry_id = ?`)
			.get(entryId) as typeof chapter;
	}
	if (!chapter) throw new EngineError('The source no longer lists this chapter', 'not-at-source');
	// The folder a chapter goes to is named by what its source was first called.
	const book = isBook ? bookOrigin(entryId, d.db)! : null;
	const series = (
		book
			? { title: book.engineTitle ?? book.sourceTitle }
			: d.db.prepare(`SELECT title FROM engine_series WHERE series_id = ?`).get(e.series_id)
	) as { title: string };

	const opts = { sourceId, preferences: preferences(sourceId, d.db) };
	const pages = await call<{ index: number; url: string; imageUrl: string | null }[]>(
		ext,
		'getPageList',
		{ chapterData: { url: chapter.engine_url, name: chapter.name } },
		opts
	);
	if (pages.length === 0) throw new EngineError('The chapter has no pages', 'source');
	return { e, source, series, pages };
}

/** Says a request is a download's, so the tab's engine queue lets a reader's page go first (web/engine-queue.js). */
const DOWNLOAD_HEADER = 'x-tsundoku-download';

/**
 * A page's bytes. In a tab, where one line leads to the engine, a page of the
 * engine's own is asked for as a download, behind whatever the reader waits
 * for; the line takes the header off. Anything else is `fetchProxied`'s.
 */
async function fetchPage(url: string, behind: boolean): Promise<Uint8Array> {
	const path = behind ? engineMediaPath(url) : null;
	if (!path) return (await fetchProxied(url)).bytes;
	const address = `${(process.env.ENGINE_URL ?? '').replace(/\/$/, '')}${path}`;
	let res: Response;
	try {
		res = await fetch(address, {
			headers: { 'user-agent': USER_AGENT, ...engineAuth(address), [DOWNLOAD_HEADER]: '1' }
		});
	} catch (e) {
		throw new EngineError(`The engine is not answering (${(e as Error).message})`, 'down');
	}
	if (!res.ok)
		throw new EngineError(
			(await res.text().catch(() => '')) || `The engine answered ${res.status}`,
			res.status === 404 ? 'not-found' : 'source',
			res.status
		);
	try {
		return new Uint8Array(await readCapped(res, MAX_PAGE_BYTES));
	} catch (e) {
		throw new EngineError(`The page is too large (${(e as Error).message})`, 'source');
	}
}

/** The end of a zip with no comment: what `zip` closes an archive with. */
const ZIP_END = 22;

/**
 * A CBZ written member by member, the same bytes `zip` makes of them all, so a
 * chapter is never held whole. Each member is `zip`'s own archive of one, its
 * directory entry kept for the end and moved to where the member went.
 */
async function cbzWriter(path: string) {
	const fh: FileHandle = await open(path, 'w');
	const directory: Buffer[] = [];
	let at = 0;
	const put = async (bytes: Buffer) => {
		for (let done = 0; done < bytes.length;)
			done += (await fh.write(bytes.subarray(done))).bytesWritten;
	};
	return {
		async add(member: Parameters<typeof zip>[0][number]) {
			const one = zip([member]);
			const body = one.readUInt32LE(one.length - ZIP_END + 16);
			const entry = Buffer.from(one.subarray(body, one.length - ZIP_END));
			entry.writeUInt32LE(at, 42);
			directory.push(entry);
			await put(one.subarray(0, body));
			at += body;
		},
		/** The directory, and the file closed: whole from here on. */
		async finish() {
			const dir = Buffer.concat(directory);
			const end = zip([]);
			end.writeUInt16LE(directory.length, 8);
			end.writeUInt16LE(directory.length, 10);
			end.writeUInt32LE(dir.length, 12);
			end.writeUInt32LE(at, 16);
			await put(Buffer.concat([dir, end]));
			await fh.close();
		},
		/** Closes what will not be finished; the file is the caller's to remove. */
		abandon: () => fh.close().catch(() => {})
	};
}

/**
 * Downloads one queued chapter into the device folder. Throws an
 * EngineError (the queue counts the try) when anything doesn't hold;
 * writes nothing half-done: the CBZ is written beside its place, its pages in
 * order as they come, and renamed.
 */
export async function downloadChapter(entryId: number, d: Deps): Promise<string> {
	const { e, source, series, pages } = await chapterAtSource(entryId, d);
	d.db
		.prepare(`UPDATE download_queue SET pages = ?, done_pages = 0 WHERE entry_id = ?`)
		.run(pages.length, entryId);

	const progress = d.db.prepare(
		`UPDATE download_queue SET done_pages = done_pages + 1 WHERE entry_id = ?`
	);
	const folder = join(
		mihonDir(d),
		'downloads',
		sourceDir(source.name, source.lang),
		mihonFolderName(series.title)
	);
	mkdirSync(folder, { recursive: true });
	const path = join(folder, chapterFile(e));
	const partial = `${path}.partial`;
	const cbz = await cbzWriter(partial);
	const digits = Math.max(3, String(pages.length).length);

	/** Pages that came before their turn, by place. */
	const held = new Map<number, { data: Buffer; type: string }>();
	let next = 0;
	let stopped = false;
	let writing = Promise.resolve();
	/** Writes every page whose turn has come. */
	const flush = async () => {
		for (let page = held.get(next); page && !stopped; page = held.get(next)) {
			held.delete(next);
			next++;
			await cbz.add({
				name: `${String(next).padStart(digits, '0')}.${page.type}`,
				data: page.data
			});
		}
	};
	try {
		await pooled(pages, (d.pace ?? PACE).pages, async (p, i) => {
			const target = p.imageUrl || p.url;
			let last: unknown;
			for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
				try {
					const bytes = await fetchPage(target, !!d.waits);
					const type = imageType(bytes);
					if (!type)
						throw new EngineError('A page came back as something other than an image', 'source');
					held.set(i, { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length), type });
					progress.run(entryId);
					last = undefined;
					break;
				} catch (err) {
					last = err;
				}
			}
			if (last) throw last;
			writing = writing.then(flush);
			await writing;
		});
		await cbz.add({
			name: 'ComicInfo.xml',
			deflate: true,
			data: comicInfoXml({
				title: chapterName(e),
				series: series.title,
				number: e.position,
				web: [absoluteUrl(e.source_url, source.base_url)],
				translator: e.scanlator,
				source: source.name
			})
		});
		await cbz.finish();
	} catch (err) {
		// The other pages still coming are not asked again, nor written.
		stopped = true;
		await writing.catch(() => {});
		await cbz.abandon();
		await rm(partial, { force: true }).catch(() => {});
		throw err;
	}
	renameSync(partial, path);
	// IMPORTING until the import attaches the file.
	d.db
		.prepare(`UPDATE engine_chapters SET downloaded_at = ? WHERE entry_id = ?`)
		.run(d.now(), entryId);
	return path;
}

/**
 * The device's backup: every series tsundoku has downloaded for, under its
 * own key and with its entries' own URLs, so the importer folds the files
 * into the series and entries they are (doc/DOWNLOADS.md, "Keys"). No read
 * state: tsundoku is the source of truth for that, and the importer only
 * moves it forward.
 */
export function deviceBackup(db: Database.Database): MihonBackup {
	const rows = db
		.prepare(
			`SELECT es.series_id, es.source_id, es.title, s.origin_key FROM engine_series es JOIN series s ON s.id = es.series_id`
		)
		.all() as { series_id: number; source_id: string; title: string; origin_key: string }[];
	const entries = db.prepare(
		`SELECT source_url, label, title, scanlator, position, added_at FROM entries
		WHERE series_id = ? AND source_url != '' AND id NOT IN (SELECT entry_id FROM entry_origins)
		ORDER BY position DESC`
	);
	const sources = new Map<string, string>();
	const manga: MihonManga[] = [];
	for (const r of rows) {
		const key = parseKey(r.origin_key);
		if (!key) continue;
		sources.set(key.sourceId, sourceInfo(db, key.sourceId)?.name ?? key.sourceId);
		const chapters = (
			entries.all(r.series_id) as {
				source_url: string;
				label: string;
				title: string;
				scanlator: string;
				position: number;
				added_at: number;
			}[]
		).map((c, i) => ({
			url: c.source_url,
			name: chapterName(c),
			scanlator: c.scanlator,
			read: false,
			bookmark: false,
			lastPageRead: 0,
			dateFetch: c.added_at,
			dateUpload: c.added_at,
			number: c.position,
			sourceOrder: i
		}));
		manga.push({
			source: key.sourceId,
			url: key.url,
			title: r.title,
			artist: '',
			author: '',
			description: '',
			genres: [],
			status: 0,
			thumbnailUrl: '',
			dateAdded: null,
			viewer: 0,
			chapters,
			categories: [],
			favorite: true,
			history: [],
			trackers: []
		});
	}
	// A grouped book is its own manga at its source: its folder and
	// its file come back through its own key, whichever series holds it now.
	const books = db
		.prepare(
			`SELECT eo.origin_key, eo.engine_title, eo.source_title, e.source_url, e.label, e.title,
				e.scanlator, e.position, e.added_at
			FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
			WHERE eo.engine_url IS NOT NULL AND e.source_url != ''`
		)
		.all() as {
		origin_key: string;
		engine_title: string | null;
		source_title: string;
		source_url: string;
		label: string;
		title: string;
		scanlator: string;
		position: number;
		added_at: number;
	}[];
	for (const b of books) {
		const key = parseKey(b.origin_key);
		if (!key) continue;
		sources.set(key.sourceId, sourceInfo(db, key.sourceId)?.name ?? key.sourceId);
		manga.push({
			source: key.sourceId,
			url: key.url,
			title: b.engine_title ?? b.source_title,
			artist: '',
			author: '',
			description: '',
			genres: [],
			status: 0,
			thumbnailUrl: '',
			dateAdded: null,
			viewer: 0,
			chapters: [
				{
					url: b.source_url,
					name: chapterName(b),
					scanlator: b.scanlator,
					read: false,
					bookmark: false,
					lastPageRead: 0,
					dateFetch: b.added_at,
					dateUpload: b.added_at,
					number: b.position,
					sourceOrder: 0
				}
			],
			categories: [],
			favorite: true,
			history: [],
			trackers: []
		});
	}
	return { manga, categories: [], sources };
}

/** Writes the device's backup, keeping its three newest, and returns its path. */
export function writeDeviceBackup(d: Deps): string {
	const folder = join(mihonDir(d), 'autobackup');
	mkdirSync(folder, { recursive: true });
	const path = join(folder, backupName(new Date(d.now())));
	writeFileSync(`${path}.partial`, gzipSync(encodeBackup(deviceBackup(d.db))));
	renameSync(`${path}.partial`, path);
	const own = readdirSync(folder)
		.filter((n) => n.startsWith(`${TSUNDOKU_DEVICE}_`) && n.endsWith('.tachibk'))
		.sort();
	for (const old of own.slice(0, Math.max(0, own.length - 3)))
		rmSync(join(folder, old), { force: true });
	return path;
}

/**
 * Whether a chapter is written that the device's backup on disk doesn't name
 * yet. Attached before it is, a chapter's file says only its folder's name, and
 * the importer makes a second series of it (`mihon-dir:`). So a backup that
 * could not be written holds back its chapters, IMPORTING, and is tried again
 * before anything else is downloaded.
 */
let unnamed = false;

/** Writes the backup a written chapter is waiting for, if one is. Throws when it can't. */
export function nameWritten(d: Deps, force = false): void {
	if (!unnamed && !force) return;
	unnamed = true;
	writeDeviceBackup(d);
	unnamed = false;
}

/** The room there was when a write found none, whatever the browser had said; null when none has. */
let refusedAt: number | null = null;

/** Space was given back (REMOVE, a DELETE): what was refused is asked again. */
export const roomMayHaveCome = (): void => void (refusedAt = null);

/** A chapter's likely size: this series' own average, else a guess. */
function likelySize(seriesId: number, db: Database.Database): number {
	const r = db
		.prepare(
			`SELECT AVG(bytes) AS n FROM entries WHERE series_id = ? AND available = 1 AND bytes > 0`
		)
		.get(seriesId) as { n: number | null };
	return r.n ?? UNKNOWN_CHAPTER;
}

/** Whether there is room for this chapter, by what the browser says and what it last refused. */
async function roomFor(job: QueueRow, d: Deps, waits: Waits): Promise<boolean> {
	const room = await waits.room();
	if (!room) return refusedAt === null;
	// It said there was room and a write found none: only more than it said
	// then is news.
	if (refusedAt !== null && room.free <= refusedAt + 1024 * 1024) return false;
	return fits(room, likelySize(job.seriesId, d.db));
}

/** How long a chapter waits for an engine or a network that isn't there. */
const DOWN_WAIT_MS = 30_000;

/**
 * One pass: starts what can start (one chapter per source, `lanes` sources),
 * and waits for those. Each finished chapter leaves the queue; a failed one
 * counts a try, but for what `waits` says to wait for. Returns how many
 * finished.
 */
export async function runOnce(d: Deps): Promise<number> {
	if (isPaused()) return 0;
	if (d.waits && !d.waits.online()) return 0;
	// A novel's chapters are the novel worker's (novels/downloader.ts).
	const jobs = nextUp((d.pace ?? PACE).lanes, d.now(), d.db, SOURCE_KINDS.mihon);
	if (jobs.length === 0) return 0;
	if (d.waits) {
		// The whole lane waits, not this chapter: the next one would fit no better.
		if (!(await roomFor(jobs[0], d, d.waits))) {
			if (jobs[0].failure !== 'full') {
				roomCame(d.db);
				waitFor(jobs[0].entryId, 'full', 0, d.db);
			}
			return 0;
		}
		refusedAt = null;
		roomCame(d.db);
	}
	const mark = d.db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`);
	for (const j of jobs) mark.run(j.entryId);
	let done = 0;
	await Promise.all(
		jobs.map(async (j) => {
			try {
				const file = await downloadChapter(j.entryId, d);
				d.db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(j.entryId);
				d.arrived?.(file);
				done++;
			} catch (err) {
				const f = err instanceof EngineError ? err.failure : 'source';
				if (d.waits && isFull(err)) {
					refusedAt = (await d.waits.room())?.free ?? 0;
					waitFor(j.entryId, 'full', 0, d.db);
				} else if (d.waits && (f === 'down' || !d.waits.online()))
					waitFor(j.entryId, 'down', d.now() + DOWN_WAIT_MS, d.db);
				else failed(j.entryId, f, (err as Error).message, d.now(), d.db);
			}
		})
	);
	if (done > 0) nameWritten(d, true);
	return done;
}

// ---- running in the app -----------------------------------------------------------------

let loop: ReturnType<typeof setTimeout> | null = null;
let running = false;

/** What the tab waits for (doc/DOWNLOADS.md, "In a tab"); nothing on a computer. */
const tabWaits: Waits = { room: () => readRoom(), online: () => navigator.onLine !== false };

/**
 * Starts the downloader in the app, once, when downloading is on (the
 * engine is configured: engine/run.ts). [onArrived] gets the files that landed:
 * attached at once (engine/run.ts).
 */
export function startWorker(
	library: string,
	onArrived: (files: string[]) => void,
	db: Database.Database = getDb()
): void {
	if (loop || running) return;
	recover(db, SOURCE_KINDS.mihon);
	const inTab = edition() === 'web';
	/** Written, and not handed on yet: the backup has to name them first. */
	const written: string[] = [];
	const d: Deps = {
		db,
		library,
		now: Date.now,
		arrived: (file) => written.push(file),
		...(inTab ? { pace: TAB_PACE, waits: tabWaits } : {})
	};
	/** A pass ended without settling its rows: the database refused even that. */
	let unsettled = false;
	const tick = async () => {
		running = true;
		let wait = 3000;
		try {
			if (unsettled) recover(db, SOURCE_KINDS.mihon);
			unsettled = true;
			nameWritten(d);
			if (written.length > 0) onArrived(written.splice(0));
			await runOnce(d);
			unsettled = false;
			if (written.length > 0) onArrived(written.splice(0));
		} catch (err) {
			// The disk, most likely: asked again soon, not every three seconds.
			wait = 30_000;
			console.warn(`tsundoku: downloader: ${(err as Error).message}`);
		} finally {
			running = false;
			loop = setTimeout(() => void tick(), wait);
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
