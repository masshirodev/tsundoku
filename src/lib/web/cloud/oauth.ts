/**
 * Signing in to a cloud service from the page alone (doc/WEB-CLOUD.md,
 * "Signing in"): no server of ours, no client secret anywhere. Pure but for
 * the `fetch` and the randomness each call is handed.
 *
 * - **Google** gives a browser-only app no refresh token: its OAuth 2.0 flow
 *   for client-side web apps answers with an access token for an hour
 *   (`response_type=token`), renewed by asking again with `prompt=none`,
 *   which answers at once while the reader is still signed in to Google in
 *   this browser and refuses (`interaction_required`) when not.
 * - **Dropbox** answers the code flow with PKCE (`token_access_type=offline`)
 *   with a refresh token that keeps until the reader removes the app, so it
 *   renews from the server worker with no window at all.
 * - **Microsoft** requires the code flow with PKCE for a single-page app, and
 *   a refresh token sent to an `spa` redirect lasts 24 hours from the
 *   sign-in, however often it is used; after that a quick visit to its
 *   sign-in with `prompt=none` (a top-level window: third-party cookies are
 *   gone) renews it.
 */
import { type CloudConfig, type CloudService } from './services.ts';

export type Token = {
	access: string;
	/** When the access token stops working (ms since the epoch). */
	expiresAt: number;
	/** Dropbox's and Microsoft's; Google gives none to a page. */
	refresh: string | null;
	/** When the refresh token itself stops working: Microsoft's day; null where it keeps. */
	refreshUntil: number | null;
};

/** Google's one scope: only the files the reader picks (owner's answer 1). */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** Dropbox's: read only (owner's answer 2); account_info.read names who signed in. */
export const DROPBOX_SCOPES = 'account_info.read files.metadata.read files.content.read';
/** Microsoft Graph's: read only, the reader's name, and a refresh token. */
export const ONEDRIVE_SCOPES = 'Files.Read User.Read offline_access';

const AUTHORIZE: Record<CloudService, string> = {
	drive: 'https://accounts.google.com/o/oauth2/v2/auth',
	dropbox: 'https://www.dropbox.com/oauth2/authorize',
	onedrive: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
};

export const TOKEN_URL: Record<'dropbox' | 'onedrive', string> = {
	dropbox: 'https://api.dropboxapi.com/oauth2/token',
	onedrive: 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
};

/** Microsoft's refresh token sent to an `spa` redirect: a day from the sign-in. */
export const ONEDRIVE_REFRESH_MS = 24 * 3600_000;

/** A token used this close to its end is renewed first, so a read never starts on one about to stop. */
const MARGIN_MS = 60_000;

/** The characters PKCE allows in a verifier, and so in a state. */
const UNRESERVED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

/** A random string of `n` unreserved characters. */
export function randomString(
	n: number,
	fill: (a: Uint8Array<ArrayBuffer>) => Uint8Array = (a) => crypto.getRandomValues(a)
): string {
	const bytes = fill(new Uint8Array(n));
	let out = '';
	for (const b of bytes) out += UNRESERVED[b % UNRESERVED.length];
	return out;
}

const base64url = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '');

/** PKCE's S256 challenge of a verifier. */
export async function challengeOf(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	return base64url(new Uint8Array(digest));
}

export type Authorize = {
	redirect: string;
	state: string;
	/** PKCE's challenge: Dropbox and Microsoft. */
	challenge?: string;
	/** `none`: renew without showing anything, or refuse. */
	prompt?: 'none';
	/** Whom to renew for: the account signed in before. */
	hint?: string;
};

/** The address the service's window opens at. */
export function authorizeUrl(service: CloudService, c: CloudConfig, a: Authorize): string {
	const q = new URLSearchParams();
	q.set('redirect_uri', a.redirect);
	q.set('state', a.state);
	if (service === 'drive') {
		q.set('client_id', c.googleClientId);
		q.set('response_type', 'token');
		q.set('scope', DRIVE_SCOPE);
		q.set('include_granted_scopes', 'true');
		if (a.prompt) q.set('prompt', a.prompt);
		if (a.hint) q.set('login_hint', a.hint);
	} else {
		q.set('client_id', service === 'dropbox' ? c.dropboxAppKey : c.onedriveClientId);
		q.set('response_type', 'code');
		q.set('code_challenge', a.challenge ?? '');
		q.set('code_challenge_method', 'S256');
		if (service === 'dropbox') {
			q.set('token_access_type', 'offline');
			q.set('scope', DROPBOX_SCOPES);
		} else {
			q.set('scope', ONEDRIVE_SCOPES);
			q.set('response_mode', 'query');
			if (a.prompt) q.set('prompt', a.prompt);
			if (a.hint) q.set('login_hint', a.hint);
		}
	}
	return `${AUTHORIZE[service]}?${q}`;
}

/** What the service sent back to the callback address: in the query (a code) or the fragment (Google's token). */
export type Callback = {
	state: string;
	code?: string;
	access?: string;
	expiresIn?: number;
	error?: string;
};

/** The callback's answer, or null when the address carries none. */
export function parseCallback(href: string): Callback | null {
	const url = new URL(href);
	const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
	const query = url.searchParams;
	const from = fragment.get('state') ? fragment : query;
	const state = from.get('state');
	if (!state) return null;
	const out: Callback = { state };
	const code = from.get('code');
	const access = from.get('access_token');
	const error = from.get('error');
	if (code) out.code = code;
	if (access) {
		out.access = access;
		out.expiresIn = Number(from.get('expires_in') ?? 3600) || 3600;
	}
	if (error) out.error = error;
	return out;
}

/**
 * Why a sign-in did not come back with a token, in the screens' words
 * (doc/WEB-CLOUD.md, "When things go wrong"):
 *
 * - `refused`: the reader said no in the service's window (`access_denied`);
 * - `quiet`: a renewal with no window could not happen (signed out of the
 *   service in this browser, or the service wants to ask);
 * - `failed`: anything else the service said.
 */
export type SignInFailure = 'refused' | 'quiet' | 'failed';

export function failureOf(error: string): SignInFailure {
	if (error === 'access_denied' || error === 'consent_required' || error === 'user_cancelled')
		return 'refused';
	if (
		error === 'interaction_required' ||
		error === 'login_required' ||
		error === 'account_selection_required' ||
		error === 'invalid_grant'
	)
		return 'quiet';
	return 'failed';
}

export class SignInError extends Error {
	constructor(
		readonly why: SignInFailure,
		message: string
	) {
		super(message);
		this.name = 'SignInError';
	}
}

/** Google's token, from the fragment its window came back with. */
export function tokenOfFragment(cb: Callback, now: number): Token {
	if (!cb.access) throw new SignInError(failureOf(cb.error ?? ''), cb.error ?? 'no token');
	return {
		access: cb.access,
		expiresAt: now + (cb.expiresIn ?? 3600) * 1000,
		refresh: null,
		refreshUntil: null
	};
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

type TokenAnswer = {
	access_token?: string;
	expires_in?: number;
	refresh_token?: string;
	error?: string;
	error_description?: string;
};

async function tokenRequest(
	service: 'dropbox' | 'onedrive',
	body: URLSearchParams,
	f: Fetch
): Promise<TokenAnswer> {
	let r: Response;
	try {
		r = await f(TOKEN_URL[service], {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: body.toString()
		});
	} catch (e) {
		throw new SignInError('failed', `the service could not be reached: ${String(e)}`);
	}
	const a = (await r.json().catch(() => ({}))) as TokenAnswer;
	if (!r.ok || !a.access_token)
		throw new SignInError(
			failureOf(a.error ?? ''),
			a.error_description ?? a.error ?? `the service answered ${r.status}`
		);
	return a;
}

/** Dropbox's and Microsoft's code, traded for tokens with the verifier only this tab held. */
export async function exchangeCode(
	service: 'dropbox' | 'onedrive',
	c: CloudConfig,
	x: { code: string; verifier: string; redirect: string },
	f: Fetch,
	now: number
): Promise<Token> {
	const body = new URLSearchParams({
		grant_type: 'authorization_code',
		code: x.code,
		redirect_uri: x.redirect,
		code_verifier: x.verifier,
		client_id: service === 'dropbox' ? c.dropboxAppKey : c.onedriveClientId
	});
	if (service === 'onedrive') body.set('scope', ONEDRIVE_SCOPES);
	const a = await tokenRequest(service, body, f);
	return {
		access: a.access_token!,
		expiresAt: now + (a.expires_in ?? 3600) * 1000,
		refresh: a.refresh_token ?? null,
		refreshUntil: service === 'onedrive' ? now + ONEDRIVE_REFRESH_MS : null
	};
}

/**
 * A new access token from the refresh token, with no window: Dropbox's
 * always, Microsoft's within its day. Google has none to use, and a refresh
 * token past its day is not tried: both throw `quiet`, which the screens
 * show as SIGN IN AGAIN, asked on the next ▶ (note n5).
 */
export async function renew(
	service: CloudService,
	c: CloudConfig,
	t: Token,
	f: Fetch,
	now: number
): Promise<Token> {
	if (service === 'drive' || !t.refresh || (t.refreshUntil !== null && now >= t.refreshUntil))
		throw new SignInError('quiet', 'the sign-in ran out and cannot be renewed without a window');
	const body = new URLSearchParams({
		grant_type: 'refresh_token',
		refresh_token: t.refresh,
		client_id: service === 'dropbox' ? c.dropboxAppKey : c.onedriveClientId
	});
	if (service === 'onedrive') body.set('scope', ONEDRIVE_SCOPES);
	const a = await tokenRequest(service, body, f);
	return {
		access: a.access_token!,
		expiresAt: now + (a.expires_in ?? 3600) * 1000,
		// Microsoft may hand a new one (the old is then discarded); its day runs from the sign-in.
		refresh: a.refresh_token ?? t.refresh,
		refreshUntil: t.refreshUntil
	};
}

/** Whether the access token needs renewing before it is used. */
export const stale = (t: Token, now: number): boolean => now >= t.expiresAt - MARGIN_MS;

/** Whether a renewal can happen with no window at all (the server worker's case). */
export function renewsQuietly(service: CloudService, t: Token, now: number): boolean {
	if (service === 'drive' || !t.refresh) return false;
	return t.refreshUntil === null || now < t.refreshUntil;
}
