import {
	carryOver,
	pageList,
	type Confidence,
	type Copy,
	type PageRow,
	type PairKind
} from './dupes.ts';
import type { Pick as KeepPick } from './dupes.ts';

/**
 * Duplicates, many at once (doc/DUPLICATE-BOOKS.md, "Many at once"): the pairs
 * that can be settled together, one row for each book. Pure: the server feeds it
 * the review's pairs, and checks a batch by the same rules before it is recorded.
 */

/** A pair as the review holds it, as much of it as the rows need. */
export type ReviewPair = {
	key: string;
	kind: PairKind;
	conf: Confidence;
	a: Copy;
	b: Copy;
	rows: PageRow[];
	pick: KeepPick | null;
	folded: unknown;
};

/** Two copies of a row that may stand for each other, with the review's pick between them. */
export type RowPair = {
	key: string;
	a: number;
	b: number;
	/** The copy tsundoku would keep of the two. */
	keep: number;
	rule: KeepPick['rule'];
	/** Pages that match, of the longer copy's. */
	matched: number;
	most: number;
	/** The pages only `a`, or only `b`, has (1-based). */
	onlyA: number[];
	onlyB: number[];
	/** Matched pages to look at (1-based, of `a` and of `b`), the best one first. */
	looks: [number, number][];
};

export type ManyRow<C extends Copy = Copy> = {
	/** Its copies' ids, smallest first: the same row on the next load. */
	id: string;
	copies: C[];
	pairs: RowPair[];
	/** The copy tsundoku keeps; null when none wins against all the others. */
	stay: number | null;
	/** Every copy says its language, and they all say the same. */
	known: boolean;
};

/** How many pages a row offers to look at: OTHER PAGE steps through them. */
export const LOOKS = 8;

/**
 * The matched pages worth looking at for words: the one nearest a third of the
 * way in (past the credits, into the story), then the ones after it, then back
 * from the first.
 */
export function looksOf(rows: PageRow[]): [number, number][] {
	const both = rows.filter((r) => r.a !== null && r.b !== null).map((r) => [r.a!, r.b!] as const);
	if (!both.length) return [];
	const third = both[both.length - 1][0] / 3;
	let at = 0;
	for (let i = 1; i < both.length; i++)
		if (Math.abs(both[i][0] - third) < Math.abs(both[at][0] - third)) at = i;
	return [...both.slice(at), ...both.slice(0, at).reverse()]
		.slice(0, LOOKS)
		.map(([a, b]) => [a, b]);
}

/**
 * Whether a pair can be settled with others. A MAYBE may be a part of a bigger
 * book and two languages fold: each needs its own look. So does a book folded
 * already, which would take its other language with it, and two copies each in a
 * series, where the review asks which series the kept one ends in.
 */
export const fitsBatch = (p: ReviewPair): boolean =>
	p.kind === 'dup' && p.conf === 'likely' && !!p.pick && !p.folded && !(p.a.series && p.b.series);

const alike = (p: RowPair) => (p.most ? p.matched / p.most : 0);
const holds = (p: RowPair, id: number) => p.a === id || p.b === id;
const otherOf = (p: RowPair, id: number) => (p.a === id ? p.b : p.a);

/** The pair of these two copies, when the row has it. */
export const pairOf = (pairs: RowPair[], x: number, y: number): RowPair | undefined =>
	pairs.find((p) => holds(p, x) && holds(p, y));

/**
 * Whether these copies can be one book's: one language between those that say
 * one, and one series between those that are in one. A copy that says nothing is
 * alike with an English one and a Japanese one, which are two editions; and a
 * kept copy can take one place in a series, not two.
 */
export function oneBook(copies: Copy[]): boolean {
	const languages = new Set(copies.map((c) => c.language).filter(Boolean));
	const series = new Set(copies.flatMap((c) => (c.series ? [c.series.id] : [])));
	return languages.size <= 1 && series.size <= 1;
}

function rowPair(p: ReviewPair): RowPair {
	const only = (k: 'a' | 'b') =>
		p.rows.filter((r) => r[k] !== null && r[k === 'a' ? 'b' : 'a'] === null).map((r) => r[k]!);
	return {
		key: p.key,
		a: p.a.entryId,
		b: p.b.entryId,
		keep: p[p.pick!.keep].entryId,
		rule: p.pick!.rule,
		matched: p.rows.filter((r) => r.a !== null && r.b !== null).length,
		most: Math.max(p.a.pages, p.b.pages),
		onlyA: only('a'),
		onlyB: only('b'),
		looks: looksOf(p.rows)
	};
}

/**
 * The rows: a book each, however many pairs the finder made of its copies, the
 * least alike first. A copy is in one row at most, and joins one only when it is
 * LIKELY SAME as the copy that stays. `going` are copies a decision already sends
 * away: they are in no row.
 *
 * Among copies that are alike in a chain, the one that wins against every copy
 * alike with it, and is alike with the most, takes them; what is left is looked
 * at again. When none wins, the row asks which stays.
 */
export function manyRows(pairs: ReviewPair[], going: ReadonlySet<number> = new Set()): ManyRow[] {
	const copies = new Map<number, Copy>();
	const by = new Map<number, RowPair[]>();
	for (const p of pairs) {
		if (!fitsBatch(p) || going.has(p.a.entryId) || going.has(p.b.entryId)) continue;
		const rp = rowPair(p);
		for (const c of [p.a, p.b]) {
			copies.set(c.entryId, c);
			by.set(c.entryId, [...(by.get(c.entryId) ?? []), rp]);
		}
	}
	const rows: ManyRow[] = [];
	const seen = new Set<number>();
	for (const start of [...by.keys()].sort((x, y) => x - y)) {
		if (seen.has(start)) continue;
		const left = new Set<number>();
		const walk = [start];
		while (walk.length) {
			const id = walk.pop()!;
			if (left.has(id)) continue;
			left.add(id);
			seen.add(id);
			walk.push(...by.get(id)!.map((p) => otherOf(p, id)));
		}
		for (;;) {
			const row = nextRow(
				[...left].sort((x, y) => x - y),
				copies,
				by
			);
			if (!row) break;
			rows.push(row);
			for (const c of row.copies) left.delete(c.entryId);
		}
	}
	return rows.sort(
		(x, y) =>
			Math.min(...x.pairs.map(alike)) - Math.min(...y.pairs.map(alike)) || (x.id < y.id ? -1 : 1)
	);
}

/** Of the copies left in one chain, the next row; null when no two of them are a pair. */
function nextRow(
	left: number[],
	copies: Map<number, Copy>,
	by: Map<number, RowPair[]>
): ManyRow | null {
	let best: { id: number; with: number[]; wins: number } | null = null;
	for (const id of left) {
		const joined: number[] = [];
		let wins = 0;
		for (const p of [...by.get(id)!].sort(
			(x, y) => alike(y) - alike(x) || x.a - y.a || x.b - y.b
		)) {
			const o = otherOf(p, id);
			if (!left.includes(o)) continue;
			if (!oneBook([id, ...joined, o].map((c) => copies.get(c)!))) continue;
			joined.push(o);
			if (p.keep === id) wins += 1;
		}
		if (!joined.length) continue;
		const all = wins === joined.length;
		const bestAll = !!best && best.wins === best.with.length;
		if (
			!best ||
			(all && !bestAll) ||
			(all === bestAll &&
				(joined.length > best.with.length ||
					(joined.length === best.with.length && wins > best.wins)))
		)
			best = { id, with: joined, wins };
	}
	if (!best) return null;
	const ids = [best.id, ...best.with];
	const held = ids.map((id) => copies.get(id)!);
	const pairs = [
		...new Set(
			ids.flatMap((id) => by.get(id)!.filter((p) => ids.includes(p.a) && ids.includes(p.b)))
		)
	];
	return {
		id: [...ids].sort((x, y) => x - y).join('-'),
		copies: held,
		pairs,
		stay: best.wins === best.with.length ? best.id : null,
		known: held.every((c) => c.language)
	};
}

/**
 * The copies that go when `stay` is the one that stays: those LIKELY SAME as it.
 * One that isn't keeps its own pair in the review.
 */
export const goesWith = <C extends Copy>(row: ManyRow<C>, stay: number): C[] =>
	row.copies.filter((c) => c.entryId !== stay && !!pairOf(row.pairs, stay, c.entryId));

/** What the kept copy takes over from all that go, in the review's words. */
export function takesOver(stay: Copy, goes: Copy[]): string[] {
	if (!goes.length) return [];
	const reached = (c: Copy) => (c.read === 'read' ? Infinity : (c.read ?? 0));
	const all = goes.reduce((x, y) => ({
		...x,
		rating: Math.max(x.rating, y.rating),
		favourite: x.favourite || y.favourite,
		read: reached(y) > reached(x) ? y.read : x.read,
		shelves: [...new Set([...x.shelves, ...y.shelves])],
		series: x.series ?? y.series,
		work: x.work ?? y.work
	}));
	return carryOver(stay, all);
}

/** Why a copy stays, as facts: the words are the screen's (dupes-many-words.ts). */
export type RowReason = {
	/** The rule that picked it, the reader's own pick, or nothing yet. */
	by: 'rule' | 'yours' | 'choose';
	/** The rule; for the reader's own pick of two, the one that picked the other. */
	rule: KeepPick['rule'] | null;
	/** What the rule went by, where one line can say it. */
	sizes: { stays: Copy; goes: Copy[] } | null;
	missing: string | null;
	added: number | null;
	/** The least alike of its pairs: "38 OF 40 PAGES MATCH". */
	matched: number;
	most: number;
};

export function reasonOf(row: ManyRow, stay: number | null): RowReason {
	const mine = stay === null ? row.pairs : row.pairs.filter((p) => holds(p, stay));
	const least = [...mine].sort((x, y) => alike(x) - alike(y))[0];
	const out: RowReason = {
		by: 'choose',
		rule: null,
		sizes: null,
		missing: null,
		added: null,
		matched: least.matched,
		most: least.most
	};
	if (stay === null) return out;
	if (stay !== row.stay)
		return {
			...out,
			by: 'yours',
			rule: row.copies.length === 2 && row.stay !== null ? least.rule : null
		};
	const goes = goesWith(row, stay);
	const kept = row.copies.find((c) => c.entryId === stay)!;
	out.by = 'rule';
	out.rule = least.rule;
	// Copies that lost by two rules share no one fact to give.
	if (!mine.every((p) => p.rule === least.rule)) return out;
	if (least.rule === 2) out.sizes = { stays: kept, goes };
	else if (least.rule === 5) out.added = kept.addedAt;
	else if (least.rule !== 4 && goes.length === 1) {
		const lacks = least.a === stay ? least.onlyA : least.onlyB;
		if (lacks.length) out.missing = pageList(lacks);
	}
	return out;
}

/** A copy's page to look at for its language (1-based); null when no page of it matches. */
export type Look = { entryId: number; page: number | null };

/**
 * One page of every copy of a row, the same drawing where the pages match, so a
 * wrong language shows as the odd one out. `at` steps through them (OTHER PAGE).
 * Each copy is matched with the one that stays, or with the first when none does.
 */
export function pagesToLook(row: ManyRow, stay: number | null, at = 0): Look[] {
	const first = stay ?? row.copies[0].entryId;
	const of = (p: RowPair, id: number): number | null => {
		if (!p.looks.length) return null;
		const [a, b] = p.looks[at % p.looks.length];
		return p.a === id ? a : b;
	};
	const shown = row.copies.filter(
		(c) => c.entryId === first || stay === null || pairOf(row.pairs, stay, c.entryId)
	);
	const own = row.pairs.find((p) => holds(p, first))!;
	return [
		{ entryId: first, page: of(own, first) },
		...shown
			.filter((c) => c.entryId !== first)
			.map(({ entryId }) => {
				const p = pairOf(row.pairs, first, entryId) ?? row.pairs.find((x) => holds(x, entryId))!;
				return { entryId, page: of(p, entryId) };
			})
	];
}

/** One row of a batch, as the screen sends it: the copy that stays, and the ones that go. */
export type BatchRow = { stay: number; goes: number[] };

/** Why a batch's row can't be recorded: it isn't what the library has now. */
export function batchRefusal(
	row: BatchRow,
	pairs: ReviewPair[],
	taken: ReadonlySet<number>
): string | null {
	const ids = [row.stay, ...row.goes];
	if (!row.goes.length || new Set(ids).size !== ids.length) return 'no copy to settle';
	if (ids.some((id) => taken.has(id))) return 'a copy is already settled';
	const copies = new Map<number, Copy>();
	for (const go of row.goes) {
		const p = pairs.find(
			(x) =>
				fitsBatch(x) &&
				((x.a.entryId === row.stay && x.b.entryId === go) ||
					(x.b.entryId === row.stay && x.a.entryId === go))
		);
		if (!p) return "the pair isn't what it was";
		for (const c of [p.a, p.b]) copies.set(c.entryId, c);
	}
	return oneBook([...copies.values()]) ? null : 'its copies are not one book';
}

/** What the review keeps when the rows are settled: the pairs no row holds, by why. */
export function leftOver(pairs: ReviewPair[], rows: ManyRow[]) {
	const held = new Set(rows.flatMap((r) => r.pairs.map((p) => p.key)));
	const rest = pairs.filter((p) => !held.has(p.key));
	const folds = rest.filter((p) => p.kind === 'fold').length;
	const maybe = rest.filter((p) => p.kind === 'dup' && p.conf !== 'likely').length;
	return { all: rest.length, folds, maybe, other: rest.length - folds - maybe };
}
