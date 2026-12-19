import { SvelteSet } from 'svelte/reactivity';
import type { TagItem } from './books.ts';
import { hueFor } from './cover.ts';
import { count, kindLabel, sheetMeta, unitLabel } from './labels.ts';
import { isFinished, type LibraryCard, type WorkPart } from './works.ts';
import type { Kind } from './types.ts';

/**
 * What the library's SELECT keeps about a series it ticked (doc/LIBRARY.md,
 * "A selection outlives the shelf").
 *
 * The selection outlives a shelf, a kind, a filter or a tag changing, so it
 * holds series the grid no longer draws. Every bulk action that reads facts
 * off a selected series (GROUP's rows and its BY HAND order, HIDE's question
 * about a Work, FOLD's languages, UNHIDE's "all hidden", DELETE's titles,
 * SHOW's list) reads them here, not off the cards on screen, where a series
 * ticked on one shelf and then out of sight would be silently left out of
 * GROUP. These are those facts, noted while the series was on screen and refreshed each
 * time it is drawn again. The server stays the judge of every action: a fact
 * gone stale since it was noted only words a sheet, never decides a write.
 */
/**
 * The show facts one GROUP row's second line draws beyond the card: the
 * season's source, its AniList year and how many episodes are on disk.
 * Server-read (`season-facts.ts`, `showRowFacts`), because no card carries
 * them.
 */
/**
 * A show row's facts (`/series/facts`, the loads' `groupFacts`). `merged`:
 * the series already holds a merged season; absent in an answer kept from
 * before it was sent, which reads as not merged, as every answer did.
 */
export type ShowFacts = {
	source: string | null;
	year: number | null;
	here: number;
	merged?: boolean;
};

export type Picked = {
	id: number;
	title: string;
	hue: number;
	addedAt: number;
	cover: number | null;
	kind: Kind;
	entryCount: number;
	/** The row's second line, as GROUP's sheet draws it: "MANGA · 58 CH. · 41 READ". */
	meta: string;
	/** Finished entries: WATCHED on a show's row (the card's own `readCount`). */
	readCount?: number;
	/** A show's own line (`<SOURCE> · 12 EP. · 2026 · 6 WATCHED · 3 HERE`), when the page read it. */
	show?: ShowFacts | null;
	/**
	 * Already a merged show (`show.merged`, where the page read it): GROUP does
	 * not offer ONE SHOW for a selection holding one, since `mergeSeasons`
	 * refuses a season already merged. Absent where nothing said so.
	 */
	merged?: boolean;
	/**
	 * The Work it is a part of, as its tile or card said: HIDE asks first about
	 * a Work, past the first page as well as on it.
	 */
	work: { id: number; name: string } | null;
	/** The Work GROUP's row names ("IN <WORK> · MOVES HERE"): a Work tile's own name too. */
	inWork: string | null;
	hidden: boolean;
	/** FOLD AS LANGUAGES reads these three (doc/EDITIONS.md). */
	language: string | null;
	languages: string[] | undefined;
	/** `SeriesCard.alone`; absent where no card said so, which FOLD reads as not alone. */
	alone?: boolean;
};

/** The facts of what is selected, in the order it was selected; ids never seen are left out. */
export function pickedInOrder(ids: Iterable<number>, facts: ReadonlyMap<number, Picked>): Picked[] {
	const out: Picked[] = [];
	for (const id of ids) {
		const f = facts.get(id);
		if (f) out.push(f);
	}
	return out;
}

/**
 * How many selected ids the page has never drawn: SELECT ALL takes the
 * shelf's pages not yet loaded by id alone (doc/LIBRARY.md, "Pages").
 */
export function unseenCount(ids: Iterable<number>, facts: ReadonlyMap<number, Picked>): number {
	let n = 0;
	for (const id of ids) if (!facts.has(id)) n++;
	return n;
}

/**
 * The first few titles, so DELETE's question names what it is about:
 * "A, B, C AND 4 MORE". The count is the whole selection's, seen or not.
 */
export function titlesLine(ids: Iterable<number>, facts: ReadonlyMap<number, Picked>): string {
	const all = [...ids];
	const names = pickedInOrder(all, facts).map((p) => p.title);
	if (names.length === 0) return '';
	const shown = names.slice(0, 3);
	const rest = all.length - shown.length;
	const line = shown.join(', ').toUpperCase();
	return rest > 0 ? `${line} AND ${rest} MORE` : line;
}

/**
 * The Work a selected series is in: the page's own answer for a series it
 * draws (`workFeet`, fresh with each load), else what was noted when it was
 * ticked.
 */
export function workOf(
	id: number,
	feet: Readonly<Record<string, { id: number; name: string } | undefined>>,
	facts: ReadonlyMap<number, Picked>
): { id: number; name: string } | null {
	const here = feet[String(id)];
	if (here) return { id: here.id, name: here.name };
	return facts.get(id)?.work ?? null;
}

/**
 * The drawn series to note facts from: none while SELECT is off or nothing is
 * ticked, without calling `drawn` at all. Building a Picked record for every
 * loaded series and Work part (`sheetMeta` included) on each load is an O(n)
 * pass the page would pay on every reload with nothing selected. What
 * the skipped pass would have dropped is still dropped: `refreshFacts` with no
 * drawn series forgets every fact not selected or held, which is how SHOW's
 * held rows keep theirs while the last tick is undone in the sheet.
 */
export function drawnToNote(
	selecting: boolean,
	selected: ReadonlySet<number>,
	drawn: () => Iterable<Picked>
): Iterable<Picked> {
	return selecting && selected.size > 0 ? drawn() : [];
}

/**
 * Note the facts of every drawn series that is selected, and forget those of
 * series no longer selected -- except `held`, the rows SHOW lists while it is
 * open, whose untick is undone where it was made. Returns the changes, so a
 * reactive map is only written when something changed (writing it each time
 * would re-run every reader of it).
 */
export function refreshFacts(
	selected: ReadonlySet<number>,
	facts: ReadonlyMap<number, Picked>,
	drawn: Iterable<Picked>,
	held: ReadonlySet<number> = new Set()
): { set: Picked[]; drop: number[] } {
	const set: Picked[] = [];
	for (const p of drawn) {
		if (!selected.has(p.id)) continue;
		const had = facts.get(p.id);
		if (!had || !samePicked(had, p)) set.push(p);
	}
	const drop: number[] = [];
	for (const id of facts.keys()) if (!selected.has(id) && !held.has(id)) drop.push(id);
	return { set, drop };
}

function samePicked(a: Picked, b: Picked): boolean {
	return (
		a.title === b.title &&
		a.hue === b.hue &&
		a.addedAt === b.addedAt &&
		a.cover === b.cover &&
		a.kind === b.kind &&
		a.entryCount === b.entryCount &&
		a.meta === b.meta &&
		a.readCount === b.readCount &&
		a.show?.source === b.show?.source &&
		a.show?.year === b.show?.year &&
		a.show?.here === b.show?.here &&
		a.merged === b.merged &&
		a.work?.id === b.work?.id &&
		a.work?.name === b.work?.name &&
		a.inWork === b.inWork &&
		a.hidden === b.hidden &&
		a.language === b.language &&
		a.alone === b.alone &&
		(a.languages ?? []).join(',') === (b.languages ?? []).join(',')
	);
}

/** A Work as the page names it: what `Picked.work` holds. */
type WorkName = { id: number; name: string };

/**
 * A series card's facts, as a selection keeps them: a library tile in no
 * Work, or a search's title hit (the search answers the same card shape,
 * `LibraryCard & { why }`). `work` is the Work it is a part of, where the
 * page knows it.
 */
export function pickedOfCard(
	c: LibraryCard,
	work: WorkName | null,
	show: ShowFacts | null = null
): Picked {
	return {
		id: c.id,
		title: c.title,
		hue: c.hue,
		addedAt: c.addedAt,
		cover: c.cover,
		kind: c.kind,
		entryCount: c.entryCount,
		readCount: c.readCount,
		meta: sheetMeta(c),
		show,
		merged: show?.merged === true,
		work,
		inWork: work?.name ?? null,
		hidden: c.hidden,
		language: c.language ?? null,
		languages: c.languages,
		alone: c.alone
	};
}

/**
 * A series on a person's or a tag's page, as a selection keeps it. `meta` is the page's
 * own line, READ as a flag; a show's row draws `show` and `readCount` instead.
 */
export function pickedOfItem(
	i: TagItem,
	work: WorkName | null,
	show: ShowFacts | null = null
): Picked {
	return {
		id: i.seriesId,
		title: i.title,
		hue: hueFor(i.title),
		addedAt: i.addedAt,
		cover: i.cover,
		kind: i.kind,
		entryCount: i.entries,
		readCount: i.readCount,
		meta: `${kindLabel(i.kind)} · ${count(i.entries)} ${unitLabel(i.kind)}${i.read ? ' · READ' : ''}`,
		show,
		merged: show?.merged === true,
		work,
		inWork: work?.name ?? null,
		hidden: i.hidden,
		// FOLD is the grid's: a person page's series never folded from here.
		language: null,
		languages: undefined
	};
}

/**
 * A Work's part, as a selection keeps it: a part of a Work tile in the
 * library, or of a Work the search found by name. `inWork` is the Work's own
 * name, which GROUP's row reads ("IN <WORK> · MOVES HERE").
 */
export function pickedOfPart(
	p: WorkPart,
	inWork: string,
	work: WorkName | null,
	show: ShowFacts | null = null
): Picked {
	return {
		id: p.seriesId,
		title: p.title,
		hue: hueFor(p.title),
		addedAt: p.addedAt,
		cover: p.cover,
		kind: p.kind,
		entryCount: p.entries,
		readCount: p.read,
		meta: `${kindLabel(p.kind)} · ${count(p.entries)} ${unitLabel(p.kind)}${isFinished(p) ? ' · READ ✓' : ''}`,
		show,
		merged: show?.merged === true,
		work,
		inWork,
		hidden: p.hidden,
		// FOLD is the grid's: a Work's part is never folded from a selection.
		language: null,
		languages: undefined
	};
}

/**
 * How a Work's row stands in a selection (the search's Work hit): every
 * part ticked, some, or none. A tap on a row not wholly ticked ticks the rest,
 * as a Work tile's does; a tap on a wholly ticked one unticks every part.
 */
export function workTicks(
	parts: readonly number[],
	selected: ReadonlySet<number>
): { ticked: number; total: number; state: 'all' | 'some' | 'none' } {
	const ticked = parts.filter((id) => selected.has(id)).length;
	const total = parts.length;
	const state = total > 0 && ticked === total ? 'all' : ticked > 0 ? 'some' : 'none';
	return { ticked, total, state };
}

/** The ids a tap on a Work's row ticks (`add`) or unticks (`remove`). */
export function workTap(
	parts: readonly number[],
	selected: ReadonlySet<number>
): { add: number[]; remove: number[] } {
	if (workTicks(parts, selected).state === 'all') return { add: [], remove: [...parts] };
	return { add: parts.filter((id) => !selected.has(id)), remove: [] };
}

/**
 * A selection on its way between the library and the search (doc/LIBRARY.md,
 * "What ends SELECT"): the ids in the order they were ticked,
 * their facts, and the address it is going to.
 */
export type Carried = {
	ids: number[];
	facts: Picked[];
	/** Where the navigation that carries it lands: `pathname + search`. */
	to: string;
};

/**
 * The one selection in flight, in this tab's memory and nowhere else: not the
 * URL (a link or a new tab must not arrive selecting), not history state (a
 * reload must end SELECT, and a browser keeps history state across one), not
 * storage. So a reload or a new tab starts with none, and a client-side
 * navigation -- a tap, ←, Android's back, the browser's forward -- carries it.
 * Only the browser writes it: on the server this module is shared by every
 * request, so `carrySelection` refuses to write there.
 */
let inFlight: Carried | null = null;

export function carrySelection(c: Carried): void {
	if (typeof window === 'undefined') return;
	inFlight = { ids: [...c.ids], facts: [...c.facts], to: c.to };
}

/**
 * The selection carried to `here` (`pathname + search`), taken once. One
 * carried anywhere else is dropped: a navigation that was cancelled or
 * redirected must not leave a selection for the next arrival to pick up.
 */
export function takeCarried(here: string): Carried | null {
	const c = inFlight;
	inFlight = null;
	return c && c.to === here ? c : null;
}

/** Where a URL lands, as `Carried.to` and `takeCarried` compare it. */
export const landing = (u: URL): string => `${u.pathname}${u.search}`;

/**
 * The facts of `want` among cards the library answered by id (POST
 * `/api/library`, the grid's own card shape): a series in no Work as itself,
 * a Work tile's wanted parts as parts. A wanted id the answer does not hold
 * (deleted since, or hidden with reveal off) is simply absent.
 */
export function pickedOfCards(
	cards: readonly LibraryCard[],
	want: ReadonlySet<number>,
	show: Readonly<Record<string, ShowFacts>> = {}
): Picked[] {
	const out: Picked[] = [];
	for (const c of cards) {
		if (!c.tile) {
			if (want.has(c.id)) out.push(pickedOfCard(c, null, show[String(c.id)] ?? null));
			continue;
		}
		const work = { id: c.tile.id, name: c.tile.name };
		for (const p of c.tile.parts)
			if (want.has(p.seriesId))
				out.push(pickedOfPart(p, c.tile.name, work, show[String(p.seriesId)] ?? null));
	}
	return out;
}

/** How many ids at most one by-id read answers: the grid's own cap. */
export const FACTS_MAX = 10_000;

/**
 * What a by-id read answered: the facts of the wanted ids it found, and
 * the ids the library itself says are gone (deleted since, or hidden under the
 * request's reveal). An id in neither was not answered (past a cap, or a
 * chunk that failed) and is not gone.
 */
export type FactsAnswer = { picked: Picked[]; missing: number[] };

/**
 * How long a show-facts read waits before it is given up. The page's asks are
 * one chain (`+page.svelte`, `noteShowFacts`), and a sheet waits on that
 * chain before it takes its rows, so a request that never answers must end in
 * `null` rather than leave every later ask queued behind it for the life of
 * the page. The same bound DELETE's held read takes
 * (`HELD_READ_MS`, `search/SelectionBar.svelte`).
 */
export const SHOW_FACTS_WAIT_MS = 3000;

/**
 * How long a read of the library itself may take: a page of the grid
 * (`+page.svelte`'s `fetchPage`), SELECT ALL's id read, and the by-id read
 * (`readFacts`, its show facts included). 30 s against a measured
 * 6,800-series library (doc/LIBRARY.md, "Pages"); far past what any of them
 * takes, short of a stall held for the life of the page.
 */
export const LIBRARY_READ_WAIT_MS = 30_000;

/**
 * A fetch given up after `waitMs`, its body read (`read`) inside the bound so a
 * stream that stalls after the headers ends too. A timer and a controller, not
 * `AbortSignal.timeout`: that is Chrome 103, an old TV box's WebView (minSdk 23,
 * doc/TV-APP.md) may not have it, and a throw there would read as every such
 * read failing. The controller goes back to Chrome 66. Throws as `fetch` does;
 * a read past the bound throws an `AbortError`.
 */
export async function fetchWithin<T>(
	url: string,
	init: RequestInit,
	waitMs: number,
	read: (res: Response) => Promise<T>
): Promise<T> {
	const asking = new AbortController();
	const timer = setTimeout(() => asking.abort(), waitMs);
	try {
		return await read(await fetch(url, { ...init, signal: asking.signal }));
	} finally {
		clearTimeout(timer);
	}
}

/**
 * A show's row facts (GROUP's meta line) for a by-id read: a second ask, because
 * the card the library answers carries no source, year or file count. A read
 * that fails leaves the rows without the line rather than failing the cards.
 * The library page's later pages ask it too (`+page.svelte`), since the load's
 * `groupFacts` only covers its own first page. Bounded (`SHOW_FACTS_WAIT_MS` for the
 * page chain's asks, `LIBRARY_READ_WAIT_MS` for `readFacts`' larger ones), so a
 * stalled request cannot hold the chain.
 */
export async function readShowFacts(
	ids: readonly number[],
	waitMs: number = SHOW_FACTS_WAIT_MS
): Promise<Record<string, ShowFacts> | null> {
	try {
		return await fetchWithin(
			'/series/facts',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ids })
			},
			waitMs,
			async (res) => (res.ok ? ((await res.json()) as Record<string, ShowFacts>) : null)
		);
	} catch {
		return null;
	}
}

/**
 * The facts of `ids` from the library by id, in chunks of `FACTS_MAX`
 * since the server reads no more than that at once, each bounded by
 * `LIBRARY_READ_WAIT_MS`. Null when nothing could be asked; a chunk that fails
 * or outlasts the bound after one that answered keeps what came back.
 */
export async function readFacts(ids: readonly number[]): Promise<FactsAnswer | null> {
	const out: FactsAnswer = { picked: [], missing: [] };
	for (let at = 0; at < ids.length; at += FACTS_MAX) {
		const chunk = ids.slice(at, at + FACTS_MAX);
		try {
			// Bounded as a page of the grid is: a POST that never answers would
			// hold `UnseenFacts.fill`, and GROUP, HIDE's sheet and DELETE behind
			// it, until ✕. Past the bound it is a failed chunk, and their
			// refusals (N NOT READ) say so.
			const got = await fetchWithin(
				'/api/library',
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ ids: chunk })
				},
				LIBRARY_READ_WAIT_MS,
				async (res) =>
					res.ok ? ((await res.json()) as { series: LibraryCard[]; missing?: number[] }) : null
			);
			if (!got) return at === 0 ? null : out;
			const { series, missing } = got;
			// The library read's bound, not the page chain's 3 s: a chunk is up to
			// FACTS_MAX ids, about five queries an anime row, and a cut-off read
			// would leave its rows without the show line, unsaid.
			const show = await readShowFacts(chunk, LIBRARY_READ_WAIT_MS);
			out.picked.push(...pickedOfCards(series, new Set(chunk), show ?? {}));
			out.missing.push(...(missing ?? []));
		} catch {
			return at === 0 ? null : out;
		}
	}
	return out;
}

/**
 * How many of SHOW's ids the read took out and are still out: named
 * missing, and neither ticked again since nor drawn with facts. A series
 * taken out and then ticked by hand from a tile or a hit is listed, so it is
 * not also counted as TAKEN OUT.
 */
export function goneCount(
	ids: readonly number[],
	gone: ReadonlySet<number>,
	selected: ReadonlySet<number>,
	facts: ReadonlyMap<number, Picked>
): number {
	let n = 0;
	for (const id of ids) if (gone.has(id) && !selected.has(id) && !facts.has(id)) n++;
	return n;
}

/**
 * Filling in the facts of selected series the page never drew: SELECT
 * ALL's pages not loaded, so SHOW lists them and GROUP counts them. One read
 * for every selected id without facts that is not already being asked or
 * already answered as gone. An id the library names as missing (deleted
 * since, or hidden with reveal off: hidden means hidden) is taken out of the
 * selection and counted in `gone`, so no bulk action posts a series the
 * reader cannot see; an id it merely did not answer stays selected and
 * unlisted, as an offline read leaves it. A read that answers after `reset`
 * (✕, a bulk action's success) is dropped. Reactive sets, so SHOW redraws as
 * it lands.
 *
 * `fill` settles only once every read in flight has, its own and any an
 * earlier call started: GROUP tapped while SELECT ALL's own read is out must
 * open on every selected series, since its sheet takes its rows once, on open.
 */
export class UnseenFacts {
	/** Ids being asked for now. */
	readonly asking = new SvelteSet<number>();
	/** Ids the library named as missing, taken out of the selection. */
	readonly gone = new SvelteSet<number>();
	#gen = 0;
	readonly #pending = new Set<Promise<void>>();
	readonly #read: (ids: readonly number[]) => Promise<FactsAnswer | null>;

	constructor(read: (ids: readonly number[]) => Promise<FactsAnswer | null> = readFacts) {
		this.#read = read;
	}

	async fill(
		selected: Set<number>,
		facts: Map<number, Picked>,
		held: () => ReadonlySet<number> = () => new Set()
	): Promise<void> {
		const want = [...selected].filter(
			(id) => !facts.has(id) && !this.asking.has(id) && !this.gone.has(id)
		);
		if (want.length > 0) {
			const read = this.#ask(want, selected, facts, held);
			this.#pending.add(read);
			void read.then(() => this.#pending.delete(read));
		}
		await Promise.all([...this.#pending]);
	}

	async #ask(
		want: number[],
		selected: Set<number>,
		facts: Map<number, Picked>,
		held: () => ReadonlySet<number>
	): Promise<void> {
		const gen = this.#gen;
		for (const id of want) this.asking.add(id);
		const got = await this.#read(want).catch(() => null);
		if (gen !== this.#gen) return;
		for (const id of want) this.asking.delete(id);
		// Not asked: offline, or the server refused. They stay selected and
		// unlisted, and the next SHOW asks again.
		if (!got) return;
		const keep = held();
		for (const p of got.picked) if (selected.has(p.id) || keep.has(p.id)) facts.set(p.id, p);
		const asked = new Set(want);
		for (const id of got.missing) {
			if (!asked.has(id) || facts.has(id)) continue;
			this.gone.add(id);
			selected.delete(id);
		}
	}

	reset(): void {
		this.#gen++;
		this.#pending.clear();
		this.asking.clear();
		this.gone.clear();
	}
}
