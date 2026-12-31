/**
 * SETTINGS' sign-in band (doc/TRACKING.md, doc/BANDS.md): how a catalogue's
 * sign-in went, as the way back from it writes it into SETTINGS' address. Its
 * parameters are said once, here: every name the way back writes, and so
 * every name the band's ✕ takes out of the address. The settings page's ✕
 * imports the list, so this module imports nothing (select-band.ts says why).
 * The public app's way back (`catalogues/[service]/return/+page.server.ts`)
 * builds it through `signinQuery`, which takes only these names; the
 * server's own (`catalogues/[service]/+server.ts`) and the tab's page
 * (`return/+page.svelte`) still write it by hand, and
 * tests/band-params-db.spec.ts reads the redirects against the list.
 */
export const SIGNIN_PARAMS = ['signin', 'service'] as const;

export type SigninParam = (typeof SIGNIN_PARAMS)[number];

/**
 * How it went, as `signin=`: `unsure` is the tab's own way back's, a post
 * lost with the tab that ran the server (doc/TRACKING.md).
 */
export type SigninOutcome = 'ok' | 'refused' | 'failed' | 'unconfigured' | 'unsure';

/** The band's query, from its own names only (another is a type error). */
export function signinQuery(
	values: { [K in SigninParam]: string } & { signin: SigninOutcome }
): string {
	const q = new URLSearchParams();
	for (const key of SIGNIN_PARAMS) q.append(key, values[key]);
	return q.toString();
}
