import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { episodeFile, episodeRow } from '$lib/server/anime/streams';
import { answerPiece, dropCopies, pieceName, trackParam } from '$lib/server/anime/repack';
import { edition, runsFfmpeg } from '$lib/server/edition';

/**
 * A piece of a downloaded episode's track copy (`../+server.ts`): its init
 * segment or a numbered piece, named by the file's version and the copy's
 * sound, the height its picture is encoded at where it is (and the subtitle
 * track drawn into it, where one is), and the holder of the player that
 * asked, whose hold each piece keeps, waited for while ffmpeg has not written
 * it. Every piece asks the guard, as the playlist does.
 */
export const GET: RequestHandler = async ({ params, cookies, request }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	const n = trackParam(params.n);
	// Read by a fixed pattern before any path is made: never joined as it came.
	const name = pieceName(params.piece);
	if (!Number.isInteger(id) || n === null || !name) error(404, 'not found');
	if (!episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	if (!runsFfmpeg(edition())) error(404, 'not found');
	const path = episodeFile(id);
	if (!path) {
		await dropCopies(id);
		error(404, 'not found');
	}
	const res = await answerPiece(id, n, name, path, request.signal);
	if (!res) error(404, 'not found');
	return res;
};
