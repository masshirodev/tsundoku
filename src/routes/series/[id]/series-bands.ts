/**
 * The series screen's bands that live in its URL (doc/BANDS.md), each one's
 * parameters said once: every name a redirect writes for that band, and so
 * every name its ✕ takes out of the address. The writers build the query
 * through `seriesBandQuery`, which takes only a band's own names, so a name a
 * writer starts writing goes into the list here, or `yarn run check` refuses
 * it, and ✕ clears it. The screen's ✕ imports the lists, so this module
 * imports nothing, the server's least of all (select-band.ts says why). Each
 * list is in the order its writers write, so no address changed with it.
 *
 * The writers are in other routes too: the library's GROUP and its season
 * sheet, MOVE's own screen, and the source's ADD (`addedLanding`).
 * tests/band-params-db.spec.ts drives them and reads each redirect against
 * its band's list.
 */
export const SERIES_BANDS = {
	/**
	 * Just ADDed from a source: the source's id for it, what ADD AND DOWNLOAD
	 * queued, and the ADD's claim, which its UNDO posts back. `from`, the place
	 * the entry was found, rides along but is not the band's: it is the
	 * screen's ← too, and stays.
	 */
	added: ['added', 'queued', 'claim'],
	/** MOVE and MOVE BACK: the chapters gained and kept, and the highlights a MOVE BACK lost. */
	moved: ['moved', 'added', 'kept', 'lost'],
	/** SEASONS · EDIT's ↑ ↓: the swap, as `<season>-<to>`. */
	renumbered: ['renumbered'],
	/** SEASONS · EDIT's UNGROUP: the series it split, and the show's name for its UNDO. */
	ungrouped: ['ungrouped', 'name'],
	/** SEASONS · EDIT's ✕: the season taken out, and the number it had. */
	out: ['out', 'from'],
	/** ADD TO A SHOW: how many seasons came in, and where. */
	appended: ['created', 'append'],
	/** The library's season sheet: a show made of the seasons. */
	merged: ['created', 'merge'],
	/** GROUP: how many came in, their order, by the volume or not, and onto an existing series. */
	grouped: ['created', 'order', 'unit', 'added']
} as const;

export type SeriesBand = keyof typeof SERIES_BANDS;
export type SeriesBandParam<B extends SeriesBand> = (typeof SERIES_BANDS)[B][number];

/**
 * A band's query, from its own names only: a name outside its list is a type
 * error, and the list is what is walked, in its order. An absent value is
 * left out, never written as `undefined`.
 */
export function seriesBandQuery<B extends SeriesBand>(
	band: B,
	values: { [K in SeriesBandParam<B>]?: string | number }
): string {
	const q = new URLSearchParams();
	for (const key of SERIES_BANDS[band] as readonly SeriesBandParam<B>[]) {
		const value = values[key];
		if (value !== undefined) q.append(key, String(value));
	}
	return q.toString();
}
