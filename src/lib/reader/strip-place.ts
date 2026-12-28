/**
 * Where in a page the vertical strip is being read (doc/READER.md,
 * "Vertical"): the point of the page at the strip's reading line, the middle
 * of the screen, which is the line Strip's `onpage` reads the page being read
 * on. Kept as ten-thousandths of the page's height, not pixels, so it is the
 * same point at another width or zoom.
 *
 * Stored in an image entry's `last_offset` beside `last_position`
 * (doc/READING-LOG.md), sent as the reading event's `offset`, and kept in the
 * URL as `?in=` beside `?p=`. A text entry's `last_offset` is a character
 * instead; an entry is read by one reader, so the two never meet.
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
 * A place read back from the server's `last_offset` or the URL: a whole number
 * of ten-thousandths, else none (the page's top, as an entry saved before
 * places were kept opens).
 */
export function keptPlace(raw: unknown): number | null {
	const n = typeof raw === 'string' ? (/^\d{1,4}$/.test(raw) ? Number(raw) : NaN) : raw;
	return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < PLACE_SCALE ? n : null;
}
