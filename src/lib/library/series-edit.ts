/**
 * A series' facts, and whose each one is (doc/SERIES.md, "How a fact is
 * kept"). Pure: what a save, an UNDO, a source's answer or a MOVE makes of
 * them, from the facts and what was asked. The page and the server both read
 * the rules here; `server/series-edit.ts` reads and writes the rows.
 *
 * What is shown is the value itself. Beside it:
 * - `set`: when the reader set it here, or null while it is the source's. 0 is
 *   set at a time nobody kept.
 * - `source`: what the source says of a fact that is set. Null when nothing is
 *   known of it beyond what is shown, which is always so for one that isn't.
 * - `seen`: the source's words the reader's own stand over. The source has
 *   newer ones when they differ. Null while the source the series has now
 *   hasn't said them: what `source` holds is then only a name to match by.
 */

import {
	putBackCovers,
	sameCover,
	saveCovers,
	type CoverChange,
	type CoverChoice,
	type CoverConflict,
	type CoverOf,
	type CoverUndo
} from './cover-pick.ts';
import { changesWithSave, kindChange, kindFacts, type Kind } from './kinds.ts';

/** What a source says of a series. */
export const TOLD = ['title', 'description', 'status'] as const;
export type Told = (typeof TOLD)[number];
/** The facts kept as words, with the source's beside them. The cover is kept apart (cover-pick.ts). */
export type Kept = Told | 'names';
export type Fact = Kept | 'cover' | 'kind';
export const FACTS: readonly Fact[] = ['title', 'names', 'cover', 'kind', 'description', 'status'];

/**
 * A series' kind, and whose: no source says one after the series is made, so
 * `source` is only what it was then (null: nobody kept it).
 */
export type KindFact = { is: Kind; set: number | null; source: Kind | null };

/** The kind set to `to` at `at`: back to the one it came with, it is nobody's choice any more. */
export function kindSet(was: KindFact, to: Kind, at: number): KindFact {
	const source = was.set === null ? was.is : was.source;
	return to === source ? { is: to, set: null, source: null } : { is: to, set: at, source };
}

/** A title the series had, and when it stopped being one (0: nobody kept it). */
export type OldName = { name: string; at: number };

export type SeriesFacts = {
	title: string;
	names: string[];
	description: string;
	status: string;
	set: Record<Kept, number | null>;
	source: Record<Told, string | null>;
	seen: Record<Told, string | null>;
	/** Which of `names` were its title once. */
	old: OldName[];
	/** Names the reader took off the list: nothing but the reader puts one back. */
	removed: string[];
	/** Absent for a Work, and for what was remembered before a kind was kept. */
	kind?: KindFact;
};

/** The sizes a library file takes (library-file/tables.ts): a longer one could be saved there and not opened. */
export const LIMITS = { title: 2_000, names: 500, description: 100_000, status: 200 } as const;

// ---- words ---------------------------------------------------------------------------

/** A NUL ends SQLite's text for half its functions. */
const NUL = /\0/g;

/** A title or a name as it is kept: its spaces folded. */
export const foldName = (s: string) => s.replace(NUL, '').trim().replace(/\s+/g, ' ');

/** Names by their words, spaces aside: a source's title is kept in the list as it spells it. */
const folded = (list: string[]) => new Set(list.map(foldName));

/** A synopsis as it is kept: its line breaks, as `\n` whatever a form or a source sends; blank is empty. */
export function foldText(s: string): string {
	const t = s.replace(NUL, '').replace(/\r\n?/g, '\n');
	return t.trim() === '' ? '' : t;
}

export const CELLS = ['ongoing', 'finished', 'hiatus', 'cancelled'] as const;
export type StatusCell = (typeof CELLS)[number];

/** The word each cell is stored as: `statusOf`'s own (import/mihon-plan.ts), which every reader of it knows. */
export const CELL_STATUS: Record<StatusCell, string> = {
	ongoing: 'ongoing',
	finished: 'completed',
	hiatus: 'hiatus',
	cancelled: 'cancelled'
};

const STATUS_CELL: Record<string, StatusCell> = {
	ongoing: 'ongoing',
	publishing: 'ongoing',
	releasing: 'ongoing',
	continuing: 'ongoing',
	completed: 'finished',
	complete: 'finished',
	finished: 'finished',
	ended: 'finished',
	'publishing-finished': 'finished',
	hiatus: 'hiatus',
	'on-hiatus': 'hiatus',
	cancelled: 'cancelled',
	canceled: 'cancelled',
	dropped: 'cancelled',
	discontinued: 'cancelled'
};

/** A stored status, whoever wrote it, as one of the four cells; null for none, and for a word that is none of them (`licensed`). */
export const statusCell = (status: string): StatusCell | null => {
	const word = status
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-');
	return Object.hasOwn(STATUS_CELL, word) ? STATUS_CELL[word] : null;
};

/** Whether two values of a fact are the same one, however they are spelled. */
export function same(fact: Told, a: string, b: string): boolean {
	if (a === b) return true;
	if (fact === 'title') return foldName(a) === foldName(b);
	if (fact === 'description') return foldText(a) === foldText(b);
	const cell = statusCell(a);
	return cell !== null && cell === statusCell(b);
}

// ---- reading the facts ---------------------------------------------------------------

/** What the source says now, whoever's is shown; null when that isn't known. */
export const sourceWord = (k: SeriesFacts, f: Told): string | null =>
	k.set[f] === null ? k[f] : k.seen[f] === null ? null : k.source[f];

/** The source's newer words for a fact set here, or null: what USE THEIRS and KEEP THESE are about. */
export function newerWord(k: SeriesFacts, f: Told): string | null {
	const says = k.source[f];
	if (k.set[f] === null || says === null || k.seen[f] === null) return null;
	return same(f, says, k.seen[f]) || same(f, says, k[f]) ? null : says;
}

// ---- the small steps -----------------------------------------------------------------

const copy = (k: SeriesFacts): SeriesFacts => ({
	...k,
	names: [...k.names],
	set: { ...k.set },
	source: { ...k.source },
	seen: { ...k.seen },
	old: [...k.old],
	removed: [...k.removed],
	...(k.kind ? { kind: { ...k.kind } } : {})
});

/** Why a kind can't be another though both are pages, and how many entries say so. */
export type EntriesRefusal = { why: 'none' | 'chapters' | 'books' | 'followed'; n: number };

/**
 * Whether changing the kind would alter what the series' entries are (doc/BOOKS.md,
 * "The model"): a kind GROUP binds into books has books for entries, so every
 * chapter would be one, and every book a chapter. One entry is the same thing
 * either way. Every row counts, a folded edition and an extra too: only books
 * have them. FOLLOW brings chapters, and each would be a book nobody grouped; a
 * series with no chapter yet can't be told.
 */
export function entriesRefusal(
	from: Kind,
	to: Kind,
	s: { entries: number; followed: boolean }
): EntriesRefusal | null {
	if (kindChange(from, to) !== 'entries') return null;
	if (kindFacts(from).grouping === 'books')
		return s.entries > 1 ? { why: 'books', n: s.entries } : null;
	if (s.entries !== 1) return { why: s.entries === 0 ? 'none' : 'chapters', n: s.entries };
	return s.followed ? { why: 'followed', n: 1 } : null;
}

const without = (list: string[], name: string) => list.filter((n) => n !== name);

function dropName(k: SeriesFacts, name: string) {
	k.names = without(k.names, name);
	k.old = k.old.filter((o) => o.name !== name);
}

/**
 * Another title: the one it had joins the other names, unless the reader took
 * it off them, and the new one leaves them, since a title is not also another
 * name. The same whoever renames it.
 */
function retitle(k: SeriesFacts, title: string, at: number) {
	const was = k.title;
	if (was === title) return;
	k.title = title;
	dropName(k, title);
	if (was.trim() === '' || k.names.includes(was) || k.removed.includes(was)) return;
	if (k.names.length >= LIMITS.names) return;
	k.names.push(was);
	k.old.push({ name: was, at });
}

function show(k: SeriesFacts, f: Told, value: string, at: number) {
	if (f === 'title') retitle(k, value, at);
	else k[f] = value;
}

/** The fact is the source's again, and shows what it says now. */
function giveBack(k: SeriesFacts, f: Told, at: number) {
	show(k, f, k.source[f] ?? k[f], at);
	k.set[f] = k.source[f] = k.seen[f] = null;
}

// ---- the source ----------------------------------------------------------------------

/** What a source answered: a blank or a missing one says nothing. */
export type Words = Partial<Record<Told, string | null>>;

/**
 * What the source says now (doc/SERIES.md, "Who speaks for the source"). A
 * fact that isn't set here follows it; of one that is, only the source's side
 * moves. The first answer after the source changed, or where nobody knew what
 * it said, is nothing new to offer, and one that says what is shown makes the
 * fact the source's. Not a show's title: the key is its first season's, so one
 * that is also that season's is still the show's name.
 */
export function follow(
	facts: SeriesFacts,
	words: Words,
	at: number,
	{ show: ofSeasons = false } = {}
): SeriesFacts {
	const k = copy(facts);
	for (const f of TOLD) {
		const raw = words[f];
		if (typeof raw !== 'string') continue;
		const says = f === 'description' ? foldText(raw).trim() : raw.replace(NUL, '').trim();
		if (says === '') continue;
		if (k.set[f] === null) {
			if (!same(f, says, k[f]) || f === 'status') show(k, f, says, at);
		} else if (k.seen[f] === null) {
			k.source[f] = k.seen[f] = says;
			if (same(f, says, k[f]) && !(ofSeasons && f === 'title')) giveBack(k, f, at);
		} else k.source[f] = says;
	}
	return k;
}

/**
 * The series has another source from now on (MOVE, MOVE BACK, or a folder's
 * series a backup names). The title stays as it is shown: until the new source
 * says the same one it counts as set here. A synopsis and a status that aren't
 * set here follow the new source when it answers. What the old one said is kept
 * as a name to match by, and is no longer the source's word.
 */
export function leaveSource(facts: SeriesFacts, at: number, keepTitle = true): SeriesFacts {
	const k = copy(facts);
	if (keepTitle && k.set.title === null) {
		k.set.title = at;
		k.source.title = k.title;
	}
	for (const f of TOLD) k.seen[f] = null;
	return k;
}

/**
 * A title the reader gave outside the page: set here, over what it was called.
 * GROUP AS ONE SHOW's is theirs even when it is what the first season is called,
 * and leaves the other names as they are. An old take-out's (`oldName`) is theirs
 * only when it differs, and the name it had joins the others.
 */
export function nameHere(
	facts: SeriesFacts,
	title: string,
	at: number,
	{ oldName = false } = {}
): SeriesFacts {
	const k = copy(facts);
	if (oldName && k.title === title) return k;
	if (k.set.title === null) k.source.title = k.seen.title = k.title;
	if (oldName) retitle(k, title, at);
	else {
		k.title = title;
		dropName(k, title);
	}
	k.set.title = at;
	return k;
}

/**
 * A series taken out and found again (a folder, a server): `now` is what it
 * says of itself today, and what had been set here stands over that again, with
 * the list of names as it was.
 */
export function comeBack(then: SeriesFacts, now: SeriesFacts): SeriesFacts {
	const k = copy(now);
	for (const f of TOLD) {
		if (then.set[f] === null) continue;
		k.source[f] = now[f];
		k.seen[f] = then.seen[f];
		k[f] = then[f];
		k.set[f] = then.set[f];
	}
	k.names = then.names.filter((n) => n !== k.title);
	k.old = then.old.filter((o) => k.names.includes(o.name));
	k.removed = [...then.removed];
	k.set.names = then.set.names;
	if (k.kind && then.kind && then.kind.set !== null) k.kind = { ...then.kind };
	return k;
}

/**
 * A show whose first season leaves goes on as the next season's row: what the
 * show was called, its other names and whatever was set on it are the show's
 * still, over what the next season's own source says.
 */
export function keepName(show: SeriesFacts, next: SeriesFacts, at: number): SeriesFacts {
	const k = copy(next);
	for (const f of TOLD) {
		const set = show.set[f];
		if (set === null && (f !== 'title' || show.title === k.title)) continue;
		if (k.set[f] === null) k.source[f] = k.seen[f] = k[f];
		k[f] = show[f];
		k.set[f] = set ?? at;
	}
	k.names = [...show.names];
	k.old = [...show.old];
	k.removed = [...show.removed];
	k.set.names = show.set.names;
	return k;
}

/**
 * The facts of a series written before whose was kept, from its title and its
 * other names. RENAME alone added names, in order, so the first is the title
 * it came with. `doubt` is a title some other write could have changed with no
 * name left behind (a merged show's, a folder's carried onto another series):
 * the reader's, and what the source says isn't known until it answers. A
 * `grouped` show's title is the reader's even when it is the one it came with.
 */
export function unmarked(
	title: string,
	names: string[],
	doubt: (came: string) => boolean = () => false,
	grouped = false
): Omit<SeriesFacts, 'description' | 'status'> {
	const came = names.find((n) => n.trim() !== '') ?? title;
	const unknown = doubt(came);
	const says = unknown || (came === title && !grouped) ? null : came;
	return {
		title,
		names,
		set: {
			title: unknown || says !== null ? 0 : null,
			names: null,
			description: null,
			status: null
		},
		source: { title: says, description: null, status: null },
		seen: { title: says, description: null, status: null },
		old: names.map((name) => ({ name, at: 0 })),
		removed: []
	};
}

/**
 * Two series found to be one (doc/IMPORT-MIHON.md, "Both exist"): what the
 * reader set on the one that goes is set on the one that stays, unless that one
 * was set later. Its names come too, less those either had taken off.
 */
export function carry(from: SeriesFacts, into: SeriesFacts): SeriesFacts {
	const k = copy(into);
	const mine = [...from.names];
	for (const f of TOLD) {
		const at = from.set[f];
		if (at === null) continue;
		if ((k.set[f] ?? -1) > at) {
			if (f === 'title') mine.push(from.title);
			continue;
		}
		if (k.set[f] === null) k.source[f] = k.seen[f] = k[f];
		show(k, f, from[f], at);
		k.set[f] = at;
	}
	k.removed = [...new Set([...k.removed, ...from.removed])].filter((n) => !k.names.includes(n));
	for (const name of mine) {
		if (name === k.title || k.names.includes(name) || k.removed.includes(name)) continue;
		if (k.names.length >= LIMITS.names) break;
		k.names.push(name);
		const old = from.old.find((o) => o.name === name);
		if (old) k.old.push(old);
	}
	if (from.set.names !== null) k.set.names = Math.max(k.set.names ?? 0, from.set.names);
	const [mineIs, is] = [from.kind, k.kind];
	// Only where it changes nothing of the entries the one that stays has.
	if (
		mineIs &&
		is &&
		mineIs.set !== null &&
		(is.set ?? -1) <= mineIs.set &&
		['now', 'light'].includes(kindChange(is.is, mineIs.is))
	)
		k.kind = kindSet(is, mineIs.is, mineIs.set);
	return k;
}

// ---- what was typed ------------------------------------------------------------------

/** What the page's fields hold. `status` is a stored word: a cell's own, or the source's. */
export type Typed = {
	/** The covers picked and not saved, the series' own first. */
	cover?: CoverChange[];
	/** The kind picked and not saved. */
	kind?: KindChanged;
	title: string;
	names: string[];
	description: string;
	status: string;
	keep: Partial<Record<Told, string>>;
	/** The source's title was asked for (USE THE SOURCE'S), and not typed over since. */
	asked?: boolean;
};

/** What the page opened with, as it posts it back: no text longer than a title. */
export type OpenedFacts = {
	was: Record<Told, Opened>;
	names: { names: string[]; set: number | null };
	/** The source's words, where they are known. */
	says: Record<Told, string | null>;
};

export function openedFacts(k: SeriesFacts): OpenedFacts {
	const says = (f: Told) => {
		const w = sourceWord(k, f);
		return w === null ? null : signed(f, w);
	};
	return {
		was: {
			title: openedWith(k, 'title'),
			description: openedWith(k, 'description'),
			status: openedWith(k, 'status')
		},
		names: { names: k.names, set: k.set.names },
		says: { title: says('title'), description: says('description'), status: says('status') }
	};
}

/**
 * The changes in what was typed. One typed back to what it was is none, and the
 * source's own words, typed or asked for, are the source's again. Not a show's
 * title: typed, it is the show's name whatever its first season is called, and
 * only asking for the source's gives it back. A name is told by its words: the
 * spaces it is stored with are no change.
 */
export function editOf(
	opened: OpenedFacts,
	typed: Typed,
	{ show: ofSeasons = false } = {}
): SeriesEdit {
	const edit: SeriesEdit = {};
	for (const f of TOLD) {
		const was = opened.was[f];
		const says = opened.says[f];
		const value = typed[f];
		const is = (w: string) => (f === 'description' ? signed(f, value) === w : same(f, value, w));
		const named = ofSeasons && f === 'title';
		const gives = was.set !== null && says !== null && is(says) && (!named || typed.asked === true);
		if (is(was.value) && !(named && gives)) {
			const kept = typed.keep[f];
			if (kept !== undefined) edit.keep = { ...edit.keep, [f]: kept };
			continue;
		}
		edit[f] = gives ? { was, source: true } : { was, to: value };
	}
	const picked = (typed.cover ?? []).filter((c) => !sameCover({ ...c.was, from: '' }, c.to));
	if (picked.length > 0) edit.cover = picked;
	if (typed.kind && typed.kind.to !== typed.kind.was) edit.kind = typed.kind;
	const names = [...new Set(typed.names.map(foldName).filter((n) => n !== ''))];
	const before = opened.names.names;
	const had = folded(before);
	const add = names.filter((n) => !had.has(n));
	// One typed in another spelling is still there, unless that spelling is another of the list.
	const respelled = folded(typed.names.filter((n) => !before.includes(n)));
	const remove = before.filter((n) => !typed.names.includes(n) && !respelled.has(foldName(n)));
	if (add.length > 0 || remove.length > 0) edit.names = { was: opened.names, add, remove };
	return edit;
}

/** The facts an edit is about, in the page's order. */
export const factsIn = (edit: SeriesEdit): Fact[] =>
	FACTS.filter((f) =>
		f === 'kind'
			? !!edit.kind
			: f === 'cover'
				? !!edit.cover?.length
				: edit[f] !== undefined || (f !== 'names' && edit.keep?.[f] !== undefined)
	);

// ---- a save --------------------------------------------------------------------------

/**
 * The value the page opened with, and whose it was. A synopsis is told by its
 * sign (`openedWith`): the page posts it back beside the one that was typed, and
 * two long ones would not fit one request.
 */
export type Opened = { value: string; set: number | null };

/** A short sign of a text: the same text has the same one. */
export function sign(text: string): string {
	let a = 0xdeadbeef;
	let b = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 2654435761);
		b = Math.imul(b ^ c, 1597334677);
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
	return `${text.length.toString(36)}.${(b >>> 0).toString(36)}.${(a >>> 0).toString(36)}`;
}

const signed = (f: Told, value: string) => (f === 'description' ? sign(foldText(value)) : value);
export const openedWith = (k: SeriesFacts, f: Told): Opened => ({
	value: signed(f, k[f]),
	set: k.set[f]
});
const isStill = (k: SeriesFacts, f: Told, was: Opened) =>
	f === 'description' ? signed(f, k[f]) === was.value : same(f, k[f], was.value);

/** One fact's change: the reader's own words, or the source's again. */
export type Change = { was: Opened } & ({ to: string } | { source: true });

/** Another kind, and the one the page opened with. */
export type KindChanged = { was: Kind; to: Kind };

export type NamesChange = {
	was: { names: string[]; set: number | null };
	add: string[];
	remove: string[];
};

/** What one SAVE asks for: only the facts that changed. */
export type SeriesEdit = Partial<Record<Told, Change>> & {
	names?: NamesChange;
	/** KEEP THESE: the source's words the page showed, which the reader's own now stand over. */
	keep?: Partial<Record<Told, string>>;
	/** The series' own cover, and any book's or volume's: one fact, however many change. */
	cover?: CoverChange[];
	kind?: KindChanged;
};

/** What each cover is now, for a save and its UNDO; null for a book that isn't the series' any more. */
export type CoverNow = (of: CoverOf) => CoverChoice | null;

/** What UNDO puts back: each changed fact as it was and as the save left it. */
export type SeriesUndo = {
	seriesId: number;
	/** The save's own moment, which the facts it set carry. */
	at: number;
	told: Partial<
		Record<
			Told,
			{
				was: string;
				set: number | null;
				seen: string | null;
				/** As it was left; a synopsis by its sign. */
				now: string;
				/** The save gave it back to the source. */
				given: boolean;
			}
		>
	>;
	names: {
		was: string[];
		now: string[];
		old: OldName[];
		removed: string[];
		set: number | null;
		/** What the reader did to the list, when the save was about it and not only about the title. */
		edited: { added: string[]; taken: string[] } | null;
	};
	/** KEEP THESE, by fact: the words before, and the ones kept. */
	kept: Partial<Record<Told, { was: string; now: string }>>;
	/** Each cover changed, as it was and as it was left. */
	cover?: CoverUndo[];
	kind?: KindUndo;
};

/** The kind as it was and as it was left, and what a single's one book wore where that moved with it. */
export type KindUndo = { was: KindFact; now: KindFact; book?: CoverUndo['book'] };

/** A fact another device changed since the page opened: both values, when it was set there (null: given back to the source), and nothing was saved. */
export type Conflict = {
	fact: Fact;
	yours: string;
	theirs: string;
	at: number | null;
	/** Both covers, when it is about one. */
	cover?: CoverConflict;
};
/** A value that can't be kept, and why: empty, over the fact's limit, too many names, or none of the four statuses. */
export type Refusal = { fact: Fact; why: 'blank' | 'long' | 'many' | 'cell' | 'picture' | 'kind' };

export type Saved =
	| { kind: 'saved'; facts: SeriesFacts; undo: SeriesUndo; changed: Fact[] }
	/** Nothing was asked for that isn't so already. */
	| { kind: 'same' }
	| { kind: 'refused'; refusals: Refusal[] }
	| { kind: 'conflict'; conflicts: Conflict[] };

const sameList = (a: string[], b: string[]) =>
	a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a: string[], b: string[]) =>
	a.length === b.length && a.every((x) => b.includes(x));
const sameNames = (a: string[], b: string[]) => sameSet([...folded(a)], [...folded(b)]);

/** A moment no fact already carries, so a save's own can be told from every other. */
export const stampAfter = (k: SeriesFacts, now: number) =>
	Math.max(
		now,
		(k.kind?.set ?? -1) + 1,
		...[...TOLD, 'names' as const].map((f) => (k.set[f] ?? -1) + 1)
	);

/** Whether the series may be another kind as its entries are now (`entriesRefusal`); a save's, so no file moves. */
export type MayBe = (from: Kind, to: Kind) => boolean;
const anyKind: MayBe = () => true;

/** What of an edit can't be kept, with the facts it would be saved over. */
export function refusalsOf(k: SeriesFacts, edit: SeriesEdit): Refusal[] {
	const out: Refusal[] = [];
	const t = edit.title;
	if (t && 'to' in t) {
		if (foldName(t.to) === '') out.push({ fact: 'title', why: 'blank' });
		else if (foldName(t.to).length > LIMITS.title) out.push({ fact: 'title', why: 'long' });
	}
	if (edit.names) {
		if (edit.names.add.some((n) => foldName(n).length > LIMITS.title))
			out.push({ fact: 'names', why: 'long' });
		// As `save` does it: a title that changes puts the one it had in the list first.
		const then = copy(k);
		if (t) retitle(then, wanted(k, 'title', t), 0);
		const left = then.names.filter((n) => !edit.names!.remove.includes(n));
		const there = folded(['', then.title, ...left]);
		const more = [...folded(edit.names.add)].filter((n) => !there.has(n));
		if (more.length > 0 && left.length + more.length > LIMITS.names)
			out.push({ fact: 'names', why: 'many' });
	}
	const d = edit.description;
	if (d && 'to' in d && foldText(d.to).length > LIMITS.description)
		out.push({ fact: 'description', why: 'long' });
	const s = edit.status;
	if (s && 'to' in s && statusCell(s.to) === null) out.push({ fact: 'status', why: 'cell' });
	return out;
}

/**
 * Whether another device set or gave back the fact since the page opened. The
 * source changing its own words is not one: what was typed is saved, and the
 * newer words are offered after.
 */
function changedElsewhere(k: SeriesFacts, f: Told, was: Opened): boolean {
	if (isStill(k, f, was)) return false;
	return !(k.set[f] === null && was.set === null);
}

/** The value a change leaves: what it would show. */
const wanted = (k: SeriesFacts, f: Told, c: Change): string =>
	'to' in c
		? f === 'title'
			? foldName(c.to)
			: f === 'description'
				? foldText(c.to)
				: CELL_STATUS[statusCell(c.to) ?? 'ongoing']
		: (sourceWord(k, f) ?? k[f]);

/**
 * One SAVE: every change or none of them. Refused when a value can't be kept,
 * and, naming only the facts it is about, when another device changed one of
 * them since the page opened. The title goes first, so its old name is in the
 * list the names' own changes are made to: saving both at once is saving them
 * in turn.
 */
export function save(
	facts: SeriesFacts,
	edit: SeriesEdit,
	seriesId: number,
	now: number,
	coverNow: CoverNow = () => null,
	mayBe: MayBe = anyKind,
	{ show: ofSeasons = false } = {}
): Saved {
	const refusals = refusalsOf(facts, edit);
	const covers = edit.cover ?? [];
	// A book deleted or moved away since the page opened has no cover to change.
	if (covers.some((c) => !coverNow(c.of))) refusals.push({ fact: 'cover', why: 'picture' });
	const kind = facts.kind && edit.kind && edit.kind.to !== facts.kind.is ? edit.kind : null;
	// Changed there to a third kind: which one stands is asked first.
	const moved = kind !== null && kind.was !== facts.kind!.is;
	if (
		kind &&
		!moved &&
		!(changesWithSave(facts.kind!.is, kind.to) && mayBe(facts.kind!.is, kind.to))
	)
		refusals.push({ fact: 'kind', why: 'kind' });
	if (refusals.length > 0) return { kind: 'refused', refusals };
	const at = Math.max(stampAfter(facts, now), ...covers.map((c) => (coverNow(c.of)!.at ?? -1) + 1));
	const covered = saveCovers(covers, (of) => coverNow(of)!, at);

	const conflicts: Conflict[] = [];
	for (const f of TOLD) {
		const c = edit[f];
		if (!c || !changedElsewhere(facts, f, c.was)) continue;
		const yours = wanted(facts, f, c);
		// Both devices want the same: there is nothing to choose.
		if (!same(f, yours, facts[f]))
			conflicts.push({ fact: f, yours, theirs: facts[f], at: facts.set[f] });
	}
	const n = edit.names;
	if (n && n.was.set !== facts.set.names && !sameNames(n.was.names, facts.names)) {
		const yours = [...n.was.names.filter((x) => !n.remove.includes(x)), ...n.add.map(foldName)];
		if (!sameNames(yours, facts.names))
			conflicts.push({
				fact: 'names',
				yours: yours.join(' · '),
				theirs: facts.names.join(' · '),
				at: facts.set.names
			});
	}
	for (const cover of covered.conflicts)
		conflicts.push({ fact: 'cover', yours: '', theirs: '', at: cover.theirs.at, cover });
	if (moved)
		conflicts.push({
			fact: 'kind',
			yours: kind.to,
			theirs: facts.kind!.is,
			at: facts.kind!.set
		});
	if (conflicts.length > 0) return { kind: 'conflict', conflicts };

	const k = copy(facts);
	const told: SeriesUndo['told'] = {};
	const changed: Fact[] = [];
	for (const f of TOLD) {
		const c = edit[f];
		if (!c) continue;
		const before = { was: k[f], set: k.set[f], seen: k.seen[f] };
		const says = sourceWord(k, f);
		const to = wanted(k, f, c);
		// Typed back to what the source says, or asked for it: the source's again. A show's title
		// only when asked for, as `follow` has it: its source is its first season's.
		const typedBack = !(ofSeasons && f === 'title') && same(f, to, says ?? '');
		const given = k.set[f] !== null && says !== null && (!('to' in c) || typedBack);
		if (given) giveBack(k, f, at);
		else {
			// A title's spaces are folded when it is saved, so only the very same one is no change.
			if (!('to' in c) || (f === 'title' ? to === k.title : same(f, to, k[f]))) continue;
			if (k.set[f] === null) {
				k.source[f] = k[f];
				// The words the page showed: newer ones that came while it was open are offered after.
				// A synopsis's are gone by then: none at all is what differs from whatever it says now.
				const shown = isStill(k, f, c.was) || c.was.set !== null;
				k.seen[f] = shown ? k[f] : f === 'description' ? '' : c.was.value;
			}
			k.set[f] = at;
			show(k, f, to, at);
			if (f === 'title') k.removed = without(k.removed, to);
		}
		told[f] = { ...before, now: signed(f, k[f]), given };
		changed.push(f);
	}

	let edited: SeriesUndo['names']['edited'] = null;
	if (n) {
		const taken = [...new Set(n.remove)].filter((x) => k.names.includes(x));
		for (const x of taken) {
			dropName(k, x);
			k.removed.push(x);
		}
		const added: string[] = [];
		for (const raw of n.add) {
			const x = foldName(raw);
			if (folded(['', k.title, ...k.names]).has(x)) continue;
			k.names.push(x);
			k.removed = k.removed.filter((r) => foldName(r) !== x);
			added.push(x);
		}
		if (taken.length > 0 || added.length > 0) {
			k.set.names = at;
			edited = { added, taken };
			changed.push('names');
		}
	}

	const kept: SeriesUndo['kept'] = {};
	for (const f of TOLD) {
		const words = edit.keep?.[f];
		if (words === undefined || k.set[f] === null || k.seen[f] === null) continue;
		if (same(f, words, k.seen[f])) continue;
		kept[f] = { was: k.seen[f], now: words };
		k.seen[f] = words;
	}
	if (covered.undo.length > 0) changed.push('cover');
	let kinded: KindUndo | undefined;
	if (kind) {
		const was = facts.kind!;
		const now = kindSet(was, kind.to, at);
		k.kind = now;
		kinded = { was, now };
		changed.push('kind');
	}
	if (changed.length === 0 && Object.keys(kept).length === 0) return { kind: 'same' };
	return {
		kind: 'saved',
		facts: k,
		changed: FACTS.filter((f) => changed.includes(f)),
		undo: {
			seriesId,
			at,
			told,
			names: {
				was: facts.names,
				now: k.names,
				old: facts.old,
				removed: facts.removed,
				set: facts.set.names,
				edited
			},
			kept,
			...(covered.undo.length > 0 ? { cover: covered.undo } : {}),
			...(kinded ? { kind: kinded } : {})
		}
	};
}

// ---- UNDO ----------------------------------------------------------------------------

export type PutBack = {
	facts: SeriesFacts;
	/** The facts that went back, and the ones someone changed since. */
	back: Fact[];
	not: Fact[];
	/** KEEP THESE went back: the source's words are offered again. */
	offered: Told[];
	/** Pressed again: everything is already as it was. */
	already: boolean;
	/** The covers to write back, each as it was. */
	covers: CoverUndo[];
	/** One stayed because the picture it had is gone. */
	lost: boolean;
};

/**
 * UNDO of one save: each fact as it was, whose it was with it, unless someone
 * changed it since; the others still go back. The source's own words are never
 * put back: a fact that was the source's shows what it says now.
 */
export function putBack(
	facts: SeriesFacts,
	u: SeriesUndo,
	coverNow: CoverNow = () => null,
	has: (picture: string) => boolean = () => true,
	mayBe: MayBe = anyKind
): PutBack {
	const k = copy(facts);
	const back: Fact[] = [];
	const not: Fact[] = [];
	const offered: Told[] = [];
	const asked = TOLD.filter((f) => u.told[f]);
	const isBefore = (f: Told) => {
		const t = u.told[f]!;
		return k.set[f] === t.set && (t.set === null || k[f] === t.was);
	};
	const namesBefore =
		!u.names.edited || (k.set.names === u.names.set && sameSet(k.names, u.names.was));
	const covers = putBackCovers(u.cover ?? [], coverNow, has);
	const sameKind = (a: KindFact | undefined, b: KindFact) => a?.is === b.is && a.set === b.set;
	const kindBefore = !u.kind || sameKind(k.kind, u.kind.was);
	const already =
		(asked.length > 0 || u.names.edited !== null || covers.already || !!u.kind) &&
		asked.every(isBefore) &&
		namesBefore &&
		kindBefore &&
		(covers.already || !u.cover?.length);
	const lost = covers.lost.length > 0;
	if (already) return { facts: k, back, not, offered, already, covers: [], lost };
	if (covers.back.length > 0) back.push('cover');
	if (covers.not.length > 0) not.push('cover');
	if (u.kind && !kindBefore) {
		// A chapter that came since would be a book in the kind it had.
		if (sameKind(k.kind, u.kind.now) && mayBe(u.kind.now.is, u.kind.was.is)) {
			k.kind = { ...u.kind.was };
			back.push('kind');
		} else not.push('kind');
	}

	const untouchedNames = sameList(k.names, u.names.now);
	for (const f of asked) {
		const t = u.told[f]!;
		if (t.given ? k.set[f] !== null : k.set[f] !== u.at || signed(f, k[f]) !== t.now) {
			not.push(f);
			continue;
		}
		back.push(f);
		const says = sourceWord(k, f);
		if (t.set !== null) {
			// The reader's own again, over what the source says now.
			if (t.given) {
				k.source[f] = k[f];
				k.seen[f] = t.seen;
			}
			k[f] = t.was;
			k.set[f] = t.set;
		} else if (says !== null) {
			k[f] = says;
			k.set[f] = k.source[f] = k.seen[f] = null;
		} else {
			// Moved to a source that hasn't spoken yet: as the move would have left it.
			k[f] = t.was;
			if (f === 'title') k.source.title = t.was;
			else k.set[f] = k.source[f] = null;
		}
	}

	const titleBack = back.includes('title');
	const namesMine = u.names.edited !== null && k.set.names === u.at;
	if (untouchedNames && (titleBack || !u.told.title) && (namesMine || !u.names.edited)) {
		if (titleBack || namesMine) {
			k.names = [...u.names.was];
			k.old = [...u.names.old];
			k.removed = [...u.names.removed];
		}
	} else {
		const restore = (name: string) => {
			if (name === k.title || k.names.includes(name)) return;
			k.names.push(name);
			const old = u.names.old.find((o) => o.name === name);
			if (old) k.old.push(old);
		};
		if (titleBack) {
			const { now } = u.told.title!;
			if (u.names.was.includes(now)) restore(now);
			if (u.names.removed.includes(now) && !k.removed.includes(now)) k.removed.push(now);
		}
		if (namesMine) {
			const { added, taken } = u.names.edited!;
			for (const x of added) {
				dropName(k, x);
				k.removed.push(...u.names.removed.filter((r) => foldName(r) === x));
			}
			k.removed = k.removed.filter((x) => !taken.includes(x) || u.names.removed.includes(x));
			for (const x of taken) if (u.names.was.includes(x)) restore(x);
		}
	}
	if (u.names.edited) {
		if (namesMine) {
			back.push('names');
			k.set.names = u.names.set;
		} else not.push('names');
	}
	dropName(k, k.title);
	// The source was renamed while the reader's own title stood over it: the title it had joins the
	// names, as it does when a source's new title is followed.
	const was = u.told.title?.was;
	if (titleBack && was && was !== k.title && !k.names.includes(was) && !k.removed.includes(was)) {
		k.names.push(was);
		k.old.push({ name: was, at: u.at });
	}

	for (const f of TOLD) {
		const c = u.kept[f];
		if (!c || k.set[f] === null || k.seen[f] !== c.now) continue;
		k.seen[f] = c.was;
		offered.push(f);
	}
	return {
		facts: k,
		back: FACTS.filter((f) => back.includes(f)),
		not: FACTS.filter((f) => not.includes(f)),
		offered,
		already: back.length + not.length + offered.length === 0 && !lost,
		covers: covers.back,
		lost
	};
}
