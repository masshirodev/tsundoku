import type { PageServerLoad } from './$types';
import { CHUNK_BYTES } from '$lib/server/import/backup';
import { edition } from '$lib/server/edition';
import { TV_REFUSAL } from '$lib/server/import/tv';
import { tvAsks } from '$lib/server/library-file/view';
import { version } from '$app/environment';

/**
 * OPEN A FILE's pick screen. On a TV it is the TV's refusal instead: the
 * TV never imports.
 */
export const load: PageServerLoad = ({ request }) => ({
	chunk: CHUNK_BYTES,
	version,
	// Where the file goes, in words: a computer, this browser, this phone.
	edition: edition(),
	tv: tvAsks(request) ? TV_REFUSAL : null
});
