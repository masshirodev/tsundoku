import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fullPicture, pictureRoute } from '$lib/server/anime/pictures';
import { episodeFile } from '$lib/server/anime/streams';
import { coverOptions, readOption } from '$lib/server/covers';
import { getDb } from '$lib/server/db';
import { drawsFrames, edition, runsFfmpeg } from '$lib/server/edition';
import { manifest } from '$lib/server/pages/index';
import { isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import {
	bringFor,
	dropUpload,
	fetchPicture,
	keepPicture,
	receivePiece,
	seriesOwner,
	type Owner
} from '$lib/server/series-covers';
import { fromText } from '$lib/library/cover-pick';
import { kindFacts, type Kind } from '$lib/library/kinds';
import { tvAsks } from '$lib/server/library-file/view';
import { sourceNameOf } from '../../../../../series/[id]/edit/view.server';

/**
 * The cover picker's asks (doc/COVERS.md, "The four ways"). GET says what a way
 * has to choose from; POST brings one picture, which is kept and belongs to
 * nobody until the page's SAVE names it. Nothing here changes the series.
 * A hidden series with reveal off is a 404, whatever is asked of it.
 */
const ownerOf = (id: string, reveal: boolean): Owner =>
	seriesOwner(Number(id), reveal) ?? error(404, 'not found');
const ofOf = (v: string | null): number | null => (v ? Number(v) : null);

export const GET: RequestHandler = async ({ params, cookies, url }) => {
	seenSeriesOr404(params.id, isRevealed(cookies));
	const reveal = isRevealed(cookies);
	const { id } = ownerOf(params.id, reveal);
	const db = getDb();
	const of = ofOf(url.searchParams.get('of'));
	const way = url.searchParams.get('way');
	const headers = { 'cache-control': 'private, no-store' };
	const medium = kindFacts(
		(db.prepare(`SELECT kind FROM series WHERE id = ?`).get(id) as { kind: Kind }).kind
	).medium;

	if (way === 'has')
		return json(
			{ options: coverOptions(id, of, sourceNameOf(id)?.toUpperCase() ?? '') },
			{ headers }
		);

	if (way === 'page' && medium === 'pages') {
		type Row = { id: number; label: string; title: string; bytes: number; n: number; here: number };
		// An edition's page isn't one the book can wear, so no shadowed entry.
		const chapters = db
			.prepare(
				`SELECT id, label, title, bytes, page_count AS n, available AS here FROM entries
				WHERE series_id = ? AND shadowed = 0 AND (? IS NULL OR id = ?) ORDER BY position, id`
			)
			.all(id, of, of) as Row[];
		const asked = Number(url.searchParams.get('entry'));
		const one =
			chapters.find((c) => c.id === asked) ?? chapters.find((c) => c.here === 1) ?? chapters[0];
		// Its own count, read as the reader reads it: from its file, or from its source.
		const pages = one ? await manifest(one.id, reveal).catch(() => null) : null;
		return json(
			{
				chapters: chapters.map((c) => ({ id: c.id, label: c.label, title: c.title })),
				entry: one?.id ?? null,
				pages: pages?.pages.length ?? null,
				version: pages?.version ?? '',
				bytes: one?.bytes ?? 0
			},
			{ headers }
		);
	}

	if (way === 'frame' && medium === 'video') {
		const ffmpeg = runsFfmpeg(edition());
		// With no ffmpeg, a kept episode's frame is drawn here where the worker can
		// (doc/ANIME.md, "Episode pictures"); a streamed one's is never read for it.
		const draws = drawsFrames(edition());
		const episodes = db
			.prepare(
				`SELECT id, label, thumb_at AS at, thumb_url != '' AS own FROM entries
				WHERE series_id = ? AND shadowed = 0 ORDER BY position, id`
			)
			.all(id) as { id: number; label: string; at: number | null; own: number }[];
		return json(
			{
				episodes: episodes.map((e) => ({
					id: e.id,
					label: e.label,
					src: pictureRoute(e.id, e.at),
					can: ffmpeg || e.own === 1 || (draws && episodeFile(e.id) !== null)
				}))
			},
			{ headers }
		);
	}
	error(404, 'not found');
};

export const POST: RequestHandler = async ({ params, cookies, url, request }) => {
	seenSeriesOr404(params.id, isRevealed(cookies));
	if (tvAsks(request)) error(403, 'not on a TV');
	const reveal = isRevealed(cookies);
	const owner = ownerOf(params.id, reveal);
	const q = url.searchParams;
	const way = q.get('way');
	const refused = (why: string) => json({ state: 'refused', why });

	if (way === 'picture') {
		const piece = new Uint8Array(await request.arrayBuffer());
		return json(
			await receivePiece(
				owner,
				{
					token: q.get('token') || null,
					size: Number(q.get('size')),
					offset: Number(q.get('offset'))
				},
				piece
			)
		);
	}
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) error(400, 'nothing asked');

	if (way === 'address') return json(await fetchPicture(owner, String(body.address ?? '')));

	/** Kept, and brought for this series, or why not. */
	const keep = async (bytes: Uint8Array, from: string) => {
		const picture = await keepPicture(bytes);
		if (typeof picture === 'string') return refused(picture);
		bringFor(owner, picture.name, from);
		return json({ state: 'kept', picture });
	};
	if (way === 'has') {
		const of = typeof body.of === 'number' ? body.of : null;
		const one = await readOption(
			owner.id,
			of,
			String(body.key ?? ''),
			sourceNameOf(owner.id)?.toUpperCase() ?? ''
		);
		return one ? keep(one.bytes, one.from) : refused('silent');
	}
	if (way === 'frame') {
		const e = getDb()
			.prepare(`SELECT id, label FROM entries WHERE id = ? AND series_id = ?`)
			.get(Number(body.entry), owner.id) as { id: number; label: string } | undefined;
		if (!e) error(404, 'not found');
		const bytes = await fullPicture(e.id);
		return bytes ? keep(bytes, fromText('frame', e.label.toUpperCase())) : refused('silent');
	}
	error(400, 'no such way');
};

/** An upload the page gave up on. */
export const DELETE: RequestHandler = ({ url }) => {
	dropUpload(url.searchParams.get('token') ?? '');
	return new Response(null, { status: 204 });
};
