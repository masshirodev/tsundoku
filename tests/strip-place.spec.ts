/**
 * src/lib/reader/strip-place.ts: the place in a page the vertical strip is
 * read at, as ten-thousandths of the page's height at the reading line, and
 * back to a scroll that puts the same point there, at any width or zoom.
 */
import { describe, expect, it } from 'vitest';
import { PLACE_SCALE, keptPlace, placeBy, placeIn } from '$lib/reader/strip-place';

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
