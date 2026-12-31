/**
 * The ADDED band's URL parameters (doc/BROWSE.md, "Added hidden";
 * `added.server.ts` says what the band is), said once: every name the server
 * writes for it (`addedLanding`, and `refusedLanding` with its refusal's
 * code), and so every name its ✕ takes out of the address. Both build it
 * through `setAdded`, which takes only these names, so a name the server
 * starts writing goes into the list, or `yarn run check` refuses it. The band
 * (`AddedBand.svelte`) imports the list, so this module imports nothing
 * (select-band.ts says why). In the order the server writes, so no address
 * changed with it; tests/band-params-db.spec.ts reads both landings against
 * it.
 */
export const ADDED_PARAMS = [
	'added',
	'series',
	'preview',
	'refused',
	'queued',
	'claim',
	'catalog'
] as const;

export type AddedParam = (typeof ADDED_PARAMS)[number];

/**
 * What the band's ✕ takes: its parameters, and `new=shelf`, its + NEW SHELF
 * sheet open, which the band writes itself (`AddedBand.svelte`) and the
 * server only takes away (`newShelfAdded`).
 */
export const ADDED_DISMISS = [...ADDED_PARAMS, 'new'] as const;

/**
 * The band's parameters set on `p`, from its own names only (another is a
 * type error), in the list's order after whatever `p` already holds. An
 * absent value is left out; an empty one is written, as a refused UNDO's
 * landing writes a form's missing series.
 */
export function setAdded(p: URLSearchParams, values: { [K in AddedParam]?: string }): void {
	for (const key of ADDED_PARAMS) {
		const value = values[key];
		if (value !== undefined) p.set(key, value);
	}
}
