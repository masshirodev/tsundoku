import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { episodeFile, episodeRow } from '$lib/server/anime/streams';
import { answerPlaylist, dropCopies, soundParam, trackParam } from '$lib/server/anime/repack';
import { edition, runsFfmpeg } from '$lib/server/edition';

/**
 * A downloaded episode's audio track [n] as HLS (doc/ANIME.md, "A downloaded
 * copy always wins"): the playlist of a copy of the picture with that one
 * track, made when asked for; `?sound=aac` for the one whose sound is
 * encoded to AAC, for a device that cannot decode it. Only a workstation runs
 * ffmpeg: anywhere else this is a 404 before anything starts. A hidden
 * series' episode is a 404 with reveal off, as everywhere.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	const n = trackParam(params.n);
	const sound = soundParam(url.searchParams.get('sound'));
	if (!Number.isInteger(id) || n === null || sound === null) error(404, 'not found');
	if (!episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	if (!runsFfmpeg(edition())) error(404, 'not found');
	const path = episodeFile(id);
	if (!path) {
		await dropCopies(id);
		error(404, 'not found');
	}
	const res = await answerPlaylist(id, n, path, sound);
	if (!res) error(404, 'not found');
	return res;
};
