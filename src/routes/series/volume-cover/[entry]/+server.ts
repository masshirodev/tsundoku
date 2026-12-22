import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { readVolumeCover } from '$lib/server/covers';

/**
 * A volume's own cover, for its head in a grouped novel's contents
 * (doc/BOOKS.md, "A volume's cover"). The id is any entry of the volume: a
 * volume is its EPUB file, and every chapter in it shares the one cover, made
 * on first ask and kept by the file. Hidden means hidden: 404 while reveal is
 * off.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	const reveal = isRevealed(cookies);
	const { id } = seenEntryOr404(params.entry, reveal);
	const cover = await readVolumeCover(id, reveal);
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
