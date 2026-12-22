import { error, json } from '@sveltejs/kit';
import { kindFacts, type Kind } from '$lib/library/kinds';
import type { RequestHandler } from './$types';
import { isIncognito, isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { WHATS, choose, cleanChoice, type What } from '$lib/server/anime/choices';

/**
 * A choice made in the player's sheet (doc/ANIME.md, "The player"): the series'
 * audio or subtitle track, kept on the server so SETTINGS can list the series
 * that differ. How the subtitles look is the library's, not a series'
 * (`api/anime/look`). Incognito keeps nothing.
 */
export const POST: RequestHandler = async ({ params, request, cookies }) => {
	const { id, kind } = seenSeriesOr404(params.id, isRevealed(cookies));
	// Only a video's series has tracks to choose: another kind is the same 404.
	if (kindFacts(kind as Kind).medium !== 'video') error(404, 'not found');
	const body = (await request.json().catch(() => null)) as { what?: unknown; v?: unknown } | null;
	const what = body?.what as What;
	if (!WHATS.includes(what)) error(400, 'which choice');
	const v = cleanChoice(what, body?.v);
	if (v === undefined) error(400, 'not a choice');
	if (isIncognito(cookies)) return json({ kept: false });
	choose(id, what, v);
	return json({ kept: true });
};
