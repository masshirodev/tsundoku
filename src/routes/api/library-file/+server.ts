import { error } from '@sveltejs/kit';
import { version } from '$app/environment';
import type { RequestHandler } from './$types';
import { highlightsArea } from '$lib/server/data-dirs';
import { getDb } from '$lib/server/db';
import { edition } from '$lib/server/edition';
import { fromTv } from '$lib/server/import/tv';
import { fileName, installName } from '$lib/server/library-file/name';
import { saveLibrary } from '$lib/server/library-file/write';
import { isRevealed } from '$lib/server/prefs';

/** Longer than anybody types, and short enough to derive a key from. */
const PASSWORD_MOST = 1_000;

/**
 * SAVE THIS LIBRARY's file (doc/LIBRARY-FILE.md, "The route"), made as it is
 * sent. The body is JSON, every field optional: `pictures` (on unless false),
 * `hidden` (true puts hidden series in, and only while reveal is on) and
 * `password`.
 *
 * A POST although nothing is written, because a password in an address is kept
 * in histories and logs.
 *
 * With reveal off, a body that asks for hidden series gets the same answer as
 * one that doesn't: nothing here says they exist, and no header holds a count.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	if (fromTv(request)) error(403, 'the TV never saves');
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== 'object' || body === null || Array.isArray(body)) error(400, 'not a choice');
	const asked = body as { pictures?: unknown; hidden?: unknown; password?: unknown };
	const password = asked.password ?? null;
	if (password !== null && (typeof password !== 'string' || password.length > PASSWORD_MOST))
		error(400, 'not a password');
	// A field left empty with the lock on is not a file without one.
	if (password === '') error(400, 'an empty password locks nothing');

	const now = new Date();
	const here = edition();
	const install = installName(here);
	const file = saveLibrary(getDb(), {
		mode: asked.hidden === true && isRevealed(cookies) ? 'all' : 'shown',
		pictures: asked.pictures !== false,
		password,
		area: highlightsArea(),
		by: { app: version, install, edition: here, savedAt: now.getTime() }
	});
	return new Response(file, {
		headers: {
			'content-type': 'application/octet-stream',
			'content-disposition': `attachment; filename="${fileName(install, now)}"`,
			'cache-control': 'no-store'
		}
	});
};
