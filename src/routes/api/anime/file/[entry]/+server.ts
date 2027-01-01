import { error } from '@sveltejs/kit';
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { episodeFile, episodeRow } from '$lib/server/anime/streams';
import { edition } from '$lib/server/edition';

/**
 * The most of an episode one answer to an open range carries where a tab
 * relays it. The server worker reads a body as fast as it comes and the
 * service worker's stream has no backpressure (doc/ANIME.md, "How a video
 * travels"), so an open range answered to the end would hold the rest of a
 * kept episode in the tab's memory at each play and each seek. The
 * highlights' copy route does the same, and the engine's videos are asked the
 * same 2 MB at a time (`VIDEO_SLICE`, web/engine-port.js), which a route does
 * not import.
 */
const SLICE = 2 * 1024 * 1024;

/**
 * A downloaded episode's file (doc/ANIME.md, "Downloading": a downloaded copy
 * always wins), with Range so the player seeks. A hidden series' episode is a
 * 404 with reveal off, as everywhere. In a tab and on THIS PHONE an open range
 * (`bytes=N-`, what a `<video>` asks to play and to seek) is answered with one
 * slice and the file's true length, and the browser asks again from where it
 * ended; on a computer it runs to the end, since a Node stream waits for its
 * reader. A bounded range (a device's one-byte version probe) and a suffix are
 * answered as asked in every edition.
 */
export const GET: RequestHandler = async ({ params, cookies, request }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	if (!Number.isInteger(id) || !episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	const path = episodeFile(id);
	if (!path) error(404, 'not found');
	const stat = statSync(path);
	const size = stat.size;
	const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
	const headers: Record<string, string> = {
		'content-type': 'video/x-matroska',
		'accept-ranges': 'bytes',
		'cache-control': 'private, max-age=3600',
		// The file's own version, its size and time, on every answer, a range's
		// included: a device that keeps the episode asks one byte of it to know
		// whether the file was downloaded again since (doc/ANIME.md, "Offline").
		etag: `"${size.toString(36)}-${Math.floor(stat.mtimeMs || 0).toString(36)}"`
	};
	if (stat.mtime instanceof Date && Number.isFinite(stat.mtime.getTime()))
		headers['last-modified'] = stat.mtime.toUTCString();
	if (!m || (m[1] === '' && m[2] === '')) {
		headers['content-length'] = String(size);
		return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers });
	}
	const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
	const asked = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
	const end =
		m[1] !== '' && m[2] === '' && edition() !== 'self' ? Math.min(asked, start + SLICE - 1) : asked;
	if (start >= size || start > end)
		return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
	headers['content-length'] = String(end - start + 1);
	headers['content-range'] = `bytes ${start}-${end}/${size}`;
	return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
		status: 206,
		headers
	});
};
