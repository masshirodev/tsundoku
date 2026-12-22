import { FILTER_PARAMS } from './filters.ts';
import { bookCoverVersion, type BookChoice } from './cover.ts';
import { resolve } from '$app/paths';

/**
 * URLs for the library screen. The shelf, tag and sort are query parameters on
 * `/`, so every view has an address and the back button walks between them.
 * Every one goes through resolve(), so a base path would carry.
 */
export function shelfHref(current: URL, shelf: string): string {
	const params = new URLSearchParams();
	// Always named, ALL included: with an import band up, a library with no
	// shelf in its URL opens on NEW, so ALL has to say it's ALL.
	params.set('shelf', shelf);
	const sort = current.searchParams.get('sort');
	if (sort) params.set('sort', sort);
	// The same shuffle on another shelf.
	const seed = current.searchParams.get('seed');
	if (sort === 'random' && seed) params.set('seed', seed);
	// The filters narrow any shelf, so they come along (doc/FILTERS.md).
	for (const k of FILTER_PARAMS) {
		const v = current.searchParams.get(k);
		if (v !== null) params.set(k, v);
	}
	return library(params);
}

export function tagHref(tagKey: string): string {
	return library(new URLSearchParams({ tag: tagKey }));
}

/**
 * The screen showing, with one parameter set or removed. The screen's own
 * path, whichever it is: the series screen opens a book with `?book=` this
 * way, and building it on the library's path sent that tap home.
 */
export function withParam(current: URL, key: string, value: string | null): string {
	const params = new URLSearchParams(current.searchParams);
	if (value === null) params.delete(key);
	else params.set(key, value);
	const query = params.toString();
	return query ? `${current.pathname}?${query}` : current.pathname;
}

/**
 * A series, remembering where it was opened from so its back cell can say so:
 * a shelf key, `continue`, or nothing for the whole library.
 */
export function seriesHref(
	id: number,
	from: string | null = null,
	extra: Record<string, string> = {}
): string {
	const params = new URLSearchParams(extra);
	if (from && from !== 'all') params.set('from', from);
	const base = resolve('/series/[id]', { id: String(id) });
	const search = params.toString();
	return search === '' ? base : `${base}?${search}`;
}

/**
 * The reader on an entry: at a page (1-based) when given, otherwise where
 * the entry was left (doc/READER.md).
 */
export function readHref(entryId: number, page?: number): string {
	const base = resolve('/read/[entry]', { entry: String(entryId) });
	return page ? `${base}?p=${page}` : base;
}

export function searchHref(query: string): string {
	return query === '' ? resolve('/search') : `${resolve('/search')}?q=${encodeURIComponent(query)}`;
}

function library(params: URLSearchParams): string {
	const search = params.toString();
	return search === '' ? resolve('/') : `${resolve('/')}?${search}`;
}

/**
 * A book's own cover, in a series of books; `v` follows what was chosen as it.
 * A screen that knows only its page says `now`, which no copy is kept for: the
 * browser asks again each time.
 */
export const bookCoverSrc = (entryId: number, chosen: BookChoice | number | null) =>
	`${resolve('/api/entries/[id]/cover', { id: String(entryId) })}?v=${
		typeof chosen === 'object' && chosen !== null ? bookCoverVersion(chosen) : 'now'
	}`;

/** A Work's own cover, where it has one this viewer may see. */
export const workCoverSrc = (workId: number, version: string) =>
	`${resolve('/api/works/[id]/cover', { id: String(workId) })}?v=${version}`;

/** A volume's own cover, by any of its entries; `v` is there once one was chosen for it. */
export const volumeCoverSrc = (entryId: number, chosen: BookChoice | null) =>
	resolve('/series/volume-cover/[entry]', { entry: String(entryId) }) +
	(chosen ? `?v=${bookCoverVersion(chosen)}` : '');

/** A merged show's season's cover, kept when it joined: its file's name is its version. */
export const seasonCoverSrc = (spot: { series: number; season: number; cover: string }) =>
	`${resolve('/series/season-cover/[series]/[season]', {
		series: String(spot.series),
		season: String(spot.season)
	})}?v=${spot.cover}`;

/**
 * A page's thumbnail in a book's page grid (0-based page). `v` follows the
 * book's size and page count: it changes when the file does.
 */
export const pageThumbSrc = (e: { id: number; bytes: number; pageCount: number }, page: number) =>
	`${resolve('/api/entries/[id]/pages/[n]/thumb', { id: String(e.id), n: String(page) })}?v=${e.bytes}-${e.pageCount}`;

/** The same, large enough to read the page's words by. */
export const pageLargeSrc = (e: Parameters<typeof pageThumbSrc>[0], page: number) =>
	`${pageThumbSrc(e, page)}&size=large`;

/**
 * A series' cover thumbnail, versioned so it's cached for good, or null for
 * none yet: the tile keeps its stripes (doc/COVERS.md).
 */
export const coverSrc = (seriesId: number, cover: number | null | undefined) =>
	cover ? `${resolve('/api/series/[id]/cover', { id: String(seriesId) })}?v=${cover}` : null;
