import { CACHE_NAME, offline } from '$lib/offline.svelte';
import {
	EPISODE_BUDGET_BYTES,
	episodeMarkerPath,
	evict,
	idsInPath,
	isBookPath,
	keepEpisodes,
	keepFor,
	markerPath,
	parseEpisodeMarker,
	parseMarker,
	type Cached,
	type EntryRef
} from './policy';
import { send } from '$lib/net/send';

/**
 * The device cache (doc/OFFLINE.md): an entry is cached as its manifest,
 * every page image, the reader's page and its data, and a marker saying what
 * it belongs to. The service worker (src/service-worker.ts) serves them when
 * the workstation can't be reached; this module fills and empties the bucket.
 *
 * Never called for a hidden series, while reveal is on, or while incognito:
 * the cache is something left on the tablet, and those leave nothing.
 */

type Marker = Cached & { version: string; pages: number };

/** A cached URL as its path and query: how a book is named on its markers. */
const pathAndQuery = (url: string) => {
	const u = new URL(url, 'http://device');
	return u.pathname + u.search;
};

/**
 * The book an entry's marker belongs to, or null for a chapter's. A marker
 * written before markers named their book (`pages: 0`, no `book`) can't tell
 * which of its series' EPUBs it is: it stands for all of them (`legacyBook`),
 * so it is let go with every EPUB of its series.
 */
function bookOf(m: Marker): string | null {
	if (m.book !== undefined) return m.book;
	return m.pages === 0 ? legacyBook(m.seriesId) : null;
}
const legacyBook = (seriesId: number) => `series ${seriesId}`;

async function markersIn(cache: Cache, keys: readonly Request[]): Promise<Marker[]> {
	const out: Marker[] = [];
	for (const req of keys) {
		if (!parseMarker(new URL(req.url).pathname)) continue;
		const res = await cache.match(req);
		if (res) out.push((await res.json()) as Marker);
	}
	return out;
}

/**
 * One ask of a keep pass, through `send` (`$lib/net/send`) with its limit on
 * the headers only (`until: 'headers'`): what follows is put into the cache as
 * it streams, and a page image, an EPUB or an episode's file can rightly take
 * minutes on a slow link, where a limit on the whole would cut a healthy
 * download. A workstation that never answers still ends the ask. Null: nobody
 * answered in time.
 */
async function ask(url: string, init: RequestInit = {}): Promise<Response | null> {
	return (await send(url, { ...init, until: 'headers' })).res;
}

const pageUrl = (entryId: number, n: number, version: string) =>
	`/api/entries/${entryId}/pages/${n}?v=${encodeURIComponent(version)}`;

async function open(): Promise<Cache | null> {
	if (!('caches' in globalThis)) return null;
	try {
		return await caches.open(CACHE_NAME);
	} catch {
		return null;
	}
}

/** Every kept entry, each with the book it is part of, so the budget weighs a book as one. */
export async function listCached(): Promise<Marker[]> {
	const cache = await open();
	if (!cache) return [];
	return (await markersIn(cache, await cache.keys())).map((m) => {
		const book = bookOf(m);
		return book === null ? m : { ...m, book };
	});
}

const inFlight = new Set<number>();

/**
 * Whether a fetched copy of the reader may replace the kept one: only this
 * chapter's reader does, and anything else leaves the old copy, which still
 * opens offline. Signed out, the manifest asked before this answers 401 (the
 * hook's rule for `/api/`) and the pass ends first; what these checks hold is
 * what a signed-in pass can still meet.
 *
 * - Not `ok`: a failure, or the load's own 404 for the page.
 * - `redirected`: the page asked as a page is redirected (the hook's sign-in,
 *   or the load sending a folded book or a shadowed chapter to the entry that
 *   stands for it), and `fetch` follows it to another page's 200.
 * - For `__data.json`, SvelteKit answers neither as a page: a redirect is a
 *   200 JSON `{ type: 'redirect' }` that `fetch` does not follow
 *   (`redirect_json_response` in the kit's `runtime/server/data/index.js` and
 *   `respond.js`), and a load's error is a 200 whose node says
 *   `{ type: 'error' }`. So its first line is read, from a clone, and only
 *   `{ type: 'data' }` with no error node is kept. A redirect is not followed
 *   into the cache either: what it points to is another entry, kept (or not)
 *   under its own name.
 * - A page marked `no-store` was rendered while reveal is on (`revealed`).
 *
 * The one check before any reader page or its data is put, by a chapter, a
 * book and an episode alike (`readerPages`).
 */
/**
 * Rendered while reveal is on: the hook marks every answer `no-store` then
 * (src/hooks.server.ts), and it may show hidden titles, so nothing of it is
 * kept (doc/OFFLINE.md). Only a page tells: SvelteKit marks every
 * `__data.json` `private, no-store` itself (`data/index.js` in the kit's
 * runtime), reveal or not.
 */
const revealed = (res: Response) => /no-store/.test(res.headers.get('cache-control') ?? '');

async function readerCopy(res: Response | null, data: boolean): Promise<boolean> {
	if (!res?.ok || res.redirected) return false;
	if (!data) return !revealed(res);
	try {
		// The first line is the whole answer, or its head when promises stream after it.
		const [head] = (await res.clone().text()).split('\n', 1);
		const body = JSON.parse(head) as { type?: unknown; nodes?: unknown };
		return (
			body.type === 'data' &&
			Array.isArray(body.nodes) &&
			!body.nodes.some((n) => (n as { type?: unknown } | null)?.type === 'error')
		);
	} catch {
		return false;
	}
}

/** Cache one entry, whole. Already cached at this version: nothing to do. */
export async function cacheEntry(seriesId: number, entryId: number): Promise<boolean> {
	const cache = await open();
	if (!cache || inFlight.has(entryId)) return false;
	inFlight.add(entryId);
	try {
		const manifestRes = await ask(`/api/entries/${entryId}/pages`);
		if (!manifestRes?.ok) return false;
		const manifest = (await manifestRes.clone().json()) as { version: string; pages: unknown[] };
		// Its OCR'd text, for lookups offline (doc/JAPANESE.md): refreshed every
		// time, since OCR reads a chapter after it's kept.
		const text = await ask(`/api/entries/${entryId}/text`, { credentials: 'same-origin' });
		if (text?.ok) await cache.put(`/api/entries/${entryId}/text`, text);
		// The reader's own page and data, so it opens without the workstation.
		// Refreshed every pass too, before the version check: the pages keep
		// their version, but what the reader is given changes with releases
		// (migration 83 made `ocr.japanese` `ocr.pack`), and a copy kept before
		// one would outlive it. Only this chapter's reader replaces a kept copy
		// (`readerCopy`).
		await readerPages(cache, entryId);
		const marker = markerPath(seriesId, entryId);
		const had = await cache.match(marker);
		if (had && ((await had.json()) as Marker).version === manifest.version) return true;

		let bytes = 0;
		for (let n = 0; n < manifest.pages.length; n++) {
			const url = pageUrl(entryId, n, manifest.version);
			const res = await ask(url);
			if (!res?.ok) return false;
			const body = await res.blob();
			bytes += body.size;
			await cache.put(url, new Response(body, { headers: res.headers }));
		}
		await cache.put(`/api/entries/${entryId}/pages`, manifestRes);
		const m: Marker = {
			seriesId,
			entryId,
			at: Date.now(),
			bytes,
			version: manifest.version,
			pages: manifest.pages.length
		};
		await cache.put(
			marker,
			new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } })
		);
		return true;
	} catch {
		// Offline, or the workstation went away mid-way: the marker is written
		// last, so a half-cached entry is never counted as cached.
		return false;
	} finally {
		inFlight.delete(entryId);
	}
}

/** The reader's page and its data for one entry, each kept only if `readerCopy` says so. */
async function readerPages(cache: Cache, entryId: number): Promise<void> {
	const page = await ask(`/read/${entryId}`, { credentials: 'same-origin' });
	// The page rendered while reveal is on: its data was too, and neither is kept.
	if (page?.ok && revealed(page)) return;
	if (page && (await readerCopy(page, false))) await cache.put(`/read/${entryId}`, page);
	const data = await ask(`/read/${entryId}/__data.json`, { credentials: 'same-origin' });
	if (data && (await readerCopy(data, true))) await cache.put(`/read/${entryId}/__data.json`, data);
}

/**
 * Let one entry go: everything kept under its id (policy.ts' one list). An
 * entry of a novel takes its whole book with it, the EPUB and every entry's
 * marker: a marker left behind would say a book reads offline with no EPUB
 * to read, and an EPUB left behind would be bytes nothing counts.
 */
export async function dropEntry(entryId: number): Promise<void> {
	const cache = await open();
	if (!cache) return;
	const keys = await cache.keys();
	const markers = await markersIn(cache, keys);
	const own = markers.find((m) => m.entryId === entryId);
	const book = own ? bookOf(own) : null;
	const entries = new Set([entryId]);
	// The EPUBs that go with it: this book's own URL, or, for a marker that
	// names none, every EPUB of its series.
	let epub: { url: string } | { series: string } | null = null;
	if (own && book !== null) {
		const legacy = book === legacyBook(own.seriesId);
		for (const m of markers)
			if (m.seriesId === own.seriesId && (legacy ? bookOf(m) !== null : bookOf(m) === book))
				entries.add(m.entryId);
		epub = legacy ? { series: `/api/series/${own.seriesId}/epub` } : { url: book };
	}
	const isEpub = (req: Request, path: string) =>
		epub !== null &&
		isBookPath(path) &&
		('url' in epub ? pathAndQuery(req.url) === epub.url : path === epub.series);
	for (const req of keys) {
		const path = new URL(req.url).pathname;
		const id = idsInPath(path).entry;
		if ((id !== undefined && entries.has(id)) || isEpub(req, path)) await cache.delete(req);
	}
}

/**
 * The policy for one series while an entry of it is open: cache what should
 * be ahead, drop this series' entries that shouldn't be, then keep the whole
 * cache under budget. Runs in the background; a failure only means less is
 * cached.
 */
export async function keepAhead(
	seriesId: number,
	entries: EntryRef[],
	currentId: number
): Promise<void> {
	if (!offline.online) return;
	const keep = keepFor(entries, currentId);
	const cached = await listCached();
	for (const c of cached)
		if (c.seriesId === seriesId && !keep.includes(c.entryId)) await dropEntry(c.entryId);
	for (const id of keep) await cacheEntry(seriesId, id);
	for (const id of evict(await listCached(), keep)) await dropEntry(id);
	await offline.refresh();
}

/**
 * A novel is kept whole (doc/TEXT-READER.md): the EPUB the reader already
 * downloaded, the open entry's reader page and data, and a marker for every
 * entry, so the offline screens count the book as read-offline-able. Each
 * marker names the book (its URL), and the book's size goes on the first, so
 * the budget weighs it once and lets it go whole (`evict`, `dropEntry`). A
 * new version of the book replaces the older one: its EPUB and the markers
 * that named it.
 */
export async function cacheBook(o: {
	seriesId: number;
	entryIds: number[];
	openEntryId: number;
	url: string;
	bytes: Uint8Array;
	version: string;
}): Promise<void> {
	if (!offline.online) return;
	const cache = await open();
	if (!cache) return;
	try {
		const book = pathAndQuery(o.url);
		const file = new URL(o.url, 'http://device');
		const keys = await cache.keys();
		// Another version of this very book (its path, and its file in a
		// series of several), and the markers that named it.
		const older = new Set(
			keys
				.map((req) => new URL(req.url))
				.filter(
					(u) =>
						u.pathname === file.pathname &&
						u.searchParams.get('f') === file.searchParams.get('f') &&
						u.pathname + u.search !== book
				)
				.map((u) => u.pathname + u.search)
		);
		for (const req of keys) if (older.has(pathAndQuery(req.url))) await cache.delete(req);
		for (const m of await markersIn(cache, keys))
			if (m.book !== undefined && older.has(m.book) && !o.entryIds.includes(m.entryId))
				await dropEntry(m.entryId);
		if (!(await cache.match(o.url)))
			await cache.put(
				o.url,
				new Response(o.bytes as BodyInit, {
					headers: {
						'content-type': 'application/epub+zip',
						'content-length': String(o.bytes.length)
					}
				})
			);
		await readerPages(cache, o.openEntryId);
		const now = Date.now();
		for (const [i, entryId] of o.entryIds.entries()) {
			const marker = markerPath(o.seriesId, entryId);
			const had = await cache.match(marker);
			// Kept already, as part of this book: nothing to write. One from
			// before markers named their book, or of an older version, is
			// written again.
			if (had && ((await had.json()) as Marker).book === book) continue;
			const m: Marker = {
				seriesId: o.seriesId,
				entryId,
				at: now,
				bytes: i === 0 ? o.bytes.length : 0,
				version: o.version,
				pages: 0,
				book
			};
			await cache.put(
				marker,
				new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } })
			);
		}
		await offline.refresh();
	} catch {
		// Storage full or refused: the book still reads this session.
	}
}

/** ↓ CACHE and REMOVE CACHE from the series screen's selection. */
/** ↓ CACHE in SELECT: chapters, or an anime's downloaded episodes into their own bucket. */
export async function cacheMany(seriesId: number, ids: number[], episodes = false): Promise<void> {
	for (const id of ids) await (episodes ? cacheEpisode(seriesId, id) : cacheEntry(seriesId, id));
	await offline.refresh();
}

export async function dropMany(ids: number[]): Promise<void> {
	for (const id of ids) {
		await dropEntry(id);
		await dropEpisode(id);
	}
	await offline.refresh();
}

// ---- episodes (doc/ANIME.md, "Offline") ------------------------------------------------------------

/** Episodes are a bucket of their own, with their own budget (policy.ts). */
export const EPISODE_CACHE = 'tsundoku-episodes';

/**
 * `version`: the file's own (its `etag`, else its size), to tell a file
 * downloaded again on the workstation from the one kept. Absent on a marker
 * kept before this, which is then kept again once.
 */
type EpisodeMarker = Cached & { subtitles: number; version?: string };

async function openEpisodes(): Promise<Cache | null> {
	if (!('caches' in globalThis)) return null;
	try {
		return await caches.open(EPISODE_CACHE);
	} catch {
		return null;
	}
}

export async function listCachedEpisodes(): Promise<EpisodeMarker[]> {
	const cache = await openEpisodes();
	if (!cache) return [];
	const out: EpisodeMarker[] = [];
	for (const req of await cache.keys()) {
		if (!parseEpisodeMarker(new URL(req.url).pathname)) continue;
		const res = await cache.match(req);
		if (res) out.push((await res.json()) as EpisodeMarker);
	}
	return out;
}

/**
 * An API answer that may be kept: the hook answers `/api/` signed out with a
 * 401, never a redirect, so `ok` and not `redirected` is the whole check. A
 * reader page is `readerCopy`'s.
 */
const apiCopy = (res: Response | null): res is Response => !!res?.ok && !res.redirected;

/**
 * The file's own version, from its answer: its `etag` (the file route's size
 * and time, doc/ANIME.md, "Offline"), else its size, whole or from a range's
 * `content-range`. Null when the answer says neither.
 */
function fileVersion(res: Response, size?: number): string | null {
	const etag = res.headers.get('etag');
	if (etag) return etag;
	const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1];
	const n = total ?? res.headers.get('content-length') ?? size;
	return n === undefined || n === null ? null : `size ${n}`;
}

/**
 * The service worker answers the file's own address from the kept copy
 * first (`src/service-worker.ts`, `episodeFile`), by its exact URL. So the
 * workstation's copy is asked under a query that copy is never kept under,
 * and past the HTTP cache.
 */
const fromWorkstation = (src: string) => `${src}${src.includes('?') ? '&' : '?'}fresh=1`;

/**
 * Keep one downloaded episode on the device: its file (streamed into the
 * cache, never into memory), its subtitles, the answer the player asks for
 * (which names the file), and the player's page. The marker goes last, so a
 * half-kept episode is never counted.
 */
export async function cacheEpisode(seriesId: number, entryId: number): Promise<boolean> {
	const cache = await openEpisodes();
	if (!cache || inFlight.has(entryId)) return false;
	inFlight.add(entryId);
	try {
		const had = await cache.match(episodeMarkerPath(seriesId, entryId));
		const kept = had ? ((await had.json()) as EpisodeMarker) : null;
		const videos = await ask(`/api/anime/episode/${entryId}/videos`, {
			credentials: 'same-origin'
		});
		// Not answered now: what is kept still plays.
		if (!apiCopy(videos)) return kept !== null;
		const answer = (await videos.clone().json()) as {
			servers: { name: string; qualities: { src: string; subtitles: { src: string }[] }[] }[];
		};
		const local = answer.servers.find((s) => s.name === 'DOWNLOADED')?.qualities[0];
		// Only a downloaded episode is kept: a stream can't be.
		if (!local) return kept !== null;
		const asked = fromWorkstation(local.src);
		if (kept) {
			// Kept already: one byte of the workstation's file says whether it
			// is still that file, or one downloaded again since.
			const probe = await ask(asked, {
				credentials: 'same-origin',
				cache: 'no-store',
				headers: { range: 'bytes=0-0' }
			});
			const now = apiCopy(probe) ? fileVersion(probe) : null;
			await probe?.body?.cancel().catch(() => undefined);
			// No answer, or none that says: the kept copy stays as it is.
			if (now === null || now === kept.version) return true;
		}
		const file = await ask(asked, { credentials: 'same-origin', cache: 'no-store' });
		if (!apiCopy(file) || !file.body) return kept !== null;
		// Weighed by what is stored, as it streams in (never into memory): an
		// answer without `content-length` (a proxy that re-chunks it) still
		// counts against the budget.
		let bytes = 0;
		const counted = file.body.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, out) {
					bytes += chunk.byteLength;
					out.enqueue(chunk);
				}
			})
		);
		await cache.put(
			local.src,
			new Response(counted, { status: file.status, headers: file.headers })
		);
		for (const t of local.subtitles) {
			const r = await ask(t.src, { credentials: 'same-origin' });
			if (apiCopy(r)) await cache.put(t.src, r);
		}
		await cache.put(`/api/anime/episode/${entryId}/videos`, videos);
		await readerPages(cache, entryId);
		const m: EpisodeMarker = {
			seriesId,
			entryId,
			at: Date.now(),
			bytes,
			subtitles: local.subtitles.length,
			version: fileVersion(file, bytes) ?? undefined
		};
		await cache.put(
			episodeMarkerPath(seriesId, entryId),
			new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } })
		);
		return true;
	} catch {
		return false;
	} finally {
		inFlight.delete(entryId);
	}
}

/** Let one episode go: everything kept under its id (policy.ts' one list). */
export async function dropEpisode(entryId: number): Promise<void> {
	const cache = await openEpisodes();
	if (!cache) return;
	for (const req of await cache.keys())
		if (idsInPath(new URL(req.url).pathname).entry === entryId) await cache.delete(req);
}

/**
 * While an episode plays (Anime Calls 01, default 5): keep the next one if
 * it's downloaded, let this series' watched ones go, and keep the episodes'
 * bucket under its own budget. Never for a hidden series, while reveal is
 * on, or incognito: the caller doesn't ask then.
 */
export async function keepEpisodesAhead(
	seriesId: number,
	entries: EntryRef[],
	currentId: number
): Promise<void> {
	if (!offline.online) return;
	const keep = keepEpisodes(entries, currentId);
	const watched = new Set(entries.filter((e) => e.readAt !== null).map((e) => e.id));
	for (const c of await listCachedEpisodes())
		if (c.seriesId === seriesId && watched.has(c.entryId) && !keep.includes(c.entryId))
			await dropEpisode(c.entryId);
	for (const id of keep) await cacheEpisode(seriesId, id);
	for (const id of evict(await listCachedEpisodes(), keep, EPISODE_BUDGET_BYTES))
		await dropEpisode(id);
	await offline.refresh();
}
