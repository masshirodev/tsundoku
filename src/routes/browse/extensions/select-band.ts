/**
 * What SELECT's band and the server that writes it must agree on, said once:
 * the band's URL parameters, the shape of its UNDO facts, and the id a package
 * or a source may have. The band (`SelectBand.svelte`) and the server
 * (`select.server.ts`, `+page.server.ts`) both import it, so it imports nothing
 * from `$lib/server/` or any `*.server.ts`, not even a type: SvelteKit refuses
 * a server-only module that client code reaches, and only when it builds.
 */

/**
 * Every name a press's redirect writes into the band's address, and so every
 * name the band's ✕ takes out of it. `bandQuery` (`select.server.ts`) takes
 * only these, so a name a press writes is one ✕ clears.
 */
export const BAND_PARAMS = [
	'band',
	'flag',
	'to',
	'from',
	'of',
	'chg',
	'miss',
	'gone',
	'done',
	'ver',
	'stayed',
	'untrusted',
	'held',
	'by',
	'series',
	'queued',
	'followed',
	// ?/updateSome's rows that had no update.
	'no'
] as const;

export type BandParam = (typeof BAND_PARAMS)[number];

/**
 * A package or a source id, as a form or a band's URL may carry one: an
 * extension's package or a Mihon source's numeric id, or an LNReader plugin's
 * `ln:<id>`. `|` and `,` are in neither, which is what the facts' encoding
 * rests on.
 */
export const PACKAGE_ID = /^(ln:)?[A-Za-z0-9._-]{1,200}$/;

/** One source's value before a press: what UNDO puts back. */
export type BandFact = { sourceId: string; previous: boolean };

/**
 * How many facts `decodeFacts` will read from a band's URL: a ceiling on the
 * work a hand-made link can ask for, not a bound on the URL's length. The
 * length is `LOCATION_BUDGET`'s (`select.server.ts`), on the whole redirect,
 * because Node refuses a request head past 16 KB and the band would arrive
 * after the press was already written.
 */
export const FACTS_MAX = 2000;

/** The facts as one compact URL value: `id|1,id|0`, where `|` is in neither kind of id. */
export const encodeFacts = (facts: readonly BandFact[]) =>
	facts.map((f) => `${f.sourceId}|${f.previous ? 1 : 0}`).join(',');

/** A band's facts, ignoring anything malformed; an empty answer is no undo. */
export function decodeFacts(raw: string | null | undefined): BandFact[] {
	if (!raw) return [];
	return raw
		.split(',')
		.slice(0, FACTS_MAX)
		.flatMap((part) => {
			const at = part.lastIndexOf('|');
			if (at <= 0) return [];
			const sourceId = part.slice(0, at);
			const value = part.slice(at + 1);
			if (!PACKAGE_ID.test(sourceId)) return [];
			if (value !== '0' && value !== '1') return [];
			return [{ sourceId, previous: value === '1' }];
		});
}
