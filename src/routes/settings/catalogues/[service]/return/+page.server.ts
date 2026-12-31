import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { publicSignInFinish, publicSignInStart } from '$lib/server/tracking';
import { SERVICES, type Service } from '$lib/library/tracking';
import { signinQuery } from '../../../settings-band';

/**
 * A sign-in with the build's public app (doc/TRACKING.md, "In the web
 * edition"): AniList's implicit grant, MAL's code grant with no secret. A page
 * of its own, beside the server's `[service]` route and not in it: AniList
 * answers in the address's fragment, which no server sees, and the web
 * edition answers every navigation with its shell, where only a page runs.
 *
 * What the sign-in keeps until its answer is a cookie, as the server's route
 * keeps its own: `<service>.<state>[.<verifier>]`. Its path is `/`, not this
 * route's: in the web edition the cookies a request carries are the leading
 * tab's `document.cookie` (web/cookies.js), which shows a tab only the cookies
 * whose path its own address is under, and the leading tab can be any tab.
 */
const COOKIE = 'tsundoku_oauth_public';

const serviceOf = (raw: string): Service => {
	if (!SERVICES.includes(raw as Service)) error(404, 'not found');
	return raw as Service;
};

/** `?start`: where to send the reader, with the state kept. Without it: the way back. */
export const load: PageServerLoad = ({ params, url, cookies }) => {
	const service = serviceOf(params.service);
	if (!url.searchParams.has('start')) return { service, to: null };
	const started = publicSignInStart(service, url.origin);
	if (!started) redirect(303, `/settings?${signinQuery({ signin: 'unconfigured', service })}`);
	cookies.set(COOKIE, `${service}.${started.keep}`, {
		path: '/',
		httpOnly: true,
		secure: url.protocol === 'https:',
		// The way back is a top-level GET from the catalogue: lax lets the cookie ride along.
		sameSite: 'lax',
		maxAge: 600
	});
	return { service, to: started.url };
};

export const actions: Actions = {
	/**
	 * The answer the page read from its address, checked against the state
	 * kept for it. The cookie goes whatever the answer: one sign-in, one answer.
	 */
	default: async ({ params, request, url, cookies }) => {
		const service = serviceOf(params.service);
		const form = await request.formData();
		const kept = cookies.get(COOKIE) ?? '';
		cookies.delete(COOKIE, { path: '/' });
		const field = (k: string) => String(form.get(k) ?? '');
		if (field('error')) return { outcome: 'refused' as const };
		// The cookie is `<service>.<state>[.<verifier>]`. A state kept for another
		// catalogue's sign-in is not this one's, however its state reads.
		const dot = kept.indexOf('.');
		if (dot < 0 || kept.slice(0, dot) !== service) return fail(400, { outcome: 'failed' as const });
		try {
			await publicSignInFinish(service, url.origin, {
				state: field('state'),
				kept: kept.slice(dot + 1),
				token: field('access_token') || undefined,
				expiresIn: Number(field('expires_in')) || undefined,
				code: field('code') || undefined
			});
		} catch (e) {
			console.error(`tsundoku: signing in to ${service} failed:`, (e as Error).message);
			return fail(400, { outcome: 'failed' as const });
		}
		return { outcome: 'ok' as const };
	}
};
