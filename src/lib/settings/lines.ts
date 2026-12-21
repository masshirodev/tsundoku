/**
 * What the SETTINGS page says, the pure part (doc/SETTINGS.md):
 * the lines a row derives from what's set, what stands in, and when.
 */

import { langName as trackLangName } from '$lib/library/streams';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

/**
 * A language as the page says it: "JAPANESE", "PORTUGUESE (BRAZIL)". The
 * player's one table names it, so a variant, or any language the
 * player knows, reads as a name here too, never as its code.
 */
export const langName = (code: string) => trackLangName(code).toUpperCase();

const DAY = 24 * 3600_000;

/** "2 H AGO", "YESTERDAY", "12 OCT": when a choice was made, as the page says it. */
export function when(at: number, now = Date.now()): string {
	const ms = now - at;
	if (ms < 60_000) return m.when_just_now();
	if (ms < 3600_000) return m.when_min_ago({ n: Math.floor(ms / 60_000) });
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	if (at >= today.getTime()) return m.when_h_ago({ n: Math.floor(ms / 3600_000) });
	if (at >= today.getTime() - DAY) return m.when_yesterday();
	// English is said the British way, day first ("12 OCT"), as the design has it.
	const locale = getLocale() === 'en' ? 'en-GB' : getLocale();
	return new Date(at)
		.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
		.toLocaleUpperCase(locale)
		.replace('SEPT', 'SEP');
}

export type Stand = { v: string | null; title: string | null; at: number } | null;

/** A track as the meta line says it: "JA", "OFF". */
const track = (v: string | null) => (v === null ? 'OFF' : v);

/**
 * AUDIO's meta line: what every anime starts in when a default is set; else
 * what stands in (the last choice, where and when), else the original.
 */
export function audioLine(def: string | undefined, last: Stand, now = Date.now()): string {
	if (def) return `EVERY ANIME STARTS IN ${langName(def)}, UNLESS A SERIES DIFFERS`;
	if (!last?.v) return "NONE SET · THE SOURCE'S ORIGINAL PLAYS FIRST";
	const where = last.title ? `, ON ${last.title.toUpperCase()}` : '';
	return `NONE SET · THE PLAYER'S LAST CHOICE STANDS IN: ${last.v}${where} ${when(last.at, now)} · BEFORE ANY CHOICE, THE SOURCE'S ORIGINAL`;
}

/**
 * SUBTITLES' meta line: the track alone. How a line looks is the next row's,
 * LOOK, the library's one value (doc/SETTINGS.md, "03 — Watching").
 */
export function subsLine(def: { subs?: string | null }, last: { subs: Stand }): string {
	const which = (line: string) => `WHICH TRACK, ONLY · ${line} · HOW IT LOOKS IS THE NEXT ROW`;
	if (def.subs !== undefined) {
		const t = def.subs === null ? 'NO SUBTITLES' : langName(def.subs);
		return which(`${t}, UNLESS A SERIES DIFFERS`);
	}
	if (!last.subs) return which("NONE SET · THE DEVICE'S LANGUAGE, WHERE THE SOURCE HAS IT");
	return which(`NONE SET · THE PLAYER'S LAST CHOICE STANDS IN: ${track(last.subs.v)}`);
}

/** An override's line in the opened list: "EN AUDIO · CHOSEN IN THE PLAYER, 12 OCT". */
export function overrideLine(
	what: 'audio' | 'subs',
	value: string | null,
	at: number,
	now = Date.now()
): string {
	const v =
		what === 'audio' ? `${value} AUDIO` : value === null ? 'SUBTITLES OFF' : `${value} SUBTITLES`;
	return `${v} · CHOSEN IN THE PLAYER, ${when(at, now)}`;
}

/** "14 SERIES DIFFER →", "1 SERIES DIFFERS →", "3 BOOKS DIFFER →"; nothing at none. */
export function differ(n: number, noun: 'SERIES' | 'BOOK' = 'SERIES'): string {
	if (n <= 0) return '';
	if (noun === 'BOOK')
		return n === 1 ? m.settings_differ_books_one() : m.settings_differ_books({ n });
	return n === 1 ? m.settings_differ_series_one() : m.settings_differ_series({ n });
}

/** A zoom cell's IN USE: the screen class this device is on now. */
export const inUse = (cell: string, narrow: boolean) =>
	cell.endsWith(narrow ? '· PHONE' : '· WIDER');
