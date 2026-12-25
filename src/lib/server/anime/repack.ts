import { spawn, type ChildProcess } from 'node:child_process';
import {
	closeSync,
	createReadStream,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	rmSync,
	statSync
} from 'node:fs';
import { Readable } from 'node:stream';
import { join } from '../fspath.ts';
import { dataPaths } from '../data-dirs.ts';
import { listedFilters, playerH264, stopEncoders, type H264 } from '../encoders.ts';
import { convertArgs, isHdr, pictureHeights, trialArgs, type SoundClock } from './convert.ts';

/**
 * A downloaded episode's other audio tracks, and its sound a device cannot
 * play (doc/ANIME.md, "A downloaded copy always wins"). A `<video>` plays a
 * file's first audio track and offers no dependable way to pick another, so a
 * track other than that one plays from a copy the workstation makes when it is
 * asked for: the picture stream-copied with that one track, as fMP4 HLS,
 * which hls.js plays. The picture is never encoded; the track is copied as it
 * is, or, where the device cannot decode it, encoded to AAC (`Sound`).
 *
 * The playlist is tsundoku's own, written whole from the file's key frames
 * before the copy starts, by the cut ffmpeg's HLS muxer makes (`cutsOf`), so
 * a start or a seek anywhere is a piece the player can name at once. One
 * ffmpeg writes the pieces from the start, and a piece asked for before it is
 * there waits for it.
 *
 * What is done to the file (`copyArgs`) is kept apart from how long the copy
 * lives (everything under "the copies"): a copy that converts its sound would
 * change the first and keep the second.
 *
 * A copy whose picture is encoded (`?picture=<height>`, for a device that
 * cannot take the file's picture even in a copy: convert.ts) has pieces of
 * its own, on forced key frames every `PIECE_S`, and is written by runs, not
 * one ffmpeg: a piece far ahead of every run, or behind where one started and
 * not written, starts a run there (`serveConverted`). With `&burn=<n>` its
 * picture has subtitle track n, one that is pictures (`PICTURE_SUBTITLES`),
 * drawn in: a copy of its own. A plain or a sound copy keeps one ffmpeg
 * writing from the start.
 *
 * Nothing here runs at import: the web build stubs every Node built-in to
 * throw when called (web/node-stubs.js), and a tab never asks for a copy.
 */

/** A piece's length, as ffmpeg's `-hls_time`: the cut is at the first key frame past it. */
export const PIECE_S = 4;
/**
 * A copy no piece was asked of for this long is stopped and its pieces go,
 * and a holder that asked nothing for this long is dropped. A player that
 * leaves lets go of its copy (`letGo`); this is for one that could not say
 * so (a crash, a killed tab, a lost connection), and a paused one with its
 * buffer full (60 s, hlsConfig) asks for nothing at all: after a pause this
 * long, the next piece asked for starts the copy again and holds it again.
 */
export const IDLE_MS = 2 * 60 * 1000;
/** The most holders one copy keeps, the least recently seen dropped first: each is a tab's attach. */
export const HOLDERS_KEPT = 16;
/**
 * At most this many copies keep pieces on disk; the least recently asked goes
 * first. A copy is about as large as the file it comes from (the picture is
 * all of it but the sound), so three is a few files' worth: two tabs on two
 * tracks, and one more.
 */
export const KEPT_COPIES = 3;
/** How long a piece not yet written is waited for: inside hls.js's 10 s to a first byte. */
export const PIECE_WAIT_MS = 8000;
const SWEEP_MS = 15_000;
const POLL_MS = 50;

/**
 * What a copy does with its track's sound: `copy` keeps it as it is; `aac`
 * encodes it with ffmpeg's native AAC encoder, the one every build has (the
 * release's LGPL build has no libfdk_aac), for a device that cannot decode it.
 */
export type Sound = 'copy' | 'aac';

/**
 * A track's copy, as the player is told of it: its playlist. [picture]: the
 * height its picture is encoded at, for a converted copy; absent, the picture
 * is copied. [burn]: a converted copy's picture-based subtitle track drawn
 * into it, by its place among the subtitle streams. The query's order is
 * fixed, so one copy has one address.
 */
export const copyRoute = (
	entry: number,
	track: number,
	sound: Sound = 'copy',
	picture: number | null = null,
	burn: number | null = null
) => {
	const q = [
		...(sound === 'aac' ? ['sound=aac'] : []),
		...(picture !== null ? [`picture=${picture}`] : []),
		...(picture !== null && burn !== null ? [`burn=${burn}`] : [])
	];
	return `/api/anime/file/${entry}/audio/${track}${q.length ? `?${q.join('&')}` : ''}`;
};

/**
 * A player's hold on a copy (`?holder=` on the playlist, and in the name of
 * every piece it lists): 16 random bytes in hex, made by the player at each
 * attach. Absent is undefined, an ask that holds nothing; anything but the
 * pattern is null, a 404.
 */
export const holderParam = (raw: string | null): string | null | undefined =>
	raw === null ? undefined : /^[0-9a-f]{32}$/.test(raw) ? raw : null;

/** The playlist's `?sound=`, as it came: absent is the plain copy, `aac` the converted one, anything else nothing. */
export const soundParam = (raw: string | null): Sound | null =>
	raw === null ? 'copy' : raw === 'aac' ? 'aac' : null;

/**
 * The playlist's `?picture=`, as it came: absent is the picture copied
 * (null), a height of 2 to 4 digits with no leading zero the picture encoded
 * at it, anything else undefined, a 404. Whether the file is offered at that
 * height is the playlist's to say.
 */
export const pictureParam = (raw: string | null): number | null | undefined =>
	raw === null ? null : /^[1-9]\d{1,3}$/.test(raw) ? Number(raw) : undefined;

/**
 * The playlist's `?burn=`, as it came: absent is no track drawn (null), a
 * subtitle stream's place `0` to `31` the track drawn in, anything else
 * undefined, a 404. Only a converted copy draws one: whether the file has
 * such a track is the playlist's to say.
 */
export const burnParam = (raw: string | null): number | null | undefined =>
	raw === null ? null : /^(0|[1-9]|[12]\d|3[01])$/.test(raw) ? Number(raw) : undefined;

/**
 * The subtitle codecs drawn as pictures, which ffmpeg overlays onto a picture
 * (its `sub2video`) and never reads as text: Blu-ray's PGS, DVD's VobSub,
 * DVB's and DivX's. Named, not "anything not text" as the clip's export
 * decides: a codec that is neither (closed captions, ARIB) cannot be
 * overlaid, and its encode would fail.
 */
export const PICTURE_SUBTITLES: ReadonlySet<string> = new Set([
	'hdmv_pgs_subtitle',
	'dvd_subtitle',
	'dvb_subtitle',
	'xsub'
]);

/**
 * A file's version: its size and its time, as the file route's etag says it.
 * A file downloaded again has another, and nothing made from the old one is
 * served for it.
 */
export function fileVersion(path: string): string | null {
	try {
		const s = statSync(path);
		return `${s.size.toString(36)}-${Math.floor(s.mtimeMs || 0).toString(36)}`;
	} catch {
		return null;
	}
}

// ---- the file: its key frames and its audio tracks ----------------------------------------------

/** A video packet, in the file's order, its times in seconds. */
export type Packet = { pts: number; dur: number; key: boolean };
/** Where each piece starts and where the picture ends, in seconds from the episode's start. */
export type Cuts = { starts: number[]; end: number };

/**
 * Where ffmpeg's HLS muxer cuts a stream copy, worked out from the video's
 * packets: at the first key frame at or past n × `pieceS`, where n counts the
 * pieces already cut, from the earliest time in the file (ffmpeg shifts the
 * file to start at 0). In milliseconds, as Matroska keeps time, so a key
 * frame at exactly 8 s is at 8 s. `tests/anime-repack-db.spec.ts` holds this
 * against the playlist ffmpeg writes itself, on key frames that fall unevenly.
 */
export function cutsOf(packets: Packet[], origin = 0, pieceS = PIECE_S): Cuts | null {
	const ms = (s: number) => Math.round((s - origin) * 1000);
	const timed = packets.filter((p) => Number.isFinite(p.pts));
	if (!timed.length) return null;
	const starts = [0];
	let n = 1;
	let end = 0;
	for (const [i, p] of timed.entries()) {
		const at = ms(p.pts);
		end = Math.max(end, ms(p.pts + (Number.isFinite(p.dur) ? p.dur : 0)));
		// The first packet opens the first piece; a cut is never where the last one was.
		if (i === 0 || !p.key || at <= starts[starts.length - 1]) continue;
		if (at >= n * pieceS * 1000) {
			starts.push(at);
			n++;
		}
	}
	return { starts: starts.map((t) => t / 1000), end: end / 1000 };
}

/**
 * A converted copy's own cuts: every frame taken as a key frame, in the
 * order they are shown (packets come in decode order), so each piece starts
 * at the first frame at or past n × `pieceS`, where the copy forces its key
 * frames (convert.ts). Not the file's: an encoded picture has its key frames
 * where the copy puts them.
 */
export const gridOf = (packets: Packet[], origin = 0, pieceS = PIECE_S): Cuts | null =>
	cutsOf(
		packets
			.filter((p) => Number.isFinite(p.pts))
			.map((p) => ({ ...p, key: true }))
			.sort((a, b) => a.pts - b.pts),
		origin,
		pieceS
	);

/**
 * The picture's frame time, which what an encoder's decode clock is behind
 * by counts (`soundFrom`): one over [rate], the frame rate ffprobe reads
 * (`r_frame_rate`, "30000/1001"), which the converted copy's constant-rate
 * picture is made at; else the middle of its first frames' distances, in
 * the order they are shown, so one odd first frame does not decide it.
 * Matroska writes those in milliseconds, so at 29.97 fps the middle is
 * 33 ms, not 33.367: libx264's two such frames fall 0.73 ms short, 0.23
 * past the half millisecond kept for rounding, and an encoded sound would
 * start a whole AAC frame after the piece before it ends where a frame of
 * its grid falls in that window. The rate is taken only where
 * the distances show it, within a millisecond: a variable-rate file's
 * rate, or its timebase's, is not its frames'.
 */
export function frameOf(packets: Packet[], rate?: string): number {
	const pts = packets
		.map((p) => p.pts)
		.filter(Number.isFinite)
		.sort((a, b) => a - b)
		.slice(0, 25);
	const steps = pts
		.slice(1)
		.map((t, i) => t - pts[i])
		.filter((d) => d > 0)
		.sort((a, b) => a - b);
	const measured = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
	const [n, d] = (rate ?? '').split('/').map(Number);
	const given = n > 0 && d > 0 ? d / n : 0;
	if (given && (!measured || Math.abs(given - measured) < 0.001)) return given;
	return measured;
}

/** Each piece's length, in seconds. */
export const pieceLengths = (cuts: Cuts) =>
	cuts.starts.map((s, i) => (cuts.starts[i + 1] ?? cuts.end) - s);

/**
 * The copy's playlist: VOD, whole from the start, every piece named by the
 * file's version and the copy's sound, so the pieces of a plain and a
 * converted copy of one track never answer for each other, here or in a
 * browser's cache. hls.js never sees ffmpeg's own (written only when it ends,
 * and naming the track `audio_1`). [base]: the playlist's path, without its
 * query. [holder]: the player's that asked, in every piece's name so each
 * ask keeps its hold (`letGo`). In the name, not a query: an address is its
 * path to everything that matches one (a test's route, a cache's key).
 */
export function playlistOf(
	cuts: Cuts,
	base: string,
	version: string,
	sound: Sound = 'copy',
	holder?: string,
	picture: number | null = null,
	burn: number | null = null
): string {
	const drawn = picture !== null ? `.p${picture}${burn !== null ? `.b${burn}` : ''}` : '';
	const named = `${base}/${version}${sound === 'aac' ? '.aac' : ''}${drawn}${holder ? `.${holder}` : ''}`;
	const lengths = pieceLengths(cuts);
	let longest = 1;
	for (const l of lengths) longest = Math.max(longest, l);
	const lines = [
		'#EXTM3U',
		'#EXT-X-VERSION:7',
		`#EXT-X-TARGETDURATION:${Math.ceil(longest)}`,
		'#EXT-X-MEDIA-SEQUENCE:0',
		'#EXT-X-PLAYLIST-TYPE:VOD',
		'#EXT-X-INDEPENDENT-SEGMENTS',
		`#EXT-X-MAP:URI="${named}.init.mp4"`
	];
	lengths.forEach((l, i) => lines.push(`#EXTINF:${l.toFixed(6)},`, `${named}.${i}.m4s`));
	lines.push('#EXT-X-ENDLIST', '');
	return lines.join('\n');
}

/** A track's place among the file's audio streams, as a route's path says it: `0` to `31`, nothing else. */
export const trackParam = (raw: string): number | null =>
	/^(0|[1-9]|[12]\d|3[01])$/.test(raw) ? Number(raw) : null;

/**
 * A piece's name as the playlist writes it: the file's version, `.aac` for a
 * copy whose sound is converted, `.p<height>` for one whose picture is, and
 * after it `.b<n>` for one with subtitle track n drawn in, `.<holder>` for
 * the player that asked, then `init.mp4` or `<n>.m4s`.
 */
export type PieceName = {
	version: string;
	sound: Sound;
	picture?: number;
	burn?: number;
	holder?: string;
	index: number | 'init';
};
export function pieceName(raw: string): PieceName | null {
	const m =
		/^([0-9a-z]{1,14}-[0-9a-z]{1,14})(\.aac)?(?:\.p([1-9]\d{1,3})(?:\.b(0|[1-9]|[12]\d|3[01]))?)?(?:\.([0-9a-f]{32}))?\.(?:(init)\.mp4|(0|[1-9]\d{0,5})\.m4s)$/.exec(
			raw
		);
	if (!m) return null;
	return {
		version: m[1],
		sound: m[2] ? 'aac' : 'copy',
		...(m[3] ? { picture: Number(m[3]) } : {}),
		...(m[4] ? { burn: Number(m[4]) } : {}),
		...(m[5] ? { holder: m[5] } : {}),
		index: m[6] ? 'init' : Number(m[7])
	};
}

// ---- what a file holds, as a browser names it ------------------------------------------------------

/** A stream as ffprobe tells it (`-show_entries stream=…`). */
export type ProbedStream = {
	codec_type?: string;
	codec_name?: string;
	profile?: string;
	level?: number;
	pix_fmt?: string;
	width?: number;
	height?: number;
	channels?: number;
};

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const two = (n: number) => String(n).padStart(2, '0');
/** The bit depth a pixel format names: `yuv420p10le` is 10; a format that names none is 8. */
const depthOf = (pixFmt: string | undefined) => {
	const m = /p(\d{2})(?:le|be)?$/.exec(pixFmt ?? '');
	return m ? Number(m[1]) : 8;
};
/** H.264's profile_idc by ffprobe's name of it, and the constraint byte the name implies. */
const AVC: Record<string, [number, number]> = {
	'Constrained Baseline': [0x42, 0x40],
	Baseline: [0x42, 0],
	Main: [0x4d, 0],
	Extended: [0x58, 0],
	High: [0x64, 0],
	'High 10': [0x6e, 0],
	'High 4:2:2': [0x7a, 0],
	'High 4:4:4 Predictive': [0xf4, 0]
};
/** HEVC's general_profile_idc and its compatibility flags (hex) by ffprobe's name. */
const HEVC: Record<string, [number, string]> = { Main: [1, '6'], 'Main 10': [2, '4'] };
/**
 * VP9's level for a picture size: ffprobe reads none from the stream (-99),
 * so the level is the smallest whose largest picture holds this one (the
 * VP9 spec's level table).
 */
const VP9_LEVELS: [number, number][] = [
	[10, 36864],
	[11, 73728],
	[20, 122880],
	[21, 245760],
	[30, 552960],
	[31, 983040],
	[40, 2228224],
	[50, 8912896],
	[60, 35651584]
];

/**
 * A stream's codec as a browser's `canPlayType` and `isTypeSupported` take it
 * (RFC 6381), or null where it cannot be named exactly. A browser refuses a
 * bare `avc1` it takes as `avc1.640028`, and two browsers answer an
 * ambiguous name differently (MP3's is: measured), so a codec named loosely
 * would be asked a question with no dependable answer: null plays the file as
 * it always has. Built from ffprobe's fields alone; `tests/anime-repack-db.spec.ts`
 * holds a table of it.
 */
export function codecString(st: ProbedStream): string | null {
	const level = Number.isInteger(st.level) ? st.level! : -1;
	switch (st.codec_name) {
		case 'h264': {
			const p = AVC[st.profile ?? ''];
			return p && level > 0 && level < 256 ? `avc1.${hex2(p[0])}${hex2(p[1])}${hex2(level)}` : null;
		}
		case 'hevc': {
			const p = HEVC[st.profile ?? ''];
			// ffprobe does not tell the tier: Main (L) is every consumer stream's.
			return p && level > 0 ? `hvc1.${p[0]}.${p[1]}.L${level}.B0` : null;
		}
		case 'vp9': {
			const m = /^Profile ([0-3])$/.exec(st.profile ?? '');
			const area = (st.width ?? 0) * (st.height ?? 0);
			const fits = VP9_LEVELS.find(([, most]) => area > 0 && area <= most);
			return m && fits
				? `vp09.${two(Number(m[1]))}.${two(fits[0])}.${two(depthOf(st.pix_fmt))}`
				: null;
		}
		case 'av1': {
			const p = ['Main', 'High', 'Professional'].indexOf(st.profile ?? '');
			return p >= 0 && level >= 0 && level < 32
				? `av01.${p}.${two(level)}M.${two(depthOf(st.pix_fmt))}`
				: null;
		}
		case 'aac':
			return (
				(
					{ LC: 'mp4a.40.2', 'HE-AAC': 'mp4a.40.5', 'HE-AACv2': 'mp4a.40.29' } as Record<
						string,
						string
					>
				)[st.profile ?? ''] ?? null
			);
		case 'opus':
			return 'opus';
		case 'flac':
			return 'flac';
		case 'vorbis':
			return 'vorbis';
		case 'ac3':
			return 'ac-3';
		case 'eac3':
			return 'ec-3';
		// Every DTS stream carries its core, which is what a decoder that has one takes.
		case 'dts':
			return 'dtsc';
		case 'truehd':
			return 'mlpa';
		default:
			return null;
	}
}

/** A container as a browser's `canPlayType` takes it, by ffprobe's `format_name`, or null. */
export function containerType(formatName: string | undefined): string | null {
	const names = (formatName ?? '').split(',');
	if (names.includes('matroska')) return 'video/x-matroska';
	if (names.includes('mp4')) return 'video/mp4';
	return null;
}

/**
 * The most channels a converted copy keeps. Measured: 5.1 AAC in fMP4 plays
 * in Chromium and Firefox, and 7.1 AAC fails in Chromium's MediaSource (it
 * appends nothing) though `isTypeSupported` says yes, since it is asked no
 * channel count. So a track with more is downmixed to 5.1, and never sent
 * in a plain copy.
 */
export const MOST_CHANNELS = 6;

/**
 * What a copy needs to know of its file: each audio track's channels (null
 * where unread), and where the pieces fall; for a converted copy, its own
 * cuts ([grid]), the picture's size, its transfer, which says whether it
 * is HDR (tone-mapped in the copy), and [drawn], the subtitle streams' places
 * whose tracks are pictures (`PICTURE_SUBTITLES`), the only ones it draws in.
 * Read when a copy is asked for, never by the file's answer, which acts on
 * no colour.
 */
export type FileFacts = {
	audio: number;
	channels: (number | null)[];
	/** Each audio track's sample rate (null where unread) and where it starts on ffmpeg's clock: a far run's sound (`soundFrom`). */
	rates: (number | null)[];
	origins: number[];
	/** The picture's frame time in seconds, 0 where unread: a far run's sound (`soundFrom`). */
	frame: number;
	cuts: Cuts | null;
	grid: Cuts | null;
	width: number | null;
	height: number | null;
	transfer: string | null;
	drawn: number[];
};

/** One read per file version: an episode's open, picture and size asks never wait on it. */
const facts = new Map<string, Promise<FileFacts>>();
const FACTS_KEPT = 32;

/** ffprobe's answer on stdout, or '' when it could not run. Tracked, so a stopping server ends it. */
function probe(args: string[]): Promise<string> {
	return new Promise((ok) => {
		let p: ChildProcess;
		try {
			p = spawn(process.env.FFPROBE ?? 'ffprobe', args, { stdio: ['ignore', 'pipe', 'ignore'] });
		} catch {
			return ok('');
		}
		children.add(p);
		let text = '';
		p.stdout!.on('data', (b: Buffer) => (text += b.toString()));
		p.once('error', () => ok(''));
		p.once('close', (code) => {
			children.delete(p);
			ok(code === 0 ? text : '');
		});
	});
}

/**
 * A file's audio track count and its pieces, read once for its version: the
 * key frames by ffprobe over the video's packets (0.5 s for a 1 GB file
 * here), and where the file starts, since ffmpeg cuts from there.
 */
export function fileFacts(path: string, version: string): Promise<FileFacts> {
	const key = `${path}\n${version}`;
	const had = facts.get(key);
	if (had) return had;
	const read = (async (): Promise<FileFacts> => {
		const head = JSON.parse(
			(await probe([
				'-v',
				'error',
				'-show_entries',
				'stream=codec_type,codec_name,channels,sample_rate,start_time,width,height,color_transfer,r_frame_rate:format=start_time',
				'-of',
				'json',
				path
			])) || '{}'
		) as {
			streams?: {
				codec_type?: string;
				codec_name?: string;
				channels?: number;
				sample_rate?: string;
				start_time?: string;
				width?: number;
				height?: number;
				color_transfer?: string;
				r_frame_rate?: string;
			}[];
			format?: { start_time?: string };
		};
		const tracks = (head.streams ?? []).filter((s) => s.codec_type === 'audio');
		const picture = (head.streams ?? []).find((s) => s.codec_type === 'video');
		const csv = await probe([
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-show_entries',
			'packet=pts_time,duration_time,flags',
			'-of',
			'csv=p=0',
			path
		]);
		const packets: Packet[] = [];
		for (const line of csv.split('\n')) {
			const [pts, dur, flags] = line.trim().split(',');
			if (pts === undefined || flags === undefined) continue;
			packets.push({ pts: Number(pts), dur: Number(dur), key: flags.includes('K') });
		}
		const origin = Number(head.format?.start_time);
		const from = Number.isFinite(origin) ? origin : 0;
		return {
			audio: tracks.length,
			channels: tracks.map((t) => (Number.isInteger(t.channels) ? t.channels! : null)),
			rates: tracks.map((t) => {
				const r = Number(t.sample_rate);
				return Number.isInteger(r) && r > 0 ? r : null;
			}),
			origins: tracks.map((t) => {
				const at = Number(t.start_time);
				return Number.isFinite(at) ? Math.max(0, at - from) : 0;
			}),
			frame: frameOf(packets, picture?.r_frame_rate),
			cuts: cutsOf(packets, from),
			grid: gridOf(packets, from),
			width: picture?.width ?? null,
			height: picture?.height ?? null,
			transfer: picture?.color_transfer ?? null,
			drawn: (head.streams ?? [])
				.filter((s) => s.codec_type === 'subtitle')
				.flatMap((s, i) => (PICTURE_SUBTITLES.has(s.codec_name ?? '') ? [i] : []))
		};
	})();
	facts.set(key, read);
	// A read that found nothing is not kept: the next ask reads again.
	void read.then((f) => {
		if (!f.cuts && facts.get(key) === read) facts.delete(key);
	});
	if (facts.size > FACTS_KEPT) facts.delete(facts.keys().next().value!);
	return read;
}

// ---- what is done to the file -------------------------------------------------------------------

/**
 * The AAC rate for a converted track: 64 kb/s a channel, as the native
 * encoder makes a clean stereo at 128 kb/s, never less than that.
 */
export const aacRate = (channels: number | null) =>
	`${Math.max(2, Math.min(channels ?? 2, MOST_CHANNELS)) * 64}k`;

/**
 * The ffmpeg arguments for one track's copy: the picture and audio track
 * [track] (by its place among the audio streams, never its language: two
 * tracks can share one) into fMP4 pieces of `PIECE_S`, each named only once
 * it is whole (`temp_file`). The picture is always copied, so the pieces fall
 * on its key frames in either mode (`cutsOf`); the sound is copied, or, for
 * `aac`, encoded by the native encoder at `aacRate`, past `MOST_CHANNELS`
 * downmixed to 5.1.
 */
export function copyArgs(o: {
	input: string;
	track: number;
	dir: string;
	sound?: Sound;
	channels?: number | null;
}): string[] {
	const sound = soundArgs(o.sound ?? 'copy', o.channels ?? null);
	return [
		'-nostdin',
		'-v',
		'error',
		'-i',
		o.input,
		'-map',
		'0:v:0',
		'-map',
		`0:a:${o.track}`,
		'-c:v',
		'copy',
		...sound,
		'-f',
		'hls',
		'-hls_time',
		String(PIECE_S),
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
		'-hls_segment_filename',
		join(o.dir, '%d.m4s'),
		join(o.dir, 'ffmpeg.m3u8')
	];
}

/**
 * A copy's sound: copied as it is, or, for `aac`, encoded by the native
 * encoder at `aacRate`, past `MOST_CHANNELS` downmixed to 5.1. Either copy's,
 * the picture copied or converted.
 */
export function soundArgs(sound: Sound, channels: number | null): string[] {
	return sound === 'aac'
		? [
				'-c:a',
				'aac',
				'-b:a',
				aacRate(channels),
				...(channels !== null && channels > MOST_CHANNELS ? ['-ac', String(MOST_CHANNELS)] : [])
			]
		: ['-c:a', 'copy'];
}

// ---- the copies -----------------------------------------------------------------------------------

export type Copy = {
	entry: number;
	path: string;
	version: string;
	track: number;
	sound: Sound;
	/** The height its picture is encoded at, for a converted copy; null for a copy of the picture as it is. */
	picture: number | null;
	/** A converted copy's picture-based subtitle track drawn in, by its place among the subtitle streams; null for none. */
	burn: number | null;
	/** Its pieces: a folder of its own each run, so a copy started again never meets the old one's removal. */
	dir: string;
	/** The ffmpeg writing it, until it ends. A converted copy's are its runs'. */
	child: ChildProcess | null;
	pid: number | null;
	/** `done` once ffmpeg ended well; `failed` and its pieces are gone otherwise. A converted copy is `running` until it fails. */
	state: 'running' | 'done' | 'failed';
	/** When a piece or its playlist was last asked for (a wall clock, ms). */
	askedAt: number;
	/**
	 * The players holding it, each by its id and when it last asked (`letGo`).
	 * An ask with no holder holds nothing: such a copy stops at `IDLE_MS`.
	 */
	holders: Map<string, number>;
	/** Resolves once its ffmpeg has ended. A converted copy's: once its last run has. */
	ended: Promise<void>;
	/** A converted copy's: how it encodes, its own cuts, its runs, and the one init every run writes. */
	converted: Converted | null;
};

/** A converted copy's own state (`serveConverted`). */
type Converted = {
	input: {
		encoder: H264;
		tonemap: boolean;
		width: number;
		own: number;
		channels: number | null;
		burn: number | null;
		/** Where a far run takes its sound from (`soundFrom`). */
		clock: SoundClock;
	};
	grid: Cuts;
	runs: Run[];
	/** The init every run writes (measured byte-equal), read once the first run's first piece is whole. */
	init: Buffer | null;
	made: number;
};

/**
 * One ffmpeg writing a converted copy from piece [from] into a folder of its
 * own: `running`, `done` at the end, `stopped` when its place was given to
 * another (a restart, which is no failure: its pieces stay and are served).
 */
type Run = {
	from: number;
	/** The next piece it has not written yet, as last seen. */
	next: number;
	dir: string;
	child: ChildProcess | null;
	pid: number | null;
	state: 'running' | 'done' | 'stopped';
	startedAt: number;
	/** When a player last waited on it, or was served from it. */
	askedAt: number;
	/** The players whose next piece it writes, by holder ('' for an ask with none). */
	holders: Set<string>;
	ended: Promise<void>;
};

/**
 * The copies, by entry, file version, track, sound, picture and the track
 * drawn in: one each,
 * however many requests ask at once (the map is written before anything is
 * awaited).
 */
const copies = new Map<string, Copy>();
/** Every ffmpeg and ffprobe started here, so a stopping server ends them. */
const children = new Set<ChildProcess>();
/** Whether this process has used a copy yet: the first use sweeps what a crash left. */
let inUse = false;
let runs = 0;
let sweeper: ReturnType<typeof setInterval> | null = null;
const SIGNALS = ['SIGTERM', 'SIGINT', 'sveltekit:shutdown'] as const;
const stopping = () => void stopRepacks();

const keyOf = (c: {
	entry: number;
	version: string;
	track: number;
	sound: Sound;
	picture: number | null;
	burn: number | null;
}) =>
	`${c.entry}:${c.version}:${c.track}:${c.sound}:${c.picture ?? 'as-is'}${c.burn !== null ? `:b${c.burn}` : ''}`;

/** Where the pieces go: the data folder's own, never the library (a scan reads it) and never tmpdir (RAM on many servers). */
export const repackRoot = () => join(dataPaths().home, 'repack');

/** The first use since this process started: what a crash left goes, and the server's end ends the children. */
function firstUse(): void {
	if (inUse) return;
	inUse = true;
	try {
		rmSync(repackRoot(), { recursive: true, force: true });
	} catch {
		// A piece held open elsewhere: the next start sweeps it.
	}
	for (const s of SIGNALS) process.once(s as NodeJS.Signals, stopping);
	sweeper = setInterval(() => void sweepRepacks(), SWEEP_MS);
	sweeper.unref?.();
}

function removeDir(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		// Windows keeps a file open by a reader: the next start's sweep takes it.
	}
}

/** [holder] asked of [c] at [now]: it holds the copy, the most recently seen last. */
function hold(c: Copy, holder: string | undefined, now: number): void {
	if (!holder) return;
	c.holders.delete(holder);
	c.holders.set(holder, now);
	while (c.holders.size > HOLDERS_KEPT) c.holders.delete(c.holders.keys().next().value!);
}

/** Ends one run by its child, as a restart does: not a failure, and its pieces stay. */
function stopRun(r: Run): void {
	if (r.state !== 'running') return;
	r.state = 'stopped';
	if (r.child) {
		try {
			r.child.kill('SIGKILL');
		} catch {
			// Already gone.
		}
	}
}

/** Stops a copy's ffmpeg (a converted copy's every run) by the child it holds, and its pieces go once it has ended. */
function stopCopy(c: Copy): Promise<void> {
	const key = keyOf(c);
	if (copies.get(key) === c) copies.delete(key);
	if (c.converted) {
		for (const r of c.converted.runs) stopRun(r);
		return Promise.all(c.converted.runs.map((r) => r.ended)).then(() => removeDir(c.dir));
	}
	if (c.child) {
		try {
			c.child.kill('SIGKILL');
		} catch {
			// Already gone.
		}
	}
	return c.ended.then(() => removeDir(c.dir));
}

/**
 * The copy of [track] of the file at [path] with its [sound], started if none
 * is running for this version. What was made from another version of the
 * entry's file goes first, and past `KEPT_COPIES` (of any sound or picture)
 * the least recently asked. [channels]: the track's, for a converted copy's
 * downmix. [converted]: for a copy whose picture is encoded at [picture],
 * how (and the subtitle track drawn in, [burn], its own copy); such a copy
 * starts no ffmpeg here: its pieces' asks start its runs (`serveConverted`).
 */
export function copyFor(o: {
	entry: number;
	path: string;
	version: string;
	track: number;
	sound?: Sound;
	channels?: number | null;
	holder?: string;
	picture?: number | null;
	converted?: { grid: Cuts; input: Converted['input'] };
}): Copy {
	firstUse();
	const now = Date.now();
	for (const c of [...copies.values()])
		if (c.entry === o.entry && c.version !== o.version) void stopCopy(c);
	const sound = o.sound ?? 'copy';
	const picture = o.picture ?? null;
	// Only a converted copy draws a track: its input says which.
	const burn = picture !== null ? (o.converted?.input.burn ?? null) : null;
	const key = keyOf({ ...o, sound, picture, burn });
	const had = copies.get(key);
	if (had) {
		had.askedAt = now;
		hold(had, o.holder, now);
		return had;
	}
	const kept = [...copies.values()].sort((a, b) => a.askedAt - b.askedAt);
	while (kept.length >= KEPT_COPIES) void stopCopy(kept.shift()!);
	const dir = join(
		repackRoot(),
		`${o.entry}-${o.version}-${o.track}-${sound}${picture !== null ? `-p${picture}` : ''}${burn !== null ? `-b${burn}` : ''}-${++runs}`
	);
	let ended!: () => void;
	const c: Copy = {
		entry: o.entry,
		path: o.path,
		version: o.version,
		track: o.track,
		sound,
		picture,
		burn,
		dir,
		child: null,
		pid: null,
		state: 'running',
		askedAt: now,
		holders: new Map(),
		ended: new Promise<void>((ok) => (ended = ok)),
		converted:
			picture !== null && o.converted ? { ...o.converted, runs: [], init: null, made: 0 } : null
	};
	hold(c, o.holder, now);
	copies.set(key, c);
	if (c.converted) {
		ended();
		try {
			mkdirSync(dir, { recursive: true });
		} catch {
			c.state = 'failed';
		}
		return c;
	}
	const failed = () => {
		c.state = 'failed';
		c.child = null;
		removeDir(dir);
		ended();
	};
	try {
		mkdirSync(dir, { recursive: true });
		// No pipe: one nobody reads fills at 64 KB, and ffmpeg would stop on it.
		c.child = spawn(
			process.env.FFMPEG ?? 'ffmpeg',
			copyArgs({ input: o.path, track: o.track, dir, sound, channels: o.channels }),
			{
				stdio: 'ignore'
			}
		);
	} catch {
		failed();
		return c;
	}
	const child = c.child;
	c.pid = child.pid ?? null;
	children.add(child);
	child.once('error', () => {
		children.delete(child);
		if (c.state === 'running') failed();
	});
	child.once('close', (code) => {
		children.delete(child);
		c.child = null;
		if (c.state !== 'running') return ended();
		// A full disk, a file gone, a stop: what it wrote goes with it.
		if (code === 0) {
			c.state = 'done';
			ended();
		} else failed();
	});
	return c;
}

// ---- a converted copy's runs ----------------------------------------------------------------------

/**
 * The most picture encodes this workstation runs at once, over every copy:
 * each takes a quarter of its cores (`threadsEach`), so two leave it half.
 * Measured here (20 cores, libx264 veryfast): two at once each wrote a 1080p
 * picture at 4.5 to 4.8 times real time.
 */
export const MOST_ENCODES = 2;
/**
 * How far ahead of a run a piece may be and still be waited for, in pieces,
 * until the run's own speed is known: what the slowest picture measured here
 * (1080p tone-mapped, 5 times real time) writes in `PIECE_WAIT_MS`.
 */
export const REACH_PIECES = 8;

const encodes = () =>
	[...copies.values()].flatMap((c) => c.converted?.runs.filter((r) => r.state === 'running') ?? []);

/** A piece's file in a run's folder. */
const pieceIn = (r: Run, index: number) => join(r.dir, `${index}.m4s`);

/** Fails a converted copy: every run stops, its pieces go, and every ask after answers 502. */
function failConverted(c: Copy): void {
	if (c.state === 'failed' || !c.converted) return;
	c.state = 'failed';
	for (const r of c.converted.runs) stopRun(r);
	void Promise.all(c.converted.runs.map((r) => r.ended)).then(() => removeDir(c.dir));
}

/**
 * How far [r] has written, seen now: its next piece moves on past every one
 * on disk. Its first piece written makes its init whole: the copy keeps the
 * first, and a run whose init differs fails the copy, so no piece is ever
 * answered under an init it was not written for. A run that reaches a piece
 * another run already wrote stops there: the rest is written.
 */
function advance(c: Copy, r: Run): void {
	const conv = c.converted!;
	const before = r.next;
	while (existsSync(pieceIn(r, r.next))) r.next++;
	if (before === r.from && r.next > r.from) {
		let init: Buffer;
		try {
			init = readFileSync(join(r.dir, 'init.mp4'));
		} catch {
			return failConverted(c);
		}
		if (!conv.init) conv.init = init;
		else if (!conv.init.equals(init)) return failConverted(c);
	}
	if (
		r.state === 'running' &&
		r.next < conv.grid.starts.length &&
		conv.runs.some((o) => o !== r && existsSync(pieceIn(o, r.next)))
	)
		stopRun(r);
}

/** How many pieces [r] writes in `PIECE_WAIT_MS`, by its own speed once it has written two. */
function reach(r: Run, now: number): number {
	const written = r.next - r.from;
	if (written < 2 || now <= r.startedAt) return REACH_PIECES;
	return Math.max(1, Math.floor((written / (now - r.startedAt)) * PIECE_WAIT_MS));
}

/** The run that wrote piece [index] whole, and where it is, or null. */
function written(c: Copy, index: number): { run: Run; path: string } | null {
	for (const run of c.converted!.runs) {
		const path = pieceIn(run, index);
		if (existsSync(path)) return { run, path };
	}
	return null;
}

/** [who] waits on [r]: it holds that run and no other of the copy. */
function claim(c: Copy, r: Run, who: string, now: number): void {
	for (const o of c.converted!.runs) if (o !== r) o.holders.delete(who);
	r.holders.add(who);
	r.askedAt = now;
}

/**
 * A run that will write [index] soon: running, started at or before it, and
 * at most its reach behind it. Nearer than that, the ask waits for it, as a
 * plain copy's does; farther, a run starts there.
 */
function writer(c: Copy, index: number, now: number): Run | null {
	for (const r of c.converted!.runs) {
		if (r.state !== 'running' || r.from > index) continue;
		advance(c, r);
		if (r.state === 'running' && index >= r.next && index - r.next <= reach(r, now)) return r;
	}
	return null;
}

/**
 * Starts a run of [c] at [index] for [who], or null while every encode this
 * workstation allows is someone else's. Its place: the run [who] alone
 * waited on, which it no longer wants (a seek far ahead, or back past what is
 * written); else a new one, up to `MOST_ENCODES` over every copy; else one
 * nobody waited on for `PIECE_WAIT_MS` (a player that left without a word,
 * or paused with its buffer full). Two players far apart on one copy each
 * keep a run of their own, and never restart each other's.
 */
function startRun(c: Copy, index: number, who: string, now: number): Run | null {
	const conv = c.converted!;
	const own = conv.runs.find(
		(r) => r.state === 'running' && r.holders.has(who) && r.holders.size === 1
	);
	let room = !!own;
	if (!room) {
		const live = encodes();
		if (live.length < MOST_ENCODES) room = true;
		else {
			const idle = live
				.filter((r) => now - r.askedAt > PIECE_WAIT_MS)
				.sort((a, b) => a.askedAt - b.askedAt)[0];
			if (idle) {
				stopRun(idle);
				room = true;
			}
		}
	}
	if (!room) return null;
	if (own) stopRun(own);
	const dir = join(c.dir, `r${++conv.made}`);
	let ended!: () => void;
	const r: Run = {
		from: index,
		next: index,
		dir,
		child: null,
		pid: null,
		state: 'running',
		startedAt: now,
		askedAt: now,
		holders: new Set([who]),
		ended: new Promise<void>((ok) => (ended = ok))
	};
	conv.runs.push(r);
	claim(c, r, who, now);
	const { input } = conv;
	try {
		mkdirSync(dir, { recursive: true });
		// No pipe: one nobody reads fills at 64 KB, and ffmpeg would stop on it.
		r.child = spawn(
			process.env.FFMPEG ?? 'ffmpeg',
			convertArgs({
				input: c.path,
				picture: {
					encoder: input.encoder,
					height: c.picture!,
					width: input.width,
					own: input.own,
					tonemap: input.tonemap,
					burn: input.burn
				},
				track: c.track,
				sound: soundArgs(c.sound, input.channels),
				dir,
				index,
				start: conv.grid.starts[index],
				clock: input.clock
			}),
			{ stdio: 'ignore' }
		);
	} catch {
		r.state = 'stopped';
		ended();
		failConverted(c);
		return null;
	}
	const child = r.child;
	r.pid = child.pid ?? null;
	children.add(child);
	child.once('error', () => {
		children.delete(child);
		r.child = null;
		if (r.state === 'running') {
			r.state = 'stopped';
			failConverted(c);
		}
		ended();
	});
	child.once('close', (code) => {
		children.delete(child);
		r.child = null;
		// Stopped for a restart, or with its copy: not a failure.
		if (r.state === 'running') {
			if (code === 0) {
				r.state = 'done';
				advance(c, r);
			} else {
				r.state = 'stopped';
				// A full disk, a file gone, an encoder that refuses: the copy fails.
				failConverted(c);
			}
		}
		ended();
	});
	return r;
}

/**
 * A converted copy's piece [index] for [holder]: from disk where any run
 * wrote it (a seek back starts nothing); else waited for while a run will
 * write it soon (`writer`); else a run starts there (`startRun`). The init
 * is the first run's (every run's is the same); with no run yet, its ask
 * starts one at 0, which a first piece asked far from it then restarts.
 * Up to `PIECE_WAIT_MS`, then a 503, as a plain copy's; a 502 once it failed.
 */
async function serveConverted(
	c: Copy,
	index: number | 'init',
	holder: string | undefined,
	signal?: AbortSignal
): Promise<Response> {
	const conv = c.converted!;
	const who = holder ?? '';
	const until = Date.now() + PIECE_WAIT_MS;
	for (;;) {
		const now = Date.now();
		// Nothing starts for an ask its player gave up on, nor for a copy stopped
		// while it waited (let go, swept, its file replaced): a run started then
		// would belong to no copy, and nothing would stop it.
		if (signal?.aborted) return new Response('gone', { status: 499 });
		if (copies.get(keyOf(c)) !== c || c.state === 'failed')
			return new Response('the copy failed', {
				status: 502,
				headers: { 'cache-control': 'no-store' }
			});
		c.askedAt = now;
		for (const r of conv.runs) if (r.state !== 'stopped') advance(c, r);
		if (index === 'init') {
			if (conv.init)
				return new Response(new Uint8Array(conv.init), {
					headers: {
						'content-type': 'video/mp4',
						'content-length': String(conv.init.length),
						'cache-control': 'private, max-age=3600'
					}
				});
			if (!conv.runs.some((r) => r.state === 'running')) startRun(c, 0, who, now);
		} else {
			const at = written(c, index);
			if (at) {
				// A player reading what a run wrote ahead of it is using that run.
				if (at.run.state === 'running') claim(c, at.run, who, now);
				return pieceFile(at.path);
			}
			const r = writer(c, index, now) ?? startRun(c, index, who, now);
			if (r) claim(c, r, who, now);
		}
		if (now >= until)
			return new Response('not written yet', {
				status: 503,
				headers: { 'retry-after': '1', 'cache-control': 'no-store' }
			});
		await new Promise((ok) => setTimeout(ok, POLL_MS));
	}
}

/** A piece's file as an answer, opened before answering: a sweep may remove the folder, and an open piece still reads whole. */
function pieceFile(path: string): Response {
	let fd: number;
	try {
		fd = openSync(path, 'r');
	} catch {
		return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
	}
	let size: number;
	try {
		size = fstatSync(fd).size;
	} catch {
		closeSync(fd);
		return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
	}
	return new Response(Readable.toWeb(createReadStream('', { fd })) as ReadableStream, {
		headers: {
			'content-type': 'video/mp4',
			'content-length': String(size),
			// Named by the file's version, so a piece never changes under its address.
			'cache-control': 'private, max-age=3600'
		}
	});
}

/**
 * Stops what nobody asked for in `IDLE_MS`, and what was made from a file
 * downloaded again or deleted since, and drops a holder that asked nothing in
 * that time. On a timer from the first use; [now] for the tests.
 */
export async function sweepRepacks(now = Date.now()): Promise<void> {
	for (const c of copies.values()) {
		for (const [holder, at] of c.holders) if (now - at > IDLE_MS) c.holders.delete(holder);
		// A run nobody read from in that time gives its encode back; what it wrote stays.
		for (const r of c.converted?.runs ?? []) if (now - r.askedAt > IDLE_MS) stopRun(r);
	}
	await Promise.all(
		[...copies.values()]
			.filter((c) => now - c.askedAt > IDLE_MS || fileVersion(c.path) !== c.version)
			.map(stopCopy)
	);
}

/**
 * A player let go of its copy of [track] with its [sound], [picture] and [burn] (it
 * left, or attached something else): its hold is dropped, and a copy nobody
 * holds any more is stopped by its child, its pieces with it. Another tab
 * holding the same copy keeps it; a converted copy's run that only this
 * player waited on stops, its encode given back. A holder the server does not
 * know changes nothing.
 */
export async function letGo(
	entry: number,
	track: number,
	sound: Sound,
	holder: string,
	picture: number | null = null,
	burn: number | null = null
): Promise<void> {
	const freed: Copy[] = [];
	const given: Run[] = [];
	for (const c of copies.values()) {
		if (
			c.entry !== entry ||
			c.track !== track ||
			c.sound !== sound ||
			c.picture !== picture ||
			c.burn !== burn
		)
			continue;
		if (!c.holders.delete(holder)) continue;
		if (c.holders.size === 0) freed.push(c);
		else
			for (const r of c.converted?.runs ?? [])
				if (r.holders.delete(holder) && r.holders.size === 0 && r.state === 'running') {
					stopRun(r);
					given.push(r);
				}
	}
	await Promise.all([...freed.map(stopCopy), ...given.map((r) => r.ended)]);
}

/** The entry's file is gone: every copy of it goes. */
export function dropCopies(entry: number): Promise<void> {
	return Promise.all([...copies.values()].filter((c) => c.entry === entry).map(stopCopy)).then(
		() => undefined
	);
}

/**
 * Ends every ffmpeg and ffprobe started here, by the child each holds, and
 * removes every copy's pieces: a stopping server must not wait for them, nor
 * leave them. The next use sweeps and starts again. An encoder's trial still
 * running ends too (encoders.ts).
 */
export async function stopRepacks(): Promise<void> {
	const going = [...copies.values()].map(stopCopy);
	for (const p of children) {
		try {
			p.kill('SIGKILL');
		} catch {
			// Already gone.
		}
	}
	stopEncoders();
	await Promise.all(going);
	children.clear();
	facts.clear();
	if (sweeper) clearInterval(sweeper);
	sweeper = null;
	for (const s of SIGNALS) process.off(s as NodeJS.Signals, stopping);
	inUse = false;
}

/** For the tests: every copy kept, its ffmpeg's pid while it runs, and where its pieces are; a converted copy's runs. */
export const repackCopies = () =>
	[...copies.values()].map((c) => ({
		entry: c.entry,
		track: c.track,
		sound: c.sound,
		picture: c.picture,
		burn: c.burn,
		version: c.version,
		state: c.state,
		pid: c.child ? c.pid : null,
		dir: c.dir,
		holders: [...c.holders.keys()],
		runs: (c.converted?.runs ?? []).map((r) => ({
			from: r.from,
			next: r.next,
			state: r.state,
			pid: r.child ? r.pid : null,
			holders: [...r.holders]
		}))
	}));

/**
 * The piece [index] of a copy, as it comes: waited for while its ffmpeg has
 * not reached it, up to `PIECE_WAIT_MS` (then a 503, which hls.js asks
 * again), and never longer than the player waits (its [signal]). The init
 * segment is whole only once the first piece is: ffmpeg opens it empty at the
 * start and fills it then (measured, ffmpeg 9). A converted copy's is
 * `serveConverted`'s.
 */
export async function servePiece(
	c: Copy,
	index: number | 'init',
	signal?: AbortSignal,
	holder?: string
): Promise<Response> {
	if (c.converted) return serveConverted(c, index, holder, signal);
	const name = index === 'init' ? 'init.mp4' : `${index}.m4s`;
	const ready = () =>
		index === 'init'
			? c.state === 'done' || existsSync(join(c.dir, '0.m4s'))
			: existsSync(join(c.dir, name));
	const until = Date.now() + PIECE_WAIT_MS;
	while (!ready() && c.state === 'running' && !signal?.aborted) {
		if (Date.now() >= until)
			return new Response('not written yet', {
				status: 503,
				headers: { 'retry-after': '1', 'cache-control': 'no-store' }
			});
		await new Promise((ok) => setTimeout(ok, POLL_MS));
		// A piece being waited for is a piece asked for: the copy is in use.
		c.askedAt = Date.now();
	}
	if (c.state === 'failed')
		return new Response('the copy failed', {
			status: 502,
			headers: { 'cache-control': 'no-store' }
		});
	return pieceFile(join(c.dir, name));
}

/**
 * How a converted copy is made here: the encoder `playerH264` picked (a card
 * whose trial passed, else libx264, else libopenh264), and whether this
 * ffmpeg can tone-map an HDR picture (`zscale` and `tonemap`, from the one
 * listing of its filters). Null where it makes no H.264. Asked once per
 * binary, when a converted copy is first wanted: never by a file's answer.
 */
async function converter(): Promise<{ encoder: H264; tonemaps: boolean } | null> {
	const encoder = await playerH264(trialArgs);
	if (!encoder) return null;
	const filters = await listedFilters();
	return { encoder, tonemaps: !!filters?.has('zscale') && !!filters.has('tonemap') };
}

/**
 * What a converted copy of the file at [path] needs, or a refusal: null where
 * the file is not offered at [picture], or [burn] is not one of its
 * picture-based subtitle tracks (404); 'none' where this ffmpeg makes no
 * H.264 (502, which the player takes as a copy that failed, and plays the
 * file at the same second).
 */
async function convertedOf(
	f: FileFacts,
	track: number,
	picture: number,
	burn: number | null = null
): Promise<{ grid: Cuts; input: Converted['input'] } | null | 'none'> {
	if (!f.grid || !pictureHeights(f.width, f.height).includes(picture)) return null;
	if (burn !== null && !f.drawn.includes(burn)) return null;
	const how = await converter();
	if (!how) return 'none';
	return {
		grid: f.grid,
		input: {
			encoder: how.encoder,
			// Without zscale an HDR picture is converted as it is: flat colours
			// beat no picture (doc/ANIME.md, "Limits").
			tonemap: how.tonemaps && isHdr(f.transfer),
			width: f.width!,
			own: f.height!,
			channels: f.channels[track],
			burn,
			clock: { frame: f.frame, rate: f.rates[track] ?? null, origin: f.origins[track] ?? 0 }
		}
	};
}

const noEncoder = () =>
	new Response('this ffmpeg makes no H.264', {
		status: 502,
		headers: { 'cache-control': 'no-store' }
	});

/**
 * The copy's playlist for the file at [path], or null where there is no such
 * track, no picture to cut, or no such height. A plain or sound copy's ask
 * starts its ffmpeg; a converted copy's starts nothing: its first piece asked
 * does, where it is asked (hls.js asks the init, then the piece at its start).
 */
export async function answerPlaylist(
	entry: number,
	track: number,
	path: string,
	sound: Sound = 'copy',
	holder?: string,
	picture: number | null = null,
	burn: number | null = null
): Promise<Response | null> {
	const version = fileVersion(path);
	if (!version) return null;
	const f = await fileFacts(path, version);
	if (track >= f.audio || !f.cuts) return null;
	// A track is drawn only into a converted picture.
	if (burn !== null && picture === null) return null;
	let cuts = f.cuts;
	if (picture !== null) {
		const conv = await convertedOf(f, track, picture, burn);
		if (conv === null) return null;
		if (conv === 'none') return noEncoder();
		cuts = conv.grid;
		copyFor({ entry, path, version, track, sound, holder, picture, converted: conv });
	} else
		// The playlist's ask starts the copy: hls.js asks for the first piece next.
		copyFor({ entry, path, version, track, sound, channels: f.channels[track], holder });
	const base = copyRoute(entry, track);
	return new Response(playlistOf(cuts, base, version, sound, holder, picture, burn), {
		headers: {
			'content-type': 'application/vnd.apple.mpegurl',
			'cache-control': 'private, no-store'
		}
	});
}

/** A piece of the copy, or null for a name, a track, a height or a version that is not the file's now. */
export async function answerPiece(
	entry: number,
	track: number,
	name: PieceName,
	path: string,
	signal?: AbortSignal
): Promise<Response | null> {
	const version = fileVersion(path);
	// A piece of the file as it was: nothing of it is served for the file there is now.
	if (!version || name.version !== version) return null;
	const f = await fileFacts(path, version);
	if (track >= f.audio || !f.cuts) return null;
	if (name.picture !== undefined) {
		const conv = await convertedOf(f, track, name.picture, name.burn ?? null);
		if (conv === null) return null;
		if (conv === 'none') return noEncoder();
		if (name.index !== 'init' && name.index >= conv.grid.starts.length) return null;
		// Gone while the file was read: a copy made now would hold a player that left.
		if (signal?.aborted) return new Response('gone', { status: 499 });
		const copy = copyFor({
			entry,
			path,
			version,
			track,
			sound: name.sound,
			holder: name.holder,
			picture: name.picture,
			converted: conv
		});
		return servePiece(copy, name.index, signal, name.holder);
	}
	if (name.index !== 'init' && name.index >= f.cuts.starts.length) return null;
	const copy = copyFor({
		entry,
		path,
		version,
		track,
		sound: name.sound,
		channels: f.channels[track],
		holder: name.holder
	});
	return servePiece(copy, name.index, signal);
}
