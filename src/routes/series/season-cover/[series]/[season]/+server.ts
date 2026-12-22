import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { readSeasonCover } from '$lib/server/covers';

/**
 * The cover kept for a season when it joined a merged show, for the sheets
 * behind the show's tile (doc/LIBRARY.md, "Grouped series"). Hidden means
 * hidden: 404 while reveal is off.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	const reveal = isRevealed(cookies);
	const { id } = seenSeriesOr404(params.series, reveal);
	const cover = await readSeasonCover(id, Number(params.season), reveal);
	if (!cover) error(404, 'not found');
	return new Response(new Uint8Array(cover.body), {
		headers: {
			'content-type': 'image/webp',
			'content-length': String(cover.body.length),
			'cache-control':
				url.searchParams.get('v') === cover.version
					? 'private, max-age=31536000, immutable'
					: 'private, no-cache'
		}
	});
};
