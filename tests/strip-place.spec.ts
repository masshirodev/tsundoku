/**
 * src/lib/reader/strip-place.ts: the place in a page the vertical strip is
 * read at, as ten-thousandths of the page's height at the reading line, and
 * back to a scroll that puts the same point there, at any width or zoom.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
	PLACE_SCALE,
	keptPlace,
	placeBy,
	placeIn,
	placeOnPage,
	storedPlace
} from '$lib/reader/strip-place';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const lib = await import('$lib/server/library');
const series = await import('$lib/server/series');

describe('the place in a page, at the reading line', () => {
	it('is how far down the page the line falls, in ten-thousandths', () => {
		// A page 3,000 px tall whose top is 1,000 px above the screen; the line at 600.
		expect(placeIn(-1000, 3000, 600)).toBe(5333);
		expect(placeIn(600, 3000, 600)).toBe(0);
	});

	it('round-trips: the same point comes back to the line, at the width it was left at or another', () => {
		const line = 590;
		const left = placeIn(-2400, 4000, line)!;
		// Opened again with the page's top at the screen's top: the scroll that brings it back.
		const top = 0;
		expect(top + (left / PLACE_SCALE) * 4000 - placeBy(top, 4000, line, left)).toBe(line);
		// Narrower now, the page half as tall: the same point of the page, not the same pixels.
		const by = placeBy(top, 2000, line, left);
		const after = placeIn(top - by, 2000, line)!;
		expect(Math.abs(after - left)).toBeLessThanOrEqual(1);
		expect(after / PLACE_SCALE).toBeCloseTo(2990 / 4000, 3);
	});

	it('keeps the line inside the page: above it is the top, below it the last ten-thousandth', () => {
		expect(placeIn(800, 3000, 600)).toBe(0);
		expect(placeIn(-5000, 3000, 600)).toBe(PLACE_SCALE - 1);
	});

	it('has no place in a page with no height, or a measure that is no number', () => {
		expect(placeIn(0, 0, 600)).toBeNull();
		expect(placeIn(0, -10, 600)).toBeNull();
		expect(placeIn(Number.NaN, 3000, 600)).toBeNull();
	});
});

describe('a place read back, from the server or the URL', () => {
	it('takes a whole number of ten-thousandths, as a number or as the URL writes it', () => {
		expect(keptPlace(0)).toBe(0);
		expect(keptPlace(4213)).toBe(4213);
		expect(keptPlace('4213')).toBe(4213);
		expect(keptPlace('0')).toBe(0);
	});

	it('takes nothing else: none is the page top, as an old record opens', () => {
		for (const raw of [
			null,
			undefined,
			'',
			'x',
			'42.5',
			'-1',
			'10000',
			10_000,
			-1,
			0.5,
			'1e3',
			12_345
		])
			expect(keptPlace(raw), String(raw)).toBeNull();
	});
});

describe('a place as the server stores it, with its page', () => {
	it('round-trips through the page it was measured on, every place of every page', () => {
		for (const page of [0, 1, 2, 37, 1999])
			for (const place of [0, 1, 4213, PLACE_SCALE - 1])
				expect(placeOnPage(storedPlace(page, place), page), `${page}:${place}`).toBe(place);
		// Page 0's is the bare place.
		expect(storedPlace(0, 4213)).toBe(4213);
	});

	it('gives none for any other page: a page moved by another writer opens at its top', () => {
		const left = storedPlace(2, 7000);
		for (const page of [0, 1, 3, 8, 20]) expect(placeOnPage(left, page), String(page)).toBeNull();
	});

	it('gives none for what is no stored place', () => {
		for (const raw of [null, undefined, '27000', -1, 2.5, Number.NaN, 2 ** 60])
			expect(placeOnPage(raw, 2), String(raw)).toBeNull();
		expect(placeOnPage(storedPlace(2, 7000), -1)).toBeNull();
		expect(placeOnPage(storedPlace(2, 7000), 2.5)).toBeNull();
	});
});

describe('a place left on a page, read back from the database', () => {
	let seriesId = 0;
	let entryId = 0;
	const saved = () =>
		getDb()
			.prepare(`SELECT last_position AS page, last_offset AS offset FROM entries WHERE id = ?`)
			.get(entryId) as { page: number | null; offset: number | null };
	// What the reader's loader reads: the place for the page the entry resumes at.
	const resumed = () => {
		const { page, offset } = saved();
		return page === null ? null : placeOnPage(offset, page);
	};

	beforeAll(() => {
		seedSample(getDb(), Date.UTC(2026, 8, 22));
		seriesId = lib.listSeries({ reveal: true }).find((s) => s.title === 'Lookism')!.id;
		entryId = series.seriesPage(seriesId, true)!.entries.find((e) => e.readAt === null)!.id;
		// The strip's settle, seven tenths down page 3, as ImageReader sends it.
		series.recordReading({
			seriesId,
			entryId,
			kind: 'page',
			page: 2,
			offset: storedPlace(2, 7000),
			durationMs: 1000,
			now: Date.UTC(2030, 0, 1)
		});
	});

	it('is the place on the page it was left on', () => {
		expect(saved()).toEqual({ page: 2, offset: storedPlace(2, 7000) });
		expect(resumed()).toBe(7000);
	});

	it('is none on a row whose page a writer moved before the writers cleared the place', () => {
		// Such a row keeps the old value (doc/READING-LOG.md, "The place beside
		// the page"): an import of newer progress, a duplicate's merge or a book's
		// UNFOLD that ran before they cleared `last_offset` with the page.
		getDb().prepare(`UPDATE entries SET last_position = 8 WHERE id = ?`).run(entryId);
		expect(saved()).toEqual({ page: 8, offset: storedPlace(2, 7000) });
		expect(resumed()).toBeNull();
	});
});
