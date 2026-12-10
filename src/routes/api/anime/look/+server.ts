import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isIncognito } from '$lib/server/prefs';
import { setLook } from '$lib/server/anime/choices';

/**
 * The player's write of the subtitle look (doc/ANIME.md, "Subtitles"): the
 * whole look, the library's, not a series' (a series' track is
 * `series/[id]/choice`). Checked by the one rule the player and SETTINGS
 * share (`validLook`): a look with an unknown value, or a boxless line with
 * no edge, is refused. Incognito keeps nothing, as no choice is kept there:
 * KEEP IT is the one way a look made there reaches the workstation, and it
 * posts with `keep`, on purpose.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const body = (await request.json().catch(() => null)) as {
		look?: unknown;
		keep?: unknown;
	} | null;
	if (isIncognito(cookies) && body?.keep !== true) return json({ kept: false });
	const was = setLook(body?.look);
	if (was === false) error(400, 'not a look');
	return json({ kept: true });
};
