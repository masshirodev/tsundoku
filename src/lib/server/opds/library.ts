import { createHash } from 'node:crypto';
import { join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { dataPaths } from '../data-dirs.ts';
import { ensureNamedRoot, writeSeries } from '../import/write.ts';
import { keepOrPromote } from '../browsing.ts';
import { seriesHolding } from '../season-facts.ts';
import { hideIfAddedHidden } from '../engine/source-flags.ts';
import { forgetSourceUse } from '../library-sources.ts';
import { namesOf } from '../engine/device.ts';
import { VISIBLE_SQL, IN_LIBRARY_SQL } from '../visibility.ts';
import { normTitle } from '../../library/downloads.ts';
import type { PlannedEntry, PlannedSeries } from '../../import/plan.ts';
import type { Book, Feed } from '../../opds/feed.ts';
import { howRead, type BookFile } from '../../opds/formats.ts';
import { keptAddress, serverFor, type Server } from './servers.ts';

/**
 * A server's series in the library (doc/OPDS.md, "ADD, and what is kept"; the
 * owner's answers 2 and 3).
 *
 * ADD keeps the series and its place on the server: the series, one entry
 * per book, NOT DOWNLOADED, and for each book how its pages come
 * (`opds_books`). Nothing is downloaded: a book is read from the server each
 * time, unless it is kept offline or the server only sends whole files.
 *
 * **Keys.** A series is `opds:<its feed's address>`, the address as kept
 * (`{key}` for a key in it), so the series is found again whichever server
 * holds it is added, and a book is `<series key>#<the book's own id>`. A
 * book the server names no series for (a feed of the newest books) is a
 * series of its own, `opds:<feed>#<book id>`, until its series is known.
 *
 * **The same series from another source is kept apart** (answer 3): its meta
 * says SAME TITLE · ALSO FROM THE FOLDER; joining them as editions is a
 * later card.
 */

export const OPDS_PREFIX = 'opds:';
export const isOpdsKey = (key: string | null | undefined): key is string =>
	!!key && key.startsWith(OPDS_PREFIX);

/** A series' key: its feed's kept address, and the book when it stands alone. */
export function seriesKey(s: Server, feedHref: string, book: string | null = null): string {
	const kept = keptAddress(s, feedHref);
	return `${OPDS_PREFIX}${kept}${book ? `#${book}` : ''}`;
}

export const bookKey = (series: string, bookId: string) => `${series}#${bookId}`;

/** The feed a series key reads, as kept (`{key}` and all), and the book it stands for alone. */
export function feedOfKey(key: string): { feed: string; book: string | null } | null {
	if (!isOpdsKey(key)) return null;
	const rest = key.slice(OPDS_PREFIX.length);
	const hash = rest.indexOf('#');
	return hash < 0
		? { feed: rest, book: null }
		: { feed: rest.slice(0, hash), book: rest.slice(hash + 1) };
}

/** The server a series of the library is read from now, or null while none holding it is added. */
export function serverOfSeries(seriesId: number, db = getDb()): Server | null {
	const row = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(seriesId) as
		{ origin_key: string | null } | undefined;
	const f = feedOfKey(row?.origin_key ?? '');
	return f ? serverFor(f.feed, db) : null;
}

const VOLUME = /\b(?:vol(?:ume)?|v|book|tome|#)\.?\s*(\d+(?:\.\d+)?)/i;
const CHAPTER = /\b(?:ch(?:apter)?|c|issue)\.?\s*(\d+(?:\.\d+)?)/i;

/** A book's number in its series, as its label: the volume or chapter its title names, else its place. */
export function labelOf(b: Book, position: number): string {
	if (b.series?.position) return String(b.series.position);
	const m = VOLUME.exec(b.title) ?? CHAPTER.exec(b.title);
	return m ? String(Number(m[1])) : String(position + 1);
}

/** Where a server's books go when downloaded: under the library's `OPDS/`, one folder a series. */
export function seriesFolder(key: string): string {
	const hash = createHash('sha256').update(key).digest('hex').slice(0, 16);
	return join(dataPaths().library, 'OPDS', hash);
}

/** The plan ADD and an opened book write, through the importers' one writer. */
export function planSeries(
	s: Server,
	feedHref: string,
	title: string,
	books: Book[],
	now: number,
	alone: string | null = null
): PlannedSeries {
	const key = seriesKey(s, feedHref, alone);
	const entries: PlannedEntry[] = books.map((b, i) => ({
		position: i,
		label: labelOf(b, i),
		title: b.title,
		sourceUrl: bookKey(key, b.id),
		available: false,
		file: '',
		bytes: b.files[0]?.size ?? 0,
		pageCount: b.stream?.count ?? 0,
		addedAt: b.updated ?? now,
		readAt: null,
		lastPosition: null,
		lastOpenedAt: null,
		history: null
	}));
	const cover = books.find((b) => b.cover || b.thumbnail);
	return {
		originKey: key,
		source: 'opds',
		title,
		kind: 'manga',
		rating: 0,
		favourite: false,
		hidden: false,
		shelves: [],
		tags: [],
		description: books[0]?.summary ?? '',
		status: '',
		direction: null,
		addedAt: now,
		sourceUrl: keptAddress(s, feedHref),
		coverUrl: cover ? keptAddress(s, (cover.cover ?? cover.thumbnail)!) : undefined,
		path: seriesFolder(key),
		entries
	};
}

/** What a book needs to be read, kept beside its entry (migration 87's `opds_books`). */
export function rememberBooks(
	s: Server,
	seriesId: number,
	key: string,
	books: Book[],
	now: number,
	db = getDb()
): void {
	const find = db.prepare(`SELECT id FROM entries WHERE series_id = ? AND source_url = ?`);
	const put = db.prepare(
		`INSERT INTO opds_books (entry_id, stream, pages_href, page_count, files, seen_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (entry_id) DO UPDATE SET stream = excluded.stream, pages_href = excluded.pages_href,
			page_count = COALESCE(excluded.page_count, opds_books.page_count), files = excluded.files, seen_at = excluded.seen_at`
	);
	db.transaction(() => {
		for (const b of books) {
			const row = find.get(seriesId, bookKey(key, b.id)) as { id: number } | undefined;
			if (!row) continue;
			const files: BookFile[] = b.files.map((f) => ({ ...f, href: keptAddress(s, f.href) }));
			put.run(
				row.id,
				b.stream?.kind ?? '',
				b.stream ? keptAddress(s, b.stream.href) : '',
				b.stream?.count ?? null,
				JSON.stringify(files),
				now
			);
		}
	})();
}

export class AddRefused extends Error {}

/**
 * ADD (and, with `browsing`, READ before ADD: a browsing record, as a
 * source's chapter opened from its preview is; doc/READING-ONLINE.md). A
 * series already here is kept or promoted, and its books' facts refreshed.
 * Returns the series' id.
 */
export function addSeries(
	s: Server,
	feedHref: string,
	feed: Pick<Feed, 'title' | 'books'>,
	opts: { browsing?: boolean; alone?: string | null; title?: string; now?: number } = {},
	db = getDb()
): number {
	const now = opts.now ?? Date.now();
	const alone = opts.alone ?? null;
	const books = alone ? feed.books.filter((b) => b.id === alone) : feed.books;
	if (!books.length) throw new AddRefused('the server lists no book there');
	const title = opts.title ?? (alone ? books[0].series?.title || books[0].title : feed.title);
	const plan = planSeries(s, feedHref, title, books, now, alone);
	const held = seriesHolding(plan.originKey, db);
	const rootId = ensureNamedRoot(db, 'OPDS', join(dataPaths().library, 'OPDS'), false);
	// Written whether or not it was here: a book the server added since is
	// added to the series, as a source's REFRESH adds chapters. Asked for by
	// the reader: ADD lifts what a DELETE of it buried, READ passes it, and it
	// is found by its key alone (doc/DELETING.md, "Adding it back").
	writeSeries(
		plan,
		{
			rootId,
			jobId: null,
			now,
			browsing: opts.browsing ?? false,
			markMissing: false,
			asked: opts.browsing ? 'browse' : 'add'
		},
		db
	);
	const row = db
		.prepare(`SELECT id, in_library FROM series WHERE origin_key = ?`)
		.get(plan.originKey) as { id: number; in_library: number } | undefined;
	// An asked write always leaves a row: none is a broken invariant.
	if (!row) throw new AddRefused('it couldn’t be added');
	if (held) keepOrPromote(held, opts.browsing ?? false, now, db);
	else if (!opts.browsing) {
		db.prepare(`UPDATE series SET arrived_at = ? WHERE id = ?`).run(now, row.id);
		hideIfAddedHidden(row.id, db);
		forgetSourceUse();
	}
	rememberBooks(s, row.id, plan.originKey, books, now, db);
	return row.id;
}

/** The library's series of this feed (or of this book alone), if any: IN LIBRARY, or the record to open. */
export function seriesOfFeed(
	s: Server,
	feedHref: string,
	alone: string | null = null,
	db = getDb()
): { id: number; inLibrary: boolean } | null {
	const held = seriesHolding(seriesKey(s, feedHref, alone), db);
	return held ? { id: held.id, inLibrary: held.in_library === 1 } : null;
}

/** An entry of the library for each of these books, with what was read of it, by the book's id. */
export function entriesOfBooks(
	seriesId: number,
	key: string,
	db = getDb()
): Map<
	string,
	{ id: number; readAt: number | null; position: number | null; pages: number; available: boolean }
> {
	const rows = db
		.prepare(
			`SELECT id, source_url, read_at, last_position, page_count, available FROM entries WHERE series_id = ?`
		)
		.all(seriesId) as {
		id: number;
		source_url: string;
		read_at: number | null;
		last_position: number | null;
		page_count: number;
		available: number;
	}[];
	const prefix = `${key}#`;
	return new Map(
		rows
			.filter((r) => r.source_url.startsWith(prefix))
			.map((r) => [
				r.source_url.slice(prefix.length),
				{
					id: r.id,
					readAt: r.read_at,
					position: r.last_position,
					pages: r.page_count,
					available: r.available === 1
				}
			])
	);
}

/**
 * SAME TITLE · ALSO FROM THE FOLDER (answer 3): another series in the library
 * by this title, from any other source, and where it came from. Hidden means
 * not named: a series the viewer may not see is not found.
 */
export function sameTitleElsewhere(
	key: string,
	title: string,
	reveal: boolean,
	db = getDb()
): { from: string } | null {
	const want = normTitle(title);
	if (!want) return null;
	const rows = db
		.prepare(
			`SELECT s.title, s.alt_titles, s.source_title, s.source, s.origin_key FROM series s JOIN roots r ON r.id = s.root_id
			WHERE ${IN_LIBRARY_SQL} AND (? OR ${VISIBLE_SQL}) AND COALESCE(s.origin_key, '') != ?`
		)
		.all(reveal ? 1 : 0, key) as {
		title: string;
		alt_titles: string;
		source_title: string | null;
		source: string;
		origin_key: string | null;
	}[];
	const hit = rows.find((r) =>
		namesOf(r.title, r.alt_titles, r.source_title).some((n) => normTitle(n) === want)
	);
	if (!hit) return null;
	if (isOpdsKey(hit.origin_key)) {
		const f = feedOfKey(hit.origin_key);
		const other = f ? serverFor(f.feed, db) : null;
		return { from: other ? other.name : 'A SERVER' };
	}
	return {
		from: hit.source === 'folder' || hit.source === 'epub' ? 'THE FOLDER' : hit.source.toUpperCase()
	};
}

/** What an entry of a server's series needs to be read, or null for an entry that is no server's. */
export type OpdsBook = {
	entryId: number;
	server: Server | null;
	stream: '' | 'pse' | 'manifest';
	pagesHref: string;
	pageCount: number | null;
	files: BookFile[];
	available: boolean;
	seriesId: number;
	seriesKey: string;
};

export function opdsBook(entryId: number, db = getDb()): OpdsBook | null {
	const r = db
		.prepare(
			`SELECT b.entry_id, b.stream, b.pages_href, b.page_count, b.files, e.available, e.series_id, s.origin_key
			FROM opds_books b JOIN entries e ON e.id = b.entry_id JOIN series s ON s.id = e.series_id
			WHERE b.entry_id = ?`
		)
		.get(entryId) as
		| {
				entry_id: number;
				stream: OpdsBook['stream'];
				pages_href: string;
				page_count: number | null;
				files: string;
				available: number;
				series_id: number;
				origin_key: string | null;
		  }
		| undefined;
	if (!r || !isOpdsKey(r.origin_key)) return null;
	const f = feedOfKey(r.origin_key)!;
	return {
		entryId: r.entry_id,
		server: serverFor(f.feed, db),
		stream: r.stream,
		pagesHref: r.pages_href,
		pageCount: r.page_count,
		files: JSON.parse(r.files) as BookFile[],
		available: r.available === 1,
		seriesId: r.series_id,
		seriesKey: r.origin_key
	};
}

/** How a kept book is read: its pages from the server, its file downloaded first, or not yet. */
export function readWayOf(b: OpdsBook) {
	return howRead({
		files: b.files,
		stream: b.stream
			? b.stream === 'pse'
				? { kind: 'pse', href: b.pagesHref, count: b.pageCount ?? 0, lastRead: null }
				: { kind: 'manifest', href: b.pagesHref, count: b.pageCount }
			: null
	});
}

/**
 * How many series of the library each server holds, as BROWSE's rows say it
 * (41 SERIES HERE). Hidden means not counted outside reveal.
 */
export function seriesHere(reveal: boolean, db = getDb()): Map<number, number> {
	const rows = db
		.prepare(
			`SELECT s.origin_key FROM series s JOIN roots r ON r.id = s.root_id
			WHERE ${IN_LIBRARY_SQL} AND (? OR ${VISIBLE_SQL}) AND s.origin_key LIKE 'opds:%'`
		)
		.all(reveal ? 1 : 0) as { origin_key: string }[];
	const counts = new Map<number, number>();
	for (const r of rows) {
		const f = feedOfKey(r.origin_key);
		const s = f ? serverFor(f.feed, db) : null;
		if (s) counts.set(s.id, (counts.get(s.id) ?? 0) + 1);
	}
	return counts;
}

/**
 * A server's series as the library's series page draws it (doc/OPDS.md,
 * "In the library"): which server, which books are read by downloading their
 * file first (their row opens the download, not the reader), which cannot be
 * read here yet, how many could still be kept offline, and how many are. Null for a series no server holds.
 */
export type LibraryOpds = {
	server: string | null;
	files: number[];
	/**
	 * Books in no format tsundoku reads yet (an EPUB, or a CBR or PDF the
	 * server sends whole), not kept: their rows say NOT READ YET and open
	 * nothing, as the server's own page draws them. A page held from before
	 * this field reads it as empty.
	 */
	notYet: number[];
	keepable: number;
	kept: number;
};

export function libraryOpds(seriesId: number, db = getDb()): LibraryOpds | null {
	const s = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(seriesId) as
		{ origin_key: string | null } | undefined;
	if (!isOpdsKey(s?.origin_key)) return null;
	const ids = db
		.prepare(
			`SELECT e.id FROM entries e JOIN opds_books b ON b.entry_id = e.id
			WHERE e.series_id = ? AND e.shadowed = 0`
		)
		.all(seriesId) as { id: number }[];
	const out: LibraryOpds = {
		server: serverOfSeries(seriesId, db)?.name ?? null,
		files: [],
		notYet: [],
		keepable: 0,
		kept: 0
	};
	for (const { id } of ids) {
		const b = opdsBook(id, db);
		if (!b) continue;
		if (b.available) {
			out.kept++;
			continue;
		}
		const way = readWayOf(b).way;
		if (way === 'none') {
			out.notYet.push(id);
			continue;
		}
		out.keepable++;
		if (way === 'file') out.files.push(id);
	}
	return out;
}
