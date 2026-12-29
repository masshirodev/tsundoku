import type { Episode } from './anime.ts';
import type { Kind, Rating, SeriesCard } from './types.ts';
import { kindFacts, kindLayout } from './kinds.ts';
import { baseToEdition } from './editions.ts';
import type { PageRow } from './dupes.ts';
import { bytes as sizeOf, num } from '../i18n/format.ts';
import { kindName, unitWord } from '../i18n/kinds.ts';
import { m } from '../paraglide/messages.js';

/**
 * The series screen's rules, as pure functions. Everything the screen derives
 * -- which rows fold, what the continue button says, what a range selects,
 * where the rail's ticks sit -- is decided here and tested in
 * tests/series-domain.spec.ts, not in markup.
 */

export type Direction = 'rtl' | 'ltr' | 'vertical' | 'paged' | 'scroll';

export type SeriesEntry = {
	id: number;
	/** The entry's number. Fractional numbers (12.5) are real and kept. */
	number: number;
	/** "Ch. 41", "Vol. 13", "Book". */
	label: string;
	/** The entry's own title, without the number: "Ashes at Veyne". May be empty. */
	title: string;
	readAt: number | null;
	/** Last page (0-based) reached, or null when never opened. */
	lastPosition: number | null;
	lastOpenedAt: number | null;
	pageCount: number;
	file: string;
	bytes: number;
	/** A book's own fields, used inside a series of books (doc/BOOKS.md). */
	rating: Rating;
	favourite: boolean;
	addedAt: number;
	coverPage: number | null;
	/**
	 * False for a chapter a backup knows but whose file isn't on disk: read
	 * online, or not copied over yet (doc/IMPORT-MIHON.md).
	 */
	available: boolean;
	/** A novel's place in its EPUB, 'doc.xhtml#anchor' (doc/TEXT-READER.md). */
	locator: string;
	/** Front or back matter: listed apart, never counted as a chapter. */
	matter: '' | 'front' | 'back';
	/** Text: the character in paragraph `lastPosition` the reader stopped at. */
	lastOffset: number | null;
	/**
	 * A novel grouped from several EPUBs: the title of the book this entry is
	 * in (doc/BOOKS.md). '' for a series of one book.
	 */
	volume: string;
	/**
	 * The key of the novel this entry came from, where it names a volume (`VolumeFacts`):
	 * what tells two books of one title apart. Absent where none is known.
	 */
	originKey?: string | null;
	/**
	 * The source a chapter came from, where that isn't the series' own now:
	 * set by a move, which keeps a chapter the new source lacks (doc/MOVE.md).
	 * Empty for a chapter from the source the series is on.
	 */
	originSource: string;
	tags: SeriesTag[];
	/** An anime series' episode (doc/ANIME.md): its length, season and the like; absent elsewhere. */
	episode?: Episode | null;
};

export type SeriesTag = { namespace: string; value: string };

export type SeriesPage = SeriesCard & {
	altTitles: string[];
	source: string;
	status: string;
	description: string;
	/** Where the series' kind starts, as SETTINGS has it. */
	kindDirection?: Direction;
	/** Null until one is picked; see `effectiveDirection`. */
	direction: Direction | null;
	path: string;
	tags: SeriesTag[];
	/** Collection ids this series is on. */
	collections: number[];
	entries: SeriesEntry[];
	/**
	 * One chapter, several scanlators (doc/DUPLICATE-CHAPTERS.md): how many copies the
	 * list leaves out, who translated the series' chapters, and the
	 * pick among them (null: automatic).
	 */
	duplicates: number;
	scanlators: { name: string; count: number }[];
	scanlator: string | null;
};

// ---- direction -----------------------------------------------------------

/** What a kind reads as until it is set otherwise. */
export function defaultDirection(kind: Kind): Direction {
	return kindLayout(kind) ?? 'rtl';
}

/**
 * Where a series reads: its own direction, else its kind's default, which
 * SETTINGS can change (doc/SETTINGS.md). [kindDefault] is that
 * setting, passed in by whoever read it.
 */
export function effectiveDirection(
	series: Pick<SeriesPage, 'kind' | 'direction'>,
	kindDefault?: Direction
): Direction {
	const options = directionOptions(series.kind).map((o) => o.value);
	if (series.direction && options.includes(series.direction)) return series.direction;
	return kindDefault && options.includes(kindDefault) ? kindDefault : defaultDirection(series.kind);
}

/** The DIRECTION row for pages, the LAYOUT row for a novel. */
export function directionOptions(kind: Kind): { value: Direction; label: string }[] {
	if (kindFacts(kind).medium === 'text') {
		return [
			{ value: 'paged', label: 'PAGED' },
			{ value: 'scroll', label: 'SCROLL' }
		];
	}
	return [
		{ value: 'rtl', label: 'R→L' },
		{ value: 'ltr', label: 'L→R' },
		{ value: 'vertical', label: '↓ SCROLL' }
	];
}

export const directionRowLabel = (kind: Kind) =>
	kindFacts(kind).medium === 'text' ? 'LAYOUT' : 'DIRECTION';

export function parseDirection(raw: unknown, kind: Kind): Direction | undefined {
	return directionOptions(kind).find((o) => o.value === raw)?.value;
}

// ---- where the reader is ---------------------------------------------------

/**
 * The entry the reader would open: the most recently opened entry that is not
 * finished, else the first unread one. Null when everything is read.
 */
export function currentEntry(entries: SeriesEntry[]): SeriesEntry | null {
	// Front and back matter are never where a book is "at": a new light novel
	// starts on its first chapter, and an unread afterword doesn't keep a
	// finished book open.
	const chapters = entries.some((e) => !e.matter) ? entries.filter((e) => !e.matter) : entries;
	let opened: SeriesEntry | null = null;
	for (const e of chapters) {
		if (e.readAt !== null || e.lastOpenedAt === null) continue;
		if (!opened || e.lastOpenedAt > opened.lastOpenedAt!) opened = e;
	}
	return opened ?? chapters.find((e) => e.readAt === null) ?? null;
}

/** Only the chapters, when a book marks its front and back matter. */
export const chaptersOf = (entries: SeriesEntry[]) => entries.filter((e) => !e.matter);

/** A chapter number as people write it: 2.1, not 2.0999999046325684. */
export const formatNumber = (n: number) => String(Math.round(n * 10_000) / 10_000);

/** Page the reader is on, 1-based, and the fraction through the entry. */
export function entryProgress(e: SeriesEntry): { page: number; fraction: number } | null {
	if (e.lastPosition === null || e.pageCount <= 0) return null;
	const page = Math.min(e.pageCount, e.lastPosition + 1);
	return { page, fraction: page / e.pageCount };
}

export type EntryState = 'read' | 'progress' | 'unread';

export function entryState(e: SeriesEntry, current: SeriesEntry | null): EntryState {
	if (e.readAt !== null) return 'read';
	if (current && e.id === current.id && e.lastOpenedAt !== null) return 'progress';
	return 'unread';
}

/** The right-hand status: READ, "P. 12 / 54" (or "P. 12" on a phone), "38%", or nothing. */
export function entryStatus(e: SeriesEntry, state: EntryState, kind: Kind, short = false): string {
	if (state === 'read') return 'READ';
	if (!e.available) return short ? 'NO FILE' : 'NOT DOWNLOADED';
	if (state !== 'progress') return '';
	const p = entryProgress(e);
	if (!p) return '';
	if (kindFacts(kind).medium === 'text') return `${Math.round(p.fraction * 100)}%`;
	return short ? `P. ${p.page}` : `P. ${p.page} / ${e.pageCount}`;
}

/**
 * "Chapter 388 - Ashes at Veyne"; in a novel's contents "212 — The Commission",
 * or the entry's own label ("Vol. 13") when the table of contents gives no title.
 */
export function entryTitle(e: SeriesEntry, kind: Kind): string {
	const n = formatNumber(e.number);
	if (kindFacts(kind).medium === 'text') return e.title ? `${n} — ${e.title}` : e.label;
	// The reader's own word for it (`spelledOut`, reader.ts).
	const chapter = `${m.reader_lib_chapter()} ${n}`;
	return e.title ? `${chapter} - ${e.title}` : chapter;
}

/** What says which volume an entry is in; `available` is 0 or 1 read straight from a row. */
export type VolumeFacts = {
	file: string;
	volume: string;
	available: boolean | number;
	/**
	 * The key of the novel the entry came from (`entryOriginSql`: its own row in
	 * `entry_origins`, else its season's, else its series'), read only where it
	 * names a volume. GROUP keeps each source novel's key on its entries, so two
	 * books of one title are still told apart. Null or absent where none is known.
	 */
	originKey?: string | null;
};

/**
 * Whether an entry's `file` is a file of its own. A chapter not downloaded from a novel's
 * source has none: `''`, or the folder of its series where it was grouped before GROUP
 * left it `''`. A book whose file is gone still names it. `OWN_FILE_SQL` says the same in SQL.
 */
export const hasOwnFile = (e: Pick<VolumeFacts, 'file' | 'available'>): boolean =>
	!!e.available || /\.(epub|pdf)$/i.test(e.file);

/** `hasOwnFile` over an entry `e`. */
export const OWN_FILE_SQL = `(e.available = 1 OR e.file LIKE '%.epub' OR e.file LIKE '%.pdf')`;

/**
 * Whether two entries beside each other are of one volume: of one file, or, where either
 * has no file of its own, of one title, and of one novel where both know theirs. So a book's
 * chapters not downloaded stay with the ones that are, and apart from the next book's, even
 * when the next has the same title (two online novels a source names alike). A key only
 * ever tells two apart: an entry with none (a group made before keys were kept, a chapter
 * that came after GROUP) is told by its title alone, and two entries that share a key keep
 * the title rule, since a series that has its own key lends it to every entry without one.
 * The card query's `vrows` (`src/lib/server/library.ts`) says the same in SQL.
 */
export const sameVolume = (a: VolumeFacts, b: VolumeFacts): boolean =>
	a.volume && b.volume && !(hasOwnFile(a) && hasOwnFile(b))
		? a.volume === b.volume && !(a.originKey && b.originKey && a.originKey !== b.originKey)
		: a.file === b.file;

/** A series' entries by volume: the runs of one volume (`sameVolume`), in reading order. */
export function volumesIn(entries: SeriesEntry[]): SeriesEntry[][] {
	if (!entries.some((e) => e.volume)) return entries.length ? [entries] : [];
	const out: SeriesEntry[][] = [];
	for (const e of entries) {
		const last = out[out.length - 1];
		if (last && sameVolume(last[last.length - 1], e)) last.push(e);
		else out.push([e]);
	}
	return out;
}

/** A novel grouped from several EPUBs (doc/BOOKS.md): UNGROUP splits it again. */
export const isVolumeSeries = (s: Pick<SeriesPage, 'kind' | 'entries'>) =>
	kindFacts(s.kind).grouping === 'volumes' && volumesIn(s.entries).length > 1;

/**
 * Where an entry stands in a grouped novel: its volume's place in the series
 * (`VOL. n`, as the volume's head numbers it) and its chapter's place inside
 * that volume, front and back matter not counted, out of the volume's
 * chapters (the head's `n CHAPTERS`). A chapter is counted inside its volume
 * everywhere, never series-wide. `chapter` is null for front or back matter.
 * Null when the series is not grouped, or the entry is not in it.
 */
export function volumePlace(
	series: Pick<SeriesPage, 'kind' | 'entries'>,
	entry: Pick<SeriesEntry, 'id'>
): { volume: number; chapter: number | null; of: number } | null {
	if (!isVolumeSeries(series)) return null;
	const vols = volumesIn(series.entries);
	const v = vols.findIndex((vol) => vol.some((e) => e.id === entry.id));
	if (v < 0) return null;
	const chapters = chaptersOf(vols[v]);
	const at = chapters.findIndex((e) => e.id === entry.id);
	return { volume: v + 1, chapter: at < 0 ? null : at + 1, of: chapters.length };
}

/**
 * The book CONTINUE lands on is a server's, in a format not read here yet
 * (`notYet`, `libraryOpds`; doc/OPDS.md): every CONTINUE that would open it
 * (the panel's cell and the header bar's ▶) names it and opens nothing, as
 * its row does. One rule, so the two cells cannot disagree. A kept book has
 * a file and opens whatever its format was on the server.
 */
export const notReadYet = (
	entry: Pick<SeriesEntry, 'id' | 'available'> | null | undefined,
	notYet: readonly number[]
): boolean => !!entry && !entry.available && notYet.includes(entry.id);

/** What CONTINUE stands on: the series' next step, as `continueAction` or its like says it. */
export type ContinueStep = {
	label: string;
	meta: string;
	short: string;
	entry: Pick<SeriesEntry, 'id' | 'available'> | null;
};

/** A folded book as CONTINUE needs it (the server's `BookEditions`, doc/EDITIONS.md). */
export type FoldedBook<E extends { entryId: number; base: boolean; rows: PageRow[] }> = {
	editions: E[];
	opens: number;
	at: number | null;
	read: boolean;
};

/**
 * A folded book's opening edition, the one READ opens and whose title leads,
 * and where the book is in its pages (0-based; null when it was never opened).
 */
export function openingOf<E extends { entryId: number; base: boolean; rows: PageRow[] }>(
	book: FoldedBook<E> | null | undefined
): { edition: E; at: number | null } | null {
	const edition = book?.editions.find((e) => e.entryId === book.opens);
	if (!book || !edition) return null;
	const at =
		book.at === null ? null : edition.base ? book.at : baseToEdition(edition.rows, book.at).page;
	return { edition, at };
}

/**
 * CONTINUE, decided once for every cell that offers it: the panel's CTA (and
 * the cover, which goes where it goes) and the header bar's ▶ once the CTA has
 * scrolled away. Two copies of this drifted: the bar opened the series' next
 * chapter where the panel opened a folded book's edition, and opened a chapter
 * with no file the panel refused.
 *
 * - `opens`: the entry it reads, or null when it opens nothing. A folded
 *   book opens its opening edition, whatever the chapter; the outline opens
 *   nothing until the series is known.
 * - `label`: the CTA's words after ▶ (READ FROM P. n for a folded book begun
 *   and not finished); `short`: the bar's, which has room for few words, and
 *   says why when it opens nothing (NO FILE, NOT READ YET).
 * - `dimmed`: drawn dim and inert. NOT READ YET is a server's book in a
 *   format not read here (`notReadYet`); NO FILE a chapter with no file that
 *   cannot be read online. An episode streams, so it is never NO FILE.
 * - `whole`: what it opens is a server's book sent only whole and not kept
 *   (`LibraryOpds.files`): its download comes first, as a tap on its row
 *   does, so the cell goes to the download's page, never to a reader with no
 *   pages (doc/OPDS.md, "In the library"). Only ever true of a book that
 *   reads online, since a book read nowhere is NO FILE first.
 * - `stop`: what kind of focus stop the cell is. `link` when it opens
 *   something; `inert` when it is dimmed, a stop that says why it opens
 *   nothing; `none` with nothing to open and nothing to say (no entries, a
 *   film with no file entry), which is not a stop at all.
 *
 * `anime` is the kind's medium (`kindFacts(…).medium === 'video'`), never a
 * kind name. READ AGAIN (`quiet`) is the caller's: it changes the words, not
 * where the cell goes.
 */
export function continueCta(o: {
	action: ContinueStep;
	editions: FoldedBook<{ entryId: number; base: boolean; rows: PageRow[] }> | null | undefined;
	outline: boolean;
	anime: boolean;
	readOnline: boolean;
	notYet: readonly number[];
	/** A server's books sent only whole, not kept; a page held from before the field has none. */
	whole?: readonly number[];
}): {
	opens: number | null;
	label: string;
	short: string;
	dimmed: 'not-yet' | 'no-file' | null;
	whole: boolean;
	stop: 'link' | 'inert' | 'none';
} {
	const { action, outline, anime, readOnline } = o;
	if (outline)
		return {
			opens: null,
			label: m.series_lib_continue(),
			short: m.series_lib_continue(),
			dimmed: null,
			whole: false,
			stop: 'none'
		};
	const opening = openingOf(o.editions);
	if (opening) {
		const label =
			!o.editions!.read && opening.at !== null
				? m.series_lib_read_from({ page: num(opening.at + 1) })
				: action.label;
		return {
			opens: opening.edition.entryId,
			label,
			short: label,
			dimmed: null,
			whole: false,
			stop: 'link'
		};
	}
	const entry = action.entry;
	if (notReadYet(entry, o.notYet))
		return {
			opens: null,
			label: action.label,
			short: m.opds_not_read_yet(),
			dimmed: 'not-yet',
			whole: false,
			stop: 'inert'
		};
	if (entry && !entry.available && !anime && !readOnline)
		return {
			opens: null,
			label: action.label,
			short: m.series_panel_no_file(),
			dimmed: 'no-file',
			whole: false,
			stop: 'inert'
		};
	return {
		opens: entry ? entry.id : null,
		label: action.label,
		short: action.short || action.label,
		dimmed: null,
		whole: !!entry && !entry.available && !!o.whole?.includes(entry.id),
		stop: entry ? 'link' : 'none'
	};
}

/** A doujin series of two or more books: its contents are a cover grid of books. */
export const isBookSeries = (s: Pick<SeriesPage, 'kind' | 'entries'>) =>
	kindFacts(s.kind).grouping === 'books' && s.entries.filter((e) => e.matter === '').length > 1;

/**
 * A doujin's books: its entries that are not front or back matter. The
 * rest are hand-made extras, which are drawn apart and never counted or
 * numbered as a book (`extrasOf`). No importer writes `matter` on a doujin --
 * only the EPUB plans set it, for novels -- so a doujin's extras come from a
 * hand-made row or the duplicates review (doc/BOOKS.md).
 */
export const booksOf = (entries: SeriesEntry[]) => entries.filter((e) => e.matter === '');
export const extrasOf = (entries: SeriesEntry[]) => entries.filter((e) => e.matter !== '');

export type BookState = 'read' | 'progress' | 'unread';

/** A book tile's meta line: "28 P · READ", "P. 12 / 30" (in accent, with a bar), or "24 P". */
export function bookMeta(
	e: SeriesEntry,
	current: SeriesEntry | null
): {
	text: string;
	state: BookState;
	progress?: number;
} {
	if (e.readAt !== null) return { text: `${e.pageCount} P · READ`, state: 'read' };
	const p = entryProgress(e);
	if (current && e.id === current.id && p) {
		return { text: `P. ${p.page} / ${e.pageCount}`, state: 'progress', progress: p.fraction };
	}
	return { text: `${e.pageCount} P`, state: 'unread' };
}

/** "6 · 3 READ" for a series of books: its books, never an extra beside them. */
export function booksCount(entries: SeriesEntry[]): string {
	const books = booksOf(entries);
	return `${books.length} · ${books.filter((e) => e.readAt !== null).length} READ`;
}

/** "2023-05": when a book was added, for the reorder screen and the grouping sheet. */
export function addedMonth(ms: number): string {
	const d = new Date(ms);
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** "P. 5 OF 24": where a reader is in an entry's pages, said as the reader's own line says it. */
const pageOf = (page: number, pages: number) =>
	m.reader_lib_page_of({ n: num(page), total: num(pages) });

/** The big accent button, and the facts to its right. */
export function continueAction(series: Pick<SeriesPage, 'kind' | 'entries'>): {
	label: string;
	meta: string;
	short: string;
	entry: SeriesEntry | null;
} {
	const { kind, entries } = series;
	const cur = currentEntry(entries);
	if (isBookSeries(series)) {
		// The books alone: an extra beside them is not a book, and is not numbered.
		const books = booksOf(entries);
		if (!cur)
			return {
				label: m.series_panel_read_again(),
				meta: m.series_lib_books({ count: books.length, n: num(books.length) }),
				short: '',
				entry: books[0] ?? null
			};
		const n = books.indexOf(cur) + 1;
		const p = entryProgress(cur);
		const started = books.some((e) => e.readAt !== null || e.lastOpenedAt !== null);
		const book = m.history_book({ n: String(n) });
		return {
			label: started ? m.series_lib_continue() : m.series_lib_start(),
			meta: p ? `${book} · ${pageOf(p.page, cur.pageCount)}` : book,
			short: book,
			entry: cur
		};
	}
	if (kindFacts(kind).grouping === 'books') {
		// The book alone: an extra beside it is never what READ opens,
		// even when its row sorts before the book's.
		const book = booksOf(entries)[0] ?? null;
		const pages = book?.pageCount ?? 0;
		if (!book) return { label: m.series_book_read_word(), meta: '', short: '', entry: null };
		const meta = m.series_panel_pages({ count: pages, n: num(pages) });
		if (book.readAt !== null)
			return { label: m.series_panel_read_again(), meta, short: '', entry: book };
		const p = entryProgress(book);
		if (p && p.page > 1) {
			return {
				label: m.series_lib_read_from({ page: num(p.page) }),
				meta,
				short: `P. ${num(p.page)}`,
				entry: book
			};
		}
		return { label: m.series_book_read_word(), meta, short: '', entry: book };
	}
	if (!cur) {
		const first = entries[0] ?? null;
		return {
			label: m.series_panel_read_again(),
			meta: first ? first.label.toUpperCase() : '',
			short: '',
			entry: first
		};
	}
	// A grouped novel names the volume and counts the chapter inside it, as its
	// head does; matter has no chapter number, so it keeps its own label.
	const place = volumePlace(series, cur);
	const where = !place
		? cur.label.toUpperCase()
		: place.chapter === null
			? `${unitWord('VOL')}. ${place.volume} · ${cur.label.toUpperCase()}`
			: `${unitWord('VOL')}. ${place.volume} · ${unitWord('CH')}. ${place.chapter}`;
	const started = entries.some((e) => e.readAt !== null || e.lastOpenedAt !== null);
	const p = entryProgress(cur);
	const detail =
		p && kindFacts(kind).medium === 'text'
			? `${where} · ${Math.round(p.fraction * 100)}%`
			: p
				? `${where} · ${pageOf(p.page, cur.pageCount)}`
				: where;
	return {
		label: started ? m.series_lib_continue() : m.series_lib_start(),
		meta: detail,
		short: where,
		entry: cur
	};
}

// ---- the list ----------------------------------------------------------------

export type Row =
	| { type: 'fold'; from: number; to: number; count: number }
	| { type: 'entry'; entry: SeriesEntry; state: EntryState }
	| VolumeHead
	| { type: 'section'; key: string; label: string; detail: string };

/** Reading a volume: all of its chapters read, the one being read, or neither. */
export type VolumeState = 'read' | 'reading' | 'unread';

/**
 * A volume's head in a grouped novel's contents: its cover, its number,
 * its title and its chapters. Not a `section` with more words: the list draws
 * a cover and a progress bar here, and the rail asks each volume where it
 * starts. The volume's front and back matter is not a chapter (`chaptersOf`),
 * and stays its own row under the head.
 */
export type VolumeHead = {
	type: 'volume';
	/** `v<n>`, stable across a descending flip as the section's key was. */
	key: string;
	/** Its place in the series, 1-based, the order the rail ticks are labelled in. */
	number: number;
	/** The volume's first entry on disk: the cover is its EPUB's. */
	entry: number;
	/** Whether the volume's file is on disk (its cover is asked for only then). */
	available: boolean;
	/** The volume's entries, matter included: what its ↓ mark asks about. */
	entries: number[];
	/** `VOL. n`, the words the reader and the band find. */
	label: string;
	/** The volume's own name, verbatim (never uppercased). */
	title: string;
	state: VolumeState;
	/** Its chapters, front and back matter not counted. */
	chapters: number;
	read: number;
	/** How much of the volume is read, 0–1; null unless it is the one being read. */
	progress: number | null;
};

/**
 * One volume's head. [current] is the entry the reader would open, so the
 * volume that holds it is the one "being read": a part-read volume the reader
 * has moved past is not, and reads as unread (its chapters' own rows say more).
 */
export function volumeHead(vol: SeriesEntry[], n: number, current: SeriesEntry | null): VolumeHead {
	const chapters = chaptersOf(vol);
	const read = chapters.filter((e) => e.readAt !== null).length;
	const here = !!current && vol.some((e) => e.id === current.id);
	const state: VolumeState =
		chapters.length > 0 && read === chapters.length ? 'read' : here ? 'reading' : 'unread';
	return {
		type: 'volume',
		key: `v${n}`,
		number: n,
		entry: vol.find((e) => e.available)?.id ?? vol[0]?.id ?? 0,
		available: vol.some((e) => e.available),
		entries: vol.map((e) => e.id),
		label: `VOL. ${n}`,
		title: vol[0]?.volume || 'UNTITLED',
		state,
		chapters: chapters.length,
		read,
		progress: state === 'reading' && chapters.length > 0 ? read / chapters.length : null
	};
}

/** A volume's ↓: every one of its entries is cached on this device. */
export function volumeCached(entries: number[], cached: Set<number>): boolean {
	return entries.length > 0 && entries.every((id) => cached.has(id));
}

/** "11 CHAPTERS · 4 READ", the head's meta line: 0 read says nothing after the count. */
export function volumeMeta(v: Pick<VolumeHead, 'chapters' | 'read'>): string {
	const chapters = m.series_lib_chapters({ count: v.chapters, n: num(v.chapters) });
	return v.read > 0
		? `${chapters} · ${m.series_lib_n_read({ count: v.read, n: num(v.read) })}`
		: chapters;
}

/**
 * The chapter list in reading order. Everything read before the last two
 * chapters folds into one row, so the list opens on the chapter in progress
 * with its two predecessors above it for context. Nothing folds when fewer
 * than three entries would be hidden -- a fold of one row saves nothing.
 *
 * `descending` flips one series to newest-first; the fold then sits at the
 * bottom, where the read chapters are.
 */
export function listRows(
	entries: SeriesEntry[],
	opts: { descending?: boolean; expanded?: boolean } = {}
): Row[] {
	// A novel grouped from several books lists each under its own heading,
	// with its own front and back matter (doc/BOOKS.md). Only the volume being
	// read folds its read chapters, so one list never holds two folds.
	const volumes = volumesIn(entries);
	if (volumes.length > 1) {
		const cur = currentEntry(entries);
		const ordered = opts.descending ? [...volumes].reverse() : volumes;
		return ordered.flatMap((vol, i): Row[] => {
			const n = opts.descending ? volumes.length - i : i + 1;
			const inner = listRows(
				vol.map((e) => ({ ...e, volume: '' })),
				{ ...opts, expanded: opts.expanded || !cur || !vol.includes(cur) }
			)
				.filter((r) => !(r.type === 'section' && r.key === 'chapters'))
				.map((r): Row => {
					if (r.type === 'section') return { ...r, key: `v${n}:${r.key}` };
					if (r.type === 'entry') {
						// The state against the whole series: one entry is current, not one per volume.
						const entry = vol.find((e) => e.id === r.entry.id)!;
						return { type: 'entry', entry, state: entryState(entry, cur) };
					}
					return r;
				});
			return [volumeHead(vol, n, cur), ...inner];
		});
	}
	// A book with front and back matter lists it apart, under its own labels,
	// around the chapters (Index Text Reader, contentsLN).
	if (entries.some((e) => e.matter)) {
		const cur = currentEntry(entries);
		const front = entries.filter((e) => e.matter === 'front');
		const back = entries.filter((e) => e.matter === 'back');
		const chapters = chaptersOf(entries);
		const row = (entry: SeriesEntry): Row => ({
			type: 'entry',
			entry,
			state: entryState(entry, cur)
		});
		const read = chapters.filter((e) => e.readAt !== null).length;
		const middle = listRows(chapters, opts).filter((r) => r.type !== 'section');
		return [
			...(front.length
				? [
						{ type: 'section', key: 'front', label: 'FRONT MATTER', detail: String(front.length) },
						...front.map(row)
					]
				: []),
			{
				type: 'section',
				key: 'chapters',
				label: 'CHAPTERS',
				detail: `${chapters.length} · ${read} READ`
			},
			...middle,
			...(back.length
				? [
						{ type: 'section', key: 'back', label: 'BACK MATTER', detail: String(back.length) },
						...back.map(row)
					]
				: [])
		] as Row[];
	}
	const cur = currentEntry(entries);
	const rows: Row[] = entries.map((entry) => ({
		type: 'entry',
		entry,
		state: entryState(entry, cur)
	}));
	let foldEnd = 0;
	if (!opts.expanded) {
		const anchor = cur ? entries.indexOf(cur) : entries.length;
		// A leading run of read entries, stopping two short of the anchor.
		let run = 0;
		while (run < entries.length && entries[run].readAt !== null) run++;
		foldEnd = Math.min(run, Math.max(0, anchor - 2));
		if (foldEnd < 3) foldEnd = 0;
	}
	const out: Row[] =
		foldEnd > 0
			? [
					{
						type: 'fold',
						from: entries[0].number,
						to: entries[foldEnd - 1].number,
						count: foldEnd
					},
					...rows.slice(foldEnd)
				]
			: rows;
	return opts.descending ? [...out].reverse() : out;
}

export function listCount(entries: SeriesEntry[]): string {
	const chapters = chaptersOf(entries);
	const read = chapters.filter((e) => e.readAt !== null).length;
	if (chapters.length < entries.length)
		return `${entries.length} ENTRIES · ${chapters.length} CHAPTERS`;
	return `${entries.length} · ${read} READ`;
}

// ---- selection ---------------------------------------------------------------

/** Every entry id between two, inclusive, in list order, whichever way round. */
export function rangeBetween(entries: SeriesEntry[], a: number, b: number): number[] {
	const i = entries.findIndex((e) => e.id === a);
	const j = entries.findIndex((e) => e.id === b);
	if (i < 0 || j < 0) return [];
	const [lo, hi] = i <= j ? [i, j] : [j, i];
	return entries.slice(lo, hi + 1).map((e) => e.id);
}

/** What each bulk action would change: the count shown under each. */
export function bulkCounts(entries: SeriesEntry[], selected: Set<number>) {
	let unread = 0;
	let read = 0;
	for (const e of entries) {
		if (!selected.has(e.id)) continue;
		if (e.readAt === null) unread++;
		else read++;
	}
	return { markRead: unread, markUnread: read };
}

// ---- jumping -------------------------------------------------------------------

/** The entry a typed number means: exact, else the nearest one at or after it. */
export function findByNumber(entries: SeriesEntry[], n: number): SeriesEntry | null {
	if (!Number.isFinite(n) || entries.length === 0) return null;
	return (
		entries.find((e) => e.number === n) ??
		entries.find((e) => e.number > n) ??
		entries[entries.length - 1]
	);
}

/** The entry at a fraction of the rail, 0 at the top, 1 at the bottom. */
export function entryAtFraction(entries: SeriesEntry[], fraction: number): SeriesEntry | null {
	if (entries.length === 0) return null;
	const f = Math.min(1, Math.max(0, fraction));
	return entries[Math.round(f * (entries.length - 1))];
}

/** Rail ticks: the first and last number, and round hundreds between. */
export function railTicks(entries: SeriesEntry[]): { label: string; fraction: number }[] {
	if (entries.length < 2) return [];
	const first = entries[0].number;
	const last = entries[entries.length - 1].number;
	const span = last - first;
	const step = span > 1000 ? 200 : span > 300 ? 100 : span > 100 ? 50 : 10;
	const marks = [first];
	for (let n = Math.ceil((first + 1) / step) * step; n < last; n += step) {
		if (n - first >= step / 2 && last - n >= step / 2) marks.push(n);
	}
	marks.push(last);
	return marks.map((n) => ({ label: formatNumber(n), fraction: (n - first) / span }));
}

/** The volume an entry is in, 1-based; null when the series has one volume. */
export function volumeOf(entries: SeriesEntry[], entry: SeriesEntry): number | null {
	const volumes = volumesIn(entries);
	if (volumes.length < 2) return null;
	const i = volumes.findIndex((vol) => vol.some((e) => e.id === entry.id));
	return i < 0 ? null : i + 1;
}

/**
 * The rows that sit directly under a volume's head: the first row
 * after each `type: 'volume'` row that can take focus. A volume's list opens
 * with its head, so what follows is its first chapter, a front-matter entry
 * under its `FRONT MATTER` section, or a fold; descending, the list is flipped
 * and it is the volume's last chapter. A `section` row is not a focus stop, so
 * it is skipped, and a head with no row after it marks nothing. V1 counts too:
 * its head is above a row like any other's. The keys are the list's own --
 * `fold`, or an entry's id.
 */
export function rowsUnderHead(rows: Row[]): Set<string> {
	const keys = new Set<string>();
	let after = false;
	for (const row of rows) {
		if (row.type === 'volume') {
			after = true;
			continue;
		}
		if (!after || row.type === 'section') continue;
		keys.add(row.type === 'fold' ? 'fold' : String(row.entry.id));
		after = false;
	}
	return keys;
}

/**
 * The rail's volume ticks: one per volume, where its first entry
 * is, labelled `V1`…`Vn`. A tick's label drops when it would sit closer than
 * [gap] px to the last one drawn; the hairline stays, so a crowded rail still
 * shows every volume. [height] is the track's own height in px, which is why
 * this is a ruler and not a fraction rule: the rail maps entries, not pixels.
 */
export function volumeTicks(
	entries: SeriesEntry[],
	height: number,
	gap = 28
): { label: string; number: number; fraction: number; labelShown: boolean }[] {
	const volumes = volumesIn(entries);
	if (volumes.length < 2) return [];
	const first = entries[0]?.number ?? 1;
	const last = entries[entries.length - 1]?.number ?? 1;
	const span = Math.max(1, last - first);
	let lastY = -Infinity;
	return volumes.map((vol, i) => {
		const fraction = (vol[0].number - first) / span;
		const y = fraction * height;
		const labelShown = y - lastY >= gap;
		if (labelShown) lastY = y;
		return { label: `V${i + 1}`, number: i + 1, fraction, labelShown };
	});
}

// ---- metadata ------------------------------------------------------------------

/**
 * A source's publishing status, said in the reader's language where it is
 * one of these words, keyed by the stored word, each message's English the
 * word in capitals; any other word is the source's own, drawn as it gave it.
 */
const STATUS: Record<string, () => string> = {
	ongoing: m.edit_ongoing,
	completed: m.downloads_preview_completed,
	hiatus: m.series_lib_status_hiatus,
	cancelled: m.edit_cancelled
};
const statusSaid = (status: string) => {
	const word = status.toLowerCase();
	return Object.hasOwn(STATUS, word) ? STATUS[word]() : status.toUpperCase();
};

/** "MANHWA · MIHON · ONGOING" */
export function seriesMeta(s: Pick<SeriesPage, 'kind' | 'source' | 'status' | 'entries'>): string {
	// A doujin's books, never the hand-made extras beside them.
	const books = booksOf(s.entries).length;
	const booksWord = m.series_lib_books({ count: books, n: num(books) });
	if (isBookSeries(s)) return `${m.series_lib_doujin_series()} · ${booksWord}`;
	// The kind as every line in the reader's language names it; a text kind is WEB NOVEL.
	const kind = kindFacts(s.kind).medium === 'text' ? m.series_lib_web_novel() : kindName(s.kind);
	const parts = [kind];
	if (s.source) parts.push(s.source.toUpperCase());
	if (kindFacts(s.kind).grouping === 'books') parts.push(booksWord);
	else if (s.status) parts.push(statusSaid(s.status));
	return parts.join(' · ');
}

/**
 * Tags grouped by namespace, values joined with " · ", in a stable order that
 * puts the namespaces a reader looks for first. `limit` namespaces are `groups`;
 * the others are `rest`, in the same order, and `more` counts their values, so
 * the row can say how many a `+ N MORE` opens.
 */
const NAMESPACE_ORDER = ['genre', 'circle', 'artist', 'language', 'source'];

export function tagGroups(
	tags: SeriesTag[],
	limit = 4
): {
	groups: { namespace: string; values: string[] }[];
	rest: { namespace: string; values: string[] }[];
	more: number;
} {
	const by = new Map<string, string[]>();
	for (const t of tags) {
		const ns = t.namespace || 'tag';
		by.set(ns, [...(by.get(ns) ?? []), t.value]);
	}
	const rank = (ns: string) => {
		const i = NAMESPACE_ORDER.indexOf(ns);
		return i < 0 ? NAMESPACE_ORDER.length : i;
	};
	const all = [...by.entries()]
		.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
		.map(([namespace, values]) => ({ namespace, values }));
	const rest = all.slice(limit);
	return {
		groups: all.slice(0, limit),
		rest,
		more: rest.reduce((n, g) => n + g.values.length, 0)
	};
}

/** Parse "artist:Seo Haram" into a tag. A bare value has no namespace. */
export function parseTag(raw: string): SeriesTag | null {
	const text = raw.trim().replace(/^\/\s*/, '');
	if (text === '') return null;
	const at = text.indexOf(':');
	if (at < 0) return { namespace: '', value: text };
	const namespace = text.slice(0, at).trim().toLowerCase();
	const value = text.slice(at + 1).trim();
	if (value === '' || !/^[a-z][a-z0-9-]*$/.test(namespace)) return null;
	return { namespace, value };
}

/**
 * "612 CBZ · 9.8 GB" from the entries' files. Files are counted once each, so
 * a novel whose 591 chapters share one EPUB reads "1 EPUB", and an entry with
 * no file name is a folder of loose images (Hentoid's layout).
 */
export function fileMeta(entries: SeriesEntry[], queue: string[] = []): string {
	const onDisk = entries.filter((e) => e.available);
	if (onDisk.length === 0 && entries.length > 0)
		return [m.series_list_not_downloaded(), ...queue].join(' · ');
	const byExt = new Map<string, Set<string>>();
	let bytes = 0;
	for (const e of onDisk) {
		bytes += e.bytes;
		const ext = /\.([a-z0-9]+)$/i.exec(e.file)?.[1]?.toUpperCase() ?? 'FOLDER';
		const files = byExt.get(ext) ?? new Set<string>();
		files.add(e.file || `#${e.id}`);
		byExt.set(ext, files);
	}
	// An extension is a format, the same word in every language; a folder of
	// loose images is FOLDER (`FOLDER` stays the key it is grouped under).
	const kinds = [...byExt.entries()].map(([ext, files]) =>
		ext === 'FOLDER'
			? m.series_lib_folders({ count: files.size, n: num(files.size) })
			: `${num(files.size)} ${ext}`
	);
	const partial =
		onDisk.length < entries.length
			? m.series_lib_downloaded_of({ n: num(onDisk.length), of: num(entries.length) })
			: '';
	// A moved series' kept chapters say whose they are (doc/MOVE.md): a file
	// from the source it left is still a file the series has.
	const kept = entries.filter((e) => e.originSource);
	const keptFrom = [...new Set(kept.map((e) => e.originSource.toUpperCase()))];
	const from = kept.length
		? m.series_lib_kept_from({
				n: num(kept.length),
				sources: keptFrom.reduce((a, b) => m.series_kind_and({ a, b }))
			})
		: '';
	// What's queued and failed follows the count it will change (Index Series Download, FILE).
	return [partial, from, ...queue, ...kinds, sizeOf(bytes)].filter(Boolean).join(' · ');
}
