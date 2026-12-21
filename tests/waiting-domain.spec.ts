import { describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	askedLine,
	destinationOf,
	engineDownLine,
	engineStarting,
	engineStartingLine,
	fillOf,
	nextChangeIn,
	phaseAt,
	stalledLine
} from '$lib/waiting';

describe('phaseAt', () => {
	it('follows the design’s scale: pressed, line at 150 ms, outline at 1 s, stalled at 10 s', () => {
		expect(phaseAt(null)).toBe('idle');
		expect(phaseAt(0)).toBe('pressed');
		expect(phaseAt(149)).toBe('pressed');
		expect(phaseAt(150)).toBe('line');
		expect(phaseAt(999)).toBe('line');
		expect(phaseAt(1000)).toBe('outline');
		expect(phaseAt(9999)).toBe('outline');
		expect(phaseAt(10_000)).toBe('stalled');
	});

	it('wakes exactly when the phase changes, then once a second while stalled', () => {
		expect(nextChangeIn(0)).toBe(150);
		expect(nextChangeIn(400)).toBe(600);
		expect(nextChangeIn(5000)).toBe(5000);
		expect(nextChangeIn(12_000)).toBe(1000);
	});
});

describe('fillOf', () => {
	it('moves only with bytes that arrived, and never without a length', () => {
		expect(fillOf(0, 1000)).toBe(0);
		expect(fillOf(250, 1000)).toBe(0.25);
		expect(fillOf(2000, 1000)).toBe(1);
		expect(fillOf(500, 0)).toBe(0);
	});
});

describe('destinationOf', () => {
	const u = (s: string) => new URL(s, 'https://x');
	it('tells the screens that wait differently apart', () => {
		expect(destinationOf(u('/series/42?from=all'), '/series/[id]')).toEqual({
			kind: 'series',
			id: 42
		});
		expect(destinationOf(u('/?shelf=all'), '/')).toEqual({ kind: 'library' });
		expect(destinationOf(u('/?tag=artist:Seo%20Haram'), '/')).toEqual({
			kind: 'person',
			tag: 'artist:Seo Haram'
		});
		expect(destinationOf(u('/history'), '/history')).toEqual({ kind: 'history' });
		expect(destinationOf(u('/search?q=x'), '/search')).toEqual({ kind: 'search' });
		expect(destinationOf(u('/read/1'), '/read/[entry]')).toEqual({ kind: 'other' });
	});

	it('says how long it has been asking', () => {
		expect(askedLine(12_400)).toBe('ASKED 12 S AGO · STILL ASKING');
		// The web edition has no workstation: its server is the reader's own tab.
		expect(stalledLine(false)).toBe('○ WORKSTATION NOT ANSWERING');
		expect(stalledLine(true)).toBe('○ STILL WORKING ON IT');
	});

	it('names where the extension engine runs, which is the edition’s (c1152)', () => {
		expect(engineDownLine(false)).toBe('○ NOT ANSWERING · THE EXTENSION ENGINE ON THE WORKSTATION');
		// The web edition's engine runs in the reader's own tab: no workstation.
		expect(engineDownLine(true)).toBe('○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB');
	});

	it('says which step an engine starting is on, and how long it has been', () => {
		expect(engineStartingLine(1, 4_000)).toBe(
			'1 OF 3 · LOADING THE ENGINE · 4 S SO FAR · ABOUT 20 S EACH VISIT'
		);
		expect(engineStartingLine(2, 14_900)).toBe(
			"2 OF 3 · THE EXTENSION'S CLASSES · 14 S SO FAR · ABOUT 20 S EACH VISIT"
		);
		expect(engineStartingLine(3, 19_000)).toBe(
			'3 OF 3 · THE FIRST CALL · 19 S SO FAR · ABOUT 20 S EACH VISIT'
		);
		// Another tab's clock a moment behind this one's never counts below nothing.
		expect(engineStartingLine(1, -300)).toContain(' · 0 S SO FAR · ');
	});

	it('says it in Portuguese too, the language of the call', () => {
		overwriteGetLocale(() => 'pt-BR');
		try {
			expect(engineStarting()).toBe('O MOTOR ESTÁ INICIANDO NESTA ABA');
			expect(engineStartingLine(2, 14_900)).toBe(
				'2 DE 3 · AS CLASSES DA EXTENSÃO · 14 S ATÉ AGORA · CERCA DE 20 S A CADA VISITA'
			);
		} finally {
			overwriteGetLocale(() => 'en');
		}
	});
});
