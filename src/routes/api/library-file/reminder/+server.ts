import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { edition } from '$lib/server/edition';
import { tvAsks } from '$lib/server/library-file/view';
import { reminds } from '$lib/library-file/reminder';
import { ACTS, type Act } from '$lib/server/library-file/remind';

/** `{ act }`: ✕ on the reminder to save, STOP REMINDING, and REMIND ME (doc/LIBRARY-FILE.md). */
export const POST: RequestHandler = async ({ request }) => {
	if (!reminds(edition(), tvAsks(request))) error(404, 'no reminder here');
	const { act } = ((await request.json().catch(() => null)) ?? {}) as { act?: unknown };
	if (typeof act !== 'string' || !Object.hasOwn(ACTS, act)) error(400, 'not an answer');
	ACTS[act as Act](Date.now());
	return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
};
