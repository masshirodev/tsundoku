import { describe, expect, it, vi } from 'vitest';

// back.ts imports `goto` for the link's fallback; the rules below never call it.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const { KEEP, backWords, behind, emptyNotes, entryIsArriving, noted, parseNotes, stepsBack } =
	await import('$lib/back');
type Notes = ReturnType<typeof emptyNotes>;

/**
 * A screen's ← goes back the way the browser's back does (doc/NAVIGATION.md,
 * "How a back link decides"): the pure rules over SvelteKit's history index
 * and the tab's notes. The DOM half (the click, the words) is walked by
 * tests/back-link-flow.e2e.ts and tests/browse-back-walk.e2e.ts.
 */

const at = (path: string) => `http://app.test${path}`;
/** A whole page load the app sent here (a tag page, a redirect), noted at `i`. */
const load = (n: Notes, i: number, path: string, fromApp = true) =>
	noted(n, i, at(path), { kind: 'load', fromApp });
/** A navigation inside the running page, from `lastHere`. */
const move = (n: Notes, i: number, path: string, lastHere: number | null) =>
	noted(n, i, at(path), { kind: 'move', lastHere });

describe('what is behind an entry', () => {
	it('is the entry before it, for a navigation inside the page', () => {
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/series/1', 100);
		n = move(n, 102, '/read/5', 101);
		expect(behind(102, n)).toEqual({ index: 101, href: at('/series/1') });
		expect(behind(101, n)).toEqual({ index: 100, href: at('/') });
	});

	it('is nothing at the start of the tab, a bookmark or a new tab', () => {
		const n = load(emptyNotes(), 100, '/series/1', false);
		expect(behind(100, n)).toBeNull();
		expect(behind(100, emptyNotes())).toBeNull();
		expect(behind(null, n)).toBeNull();
	});

	it('across a whole page load the app sent, is the last entry the tab noted', () => {
		// SvelteKit starts a loaded page's index at Date.now(), not at the last plus one.
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/downloads/source/x', 100);
		const tag = 1_795_879_170_410;
		n = load(n, tag, '/browse/100?tab=filtered');
		expect(behind(tag, n)).toEqual({ index: 101, href: at('/downloads/source/x') });
		// And on from there, one step at a time, back past the gap.
		n = move(n, tag + 1, '/browse/100', tag);
		expect(behind(tag + 1, n)?.index).toBe(tag);
		expect(behind(behind(tag + 1, n)!.index, n)?.index).toBe(101);
	});

	it('across a whole load from elsewhere (another site, a typed address), is nothing', () => {
		let n = load(emptyNotes(), 100, '/');
		n = load(n, 1_795_879_170_410, '/browse/100', false);
		expect(behind(1_795_879_170_410, n)).toBeNull();
	});

	it('a reload, or a return to a loaded page, keeps what was behind it', () => {
		let n = load(emptyNotes(), 100, '/');
		const tag = 1_795_879_170_410;
		n = load(n, tag, '/browse/100');
		n = move(n, tag + 1, '/browse/100?tab=popular', tag);
		// Back into the tag page's document: the browser loads it again, its index kept.
		n = load(n, tag, '/browse/100', false);
		expect(behind(tag, n)?.index).toBe(100);
		// A reload of it, whatever its referrer says: the same.
		n = load(n, tag, '/browse/100', true);
		expect(behind(tag, n)?.index).toBe(100);
	});

	it('a whole load older than the last note (a return to a page whose note was dropped) claims nothing', () => {
		let n = load(emptyNotes(), 500, '/');
		n = load(n, 400, '/series/1');
		expect(behind(400, n)).toBeNull();
	});

	it('a replace or a step through history keeps the entry’s own predecessor', () => {
		let n = load(emptyNotes(), 100, '/');
		const tag = 1_795_879_170_410;
		n = load(n, tag, '/browse/100');
		// A replace on the loaded entry (a fallback, a reader's ?p=): the same index.
		n = move(n, tag, '/browse/100?p=2', tag);
		expect(behind(tag, n)?.index).toBe(100);
		n = move(n, tag + 1, '/x', tag);
		// Back to it by popstate.
		n = move(n, tag, '/browse/100?p=2', tag + 1);
		expect(behind(tag, n)?.index).toBe(100);
	});

	it('a push over an index a dropped branch had noted is the entry before it, never the old one’s', () => {
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/a', 100);
		// A stale note at 102 that said a whole load came from elsewhere.
		n = { ...n, at: { ...n.at, 102: { href: at('/gone'), prev: 7 } } };
		n = move(n, 102, '/b', 101);
		expect(behind(102, n)).toEqual({ index: 101, href: at('/a') });
	});
});

describe('which notes are kept', () => {
	it('only the entries this one can walk back to: ahead and dropped branches go', () => {
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/a', 100);
		n = move(n, 102, '/b', 101);
		// Back to 101 by popstate: 102 is ahead of it.
		n = move(n, 101, '/a', 102);
		expect(Object.keys(n.at).map(Number)).toEqual([100, 101]);
		expect(n.last).toBe(101);
	});

	it('a loaded page keeps the chain behind it, across the gap', () => {
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/a', 100);
		n = load(n, 9_000, '/browse/1');
		expect(Object.keys(n.at).map(Number)).toEqual([100, 101, 9_000]);
	});

	it(`past KEEP (${KEEP}) entries behind, the oldest are dropped, and the walk ends there`, () => {
		let n = load(emptyNotes(), 0, '/');
		for (let i = 1; i <= KEEP + 5; i++) n = move(n, i, `/s/${i}`, i - 1);
		const kept = Object.keys(n.at).map(Number);
		expect(kept).toHaveLength(KEEP + 1);
		expect(Math.min(...kept)).toBe(5);
		expect(behind(5, n)).toBeNull();
		expect(behind(6, n)?.index).toBe(5);
	});

	it('reads an older tab’s bare map of index to address, and anything else as nothing', () => {
		const old = parseNotes(JSON.stringify({ 4: at('/'), 5: at('/series/1') }));
		expect(behind(5, old)).toEqual({ index: 4, href: at('/') });
		expect(old.last).toBeNull();
		expect(parseNotes(null)).toEqual(emptyNotes());
		expect(parseNotes('not json')).toEqual(emptyNotes());
		expect(parseNotes('[1]').at).toEqual({});
		const round = load(emptyNotes(), 3, '/');
		expect(parseNotes(JSON.stringify(round))).toEqual(round);
	});
});

describe('what a back link says', () => {
	const link = new URL(at('/'));
	it('its name when the step lands on the screen it names, whatever that screen’s query', () => {
		expect(backWords(link, at('/?shelf=3&kind=manga'))).toBe('named');
		expect(backWords(new URL(at('/series/4')), at('/series/4?book=2'))).toBe('named');
	});
	it('BACK when the step lands on another screen', () => {
		expect(backWords(link, at('/read/9'))).toBe('back');
		// A source's list and its tag search share a path; the preview is another screen.
		expect(backWords(new URL(at('/downloads/source/x?from=%2Fbrowse%2F1')), at('/browse/1'))).toBe(
			'back'
		);
		expect(backWords(link, 'http://elsewhere.test/')).toBe('back');
	});
	it('its name with nothing behind, since it then opens that screen itself', () => {
		expect(backWords(link, null)).toBe('named');
	});
});

describe('leaving a screen an action ended', () => {
	it('goes back over the deleted series’ reader to the screen it names, across a loaded page too', () => {
		let n = load(emptyNotes(), 100, '/');
		n = move(n, 101, '/read/5', 100);
		n = load(n, 9_000, '/series/1');
		expect(stepsBack(9_000, n, new URL(at('/')))).toBe(2);
		expect(stepsBack(9_000, n, new URL(at('/read/5')))).toBe(1);
		expect(stepsBack(9_000, n, new URL(at('/history')))).toBeNull();
		expect(stepsBack(100, n, new URL(at('/')))).toBeNull();
	});

	it('a source’s path is matched without its query: the nearest of its list and its tag search', () => {
		// Opened from the catalog, to a tag search and back by its ←: the search
		// is ahead of the series, never behind it, so DELETE lands on the list.
		let n = load(emptyNotes(), 100, '/browse/1');
		n = move(n, 101, '/series/4?from=%2Fbrowse%2F1', 100);
		n = move(n, 102, '/browse/1?q=Romance&from=%2Fseries%2F4', 101);
		n = move(n, 101, '/series/4?from=%2Fbrowse%2F1', 102);
		expect(stepsBack(101, n, new URL(at('/browse/1')))).toBe(1);
		expect(behind(101, n)?.href).toBe(at('/browse/1'));
		// Opened from the tag search (its in-library tile): the search is the
		// screen it came from, and its address names the same path.
		n = move(n, 102, '/browse/1?q=Romance&from=%2Fseries%2F4', 101);
		n = move(n, 103, '/series/7?from=%2Fbrowse%2F1%3Fq%3DRomance', 102);
		expect(stepsBack(103, n, new URL(at('/browse/1?q=Romance')))).toBe(1);
		expect(stepsBack(103, n, new URL(at('/browse/1')))).toBe(1);
	});
});

describe('a navigation still on its way', () => {
	it('a tap or a link has no entry of its own yet: the window still shows the screen being left', () => {
		expect(entryIsArriving('/?shelf=all', '/?shelf=all')).toBe(false);
		expect(entryIsArriving('/duplicates', '/duplicates')).toBe(false);
	});
	it('a back or forward trip is on its own entry already: the window shows where it goes', () => {
		expect(entryIsArriving('/series/1', '/duplicates')).toBe(true);
		expect(entryIsArriving('/series/1', '/')).toBe(true);
		// The same screen with another query is another entry too.
		expect(entryIsArriving('/?shelf=3', '/?shelf=all')).toBe(true);
	});
});
