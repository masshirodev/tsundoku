import type { PageServerLoad } from './$types';
import { edition } from '$lib/server/edition';
import { isRevealed } from '$lib/server/prefs';
import { agentOf, saverOf, saveScreen } from '$lib/server/library-file/view';

/** SAVE THIS LIBRARY (doc/LIBRARY-FILE.md, "The screen"): what a file would hold now. */
export const load: PageServerLoad = ({ cookies, request }) => {
	const on = edition();
	const by = saverOf(on, agentOf(request));
	return { edition: on, ...saveScreen(on, isRevealed(cookies), by, new Date()) };
};
