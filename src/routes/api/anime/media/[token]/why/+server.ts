import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hostFailureOf } from '$lib/server/anime/streams';

/**
 * Why a stream the player gave up on sent nothing (doc/ANIME.md, "Streams"):
 * `{ host: 'refused' | 'limit' | 'not-video' | null }`. A `<video>` and hls.js
 * say only that it failed, so the player asks here, from what the server kept
 * of the host's answer: asking the host again would spend one more request
 * on one that may be over its limit. Null is everything else, a token that
 * was forgotten included: the player then says what it always said.
 */
export const GET: RequestHandler = ({ params }) => {
	if (!/^[A-Za-z0-9_-]{32}$/.test(params.token)) error(404, 'not found');
	return json(
		{ host: hostFailureOf(params.token) },
		{ headers: { 'cache-control': 'private, no-store' } }
	);
};
