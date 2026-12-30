import { clock, isWatchedAt } from './anime.ts';
import { formatNumber } from './series.ts';
import { matchLang, type HostFailure } from './streams.ts';
import { m as say } from '../paraglide/messages.js';
import { num } from '../i18n/format.ts';

/**
 * The player's decisions, the pure part (doc/ANIME.md, "The player"): where
 * an episode opens, when the next one offers itself, which server comes
 * next, what a subtitle says now, and the words the chrome reads. The
 * component (VideoPlayer.svelte) only wires these to a <video>.
 */

export type Cue = { start: number; end: number; text: string };

const seconds = (t: string): number => {
	const parts = t.trim().replace(',', '.').split(':').map(Number);
	return parts.reduce((a, p) => a * 60 + p, 0);
};

/** WebVTT's cues, their markup dropped: tsundoku draws subtitles itself. */
export function parseVtt(text: string): Cue[] {
	const out: Cue[] = [];
	const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
	for (const b of blocks) {
		const lines = b.split('\n');
		const at = lines.findIndex((l) => l.includes('-->'));
		if (at < 0) continue;
		const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[at]);
		if (!m) continue;
		const words = lines
			.slice(at + 1)
			.join('\n')
			.replace(/<[^>]+>/g, '')
			.replace(/&amp;/g, '&')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&nbsp;/g, ' ')
			.trim();
		if (words) out.push({ start: seconds(m[1]), end: seconds(m[2]), text: words });
	}
	return out.sort((a, b) => a.start - b.start);
}

/** The line on screen at [t], or null; two at once are shown together, as a player shows overlapping cues. */
export function cueAt(cues: Cue[], t: number): string | null {
	const on = cues.filter((c) => c.start <= t && t < c.end);
	return on.length ? on.map((c) => c.text).join('\n') : null;
}

/**
 * Where an episode opens: where it stopped, unless it counts as watched (past
 * its ending's start, or its last 3 %), which opens from 0:00. `resumed` says
 * whether to say RESUMED AT.
 */
export function openAt(e: {
	lastPosition: number | null;
	readAt: number | null;
	durationS: number | null;
	endingAt: number | null;
}): { at: number; resumed: boolean } {
	const p = e.lastPosition;
	if (e.readAt !== null || p === null || p < 5) return { at: 0, resumed: false };
	if (e.durationS && isWatchedAt(p, e.durationS, e.endingAt)) return { at: 0, resumed: false };
	return { at: p, resumed: true };
}

/**
 * How long before the end the next episode offers itself without an ending's
 * timestamps. 5 s, not 30: a portrait drama's episode is a minute or two, and
 * 30 s was nearly half of one.
 */
export const OFFER_NEXT_LEAD_S = 5;

/**
 * When the next episode offers itself: from the ending's start, or
 * `OFFER_NEXT_LEAD_S` before the end without timestamps.
 */
export const offerNextAt = (durationS: number, endingAt: number | null) =>
	endingAt !== null && endingAt > 0 && endingAt < durationS
		? endingAt
		: Math.max(0, durationS - OFFER_NEXT_LEAD_S);
/** A stall this long moves to the next server by itself (Player Waiting, "Servers fail all the time"). */
export const STALL_S = 15;

/**
 * The stall clock (doc/ANIME.md, "What counts as a stall"). It counts
 * only while the player is trying to play from a settled position, so a seek
 * is never a stall: every seek restarts it, a step of a held key included,
 * and a seek's landing restarts it again if there is nothing to play there.
 *
 * [since] is when it started, null while it isn't running. [seeking] is a seek
 * asked for and not landed: a `seeking` the element announced with no `seeked`
 * yet. Each seek supersedes the last, and only the last one fires `seeked`.
 */
export type StallClock = { since: number | null; seeking: boolean };
export const NO_STALL: StallClock = { since: null, seeking: false };
export type StallEvent = 'waiting' | 'seeking' | 'seeked' | 'playing' | 'paused' | 'reset';
/** What the element says at the moment of the event. [canPlay]: `readyState >= HAVE_FUTURE_DATA`. */
export type StallFacts = { now: number; paused: boolean; canPlay: boolean };

export function stallClock(clock: StallClock, event: StallEvent, f: StallFacts): StallClock {
	switch (event) {
		// A seek restarts the clock from itself: a seek that never lands fires no
		// `seeked`, so what's waited for must be counted from the asking, or a dead
		// server would hang the player with no panel. A paused player isn't trying
		// to play: nothing runs until it is.
		case 'seeking':
			return { since: f.paused ? null : f.now, seeking: true };
		// `waiting` can come before `seeked` and not again after it, so the landing
		// asks the element what it has rather than waiting for an event.
		case 'seeked':
			return { since: f.paused || f.canPlay ? null : f.now, seeking: false };
		// Already counting (from a seek, or a stall): this is the same wait.
		case 'waiting':
			return clock.since !== null || f.paused ? clock : { ...clock, since: f.now };
		// A `playing` queued before a seek says nothing about where the seek went.
		case 'playing':
			return clock.seeking ? clock : NO_STALL;
		// Play again fires `waiting` if there's still nothing to play.
		case 'paused':
			return { ...clock, since: null };
		case 'reset':
			return NO_STALL;
	}
}

/** Whole seconds on the clock: 15 is a full 15 s, never 14.5 rounded up. */
export const stallElapsed = (since: number, now: number) => Math.floor((now - since) / 1000);
/** Controls go after this long playing: 4 s on a touch screen, 2 s after the mouse stops. */
export const HIDE_TOUCH_MS = 4000;
export const HIDE_MOUSE_MS = 2000;
/** RESUMED AT stays this long; SKIP INTRO, alone, this long. */
export const RESUME_MS = 5000;
export const SKIP_ALONE_MS = 8000;

/**
 * The next server to try, after [current] stopped: the next in the source's
 * order that hasn't failed this time, or null when none is left (NO SERVER
 * ANSWERED).
 */
export function nextServer(order: number[], current: number, failed: Set<number>): number | null {
	const i = order.indexOf(current);
	const rest = [...order.slice(i + 1), ...order.slice(0, Math.max(0, i))];
	return rest.find((n) => !failed.has(n)) ?? null;
}

/**
 * What a host that turned a stream away did, in the player's words: [line]
 * where there is room for it, [short] beside STOPPED on a server's row
 * (doc/ANIME.md, "Servers fail all the time"). `/downloads` says the same line.
 * The line stays English: a failed download stores it as its error and
 * `hostFailureIn` reads the kind back out of it by these words. The short
 * one is only drawn, so it is a message, read when drawn.
 */
const HOST_WORDS: Record<HostFailure, { line: string; short: () => string }> = {
	refused: { line: 'THE HOST REFUSED THIS VIDEO', short: say.player_part_host_refused_short },
	limit: {
		line: 'THE HOST IS OVER ITS LIMIT · TRY LATER',
		short: say.player_part_host_limit_short
	},
	'not-video': {
		line: 'THE HOST SENT A PAGE, NOT A VIDEO',
		short: say.player_part_host_not_video_short
	}
};

/** "KWIK · THE HOST REFUSED THIS VIDEO": which server, and what its host did. */
export const hostLine = (kind: HostFailure, server = '') =>
	[server.toUpperCase(), HOST_WORDS[kind].line].filter(Boolean).join(' · ');

export const hostShort = (kind: HostFailure) => HOST_WORDS[kind].short();

/**
 * The host's part of a failed download's stored error, or null when that was
 * something else (ffmpeg's own words, a disk): `hostLine` wrote it, so the
 * line is its end, after the server's name.
 */
export const hostLineIn = (error: string): string | null => {
	const kind = hostFailureIn(error);
	return kind && HOST_WORDS[kind].line;
};

/** The same, as what the host did: the series screen words it by its room. */
export const hostFailureIn = (error: string): HostFailure | null =>
	(Object.keys(HOST_WORDS) as HostFailure[]).find(
		(k) => error === HOST_WORDS[k].line || error.endsWith(` · ${HOST_WORDS[k].line}`)
	) ?? null;

/**
 * Why none of an episode's servers sent video, for NO SERVER's prose: "2 were
 * refused by the host, 1 is over its limit". Empty when no host said. [kinds]
 * is one a server, null for one that stopped for a reason of its own.
 */
export function hostReasons(kinds: (HostFailure | null | undefined)[]): string {
	const n = (k: HostFailure) => kinds.filter((x) => x === k).length;
	const part = (count: number, words: (o: { count: number; n: string }) => string): string[] =>
		count ? [words({ count, n: num(count) })] : [];
	const parts = [
		...part(n('refused'), say.player_part_reason_refused),
		...part(n('limit'), say.player_part_reason_limit),
		...part(n('not-video'), say.player_part_reason_not_video)
	];
	return parts.length > 1
		? say.player_part_reasons_and({
				rest: parts.slice(0, -1).join(', '),
				last: parts[parts.length - 1]
			})
		: (parts[0] ?? '');
}

/**
 * Where a stall goes: the next server that hasn't failed, as before; with
 * none left, a lower quality on this one at the same second; else null, and
 * the list is asked for afresh. A source with one server had nowhere to go:
 * KickAssAnime's 1080p runs at 20–34 Mbps through a heavy scene, a link that
 * can't carry that stalled there every time, and 720p (a third of it) was
 * one tap away in the sheet. [heights] are the server's qualities, best
 * first; a quality without a height steps to the next one listed.
 */
export type StallStep = { server: number } | { quality: number } | null;

export function stallStep(
	order: number[],
	current: number,
	failed: Set<number>,
	heights: (number | null)[],
	qualityIndex: number
): StallStep {
	const server = nextServer(order, current, failed);
	if (server !== null) return { server };
	const now = heights[qualityIndex] ?? null;
	const i = heights.findIndex(
		(h, j) => j > qualityIndex && (now === null || (h !== null && h < now))
	);
	return i >= 0 ? { quality: i } : null;
}

/** A server's sizes, as the kept-quality rule compares them. */
export type ServerSizes = { n: number; heights: (number | null)[] };

/**
 * Where a stall or a fatal error may go with NEVER LOWER on: the next server in
 * the source's order that hasn't failed this time and keeps the chosen height
 * under the device's [cap] (`keptIndex`, the rule a fresh re-attach uses too),
 * with the quality that rule picks there. A server is judged by what this
 * device would play on it, not by its best: under a 720 cap [1080, 480] plays
 * 480, so it keeps no 720, and its 1080 is never attached. It never steps down
 * on the same server: keeping the quality means waiting instead.
 *
 * [chosen] is the height the device asked for, or the one playing under
 * HIGHEST. A server with no known height -- nothing resolved yet, or qualities
 * the source did not size -- is not a move: the promise is about a known
 * height, and an unverified server could be the lower one. A null [chosen]
 * (nothing sizes anything) is the same: nothing is provably as good, so it
 * waits, and the settings sheet's QUALITY and SERVER rows are the way by hand.
 */
export function keepServer(
	order: number[],
	current: number,
	failed: Set<number>,
	servers: ServerSizes[],
	chosen: number | null,
	cap: number | null
): { n: number; i: number } | null {
	if (chosen === null) return null;
	const at = order.indexOf(current);
	const rest = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at))];
	for (const n of rest) {
		if (failed.has(n)) continue;
		const s = servers.find((x) => x.n === n);
		const i = s ? keptIndex(s.heights, cap, chosen) : null;
		if (i !== null) return { n, i };
	}
	return null;
}

/**
 * The height NEVER LOWER keeps: the device's own choice when it made one,
 * else the height playing now -- with HIGHEST chosen, what is on screen is the
 * defensible reading of "the chosen quality". The device's choice is a cap,
 * not a floor (`startIndex` takes the first height at or below it), so a source
 * that tops out below it plays the lower one; what is *really* playing is then
 * the height to keep, or an equal 720 server could never be a move.
 */
export const keptHeight = (wanted: number | null, playing: number | null) =>
	wanted !== null && playing !== null ? Math.min(wanted, playing) : (wanted ?? playing);

/**
 * The quality a device starts a server on: the first height at or below its
 * [cap] (the device's QUALITY, or 720 on a phone), else the lowest listed; with
 * no cap, the best. [heights] are the server's qualities, best first.
 */
export function capIndex(heights: (number | null)[], cap: number | null): number {
	if (cap === null) return 0;
	const i = heights.findIndex((h) => h !== null && h <= cap);
	return i >= 0 ? i : heights.length - 1;
}

/**
 * NEVER LOWER's one rule for a server: the quality the device's [cap] picks on
 * it (`capIndex`, as any start), when that quality is at least [kept]; else
 * null. Both a move (`keepServer`) and a fresh re-attach (`keepPick`) ask it.
 */
export function keptIndex(
	heights: (number | null)[],
	cap: number | null,
	kept: number
): number | null {
	const i = capIndex(heights, cap);
	const h = heights[i];
	return h !== null && h !== undefined && h >= kept ? i : null;
}

/**
 * Where NEVER LOWER re-attaches from a fresh list: the first server, in the
 * source's order, on which the quality the device's [cap] would choose
 * (`capIndex`, as any start) is at least [kept]. A server's top quality is not
 * the pick, or a device capped at 720 would come back at 1080; and a server
 * whose capped pick is lower is not one either, since the cap is the device's
 * own rule. Null when none keeps it: the no-server panel says so.
 */
export function keepPick(
	servers: ServerSizes[],
	cap: number | null,
	kept: number
): { n: number; i: number } | null {
	for (const s of servers) {
		const i = keptIndex(s.heights, cap, kept);
		if (i !== null) return { n: s.n, i };
	}
	return null;
}

/**
 * A double-tap on a side third seeks 10 s, and each further tap within the
 * burst adds 10: [taps] is the count in the burst, from 2.
 */
export const seekFor = (taps: number) => Math.max(1, taps - 1) * 10;

/**
 * How far the pointer must move before the controls come back: a mouse
 * resting on a desk jitters a pixel or two, and the chrome must not flash in
 * on every one of them. A move of this much from where the pointer
 * was, or from where the controls last left it, is a person moving the mouse.
 */
export const CHROME_MOVE_PX = 12;

/** Whether a pointer's travel from [from] to [to] is a move, not a jitter. */
export function movedEnough(
	from: { x: number; y: number },
	to: { x: number; y: number },
	px = CHROME_MOVE_PX
): boolean {
	return Math.hypot(to.x - from.x, to.y - from.y) >= px;
}

/**
 * How far a press may wander and still be a click: a drag across
 * the picture, or a finger that slid as it lifted, is neither a tap on the
 * controls nor a play/pause.
 */
export const TAP_SLOP_PX = 10;

export const isTap = (
	from: { x: number; y: number } | null,
	to: { x: number; y: number },
	px = TAP_SLOP_PX
): boolean => !from || Math.hypot(to.x - from.x, to.y - from.y) <= px;

/**
 * What a click on the picture does: on a mouse it plays or pauses, as every
 * video player's does, and the controls are reached by moving the pointer; on
 * a touch screen a tap shows or hides the controls.
 */
export const pictureClick = (pointer: 'mouse' | 'touch'): 'toggle' | 'chrome' =>
	pointer === 'mouse' ? 'toggle' : 'chrome';

/** "−14:32": the time left, as the bar's right end reads. */
export const leftLabel = (position: number, duration: number) =>
	`−${clock(Math.max(0, duration - position))}`;

type Ep = { number: number; season: number | null };

/** "S2 · EP. 7 OF 12": where the episode sits in its season (or the series, without seasons). */
export function placeLabel(e: Ep, ofSeason: number, seasons: boolean): string {
	const ep = say.player_part_place_ep({ n: formatNumber(e.number), total: num(ofSeason) });
	return seasons && e.season !== null
		? say.player_part_place_season({ season: String(e.season), ep })
		: ep;
}

/**
 * The bottom bar's middle cell: what's playing, which opens the sheet
 * ("JA · EN SUBS · 1080P · 1×").
 */
export function playingLabel(o: {
	audio: string | null;
	subtitles: string | null;
	burnedIn: boolean;
	quality: string | null;
	speed: number;
	cached?: boolean;
}): string {
	const parts: string[] = [];
	if (o.audio) parts.push(o.audio);
	if (o.subtitles) parts.push(say.player_part_subs({ track: o.subtitles }));
	else if (o.burnedIn) parts.push(say.player_part_subs_burned());
	if (o.quality) parts.push(o.quality.toUpperCase());
	if (o.cached) parts.push(say.player_part_cached());
	else parts.push(`${o.speed === 1 ? '1' : o.speed}×`);
	return parts.join(' · ');
}

/**
 * The phone's stream cell's accessible name. The cell draws one short value
 * (the subtitle code, or the quality with subtitles off) to fit six cells at
 * 360 px; its name carries both, and says the cell opens the sheet:
 * "Playback settings, English subtitles, 720P". `subtitles` is the track's
 * name in full, as the language cells name themselves.
 */
export function streamCellName(o: {
	subtitles: string | null;
	burnedIn: boolean;
	quality: string | null;
}): string {
	const subs = o.subtitles
		? say.player_part_cell_subs({ track: o.subtitles })
		: o.burnedIn
			? say.player_part_cell_subs_burned()
			: say.player_part_cell_subs_off();
	return [say.player_part_cell_settings(), subs, o.quality?.toUpperCase()]
		.filter(Boolean)
		.join(', ');
}

export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

/*
 * ---- The subtitle look (doc/ANIME.md, "Subtitles") ------------------------------------------
 * One look for the whole library, the TV included, kept on the workstation
 * under one settings key (`anime_sub_look`). Five controls: size, colour,
 * background, outline and position. Left alone it is the line as it always
 * was: 100%, white, on a 60% black box, no outline, at the bottom.
 */

/** The size's steps, a share of the device's base (`subtitlePx`). Today's S M L are 80, 100, 125. */
export const SUB_STEPS = [70, 80, 90, 100, 110, 125, 140] as const;
export type SubStep = (typeof SUB_STEPS)[number];

/**
 * The line's colours. All light, so one black serves every one of them as
 * box and outline. These are the line's own values, drawn over a picture,
 * not app tokens: no theme changes them.
 */
export const SUB_COLORS = {
	white: '#FFFFFF',
	soft: '#D6D6D2',
	yellow: '#FFE45C',
	cyan: '#8AE6F0'
} as const;
export type SubColor = keyof typeof SUB_COLORS;
/** The box behind the line: none, or black at that opacity (100 is SOLID). */
export const SUB_BGS = ['none', 60, 80, 100] as const;
export type SubBg = (typeof SUB_BGS)[number];
export const SUB_OUTLINES = ['none', 'shadow', 'thin', 'thick'] as const;
export type SubOutline = (typeof SUB_OUTLINES)[number];
export const SUB_POSITIONS = ['bottom', 'raised', 'top'] as const;
export type SubPosition = (typeof SUB_POSITIONS)[number];

export type SubLook = {
	size: SubStep;
	color: SubColor;
	bg: SubBg;
	outline: SubOutline;
	pos: SubPosition;
};

/** Today's look, and the default: the line as it was before it could be set. */
export const TODAYS_LOOK: SubLook = Object.freeze({
	size: 100,
	color: 'white',
	bg: 60,
	outline: 'none',
	pos: 'bottom'
}) as SubLook;

const isIn = <T>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/** With no box, a line keeps its own black edge: THIN or THICK. */
export const outlineAllowed = (bg: SubBg, outline: SubOutline) =>
	bg !== 'none' || outline === 'thin' || outline === 'thick';

/**
 * A look as written by anyone (the player, SETTINGS, a stored value): every
 * field a known value, and readable (`outlineAllowed`). Anything else is
 * null, and is never kept. The one check, on the server and in the player.
 */
export function validLook(raw: unknown): SubLook | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (
		!isIn(SUB_STEPS, o.size) ||
		!(typeof o.color === 'string' && Object.hasOwn(SUB_COLORS, o.color)) ||
		!isIn(SUB_BGS, o.bg) ||
		!isIn(SUB_OUTLINES, o.outline) ||
		!isIn(SUB_POSITIONS, o.pos)
	)
		return null;
	const look: SubLook = {
		size: o.size,
		color: o.color as SubColor,
		bg: o.bg,
		outline: o.outline,
		pos: o.pos
	};
	return outlineAllowed(look.bg, look.outline) ? look : null;
}

/** The stored look: a value that is missing, not JSON or not a valid look is today's, never a crash. */
export function readLook(stored: string | null | undefined): SubLook {
	if (!stored) return { ...TODAYS_LOOK };
	try {
		return validLook(JSON.parse(stored)) ?? { ...TODAYS_LOOK };
	} catch {
		return { ...TODAYS_LOOK };
	}
}

export const sameLook = (a: SubLook, b: SubLook) =>
	a.size === b.size &&
	a.color === b.color &&
	a.bg === b.bg &&
	a.outline === b.outline &&
	a.pos === b.pos;

/**
 * A press on the LOOK page or SETTINGS' row: the look with one field
 * changed, kept readable. Taking the box away while the outline is NONE or
 * SHADOW moves the outline to THIN, and `moved` says so (the band with
 * UNDO, which puts the box back: UNDO is the look before the press). An
 * outline that would leave a boxless line unreadable is refused (its cell
 * is dimmed), and so is a value that is not one of the control's.
 */
export function pressLook<K extends keyof SubLook>(
	look: SubLook,
	field: K,
	value: SubLook[K]
): { look: SubLook; moved: boolean } {
	const next = validLook({ ...look, [field]: value });
	if (next) return { look: next, moved: false };
	if (field === 'bg' && value === 'none') {
		const guarded = validLook({ ...look, bg: 'none', outline: 'thin' });
		if (guarded) return { look: guarded, moved: true };
	}
	return { look, moved: false };
}

/** − and + on SIZE: one step, held at the ends. */
export function stepLook(look: SubLook, by: -1 | 1): SubLook {
	const i = SUB_STEPS.indexOf(look.size) + by;
	return i < 0 || i >= SUB_STEPS.length ? look : { ...look, size: SUB_STEPS[i] };
}

/** The look's values in words, for `lookSummary`: functions, since the language is the request's. */
const LOOK_COLOR: Record<SubColor, () => string> = {
	white: say.player_look_line_white,
	soft: say.player_look_line_soft,
	yellow: say.player_look_line_yellow,
	cyan: say.player_look_line_cyan
};
const LOOK_OUTLINE: Record<Exclude<SubOutline, 'none'>, () => string> = {
	shadow: say.player_look_line_shadow,
	thin: say.player_look_line_thin,
	thick: say.player_look_line_thick
};
const LOOK_POS: Record<Exclude<SubPosition, 'bottom'>, () => string> = {
	raised: say.player_look_line_raised,
	top: say.player_look_line_top
};

/**
 * The look in a line, for the LOOK cell and the burned-in clip:
 * "100% · WHITE · BOX 60%", the outline and the position only when they are
 * not today's.
 */
export function lookSummary(look: SubLook): string {
	const bg =
		look.bg === 'none'
			? say.player_look_line_no_box()
			: look.bg === 100
				? say.player_look_line_solid_box()
				: say.player_look_line_box({ n: String(look.bg) });
	const parts = [`${look.size}%`, LOOK_COLOR[look.color](), bg];
	if (look.outline !== 'none') parts.push(LOOK_OUTLINE[look.outline]());
	if (look.pos !== 'bottom') parts.push(LOOK_POS[look.pos]());
	return parts.join(' · ');
}

/** The smallest a line is ever drawn, at any step on any device. */
export const SUB_MIN_PX = 12;

/** A step of a device's base in px (the handoff's table, 05): never under 12. */
export function subtitlePx(step: SubStep, base: number): number {
	return Math.max(SUB_MIN_PX, Math.round((base * step) / 100));
}

/** The box's black, as the line's `background`. */
export const lookBackground = (bg: SubBg) =>
	bg === 'none' ? 'transparent' : bg === 100 ? '#000' : `rgba(0, 0, 0, ${bg / 100})`;

/** Eight ways round a letter, at [o] (a CSS length). */
const ring = (o: string) =>
	(
		[
			['1', '0'],
			['-1', '0'],
			['0', '1'],
			['0', '-1'],
			['0.7', '0.7'],
			['-0.7', '0.7'],
			['0.7', '-0.7'],
			['-0.7', '-0.7']
		] as const
	)
		.map(([x, y]) => [x, y].map((k) => (k === '0' ? '0' : `calc(${k} * ${o})`)).join(' '))
		.map((xy) => `${xy} 0 #000`)
		.join(', ');

/**
 * The outline as a `text-shadow`, in `em` of the line, so it follows the
 * size each device draws without the page knowing it: THIN a black ring of
 * 5% of the size round every letter (never under a pixel), THICK one of 9%
 * (never under two) over the thin one, SHADOW a soft drop beneath (the
 * handoff's Sub-Frame).
 */
export function lookShadow(outline: SubOutline): string {
	const thin = ring('max(1px, 0.05em)');
	if (outline === 'thin') return thin;
	if (outline === 'thick') return `${ring('max(2px, 0.09em)')}, ${thin}`;
	if (outline === 'shadow') return '0 max(1px, 0.06em) max(2px, 0.14em) rgba(0, 0, 0, 0.9)';
	return 'none';
}

/** The outline's width as a share of the size, for a burned-in clip (libass's `Outline`). */
export const LOOK_OUTLINE_SHARE: Record<SubOutline, number> = {
	none: 0,
	shadow: 0,
	thin: 0.05,
	thick: 0.09
};

/** BOTTOM and TOP sit 7% from the picture's edge, RAISED 18% up. */
export const LINE_SHARE: Record<SubPosition, number> = { bottom: 0.07, raised: 0.18, top: 0.07 };
/** Clear of the bar or the top bar, and of an offer over the bar. */
export const LINE_CLEAR_PX = 20;
export const LINE_OFFER_CLEAR_PX = 16;

/**
 * Where the line's edge sits (the handoff's 04): the larger of its
 * position's share of the picture and clearing what is up on its side. For
 * BOTTOM and RAISED that is the bar (20px over its top edge) and an offer
 * over it, SKIP INTRO, the next-episode card or RESUMED AT (16px over the
 * offer's top edge); for TOP, the top bar (20px under it). TOP is never
 * pushed by what sits at the bottom. Every distance is from the picture's
 * edge on the line's side, in px; a side that is not up is 0.
 */
export function lineClear(
	pos: SubPosition,
	sides: { picture: number; bar?: number; offer?: number; top?: number }
): { edge: 'bottom' | 'top'; px: number } {
	const share = Math.round(LINE_SHARE[pos] * sides.picture);
	if (pos === 'top')
		return { edge: 'top', px: Math.max(share, sides.top ? sides.top + LINE_CLEAR_PX : 0) };
	return {
		edge: 'bottom',
		px: Math.max(
			share,
			sides.bar ? sides.bar + LINE_CLEAR_PX : 0,
			sides.offer ? sides.offer + LINE_OFFER_CLEAR_PX : 0
		)
	};
}

/**
 * The challenge's scale (Player Waiting 3a): 0 to 60 s, the known 20–45 s
 * range marked, and where the wait is now. Never a fill toward an end it
 * can't see.
 */
export function challengeScale(elapsedS: number): { at: number; from: number; to: number } {
	return { at: Math.min(1, elapsedS / 60), from: 20 / 60, to: 45 / 60 };
}

/**
 * The track to start an episode with, of those the source offers, settings
 * remembered across anime. The first choice that
 * applies wins: this series' own, then the last one made on any anime, then
 * the device's language. `null` is a choice too (subtitles OFF); `undefined`
 * is none made. Undefined back means none applied: the caller takes the
 * source's first.
 */
export function preferredLang(
	offered: string[],
	choices: (string | null | undefined)[]
): string | null | undefined {
	for (const c of choices) {
		if (c === undefined) continue;
		if (c === null) return null;
		if (offered.includes(c)) return c;
	}
	return undefined;
}

/** Where a choice comes from: a series', SETTINGS' default, or the last on any anime. */
export type TrackChoice = { audio?: string; subs?: string | null };

/**
 * The tracks an anime starts on (doc/ANIME.md, "The player"): the series' own
 * choice, else SETTINGS' default, else the last made on any anime (FOLLOW THE
 * PLAYER). Then audio takes the source's first track, which is its original,
 * and subtitles the device's language, else the first offered. Null subtitles
 * are off.
 *
 * [drawn]: the subtitle tracks that are pictures, which only a converted copy
 * shows (doc/ANIME.md, "A subtitle track drawn as pictures"). A choice made
 * may land on one, as it was made; the default never does, so a file opens
 * on its text tracks, or with subtitles off, rather than on an encode no one
 * asked for. Where the device's language names a track that is pictures, a
 * text track in that language comes before the first offered.
 */
export function startTracks(o: {
	audio: string[];
	subs: string[];
	series: TrackChoice;
	defaults: TrackChoice;
	last: TrackChoice;
	device?: string;
	drawn?: string[];
}): { audio: string | null; subs: string | null } {
	const chain = [o.series, o.defaults, o.last];
	const audio = preferredLang(
		o.audio,
		chain.map((c) => c.audio)
	);
	const chosen = preferredLang(
		o.subs,
		chain.map((c) => c.subs)
	);
	const text = o.subs.filter((l) => !o.drawn?.includes(l));
	// The device's language may be read as a track that is pictures (`EN`
	// beside `EN-2`): then a text track of that language, before the list's
	// first, which may be another language's.
	const same =
		o.device !== undefined && o.drawn?.includes(o.device) ? matchLang(o.device, text) : undefined;
	const subs = chosen !== undefined ? chosen : (preferredLang(text, [o.device]) ?? same);
	return {
		audio: audio ?? null,
		subs: subs === undefined ? (text[0] ?? null) : subs
	};
}

/**
 * What a downloaded file holds, as the workstation's answer says it (doc/ANIME.md,
 * "What the file holds"): its container and codecs as a browser is asked
 * about them, null where they cannot be named exactly, and each audio
 * track's two copies, written by the server: [copy] the plain one (null where
 * none can carry the track), [aac] the one with its sound encoded to AAC.
 * A tab's answer (no ffmpeg, so no copy) has no address for either: both
 * null, and it holds what the tab read of the file itself
 * (`src/lib/server/media/holds.ts`), so the player can say what this browser
 * cannot play (`cannotPlay`).
 * [pictures]: the heights its picture can be converted at, best first, each
 * with the codec the converted picture is asked as and each track's two
 * copies at that height (doc/ANIME.md, "A picture the device cannot take");
 * absent where the server cannot convert it. [burns]: the subtitle tracks
 * that are pictures (PGS, VobSub, DVB), by their place in the quality's
 * subtitles, which no WebVTT can carry and a converted picture draws in
 * (doc/ANIME.md, "A subtitle track drawn as pictures"); absent where there
 * are none, or no picture can be converted.
 */
export type FileHolds = {
	type: string | null;
	video: string | null;
	audio: {
		codec: string | null;
		channels: number | null;
		copy: string | null;
		aac: string | null;
	}[];
	pictures?: ConvertedPicture[];
	burns?: number[];
};

/** One height a file's picture is converted at: its codec, and each audio track's copies at it. */
export type ConvertedPicture = {
	height: number;
	codec: string;
	audio: { copy: string | null; aac: string }[];
};

/**
 * What this device answers about a file's codecs, asked once per open and
 * never kept (a device updates its browser): [file] the file as it is, its
 * picture and each track in its own container (`canPlayType`, which predicted
 * every Matroska's fate where it was measured: "" exactly where the file
 * played silent or without a picture); [copy] the same codecs in fMP4 through
 * MediaSource (`isTypeSupported`, what hls.js asks), [aac] whether AAC-LC
 * is taken there, and [picture] whether the converted picture is, asked only
 * where the file has one (`FileHolds.pictures`). A track whose codec could
 * not be named is null: unknown.
 */
export type Decodes = {
	file: { video: boolean; audio: (boolean | null)[] };
	copy: { video: boolean; audio: (boolean | null)[]; aac: boolean; picture?: boolean };
};

/** AAC-LC, the sound a converted copy carries (`aacRate` in the server's repack.ts). */
export const AAC_LC = 'mp4a.40.2';

/**
 * The device's answers about [h], from its own two questions: [canPlay] a
 * media type the element plays (`canPlayType(t) !== ''`), [mse] one
 * MediaSource takes. Null where the file's container or picture could not be
 * named: nothing is asked, and the file plays as it always has.
 */
export function deviceDecodes(
	h: FileHolds,
	ask: { canPlay: (type: string) => boolean; mse: (type: string) => boolean }
): Decodes | null {
	if (!h.type || !h.video) return null;
	const inFile = (codec: string) => ask.canPlay(`${h.type}; codecs="${codec}"`);
	const inCopy = (codec: string) => ask.mse(`audio/mp4; codecs="${codec}"`);
	return {
		file: {
			video: inFile(h.video),
			audio: h.audio.map((a) => (a.codec ? inFile(a.codec) : null))
		},
		copy: {
			video: ask.mse(`video/mp4; codecs="${h.video}"`),
			audio: h.audio.map((a) => (a.codec ? inCopy(a.codec) : null)),
			aac: inCopy(AAC_LC),
			...(h.pictures?.length
				? { picture: ask.mse(`video/mp4; codecs="${h.pictures[0].codec}"`) }
				: {})
		}
	};
}

/**
 * How a quality plays: what `whatPlays` says, and the verdict that led there,
 * cheapest first: `file` the file as it is (or a stream, as it is), `copy`
 * a track's plain copy, `aac` its copy with the sound encoded to AAC, and
 * `picture`, a file whose picture this device cannot take in a copy either:
 * it plays from a copy with its picture converted to H.264 where the server
 * offers one and the device takes it ([encoded], the height it is converted
 * at), else as it did before anything was asked; and `burn`, a subtitle track
 * that is pictures chosen, drawn into such a copy.
 */
export type Plays = {
	src: string;
	hls: boolean;
	heard: string | null;
	verdict: 'file' | 'copy' | 'aac' | 'picture' | 'burn';
	encoded?: number;
};

/**
 * The subtitle track chosen ([lang]) where it is one a converted picture
 * draws in (`FileHolds.burns`): its place in the quality's subtitles. Null
 * for a text track, for none, and where no picture can be converted.
 */
export function burnOf(
	q: { subtitles: { lang: string }[]; holds?: FileHolds },
	lang: string | null
): number | null {
	if (lang === null) return null;
	const i = q.subtitles.findIndex((t) => t.lang === lang);
	return i >= 0 && q.holds?.burns?.includes(i) ? i : null;
}

/** A converted copy's address with subtitle track [n] drawn in: `burn` last, as the server's `copyRoute` writes it. */
export const burnedSrc = (src: string, n: number) =>
	`${src}${src.includes('?') ? '&' : '?'}burn=${n}`;

/**
 * The one rule (doc/ANIME.md, "A downloaded copy always wins"): what plays
 * for a quality, the audio track chosen, whether copies can be made at all
 * ([copies]: false offline, and once a copy of this episode failed), and the
 * device's answers about what the file holds ([decodes], `deviceDecodes`).
 *
 * A stream plays its own address, and hls.js switches its audio. A file
 * plays as it is unless the workstation marked it (`fileTrack`): then its own
 * track plays from the file and any other from that track's copy, while
 * [copies] holds. That is the whole rule where the file's codecs are unknown
 * (no `holds`, no answers, a codec not named) or no copy can be made. Where
 * they are known, the chosen track (a lone track is chosen) is played the
 * cheapest way this device takes: the file as it is, where its picture and
 * that track both play in its container and the track is the file's own;
 * else that track's plain copy, where MediaSource takes both codecs in fMP4
 * (a container the browser refuses, and any track but the first); else its
 * copy with the sound encoded to AAC. A copy MediaSource cannot take the
 * picture of is `picture`: the copy with the picture converted, at the best
 * height offered, its sound copied where MediaSource takes it and encoded to
 * AAC where not; with none offered or taken, the rule as it was.
 *
 * A subtitle track that is pictures chosen ([burn], `burnOf`) is drawn into
 * that converted copy, at the best height, whatever the device takes of the
 * file: no WebVTT can carry it, and a copy is the only way it is seen. Where
 * no such copy can be made or taken, the rule as it was, with the track
 * undrawn.
 */
export function playsAs(
	q: {
		kind: 'hls' | 'file';
		src: string;
		audio: { lang: string; src: string }[];
		fileTrack?: number;
		holds?: FileHolds;
		picture?: number;
		from?: string;
	},
	chosen: string | null,
	copies: boolean,
	decodes: Decodes | null = null,
	burn: number | null = null
): Plays {
	const named = q.audio.length ? (chosen ?? q.audio[0].lang) : null;
	if (q.kind === 'hls') return { src: q.src, hls: true, heard: named, verdict: 'file' };
	if (q.picture !== undefined)
		return lowerPlays({ ...q, picture: q.picture }, chosen, copies, decodes, burn);
	const own = q.fileTrack === undefined ? undefined : q.audio[q.fileTrack];
	const pick = own ? (q.audio.find((t) => t.lang === chosen) ?? own) : undefined;
	const base = (): Plays => {
		if (!own || !pick) return { src: q.src, hls: false, heard: named, verdict: 'file' };
		if (pick === own || !copies)
			return { src: q.src, hls: false, heard: own.lang, verdict: 'file' };
		return { src: pick.src, hls: true, heard: pick.lang, verdict: 'copy' };
	};
	const h = q.holds;
	if (!h || !decodes || !copies) return base();
	// The track asked for, by its place: a marked file lists every track in
	// order, and a file of one track has no choice to make.
	const t = pick
		? q.audio.indexOf(pick)
		: !own && q.audio.length === 0 && h.audio.length === 1
			? 0
			: -1;
	const track = h.audio[t];
	const heard = pick ? pick.lang : named;
	const fileTakes = decodes.file.audio[t];
	const copyTakes = decodes.copy.audio[t];
	if (
		!track ||
		(pick && q.audio.length !== h.audio.length) ||
		fileTakes == null ||
		copyTakes == null
	)
		return base();
	if (burn !== null && h.burns?.includes(burn) && decodes.copy.picture) {
		const p = h.pictures?.[0];
		const at = p?.audio[t];
		if (p && at && at.copy && copyTakes)
			return {
				src: burnedSrc(at.copy, burn),
				hls: true,
				heard,
				verdict: 'burn',
				encoded: p.height
			};
		if (p && at && decodes.copy.aac)
			return { src: burnedSrc(at.aac, burn), hls: true, heard, verdict: 'burn', encoded: p.height };
	}
	if (t === (q.fileTrack ?? 0) && decodes.file.video && fileTakes)
		return { src: q.src, hls: false, heard, verdict: 'file' };
	if (!decodes.copy.video) {
		const p = decodes.copy.picture ? h.pictures?.[0] : undefined;
		const at = p?.audio[t];
		if (p && at && at.copy && copyTakes)
			return { src: at.copy, hls: true, heard, verdict: 'picture', encoded: p.height };
		if (p && at && decodes.copy.aac)
			return { src: at.aac, hls: true, heard, verdict: 'picture', encoded: p.height };
		return { ...base(), verdict: 'picture' };
	}
	if (track.copy && copyTakes) return { src: track.copy, hls: true, heard, verdict: 'copy' };
	// No address, no copy: a tab's answer names none.
	if (decodes.copy.aac && track.aac) return { src: track.aac, hls: true, heard, verdict: 'aac' };
	return base();
}

/**
 * What this browser cannot play of a kept file that no copy can mend: its
 * picture, its sound, or both, by the device's own answers about the file as
 * it is ([decodes]); null where it plays both, where they are not known (no
 * `holds`, an unnamed codec), for a stream, and wherever the workstation
 * makes copies (its answer names their addresses), which play what the file
 * cannot. So a tab, which has no ffmpeg, says so plainly (`cannotLine`). The
 * sound is the file's first track, the one a `<video>` plays: a tab lists no
 * other, and where another can be chosen a copy plays it.
 */
export function cannotPlay(
	q: { kind: 'hls' | 'file'; holds?: FileHolds },
	decodes: Decodes | null
): 'picture' | 'sound' | 'both' | null {
	const h = q.holds;
	if (q.kind !== 'file' || !h || !decodes) return null;
	if (h.audio.some((a) => a.copy !== null || a.aac !== null)) return null;
	const picture = !decodes.file.video;
	const sound = decodes.file.audio[0] === false;
	return picture && sound ? 'both' : picture ? 'picture' : sound ? 'sound' : null;
}

/** The words for what `cannotPlay` found, in this browser's language: they name no workstation, which a tab has none of. */
export const cannotLine = (c: 'picture' | 'sound' | 'both') =>
	c === 'both'
		? say.player_cannot_both()
		: c === 'picture'
			? say.player_cannot_picture()
			: say.player_cannot_sound();

/**
 * A downloaded file's lower quality (`picture`, doc/ANIME.md, "Lower
 * qualities"): always its converted copy at that height, of the track chosen
 * (a lone one is chosen), its sound copied where MediaSource takes it and
 * converted to AAC where not, or where nothing was asked (AAC-LC is what
 * every MediaSource takes). The verdict is the sound's, `copy` or `aac`, and
 * [encoded] the height. Where the copy is out of reach (offline, once a copy
 * failed) or the device refuses the converted picture, the file plays as it
 * is at its own address ([from]), its own track named: a lower quality is a
 * choice of picture, not of whether the episode plays. A subtitle track that
 * is pictures chosen ([burn]) is drawn into the copy.
 */
function lowerPlays(
	q: {
		src: string;
		audio: { lang: string; src: string }[];
		fileTrack?: number;
		holds?: FileHolds;
		picture: number;
		from?: string;
	},
	chosen: string | null,
	copies: boolean,
	decodes: Decodes | null,
	burn: number | null
): Plays {
	const own = q.fileTrack === undefined ? undefined : q.audio[q.fileTrack];
	const pick = own ? (q.audio.find((t) => t.lang === chosen) ?? own) : undefined;
	const file: Plays = {
		src: q.from ?? q.src,
		hls: false,
		heard: own ? own.lang : null,
		verdict: 'file'
	};
	const p = q.holds?.pictures?.find((x) => x.height === q.picture);
	const t = pick ? q.audio.indexOf(pick) : 0;
	const at = p?.audio[t];
	if (!copies || !p || !at || decodes?.copy.picture === false) return file;
	const heard = pick ? pick.lang : null;
	const copyTakes = decodes?.copy.audio[t];
	const drawn = (src: string) =>
		burn !== null && q.holds?.burns?.includes(burn) ? burnedSrc(src, burn) : src;
	if (at.copy && copyTakes)
		return { src: drawn(at.copy), hls: true, heard, verdict: 'copy', encoded: q.picture };
	if (!decodes || decodes.copy.aac)
		return { src: drawn(at.aac), hls: true, heard, verdict: 'aac', encoded: q.picture };
	return file;
}

/**
 * The qualities the automatic pickers choose from (the start, NEVER LOWER's
 * fresh list and its move, a failover onto a server, a server picked by
 * hand, and the stall timer's step): a downloaded file's lower qualities,
 * which start an encode, are left out, unless one already plays or the file
 * itself plays converted ([encoding]): then that encode is wanted, and the
 * device's cap picks its height. A phone opening a 1080p file the device
 * decodes so plays the file, and nothing is encoded for it. Only a press
 * attaches a lower quality otherwise: the QUALITY row, or the BUFFERING
 * panel's button. Lower qualities come after the file's own, so what is left
 * is a prefix, and every index the pickers give is the server's own.
 */
export function autoQualities<Q extends { picture?: number }>(
	qualities: Q[],
	encoding: boolean
): Q[] {
	if (encoding) return qualities;
	const i = qualities.findIndex((q) => q.picture !== undefined);
	return i < 0 ? qualities : qualities.slice(0, i);
}

/**
 * What plays for a quality and the audio track chosen: the address to
 * attach, whether hls.js plays it, the track heard, which the bar's label
 * names and the AUDIO row lights where it offers it (`tracksOffered`), and
 * [encoded] for a copy whose picture is converted (its height), which is
 * slower to come than one copied. `playsAs` without its verdict: the one
 * rule, which `attach`, a track switch, a subtitle track that is pictures
 * chosen ([burn]) and the label all ask.
 */
export function whatPlays(
	q: Parameters<typeof playsAs>[0],
	chosen: string | null,
	copies: boolean,
	decodes: Decodes | null = null,
	burn: number | null = null
): { src: string; hls: boolean; heard: string | null; encoded?: number } {
	const { src, hls, heard, encoded } = playsAs(q, chosen, copies, decodes, burn);
	return { src, hls, heard, ...(encoded !== undefined ? { encoded } : {}) };
}

/** The device's language as the sheet names tracks: `en-GB` is EN. */
export const deviceLang = (tag: string | undefined) =>
	tag ? tag.slice(0, 2).toUpperCase() : undefined;

/**
 * The audio tracks the settings sheet's AUDIO row offers (doc/ANIME.md, "A
 * downloaded copy always wins"): every track, except [offline], where a
 * downloaded file the workstation marked plays its own track whatever the
 * choice (`playsAs`) and only the workstation makes another's copy: that one
 * alone. A mark the list does not hold is no mark, as `playsAs` reads it, and
 * a stream switches its own tracks. The tracks come back as themselves, since
 * the row keys its cells by their address.
 *
 * [offline] is the workstation out of reach, not `whatPlays`' [copies]: after
 * a copy failed online, a press on another track is what tries it again.
 */
export function tracksOffered<T extends { lang: string; src: string }>(
	q: { kind: 'hls' | 'file'; audio: T[]; fileTrack?: number },
	offline: boolean
): T[] {
	const own = q.kind === 'file' && q.fileTrack !== undefined ? q.audio[q.fileTrack] : undefined;
	return offline && own ? [own] : q.audio;
}

/**
 * The audio track a clip names as the one heard at KEEP, which the clip makes
 * its default (doc/HIGHLIGHTS.md, "Clips"): [heard], the track the element
 * plays (after a copy failed, a marked file's own, whatever was chosen), else
 * [chosen], else the quality's first; null where the quality lists none.
 * [audioAt] is that track's place in the quality's list, sent only for a
 * downloaded file the workstation marked (`fileTrack`), whose list is the
 * file's own tracks in the file's order: it tells two tracks of one language
 * apart (ES and ES-2), which the code alone cannot. A stream's list is its
 * master's, not the file's, so it sends none, and the language decides.
 */
export function clipAudio(
	q: { audio: { lang: string }[]; fileTrack?: number } | null,
	heard: string | null,
	chosen: string | null
): { audio: string | null; audioAt: number | null } {
	if (!q?.audio.length) return { audio: null, audioAt: null };
	const audio = heard ?? chosen ?? q.audio[0].lang;
	const at = q.fileTrack === undefined ? -1 : q.audio.findIndex((a) => a.lang === audio);
	return { audio, audioAt: at >= 0 ? at : null };
}

/**
 * How far the buffer reaches from [t]: the end of the buffered range [t] is
 * in, else [t] itself. Not the last range's end: after a seek back that's
 * somewhere else in the episode, and the bar would draw a buffer the playhead
 * doesn't have.
 */
export function bufferedTo(ranges: [number, number][], t: number): number {
	const r = ranges.find(([start, end]) => start <= t + 0.5 && t <= end);
	return r ? r[1] : t;
}

/** The VOL slider's and the wheel's step, and ↑ ↓'s. */
export const WHEEL_STEP = 0.05;
export const KEY_STEP = 0.1;

/**
 * A volume as the player keeps it: 0 to 1, in whole percent, and the
 * full volume for anything that is not a number (a value another build or a
 * hand edit left in the device's storage). Whole percent because the cell
 * prints it so, and ten ↑ presses must land on 100 %, not 0.9999999.
 */
export function cleanVolume(v: unknown): number {
	const n = typeof v === 'number' ? v : Number.NaN;
	if (!Number.isFinite(n)) return 1;
	return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

/** Where on a vertical slider a pointer is, 0 at the bottom to 1 at the top. */
export function verticalFraction(clientY: number, box: { top: number; height: number }): number {
	if (!(box.height > 0)) return 0;
	return Math.max(0, Math.min(1, 1 - (clientY - box.top) / box.height));
}

/** A downloaded episode's seek preview: one frame this often, at this size, this many to a row. */
export const SPRITE_EVERY_S = 10;
export const SPRITE_W = 160;
export const SPRITE_H = 90;
export const SPRITE_COLS = 10;

/** A sprite sheet as the player is told of it: where it is, and how its frames lie. */
export type Sprite = {
	src: string;
	everyS: number;
	w: number;
	h: number;
	cols: number;
	count: number;
};

/**
 * Where the frame for [t] seconds lies on the sheet, in pixels from its top
 * left corner: the frame nearest it (frame i is the one nearest i x everyS,
 * so a preview is at most half an interval off), the last past the sheet's
 * end, the first before 0. A CSS background position is these, negated.
 */
export function spriteTile(sprite: Sprite, t: number): { x: number; y: number } {
	const at = Number.isFinite(t) ? t : 0;
	const i = Math.max(0, Math.min(sprite.count - 1, Math.round(at / sprite.everyS)));
	return { x: (i % sprite.cols) * sprite.w, y: Math.floor(i / sprite.cols) * sprite.h };
}

// ---- an edition with no Node ------------------------------------------------------------------

/**
 * hls.js's settings for an episode that starts at [at]. [inBrowser]: the web
 * edition, in a tab or on THIS PHONE, where nothing of a segment reaches the
 * page before its first slice has come whole (web/engine-port.js), and a
 * request given up on is still answered to the end, one after another. hls.js
 * allows 10 s without a first byte and then asks again, which on a slow link
 * only puts the same segment behind itself. So it waits, and asks again once:
 * a server that really sends nothing is the stall clock's to leave (STALL_S).
 */
export function hlsConfig(at: number, inBrowser: boolean) {
	const own = { startPosition: at, maxBufferLength: 60 };
	if (!inBrowser) return own;
	const errors = { retryDelayMs: 1000, maxRetryDelayMs: 8000 };
	const patient = (maxLoadTimeMs: number, errorTries: number) => ({
		default: {
			maxTimeToFirstByteMs: 60_000,
			maxLoadTimeMs,
			timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
			errorRetry: { maxNumRetry: errorTries, ...errors }
		}
	});
	// The tries after an error are hls.js's own for each.
	return {
		...own,
		manifestLoadPolicy: patient(60_000, 1),
		playlistLoadPolicy: patient(60_000, 2),
		keyLoadPolicy: patient(60_000, 8),
		fragLoadPolicy: patient(240_000, 6)
	};
}

/**
 * Why no clip can be marked here, in the MARK IN cell's words, or null
 * (doc/HIGHLIGHTS.md, "Clips"). [cuts]: what cuts a clip here, if anything.
 * The workstation's `ffmpeg` cuts any episode, and needs the workstation to be
 * reached; a tab's packet `copy` is made by the tab itself, of a kept episode
 * at any time, and of a stream while the stream can be read, which is while the
 * tab is online; THIS PHONE cuts none (null). The edition comes before anything
 * that may pass.
 */
export function clipReason(is: {
	cuts: 'ffmpeg' | 'copy' | null;
	/** The episode is kept here: a tab cuts it offline as well. */
	kept: boolean;
	incognito: boolean;
	online: boolean;
}): string | null {
	if (is.cuts === null) return say.clip_not_on_phone();
	if (is.incognito) return say.clip_incognito();
	if (is.cuts === 'copy') return is.kept || is.online ? null : say.clip_not_kept();
	// English on every screen: words.ts holds the sentences that name the
	// workstation (doc/I18N.md, "Limits"), and a computer is the only place it shows.
	return is.online ? null : '○ NEEDS THE WORKSTATION';
}
