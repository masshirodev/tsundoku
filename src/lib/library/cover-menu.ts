/**
 * The page menu's rows (doc/COVERS.md, "Chosen"). Pure:
 * the reader and the PAGES grid draw from these, and say where each cover
 * comes from now, so the choice is an informed one.
 */
import { AUTOMATIC, coverFrom, type CoverChoice } from './cover-pick.ts';

/** What the pressed page can become: a single doujin is one tile; a book in a series is two; a chapter is the series'. */
export type MenuKind = 'single' | 'book' | 'series';
export type Target = 'cover' | 'book' | 'series';

/** Where a series' cover comes from without a chosen page (`automaticCover`). */
export type Automatic = 'book' | 'file' | 'url' | 'link' | 'page' | 'none';

export type BookCover = {
	coverPage: number | null;
	hasFile: boolean;
	/** The whole choice, where it is more than that page: a kept picture, or a cut that was moved. */
	own?: CoverChoice | null;
};
/** A choice as these rows read it: a page of an entry, or a kept picture (cover-pick.ts). */
export type Chosen = Pick<CoverChoice, 'entry' | 'page'> & Partial<CoverChoice>;
export type SeriesCover = {
	chosen: Chosen | null;
	automatic: Automatic;
};

/** A kept picture, in the menu's words. */
export function pictureWords(from: string): string {
	const f = coverFrom(from);
	const name = f?.name.toUpperCase() ?? '';
	if (f?.what === 'mine') return 'A PICTURE OF YOURS';
	if (f?.what === 'web') return `A PICTURE FROM ${name}`;
	if (f?.what === 'source') return name ? `${name}’S COVER` : 'THE SOURCE’S COVER';
	if (f?.what === 'link') return `${name}’S COVER`;
	if (f?.what === 'files') return name ? `${name}’S OWN COVER` : 'THE FILES’ COVER';
	if (f?.what === 'epub') return name ? `${name}’S EPUB` : 'THE EPUB’S COVER';
	if (f?.what === 'first') return name ? `${name} · P. 1` : 'P. 1';
	if (f?.what === 'frame') return `A FRAME OF ${name}`;
	return 'A PICTURE';
}

export type MenuRow = {
	target: Target;
	/** The label cell: BOOK, SERIES, COVER. */
	label: string;
	/** This page is already what the row sets. */
	isThis: boolean;
	/** "NOW P. 1 · AUTOMATIC", or, when it's this page, "AUTOMATIC WOULD BE P. 1". */
	line: string;
	/** The button: SET AS BOOK COVER, or BACK TO AUTOMATIC. */
	action: string;
};

const pageName = (page: number) => `P. ${page + 1}`;

export const bookNow = (b: BookCover) =>
	b.own?.picture
		? `${pictureWords(b.own.from)} · CHOSEN`
		: b.coverPage !== null
			? `${pageName(b.coverPage)} · CHOSEN`
			: b.hasFile
				? 'FROM THE FILES · AUTOMATIC'
				: 'P. 1 · AUTOMATIC';
export const bookAutomatic = (b: BookCover) => (b.hasFile ? 'THE FILES’ COVER' : 'P. 1');

const AUTO: Record<Automatic, string> = {
	book: 'THE FIRST BOOK’S COVER',
	file: 'THE FILES’ COVER',
	url: 'THE SOURCE SITE’S',
	link: 'THE ANILIST LINK’S',
	page: 'P. 1',
	none: 'NO COVER'
};
const AUTO_NOW: Record<Automatic, string> = {
	book: 'FROM THE FIRST BOOK',
	file: 'FROM THE FILES',
	url: 'FROM THE SOURCE SITE',
	link: 'FROM THE ANILIST LINK',
	page: 'P. 1 · AUTOMATIC',
	none: 'NONE YET'
};

/** A chosen series cover names its chapter when it isn't the one pressed in. */
export function seriesNow(s: SeriesCover, entry: number, labelOf: (id: number) => string): string {
	const c = s.chosen;
	if (c?.picture) return `${pictureWords(c.from ?? '')} · CHOSEN`;
	if (!c || c.entry === null || c.page === null) return AUTO_NOW[s.automatic];
	const where = c.entry === entry ? '' : `${labelOf(c.entry).toUpperCase()} · `;
	return `${where}${pageName(c.page)} · CHOSEN`;
}
export const seriesAutomatic = (s: SeriesCover) => AUTO[s.automatic];

/** The rows for page `page` (0-based) of entry `entry`. */
export function menuRows(o: {
	kind: MenuKind;
	entry: number;
	page: number;
	book: BookCover;
	series: SeriesCover;
	labelOf: (id: number) => string;
}): MenuRow[] {
	const bookIsThis = !o.book.own?.picture && o.book.coverPage === o.page;
	const seriesIsThis =
		!o.series.chosen?.picture &&
		o.series.chosen?.entry === o.entry &&
		o.series.chosen.page === o.page;
	const book = (): MenuRow => ({
		target: 'book',
		label: 'BOOK',
		isThis: bookIsThis,
		line: bookIsThis ? `AUTOMATIC WOULD BE ${bookAutomatic(o.book)}` : `NOW ${bookNow(o.book)}`,
		action: bookIsThis ? 'BACK TO AUTOMATIC' : 'SET AS BOOK COVER'
	});
	const series = (): MenuRow => ({
		target: 'series',
		label: 'SERIES',
		isThis: seriesIsThis,
		line: seriesIsThis
			? `AUTOMATIC WOULD BE ${seriesAutomatic(o.series)}`
			: `NOW ${seriesNow(o.series, o.entry, o.labelOf)}`,
		action: seriesIsThis ? 'BACK TO AUTOMATIC' : 'SET AS SERIES COVER'
	});
	if (o.kind === 'series') return [series()];
	if (o.kind === 'book') return [book(), series()];
	// A single doujin: the book and its series are one tile, one row.
	return [
		{
			target: 'cover',
			label: 'COVER',
			isThis: seriesIsThis,
			line: seriesIsThis
				? `AUTOMATIC WOULD BE ${bookAutomatic(o.book)}`
				: `NOW ${o.series.chosen ? seriesNow(o.series, o.entry, o.labelOf) : bookNow(o.book)}`,
			action: seriesIsThis ? 'BACK TO AUTOMATIC' : 'SET AS COVER'
		}
	];
}

/** The band after a choice: "BOOK COVER · P. 14" / "SUMMER AFTERNOON · WAS P. 1, AUTOMATIC". */
export function bandFor(
	row: MenuRow,
	page: number,
	title: string
): { title: string; detail: string } {
	const what =
		row.target === 'book' ? 'BOOK COVER' : row.target === 'series' ? 'SERIES COVER' : 'COVER';
	const was = row.line.replace(/^NOW /, '').replace(' · ', ', ');
	if (row.isThis)
		return {
			title: `${what} · AUTOMATIC, ${row.line.replace(/^AUTOMATIC WOULD BE /, '')}`,
			detail: `${title.toUpperCase()} · WAS ${pageName(page)}`
		};
	return { title: `${what} · ${pageName(page)}`, detail: `${title.toUpperCase()} · WAS ${was}` };
}

/**
 * What a cover choice posts: an entry's book cover, its series' cover, or both.
 * A press posts a page, or null for automatic; its UNDO posts back the whole
 * choice the answer said was there, a kept picture and its cut included.
 */
export type CoverBody = {
	entryId: number;
	book?: number | CoverChoice | null;
	series?: { entry: number; page: number } | CoverChoice | null;
};
/** What `POST /api/covers` answers was there, in the shape that puts it back. */
export type CoverWas = Pick<CoverBody, 'book' | 'series'>;

/** A posted value as the whole choice it makes. */
export function choiceOfBody(
	v: CoverBody['book'] | CoverBody['series'],
	entry: number
): CoverChoice {
	if (v === null || v === undefined) return AUTOMATIC;
	if (typeof v === 'number') return { ...AUTOMATIC, entry, page: v };
	return { ...AUTOMATIC, ...v };
}

/**
 * A failed cover save's key in the saves list (doc/WAITING.md, "Writes that
 * fail"): by what it writes as well as the entry, so a failed BOOK COVER and
 * a failed SERIES COVER on one entry are two failures, each with its RETRY
 * and PUT BACK, not one replacing the other. Its UNDO has the same key as the
 * choice it undoes, and replaces it.
 */
export function coverSaveKey(b: CoverBody): string {
	const what = 'book' in b && 'series' in b ? 'both' : 'book' in b ? 'book' : 'series';
	return `cover:${what}:${b.entryId}`;
}
