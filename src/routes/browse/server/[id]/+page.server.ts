import { error, isRedirect, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { serverParam, shownCatalog } from '$lib/server/opds/servers';
import { forgetServer } from '$lib/server/opds/client';
import { serverPage, troubleOf } from '$lib/server/opds/views';
import { hostPort, parseAddress } from '$lib/opds/address';

/**
 * A server's page in BROWSE (doc/OPDS.md, "A server reads as a source"):
 * HOME, the tabs its root offers, a feed of links or books walked with MORE ↓,
 * and its search when the catalog has one. A server away from home is not a
 * missing source: the page waits with TRY AGAIN, and nothing is marked gone.
 */
export const load: PageServerLoad = async ({ params, url, cookies }) => {
	const s = serverParam(params.id);
	if (!s) error(404, 'not found');
	const reveal = isRevealed(cookies);
	const pages = Math.min(20, Math.max(1, Number(url.searchParams.get('pages')) || 1));
	if (url.searchParams.has('again')) forgetServer(s.id);
	const head = {
		server: {
			id: s.id,
			name: s.name,
			where: (() => {
				const a = parseAddress(shownCatalog(s));
				return typeof a === 'string' ? '' : hostPort(a);
			})(),
			answeredAt: s.answeredAt
		},
		added: url.searchParams.get('added') === '1',
		q: url.searchParams.get('q') ?? '',
		now: Date.now()
	};
	try {
		const page = await serverPage(
			s,
			{
				tab: url.searchParams.get('tab'),
				feed: url.searchParams.get('feed'),
				q: url.searchParams.get('q'),
				pages,
				fromRow: url.searchParams.get('row') === '1'
			},
			reveal
		);
		if (page.seriesFeed)
			redirect(303, `/browse/server/${s.id}/series?feed=${encodeURIComponent(page.seriesFeed)}`);
		return { ...head, page, trouble: null };
	} catch (e) {
		if (isRedirect(e)) throw e;
		return { ...head, page: null, trouble: troubleOf(e) };
	}
};
