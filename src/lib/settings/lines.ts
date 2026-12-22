/**
 * What the SETTINGS page says, the pure part (doc/SETTINGS.md):
 * the lines a row derives from what's set, what stands in, and when.
 */

import { langWord } from '$lib/library/streams';
import { m } from '../paraglide/messages.js';
import { dateWords } from '../i18n/format.ts';

/**
 * A language as the page says it: "JAPANESE", "PORTUGUESE (BRAZIL)". The
 * player's one table names it, so a variant, or any language the
 * player knows, reads as a name here too, never as its code.
 */
export const langName = (code: string) => langWord(code).toUpperCase();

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
	return dateWords(at);
}

export type Stand = { v: string | null; title: string | null; at: number } | null;

/** A track as the meta line says it: "JA", "OFF". */
const track = (v: string | null) => (v === null ? m.settings_off() : v);

/**
 * AUDIO's meta line: what every anime starts in when a default is set; else
 * what stands in (the last choice, where and when), else the original.
 */
export function audioLine(def: string | undefined, last: Stand, now = Date.now()): string {
	if (def) return m.settings_audio_default({ lang: langName(def) });
	if (!last?.v) return m.settings_audio_none();
	const at = when(last.at, now);
	return last.title
		? m.settings_audio_stands_on({ track: last.v, title: last.title.toUpperCase(), when: at })
		: m.settings_audio_stands({ track: last.v, when: at });
}

/**
 * SUBTITLES' meta line: the track alone. How a line looks is the next row's,
 * LOOK, the library's one value (doc/SETTINGS.md, "03 — Watching").
 */
export function subsLine(def: { subs?: string | null }, last: { subs: Stand }): string {
	const which = (line: string) => m.settings_subs_which({ line });
	if (def.subs !== undefined) {
		const t = def.subs === null ? m.settings_subs_no_subtitles() : langName(def.subs);
		return which(m.settings_subs_default({ lang: t }));
	}
	if (!last.subs) return which(m.settings_subs_none());
	return which(m.settings_subs_stands({ track: track(last.subs.v) }));
}

/** An override's line in the opened list: "EN AUDIO · CHOSEN IN THE PLAYER, 12 OCT". */
export function overrideLine(
	what: 'audio' | 'subs',
	value: string | null,
	at: number,
	now = Date.now()
): string {
	const v =
		what === 'audio'
			? m.settings_override_audio({ track: String(value) })
			: value === null
				? m.settings_override_subs_off()
				: m.settings_override_subs({ track: value });
	return m.settings_override_chosen({ what: v, when: when(at, now) });
}

/** "14 SERIES DIFFER →", "1 SERIES DIFFERS →", "3 BOOKS DIFFER →"; nothing at none. */
export function differ(n: number, noun: 'SERIES' | 'BOOK' = 'SERIES'): string {
	if (n <= 0) return '';
	if (noun === 'BOOK')
		return n === 1 ? m.settings_differ_books_one() : m.settings_differ_books({ n });
	return n === 1 ? m.settings_differ_series_one() : m.settings_differ_series({ n });
}

/**
 * A zoom cell's IN USE: the screen class this device is on now. Read off the
 * cell's value id (`zoom.paged.phone`), never its drawn header, which is in
 * the reader's language.
 */
export const inUse = (value: string, narrow: boolean) =>
	value.endsWith(narrow ? '.phone' : '.wide');
