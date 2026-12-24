import { availableParallelism } from 'node:os';
import { join } from '../fspath.ts';
import { H264_FLAGS, type H264 } from '../encoders.ts';

/**
 * A converted copy's ffmpeg arguments (doc/ANIME.md, "A picture the device
 * cannot take"): a downloaded file whose picture this device cannot take, even
 * in a copy, plays from a copy whose picture is encoded to H.264, 8-bit 4:2:0,
 * at a height. Pure, as `copyArgs` is: what is done to the file is here, how
 * long the copy lives is repack.ts'.
 *
 * Its pieces are its own, not the file's: key frames are forced on a grid of
 * `PIECE_S` (the first frame at or past each n × 4 s, `gridOf`), and nowhere
 * else, so each piece starts on one and a run can start at any piece. A run
 * started at piece k seeks there (`-ss` before `-i`) and writes its pieces
 * on the same clock as a run from 0 (`-output_ts_offset`), with the same init:
 * measured, both byte-equal and every picture `tfdt` equal, with
 * `-avoid_negative_ts disabled` and `movflags=+frag_discont` (without them the
 * HLS muxer rebases each run to 0, and `-copyts` makes the first piece 24 s).
 */

/** The heights a file's converted copy is made at, below its own: what a slow connection is offered. */
export const LADDER = [1080, 720, 480] as const;
/** The box each height fits a picture into, as a 16:9 screen has it; a wider picture comes out lower. */
const BOX: Record<(typeof LADDER)[number], [number, number]> = {
	1080: [1920, 1080],
	720: [1280, 720],
	480: [854, 480]
};
/**
 * The most a converted copy's picture may average, by height: a CRF alone
 * bounds the quality, not the rate, and a slow connection is why a lower one
 * is asked for. A height between two of the ladder's takes the higher one's.
 */
export const RATES: Record<(typeof LADDER)[number], string> = {
	1080: '6M',
	720: '3M',
	480: '1.5M'
};
export const rateFor = (height: number) =>
	height > 720 ? RATES[1080] : height > 480 ? RATES[720] : RATES[480];

/**
 * The heights a file's picture is converted at, best first: its own where it
 * fits 1080p's box (a 320x180 file is 180, and nothing lower is offered: a
 * smaller picture than that saves nothing worth an encode), else 1080; then
 * each height of the ladder below that. None where the picture's size is not
 * known.
 */
export function pictureHeights(width: number | null, height: number | null): number[] {
	if (!width || !height || width <= 0 || height <= 0) return [];
	const own = width <= BOX[1080][0] && height <= BOX[1080][1];
	const top = own ? height : 1080;
	return [top, ...LADDER.filter((h) => h < top)];
}

/**
 * The scale for [height] on a [width] x [own] picture: none at its own size
 * (even sides only, as 4:2:0 needs), else into the box of the ladder's height
 * with its shape kept, its sides even.
 */
function scaleFor(height: number, width: number, own: number): string | null {
	if (height === own && width <= BOX[1080][0] && own <= BOX[1080][1])
		return width % 2 || own % 2 ? 'scale=w=trunc(iw/2)*2:h=trunc(ih/2)*2' : null;
	const box = BOX[height as (typeof LADDER)[number]] ?? BOX[1080];
	return `scale=w=${box[0]}:h=${box[1]}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
}

/** A transfer that is HDR: PQ (HDR10, and Dolby Vision's base layer where it has one) and HLG. */
export const isHdr = (transfer: string | null | undefined) =>
	transfer === 'smpte2084' || transfer === 'arib-std-b67';

/**
 * HDR to SDR in BT.709: linear light, primaries to BT.709, Hable's curve, back
 * to BT.709's transfer in TV range. The float chain is the costly part
 * (measured: 1080p from 9.9 to 5.1 times real time), so it runs after the
 * scale, on the smaller picture.
 */
const TONEMAP =
	'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';

/** How many threads one encode takes: a quarter of the machine's, so two at once leave it half. */
export const threadsEach = (cores = availableParallelism()) => Math.max(1, Math.floor(cores / 4));

/** What a converted picture is made of. */
export type PictureOf = {
	/** The encoder, as `playerH264` picked it. */
	encoder: H264;
	/** The height asked (one of `pictureHeights`). */
	height: number;
	/** The source's picture: its size, and whether to tone-map it (HDR, and this ffmpeg has `zscale` and `tonemap`). */
	width: number;
	own: number;
	tonemap: boolean;
	/** A picture-based subtitle track to draw into it, by its place among the subtitle streams. */
	burn?: number | null;
	threads?: number;
};

/**
 * The picture's half of a converted copy's arguments, from the input on:
 * the filters (tone-map, then the subtitle drawn on, then the scale; without
 * a track drawn, the scale first), the encoder's own settings at the height's
 * rate, and key frames forced on the grid from [start] (the cut piece
 * [index] starts at), so a run from any piece cuts where a run from 0 does.
 * A trial runs exactly this.
 */
export function pictureArgs(p: PictureOf, index: number, start: number): string[] {
	const f = H264_FLAGS[p.encoder];
	const scale = scaleFor(p.height, p.width, p.own);
	const tone = p.tonemap ? [TONEMAP] : [];
	const threads = String(p.threads ?? threadsEach());
	const video =
		p.burn !== undefined && p.burn !== null
			? [
					'-filter_complex',
					[
						// The track's colours are drawn as they are: after the tone-map, not through it.
						`[0:v:0]${[...tone, 'null'].join(',')}[pic]`,
						`[pic][0:s:${p.burn}]overlay=eof_action=pass[drawn]`,
						`[drawn]${[...(scale ? [scale] : []), ...f.upload].join(',')}[v]`
					].join(';'),
					'-map',
					'[v]'
				]
			: ['-map', '0:v:0', '-vf', [...(scale ? [scale] : []), ...tone, ...f.upload].join(',')];
	return [
		...video,
		...f.codec(rateFor(p.height)),
		// t counts from the seek point, so the run's own start is added back.
		'-force_key_frames',
		`expr:gte(t+${start.toFixed(3)}+0.0005,(n_forced+${index + 1})*${PIECE_S})`,
		'-threads',
		threads,
		...(p.tonemap
			? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
			: [])
	];
}

/** A piece's length, as repack.ts' (kept here so this file needs nothing of it). */
export const PIECE_S = 4;

/**
 * The whole run of a converted copy from piece [index], which starts at
 * [start] seconds: the picture (`pictureArgs`), audio track [track] with
 * [sound] (the copy's sound arguments, repack.ts' `soundArgs`), into fMP4
 * pieces numbered from [index] in [dir]. `-hls_time 1` with key frames only
 * on the grid: the muxer cuts at every key frame, so the pieces are the grid's.
 */
export function convertArgs(o: {
	input: string;
	picture: PictureOf;
	track: number;
	sound: string[];
	dir: string;
	index: number;
	start: number;
}): string[] {
	const f = H264_FLAGS[o.picture.encoder];
	const threads = String(o.picture.threads ?? threadsEach());
	const at = o.index > 0 ? ['-ss', o.start.toFixed(3)] : [];
	// A copied sound keeps its packets from where the seek lands, the source's
	// key frame before the cut: up to a GOP of sound ahead of the picture
	// (measured: 5.7 s, a cut at 16 s after a key frame at 10.4 s). hls.js
	// starts an instance on whichever track begins first, so an attach whose
	// first piece came from such a run would play that much late throughout.
	// `-copypriorss 0` drops the copied packets before the cut (the first
	// sound then 14 ms after the picture, the init unchanged). A run from 0
	// has no seek, so nothing before it to drop; an encoded sound is cut at
	// the seek already.
	const copied = o.sound[o.sound.indexOf('-c:a') + 1] === 'copy';
	const prior = o.index > 0 && copied ? ['-copypriorss:a', '0'] : [];
	return [
		'-nostdin',
		'-v',
		'error',
		...f.input,
		'-threads',
		threads,
		...at,
		'-i',
		o.input,
		...pictureArgs(o.picture, o.index, o.start),
		'-map',
		`0:a:${o.track}`,
		...o.sound,
		...prior,
		...(o.index > 0 ? ['-output_ts_offset', o.start.toFixed(3)] : []),
		'-avoid_negative_ts',
		'disabled',
		'-f',
		'hls',
		'-hls_time',
		'1',
		'-hls_list_size',
		'0',
		'-hls_playlist_type',
		'vod',
		'-hls_segment_type',
		'fmp4',
		'-hls_flags',
		'temp_file',
		'-hls_fmp4_init_filename',
		'init.mp4',
		'-hls_segment_options',
		'movflags=+frag_discont',
		'-start_number',
		String(o.index),
		'-hls_segment_filename',
		join(o.dir, '%d.m4s'),
		join(o.dir, 'ffmpeg.m3u8')
	];
}

/**
 * A trial of [encoder] (encoders.ts' `trial`): a second of picture at 720p,
 * by the copy's own picture arguments from piece 0, into nothing. A card whose
 * set is wrong for it fails here, not in a copy.
 */
export function trialArgs(encoder: H264): string[] {
	return [
		'-nostdin',
		'-v',
		'error',
		...H264_FLAGS[encoder].input,
		'-f',
		'lavfi',
		'-i',
		'testsrc2=s=1280x720:r=24:d=1',
		...pictureArgs({ encoder, height: 720, width: 1280, own: 720, tonemap: false }, 0, 0),
		'-an',
		'-f',
		'null',
		'-'
	];
}
