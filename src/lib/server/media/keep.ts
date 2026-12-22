import {
	ALL_FORMATS,
	Conversion,
	Input,
	MkvOutputFormat,
	Output,
	StreamTarget,
	UrlSource,
	type StreamTargetChunk
} from 'mediabunny';
import { open, rename, rm } from 'node:fs/promises';
import {
	bestVariant,
	boundRange,
	likelyBytes,
	notYet,
	readPlaylist,
	totalOf,
	type Playlist
} from './playlist.ts';

/**
 * An episode kept with no ffmpeg (doc/ANIME.md, "Downloading", in a tab):
 * mediabunny copies its packets, never decoding them, from the source's video
 * into the MKV the library keeps in every edition. Imported only where no
 * ffmpeg runs, and only by `await import`, so the self-hosted server never
 * loads it.
 *
 * - **Nothing is asked whole.** Every request is a range of at most a slice,
 *   the engine port's own (`SLICE`), the video's and each segment's alike, so
 *   what the server worker holds is a slice and mediabunny's cache, never the
 *   episode.
 * - **The file is written from its start to its end**, as the tab's files are
 *   (web/fs-store.js: no write goes back). Matroska's writer goes back twice,
 *   into its first hundred bytes, to say the file's size and where its index
 *   is, and its length. So the head stays in memory, the rest goes to
 *   `<file>.body.partial`, and once the episode is whole the head and that are
 *   written into `<file>.partial`, renamed into place. The room asked is
 *   therefore twice the episode's (`ROOM_TIMES`).
 */

/** The most one request asks for: web/engine-port.js' VIDEO_SLICE. */
export const SLICE = 2 * 1024 * 1024;
/** mediabunny's cache: the distance between a file's sound and picture, measured on a faststart MP4. */
export const CACHE = 16 * 1024 * 1024;
/** What stays in memory to be written last: Matroska's header, the only part written twice. */
export const HEAD = 1024 * 1024;
/** The room an episode needs while it is made: the body, then the file made of it. */
export const ROOM_TIMES = 2;
/** Packets may move this far to be copied, never decoded: an Opus track's pre-skip. */
const SHIFT_S = 0.1;

/** Asks the server's own route of a video for a range: `serveMedia`, by its address. */
export type Ask = (route: string, range: string) => Promise<Response>;

/** Not kept in a tab yet, for a reason that no retry changes. */
export class NotKeptYet extends Error {}
/** Too big for the room left; [need] is what it asked. */
export class NoRoom extends Error {
	// A plain field, as in engine/client.ts: Node's type stripping loads no parameter property.
	readonly need: number;
	constructor(need: number) {
		super(`${need} bytes, past the room downloads may use`);
		this.need = need;
	}
}

/** The made-up origin mediabunny's addresses are on, so a playlist's relative ones resolve. */
const ORIGIN = 'http://tsundoku.invalid';

/**
 * A `fetch` for mediabunny that asks [ask] instead of the network, never for
 * more than a slice, and answers [seed] (the first slice, already asked) from
 * memory once.
 */
export function askingFetch(
	ask: Ask,
	seed: { route: string; range: string; res: Response } | null = null
): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
		const route = url.pathname + url.search;
		const range = boundRange(new Headers(init?.headers).get('range'), SLICE);
		if (seed && seed.route === route && seed.range === range) {
			const res = seed.res;
			seed = null;
			return res;
		}
		return ask(route, range);
	}) as typeof fetch;
}

/** What `keep` needs: where the episode is, how to ask for it, and where it goes. */
export type KeepJob = {
	/** The server's route of the video: a playlist or a whole file. */
	src: string;
	ask: Ask;
	/** The file's place; `<path>.partial` and `<path>.body.partial` are written beside. */
	path: string;
	/** Whether [need] bytes fit the room downloads may use. */
	fits: (need: number) => Promise<boolean>;
	/** The share done, 0 to 1. */
	progress?: (done: number) => void;
};

export type Kept = { bytes: number; seconds: number | null; video: boolean };

/** A body read whole if it is no longer than [cap], else null, the rest never read. */
async function capped(res: Response, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
	if (Number(res.headers.get('content-length')) > cap) {
		await res.body?.cancel().catch(() => {});
		return null;
	}
	const parts: Uint8Array[] = [];
	let got = 0;
	const reader = res.body?.getReader();
	for (;;) {
		const step = await reader?.read();
		if (!step || step.done) break;
		got += step.value.byteLength;
		if (got > cap) {
			await reader!.cancel().catch(() => {});
			return null;
		}
		parts.push(step.value);
	}
	const out = new Uint8Array(got);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.byteLength;
	}
	return out;
}

/** Reads what [src] is: a playlist and the route mediabunny is to read, or a file and its size. */
async function whatItIs(src: string, ask: Ask) {
	const first = await ask(src, boundRange(null, SLICE));
	if (!first.ok) throw new Error(`the video answered ${first.status}`);
	const type = first.headers.get('content-type') ?? '';
	const playlist = /mpegurl/i.test(type) ? readPlaylist(await first.text()) : null;
	if (!playlist) {
		if (first.status !== 206) {
			// A host that ignores Range sends the file whole, which is then held whole: only a small one.
			const whole = await capped(first, CACHE);
			if (!whole)
				throw new NotKeptYet('a host that sends a large video whole isn’t kept in a tab yet');
			const res = new Response(whole, {
				headers: { 'content-type': type, 'content-length': String(whole.byteLength) }
			});
			return {
				src,
				need: whole.byteLength,
				seed: { route: src, range: boundRange(null, SLICE), res }
			};
		}
		return {
			src,
			need: totalOf(first.headers.get('content-range')),
			seed: { route: src, range: boundRange(null, SLICE), res: first }
		};
	}
	let media: Playlist | null = playlist;
	let route = src;
	if (playlist.kind === 'master') {
		const why = notYet(playlist);
		if (why) throw new NotKeptYet(why);
		const best = bestVariant(playlist.variants);
		if (!best) throw new Error('the playlist names no video');
		route = new URL(best.uri, ORIGIN + src).pathname;
		const res = await ask(route, boundRange(null, SLICE));
		if (!res.ok) throw new Error(`the playlist answered ${res.status}`);
		media = readPlaylist(await res.text());
	}
	if (!media || media.kind !== 'media') throw new Error('the playlist names no segments');
	const why = notYet(media);
	if (why) throw new NotKeptYet(why);
	let firstBytes: number | null = null;
	if (media.segments.some((s) => s.length === null) && media.segments.length > 0) {
		const one = await ask(new URL(media.segments[0].uri, ORIGIN + route).pathname, 'bytes=0-0');
		await one.body?.cancel().catch(() => {});
		firstBytes = totalOf(one.headers.get('content-range'));
	}
	return { src: route, need: likelyBytes(media, firstBytes), seed: null };
}

/**
 * Where mediabunny's writes go: the head (the first `HEAD` bytes) in memory,
 * where Matroska's writer goes back to; everything past it to [body], in
 * order. A write that goes back past the head is refused: the file would be
 * wrong.
 */
async function headAndBody(body: string) {
	const head = new Uint8Array(HEAD);
	let headEnd = 0;
	let end = HEAD;
	const file = await open(body, 'w');
	const writable = new WritableStream<StreamTargetChunk>({
		async write({ data, position }) {
			let at = position;
			let bytes = data;
			if (at < HEAD) {
				const here = bytes.subarray(0, HEAD - at);
				head.set(here, at);
				headEnd = Math.max(headEnd, at + here.length);
				bytes = bytes.subarray(here.length);
				at += here.length;
			}
			if (bytes.length === 0) return;
			if (at !== end) throw new Error(`the file was written out of order, at ${at} of ${end}`);
			for (let done = 0; done < bytes.length;)
				done += (await file.write(bytes.subarray(done))).bytesWritten;
			end += bytes.length;
		}
	});
	return {
		writable,
		/** How long the file is: the head and the body. */
		size: () => (end > HEAD ? end : headEnd),
		close: () => file.close(),
		head: () => head.subarray(0, headEnd)
	};
}

/** Writes [head] and then [body]'s bytes into [to], a piece at a time. */
async function joinInto(to: string, head: Uint8Array, body: string, bodyBytes: number) {
	const out = await open(to, 'w');
	try {
		await out.write(head);
		if (bodyBytes > 0) {
			const from = await open(body, 'r');
			try {
				const piece = new Uint8Array(SLICE);
				for (let at = 0; at < bodyBytes;) {
					const { bytesRead } = await from.read(piece, 0, Math.min(SLICE, bodyBytes - at), at);
					if (bytesRead === 0) throw new Error('the episode’s body ended early');
					for (let done = 0; done < bytesRead;)
						done += (await out.write(piece.subarray(done, bytesRead))).bytesWritten;
					at += bytesRead;
				}
			} finally {
				await from.close();
			}
		}
	} finally {
		await out.close();
	}
}

/**
 * Keeps one episode: asks what it is, refuses it before a byte is written when
 * it would not fit (`NoRoom`) or isn't kept here yet (`NotKeptYet`), copies its
 * packets into an MKV, and renames it into place. Leaves no `.partial` behind
 * when it fails.
 */
export async function keep(job: KeepJob): Promise<Kept> {
	const it = await whatItIs(job.src, job.ask);
	if (it.need !== null && !(await job.fits(it.need * ROOM_TIMES)))
		throw new NoRoom(it.need * ROOM_TIMES);
	const partial = `${job.path}.partial`;
	const bodyPath = `${job.path}.body.partial`;
	const sink = await headAndBody(bodyPath);
	let input: Input | null = null;
	try {
		input = new Input({
			source: new UrlSource(ORIGIN + it.src, {
				fetchFn: askingFetch(job.ask, it.seed),
				maxCacheSize: CACHE,
				// A failure is the queue's try, not a loop of mediabunny's own.
				getRetryDelay: () => null
			}),
			formats: ALL_FORMATS
		});
		const output = new Output({
			format: new MkvOutputFormat(),
			target: new StreamTarget(sink.writable)
		});
		const conversion = await Conversion.init({
			input,
			output,
			copy: { mode: 'forced', shiftTolerance: SHIFT_S },
			showWarnings: false
		});
		if (!conversion.isValid || conversion.utilizedTracks.length === 0)
			throw new Error(
				`no track could be copied (${conversion.discardedTracks.map((d) => d.reason).join(', ')})`
			);
		const video = conversion.utilizedTracks.some((t) => t.isVideoTrack());
		if (job.progress) conversion.onProgress = (p) => job.progress!(p);
		await conversion.execute();
		const seconds = await input.computeDuration().catch(() => null);
		await sink.close();
		const size = sink.size();
		await joinInto(partial, sink.head(), bodyPath, Math.max(0, size - HEAD));
		await rm(bodyPath, { force: true });
		await rename(partial, job.path);
		return { bytes: size, seconds, video };
	} catch (e) {
		await sink.close().catch(() => {});
		await rm(bodyPath, { force: true }).catch(() => {});
		await rm(partial, { force: true }).catch(() => {});
		throw e;
	} finally {
		input?.dispose();
	}
}
