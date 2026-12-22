import { getLocale, type locales } from '../paraglide/runtime.js';

/**
 * Numbers and dates in the reader's language (doc/I18N.md), never a fixed
 * 'en-US': 1,234 in English is 1.234 in Portuguese.
 */
export const num = (n: number): string => n.toLocaleString(getLocale());

/**
 * A number with a fixed count of decimals, the separator in the reader's
 * language: "1.5" in English, "1,5" in Portuguese. The digits are
 * `toFixed`'s, so English reads byte for byte as it did before it was
 * translated (`Intl` rounds a half its own way: 1.15 is "1.2" there and
 * "1.1" for `toFixed`, which reads the double as stored).
 */
export const decimal = (v: number, digits: number): string => decimalIn(v, digits, getLocale());

/** Upper case by the language's rules, for a title shown in a mono label. */
export const upper = (s: string): string => s.toLocaleUpperCase(getLocale());

/** The language dates are written in: English the British way, day first, as the design has it. */
const dateLocale = (): string => (getLocale() === 'en' ? 'en-GB' : getLocale());

/**
 * A short month in capitals, in the reader's language: "SEP", "SET". No dot
 * (Portuguese writes "set."), and SEP where British English says "Sept", as
 * every month table of the app does.
 */
export const monthWord = (at: number | Date): string =>
	upper(
		new Date(at).toLocaleDateString(dateLocale(), { month: 'short' }).replace(/\./g, '')
	).replace(/^SEPT$/, 'SEP');

/**
 * A date as the app writes it, day first in every language: "3 SEP", with
 * `year` "3 SEP 2026", and `{ day: false, year: true }` "SEP 2026".
 */
export function dateWords(at: number | Date, o: { day?: boolean; year?: boolean } = {}): string {
	const d = new Date(at);
	const parts = [o.day === false ? '' : String(d.getDate()), monthWord(d)];
	if (o.year) parts.push(String(d.getFullYear()));
	return parts.filter(Boolean).join(' ');
}

type Lang = (typeof locales)[number];

function decimalIn(v: number, digits: number, lang: Lang): string {
	const sep =
		new Intl.NumberFormat(lang).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
	return v.toFixed(digits).replace('.', sep);
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * A size's unit and its number as drawn. Decimal everywhere (1 KB is 1000 B),
 * as the phone's meter and its limit are (doc/OFFLINE.md): the 16 GB a screen
 * draws is the 16 GB a limit means. Whole from 100, one decimal under, and
 * the unit is chosen after rounding, so 999,950 B is "1 MB", never "1000 KB".
 */
function sized(n: number): { v: number; u: number; digits: 0 | 1 } {
	let u = 0;
	let v = n;
	for (;;) {
		const tenth = Number(v.toFixed(1));
		const digits = u === 0 || tenth >= 100 ? 0 : 1;
		const shown = digits === 0 ? Math.round(v) : tenth;
		if (shown < 1000 || u === UNITS.length - 1) return { v, u, digits };
		v /= 1000;
		u++;
	}
}

/** toFixed's digits in the language, with a trailing zero decimal dropped: "16", "1.5", "1,5". */
const figure = (v: number, digits: 0 | 1, lang: Lang): string =>
	digits === 0 ? String(Math.round(v)) : decimalIn(v, 1, lang).replace(/[.,]0$/, '');

/**
 * A size as every screen says it: "512 B", "1.5 MB", "1,5 MB", "16 GB",
 * "182 MB". The digits are `toFixed`'s (as `decimal()`), and a round number is
 * said as one ("16 GB", never "16.0 GB"). Nothing, or a negative (which
 * callers use for "unknown"), is '' so a caller can leave the part out, or
 * `zero` when the screen draws a word for it ('0 B', '0 MB'). `locale` fixes
 * the language for a line that is kept and drawn later.
 */
export function bytes(n: number, o: { zero?: string; locale?: Lang } = {}): string {
	if (!(n > 0)) return o.zero ?? '';
	const lang = o.locale ?? getLocale();
	const { v, u, digits } = sized(n);
	return `${figure(v, digits, lang)} ${UNITS[u]}`;
}

/**
 * A part of a total, both in the total's unit so the two read alike: "76" and
 * "182 MB", "0.8" and "1.5 GB". Below the total the part is cut, not rounded,
 * to the total's digits, so it never reads larger than what came; all of it
 * (or more) reads as the total's own figure, so a finished download says
 * "1.5 OF 1.5 GB", never "1.4 OF 1.5 GB".
 */
export function bytesOf(part: number, total: number): { part: string; total: string } {
	const lang = getLocale();
	if (!(total > 0)) return { part: bytes(part, { zero: '0 B' }), total: '0 B' };
	const { v, u, digits } = sized(total);
	// All of it reads as the total does ("1.5 OF 1.5 GB"), rounded the same way.
	if (part >= total) return { part: figure(v, digits, lang), total: bytes(total) };
	const p = Math.max(0, part) / 1000 ** u;
	const cut = digits === 0 ? Math.floor(p) : Math.floor(p * 10) / 10;
	return { part: figure(cut, digits, lang), total: bytes(total) };
}

/** "5 NOV", and "5 NOV 2025" when the year isn't `now`'s, in the reader's language. */
export const dayWord = (at: number | Date, now: number | Date): string =>
	dateWords(at, { year: new Date(at).getFullYear() !== new Date(now).getFullYear() });

const two = (n: number) => String(n).padStart(2, '0');

/** "09:14": a time of day, local, 24 h, two digits each, in every language. */
export function clockWord(at: number | Date): string {
	const d = new Date(at);
	return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * "12:04", "1:02:09": a length or a point in a video, never negative. ASCII
 * digits and colons in every language, never localised: a clip's file name is
 * made from it (`copyName` takes the colons out).
 */
export function durationWord(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/**
 * How long ago, the amount alone: "12 MIN", "3 H", "2 D", "1.234 D". Each
 * caller says AGO (or its language's HÁ) in its own sentence. Under a minute
 * it is null, so every caller says its own JUST NOW, never "JUST NOW AGO".
 */
export function agoWord(at: number, now: number): string | null {
	const m = Math.floor((now - at) / 60_000);
	if (m < 1) return null;
	if (m < 60) return `${num(m)} MIN`;
	const h = Math.floor(m / 60);
	if (h < 48) return `${num(h)} H`;
	return `${num(Math.floor(h / 24))} D`;
}

/**
 * `YYYY-MM-DD` of a **local** day: the day the reader lived it, never UTC's
 * (`toISOString().slice(0, 10)` is the day before east of UTC's evening). The
 * one day made outside this module is the database's own `reading_events.day`.
 */
export function dayKey(at: Date | number): string {
	const d = new Date(at);
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * A title as titles are compared: case, accents, punctuation and spacing are
 * left out, and so are apostrophes and curly quotes, which Mihon and AniList
 * spell differently ("Duke’s" = "Duke's" = "dukes"). Hangul and kana keep
 * their syllables (NFC after the marks go). Not `foldTitle` in
 * `src/lib/reader/start-band.ts`, which folds a chapter heading.
 */
export function titleFold(t: string): string {
	return t
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC')
		.toLowerCase()
		.replace(/[’‘'`´]/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/**
 * A list filter's match: the needle found in the text with both folded as
 * titles are, so "pokemon" finds "Pokémon" and "re:zero" finds "Re:Zero". A
 * needle that folds to nothing (only punctuation) is looked for as typed.
 */
export function foldFinds(text: string, needle: string): boolean {
	const n = titleFold(needle);
	if (n === '') return text.toLowerCase().includes(needle.trim().toLowerCase());
	return titleFold(text).includes(n);
}
