import { error } from '@sveltejs/kit';
import { version } from '$app/environment';
import type { RequestHandler } from './$types';
import { highlightsArea } from '$lib/server/data-dirs';
import { getDb } from '$lib/server/db';
import { edition } from '$lib/server/edition';
import { tvAsks } from '$lib/server/library-file/view';
import { fileName, installName } from '$lib/server/library-file/name';
import { follow, SAVE_ID, TooMany } from '$lib/server/library-file/saves';
import { saveLibrary, whatGoesIn, type SaveOptions } from '$lib/server/library-file/write';
import { isRevealed } from '$lib/server/prefs';

/** Longer than anybody types, and short enough to derive a key from. */
const PASSWORD_MOST = 1_000;

/** How much of a file is made past what the page has, where no network holds it back. */
const AHEAD = 8 * 1024 * 1024;

/**
 * SAVE THIS LIBRARY's file (doc/LIBRARY-FILE.md, "The route"), made as it is
 * sent. The body is JSON, every field optional: `pictures` (on unless false),
 * `hidden` (true puts hidden series in, and only while reveal is on) and
 * `password`. `follow`, a random id the page made, lets it ask how far the file
 * is, stop it, and say it has it ([id]/+server.ts). `model` is the phone's, for
 * the name, and taken from THIS PHONE's own page alone.
 *
 * A POST although nothing is written, because a password in an address is kept
 * in histories and logs.
 *
 * With reveal off, a body that asks for hidden series gets the same answer as
 * one that doesn't: nothing here says they exist, and no header holds a count.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	if (tvAsks(request)) error(403, 'the TV never saves');
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== 'object' || body === null || Array.isArray(body)) error(400, 'not a choice');
	const asked = body as Record<
		'pictures' | 'hidden' | 'password' | 'follow' | 'model',
		unknown | undefined
	>;
	const password = asked.password ?? null;
	if (password !== null && (typeof password !== 'string' || password.length > PASSWORD_MOST))
		error(400, 'not a password');
	// A field left empty with the lock on is not a file without one.
	if (password === '') error(400, 'an empty password locks nothing');

	const id = asked.follow ?? null;
	if (id !== null && (typeof id !== 'string' || !SAVE_ID.test(id))) error(400, 'not a save');

	const now = new Date();
	const here = edition();
	const install = installName(here, undefined, asked.model);
	const db = getDb();
	const opts: SaveOptions = {
		mode: asked.hidden === true && isRevealed(cookies) ? 'all' : 'shown',
		pictures: asked.pictures !== false,
		password,
		area: highlightsArea(),
		by: { app: version, install, edition: here, savedAt: now.getTime() }
	};
	let file: ReadableStream<Uint8Array>;
	if (id === null) file = saveLibrary(db, opts);
	else
		try {
			const holds = whatGoesIn(db, opts.mode);
			file = follow(
				id,
				{
					all: opts.mode === 'all',
					// Only ever said to a request with reveal on (record.ts).
					leftOut: opts.mode === 'shown' && whatGoesIn(db, 'all').hidden > 0,
					of: holds.series,
					ahead: here === 'self' ? undefined : AHEAD
				},
				(watch) => saveLibrary(db, { ...opts, watch })
			);
		} catch (e) {
			if (e instanceof TooMany) error(429, 'too many files at once');
			throw e;
		}
	return new Response(file, {
		headers: {
			'content-type': 'application/octet-stream',
			'content-disposition': `attachment; filename="${fileName(install, now)}"`,
			'cache-control': 'no-store'
		}
	});
};
