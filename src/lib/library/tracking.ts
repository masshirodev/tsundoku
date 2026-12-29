/**
 * Tracking, the pure part (doc/TRACKING.md): status in tsundoku's words and
 * each catalogue's, the forward-only rule, and which list an entry's line
 * speaks for (`mainList`). The lines themselves are the series screen's
 * (`src/routes/series/[id]/lists.ts`). No database, no network.
 */

import { isAnime } from './catalogue.ts';
import { agoWord, clockWord } from '../i18n/format.ts';
// `say`, since `m` is MAL's fact in `mainList`.
import { m as say } from '../paraglide/messages.js';
import type { Edition } from './start.ts';
import type { Kind } from './types.ts';

export type Service = 'anilist' | 'mal';
export const SERVICES: Service[] = ['anilist', 'mal'];
export const SERVICE_NAME: Record<Service, string> = { anilist: 'ANILIST', mal: 'MAL' };

/** A list status in tsundoku's words: the sheet's five (Series Link 1m). */
export type Status = 'reading' | 'planning' | 'on_hold' | 'completed' | 'dropped';
export const STATUSES: Status[] = ['reading', 'planning', 'on_hold', 'completed', 'dropped'];
export const STATUS_LABEL: Record<Status, string> = {
	reading: 'READING',
	planning: 'PLANNING',
	on_hold: 'ON HOLD',
	completed: 'COMPLETED',
	dropped: 'DROPPED'
};

const FROM: Record<Service, Record<string, Status>> = {
	// AniList's MediaListStatus. REPEATING is reading again.
	anilist: {
		CURRENT: 'reading',
		REPEATING: 'reading',
		PLANNING: 'planning',
		PAUSED: 'on_hold',
		COMPLETED: 'completed',
		DROPPED: 'dropped'
	},
	mal: {
		reading: 'reading',
		plan_to_read: 'planning',
		// MAL's anime list says the same two in its own words; no manga row is
		// ever either, so one map still holds both lists.
		watching: 'reading',
		plan_to_watch: 'planning',
		on_hold: 'on_hold',
		completed: 'completed',
		dropped: 'dropped'
	}
};
const TO: Record<Service, Record<Status, string>> = {
	anilist: {
		reading: 'CURRENT',
		planning: 'PLANNING',
		on_hold: 'PAUSED',
		completed: 'COMPLETED',
		dropped: 'DROPPED'
	},
	mal: {
		reading: 'reading',
		planning: 'plan_to_read',
		on_hold: 'on_hold',
		completed: 'completed',
		dropped: 'dropped'
	}
};

export const statusFrom = (service: Service, remote: string | null | undefined): Status | null =>
	remote ? (FROM[service][remote] ?? null) : null;

/**
 * Tsundoku's status in one catalogue's words. MAL keeps two lists with two
 * sets of words -- `reading`/`plan_to_read` for a manga, `watching`/
 * `plan_to_watch` for an anime -- so the entry's own kind decides the two
 * that differ. Without a kind it is the manga's words, which is what
 * every caller but an anime's send means.
 */
export const statusTo = (service: Service, status: Status, kind?: Kind): string => {
	if (service === 'mal' && isAnime(kind)) {
		if (status === 'reading') return 'watching';
		if (status === 'planning') return 'plan_to_watch';
	}
	return TO[service][status];
};

/**
 * How far a series has been read, as a chapter a catalogue counts: the
 * highest chapter number among the entries read. Extras sit between numbers
 * (Ch. 12.5), so it's rounded down. Nothing read is 0.
 */
export function chapterReached(read: { position: number }[]): number {
	return read.reduce((m, e) => Math.max(m, Math.floor(e.position)), 0);
}

/**
 * What a chapter (or an episode) read here would send: the progress, only
 * when it's further than the catalogue has and than what already waits (a
 * lower one is never sent: Mihon on the phone can be ahead). A series on
 * nobody's list, or only planned, starts READING; any other status is the
 * owner's and stays.
 *
 * `complete` is the anime's own rule: the part's last counted episode
 * is watched, so the entry itself is done. It is queued as COMPLETED unless
 * the catalogue already says so -- which is what keeps it from being sent
 * again on every pass. When the progress has already gone (the list was
 * ahead of us), only the status is sent, so nothing is ever lowered. ON HOLD
 * and DROPPED are the user's even then: the progress goes, the status stays
 * (never overwritten).
 */
export function progressToSend(o: {
	reached: number;
	remote: { progress: number; status: Status | null } | null;
	waiting: number | null;
	complete?: boolean;
}): { progress: number | null; status: Status | null } | null {
	if (o.reached <= 0) return null;
	const known = Math.max(o.remote?.progress ?? 0, o.waiting ?? 0);
	const owners = o.remote?.status === 'on_hold' || o.remote?.status === 'dropped';
	const done = !!o.complete && o.remote?.status !== 'completed' && !owners;
	if (o.reached <= known) {
		// The progress has gone (the list can be ahead of us): the last episode
		// finishes the entry, and a status alone is sent -- nothing lowered.
		return done && (o.remote?.progress ?? 0) >= o.reached
			? { progress: null, status: 'completed' }
			: null;
	}
	const status: Status | null = done
		? 'completed'
		: !o.remote?.status || o.remote.status === 'planning'
			? 'reading'
			: null;
	return { progress: o.reached, status };
}

/** How long ago, the amount alone ("12 MIN", null under a minute): format.ts' `agoWord`. */
export const ago = agoWord;

/**
 * A line still in English that leads with its own word: "BROWSED 3 H AGO",
 * "CHECKED JUST NOW". A message says its AGO itself, with `ago`.
 */
export function agoLine(lead: string, at: number, now: number): string {
	const a = agoWord(at, now);
	return a ? `${lead} ${a} AGO` : `${lead} JUST NOW`;
}

/** "09:14", local to the user's device: format.ts' `clockWord`. */
export const clock = (at: number) => clockWord(at);

/** What one catalogue's line on the TRACKING row needs to know. */
export type TrackFacts = {
	service: Service;
	signedIn: boolean;
	/** On the user's list there: what it says. */
	state: { status: Status | null; progress: number; score: number | null } | null;
	/** Waiting to be sent, and why it didn't go. */
	waiting: { progress: number | null; failedAt: number | null; error: string | null } | null;
	sentAt: number | null;
	/** The link names an entry on this catalogue. */
	linked: boolean;
};

/**
 * Tsundoku's status in the row's words. An anime is watched rather than read
 * (WATCHING): the underlying status is the same one.
 */
export const statusLabel = (status: Status, live = false): string =>
	live && status === 'reading' ? 'WATCHING' : STATUS_LABEL[status];

/** Each status's word in the reader's language, a function read when drawn. */
const STATUS_WORD: Record<Status, () => string> = {
	reading: say.tracking_status_reading,
	planning: say.tracking_status_planning,
	on_hold: say.tracking_status_on_hold,
	completed: say.tracking_status_completed,
	dropped: say.tracking_status_dropped
};

/**
 * `statusLabel` in the reader's language, for a row that only draws it.
 * `statusLabel` stays English: it is the status's identity, which a caller
 * compares (TrackingSheet's tab word asks it for COMPLETED).
 */
export const statusWord = (status: Status, live = false): string =>
	live && status === 'reading' ? say.tracking_status_watching() : STATUS_WORD[status]();

/**
 * The list an entry's line speaks for: the first linked list that is signed
 * in, AniList before MAL, and AniList when neither is. A MAL-only
 * owner with AniList linked but signed out sees MAL's word; the signed-out
 * list is then the quiet line that differs. The series screen's line, a
 * fold's word, the sheet's STATUS and the server's word for a season's other
 * part all ask this, so they agree.
 */
export function mainList<F extends TrackFacts>(facts: F[]): F | null {
	const linked = facts.filter((f) => f.linked);
	const a = linked.find((f) => f.service === 'anilist') ?? null;
	const m = linked.find((f) => f.service === 'mal') ?? null;
	return [a, m].find((f) => f?.signedIn) ?? a ?? m;
}

/** The word an entry's lists say: the main list's, else the other linked list's. */
export function listState<F extends TrackFacts>(facts: F[]): F['state'] {
	const main = mainList(facts);
	return main?.state ?? facts.find((f) => f.linked && f !== main && f.state)?.state ?? null;
}

// ---- a season's facts (doc/TRACKING.md, "The screens") --------------------------------------

/** One catalogue's facts for a season's part, with the entry's own episode count. */
export type SeasonFact = TrackFacts & { part: number; of: number | null };

/** What the server knows of one season's parts: the other part's word and an episode that waits. */
export type SeasonTrackFacts = {
	season: number;
	/** The part being watched: part 2 when that is where the watched mark is. */
	part: number;
	/** Where each linked part starts and ends in the season's own numbering. */
	parts: { part: number; from: number; to: number }[];
	facts: SeasonFact[];
	/** The other part, when the season has two: its own word, on the right. */
	other: { part: number; state: Status | null; progress: number; of: number | null } | null;
	/** A season with no link at all: nothing is sent, and the row says so. */
	linked: boolean;
	/** An episode watched past the entry's count, with no part 2 to take it. */
	waits: { episode: number; of: number; service: Service } | null;
};

// ---- the trackers, as a contract ---------------------------------------------------------------

/**
 * Every watch-log service tsundoku knows, and what each declares
 * (doc/TRACKING.md, "The trackers"): the kinds it takes, so SETTINGS
 * and a series' LISTS offer it only where it applies, and how it connects.
 * Every one is an app of the install's own and then a sign-in: writing to a
 * list needs a registered app, and a friend's install has none of the
 * owner's (`THE APP ISN'T REGISTERED`).
 *
 * MAL has no live-action entry, so it takes no film and no show, and is never
 * offered for one. TMDB is a catalogue and a rating store, not a watch log:
 * the catalogue contract's (catalogue-clients.ts), not this one.
 *
 * `built` says whether tsundoku speaks to it yet: Trakt is declared so the
 * screens can say where films and shows will go, and is not built yet.
 */
export type Tracker = 'anilist' | 'mal' | 'trakt';

export type TrackerFacts = {
	name: string;
	takes: readonly Kind[];
	connect: 'app-then-sign-in';
	built: boolean;
	/** What SETTINGS says it takes, once, on its row. */
	takesWords: string;
};

export const TRACKERS: Record<Tracker, TrackerFacts> = {
	anilist: {
		name: 'ANILIST',
		takes: ['manga', 'manhwa', 'anime'],
		connect: 'app-then-sign-in',
		built: true,
		takesWords: 'COMICS AND ANIME'
	},
	mal: {
		name: 'MAL',
		takes: ['manga', 'manhwa', 'anime'],
		connect: 'app-then-sign-in',
		built: true,
		takesWords: 'COMICS AND ANIME · NEVER FILMS OR SHOWS'
	},
	trakt: {
		name: 'TRAKT',
		takes: ['movie', 'show', 'anime'],
		connect: 'app-then-sign-in',
		built: false,
		takesWords: 'FILMS, SHOWS AND ANIME'
	}
};

/** The trackers that take a kind, in the order SETTINGS lists them. */
export const trackersFor = (kind: Kind): Tracker[] =>
	(Object.keys(TRACKERS) as Tracker[]).filter((t) => TRACKERS[t].takes.includes(kind));

/**
 * What SETTINGS says of AniList or MAL when this install has no app to sign
 * in with (doc/TRACKING.md, "Where it can be set up"). The self-hosted app
 * registers its own in its environment (doc/SECRETS.md), so it points there.
 * The web edition and THIS PHONE have no environment the reader can edit, so
 * pointing at `.env` would be a step nobody there can take: they say where
 * the sign-in is instead.
 */
export const SIGN_IN_ELSEWHERE = 'SIGN-IN IS IN THE SELF-HOSTED APP';

/** An AniList or MAL row's meta line with no app here. */
export const unregisteredLine = (on: Edition): string =>
	on === 'self' ? 'THE APP ISN’T REGISTERED · SEE DOC/SECRETS.MD' : SIGN_IN_ELSEWHERE;

/** The band's detail when a sign-in was asked for and there is no app to sign in with. */
export const unconfiguredDetail = (on: Edition): string =>
	on === 'self' ? 'ITS APP KEYS AREN’T IN .ENV · DOC/SECRETS.MD' : SIGN_IN_ELSEWHERE;

/**
 * The web build's public AniList and MyAnimeList client ids
 * (`__TRACKER_APPS__`; doc/TRACKING.md, "In the web edition"), as given to
 * the build. A client id is public, sent in every sign-in link, so it ships in
 * the page as the cloud's values do (doc/WEB-CLOUD.md, "Configuration"). Each
 * value is one id for every origin, or `<origin>=<id>` pairs, since AniList
 * takes a single redirect address per app and the web edition is served at
 * more than one origin.
 */
export type TrackerApps = { anilist: string; mal: string };
export const NO_TRACKER_APPS: TrackerApps = { anilist: '', mal: '' };

/**
 * What vite.config.ts builds in: the web build's two values, and none at all
 * for the self-hosted build, whose sign-in is its environment's app with a
 * secret (doc/SECRETS.md).
 */
export function trackerAppsFrom(
	env: Record<string, string | undefined>,
	web: boolean
): TrackerApps {
	if (!web) return { ...NO_TRACKER_APPS };
	return {
		anilist: (env.TSUNDOKU_ANILIST_CLIENT_ID ?? '').trim(),
		mal: (env.TSUNDOKU_MAL_CLIENT_ID ?? '').trim()
	};
}

/**
 * The client id a value names for an origin: the pair for exactly that
 * origin, else a bare id (one for every origin), else ''. A pair for another
 * origin is never borrowed: its app would send the reader back there.
 */
export function clientIdFor(value: string, origin: string): string {
	let any = '';
	for (const item of value.split(/[\s,]+/).filter(Boolean)) {
		const eq = item.indexOf('=');
		if (eq < 0) {
			any ||= item;
			continue;
		}
		const id = item.slice(eq + 1);
		let at: string;
		try {
			at = new URL(item.slice(0, eq)).origin;
		} catch {
			continue;
		}
		if (id && at === origin) return id;
	}
	return any;
}
