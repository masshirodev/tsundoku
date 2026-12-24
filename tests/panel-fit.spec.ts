import { describe, expect, it } from 'vitest';
import { roomOf } from '../src/lib/panel-fit';

/**
 * The open item's room beside its column (src/lib/panel-fit.ts): from where
 * it starts to whichever ends first, the column or the window above a failed
 * save's stack. The wiring (a band coming or going re-measures the panel) is
 * tests/save-band-flow.e2e.ts', on a desktop.
 */
describe('roomOf', () => {
	const at = { top: 64, stays: 64, innerHeight: 900 };

	it('ends at the window when the column runs past it', () => {
		expect(roomOf({ ...at, bottom: 4000, band: 0 })).toBe(836);
	});

	it('ends at the column when the column ends first', () => {
		expect(roomOf({ ...at, bottom: 600, band: 0 })).toBe(536);
	});

	it('ends on a band when the column runs past the window', () => {
		expect(roomOf({ ...at, bottom: 4000, band: 76 })).toBe(760);
	});

	it('takes nothing more off a column that already ends above the band', () => {
		// The page keeps the stack's room under the column, so its end is the band's top already.
		expect(roomOf({ ...at, bottom: 824 - 40, band: 76 })).toBe(720);
		expect(roomOf({ ...at, bottom: 500, band: 300 })).toBe(436);
	});

	it('starts where the panel sticks once the column has scrolled above it', () => {
		expect(roomOf({ ...at, top: -1200, bottom: 4000, band: 0 })).toBe(836);
		expect(roomOf({ ...at, top: 120, bottom: 4000, band: 0 })).toBe(780);
	});

	it('is never below 0', () => {
		expect(roomOf({ ...at, bottom: 40, band: 0 })).toBe(0);
		expect(roomOf({ ...at, bottom: 4000, band: 900 })).toBe(0);
	});
});
