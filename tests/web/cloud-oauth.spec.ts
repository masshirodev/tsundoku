/**
 * Signing in to a cloud service from the page alone
 * (src/lib/web/cloud/oauth.ts, services.ts; doc/WEB-CLOUD.md, "Signing in"
 * and "Configuration"): the addresses each service's window opens at, the
 * answers its callback carries, the code traded with the verifier and no
 * secret, renewal where each service allows it with no window, and which
 * services a build offers at all. The token endpoint is a fake `fetch`.
 */
import { describe, expect, it } from 'vitest';
import {
	DRIVE_SCOPE,
	DROPBOX_SCOPES,
	ONEDRIVE_REFRESH_MS,
	ONEDRIVE_SCOPES,
	SignInError,
	TOKEN_URL,
	authorizeUrl,
	challengeOf,
	exchangeCode,
	failureOf,
	parseCallback,
	randomString,
	renew,
	renewsQuietly,
	stale,
	tokenOfFragment,
	type Token
} from '$lib/web/cloud/oauth';
import {
	CALLBACK_PATH,
	NO_CONFIG,
	SERVICES,
	cloudConfig,
	isService,
	offered,
	offeredServices,
	redirectUri,
	rootOf,
	serviceOfPath,
	type CloudConfig
} from '$lib/web/cloud/services';

const config: CloudConfig = {
	googleClientId: 'google-client.apps.example',
	googlePickerKey: 'picker-key',
	googleProjectNumber: '123456',
	dropboxAppKey: 'dropbox-key',
	onedriveClientId: 'onedrive-client'
};

const redirect = redirectUri('https://reader.example');

describe('which services a build offers', () => {
	it('offers a service only when every public value it needs is there', () => {
		expect(SERVICES.map((s) => offered(s, config))).toEqual([true, true, true]);
		expect(SERVICES.map((s) => offered(s, NO_CONFIG))).toEqual([false, false, false]);
		// Drive needs all three: the client, the picker's key and the project for its app id.
		expect(offered('drive', { ...config, googlePickerKey: '' })).toBe(false);
		expect(offered('drive', { ...config, googleProjectNumber: '' })).toBe(false);
		expect(offered('dropbox', { ...NO_CONFIG, dropboxAppKey: 'k' })).toBe(true);
		expect(offered('onedrive', { ...NO_CONFIG, onedriveClientId: 'c' })).toBe(true);
	});

	it('lists the services a build offers, none when it has no id at all', () => {
		// The live build before its OAuth clients exist: no cloud way on GET STARTED.
		expect(offeredServices(NO_CONFIG)).toEqual([]);
		// One id: that service alone.
		expect(offeredServices({ ...NO_CONFIG, dropboxAppKey: 'k' })).toEqual(['dropbox']);
		expect(offeredServices({ ...NO_CONFIG, onedriveClientId: 'c' })).toEqual(['onedrive']);
		// Drive with two of its three values is still not offered.
		expect(offeredServices({ ...NO_CONFIG, googleClientId: 'g', googlePickerKey: 'p' })).toEqual(
			[]
		);
		expect(offeredServices({ ...config, dropboxAppKey: '', onedriveClientId: '' })).toEqual([
			'drive'
		]);
		// Every id: all three, in the screens' order, as the test build has them.
		expect(offeredServices(config)).toEqual(['drive', 'dropbox', 'onedrive']);
	});

	it('reads an empty configuration in the specs, where nothing is built in', () => {
		expect(cloudConfig()).toEqual(NO_CONFIG);
	});

	it('says which mount a path is under', () => {
		expect(rootOf('drive')).toBe('/cloud/drive');
		expect(serviceOfPath('/cloud/drive')).toBe('drive');
		expect(serviceOfPath('/cloud/dropbox/Series A/v01.cbz')).toBe('dropbox');
		expect(serviceOfPath('/cloud/drivers/x')).toBeNull();
		expect(serviceOfPath('/folders/Comics')).toBeNull();
		expect(isService('onedrive')).toBe(true);
		expect(isService('box')).toBe(false);
		expect(isService(3)).toBe(false);
	});

	it('sends every service back to the one callback address', () => {
		expect(redirect).toBe(`https://reader.example${CALLBACK_PATH}`);
		expect(redirectUri('http://localhost:42160')).toBe('http://localhost:42160/oauth/callback');
	});
});

describe('the service window’s address', () => {
	it('asks Google for a token to the picked files only, an hour at a time', () => {
		const u = new URL(authorizeUrl('drive', config, { redirect, state: 's1' }));
		expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
		expect(u.searchParams.get('client_id')).toBe(config.googleClientId);
		expect(u.searchParams.get('response_type')).toBe('token');
		expect(u.searchParams.get('scope')).toBe(DRIVE_SCOPE);
		expect(u.searchParams.get('redirect_uri')).toBe(redirect);
		expect(u.searchParams.get('state')).toBe('s1');
		expect(u.searchParams.has('prompt')).toBe(false);
		expect(u.searchParams.has('code_challenge')).toBe(false);
	});

	it('renews Google quietly for the account signed in before', () => {
		const u = new URL(
			authorizeUrl('drive', config, { redirect, state: 's', prompt: 'none', hint: 'a@b.example' })
		);
		expect(u.searchParams.get('prompt')).toBe('none');
		expect(u.searchParams.get('login_hint')).toBe('a@b.example');
	});

	it('asks Dropbox for a code with PKCE and a refresh token, read only', () => {
		const u = new URL(authorizeUrl('dropbox', config, { redirect, state: 's', challenge: 'ch' }));
		expect(u.origin + u.pathname).toBe('https://www.dropbox.com/oauth2/authorize');
		expect(u.searchParams.get('client_id')).toBe(config.dropboxAppKey);
		expect(u.searchParams.get('response_type')).toBe('code');
		expect(u.searchParams.get('code_challenge')).toBe('ch');
		expect(u.searchParams.get('code_challenge_method')).toBe('S256');
		expect(u.searchParams.get('token_access_type')).toBe('offline');
		expect(u.searchParams.get('scope')).toBe(DROPBOX_SCOPES);
		expect(u.searchParams.has('prompt')).toBe(false);
	});

	it('asks Microsoft for a code with PKCE, in the query, quietly when renewing', () => {
		const u = new URL(
			authorizeUrl('onedrive', config, {
				redirect,
				state: 's',
				challenge: 'ch',
				prompt: 'none',
				hint: 'reader@example.com'
			})
		);
		expect(u.origin + u.pathname).toBe(
			'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
		);
		expect(u.searchParams.get('client_id')).toBe(config.onedriveClientId);
		expect(u.searchParams.get('scope')).toBe(ONEDRIVE_SCOPES);
		expect(u.searchParams.get('response_mode')).toBe('query');
		expect(u.searchParams.get('prompt')).toBe('none');
		expect(u.searchParams.get('login_hint')).toBe('reader@example.com');
	});

	it('makes verifiers of unreserved characters and their S256 challenge', async () => {
		const v = randomString(64);
		expect(v).toMatch(/^[A-Za-z0-9._~-]{64}$/);
		expect(randomString(4, (a) => a.fill(0))).toBe('AAAA');
		// RFC 7636's own example.
		expect(await challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
			'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
		);
	});
});

describe('the callback’s answer', () => {
	it('reads Google’s token from the fragment', () => {
		const cb = parseCallback(
			`${redirect}#state=s1&access_token=tok&token_type=Bearer&expires_in=3599`
		);
		expect(cb).toEqual({ state: 's1', access: 'tok', expiresIn: 3599 });
		expect(tokenOfFragment(cb!, 1000)).toEqual({
			access: 'tok',
			expiresAt: 1000 + 3599_000,
			refresh: null,
			refreshUntil: null
		});
	});

	it('reads a code, or a refusal, from the query', () => {
		expect(parseCallback(`${redirect}?code=c&state=s`)).toEqual({ state: 's', code: 'c' });
		expect(parseCallback(`${redirect}?error=access_denied&state=s`)).toEqual({
			state: 's',
			error: 'access_denied'
		});
		expect(parseCallback(`${redirect}`)).toBeNull();
		expect(parseCallback(`${redirect}#access_token=t&expires_in=x&state=s`)?.expiresIn).toBe(3600);
	});

	it('says a fragment with no token as why', () => {
		expect(() => tokenOfFragment({ state: 's', error: 'access_denied' }, 0)).toThrow(SignInError);
		try {
			tokenOfFragment({ state: 's', error: 'interaction_required' }, 0);
		} catch (e) {
			expect((e as SignInError).why).toBe('quiet');
		}
		try {
			tokenOfFragment({ state: 's' }, 0);
		} catch (e) {
			expect((e as SignInError).why).toBe('failed');
		}
	});

	it('names each service’s errors as refused, quiet or failed', () => {
		expect(failureOf('access_denied')).toBe('refused');
		expect(failureOf('consent_required')).toBe('refused');
		expect(failureOf('user_cancelled')).toBe('refused');
		expect(failureOf('interaction_required')).toBe('quiet');
		expect(failureOf('login_required')).toBe('quiet');
		expect(failureOf('account_selection_required')).toBe('quiet');
		expect(failureOf('invalid_grant')).toBe('quiet');
		expect(failureOf('server_error')).toBe('failed');
		expect(failureOf('')).toBe('failed');
	});
});

/** A token endpoint that answers `answer` and keeps what it was sent. */
function endpoint(answer: unknown, status = 200) {
	const sent: { url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
	const f = async (url: string, init?: RequestInit) => {
		sent.push({
			url,
			body: new URLSearchParams(String(init?.body ?? '')),
			headers: init?.headers as Record<string, string>
		});
		return new Response(JSON.stringify(answer), { status });
	};
	return { f, sent };
}

describe('the code traded for tokens', () => {
	it('trades Dropbox’s code with the verifier and the app key, no secret', async () => {
		const { f, sent } = endpoint({ access_token: 'a', expires_in: 14400, refresh_token: 'r' });
		const t = await exchangeCode(
			'dropbox',
			config,
			{ code: 'c', verifier: 'v', redirect },
			f,
			1000
		);
		expect(t).toEqual({
			access: 'a',
			expiresAt: 1000 + 14400_000,
			refresh: 'r',
			refreshUntil: null
		});
		expect(sent[0]!.url).toBe(TOKEN_URL.dropbox);
		expect(Object.fromEntries(sent[0]!.body)).toEqual({
			grant_type: 'authorization_code',
			code: 'c',
			redirect_uri: redirect,
			code_verifier: 'v',
			client_id: config.dropboxAppKey
		});
		expect(sent[0]!.body.has('client_secret')).toBe(false);
	});

	it('gives Microsoft’s refresh token its day from the sign-in', async () => {
		const { f, sent } = endpoint({ access_token: 'a', refresh_token: 'r' });
		const t = await exchangeCode('onedrive', config, { code: 'c', verifier: 'v', redirect }, f, 5);
		expect(t.refreshUntil).toBe(5 + ONEDRIVE_REFRESH_MS);
		expect(t.expiresAt).toBe(5 + 3600_000);
		expect(sent[0]!.url).toBe(TOKEN_URL.onedrive);
		expect(sent[0]!.body.get('scope')).toBe(ONEDRIVE_SCOPES);
		expect(sent[0]!.body.get('client_id')).toBe(config.onedriveClientId);
	});

	it('says a refused trade as the service said it', async () => {
		const { f } = endpoint({ error: 'invalid_grant', error_description: 'code expired' }, 400);
		await expect(
			exchangeCode('dropbox', config, { code: 'c', verifier: 'v', redirect }, f, 0)
		).rejects.toMatchObject({ why: 'quiet', message: 'code expired' });
		const bad = endpoint('not json', 500);
		await expect(
			exchangeCode('dropbox', config, { code: 'c', verifier: 'v', redirect }, bad.f, 0)
		).rejects.toMatchObject({ why: 'failed', message: 'the service answered 500' });
		const down = async () => {
			throw new TypeError('Failed to fetch');
		};
		await expect(
			exchangeCode('dropbox', config, { code: 'c', verifier: 'v', redirect }, down, 0)
		).rejects.toMatchObject({ why: 'failed' });
	});
});

describe('renewing with no window', () => {
	const dropbox: Token = { access: 'a', expiresAt: 100_000, refresh: 'r', refreshUntil: null };
	const onedrive: Token = { access: 'a', expiresAt: 100_000, refresh: 'r', refreshUntil: 500_000 };
	const google: Token = { access: 'a', expiresAt: 100_000, refresh: null, refreshUntil: null };

	it('renews Dropbox always, Microsoft within its day, Google never', () => {
		expect(renewsQuietly('dropbox', dropbox, 10_000_000)).toBe(true);
		expect(renewsQuietly('onedrive', onedrive, 400_000)).toBe(true);
		expect(renewsQuietly('onedrive', onedrive, 500_000)).toBe(false);
		expect(renewsQuietly('drive', google, 0)).toBe(false);
		expect(renewsQuietly('dropbox', { ...dropbox, refresh: null }, 0)).toBe(false);
	});

	it('renews a token a minute before it stops', () => {
		expect(stale(dropbox, 39_999)).toBe(false);
		expect(stale(dropbox, 40_000)).toBe(true);
	});

	it('keeps the refresh token and its day when the service sends no new one', async () => {
		const { f, sent } = endpoint({ access_token: 'b', expires_in: 60 });
		const t = await renew('onedrive', config, onedrive, f, 200_000);
		expect(t).toEqual({ access: 'b', expiresAt: 260_000, refresh: 'r', refreshUntil: 500_000 });
		expect(Object.fromEntries(sent[0]!.body)).toEqual({
			grant_type: 'refresh_token',
			refresh_token: 'r',
			client_id: config.onedriveClientId,
			scope: ONEDRIVE_SCOPES
		});
		const next = endpoint({ access_token: 'c', refresh_token: 'r2' });
		expect((await renew('dropbox', config, dropbox, next.f, 0)).refresh).toBe('r2');
		expect(next.sent[0]!.body.has('scope')).toBe(false);
	});

	it('refuses quietly where only a window could renew', async () => {
		const { f, sent } = endpoint({ access_token: 'x' });
		await expect(renew('drive', config, google, f, 0)).rejects.toMatchObject({ why: 'quiet' });
		await expect(renew('onedrive', config, onedrive, f, 600_000)).rejects.toMatchObject({
			why: 'quiet'
		});
		expect(sent).toHaveLength(0);
	});
});
