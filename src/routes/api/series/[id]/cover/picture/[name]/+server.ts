import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { mayUse, pictureType, readPicture, seriesOwner } from '$lib/server/series-covers';

/**
 * A picture chosen, or being chosen, as this series' cover, whole: what the cut
 * is drawn over (doc/COVERS.md, "Keeping a picture"). Given only where this
 * series names it or it was brought for it, so a name opens no other series',
 * and never a hidden one's with reveal off.
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	seenSeriesOr404(params.id, isRevealed(cookies));
	const owner = seriesOwner(Number(params.id), isRevealed(cookies));
	const bytes = owner && mayUse(owner, params.name) ? await readPicture(params.name) : null;
	if (!bytes) error(404, 'not found');
	return new Response(new Uint8Array(bytes), {
		headers: {
			'content-type': pictureType(params.name),
			'content-length': String(bytes.length),
			'x-content-type-options': 'nosniff',
			// The name is the content's, but whose it is can change: asked again each time.
			'cache-control': 'private, no-cache'
		}
	});
};
