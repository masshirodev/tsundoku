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
 * `?within=<ms>` is how long the player had been on the stream, so a refusal
 * from an earlier try isn't given for one that ended in silence. A length of
 * time, not a moment: the two clocks needn't agree.
 */
export const GET: RequestHandler = ({ params, url }) => {
	if (!/^[A-Za-z0-9_-]{32}$/.test(params.token)) error(404, 'not found');
	const within = Number(url.searchParams.get('within'));
	const since = within > 0 ? Date.now() - within : 0;
	return json(
		{ host: hostFailureOf(params.token, since) },
		{ headers: { 'cache-control': 'private, no-store' } }
	);
};
