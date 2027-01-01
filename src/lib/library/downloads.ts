import { formatNumber, type SeriesEntry } from './series.ts';
import { engineDownLine } from '../waiting.ts';
import type { HostFailure } from './streams.ts';
import { hostLineIn } from './player.ts';
import { m } from '../paraglide/messages.js';
import { bytes, bytesOf, num, upper } from '../i18n/format.ts';
import {
	KEY_PREFIX,
	SOURCE_FAMILIES,
	SOURCE_KINDS,
	type SourceFamily,
	type SourceKind
} from './kinds.ts';

/**
 * Downloading, the rules (doc/DOWNLOADS.md, "The series screen"). Pure:
 * `src/lib/server/engine/backend.ts` asks the engine's queue and hands the
 * answers here; the screens read what comes back.
 *
 * A tsundoku series is a source's manga by its key, `mihon:<source>:<url>`,
 * and a chapter is a source's chapter by its URL: the same ids the tablet's
 * backup uses, which is why downloads import as one more device. (The shapes
 * come from Suwayomi, which this replaces.)
 */

/** A chapter as its source lists it. */
export type SourceChapter = { id: number; url: string; downloaded: boolean };

/** One row of the download queue. */
export type QueueItem = {
	chapterId: number;
	state: 'QUEUED' | 'DOWNLOADING' | 'FINISHED' | 'ERROR';
	/** 0–1 */
	progress: number;
	tries: number;
	/** -1 until the page list has been fetched. */
	pageCount: number;
	number: number;
	name: string;
	/** The manga, as tsundoku keys it: `mihon:<source>:<url>`. */
	key: string;
	mangaId: number;
	mangaTitle: string;
};

/** A chapter's place in downloading, as its row says it. */
export type DownloadState =
	/** On disk: the plain row. */
	| { kind: 'have' }
	/** Downloaded; tsundoku hasn't imported it yet. */
	| { kind: 'importing' }
	/**
	 * `room`: what it waits for, only on a row its lane marked for room
	 * (`failure = 'full'`, `roomWaitOf`; server/downloads.ts' `seriesDownloads`
	 * puts it on). Absent on every other queued row.
	 */
	| { kind: 'queued'; chapterId: number; room?: RoomWait }
	| { kind: 'downloading'; chapterId: number; page: number; pages: number; fraction: number }
	/** `why`: what an episode's host did to it, only where the host said. */
	| { kind: 'failed'; chapterId: number; tries: number; why?: HostFailure }
	/** Not on disk, and nothing under way. `chapterId` null: the source doesn't list it. */
	| { kind: 'none'; chapterId: number | null };

export const keyOf = (sourceId: string, url: string) => `${KEY_PREFIX.mihon}:${sourceId}:${url}`;

const MIHON_KEY = new RegExp(`^${KEY_PREFIX.mihon}:(\\d+):(.+)$`);
const NOVEL_KEY = new RegExp(`^${KEY_PREFIX.lnreader}:([A-Za-z0-9._-]+):(.+)$`);
const ANIME_KEY = new RegExp(`^${KEY_PREFIX.aniyomi}:(\\d+):(.+)$`);

/** `mihon:<source>:<url>` apart; null for any other key (Hentoid, a folder, `mihon-dir:`). */
export function parseKey(key: string | null): { sourceId: string; url: string } | null {
	const m = key ? MIHON_KEY.exec(key) : null;
	return m ? { sourceId: m[1], url: m[2] } : null;
}

/** A novel series' key (doc/NOVELS.md): `lnreader:<plugin>:<path>`, as a Mihon one is `mihon:<source>:<url>`. */
export const novelKeyOf = (plugin: string, path: string) =>
	`${KEY_PREFIX.lnreader}:${plugin}:${path}`;

/** `lnreader:<plugin>:<path>` apart; null for any other key. */
export function parseNovelKey(key: string | null): { plugin: string; path: string } | null {
	const m = key ? NOVEL_KEY.exec(key) : null;
	return m ? { plugin: m[1], path: m[2] } : null;
}

/**
 * An anime series' key (doc/ANIME.md): `aniyomi:<source>:<url>`, an Aniyomi
 * source's anime by its URL, as a Mihon one is `mihon:<source>:<url>`. Its own
 * prefix, so nothing that downloads chapters takes it for a manga.
 */
export const animeKeyOf = (sourceId: string, url: string) =>
	`${KEY_PREFIX.aniyomi}:${sourceId}:${url}`;

/** `aniyomi:<source>:<url>` apart; null for any other key. */
export function parseAnimeKey(key: string | null): { sourceId: string; url: string } | null {
	const m = key ? ANIME_KEY.exec(key) : null;
	return m ? { sourceId: m[1], url: m[2] } : null;
}

/** Each family's own parser: the key is the family's only when it parses. */
const PARSES: Record<SourceFamily, (key: string | null) => unknown> = {
	mihon: parseKey,
	lnreader: parseNovelKey,
	aniyomi: parseAnimeKey
};

/**
 * The source family a key is (`KEY_PREFIX`, kinds.ts): the one
 * family whose parser reads it. Null is a real answer, not a miss: Hentoid's
 * `hentoid:` and `hentoid-dir:` keys, a folder's `mihon-dir:`, an EPUB's
 * `epub:`, a malformed family key and no key at all are no family's, so
 * nothing downloads, follows or moves them.
 */
export function keyFamily(key: string | null): SourceFamily | null {
	return SOURCE_FAMILIES.find((f) => PARSES[f](key) !== null) ?? null;
}

/** What a series from a source is, by its key: which worker downloads it. Null for no family. */
export function keyKind(key: string | null): SourceKind | null {
	const family = keyFamily(key);
	return family ? SOURCE_KINDS[family] : null;
}

/** A novel plugin's source id, `ln:<plugin>`, as against a Mihon source's number. */
export const isNovelSourceId = (id: string) => id.startsWith('ln:');

/**
 * The source a series is from, by the id BROWSE knows it by: a Mihon
 * source's number, or `ln:<plugin>` for a novel's (doc/NOVELS.md). Null for
 * anything not from a source.
 */
export function sourceOfKey(key: string | null): string | null {
	const m = parseKey(key) ?? parseAnimeKey(key);
	if (m) return m.sourceId;
	const n = parseNovelKey(key);
	return n ? `ln:${n.plugin}` : null;
}

/** Where each entry of a series stands. Entries the source can't be asked about are left out. */
export function chapterStates(
	entries: Pick<SeriesEntry, 'id' | 'available'>[],
	urls: Map<number, string>,
	chapters: SourceChapter[],
	queue: QueueItem[]
): Map<number, DownloadState> {
	const byUrl = new Map(chapters.map((c) => [c.url, c]));
	const queued = new Map(queue.map((q) => [q.chapterId, q]));
	const out = new Map<number, DownloadState>();
	for (const e of entries) {
		if (e.available) {
			out.set(e.id, { kind: 'have' });
			continue;
		}
		const url = urls.get(e.id);
		const c = url ? byUrl.get(url) : undefined;
		const q = c ? queued.get(c.id) : undefined;
		if (c?.downloaded || q?.state === 'FINISHED') out.set(e.id, { kind: 'importing' });
		else if (q?.state === 'QUEUED') out.set(e.id, { kind: 'queued', chapterId: q.chapterId });
		else if (q?.state === 'DOWNLOADING') {
			const pages = Math.max(0, q.pageCount);
			out.set(e.id, {
				kind: 'downloading',
				chapterId: q.chapterId,
				pages,
				page: Math.round(q.progress * pages),
				fraction: q.progress
			});
		} else if (q?.state === 'ERROR')
			out.set(e.id, { kind: 'failed', chapterId: q.chapterId, tries: q.tries });
		else out.set(e.id, { kind: 'none', chapterId: c?.id ?? null });
	}
	return out;
}

/**
 * The row's status column for a chapter with no file. Null leaves the row's
 * own word (READ, the page) alone. A queued row says QUEUED, or, where its
 * lane marked it for room, NO ROOM · WAITS FOR its size as the queue screen
 * does (`queuedStatus`), NO ROOM alone where no size was written; [short], a
 * chapter row's phone form (EntryList.svelte), says NO ROOM alone.
 *
 * There is no FAILED · NOT FOUND: a row says a chapter failed and how often it
 * tried, never why. An episode whose host turned the file away is the one that
 * knows (`why`), and its row says it on a line of its own, beside this
 * (EpisodeList.svelte; doc/DOWNLOADS.md, "The series screen").
 */
export function downloadStatus(s: DownloadState | undefined, short = false): string | null {
	switch (s?.kind) {
		case 'importing':
			return m.downloads_status_importing();
		case 'queued':
			// The narrowest a room-waiting row says: NO ROOM. The series screen's
			// lists choose among `roomWords` by their row's own width instead.
			return queuedStatus(short && s.room ? { need: null } : (s.room ?? null), short);
		case 'downloading': {
			const n = s.pages > 0 ? `${s.page} / ${s.pages}` : `${Math.round(s.fraction * 100)}%`;
			return short ? n : m.downloads_status_downloading({ n });
		}
		case 'failed':
			return short
				? m.downloads_status_failed()
				: `${m.downloads_status_failed()} · ${tries(s.tries)}`;
		default:
			return null;
	}
}

/**
 * What a queued row waits for when it waits for room: the bytes its lane said
 * it waits for, or null where the lane said no size (engine/queue.ts'
 * `roomNeeded`).
 */
export type RoomWait = { need: number | null };

/**
 * A queue row's wait for room, from its `failure` and `error`: only a `'full'`
 * row waits for room, and only then is its error a size.
 */
export function roomWaitOf(row: { failure: string; error: string }): RoomWait | null {
	if (row.failure !== 'full') return null;
	const n = /^\d+$/.test(row.error) ? Number(row.error) : 0;
	return { need: n > 0 ? n : null };
}

/**
 * A queued row's status on the queue screen: QUEUED, or NO ROOM with what it
 * waits for (`NO ROOM · WAITS FOR 1.2 GB`); [short], a phone's, keeps NO ROOM
 * and the size. A row whose lane said no size says NO ROOM alone.
 */
export function queuedStatus(room: RoomWait | null, short = false): string {
	if (!room) return m.downloads_status_queued();
	if (room.need === null) return m.downloads_status_no_room();
	const size = bytes(room.need);
	return short ? m.downloads_status_no_room_size({ size }) : m.downloads_status_waits_for({ size });
}

/**
 * A room-waiting row's words, longest first: `NO ROOM · WAITS FOR 1.2 GB`,
 * `NO ROOM · 1.2 GB`, `NO ROOM` (the first two are `NO ROOM` where the lane
 * knows no size). The series screen's lists draw all three and show the one
 * their row has room for, by the row's width and not the screen's: beside
 * the panel a wide screen's list is narrower than a phone's (doc/DOWNLOADS.md,
 * "The series screen").
 */
export function roomWords(room: RoomWait): { long: string; mid: string; none: string } {
	return {
		long: queuedStatus(room),
		mid: queuedStatus(room, true),
		none: m.downloads_status_no_room()
	};
}

/**
 * What the episode lane writes before a way of sending video a tab doesn't
 * keep yet (anime/download.ts' `keepWithoutFfmpeg`, as a `'not-yet'` row's
 * error). tests/downloads-domain.spec.ts holds the two together.
 */
const NOT_YET = 'Not kept in a tab yet: ';

/**
 * Why a failed download failed, where the queue screen says it beside FAILED,
 * or null: decided by the row's failure, never by its words. A `'not-yet'`
 * row says its reason (media/keep.ts' and media/playlist.ts' sentences, the
 * server's English, as the host's line is: doc/I18N.md); any other says the
 * host's part where a host refused it (`hostLineIn`).
 */
export function failedWhy(row: { failure: string; error: string }): string | null {
	if (row.failure !== 'not-yet') return hostLineIn(row.error);
	const reason = (
		row.error.startsWith(NOT_YET) ? row.error.slice(NOT_YET.length) : row.error
	).trim();
	return reason ? upper(reason) : null;
}

/** "3 TRIES": how often a failed download was tried. */
export const tries = (n: number) => m.downloads_tries({ count: n, n: num(n) });

/** "CH. 712", or "CH. 712 – 1,441" for a span; "EP." for episodes. */
function unitSpan(lo: number, hi: number, episodes = false): string {
	if (lo === hi) return (episodes ? m.downloads_ep : m.downloads_ch)({ n: formatNumber(lo) });
	return (episodes ? m.downloads_ep_span : m.downloads_ch_span)({
		from: formatNumber(lo),
		to: formatNumber(hi)
	});
}

/**
 * A row by its number, as the queue screen names it: `Chapter 14`, or
 * `Episode 9` for an episode ([episodes]); with no number, its name, then
 * `Chapter` alone for a chapter and nothing for an episode, which has no word
 * of its own without a number.
 */
export function numberLabel(number: number, name: string, episodes = false): string {
	if (number >= 0)
		return (episodes ? m.downloads_episode_n : m.downloads_chapter_n)({ n: formatNumber(number) });
	return name || (episodes ? '' : m.downloads_chapter());
}

/**
 * A failure's title line on the queue screen: its series, then the row by its
 * number (`numberLabel`), `Tidewait Show · Episode 9`; the series alone when an
 * episode has neither a number nor a name.
 */
export function failedTitle(f: {
	title: string;
	number: number;
	name: string;
	episodes: boolean;
}): string {
	const label = numberLabel(f.number, f.name, f.episodes);
	return label ? `${f.title} · ${label}` : f.title;
}

/** A tap on a row with no file: queue it, retry it, or nothing. */
export function rowAction(s: DownloadState | undefined): 'queue' | 'retry' | null {
	if (s?.kind === 'none' && s.chapterId !== null) return 'queue';
	if (s?.kind === 'failed') return 'retry';
	return null;
}

type Entry = Pick<SeriesEntry, 'id' | 'number' | 'readAt' | 'available' | 'bytes' | 'matter'>;

/** Unread, no file, nothing under way, and the source lists it: what NEXT 10 and ALL draw from. */
function wanted(entries: Entry[], states: Map<number, DownloadState>): Entry[] {
	return entries.filter((e) => {
		const s = states.get(e.id);
		return e.readAt === null && !e.matter && s?.kind === 'none' && s.chapterId !== null;
	});
}

/** NEXT 10 (FIRST 10 on a series nothing of which is downloaded): the next unread chapters with no file, in reading order. */
export function nextToDownload(
	entries: Entry[],
	states: Map<number, DownloadState>,
	n = 10
): number[] {
	return wanted(entries, states)
		.slice(0, n)
		.map((e) => e.id);
}

/** ALL N: every unread chapter with no file. Read chapters are never in it. */
export function allToDownload(entries: Entry[], states: Map<number, DownloadState>): number[] {
	return wanted(entries, states).map((e) => e.id);
}

/**
 * ALL N's confirmation (Index Series Download, confirm): the span, the size at
 * this series' own average, the queue it joins, and what's left out.
 */
export function confirmLines(
	entries: Entry[],
	ids: number[],
	queuedElsewhere: number,
	/** Where the files go, as the reader knows it; left out, the workstation's disk. */
	place?: string
): { title: string; lines: string[] } {
	const picked = entries.filter((e) => ids.includes(e.id));
	const have = entries.filter((e) => e.available && e.bytes > 0);
	const avg = have.length ? have.reduce((a, e) => a + e.bytes, 0) / have.length : 0;
	const first = picked[0]?.number;
	const last = picked[picked.length - 1]?.number;
	const span = first === undefined ? '' : unitSpan(first, last!);
	const readMissing = entries.some((e) => e.readAt !== null && !e.available);
	return {
		title: m.downloads_confirm_title({ count: picked.length, n: num(picked.length) }),
		lines: [
			m.downloads_confirm_span({ span }),
			avg > 0
				? m.downloads_confirm_about({
						total: bytes(avg * picked.length),
						place: place ?? m.downloads_place_hdd(),
						each: bytes(avg)
					})
				: m.downloads_confirm_unknown({ place: place ?? m.downloads_place_disk() }),
			queuedElsewhere > 0
				? m.downloads_confirm_behind({ n: num(queuedElsewhere) })
				: m.downloads_confirm_nothing_else(),
			...(readMissing ? [m.downloads_confirm_read_left_out()] : [])
		]
	};
}

export type DownloadCounts = {
	/** Unread chapters with no file, under way or not. */
	missingUnread: number;
	/** Those NEXT 10 and ALL can still queue. */
	queueable: number;
	queued: number;
	failed: number;
	downloading: number;
	/** The first failure, for the row's second line. */
	firstFailed: Entry | null;
};

export function downloadCounts(
	entries: Entry[],
	states: Map<number, DownloadState>
): DownloadCounts {
	let missingUnread = 0;
	let queued = 0;
	let failed = 0;
	let downloading = 0;
	let firstFailed: Entry | null = null;
	for (const e of entries) {
		const s = states.get(e.id);
		if (!s || s.kind === 'have') continue;
		if (e.readAt === null && !e.matter) missingUnread++;
		if (s.kind === 'queued') queued++;
		else if (s.kind === 'downloading') downloading++;
		else if (s.kind === 'failed') {
			failed++;
			firstFailed ??= e;
		}
	}
	return {
		missingUnread,
		queueable: wanted(entries, states).length,
		queued,
		failed,
		downloading,
		firstFailed
	};
}

/** "4 QUEUED · 1 FAILED · CH. 395 FAILED", or "NOTHING QUEUED". */
export function underWay(c: DownloadCounts): string {
	const parts = [
		c.downloading ? m.downloads_n_downloading({ n: num(c.downloading) }) : '',
		c.queued ? m.downloads_n_queued({ n: num(c.queued) }) : '',
		c.failed ? failedCount(c.failed) : '',
		c.firstFailed ? m.downloads_ch_failed({ n: formatNumber(c.firstFailed.number) }) : ''
	].filter(Boolean);
	return parts.length ? parts.join(' · ') : m.downloads_nothing_queued();
}

const failedCount = (n: number) => m.downloads_n_failed({ count: n, n: num(n) });

/** The FILE line's addition: ["4 QUEUED", "1 FAILED"]. */
export function fileQueueMeta(c: DownloadCounts): string[] {
	const q = c.queued + c.downloading;
	return [
		q ? m.downloads_n_queued({ n: num(q) }) : '',
		c.failed ? failedCount(c.failed) : ''
	].filter(Boolean);
}

// ---- the queue ----------------------------------------------------------------------

/** What tsundoku knows of a manga in the queue: its series, if imported, and whether it's hidden. */
export type QueueSeries = {
	id: number;
	title: string;
	hidden: boolean;
	/** `cover_at`, the version in its thumbnail's URL; null without one. */
	cover: number | null;
	hue: number;
};

export type QueueGroup = {
	key: string;
	mangaId: number;
	series: QueueSeries | null;
	title: string;
	/** Its chapters still to download, in the queue's order. */
	chapters: QueueItem[];
	count: number;
	/** "CH. 712 – 1,441" */
	span: string;
	/** Something of it is downloading now. */
	active: boolean;
	/** Episodes, which download in their own lane (doc/ANIME.md, "Downloading"). */
	episodes: boolean;
};

export type QueueView = {
	/** The chapter downloading now; an episode downloads beside it, in its own lane. */
	downloading: (QueueItem & { series: QueueSeries | null }) | null;
	downloadingEpisode: (QueueItem & { series: QueueSeries | null }) | null;
	/** `episodes`: an episode's failure, named by its episode number (`failedTitle`), as its group is. */
	failures: (QueueItem & { series: QueueSeries | null; episodes: boolean })[];
	groups: QueueGroup[];
	/** Chapters waiting or downloading, failures not counted. */
	queued: number;
};

/**
 * The queue, by series, failures apart (Index Downloads 8). Hidden means
 * hidden (doc/PRIVACY.md): with reveal off a hidden series' chapters are not
 * listed, named or counted, so a queue of hidden series alone reads as empty.
 * A manga tsundoku hasn't imported yet can't be judged, so it counts as
 * hidden until it has been.
 */
export function queueView(
	items: QueueItem[],
	seriesOf: (key: string) => QueueSeries | null,
	reveal: boolean
): QueueView {
	const known = new Map<string, QueueSeries | null>();
	const lookup = (k: string) => {
		if (!known.has(k)) known.set(k, seriesOf(k));
		return known.get(k)!;
	};
	const shown = items.filter((q) => {
		if (reveal) return true;
		const s = lookup(q.key);
		return s !== null && !s.hidden;
	});
	const groups = new Map<string, QueueGroup>();
	const failures: QueueView['failures'] = [];
	let downloading: QueueView['downloading'] = null;
	let downloadingEpisode: QueueView['downloadingEpisode'] = null;
	let queued = 0;
	for (const q of shown) {
		const series = lookup(q.key);
		const episode = !!parseAnimeKey(q.key);
		if (q.state === 'ERROR') {
			failures.push({ ...q, series, episodes: episode });
			continue;
		}
		if (q.state === 'FINISHED') continue;
		queued++;
		if (q.state === 'DOWNLOADING' && episode && !downloadingEpisode)
			downloadingEpisode = { ...q, series };
		else if (q.state === 'DOWNLOADING' && !episode && !downloading) downloading = { ...q, series };
		let g = groups.get(q.key);
		if (!g) {
			g = {
				key: q.key,
				mangaId: q.mangaId,
				series,
				title: series?.title ?? q.mangaTitle,
				chapters: [],
				count: 0,
				span: '',
				active: false,
				episodes: episode
			};
			groups.set(q.key, g);
		}
		g.chapters.push(q);
		g.count++;
		if (q.state === 'DOWNLOADING') g.active = true;
	}
	for (const g of groups.values()) {
		const nums = g.chapters.map((c) => c.number).filter((n) => n >= 0);
		const lo = Math.min(...nums);
		const hi = Math.max(...nums);
		g.span = !nums.length ? '' : unitSpan(lo, hi, g.episodes);
	}
	return { downloading, downloadingEpisode, failures, groups: [...groups.values()], queued };
}

// ---- a server's books kept offline -------------------------------------------------

/**
 * A server's book waiting in the queue, as the downloads screen lists it
 * (opds/keep.ts' `keptQueue`; doc/DOWNLOADS.md, "The queue"): no chapter, so
 * none of `queueView`'s groups, and cancelled by CANCEL on KEEP OFFLINE, never
 * by the chapters' ✕.
 */
export type KeptBook = {
	entryId: number;
	/** Its number in the series, as its row on the series page says it. */
	label: string;
	name: string;
	/** TOO BIG is a failure the queue made final at once: no try makes a book fit. */
	state: 'queued' | 'downloading' | 'failed' | 'too-big';
	tries: number;
	/** Bytes come, and in all when the lane knows (the file's size, or what the server said). */
	got: number;
	total: number | null;
	series: QueueSeries & { opens: boolean };
	/** KEEP OFFLINE's count (`seriesKeepState`), or null when none of the series' books waits. */
	keeping: { at: number; of: number } | null;
};

export type KeptGroup = {
	series: KeptBook['series'];
	/** Every book of it in the queue, in the queue's order: what CANCEL N takes out. */
	books: KeptBook[];
	keeping: KeptBook['keeping'];
	/** One of its books is downloading: a book never waits for RESUME. */
	active: boolean;
	failed: number;
};

/** The books by series, in the queue's order: the order of each series' first book. */
export function keptView(books: KeptBook[]): KeptGroup[] {
	const groups = new Map<number, KeptGroup>();
	for (const b of books) {
		let g = groups.get(b.series.id);
		if (!g) {
			g = { series: b.series, books: [], keeping: b.keeping, active: false, failed: 0 };
			groups.set(b.series.id, g);
		}
		g.books.push(b);
		if (b.state === 'downloading') g.active = true;
		if (b.state === 'failed' || b.state === 'too-big') g.failed++;
	}
	return [...groups.values()];
}

/**
 * A kept series' meta line, as the series page's strip says it: `KEEPING
 * BOOK 2 OF 3`, and, while none of its books waits, how many failed.
 */
export function keptMeta(g: Pick<KeptGroup, 'keeping' | 'failed'>): string {
	if (g.keeping) return m.opds_lib_keeping({ at: num(g.keeping.at + 1), of: num(g.keeping.of) });
	return failedCount(g.failed);
}

/**
 * A kept book's status column: QUEUED; how much has come, `12 OF 40 MB`, for
 * the one downloading; FAILED · 3 TRIES; or TOO BIG, for the room downloads
 * may use, which is the browser's share in a tab and on THIS PHONE and the
 * disk's on a computer ([disk]); [short], a phone's, says TOO BIG alone.
 */
export function keptStatus(b: KeptBook, disk: boolean, short = false): string {
	switch (b.state) {
		case 'downloading': {
			if (b.total === null) return bytes(b.got, { zero: '0 MB' });
			const of = bytesOf(b.got, b.total);
			return m.opds_of({ got: of.part, total: of.total });
		}
		case 'failed':
			return `${m.downloads_status_failed()} · ${tries(b.tries)}`;
		case 'too-big':
			return tooBigRow(disk, short);
		default:
			return m.downloads_status_queued();
	}
}

/*
 * TOO BIG's words, said once for every screen that draws a book too big for
 * the room downloads may use (doc/OPDS.md, "Kept offline"): its row here, on
 * a server's series page and on /downloads, and the book's own page. That room
 * is the disk's on a computer ([disk], the load's `hasDisk(edition())`) and
 * the browser's share in a tab and on THIS PHONE, so each edition's words name
 * the room it has.
 */

/** A row's TOO BIG: the room it names, or [short], a phone's, TOO BIG alone. */
export function tooBigRow(disk: boolean, short = false): string {
	if (short) return m.downloads_book_too_big_short();
	return disk ? m.downloads_book_too_big_disk() : m.opds_too_big_row();
}

/** The book's page's heading, with its file's [size] as the load writes it. */
export function tooBigHeading(disk: boolean, size: string): string {
	return disk ? m.opds_too_big_disk_h({ size }) : m.opds_too_big_h({ size });
}

/**
 * The line under it: about how much of that room is left (keep.ts' `free`,
 * less the reserve, so ABOUT), or, when nothing says, only that nothing was
 * kept half-way.
 */
export function tooBigFree(disk: boolean, free: number | null): string {
	if (free === null) return m.opds_nothing_half();
	const left = bytes(free, { zero: '0 B' });
	return disk ? m.opds_too_big_disk_free({ free: left }) : m.opds_too_big_free({ free: left });
}

/** The QUEUE cell's count and the DOWNLOADS row's: what's waiting, then what failed. */
export function queueCounts(v: QueueView): { queued: number; failed: number; series: number } {
	return { queued: v.queued, failed: v.failures.length, series: v.groups.length };
}

/** "2,316", the cell's second line: 2.316 in Portuguese (format.ts' `num`). */
export const count = num;

// ---- the series screen's DOWNLOAD row ---------------------------------------------------

/** One cell of the row: what it does, and how it's drawn. */
export type DownloadCell = {
	label: string;
	/** `cancel` and `retry` are a film's one file's: its row has no NEXT or ALL. */
	which: 'next' | 'all' | 'follow' | 'unfollow' | 'refresh' | 'cancel' | 'retry';
	acc: boolean;
	dim: boolean;
};

export type DownloadRow = { a: string; b: string; cells: DownloadCell[] };

/** What the row is drawn from: the server's answer, flattened. */
export type RowFacts =
	{ kind: 'ok'; states: Map<number, DownloadState> } | { kind: 'down'; since: number };

/**
 * FOLLOW's part: whether it's on, and when its source was last asked for new
 * chapters.
 */
export type FollowFacts = {
	on: boolean;
	checked: number | null;
	/** False: nothing to follow, a group of one-offs (doc/BOOKS.md). The row leaves FOLLOW out. */
	askable?: boolean;
};

/**
 * What the row counts: chapters unread, or an anime's episodes unwatched
 * (doc/ANIME.md). Each line is a function, so it is said in the language of
 * the request that draws it, not the one that loaded this module.
 */
export type RowNoun = {
	missing: (n: number) => string;
	every: () => string;
	everyOnWay: () => string;
	following: () => string;
	nothing: () => string;
};
const CHAPTERS: RowNoun = {
	missing: (n) => m.downloads_missing_chapters({ count: n, n: count(n) }),
	every: () => m.downloads_every_chapter(),
	everyOnWay: () => m.downloads_every_chapter_on_way(),
	following: () => m.downloads_following_chapters(),
	nothing: () => m.downloads_nothing_unread()
};
/**
 * The ADDED TO THE LIBRARY band's line: how many there are, and what's on its
 * way. `queued` is what ADD AND DOWNLOAD queued, `down` when the queue didn't
 * answer, null after a plain ADD.
 */
export function addedDetail(n: number, queued: string | null, anime = false): string {
	const all = (anime ? m.downloads_added_episodes : m.downloads_added_chapters)({
		count: n,
		n: count(n)
	});
	if (queued === 'down') return m.downloads_added_down({ all });
	if (queued !== null && Number(queued) > 0)
		return m.downloads_added_queued({ all, n: count(Number(queued)) });
	return m.downloads_added_none({ all });
}

/**
 * Why nothing can be queued with no network, under its ○ OFFLINE. The
 * self-hosted app's downloader is on the workstation, which the device can't
 * reach; in a tab and on the phone it is right here, and the sources are what is
 * out of reach.
 */
export const offlineNeeds = (web: boolean): string =>
	web ? m.downloads_need_internet() : 'DOWNLOADING NEEDS THE WORKSTATION';

/**
 * Whether a chapter opens with no network where the server runs on the device
 * itself: its file is here, whoever put it there. On the self-hosted app's
 * devices only what is cached does (`offline.entries`).
 */
export const fileOpensOffline = (
	e: { available: boolean; online?: boolean } | null | undefined,
	web: boolean
): boolean => web && !!e?.available && !e.online;

export const EPISODES: RowNoun = {
	missing: (n) => m.downloads_missing_episodes({ count: n, n: count(n) }),
	every: () => m.downloads_every_episode(),
	everyOnWay: () => m.downloads_every_episode_on_way(),
	following: () => m.downloads_following_episodes(),
	nothing: () => m.downloads_nothing_unwatched()
};

/** FIRST N and NEXT N, the row's accent cell. */
const firstCell = (n: number) => m.downloads_first_n({ count: n, n: num(n) });
const nextCell = (n: number) => m.downloads_next_n({ count: n, n: num(n) });
const allCell = (n: number) => m.downloads_all_n({ n: count(n) });
const offlineLine = (web: boolean) => m.downloads_offline_why({ why: offlineNeeds(web) });

/**
 * DOWNLOAD on a preview, a series not in the library: the same
 * row a library series has, counted from what the source lists less what a
 * browsing record has read. Every cell asks first, since a download lives in
 * the library, and ADD alone was too small a button to find it by.
 */
export function previewDownload(unread: number, anime = false, online = true, web = false) {
	const noun = anime ? EPISODES : CHAPTERS;
	const cells: { label: string; which: 'next' | 'all'; acc: boolean }[] = [];
	if (unread > 0) cells.push({ label: firstCell(Math.min(10, unread)), which: 'next', acc: true });
	if (unread > 10) cells.push({ label: allCell(unread), which: 'all', acc: false });
	return {
		a: unread ? noun.missing(unread) : noun.nothing(),
		b: online ? m.downloads_adds_first() : offlineLine(web),
		cells
	};
}

/** ADD AND DOWNLOAD's question: ours, never the browser's confirm(). */
export function previewConfirm(
	title: string,
	unread: number,
	which: 'next' | 'all',
	anime = false
) {
	const n = which === 'next' ? Math.min(10, unread) : unread;
	const then =
		which === 'next'
			? anime
				? m.downloads_preview_confirm_next_episodes
				: m.downloads_preview_confirm_next_chapters
			: anime
				? m.downloads_preview_confirm_all_episodes
				: m.downloads_preview_confirm_all_chapters;
	return {
		title: m.downloads_preview_confirm_title(),
		lines: [
			m.downloads_preview_confirm_goes({ title: upper(title) }),
			then({ count: n, n: count(n) }),
			m.downloads_preview_confirm_undo()
		],
		confirm: m.downloads_preview_confirm_go()
	};
}

/**
 * The DOWNLOAD row under CONTINUE. NEXT 10 is the accent cell and never asks; ALL N
 * opens its confirmation; REFRESH asks the series' source once for new
 * chapters and downloads nothing, and FOLLOW ends the row as FAV
 * ends RATING's, turning accent the same way (FOLLOWING ✓). When nothing of
 * the series is on disk yet, NEXT is FIRST. Not answering and offline keep
 * the row and its cells, dimmed, so the screen doesn't jump, and say why in
 * the LINK row's ○ wording.
 */
export function downloadRow(
	entries: Entry[],
	facts: RowFacts,
	online: boolean,
	clock: (at: number) => string,
	follow: FollowFacts | null = null,
	ago: (at: number) => string = clock,
	noun: RowNoun = CHAPTERS,
	/** The series has a source to ask now (REFRESH), and is in the library. */
	refreshable = false,
	/** The web edition: its engine is in the tab, not on a workstation (c1152). */
	web = false
): DownloadRow {
	const followCell = (dim: boolean): DownloadCell[] =>
		follow && follow.askable !== false
			? [
					follow.on
						? { label: m.downloads_following(), which: 'unfollow', acc: true, dim }
						: { label: m.help_downloading_download_follow(), which: 'follow', acc: false, dim }
				]
			: [];
	// A series with a source can be asked now, whatever FOLLOW is doing; a
	// folder-scanned one has nothing to ask.
	const refreshCell = (dim: boolean): DownloadCell[] =>
		refreshable ? [{ label: m.series_refresh(), which: 'refresh', acc: false, dim }] : [];
	if (facts.kind === 'down' || !online) {
		const missing = entries.filter((e) => !e.available && e.readAt === null && !e.matter).length;
		return {
			a: missing ? noun.missing(missing) : noun.every(),
			b: !online
				? offlineLine(web)
				: m.downloads_down_since({
						line: engineDownLine(web),
						at: clock((facts as { since: number }).since)
					}),
			cells: [
				...(missing
					? [
							{
								label: nextCell(Math.min(10, missing)),
								which: 'next' as const,
								acc: true,
								dim: true
							},
							...(missing > 10
								? [{ label: allCell(missing), which: 'all' as const, acc: false, dim: true }]
								: [])
						]
					: []),
				...refreshCell(true),
				...followCell(true)
			]
		};
	}
	const c = downloadCounts(entries, facts.states);
	const first = !entries.some((e) => e.available);
	const cells: DownloadCell[] = [];
	if (c.queueable > 0) {
		const n = Math.min(10, c.queueable);
		cells.push({ label: (first ? firstCell : nextCell)(n), which: 'next', acc: true, dim: false });
		if (c.queueable > 10)
			cells.push({ label: allCell(c.queueable), which: 'all', acc: false, dim: false });
	}
	cells.push(...refreshCell(false), ...followCell(false));
	const caughtUp = c.missingUnread === 0 || c.queueable === 0;
	return {
		a:
			c.missingUnread > 0 && !(follow?.on && caughtUp)
				? noun.missing(c.missingUnread)
				: noun.everyOnWay(),
		b:
			follow?.on && caughtUp && !c.failed
				? `${noun.following()}${follow.checked ? ` · ${m.downloads_checked({ when: ago(follow.checked) })}` : ''}`
				: underWay(c),
		cells
	};
}

// ---- searching the sources ----------------------------------------------------------------

/** How much of the library comes from a source, and how much of that is hidden. */
export type SourceUse = { series: number; hidden: number };

/**
 * Which sources a search asks: those with an extension installed that the
 * library already reads from (MangaDex's English source, not its 40 other
 * languages), and those BROWSE lists (`listed`: the user's languages, and an
 * extension installed with none in them). Without the second, a new library
 * reads from nothing and a search asks no one: "0 OF 0 SOURCES ANSWERED" on
 * an install with a source just added. A source whose
 * series are mostly hidden here (Toonily: 110 of 124) is asked only while
 * reveal is on, and with reveal off it isn't counted either: its results would
 * put adult covers on a screen that promised none.
 */
export function sourcesToSearch(
	installed: { id: string; name: string }[],
	use: Map<string, SourceUse>,
	reveal: boolean,
	listed: Set<string> = new Set()
): { id: string; name: string }[] {
	return installed.filter((s) => {
		const u = use.get(s.id);
		if (u && u.series > 0) return reveal || !mostlyHidden(u);
		return listed.has(s.id);
	});
}

/** More than half of what the library has from it is hidden. */
export const mostlyHidden = (u: SourceUse) => u.series > 0 && u.hidden * 2 > u.series;

/** The query's first occurrence in a title, for the result's highlight. */
export function highlight(
	title: string,
	query: string
): { pre: string; mid: string; post: string } {
	const q = query.trim().toLowerCase();
	const i = q ? title.toLowerCase().indexOf(q) : -1;
	return i < 0
		? { pre: title, mid: '', post: '' }
		: {
				pre: title.slice(0, i),
				mid: title.slice(i, i + q.length),
				post: title.slice(i + q.length)
			};
}

/** What the library says of a result. */
export type ResultMatch =
	/** This very series is in the library: it opens it. */
	| { kind: 'in-library'; seriesId: number; meta: string; hidden?: boolean }
	/** The same title from another source: said, to head off a twin. */
	/** `source` is '' when reveal doesn't let the viewer see that source's name. */
	| { kind: 'same-title'; source: string }
	| { kind: 'new' };

// ---- FOLLOW ---------------------------------------------------------------------------------

/**
 * The chapters FOLLOW queues: listed by the source after the series was
 * followed, not downloaded, not queued, and not read here. New chapters
 * only: what was already missing stays ALL N's job. At most `cap` a run, so a
 * source that re-lists its whole catalogue can't queue hundreds at once.
 */
export function followQueue(
	chapters: { id: number; url: string; fetchedAt: number; downloaded: boolean }[],
	followedAt: number,
	queued: Set<number>,
	readUrls: Set<string>,
	cap = 50
): number[] {
	return chapters
		.filter(
			(c) => c.fetchedAt > followedAt && !c.downloaded && !queued.has(c.id) && !readUrls.has(c.url)
		)
		.slice(0, cap)
		.map((c) => c.id);
}
