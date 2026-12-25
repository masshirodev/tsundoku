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

/**
 * A shelf the band can offer: a library collection, by its id and name, and
 * the count the library's list gave it (`Shelf.count`: its tiles this viewer
 * may count), when the list it came from has one. The press band reads that
 * count once, at a chip's tap (`keptShelves`); a shelf the band keeps is
 * stored without it, so a count read at one drawing never rides into another.
 */
export type BandShelf = { id: number; name: string; count?: number };

/**
 * The library's collections out of the layout's shelves (`c:<id>` keys,
 * `types.ts`'s `Shelf`), in the order the library lists them, each with its
 * count when the input has one. Every other kind of shelf (ALL, NEW, a kind,
 * a root, PEOPLE) is not one a series is put on.
 */
export function collectionShelves(
	shelves: readonly { key: string; name: string; kind: string; count?: number }[]
): BandShelf[] {
	const out: BandShelf[] = [];
	for (const s of shelves) {
		if (s.kind !== 'collection') continue;
		const m = /^c:(\d+)$/.exec(s.key);
		if (!m) continue;
		out.push(
			s.count === undefined
				? { id: Number(m[1]), name: s.name }
				: { id: Number(m[1]), name: s.name, count: s.count }
		);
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
 * band's own series is on (`keptShelves`: one put on outside reveal, or inside
 * reveal while it was empty): a shelf other hidden series are on has a name
 * that is theirs. A kept shelf is put back as its id and name alone.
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
		out.splice(at, 0, { id: s.id, name: s.name });
	});
	for (const s of keep) if (!has(s.id)) out.push({ id: s.id, name: s.name });
	return out;
}

/**
 * What a press band keeps across its run (`PressBand.svelte`): the list it last
 * drew (`list`, for `keepPlaces`' places), the shelves it keeps (`chosen`, taken
 * off since or not: each a chip put on while reveal was off, or inside reveal
 * on a shelf empty at the tap), and those put on inside reveal on a shelf that
 * was not, still on (`inside`), with the reveal it was drawn under.
 */
export type KeptShelves = {
	list: BandShelf[];
	chosen: BandShelf[];
	inside: number[];
	reveal: boolean;
};

/**
 * The record after one drawing: `now` is the layout's shelves with their
 * counts, `on` the run's shelves now, `reveal` this viewer's. A chip tapped
 * outside reveal is kept. Inside reveal the layout names every shelf,
 * including one other hidden series are on, whose name is theirs once reveal
 * is off, so a chip tapped there is kept only when `now` counts its shelf 0:
 * nothing in the library was on it, so once the chip has put the run's series
 * on it, only they are, which is the ADDED band's own rule (`bandShelfList`'s
 * `alone`, `added.server.ts`). A shelf `now` does not name, or names with no
 * count, is not known to be empty and is not kept.
 *
 * The decision is made once, at the tap: the first drawing that sees a shelf
 * on (in neither `chosen` nor `inside`) is the tap's, since `run.shelves`
 * changes before its post, and its `now` is the layout as last read, before
 * the tap. A later drawing never decides again, for the count it reads then
 * holds the run's own series: a kept shelf never leaves `chosen`, and one not
 * kept stays in `inside` while it is on; taken off and put on again, it is
 * decided again, at the new tap. When reveal turns off, the list starts again
 * from the layout's, so nothing drawn inside reveal stays in it, and a shelf
 * kept from inside reveal is drawn last.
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
	const emptyNow = new Set(now.filter((s) => s.count === 0).map((s) => s.id));
	for (const s of on) {
		if (chosen.has(s.id) || inside.has(s.id)) continue;
		if (!reveal || emptyNow.has(s.id)) chosen.set(s.id, { id: s.id, name: s.name });
		else inside.add(s.id);
	}
	const kept = [...chosen.values()];
	return { list: keepPlaces(now, base, kept), chosen: kept, inside: [...inside], reveal };
}
