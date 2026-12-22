import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { optionTile } from '$lib/server/covers';
import { isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { pictureHead } from '$lib/library/picture-bytes';
import { seriesOwner } from '$lib/server/series-covers';

/**
 * One of the covers a series has, as the tile it would be (doc/COVERS.md, "The
 * four ways"): asked for only by the picker's cells, so a site is asked only
 * once the picker is open there. One that doesn't come is a 404, and its cell
 * says so.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	seenSeriesOr404(params.id, isRevealed(cookies));
	if (!seriesOwner(Number(params.id), isRevealed(cookies))) error(404, 'not found');
	const of = url.searchParams.get('of');
	const tile = await optionTile(Number(params.id), of ? Number(of) : null, params.key);
	if (!tile) error(404, 'not found');
	return new Response(new Uint8Array(tile), {
		headers: {
			'content-type': `image/${pictureHead(tile)?.type ?? 'webp'}`,
			'x-content-type-options': 'nosniff',
			'cache-control': 'private, max-age=300'
		}
	});
};
