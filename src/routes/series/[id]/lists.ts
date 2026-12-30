/**
 * The series screen's LISTS row, the pure part (doc/SERIES.md "LISTS"): which
 * entry a series is and what the user's lists say of it, AniList, MAL and
 * Ranobe, in one row with a line per list: the entry, the list's word for it,
 * what was sent, and its cells.
 *
 * Everything here is derived from what the server already hands the panel
 * (`LinkState`, `Tracking`, `RanobeSeries`, an anime's `SeasonRow`s), and
 * from the tab's memory of a lost STATUS tap, handed in as a plain callback
 * and its word (`lost`, `lostWord`), so the component only draws. No
 * database, no network, no Svelte.
 */

import { m } from '$lib/paraglide/messages';
import { SERVER_OUT } from '$lib/web/words';
import { kindName, unitWord } from '$lib/i18n/kinds';
import { num } from '$lib/i18n/format';
import { mayLeave, type PrivacyFacts } from '$lib/cache/privacy';
import { kindFacts, kindUnit } from '$lib/library/kinds';
import { anilistUrl, isAnime, malUrl, viaLabel, type SeasonRow } from '$lib/library/catalogue';
import { partsLabel, seasonPlan } from '$lib/library/anime';
import {
	ago,
	clock,
	listState,
	mainList,
	SERVICE_NAME,
	statusWord,
	type TrackFacts
} from '$lib/library/tracking';
import { ranobeLines } from '$lib/library/ranobe';
import type { Kind } from '$lib/library/types';
import type { LinkState } from '$lib/server/catalogue';
import type { TmdbLinkState } from '$lib/server/tmdb-links';
import { runtimeWords } from '$lib/library/tmdb';
import { catalogueType } from '$lib/library/catalogues';
import type { SeasonTrack, Tracking } from '$lib/server/tracking';
import type { RanobeSeries } from '$lib/server/ranobe-review';

// The signed-in-first rule lives with the library's tracking: the
// server's word for a season's other part asks it too.
export { listState, mainList };

/** Which list EDIT opens the sheet on: AniList's (a season's, on an anime), or Ranobe's. */
export type SheetAt = { list: 'anilist'; season: number | null } | { list: 'ranobe' };

/**
 * The season a STATUS set from the sheet goes to, and so its save key
 * (`saveKeys.tracking`): the tab [picked] (the line EDIT was pressed on, or a
 * tab pressed since), else the season being watched, else the first. Null on
 * anything with no seasons, a comic's one line (`all`). It asks no kind, as
 * the sheet never has (tests/kinds.spec.ts).
 *
 * The sheet keys its STATUS with it, and the row asks it with each line's own
 * season to find the line a lost tap belongs on, so the two cannot disagree.
 * Season 0 is a season (a flat list, or OTHER), so nothing here tests a
 * season for truth.
 */
export function sheetSeason(
	picked: number | null,
	seasons: readonly { season: number }[] | null | undefined,
	openSeason: number | null | undefined
): number | null {
	if (!seasons?.length) return null;
	return picked ?? openSeason ?? seasons[0].season;
}

/**
 * One cell at a line's end. Its order is fixed: TRY AGAIN, SIGN
 * IN →, FIND or CHANGE, PASTE A LINK, EDIT (`CELL_ORDER`).
 */
export type Cell = {
	key: 'retry' | 'signin' | 'find' | 'change' | 'paste' | 'edit' | 'open' | 'setup';
	label: string;
	accent: boolean;
	/** Offline: drawn at 35%, not a control. OPEN ↗ is the one cell that never dims. */
	dim: boolean;
	href?: string;
	external?: boolean;
	/** A form the cell posts: `?/retryTracking` with its season, `?/retryRanobe`. */
	post?: { action: string; fields: Record<string, string> };
	/** EDIT: the sheet, on this line's entry and season tab. */
	edit?: SheetAt;
};

/** A line under the title: what the list says (left), what tsundoku did about it (right). */
export type StateLine = {
	l: string;
	r: string;
	/** Grey, regular: MAL's own line, a quiet second word, NOT ON YOUR LIST. */
	quiet: boolean;
	/** The right half in ink: why a send failed. */
	alert: boolean;
};

export type Line = {
	key: string;
	/** ANILIST, RNB, or S3 on an anime with seasons. */
	tag: string;
	/** The season being watched: its tag inverted. */
	on: boolean;
	title: string;
	/** Not linked: the title in grey. */
	muted: boolean;
	/** …and a size down, on an anime's lines (`t mu sm`; the 440 panel keeps the size). */
	small: boolean;
	meta: string;
	states: StateLine[];
	/**
	 * What its states say was sent (`CH. 214`; Ranobe's `VOL. 5`, from `ranobeLines`), for
	 * DETAILS' folded line, so it is never read back from the words.
	 */
	sent?: string;
	/**
	 * NOT SAVED · …: the last STATUS tap for this line's season got no answer
	 * and could not wait (`ListsInput.lost`). A field of its own, not a state
	 * in `alert`, so DETAILS (`listsMarks`, `sentWord`) reads the line as before.
	 */
	lost?: string;
	cells: Cell[];
	/** Ranobe's line under an anime's seasons: a rule above it. */
	under: boolean;
};

export type Item =
	| { type: 'line'; line: Line }
	| { type: 'fold'; tag: string; word: string; ink: boolean; above: boolean }
	| { type: 'toggle'; count: number; expanded: boolean };

export type Lists = {
	/** The strip's note, right of LISTS: why the row is offline, or that a hidden show sends nothing. */
	note: string;
	items: Item[];
};

export type ListsInput = {
	seriesId: number;
	kind: Kind;
	link: LinkState | null;
	/** A film's or a show's TMDB link; null or absent for any other kind. */
	tmdb?: TmdbLinkState | null;
	/**
	 * A film's or a show's watch in the local log's words: `WATCHED 12
	 * NOV`, `EP. 6 OF 16`, `NOT WATCHED`. The LIST line says it while no tracker
	 * that takes the kind is signed in.
	 */
	watch?: string;
	tracking: Tracking | null;
	ranobe: RanobeSeries | null;
	/** An anime's seasons; null for anything else. */
	seasons: SeasonRow[] | null;
	/** Its source is NEVER TRACKED: every line says why, and no line offers a send. */
	neverTracked: boolean;
	/** SHOW on a fold: every season drawn. */
	expanded: boolean;
	offline: boolean;
	/**
	 * Reveal and incognito, as the series screen knows them: with either on
	 * nothing waits on the device, so offline no line keeps EDIT for its STATUS.
	 */
	privacy: PrivacyFacts;
	now: number;
	/** `resolve('/links')` and `resolve('/settings')`, so this stays free of `$app`. */
	linksHref: string;
	settingsHref: string;
	/**
	 * Whether the last STATUS tap for a season (`sheetSeason`'s answer: null
	 * is the series' one line) got no answer and could not wait: the series
	 * screen's `saves.lost` on `saveKeys.tracking`. Absent, nothing was lost.
	 */
	lost?: (season: number | null) => boolean;
	/** The word a lost line says (`lostWords()`, kept in saves.svelte.ts); a fold says NOT SAVED. */
	lostWord?: string;
};

const CELL_ORDER: Cell['key'][] = [
	'setup',
	'retry',
	'signin',
	'find',
	'change',
	'paste',
	'open',
	'edit'
];
const sortCells = (cells: Cell[]) =>
	cells.sort((a, b) => CELL_ORDER.indexOf(a.key) - CELL_ORDER.indexOf(b.key));

/**
 * Why a NEVER TRACKED series' line sends nothing: the switch is its
 * source's, set on that source's settings page, so it is said on every line
 * that has a catalogue behind it instead of a send that would not happen.
 * The English spelling, which the spec compares the row with; the line itself
 * draws `series_lists_never_tracked_why`, whose English is this.
 */
export const NEVER_TRACKED_WHY = 'NOTHING SENT · ITS SOURCE IS NEVER TRACKED';
const neverTrackedLine = (): StateLine => ({
	l: m.series_lists_never_tracked_why(),
	r: '',
	quiet: true,
	alert: false
});

/**
 * The strip's note with the workstation out of reach: STATUS still waits on
 * this device (doc/OFFLINE.md, "Saves on it"), the rest needs the
 * workstation. Not `SERVER_OUT.lists`, which the edit page's band still says.
 */
export const OFFLINE_NOTE = SERVER_OUT.listsWait;

/** "MANGA", "ONE SHOT", "TV SHORT": a stored AniList format, as a line says it. */
export const formatWords = (format: string | null | undefined) =>
	format ? format.replace(/_/g, ' ') : '';

/**
 * A comic's word by where it comes from (`MANHWA · 2020`). AniList files
 * every comic under one format, MANGA, and keeps the country apart
 * (`countryOfOrigin`, migration 70). A map from the country, not a
 * kind's name: the series' own kind is the library's word, this is the entry's.
 */
const COMIC_BY_COUNTRY: Record<string, string> = {
	JP: 'MANGA',
	KR: 'MANHWA',
	CN: 'MANHUA',
	TW: 'MANHUA'
};

/**
 * An entry's format as a line says it, a comic's by its country: a link not
 * asked yet (no country) or from a country the map doesn't name says its
 * format. Every other format is its own word.
 */
export const entryWords = (
	format: string | null | undefined,
	country: string | null | undefined
) =>
	format === 'MANGA' && country && COMIC_BY_COUNTRY[country]
		? COMIC_BY_COUNTRY[country]
		: formatWords(format);

/**
 * The tag in front of a season's line. A flat list is never here (it draws as
 * one ANILIST line); season 0 beside numbered seasons is the episodes the
 * source gave none, and is named so, never S0.
 */
export const seasonCellTag = (season: number) =>
	season > 0 ? m.series_lists_season_tag({ season }) : m.series_lists_season_other();

/**
 * What the sheet calls the season it is on: SEASON 3 on a show with several,
 * THE OTHER EPISODES for the unnumbered ones beside them, and nothing at all
 * on a flat list or a show of one season, whose one season is 0 or 1 inside
 * and never named.
 */
export function seasonWords(
	season: number | null,
	tabbed: boolean
): { subject: string; scope: string } {
	if (season === null) return { subject: '', scope: m.series_lists_scope_both() };
	// Each case is a whole phrase: a possessive is built differently in each language.
	if (!tabbed) return { subject: '', scope: m.series_lists_scope_show() };
	if (season > 0)
		return {
			subject: m.series_lists_season_name({ season }),
			scope: m.series_lists_scope_season({ season })
		};
	return { subject: m.series_lists_other_episodes(), scope: m.series_lists_scope_other() };
}

/** A fold's tag: "S1 – S2"; the unnumbered episodes, when the run holds them, as OTHER. */
export function foldTag(list: number[]): string {
	const numbered = list.filter((n) => n > 0);
	const run =
		numbered.length === 0
			? ''
			: numbered.length === 1
				? seasonCellTag(numbered[0])
				: `${seasonCellTag(numbered[0])} – ${seasonCellTag(numbered[numbered.length - 1])}`;
	return [list.includes(0) ? seasonCellTag(0) : '', run].filter(Boolean).join(' + ');
}

/** The unit a line counts in, from the registry: "CH.", "EP.". */
const unitOf = (kind: Kind) => `${unitWord(kindUnit(kind).short)}.`;
const isVideo = (kind: Kind) => kindFacts(kind).medium === 'video';
/** "ADDED ON THE NEXT CHAPTER READ", "… EPISODE WATCHED". */
const addedOnNext = (kind: Kind) => {
	const u = kindUnit(kind);
	// Whole phrases by the done word, so each language agrees it with the unit.
	return u.done === 'WATCHED'
		? m.series_lists_added_next_watched({ unit: unitWord(u.long) })
		: m.series_lists_added_next_read({ unit: unitWord(u.long) });
};

type ListState = NonNullable<TrackFacts['state']>;

/** "READING · CH. 214 · 9", "WATCHING · EP. 8 OF 24 · 8". */
function stateWords(s: ListState, kind: Kind, of: number | null = null): string {
	return [
		s.status ? statusWord(s.status, isVideo(kind)) : '',
		s.progress > 0
			? of
				? m.series_lists_progress_of({ unit: unitOf(kind), progress: s.progress, total: of })
				: `${unitOf(kind)} ${s.progress}`
			: '',
		s.score ? String(Math.round(s.score * 10) / 10) : ''
	]
		.filter(Boolean)
		.join(' · ');
}

const sameState = (a: ListState | null, b: ListState | null) =>
	(!a && !b) || (!!a && !!b && a.status === b.status && a.progress === b.progress);

/** What tsundoku did about one list's entry, for a line's right half. */
function sentWords(f: TrackFacts, o: { offline: boolean; now: number }): string {
	if (o.offline) return f.sentAt ? m.series_lists_as_of({ time: clock(f.sentAt) }) : '';
	if (f.waiting) return m.series_lists_sending();
	if (!f.sentAt) return '';
	const when = ago(f.sentAt, o.now);
	return when ? m.series_lists_sent_ago({ when }) : m.series_lists_sent_now();
}

/** A send that failed: its own reason, and when. */
const failedWhy = (f: TrackFacts) => {
	// The stored error is the server's, as it sent it; only the fallback is ours.
	const why =
		f.waiting?.error ?? m.series_lists_did_not_answer({ service: SERVICE_NAME[f.service] });
	return `${why} · ${clock(f.waiting!.failedAt!)}`;
};

/**
 * The state lines of one entry on AniList (and MAL, through it): a comic's,
 * or one season's of an anime (Q3). MAL folds into AniList's line, and gets a
 * quiet line of its own only when it differs: signed in or out where AniList
 * isn't, a failed send, or another word or chapter on its list.
 *
 * `full` is the season being watched, or a comic: what was sent is said. A
 * season not being watched carries its word only (Q4), and a failure, which
 * is always that season's to say.
 */
export function entryStates(...args: Parameters<typeof statesOf>): StateLine[] {
	return statesOf(...args).states;
}

/** `entryStates`, and what its lines say was sent, when they say so. */
function statesOf(
	facts: (TrackFacts & { of?: number | null })[],
	o: {
		kind: Kind;
		offline: boolean;
		now: number;
		full: boolean;
		/** `PART 2 · `: the part being watched, when the season has two. */
		lead?: string;
		/** The other part's word, on the right (a season in two parts). */
		other?: string;
		/** An episode past every part's count (`SeasonTrack.waits`). */
		waits?: { episode: number; of: number; service: TrackFacts['service'] } | null;
	}
): { states: StateLine[]; sent?: string } {
	const a = facts.find((f) => f.service === 'anilist' && f.linked) ?? null;
	const mal = facts.find((f) => f.service === 'mal' && f.linked) ?? null;
	const main = mainList(facts);
	if (!main) return { states: [] };
	let sentHere: string | undefined;
	const other = a && mal ? (main === a ? mal : a) : null;
	const on = other ? SERVICE_NAME[other.service] : '';
	const failed = (f: TrackFacts) => !!f.waiting?.failedAt;
	const folded =
		!!other &&
		other.signedIn === main.signedIn &&
		!failed(other) &&
		!failed(main) &&
		sameState(main.state, other.state);
	const names = folded ? m.series_lists_anilist_and_mal() : SERVICE_NAME[main.service];
	// MAL alone (AniList hasn't been asked yet, or has no entry): its name leads.
	const prefix = main === mal ? 'MAL · ' : '';
	const unit = unitOf(o.kind);
	const lead = o.lead ?? '';
	const of = main.of ?? null;
	const out: StateLine[] = [];
	const line = (l: string, r: string, quiet = false, alert = false): StateLine => ({
		l,
		r: o.full || alert ? r : '',
		quiet,
		alert
	});
	if (!main.signedIn) {
		out.push(
			main.state
				? line(
						`${prefix}${lead}${stateWords(main.state, o.kind, of)}`,
						m.series_lists_not_signed_in_nothing_sent()
					)
				: line(m.series_lists_names_not_signed_in({ names }), m.series_lists_nothing_sent(), true)
		);
	} else if (failed(main)) {
		const p = main.waiting?.progress ?? main.state?.progress ?? 0;
		out.push(
			line(
				`${prefix}${lead}${m.series_lists_not_sent({ unit, progress: p })}`,
				failedWhy(main),
				false,
				true
			)
		);
	} else if (!main.state) {
		if (o.waits)
			out.push(
				line(
					m.series_lists_waits({ unit, episode: o.waits.episode }),
					m.series_lists_service_lists({
						service: SERVICE_NAME[o.waits.service],
						total: o.waits.of
					})
				)
			);
		else
			out.push(
				line(
					`${prefix}${lead}${m.series_lists_not_on_list()}`,
					o.offline ? '' : main.waiting ? m.series_lists_sending() : addedOnNext(o.kind),
					true
				)
			);
	} else {
		const sent = sentWords(main, o);
		const said = sent
			? folded && !o.offline && main.sentAt && !main.waiting
				? `${m.series_lists_anilist_and_mal()} · ${sent}`
				: sent
			: main === mal && !a
				? m.series_lists_shown_anilist_nothing()
				: folded
					? `${m.series_lists_anilist_and_mal()} · ${m.series_lists_on_list()}`
					: m.series_lists_on_list();
		if (o.other) {
			// Two parts: the other part's word on the right, and what was sent under it.
			out.push(line(`${lead}${stateWords(main.state, o.kind, of)}`, o.other));
			if (o.full) out.push(line(`${names} · ${said}`, '', true));
		} else {
			out.push(line(`${prefix}${lead}${stateWords(main.state, o.kind, of)}`, said));
			if (o.full && !o.offline && !main.waiting && main.sentAt && main.state.progress > 0)
				sentHere = `${unit} ${main.state.progress}`;
		}
	}
	if (other && !folded && (o.full || failed(other))) {
		if (!other.signedIn)
			out.push(
				line(
					other.state?.progress
						? m.series_lists_service_at({ service: on, unit, progress: other.state.progress })
						: on,
					m.series_lists_not_signed_in_nothing_sent(),
					true
				)
			);
		else if (failed(other)) {
			const p = other.waiting?.progress ?? other.state?.progress ?? 0;
			out.push(
				line(
					`${on} · ${m.series_lists_not_sent({ unit, progress: p })}`,
					failedWhy(other),
					true,
					true
				)
			);
		} else if (!other.state)
			out.push(
				line(
					`${on} · ${m.series_lists_not_on_list()}`,
					o.offline ? '' : other.waiting ? m.series_lists_sending() : addedOnNext(o.kind),
					true
				)
			);
		else
			out.push(
				line(
					main.state && main.state.status === other.state.status
						? m.series_lists_service_at({ service: on, unit, progress: other.state.progress })
						: `${on} · ${stateWords(other.state, o.kind, other.of ?? null)}`,
					sentWords(other, o) || m.series_lists_on_list(),
					true
				)
			);
	}
	return { states: out, sent: sentHere };
}

/** TRY AGAIN or SIGN IN → for an entry's lists: what failed, or who is signed out. */
function trackCells(
	facts: TrackFacts[],
	o: { offline: boolean; settingsHref: string; season: number | null }
): Cell[] {
	const linked = facts.filter((f) => f.linked);
	const failed = linked.filter((f) => f.waiting?.failedAt);
	// A sign-in that expired is not tried again: SIGN IN → takes TRY AGAIN's place.
	const isExpired = (f: TrackFacts) => /SIGN-IN EXPIRED/.test(f.waiting?.error ?? '');
	const expired = failed.some(isExpired);
	const out: Cell[] = [];
	// Another list's failure is still tried again beside an expired sign-in.
	if (failed.some((f) => !isExpired(f)))
		out.push({
			key: 'retry',
			label: m.save_try_again(),
			accent: false,
			dim: o.offline,
			post: {
				action: '?/retryTracking',
				fields: o.season === null ? {} : { season: String(o.season) }
			}
		});
	if (expired || linked.some((f) => !f.signedIn))
		out.push({
			key: 'signin',
			label: m.cloud_sign_in(),
			accent: false,
			dim: o.offline,
			href: o.settingsHref
		});
	return out;
}

/** The entry's own catalogue page, by its stored format: `/anime/` or `/manga/`. */
function entryHref(
	l: { anilistId: number | null; malId: number | null; kind?: Kind | null },
	kind: Kind
): string | null {
	const k = l.kind ?? kind;
	return l.anilistId ? anilistUrl(l.anilistId, k) : l.malId ? malUrl(l.malId, k) : null;
}

/**
 * A line whose STATUS the sheet can set: linked, tracked, and signed in to a
 * list. Offline it keeps EDIT, since STATUS waits on the device and is sent
 * when the workstation answers (doc/OFFLINE.md, "Saves on it").
 */
const statusSettable = (facts: TrackFacts[]) => facts.some((f) => f.linked && f.signedIn);

/**
 * EDIT, or offline the one cell that still works, OPEN ↗. [settable]: the
 * line's STATUS can be set (`statusSettable`, and nothing else stops it),
 * so offline it keeps EDIT.
 */
function editCell(
	at: SheetAt,
	offline: boolean,
	openHref: string | null,
	settable = false
): Cell | null {
	if (!offline || settable)
		return { key: 'edit', label: m.edit_word(), accent: false, dim: false, edit: at };
	return openHref
		? {
				key: 'open',
				label: m.links_open(),
				accent: false,
				dim: false,
				href: openHref,
				external: true
			}
		: null;
}

/**
 * The word for a line whose EDIT opens the sheet on [picked]: keyed by the
 * season the sheet would set (`sheetSeason`), never by EDIT itself, which
 * offline with reveal or incognito on is OPEN ↗ or nothing, while the tap
 * is still lost.
 */
function lostOn(i: ListsInput, picked: number | null): string | undefined {
	if (!i.lost?.(sheetSeason(picked, i.seasons, i.tracking?.openSeason))) return undefined;
	return i.lostWord ?? m.save_not_saved();
}

/** What the last search did, for a line not linked: never who ran it. */
function searchWords(
	s: {
		hidden: boolean;
		queued: boolean;
		candidates: number;
		searched: boolean;
		decision: 'none' | 'unlinked' | null;
	},
	where = 'ANILIST'
): string {
	if (s.hidden) return m.series_lists_hidden_never_searched();
	if (s.decision === 'unlinked') return m.series_lists_unlinked_no_pass();
	if (s.decision === 'none') return m.series_lists_none_no_pass();
	// A queued search really does wait for the next pass, so it may say so.
	if (s.queued) return m.series_lists_search_waits();
	if (s.candidates)
		return m.series_lists_found_on({ count: s.candidates, n: num(s.candidates), where });
	return s.searched
		? m.series_lists_nothing_found_on({ where })
		: m.series_lists_not_searched_yet();
}

/** FIND and PASTE A LINK for a line not linked; a hidden series gets PASTE alone, as its accent. */
function findCells(o: {
	href: string;
	hidden: boolean;
	settled: boolean;
	offline: boolean;
	/** A season's line keeps one cell: PASTE A LINK is on the review it opens. */
	one: boolean;
}): Cell[] {
	if (o.hidden)
		return [
			{
				key: 'paste',
				label: o.one ? m.series_lists_paste() : m.links_paste_a_link(),
				accent: true,
				dim: o.offline,
				href: `${o.href}&paste`
			}
		];
	const find: Cell = {
		key: 'find',
		label: m.series_lists_find(),
		// A settled line's FIND is plain: the user already said no.
		accent: !o.settled,
		dim: o.offline,
		href: o.href
	};
	return o.one
		? [find]
		: [
				find,
				{
					key: 'paste',
					label: m.links_paste_a_link(),
					accent: false,
					dim: o.offline,
					href: `${o.href}&paste`
				}
			];
}

/** CHANGE on a line linked to the wrong kind: its accent, asking this kind's own catalogue. */
const changeCell = (href: string, offline: boolean): Cell => ({
	key: 'change',
	label: m.folder_change(),
	accent: true,
	dim: offline,
	href
});

/**
 * AniList's catalogue type (`MANGA`, `ANIME`) as a line draws it: the type is
 * the registry's identity, the word is the reader's.
 */
const catalogueWord = (type: string) =>
	type === 'MANGA' ? kindName('manga') : type === 'ANIME' ? kindName('anime') : type;

/** A comic's or a novel's AniList line, or a one-season anime's (a flat list is one). */
function anilistLine(i: ListsInput, season: SeasonTrack | null, oneSeason: SeasonRow | null): Line {
	const link = i.link!;
	const l = link.linked;
	const findHref = `${i.linksHref}?series=${i.seriesId}`;
	const hidden = link.hidden;
	const t = i.tracking;
	const cells: Cell[] = [];
	const states: StateLine[] = [];
	let sent: string | undefined;
	let meta: string;
	if (!l) {
		meta = searchWords(
			oneSeason
				? {
						hidden,
						queued: oneSeason.queued,
						candidates: oneSeason.candidates,
						searched: oneSeason.searched,
						decision: oneSeason.decision
					}
				: link
		);
		// Nothing is linked, so there is no send to take away; the row still says
		// why it would never send. FIND stays: a search is an ask, not a
		// send, and a link is still what gives it its cover and details.
		if (i.neverTracked) states.push(neverTrackedLine());
		cells.push(
			...findCells({
				href: findHref,
				hidden,
				settled: !!(oneSeason?.decision ?? link.decision),
				offline: i.offline,
				one: false
			})
		);
	} else {
		const sl = oneSeason?.link ?? null;
		meta = [
			// The comparison moved here from the LINK row with its logic (the kind ratchet).
			l.coverOnly
				? kindFacts(i.kind).medium === 'text'
					? m.series_lists_comic_entry()
					: m.series_lists_novel_entry()
				: '',
			entryWords(l.format, l.country),
			sl?.episodes ? m.series_lists_episodes({ n: num(sl.episodes) }) : '',
			// A season's own year, else the comic's; never `null`.
			(sl?.year ?? l.year) ? String(sl?.year ?? l.year) : '',
			l.malId ? `MAL ${l.malId}` : l.anilistId ? `ANILIST ${l.anilistId}` : '',
			l.resolving ? m.series_lists_anilist_next_pass() : ''
		]
			.filter(Boolean)
			.join(' · ');
		const tracked = !!t && t.catalogueTracks;
		if (i.neverTracked) states.push(neverTrackedLine());
		else if (hidden)
			states.push({
				l: m.series_lists_hidden_off_lists(),
				r: '',
				quiet: true,
				alert: false
			});
		else if (l.wrongKind) {
			states.push({
				l: m.series_lists_wrong_kind(),
				r: '',
				quiet: false,
				alert: false
			});
			states.push({
				l: m.series_lists_change_searches({
					type: catalogueWord(kindFacts(i.kind).catalogue.type)
				}),
				r: '',
				quiet: true,
				alert: false
			});
			cells.push(changeCell(findHref, i.offline));
		} else if (l.coverOnly)
			states.push({
				l: m.series_lists_cover_only(),
				r: '',
				quiet: true,
				alert: false
			});
		else if (t && !tracked)
			states.push({
				l: i.ranobe?.configured
					? m.series_lists_tracked_on_ranobe()
					: m.series_lists_not_tracked_here(),
				r: '',
				quiet: true,
				alert: false
			});
		else if (t) {
			const facts = season ? season.facts : t.facts;
			const said = statesOf(facts, {
				kind: i.kind,
				offline: i.offline,
				now: i.now,
				full: true,
				lead: season && season.part > 1 ? `${m.series_lists_part({ part: season.part })} · ` : '',
				other: season ? otherPart(season) : undefined,
				waits: season?.waits ?? null
			});
			states.push(...said.states);
			sent = said.sent;
			cells.push(
				...trackCells(facts, {
					offline: i.offline,
					settingsHref: i.settingsHref,
					season: season ? season.season : null
				})
			);
		}
		// EDIT opens the sheet that sets STATUS and SCORE, which is a send: a
		// NEVER TRACKED series keeps only OPEN ↗, the cell offline gives.
		const settable =
			!i.neverTracked &&
			!!t &&
			t.catalogueTracks &&
			!hidden &&
			!t.hidden &&
			!(season ? season.wrongKind : l.wrongKind) &&
			!(season ? season.coverOnly : t.coverOnly || l.coverOnly) &&
			statusSettable(season ? season.facts : t.facts) &&
			mayLeave(i.privacy);
		const edit =
			i.neverTracked && !i.offline
				? null
				: editCell(
						{ list: 'anilist', season: season ? season.season : null },
						i.offline,
						entryHref(l, i.kind),
						settable
					);
		if (edit) cells.push(edit);
	}
	return {
		key: 'anilist',
		tag: 'ANILIST',
		on: false,
		title: l
			? l.title || l.ids || m.series_lists_title_linked()
			: m.series_lists_title_not_linked(),
		muted: !l,
		small: !l && !!oneSeason,
		meta,
		states,
		sent,
		lost: lostOn(i, season ? season.season : null),
		cells: sortCells(cells),
		under: false
	};
}

/** "PART 1 COMPLETED", the other part's own word when the season has two. */
function otherPart(sv: SeasonTrack): string | undefined {
	const o = sv.other;
	if (!o) return undefined;
	return [
		m.series_lists_part({ part: o.part }),
		o.state ? statusWord(o.state, true) : m.series_lists_not_listed(),
		o.state !== 'completed' && o.progress > 0
			? m.series_lists_n_of({ progress: o.progress, total: o.of ?? '—' })
			: ''
	]
		.filter(Boolean)
		.join(' ');
}

/**
 * A season's own short word under its tab in EDIT's sheet: its status when
 * it is COMPLETED, else how far it is (`EP. 8 / 24`), else its status; `NOT
 * LISTED` and `NOT LINKED` when there is none. COMPLETED is decided by the
 * status, never by the drawn word, which is the reader's language.
 */
export function seasonTabWord(t: SeasonTrack | null | undefined, row: SeasonRow): string {
	if (!row.link) return m.series_tracking_tab_not_linked();
	const main = t ? listState(t.facts) : null;
	if (!main) return m.series_lists_not_listed();
	const status = main.status ?? 'reading';
	const label = statusWord(status, true);
	const of = t?.facts.find((f) => f.linked)?.of ?? null;
	const where =
		main.progress > 0 ? `${unitWord('EP')}. ${main.progress}${of ? ` / ${of}` : ''}` : '';
	return status === 'completed' ? label : where || label;
}

/** One season's line on an anime with several. */
function seasonLineOf(i: ListsInput, sv: SeasonRow, open: boolean): Line {
	const t = i.tracking?.seasons?.find((s) => s.season === sv.season) ?? null;
	const hidden = !!i.tracking?.hidden || !!i.link?.hidden;
	const findHref = `${i.linksHref}?series=${i.seriesId}&season=${sv.season}`;
	const l = sv.link;
	const cells: Cell[] = [];
	const states: StateLine[] = [];
	let sent: string | undefined;
	let meta = '';
	if (!l) {
		meta = searchWords({
			hidden,
			queued: sv.queued,
			candidates: sv.candidates,
			searched: sv.searched,
			decision: sv.decision
		});
		// Unlinked, so no send to take away; the line still says why it never would.
		if (i.neverTracked) states.push(neverTrackedLine());
		cells.push(
			...findCells({
				href: findHref,
				hidden,
				settled: !!sv.decision,
				offline: i.offline,
				one: true
			})
		);
	} else {
		const parts = sv.parts.filter((p) => p.link);
		// Only the season being watched adds its meta (Q4); a hidden show says nothing
		// else of a season, so every linked season keeps its meta there.
		if (open || hidden)
			meta = [
				parts.length > 1 ? m.series_lists_parts({ count: parts.length, n: num(parts.length) }) : '',
				parts.length > 1 ? partsLabel(parts).replace(/PART \d · /g, '') : '',
				formatWords(l.format),
				l.episodes && parts.length < 2 ? m.series_lists_episodes({ n: num(l.episodes) }) : '',
				l.year ? String(l.year) : '',
				hidden ? viaLabel(l.via, isAnime(i.kind)) : l.malId ? `MAL ${l.malId}` : ''
			]
				.filter(Boolean)
				.join(' · ');
		if (i.neverTracked) states.push(neverTrackedLine());
		else if (t && !hidden) {
			if (t.wrongKind) {
				states.push({
					l: m.series_lists_wrong_kind(),
					r: '',
					quiet: false,
					alert: false
				});
				cells.push(changeCell(findHref, i.offline));
			} else if (t.coverOnly)
				states.push({
					l: m.series_lists_cover_only(),
					r: '',
					quiet: true,
					alert: false
				});
			else {
				const said = statesOf(t.facts, {
					kind: i.kind,
					offline: i.offline,
					now: i.now,
					full: open,
					lead: t.part > 1 ? `${m.series_lists_part({ part: t.part })} · ` : '',
					other: open ? otherPart(t) : undefined,
					waits: t.waits
				});
				states.push(...said.states);
				sent = said.sent;
				cells.push(
					...trackCells(t.facts, {
						offline: i.offline,
						settingsHref: i.settingsHref,
						season: sv.season
					})
				);
			}
		}
		// A season's EDIT sets its STATUS and SCORE, a send: NEVER TRACKED keeps OPEN ↗ alone.
		const settable =
			!i.neverTracked &&
			!!t &&
			!hidden &&
			!!i.tracking?.catalogueTracks &&
			!i.tracking.hidden &&
			!t.wrongKind &&
			!t.coverOnly &&
			statusSettable(t.facts) &&
			mayLeave(i.privacy);
		const edit =
			i.neverTracked && !i.offline
				? null
				: editCell(
						{ list: 'anilist', season: sv.season },
						i.offline,
						entryHref({ ...l, kind: null }, i.kind),
						settable
					);
		if (edit) cells.push(edit);
	}
	return {
		key: `s${sv.season}`,
		tag: seasonCellTag(sv.season),
		on: open,
		title: l ? l.title : m.series_lists_title_not_linked(),
		muted: !l,
		small: !l,
		meta,
		states,
		sent,
		lost: lostOn(i, sv.season),
		cells: sortCells(cells),
		under: false
	};
}

/** Ranobe's line: a comic's or a novel's work, or one work across an anime's seasons. */
function ranobeLine(i: ListsInput, under: boolean): Line {
	const r = i.ranobe!;
	const anime = !!i.seasons;
	const findHref = `${i.linksHref}?series=${i.seriesId}&service=ranobe`;
	const cells: Cell[] = [];
	const states: StateLine[] = [];
	const track = ranobeLines(r.facts, { now: i.now, offline: i.offline, ago, clock });
	// The tag says RANOBE already, so a line doesn't lead with it.
	const bare = (s: string) => s.replace(/^RANOBE · /, '');
	let meta: string;
	if (r.link) {
		const many = (i.seasons?.length ?? 0) > 1;
		meta = anime
			? [
					r.link.meta.split(' · ')[0],
					many
						? m.series_lists_one_entry_all({
								count: i.seasons!.length,
								n: num(i.seasons!.length)
							})
						: m.series_lists_one_entry_series()
				]
					.filter(Boolean)
					.join(' · ')
			: r.link.meta;
		// NEVER TRACKED: the reason, instead of what was sent and the cells
		// that send it. FIND and PASTE a link stay: a search is an ask, not a send.
		if (i.neverTracked) states.push(neverTrackedLine());
		else {
			for (const t of track?.lines ?? [])
				states.push({ l: bare(t.l), r: t.r, quiet: !t.strong, alert: t.rStrong });
			if (track?.retry)
				cells.push({
					key: 'retry',
					label: m.save_try_again(),
					accent: false,
					dim: i.offline,
					post: { action: '?/retryRanobe', fields: {} }
				});
		}
		const edit =
			i.neverTracked && !i.offline ? null : editCell({ list: 'ranobe' }, i.offline, r.link.href);
		if (edit) cells.push(edit);
	} else {
		meta = r.unlinkedMeta;
		// Not linked, only a suggestion waiting says more than the title does.
		if (i.neverTracked) states.push(neverTrackedLine());
		else if (r.facts.suggested)
			for (const t of track?.lines ?? [])
				states.push({ l: bare(t.l), r: t.r, quiet: !t.strong, alert: t.rStrong });
		cells.push(
			...findCells({
				href: findHref,
				hidden: r.hidden,
				settled: false,
				offline: i.offline,
				one: anime
			})
		);
	}
	return {
		key: 'ranobe',
		tag: 'RNB',
		on: false,
		title: r.link
			? r.link.title
			: r.hidden
				? m.series_lists_title_not_linked()
				: m.series_lists_title_not_on_ranobe(),
		muted: !r.link,
		small: !r.link && anime,
		meta,
		states,
		// What Ranobe's first line says was sent (`VOL. 5`), as `ranobeLines` says it. A
		// NEVER TRACKED series draws its reason instead of those lines, so it says nothing was.
		sent: i.neverTracked ? undefined : (track?.sent ?? undefined),
		cells: sortCells(cells),
		under
	};
}

/** What a fold says of the seasons in it: what wants the user first, in ink. */
function foldWord(i: ListsInput, list: number[]): { word: string; ink: boolean } {
	const rows = list
		.map((n) => i.seasons?.find((s) => s.season === n))
		.filter((s): s is SeasonRow => !!s);
	// A STATUS tap the sheet's tabs made for a season folded here: this tab's
	// memory, gone at a reload or the next tap, so it is said before what stays.
	if (list.some((n) => lostOn(i, n))) return { word: m.save_not_saved(), ink: true };
	const unlinked = rows.filter((s) => !s.link && !s.parts.some((p) => p.link));
	if (unlinked.length)
		return {
			word: m.series_lists_fold_not_linked({ count: unlinked.length, n: num(unlinked.length) }),
			ink: true
		};
	const tracks = list
		.map((n) => i.tracking?.seasons?.find((s) => s.season === n))
		.filter((s): s is SeasonTrack => !!s);
	if (tracks.some((s) => s.facts.some((f) => f.waiting?.failedAt)))
		return { word: m.series_lists_fold_send_failed(), ink: true };
	const word = (s: SeasonTrack) => listState(s.facts)?.status ?? null;
	if (tracks.length === rows.length && tracks.every((s) => word(s) === 'completed'))
		return { word: m.series_lists_fold_completed(), ink: false };
	return { word: m.series_lists_fold_linked(), ink: false };
}

/**
 * The row, in order: the line that tracks comes first (AniList on a comic,
 * Ranobe on a novel, the seasons on an anime), then the other list. Null when
 * there is nothing to list: a doujin is never linked.
 */
/**
 * A film's or a show's TMDB line. With no key it is the one
 * place that says why the film is only its title and cover: a muted "Not
 * looked up", the source it comes from, and SET UP → in ink, not the accent
 * (the accent marks what is the user's or active, and this is neither yet).
 * With a key it is an ordinary link line: the entry, `FILM · 2019 · 1 H 52` or
 * `SHOW · 2024 · 3 SEASONS ON TMDB`, and CHANGE; not linked, the AniList line's
 * search words and FIND.
 */
export function tmdbLine(i: ListsInput, t: TmdbLinkState): Line {
	const film = catalogueType(i.kind) === 'movie';
	const findHref = `${i.linksHref}?series=${i.seriesId}`;
	const base = { key: 'tmdb', tag: 'TMDB', on: false, small: false, under: false, states: [] };
	if (!t.configured)
		return {
			...base,
			title: m.series_lists_title_not_looked_up(),
			muted: true,
			meta: m.series_lists_no_tmdb_key({ source: t.source }),
			cells: [
				{
					key: 'setup',
					label: m.series_lists_set_up(),
					accent: false,
					// A link to read, not a workstation call: it works offline too.
					dim: false,
					href: `${i.settingsHref}?section=catalogues#tmdb`
				}
			]
		};
	const l = t.linked;
	if (!l)
		return {
			...base,
			title: m.series_lists_title_not_linked(),
			muted: true,
			meta: searchWords(t, 'TMDB'),
			cells: sortCells(
				findCells({
					href: findHref,
					hidden: t.hidden,
					settled: !!t.decision,
					offline: i.offline,
					one: false
				})
			)
		};
	return {
		...base,
		title: l.title || `TMDB ${l.tmdbId}`,
		muted: false,
		meta: [
			film ? m.series_lists_film() : kindName('show'),
			l.year ? String(l.year) : '',
			film
				? runtimeWords(l.runtime)
				: l.seasons
					? m.series_lists_seasons_on_tmdb({ count: l.seasons, n: num(l.seasons) })
					: ''
		]
			.filter(Boolean)
			.join(' · '),
		cells: [
			{ key: 'change', label: m.folder_change(), accent: false, dim: i.offline, href: findHref }
		]
	};
}

/**
 * The LIST line of a film or a show with no tracker signed in: muted `Kept
 * in HISTORY`, the local log's words, and SET UP → in ink to
 * SETTINGS' CATALOGUES. MAL never takes a film or a show (`TRACKERS`), and no
 * tracker that does is built yet, so this is every film's and show's line
 * until Trakt is.
 */
export function historyLine(i: ListsInput): Line {
	return {
		key: 'list',
		tag: m.series_lists_tag_list(),
		on: false,
		small: false,
		under: false,
		states: [],
		title: m.series_lists_title_history(),
		muted: true,
		meta: [m.series_lists_no_tracker(), i.watch ?? ''].filter(Boolean).join(' · '),
		cells: [
			{
				key: 'setup',
				label: m.series_lists_set_up(),
				accent: false,
				dim: false,
				href: `${i.settingsHref}?section=catalogues`
			}
		]
	};
}

export function listsRow(i: ListsInput): Lists | null {
	// A film or a show has no AniList line: its catalogue is TMDB's, and
	// its list is a tracker that takes it, or the local log.
	if (i.tmdb)
		return {
			note: i.offline ? OFFLINE_NOTE : '',
			items: [
				{ type: 'line', line: tmdbLine(i, i.tmdb) },
				{ type: 'line', line: historyLine(i) }
			]
		};
	if (!i.link && !(i.ranobe?.configured && i.ranobe)) return null;
	const onRanobe = !!i.ranobe?.configured;
	const hidden = !!i.tracking?.hidden || !!i.link?.hidden;
	const items: Item[] = [];
	const many = isAnime(i.kind) && !!i.seasons && i.seasons.length > 1;
	if (many) {
		const numbers = i.seasons!.map((s) => s.season);
		const open = i.tracking?.openSeason ?? numbers[0];
		for (const plan of seasonPlan(numbers, open, i.expanded)) {
			if (plan.type === 'line') {
				const sv = i.seasons!.find((s) => s.season === plan.season);
				if (sv) items.push({ type: 'line', line: seasonLineOf(i, sv, sv.season === open) });
			} else if (plan.type === 'fold')
				items.push({
					type: 'fold',
					tag: foldTag(plan.seasons),
					above: plan.above,
					...foldWord(i, plan.seasons)
				});
			else items.push({ type: 'toggle', count: plan.seasons.length, expanded: plan.expanded });
		}
		if (onRanobe) items.push({ type: 'line', line: ranobeLine(i, true) });
	} else {
		const lines: Line[] = [];
		const one = isAnime(i.kind) && i.seasons?.length === 1 ? i.seasons[0] : null;
		const season = one ? (i.tracking?.seasons?.find((s) => s.season === one.season) ?? null) : null;
		if (i.link) lines.push(anilistLine(i, season, one));
		if (onRanobe) {
			const rnb = ranobeLine(i, false);
			// The line that tracks comes first: Ranobe, where AniList takes none of it.
			if (i.tracking && !i.tracking.catalogueTracks) lines.unshift(rnb);
			else lines.push(rnb);
		}
		items.push(...lines.map((line): Item => ({ type: 'line', line })));
	}
	return {
		note: i.offline
			? OFFLINE_NOTE
			: i.neverTracked
				? m.series_lists_note_never_tracked()
				: hidden && many
					? m.series_lists_note_hidden()
					: '',
		items
	};
}
