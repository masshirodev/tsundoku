import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { episodeFile, episodeRow } from '$lib/server/anime/streams';
import {
	answerPlaylist,
	burnParam,
	dropCopies,
	holderParam,
	letGo,
	pictureParam,
	soundParam,
	trackParam
} from '$lib/server/anime/repack';
import { edition, runsFfmpeg } from '$lib/server/edition';

/**
 * A downloaded episode's audio track [n] as HLS (doc/ANIME.md, "A downloaded
 * copy always wins"): the playlist of a copy of the picture with that one
 * track, made when asked for; `?sound=aac` for the one whose sound is
 * encoded to AAC, for a device that cannot decode it, `?picture=<height>` for
 * the one whose picture is encoded to H.264 at that height, for a device that
 * cannot take the file's picture (doc/ANIME.md, "A picture the device cannot
 * take"), with `&burn=<n>` for one with picture-based subtitle track n
 * drawn into that picture (doc/ANIME.md, "A subtitle track drawn as
 * pictures"), and `?holder=` for the player's attach that holds it until it
 * lets go (DELETE). Only a
 * workstation runs ffmpeg: anywhere else this is a 404 before anything
 * starts. A hidden series' episode is a 404 with reveal off, as everywhere.
 */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	const n = trackParam(params.n);
	const sound = soundParam(url.searchParams.get('sound'));
	const holder = holderParam(url.searchParams.get('holder'));
	const picture = pictureParam(url.searchParams.get('picture'));
	const burn = burnParam(url.searchParams.get('burn'));
	if (
		!Number.isInteger(id) ||
		n === null ||
		sound === null ||
		holder === null ||
		picture === undefined ||
		burn === undefined
	)
		error(404, 'not found');
	if (!episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	if (!runsFfmpeg(edition())) error(404, 'not found');
	const path = episodeFile(id);
	if (!path) {
		await dropCopies(id);
		error(404, 'not found');
	}
	const res = await answerPlaylist(id, n, path, sound, holder, picture, burn);
	if (!res) error(404, 'not found');
	return res;
};

/**
 * The player let go of the copy it held (`?holder=`, with its `?sound=`,
 * `?picture=` and `?burn=`): it
 * left the episode, or attached something else. The copy stops once no
 * player holds it (`letGo`). The same guard as the playlist, and the holder
 * read by its pattern; an unknown one changes nothing and answers the same.
 */
export const DELETE: RequestHandler = async ({ params, cookies, url }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	const n = trackParam(params.n);
	const sound = soundParam(url.searchParams.get('sound'));
	const holder = holderParam(url.searchParams.get('holder'));
	const picture = pictureParam(url.searchParams.get('picture'));
	const burn = burnParam(url.searchParams.get('burn'));
	if (
		!Number.isInteger(id) ||
		n === null ||
		sound === null ||
		!holder ||
		picture === undefined ||
		burn === undefined
	)
		error(404, 'not found');
	if (!episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	if (!runsFfmpeg(edition())) error(404, 'not found');
	await letGo(id, n, sound, holder, picture, burn);
	return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
};
