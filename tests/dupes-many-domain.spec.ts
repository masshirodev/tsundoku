import { describe, expect, it } from 'vitest';
import type { Copy, PageRow } from '$lib/library/dupes';
import { confidence, kindOf, pairKey, pick } from '$lib/library/dupes';
import {
	batchRefusal,
	goesWith,
	leftOver,
	looksOf,
	manyRows,
	pagesToLook,
	reasonOf,
	takesOver,
	type ReviewPair
} from '$lib/library/dupes-many';

/** Duplicates, many at once (doc/DUPLICATE-BOOKS.md, "Many at once"): the rows and what may go. */
const copy = (entryId: number, over: Partial<Copy> = {}): Copy => ({
	entryId,
	seriesId: entryId + 1000,
	title: `Book ${entryId}`,
	site: 'hentoid',
	language: 'english',
	pages: 10,
	width: 1000,
	height: 1450,
	addedAt: Date.UTC(2025, 0, entryId),
	rating: 0,
	favourite: false,
	read: null,
	shelves: [],
	series: null,
	work: null,
	hidden: false,
	...over
});
const lined = (a: Copy, b: Copy, matched = Math.min(a.pages, b.pages)): PageRow[] => [
	...Array.from({ length: matched }, (_, i) => ({ a: i + 1, b: i + 1 })),
	...Array.from({ length: a.pages - matched }, (_, i) => ({ a: matched + i + 1, b: null })),
	...Array.from({ length: b.pages - matched }, (_, i) => ({ a: null, b: matched + i + 1 }))
];
const pair = (x: Copy, y: Copy, o: { matched?: number; keep?: Copy; folded?: boolean } = {}) => {
	const [a, b] = x.entryId < y.entryId ? [x, y] : [y, x];
	const rows = lined(a, b, o.matched);
	const p = pick(a, b, rows);
	return {
		key: pairKey(a.entryId, b.entryId),
		kind: kindOf(a, b),
		conf: confidence(a, b),
		a,
		b,
		rows,
		pick: o.keep ? { ...p, keep: o.keep === a ? 'a' : 'b' } : p,
		folded: o.folded ? { side: 'a', codes: ['EN', 'JA'] } : null
	} satisfies ReviewPair;
};
const series = (id: number) => ({ id, title: `Series ${id}`, position: 1 });

describe('the rows', () => {
	it('is a row for a likely pair, the pick staying', () => {
		const [a, b] = [copy(1), copy(2, { width: 2000, height: 2900 })];
		const [row] = manyRows([pair(a, b)]);
		expect(row).toMatchObject({ id: '1-2', stay: 2, known: true });
		expect(goesWith(row, 2).map((c) => c.entryId)).toEqual([1]);
	});

	it('leaves out what needs its own look', () => {
		const rows = manyRows([
			pair(copy(1), copy(2, { language: 'japanese' })),
			pair(copy(3), copy(4, { pages: 40 })),
			pair(copy(5, { series: series(1) }), copy(6, { series: series(2) })),
			pair(copy(7), copy(8), { folded: true })
		]);
		expect(rows).toEqual([]);
	});

	it('says which rows have a language not known', () => {
		const rows = manyRows([pair(copy(1), copy(2, { language: '' })), pair(copy(3), copy(4))]);
		expect(rows.map((r) => [r.id, r.known])).toEqual([
			['1-2', false],
			['3-4', true]
		]);
	});

	it('puts the least alike first', () => {
		const rows = manyRows([pair(copy(1), copy(2)), pair(copy(3), copy(4), { matched: 6 })]);
		expect(rows.map((r) => r.id)).toEqual(['3-4', '1-2']);
	});

	it('is one row for three copies, the winner against both staying', () => {
		const [a, b, c] = [copy(1), copy(2, { width: 2000, height: 2900 }), copy(3)];
		const rows = manyRows([pair(a, b), pair(b, c), pair(a, c)]);
		expect(rows).toHaveLength(1);
		expect(rows[0].stay).toBe(2);
		expect(
			goesWith(rows[0], 2)
				.map((x) => x.entryId)
				.sort()
		).toEqual([1, 3]);
	});

	it('asks which stays when no copy wins against both others', () => {
		const [a, b, c] = [copy(1), copy(2), copy(3)];
		const rows = manyRows([
			pair(a, b, { keep: a }),
			pair(b, c, { keep: b }),
			pair(a, c, { keep: c })
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0].stay).toBeNull();
		expect(reasonOf(rows[0], null)).toMatchObject({
			by: 'choose',
			rule: null
		});
	});

	it('lets a copy go only when it is likely the same as the one that stays', () => {
		// 1 and 3 are both alike with 2, not with each other.
		const [a, b, c] = [copy(1), copy(2), copy(3)];
		const rows = manyRows([pair(a, b, { keep: a }), pair(b, c, { keep: b })]);
		expect(rows.map((r) => r.id)).toEqual(['1-2']);
		const all = manyRows([pair(a, b, { keep: b }), pair(b, c, { keep: b })]);
		expect(all[0].id).toBe('1-2-3');
		// The reader keeps 1 instead: 3 was never compared with it, and stays.
		expect(goesWith(all[0], 1).map((x) => x.entryId)).toEqual([2]);
	});

	it('never puts two languages in one row through a copy that says none', () => {
		const [none, en, ja] = [
			copy(1, { language: '', width: 2000, height: 2900 }),
			copy(2),
			copy(3, { language: 'japanese' })
		];
		const rows = manyRows([pair(none, en), pair(none, ja), pair(en, ja)]);
		expect(rows).toHaveLength(1);
		expect(rows[0].copies).toHaveLength(2);
	});

	it('never puts copies of two series in one row', () => {
		const [single, one, two] = [
			copy(1, { width: 2000, height: 2900 }),
			copy(2, { series: series(1) }),
			copy(3, { series: series(2) })
		];
		const rows = manyRows([pair(single, one), pair(single, two)]);
		expect(rows).toHaveLength(1);
		expect(rows[0].copies.filter((c) => c.series)).toHaveLength(1);
	});

	it('has no row for a copy already going', () => {
		expect(manyRows([pair(copy(1), copy(2))], new Set([2]))).toEqual([]);
	});

	it('has a copy in one row at most, whatever the pairs', () => {
		// A made-up tangle, the same each run.
		let seed = 7;
		const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const copies = Array.from({ length: 40 }, (_, i) =>
			copy(i + 1, {
				language: ['', 'english', 'japanese'][next(3)],
				series: next(4) ? null : series(next(5) + 1)
			})
		);
		const pairs: ReviewPair[] = [];
		for (let i = 0; i < 40; i++)
			for (let j = i + 1; j < 40; j++) if (next(8) === 0) pairs.push(pair(copies[i], copies[j]));
		const rows = manyRows(pairs);
		const ids = rows.flatMap((r) => r.copies.map((c) => c.entryId));
		expect(rows.length).toBeGreaterThan(3);
		expect(new Set(ids).size).toBe(ids.length);
		for (const r of rows)
			for (const c of r.copies) {
				const goes = goesWith(r, c.entryId).map((x) => x.entryId);
				if (goes.length)
					expect(batchRefusal({ stay: c.entryId, goes }, pairs, new Set())).toBeNull();
			}
	});
});

describe('why a copy stays', () => {
	it('is the rule that picked it, with its fact', () => {
		const sharper = manyRows([pair(copy(1), copy(2, { width: 2000, height: 2900 }))])[0];
		const why = reasonOf(sharper, 2);
		expect(why).toMatchObject({ by: 'rule', rule: 2, matched: 10, most: 10 });
		expect([why.sizes!.stays.width, why.sizes!.goes[0].width]).toEqual([2000, 1000]);
		expect(reasonOf(sharper, 1)).toMatchObject({ by: 'yours', rule: 2, sizes: null });
		const more = manyRows([pair(copy(1, { pages: 12 }), copy(2))])[0];
		expect(reasonOf(more, 1)).toMatchObject({ rule: 3, missing: 'P 11–12' });
		const older = manyRows([pair(copy(1), copy(2))])[0];
		expect(reasonOf(older, 1)).toMatchObject({ rule: 5, added: Date.UTC(2025, 0, 1) });
		const rated = manyRows([pair(copy(1), copy(2, { rating: 3 }))])[0];
		expect(reasonOf(rated, 2)).toMatchObject({ rule: 4, sizes: null, missing: null, added: null });
	});

	it('gives both sizes when two copies go, and no fact when two rules picked it', () => {
		const [a, b, c] = [copy(1, { width: 2000, height: 2900 }), copy(2), copy(3, { width: 900 })];
		const row = manyRows([pair(a, b), pair(a, c)])[0];
		expect(reasonOf(row, 1).sizes!.goes.map((x) => x.width)).toEqual([1000, 900]);
		const later = copy(4, { width: 2000, height: 2900 });
		const mixed = manyRows([pair(a, b), pair(a, later)])[0];
		expect(reasonOf(mixed, 1).sizes).toBeNull();
	});
});

describe('the pages to look at', () => {
	it('is one of each copy, the staying one first, and steps through the matches', () => {
		const [a, b, c] = [copy(1, { width: 2000, height: 2900 }), copy(2), copy(3)];
		const row = manyRows([pair(a, b), pair(a, c)])[0];
		expect(pagesToLook(row, 1)).toEqual([
			{ entryId: 1, page: 3 },
			{ entryId: 2, page: 3 },
			{ entryId: 3, page: 3 }
		]);
		expect(pagesToLook(row, 1, 1)[0].page).toBe(4);
		expect(pagesToLook(row, 1, 8)[0].page).toBe(3);
		// Kept against the pick: 3 stays in the review, so it isn't shown.
		expect(pagesToLook(row, 2).map((x) => x.entryId)).toEqual([2, 1]);
	});
	it('shows every copy while none stays', () => {
		const [a, b, c] = [copy(1), copy(2), copy(3)];
		const row = manyRows([
			pair(a, b, { keep: a }),
			pair(b, c, { keep: b }),
			pair(a, c, { keep: c })
		])[0];
		expect(pagesToLook(row, null)).toHaveLength(3);
	});
});

describe('the rest', () => {
	it('takes over the most of what goes, once', () => {
		const goes = [
			copy(2, { rating: 3, read: 4, shelves: ['Weekend'] }),
			copy(3, { rating: 5, favourite: true, read: 7, shelves: ['Weekend'] })
		];
		expect(takesOver(copy(1, { rating: 1 }), goes)).toEqual([
			'RATING 5',
			'FAV',
			'READ TO P 7',
			'SHELF WEEKEND'
		]);
		expect(takesOver(copy(1), [])).toEqual([]);
	});

	it('looks at a page a third of the way in, then the ones after', () => {
		const rows: PageRow[] = [
			{ a: 1, b: null },
			...Array.from({ length: 29 }, (_, i) => ({ a: i + 2, b: i + 1 }))
		];
		expect(looksOf(rows).slice(0, 2)).toEqual([
			[10, 9],
			[11, 10]
		]);
		expect(looksOf([{ a: 1, b: null }])).toEqual([]);
	});
});

describe('a batch', () => {
	const pairs = [pair(copy(1), copy(2)), pair(copy(3), copy(4, { language: 'japanese' }))];
	it('records only what the library has now', () => {
		expect(batchRefusal({ stay: 1, goes: [2] }, pairs, new Set())).toBeNull();
		expect(batchRefusal({ stay: 1, goes: [] }, pairs, new Set())).toBe('no copy to settle');
		expect(batchRefusal({ stay: 1, goes: [1] }, pairs, new Set())).toBe('no copy to settle');
		expect(batchRefusal({ stay: 1, goes: [2] }, pairs, new Set([2]))).toBe(
			'a copy is already settled'
		);
		expect(batchRefusal({ stay: 1, goes: [3] }, pairs, new Set())).toBe(
			"the pair isn't what it was"
		);
		// A fold is never settled by a batch: it would delete an edition.
		expect(batchRefusal({ stay: 3, goes: [4] }, pairs, new Set())).toBe(
			"the pair isn't what it was"
		);
	});
	it('refuses two editions through a copy that says no language', () => {
		const [none, en, ja] = [copy(1, { language: '' }), copy(2), copy(3, { language: 'japanese' })];
		expect(
			batchRefusal({ stay: 1, goes: [2, 3] }, [pair(none, en), pair(none, ja)], new Set())
		).toBe('its copies are not one book');
	});
	it('counts what is left for one at a time', () => {
		const rest = [...pairs, pair(copy(5), copy(6, { pages: 40 }))];
		expect(leftOver(rest, manyRows(rest))).toEqual({ all: 2, folds: 1, maybe: 1, other: 0 });
	});
});
