import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { serverParam } from '$lib/server/opds/servers';
import { askServer } from '$lib/server/opds/client';
import { readCapped } from '$lib/server/net-guard';
import { imageType } from '$lib/server/engine/protocol';

/**
 * A cover or thumbnail on a server of the reader's own, for its BROWSE pages
 * (doc/OPDS.md, "Covers"): asked by tsundoku's server with the sign-in, so
 * the viewer's browser never holds it, and only of that server's own origin
 * (askServer refuses any other). The bytes say what the picture is.
 */
const MAX_BYTES = 20 * 1024 * 1024;

export const GET: RequestHandler = async ({ params, url }) => {
	const s = serverParam(params.server);
	const href = url.searchParams.get('href');
	if (!s || !href) error(404, 'not found');
	let res: Response;
	try {
		res = await askServer(s, href, { accept: 'image/avif,image/webp,image/*', timeoutMs: 15_000 });
	} catch {
		error(502, 'the server did not answer');
	}
	if (!res.ok) error(res.status === 404 ? 404 : 502, 'no picture');
	const body = await readCapped(res, MAX_BYTES);
	const type = imageType(body);
	if (!type) error(502, 'not a picture');
	return new Response(new Uint8Array(body), {
		headers: {
			'content-type': `image/${type === 'jpg' ? 'jpeg' : type}`,
			'cache-control': 'private, max-age=3600'
		}
	});
};
