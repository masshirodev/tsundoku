/**
 * CONCEAL's band's URL parameters (doc/BROWSE.md, "Conceal its series";
 * `conceal.server.ts` says what the band is), said once: every name the press
 * writes (`conceal`, through `concealQuery`, which takes only these names),
 * and so every name the band's ✕ takes out of the address. The band
 * (`ConcealBand.svelte`) imports the list, so this module imports nothing
 * (select-band.ts says why). In the order the press writes; a band's own,
 * never part of another link. tests/band-params-db.spec.ts reads the press's
 * redirect against it.
 */
export const CONCEAL_PARAMS = ['concealed', 'of'] as const;

export type ConcealParam = (typeof CONCEAL_PARAMS)[number];

/** The band's query, from its own names only (another is a type error). */
export function concealQuery(values: { [K in ConcealParam]: string }): string {
	const q = new URLSearchParams();
	for (const key of CONCEAL_PARAMS) q.append(key, values[key]);
	return q.toString();
}
