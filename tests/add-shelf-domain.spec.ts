import { describe, expect, it } from 'vitest';
import {
	BAND_SHELVES,
	SHELF_KEY,
	bandChips,
	bandOrder,
	collectionShelves,
	keepPlaces,
	keptShelves,
	lastShelf,
	otherShelves,
	shelfLine,
	type BandShelf
} from '$lib/library/add-shelf';

/** PUT ON A SHELF in the ADD band (doc/BROWSE.md, "Shelves in the ADD band"): the band's rules. */

const shelf = (id: number, name = `Shelf ${id}`): BandShelf => ({ id, name });
/** A shelf as the layout lists it, with its count (a shelf from `shelf()` has none). */
const counted = (id: number, count: number): BandShelf => ({ ...shelf(id), count });
const ids = (xs: readonly BandShelf[]) => xs.map((s) => s.id);
const many = (n: number) => Array.from({ length: n }, (_, i) => shelf(i + 1));

describe('the shelves offered', () => {
	it('are the library’s collections alone, in its order', () => {
		expect(
			collectionShelves([
				{ key: 'all', name: 'All', kind: 'all' },
				{ key: 'c:7', name: 'Later', kind: 'collection' },
				{ key: 'k:manga', name: 'Manga', kind: 'kind' },
				{ key: 'c:2', name: 'Faves', kind: 'collection' },
				{ key: 'r:3', name: 'Root', kind: 'root' },
				{ key: 'people', name: 'People', kind: 'people' },
				// A collection whose key isn't an id is not one a series can be put on.
				{ key: 'c:x', name: 'Odd', kind: 'collection' }
			])
		).toEqual([shelf(7, 'Later'), shelf(2, 'Faves')]);
		expect(collectionShelves([])).toEqual([]);
	});

	it('carry the count the layout gives each, and none where it gives none', () => {
		const got = collectionShelves([
			{ key: 'all', name: 'All', kind: 'smart', count: 9 },
			{ key: 'c:7', name: 'Later', kind: 'collection', count: 0 },
			{ key: 'c:2', name: 'Faves', kind: 'collection', count: 3 }
		]);
		expect(got).toEqual([
			{ id: 7, name: 'Later', count: 0 },
			{ id: 2, name: 'Faves', count: 3 }
		]);
		const none = collectionShelves([{ key: 'c:7', name: 'Later', kind: 'collection' }]);
		expect(none).toEqual([{ id: 7, name: 'Later' }]);
		expect('count' in none[0]).toBe(false);
	});
});

describe('the last shelf chosen', () => {
	it('is one key of its own', () => {
		expect(SHELF_KEY).toBe('tsundoku:add-shelf');
	});
	it('reads back an id, and nothing else', () => {
		expect(lastShelf('12')).toBe(12);
		for (const v of [
			null,
			undefined,
			'',
			'0',
			'-1',
			'1.5',
			'012',
			'c:1',
			' 1',
			'1e3',
			'99999999999999999'
		])
			expect(lastShelf(v), String(v)).toBeNull();
		// It holds on its own output.
		expect(lastShelf(String(lastShelf('42')))).toBe(42);
	});
	it('goes first; the rest keep the library’s order', () => {
		const xs = many(5);
		expect(ids(bandOrder(xs, 4))).toEqual([4, 1, 2, 3, 5]);
		expect(ids(bandOrder(xs, 1))).toEqual([1, 2, 3, 4, 5]);
		expect(ids(bandOrder(xs, 5))).toEqual([5, 1, 2, 3, 4]);
		// None, or one deleted since: the library's order, nothing stale drawn.
		expect(ids(bandOrder(xs, null))).toEqual([1, 2, 3, 4, 5]);
		expect(ids(bandOrder(xs, 99))).toEqual([1, 2, 3, 4, 5]);
		expect(bandOrder([], 3)).toEqual([]);
		// It never changes what it is given.
		expect(ids(xs)).toEqual([1, 2, 3, 4, 5]);
	});
});

describe('the chips the band holds', () => {
	const none = new Set<number>();
	it('are every shelf up to the limit, and exactly at it', () => {
		expect(BAND_SHELVES).toBe(6);
		expect(bandChips(many(3), none)).toEqual({ chips: many(3), more: 0 });
		expect(bandChips(many(BAND_SHELVES), none)).toEqual({ chips: many(BAND_SHELVES), more: 0 });
		expect(bandChips([], none)).toEqual({ chips: [], more: 0 });
	});
	it('past it, the first ones, and the rest wait in the SHELVES sheet', () => {
		const r = bandChips(many(BAND_SHELVES + 1), none);
		expect(ids(r.chips)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(r.more).toBe(1);
		expect(bandChips(many(20), none).more).toBe(14);
	});
	it('never hide a shelf the series is on: it takes the last place not on one', () => {
		const r = bandChips(many(9), new Set([8]));
		expect(ids(r.chips)).toEqual([1, 2, 3, 4, 5, 8]);
		expect(r.more).toBe(3);
		const two = bandChips(many(9), new Set([2, 9]));
		expect(ids(two.chips)).toEqual([1, 2, 3, 4, 5, 9]);
		expect(two.more).toBe(3);
		// On more shelves past the limit than chips not on one: every one still drawn.
		const all = bandChips(many(8), new Set([1, 2, 3, 4, 5, 6, 7, 8]));
		expect(ids(all.chips).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(all.more).toBe(0);
	});
	it('count every shelf once: drawn or waiting', () => {
		for (const n of [0, 1, 5, 6, 7, 12])
			for (const on of [new Set<number>(), new Set([1]), new Set([n]), new Set([2, n - 1])]) {
				const r = bandChips(many(n), on);
				expect(r.chips.length + r.more, `${n} with ${[...on]}`).toBe(n);
				expect(new Set(ids(r.chips)).size).toBe(r.chips.length);
				for (const id of on) if (id >= 1 && id <= n) expect(ids(r.chips)).toContain(id);
			}
	});
});

describe('the chip for the rest', () => {
	it('counts them, one or many', () => {
		expect(otherShelves(1)).toBe('1 OTHER SHELF');
		expect(otherShelves(3)).toBe('3 OTHER SHELVES');
	});
});

describe('the band’s line', () => {
	it('asks, until the series is on a shelf; then says which', () => {
		const xs = [shelf(1, 'Later'), shelf(2, 'Faves')];
		expect(shelfLine(xs, new Set())).toBe('PUT ON A SHELF:');
		expect(shelfLine(xs, new Set([2]))).toBe('ON FAVES');
		expect(shelfLine(xs, new Set([1, 2]))).toBe('ON LATER, FAVES');
	});
});

describe('a kept shelf keeps its place', () => {
	const before = [shelf(1), shelf(2), shelf(3), shelf(4)];

	it('puts a kept shelf the list lost back after the nearest one still there', () => {
		expect(ids(keepPlaces([shelf(1), shelf(3), shelf(4)], before, [shelf(2)]))).toEqual([
			1, 2, 3, 4
		]);
		// The first, and two in a row, the second's anchor being the first put back.
		expect(ids(keepPlaces([shelf(3), shelf(4)], before, [shelf(1), shelf(2)]))).toEqual([
			1, 2, 3, 4
		]);
		// Its anchor gone too (and not kept): after the one ahead of that.
		expect(ids(keepPlaces([shelf(1), shelf(4)], before, [shelf(3)]))).toEqual([1, 3, 4]);
	});

	it('leaves alone what the list still has, and what is not kept', () => {
		expect(keepPlaces(before, before, [shelf(2)])).toEqual(before);
		expect(ids(keepPlaces([shelf(1), shelf(3)], before, []))).toEqual([1, 3]);
		expect(ids(keepPlaces([shelf(1), shelf(3)], before, [shelf(9)]))).toEqual([1, 3, 9]);
		// Its own answer, given back as `before`, is unchanged.
		const once = keepPlaces([shelf(1), shelf(3)], before, [shelf(2)]);
		expect(keepPlaces([shelf(1), shelf(3)], once, [shelf(2)])).toEqual(once);
	});

	it('takes a kept shelf the list never had last, with its name', () => {
		expect(keepPlaces([shelf(1)], [], [shelf(7, 'Later')])).toEqual([shelf(1), shelf(7, 'Later')]);
	});
});

describe('what a press band keeps across its run', () => {
	const all = [shelf(1), shelf(2), shelf(3)];

	it('keeps a shelf put on outside reveal once the layout loses it, taken off or not', () => {
		let k = keptShelves(null, all, [], false);
		k = keptShelves(k, all, [shelf(2)], false);
		expect(ids(keptShelves(k, [shelf(1), shelf(3)], [shelf(2)], false).list)).toEqual([1, 2, 3]);
		expect(ids(keptShelves(k, [shelf(1), shelf(3)], [], false).list)).toEqual([1, 2, 3]);
	});

	it('never keeps a shelf put on inside reveal that one other series are on, once reveal is off', () => {
		const inReveal = [counted(1, 2), counted(2, 1), counted(3, 1)];
		let k = keptShelves(null, inReveal, [], true);
		k = keptShelves(k, inReveal, [shelf(3)], true);
		expect(k.chosen).toEqual([]);
		// Reveal off, the layout without it: still on, and not drawn.
		const off = keptShelves(k, [counted(1, 2), counted(2, 1)], [shelf(3)], false);
		expect(ids(off.list)).toEqual([1, 2]);
		expect(off.chosen).toEqual([]);
		// Nor on a later drawing while it stays on.
		expect(ids(keptShelves(off, [counted(1, 2), counted(2, 1)], [shelf(3)], false).list)).toEqual([
			1, 2
		]);
	});

	it('keeps a shelf empty at a tap inside reveal once reveal is off, still on or taken off since', () => {
		const inReveal = [counted(1, 2), counted(2, 0), counted(3, 1)];
		const outside = [counted(1, 2), counted(3, 1)];
		let k = keptShelves(null, inReveal, [], true);
		k = keptShelves(k, inReveal, [shelf(2)], true);
		expect(k.chosen).toEqual([shelf(2)]);
		expect(k.inside).toEqual([]);
		// Reveal off, the layout without it (only the run's hidden series are on it): drawn last.
		const off = keptShelves(k, outside, [shelf(2)], false);
		expect(ids(off.list)).toEqual([1, 3, 2]);
		// Taken off since, inside reveal or out, it stays.
		const offInside = keptShelves(k, inReveal, [], true);
		expect(ids(keptShelves(offInside, outside, [], false).list)).toEqual([1, 3, 2]);
		expect(ids(keptShelves(off, outside, [], false).list)).toEqual([1, 3, 2]);
		// What is kept is the id and the name, not the count read at the tap.
		expect(off.list.at(-1)).toEqual(shelf(2));
		expect(off.chosen).toEqual([shelf(2)]);
	});

	it('decides at the tap: an empty shelf counted at a later drawing is still kept', () => {
		let k = keptShelves(null, [counted(1, 2), counted(2, 0)], [], true);
		k = keptShelves(k, [counted(1, 2), counted(2, 0)], [shelf(2)], true);
		// The run's end reads the layout again: the shelf now counts the run's own series.
		k = keptShelves(k, [counted(1, 2), counted(2, 1)], [shelf(2)], true);
		expect(k.chosen).toEqual([shelf(2)]);
		expect(ids(keptShelves(k, [counted(1, 2)], [shelf(2)], false).list)).toEqual([1, 2]);
	});

	it('decides at the tap: a counted shelf that later counts 0 while still on is still not kept', () => {
		let k = keptShelves(null, [counted(1, 2), counted(2, 1)], [], true);
		k = keptShelves(k, [counted(1, 2), counted(2, 1)], [shelf(2)], true);
		// The other series left it since; the chip has not been tapped again.
		k = keptShelves(k, [counted(1, 2), counted(2, 0)], [shelf(2)], true);
		expect(k.chosen).toEqual([]);
		expect(k.inside).toEqual([2]);
		expect(ids(keptShelves(k, [counted(1, 2)], [shelf(2)], false).list)).toEqual([1]);
	});

	it('decides again when a shelf is taken off and put on again', () => {
		// Counted at the first tap, empty at the second: kept.
		let k = keptShelves(null, [counted(1, 2), counted(2, 1)], [], true);
		k = keptShelves(k, [counted(1, 2), counted(2, 1)], [shelf(2)], true);
		k = keptShelves(k, [counted(1, 2), counted(2, 0)], [], true);
		k = keptShelves(k, [counted(1, 2), counted(2, 0)], [shelf(2)], true);
		expect(k.chosen).toEqual([shelf(2)]);
		expect(ids(keptShelves(k, [counted(1, 2)], [shelf(2)], false).list)).toEqual([1, 2]);
		// Counted at both: not kept.
		let n = keptShelves(null, [counted(1, 2), counted(2, 1)], [], true);
		n = keptShelves(n, [counted(1, 2), counted(2, 1)], [shelf(2)], true);
		n = keptShelves(n, [counted(1, 2), counted(2, 1)], [], true);
		n = keptShelves(n, [counted(1, 2), counted(2, 1)], [shelf(2)], true);
		expect(n.chosen).toEqual([]);
		expect(ids(keptShelves(n, [counted(1, 2)], [shelf(2)], false).list)).toEqual([1]);
	});

	it('never keeps a shelf tapped inside reveal that the layout does not name, or names with no count', () => {
		// Not named at the tap (made in another tab since the layout was read).
		let k = keptShelves(null, [counted(1, 0)], [], true);
		k = keptShelves(k, [counted(1, 0)], [shelf(5)], true);
		expect(k.chosen).toEqual([]);
		expect(ids(keptShelves(k, [counted(1, 0)], [shelf(5)], false).list)).toEqual([1]);
		// Named with no count: not known to be empty.
		let n = keptShelves(null, [shelf(1), shelf(2)], [], true);
		n = keptShelves(n, [shelf(1), shelf(2)], [shelf(2)], true);
		expect(n.chosen).toEqual([]);
		expect(ids(keptShelves(n, [shelf(1)], [shelf(2)], false).list)).toEqual([1]);
	});

	it('starts the list again from the layout’s when reveal turns off', () => {
		const inside = keptShelves(keptShelves(null, all, [], true), all, [], true);
		expect(ids(keptShelves(inside, [shelf(1)], [], false).list)).toEqual([1]);
	});

	it('keeps one taken off inside reveal and put on again outside it', () => {
		let k = keptShelves(null, all, [shelf(2)], true);
		k = keptShelves(k, all, [], true);
		k = keptShelves(k, all, [], false);
		k = keptShelves(k, all, [shelf(2)], false);
		expect(ids(keptShelves(k, [shelf(1), shelf(3)], [shelf(2)], false).list)).toEqual([1, 2, 3]);
	});

	it('keeps one put on outside reveal through a turn of reveal', () => {
		let k = keptShelves(null, all, [shelf(2)], false);
		k = keptShelves(k, all, [shelf(2)], true);
		expect(ids(keptShelves(k, [shelf(1), shelf(3)], [shelf(2)], false).list)).toEqual([1, 3, 2]);
	});
});
