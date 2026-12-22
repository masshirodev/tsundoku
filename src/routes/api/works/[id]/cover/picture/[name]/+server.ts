import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenWorkOr404 } from '$lib/server/seen';
import { pictureType, readPicture } from '$lib/server/series-covers';
import { mayUseForWork, workOwner } from '$lib/server/works';

/**
 * A picture chosen, or being chosen, as this Work's cover, whole: what the cut is
 * drawn over. Never one taken from a part that is hidden, with reveal off.
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	seenWorkOr404(params.id, isRevealed(cookies));
	const reveal = isRevealed(cookies);
	const owner = workOwner(Number(params.id), reveal);
	const bytes =
		owner && mayUseForWork(owner, params.name, reveal) ? await readPicture(params.name) : null;
	if (!bytes) error(404, 'not found');
	return new Response(new Uint8Array(bytes), {
		headers: {
			'content-type': pictureType(params.name),
			'content-length': String(bytes.length),
			'x-content-type-options': 'nosniff',
			'cache-control': 'private, no-cache'
		}
	});
};
