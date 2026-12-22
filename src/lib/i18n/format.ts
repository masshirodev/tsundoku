import { getLocale } from '../paraglide/runtime.js';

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
export const decimal = (v: number, digits: number): string =>
	v.toFixed(digits).replace('.', decimalSeparator());

const decimalSeparator = (): string =>
	new Intl.NumberFormat(getLocale()).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ??
	'.';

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
