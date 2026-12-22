/**
 * PUT ON A SHELF, in the band ADD leaves (doc/BROWSE.md, "Shelves
 * in the ADD band"): the library's shelves as chips, one tap each, several
 * allowed, the last one chosen on this device first. Pure: the band's
 * markup and its action (`src/routes/browse/AddedBand.svelte`, `shelve` on
 * the source page and BROWSE) are built on these. No storage of its own
 * beyond one localStorage key: the
 * shelves are the library's collections, written by `setInCollection`, the
 * SHELVES sheet's own write.
 */

/** The localStorage key: the id of the shelf last chosen from an ADD band, on this device. */
export const SHELF_KEY = 'tsundoku:add-shelf';

/** How many shelves the band draws as chips before the rest go to the SHELVES sheet (`ShelfPicker`). */
export const BAND_SHELVES = 6;

/** A shelf the band can offer: a library collection, by its id and name. */
export type BandShelf = { id: number; name: string };

/**
 * The library's collections out of the layout's shelves (`c:<id>` keys,
 * `types.ts`'s `Shelf`), in the order the library lists them. Every other
 * kind of shelf (ALL, NEW, a kind, a root, PEOPLE) is not one a series is
 * put on.
 */
export function collectionShelves(
	shelves: readonly { key: string; name: string; kind: string }[]
): BandShelf[] {
	const out: BandShelf[] = [];
	for (const s of shelves) {
		if (s.kind !== 'collection') continue;
		const m = /^c:(\d+)$/.exec(s.key);
		if (m) out.push({ id: Number(m[1]), name: s.name });
	}
	return out;
}

/** The stored word, read back: a shelf id, or null for nothing, junk or a non-id. */
export function lastShelf(stored: string | null | undefined): number | null {
	if (!stored || !/^[1-9]\d{0,15}$/.test(stored)) return null;
	return Number(stored);
}

/**
 * The shelves in the band's order: the last one chosen first (when it still
 * exists), then the rest as the library lists them. A shelf deleted since
 * it was chosen is simply not first: nothing stale is drawn.
 */
export function bandOrder(shelves: readonly BandShelf[], last: number | null): BandShelf[] {
	const i = last === null ? -1 : shelves.findIndex((s) => s.id === last);
	if (i <= 0) return [...shelves];
	return [shelves[i], ...shelves.slice(0, i), ...shelves.slice(i + 1)];
}

/**
 * What the band draws: the first `BAND_SHELVES` as chips, and whether the
 * rest wait in the SHELVES sheet (`more`, its count). A shelf the series is
 * already on is always drawn, even past the limit, so the band never hides
 * that it is on one: it goes in place of the last chip that is not.
 */
export function bandChips(
	ordered: readonly BandShelf[],
	on: ReadonlySet<number>,
	max = BAND_SHELVES
): { chips: BandShelf[]; more: number } {
	if (ordered.length <= max) return { chips: [...ordered], more: 0 };
	const chips = ordered.slice(0, max);
	for (const s of ordered.slice(max)) {
		if (!on.has(s.id)) continue;
		const j = chips.findLastIndex((c) => !on.has(c.id));
		if (j >= 0) chips.splice(j, 1);
		chips.push(s);
	}
	const shown = new Set(chips.map((c) => c.id));
	return { chips, more: ordered.filter((s) => !shown.has(s.id)).length };
}

/** The chip that opens the SHELVES sheet for the rest: `1 OTHER SHELF`, `3 OTHER SHELVES`. */
export const otherShelves = (n: number): string => `${n} OTHER SHEL${n === 1 ? 'F' : 'VES'}`;

/** The band's shelf line: what it asks, or which shelves the series is on now. */
export function shelfLine(chips: readonly BandShelf[], on: ReadonlySet<number>): string {
	const names = chips.filter((c) => on.has(c.id)).map((c) => c.name.toUpperCase());
	return names.length ? `ON ${names.join(', ')}` : 'PUT ON A SHELF:';
}

/**
 * The shelves a band draws from now (`now`, the library's list as this viewer
 * gets it), with each shelf it must keep (`keep`, the ones its series are on)
 * that `now` has lost put back where it was in the list drawn before
 * (`before`): after the nearest shelf ahead of it that is still there, so a
 * tapped chip does not move. With reveal off a shelf only hidden series are on
 * leaves the library's list (doc/LIBRARY.md), and a band's series can be
 * hidden; the band was just showing that name. A kept shelf `before` never
 * held either goes last, so the band never hides that it is on one. What is
 * kept is the caller's to choose, and it must be only a shelf nothing but the
 * band's own series is on (`keptShelves`: one put on outside reveal): a shelf
 * other hidden series are on has a name that is theirs.
 */
export function keepPlaces(
	now: readonly BandShelf[],
	before: readonly BandShelf[],
	keep: readonly BandShelf[]
): BandShelf[] {
	const out = [...now];
	const has = (id: number) => out.some((s) => s.id === id);
	const kept = new Set(keep.map((s) => s.id));
	before.forEach((s, i) => {
		if (!kept.has(s.id) || has(s.id)) return;
		let at = 0;
		for (let j = i - 1; j >= 0; j--) {
			const k = out.findIndex((o) => o.id === before[j].id);
			if (k >= 0) {
				at = k + 1;
				break;
			}
		}
		out.splice(at, 0, s);
	});
	for (const s of keep) if (!has(s.id)) out.push({ id: s.id, name: s.name });
	return out;
}

/**
 * What a press band keeps across its run (`PressBand.svelte`): the list it last
 * drew (`list`, for `keepPlaces`' places), the shelves a chip put on while
 * reveal was off (`chosen`, taken off since or not), and those put on inside
 * reveal and still on (`inside`), with the reveal it was drawn under.
 */
export type KeptShelves = {
	list: BandShelf[];
	chosen: BandShelf[];
	inside: number[];
	reveal: boolean;
};

/**
 * The record after one drawing: `now` is the layout's shelves, `on` the run's
 * shelves now, `reveal` this viewer's. Only a chip tapped outside reveal is
 * kept: inside reveal the layout names every shelf, including one other
 * hidden series are on, whose name is theirs once reveal is off, so a shelf
 * first put on inside reveal is never kept, until it is taken off and put on
 * again outside. When reveal turns off, the list starts again from the
 * layout's, so nothing drawn inside reveal stays in it.
 */
export function keptShelves(
	before: KeptShelves | null,
	now: readonly BandShelf[],
	on: readonly BandShelf[],
	reveal: boolean
): KeptShelves {
	const prev = before ?? { list: [...now], chosen: [], inside: [], reveal };
	const base = prev.reveal && !reveal ? [...now] : prev.list;
	const current = new Set(on.map((s) => s.id));
	const inside = new Set(prev.inside.filter((id) => current.has(id)));
	const chosen = new Map(prev.chosen.map((s) => [s.id, s]));
	for (const s of on) {
		if (reveal) {
			if (!chosen.has(s.id)) inside.add(s.id);
		} else if (!inside.has(s.id)) chosen.set(s.id, { id: s.id, name: s.name });
	}
	const kept = [...chosen.values()];
	return { list: keepPlaces(now, base, kept), chosen: kept, inside: [...inside], reveal };
}
