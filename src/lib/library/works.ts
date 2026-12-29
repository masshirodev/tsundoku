/**
 * Works: a level above series that merges nothing (doc/WORKS.md). Browsing
 * shows the run as one tile and one CONTINUE row; finding shows the series.
 * Everything the tile, the row and the Work screen derive -- which part
 * CONTINUE opens, the face and foot, the rating and FAV rule, the default
 * name, the kinds and the verb -- is decided here and tested in
 * tests/works.spec.ts, not in markup.
 */

import { m } from '../paraglide/messages.js';
import { sharedStart, titleWords } from './books.ts';
import { dateWords, num } from '../i18n/format.ts';
import { kindName } from '../i18n/kinds.ts';
import { kindFacts } from './kinds.ts';
import { count, kindLabel, unitLabel } from './labels.ts';
import type { Direction } from './series.ts';
import type { SeriesFacts } from './series-edit.ts';
import { agoLine } from './tracking.ts';
import type { ContinueItem, Kind, Rating, SeriesCard } from './types.ts';

/** How a Work's parts are ordered: the user's hand, when each was added, or its title. */
export type WorkOrder = 'hand' | 'added' | 'title';

/**
 * One part of a Work, as the server read it. A Work never merges its parts:
 * each keeps its own rating, FAV, cover, source and progress, and these are
 * that part's own facts.
 */
export type WorkPart = {
	seriesId: number;
	title: string;
	kind: Kind;
	rating: Rating;
	favourite: boolean;
	/** The cover thumbnail's version, or null when there's none yet (doc/COVERS.md). */
	cover: number | null;
	/** 1-based place in the user's order. */
	position: number;
	/** When the series entered the library, for the 'added' order and sort. */
	addedAt: number;
	/** Chapters or episodes counted, and how many are read. */
	entries: number;
	read: number;
	/** The most recent open of any of its entries; null when never opened. */
	lastOpenedAt: number | null;
	/** The source's word: 'ongoing', 'completed' or ''. */
	status: string;
	/** Hidden itself or through its root, and not made public (doc/LIBRARY.md). */
	hidden: boolean;
};

/** A part with nothing left to read. A part with no entries at all is never finished. */
export const isFinished = (p: WorkPart) => p.entries > 0 && p.read >= p.entries;

/**
 * What a part is at.
 * Caught up and read through are both "all of it read"; the difference is
 * whether the source may still add to it.
 */
export type PartState = 'not-started' | 'in-progress' | 'caught-up' | 'read-through';

export function partState(p: WorkPart): PartState {
	if (isFinished(p)) return p.status.toLowerCase() === 'ongoing' ? 'caught-up' : 'read-through';
	return p.lastOpenedAt === null && p.read === 0 ? 'not-started' : 'in-progress';
}

/**
 * A Work's name and other names as the edit page's rules read them
 * (series-edit.ts): its name is always the reader's own, and no source says
 * anything of it. So a save, a conflict and an UNDO are a series' own.
 */
export const factsOfWork = (w: {
	name: string;
	names: string[];
	nameSetAt: number | null;
	namesSetAt: number | null;
}): SeriesFacts => ({
	title: w.name,
	names: w.names,
	description: '',
	status: '',
	set: { title: w.nameSetAt ?? 0, names: w.namesSetAt, description: null, status: null },
	source: { title: null, description: null, status: null },
	seen: { title: null, description: null, status: null },
	old: [],
	removed: []
});

/** Parts in the user's order. Ties fall back to the id, so the answer is never the array's accident. */
export const inOrder = <T extends WorkPart>(parts: T[]): T[] =>
	[...parts].sort((a, b) => a.position - b.position || a.seriesId - b.seriesId);

/**
 * The part CONTINUE opens: the part the user was in,
 * and when that one is finished, the next unfinished part after it in the
 * owner's order. So a run behaves as an order and a manga beside its anime
 * follows the user. Nothing unfinished means the run is read, and null.
 *
 * "The part the user was in" is the most recently opened one, finished or
 * not: a finished part that is still the anchor is exactly how a run crosses
 * from one part to the next. If a later part was finished and nothing after
 * it is unfinished, the run is not called read while an earlier part still
 * has something in it, so the first unfinished part is the answer.
 */
export function continuePart(parts: WorkPart[]): WorkPart | null {
	const ordered = inOrder(parts);
	if (ordered.length === 0) return null;
	let anchor: WorkPart | null = null;
	for (const p of ordered)
		if (p.lastOpenedAt !== null && (anchor === null || p.lastOpenedAt > anchor.lastOpenedAt!))
			anchor = p;
	if (anchor && !isFinished(anchor)) return anchor;
	if (anchor) {
		const next = ordered.find((p) => p.position > anchor!.position && !isFinished(p));
		if (next) return next;
	}
	return ordered.find((p) => !isFinished(p)) ?? null;
}

/** The part whose cover the tile wears: CONTINUE's part, or the last part once the run is read. */
export function facePart(parts: WorkPart[]): WorkPart | null {
	const ordered = inOrder(parts);
	return continuePart(ordered) ?? ordered[ordered.length - 1] ?? null;
}

/**
 * The part after this one in the user's order, or null when this one is last
 * (or is not a part of the Work at all). "Next" is positional, never the next
 * unfinished one: finishing part 2 of 3 leads to part 3 even when part 3 was
 * started out of order, because the run is an order and the end page is where
 * it crosses.
 *
 * The end page and the player read this: one rule, one place, so they cannot
 * drift apart.
 */
export function nextPart<T extends WorkPart>(parts: T[], seriesId: number): T | null {
	const ordered = inOrder(parts);
	const i = ordered.findIndex((p) => p.seriesId === seriesId);
	return i < 0 ? null : (ordered[i + 1] ?? null);
}

/** This part's place: "PART 2 OF 3" is `{ part: 2, of: 3 }`. Null when it is not a part. */
export function partPlace(
	parts: WorkPart[],
	seriesId: number
): { part: number; of: number } | null {
	const ordered = inOrder(parts);
	const i = ordered.findIndex((p) => p.seriesId === seriesId);
	return i < 0 ? null : { part: i + 1, of: ordered.length };
}

/**
 * Whether this part is done -- read through, or caught up on a source still
 * going. CONTINUE goes quiet on it (`↺ READ AGAIN`) wherever it is in a Work,
 * so the run's next part is the one accent on the series screen
 * (doc/SERIES.md, "The WORK row"). A series in no Work keeps CONTINUE's accent.
 */
export const partDone = (state: PartState): boolean =>
	state === 'read-through' || state === 'caught-up';

/**
 * The WORK row's second line, in three forms:
 *
 * - `PART 2 OF 3 · NEXT · ETERNAL FORCE` while the run is here;
 * - `PART 1 OF 3 · YOU'RE IN NEW WAVES` when the run is already in another
 *   part, so the row says where the user actually is;
 * - and `accent`, when this part is done and the next one has *not been
 *   started*: then the row leads into it and the series screen's one accent
 *   is the run's.
 *
 * A next part the user is already in is not offered as an accent ("you're in
 * it"), and a part that is not done never takes the accent. Null when the
 * series is not a part. The "NEXT" word and the ink are the markup's; this
 * decides which title, if any, the line names.
 */
export type WorkRowLine = { nextTitle: string | null; youAreIn: string | null; accent: boolean };

export function workRowLine(parts: WorkPart[], seriesId: number): WorkRowLine | null {
	const place = partPlace(parts, seriesId);
	const current = inOrder(parts).find((p) => p.seriesId === seriesId);
	if (!place || !current) return null;
	const next = nextPart(parts, seriesId);
	const here = continuePart(parts);
	const done = partDone(partState(current));
	// The accent leads into a part that has not begun: once the user is in it,
	// the row says where they are instead.
	const leads =
		done &&
		!!next &&
		!!here &&
		here.seriesId === next.seriesId &&
		partState(next) === 'not-started';
	return {
		nextTitle: next ? next.title : null,
		youAreIn: done && here && here.seriesId !== seriesId && !leads ? here.title : null,
		accent: leads
	};
}

/**
 * What the end of a part offers (doc/WORKS.md):
 *
 * - `next`: the part after this one, as the block.
 * - `meanwhile`: this part is caught up on an ongoing source, so the next part
 *   is a quiet row instead -- the user may rather wait for chapters.
 * - `read`: every part is finished and this one is not merely caught up, so the
 *   end says the run is read rather than offering anything.
 * - null: nothing to say (no Work, or the last part of a run with an earlier
 *   part still in it).
 */
export type WorkEndMode = 'next' | 'meanwhile' | 'read' | null;

export function workEndMode(parts: WorkPart[], seriesId: number): WorkEndMode {
	const current = inOrder(parts).find((p) => p.seriesId === seriesId);
	if (!current) return null;
	// The run is read only when every part is; a caught-up part has not been
	// read through, and says nothing rather than "the Work is read".
	if (continuePart(parts) === null) return partState(current) === 'caught-up' ? null : 'read';
	if (nextPart(parts, seriesId)) return partState(current) === 'caught-up' ? 'meanwhile' : 'next';
	return null;
}

/** The first chapter START opens on the next part, and whether it can. */
export type WorkNextEntry = {
	id: number;
	/** Its number as the source gives it: "CH. 1" is built from this and the part's kind. */
	number: number;
	label: string;
	/** A file on the workstation. */
	available: boolean;
	/** No file, but a source an installed extension serves (doc/READING-ONLINE.md). */
	online: boolean;
};

/**
 * The next part, as the end page and the player draw it. It carries
 * the part's own kind and direction, because a Work may hold mixed kinds and
 * the block speaks for the part it offers: an anime next part says WATCH and
 * EPISODES, not READ and CHAPTERS.
 */
export type WorkNextPart = {
	seriesId: number;
	title: string;
	kind: Kind;
	hue: number;
	cover: number | null;
	entries: number;
	downloaded: number;
	/** Where it is at, as the Work screen's run rows say it. */
	state: PartState;
	direction: Direction;
	source: string;
	/** Where START opens: the part's first chapter, at page 1. */
	entry: WorkNextEntry | null;
};

/**
 * The end of a part in a Work, for the end page and the player
 * (doc/WORKS.md). `mode` is the pure rule's answer (`workEndMode`); `next` is the part
 * after this one when there is one, and `held` is the run's own line once it
 * is read. A series in no Work gets null, and the page stays as it was.
 */
export type WorkEnd = {
	id: number;
	name: string;
	createdAt: number;
	part: number;
	/** The parts this viewer may see, so the run's last one is `part === of`. */
	of: number;
	/** Those aren't all of the Work's, and `of` is not drawn (`partWords`). */
	partial: boolean;
	mode: WorkEndMode;
	next: WorkNextPart | null;
	/** "2 SERIES · 227 CHAPTERS · MONSTER 10, PLUTO UNRATED", for mode 'read'. */
	held: string | null;
};

/**
 * The tile foot's segments: done grey, current ink, to come dark.
 * A part that is not the current one and is unfinished is "to come" whatever
 * its place, because the foot says where the run is, not how much of each part
 * the user has read.
 */
export type FootSegment = 'done' | 'now' | 'to-come';

export type WorkFoot = {
	segments: FootSegment[];
	/** "PART 2 OF 3", "UP NEXT · PART 2", or null when there is no place to state. */
	label: string | null;
	/** The part CONTINUE opens has not been started: the foot says UP NEXT instead. */
	upNext: boolean;
};

export const PART_NONE: WorkFoot = { segments: [], label: null, upNext: false };

/**
 * A part's place in words. `OF m` is the whole Work's count, so a read that sees only some
 * of the parts says `PART n` alone, n among the ones it sees: the count of those would read
 * as the Work's (doc/WORKS.md, "A Work's rating and FAV").
 */
export const partWords = (n: number, of: number, partial = false): string =>
	partial ? m.works_part_n({ n: num(n) }) : m.works_part_n_of({ n: num(n), of: num(of) });

export function workFoot(parts: WorkPart[], partial = false): WorkFoot {
	const ordered = inOrder(parts);
	// A Work of one cannot exist; if one is ever handed here, say nothing
	// rather than "PART 1 OF 1".
	if (ordered.length < 2) return PART_NONE;
	const current = continuePart(ordered);
	const segments = ordered.map((p): FootSegment => {
		if (current && p.seriesId === current.seriesId) return 'now';
		return isFinished(p) ? 'done' : 'to-come';
	});
	if (!current)
		return {
			segments,
			label: partWords(ordered.length, ordered.length, partial),
			upNext: false
		};
	const n = ordered.findIndex((p) => p.seriesId === current.seriesId) + 1;
	if (partState(current) === 'not-started')
		return { segments, label: `UP NEXT · PART ${n}`, upNext: true };
	return { segments, label: partWords(n, ordered.length, partial), upNext: false };
}

/**
 * The shown rating: the average of the rated parts **among the parts given**,
 * rounded the way the screen's number is (a whole number out of 10, 0
 * unrated). It is settable while the parts agree -- every part unrated, or
 * every part one rating -- so one tap never overwrites ratings given apart
 * (doc/WORKS.md).
 *
 * `total` is how many parts the Work holds, which is not always how many the
 * caller can see: a reveal-off read drops hidden parts. A page that cannot see
 * every part cannot know they agree, so it says not settable rather than
 * offering a control the server will refuse. The server passes the count it
 * acts on, so the page and the write decide on the same set.
 *
 * On such a partial read `shown` is the visible parts' average, not the
 * Work's: the Work's own number would move when a hidden part is
 * rated, which tells a reveal-off page what the hidden part is rated. Hidden
 * means hidden, so the number is of the parts given, and the page says so beside it
 * (`THIS PAGE SEES ONLY SOME OF THE PARTS`).
 */
export type WorkRating = {
	/** The average of the rated parts given; 0 when none of them is rated. */
	shown: Rating;
	settable: boolean;
	/** The value a set starts from (0 when all are unrated); null while mixed. */
	value: Rating | null;
};

export function workRating(parts: WorkPart[], total: number): WorkRating {
	if (parts.length === 0) return { shown: 0, settable: false, value: null };
	const rated = parts.filter((p) => p.rating > 0);
	const shown = rated.length
		? (Math.round(rated.reduce((n, p) => n + p.rating, 0) / rated.length) as Rating)
		: 0;
	const same = parts.length === total && parts.every((p) => p.rating === parts[0].rating);
	return { shown, settable: same, value: same ? parts[0].rating : null };
}

/**
 * FAV follows the same rule: settable while every part agrees (all FAV or
 * none), and mixed parts show the Work as not FAV with how many are. FAV never
 * goes to a tracker either way; only ratings do. `total` is the Work's member
 * count, as for `workRating`: a partial view is never settable.
 *
 * `count` and `of` are both over the parts given: one fraction of one set. On a
 * reveal-off read of a Work with a hidden part the Work screen draws no count at
 * all (doc/WORKS.md), since a fraction of the visible parts reads as the Work's;
 * favouriting the hidden one changes neither number (a count that rose would
 * say so).
 */
export type WorkFavourite = {
	/** true when every part is a favourite, false when none, null while mixed. */
	value: boolean | null;
	settable: boolean;
	/** How many of the parts given are a favourite: the control's "N OF M" on a whole read that is mixed. */
	count: number;
	/** How many parts that count is out of: the parts given, never the hidden ones. */
	of: number;
};

export function workFavourite(parts: WorkPart[], total: number): WorkFavourite {
	const count = parts.filter((p) => p.favourite).length;
	const same =
		parts.length > 0 && parts.length === total && (count === parts.length || count === 0);
	return { value: same ? count === parts.length : null, settable: same, count, of: parts.length };
}

/**
 * The default NAME: the words every title starts with (the books stem rule,
 * src/lib/library/books.ts), or empty when they share nothing so the sheet
 * can say NAME IT FOR YOURSELF. `sharedStart` falls back to the first title
 * when the titles share nothing, which is right for a series of books and a
 * lie for a Work; this checks that what it found really is every title's
 * start before keeping it.
 */
export function defaultWorkName(titles: string[]): string {
	if (titles.length === 0) return '';
	const start = sharedStart(titles).trim();
	if (start === '') return '';
	const stem = titleWords(start);
	if (stem.length === 0) return '';
	const every = titles.every((t) => {
		const words = titleWords(t);
		return stem.length <= words.length && stem.every((w, i) => words[i] === w);
	});
	return every ? start : '';
}

/** "WORK · MANGA + ANIME": the kinds the parts are, deduplicated, in their own order. */
export function workKinds(parts: WorkPart[]): string {
	const kinds: string[] = [];
	for (const p of inOrder(parts)) {
		const label = kindLabel(p.kind);
		if (!kinds.includes(label)) kinds.push(label);
	}
	return `WORK · ${kinds.join(' + ')}`;
}

/**
 * WATCH for an episode, READ for a page: the English identity, which `workVerb`
 * answers and the Work screen's run rows still draw (that screen is English).
 */
const verbOf = (kind: Kind) => (kindFacts(kind).medium === 'video' ? 'WATCH' : 'READ');

/**
 * The verb in the reader's language, for the sentences that take one
 * (`reader_end_play`, `reader_end_verb_online`, `player_screen_next_in_work`):
 * their Portuguese reads `LER`, `ASSISTIR` there, so the word comes from here
 * and never from `verbOf`.
 */
export const kindVerb = (kind: Kind): string =>
	verbOf(kind) === 'WATCH' ? m.works_verb_watch() : m.works_verb_read();

/** What CONTINUE does with the part it opens: WATCH, READ, or null once the run is read. */
export function workVerb(parts: WorkPart[]): 'READ' | 'WATCH' | null {
	const current = continuePart(parts);
	return current ? verbOf(current.kind) : null;
}

/** What a run row's status column says: the ink, and the quieter line under it. */
export type RunStatus = { ink: string; sub: string };

/**
 * THE RUN's status column: `READ ✓ ·
 * FINISHED 12 MAR`, `CH. 15 OF 205 · OPENED 2 H AGO`, `NOT STARTED · +4 NEW`.
 * The unit and the finished mark follow the part's kind, so an anime part --
 * the designed manga-plus-anime Work -- says `EP. 5 OF 12` and `WATCH ✓`, not
 * `CH.` and `READ ✓` beside its own `ANIME · EP.` meta line.
 *
 * A never-opened part's `newCount` is read against the Work's last open, not
 * its own (there is none): chapters that arrived since the user last read any
 * part of the run are what `+N NEW` means there. A series tile keeps the
 * library's rule that a never-opened series has only unread (doc/LIBRARY.md,
 * "New chapters").
 *
 * The formatters come from the caller so the screen's date and time words stay
 * the screen's (`ago`, the month's locale), and this stays testable alone.
 */
export function runStatus(
	p: WorkPart & { finishedAt?: number | null; newCount?: number },
	opts: {
		current?: boolean;
		/** The label of the entry ▶ opens, for the part CONTINUE opens. */
		resumeLabel?: string | null;
		now?: number;
		month?: (ms: number) => string;
	} = {}
): RunStatus {
	const state = partState(p);
	if (state === 'read-through' || state === 'caught-up')
		return {
			ink: state === 'caught-up' ? 'CAUGHT UP ✓' : `${verbOf(p.kind)} ✓`,
			sub: p.finishedAt ? `FINISHED ${monthOf(opts)(p.finishedAt)}` : ''
		};
	if (state === 'not-started')
		return {
			ink: '',
			sub: `NOT STARTED${(p.newCount ?? 0) > 0 ? ` · +${p.newCount} NEW` : ''}`
		};
	const chapter =
		opts.current && opts.resumeLabel
			? opts.resumeLabel.toUpperCase()
			: `${unitLabel(p.kind)}. ${p.read + 1}`;
	return {
		ink: `${chapter} OF ${p.entries}`,
		sub: p.lastOpenedAt ? agoLine('OPENED', p.lastOpenedAt, opts.now ?? Date.now()) : 'IN PROGRESS'
	};
}

const monthOf = (opts: { month?: (ms: number) => string }) =>
	opts.month ?? ((ms: number) => dateWords(ms));

/**
 * The Work screen's count line: "3 SERIES · 375 CHAPTERS · 86
 * READ", and "2 SERIES · 227 CHAPTERS · ALL READ" once the run is read. The
 * chapter count is the parts' own counted entries, front and back matter left
 * out, as every count in the library is (doc/LIBRARY.md).
 */
export type WorkCounts = { series: number; chapters: number; read: number; allRead: boolean };

export function workCounts(parts: WorkPart[]): WorkCounts {
	const chapters = parts.reduce((n, p) => n + p.entries, 0);
	const read = parts.reduce((n, p) => n + p.read, 0);
	return { series: parts.length, chapters, read, allRead: chapters > 0 && read >= chapters };
}

/**
 * What the run held, for the end page's last part: "2
 * SERIES · 227 CHAPTERS · MONSTER 10, PLUTO UNRATED". The ratings come last
 * because they are the part of the line that can be long, and an unrated part
 * says so rather than showing a 0 (doc/RATINGS.md).
 */
export function workHeld(parts: WorkPart[]): string {
	const c = workCounts(parts);
	const ratings = inOrder(parts)
		.map((p) => `${p.title.toUpperCase()} ${p.rating > 0 ? p.rating : 'UNRATED'}`)
		.join(', ');
	return `${count(c.series)} SERIES · ${count(c.chapters)} CHAPTERS${
		ratings ? ` · ${ratings}` : ''
	}`;
}

/**
 * How a part reads, in one word: SCROLLS for a strip, and
 * the direction's own name for the paged modes. A novel's layout is PAGED or
 * SCROLLS, never a manga's R→L.
 */
export function directionWord(direction: Direction): string {
	if (direction === 'vertical' || direction === 'scroll') return m.works_reads_scrolls();
	if (direction === 'rtl') return m.works_reads_rtl();
	if (direction === 'ltr') return m.works_reads_ltr();
	return m.works_reads_paged();
}

/**
 * The next part's own line under its title:
 * "MANHWA · 205 CHAPTERS · ALL DOWNLOADED · SCROLLS". The unit word follows the
 * part's kind -- an anime next part says EPISODES -- because a Work may hold
 * mixed kinds and the block speaks for the part it offers, not for this one.
 * It comes from `unitLabel`, the accent's own word, so one part never says two:
 * a novel's part reads "NOVEL · 12 VOLUMES" above "▶ READ · VOL. 1".
 */
const UNITS: Record<string, (n: number) => string> = {
	EP: (n) => m.works_n_episodes({ count: n, n: num(n) }),
	VOL: (n) => m.works_n_volumes({ count: n, n: num(n) }),
	CH: (n) => m.works_n_chapters({ count: n, n: num(n) })
};

/**
 * A film has no unit (`unitLabel` is empty): its line leaves the count out, as
 * the sheet's meta does, and its one entry is downloaded or not, so its words are
 * the film's own (`BAIXADO`, where a count of chapters says `TODOS BAIXADOS`).
 */
export function workPartMeta(
	p: { kind: Kind; entries: number; downloaded: number },
	direction: Direction
): string {
	const unit = UNITS[unitLabel(p.kind)];
	const all = p.entries > 0 && p.downloaded >= p.entries;
	const downloaded = !unit
		? all
			? m.works_film_downloaded()
			: m.works_film_not_downloaded()
		: all
			? m.reader_end_all_downloaded()
			: p.downloaded > 0
				? m.reader_end_some_downloaded({ done: num(p.downloaded), of: num(p.entries) })
				: m.works_part_none_downloaded();
	return [kindName(p.kind), unit?.(p.entries), downloaded, directionWord(direction)]
		.filter(Boolean)
		.join(' · ');
}

/** The words beside the end page's next part that depend on what it is. */
export type NextPartWords = {
	/** After `○ NOT DOWNLOADED · `: how it plays from its source. */
	online: (source: string) => string;
	/** Under `▶ READ ONLINE` / `▶ WATCH ONLINE`: what arrives over the network. */
	streamed: string;
	/** The cell that queues the next part's first ten entries (`?/download`, `which=first`). */
	downloadFirst: string;
};

/**
 * The end page's next part speaks in its own kind's words, as its verb and
 * unit already do: an anime next part STREAMS and offers its first ten
 * EPISODES, never STREAMED PAGES. Asked of the registry's medium and unit, not
 * of a kind's name (doc/KINDS.md). A manga's words are the design's own,
 * with the unit added to DOWNLOAD FIRST 10 so every kind
 * says what ten of.
 */
const STREAMED: Record<ReturnType<typeof kindFacts>['medium'], () => string> = {
	pages: () => m.works_streamed_pages(),
	text: () => m.works_streamed_text(),
	video: () => m.works_streamed_video()
};

const FIRST_TEN: Record<string, () => string> = {
	EP: () => m.works_download_first_episodes({ n: num(10) }),
	VOL: () => m.works_download_first_volumes({ n: num(10) }),
	CH: () => m.works_download_first_chapters({ n: num(10) })
};

export function nextPartWords(kind: Kind): NextPartWords {
	const medium = kindFacts(kind).medium;
	return {
		online: (source) =>
			medium === 'video'
				? m.works_streams_from({ source: source.toUpperCase() })
				: m.works_reads_online_from({ source: source.toUpperCase() }),
		streamed: STREAMED[medium](),
		// A film has no unit and no list: there are no "first ten" to download.
		downloadFirst: FIRST_TEN[unitLabel(kind)]?.() ?? m.works_download_film()
	};
}

/**
 * A Work as a browse list draws it (doc/WORKS.md, "The one rule"): the run is
 * one tile. `face` is the part whose cover the tile wears -- the part on the
 * shelf being browsed, which is CONTINUE's part on ALL and on a shelf every
 * part is on; `parts` is every part the viewer can see, for the foot, the
 * counts and the badges. `newCount` is the parts' sum, which is the tile's +N;
 * `↓` is the device's own cache, never this row. `hidden` is the Work's, not
 * the face's: a Work is hidden or shown whole, and the face can be the one part
 * that is not (doc/WORKS.md, "The one rule").
 */
export type WorkTile = {
	id: number;
	name: string;
	face: SeriesCard;
	parts: WorkPart[];
	newCount: number;
	hidden: boolean;
	/** `parts` isn't all of the Work's: the foot's place has no `OF m` (`partWords`). */
	partial: boolean;
	/** The version of its own cover, when one is chosen that this viewer may see; the face's is drawn without. */
	cover?: string | null;
};

/**
 * Finding a series that belongs to a Work (search, a tag filter, a person's
 * page): the match is the series, and its foot says where in the run it sits
 * -- "PART 2 · THE BREAKER".
 */
export type WorkFootFacts = { id: number; name: string; part: number; of: number };

/**
 * A library row: a series as it always was, or a whole Work when the list is
 * browsing. A Work row keeps the face series' card fields so that everything
 * which reads a card (its cover, its hue, its focus line) keeps working, and
 * carries `tile` for the tile's own marks.
 */
export type LibraryCard = SeriesCard & {
	/** The series' most recent open, or null when it has never been opened. */
	lastOpenedAt: number | null;
	/** Finding: the Work this series is a part of, or null. */
	work?: WorkFootFacts | null;
	/** Browsing: set when this row is a Work rather than a series. */
	tile?: WorkTile;
};

/**
 * A row of the + ADD A SERIES picker: a series the Work could take, and the
 * Work it would move out of. The picker reads its own page when it opens, so
 * this is a page of the library, never the whole of it (doc/WORKS.md).
 */
export type AddableSeries = {
	seriesId: number;
	title: string;
	kind: Kind;
	hue: number;
	cover: number | null;
	inWork: string | null;
};

export type AddablePage = { items: AddableSeries[]; total: number };

/**
 * A CONTINUE row: a series, or a Work. A Work's row says the part and the
 * Work's name ("WORK · PART 2 · CH. 15"), and between parts it says UP NEXT and
 * points at the next part's first chapter.
 */
export type ContinueLine = ContinueItem & {
	work?: {
		id: number;
		name: string;
		part: number;
		of: number;
		upNext: boolean;
		/** The part CONTINUE opens (or the next one), named in the row's own line. */
		partTitle: string;
	} | null;
};

/** "PART 2", "NEXT", "ALL READ": the tile foot's label, in the phone's shorter words. */
export function workFootShort(foot: WorkFoot, parts: WorkPart[], partial = false): string {
	if (foot.label === null) return '';
	if (foot.upNext) return 'NEXT';
	const current = continuePart(parts);
	if (!current) return 'ALL READ';
	const n = inOrder(parts).findIndex((p) => p.seriesId === current.seriesId) + 1;
	return partial ? `PART ${n}` : `${n} OF ${parts.length}`;
}

/**
 * Whether every selected series is hidden: what the bulk bar's UNHIDE is for.
 * A series the page cannot see -- a Work's part the shelf draws as one
 * card, a page not loaded yet -- says nothing either way, and reading it as
 * hidden would make UNHIDE the offer for plainly visible series. So at least one
 * series must be known, and none known may be visible.
 */
export function allHiddenAmong(
	ids: Iterable<number>,
	hiddenOf: (id: number) => boolean | undefined
): boolean {
	let known = 0;
	for (const id of ids) {
		const hidden = hiddenOf(id);
		if (hidden === undefined) continue;
		if (!hidden) return false;
		known++;
	}
	return known > 0;
}

/**
 * The words for "a Work, whole" in a HIDE or UNHIDE band, from the count:
 * one Work is `THE WORK, WHOLE`, more are `2 WORKS, WHOLE`. A series screen
 * only ever hides its own Work; the library's bulk bar and SELECT ALL can
 * touch several, and the band must not call two of them one.
 */
export const wholeLine = (works: number): string =>
	works === 1 ? 'THE WORK, WHOLE' : `${works} WORKS, WHOLE`;

/**
 * The library's answer to a HIDE or UNHIDE that changed a Work (`?/hide`,
 * `?/hideAll`, `?/hideParts`, `?/showAll`, `?/bulk`): the facts its UNDO posts
 * back, and the counts `wholeBand` words the band from. Every id is one the
 * press changed, so UNDO puts back exactly that.
 */
export type HideFacts = {
	hidden: number[];
	/** TAKE OUT's facts, put back by UNDO before it shows anything. */
	out: unknown[];
	whole: number[];
	works: number;
};
export type ShowFacts = { shown: number[]; whole: number[]; works: number };
export type WholeAnswer = { hideFacts: HideFacts } | { showFacts: ShowFacts };

/**
 * The band after a HIDE or UNHIDE that took one or more Works whole: the Works
 * in the title, their own series in the detail, and the selected series in no
 * Work kept out of the Works' count and named on their own.
 */
export function wholeBand(
	verb: 'HIDDEN' | 'SHOWN',
	facts: { ids: number[]; whole: number[]; works: number }
): { title: string; detail: string } {
	const loose = facts.ids.length - facts.whole.length;
	const undo = verb === 'HIDDEN' ? 'SHOWN AGAIN BY UNDO' : 'HIDDEN AGAIN BY UNDO';
	return {
		title: `${verb} · ${wholeLine(facts.works)}`,
		detail: [
			`${facts.whole.length} SERIES`,
			loose > 0 ? `${loose} MORE ON ${loose === 1 ? 'ITS' : 'THEIR'} OWN` : null,
			undo
		]
			.filter(Boolean)
			.join(' · ')
	};
}

// ---- MIGHT CONTINUE <WORK> ---------------------------------------------------

/**
 * The fewest letters a stem may have before it offers anything: the books'
 * floor (`stemKey`, src/lib/library/books.ts), so a one-word part called
 * "Akira" or a Work called "Blue" does not offer itself to every title that
 * happens to start with the word.
 */
export const OFFER_STEM_LETTERS = 6;

/**
 * Whether `title` continues `stem` by the books' stem rule: the stem's words
 * are the title's first words, whole, and the title has more words after
 * them. *The Breaker: Eternal Force* continues *The Breaker*; *Boruto: Naruto
 * Next Generations* never continues *Naruto*, because its first word is not
 * the stem's; and a title equal to the stem continues nothing, because two
 * sources of one work are the duplicates review's, not a Work's. A stem with
 * fewer than `OFFER_STEM_LETTERS` letters never matches.
 */
export function continuesStem(title: string, stem: string): boolean {
	const s = titleWords(stem);
	const t = titleWords(title);
	if (s.length === 0 || s.join('').length < OFFER_STEM_LETTERS) return false;
	return t.length > s.length && s.every((w, i) => t[i] === w);
}

/** A Work as the offer reads it: its name and its parts' titles in its order. */
export type OfferWork = {
	id: number;
	name: string;
	createdAt: number;
	/** Its parts' titles, in the user's order. */
	parts: string[];
};

/**
 * What a series' title continues, if anything: the Work, and whether the
 * Work's own name or one of its parts' titles (`part`, 1-based) is the stem.
 * The longest stem wins, since it says the most (*The Breaker: New Waves*
 * beats *The Breaker* for *The Breaker: New Waves 2*), then the newest Work.
 */
export type OfferMatch =
	{ work: OfferWork; by: 'name' } | { work: OfferWork; by: 'part'; part: number };

export function offerMatch(title: string, works: OfferWork[]): OfferMatch | null {
	let best: { match: OfferMatch; words: number } | null = null;
	const better = (words: number, w: OfferWork) =>
		!best ||
		words > best.words ||
		(words === best.words && w.createdAt > best.match.work.createdAt);
	for (const w of works) {
		if (continuesStem(title, w.name) && better(titleWords(w.name).length, w))
			best = { match: { work: w, by: 'name' }, words: titleWords(w.name).length };
		w.parts.forEach((p, i) => {
			const words = titleWords(p).length;
			// A tie never displaces: the name, read first, is the better reason
			// when a part's title is the same stem.
			if (continuesStem(title, p) && better(words, w))
				best = { match: { work: w, by: 'part', part: i + 1 }, words };
		});
	}
	return best?.match ?? null;
}

/**
 * The offer's second line: why it offers, then what the Work
 * holds. `ITS TITLE STARTS WITH THE WORK'S NAME · THE WORK HOLDS 2 SERIES`, or
 * `… WITH PART 1'S TITLE · …` when a part's title is the stem. Its words are
 * messages, imported relatively like every library
 * module's (`doc/I18N.md`), so the function keeps its shape and its callers
 * (`src/lib/server/works.ts` is nobody's).
 */
export function offerReason(match: OfferMatch): string {
	const why = match.by === 'name' ? m.offer_why_name() : m.offer_why_part({ part: match.part });
	return `${why} · ${m.offer_holds({ n: num(match.work.parts.length) })}`;
}
