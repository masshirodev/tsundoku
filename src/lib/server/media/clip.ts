import {
	ALL_FORMATS,
	Conversion,
	EncodedPacketSink,
	Input,
	MkvOutputFormat,
	Output,
	StreamSource,
	StreamTarget,
	TextSubtitleSource
} from 'mediabunny';
import { open, rm } from 'node:fs/promises';
import { inputOf, whatItIs, type Ask } from './keep.ts';
import { HEAD, headAndBody, joinInto } from './write.ts';

export { NotKeptYet } from './keep.ts';

/**
 * A clip cut with no ffmpeg (doc/HIGHLIGHTS.md, "Clips", in a tab), from a
 * kept episode or from a stream: mediabunny copies the packets from the key
 * frame at or before MARK IN to MARK OUT into an MKV, never decoding them. A
 * stream is read as a tab keeps one (`keep.ts`): every ask a range of at most
 * a slice, from where the range starts to no further past its end than
 * mediabunny's cache reads ahead, never the whole episode. A copy can only start
 * on a key frame, so the clip begins up to a key frame's distance before MARK
 * IN (two seconds in the test videos), and says so: [Cut.start] is that
 * second. Imported only where no ffmpeg runs, and only by `await import`, so
 * the self-hosted server never loads it.
 *
 * Measured with mediabunny 1.66.7 on the web suite's videos, kept as a tab
 * keeps them (the notes of the work, and doc/HIGHLIGHTS.md): trimmed from the
 * key frame's own timestamp with no shift and the `shrink` boundary, the
 * picture starts at 0, the sound at the first frame of it that lies inside,
 * and the file's length is MARK OUT less the key frame's second, as mediabunny,
 * ffprobe and both browsers' `<video>` read it. Trimmed from MARK IN, the key
 * frame lands before zero; a shift tolerance moves the picture off zero; the
 * `expand` boundary starts the sound before it, and a browser counts that in
 * the length.
 */

/** mediabunny's read cache: a few pieces of the episode around what is copied, never the file. */
const READ_CACHE = 16 * 1024 * 1024;
/** The room a clip needs while it is made: the body, then the file made of it (`write.ts`). */
export const ROOM_TIMES = 2;

/** Too big for the room left; [need] is what it asked. */
export class NoRoom extends Error {
	readonly need: number;
	constructor(need: number) {
		super(`${need} bytes, past the room left`);
		this.need = need;
	}
}

/**
 * What a clip is cut from: the kept file, or a stream's route on the server
 * ([src], a whole file or a playlist), asked a slice at a time through [ask].
 * A master playlist is read at the variant nearest [height], the QUALITY on
 * the screen (`whatItIs`).
 */
export type Episode = { file: string } | { src: string; ask: Ask; height: number };

export type CutJob = Episode & {
	/** MARK IN and MARK OUT, in the episode's seconds. */
	from: number;
	to: number;
	/** The clip's part: written whole, then left for the lane to rename. `<path>.body.part` is written beside. */
	path: string;
	/** Whether [need] bytes fit the room left. */
	fits: (need: number) => Promise<boolean>;
	/**
	 * The share done, 0 to 1, and [at], the episode second every track has been
	 * copied to: where a copy that fails had got to.
	 */
	progress?: (done: number, at: number) => void;
};

export type Cut = {
	/** The clip's real start in the episode: the key frame's second. */
	start: number;
	end: number;
	bytes: number;
	width: number | null;
	height: number | null;
	/** The picture's codec as the library names it (`h264`, `vp9`), or null with none. */
	codec: string | null;
};

/** The kept file as mediabunny's input, read in pieces, never whole. */
async function fileInput(path: string): Promise<{ input: Input; size: number }> {
	const file = await open(path, 'r');
	const size = (await file.stat()).size;
	const input = new Input({
		formats: ALL_FORMATS,
		source: new StreamSource({
			getSize: () => size,
			async read(start, end) {
				const bytes = new Uint8Array(end - start);
				for (let got = 0; got < bytes.length;) {
					const { bytesRead } = await file.read(bytes, got, bytes.length - got, start + got);
					if (bytesRead === 0) throw new Error('the file ended before its length');
					got += bytesRead;
				}
				return bytes;
			},
			dispose: () => void file.close().catch(() => {}),
			maxCacheSize: READ_CACHE,
			prefetchProfile: 'fileSystem'
		})
	});
	return { input, size };
}

/**
 * The episode as mediabunny's input, and its size when it is known: a stream's
 * is what its host or its playlist says (`whatItIs`), and may not be.
 */
async function opened(ep: Episode): Promise<{ input: Input; size: number | null }> {
	if ('file' in ep) return fileInput(ep.file);
	const it = await whatItIs(ep.src, ep.ask, ep.height);
	return { input: inputOf(it, ep.ask), size: it.need };
}

/** mediabunny's codec names, as ffprobe's are on a computer's clip (`clipQuality`). */
const CODECS: Record<string, string> = { avc: 'h264', hevc: 'hevc' };

/**
 * The part a body is written to beside [path]: a clip's part ends in `.part`,
 * as the clip lane's sweep takes them (highlights/clips.ts).
 */
export const bodyOf = (path: string) => path.replace(/\.part$/, '') + '.body.part';

/** The second of the key frame at or before [at]: where a copy from [at] starts. */
async function keyOf(input: Input, at: number): Promise<number> {
	const video = await input.getPrimaryVideoTrack();
	if (!video) throw new Error('the episode has no picture');
	const key = await new EncodedPacketSink(video).getKeyPacket(at, { metadataOnly: true });
	return key ? key.timestamp : 0;
}

/** The episode's length by mediabunny, 0 when it can't say. */
const lengthOf = (input: Input) => input.computeDuration().catch(() => 0);

/**
 * Where a clip to [to] of an episode [length] long ends: an out point past the
 * episode's end is its end, the clip holds no more. One rule for the cut and
 * for the clip kept already that a second KEEP looks for (`keyBefore`).
 */
export const clipEnd = (to: number, length: number) => (length > 0 ? Math.min(to, length) : to);

/**
 * Where a clip of [ep] from [at] would start, the key frame's second, and how
 * long the episode is, for where it would end (`clipEnd`): both read as
 * `cutClip` reads them.
 */
export async function keyBefore(ep: Episode, at: number): Promise<{ key: number; length: number }> {
	const { input } = await opened(ep);
	try {
		return { key: await keyOf(input, at), length: await lengthOf(input) };
	} finally {
		input.dispose();
	}
}

/**
 * Cuts one clip: finds the key frame at or before MARK IN, refuses before a
 * byte is written when twice the clip's likely size would not fit (`NoRoom`;
 * a stream whose size no one says is asked nothing, as a tab's keep isn't),
 * copies the packets into [job.path]. A stream of a kind no tab reads is
 * `NotKeptYet`, before a byte is written. Leaves no part behind when it fails.
 */
export async function cutClip(job: CutJob): Promise<Cut> {
	const { input, size } = await opened(job);
	const body = bodyOf(job.path);
	let sink: Awaited<ReturnType<typeof headAndBody>> | null = null;
	try {
		const start = await keyOf(input, job.from);
		const video = (await input.getPrimaryVideoTrack())!;
		const length = await lengthOf(input);
		const end = clipEnd(job.to, length);
		// The file's bytes in proportion to the clip's share of it: its likely size.
		const likely =
			size === null ? null : length > 0 ? Math.ceil((size * (end - start)) / length) : size;
		if (likely !== null && !(await job.fits(likely * ROOM_TIMES)))
			throw new NoRoom(likely * ROOM_TIMES);
		sink = await headAndBody(body);
		const output = new Output({
			format: new MkvOutputFormat(),
			target: new StreamTarget(sink.writable)
		});
		const conversion = await Conversion.init({
			input,
			output,
			copy: { mode: 'forced', shiftTolerance: 0, boundaryPolicy: 'shrink' },
			trim: { start, end },
			showWarnings: false
		});
		if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.isVideoTrack()))
			throw new Error(
				`the picture could not be copied (${conversion.discardedTracks.map((d) => d.reason).join(', ')})`
			);
		// mediabunny's processed time counts from the trim's start, the key frame.
		if (job.progress) conversion.onProgress = (p, t) => job.progress!(p, start + t);
		await conversion.execute();
		await sink.close();
		const bytes = sink.size();
		await joinInto(job.path, sink.head(), body, Math.max(0, bytes - HEAD));
		await rm(body, { force: true });
		const codec = video.codec;
		return {
			start,
			end,
			bytes,
			width: video.displayWidth || null,
			height: video.displayHeight || null,
			codec: codec ? (CODECS[codec] ?? codec) : null
		};
	} catch (e) {
		await sink?.close().catch(() => {});
		await rm(body, { force: true }).catch(() => {});
		await rm(job.path, { force: true }).catch(() => {});
		throw e;
	} finally {
		input.dispose();
	}
}

/**
 * A subtitle SAVE CLIP carries inside the MKV: its WebVTT, its language as
 * ISO 639-2 (mediabunny takes no other), its label for a player's menu, and
 * whether it is the default.
 */
export type SavedTrack = { vtt: string; language: string; name: string; default: boolean };

/**
 * SAVE CLIP's MKV in a tab: the kept clip's packets copied as they are, never
 * decoded, into [job.path] with each of [job.tracks] beside them as a
 * subtitle track, in the order given. Matroska reads a track with no
 * `FlagDefault` as the default, and mediabunny writes the flag only for
 * `default: false`, so every track but the default says so. The copy's
 * tracks are added first, by the composable conversion, so the file's own
 * picture and sound keep their places and the subtitles follow. Refuses
 * before a byte when twice the clip would not fit, as a cut does; leaves no
 * part behind when it fails. Each track's cues must start in order, as a
 * muxer takes them, and there must be one at least: mediabunny writes no
 * track it was given no cue for.
 *
 * mediabunny 1.66.7 writes subtitles only as WebVTT, `S_TEXT/WEBVTT`, which
 * ffmpeg (n9.0.2) does not read, nor the players built on it; the tracks are
 * then made SubRip, as a computer's clip writes them, by `asSubRip`.
 */
export async function withSubtitles(job: {
	file: string;
	path: string;
	tracks: SavedTrack[];
	fits: (need: number) => Promise<boolean>;
}): Promise<{ bytes: number }> {
	const { input, size } = await fileInput(job.file);
	const body = bodyOf(job.path);
	let sink: Awaited<ReturnType<typeof headAndBody>> | null = null;
	try {
		if (!(await job.fits(size * ROOM_TIMES))) throw new NoRoom(size * ROOM_TIMES);
		sink = await headAndBody(body);
		const output = new Output({
			format: new MkvOutputFormat(),
			target: new StreamTarget(sink.writable)
		});
		const conversion = await Conversion.init({
			input,
			output,
			composable: true,
			copy: { mode: 'forced' },
			showWarnings: false
		});
		if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.isVideoTrack()))
			throw new Error(
				`the picture could not be copied (${conversion.discardedTracks.map((d) => d.reason).join(', ')})`
			);
		const sources = job.tracks.map((t) => {
			const source = new TextSubtitleSource('webvtt');
			output.addSubtitleTrack(source, {
				languageCode: t.language,
				name: t.name,
				disposition: { default: t.default }
			});
			return source;
		});
		// A composable conversion starts and finalizes nothing itself.
		await output.start();
		// Each track whole, then closed, before the copy: a muxer that interleaves by
		// timestamp holds the picture back for a track still open.
		for (const [i, source] of sources.entries()) {
			await source.add(job.tracks[i].vtt);
			source.close();
		}
		await conversion.execute();
		await output.finalize();
		await sink.close();
		const bytes = sink.size();
		const head = sink.head();
		if (asSubRip(head) !== job.tracks.length)
			throw new Error('the subtitles could not be written as SubRip');
		await joinInto(job.path, head, body, Math.max(0, bytes - HEAD));
		await rm(body, { force: true });
		return { bytes };
	} catch (e) {
		await sink?.close().catch(() => {});
		await rm(body, { force: true }).catch(() => {});
		await rm(job.path, { force: true }).catch(() => {});
		throw e;
	} finally {
		input.dispose();
	}
}

/** The Matroska elements `asSubRip` walks to, by their EBML IDs. */
const EBML = {
	segment: 0x18538067,
	tracks: 0x1654ae6b,
	trackEntry: 0xae,
	cluster: 0x1f43b675,
	codecId: 0x86,
	codecPrivate: 0x63a2,
	void: 0xec
};

/** An EBML variable-length number at [at]: an ID keeps its marker bit, a size does not. */
function vint(b: Uint8Array, at: number, id: boolean): { value: number; length: number } | null {
	const first = b[at];
	if (first === undefined || first === 0) return null;
	const length = Math.clz32(first) - 23;
	if (at + length > b.length) return null;
	let value = id ? first : first & (0xff >> length);
	for (let i = 1; i < length; i++) value = value * 256 + b[at + i];
	return { value, length };
}

/** [value] as an EBML size of exactly [width] bytes at [at]. */
function putSize(b: Uint8Array, at: number, value: number, width: number): void {
	for (let i = width - 1, v = value; i >= 0; i--, v = Math.floor(v / 256)) b[at + i] = v & 0xff;
	b[at] |= 0x80 >> (width - 1);
}

/** [from] to [to] made one Void element, which every reader skips: the bytes keep their places. */
function voidOut(b: Uint8Array, from: number, to: number): void {
	const total = to - from;
	for (let width = 1; width <= 8; width++) {
		const payload = total - 1 - width;
		if (payload < 0 || payload >= 2 ** (7 * width) - 1) continue;
		b.fill(0, from, to);
		b[from] = EBML.void;
		putSize(b, from + 1, payload, width);
		return;
	}
	throw new Error(`no Void element is ${total} bytes long`);
}

/** The elements between [from] and [to]: each one's ID, where it starts, and its data. One of unknown size runs to [to]. */
function* elements(b: Uint8Array, from: number, to: number) {
	for (let at = from; at < to;) {
		const id = vint(b, at, true);
		const size = id && vint(b, at + id.length, false);
		if (!id || !size) return;
		const data = at + id.length + size.length;
		const unknown = size.value === 2 ** (7 * size.length) - 1;
		const end = unknown ? to : Math.min(to, data + size.value);
		yield { id: id.value, at, data, end };
		at = end;
	}
}

/**
 * Makes every WebVTT subtitle track in an MKV's [head] a SubRip one, in
 * place, and answers how many it made: its `CodecID` `S_TEXT/WEBVTT` becomes
 * `S_TEXT/UTF8` and a Void of the two bytes left, and its `CodecPrivate` (the
 * WebVTT header, which SubRip has none of) a Void of the same length, so no
 * byte after them moves and the sizes, the seek head and the cues still
 * hold. A block of either is the cue's text alone, with its time in the
 * block, so the blocks stay as they are. The tracks are in the head: mediabunny
 * writes them before the first cluster.
 */
export function asSubRip(head: Uint8Array): number {
	const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
	let made = 0;
	for (const top of elements(head, 0, head.length)) {
		if (top.id !== EBML.segment) continue;
		for (const part of elements(head, top.data, top.end)) {
			if (part.id === EBML.cluster) return made;
			if (part.id !== EBML.tracks) continue;
			for (const entry of elements(head, part.data, part.end)) {
				if (entry.id !== EBML.trackEntry) continue;
				const kids = [...elements(head, entry.data, entry.end)];
				const codec = kids.find((k) => k.id === EBML.codecId);
				if (!codec || ascii(codec.data, codec.end) !== 'S_TEXT/WEBVTT') continue;
				const srt = 'S_TEXT/UTF8';
				putSize(head, codec.at + 1, srt.length, codec.data - codec.at - 1);
				for (let i = 0; i < srt.length; i++) head[codec.data + i] = srt.charCodeAt(i);
				voidOut(head, codec.data + srt.length, codec.end);
				const secret = kids.find((k) => k.id === EBML.codecPrivate);
				if (secret) voidOut(head, secret.at, secret.end);
				made++;
			}
		}
	}
	return made;
}
