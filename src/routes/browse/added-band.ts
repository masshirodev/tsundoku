/**
 * The ADDED band's URL parameters (doc/BROWSE.md, "Added hidden";
 * `added.server.ts` says what the band is), said once: every name the server
 * writes for it (`addedLanding`, and `refusedLanding` with its refusal's
 * code), and so every name its ✕ takes out of the address. Both build it
 * through `setAdded`, which takes only these names, so a name the server
 * starts writing goes into the list, or `yarn run check` refuses it. The
 * band's two no-script posts build their addresses through `addedPost`, and
 * BROWSE's source page takes what it keeps and drops from here too
 * (`ADDED_KEPT_ON`, `ADDED_SAID_ONCE`). The band (`AddedBand.svelte`) and
 * that page import this module, so it imports nothing (select-band.ts says
 * why). In the order the server writes, so no address changed with it;
 * tests/band-params-db.spec.ts reads the ADD actions' and a refused UNDO's
 * landings against it, and holds the posts and the page's lists to it.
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

/**
 * The band's address for a post without script: `action` (`?/shelve`,
 * `?/undoAdd`) and the band's own names after it, so the answer, a load of
 * that address, draws the band again. Only the band's names (another is a
 * type error), in the list's order, with `setAdded`'s rule: an absent value
 * is left out, an empty one written. Each value goes through
 * `encodeURIComponent`, never `URLSearchParams`, which writes a preview id's
 * `~` as `%7E` and a space as `+`, so every post's address would change; and
 * the action is a string the tail is appended to, since a query key that
 * starts with `/` would come back out of `URLSearchParams` as `%2FundoAdd`.
 */
export function addedPost(
	action: string,
	values: { [K in AddedParam]?: string },
	/** The screen's ← (`AddedBand`'s `from`), which is not one of the band's names. */
	from?: string
): string {
	let address = action;
	for (const key of ADDED_PARAMS) {
		// Where the band has always written `from`: after the claim, before the catalog.
		if (key === 'catalog' && from !== undefined) address += `&from=${encodeURIComponent(from)}`;
		const value = values[key];
		if (value !== undefined) address += `&${key}=${encodeURIComponent(value)}`;
	}
	return address;
}

/**
 * What BROWSE's source page keeps as its list pages on (MORE ↓ and the
 * page-on, `nextPage`): the band said over this list stays with it. Not
 * `refused`, which is the last answer's and never rides on to the next page,
 * and not `catalog`, which the page never drops at all (it rides every link).
 */
export const ADDED_KEPT_ON = ADDED_PARAMS.filter((key) => key !== 'refused' && key !== 'catalog');

/**
 * What every other link of that page drops, and what is never part of which
 * list it is (`listKey`): what the ✕ takes, the band's names with its
 * refusal and + NEW SHELF's sheet (`new=shelf`), but not `catalog`, which
 * rides every link: dropped, it would leave every link and the list's key.
 */
export const ADDED_SAID_ONCE = ADDED_DISMISS.filter((key) => key !== 'catalog');
