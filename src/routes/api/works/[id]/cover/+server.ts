import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readWorkCover } from '$lib/server/covers';
import { isRevealed } from '$lib/server/prefs';
import { seenWorkOr404 } from '$lib/server/seen';

/**
 * A Work's own cover, for its tile (doc/WORKS.md, "Its names and its cover"). 404
 * for one with none chosen, for a hidden Work, and for a cover taken from a part
 * that is hidden, with reveal off: one answer for all of them.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	seenWorkOr404(params.id, isRevealed(cookies));
	const cover = await readWorkCover(Number(params.id), isRevealed(cookies));
	if (!cover) error(404, 'not found');
	return new Response(new Uint8Array(cover.body), {
		headers: {
			'content-type': 'image/webp',
			'content-length': String(cover.body.length),
			// Never kept as immutable: whether it may be seen changes with its part.
			'cache-control':
				url.searchParams.get('v') === cover.version ? 'private, max-age=300' : 'private, no-cache'
		}
	});
};
