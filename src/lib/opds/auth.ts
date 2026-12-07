/**
 * How tsundoku signs in to a server (doc/OPDS.md, "Signing in"; the owner's
 * answer 1): only once the server asks, with a 401. A public server and
 * Kavita, whose key is in its address, never see a form.
 *
 * Two ways, as the servers take them: a name and password (HTTP Basic, which
 * Komga and Calibre-Web take), or an API key, sent as `X-API-Key` (Komga's
 * header; Kavita reads the same header beside the key in its address).
 */

export type SignIn =
	| { kind: 'none' }
	| { kind: 'basic'; user: string; password: string }
	| { kind: 'key'; key: string };

export const NO_SIGN_IN: SignIn = { kind: 'none' };

function base64(text: string): string {
	let bin = '';
	for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
	return btoa(bin);
}

/** The headers a request to the server carries for this sign-in. */
export function authHeaders(s: SignIn): Record<string, string> {
	if (s.kind === 'basic') return { Authorization: `Basic ${base64(`${s.user}:${s.password}`)}` };
	if (s.kind === 'key') return { 'X-API-Key': s.key };
	return {};
}

/**
 * The sign-in as SETTINGS names it, never whole: a name signed in as (a
 * password is never shown), or a key by its last four.
 */
export function signInLine(s: SignIn): { kind: SignIn['kind']; who: string } {
	if (s.kind === 'basic') return { kind: 'basic', who: s.user };
	if (s.kind === 'key') return { kind: 'key', who: s.key.slice(-4) };
	return { kind: 'none', who: '' };
}

/** The sign-in a form sent, or why it can't be one. */
export function signInFrom(
	way: string,
	user: string,
	secret: string
): SignIn | 'no-name' | 'no-password' | 'no-key' {
	if (way === 'key') return secret.trim() ? { kind: 'key', key: secret.trim() } : 'no-key';
	if (!user.trim()) return 'no-name';
	if (!secret) return 'no-password';
	return { kind: 'basic', user: user.trim(), password: secret };
}

/** The secret values a sign-in holds, for the list SAVE A REPORT keeps out (src/lib/server/secrets.ts). */
export function secretsOf(s: SignIn): string[] {
	if (s.kind === 'basic') return [s.password, `Basic ${base64(`${s.user}:${s.password}`)}`];
	if (s.kind === 'key') return [s.key];
	return [];
}
