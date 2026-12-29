/**
 * The page menu's rows (doc/COVERS.md, "Chosen"). Pure:
 * the reader and the PAGES grid draw from these, and say where each cover
 * comes from now, so the choice is an informed one.
 */
import { AUTOMATIC, coverFrom, type CoverChoice } from './cover-pick.ts';
import { m } from '../paraglide/messages.js';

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

/**
 * A kept picture, in the menu's words and the reader's language: a phrase a
 * case, since Portuguese builds the possessive the other way round (A CAPA
 * DE MIHON). A name is data.
 */
export function pictureWords(from: string): string {
	const f = coverFrom(from);
	const name = f?.name.toUpperCase() ?? '';
	if (f?.what === 'mine') return m.cover_w_mine();
	if (f?.what === 'web') return m.cover_w_web({ host: name });
	if (f?.what === 'source') return name ? m.cover_w_of({ name }) : m.cover_w_source();
	if (f?.what === 'link') return m.cover_w_of({ name });
	if (f?.what === 'files') return name ? m.cover_menu_own({ name }) : m.cover_w_files();
	if (f?.what === 'epub') return name ? m.cover_w_epub({ name }) : m.cover_w_epub_only();
	if (f?.what === 'first') return name ? m.cover_w_page({ entry: name, page: '1' }) : pageName(0);
	if (f?.what === 'frame') return m.cover_w_frame({ entry: name });
	return m.cover_w_picture();
}

export type MenuRow = {
	target: Target;
	/** The label cell: BOOK, SERIES, COVER. */
	label: string;
	/** This page is already what the row sets. */
	isThis: boolean;
	/** "NOW P. 1 · AUTOMATIC", or, when it's this page, "AUTOMATIC WOULD BE P. 1". */
	line: string;
	/** What `line` names, without its NOW or AUTOMATIC WOULD BE: the band's WAS reads it. */
	was: string;
	/** The button: SET AS BOOK COVER, or BACK TO AUTOMATIC. */
	action: string;
};

const pageName = (page: number) => `P. ${page + 1}`;

const chosen = (what: string) => m.cover_menu_chosen({ what });

export const bookNow = (b: BookCover) =>
	b.own?.picture
		? chosen(pictureWords(b.own.from))
		: b.coverPage !== null
			? chosen(pageName(b.coverPage))
			: m.cover_menu_automatic({ what: b.hasFile ? m.catalogue_cover_files() : pageName(0) });
export const bookAutomatic = (b: BookCover) => (b.hasFile ? m.cover_w_files() : pageName(0));

/** What automatic would give, in the reader's language: functions, said when drawn. */
const AUTO: Record<Automatic, () => string> = {
	book: m.cover_menu_first_book_cover,
	file: m.cover_w_files,
	url: m.cover_menu_site,
	link: m.cover_menu_link,
	page: () => pageName(0),
	none: m.cover_w_none
};
/** Where the cover comes from now, with no page chosen. */
const AUTO_NOW: Record<Automatic, () => string> = {
	book: m.cover_menu_from_first_book,
	file: m.catalogue_cover_files,
	url: m.cover_menu_from_site,
	link: m.catalogue_cover_anilist_link,
	page: () => m.cover_menu_automatic({ what: pageName(0) }),
	none: m.cover_menu_none_yet
};

/** A chosen series cover names its chapter when it isn't the one pressed in. */
export function seriesNow(s: SeriesCover, entry: number, labelOf: (id: number) => string): string {
	const c = s.chosen;
	if (c?.picture) return chosen(pictureWords(c.from ?? ''));
	if (!c || c.entry === null || c.page === null) return AUTO_NOW[s.automatic]();
	const where = c.entry === entry ? '' : `${labelOf(c.entry).toUpperCase()} · `;
	return chosen(`${where}${pageName(c.page)}`);
}
export const seriesAutomatic = (s: SeriesCover) => AUTO[s.automatic]();

/** A row's line from what it names: NOW …, or AUTOMATIC WOULD BE … on this page. */
const lineOf = (isThis: boolean, was: string) =>
	isThis ? m.cover_menu_would_be({ what: was }) : m.edit_cover_now({ what: was });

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
	const row = (
		target: Target,
		label: string,
		isThis: boolean,
		was: string,
		set: string
	): MenuRow => ({
		target,
		label,
		isThis,
		line: lineOf(isThis, was),
		was,
		action: isThis ? m.cover_back_auto() : set
	});
	const book = () =>
		row(
			'book',
			m.cover_book(),
			bookIsThis,
			bookIsThis ? bookAutomatic(o.book) : bookNow(o.book),
			m.cover_menu_set_book()
		);
	const series = () =>
		row(
			'series',
			m.cover_menu_series(),
			seriesIsThis,
			seriesIsThis ? seriesAutomatic(o.series) : seriesNow(o.series, o.entry, o.labelOf),
			m.cover_menu_set_series()
		);
	if (o.kind === 'series') return [series()];
	if (o.kind === 'book') return [book(), series()];
	// A single doujin: the book and its series are one tile, one row.
	return [
		row(
			'cover',
			m.series_pages_cover(),
			seriesIsThis,
			seriesIsThis
				? bookAutomatic(o.book)
				: o.series.chosen
					? seriesNow(o.series, o.entry, o.labelOf)
					: bookNow(o.book),
			m.cover_menu_set_cover()
		)
	];
}

/** The band after a choice: "BOOK COVER · P. 14" / "SUMMER AFTERNOON · WAS P. 1, AUTOMATIC". */
export function bandFor(
	row: MenuRow,
	page: number,
	title: string
): { title: string; detail: string } {
	const what =
		row.target === 'book'
			? m.cover_menu_band_book()
			: row.target === 'series'
				? m.cover_menu_band_series()
				: m.series_pages_cover();
	const said = (was: string) => m.cover_menu_band_was({ title: title.toUpperCase(), was });
	if (row.isThis)
		return {
			title: m.cover_menu_band_automatic({ what, automatic: row.was }),
			detail: said(pageName(page))
		};
	return { title: `${what} · ${pageName(page)}`, detail: said(row.was.replace(' · ', ', ')) };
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
