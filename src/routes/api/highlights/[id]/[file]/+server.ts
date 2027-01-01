import { error } from '@sveltejs/kit';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { copyFile, getHighlight, sidecarFiles } from '$lib/server/highlights';
import { copyName } from '$lib/library/highlights';
import { extname } from '$lib/server/fspath';
import { edition } from '$lib/server/edition';
import { byteRange } from '$lib/cache/policy';
import { ExportError, savedClip } from '$lib/server/highlights/export';

/**
 * A highlight's copy (doc/HIGHLIGHTS.md, "The copies"): `copy` is the
 * page's image or the clip's MKV, `still` a clip's first frame. `?save=1` is
 * SAVE IMAGE and SAVE CLIP: the same bytes, named by series,
 * chapter and page. Only files inside the highlights folder are served, and
 * hidden means hidden: a hidden series' copy is the same 404 without reveal.
 * A copy's bytes never change, but who may see them does (a series hidden
 * later, reveal turned off), so it is sent `private, no-cache`: the browser
 * keeps it and asks again each time, and the 404 then holds.
 *
 * A clip's MKV answers byte ranges (206, 416), as an episode's file does, since
 * `/highlights`' `<video>` asks for one to play and for another to seek. Where
 * a tab relays the answer (the web edition, and THIS PHONE, whose WebView runs
 * the same relay) nothing on the way waits for its reader, so an open range is
 * answered a slice at a time (`SLICE`), with the file's true length: the
 * browser asks again from where the slice ended. A page's image and a still
 * are small and never seeked: they answer whole, as before.
 *
 * `subtitle-<n>` is a tab's clip's nth subtitle sidecar, in the order kept
 * (`sidecarFiles`), as WebVTT for `/highlights`' `<track>`s: found by the
 * copy's name, beside it, so a clip made before they were served and one a
 * library file brought in have theirs too. It is served here, under the same
 * hidden rule and cache line as the copy, rather than by a route of its own.
 *
 * SAVE CLIP of a clip with sidecars hands over an MKV with them inside, the
 * one `<track>` default there the default here (`savedClip`): made whole, then
 * sent with its length and no ranges, since a range of it is not one of the
 * kept file. A clip with none is its kept file, byte for byte, ranges and all.
 */

const TYPES: Record<string, string> = {
	'.webp': 'image/webp',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.mkv': 'video/x-matroska',
	'.mp4': 'video/mp4'
};

/**
 * The most of a clip one answer carries where a tab relays it. The server
 * worker reads a body as fast as it comes and the service worker's stream has
 * no backpressure (doc/ANIME.md, "How a video travels"), so an open range
 * answered to the end would hold the rest of the clip in the tab's memory at
 * each play and each seek. The engine's videos are asked the same 2 MB at a
 * time (`VIDEO_SLICE`, web/engine-port.js), which a route does not import.
 */
const SLICE = 2 * 1024 * 1024;

/** Only a clip's MKV is played and seeked by a `<video>`. */
const RANGED = new Set(['.mkv']);

/** `subtitle-0` to `subtitle-31`, with no leading zero: one address per sidecar. */
const SUBTITLE = /^subtitle-(0|[1-9]\d?)$/;

export const GET: RequestHandler = async ({ params, cookies, url, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(404, 'not found');
	const subtitle = SUBTITLE.exec(params.file);
	if (params.file !== 'copy' && params.file !== 'still' && !subtitle) error(404, 'not found');
	const h = getHighlight(id, isRevealed(cookies));
	if (!h) error(404, 'not found');
	if (subtitle) {
		const n = Number(subtitle[1]);
		const file = h.kind === 'clip' && n < 32 ? sidecarFiles(copyFile(h.copyPath))[n] : undefined;
		if (!file) error(404, 'no subtitle');
		let vtt: string;
		try {
			vtt = readFileSync(file.path, 'utf8');
		} catch {
			error(404, 'no subtitle');
		}
		return new Response(vtt, {
			headers: { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'private, no-cache' }
		});
	}
	const path = copyFile(params.file === 'copy' ? h.copyPath : h.stillPath);
	if (!path || !existsSync(path)) error(404, 'no copy');
	if (params.file === 'copy' && h.kind === 'clip' && url.searchParams.get('save') === '1') {
		let saved: Awaited<ReturnType<typeof savedClip>>;
		try {
			saved = await savedClip(h, request.signal);
		} catch (e) {
			error(
				e instanceof ExportError && e.why === 'disk' ? 507 : 500,
				'the clip could not be saved with its subtitles'
			);
		}
		if (saved)
			return new Response(saved.body, {
				headers: {
					'content-type': TYPES['.mkv'],
					'content-length': String(saved.bytes),
					'cache-control': 'private, no-cache',
					'content-disposition': `attachment; filename="${copyName(h, 'mkv')}"`
				}
			});
	}
	const ext = extname(path).toLowerCase();
	const size = statSync(path).size;
	const headers: Record<string, string> = {
		'content-type': TYPES[ext] ?? 'application/octet-stream',
		// A copy never changes, but who may see it does: a highlight hidden
		// since must not keep showing from the browser's cache, so every use
		// asks again (and a 404 then says it is gone). A range's answer too.
		'cache-control': 'private, no-cache'
	};
	if (url.searchParams.get('save') === '1')
		headers['content-disposition'] = `attachment; filename="${copyName(h, ext.slice(1))}"`;
	const ranged = RANGED.has(ext);
	if (ranged) headers['accept-ranges'] = 'bytes';
	const asked = ranged ? request.headers.get('range') : null;
	// One range with a start or a suffix is answered; anything else (none, several,
	// another unit) is the whole file, as the episode's route does. `byteRange`
	// answers null for both "not one we answer" and "past the end", so the shape
	// is told apart first, and its null then means 416.
	const shape = /^bytes=(\d*)-(\d*)$/.exec(asked ?? '');
	if (!shape || (shape[1] === '' && shape[2] === '')) {
		headers['content-length'] = String(size);
		return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers });
	}
	const r = byteRange(asked, size);
	if (!r)
		return new Response(null, {
			status: 416,
			headers: {
				'cache-control': headers['cache-control'],
				'accept-ranges': 'bytes',
				'content-range': `bytes */${size}`
			}
		});
	const open = shape[1] !== '' && shape[2] === '';
	// A computer's Node stream waits for its reader, so there an open range runs to the end.
	const end = open && edition() !== 'self' ? Math.min(r.end, r.start + SLICE - 1) : r.end;
	headers['content-length'] = String(end - r.start + 1);
	headers['content-range'] = `bytes ${r.start}-${end}/${size}`;
	return new Response(
		Readable.toWeb(createReadStream(path, { start: r.start, end })) as ReadableStream,
		{ status: 206, headers }
	);
};
