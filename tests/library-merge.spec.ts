/**
 * The merge's rules (src/lib/library-file/merge.ts; doc/LIBRARY-FILE.md, "The
 * merge"), each at its edge. What the database then holds is
 * library-merge-db.spec.ts'.
 */
import { describe, expect, it } from 'vitest';
import {
	finder,
	merged,
	pair,
	ratingAfter,
	readAfter,
	type Facts,
	type Mark,
	type Progress
} from '$lib/library-file/merge';

const none: Progress = {
	readAt: null,
	unreadAt: null,
	openedAt: null,
	position: null,
	offset: null
};
const mark = (n: number, more: Partial<Mark> = {}): Mark => ({
	...none,
	url: `/ch/${n}`,
	formerUrls: [],
	file: '',
	label: `Ch. ${n}`,
	number: n,
	season: null,
	home: 'mihon:1:/a',
	...more
});
const series = (more: Partial<Facts> = {}): Facts => ({
	key: 'mihon:1:/a',
	partKeys: [],
	seasonKeys: [],
	formerKeys: [],
	title: 'A',
	addedAt: 5,
	kind: 'manga',
	rating: 0,
	favourite: false,
	shelves: [],
	marks: [],
	...more
});

describe('the same series', () => {
	const find = finder([
		{ id: 1, ...series({ key: 'a', formerKeys: ['old-a'] }) },
		{ id: 2, ...series({ key: 'show', partKeys: ['show', 'show-2'] }) },
		{ id: 3, ...series({ key: null, partKeys: ['book-1', 'book-2'] }) },
		{ id: 4, ...series({ key: null, addedAt: 77 }) },
		{ id: 5, ...series({ key: 'old-a' }) }
	]).find;
	it.each([
		['by its key', { key: 'a' }, 1],
		['by a season’s', { key: 'show-2' }, 2],
		['by a grouped book’s', { key: 'book-2' }, 3],
		['a group by any of its books', { key: null, partKeys: ['not-here', 'book-1'] }, 3],
		['its own key before one another left', { key: 'old-a' }, 5],
		['by one the file moved away from', { key: 'a-at-a-mirror', formerKeys: ['a'] }, 1],
		['not by a key nobody has', { key: 'b' }, null],
		['with no key at all, by when it was made', { key: null, addedAt: 77 }, 4],
		['and not by when alone', { key: null, addedAt: 77, kind: 'novel' }, null],
		['nor under another title', { key: null, addedAt: 77, title: 'B' }, null],
		['nor when it has a key', { key: 'b', addedAt: 77 }, null]
	] as const)('%s', (_, s, id) => {
		expect(find(series(s as Partial<Facts>))).toBe(id);
	});
	it('by a key this library moved away from, when nobody has it now', () => {
		const { find } = finder([{ id: 9, ...series({ key: 'new', formerKeys: ['old'] }) }]);
		expect(find(series({ key: 'old' }))).toBe(9);
	});
});

it('asks of a series once a key, however many of its chapters say it', () => {
	const asked: number[] = [];
	const long = Array.from({ length: 50 }, () => 'book');
	const { find, holds } = finder(
		[
			{ id: 1, ...series({ key: null, partKeys: long }) },
			{ id: 2, ...series({ key: 'book', partKeys: ['book', ...long] }) },
			{ id: 3, ...series({ key: null, partKeys: long }) },
			{ id: 4, ...series({ key: 'new', formerKeys: ['left', 'left', 'left'] }) }
		],
		(id) => {
			asked.push(id);
			return false;
		}
	);
	// Its own key first, then the books', in the order they were first seen.
	expect(holds('book')).toBe(2);
	expect(asked).toEqual([2, 1, 3]);
	asked.length = 0;
	expect(find(series({ key: null, partKeys: long }))).toBe(2);
	expect(asked).toEqual([2, 1, 3, 2]);
	asked.length = 0;
	expect(find(series({ key: 'left' }))).toBe(4);
	expect(asked).toEqual([4, 4]);
});

describe('the same chapter', () => {
	it('by address before number, whichever comes first', () => {
		const here = [mark(1, { url: '/x' }), mark(1, { url: '/y' })];
		expect(pair([mark(1, { url: '/gone' }), mark(1, { url: '/x' })], here)).toEqual([1, 0]);
	});
	it('by an address either side left', () => {
		expect(
			pair([mark(1, { url: '/new', formerUrls: ['/old'] })], [mark(9, { url: '/old' })])
		).toEqual([0]);
		expect(
			pair([mark(1, { url: '/old' })], [mark(9, { url: '/new', formerUrls: ['/old'] })])
		).toEqual([0]);
	});
	it('by its file when it has no address', () => {
		const book = (n: number) => mark(n, { url: '', file: 'a.cbz' });
		expect(pair([book(1)], [mark(4, { url: '' }), book(7)])).toEqual([1]);
	});
	it('by number within its season, its book and no other', () => {
		const one = mark(3, { url: '/p' });
		expect(pair([one], [mark(3, { url: '/q' })])).toEqual([0]);
		expect(pair([one], [mark(3, { url: '/q', season: 2 })])).toEqual([null]);
		expect(pair([one], [mark(3, { url: '/q', home: 'another' })])).toEqual([null]);
		expect(pair([one], [mark(3, { url: '/p', home: 'a mirror' })])).toEqual([null]);
		// One series at two sources, whose homes can't agree.
		expect(pair([one], [mark(3, { url: '/q', home: 'another' })], true)).toEqual([0]);
	});
	it('each one once, and one with nothing read never takes another’s', () => {
		const here = [mark(5, { url: '/h' })];
		const file = [mark(5, { url: '/a' }), mark(5, { url: '/b', readAt: 3 })];
		expect(pair(file, here)).toEqual([null, 0]);
		expect(pair(file.slice(1), here)).toEqual([0]);
	});
});

describe('reading only moves forward', () => {
	const after = (h: Partial<Progress>, f: Partial<Progress>) =>
		readAfter({ ...none, ...h }, { ...none, ...f });
	it('read in the file is read here, and read here stays', () => {
		expect(after({}, { readAt: 9 })).toEqual({ now: { ...none, readAt: 9 }, moved: true });
		expect(after({ readAt: 5 }, { readAt: 9 })).toEqual({
			now: { ...none, readAt: 5 },
			moved: false
		});
		expect(after({ readAt: 5 }, {})).toEqual({ now: { ...none, readAt: 5 }, moved: false });
	});
	it('marked unread here after the file’s reading stays unread; before it, it is read', () => {
		expect(after({ unreadAt: 10 }, { readAt: 10 }).moved).toBe(false);
		expect(after({ unreadAt: 10 }, { readAt: 9, openedAt: 9, position: 40 })).toEqual({
			now: { ...none, unreadAt: 10 },
			moved: false
		});
		expect(after({ unreadAt: 10 }, { readAt: 11 })).toEqual({
			now: { ...none, readAt: 11 },
			moved: true
		});
	});
	it('unread in the file takes nothing back', () => {
		expect(after({ readAt: 5, position: 20 }, { unreadAt: 99 }).now).toEqual({
			...none,
			readAt: 5,
			position: 20
		});
	});
	it('takes the further place inside a chapter, not the later', () => {
		const here = { openedAt: 50, position: 10, offset: 3 };
		expect(after(here, { openedAt: 90, position: 4 })).toEqual({
			now: { ...none, openedAt: 90, position: 10, offset: 3 },
			moved: false
		});
		expect(after(here, { openedAt: 20, position: 11, offset: null })).toEqual({
			now: { ...none, openedAt: 50, position: 11, offset: null },
			moved: true
		});
		expect(after(here, { openedAt: 20, position: 10, offset: 4 }).moved).toBe(true);
		expect(after(here, { openedAt: 20, position: 10, offset: 3 }).moved).toBe(false);
	});
	it('a second time changes nothing', () => {
		const values = [null, 5, 10];
		let n = 0;
		for (const readAt of values)
			for (const unreadAt of values)
				for (const openedAt of values)
					for (const position of values)
						for (const r of values)
							for (const u of values)
								for (const o of values)
									for (const p of values) {
										const file = { readAt: r, unreadAt: u, openedAt: o, position: p, offset: null };
										const here = { readAt, unreadAt, openedAt, position, offset: null };
										const once = readAfter(here, file);
										expect(readAfter(once.now, file)).toEqual({ now: once.now, moved: false });
										// And never back.
										if (readAt !== null) expect(once.now.readAt).toBe(readAt);
										expect(once.now.position ?? -1).toBeGreaterThanOrEqual(position ?? -1);
										n++;
									}
		expect(n).toBe(3 ** 8);
	});
});

describe('a series', () => {
	const read = (...n: number[]) => n.map((x) => mark(x, { readAt: 3 }));
	const unread = (...n: number[]) => n.map((x) => mark(x));
	it('is new, moves, stays or is the same', () => {
		const at = (f: Mark[], h: Mark[] | null) => {
			const v = merged(series({ marks: f }), h && series({ marks: h }));
			return [v.what, v.here, v.file, v.after];
		};
		expect(at(read(1, 2), null)).toEqual(['new', null, 'Ch. 2', 'Ch. 2']);
		expect(at(read(1, 2), [...read(1), ...unread(2)])).toEqual([
			'moves',
			'Ch. 1',
			'Ch. 2',
			'Ch. 2'
		]);
		expect(at([...read(1), ...unread(2)], read(1, 2))).toEqual([
			'stays',
			'Ch. 2',
			'Ch. 1',
			'Ch. 2'
		]);
		expect(at(read(1), read(1))).toEqual(['same', 'Ch. 1', 'Ch. 1', 'Ch. 1']);
		// Further on both sides, in different chapters: it moves.
		expect(at([...read(1), ...unread(2)], [...unread(1), ...read(2)])[0]).toBe('moves');
		// Read in a chapter never listed here.
		expect(at(read(7), unread(1))).toEqual(['moves', null, 'Ch. 7', 'Ch. 7']);
	});
	it('orders a chapter only the file has by its season here, and its own furthest by the file’s', () => {
		const here = series({
			marks: [
				mark(1, { season: 1, label: 'S1 E1 here' }),
				mark(1, { season: 2, label: 'S2 E1 here', home: 'mihon:1:/z', url: '/z/1', readAt: 3 })
			]
		});
		// The file's season 2 is season 1 here, and its episode 3 nobody here has; its
		// season 1 of another key, read to episode 5, stays 1.
		const file = series({
			marks: [
				mark(3, { season: 2, label: 'S2 E3 there', url: '/ch/3', readAt: 4 }),
				mark(5, { season: 1, label: 'S1 E5 there', home: 'mihon:1:/y', url: '/y/5', readAt: 4 })
			]
		});
		const v = (seasons?: (number | null)[]) => {
			const d = merged(file, here, { pairs: [null, null], seasons });
			return [d.what, d.file, d.after];
		};
		expect(v([1, 1])).toEqual(['moves', 'S2 E3 there', 'S2 E1 here']);
		expect(v()).toEqual(['moves', 'S2 E3 there', 'S2 E3 there']);
	});
	it('keeps its rating, takes one it has none of, and the file’s when ticked', () => {
		expect([
			ratingAfter(8, 6),
			ratingAfter(0, 6),
			ratingAfter(8, 6, true),
			ratingAfter(8, 0, true)
		]).toEqual([8, 6, 6, 8]);
		const v = (h: number, f: number) => merged(series({ rating: f }), series({ rating: h }));
		expect([v(8, 6).ratingsDiffer, v(8, 8).ratingsDiffer, v(0, 6).ratingsDiffer]).toEqual([
			true,
			false,
			false
		]);
		expect([v(0, 6).ratingTaken, v(0, 0).ratingTaken]).toEqual([true, false]);
	});
	it('is FAV when either is, and on the shelves of both', () => {
		const v = merged(
			series({ favourite: true, shelves: ['READING', 'Commute'] }),
			series({ shelves: ['Reading', 'Home'] })
		);
		expect(v).toMatchObject({ favourite: true, favouriteGained: true, shelvesGained: ['Commute'] });
		expect(merged(series(), series({ favourite: true })).favourite).toBe(true);
	});
});
