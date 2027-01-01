import { error, json } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { getHighlight } from '$lib/server/highlights';
import { copyName } from '$lib/library/highlights';
import {
	ExportError,
	exportFacts,
	makeMp4,
	type ExportFailure
} from '$lib/server/highlights/export';

/**
 * SAVE CLIP's MP4 (doc/HIGHLIGHTS.md, "The MP4"). Bare, what the sheet offers:
 * the clip's subtitle tracks as the file has them, then those kept beside it
 * (a tab's clip's), its default, whether this
 * ffmpeg makes H.264, the MKV's size, and the percent of an export of it under
 * way. `?burn=<track>` or `?burn=none` makes the file and answers it, named as
 * SAVE CLIP names the MKV. Hidden means hidden exactly as the copy is: a hidden
 * series' clip is the same 404 without reveal. Only a clip, only a track the
 * file has, and `private, no-cache` for the same reason as the copy.
 */

const STATUS: Record<ExportFailure, number> = {
	busy: 409,
	track: 400,
	encoder: 501,
	font: 500,
	file: 500,
	disk: 507,
	slow: 504,
	gone: 499
};

const failed = (e: unknown) => {
	if (!(e instanceof ExportError)) throw e;
	return json({ why: e.why }, { status: STATUS[e.why], headers: { 'cache-control': 'no-store' } });
};

export const GET: RequestHandler = async ({ params, cookies, url, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(404, 'not found');
	const h = getHighlight(id, isRevealed(cookies));
	if (!h || h.kind !== 'clip' || !h.copyPath) error(404, 'not found');
	const asked = url.searchParams.get('burn');
	if (asked === null) {
		try {
			return json(await exportFacts(h), { headers: { 'cache-control': 'private, no-cache' } });
		} catch (e) {
			return failed(e);
		}
	}
	if (asked !== 'none' && !/^\d{1,3}$/.test(asked)) return failed(new ExportError('track'));
	try {
		const made = await makeMp4(h, asked === 'none' ? null : Number(asked), request.signal);
		return new Response(Readable.toWeb(made.stream) as ReadableStream, {
			headers: {
				'content-type': 'video/mp4',
				'content-length': String(made.bytes),
				'cache-control': 'private, no-cache',
				'content-disposition': `attachment; filename="${copyName(h, 'mp4')}"`
			}
		});
	} catch (e) {
		return failed(e);
	}
};
