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

/** Each language's short units for a thousand and a million, as Intl names them: K and M, MIL and MI. */
const shortUnits = new Map<Lang, Map<number, string>>();

function shortUnit(step: 1e3 | 1e6, lang: Lang): string {
	let units = shortUnits.get(lang);
	if (!units) shortUnits.set(lang, (units = new Map()));
	let unit = units.get(step);
	if (unit === undefined) {
		const parts = new Intl.NumberFormat(lang, { notation: 'compact' }).formatToParts(step);
		const word = parts.find((p) => p.type === 'compact')?.value ?? '';
		// Intl puts a no-break space before `mil`; the app writes a plain one, as a size has.
		const spaced = parts.some((p) => p.type === 'literal' && /\s/.test(p.value));
		unit = `${spaced ? ' ' : ''}${word.toLocaleUpperCase(lang)}`;
		units.set(step, unit);
	}
	return unit;
}

/**
 * A count said short, as TMDB's votes are: "812", "1.2K", "12K", "2.5M" in
 * English, "1,2 MIL", "12 MIL", "2,5 MI" in Portuguese. The figure is cut,
 * never rounded (1,290 is 1.2K, 999,999 is 999K), with one decimal under 10
 * and none from 10, a trailing zero dropped (2K, never 2.0K), and its
 * separator the language's. The unit is the language's own compact one,
 * upper-cased (`Intl`'s `notation: 'compact'`, as `decimalIn` takes the
 * separator); `Intl` itself would round 1,290 to 1.3K and keep 12.3K.
 */
export function countShort(n: number): string {
	const lang = getLocale();
	for (const step of [1e6, 1e3] as const)
		if (n >= step) {
			const x = Math.floor((n / step) * 10) / 10;
			return `${x < 10 ? figure(x, 1, lang) : String(Math.floor(x))}${shortUnit(step, lang)}`;
		}
	return String(n);
}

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
	return folded(t)
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/** `titleFold` before its punctuation and spacing go: what `foldSplit` folds cluster by cluster. */
function folded(t: string): string {
	return lowered(shaped(t));
}

/** The fold's last steps on a `shaped` text: lower case, and apostrophes and quotes out. */
function lowered(t: string): string {
	return t.toLowerCase().replace(/[’‘'`´]/g, '');
}

/**
 * The fold's normalisation, before lower case: compatibility forms opened,
 * accents dropped, and what is left composed again. `foldSplit` asks it
 * which clusters compose across their boundary.
 */
function shaped(t: string): string {
	return t
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC');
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

/** A text cut around its mark: `pre`, the marked `mid`, `post`, as `splitMatch` cuts a title. */
export type Split = { pre: string; mid: string; post: string };

const WORDY = /[\p{L}\p{N}]/u;

let graphemes: Intl.Segmenter | undefined;

/**
 * Without a segmenter, a code point and what it keeps after it: marks, the
 * extenders that are not marks (a half-width voicing mark, an emoji's skin
 * tone), a joiner with the picture it joins, and Thai's and Lao's AM, a
 * letter that rides on the one before.
 */
const FALLBACK_CLUSTER =
	/[^\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u0e33\u0eb3\u200d](?:[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u0e33\u0eb3]|\u200d\p{Extended_Pictographic}?)*|(?:[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u0e33\u0eb3]|\u200d)+/gsu;

/** A cluster's range in the text, its code units, and `shaped(c)`. */
type Cluster = { s: number; e: number; c: string; sh: string };

/**
 * The text's grapheme clusters, each with where it starts and ends, and
 * then joined wherever the fold composes across their boundary. Without
 * `Intl.Segmenter`, a code point and what it keeps after it are one
 * (`FALLBACK_CLUSTER`), which keeps a letter with its accent and a kana
 * with its voicing mark; a flag's two letters, or a chain of pictures past
 * one joiner, can still be cut there, never a letter from its mark.
 *
 * The join is what makes either cut safe to fold piece by piece: some
 * clusters only compose together once NFKD has opened them. Compatibility
 * jamo are a cluster each and become conjoining jamo (ㅋ ㅠ fold to 큐),
 * without a segmenter conjoining jamo are a cluster each too, and whatever
 * else NFKD opens into a composing pair (ｶﾞ folds to ガ) is joined the same
 * way, whichever cut found it. Lower case is left out of the question, or
 * every Greek word would be one cluster for its final sigma.
 */
function clusters(t: string): Cluster[] {
	const cut: { s: number; c: string }[] = [];
	if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
		// One segmenter for every row: making one costs more than the fold.
		graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
		for (const g of graphemes.segment(t)) cut.push({ s: g.index, c: g.segment });
	} else for (const m of t.matchAll(FALLBACK_CLUSTER)) cut.push({ s: m.index, c: m[0] });
	const out: Cluster[] = [];
	for (const { s, c } of cut) {
		const prev = out.at(-1);
		const sh = shaped(c);
		// Nothing below U+0300 is the second of a composing pair, so a cluster
		// that starts there never joins the one before (the common case, kept cheap).
		const both = prev && c.charCodeAt(0) >= 0x300 ? shaped(prev.c + c) : null;
		if (prev && both !== null && both !== prev.sh + sh) {
			prev.e = s + c.length;
			prev.c += c;
			prev.sh = both;
		} else out.push({ s, e: s + c.length, c, sh });
	}
	return out;
}

/**
 * Where in `text` `foldFinds` finds `needle`, cut out to be marked: the
 * first match, from the first cluster it touches to the last, accents and
 * punctuation inside it included, so "pokemon" marks "Pokémon", "dukes"
 * marks "Duke’s" and "re zero" marks "Re:Zero". A needle that folds to
 * nothing is marked as typed, as `foldFinds` looks for it; a blank one marks
 * nothing.
 *
 * The match is found in the text folded whole (`titleFold`, or lower case),
 * as `foldFinds` finds it, because a fold depends on context (a Greek final
 * sigma). The text is also folded cluster by cluster, never code point by
 * code point (か and its voicing mark make が only together), so each folded
 * character knows the original range it came from: folded positions are not
 * original ones (ﬁ folds to two letters, 𝐀 from two code units to one, an
 * apart accent to nothing), and clusters that compose under the fold are
 * folded together (`clusters`). Should the two folds still differ in length,
 * nothing is marked: no mark is better than a wrong one. `splitMatch`
 * (library/search.ts) is the mark of a search by case alone, /search's.
 */
export function foldSplit(text: string, needle: string): Split {
	const typed = needle.trim();
	if (typed === '') return { pre: text, mid: '', post: '' };
	const n = titleFold(typed);
	// Each code unit of the cluster-by-cluster fold, and the range it came from.
	let out = '';
	const from: [number, number][] = [];
	if (n === '') {
		for (const { s, e, c } of clusters(text)) {
			const low = c.toLowerCase();
			out += low;
			for (let i = 0; i < low.length; i++) from.push([s, e]);
		}
	} else {
		// A run of anything but letters and numbers is one space, as in titleFold,
		// standing for the whole run; at either end it goes, as trim() does.
		let gap: [number, number] | null = null;
		for (const { s, e, sh } of clusters(text))
			for (const ch of lowered(sh)) {
				if (!WORDY.test(ch)) {
					gap = gap ? [gap[0], e] : [s, e];
					continue;
				}
				if (gap && out !== '') {
					out += ' ';
					from.push(gap);
				}
				gap = null;
				out += ch;
				for (let i = 0; i < ch.length; i++) from.push([s, e]);
			}
	}
	const whole = n === '' ? text.toLowerCase() : titleFold(text);
	const q = n === '' ? typed.toLowerCase() : n;
	const at = out.length === whole.length ? whole.indexOf(q) : -1;
	if (at < 0) return { pre: text, mid: '', post: '' };
	const start = from[at][0];
	const end = from[at + q.length - 1][1];
	return { pre: text.slice(0, start), mid: text.slice(start, end), post: text.slice(end) };
}
