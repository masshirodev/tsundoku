/**
 * Where in a page the vertical strip is being read (doc/READER.md,
 * "Vertical"): the point of the page at the strip's reading line, the middle
 * of the screen, which is the line Strip's `onpage` reads the page being read
 * on. Kept as ten-thousandths of the page's height, not pixels, so it is the
 * same point at another width or zoom.
 *
 * Stored in an image entry's `last_offset` beside `last_position`
 * (doc/READING-LOG.md), sent as the reading event's `offset`, **with the page
 * it was measured on** (`storedPlace`): the writers that move `last_position`
 * clear `last_offset` with it, but a row one of them moved before they did
 * (an import, duplicates, a book's editions) keeps a place that names another
 * page, which `placeOnPage` refuses, so it never lands seven tenths down the
 * wrong page. Kept in the URL as the bare
 * place, `?in=` beside `?p=`, which names the page itself. A text entry's
 * `last_offset` is a character instead; an entry is read by one reader, so
 * the two never meet.
 */

/** How finely the place in a page is kept: ten-thousandths of its height. */
export const PLACE_SCALE = 10_000;

/** The URL's parameter for it, beside `?p`. */
export const PLACE_PARAM = 'in';

/**
 * The place at [line] in a page whose top is at [top] and is [height] tall,
 * all in the same coordinates (the screen's). A line above the page is its
 * top, below it its last ten-thousandth; a page with no height has no place.
 */
export function placeIn(top: number, height: number, line: number): number | null {
	if (!(height > 0) || !Number.isFinite(top) || !Number.isFinite(line)) return null;
	const at = Math.floor(((line - top) / height) * PLACE_SCALE);
	return Math.min(PLACE_SCALE - 1, Math.max(0, at));
}

/** How far to scroll so that [place] of the page at [top], [height] tall, comes to [line]. */
export function placeBy(top: number, height: number, line: number, place: number): number {
	return top + (place / PLACE_SCALE) * height - line;
}

/**
 * A place read back from the URL's `?in`: a whole number of ten-thousandths,
 * else none (the page's top, as a URL from before places were kept opens).
 * The server's is read by `placeOnPage`.
 */
export function keptPlace(raw: unknown): number | null {
	const n = typeof raw === 'string' ? (/^\d{1,4}$/.test(raw) ? Number(raw) : NaN) : raw;
	return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < PLACE_SCALE ? n : null;
}

/**
 * [place] of page [page] as the server stores it: the page's number of whole
 * scales, and the place inside the last. Page 0's is the bare place.
 */
export function storedPlace(page: number, place: number): number {
	return page * PLACE_SCALE + place;
}

/**
 * The place in [page] a stored one gives: none unless it was measured on that
 * very page, so a place another writer's page move left behind opens the new
 * page at its top. None too for anything that is no stored place at all.
 */
export function placeOnPage(stored: unknown, page: number): number | null {
	if (typeof stored !== 'number' || !Number.isSafeInteger(stored) || stored < 0) return null;
	if (!Number.isInteger(page) || page < 0) return null;
	return Math.floor(stored / PLACE_SCALE) === page ? stored % PLACE_SCALE : null;
}
