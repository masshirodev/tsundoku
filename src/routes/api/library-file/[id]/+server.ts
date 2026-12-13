import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { tvAsks } from '$lib/server/library-file/view';
import { savedNow } from '$lib/server/library-file/remind';
import { keepSaved } from '$lib/server/library-file/record';
import { progressOf, SAVE_ID, stop, taken } from '$lib/server/library-file/saves';
import { isRevealed } from '$lib/server/prefs';

/**
 * One save, by the id its page made (doc/LIBRARY-FILE.md, "Following a save"):
 * how far it is, CANCEL, and "I have the file", which writes what SETTINGS
 * says of the last one.
 *
 * The last two answer 204 whatever there was, so that a page whose reveal ran
 * out while the file was made learns nothing from them, and 404 is all a GET
 * says of a save it may not see.
 */
const asked = (request: Request, id: string) => {
	if (tvAsks(request)) error(403, 'the TV never saves');
	if (!SAVE_ID.test(id)) error(404, 'no such save');
};
const QUIET = { 'cache-control': 'no-store' };

/** `?got=`: the bytes the page has, which in a tab lets the next be made (saves.ts, `ahead`). */
export const GET: RequestHandler = ({ request, params, cookies, url }) => {
	asked(request, params.id);
	const got = Number(url.searchParams.get('got'));
	const save = progressOf(params.id, isRevealed(cookies), Number.isFinite(got) ? got : 0);
	if (!save) error(404, 'no such save');
	return json(save, { headers: QUIET });
};

export const DELETE: RequestHandler = ({ request, params }) => {
	asked(request, params.id);
	stop(params.id);
	return new Response(null, { status: 204, headers: QUIET });
};

/** `{ name, bytes }`: the name the file really got, and how much of it the page took. */
export const POST: RequestHandler = async ({ request, params }) => {
	asked(request, params.id);
	const body = (await request.json().catch(() => null)) as {
		name?: unknown;
		bytes?: unknown;
	} | null;
	if (typeof body?.name !== 'string' || typeof body.bytes !== 'number') error(400, 'not a file');
	const made = taken(params.id, body.bytes);
	if (made) {
		keepSaved(made, body.name, Date.now());
		savedNow();
	}
	return new Response(null, { status: 204, headers: QUIET });
};
