import { noCase } from './check.ts';

/**
 * A library file opened into a library that has series: what happens to each
 * (doc/LIBRARY-FILE.md, "The merge"). The preview draws what this answers and the
 * write follows it, so the two can't disagree.
 *
 * Nothing here is lost: new series come in, reading only moves forward, and what
 * this library already says stays, unless the reader ticked otherwise.
 */

/** Where an entry was read to, and by whom its series is known. */
export type Mark = {
	url: string;
	formerUrls: readonly string[];
	file: string;
	label: string;
	/** Its number and season, for one whose address changed. */
	number: number;
	season: number | null;
	/** The key of the book or the season it is, when that isn't its series' own. */
	home: string | null;
	readAt: number | null;
	unreadAt: number | null;
	openedAt: number | null;
	position: number | null;
	offset: number | null;
};
/** A series by every key it is known by. */
export type Keys = {
	key: string | null;
	/** Its seasons' and its grouped books'. */
	partKeys: readonly string[];
	/** Of those, its seasons'. */
	seasonKeys: readonly string[];
	formerKeys: readonly string[];
	/** For one with no key at all: its title, and when it was made, which its file keeps. */
	title: string;
	addedAt: number;
	kind: string;
};
export type Facts = Keys & {
	rating: number;
	favourite: boolean;
	shelves: readonly string[];
	marks: readonly Mark[];
};
export type HereFacts = Facts & { id: number };

// ---- the same series -------------------------------------------------------------------

/**
 * Finds this library's series of a file's, by key and never by a chapter's
 * address: two mirrors of one site give theirs the same paths.
 *
 * Where several would do, one the viewer is `shown` goes first: what they see
 * change is then the same whether or not another is hidden from them.
 */
export function finder(
	here: readonly (Keys & { id: number })[],
	shown: (id: number) => boolean = () => true
) {
	const own = new Map<string, number[]>();
	const part = new Map<string, number[]>();
	const former = new Map<string, number[]>();
	const keyless = new Map<string, number[]>();
	const unnamed = (k: Keys) => `${k.kind} ${k.addedAt} ${k.title}`;
	const add = (m: Map<string, number[]>, k: string, id: number) => {
		const on = m.get(k);
		if (!on) m.set(k, [id]);
		// Once a key: a group says its book's again for every chapter of it.
		else if (on.at(-1) !== id) on.push(id);
	};
	const best = (ids: readonly number[] = []): number | null => ids.find(shown) ?? ids[0] ?? null;
	for (const s of here) {
		if (s.key !== null) add(own, s.key, s.id);
		for (const k of s.partKeys) add(part, k, s.id);
		for (const k of s.formerKeys) add(former, k, s.id);
		if (s.key === null && s.partKeys.length === 0) add(keyless, unnamed(s), s.id);
	}
	const holds = (k: string) => best([...new Set([...(own.get(k) ?? []), ...(part.get(k) ?? [])])]);
	return {
		/** Whose book or season this is. */
		holds,
		/** Its own key, then its parts', then one this library moved away from, then one the file did. */
		find(s: Keys): number | null {
			const keys = [...new Set([...(s.key === null ? [] : [s.key]), ...s.partKeys])];
			const on = (f: (k: string) => number | null, list: readonly string[]) =>
				best([...new Set(list.flatMap((k) => f(k) ?? []))]);
			return (
				on(holds, keys) ??
				on((k) => best(former.get(k)), keys) ??
				on(holds, s.formerKeys) ??
				(keys.length === 0 ? best(keyless.get(unnamed(s))) : null)
			);
		}
	};
}

// ---- the same entry --------------------------------------------------------------------

/**
 * Pairs a file's entries with this library's, each with one at most: by address,
 * a former one too, else by file, else by number and season. Addresses first for
 * all of them, or one found by its number would take another's. Among numbers,
 * those with something read go first, so what has none never changes the rest.
 *
 * `moved`: the two are one series at two sources, whose books have no name in
 * common; otherwise a number is compared only within one book or season.
 */
export function pair(
	file: readonly Mark[],
	here: readonly Mark[],
	moved = false
): (number | null)[] {
	const out: (number | null)[] = file.map(() => null);
	const taken = new Set<number>();
	const index = (of: (m: Mark) => string[]) => {
		const m = new Map<string, number[]>();
		here.forEach((e, i) => {
			for (const k of of(e)) m.set(k, [...(m.get(k) ?? []), i]);
		});
		return (k: string) => (m.get(k) ?? []).find((i) => !taken.has(i));
	};
	const take = (i: number, at: number | undefined) => {
		if (at === undefined || out[i] !== null) return;
		out[i] = at;
		taken.add(at);
	};
	const address = (e: Mark) => (e.url === '' ? [] : [`${e.home ?? ''}\n${e.url}`]);
	const anyAddress = (e: Mark) =>
		[e.url, ...e.formerUrls]
			.filter((u) => u !== '')
			.map((u) => `${moved ? '' : (e.home ?? '')}\n${u}`);
	const byAddress = index(address);
	file.forEach((e, i) => address(e).forEach((k) => take(i, byAddress(k))));
	const byAny = index(anyAddress);
	file.forEach((e, i) => anyAddress(e).forEach((k) => take(i, byAny(k))));
	const byFile = index((e) => (e.url === '' && e.file !== '' ? [e.file] : []));
	file.forEach((e, i) => e.url === '' && e.file !== '' && take(i, byFile(e.file)));
	const numbered = (e: Mark) => `${moved ? '' : (e.home ?? '')}\n${e.season ?? ''}\n${e.number}`;
	const byNumber = index((e) => [numbered(e)]);
	for (const read of [true, false])
		file.forEach((e, i) => {
			if (marked(e) === read) take(i, byNumber(numbered(e)));
		});
	return out;
}

/** Something to say of reading. */
export const marked = (m: Mark): boolean =>
	m.readAt !== null || m.openedAt !== null || m.unreadAt !== null;

// ---- how far ---------------------------------------------------------------------------

export type Progress = Pick<Mark, 'readAt' | 'unreadAt' | 'openedAt' | 'position' | 'offset'>;

const further = (a: Progress, b: Progress) =>
	(a.position ?? -1) > (b.position ?? -1) ||
	(a.position !== null && a.position === b.position && (a.offset ?? 0) > (b.offset ?? 0));

/**
 * One entry after the merge. Forward only: read here stays read, a place here that
 * is further stays, and one marked unread here stays unread unless the file's
 * reading is later; taken, its place is taken too, or a second open would. `moved` is whether the reader is now further than here.
 */
export function readAfter(here: Progress, file: Progress): { now: Progress; moved: boolean } {
	const now = { ...here };
	let moved = false;
	const since = (at: number | null) => now.unreadAt === null || (at !== null && at > now.unreadAt);
	if (here.readAt === null && file.readAt !== null && since(file.readAt)) {
		now.readAt = file.readAt;
		// As finishing it here does.
		now.unreadAt = null;
		moved = true;
	}
	if (since(file.openedAt)) {
		if (further(file, here)) {
			now.position = file.position;
			now.offset = file.offset;
			if (now.readAt === null) moved = true;
		}
		if (file.openedAt !== null && (here.openedAt === null || file.openedAt > here.openedAt))
			now.openedAt = file.openedAt;
	}
	return { now, moved };
}

// ---- the whole series ------------------------------------------------------------------

export type Verdict = {
	/** `moves`: read further in the file. `stays`: read further here. `same`: neither. */
	what: 'new' | 'moves' | 'stays' | 'same';
	/** The furthest chapter read on each side, and after. Null where none is. */
	here: string | null;
	file: string | null;
	after: string | null;
	rating: number;
	/** Rated on both sides, and not alike. */
	ratingsDiffer: boolean;
	/** Unrated here, and rated by the file. */
	ratingTaken: boolean;
	favourite: boolean;
	/** A FAV only in the file. */
	favouriteGained: boolean;
	/** Shelves of the file's it isn't on here. */
	shelvesGained: string[];
};

/** Its furthest read one, as its label says it. */
function furthest(marks: readonly { mark: Mark; readAt: number | null }[]): string | null {
	let best: Mark | null = null;
	for (const { mark, readAt } of marks) {
		if (readAt === null) continue;
		const a = [mark.season ?? 0, mark.number];
		const b = best ? [best.season ?? 0, best.number] : null;
		if (!b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) best = mark;
	}
	return best?.label ?? null;
}

/**
 * What the file does to one series. `takeRatings` is the reader's tick. `pairs`
 * is `pair`'s answer for `file.marks`, when the caller has it. `seasons`, beside
 * `file.marks`, is each one's season number here (`Match.seasons`, facts.ts): a
 * chapter only the file has comes in under it, so what is read after is ordered
 * by it, while the file's own furthest keeps the file's numbers.
 */
export function merged(
	file: Facts,
	here: Facts | null,
	opts: {
		takeRatings?: boolean;
		moved?: boolean;
		pairs?: (number | null)[];
		seasons?: readonly (number | null)[];
	} = {}
): Verdict {
	const fileMarks = file.marks.map((mark) => ({ mark, readAt: mark.readAt }));
	if (!here) {
		const at = furthest(fileMarks);
		return {
			what: 'new',
			here: null,
			file: at,
			after: at,
			rating: file.rating,
			ratingsDiffer: false,
			ratingTaken: false,
			favourite: file.favourite,
			favouriteGained: false,
			shelvesGained: [...file.shelves]
		};
	}
	const pairs = opts.pairs ?? pair(file.marks, here.marks, opts.moved);
	const after = here.marks.map((mark) => ({ mark, readAt: mark.readAt }));
	let moves = false;
	const readThere = new Set<number>();
	file.marks.forEach((f, i) => {
		const at = pairs[i];
		if (at === null) {
			// Read in a chapter this library has never listed: it comes in with it.
			if (f.readAt !== null || f.position !== null) moves = true;
			const season = opts.seasons ? opts.seasons[i] : f.season;
			after.push({ mark: season === f.season ? f : { ...f, season }, readAt: f.readAt });
			return;
		}
		if (f.readAt !== null) readThere.add(at);
		const { now, moved } = readAfter(here.marks[at], f);
		if (moved) moves = true;
		after[at] = { mark: here.marks[at], readAt: now.readAt };
	});
	const more = here.marks.some((h, i) => h.readAt !== null && !readThere.has(i));
	const on = new Set(here.shelves.map(noCase));
	const ratingsDiffer = here.rating > 0 && file.rating > 0 && here.rating !== file.rating;
	return {
		what: moves ? 'moves' : more ? 'stays' : 'same',
		here: furthest(here.marks.map((mark) => ({ mark, readAt: mark.readAt }))),
		file: furthest(fileMarks),
		after: furthest(after),
		rating: ratingAfter(here.rating, file.rating, opts.takeRatings),
		ratingsDiffer,
		ratingTaken: here.rating === 0 && file.rating > 0,
		favourite: here.favourite || file.favourite,
		favouriteGained: file.favourite && !here.favourite,
		shelvesGained: file.shelves.filter((s) => !on.has(noCase(s)))
	};
}

/** Here wins; unrated here takes the file's; ticked, the file's wins where it has one. */
export const ratingAfter = (here: number, file: number, take = false): number =>
	here === 0 || (take && file > 0) ? file : here;
