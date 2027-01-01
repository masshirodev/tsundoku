import { describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_MIN,
	halfOn,
	isRated,
	minLabel,
	parseRating,
	ratingBars,
	ratingText,
	readout,
	valueAt
} from '$lib/library/rating';
import { likePattern, parseSearch, searchFold, splitMatch, widePattern } from '$lib/library/search';
import {
	continueSub,
	count,
	dirLabel,
	parseDir,
	parseSeed,
	parseSort,
	percent,
	progress,
	sheetMeta,
	SORTS
} from '$lib/library/labels';
import { coverPlaceholder, hueFor } from '$lib/library/cover';
import type { ContinueItem, SeriesCard } from '$lib/library/types';

const card = (over: Partial<SeriesCard> = {}): SeriesCard => ({
	cover: null,
	id: 1,
	title: 'Drawing: Saikyou Mangaka wa Oekaki Skill de Isekai Musou Suru',
	kind: 'manga',
	rating: 4,
	favourite: true,
	hidden: false,
	newCount: 3,
	entryCount: 58,
	readCount: 41,
	hue: 30,
	indexed: true,
	addedAt: 0,
	...over
});

describe('rating', () => {
	// 0 is unrated: it draws no track at all, so it never
	// looks like a series someone rated low.
	it('draws unrated (0) with no track and a rated series with its track', () => {
		expect(ratingBars(0)).toEqual(['none', 'none', 'none', 'none', 'none']);
		expect(ratingBars(2)).toEqual(['on', 'off', 'off', 'off', 'off']);
		expect(isRated(0)).toBe(false);
		expect(isRated(1)).toBe(true);
	});

	it('fills bars up to the rating out of 10, a half the left half of a bar (1e)', () => {
		expect(ratingBars(8)).toEqual(['on', 'on', 'on', 'on', 'off']);
		expect(ratingBars(7)).toEqual(['on', 'on', 'on', 'half', 'off']);
		expect(ratingBars(1)).toEqual(['half', 'off', 'off', 'off', 'off']);
		expect(ratingBars(10)).toEqual(['on', 'on', 'on', 'on', 'on']);
	});

	it('writes a rating out as the stored number out of 10 (1f)', () => {
		expect(ratingText(7)).toBe('7 OF 10');
		expect(ratingText(0)).toBe('UNRATED');
	});

	it('parses form values 0-10, refusing rather than clamping out-of-range input', () => {
		expect(parseRating('')).toBe(0);
		expect(parseRating(null)).toBeUndefined();
		expect(parseRating('0')).toBe(0);
		expect(parseRating('7')).toBe(7);
		expect(parseRating('10')).toBe(10);
		expect(parseRating('11')).toBeUndefined();
		expect(parseRating('-1')).toBeUndefined();
		expect(parseRating('2.5')).toBeUndefined();
		expect(parseRating('four')).toBeUndefined();
	});
});

describe('the blocky slider (Ratings out of 10)', () => {
	it('snaps a finger to one of ten halves, off the left end clearing', () => {
		expect(valueAt(0.1, 500)).toBe(1);
		expect(valueAt(349, 500)).toBe(7);
		expect(valueAt(351, 500)).toBe(8);
		expect(valueAt(600, 500)).toBe(10);
		expect(valueAt(-10, 500)).toBe(0);
		// A threshold never includes unrated: off the left end is still 1.
		expect(valueAt(-10, 500, 'min')).toBe(1);
	});

	it('fills up to a rating, and from a threshold up', () => {
		expect([...Array(10).keys()].filter((i) => halfOn(i, 7))).toEqual([0, 1, 2, 3, 4, 5, 6]);
		expect([...Array(10).keys()].filter((i) => halfOn(i, 7, 'min'))).toEqual([6, 7, 8, 9]);
		expect([...Array(10).keys()].filter((i) => halfOn(i, 0, 'min'))).toEqual([]);
	});

	it('reads out the value in five steps while dragging (1b, turn 2)', () => {
		expect(readout(7)).toEqual({ num: '7', sub: '3½ OF 5' });
		expect(readout(8)).toEqual({ num: '8', sub: '4 OF 5' });
		expect(readout(0)).toEqual({ num: '0', sub: 'UNRATED' });
		expect(readout(7, 'min')).toEqual({ num: '3.5+', sub: '7–10' });
	});

	it('names a threshold in five steps, 4+ by default', () => {
		expect(minLabel(8)).toBe('4+');
		expect(minLabel(7)).toBe('3.5+');
		expect(DEFAULT_MIN).toBe(8);
	});
});

describe('search input', () => {
	it('treats the exact slash commands as commands', () => {
		expect(parseSearch('/reveal')).toEqual({ type: 'command', command: 'reveal' });
		expect(parseSearch('  /REVEAL ')).toEqual({ type: 'command', command: 'reveal' });
		expect(parseSearch('/hide')).toEqual({ type: 'command', command: 'hide' });
		expect(parseSearch('/light')).toEqual({ type: 'command', command: 'light' });
	});

	// Reveal must not be one accidental keystroke away: without the slash, or
	// with anything else around it, it is an ordinary query.
	it('does not reveal on anything but the exact command', () => {
		expect(parseSearch('reveal')).toEqual({ type: 'query', text: 'reveal' });
		expect(parseSearch('/reveal all')).toEqual({ type: 'query', text: '/reveal all' });
		expect(parseSearch('/revea')).toEqual({ type: 'query', text: '/revea' });
	});

	it('reports empty input as empty', () => {
		expect(parseSearch('   ')).toEqual({ type: 'empty' });
	});

	it('splits a title around the match without changing its casing', () => {
		expect(splitMatch('Isekai Ojisan', 'isekai')).toEqual({
			pre: '',
			mid: 'Isekai',
			post: ' Ojisan'
		});
		expect(
			splitMatch('Drawing: Saikyou Mangaka wa Oekaki Skill de Isekai Musou Suru', 'ISEKAI').mid
		).toBe('Isekai');
		expect(splitMatch('Lookism', 'isekai')).toEqual({ pre: 'Lookism', mid: '', post: '' });
	});

	// U+0130 lowers to two code units (i and a combining dot), so a mark found
	// in the lowered title is cut from the title at the same offsets.
	it('marks the match after a dotted capital I where the title has it', () => {
		expect(splitMatch('İKI KITE', 'kite')).toEqual({ pre: 'İKI ', mid: 'KITE', post: '' });
		expect(splitMatch('KİTE', 'kite')).toEqual({ pre: 'KİTE', mid: '', post: '' });
		expect(splitMatch('KİTE', 'ki')).toEqual({ pre: '', mid: 'Kİ', post: 'TE' });
	});

	// Lowered, a capital Σ at the end of a word is a final ς and σ inside one,
	// so a prefix typed in capitals folds its last Σ the way the word does not.
	it('folds a final sigma as any other, so a prefix typed in capitals still finds its word', () => {
		expect(searchFold('ΠΑΣΑ').startsWith(searchFold('ΠΑΣ'))).toBe(true);
		expect(splitMatch('ΠΑΣΑ', 'πας')).toEqual({ pre: '', mid: 'ΠΑΣ', post: 'Α' });
	});

	// Node reads its default locale once, at start, so a spec cannot become a
	// Turkish host; handing 'tr' to every case call that names no locale stands
	// in for one. There a dotless ı is I's lower case, in any string Node does
	// not take its one-byte path for, a ’ in a title being enough.
	it('folds case by no host’s locale: a Turkish host still finds KITE for kite', () => {
		const lower = String.prototype.toLocaleLowerCase;
		const upper = String.prototype.toLocaleUpperCase;
		const asTurkish = (real: typeof lower) =>
			function (this: string, locales?: Intl.LocalesArgument) {
				return real.call(this, locales ?? 'tr');
			};
		const lowering = vi
			.spyOn(String.prototype, 'toLocaleLowerCase')
			.mockImplementation(asTurkish(lower));
		const uppering = vi
			.spyOn(String.prototype, 'toLocaleUpperCase')
			.mockImplementation(asTurkish(upper));
		try {
			expect('KITE'.toLocaleLowerCase()).toBe('kıte');
			expect(searchFold('KITE').includes(searchFold('kite'))).toBe(true);
			expect(searchFold('A KITE’S WINTER').includes(searchFold('kite’s'))).toBe(true);
		} finally {
			lowering.mockRestore();
			uppering.mockRestore();
		}
		expect('KITE'.toLocaleLowerCase()).toBe('kite');
	});

	it('escapes LIKE wildcards in a query', () => {
		expect(likePattern('100%_done\\')).toBe('%100\\%\\_done\\\\%');
	});

	// The tag field's suggestions: the same escape, the text at the start.
	it('builds a prefix form by the same escape, and widens only a cased letter past ASCII', () => {
		expect(likePattern(' 100%_done\\ ', 'start')).toBe('100\\%\\_done\\\\%');
		expect(widePattern('été', 'start')).toBe('_t_%');
		expect(widePattern('café ★')).toBe('%caf_ ★%');
	});
});

describe('labels', () => {
	it('groups counts and never abbreviates them', () => {
		expect(count(1284)).toBe('1,284');
		expect(count(0)).toBe('0');
	});

	it('computes progress from entries, and zero for an empty series', () => {
		expect(percent(progress(card({ entryCount: 58, readCount: 41 })))).toBe('71%');
		expect(progress(card({ entryCount: 0, readCount: 0 }))).toBe(0);
	});

	it('describes a continue row online and offline', () => {
		const item: ContinueItem = {
			...card({ kind: 'manhwa', entryCount: 243 }),
			entryLabel: 'Ch. 214',
			lastReadAt: 0,
			resumeId: null
		};
		expect(continueSub(item)).toBe('MANHWA · Ch. 214 of 243');
		expect(continueSub(item, { cached: true })).toBe('MANHWA · Ch. 214 of 243 · CACHED');
		expect(continueSub(item, { cached: false })).toBe('MANHWA · NOT CACHED');
	});

	it('counts books in a series of books, and nothing for a single book', () => {
		const book = (entryCount: number, entryLabel: string): ContinueItem => ({
			...card({ kind: 'doujin', entryCount }),
			entryLabel,
			lastReadAt: 0,
			resumeId: null
		});
		expect(continueSub(book(4, 'Book 3'))).toBe('DOUJIN · Book 3 of 4');
		expect(continueSub(book(1, 'Book'))).toBe('DOUJIN');
		expect(continueSub(book(1, 'Book'), { cached: true })).toBe('DOUJIN · CACHED');
	});

	it('writes the sheet meta line in the design voice', () => {
		expect(sheetMeta(card())).toBe('MANGA · 58 CH · 41 READ · +3 NEW');
		expect(sheetMeta(card({ kind: 'novel', entryCount: 26, readCount: 12, newCount: 0 }))).toBe(
			'NOVEL · 26 VOL · 12 READ'
		);
	});

	it("reads RANDOM's seed as a whole number, or 1", () => {
		expect(parseSeed('4242')).toBe(4242);
		expect(parseSeed('1; DROP TABLE series')).toBe(1);
		expect(parseSeed('-3')).toBe(1);
		expect(parseSeed(null)).toBe(1);
		expect(parseSeed(String(2 ** 31))).toBe(1);
	});

	it('lists last read, then newest, then the rest, and falls back to recent', () => {
		expect(SORTS.slice(0, 2)).toEqual(['recent', 'added']);
		expect(parseSort('random')).toBe('random');
		expect(parseSort('nonsense')).toBe('recent');
		expect(parseSort(null)).toBe('recent');
	});

	it('reads a direction, else the sort’s own: titles A to Z, everything else high to low', () => {
		expect(parseDir(null, 'title')).toBe('asc');
		expect(parseDir(null, 'recent')).toBe('desc');
		expect(parseDir('asc', 'rating')).toBe('asc');
		expect(parseDir('sideways', 'added')).toBe('desc');
		expect(dirLabel('title', 'desc')).toBe('Z–A');
		expect(dirLabel('added', 'asc')).toBe('↑');
	});
});

describe('cover placeholder', () => {
	it('is tinted by the theme tokens, not by fixed colours', () => {
		const bg = coverPlaceholder(125);
		expect(bg).toContain('var(--cover-l)');
		expect(bg).toContain('var(--cover-c)');
		expect(bg).toContain(' 125)');
	});

	it('gives a title the same hue every time', () => {
		expect(hueFor('Dungeon Meshi')).toBe(hueFor('Dungeon Meshi'));
		expect(hueFor('Dungeon Meshi')).toBeGreaterThanOrEqual(0);
		expect(hueFor('Dungeon Meshi')).toBeLessThan(360);
	});
});

describe('shelf links', () => {
	it('name ALL, so it never falls through to NEW while an import band is up', async () => {
		const { shelfHref } = await import('$lib/library/links');
		expect(shelfHref(new URL('https://x/?shelf=new&sort=title'), 'all')).toBe(
			'/?shelf=all&sort=title'
		);
		expect(shelfHref(new URL('https://x/'), 'rated4')).toBe('/?shelf=rated4');
	});

	it('carry the filters to another shelf, since they narrow any shelf', async () => {
		const { shelfHref } = await import('$lib/library/links');
		const on = new URL('https://x/?shelf=c:3&min=7&fav=0&sort=title&new=shelf');
		expect(shelfHref(on, 'all')).toBe('/?shelf=all&sort=title&min=7&fav=0');
	});

	it('carry the KIND band’s kind and FORM to another shelf: the kind is remembered', async () => {
		const { shelfHref } = await import('$lib/library/links');
		const on = new URL('https://x/?shelf=c:3&kind=anime&form=series&sort=title');
		expect(shelfHref(on, 'c:4')).toBe('/?shelf=c%3A4&sort=title&kind=anime&form=series');
	});
});

describe('paging', () => {
	it('asks the next page for the same filters', async () => {
		const { pageQuery } = await import('$lib/library/paging');
		const { NO_FILTERS } = await import('$lib/library/filters');
		const q = new URLSearchParams(
			pageQuery({
				shelf: 'all',
				tag: null,
				sort: 'title',
				filters: { ...NO_FILTERS, min: 7, lang: 'ja' },
				offset: 0,
				limit: 60
			})
		);
		expect(q.get('min')).toBe('7');
		expect(q.get('lang')).toBe('ja');
	});
});

describe('/settings in search', () => {
	it('is a page, offered rather than run, and a word lands on a section', () => {
		expect(parseSearch('/settings')).toEqual({
			type: 'page',
			label: 'SETTINGS',
			href: '/settings'
		});
		expect(parseSearch('  /Settings watching ')).toEqual({
			type: 'page',
			label: 'SETTINGS · WATCHING',
			href: '/settings?section=watching'
		});
		// Without the slash it's a query, as every command.
		expect(parseSearch('settings')).toEqual({ type: 'query', text: 'settings' });
		expect(parseSearch('/settingsx').type).toBe('query');
	});
});
