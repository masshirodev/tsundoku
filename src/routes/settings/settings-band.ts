/**
 * SETTINGS' sign-in band (doc/TRACKING.md, doc/BANDS.md): how a catalogue's
 * sign-in went, as the way back from it writes it into SETTINGS' address. Its
 * parameters are said once, here: every name the way back writes, and so
 * every name the band's ✕ takes out of the address. The settings page's ✕
 * imports the list, so this module imports nothing (select-band.ts says why).
 * All three ways back build it through `signinQuery`, which takes only these
 * names: the server's own (`catalogues/[service]/+server.ts`), the public
 * app's load (`return/+page.server.ts`) and the tab's page
 * (`return/+page.svelte`), which first narrows the action's answer with
 * `signinOutcome`. tests/band-params-db.spec.ts reads the route's and the
 * load's redirects against the list, and holds the guard to it.
 */
export const SIGNIN_PARAMS = ['signin', 'service'] as const;

export type SigninParam = (typeof SIGNIN_PARAMS)[number];

/**
 * How it went, as `signin=`: `unsure` is the tab's own way back's, a post
 * lost with the tab that ran the server (doc/TRACKING.md).
 */
export const SIGNIN_OUTCOMES = ['ok', 'refused', 'failed', 'unconfigured', 'unsure'] as const;

export type SigninOutcome = (typeof SIGNIN_OUTCOMES)[number];

/**
 * An answer read from outside the type (the tab's action answer, which
 * `deserialize` types as `unknown`) as an outcome: one of the list is itself,
 * anything else is `failed`, as a missing answer is. The band reads a word it
 * does not know as failed too, so nothing it draws changes.
 */
export function signinOutcome(said: unknown): SigninOutcome {
	return SIGNIN_OUTCOMES.find((outcome) => outcome === said) ?? 'failed';
}

/** The band's query, from its own names only (another is a type error). */
export function signinQuery(
	values: { [K in SigninParam]: string } & { signin: SigninOutcome }
): string {
	const q = new URLSearchParams();
	for (const key of SIGNIN_PARAMS) q.append(key, values[key]);
	return q.toString();
}
