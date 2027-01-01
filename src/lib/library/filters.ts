import { KINDS, kindFacts } from './kinds.ts';
import { DEFAULT_MIN, minLabel, RATING_MAX } from './rating.ts';
import { dateWords, num, upper } from '../i18n/format.ts';
import { percent } from './labels.ts';
import { m } from '../paraglide/messages.js';

/**
 * The library's FILTER panel (doc/FILTERS.md). Shelves are *where*, filters
 * are *which*: every one narrows whichever shelf is showing, and they
 * combine. They live in the URL, so each choice is a link and works without
 * script:
 *
 *   ?min=8        rated 4+ (out of 10, written in five steps)
 *   ?rated=0      unrated
 *   ?public=70    PUBLIC SCORE: AniList's users give it 70%+, or TMDB's 7+
 *                 (one of 60, 70, 80, 90; each catalogue on its own scale,
 *                 doc/RATINGS.md)
 *   ?fav=1|0      favourited, not favourited
 *   ?kind=manga   one kind of the registry's (KINDS): on the library the KIND
 *                 band writes it, on a person's page FILTER's KIND row
 *   ?form=series|oneoff   FORM: a series (anything but a single book), or a
 *                 single book; replaces the SERIES and ONE-OFF shelves
 *   ?lang=ja      a language, as its two-letter code
 *   ?added=2026-08-01   added on or after that day
 *   ?dl=1|0       a chapter on disk, or none
 *   ?followed=1   followed: new chapters download on their own (doc/DOWNLOADS.md)
 *   ?progress=unread|read   never opened (not a page), or every chapter read
 *   ?hidden=1     hidden only; exists only while reveal is on
 *
 * Pure: the workstation turns these into SQL (src/lib/server/library.ts), and
 * the device filters the CACHED and KEPT shelves and a person's page with
 * `matches`.
 */

export type Filters = {
	/** Rated at least this, 1-10. Never with `unrated`. */
	min: number | null;
	unrated: boolean;
	/**
	 * PUBLIC SCORE at least this, out of 100: AniList's percent, and TMDB's
	 * tenths at a tenth of it (70 is ANILIST 70% and TMDB 7.0). One of
	 * PUBLIC_STEPS.
	 */
	publicMin: PublicStep | null;
	fav: 0 | 1 | null;
	/** One kind, inside whatever shelf or collection shows (TO READ's manga). */
	kind: FilterKind | null;
	/** FORM: a series, or a single book (a one-off); replaces the SERIES and ONE-OFF shelves. */
	form: Form | null;
	/** A two-letter code, lower case: `ja`. */
	lang: string | null;
	/** `YYYY-MM-DD`: added on or after the start of that day. */
	added: string | null;
	dl: 0 | 1 | null;
	followed: boolean;
	/** Never opened, or all read. Begun-but-unfinished is an order, not a filter (sort=progress). */
	progress: Progress | null;
	hidden: boolean;
};

export type Progress = 'unread' | 'read';
/** FORM's two answers: `oneoff` is a single book (`ONE_OFF_SQL`, server/books.ts), `series` the rest. */
export type Form = 'series' | 'oneoff';
const FORMS: readonly Form[] = ['series', 'oneoff'];
// Words are messages, called where drawn: a table made at import would be
// made once, in English, for every request (doc/I18N.md).
const FORM_LABEL: Record<Form, () => string> = {
	series: m.library_f_series,
	oneoff: m.library_f_oneoff
};
/**
 * The kinds the FILTER panel offers, in the panel's order -- the registry's
 * order (doc/KINDS.md), which is also the order `kindsAmong` and
 * the library's counts use.
 */
export const FILTER_KINDS = KINDS;
export type FilterKind = (typeof FILTER_KINDS)[number];
/**
 * The panel's word for a kind; DOUJINS and NOVELS are the filter's own plural,
 * not `kindLabel`: the KIND band's own word (`nav_shelf_*`), in capitals, so
 * the section label says what the band's chosen cell says.
 */
const KIND_LABEL: Record<FilterKind, () => string> = {
	manga: m.nav_shelf_manga,
	manhwa: m.nav_shelf_manhwa,
	doujin: m.nav_shelf_doujin,
	novel: m.nav_shelf_novel,
	anime: m.nav_shelf_anime,
	movie: m.nav_shelf_movie,
	show: m.nav_shelf_show
};
const kindWord = (k: FilterKind) => upper(KIND_LABEL[k]());
const PROGRESSES: readonly Progress[] = ['unread', 'read'];

/**
 * PUBLIC SCORE's steps, on AniList's scale: each is its own cell, and the one
 * number both catalogues are compared at (`publicScoreSql`,
 * src/lib/server/library.ts), never drawn as one number (doc/RATINGS.md).
 */
export const PUBLIC_STEPS = [60, 70, 80, 90] as const;
export type PublicStep = (typeof PUBLIC_STEPS)[number];
/** A step in each catalogue's own words: AniList's percent, TMDB's tenths. */
const publicScales = (n: PublicStep) => ({ anilist: percent(n / 100), tmdb: num(n / 10) });

export const NO_FILTERS: Filters = {
	min: null,
	unrated: false,
	publicMin: null,
	fav: null,
	kind: null,
	form: null,
	lang: null,
	added: null,
	dl: null,
	followed: false,
	progress: null,
	hidden: false
};

/** Every parameter a filter owns: CLEAR drops exactly these. */
export const FILTER_PARAMS = [
	'min',
	'rated',
	'public',
	'fav',
	'kind',
	'form',
	'lang',
	'added',
	'dl',
	'followed',
	'progress',
	'hidden'
] as const;

const bit = (raw: string | null): 0 | 1 | null => (raw === '1' ? 1 : raw === '0' ? 0 : null);

/** A real calendar day, or null: `2026-02-30` is refused, not rolled over. */
export function parseDay(raw: string | null): string | null {
	if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
	const [y, m, d] = raw.split('-').map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
		? raw
		: null;
}

/**
 * The filters in a URL. Anything malformed is simply not a filter. HIDDEN
 * without reveal is dropped here, so no query ever asks for hidden series the
 * viewer may not see. UNRATED wins over a threshold: the two can't both hold.
 */
export function parseFilters(params: URLSearchParams, reveal: boolean): Filters {
	const unrated = params.get('rated') === '0';
	const n = Number(params.get('min'));
	const min = !unrated && Number.isInteger(n) && n >= 1 && n <= RATING_MAX ? n : null;
	const lang = params.get('lang')?.toLowerCase() ?? null;
	return {
		min,
		unrated,
		// A step exactly as written: `75` or `070` is no filter, so no row is on with no cell lit.
		publicMin: PUBLIC_STEPS.find((s) => String(s) === params.get('public')) ?? null,
		fav: bit(params.get('fav')),
		kind: FILTER_KINDS.find((k) => k === params.get('kind')) ?? null,
		form: FORMS.find((x) => x === params.get('form')) ?? null,
		lang: lang && /^[a-z]{2}$/.test(lang) ? lang : null,
		added: parseDay(params.get('added')),
		dl: bit(params.get('dl')),
		followed: params.get('followed') === '1',
		progress: PROGRESSES.find((p) => p === params.get('progress')) ?? null,
		hidden: reveal && params.get('hidden') === '1'
	};
}

/**
 * How many are on: the number in the FILTER cell, and what makes a tab say
 * "44 OF 188". `countKind` false is the library's FILTER badge: the
 * KIND band says the kind itself, so the badge counts only what FILTER holds.
 */
export function activeCount(f: Filters, countKind = true): number {
	return (
		Number(f.min !== null || f.unrated) +
		Number(f.publicMin !== null) +
		Number(f.fav !== null) +
		Number(countKind && f.kind !== null) +
		Number(f.form !== null) +
		Number(f.lang !== null) +
		Number(f.added !== null) +
		Number(f.dl !== null) +
		Number(f.followed) +
		Number(f.progress !== null) +
		Number(f.hidden)
	);
}

/** Written into URL parameters, in a fixed order so the same filters are the same URL. */
export function filterParams(f: Filters): [string, string][] {
	const out: [string, string][] = [];
	if (f.unrated) out.push(['rated', '0']);
	else if (f.min !== null) out.push(['min', String(f.min)]);
	if (f.publicMin !== null) out.push(['public', String(f.publicMin)]);
	if (f.fav !== null) out.push(['fav', String(f.fav)]);
	if (f.kind) out.push(['kind', f.kind]);
	if (f.form) out.push(['form', f.form]);
	if (f.lang) out.push(['lang', f.lang]);
	if (f.added) out.push(['added', f.added]);
	if (f.dl !== null) out.push(['dl', String(f.dl)]);
	if (f.followed) out.push(['followed', '1']);
	if (f.progress) out.push(['progress', f.progress]);
	if (f.hidden) out.push(['hidden', '1']);
	return out;
}

/**
 * `params` with its filters replaced by `f`, everything else (shelf, sort,
 * seed, tag) kept. What every option in the panel links to.
 */
export function withFilters(params: URLSearchParams, f: Filters): URLSearchParams {
	const next = new URLSearchParams(params);
	for (const k of FILTER_PARAMS) next.delete(k);
	for (const [k, v] of filterParams(f)) next.set(k, v);
	return next;
}

const PROGRESS_LABEL: Record<Progress, () => string> = {
	unread: m.library_f_unread,
	read: m.library_f_read
};

/**
 * The filters in words, for the section label ("02 — ALL · MANHWA · RATED 4+ ·
 * NOT FAV"): the kind first, then the rest in the panel's order.
 */
export function filterWords(f: Filters): string[] {
	const words: string[] = [];
	// The kind first, as the shelf it replaced read (Kinds Calls: "02 — TO READ · ANIME · RATED 4+").
	if (f.kind) words.push(kindWord(f.kind));
	if (f.min !== null) words.push(m.library_f_rated({ min: minLabel(f.min) }));
	if (f.unrated) words.push(m.parts_unrated());
	if (f.publicMin !== null) words.push(m.library_f_public(publicScales(f.publicMin)));
	if (f.fav !== null) words.push(f.fav ? m.library_person_fav() : m.library_f_not_fav());
	if (f.form) words.push(FORM_LABEL[f.form]());
	if (f.lang) words.push(f.lang.toUpperCase());
	if (f.added)
		words.push(
			m.library_f_since({
				date: dateWords(
					new Date(
						Number(f.added.slice(0, 4)),
						Number(f.added.slice(5, 7)) - 1,
						Number(f.added.slice(8))
					)
				)
			})
		);
	if (f.dl !== null) words.push(f.dl ? m.library_f_downloaded() : m.library_f_not_downloaded());
	if (f.followed) words.push(m.library_f_followed());
	if (f.progress) words.push(PROGRESS_LABEL[f.progress]());
	if (f.hidden) words.push(m.library_f_hidden());
	return words;
}

/** The start of a day, local to where it's asked, in ms: what `?added=` compares with. */
export function dayStart(day: string): number {
	const [y, m, d] = day.split('-').map(Number);
	return new Date(y, m - 1, d).getTime();
}

/**
 * The shelves that became filters, as the filters that replace them, so an
 * old link or bookmark still lands on the same books: FAVOURITES, RATED and
 * DOWNLOADED, SERIES and ONE-OFF (FORM), and each
 * kind's shelf, `k:<kind>` (the KIND band's `?kind=`). A kind is any the
 * registry names (KINDS), never a list of four; `k:doujin`, never a shelf,
 * lands on doujins too. Every other parameter is kept, a filter the link
 * already carried included, unless the shelf's own filter replaces it.
 */
export function legacyShelf(shelf: string, params: URLSearchParams): URLSearchParams | null {
	const change: Record<string, [string, string]> = {
		favourites: ['fav', '1'],
		rated4: ['min', params.get('min') ?? '8'],
		downloaded: ['dl', '1'],
		series: ['form', 'series'],
		oneoff: ['form', 'oneoff']
	};
	const kind = shelf.startsWith('k:') ? FILTER_KINDS.find((k) => `k:${k}` === shelf) : undefined;
	const to = kind ? (['kind', kind] as [string, string]) : change[shelf];
	if (!to) return null;
	const next = new URLSearchParams(params);
	next.set('shelf', 'all');
	next.set(to[0], to[1]);
	return next;
}

/**
 * One cell of the library's KIND band (doc/LIBRARY.md, "The KIND band"): ALL
 * (`kind` null) or one kind, with what it counts on this shelf.
 */
export type KindCell = { kind: FilterKind | null; n: number; on: boolean; zero: boolean };

/**
 * The KIND band's cells: ALL, then each kind in the registry's order that is
 * on this shelf (`counts`, every filter but KIND applied). A kind with none
 * here is gone, except the chosen one, which stays, drawn at 0 and dimmed,
 * so moving to a shelf without it says so rather than losing the choice.
 * With one kind or none to tell apart, ALL alone: nothing to choose between.
 */
export function kindCells(
	counts: Partial<Record<FilterKind, number>>,
	all: number,
	chosen: FilterKind | null
): KindCell[] {
	const present = FILTER_KINDS.filter((k) => (counts[k] ?? 0) > 0);
	const cells: KindCell[] = [{ kind: null, n: all, on: chosen === null, zero: false }];
	for (const k of FILTER_KINDS) {
		const n = counts[k] ?? 0;
		const shown = k === chosen || (present.length > 1 && n > 0);
		if (shown) cells.push({ kind: k, n, on: k === chosen, zero: n === 0 });
	}
	return cells;
}

/** What a card has to say for the device to filter it (CACHED, a person's page). */
export type Filterable = {
	rating: number;
	favourite: boolean;
	hidden: boolean;
	addedAt: number;
	downloaded?: boolean;
	followed?: boolean;
	/** KIND needs it; a card without one isn't asked. */
	kind?: string;
	/** Two-letter codes, upper or lower case. */
	languages?: string[];
	/** READING needs these; a card without them (a person's page) isn't asked. */
	entryCount?: number;
	readCount?: number;
	/** An entry has been opened, read to the end or not. */
	opened?: boolean;
	/**
	 * PUBLIC SCORE on `publicScoreSql`'s scale (`publicScoreOf`): null is none,
	 * which no step passes; a card without one (a person's page) isn't asked.
	 */
	publicScore?: number | null;
	/**
	 * A Work tile's parts the viewer may see, each with its own rating: RATING
	 * asks them (`ratingsOf`), never the card's average. Absent on a series card.
	 */
	tile?: { parts: readonly { rating: number }[] } | null;
};

/**
 * A card's public score on the device, from the scores a device shelf's load
 * carries (`publicScores`, src/lib/server/library.ts: every series the viewer
 * can see, by id). A series card has its own; a Work tile the best of its
 * parts shown, as the SQL keeps a Work on the shelf when any part it can see
 * passes, whichever part is its face. Null for none.
 */
export function publicScoreOf(
	card: { id: number; tile?: { parts: readonly { seriesId: number }[] } | null },
	scores: Readonly<Record<number, number>>
): number | null {
	const ids = card.tile ? card.tile.parts.map((p) => p.seriesId) : [card.id];
	const known = ids.map((id) => scores[id]).filter((n) => n !== undefined);
	return known.length ? Math.max(...known) : null;
}

/**
 * The ratings RATING asks of a card on the device. A series card has its own;
 * a Work tile each of its parts shown, as the SQL asks `s.rating` of each part
 * and keeps a Work on the shelf when any part it can see passes (`picked`),
 * whichever part is its face. So AT LEAST takes a Work by its best part and
 * UNRATED by any unrated one. The Work card's own `rating` is its rated parts'
 * average (`workCard`), which is what a focus line says, not what the filter asks.
 */
function ratingsOf(item: {
	rating: number;
	tile?: { parts: readonly { rating: number }[] } | null;
}): number[] {
	const parts = item.tile?.parts;
	return parts?.length ? parts.map((p) => p.rating) : [item.rating];
}

/**
 * Where a card's reading stands. UNREAD (`?progress=unread`) is never opened
 * and nothing read; one page opened is begun. Begun and not all read is
 * `reading`, so a finished series that gained a chapter is reading again;
 * begun and all read is READ (`?progress=read`). The same rule as
 * PROGRESS_SQL and the PROGRESS sort's tiers in src/lib/server/library.ts.
 */
export type ReadingState = 'unread' | 'reading' | 'finished';

export function progressOf(item: {
	entryCount: number;
	readCount: number;
	opened?: boolean;
}): ReadingState {
	if (!item.opened && item.readCount === 0) return 'unread';
	return item.readCount < item.entryCount ? 'reading' : 'finished';
}

/**
 * A single book, ONE-OFF's rule (`ONE_OFF_SQL`, server/books.ts) on the
 * device: a kind GROUP binds into a series of books (doc/KINDS.md,
 * `grouping`), holding one book or none. Undefined where the card can't say.
 * The card's `entryCount` counts books as the server does (`isBookSql`): no
 * shadowed entry, no extra, so a book with an extra beside it is ONE-OFF on
 * both (doc/FILTERS.md, FORM).
 */
export function isOneOff(item: { kind?: string; entryCount?: number }): boolean | undefined {
	const kind = FILTER_KINDS.find((k) => k === item.kind);
	if (!kind || item.entryCount === undefined) return undefined;
	return kindFacts(kind).grouping === 'books' && item.entryCount <= 1;
}

export function matches(item: Filterable, f: Filters): boolean {
	if (f.min !== null || f.unrated) {
		const ratings = ratingsOf(item);
		if (f.min !== null && Math.max(...ratings) < f.min) return false;
		if (f.unrated && !ratings.includes(0)) return false;
	}
	if (
		f.publicMin !== null &&
		item.publicScore !== undefined &&
		(item.publicScore === null || item.publicScore < f.publicMin)
	)
		return false;
	if (f.fav !== null && item.favourite !== (f.fav === 1)) return false;
	if (f.kind && item.kind !== undefined && item.kind !== f.kind) return false;
	if (f.form) {
		const one = isOneOff(item);
		if (one !== undefined && one !== (f.form === 'oneoff')) return false;
	}
	if (f.lang && !(item.languages ?? []).some((l) => l.toLowerCase() === f.lang)) return false;
	if (f.added && item.addedAt < dayStart(f.added)) return false;
	if (f.dl !== null && !!item.downloaded !== (f.dl === 1)) return false;
	if (f.followed && !item.followed) return false;
	if (
		f.progress &&
		item.readCount !== undefined &&
		item.entryCount !== undefined &&
		progressOf({ entryCount: item.entryCount, readCount: item.readCount, opened: item.opened }) !==
			(f.progress === 'read' ? 'finished' : f.progress)
	)
		return false;
	if (f.hidden && !item.hidden) return false;
	return true;
}

/** The kinds among `items`, in KIND's order: what KIND offers on the device. */
export function kindsAmong(items: Filterable[]): FilterKind[] {
	const seen = new Set(items.map((i) => i.kind));
	return FILTER_KINDS.filter((k) => seen.has(k));
}

/** The languages among `items`, as codes, in a stable order: what LANGUAGE offers. */
export function languagesAmong(items: Filterable[]): string[] {
	const seen = new Set<string>();
	for (const i of items) for (const l of i.languages ?? []) seen.add(l.toLowerCase());
	return [...seen].sort();
}

/**
 * The panel's choices, each as its filters: the rows the FILTER panel draws.
 * LANGUAGE only when `languages` has any, HIDDEN only while reveal is on.
 */
export type Choice = { label: string; on: boolean; to: Filters };
export type Row = { key: string; label: string; choices: Choice[] };

export function filterRows(
	f: Filters,
	languages: string[],
	reveal: boolean,
	/** Something is followed: FOLLOWED is offered, as LANGUAGE is when there are languages. */
	following = false,
	/** READING is offered: off where cards don't know their progress (a person's page). */
	reading = true,
	/** The kinds on the shelf: KIND is offered only where it can tell two apart. */
	kinds: readonly FilterKind[] = [],
	/**
	 * Which rows a screen has: the library draws KIND as its band, so its
	 * panel has no KIND row and has FORM; a person's page keeps KIND and has
	 * no FORM. `public` is PUBLIC SCORE's offer: something the viewer can see
	 * has a score (the library's `anyPublicScore`); a person's page, whose
	 * cards carry none, never offers it.
	 */
	rowsOn: { kind?: boolean; form?: boolean; public?: boolean } = {}
): Row[] {
	const { kind: kindRow = true, form: formRow = false, public: scored = false } = rowsOn;
	const set = (patch: Partial<Filters>): Filters => ({ ...f, ...patch });
	const rows: Row[] = [
		{
			key: 'rating',
			label: m.dupes_f_rating(),
			choices: [
				{
					label: m.ext_f_any(),
					on: f.min === null && !f.unrated,
					to: set({ min: null, unrated: false })
				},
				{ label: m.parts_unrated(), on: f.unrated, to: set({ min: null, unrated: true }) },
				{
					label: m.library_f_at_least(),
					on: f.min !== null,
					to: set({ min: f.min ?? DEFAULT_MIN, unrated: false })
				}
			]
		}
	];
	// PUBLIC SCORE while something the viewer can see has one (`anyPublicScore`), as
	// FOLLOWED is: with none, every step would only empty the grid.
	if (scored || f.publicMin !== null)
		rows.push({
			key: 'public',
			label: m.library_sort_public(),
			choices: [
				{ label: m.ext_f_any(), on: f.publicMin === null, to: set({ publicMin: null }) },
				// Each step names both scales, AniList's percent beside TMDB's tenths: never one number.
				...PUBLIC_STEPS.map((n) => ({
					label: m.library_f_public_step(publicScales(n)),
					on: f.publicMin === n,
					to: set({ publicMin: n })
				}))
			]
		});
	rows.push({
		key: 'fav',
		label: m.library_person_fav(),
		choices: [
			{ label: m.ext_f_any(), on: f.fav === null, to: set({ fav: null }) },
			{ label: m.library_person_fav(), on: f.fav === 1, to: set({ fav: 1 }) },
			{ label: m.library_f_not_fav(), on: f.fav === 0, to: set({ fav: 0 }) }
		]
	});
	if (formRow)
		rows.push({
			key: 'form',
			label: m.library_f_form(),
			choices: [
				{ label: m.ext_f_any(), on: f.form === null, to: set({ form: null }) },
				...FORMS.map((x) => ({ label: FORM_LABEL[x](), on: f.form === x, to: set({ form: x }) }))
			]
		});
	if (kindRow && (kinds.length > 1 || f.kind))
		rows.push({
			key: 'kind',
			label: m.edit_fact_kind(),
			choices: [
				{ label: m.ext_f_any(), on: f.kind === null, to: set({ kind: null }) },
				...kinds.map((k) => ({ label: kindWord(k), on: f.kind === k, to: set({ kind: k }) }))
			]
		});
	if (languages.length)
		rows.push({
			key: 'lang',
			label: m.dupes_f_language(),
			choices: [
				{ label: m.ext_f_any(), on: f.lang === null, to: set({ lang: null }) },
				...languages.map((l) => ({
					label: l.toUpperCase(),
					on: f.lang === l,
					to: set({ lang: l })
				}))
			]
		});
	rows.push({
		key: 'added',
		label: m.library_f_date_added(),
		choices: [{ label: m.ext_f_any(), on: f.added === null, to: set({ added: null }) }]
	});
	rows.push({
		key: 'dl',
		label: m.library_f_downloaded(),
		choices: [
			{ label: m.ext_f_any(), on: f.dl === null, to: set({ dl: null }) },
			{ label: m.library_f_yes(), on: f.dl === 1, to: set({ dl: 1 }) },
			{ label: m.keep_data_no(), on: f.dl === 0, to: set({ dl: 0 }) }
		]
	});
	// FOLLOW is a filter option, not a badge: the cover's four corners are taken (Download States 1d).
	if (following || f.followed)
		rows.push({
			key: 'followed',
			label: m.library_f_followed(),
			choices: [
				{ label: m.ext_f_any(), on: !f.followed, to: set({ followed: false }) },
				{ label: m.ext_f_only(), on: f.followed, to: set({ followed: true }) }
			]
		});
	if (reading || f.progress)
		rows.push({
			key: 'progress',
			label: m.library_f_reading(),
			choices: [
				{ label: m.ext_f_any(), on: f.progress === null, to: set({ progress: null }) },
				{
					label: m.library_f_unread(),
					on: f.progress === 'unread',
					to: set({ progress: 'unread' })
				},
				{ label: m.library_f_read(), on: f.progress === 'read', to: set({ progress: 'read' }) }
			]
		});
	if (reveal)
		rows.push({
			key: 'hidden',
			label: m.library_f_hidden_row(),
			choices: [
				{ label: m.ext_f_any(), on: !f.hidden, to: set({ hidden: false }) },
				{ label: m.ext_f_only(), on: f.hidden, to: set({ hidden: true }) }
			]
		});
	return rows;
}
