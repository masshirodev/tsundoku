import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isHttpError } from '@sveltejs/kit';
import { loopbackMux, type LoopbackMux, type MuxTrack } from './helpers/loopback-mux';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-anime-repack-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
// The copies' pieces go under the data folder's own `repack/`.
process.env.TSUNDOKU_HOME = join(work, 'home');
const REPACK = join(work, 'home', 'repack');

/** The edition each case runs as: a computer's, but for the cases in a tab. */
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

/**
 * A downloaded episode's audio tracks (doc/ANIME.md, "A downloaded copy
 * always wins"): listed with the file's answer, and each track but the
 * first played from a copy the workstation makes when asked (repack.ts),
 * with the real ffmpeg on files a download's own arguments made (`muxArgs`,
 * its inputs served over loopback as a download's are: `loopbackMux`, in
 * tests/helpers/). Every child is judged by its pid, never a pattern: the
 * owner's install runs its own.
 */
const { getDb } = await import('$lib/server/db');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const streams = await import('$lib/server/anime/streams');
const repack = await import('$lib/server/anime/repack');
const convert = await import('$lib/server/anime/convert');
const playlistRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/+server');
const pieceRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/[piece]/+server');
const subtitleRoute = await import('../src/routes/api/anime/file/[entry]/subtitle/[n]/+server');

const parts = join(work, 'parts');
const show = join(library, 'Anime', 'Made Up Show');
const secretShow = join(library, 'Anime', 'A Hidden Show');
const tools = join(work, 'tools');

const ffmpeg = (...args: string[]) =>
	execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);

/** A tone of [hz], [channels] wide, as Opus in WebM. */
const tone = (name: string, hz: number, channels = 1) =>
	ffmpeg(
		...['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=30`],
		...['-ac', String(channels), '-c:a', 'libopus', join(parts, name)]
	);
/** A tone of [hz] as a track a browser may not decode: AC-3, or FLAC [channels] wide, in Matroska audio. */
const track = (name: string, hz: number, codec: 'ac3' | 'flac', channels = 2) =>
	ffmpeg(
		...['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=30`],
		...['-ac', String(channels), '-c:a', codec, join(parts, name)]
	);
/** 30 s of VP9 at 12 fps, a key frame every 2 s, or only where [keys] says. */
const picture = (name: string, keys?: string) =>
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=30'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k'],
		...(keys ? ['-g', '1000', '-keyint_min', '1', '-force_key_frames', keys] : ['-g', '24']),
		join(parts, name)
	);

let site: LoopbackMux;
/** An MKV as a download writes it: muxArgs' own arguments, its inputs over loopback. */
const mux = (out: string, video: string, audio: MuxTrack[]) =>
	site.mux(out, { video, audio, title: 'Made up' });

const db = getDb();
const root = ensureNamedRoot(db, 'Anime', join(library, 'Anime'), false);
const series = (title: string, path: string, hidden: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, path) VALUES (?, ?, 'anime', 0, ?, ?, 'AnimePahe', ?)`
			)
			.run(root, title, `aniyomi:7000:/show/${title.length}`, hidden, path).lastInsertRowid
	);
const shown = series('Made Up Show', show, 0);
const secret = series('A Hidden Show', secretShow, 1);
let made = 0;
const episode = (s: number, file: string) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available, file) VALUES (?, ?, ?, '', 0, ?, 1, ?, 1, ?)`
			)
			.run(s, ++made, `Ep. ${made}`, `/ep/${s}/${made}`, made, file).lastInsertRowid
	);
const two = episode(shown, 'two.mkv');
const one = episode(shown, 'one.mkv');
const none = episode(shown, 'none.mkv');
const uneven = episode(shown, 'uneven.mkv');
const three = episode(shown, 'three.mkv');
const hidden = episode(secret, 'two.mkv');
/** AC-3 then Opus: the sound a browser cannot decode first, one it can second. */
const ac3Opus = episode(shown, 'ac3-opus.mkv');
const ac3One = episode(shown, 'ac3.mkv');
/** Opus, then FLAC in 7.1: more channels than a plain copy carries. */
const wide = episode(shown, 'wide.mkv');
/** H.264 and AAC in MP4, as a file brought into the library is. */
const avc = episode(shown, 'avc.mp4');
/** 120 s at 23.976 fps, AC-3 then Opus: a picture whose converted copy restarts far from its start. */
const long = episode(shown, 'long.mkv');
/** 1280x720, JA and EN: a file with a lower quality, 480. */
const hd = episode(shown, 'hd.mkv');
/** 320x180: the bottom of the ladder, no lower quality. */
const small = episode(shown, 'small.mkv');
/** HEVC Main 10 tagged PQ (HDR10), one track: tone-mapped in its converted copy. */
const hdr = episode(shown, 'hdr.mkv');
/** 320x240, one track, an SRT subtitle track then a PGS one: a track drawn as pictures. */
const pgs = episode(shown, 'pgs.mkv');
/**
 * 60 s at 24 fps, a key frame every 10.417 s (0, 10.4, 20.8, 31.3, 41.7, 52.1),
 * off the 4 s grid as a release's usually are, and an Opus track the copy
 * carries as it is: a far run's seek lands seconds before its cut.
 */
const offGrid = episode(shown, 'off-grid.mkv');
/** The same at 12 fps, a key frame every 125 frames (10.417 s): an encoder's reorder delay doubles in time. */
const offGrid12 = episode(shown, 'off-grid-12.mkv');
/**
 * H.264 with B-frames and two AAC tracks, made as one MPEG-TS whose picture
 * starts 0.5 s after its sound (0.523 s, with the AAC encoder's priming), and
 * muxed as a download muxes one input. One key frame is forced at 4.273 s on
 * the file's clock, which is 3.75 s on the picture's: whether a piece is cut
 * there says which of the two ffmpeg counts its 4 s from.
 */
const late = episode(shown, 'late.mkv');

/** The box the PGS track draws, and the spot read in it: green, opaque. */
const BOX = { x: 40, y: 160, w: 240, h: 40 };
/**
 * A PGS (`.sup`) stream written by hand, as no ffmpeg encodes one: [BOX] in
 * one opaque green, shown over each [on, off) span of seconds on a [W]x[H]
 * canvas. Each display set is its segments, PCS, WDS, PDS, ODS and END; one
 * with an empty PCS clears it.
 */
function sup(W: number, H: number, spans: [number, number][]): Buffer {
	const seg = (at: number, kind: number, body: Buffer) => {
		const head = Buffer.alloc(13);
		const t = Math.round(at * 90000);
		head.write('PG', 0, 'latin1');
		head.writeUInt32BE(t, 2);
		head.writeUInt32BE(t, 6);
		head.writeUInt8(kind, 10);
		head.writeUInt16BE(body.length, 11);
		return Buffer.concat([head, body]);
	};
	const u16 = (...v: number[]) => Buffer.from(v.flatMap((n) => [n >> 8, n & 255]));
	const window = Buffer.concat([Buffer.from([1, 0]), u16(BOX.x, BOX.y, BOX.w, BOX.h)]);
	let n = 0;
	const clear = (at: number) => [
		seg(
			at,
			0x16,
			Buffer.concat([u16(W, H), Buffer.from([0x10]), u16(n++), Buffer.from([0, 0, 0, 0])])
		),
		seg(at, 0x17, window),
		seg(at, 0x80, Buffer.alloc(0))
	];
	// An empty display set at 0: an input's clock starts at its first time,
	// and without it the first one shown would move to 0 (measured).
	const out: Buffer[] = clear(0);
	for (const [on, off] of spans) {
		// Shown: one object at the box's corner, from palette 0.
		const pcs = Buffer.concat([
			u16(W, H),
			Buffer.from([0x10]),
			u16(n++),
			Buffer.from([0x80, 0, 0, 1]),
			u16(0),
			Buffer.from([0, 0]),
			u16(BOX.x, BOX.y)
		]);
		// Palette entry 1: Y 145, Cr 34, Cb 54, opaque, a pure green.
		const pds = Buffer.from([0, 0, 1, 145, 34, 54, 255]);
		// Each line one run of colour 1, BOX.w long, then its end.
		const line = Buffer.concat([Buffer.from([0]), u16(0xc000 | BOX.w), Buffer.from([1, 0, 0])]);
		const data = Buffer.concat(Array.from({ length: BOX.h }, () => line));
		const size = data.length + 4;
		const ods = Buffer.concat([
			u16(0),
			Buffer.from([0, 0xc0, (size >> 16) & 255, (size >> 8) & 255, size & 255]),
			u16(BOX.w, BOX.h),
			data
		]);
		out.push(
			seg(on, 0x16, pcs),
			seg(on, 0x17, window),
			seg(on, 0x14, pds),
			seg(on, 0x15, ods),
			seg(on, 0x80, Buffer.alloc(0))
		);
		out.push(...clear(off));
	}
	return Buffer.concat(out);
}

/** The colour at ([x], [y]) of the frame at [t] seconds of [file], as RGB. */
const pixelAt = (file: string, t: number, x: number, y: number) => [
	...execFileSync('ffmpeg', [
		...['-nostdin', '-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1'],
		// In RGB before the crop: a 1x1 crop of 4:2:0 rounds to nothing.
		...['-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
	])
];

/** Waits on ffmpeg's own pace: `-re` reads the file as fast as it plays. */
const SLOW = join(tools, 'slow-ffmpeg');
/** ffprobe, each run written down in `PROBED`: what an answer costs. */
const PROBES = join(tools, 'counted-ffprobe');
const PROBED = join(work, 'probed');
/** Writes one piece, then fails as a full disk makes ffmpeg fail. */
const FULL = join(tools, 'full-ffmpeg');
/** ffmpeg, each run written down in `RAN`: an answer that starts one shows here. */
const COUNTED = join(tools, 'counted-ffmpeg');
const RAN = join(work, 'ran');
/** `SLOW`, each run of a copy written down in `RAN`: how many encodes were started. */
const SLOW_COUNTED = join(tools, 'slow-counted-ffmpeg');
/** The real ffmpeg with `zscale` left out of its filters, each run written down in `RAN`. */
const NO_ZSCALE = join(tools, 'no-zscale-ffmpeg');
/** The real ffmpeg's listings, and a run that fails as `FULL`'s does: an encode that fails. */
const FULL_RUN = join(tools, 'full-run-ffmpeg');
/** An ffmpeg that lists no encoder at all: no H.264 to convert a picture with. */
const NO_H264 = join(tools, 'no-h264-ffmpeg');

beforeAll(async () => {
	mkdirSync(parts, { recursive: true });
	mkdirSync(show, { recursive: true });
	mkdirSync(secretShow, { recursive: true });
	mkdirSync(tools, { recursive: true });
	picture('video.webm');
	// Key frames that fall unevenly: ffmpeg cuts at 7.25, 8, 13, 20 and 26.
	picture('uneven.webm', '0,1.5,3,7.25,8,13,13.5,20,26');
	tone('ja.webm', 440);
	tone('en.webm', 660);
	tone('es.webm', 880);
	tone('es-stereo.webm', 990, 2);
	track('ac3.mka', 330, 'ac3');
	track('wide.mka', 550, 'flac', 8);
	site = await loopbackMux(parts);
	const ja = { file: 'ja.webm', lang: 'Japanese' };
	const en = { file: 'en.webm', lang: 'English' };
	await mux(join(show, 'two.mkv'), 'video.webm', [ja, en]);
	await mux(join(show, 'one.mkv'), 'video.webm', [ja]);
	await mux(join(show, 'none.mkv'), 'video.webm', []);
	await mux(join(show, 'uneven.mkv'), 'uneven.webm', [ja, en]);
	// One input, so the picture's offset is kept: two inputs each start at their own 0.
	ffmpeg(
		...['-itsoffset', '0.5', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=24'],
		...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=24.5'],
		...['-f', 'lavfi', '-i', 'sine=frequency=660:duration=24.5'],
		...['-map', '0:v', '-map', '1:a', '-map', '2:a', '-pix_fmt', 'yuv420p'],
		// Not ultrafast, which makes no B-frames.
		...['-c:v', 'libx264', '-preset', 'veryfast', '-bf', '2', '-g', '1000', '-sc_threshold', '0'],
		...['-force_key_frames', '4.25,9.1,13.3,17.9,21.2'],
		...['-c:a', 'aac', '-b:a', '64k'],
		...['-metadata:s:a:0', 'language=jpn', '-metadata:s:a:1', 'language=eng'],
		...['-f', 'mpegts', join(parts, 'late.ts')]
	);
	await mux(join(show, 'late.mkv'), 'late.ts', []);
	// Two Spanish tracks, told apart by their place alone (the second is stereo).
	await mux(join(show, 'three.mkv'), 'video.webm', [
		ja,
		{ file: 'es.webm', lang: 'Spanish' },
		{ file: 'es-stereo.webm', lang: 'Spanish' }
	]);
	await mux(join(secretShow, 'two.mkv'), 'video.webm', [ja, en]);
	const ac3 = { file: 'ac3.mka', lang: 'Japanese' };
	await mux(join(show, 'ac3-opus.mkv'), 'video.webm', [ac3, en]);
	await mux(join(show, 'ac3.mkv'), 'video.webm', [ac3]);
	await mux(join(show, 'wide.mkv'), 'video.webm', [ja, { file: 'wide.mka', lang: 'English' }]);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24000/1001:duration=120'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k', '-g', '48'],
		join(parts, 'long.webm')
	);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'sine=frequency=330:duration=120'],
		...['-ac', '2', '-c:a', 'ac3', join(parts, 'long-ja.mka')]
	);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'sine=frequency=660:duration=120'],
		...['-c:a', 'libopus', join(parts, 'long-en.webm')]
	);
	await mux(join(show, 'long.mkv'), 'long.webm', [
		{ file: 'long-ja.mka', lang: 'Japanese' },
		{ file: 'long-en.webm', lang: 'English' }
	]);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=12:duration=8'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '300k', '-g', '24'],
		join(parts, 'hd.webm')
	);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=12:duration=8'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '100k', '-g', '24'],
		join(parts, 'small.webm')
	);
	// HDR10 as a release has it: HEVC Main 10 tagged PQ, BT.2020. Tagged on
	// the frames: ffmpeg 9 takes the frames' own colour over `-color_trc`.
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12:duration=8'],
		...['-vf', 'setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc'],
		...['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le'],
		...['-x265-params', 'log-level=error:keyint=24'],
		...['-f', 'matroska', join(parts, 'hdr-video.mka')]
	);
	await mux(join(show, 'hd.mkv'), 'hd.webm', [ja, en]);
	await mux(join(show, 'small.mkv'), 'small.webm', [ja]);
	await mux(join(show, 'hdr.mkv'), 'hdr-video.mka', [ja]);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=60'],
		...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=60'],
		...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
		...['-x264-params', 'keyint=250:min-keyint=250:scenecut=0', '-c:a', 'libopus'],
		join(show, 'off-grid.mkv')
	);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12:duration=60'],
		...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=60'],
		...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
		...['-x264-params', 'keyint=125:min-keyint=125:scenecut=0', '-c:a', 'libopus'],
		join(show, 'off-grid-12.mkv')
	);
	// High profile at level 1.2 (avc1.64000C), AAC LC in stereo.
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=10'],
		...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=10'],
		...['-c:v', 'libx264', '-profile:v', 'high', '-level', '1.2', '-pix_fmt', 'yuv420p'],
		...['-c:a', 'aac', '-ac', '2', join(show, 'avc.mp4')]
	);
	// A text track, then the picture-based one: the second subtitle stream.
	writeFileSync(
		join(parts, 'pgs.sup'),
		sup(320, 240, [
			[1, 3],
			[5, 7]
		])
	);
	writeFileSync(join(parts, 'pgs.srt'), '1\n00:00:01,000 --> 00:00:02,000\nA line\n');
	ffmpeg(
		...['-i', join(parts, 'video.webm'), '-i', join(parts, 'ja.webm')],
		...['-i', join(parts, 'pgs.srt'), '-i', join(parts, 'pgs.sup')],
		...['-map', '0:v', '-map', '1:a', '-map', '2:s', '-map', '3:s', '-c:v', 'copy', '-c:a', 'copy'],
		...['-c:s:0', 'srt', '-c:s:1', 'copy', '-metadata:s:s:0', 'language=eng'],
		...['-metadata:s:s:1', 'language=eng', join(show, 'pgs.mkv')]
	);
	writeFileSync(PROBES, `#!/bin/sh\necho "$@" >> "${PROBED}"\nexec ffprobe "$@"\n`);
	chmodSync(PROBES, 0o755);
	writeFileSync(SLOW, `#!/bin/sh\nexec ffmpeg -re "$@"\n`);
	writeFileSync(
		FULL,
		`#!/bin/sh\nfor a; do last="$a"; done\necho piece > "$(dirname "$last")/0.m4s"\necho 'No space left on device' >&2\nexit 1\n`
	);
	writeFileSync(COUNTED, `#!/bin/sh\necho "$@" >> "${RAN}"\nexec ffmpeg "$@"\n`);
	writeFileSync(
		NO_H264,
		`#!/bin/sh\ncase "$*" in *-encoders*) echo ' V....D libvpx-vp9  VP9'; exit 0;; esac\nexec ffmpeg "$@"\n`
	);
	chmodSync(SLOW, 0o755);
	chmodSync(FULL, 0o755);
	chmodSync(COUNTED, 0o755);
	chmodSync(NO_H264, 0o755);
	writeFileSync(
		FULL_RUN,
		`#!/bin/sh\ncase "$*" in *-encoders*|*-filters*|*lavfi*) exec ffmpeg "$@";; esac\nexec "${FULL}" "$@"\n`
	);
	chmodSync(FULL_RUN, 0o755);
	writeFileSync(
		SLOW_COUNTED,
		`#!/bin/sh\ncase "$*" in *hls_segment_filename*) echo "$@" >> "${RAN}";; esac\nexec ffmpeg -re "$@"\n`
	);
	chmodSync(SLOW_COUNTED, 0o755);
	writeFileSync(
		NO_ZSCALE,
		`#!/bin/sh\ncase "$*" in *-filters*) ffmpeg "$@" | grep -v ' zscale '; exit 0;; *hls_segment_filename*) echo "$@" >> "${RAN}";; esac\nexec ffmpeg "$@"\n`
	);
	chmodSync(NO_ZSCALE, 0o755);
}, 120_000);

afterEach(async () => {
	on.edition = 'self';
	delete process.env.FFMPEG;
	delete process.env.FFPROBE;
	await repack.stopRepacks();
	// Every case leaves no ffmpeg of its own and no piece behind.
	expect(repack.repackCopies()).toEqual([]);
	expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
});

afterAll(async () => {
	await repack.stopRepacks();
	await site?.close();
	rmSync(work, { recursive: true, force: true });
});

/** A route's own handler, as the server calls it, with reveal off; a thrown 404 as its answer. */
async function ask(
	entry: number,
	n: string,
	piece?: string,
	signal?: AbortSignal,
	query = ''
): Promise<Response> {
	const url = new URL(`http://tsundoku.test/api/anime/file/${entry}/audio/${n}${query}`);
	const event = {
		params: { entry: String(entry), n, ...(piece === undefined ? {} : { piece }) },
		cookies: { get: () => undefined },
		url,
		request: new Request(url, { signal })
	};
	try {
		return piece === undefined
			? await playlistRoute.GET(event as unknown as Parameters<typeof playlistRoute.GET>[0])
			: await pieceRoute.GET(event as unknown as Parameters<typeof pieceRoute.GET>[0]);
	} catch (e) {
		if (isHttpError(e)) return new Response(null, { status: e.status });
		throw e;
	}
}

/** The DELETE a player sends when it lets go of a copy, as the server calls it; a thrown 404 as its answer. */
async function letGoOf(entry: number, n: string, query: string): Promise<Response> {
	const url = new URL(`http://tsundoku.test/api/anime/file/${entry}/audio/${n}${query}`);
	const event = {
		params: { entry: String(entry), n },
		cookies: { get: () => undefined },
		url,
		request: new Request(url, { method: 'DELETE' })
	};
	try {
		return await playlistRoute.DELETE(
			event as unknown as Parameters<typeof playlistRoute.DELETE>[0]
		);
	} catch (e) {
		if (isHttpError(e)) return new Response(null, { status: e.status });
		throw e;
	}
}
/** A holder's id, as a player's attach makes one. */
const holderOf = (c: string) => c.repeat(32);

/** The piece names a playlist lists, its init first. */
function piecesOf(playlist: string): string[] {
	const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)![1];
	const rest = playlist.split('\n').filter((l) => l.endsWith('.m4s'));
	return [init, ...rest].map((u) => u.split('/').pop()!);
}
const lengthsOf = (playlist: string) =>
	[...playlist.matchAll(/#EXTINF:([\d.]+),/g)].map((m) => Number(m[1]));

/**
 * [late]'s file as it was made, read: B-frames, and the picture's start less
 * the file's (`format=start_time`, the origin `cutsOf` counts from).
 */
function lateFile() {
	const j = JSON.parse(
		execFileSync('ffprobe', [
			...['-v', 'error', '-select_streams', 'v:0'],
			...['-show_entries', 'stream=start_time,has_b_frames:format=start_time'],
			...['-of', 'json', join(show, 'late.mkv')]
		]).toString()
	) as { streams: { start_time: string; has_b_frames: number }[]; format: { start_time: string } };
	expect(j.streams[0].has_b_frames).toBeGreaterThan(0);
	const offset = Number(j.streams[0].start_time) - Number(j.format.start_time);
	expect(offset).toBeCloseTo(0.523, 3);
	return { offset };
}
/**
 * Our playlist against ffmpeg's on [late] (doc/ANIME.md, "The copy"): the same
 * cuts. ffmpeg counts its 4 s from the file's start, as `cutsOf` does (it cut
 * at the key frame 4.273 s into the file, 3.75 s into the picture), and times
 * its first piece from the picture's first frame, so its first EXTINF is ours
 * less the picture's [offset]. Every other but the last is equal; the last
 * ends a frame or so short of the picture with B-frames (measured: 52 ms).
 */
function sameCuts(a: number[], b: number[], offset: number) {
	expect(a.slice(0, -1)).toEqual([4.273, 4.875, 4.209, 4.583, 3.292]);
	expect(a).toHaveLength(b.length);
	expect(b[0]).toBeCloseTo(a[0] - offset, 3);
	expect(a.slice(1, -1)).toEqual(b.slice(1, -1));
	expect(Math.abs(a.at(-1)! - b.at(-1)!)).toBeLessThan(0.1);
}

/** Gone, by its pid: `kill(pid, 0)` throws ESRCH once nothing has that pid. */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}
const pidOf = (entry: number, track: number) =>
	repack.repackCopies().find((c) => c.entry === entry && c.track === track)?.pid ?? null;
const copyOf = (entry: number, track: number, sound: 'copy' | 'aac' = 'copy') =>
	repack.repackCopies().find((c) => c.entry === entry && c.track === track && c.sound === sound);
const done = (entry: number, track: number, sound: 'copy' | 'aac' = 'copy') =>
	expect.poll(() => copyOf(entry, track, sound)?.state, { timeout: 30_000 }).toBe('done');
/** A converted copy's playlist, as the player asks for it. */
const askAac = (entry: number, n: string) => ask(entry, n, undefined, undefined, '?sound=aac');

/** What ffprobe reads of a copy: its init and one piece, as hls.js would join them. */
async function probeCopy(entry: number, track: number, playlist: string, piece = 1) {
	const names = piecesOf(playlist);
	const init = Buffer.from(await (await ask(entry, String(track), names[0])).arrayBuffer());
	const part = Buffer.from(await (await ask(entry, String(track), names[piece + 1])).arrayBuffer());
	const out = join(work, `probe-${entry}-${track}.mp4`);
	writeFileSync(out, Buffer.concat([init, part]));
	try {
		return JSON.parse(
			execFileSync('ffprobe', [
				...['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,channels'],
				...['-show_entries', 'stream_tags=language', '-of', 'json', out]
			]).toString()
		).streams as {
			codec_type: string;
			codec_name: string;
			channels?: number;
			tags?: { language?: string };
		}[];
	} finally {
		rmSync(out, { force: true });
	}
}

describe('a downloaded file’s answer', () => {
	it('lists a two-track file’s tracks by their tags, the first the file and the other its copy', async () => {
		const s = (await streams.episodeStreams(two, false))!;
		expect(s.servers).toHaveLength(1);
		const q = s.servers[0].qualities[0];
		// The file keeps its address and its kind: a device keeps it by them.
		expect(q).toMatchObject({ kind: 'file', src: `/api/anime/file/${two}`, fileTrack: 0 });
		expect(q.audio).toEqual([
			{ lang: 'JA', src: `/api/anime/file/${two}` },
			{ lang: 'EN', src: `/api/anime/file/${two}/audio/1` }
		]);
		// Listing starts nothing.
		expect(repack.repackCopies()).toEqual([]);
	});

	it('says what the file holds, as a browser names it, with each track’s two copies', async () => {
		const q = (await streams.episodeStreams(ac3Opus, false))!.servers[0].qualities[0];
		const at = (n: number, aac = false) =>
			`/api/anime/file/${ac3Opus}/audio/${n}${aac ? '?sound=aac' : ''}`;
		expect(q.holds).toEqual({
			type: 'video/x-matroska',
			// testsrc is RGB, so libvpx keeps 4:4:4 (profile 1); 320×240 is past level 1.1's largest picture.
			video: 'vp09.01.20.08',
			audio: [
				{ codec: 'ac-3', channels: 2, copy: at(0), aac: at(0, true) },
				{ codec: 'opus', channels: 1, copy: at(1), aac: at(1, true) }
			],
			// Its picture converted at its own height (nothing lower: 240 is the bottom).
			pictures: [
				{
					height: 240,
					codec: 'avc1.64002A',
					audio: [
						{ copy: `${at(0)}?picture=240`, aac: `${at(0, true)}&picture=240` },
						{ copy: `${at(1)}?picture=240`, aac: `${at(1, true)}&picture=240` }
					]
				}
			]
		});
		// The first track is still the file, at its own address.
		expect(q).toMatchObject({ kind: 'file', src: `/api/anime/file/${ac3Opus}`, fileTrack: 0 });
		expect(q.audio.map((t) => t.src)).toEqual([`/api/anime/file/${ac3Opus}`, at(1)]);
		expect(repack.repackCopies()).toEqual([]);
	});

	it('names no copy, no lower picture and no drawn track where nothing makes one', () => {
		const codecs = {
			type: 'video/x-matroska',
			video: 'vp09.01.20.08',
			audio: [
				{ codec: 'ac-3', channels: 2 },
				{ codec: 'opus', channels: 1 }
			],
			drawn: [1]
		};
		expect(streams.holdsOf(ac3Opus, codecs, 320, 240, false)).toEqual({
			type: 'video/x-matroska',
			video: 'vp09.01.20.08',
			audio: [
				{ codec: 'ac-3', channels: 2, copy: null, aac: null },
				{ codec: 'opus', channels: 1, copy: null, aac: null }
			]
		});
		// The same file where ffmpeg runs: every address, the picture, the drawn track.
		const made = streams.holdsOf(ac3Opus, codecs, 320, 240, true);
		expect(made.audio.every((a) => a.copy && a.aac)).toBe(true);
		expect(made.pictures?.map((p) => p.height)).toEqual([240]);
		expect(made.burns).toEqual([1]);
	});

	it('says what a one-track file holds, and an MP4’s H.264 and AAC by their profile and level', async () => {
		const lone = (await streams.episodeStreams(ac3One, false))!.servers[0].qualities[0];
		expect(lone.audio).toEqual([]);
		expect(lone.holds?.audio).toEqual([
			{
				codec: 'ac-3',
				channels: 2,
				copy: `/api/anime/file/${ac3One}/audio/0`,
				aac: `/api/anime/file/${ac3One}/audio/0?sound=aac`
			}
		]);
		const mp4 = (await streams.episodeStreams(avc, false))!.servers[0].qualities[0];
		expect(mp4.holds).toMatchObject({
			type: 'video/mp4',
			video: 'avc1.64000C',
			audio: [{ codec: 'mp4a.40.2', channels: 2 }]
		});
		const silent = (await streams.episodeStreams(none, false))!.servers[0].qualities[0];
		expect(silent.holds).toMatchObject({ type: 'video/x-matroska', audio: [] });
	});

	it('lists no plain copy of a track wider than 5.1: only its converted one', async () => {
		const q = (await streams.episodeStreams(wide, false))!.servers[0].qualities[0];
		expect(q.holds?.audio[1]).toEqual({
			codec: 'flac',
			channels: 8,
			copy: null,
			aac: `/api/anime/file/${wide}/audio/1?sound=aac`
		});
		expect(q.holds?.audio[0].copy).toBe(`/api/anime/file/${wide}/audio/0`);
	});

	it('answers a file at the cost it always had: one ffprobe, no ffmpeg', async () => {
		process.env.FFPROBE = PROBES;
		process.env.FFMPEG = COUNTED;
		rmSync(PROBED, { force: true });
		rmSync(RAN, { force: true });
		const q = (await streams.episodeStreams(two, false))!.servers[0].qualities[0];
		expect(q.holds?.video).toBe('vp09.01.20.08');
		expect(readFileSync(PROBED, 'utf8').trim().split('\n')).toHaveLength(1);
		// Its converted copy is named without asking for an encoder: no listing, no trial.
		expect(q.holds?.pictures?.map((p) => p.height)).toEqual([240]);
		expect(existsSync(RAN)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});

	it('lists each lower height after the file, a converted copy with an address of its own, and none at the bottom of the ladder', async () => {
		const qs = (await streams.episodeStreams(hd, false))!.servers[0].qualities;
		expect(qs.map((q) => [q.label, q.height, q.kind, q.picture ?? null])).toEqual([
			['720p', 720, 'file', null],
			['480p', 480, 'file', 480]
		]);
		const [file, lower] = qs;
		const at = (n: number) => `/api/anime/file/${hd}/audio/${n}?picture=480`;
		expect(lower).toMatchObject({ src: at(0), from: file.src, fileTrack: 0 });
		expect(lower.audio).toEqual([
			{ lang: 'JA', src: at(0) },
			{ lang: 'EN', src: at(1) }
		]);
		// The file's own tracks, holds and subtitles: a choice of picture, not of file.
		expect(lower.holds).toEqual(file.holds);
		expect(lower.subtitles).toEqual(file.subtitles);
		// The file's own stays first and as it was: what a device keeps and the worker answers.
		expect('picture' in file).toBe(false);
		expect(file.src).toBe(`/api/anime/file/${hd}`);
		for (const id of [small, two, avc])
			expect(
				(await streams.episodeStreams(id, false))!.servers[0].qualities,
				String(id)
			).toHaveLength(1);
		// Listing starts nothing.
		expect(repack.repackCopies()).toEqual([]);
	});

	it('names two tracks of one language by their place: ES and ES-2', async () => {
		const q = (await streams.episodeStreams(three, false))!.servers[0].qualities[0];
		expect(q.audio.map((t) => [t.lang, t.src])).toEqual([
			['JA', `/api/anime/file/${three}`],
			['ES', `/api/anime/file/${three}/audio/1`],
			['ES-2', `/api/anime/file/${three}/audio/2`]
		]);
	});

	it('answers a one-track file and a file with no audio as it always did', async () => {
		for (const id of [one, none]) {
			const q = (await streams.episodeStreams(id, false))!.servers[0].qualities[0];
			expect(q.audio).toEqual([]);
			expect('fileTrack' in q).toBe(false);
			expect(q).toMatchObject({ kind: 'file', src: `/api/anime/file/${id}` });
		}
	});

	it('lists no tracks in a tab, and the copy’s routes answer 404 there with nothing started', async () => {
		on.edition = 'web';
		const q = (await streams.episodeStreams(two, false))!.servers[0].qualities[0];
		expect(q.audio).toEqual([]);
		expect('fileTrack' in q).toBe(false);
		// What it holds, read by mediabunny, with no copy's address, no lower
		// picture and no drawn track: it plays as it is, and the player says
		// what this browser cannot play of it.
		expect(q.holds).toMatchObject({
			type: 'video/x-matroska',
			video: expect.stringMatching(/^vp09\./)
		});
		expect(q.holds?.audio.map((a) => [a.codec, a.copy, a.aac])).toEqual([
			['opus', null, null],
			['opus', null, null]
		]);
		expect(q.holds?.pictures).toBeUndefined();
		expect(q.holds?.burns).toBeUndefined();
		expect((await askAac(two, '1')).status).toBe(404);
		on.edition = 'self';
		const playlist = await (await ask(two, '1')).text();
		const init = piecesOf(playlist)[0];
		await repack.stopRepacks();
		on.edition = 'web';
		expect((await ask(two, '1')).status).toBe(404);
		expect((await ask(two, '1', init)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});
});

describe('a track’s copy', () => {
	it('holds the picture and that one track alone', async () => {
		const playlist = await (await ask(two, '1')).text();
		expect(playlist).toMatch(/^#EXTM3U\n/);
		expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
		expect(playlist).toContain('#EXT-X-ENDLIST');
		const got = await probeCopy(two, 1, playlist);
		expect(got.map((s) => [s.codec_type, s.codec_name, s.tags?.language])).toEqual([
			['video', 'vp9', 'und'],
			['audio', 'opus', 'eng']
		]);
	});

	it('takes a track by its place, never its language: the second Spanish is the stereo one', async () => {
		const playlist = await (await ask(three, '2')).text();
		const got = await probeCopy(three, 2, playlist);
		expect(got.map((s) => [s.codec_type, s.channels ?? null, s.tags?.language])).toEqual([
			['video', null, 'und'],
			['audio', 2, 'spa']
		]);
		const first = await probeCopy(three, 1, await (await ask(three, '1')).text());
		expect(first[1].channels).toBe(1);
	});

	it('lists the pieces ffmpeg cuts, on key frames that fall unevenly', async () => {
		const ours = await (await ask(uneven, '1')).text();
		await done(uneven, 1);
		const theirs = readFileSync(join(copyOf(uneven, 1)!.dir, 'ffmpeg.m3u8'), 'utf8');
		const a = lengthsOf(ours);
		const b = lengthsOf(theirs);
		// At 7.25, 8, 13, 20 and 26 s: six pieces, the first 7.25 s long.
		expect(a.slice(0, -1)).toEqual([7.25, 0.75, 5, 7, 6]);
		expect(a).toHaveLength(b.length);
		expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
		// ffmpeg ends its last piece a few milliseconds short of the picture (measured).
		expect(Math.abs(a.at(-1)! - b.at(-1)!)).toBeLessThan(0.05);
		// Every piece it names is one ffmpeg wrote.
		const written = readdirSync(copyOf(uneven, 1)!.dir).filter((n) => n.endsWith('.m4s'));
		expect(written).toHaveLength(a.length);
	});

	it('lists the same pieces on key frames every 2 s', async () => {
		const ours = await (await ask(two, '1')).text();
		await done(two, 1);
		const theirs = readFileSync(join(copyOf(two, 1)!.dir, 'ffmpeg.m3u8'), 'utf8');
		expect(lengthsOf(ours).slice(0, -1)).toEqual(lengthsOf(theirs).slice(0, -1));
		expect(lengthsOf(ours)).toHaveLength(8);
	});

	it('lists the pieces ffmpeg cuts on H.264 with B-frames whose picture starts after its sound', async () => {
		const { offset } = lateFile();
		const ours = await (await ask(late, '1')).text();
		await done(late, 1);
		const theirs = readFileSync(join(copyOf(late, 1)!.dir, 'ffmpeg.m3u8'), 'utf8');
		sameCuts(lengthsOf(ours), lengthsOf(theirs), offset);
	}, 30_000);
});

describe('a copy whose sound is converted', () => {
	it('holds the picture as it is and that one track as AAC', async () => {
		const playlist = await (await askAac(ac3Opus, '0')).text();
		expect(playlist).toContain('#EXT-X-ENDLIST');
		expect(piecesOf(playlist).every((n) => n.includes('.aac.'))).toBe(true);
		const got = await probeCopy(ac3Opus, 0, playlist);
		expect(got.map((s) => [s.codec_type, s.codec_name, s.channels ?? null])).toEqual([
			['video', 'vp9', null],
			['audio', 'aac', 2]
		]);
		expect(copyOf(ac3Opus, 0, 'aac')).toMatchObject({ sound: 'aac' });
		expect(copyOf(ac3Opus, 0)).toBeUndefined();
	}, 30_000);

	it('converts a lone track, and one wider than 5.1 down to 5.1', async () => {
		const lone = await probeCopy(ac3One, 0, await (await askAac(ac3One, '0')).text());
		expect(lone[1]).toMatchObject({ codec_type: 'audio', codec_name: 'aac' });
		const wider = await probeCopy(wide, 1, await (await askAac(wide, '1')).text());
		expect(wider[1]).toMatchObject({ codec_name: 'aac', channels: 6 });
	}, 40_000);

	it('lists the pieces ffmpeg cuts, on key frames that fall unevenly', async () => {
		const ours = await (await askAac(uneven, '1')).text();
		await done(uneven, 1, 'aac');
		const dir = copyOf(uneven, 1, 'aac')!.dir;
		const theirs = readFileSync(join(dir, 'ffmpeg.m3u8'), 'utf8');
		const a = lengthsOf(ours);
		const b = lengthsOf(theirs);
		// Encoding the sound moves no cut: the picture alone places them.
		expect(a.slice(0, -1)).toEqual([7.25, 0.75, 5, 7, 6]);
		expect(a).toHaveLength(b.length);
		expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
		expect(Math.abs(a.at(-1)! - b.at(-1)!)).toBeLessThan(0.05);
		expect(readdirSync(dir).filter((n) => n.endsWith('.m4s'))).toHaveLength(a.length);
	}, 40_000);

	it('lists the pieces ffmpeg cuts on H.264 with B-frames whose picture starts after its sound', async () => {
		const { offset } = lateFile();
		const ours = await (await askAac(late, '1')).text();
		await done(late, 1, 'aac');
		const theirs = readFileSync(join(copyOf(late, 1, 'aac')!.dir, 'ffmpeg.m3u8'), 'utf8');
		sameCuts(lengthsOf(ours), lengthsOf(theirs), offset);
	}, 40_000);

	it('is a copy of its own: the plain and the converted one never answer for each other', async () => {
		const plain = piecesOf(await (await ask(ac3Opus, '1')).text());
		const aac = piecesOf(await (await askAac(ac3Opus, '1')).text());
		expect(aac).toEqual(plain.map((n) => n.replace(/^([^.]+)\./, '$1.aac.')));
		const both = repack.repackCopies().filter((c) => c.entry === ac3Opus && c.track === 1);
		expect(both.map((c) => c.sound).sort()).toEqual(['aac', 'copy']);
		expect(both[0].dir).not.toBe(both[1].dir);
		const read = async (names: string[]) => {
			const init = Buffer.from(await (await ask(ac3Opus, '1', names[0])).arrayBuffer());
			const part = Buffer.from(await (await ask(ac3Opus, '1', names[1])).arrayBuffer());
			const out = join(work, 'which.mp4');
			writeFileSync(out, Buffer.concat([init, part]));
			try {
				return execFileSync('ffprobe', [
					...['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name'],
					...['-of', 'csv=p=0', out]
				])
					.toString()
					.trim();
			} finally {
				rmSync(out, { force: true });
			}
		};
		expect(await read(plain)).toBe('opus');
		expect(await read(aac)).toBe('aac');
	}, 40_000);

	it('answers 404 for a sound it does not make, with nothing started', async () => {
		for (const q of ['?sound=copy', '?sound=', '?sound=AAC', '?sound=opus', '?sound=aac%20'])
			expect((await ask(ac3Opus, '1', undefined, undefined, q)).status, q).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});
});

describe('asking for a copy', () => {
	it('waits for a piece not yet written, then answers it whole', async () => {
		process.env.FFMPEG = SLOW;
		const playlist = await (await ask(two, '1')).text();
		const [init, first] = piecesOf(playlist);
		const t0 = Date.now();
		const [a, b] = await Promise.all([ask(two, '1', init), ask(two, '1', first)]);
		// `-re` reaches the first cut 4 s in: both asks waited for it.
		expect(Date.now() - t0).toBeGreaterThan(2000);
		expect([a.status, b.status]).toEqual([200, 200]);
		const initBytes = Buffer.from(await a.arrayBuffer());
		expect(initBytes.length).toBeGreaterThan(100);
		expect(initBytes.subarray(4, 8).toString()).toBe('ftyp');
		expect((await b.arrayBuffer()).byteLength).toBeGreaterThan(1000);
	}, 30_000);

	it('answers 503 for a piece ffmpeg is far from, and hls.js asks again', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const t0 = Date.now();
		const late = await ask(two, '1', names.at(-1)!);
		expect(late.status).toBe(503);
		expect(Date.now() - t0).toBeGreaterThanOrEqual(repack.PIECE_WAIT_MS - 100);
	}, 30_000);

	it('stops waiting when the player gives up on the piece', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const gaveUp = new AbortController();
		const t0 = Date.now();
		const pending = ask(two, '1', names.at(-1)!, gaveUp.signal);
		setTimeout(() => gaveUp.abort(), 300);
		await pending;
		expect(Date.now() - t0).toBeLessThan(3000);
	}, 30_000);

	it('starts one ffmpeg for two first asks at once', async () => {
		process.env.FFMPEG = SLOW;
		const [a, b] = await Promise.all([ask(two, '1'), ask(two, '1')]);
		expect([a.status, b.status]).toEqual([200, 200]);
		expect(await a.text()).toBe(await b.text());
		const all = repack.repackCopies();
		expect(all).toHaveLength(1);
		expect(alive(all[0].pid!)).toBe(true);
		expect(readdirSync(REPACK)).toHaveLength(1);
	}, 30_000);
});

describe('the copy’s child and its pieces', () => {
	it('keeps one child writing toward a seek past what is written', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		// Piece 2 starts 8 s in and is whole at 12 s: a first ask outlasts the
		// wait, and hls.js asks again, as it does after a 503.
		const first = await ask(two, '1', names[3]);
		expect(first.status).toBe(503);
		expect(pidOf(two, 1)).toBe(pid);
		const again = await ask(two, '1', names[3]);
		expect(again.status).toBe(200);
		// The same child all along: it writes the pieces the seek needs on its way.
		expect(pidOf(two, 1)).toBe(pid);
		expect(alive(pid)).toBe(true);
		expect(repack.repackCopies()).toHaveLength(1);
	}, 40_000);

	it('keeps the first track’s copy when another track is asked for: two tabs, two tracks', async () => {
		process.env.FFMPEG = SLOW;
		await ask(three, '1');
		await ask(three, '2');
		const a = pidOf(three, 1)!;
		const b = pidOf(three, 2)!;
		expect(a).not.toBe(b);
		expect(alive(a)).toBe(true);
		expect(alive(b)).toBe(true);
	}, 30_000);

	it('stops a copy nobody asked of in a while, and its pieces go', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1');
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		expect(existsSync(dir)).toBe(true);
		// Asked a moment ago: nothing goes.
		await repack.sweepRepacks(Date.now() + 1000);
		expect(alive(pid)).toBe(true);
		await repack.sweepRepacks(Date.now() + repack.IDLE_MS + 1000);
		expect(alive(pid)).toBe(false);
		expect(existsSync(dir)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
	}, 30_000);

	it('starts the copy again for a piece asked after a long pause swept it, and answers', async () => {
		const names = piecesOf(await (await ask(two, '1')).text());
		await done(two, 1);
		await repack.sweepRepacks(Date.now() + repack.IDLE_MS + 1000);
		expect(repack.repackCopies()).toEqual([]);
		const res = await ask(two, '1', names[4]);
		expect(res.status).toBe(200);
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
		expect(repack.repackCopies()).toHaveLength(1);
	}, 30_000);

	it('stops the copy of a file downloaded again, and serves nothing of the old one for the new', async () => {
		process.env.FFMPEG = SLOW;
		const file = join(show, 'two.mkv');
		const { atime, mtime } = statSync(file);
		const old = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		try {
			// The same size downloaded again: only its time tells it apart.
			utimesSync(file, atime, new Date(mtime.getTime() + 60_000));
			expect((await ask(two, '1', old[1])).status).toBe(404);
			const fresh = piecesOf(await (await ask(two, '1')).text());
			expect(fresh[1]).not.toBe(old[1]);
			await expect.poll(() => alive(pid)).toBe(false);
			await expect.poll(() => existsSync(dir)).toBe(false);
			expect(repack.repackCopies()).toHaveLength(1);
			expect(pidOf(two, 1)).not.toBe(pid);
		} finally {
			utimesSync(file, atime, mtime);
		}
	}, 30_000);

	it('stops the copy of a file downloaded again even when nothing asks, at the next sweep', async () => {
		process.env.FFMPEG = SLOW;
		const file = join(show, 'two.mkv');
		const { atime, mtime } = statSync(file);
		await ask(two, '1');
		const pid = pidOf(two, 1)!;
		try {
			utimesSync(file, atime, new Date(mtime.getTime() + 60_000));
			await repack.sweepRepacks();
			expect(alive(pid)).toBe(false);
			expect(repack.repackCopies()).toEqual([]);
		} finally {
			utimesSync(file, atime, mtime);
		}
	}, 30_000);

	it('stops the copy of a file deleted mid-copy, and answers 404', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(two);
		try {
			expect((await ask(two, '1', names[1])).status).toBe(404);
			expect(alive(pid)).toBe(false);
			expect(existsSync(dir)).toBe(false);
			expect((await ask(two, '1')).status).toBe(404);
			expect(repack.repackCopies()).toEqual([]);
		} finally {
			db.prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(two);
		}
	}, 30_000);

	it('ends every child and removes every piece when the server stops', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1');
		await ask(three, '2');
		const pids = repack.repackCopies().map((c) => c.pid!);
		expect(pids).toHaveLength(2);
		expect(pids.every(alive)).toBe(true);
		process.emit('sveltekit:shutdown' as never);
		await expect.poll(() => pids.filter(alive)).toEqual([]);
		await expect.poll(() => readdirSync(REPACK)).toEqual([]);
	}, 30_000);

	it('sweeps the pieces a crash left at the first copy after a start, never before', async () => {
		await repack.stopRepacks();
		const left = join(REPACK, '9-old-1-1');
		mkdirSync(left, { recursive: true });
		writeFileSync(join(left, '0.m4s'), 'left by a crash');
		// Importing and listing touch nothing.
		await streams.episodeStreams(two, false);
		expect(existsSync(left)).toBe(true);
		await ask(two, '1');
		expect(existsSync(left)).toBe(false);
		expect(readdirSync(REPACK)).toHaveLength(1);
	}, 30_000);

	it('fails as a whole on a full disk: its pieces go, and asks answer 502', async () => {
		process.env.FFMPEG = FULL;
		const names = piecesOf(await (await ask(two, '1')).text());
		await expect.poll(() => copyOf(two, 1)?.state).toBe('failed');
		expect(existsSync(copyOf(two, 1)!.dir)).toBe(false);
		expect((await ask(two, '1', names[0])).status).toBe(502);
		expect((await ask(two, '1', names[1])).status).toBe(502);
		// A failed copy is not started again while the player still asks.
		expect(repack.repackCopies()).toHaveLength(1);
	}, 30_000);

	it('keeps at most three copies, the least recently asked going first', async () => {
		process.env.FFMPEG = SLOW;
		await ask(three, '1');
		await new Promise((ok) => setTimeout(ok, 5));
		await ask(three, '2');
		await new Promise((ok) => setTimeout(ok, 5));
		await ask(two, '1');
		await new Promise((ok) => setTimeout(ok, 5));
		// Asked again: the first is now the most recent.
		await ask(three, '1');
		const oldest = pidOf(three, 2)!;
		await ask(uneven, '1');
		await expect.poll(() => alive(oldest)).toBe(false);
		expect(
			repack
				.repackCopies()
				.map((c) => `${c.entry}:${c.track}`)
				.sort()
		).toEqual([`${three}:1`, `${two}:1`, `${uneven}:1`].sort());
		await expect.poll(() => readdirSync(REPACK)).toHaveLength(3);
	}, 30_000);
});

describe('letting go of a copy', () => {
	const A = holderOf('a');
	const B = holderOf('b');

	it('keeps the copy while another holder holds it, and stops it when the last lets go', async () => {
		process.env.FFMPEG = SLOW;
		const a = await (await ask(two, '1', undefined, undefined, `?holder=${A}`)).text();
		await ask(two, '1', undefined, undefined, `?holder=${B}`);
		// Every piece carries the holder that asked for the playlist.
		expect(piecesOf(a).every((n) => n.includes(`.${A}.`))).toBe(true);
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		expect(repack.repackCopies()).toHaveLength(1);
		expect(copyOf(two, 1)!.holders.sort()).toEqual([A, B]);
		// One tab leaves: the other still plays.
		expect((await letGoOf(two, '1', `?holder=${A}`)).status).toBe(204);
		expect(alive(pid)).toBe(true);
		expect(copyOf(two, 1)!.holders).toEqual([B]);
		// The last one leaves: its child and its pieces go at once, not in two minutes.
		expect((await letGoOf(two, '1', `?holder=${B}`)).status).toBe(204);
		expect(alive(pid)).toBe(false);
		expect(existsSync(dir)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
	}, 30_000);

	it('changes nothing for a holder it does not know, or another track’s or sound’s', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1', undefined, undefined, `?holder=${A}`);
		const pid = pidOf(two, 1)!;
		for (const q of [`?holder=${B}`, `?holder=${A}&sound=aac`])
			expect((await letGoOf(two, '1', q)).status, q).toBe(204);
		expect((await letGoOf(three, '1', `?holder=${A}`)).status).toBe(204);
		expect(alive(pid)).toBe(true);
		expect(copyOf(two, 1)!.holders).toEqual([A]);
	}, 30_000);

	it('keeps a holder by its pieces, and the sweep drops one that stopped asking', async () => {
		const names = piecesOf(
			await (await ask(two, '1', undefined, undefined, `?holder=${A}`)).text()
		);
		await done(two, 1);
		// B asks a piece of the copy two minutes on, while A has asked nothing since.
		const later = Date.now() + repack.IDLE_MS + 5_000;
		const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
		try {
			const piece = names[2].replace(A, B);
			expect((await ask(two, '1', piece)).status).toBe(200);
			expect(copyOf(two, 1)!.holders.sort()).toEqual([A, B]);
			await repack.sweepRepacks(later + 1_000);
		} finally {
			clock.mockRestore();
		}
		// The copy is in use, so it stays; A is gone from it.
		expect(copyOf(two, 1)!.holders).toEqual([B]);
		const dir = copyOf(two, 1)!.dir;
		// So B letting go is the last hold: the copy goes.
		await letGoOf(two, '1', `?holder=${B}`);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(dir)).toBe(false);
	}, 30_000);

	it('starts the copy again for a piece asked by a holder after it let go', async () => {
		const names = piecesOf(
			await (await ask(two, '1', undefined, undefined, `?holder=${A}`)).text()
		);
		await done(two, 1);
		await letGoOf(two, '1', `?holder=${A}`);
		expect(repack.repackCopies()).toEqual([]);
		// A page back from the back-forward cache asks on with the hold it had.
		const res = await ask(two, '1', names[3]);
		expect(res.status).toBe(200);
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
		expect(copyOf(two, 1)!.holders).toEqual([A]);
	}, 30_000);

	it('keeps an ask with no holder to the two minutes, and a converted copy’s holders to it', async () => {
		process.env.FFMPEG = SLOW;
		await ask(ac3Opus, '1');
		await ask(ac3Opus, '1', undefined, undefined, `?sound=aac&holder=${A}`);
		const plain = copyOf(ac3Opus, 1)!;
		const aac = copyOf(ac3Opus, 1, 'aac')!;
		expect(plain.holders).toEqual([]);
		expect(aac.holders).toEqual([A]);
		// Letting go names the sound: the plain copy is not A's.
		await letGoOf(ac3Opus, '1', `?holder=${A}`);
		expect(alive(aac.pid!)).toBe(true);
		await letGoOf(ac3Opus, '1', `?sound=aac&holder=${A}`);
		expect(alive(aac.pid!)).toBe(false);
		expect(alive(plain.pid!)).toBe(true);
		expect(repack.repackCopies().map((c) => c.sound)).toEqual(['copy']);
	}, 30_000);

	it('keeps at most sixteen holders on a copy, the least recently seen dropped', async () => {
		process.env.FFMPEG = SLOW;
		const ids = [...'0123456789abcdef', 'ab'].map((c) => holderOf(c).slice(0, 32));
		for (const id of ids) await ask(two, '1', undefined, undefined, `?holder=${id}`);
		const held = copyOf(two, 1)!.holders;
		expect(held).toHaveLength(repack.HOLDERS_KEPT);
		expect(held).not.toContain(ids[0]);
		expect(held).toContain(ids.at(-1));
	}, 30_000);

	it('answers 404 for a let-go with no holder or a bad one, a hidden episode or a tab, with nothing stopped', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1', undefined, undefined, `?holder=${A}`);
		const pid = pidOf(two, 1)!;
		for (const q of ['', '?holder=', `?holder=${A.toUpperCase()}`, `?holder=${A}0`, '?holder=a'])
			expect((await letGoOf(two, '1', q)).status, q).toBe(404);
		expect((await letGoOf(two, 'x', `?holder=${A}`)).status).toBe(404);
		expect((await letGoOf(two, '1', `?holder=${A}&sound=copy`)).status).toBe(404);
		expect((await letGoOf(hidden, '1', `?holder=${A}`)).status).toBe(404);
		on.edition = 'web';
		expect((await letGoOf(two, '1', `?holder=${A}`)).status).toBe(404);
		on.edition = 'self';
		expect(alive(pid)).toBe(true);
		expect(copyOf(two, 1)!.holders).toEqual([A]);
		// A bad holder on the playlist is a 404 too, before anything starts.
		expect((await ask(three, '1', undefined, undefined, '?holder=nope')).status).toBe(404);
		expect(repack.repackCopies()).toHaveLength(1);
	}, 30_000);
});

describe('a copy whose picture is converted', () => {
	const A = holderOf('a');
	const B = holderOf('b');
	const C = holderOf('c');
	/** The playlist a player asks for a picture this device cannot take: converted at [h]. */
	const askPicture = (entry: number, n: string, h: string | number = 240, holder?: string) =>
		ask(entry, n, undefined, undefined, `?picture=${h}${holder ? `&holder=${holder}` : ''}`);
	const converted = (entry: number, track: number) =>
		repack.repackCopies().find((c) => c.entry === entry && c.track === track && c.picture !== null);
	const running = (entry: number, track: number) =>
		(converted(entry, track)?.runs ?? []).filter((r) => r.state === 'running');
	/** The names [holder]'s playlist lists, its init first. */
	const namesFor = async (holder?: string) =>
		piecesOf(await (await askPicture(long, '0', 240, holder)).text());
	/** Piece [i] of [names], as hls.js asks it: the init is [0]. */
	const piece = (names: string[], i: number) => ask(long, '0', names[i + 1]);

	it('lists its own pieces on a 4 s grid, and its playlist starts nothing', async () => {
		const res = await askPicture(long, '0');
		expect(res.status).toBe(200);
		const playlist = await res.text();
		const names = piecesOf(playlist);
		expect(names.every((n) => n.includes('.p240.'))).toBe(true);
		// 23.976 fps: each piece starts at the first frame at or past n × 4 s,
		// 96 frames after the last (4.004 s) or, as the drift catches up, 95
		// (3.962 s), to the millisecond Matroska keeps.
		const lengths = lengthsOf(playlist);
		expect(lengths).toHaveLength(30);
		let start = 0;
		for (const [n, l] of lengths.slice(0, -1).entries()) {
			expect(Math.min(Math.abs(l - 4.004), Math.abs(l - 3.9624)), `piece ${n}`).toBeLessThan(
				0.0015
			);
			start += l;
			expect(start).toBeGreaterThanOrEqual(4 * (n + 1));
			expect(start).toBeLessThan(4 * (n + 1) + 1001 / 24000);
		}
		// The playlist starts no run: the first piece asked does, where it is asked.
		expect(converted(long, 0)).toMatchObject({ picture: 240, pid: null, runs: [] });
	});

	it('writes H.264 High 4.2 in 8-bit 4:2:0 with the track copied, cut where ffmpeg’s own playlist cuts', async () => {
		const playlist = await (await askPicture(long, '0')).text();
		const names = piecesOf(playlist);
		const init = await ask(long, '0', names[0]);
		const first = await piece(names, 0);
		expect([init.status, first.status]).toEqual([200, 200]);
		const out = join(work, 'probe-picture.mp4');
		writeFileSync(
			out,
			Buffer.concat([Buffer.from(await init.arrayBuffer()), Buffer.from(await first.arrayBuffer())])
		);
		const streamsIn = JSON.parse(
			execFileSync('ffprobe', [
				...['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,profile,level,pix_fmt'],
				...['-of', 'json', out]
			]).toString()
		).streams as {
			codec_type: string;
			codec_name: string;
			profile?: string;
			level?: number;
			pix_fmt?: string;
		}[];
		rmSync(out, { force: true });
		expect(streamsIn.map((s) => [s.codec_type, s.codec_name])).toEqual([
			['video', 'h264'],
			['audio', 'ac3']
		]);
		expect(streamsIn[0]).toMatchObject({ profile: 'High', level: 42, pix_fmt: 'yuv420p' });
		// The run from the start ends, and its own playlist says where it cut.
		await expect.poll(() => converted(long, 0)?.runs[0]?.state, { timeout: 30_000 }).toBe('done');
		const own = readFileSync(join(converted(long, 0)!.dir, 'r1', 'ffmpeg.m3u8'), 'utf8');
		// To the millisecond: the file's times are Matroska's, in whole milliseconds.
		const mine = lengthsOf(playlist);
		const its = lengthsOf(own);
		expect(its).toHaveLength(mine.length);
		for (const [n, l] of its.slice(0, -1).entries())
			expect(Math.abs(l - mine[n]), `piece ${n}`).toBeLessThan(0.001);
		expect(its.at(-1)).toBeCloseTo(mine.at(-1)!, 1);
	}, 40_000);

	it('restarts at a piece far ahead, the old run gone by its pid, with the same init; a seek back starts nothing', async () => {
		process.env.FFMPEG = SLOW;
		const names = await namesFor(A);
		const init = await ask(long, '0', names[0]);
		expect(init.status).toBe(200);
		const initBytes = Buffer.from(await init.arrayBuffer());
		const [first] = running(long, 0);
		expect(first.from).toBe(0);
		expect(alive(first.pid!)).toBe(true);
		expect((await piece(names, 12)).status).toBe(200);
		expect(alive(first.pid!)).toBe(false);
		const c = converted(long, 0)!;
		expect(c.runs.map((r) => [r.from, r.state])).toEqual([
			[0, 'stopped'],
			[12, 'running']
		]);
		// Stopped for the restart, not failed: the copy answers on, and the far run's init is the one answered.
		expect(c.state).toBe('running');
		expect(readFileSync(join(c.dir, 'r2', 'init.mp4')).equals(initBytes)).toBe(true);
		const far = running(long, 0)[0].pid!;
		expect((await piece(names, 0)).status).toBe(200);
		expect(converted(long, 0)!.runs).toHaveLength(2);
		expect(running(long, 0).map((r) => r.pid)).toEqual([far]);
	}, 60_000);

	/**
	 * Piece [piece]'s first picture, and its sound's first and last packets
	 * (the last one's end), read off [init] and the piece's bytes together.
	 */
	const timesOf = (init: Buffer, piece: Buffer) => {
		const both = join(work, 'probe-seam.mp4');
		writeFileSync(both, Buffer.concat([init, piece]));
		const packets = (kind: 'v' | 'a') =>
			execFileSync('ffprobe', [
				...['-v', 'error', '-select_streams', `${kind}:0`],
				...['-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', both]
			])
				.toString()
				.trim()
				.split('\n')
				.map((l) => l.split(',').map(Number));
		const [v, a] = [packets('v'), packets('a')];
		rmSync(both, { force: true });
		const last = a.at(-1)!;
		return { picture: Math.min(...v.map(([t]) => t)), first: a[0][0], end: last[0] + last[1] };
	};

	// A far run's first piece meets the piece before it, which a run from the
	// start wrote: its sound starts where that piece's ends, so playing across
	// the seam finds no hole (a hole splits `buffered`, and hls.js skips past
	// it). And it starts no more than the encoder's reorder delay (libx264:
	// two frames) before its picture, as a run from the start's own piece
	// does: hls.js places a whole attach by whichever track starts first.
	// Each sound, copied and encoded, at 24 fps and at 12 (the delay doubled).
	for (const [fps, file] of [
		[24, offGrid],
		[12, offGrid12]
	] as const)
		for (const sound of ['copy', 'aac'] as const)
			it(`starts a far run’s ${sound === 'copy' ? 'copied' : 'encoded'} sound where the piece before it from a run from the start ends its own, two frames before its picture at most, with the same init (${fps} fps)`, async () => {
				const query = `?picture=240&holder=${A}${sound === 'aac' ? '&sound=aac' : ''}`;
				const names = piecesOf(await (await ask(file, '0', undefined, undefined, query)).text());
				const at = (i: number) => ask(file, '0', names[i + 1]);
				// The first piece asked is 48 s in, 6.3 s past the source's key frame at 41.7 s.
				const far = await at(12);
				expect(far.status).toBe(200);
				const init = Buffer.from(await (await ask(file, '0', names[0])).arrayBuffer());
				// A run from the start, asked next, writes 0 to 11 and stops at the far run's 12.
				expect((await at(0)).status).toBe(200);
				const c = repack.repackCopies().find((x) => x.entry === file && x.picture !== null)!;
				expect(c.sound).toBe(sound);
				expect(c.runs.map((r) => r.from)).toEqual([12, 0]);
				const before = join(c.dir, 'r2', '11.m4s');
				await expect.poll(() => existsSync(before), { timeout: 30_000 }).toBe(true);
				const cut = timesOf(init, Buffer.from(await far.arrayBuffer()));
				const prior = timesOf(init, readFileSync(before));
				expect(cut.picture).toBeCloseTo(48, 2);
				// No hole: the far run's sound starts at or before the piece before ends its own…
				expect(cut.first).toBeLessThanOrEqual(prior.end + 0.0005);
				// …and on the same packet, not seconds into it.
				expect(cut.first).toBeGreaterThanOrEqual(prior.end - 0.0005);
				// Not ahead of its picture by more than the reorder delay (and a ms of rounding).
				expect(cut.picture - cut.first).toBeLessThanOrEqual(2 / fps + 0.0015);
				expect(cut.picture - cut.first).toBeGreaterThan(0);
				expect(
					readFileSync(join(c.dir, 'r2', 'init.mp4')).equals(
						readFileSync(join(c.dir, 'r1', 'init.mp4'))
					)
				).toBe(true);
			}, 60_000);

	// A run stopped idle and taken over (`startRun`'s third place) starts its
	// successor through the same `convertArgs` as any far run, so the seam it
	// makes is the same: read here, on a copy whose run is a takeover's.
	it('starts the run a takeover makes where the piece before it from a run from the start ends its own, two frames before its picture at most, with the same init', async () => {
		// Two encodes nobody reads, on another copy: `-re` keeps them live.
		process.env.FFMPEG = SLOW;
		const [a, b] = await Promise.all([namesFor(A), namesFor(B)]);
		const [atA, atB] = await Promise.all([piece(a, 0), piece(b, 12)]);
		expect([atA.status, atB.status]).toEqual([200, 200]);
		const pids = running(long, 0).map((r) => r.pid!);
		expect(pids).toHaveLength(2);
		await new Promise((ok) => setTimeout(ok, repack.PIECE_WAIT_MS + 500));
		// The third player's runs are the real ffmpeg: `startRun` reads FFMPEG at each spawn.
		delete process.env.FFMPEG;
		const query = `?picture=240&holder=${C}`;
		const names = piecesOf(await (await ask(offGrid, '0', undefined, undefined, query)).text());
		const at = (i: number) => ask(offGrid, '0', names[i + 1]);
		const far = await at(12);
		expect(far.status).toBe(200);
		// The takeover: one of the idle runs is gone, and the far run is the third player's.
		await expect.poll(() => pids.filter((pid) => alive(pid)).length).toBe(1);
		const left = pids.filter((pid) => alive(pid));
		const c = () => repack.repackCopies().find((x) => x.entry === offGrid && x.picture !== null)!;
		expect(c().sound).toBe('copy');
		expect(c().runs.map((r) => r.from)).toEqual([12]);
		const init = Buffer.from(await (await ask(offGrid, '0', names[0])).arrayBuffer());
		// A run from the start, asked next, takes the far run's place or the room the takeover left.
		expect((await at(0)).status).toBe(200);
		expect(alive(left[0])).toBe(true);
		expect(c().runs.map((r) => r.from)).toEqual([12, 0]);
		const before = join(c().dir, 'r2', '11.m4s');
		await expect.poll(() => existsSync(before), { timeout: 30_000 }).toBe(true);
		const cut = timesOf(init, Buffer.from(await far.arrayBuffer()));
		const prior = timesOf(init, readFileSync(before));
		expect(cut.picture).toBeCloseTo(48, 2);
		expect(cut.first).toBeLessThanOrEqual(prior.end + 0.0005);
		expect(cut.first).toBeGreaterThanOrEqual(prior.end - 0.0005);
		expect(cut.picture - cut.first).toBeLessThanOrEqual(2 / 24 + 0.0015);
		expect(cut.picture - cut.first).toBeGreaterThan(0);
		expect(
			readFileSync(join(c().dir, 'r2', 'init.mp4')).equals(
				readFileSync(join(c().dir, 'r1', 'init.mp4'))
			)
		).toBe(true);
	}, 90_000);

	it('makes a far run’s init whole at that run’s first piece, with no run from the start', async () => {
		process.env.FFMPEG = SLOW;
		const names = await namesFor(A);
		expect((await piece(names, 12)).status).toBe(200);
		const t0 = Date.now();
		const init = await ask(long, '0', names[0]);
		expect(init.status).toBe(200);
		expect(Date.now() - t0).toBeLessThan(1000);
		expect(
			Buffer.from(await init.arrayBuffer())
				.subarray(4, 8)
				.toString()
		).toBe('ftyp');
		expect(converted(long, 0)!.runs.map((r) => r.from)).toEqual([12]);
	}, 40_000);

	it('keeps a run for each of two players far apart, and neither restarts the other', async () => {
		process.env.FFMPEG = SLOW;
		const [a, b] = await Promise.all([namesFor(A), namesFor(B)]);
		const [atA, atB] = await Promise.all([piece(a, 0), piece(b, 12)]);
		expect([atA.status, atB.status]).toEqual([200, 200]);
		const pids = running(long, 0).map((r) => r.pid!);
		expect(running(long, 0).map((r) => r.from)).toEqual([0, 12]);
		// Each plays on from its own run: the next piece is waited for, not restarted.
		const [nextA, nextB] = await Promise.all([piece(a, 1), piece(b, 13)]);
		expect([nextA.status, nextB.status]).toEqual([200, 200]);
		expect(running(long, 0).map((r) => r.pid)).toEqual(pids);
		for (const pid of pids) expect(alive(pid)).toBe(true);
	}, 60_000);

	it('runs at most two encodes at once: a third waits, then takes the run nobody read from', async () => {
		process.env.FFMPEG = SLOW;
		const [a, b, c] = await Promise.all([namesFor(A), namesFor(B), namesFor(C)]);
		await Promise.all([piece(a, 0), piece(b, 12)]);
		const pids = running(long, 0).map((r) => r.pid!);
		// Both players read on while the third asks: no run is free to give.
		const [third] = await Promise.all([
			piece(c, 24),
			piece(a, 1).then(() => piece(a, 2)),
			piece(b, 13).then(() => piece(b, 14))
		]);
		expect(third.status).toBe(503);
		expect(running(long, 0).map((r) => r.pid)).toEqual(pids);
		// Nobody reads either run for longer than a piece is waited for: the third takes one.
		await new Promise((ok) => setTimeout(ok, repack.PIECE_WAIT_MS + 500));
		expect((await piece(c, 24)).status).toBe(200);
		const now = running(long, 0);
		expect(now).toHaveLength(2);
		expect(now.map((r) => r.from)).toContain(24);
		expect(pids.filter((pid) => alive(pid))).toHaveLength(1);
	}, 90_000);

	it('answers 503 for an encode slower than the picture plays, and starts nothing more', async () => {
		process.env.FFMPEG = SLOW;
		const names = await namesFor(A);
		expect((await ask(long, '0', names[0])).status).toBe(200);
		const pid = running(long, 0)[0].pid;
		// `-re` writes piece 3 sixteen seconds in: near enough to wait for, too slow to come.
		const t0 = Date.now();
		expect((await piece(names, 3)).status).toBe(503);
		expect(Date.now() - t0).toBeGreaterThanOrEqual(repack.PIECE_WAIT_MS - 100);
		expect(running(long, 0).map((r) => r.pid)).toEqual([pid]);
	}, 40_000);

	it('stops a run with the last player reading it, and the copy with the last player, by the child each holds', async () => {
		process.env.FFMPEG = SLOW;
		const [a, b] = await Promise.all([namesFor(A), namesFor(B)]);
		await Promise.all([piece(a, 0), piece(b, 12)]);
		const runA = running(long, 0).find((r) => r.from === 0)!;
		const runB = running(long, 0).find((r) => r.from === 12)!;
		const dir = converted(long, 0)!.dir;
		// Another mode's let-go is not this copy's.
		expect((await letGoOf(long, '0', `?holder=${B}`)).status).toBe(204);
		expect(alive(runB.pid!)).toBe(true);
		expect((await letGoOf(long, '0', `?picture=240&holder=${B}`)).status).toBe(204);
		expect(alive(runB.pid!)).toBe(false);
		expect(alive(runA.pid!)).toBe(true);
		expect(converted(long, 0)!.holders).toEqual([A]);
		expect((await letGoOf(long, '0', `?picture=240&holder=${A}`)).status).toBe(204);
		expect(alive(runA.pid!)).toBe(false);
		expect(existsSync(dir)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
	}, 40_000);

	it('starts nothing for an ask still waiting when its copy is let go, or when its player gives up', async () => {
		process.env.FFMPEG = SLOW_COUNTED;
		rmSync(RAN, { force: true });
		const runsStarted = () =>
			existsSync(RAN) ? readFileSync(RAN, 'utf8').trim().split('\n').length : 0;
		const names = await namesFor(A);
		expect((await ask(long, '0', names[0])).status).toBe(200);
		const dir = converted(long, 0)!.dir;
		const [run] = running(long, 0);
		// Piece 3 is near enough to wait for: the player leaves while it waits.
		const waiting = piece(names, 3);
		await new Promise((ok) => setTimeout(ok, 500));
		expect((await letGoOf(long, '0', `?picture=240&holder=${A}`)).status).toBe(204);
		expect((await waiting).status).toBe(502);
		expect(alive(run.pid!)).toBe(false);
		await new Promise((ok) => setTimeout(ok, 300));
		expect(existsSync(dir)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
		// The run the init's ask started, and no other.
		expect(runsStarted()).toBe(1);
		// A far ask its player gave up on before the wait: no run there.
		const b = await namesFor(B);
		const gaveUp = new AbortController();
		gaveUp.abort();
		expect((await ask(long, '0', b[13], gaveUp.signal)).status).toBe(499);
		expect(converted(long, 0)?.runs ?? []).toEqual([]);
		expect(runsStarted()).toBe(1);
	}, 40_000);

	it('tone-maps an HDR picture where this ffmpeg has zscale, and the copy reads back as BT.709', async () => {
		process.env.FFMPEG = COUNTED;
		rmSync(RAN, { force: true });
		const source = execFileSync('ffprobe', [
			...['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer'],
			...['-of', 'csv=p=0', join(show, 'hdr.mkv')]
		])
			.toString()
			.trim();
		expect(source).toBe('smpte2084');
		const names = piecesOf(
			await (await ask(hdr, '0', undefined, undefined, '?picture=240')).text()
		);
		const init = await ask(hdr, '0', names[0]);
		const first = await ask(hdr, '0', names[1]);
		expect([init.status, first.status]).toEqual([200, 200]);
		const out = join(work, 'probe-hdr.mp4');
		writeFileSync(
			out,
			Buffer.concat([Buffer.from(await init.arrayBuffer()), Buffer.from(await first.arrayBuffer())])
		);
		const read = execFileSync('ffprobe', [
			...['-v', 'error', '-select_streams', 'v:0'],
			...['-show_entries', 'stream=codec_name,pix_fmt,color_transfer,color_primaries'],
			...['-of', 'csv=p=0', out]
		])
			.toString()
			.trim();
		rmSync(out, { force: true });
		expect(read).toBe('h264,yuv420p,bt709,bt709');
		const runs = readFileSync(RAN, 'utf8')
			.split('\n')
			.filter((l) => l.includes('hls_segment_filename'));
		expect(runs).toHaveLength(1);
		expect(runs[0]).toContain('zscale=t=linear');
		expect(runs[0]).toContain('tonemap=tonemap=hable');
	}, 30_000);

	it('converts an HDR picture as it is where this ffmpeg has no zscale, and never tone-maps an SDR one', async () => {
		process.env.FFMPEG = NO_ZSCALE;
		rmSync(RAN, { force: true });
		const names = piecesOf(
			await (await ask(hdr, '0', undefined, undefined, '?picture=240')).text()
		);
		expect((await ask(hdr, '0', names[1])).status).toBe(200);
		await repack.stopRepacks();
		process.env.FFMPEG = COUNTED;
		const sdr = await namesFor();
		expect((await piece(sdr, 0)).status).toBe(200);
		const runs = readFileSync(RAN, 'utf8')
			.split('\n')
			.filter((l) => l.includes('hls_segment_filename'));
		expect(runs).toHaveLength(2);
		for (const r of runs) expect(r).not.toContain('zscale');
		expect(runs[0]).toContain(join(show, 'hdr.mkv'));
		expect(runs[1]).toContain(join(show, 'long.mkv'));
	}, 30_000);

	it('fails as a whole when a run fails: its pieces go, and asks answer 502', async () => {
		process.env.FFMPEG = FULL_RUN;
		const names = await namesFor();
		expect((await ask(long, '0', names[0])).status).toBe(502);
		expect((await piece(names, 0)).status).toBe(502);
		const dir = converted(long, 0)!.dir;
		await expect.poll(() => existsSync(dir), { timeout: 5000 }).toBe(false);
	}, 20_000);

	it('answers 502 where this ffmpeg makes no H.264, with nothing started', async () => {
		process.env.FFMPEG = NO_H264;
		expect((await askPicture(long, '0')).status).toBe(502);
		expect(repack.repackCopies()).toEqual([]);
	});

	it('answers 404 for a height it does not offer, or one written another way, with nothing started', async () => {
		for (const h of ['480', '1080', '0240', '24', '24000', 'abc', '', '240p'])
			expect((await askPicture(long, '0', h)).status, h).toBe(404);
		const version = piecesOf(await (await ask(long, '0')).text())[0].split('.')[0];
		await repack.stopRepacks();
		expect((await ask(long, '0', `${version}.p480.0.m4s`)).status).toBe(404);
		expect((await ask(long, '0', `${version}.p240.30.m4s`)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
	});

	it('is a copy of its own: the plain and the converted one never answer for each other', async () => {
		process.env.FFMPEG = SLOW;
		const plain = piecesOf(await (await ask(long, '1')).text());
		const conv = piecesOf(await (await askPicture(long, '1')).text());
		expect(plain.some((n) => conv.includes(n))).toBe(false);
		const all = repack.repackCopies();
		expect(all.map((c) => c.picture).sort()).toEqual([240, null]);
		expect(new Set(all.map((c) => c.dir)).size).toBe(2);
	}, 20_000);
});

describe('a subtitle track drawn as pictures', () => {
	const A = holderOf('a');
	/** The converted copy's playlist with subtitle track [burn] drawn in, as the player asks for it. */
	const askBurned = (burn: string | number = 1, h = 240, holder?: string) =>
		ask(
			pgs,
			'0',
			undefined,
			undefined,
			`?picture=${h}&burn=${burn}${holder ? `&holder=${holder}` : ''}`
		);
	/** The colour at the box's middle at [t] seconds, read off the init and piece 0 of [playlist]. */
	async function colourAt(playlist: string, t: number[]) {
		const names = piecesOf(playlist);
		const init = await ask(pgs, '0', names[0]);
		const first = await ask(pgs, '0', names[1]);
		expect([init.status, first.status]).toEqual([200, 200]);
		const out = join(work, `probe-burn-${t.join('-')}.mp4`);
		writeFileSync(
			out,
			Buffer.concat([Buffer.from(await init.arrayBuffer()), Buffer.from(await first.arrayBuffer())])
		);
		try {
			return t.map((at) => pixelAt(out, at, BOX.x + BOX.w / 2, BOX.y + BOX.h / 2));
		} finally {
			rmSync(out, { force: true });
		}
	}
	const green = ([r, g, b]: number[]) => g > 200 && r < 60 && b < 60;

	it('names the track in what the file holds, lists it as a subtitle as before, and no other file has one', async () => {
		expect(
			execFileSync('ffprobe', [
				...['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=codec_name'],
				...['-of', 'csv=p=0', join(show, 'pgs.mkv')]
			])
				.toString()
				.trim()
				.split('\n')
		).toEqual(['subrip', 'hdmv_pgs_subtitle']);
		const q = (await streams.episodeStreams(pgs, false))!.servers[0].qualities[0];
		expect(q.subtitles).toEqual([
			{ lang: 'EN', src: `/api/anime/file/${pgs}/subtitle/0` },
			{ lang: 'EN-2', src: `/api/anime/file/${pgs}/subtitle/1` }
		]);
		expect(q.holds?.burns).toEqual([1]);
		expect(q.holds?.pictures?.map((p) => p.height)).toEqual([240]);
		// As WebVTT, as at the base: the text track reads, the pictures are a 404
		// (ffmpeg's "only possible from text to text or bitmap to bitmap"), and
		// the player never asks it.
		const vtt = async (n: number) => {
			const url = new URL(`http://tsundoku.test/api/anime/file/${pgs}/subtitle/${n}`);
			const event = {
				params: { entry: String(pgs), n: String(n) },
				cookies: { get: () => undefined },
				url
			};
			try {
				return (
					await subtitleRoute.GET(event as unknown as Parameters<typeof subtitleRoute.GET>[0])
				).status;
			} catch (e) {
				if (isHttpError(e)) return e.status;
				throw e;
			}
		};
		expect([await vtt(0), await vtt(1)]).toEqual([200, 404]);
		for (const id of [two, hd, avc])
			expect(
				(await streams.episodeStreams(id, false))!.servers[0].qualities[0].holds?.burns,
				String(id)
			).toBeUndefined();
		expect(repack.repackCopies()).toEqual([]);
	});

	it('draws it into the converted copy: green where a display set shows, the picture as it is where none does', async () => {
		process.env.FFMPEG = COUNTED;
		rmSync(RAN, { force: true });
		const res = await askBurned();
		expect(res.status).toBe(200);
		const playlist = await res.text();
		expect(piecesOf(playlist).every((n) => n.includes('.p240.b1.'))).toBe(true);
		// Shown from 1 s to 3 s: at 2 s the box is the track's green, before it the test picture's.
		const [before, shown] = await colourAt(playlist, [0.5, 2]);
		expect(green(shown), String(shown)).toBe(true);
		expect(green(before), String(before)).toBe(false);
		const runs = readFileSync(RAN, 'utf8')
			.split('\n')
			.filter((l) => l.includes('hls_segment_filename'));
		expect(runs).toHaveLength(1);
		expect(runs[0]).toContain('[pic][0:s:1]overlay=eof_action=pass[drawn]');
		expect(repack.repackCopies()).toMatchObject([{ entry: pgs, picture: 240, burn: 1 }]);
		// The same height with nothing drawn is a copy of its own, and never green there.
		await repack.stopRepacks();
		const [plain] = await colourAt(
			await (await ask(pgs, '0', undefined, undefined, '?picture=240')).text(),
			[2]
		);
		expect(green(plain), String(plain)).toBe(false);
	}, 40_000);

	it('is a copy of its own, held and let go by its own address', async () => {
		process.env.FFMPEG = SLOW;
		const burned = piecesOf(await (await askBurned(1, 240, A)).text());
		const plain = piecesOf(
			await (await ask(pgs, '0', undefined, undefined, `?picture=240&holder=${A}`)).text()
		);
		expect(burned.some((n) => plain.includes(n))).toBe(false);
		expect(
			repack
				.repackCopies()
				.map((c) => c.burn)
				.sort()
		).toEqual([1, null]);
		// The plain one's let-go leaves the burned one, and the burned one's stops it.
		expect((await letGoOf(pgs, '0', `?picture=240&holder=${A}`)).status).toBe(204);
		expect(repack.repackCopies().map((c) => c.burn)).toEqual([1]);
		expect((await letGoOf(pgs, '0', `?picture=240&burn=1&holder=${A}`)).status).toBe(204);
		expect(repack.repackCopies()).toEqual([]);
		expect((await letGoOf(pgs, '0', `?picture=240&burn=x&holder=${A}`)).status).toBe(404);
	}, 20_000);

	it('answers 404 for a text track, one the file does not have, one written another way, or no converted picture, with nothing started', async () => {
		for (const b of ['0', '2', '31', '32', '01', '-1', 'x', ''])
			expect((await askBurned(b)).status, b).toBe(404);
		expect((await ask(pgs, '0', undefined, undefined, '?burn=1')).status).toBe(404);
		// A file with no such track at all.
		expect((await ask(long, '0', undefined, undefined, '?picture=240&burn=0')).status).toBe(404);
		const version = piecesOf(await (await askBurned()).text())[0].split('.')[0];
		await repack.stopRepacks();
		expect((await ask(pgs, '0', `${version}.p240.b0.0.m4s`)).status).toBe(404);
		expect((await ask(pgs, '0', `${version}.p240.b2.init.mp4`)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
	});
});

describe('the copy’s routes', () => {
	it('answer 404 for a hidden series’ episode with reveal off, playlist and piece alike, with nothing started', async () => {
		// The hidden file's own pieces, by its own version: a name the guard alone refuses.
		const version = repack.fileVersion(join(secretShow, 'two.mkv'))!;
		expect(version).not.toBe(repack.fileVersion(join(show, 'two.mkv')));
		expect((await ask(hidden, '1')).status).toBe(404);
		expect((await ask(hidden, '1', `${version}.init.mp4`)).status).toBe(404);
		expect((await ask(hidden, '1', `${version}.0.m4s`)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
	});

	it('answer 404 for a bad track or piece, with nothing started', async () => {
		const version = repack.fileVersion(join(show, 'two.mkv'))!;
		for (const n of ['2', '-1', 'x', '01', '1.0', '32', ' 1'])
			expect((await ask(two, n)).status, n).toBe(404);
		// A one-track file has no track 1.
		expect((await ask(one, '1')).status).toBe(404);
		for (const piece of [
			'../two.mkv',
			'0.m4s',
			'init.mp4',
			`${version}.8.m4s`,
			`${version}.-1.m4s`,
			`${version}.01.m4s`,
			`${version}.0.ts`,
			`${version}/../0.m4s`,
			`0-0.0.m4s`
		])
			expect((await ask(two, '1', piece)).status, piece).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});
});

describe('the pure parts', () => {
	it('cuts where ffmpeg does, from the file’s first time, never twice at one place', () => {
		const at = (pts: number, key = false) => ({ pts, dur: 1 / 12, key });
		const packets = [0, 1.5, 3, 7.25, 8, 13, 13.5, 20, 26].map((t) => at(t, true));
		expect(repack.cutsOf(packets)).toEqual({ starts: [0, 7.25, 8, 13, 20, 26], end: 26.083 });
		// A file that starts at 10 s cuts at the same places, counted from 10.
		expect(
			repack.cutsOf(
				packets.map((p) => ({ ...p, pts: p.pts + 10 })),
				10
			)!.starts
		).toEqual([0, 7.25, 8, 13, 20, 26]);
		// One key frame: one piece, the whole file.
		expect(repack.cutsOf([at(0, true), at(5), at(9)])).toEqual({ starts: [0], end: 9.083 });
		expect(repack.cutsOf([])).toBeNull();
	});

	it('names a piece by the file’s version and the copy’s sound, and nothing else', () => {
		expect(repack.pieceName('ab-cd.init.mp4')).toEqual({
			version: 'ab-cd',
			sound: 'copy',
			index: 'init'
		});
		expect(repack.pieceName('ab-cd.12.m4s')).toEqual({
			version: 'ab-cd',
			sound: 'copy',
			index: 12
		});
		expect(repack.pieceName('ab-cd.aac.init.mp4')).toEqual({
			version: 'ab-cd',
			sound: 'aac',
			index: 'init'
		});
		expect(repack.pieceName('ab-cd.aac.3.m4s')).toEqual({
			version: 'ab-cd',
			sound: 'aac',
			index: 3
		});
		const h = holderOf('7');
		expect(repack.pieceName(`ab-cd.aac.${h}.3.m4s`)).toEqual({
			version: 'ab-cd',
			sound: 'aac',
			holder: h,
			index: 3
		});
		expect(repack.pieceName(`ab-cd.${h}.init.mp4`)).toEqual({
			version: 'ab-cd',
			sound: 'copy',
			holder: h,
			index: 'init'
		});
		for (const bad of [
			'ab-cd.012.m4s',
			'abcd.1.m4s',
			'ab-cd.1.mp4',
			'AB-cd.1.m4s',
			'ab-cd.1.m4s/',
			'ab-cd.aac.aac.1.m4s',
			'ab-cd.copy.1.m4s',
			'ab-cd.mp3.1.m4s',
			'ab-cd.aac1.m4s',
			'ab-cd.aac.init.m4s',
			`ab-cd.${holderOf('A')}.1.m4s`,
			`ab-cd.${holderOf('a').slice(1)}.1.m4s`,
			`ab-cd.${holderOf('a')}.aac.1.m4s`,
			`ab-cd.${holderOf('a')}.${holderOf('b')}.1.m4s`
		])
			expect(repack.pieceName(bad), bad).toBeNull();
	});

	it('writes the converted copy’s address apart from the plain one, and reads no other sound', () => {
		expect(repack.copyRoute(4, 1)).toBe('/api/anime/file/4/audio/1');
		expect(repack.copyRoute(4, 0, 'aac')).toBe('/api/anime/file/4/audio/0?sound=aac');
		expect(repack.soundParam(null)).toBe('copy');
		expect(repack.soundParam('aac')).toBe('aac');
		// One address per copy: the plain one is never also `?sound=copy`.
		for (const bad of ['', 'copy', 'AAC', 'opus', 'aac '])
			expect(repack.soundParam(bad), bad).toBeNull();
		const cuts = { starts: [0, 4], end: 6 };
		const plain = repack.playlistOf(cuts, '/x', 'ab-cd');
		const aac = repack.playlistOf(cuts, '/x', 'ab-cd', 'aac');
		expect(piecesOf(plain)).toEqual(['ab-cd.init.mp4', 'ab-cd.0.m4s', 'ab-cd.1.m4s']);
		expect(piecesOf(aac)).toEqual(['ab-cd.aac.init.mp4', 'ab-cd.aac.0.m4s', 'ab-cd.aac.1.m4s']);
		// The same cuts either way: the picture is copied in both.
		expect(lengthsOf(aac)).toEqual(lengthsOf(plain));
		for (const n of piecesOf(aac)) expect(repack.pieceName(n)?.sound, n).toBe('aac');
	});

	it('writes a converted picture’s address and names apart from every other copy’s, and reads no other height', () => {
		expect(repack.copyRoute(4, 1, 'copy', 720)).toBe('/api/anime/file/4/audio/1?picture=720');
		expect(repack.copyRoute(4, 1, 'aac', 720)).toBe(
			'/api/anime/file/4/audio/1?sound=aac&picture=720'
		);
		expect(repack.pictureParam(null)).toBeNull();
		expect(repack.pictureParam('720')).toBe(720);
		expect(repack.pictureParam('2160')).toBe(2160);
		for (const bad of ['', '0', '7', '0720', '72O', '12345', '720 ', '-720', '720p'])
			expect(repack.pictureParam(bad), bad).toBeUndefined();
		const cuts = { starts: [0, 4], end: 6 };
		const h = holderOf('7');
		expect(piecesOf(repack.playlistOf(cuts, '/x', 'ab-cd', 'aac', h, 720))).toEqual([
			`ab-cd.aac.p720.${h}.init.mp4`,
			`ab-cd.aac.p720.${h}.0.m4s`,
			`ab-cd.aac.p720.${h}.1.m4s`
		]);
		expect(repack.pieceName(`ab-cd.aac.p720.${h}.1.m4s`)).toEqual({
			version: 'ab-cd',
			sound: 'aac',
			picture: 720,
			holder: h,
			index: 1
		});
		expect(repack.pieceName('ab-cd.p180.init.mp4')).toEqual({
			version: 'ab-cd',
			sound: 'copy',
			picture: 180,
			index: 'init'
		});
		for (const bad of [
			'ab-cd.p0720.1.m4s',
			'ab-cd.p7.1.m4s',
			'ab-cd.p12345.1.m4s',
			'ab-cd.p720.aac.1.m4s',
			`ab-cd.${h}.p720.1.m4s`,
			'ab-cd.p720p.1.m4s',
			'ab-cd.P720.1.m4s'
		])
			expect(repack.pieceName(bad), bad).toBeNull();
	});

	it('writes a drawn track into a converted copy’s address and names alone, after its height, and reads no other', () => {
		expect(repack.copyRoute(4, 1, 'copy', 720, 2)).toBe(
			'/api/anime/file/4/audio/1?picture=720&burn=2'
		);
		expect(repack.copyRoute(4, 1, 'aac', 720, 0)).toBe(
			'/api/anime/file/4/audio/1?sound=aac&picture=720&burn=0'
		);
		// No picture converted, nothing drawn.
		expect(repack.copyRoute(4, 1, 'copy', null, 2)).toBe('/api/anime/file/4/audio/1');
		expect(repack.burnParam(null)).toBeNull();
		for (const [raw, n] of [
			['0', 0],
			['9', 9],
			['31', 31]
		] as const)
			expect(repack.burnParam(raw)).toBe(n);
		for (const bad of ['', '32', '01', '-1', '1.0', 'b1', ' 1'])
			expect(repack.burnParam(bad), bad).toBeUndefined();
		const cuts = { starts: [0, 4], end: 6 };
		const h = holderOf('7');
		expect(piecesOf(repack.playlistOf(cuts, '/x', 'ab-cd', 'copy', h, 480, 3))).toEqual([
			`ab-cd.p480.b3.${h}.init.mp4`,
			`ab-cd.p480.b3.${h}.0.m4s`,
			`ab-cd.p480.b3.${h}.1.m4s`
		]);
		expect(repack.pieceName(`ab-cd.aac.p480.b3.${h}.1.m4s`)).toEqual({
			version: 'ab-cd',
			sound: 'aac',
			picture: 480,
			burn: 3,
			holder: h,
			index: 1
		});
		expect(repack.pieceName('ab-cd.p480.b31.init.mp4')).toMatchObject({ burn: 31 });
		for (const bad of [
			'ab-cd.b3.1.m4s',
			'ab-cd.b3.p480.1.m4s',
			'ab-cd.p480.b32.1.m4s',
			'ab-cd.p480.b03.1.m4s',
			`ab-cd.p480.${h}.b3.1.m4s`,
			'ab-cd.p480.B3.1.m4s'
		])
			expect(repack.pieceName(bad), bad).toBeNull();
	});

	it('draws a track after the tone-map and before the scale, onto the picture alone', () => {
		const picture = {
			encoder: 'libx264' as const,
			height: 720,
			width: 1920,
			own: 1080,
			tonemap: false,
			threads: 5
		};
		const at = (flag: string, args: string[]) => args[args.indexOf(flag) + 1];
		const drawn = convert.pictureArgs({ ...picture, burn: 2 }, 0, 0);
		expect(drawn).not.toContain('-vf');
		expect(at('-filter_complex', drawn)).toBe(
			'[0:v:0]null[pic];[pic][0:s:2]overlay=eof_action=pass[drawn];' +
				'[drawn]scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p[v]'
		);
		expect(at('-map', drawn)).toBe('[v]');
		const toned = convert.pictureArgs({ ...picture, height: 1080, tonemap: true, burn: 0 }, 0, 0);
		expect(at('-filter_complex', toned)).toMatch(
			/^\[0:v:0\]zscale=t=linear:npl=100,.*,zscale=t=bt709:m=bt709:r=tv,null\[pic\];\[pic\]\[0:s:0\]overlay=eof_action=pass\[drawn\];\[drawn\]format=yuv420p\[v\]$/
		);
		// Nothing drawn: the filters as they were.
		for (const burn of [undefined, null])
			expect(at('-vf', convert.pictureArgs({ ...picture, burn }, 0, 0))).toBe(
				'scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p'
			);
		// A run carries it, and the track's own clock is seeked with the picture.
		const far = convert.convertArgs({
			input: 'in.mkv',
			picture: { ...picture, burn: 1 },
			track: 0,
			sound: ['-c:a', 'copy'],
			dir: 'd',
			index: 3,
			start: 12,
			clock: { frame: 1 / 24, rate: 48000, origin: 0 }
		});
		expect(far.indexOf('-ss')).toBeLessThan(far.indexOf('-i'));
		// The track drawn is the picture's input's, seeked to the cut, not the sound's.
		expect(at('-filter_complex', far)).toContain('[pic][0:s:1]overlay');
		expect(at('-map', far.slice(far.indexOf('-map', far.indexOf('[v]'))))).toBe('1:a:0');
	});

	it('converts at the file’s own height where it fits 1080p, else 1080, then each lower one of the ladder', () => {
		const rows: [number | null, number | null, number[]][] = [
			[1920, 1080, [1080, 720, 480]],
			[3840, 2160, [1080, 720, 480]],
			[1920, 800, [800, 720, 480]],
			[1440, 1080, [1080, 720, 480]],
			[1280, 720, [720, 480]],
			[854, 480, [480]],
			[640, 360, [360]],
			// A small file is converted at its own size, and nothing lower is offered.
			[320, 180, [180]],
			[2048, 1080, [1080, 720, 480]],
			[null, 1080, []],
			[1920, null, []],
			[0, 0, []]
		];
		for (const [w, h, want] of rows)
			expect(convert.pictureHeights(w, h), `${w}x${h}`).toEqual(want);
		expect([1080, 800, 720, 600, 480, 180].map(convert.rateFor)).toEqual([
			'6M',
			'6M',
			'3M',
			'3M',
			'1.5M',
			'1.5M'
		]);
		expect([20, 8, 4, 3, 1].map((n) => convert.threadsEach(n))).toEqual([5, 2, 1, 1, 1]);
		expect(convert.isHdr('smpte2084')).toBe(true);
		expect(convert.isHdr('arib-std-b67')).toBe(true);
		for (const t of ['bt709', 'bt2020-10', null, undefined]) expect(convert.isHdr(t)).toBe(false);
	});

	it('writes a converted run’s arguments: a seek and the same clock from a far piece, key frames on the grid alone', () => {
		const picture = {
			encoder: 'libx264' as const,
			height: 720,
			width: 1920,
			own: 1080,
			tonemap: false,
			threads: 5
		};
		const sound = ['-c:a', 'copy'];
		// 23.976 fps, a 48 kHz track from the file's start.
		const clock = { frame: 1001 / 24000, rate: 48000, origin: 0 };
		const at0 = convert.convertArgs({
			input: 'in.mkv',
			picture,
			track: 1,
			sound,
			dir: 'd',
			index: 0,
			start: 0,
			clock
		});
		const at = (flag: string, args: string[]) => args[args.indexOf(flag) + 1];
		expect(at0.slice(0, 7)).toEqual(['-nostdin', '-v', 'error', '-threads', '5', '-i', 'in.mkv']);
		expect(at0).not.toContain('-ss');
		// A run from the start reads the file once, its sound as it was: nothing before it to meet.
		expect(at0.filter((a) => a === '-i')).toHaveLength(1);
		expect(at0).not.toContain('-bsf:a');
		expect(at0).not.toContain('-output_ts_offset');
		expect(at('-vf', at0)).toBe(
			'scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p'
		);
		expect(at('-force_key_frames', at0)).toBe('expr:gte(t+0.000+0.0005,(n_forced+1)*4)');
		expect(at('-c:v', at0)).toBe('libx264');
		expect(at('-maxrate', at0)).toBe('3M');
		expect(at('-bufsize', at0)).toBe('6M');
		expect(at('-g', at0)).toBe('100000');
		expect(at('-sc_threshold', at0)).toBe('0');
		expect(at('-map', at0)).toBe('0:v:0');
		expect(
			at0.slice(
				at0.indexOf('-map', at0.indexOf('-map') + 1),
				at0.indexOf('-map', at0.indexOf('-map') + 1) + 4
			)
		).toEqual(['-map', '0:a:1', '-c:a', 'copy']);
		expect(at('-hls_time', at0)).toBe('1');
		expect(at('-hls_segment_options', at0)).toBe('movflags=+frag_discont');
		expect(at('-avoid_negative_ts', at0)).toBe('disabled');
		expect(at('-start_number', at0)).toBe('0');
		expect(at0.at(-1)).toBe(join('d', 'ffmpeg.m3u8'));
		const far = convert.convertArgs({
			input: 'in.mkv',
			picture,
			track: 1,
			sound,
			dir: 'd',
			index: 12,
			start: 48.048,
			clock
		});
		// The seek is before the input, and the pieces keep the clock of a run from the start.
		expect(far.indexOf('-ss')).toBeLessThan(far.indexOf('-i'));
		expect(at('-ss', far)).toBe('48.048');
		expect(at('-output_ts_offset', far)).toBe('48.048');
		expect(at('-start_number', far)).toBe('12');
		expect(at('-force_key_frames', far)).toBe('expr:gte(t+48.048+0.0005,(n_forced+13)*4)');
		// The picture's arguments are a run from the start's, but for the cut.
		expect(at('-vf', far)).toBe(at('-vf', at0));
		// The sound has an input of its own, seeked to where the piece before
		// ends its sound: the key frame's decode time, libx264's two frames
		// before the cut (83 ms), to the whole millisecond at or before it.
		// Copied, it drops what comes before that, and its packets go back
		// onto the picture's clock by the seeks' distance.
		const second = far.indexOf('-i', far.indexOf('-i') + 1);
		expect(far.slice(second - 2, second + 2)).toEqual(['-ss', '47.964000', '-i', 'in.mkv']);
		expect(second).toBeLessThan(far.indexOf('-map'));
		const sounds = (args: string[]) => args.slice(args.indexOf('-map', args.indexOf('-map') + 1));
		expect(sounds(far).slice(0, 8)).toEqual([
			'-map',
			'1:a:1',
			'-c:a',
			'copy',
			'-copypriorss:a',
			'0',
			'-bsf:a',
			'setts=ts=TS-0.084000/TB'
		]);
		const aac = convert.convertArgs({
			input: 'in.mkv',
			picture,
			track: 1,
			sound: ['-c:a', 'aac', '-b:a', '128k'],
			dir: 'd',
			index: 12,
			start: 48.048,
			clock
		});
		// Encoded, it starts on a run from the start's AAC frame grid (1024
		// samples), at its first point past the decode time (2249 frames,
		// 47.978667 s); the seek cuts it there, and the encoder's priming packet
		// is dropped, so every packet is at one of a run from the start's.
		const second2 = aac.indexOf('-i', aac.indexOf('-i') + 1);
		expect(aac.slice(second2 - 2, second2 + 2)).toEqual(['-ss', '47.978667', '-i', 'in.mkv']);
		expect(sounds(aac).slice(0, 8)).toEqual([
			'-map',
			'1:a:1',
			'-c:a',
			'aac',
			'-b:a',
			'128k',
			'-bsf:a',
			'noise=drop=not(n),setts=ts=TS-0.069333/TB'
		]);
		expect(aac).not.toContain('-copypriorss:a');
		expect(at0).not.toContain('-copypriorss:a');
		// The margin is worked out per copy: twice the time at 12 fps, none
		// for an encoder with no B-frames, and off the grid with no rate read.
		const from = (o: Partial<Parameters<typeof convert.soundFrom>[0]>) =>
			convert.soundFrom({
				start: 48,
				encoder: 'libx264',
				encoded: false,
				clock: { frame: 1 / 24, rate: 48000, origin: 0 },
				...o
			});
		expect(from({})).toBe(47.916);
		expect(from({ clock: { frame: 1 / 12, rate: 48000, origin: 0 } })).toBe(47.832);
		expect(from({ encoder: 'libopenh264' })).toBe(47.999);
		expect(from({ encoded: true })).toBeCloseTo(2247 * (1024 / 48000), 6);
		expect(from({ encoded: true, clock: { frame: 1 / 24, rate: null, origin: 0 } })).toBe(
			47.916166
		);
		// A track that starts 37 ms in has its grid from there.
		expect(
			from({ encoded: true, clock: { frame: 1 / 24, rate: 48000, origin: 0.037 } })
		).toBeCloseTo(0.037 + 2245 * (1024 / 48000), 4);
		// At its own size, an even one, nothing is scaled; an odd one is made even.
		const own = convert.pictureArgs({ ...picture, height: 1080 }, 0, 0);
		expect(at('-vf', own)).toBe('format=yuv420p');
		expect(at('-maxrate', own)).toBe('6M');
		expect(
			at('-vf', convert.pictureArgs({ ...picture, width: 853, own: 479, height: 479 }, 0, 0))
		).toBe('scale=w=trunc(iw/2)*2:h=trunc(ih/2)*2,format=yuv420p');
	});

	it('takes a picture’s frame time from its rate where its rounded steps agree, and from the steps where they do not', async () => {
		// Matroska writes milliseconds: 29.97 fps steps are 33 and 34 ms, 12 fps 83 and 84.
		const rounded = (fps: number, n = 25) =>
			Array.from({ length: n }, (_, i) => ({
				pts: Math.round((i * 1000) / fps) / 1000,
				dur: 0,
				key: i === 0
			}));
		expect(repack.frameOf(rounded(30000 / 1001), '30000/1001')).toBe(1001 / 30000);
		expect(repack.frameOf(rounded(12), '12/1')).toBe(1 / 12);
		expect(repack.frameOf(rounded(24000 / 1001), '24000/1001')).toBe(1001 / 24000);
		// No rate read, or one that is not a rate: the steps' middle, as before.
		expect(repack.frameOf(rounded(30000 / 1001))).toBeCloseTo(0.033, 9);
		expect(repack.frameOf(rounded(30000 / 1001), '0/0')).toBeCloseTo(0.033, 9);
		// A rate the steps do not show (a variable-rate file's, the timebase's):
		// the steps.
		expect(repack.frameOf(rounded(30000 / 1001), '1000/1')).toBeCloseTo(0.033, 9);
		expect(repack.frameOf(rounded(30000 / 1001), '60/1')).toBeCloseTo(0.033, 9);
		// No packets read: the rate alone.
		expect(repack.frameOf([], '25/1')).toBe(0.04);
		expect(repack.frameOf([])).toBe(0);
		// Read off the files: their rates, not their rounded steps.
		for (const [file, frame] of [
			['off-grid-12.mkv', 1 / 12],
			['off-grid.mkv', 1 / 24],
			['long.mkv', 1001 / 24000]
		] as const)
			expect((await repack.fileFacts(join(show, file), 'frame')).frame, file).toBe(frame);
		// At 29.97 fps libx264's margin is two of those frames and half a millisecond.
		expect(
			convert.soundFrom({
				start: 48.048,
				encoder: 'libx264',
				encoded: false,
				clock: { frame: 1001 / 30000, rate: 48000, origin: 0 }
			})
		).toBe(47.98);
	});

	it('trials an encoder on the copy’s own picture arguments, into nothing', () => {
		const args = convert.trialArgs('h264_vaapi');
		expect(args.slice(0, 5)).toEqual([
			'-nostdin',
			'-v',
			'error',
			'-vaapi_device',
			'/dev/dri/renderD128'
		]);
		expect(args.slice(args.indexOf('-i') - 2, args.indexOf('-i') + 2)).toEqual([
			'-f',
			'lavfi',
			'-i',
			'testsrc2=s=1280x720:r=24:d=1'
		]);
		expect(args).toContain('h264_vaapi');
		expect(args.slice(-4)).toEqual(['-an', '-f', 'null', '-']);
	});

	it('encodes a converted track with the native AAC encoder, at 64 kb/s a channel, 5.1 at most', () => {
		const at = (o: Partial<Parameters<typeof repack.copyArgs>[0]>) => {
			const a = repack.copyArgs({ input: 'in.mkv', track: 1, dir: 'd', ...o });
			return a.slice(a.indexOf('-c:v'), a.indexOf('-f'));
		};
		expect(at({})).toEqual(['-c:v', 'copy', '-c:a', 'copy']);
		expect(at({ sound: 'copy', channels: 8 })).toEqual(['-c:v', 'copy', '-c:a', 'copy']);
		expect(at({ sound: 'aac', channels: 2 })).toEqual([
			'-c:v',
			'copy',
			'-c:a',
			'aac',
			'-b:a',
			'128k'
		]);
		// A mono track still gets a clean stereo's rate; an unread one is taken as stereo.
		expect(at({ sound: 'aac', channels: 1 })).toContain('128k');
		expect(at({ sound: 'aac', channels: null })).toContain('128k');
		expect(at({ sound: 'aac', channels: 6 })).toEqual([
			'-c:v',
			'copy',
			'-c:a',
			'aac',
			'-b:a',
			'384k'
		]);
		expect(at({ sound: 'aac', channels: 8 })).toEqual([
			...['-c:v', 'copy', '-c:a', 'aac', '-b:a', '384k'],
			...['-ac', '6']
		]);
		// The rest is the plain copy's, the track by its place.
		const a = repack.copyArgs({ input: 'in.mkv', track: 2, dir: 'd', sound: 'aac', channels: 2 });
		expect(a.slice(a.indexOf('-map'), a.indexOf('-map') + 4)).toEqual([
			...['-map', '0:v:0'],
			...['-map', '0:a:2']
		]);
		const plain = repack.copyArgs({ input: 'in.mkv', track: 2, dir: 'd' });
		expect(a.slice(a.indexOf('-f'))).toEqual(plain.slice(plain.indexOf('-f')));
	});

	it('names a codec exactly as a browser is asked about it, or not at all', () => {
		const table: [Parameters<typeof repack.codecString>[0], string | null][] = [
			[{ codec_name: 'h264', profile: 'High', level: 40 }, 'avc1.640028'],
			[{ codec_name: 'h264', profile: 'Main', level: 31 }, 'avc1.4D001F'],
			[{ codec_name: 'h264', profile: 'Constrained Baseline', level: 30 }, 'avc1.42401E'],
			[{ codec_name: 'h264', profile: 'Baseline', level: 12 }, 'avc1.42000C'],
			[{ codec_name: 'h264', profile: 'High 10', level: 51 }, 'avc1.6E0033'],
			[{ codec_name: 'h264', profile: 'High 4:4:4 Predictive', level: 50 }, 'avc1.F40032'],
			[{ codec_name: 'h264', profile: 'Progressive High', level: 40 }, null],
			[{ codec_name: 'h264', profile: 'High', level: -99 }, null],
			[{ codec_name: 'h264', profile: 'High' }, null],
			[{ codec_name: 'hevc', profile: 'Main', level: 120 }, 'hvc1.1.6.L120.B0'],
			[{ codec_name: 'hevc', profile: 'Main 10', level: 153 }, 'hvc1.2.4.L153.B0'],
			[{ codec_name: 'hevc', profile: 'Rext', level: 120 }, null],
			[
				{ codec_name: 'vp9', profile: 'Profile 0', width: 1920, height: 1080, pix_fmt: 'yuv420p' },
				'vp09.00.40.08'
			],
			[
				{
					codec_name: 'vp9',
					profile: 'Profile 2',
					width: 3840,
					height: 2160,
					pix_fmt: 'yuv420p10le'
				},
				'vp09.02.50.10'
			],
			[{ codec_name: 'vp9', profile: 'Profile 0', width: 320, height: 240 }, 'vp09.00.20.08'],
			[{ codec_name: 'vp9', profile: 'Profile 0' }, null],
			[{ codec_name: 'vp9', profile: 'Profile 0', width: 9000, height: 9000 }, null],
			[{ codec_name: 'av1', profile: 'Main', level: 8, pix_fmt: 'yuv420p10le' }, 'av01.0.08M.10'],
			[{ codec_name: 'av1', profile: 'Main', level: 0, pix_fmt: 'yuv420p' }, 'av01.0.00M.08'],
			[{ codec_name: 'av1', profile: 'Main', level: 32 }, null],
			[{ codec_name: 'aac', profile: 'LC' }, 'mp4a.40.2'],
			[{ codec_name: 'aac', profile: 'HE-AAC' }, 'mp4a.40.5'],
			[{ codec_name: 'aac', profile: 'HE-AACv2' }, 'mp4a.40.29'],
			[{ codec_name: 'aac', profile: 'Main' }, null],
			[{ codec_name: 'opus' }, 'opus'],
			[{ codec_name: 'flac' }, 'flac'],
			[{ codec_name: 'vorbis' }, 'vorbis'],
			[{ codec_name: 'ac3' }, 'ac-3'],
			[{ codec_name: 'eac3' }, 'ec-3'],
			[{ codec_name: 'dts', profile: 'DTS-HD MA' }, 'dtsc'],
			[{ codec_name: 'truehd' }, 'mlpa'],
			// Two browsers answer MP3's names differently (measured): no dependable question.
			[{ codec_name: 'mp3' }, null],
			[{ codec_name: 'pcm_s16le' }, null],
			[{}, null]
		];
		for (const [st, want] of table) expect(repack.codecString(st), JSON.stringify(st)).toBe(want);
	});

	it('names a container as a browser is asked about it, or not at all', () => {
		expect(repack.containerType('matroska,webm')).toBe('video/x-matroska');
		expect(repack.containerType('mov,mp4,m4a,3gp,3g2,mj2')).toBe('video/mp4');
		for (const bad of ['avi', 'mpegts', '', undefined])
			expect(repack.containerType(bad)).toBeNull();
	});
});
