/**
 * The rule loose comics and a tab's plain folder share (src/lib/import/comic-places.ts;
 * doc/IMPORT-FORMATS.md, "Loose comics" and "A plain folder of comics"): the volume a name
 * or ComicInfo.xml gives, the label naming it, and the walk that places a series whose
 * numbers collide. Each importer's own cases are tests/comics-import-db.spec.ts and
 * tests/folder-plan.spec.ts. Titles are invented.
 */
import { describe, expect, it } from 'vitest';
import {
	heldPlace,
	infoVolume,
	nameVolume,
	placesHeld,
	placesOf,
	volumeLabel,
	volumesOf,
	type Placed
} from '$lib/import/comic-places';
import { positions } from '$lib/import/mihon-plan';
import { comicChapterOf } from '$lib/library/ranobe';

const row = (number: number, volume: number | null, order: number): Placed => ({
	number,
	volume,
	order
});

describe('the volume a name gives', () => {
	it.each([
		['Night Ledger v02 c011', 2],
		['Night Ledger Vol. 3 Chapter 4.cbz', 3],
		['Night Ledger, Vol. 2.5', 2.5],
		['Night Ledger volume 7', 7],
		['night ledger V10', 10],
		['Night_Ledger_v04_c001', 4],
		['Night Ledger - v01', 1],
		// In brackets it says nothing; inside a word it is no volume.
		['Night Ledger [v09] c003', null],
		['Novella 3', null],
		['Night Ledger c011', null],
		['Night Ledger (2016) c001', null]
	])('%s', (name, volume) => {
		expect(nameVolume(name)).toBe(volume);
	});
});

describe('ComicInfo’s volume', () => {
	it('counts at or above 0, never a year, the schema’s -1 or a missing one', () => {
		expect(
			[2, 0, 2.5, 2016, 1999, 1899, -1, Number.NaN, undefined].map((volume) =>
				infoVolume({ volume })
			)
		).toEqual([2, 0, 2.5, null, null, 1899, null, null, null]);
		expect(infoVolume(null)).toBeNull();
	});

	it('names a volume beside a chapter only, and the name’s wins', () => {
		const info = (volume: number, number = Number.NaN) => ({ volume, number });
		// The name's chapter: ComicInfo's volume beside it labels and walks.
		expect(volumesOf(null, info(2), true)).toEqual({ label: 2, walk: 2 });
		// ComicInfo's Number beside its Volume is that volume's chapter.
		expect(volumesOf(null, info(2, 1), false)).toEqual({ label: 2, walk: 2 });
		// A Volume with nothing to be the volume of says nothing.
		expect(volumesOf(null, info(2), false)).toEqual({ label: null, walk: null });
		// The name's volume wins, labelled only beside a chapter: ComicInfo's Volume is only
		// a fallback, so its Number never makes a volume file a chapter.
		expect(volumesOf(3, info(5, 1), false)).toEqual({ label: null, walk: 3 });
		expect(volumesOf(3, info(3, 3), false)).toEqual({ label: null, walk: 3 });
		expect(volumesOf(2, info(5), true)).toEqual({ label: 2, walk: 2 });
		expect(volumesOf(3, null, true)).toEqual({ label: 3, walk: 3 });
		expect(volumesOf(3, null, false)).toEqual({ label: null, walk: 3 });
		// A year is no volume.
		expect(volumesOf(null, info(2016, 7), false)).toEqual({ label: null, walk: null });
	});
});

describe('the label', () => {
	it('is a volume, then Ch., which Ranobe reads as the chapter', () => {
		expect(volumeLabel(2, 11)).toBe('Vol. 2 Ch. 11');
		expect(volumeLabel(1, 12.5)).toBe('Vol. 1 Ch. 12.5');
		expect(comicChapterOf(volumeLabel(2, 11))).toBe('11');
	});
});

describe('the walk', () => {
	it('keeps `positions` while no two numbers are shared, whatever the volumes', () => {
		const rows = [row(10, 1, 0), row(11, 2, 1), row(12.5, 2, 2), row(-1, null, 3)];
		expect(placesOf(rows)).toEqual(positions(rows));
		expect(placesOf(rows)).toEqual([10, 11, 12.5, 12.501]);
	});

	it('walks a collision by volume, then number, then name order', () => {
		// Name order puts volume 2 first: the volume decides.
		expect(placesOf([row(1, 2, 0), row(2, 1, 1), row(1, 1, 2)])).toEqual([3, 2, 1]);
		// One number twice in one volume: name order, the second one past the first.
		expect(placesOf([row(3, null, 1), row(3, null, 0), row(1, null, 2)])).toEqual([4, 3, 1]);
		// A file naming no volume goes after those that do.
		expect(placesOf([row(1, null, 0), row(1, 2, 1), row(1, 1, 2)])).toEqual([3, 2, 1]);
	});

	it('keeps a chapter 0 at 0', () => {
		expect(placesOf([row(0, 1, 0), row(1, 1, 1), row(1, 2, 2)])).toEqual([0, 1, 2]);
	});

	it('keeps each number that moves forward, so a file added later lands after', () => {
		expect(placesOf([row(10, 1, 0), row(11, 2, 1), row(10, 3, 2)])).toEqual([10, 11, 12]);
	});

	it('puts a file with no number last', () => {
		expect(placesOf([row(-1, null, 0), row(1, 1, 1), row(1, 2, 2)])).toEqual([3, 1, 2]);
	});
});

describe('an entry read back, for a rescan', () => {
	it.each([
		['Vol. 2 Ch. 11', 'Night Ledger v02 c011.cbz', 11, 2],
		['Vol. 1 Ch. 12.5', 'nl-a.cbz', 12.5, 1],
		// Written before a chapter kept its volume: the file says it.
		['Ch. 1', 'Night Ledger v02 c001.cbz', 1, 2],
		['Ch. 7', 'Lantern Bay Ch. 7.cbz', 7, null],
		// A volume alone is its own number, unless the file says another.
		['Vol. 3', 'The Long Ferry v03.cbz', 3, 3],
		['Vol. 1', 'nl-b v02.cbz', 1, 2],
		['Vol. 7', 'th-a.cbz', 7, 7],
		// A label that is a name has no number.
		['Wake', 'Wake.cbz', -1, null],
		['Side Story', 'Night Ledger v01 Side Story.cbz', -1, 1]
	])('%s from %s', (label, file, number, volume) => {
		expect(heldPlace(label, file)).toEqual({ number, volume });
	});

	it('walks the plan’s rows and those it no longer names as one, in name order', () => {
		// `v01 c002`'s file went: its entry keeps 2, and `v02 c001` walks past it.
		expect(
			placesHeld([
				{ label: 'Vol. 2 Ch. 1', file: 'Night Ledger v02 c001.cbz' },
				{ label: 'Vol. 1 Ch. 1', file: 'Night Ledger v01 c001.cbz' },
				{ label: 'Vol. 1 Ch. 2', file: 'Night Ledger v01 c002.cbz' }
			])
		).toEqual([3, 1, 2]);
		// Distinct numbers: the numbers, as `positions` gives them.
		expect(
			placesHeld([
				{ label: 'Vol. 2 Ch. 11', file: 'b v02 c011.cbz' },
				{ label: 'Vol. 1 Ch. 10', file: 'a v01 c010.cbz' }
			])
		).toEqual([11, 10]);
	});
});
