import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { showsToJoin } from '$lib/server/books';

/**
 * ADD TO A SHOW · N (doc/WORKS.md, "Adding a season to a show"): the merged
 * shows this series, with the others the selection holds, could join, the
 * closest title first. The GROUP sheet asks it when ONE SHOW is the answer,
 * from the library, `/search` and the series screen alike. Hidden shows are
 * listed only with reveal on, and a selection that could join none (one of
 * its series in a Work, already a show, not an anime) answers an empty list.
 */
export const POST: RequestHandler = async ({ params, request, cookies }) => {
	const id = Number(params.id);
	let ids: number[] = [];
	try {
		const body = (await request.json()) as { ids?: unknown };
		if (Array.isArray(body.ids))
			ids = body.ids
				.map(Number)
				.filter((n) => Number.isInteger(n) && n > 0)
				.slice(0, 1_000);
	} catch {
		return json([], { status: 400 });
	}
	if (!Number.isInteger(id) || id <= 0) return json([], { status: 400 });
	return json(showsToJoin([id, ...ids], isRevealed(cookies)));
};
