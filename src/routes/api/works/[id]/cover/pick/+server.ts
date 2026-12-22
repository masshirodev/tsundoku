import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readCover } from '$lib/server/covers';
import { tvAsks } from '$lib/server/library-file/view';
import { isRevealed } from '$lib/server/prefs';
import { seenWorkOr404 } from '$lib/server/seen';
import {
	bringFor,
	dropUpload,
	fetchPicture,
	keepPicture,
	receivePiece
} from '$lib/server/series-covers';
import { workOwner, workParts } from '$lib/server/works';
import { fromText } from '$lib/library/cover-pick';
import { facePart } from '$lib/library/works';

/**
 * The cover picker's asks for a Work (doc/WORKS.md, "Its names and its cover"): a
 * series' own (`api/series/[id]/cover/pick`), less the ways a Work has no pages or
 * episodes for. ONE IT HAS is its parts' covers, as their tiles show them, and only
 * the parts this viewer may see: nothing counts or names another.
 */
const ownerOf = (id: string, reveal: boolean) =>
	workOwner(Number(id), reveal) ?? error(404, 'not found');

export const GET: RequestHandler = ({ params, cookies, url }) => {
	seenWorkOr404(params.id, isRevealed(cookies));
	const reveal = isRevealed(cookies);
	const { id } = ownerOf(params.id, reveal);
	if (url.searchParams.get('way') !== 'has') error(404, 'not found');
	const parts = workParts(id, reveal);
	const face = facePart(parts)?.seriesId;
	return json(
		{
			options: parts
				.filter((p) => p.cover !== null)
				.map((p) => ({
					key: String(p.seriesId),
					from: fromText('part', p.title),
					title: p.title,
					src: `/api/series/${p.seriesId}/cover?v=${p.cover}`,
					now: p.seriesId === face
				}))
		},
		{ headers: { 'cache-control': 'private, no-store' } }
	);
};

export const POST: RequestHandler = async ({ params, cookies, url, request }) => {
	seenWorkOr404(params.id, isRevealed(cookies));
	if (tvAsks(request)) error(403, 'not on a TV');
	const reveal = isRevealed(cookies);
	const owner = ownerOf(params.id, reveal);
	const q = url.searchParams;
	const way = q.get('way');
	if (way === 'picture')
		return json(
			await receivePiece(
				owner,
				{
					token: q.get('token') || null,
					size: Number(q.get('size')),
					offset: Number(q.get('offset'))
				},
				new Uint8Array(await request.arrayBuffer())
			)
		);
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) error(400, 'nothing asked');
	if (way === 'address') return json(await fetchPicture(owner, String(body.address ?? '')));
	if (way === 'has') {
		const part = workParts(owner.id, reveal).find((p) => String(p.seriesId) === body.key);
		const cover = part && (await readCover(part.seriesId, reveal));
		if (!part || !cover) return json({ state: 'refused', why: 'silent' });
		const picture = await keepPicture(cover.body);
		if (typeof picture === 'string') return json({ state: 'refused', why: picture });
		bringFor(owner, picture.name, fromText('part', part.title), {
			id: part.seriesId,
			made: part.addedAt
		});
		return json({ state: 'kept', picture });
	}
	error(400, 'no such way');
};

/** An upload the page gave up on. */
export const DELETE: RequestHandler = ({ url }) => {
	dropUpload(url.searchParams.get('token') ?? '');
	return new Response(null, { status: 204 });
};
