import { offline } from '$lib/offline.svelte';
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
	type EntryRef
} from './policy';
import { send } from '$lib/net/send';
import { mayLeave, type PrivacyFacts } from './privacy';
import {
	apiCopy,
	existingBucket,
	markerAnswer,
	openBucket,
	readMarker,
	readerCopy,
	revealed
} from './buckets/base';
import * as entryBucket from './buckets/entries';
import * as episodeBucket from './buckets/episodes';

/**
 * The device cache (doc/OFFLINE.md): an entry is cached as its manifest,
 * every page image, the reader's page and its data, and a marker saying what
 * it belongs to. The service worker (src/service-worker.ts) serves them when
 * the workstation can't be reached; this module fills and empties the bucket.
 *
 * The two buckets are their own modules (`./buckets/`): each owns its name and
 * its "already kept" test, and `./buckets/base` the checks an answer passes
 * before it is put (`readerCopy`, `apiCopy`).
 *
 * Nothing is kept for a hidden series, while reveal is on, or while
 * incognito: the cache is something left on the tablet, and those leave
 * nothing. The keep functions (`keepAhead`, `cacheBook`, `cacheMany`,
 * `keepEpisodesAhead`) take those facts from their caller and refuse
 * themselves (`mayLeave`, ./privacy.ts), asking nothing and putting nothing.
 */

type Marker = entryBucket.EntryMarker;

/** A cached URL as its path and query: how a book is named on its markers. */
const pathAndQuery = (url: string) => {
	const u = new URL(url, 'http://device');
	return u.pathname + u.search;
};

/**
 * The book an entry's marker belongs to, or null for a chapter's: decided here
 * for every reader of a marker (`listCached`, `dropEntry`, `cacheBook`), from
 * the marker and the paths its caller read off the bucket.
 * - A marker naming its book (`book`) is that book's.
 * - One `cacheEntry` wrote says it is a chapter's (`chapter`), even when its
 *   manifest has gone since (a drop landing between the manifest put and the
 *   marker put leaves exactly that).
 * - One that says neither was written before markers did. With `pages: 0` it
 *   is either an old book's, which can't tell which of its series' EPUBs it
 *   was, so it stands for all of them (`legacyBook`) and is let go with every
 *   EPUB of its series; or a chapter whose manifest listed no page (a folder
 *   with no picture, a source listing none). Only `cacheEntry` ever puts a
 *   manifest, before its marker, and a book never had one: so its entry's
 *   manifest kept beside it makes it a chapter's, with no request and no
 *   rewrite.
 * A body that is not an object (nothing writes one) is a chapter's.
 */
function bookOf(m: Marker, manifests: ReadonlySet<number>): string | null {
	if (typeof m !== 'object' || m === null) return null;
	if (m.book !== undefined) return m.book;
	if (m.chapter) return null;
	return m.pages === 0 && !manifests.has(m.entryId) ? legacyBook(m.seriesId) : null;
}
const legacyBook = (seriesId: number) => `series ${seriesId}`;

/** A chapter's manifest, as `cacheEntry` keeps it. */
const manifestPath = (entryId: number) => `/api/entries/${entryId}/pages`;

/** A marker as the bucket holds it, and the book it was decided to be part of (`bookOf`). */
type Kept = { marker: Marker; book: string | null };

/** Every marker among [keys], each read once, its book decided against those same keys. */
async function markersIn(cache: Cache, keys: readonly Request[]): Promise<Kept[]> {
	const manifests = new Set<number>();
	for (const req of keys) {
		const path = new URL(req.url).pathname;
		const id = idsInPath(path).entry;
		if (id !== undefined && path === manifestPath(id)) manifests.add(id);
	}
	const out: Kept[] = [];
	for (const req of keys) {
		if (!parseMarker(new URL(req.url).pathname)) continue;
		const res = await cache.match(req);
		if (!res) continue;
		const marker = (await res.json()) as Marker;
		out.push({ marker, book: bookOf(marker, manifests) });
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

const open = () => openBucket(entryBucket.ENTRIES);

/**
 * The entries bucket as one read: its keys, and every marker among them with
 * its book. A drop of many entries works from one (`dropAll`), so it reads
 * the bucket once, not once per entry. [keys]: the keys its caller read
 * already.
 */
type Snapshot = { keys: readonly Request[]; markers: Kept[] };

async function snapshot(cache: Cache, keys?: readonly Request[]): Promise<Snapshot> {
	const read = keys ?? (await cache.keys());
	return { keys: read, markers: await markersIn(cache, read) };
}

/** A snapshot's markers as the budget reads them: each with the book it is part of. */
const listed = (s: Snapshot): Marker[] =>
	s.markers.map(({ marker, book }) => (book === null ? marker : { ...marker, book }));

/** Every kept entry, each with the book it is part of, so the budget weighs a book as one. */
export async function listCached(): Promise<Marker[]> {
	const cache = await open();
	if (!cache) return [];
	return listed(await snapshot(cache));
}

/**
 * The chapters and episodes this tab is keeping right now: a second keep of
 * one while its pass is out answers false and asks nothing (`cacheEntry`,
 * `cacheEpisode`). Per module, so per tab: across tabs a chapter's pass is
 * held by `cacheEntry`'s lock, and an episode's by nothing.
 */
const inFlight = new Set<number>();

/** Web Locks as a keep pass asks them. lib.dom types `navigator.locks` as always there. */
type Locks = {
	request<T>(
		name: string,
		o: { ifAvailable: boolean },
		f: (lock: unknown) => Promise<T>
	): Promise<T>;
};

/**
 * Cache one entry, whole. Already cached at this version: nothing to do.
 *
 * One pass of a chapter at a time: in this tab by `inFlight`, and across the
 * app's tabs by a Web Lock named for the entry (`tsundoku-keep-<id>`), as the
 * outbox serialises its sends. The lock is held for the whole pass, its catch
 * included, which can be minutes on a slow link: meanwhile another tab's pass
 * of the chapter answers false at once, as a second one in this tab does, and
 * that tab's `keepAhead` goes on to its next chapter. Nothing waits for it,
 * and a closed tab lets it go.
 *
 * Every browser with Cache Storage has Web Locks but one older than them: both
 * need a secure context. Without the lock, `inFlight` and the marker read again
 * before each drop (`keep`) are all that stand between two tabs' passes, and a
 * re-read narrows the window to one read without closing it: a drop that reads
 * no marker just as the other tab has put its copies and not yet its marker
 * takes those copies, and that tab then marks a chapter that opens the
 * fallback offline.
 *
 * Nothing that lets a chapter go takes the lock (a keep pass's drops, REMOVE
 * CACHE, `dropEntry`, the hide sweep), so on either road a drop can land in
 * the middle of a pass: that is what the re-reads meet.
 */
export async function cacheEntry(seriesId: number, entryId: number): Promise<boolean> {
	const cache = await open();
	if (!cache || inFlight.has(entryId)) return false;
	inFlight.add(entryId);
	try {
		// Read on every call, as the outbox reads it, never once at load.
		const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
		if (!locks) return await keep(cache, seriesId, entryId);
		return await locks.request(`tsundoku-keep-${entryId}`, { ifAvailable: true }, async (lock) =>
			lock ? keep(cache, seriesId, entryId) : false
		);
	} catch {
		// The lock itself refused (a document no longer active, an abort), and
		// `keepAhead` does not catch: the pass never began, so nothing was asked.
		return false;
	} finally {
		inFlight.delete(entryId);
	}
}

/** One chapter's keep pass, under `cacheEntry`'s guards. Never throws. */
async function keep(cache: Cache, seriesId: number, entryId: number): Promise<boolean> {
	const marker = markerPath(seriesId, entryId);
	// Set just before each ask for the reader copies: from then on a copy in the
	// bucket may be one this pass put, and the catch takes them off unless a
	// marker stands. Until then any copy held is a kept chapter's, or, with no
	// lock, another tab's put just before its marker, and the catch leaves it.
	let copiesAsked = false;
	const dropCopies = async () => {
		await cache.delete(`/read/${entryId}`);
		await cache.delete(`/read/${entryId}/__data.json`);
	};
	try {
		const manifestRes = await ask(manifestPath(entryId));
		if (!apiCopy(manifestRes)) return false;
		const manifest = (await manifestRes.clone().json()) as { version: string; pages: unknown[] };
		// Its OCR'd text, for lookups offline (doc/JAPANESE.md): refreshed every
		// time, since OCR reads a chapter after it's kept.
		const text = await ask(`/api/entries/${entryId}/text`, { credentials: 'same-origin' });
		if (apiCopy(text)) await cache.put(`/api/entries/${entryId}/text`, text);
		// The reader's own page and data, so it opens without the workstation.
		// A chapter already kept has them refreshed on every pass, before the
		// version check: the pages keep their version, but what the reader is
		// given changes with releases (migration 83 made `ocr.japanese`
		// `ocr.pack`), and a copy kept before one would outlive it. A chapter
		// kept for the first time gets them only after its pages, just before
		// the marker: the service worker serves a kept reader page whenever the
		// workstation can't be reached, so a copy left by a pass cut off
		// mid-way would open a reader whose pages fail, and with no marker no
		// drop names it and the budget never counts it. Only this chapter's
		// reader replaces a kept copy (`readerCopy`).
		let had = await readMarker<Marker>(cache, marker);
		const keptBefore = had !== null;
		if (keptBefore) {
			// Whatever it answers, a kept chapter keeps what the device had: a
			// copy is only replaced by one `readerCopy` passes, and a refresh cut
			// short, refused or met by reveal leaves the old copy, which opens.
			copiesAsked = true;
			await readerPages(cache, entryId);
			// Read again, since another keep pass may have let this chapter go
			// while its copies were asked for, and what the refresh put after
			// that drop would be copies with no marker: then it is a first keep.
			had = await readMarker<Marker>(cache, marker);
		}
		if (keptBefore && !had) await dropCopies();
		if (entryBucket.kept(had, { version: manifest.version })) return true;

		let bytes = 0;
		for (let n = 0; n < manifest.pages.length; n++) {
			const url = pageUrl(entryId, n, manifest.version);
			const res = await ask(url);
			if (!apiCopy(res)) return false;
			const body = await res.blob();
			bytes += body.size;
			await cache.put(url, new Response(body, { headers: res.headers }));
		}
		await cache.put(manifestPath(entryId), manifestRes);
		// A first keep is marked only with both reader copies kept: a marker
		// without them lists and counts a chapter that does not open offline.
		// Its copies are its last asks, so a cut there (`unanswered`), reveal
		// turned on since the pass began (`revealed`) or a copy `readerCopy`
		// refused (`refused`) ends here, and what it put of the copies goes.
		// A cut or reveal leaves the pages, manifest and OCR text for a later
		// pass, which finishes them and marks them. A refusal may never change
		// (a folded book's own entry redirects to its opening edition on every
		// pass), and nothing unmarked is counted, listed, dropped by the budget
		// or by REMOVE CACHE: they go too, by the names this pass put them
		// under. Unless another tab's pass kept the chapter whole meanwhile,
		// which only a browser with no Web Locks lets run beside this one: the
		// marker is read again, and a chapter marked since keeps what its
		// marker stands for.
		if (!had) {
			copiesAsked = true;
			const how = await readerPages(cache, entryId);
			if (how !== 'kept') {
				if (!(await readMarker<Marker>(cache, marker))) {
					await dropCopies();
					if (how === 'refused') {
						await cache.delete(manifestPath(entryId));
						for (let n = 0; n < manifest.pages.length; n++)
							await cache.delete(pageUrl(entryId, n, manifest.version));
						await cache.delete(`/api/entries/${entryId}/text`);
						// Marked by another tab with no lock while these went: its marker
						// now names pages that are gone, and a kept chapter's pages are
						// never asked again, so it would never open. It goes, with its
						// copies, and the next pass keeps the chapter whole.
						if (await readMarker<Marker>(cache, marker)) {
							await cache.delete(marker);
							await dropCopies();
						}
					}
				}
				return false;
			}
		}
		// Kept before, and still marked after its refresh: a drop landing since
		// (during the pages) took the marker and the reader copies, and a marker put
		// now would list and count a chapter with no copy, which opens the
		// fallback offline. So the marker is read once more: gone, the chapter
		// is not marked, and its new pages stay unmarked for the next pass, as
		// a cut's do.
		if (had && !(await readMarker<Marker>(cache, marker))) {
			await dropCopies();
			return false;
		}
		const m: Marker = {
			seriesId,
			entryId,
			at: Date.now(),
			bytes,
			version: manifest.version,
			pages: manifest.pages.length,
			chapter: true
		};
		await cache.put(marker, markerAnswer(m));
		return true;
	} catch {
		// Offline, or the workstation went away mid-way: the marker is written
		// last, so a half-cached entry is never counted as cached. And no reader
		// copy without a marker: the worker serves a kept copy offline, and with
		// no marker no drop names it and the budget never counts it. So once
		// the pass has asked for its copies, the marker is read again, and with
		// none standing (a first keep whose data or marker could not be put, or
		// a kept chapter let go during its refresh, whose refresh then threw)
		// the copies go. A marker standing keeps them: a kept chapter's,
		// refreshed or not, or, with no lock, another tab's that finished
		// meanwhile. A throw before the copies were asked for leaves any copy
		// held, which is a kept chapter's or another tab's.
		if (copiesAsked && !(await readMarker<Marker>(cache, marker).catch(() => null)))
			await dropCopies().catch(() => {});
		return false;
	}
}

/**
 * How a reader copy's asks went, each state its own value:
 * - `kept`: both answered, and both copies put;
 * - `refused`: both answered, and `readerCopy` refused one or both (a
 *   redirect, the load's own 404 or error), so that one was not put and what
 *   the device held under its name stays;
 * - `revealed`: the page rendered while reveal is on, so neither is kept (and
 *   the data is not asked);
 * - `unanswered`: one not answered, or answered with the workstation's own
 *   failure (a 5xx), which may answer later.
 */
type ReaderAsk = 'kept' | 'refused' | 'revealed' | 'unanswered';

/** The reader's page and its data for one entry, each kept only if `readerCopy` says so. */
async function readerPages(cache: Cache, entryId: number): Promise<ReaderAsk> {
	const page = await ask(`/read/${entryId}`, { credentials: 'same-origin' });
	// The page rendered while reveal is on: its data was too, and neither is kept.
	if (page?.ok && revealed(page)) return 'revealed';
	const pagePut = !!page && (await readerCopy(page, false));
	if (pagePut) await cache.put(`/read/${entryId}`, page);
	const data = await ask(`/read/${entryId}/__data.json`, { credentials: 'same-origin' });
	const dataPut = !!data && (await readerCopy(data, true));
	if (dataPut) await cache.put(`/read/${entryId}/__data.json`, data);
	const failed = (r: Response | null) => !r || r.status >= 500;
	if (failed(page) || failed(data)) return 'unanswered';
	// Told by the asks' own answers, not by reading the bucket back: a copy
	// an earlier pass left there would pass for one this pass kept.
	return pagePut && dataPut ? 'kept' : 'refused';
}

/** A kept chapter's reader page and data, as text (null: not kept). */
async function readerKept(cache: Cache, entryId: number) {
	const text = async (url: string) => (await (await cache.match(url))?.text()) ?? null;
	return {
		data: await text(`/read/${entryId}/__data.json`),
		page: await text(`/read/${entryId}`)
	};
}

/** How many old copies are asked for at once: a few, not a phone's few hundred in one burst. */
const OLD_AT_ONCE = 3;

/** A reader copy's path, and the entry it is of. */
const READER_PATH = /^\/read\/(\d+)(?:\/__data\.json)?$/;

/**
 * Bring every kept chapter's reader copy to today's shape (`oldReader`,
 * ./buckets/entries.ts). A keep pass refreshes only the series being read or
 * chosen, so a chapter kept from another series would keep a copy from before
 * a release for as long as it is not read online.
 *
 * Only the copies that are old are asked for, read off the bucket first, a
 * few at a time. One the workstation answers but will not give again (the
 * chapter deleted, or its load now redirecting) is let go: its reader page and
 * data only, never its pages or marker, so it opens online and the next keep
 * pass writes both again. A kept chapter that does not open offline is honest;
 * one that opens with no blocks and no LOOK UP is the bug.
 *
 * Answers whether nothing old is left. False when the pass was cut short: the
 * device offline, the workstation not answering (or answering a 5xx), or
 * reveal on (nothing rendered then is kept). The caller asks again later.
 */
export async function refreshOldReaders(): Promise<boolean> {
	if (!offline.online) return false;
	const cache = await existingBucket(entryBucket.ENTRIES);
	if (!cache) return true;
	const ids = new Set<number>();
	for (const req of await cache.keys()) {
		const m = READER_PATH.exec(new URL(req.url).pathname);
		if (m) ids.add(Number(m[1]));
	}
	const old: number[] = [];
	for (const id of ids) if (entryBucket.oldReader(await readerKept(cache, id))) old.push(id);
	for (let i = 0; i < old.length; i += OLD_AT_ONCE) {
		const asks = await Promise.all(
			old.slice(i, i + OLD_AT_ONCE).map(async (id) => ({ id, how: await readerPages(cache, id) }))
		);
		// Cut short or met by reveal: stop, and ask again later. Answered, kept
		// or refused alike, goes on: a copy the workstation refused is still old,
		// and that is the one let go below.
		if (asks.some((a) => a.how === 'unanswered' || a.how === 'revealed')) return false;
		for (const { id } of asks)
			if (entryBucket.oldReader(await readerKept(cache, id))) {
				await cache.delete(`/read/${id}`);
				await cache.delete(`/read/${id}/__data.json`);
			}
	}
	return true;
}

/**
 * Let one entry go: everything kept under its id (policy.ts' one list). An
 * entry of a novel takes its whole book with it, the EPUB and every entry's
 * marker: a marker left behind would say a book reads offline with no EPUB
 * to read, and an EPUB left behind would be bytes nothing counts. The batch
 * of one (`dropAll`).
 */
export async function dropEntry(entryId: number): Promise<void> {
	const cache = await open();
	if (!cache) return;
	await dropAll(cache, await snapshot(cache), [entryId]);
}

/**
 * Let a batch of entries go (`dropEntry`'s, each), over one read of the
 * bucket [s] and in one pass over its keys: a keep pass's drops, a book's
 * older version, REMOVE CACHE. It leaves what letting each go in turn leaves:
 * an entry already taken by an earlier one's book costs nothing more.
 *
 * The read is older, by the batch's last delete, than a read per entry was: a
 * key another pass puts after it is left, and one another pass puts again
 * under a URL it holds is deleted. That is the race of any drop landing in the
 * middle of a chapter's keep (doc/OFFLINE.md, "How an entry is cached"), which
 * no lock stops: `cacheEntry` meets it by reading its marker again after its
 * refresh, before a kept chapter's new marker and in its catch; a batch only
 * widens its window by one loop.
 */
async function dropAll(cache: Cache, s: Snapshot, ids: Iterable<number>): Promise<void> {
	const entries = new Set<number>();
	// The EPUBs that go with them: a book's own URL, or, for a marker that
	// names none, every EPUB of its series.
	const books = new Set<string>();
	const series = new Set<string>();
	for (const entryId of ids) {
		if (entries.has(entryId)) continue;
		entries.add(entryId);
		const own = s.markers.find((k) => k.marker?.entryId === entryId);
		if (!own || own.book === null) continue;
		const of = own.marker.seriesId;
		const legacy = own.book === legacyBook(of);
		for (const k of s.markers)
			if (k.marker?.seriesId === of && (legacy ? k.book !== null : k.book === own.book))
				entries.add(k.marker.entryId);
		if (legacy) series.add(`/api/series/${of}/epub`);
		else books.add(own.book);
	}
	for (const req of s.keys) {
		const path = new URL(req.url).pathname;
		const id = idsInPath(path).entry;
		const epub = isBookPath(path) && (series.has(path) || books.has(pathAndQuery(req.url)));
		if ((id !== undefined && entries.has(id)) || epub) await cache.delete(req);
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
	currentId: number,
	facts: PrivacyFacts
): Promise<void> {
	if (!mayLeave(facts) || !offline.online) return;
	const keep = keepFor(entries, currentId);
	const cache = await open();
	// Read before the keeps and again after them: the budget must weigh what
	// this pass just kept, and each read serves every drop that follows it.
	if (cache) {
		const before = await snapshot(cache);
		const behind = listed(before)
			.filter((c) => c.seriesId === seriesId && !keep.includes(c.entryId))
			.map((c) => c.entryId);
		await dropAll(cache, before, behind);
	}
	for (const id of keep) await cacheEntry(seriesId, id);
	if (cache) {
		const after = await snapshot(cache);
		await dropAll(cache, after, evict(listed(after), keep));
	}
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
export async function cacheBook(
	o: {
		seriesId: number;
		entryIds: number[];
		openEntryId: number;
		url: string;
		bytes: Uint8Array;
		version: string;
	},
	facts: PrivacyFacts
): Promise<void> {
	if (!mayLeave(facts) || !offline.online) return;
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
		const held = await snapshot(cache, keys);
		await dropAll(
			cache,
			held,
			held.markers
				.filter(
					({ marker, book: of }) =>
						of !== null && older.has(of) && !o.entryIds.includes(marker.entryId)
				)
				.map(({ marker }) => marker.entryId)
		);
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
			// Kept already, as part of this book: nothing to write. One from
			// before markers named their book, or of an older version, is
			// written again.
			if (entryBucket.kept(await readMarker<Marker>(cache, marker), { book })) continue;
			const m: Marker = {
				seriesId: o.seriesId,
				entryId,
				at: now,
				bytes: i === 0 ? o.bytes.length : 0,
				version: o.version,
				pages: 0,
				book
			};
			await cache.put(marker, markerAnswer(m));
		}
		await offline.refresh();
	} catch {
		// Storage full or refused: the book still reads this session.
	}
}

/** ↓ CACHE in SELECT: chapters, or an anime's downloaded episodes into their own bucket. */
export async function cacheMany(
	seriesId: number,
	ids: number[],
	episodes: boolean,
	facts: PrivacyFacts
): Promise<void> {
	if (!mayLeave(facts)) return;
	for (const id of ids) await (episodes ? cacheEpisode(seriesId, id) : cacheEntry(seriesId, id));
	await offline.refresh();
}

/**
 * REMOVE CACHE in SELECT: the entries and episodes, whichever bucket holds
 * them. The entries go as one batch, over one read of their bucket.
 */
export async function dropMany(ids: number[]): Promise<void> {
	const cache = await open();
	if (cache) await dropAll(cache, await snapshot(cache), ids);
	for (const id of ids) await dropEpisode(id);
	await offline.refresh();
}

// ---- episodes (doc/ANIME.md, "Offline") ------------------------------------------------------------

/** Episodes are a bucket of their own, with their own budget (policy.ts, ./buckets/episodes.ts). */
export const EPISODE_CACHE = episodeBucket.EPISODES;

type EpisodeMarker = episodeBucket.EpisodeMarker;

const openEpisodes = () => openBucket(EPISODE_CACHE);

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
 * The file's own version, from its answer: its `etag` (the file route's size
 * and time, doc/ANIME.md, "Offline"), else its size, whole or from a range's
 * `content-range`. Null when the answer says neither.
 */
function fileVersion(res: Response, size?: number): string | null {
	const etag = res.headers.get('etag');
	if (etag) return etag;
	const n = rangeTotal(res) ?? res.headers.get('content-length') ?? size;
	return n === undefined || n === null ? null : `size ${n}`;
}

/** The whole file's size, from a range answer's `content-range` (`bytes 0-0/<size>`). */
const rangeTotal = (res: Response) => /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1];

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
		const kept = await readMarker<EpisodeMarker>(cache, episodeMarkerPath(seriesId, entryId));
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
			const total = apiCopy(probe) ? rangeTotal(probe) : undefined;
			await probe?.body?.cancel().catch(() => undefined);
			// Kept before episodes had a version, and the file still its size:
			// the probe's version is written on its marker, and nothing else
			// changes (nothing was fetched, so it keeps its place in the
			// budget's queue). Every later pass then compares versions.
			const version = episodeBucket.adoptable(kept, {
				version: now,
				size: total === undefined ? null : Number(total)
			});
			// Only on the episode as it is now: the videos ask and the probe gave
			// another pass time to let it go (REMOVE CACHE, a keep pass's drop,
			// the hide sweep), and a marker put back alone would count an
			// episode with nothing to play. Its marker is read again last, right
			// before the put: let go meanwhile, the drop stands; kept again by
			// another pass, that pass's marker does. And its file must be kept:
			// a marker with none is fetched again whole, below.
			if (version !== null) {
				const fileKept = (await cache.match(local.src)) !== undefined;
				const path = episodeMarkerPath(seriesId, entryId);
				const still = await readMarker<EpisodeMarker>(cache, path);
				if (!still || still.version !== undefined) return still !== null;
				if (fileKept) {
					await cache.put(path, markerAnswer({ ...still, version }));
					return true;
				}
			}
			// No answer, or none that says: the kept copy stays as it is.
			if (episodeBucket.kept(kept, now)) return true;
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
		await cache.put(episodeMarkerPath(seriesId, entryId), markerAnswer(m));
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
 * on, or incognito (`facts`): those leave nothing.
 */
export async function keepEpisodesAhead(
	seriesId: number,
	entries: EntryRef[],
	currentId: number,
	facts: PrivacyFacts
): Promise<void> {
	if (!mayLeave(facts) || !offline.online) return;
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
