import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join } from '../fspath.ts';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { zip } from '../zip-write.ts';
import { comicInfoXml } from '../../import/comicinfo.ts';
import { chapterNumberOf } from '../../import/chapter-number.ts';
import { encodeBackup, type MihonBackup, type MihonManga } from '../../import/mihon-backup.ts';
import { mihonFolderName } from '../../import/mihon-plan.ts';
import { parseKey } from '../../library/downloads.ts';
import { SOURCE_KINDS } from '../../library/kinds.ts';
import {
	call,
	engineDownMark,
	engineMediaPath,
	fetchProxied,
	EngineError,
	load,
	markEngineDown,
	MAX_PAGE_BYTES
} from './client.ts';
import { engineAuth } from './auth.ts';
import { readCapped } from '../net-guard.ts';
import { extensionFor, preferences } from './extensions.ts';
import { imageType, preferenceSnapshot, USER_AGENT } from './protocol.ts';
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
import {
	backoffMs,
	failed,
	isPaused,
	nextUp,
	queueOf,
	recover,
	setPaused,
	type Wait
} from './queue.ts';
import { edition } from '../edition.ts';
import {
	foundNoRoom,
	guardOnce,
	laneHasRoom,
	refuseRoom,
	roomFor,
	settleTry,
	startLane,
	type Lane,
	type RoomReader
} from './lane.ts';
import { UNKNOWN_CHAPTER } from '../../web/room.ts';
import { bookOrigin, entryOriginSql } from '../season-facts.ts';
import { sourceSays } from '../series-edit.ts';
import { statusOf } from '../../import/mihon-plan.ts';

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
	 * Where the room is read before a chapter (engine/lane.ts' room rule): the
	 * disk's on a computer, the browser's in a tab. No room waits in both.
	 */
	room?: RoomReader;
	/**
	 * Where what the worker runs on can go away, the tab: it waits for the
	 * network, which a computer's downloader has none of to read. An engine
	 * that isn't answering is waited for in both.
	 */
	waits?: Waits;
	/**
	 * How long a page may take in a tab, for tests only: `PAGE_WAIT_MS` when
	 * unset, and `startWorker` never sets it. A case that drives `runOnce` into
	 * the time limit would otherwise wait the whole 180 s.
	 */
	pageWaitMs?: number;
};

/** What the tab's downloader asks before a chapter, and when one fails. */
export type Waits = {
	/** Whether there is a network at all. */
	online: () => boolean;
};

/** The lane's name, in the log and in the room rule. */
const LANE = 'downloader';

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
	/** What the source last called it, or null when that isn't known: never a name given here. */
	title: string | null;
	/** Every name it has gone by, for reading the source's chapter names. */
	names: string[];
	/** Its chapters here, by what the source calls them. */
	local: { id: number; url: string; position: number; scanlator: string }[];
	/** One book of a group: its position is its slot, not a chapter number (`matchSourceChapters`). */
	book?: boolean;
	/** Keep what the source said: its address, its chapters, and its own words for the series. */
	save: (engineUrl: string, matched: Iterable<[number, SourceChapter]>, details: Manga) => void;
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
	// An extension that answers no title can give back the one it was sent, so
	// it is never sent a name given here: that would come back as the source's.
	const known = a.title === null ? {} : { title: a.title };
	const details = await call<Manga>(
		ext,
		'getDetailsManga',
		{ mangaData: { url: a.url, ...known } },
		opts
	);
	// A 1.6 source may give back a blank URL (Mangahere): the one asked stays.
	const engineUrl = details.url || a.url;
	const chapters = await call<SourceChapter[]>(
		ext,
		'getChapterList',
		{ mangaData: { ...details, url: engineUrl, title: details.title || (a.title ?? '') } },
		opts
	);
	const { matched, unmatched } = matchSourceChapters(a.names, a.local, chapters, {
		book: a.book
	});
	a.save(engineUrl, matched, details);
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
		.prepare(
			`SELECT id, title, alt_titles, origin_key, title_set_at, source_title, seen_title FROM series WHERE id = ?`
		)
		.get(seriesId) as
		| (SeriesRow & {
				alt_titles: string;
				title_set_at: number | null;
				source_title: string | null;
				seen_title: string | null;
		  })
		| undefined;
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
			title: s.title_set_at === null ? s.title : s.seen_title === null ? null : s.source_title,
			// By every name it has had: the source may still name chapters after the
			// title it gave the series, which the reader has since renamed.
			names: namesOf(s.title, s.alt_titles, s.source_title),
			// A book in this series with a key of its own is that key's to ask.
			local: d.db
				.prepare(
					`SELECT id, source_url AS url, position, scanlator FROM entries
					WHERE series_id = ? AND source_url != ''
						AND id NOT IN (SELECT entry_id FROM entry_origins)`
				)
				.all(seriesId) as Asked['local'],
			save: (engineUrl, matched, details) =>
				d.db.transaction(() => {
					d.db
						.prepare(
							`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, ?, ?, ?)
						ON CONFLICT (series_id) DO UPDATE SET engine_url = excluded.engine_url, resolved_at = excluded.resolved_at`
						)
						.run(seriesId, key.sourceId, engineUrl, known?.title ?? s.title, d.now());
					putChapters(d.db, matched);
					// Whether anything is new or not: this ask is the one that has its words.
					sourceSays(
						seriesId,
						s.origin_key,
						{
							title: details.title,
							description: details.description,
							status: statusOf(details.status ?? 0)
						},
						d.now(),
						d.db
					);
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
			book: true,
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
 * A chapter, its source and its extension, and what the source calls it: the
 * engine is asked only for a chapter it was never asked about.
 */
async function atSource(entryId: number, d: Pick<Deps, 'db' | 'now'>) {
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

	return {
		e,
		source,
		ext,
		sourceId,
		chapterData: { url: chapter.engine_url, name: chapter.name }
	};
}

/**
 * A chapter at its source, right now: what `atSource` found, and the page list
 * the engine hands out for it (asked fresh: page tokens die with an engine
 * restart). What a download zips and what reading online shows
 * (doc/READING-ONLINE.md, "Manga online").
 */
export async function chapterAtSource(entryId: number, d: Pick<Deps, 'db' | 'now'>) {
	const { e, source, ext, sourceId, chapterData } = await atSource(entryId, d);
	const pages = await call<{ index: number; url: string; imageUrl: string | null }[]>(
		ext,
		'getPageList',
		{ chapterData },
		{ sourceId, preferences: preferences(sourceId, d.db) }
	);
	if (pages.length === 0) throw new EngineError('The chapter has no pages', 'source');
	return { e, source, pages };
}

/** Where a chapter's file goes under `downloads/`, as Mihon names it. */
export const chapterPath = (
	source: { name: string; lang: string },
	seriesTitle: string,
	e: { label: string; title: string; scanlator: string }
): string =>
	[sourceDir(source.name, source.lang), mihonFolderName(seriesTitle), chapterFile(e)].join('/');

/** A series, or a book of a group, whose downloads go to a folder of its title at each of [sources]. */
type Claim = {
	book: boolean;
	id: number;
	series: number;
	title: string;
	/** `<Source> (<LANG>)`, one for each source its chapters are from. */
	sources: Set<string>;
};

/** Folders as any disk tells them apart: a phone's storage takes two cases of a name for one. */
const foldersOf = (c: Claim, title = c.title) =>
	[...c.sources].map((s) => `${s}/${mihonFolderName(title)}`.toLowerCase());

/** The [n]th series of one title: marked after a title cut short enough for the mark to stay (`mihonFolderName`). */
const nthTitle = (title: string, n: number) => `${title.slice(0, 220).trimEnd()} (${n})`;

/**
 * Gives every series a download folder of its own (doc/DOWNLOADS.md, "Two
 * series of one title"). Mihon names a folder by its source and its series'
 * title, so two series of one title at one source, or at two sources of one
 * name, would write to one, and a chapter of one would be taken for the
 * other's. The title a folder is named by is kept beside the series
 * (`engine_series.title`, a book's `engine_title`), and it is what the device's
 * backup calls the series, so one marked `(2)` there finds its own folder at
 * every import with nothing else told.
 *
 * Who has files in a folder keeps its name, then who was here first. One with
 * files is never renamed: they are where its name says.
 */
export function ownFolders(db: Database.Database): void {
	const rows = db
		.prepare(
			`SELECT 0 AS book, es.series_id AS id, es.series_id AS series, es.title, src.name, src.lang
			FROM engine_series es JOIN engine_sources src ON src.id = es.source_id
			UNION
			SELECT 0, es.series_id, es.series_id, es.title, src.name, src.lang
			FROM entries e JOIN engine_series es ON es.series_id = e.series_id
				JOIN engine_sources src ON src.id = e.origin_source
			WHERE e.origin_source != ''
			UNION
			SELECT 1, eo.entry_id, e.series_id, eo.engine_title, src.name, src.lang
			FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
				JOIN engine_sources src ON src.id = COALESCE(NULLIF(e.origin_source, ''),
					substr(eo.origin_key, 7, instr(substr(eo.origin_key, 7), ':') - 1))
			WHERE eo.engine_title IS NOT NULL`
		)
		.all() as {
		book: number;
		id: number;
		series: number;
		title: string;
		name: string;
		lang: string;
	}[];
	const claims = new Map<string, Claim>();
	for (const r of rows) {
		const key = `${r.book} ${r.id}`;
		const c = claims.get(key) ?? { ...r, book: r.book === 1, sources: new Set<string>() };
		c.sources.add(sourceDir(r.name, r.lang));
		claims.set(key, c);
	}
	const count = new Map<string, number>();
	for (const c of claims.values())
		for (const f of foldersOf(c)) count.set(f, (count.get(f) ?? 0) + 1);
	const meets = (c: Claim) => foldersOf(c).some((f) => count.get(f)! > 1);
	const clash = [...claims.values()].filter(meets);
	if (clash.length === 0) return;

	const taken = new Set([...claims.values()].filter((c) => !meets(c)).flatMap((c) => foldersOf(c)));
	const files = db.prepare(
		`SELECT e.id, s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
		WHERE e.series_id = ? AND e.available = 1 AND e.file != ''`
	);
	const first = db.prepare(
		`SELECT MIN(id) AS id FROM entries WHERE series_id = ? AND id NOT IN (SELECT entry_id FROM entry_origins)`
	);
	const ranked = clash
		.map((c) => {
			const mine = foldersOf(c).map((f) => `/devices/${TSUNDOKU_DEVICE}/mihon/downloads/${f}`);
			const holds = (files.all(c.series) as { id: number; path: string; file: string }[]).some(
				(f) =>
					(!c.book || f.id === c.id) &&
					mine.some((m) => dirname(join(f.path, f.file)).toLowerCase().endsWith(m))
			);
			// An entry keeps its id through GROUP and UNGROUP, a series doesn't.
			const since = c.book ? c.id : ((first.get(c.series) as { id: number | null }).id ?? Infinity);
			return { c, holds, since };
		})
		.sort((a, b) => Number(b.holds) - Number(a.holds) || a.since - b.since || a.c.id - b.c.id);
	const name = {
		series: db.prepare(`UPDATE engine_series SET title = ? WHERE series_id = ?`),
		book: db.prepare(`UPDATE entry_origins SET engine_title = ? WHERE entry_id = ?`)
	};
	db.transaction(() => {
		for (const { c, holds } of ranked) {
			const free = (title: string) => foldersOf(c, title).every((f) => !taken.has(f));
			let title = c.title;
			if (!holds) for (let n = 2; !free(title); n++) title = nthTitle(c.title, n);
			for (const f of foldersOf(c, title)) taken.add(f);
			if (title !== c.title) (c.book ? name.book : name.series).run(title, c.id);
		}
	})();
}

/** The title a chapter's folder is named by, once `atSource` has asked about it: its own series', or its own book's. */
function folderTitle(entryId: number, db: Database.Database): string {
	ownFolders(db);
	return (
		db
			.prepare(
				`SELECT COALESCE(eo.engine_title, eo.source_title, es.title) AS title FROM entries e
				LEFT JOIN entry_origins eo ON eo.entry_id = e.id
				LEFT JOIN engine_series es ON es.series_id = e.series_id WHERE e.id = ?`
			)
			.get(entryId) as { title: string }
	).title;
}

/** The ComicInfo.xml inside it, which is what the importer knows the chapter by. */
const infoOf = (
	e: { label: string; title: string; position: number; source_url: string; scanlator: string },
	source: SourceInfo,
	seriesTitle: string
): string =>
	comicInfoXml({
		title: chapterName(e),
		series: seriesTitle,
		number: e.position,
		web: [absoluteUrl(e.source_url, source.base_url)],
		translator: e.scanlator,
		source: source.name
	});

/** Says a request is a download's, so the tab's engine queue lets a reader's page go first (web/engine-queue.js). */
const DOWNLOAD_HEADER = 'x-tsundoku-download';

/**
 * How long a download's page may take in a tab, from the ask to its last byte,
 * before the try is counted. One limit on the whole, not on a quiet spell: the
 * port answers a call whole or not at all (web/engine-port.js), so nothing
 * comes before the end, and a download's call waits behind every reader's page
 * and some pictures and slices of video (web/engine-queue.js). Longer than the
 * port's own wait for an engine that is starting (`STARTING_WAIT_MS`, 120 s),
 * so a starting engine fails as the port says (not answering) and is no try.
 *
 * Nothing reaches the call when it is given up: the port reads no signal and
 * the engine's line has no way to take a call out. An abandoned page is still
 * fetched when its turn comes and its answer dropped; what the lane loses is
 * that one turn of the line, behind the next try's. A wait that ends after the
 * engine was marked down at any time in the chapter's try is no try (`fetchPage`).
 *
 * Measured in web/tests/downloads.e2e.ts' world only (when, at which commit
 * and by what command: doc/DOWNLOADS.md, "A download's page in a tab has a
 * time limit"): its stand-in engine behind the real web/engine-queue.js, not
 * a real engine on a real source, which no measurement here reaches. From the
 * tab's ask to the answer of each of 12 download pages (about
 * 2 MB each) while a reader kept two or four asks of its own pages in flight,
 * no profiler on: worst 0.44 s and median 0.38 s with the stand-in answering
 * at once; worst 28.7 s and median 27.6 s with every page taking it 1 s (three
 * runs in Chromium, one in Firefox, alike). The two download asks a tab keeps
 * in flight are each passed by up to twelve pictures, so the worst is about 28
 * pages of the engine's time, whatever the reader asks: 180 s holds while the
 * engine takes up to about 6 s a page.
 */
export const PAGE_WAIT_MS = 180_000;

/**
 * A page's bytes. In a tab, where one line leads to the engine, a page of the
 * engine's own is asked for as a download, behind whatever the reader waits
 * for; the line takes the header off. Anything else is `fetchProxied`'s.
 * [downMark] is the engine's down count (`engineDownMark`) when the chapter's
 * try began, which `downloadChapter` hands every page and both attempts; a
 * page asked alone takes it at its own ask.
 */
export async function fetchPage(
	url: string,
	behind: boolean,
	waitMs = PAGE_WAIT_MS,
	downMark = engineDownMark()
): Promise<Uint8Array> {
	const path = behind ? engineMediaPath(url) : null;
	if (!path) return (await fetchProxied(url)).bytes;
	const address = `${(process.env.ENGINE_URL ?? '').replace(/\/$/, '')}${path}`;
	// The engine marked down since the try began, by a call of the client's
	// (engine/client.ts) or by a page refused at the port (`pageAt`), even if it
	// answers again before the wait ends: a call this try waits on was in that
	// engine, and nothing brings it back. Told by the count of marks, not by the
	// mark's time: the answer that clears a mark leaves the count where it was,
	// so a mark that stood for a millisecond has still moved it, and one set
	// while an earlier mark of the try still stands is the same outage. A mark
	// from before the try is not the try's: its own page list was answered, which
	// clears any mark, before a page was asked.
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, refuse) => {
		timer = setTimeout(() => {
			// No source's fault while the engine was down: a wait, no try
			// (`runOnce` settles `down` so). Else the source's try.
			if (engineDownMark() !== downMark)
				refuse(
					new EngineError(
						`The engine stopped answering while the page waited ${waitMs / 1000} s`,
						'down'
					)
				);
			else refuse(new EngineError(`The page didn’t come in ${waitMs / 1000} s`, 'source'));
		}, waitMs);
		timer.unref?.();
	});
	try {
		return await Promise.race([pageAt(address), late]);
	} finally {
		clearTimeout(timer);
	}
}

async function pageAt(address: string): Promise<Uint8Array> {
	let res: Response;
	try {
		res = await fetch(address, {
			headers: { 'user-agent': USER_AGENT, ...engineAuth(address), [DOWNLOAD_HEADER]: '1' }
		});
	} catch (e) {
		// Only the engine or its port refuses here: the engine answers its own
		// failures, a source's included, with a status (doc/DOWNLOADS.md).
		markEngineDown();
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
	// Read once, for the whole try: the lane counts a try per chapter, and every
	// page and both its attempts belong to it, so a second attempt's wait behind
	// an engine the first one found down is a wait too (`fetchPage`).
	const downMark = engineDownMark();
	const { e, source, pages } = await chapterAtSource(entryId, d);
	const title = folderTitle(entryId, d.db);
	d.db
		.prepare(`UPDATE download_queue SET pages = ?, done_pages = 0 WHERE entry_id = ?`)
		.run(pages.length, entryId);

	const progress = d.db.prepare(
		`UPDATE download_queue SET done_pages = done_pages + 1 WHERE entry_id = ?`
	);
	const path = join(mihonDir(d), 'downloads', chapterPath(source, title, e));
	mkdirSync(dirname(path), { recursive: true });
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
					const bytes = await fetchPage(target, !!d.waits, d.pageWaitMs ?? PAGE_WAIT_MS, downMark);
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
			data: infoOf(e, source, title)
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
	// its file come back through its own key, whichever series holds it now. Its
	// number is read from the source's own name for the chapter, as Mihon reads
	// it: its position here is its slot in the group, which its source never
	// said. Unknown (-1) when the name has none.
	const books = db
		.prepare(
			`SELECT eo.origin_key, eo.engine_title, eo.source_title, e.source_url, e.label, e.title,
				e.scanlator, e.added_at, c.name AS source_name
			FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
			LEFT JOIN engine_chapters c ON c.entry_id = e.id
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
		added_at: number;
		source_name: string | null;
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
					number: chapterNumberOf(b.source_title, b.source_name ?? ''),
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

/** Space was given back (REMOVE, a DELETE): what every lane was refused is asked again. */
export { roomMayHaveCome } from './lane.ts';

/** A chapter's likely size: the average of every one this series has had here, removed since or not, else a guess. */
function likelySize(seriesId: number, db: Database.Database): number {
	const r = db
		.prepare(`SELECT AVG(bytes) AS n FROM entries WHERE series_id = ? AND bytes > 0`)
		.get(seriesId) as { n: number | null };
	return r.n ?? UNKNOWN_CHAPTER;
}

/**
 * One pass: starts what can start (one chapter per source, `lanes` sources),
 * and waits for those. Each finished chapter leaves the queue; a failed one
 * counts a try, but for an engine that isn't answering and no room, in every
 * edition, and no network in a tab. Returns how many finished.
 */
export async function runOnce(d: Deps): Promise<number> {
	if (isPaused()) return 0;
	if (d.waits && !d.waits.online()) return 0;
	// A novel's chapters are the novel worker's (novels/downloader.ts).
	const jobs = nextUp((d.pace ?? PACE).lanes, d.now(), d.db, SOURCE_KINDS.mihon);
	if (jobs.length === 0) return 0;
	const go = await laneHasRoom({
		lane: LANE,
		kind: SOURCE_KINDS.mihon,
		read: d.room,
		next: jobs[0],
		need: likelySize(jobs[0].seriesId, d.db),
		db: d.db
	});
	if (!go) return 0;
	const mark = d.db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`);
	for (const j of jobs) mark.run(j.entryId);
	let done = 0;
	// Every chapter of the pass ends before the pass does, even when one could not
	// settle its row: the shell puts back what a thrown pass left DOWNLOADING, and
	// must not put back one still being written.
	const ends = await Promise.allSettled(
		jobs.map(async (j) => {
			try {
				const file = await downloadChapter(j.entryId, d);
				d.db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(j.entryId);
				d.arrived?.(file);
				done++;
			} catch (err) {
				const f = err instanceof EngineError ? err.failure : 'source';
				let wait: Wait | null = null;
				if (foundNoRoom(err)) {
					await refuseRoom(LANE, d.room, d.db);
					wait = 'full';
				} else if (f === 'down' || (d.waits && !d.waits.online()))
					// No engine is no fault of the chapter's, in every edition: an
					// engine restarting for an update would otherwise fail a whole
					// queue in three tries. No network is the tab's to say.
					wait = 'down';
				settleTry(j, f, (err as Error).message, wait, d.now(), d.db);
			}
		})
	);
	if (done > 0) nameWritten(d, true);
	const refused = ends.find((e) => e.status === 'rejected');
	if (refused) throw refused.reason;
	return done;
}

// ---- running in the app -----------------------------------------------------------------

/** What the tab waits for besides room (doc/DOWNLOADS.md, "In a tab"); nothing on a computer. */
const tabWaits: Waits = { online: () => navigator.onLine !== false };

/**
 * Starts the downloader in the app, once a process, when downloading is on
 * (the engine is configured: engine/run.ts), in the lanes' one shell
 * (engine/lane.ts). [onArrived] gets the files that landed: attached at once
 * (engine/run.ts).
 */
export function startWorker(
	library: string,
	onArrived: (files: string[]) => void,
	db: Database.Database = getDb()
): Lane {
	const inTab = edition() === 'web';
	/** Written, and not handed on yet: the backup has to name them first. */
	const written: string[] = [];
	const d: Deps = {
		db,
		library,
		now: Date.now,
		arrived: (file) => written.push(file),
		room: () => roomFor(library),
		...(inTab ? { pace: TAB_PACE, waits: tabWaits } : {})
	};
	return startLane({
		name: LANE,
		recover: () => recover(db, SOURCE_KINDS.mihon),
		pass: async () => {
			nameWritten(d);
			if (written.length > 0) onArrived(written.splice(0));
			await runOnce(d);
			if (written.length > 0) onArrived(written.splice(0));
		}
	});
}

// ---- on THIS PHONE --------------------------------------------------------------------

/**
 * On THIS PHONE the app downloads, so it goes on with this library closed
 * (doc/OFFLINE.md, "Downloaded on this phone"). `download_queue` stays what the
 * screens read and the reader orders; here it is said to the app, and what the
 * app says back is written into it. Who owns which fact is that document's table.
 */
export type PhoneBridge = {
	/** One call to the app (web/phone-files.js); throws when it refuses, or doesn't answer. */
	call(op: string, ...args: string[]): Promise<string>;
	/** Reads again which files the app keeps. Throws, leaving the folder as it was, when it can't. */
	refresh(): Promise<void>;
};
/** The app's side of the downloads, inside it only: web/worker.js puts it there. */
export const phoneBridge = (): PhoneBridge | null =>
	(globalThis as { __tsundokuPhone?: PhoneBridge }).__tsundokuPhone ?? null;

/** The app's queue as it answers it (KeepQueue.kt, `localJson`). */
type PhoneState = {
	items: {
		id: number;
		s: 'waiting' | 'copying' | 'failed';
		tries: number;
		nextAt: number;
		reason: 'offline' | 'gone' | 'error' | 'apk' | 'check' | null;
		done: number;
		pages: number;
		/** What the call it holds was made for (`stampOf`). */
		stamp?: string;
	}[];
	paused: boolean;
	/** Why the whole queue stands still: KEEP ON PHONE's words for it, or null. */
	waiting: 'wifi' | 'limit' | 'full' | 'offline' | 'paused' | null;
	limit: number;
	reserve: number;
	free: number;
	kept: number;
	unknown?: number[];
};

/** What DOWNLOADS says of the app's queue, as it last answered. */
export type PhoneQueue = Pick<PhoneState, 'waiting' | 'limit' | 'kept'> & { left: number };
let lastSaid: PhoneQueue | null = null;
export const phoneQueue = (): PhoneQueue | null => lastSaid;

/**
 * The most chapters the app is handed at once: several nights of its queue,
 * and each carries its source's settings. The rest follow as those land, while
 * this library is open. As many that FAILED are said beside them, which only
 * wait for RETRY: counted with the rest, enough of them would keep it all back.
 */
const HANDED = 200;

/**
 * What a round was refused and no row says: until when it isn't asked again,
 * longer each time, as a chapter's own tries are. A round comes every few seconds.
 */
const holds = new Map<string, { tries: number; until: number }>();
const held = (key: string, now: number): boolean => (holds.get(key)?.until ?? 0) > now;
function hold(key: string, e: unknown, now: number): void {
	const tries = (holds.get(key)?.tries ?? 0) + 1;
	const why = e instanceof EngineError ? e.failure : 'source';
	holds.set(key, { tries, until: now + backoffMs(tries, why) });
}

/** RETRY: the reader asks for these now, so a wait their hand-over was given is over. */
function letGo(ids: number[]): void {
	for (const key of holds.keys())
		if (ids.some((id) => key.startsWith(`stamp ${id} `))) holds.delete(key);
}

/**
 * Which extension, and which of its settings, a source is asked with now: a
 * chapter handed over before an UPDATE or a change of settings holds a call made
 * for the old ones, and is handed over again. Hashed, since a setting can be a
 * password.
 */
function stampOf(sourceId: string, db: Database.Database): string {
	const ext = extensionFor(sourceId, db);
	if (!ext) return '';
	return createHash('sha256')
		.update(`${ext.handle}\n${JSON.stringify(preferences(sourceId, db))}`)
		.digest('hex')
		.slice(0, 16);
}

/** How a chapter is fetched without this library: `getPageList` as the engine takes it, and its file. */
async function handOver(entryId: number, d: Deps) {
	const { e, source, ext, sourceId, chapterData } = await atSource(entryId, d);
	const title = folderTitle(entryId, d.db);
	const body = JSON.stringify({
		chapterData,
		method: 'getPageList',
		sourceId,
		extensionId: ext.handle,
		preferences: preferenceSnapshot(preferences(sourceId, d.db))
	});
	const address = `${(process.env.ENGINE_URL ?? '').replace(/\/$/, '')}/dalvik`;
	const headers = Object.entries({
		'content-type': 'application/json',
		'user-agent': USER_AGENT,
		...engineAuth(address)
	});
	return {
		id: entryId,
		path: chapterPath(source, title, e),
		head: ['POST', address, ...headers.map(([k, v]) => `${k}: ${v}`)].join('\n') + '\n',
		body: Buffer.from(body).toString('base64'),
		info: infoOf(e, source, title),
		stamp: stampOf(sourceId, d.db),
		bytes: Math.round(likelySize(e.series_id, d.db))
	};
}

/**
 * Where each chapter with no file would have one, under `downloads/`. Two of one
 * place are possible: two chapters of one series that share a name, or two
 * series whose files were already in one folder (`ownFolders`).
 */
function placesOf(db: Database.Database): { id: number; path: string }[] {
	const rows = db
		.prepare(
			`SELECT e.id, e.label, e.title, e.scanlator, src.name, src.lang,
				COALESCE(eo.engine_title, es.title) AS series
			FROM engine_chapters c
			JOIN entries e ON e.id = c.entry_id
			JOIN series s ON s.id = e.series_id
			LEFT JOIN entry_origins eo ON eo.entry_id = e.id
			LEFT JOIN engine_series es ON es.series_id = e.series_id
			JOIN engine_sources src ON src.id = COALESCE(NULLIF(e.origin_source, ''),
				substr(COALESCE(eo.origin_key, s.origin_key), 7,
					instr(substr(COALESCE(eo.origin_key, s.origin_key), 7), ':') - 1))
			WHERE e.available = 0 AND COALESCE(eo.engine_title, es.title) IS NOT NULL`
		)
		.all() as {
		id: number;
		label: string;
		title: string;
		scanlator: string;
		name: string;
		lang: string;
		series: string;
	}[];
	return rows.map((r) => ({ id: r.id, path: chapterPath(r, r.series, r) }));
}

/** The same by path: whose a file is, when it is somebody's. */
export const expectedFiles = (db: Database.Database): Map<string, number> =>
	new Map(placesOf(db).map((p) => [p.path, p.id]));

/**
 * The app's word for a failure, as the queue keeps one. `check` is no failure: the
 * site wants a person to pass its browser check, and the app asks once it is in
 * front (doc/ANDROID.md, "A site's browser check").
 */
const PHONE_FAILURE = {
	offline: 'down',
	gone: 'not-at-source',
	error: 'source',
	apk: '',
	check: 'check'
} as const;

/**
 * One round with the app: LOCAL's queue said, its answer taken. A chapter whose
 * file has landed leaves the queue and is answered, to be attached; one the app
 * doesn't have yet is handed over; the rest say what the app says of them, its
 * tries included. Nothing depends on having been here: a chapter that finished
 * with this library closed is found the same way, and an answer that comes twice
 * changes nothing.
 *
 * Handing one over can ask its source, so one that can't be is this side's to
 * hold back: it spends its tries here, waits its time between them, and once
 * FAILED waits for RETRY.
 */
export async function phoneRound(d: Deps, phone: PhoneBridge): Promise<string[]> {
	const all = queueOf(SOURCE_KINDS.mihon, d.db);
	const some = new Set([
		...all.filter((r) => r.state !== 'failed').slice(0, HANDED),
		...all.filter((r) => r.state === 'failed').slice(0, HANDED)
	]);
	const rows = all.filter((r) => some.has(r));
	const order = rows.map((r) => r.entryId);
	const say = async (add: unknown[], asks = '') =>
		JSON.parse(await phone.call('queue', JSON.stringify({ order, add }), asks)) as PhoneState;
	let state = await say([]);
	const landed: string[] = [];
	const unknown = new Set(state.unknown ?? []);
	const stamps = new Map<string, string>();
	const sourceOf = new Map(rows.map((r) => [r.entryId, r.sourceId]));
	const old = state.items.filter((i) => {
		const source = sourceOf.get(i.id);
		if (!source || i.s === 'copying') return false;
		if (!stamps.has(source)) stamps.set(source, stampOf(source, d.db));
		const now = stamps.get(source);
		return !!now && now !== i.stamp;
	});
	if (old.length > 0) {
		const add: Awaited<ReturnType<typeof handOver>>[] = [];
		for (const i of old) {
			const key = `stamp ${i.id} ${stamps.get(sourceOf.get(i.id) ?? '')}`;
			if (held(key, d.now())) continue;
			try {
				add.push(await handOver(i.id, d));
				holds.delete(key);
			} catch (e) {
				// The source can't be asked now: the app goes on with the call it has.
				hold(key, e, d.now());
			}
		}
		if (add.length > 0) state = await say(add);
	}
	if (unknown.size > 0) {
		// Finished while nobody here was looking, or never handed over: the files say which.
		await phone.refresh();
		const root = join(mihonDir(d), 'downloads');
		// Before any file is looked for: one in another series' folder is that one's.
		ownFolders(d.db);
		// By chapter, not by path: of two with one place both have landed, or the
		// other would be handed over again for ever.
		const there = new Map(placesOf(d.db).map((p) => [p.id, join(root, p.path)]));
		const done = d.db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`);
		const mark = d.db.prepare(`UPDATE engine_chapters SET downloaded_at = ? WHERE entry_id = ?`);
		for (const id of [...unknown]) {
			const path = there.get(id);
			if (!path || !existsSync(path)) continue;
			d.db.transaction(() => {
				mark.run(d.now(), id);
				done.run(id);
			})();
			landed.push(path);
			unknown.delete(id);
		}
		const add: Awaited<ReturnType<typeof handOver>>[] = [];
		// As it is now: the ones before it took time, and a press may have come. One
		// the app lost midway still says it is downloading.
		const ready = d.db.prepare(
			`SELECT 1 FROM download_queue WHERE entry_id = ? AND state != 'failed' AND next_at <= ?`
		);
		for (const id of unknown) {
			if (!ready.get(id, d.now())) continue;
			try {
				add.push(await handOver(id, d));
			} catch (e) {
				// Asked about here, so it is this side's to say: the app never had it.
				const f = e instanceof EngineError ? e.failure : 'source';
				settleTry(
					{ entryId: id },
					f,
					(e as Error).message,
					f === 'down' ? 'down' : null,
					d.now(),
					d.db
				);
			}
		}
		if (add.length > 0) {
			// The first of them asks Android for its notification.
			state = await say(add, '1');
			for (const id of state.unknown ?? [])
				if (add.some((a) => a.id === id))
					failed(id, 'not-at-source', 'Its file’s name is too long for this device', d.now(), d.db);
		}
	}
	const set = d.db.prepare(
		`UPDATE download_queue SET state = ?, tries = ?, failure = ?, next_at = ?, done_pages = ?, pages = ? WHERE entry_id = ?`
	);
	d.db.transaction(() => {
		for (const i of state.items)
			set.run(
				i.s === 'failed' ? 'failed' : i.s === 'copying' ? 'downloading' : 'queued',
				i.tries,
				i.reason ? PHONE_FAILURE[i.reason] : '',
				i.nextAt,
				i.done,
				i.pages,
				i.id
			);
	})();
	// PAUSE is the app's: it holds the one queue, the computers' part of it too.
	if (state.paused !== isPaused()) setPaused(state.paused, d.now());
	lastSaid = {
		waiting: state.waiting,
		limit: state.limit,
		kept: state.kept,
		left: Math.max(
			0,
			Math.min(
				state.limit > 0 ? state.limit - state.kept : Infinity,
				state.free >= 0 ? state.free - state.reserve : Infinity
			)
		)
	};
	await sendMissing(state, sourceOf, d, phone);
	return landed;
}

/** The engine lost an extension the app is waiting for: only this library has its APK. */
async function sendMissing(
	state: PhoneState,
	sourceOf: Map<number, string>,
	d: Deps,
	phone: PhoneBridge
): Promise<void> {
	const asked = new Set<string>();
	let sent = false;
	for (const i of state.items) {
		if (i.reason !== 'apk') continue;
		const ext = extensionFor(sourceOf.get(i.id) ?? '', d.db);
		if (!ext || asked.has(ext.handle)) continue;
		asked.add(ext.handle);
		const key = `apk ${ext.handle}`;
		if (held(key, d.now())) continue;
		try {
			await load(await ext.apk());
			holds.delete(key);
			sent = true;
		} catch (e) {
			hold(key, e, d.now());
			console.warn(`tsundoku: an extension could not be sent again: ${(e as Error).message}`);
		}
	}
	if (sent) await phone.call('queue-control', 'ready', '');
}

/** The rounds, one at a time; null until `startPhone`. */
let round: (() => Promise<void>) | null = null;
let rounds: Promise<void> | null = null;
let again = false;

/**
 * Asks the app now: at the start, while a screen listens (downloads-watch.ts),
 * and after every press that changes the queue. A call during a round is
 * answered by one more after it, whose word is newer than the press.
 */
export function syncPhone(): Promise<void> {
	if (!round) return Promise.resolve();
	if (rounds) {
		again = true;
		return rounds;
	}
	const run = round;
	rounds = (async () => {
		do {
			again = false;
			await run();
		} while (again);
	})()
		.catch((e: unknown) => console.warn(`tsundoku: the app's queue: ${(e as Error).message}`))
		.finally(() => (rounds = null));
	return rounds;
}

let heard = () => {};
/** The app's first answer since this server started. */
const firstAnswer = new Promise<void>((r) => (heard = r));

/**
 * Waits for what the app says of its queue, for a screen that draws it: opened
 * right at a start it would otherwise say nothing waits, and the stream it then
 * listens to starts from the app's answer, so no change would ever correct it.
 * Bounded: an app that doesn't answer holds no screen.
 */
export const phoneAnswered = (waitMs = 3_000): Promise<void> =>
	Promise.race([firstAnswer, new Promise<void>((r) => setTimeout(r, waitMs))]);

/** PAUSE, RESUME and RETRY on the phone are the app's to do, before anything here says they are done. */
export async function tellPhone(
	what: 'pause' | 'resume' | 'retry',
	ids: number[] = []
): Promise<void> {
	if (what === 'retry') letGo(ids);
	try {
		await phoneBridge()?.call('queue-control', what, ids.join(','));
	} catch (e) {
		// A refusal the screens band, as an engine that doesn't answer is.
		throw new EngineError((e as Error).message, 'down');
	}
	await syncPhone();
}

const PHONE_SIGNALS = ['SIGTERM', 'SIGINT', 'sveltekit:shutdown'] as const;

/**
 * Starts the rounds, once the app has said which files it keeps (engine/run.ts).
 * No timer: `syncPhone` asks. Of the lanes' shell it takes the guard (a second
 * start, a dev reload's, stops the first and waits for its round) and the stop.
 */
export function startPhone(
	library: string,
	phone: PhoneBridge,
	onArrived: (files: string[]) => void,
	db: Database.Database = getDb()
): () => Promise<void> {
	const d: Deps = { db, library, now: Date.now };
	/** Landed, and waiting for the backup that names them. */
	const landed: string[] = [];
	const mine = async () => {
		const files = await phoneRound(d, phone);
		heard();
		if (files.length > 0) landed.push(...files);
		nameWritten(d, files.length > 0);
		if (landed.length > 0) onArrived(landed.splice(0));
	};
	let stopped = false;
	const stopping = () => void stop();
	const stop = async () => {
		stopped = true;
		if (round === mine) round = null;
		for (const s of PHONE_SIGNALS) process.off?.(s as NodeJS.Signals, stopping);
		await rounds;
	};
	for (const s of PHONE_SIGNALS) process.once?.(s as NodeJS.Signals, stopping);
	void guardOnce('phone round', stop).then(() => {
		if (stopped) return;
		round = mine;
		void syncPhone();
	});
	return stop;
}
