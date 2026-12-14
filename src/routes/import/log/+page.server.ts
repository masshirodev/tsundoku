import { version } from '$app/environment';
import type { PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { importLog } from '$lib/server/import/log';

/** The IMPORT LOG: every import and scan, newest first. */
export const load: PageServerLoad = ({ cookies }) => ({
	// What NEWER is newer than.
	version,
	entries: importLog(isRevealed(cookies)),
	now: Date.now()
});
