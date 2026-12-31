/**
 * The library's band that lives in its URL (doc/BANDS.md): a Work ended or
 * ungrouped on its screen, or a series hidden with reveal off, landing on the
 * library because the screen it left is not found now. Its parameters are
 * said once, here: every name a redirect writes for it, and so every name its
 * ✕ takes out of the address. The writers (the Work screen's TAKE OUT and
 * UNGROUP, the series screen's HIDE ALL and TAKE OUT) build the query through
 * `homeBandQuery`, which takes only these names, so a name a writer starts
 * writing goes into the list, or `yarn run check` refuses it, and ✕ clears
 * it. The library's ✕ imports the list, so this module imports nothing
 * (select-band.ts says why). In the order the writers write, so no address
 * changed with it; tests/band-params-db.spec.ts reads their redirects against
 * it.
 */
export const HOME_BAND_PARAMS = ['band', 'name', 'n', 'facts'] as const;

export type HomeBandParam = (typeof HOME_BAND_PARAMS)[number];

/** What the band says happened, as `band=`; the library draws no band for another. */
export const HOME_BAND_KINDS = ['ended', 'ungrouped', 'hidden', 'taken-out'] as const;

export type HomeBandKind = (typeof HOME_BAND_KINDS)[number];

/**
 * The band's query, from its own names only (another is a type error), with
 * its kind and its facts, which UNDO posts back. An absent value is left out.
 */
export function homeBandQuery(
	values: { [K in HomeBandParam]?: string | number } & { band: HomeBandKind; facts: string }
): string {
	const q = new URLSearchParams();
	for (const key of HOME_BAND_PARAMS) {
		const value = values[key];
		if (value !== undefined) q.append(key, String(value));
	}
	return q.toString();
}
