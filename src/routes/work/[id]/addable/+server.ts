import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { addableSeries } from '$lib/server/works';
import { seenWorkOr404 } from '$lib/server/seen';

/**
 * The + ADD A SERIES picker's own read (doc/WORKS.md). The Work screen's load
 * never carries the library: this answers one page, found as the library
 * search finds a name, when the sheet opens and again as the reader types. A
 * Work hidden with reveal off is the same 404 as one that does not exist.
 */
export const GET: RequestHandler = ({ params, url, cookies }) => {
	const reveal = isRevealed(cookies);
	const { id } = seenWorkOr404(params.id, reveal);
	const q = url.searchParams.get('q') ?? '';
	const offset = Number(url.searchParams.get('offset') ?? '0');
	// The sheet sends the page size it wants; `addableSeries` clamps it to
	// GRID_PAGE, and falls back to that same page when nothing is sent.
	const sendLimit = url.searchParams.get('limit');
	const limit = sendLimit === null ? undefined : Number(sendLimit);
	return json(addableSeries(id, reveal, { q, offset, limit }), {
		headers: { 'cache-control': 'private, no-store' }
	});
};
