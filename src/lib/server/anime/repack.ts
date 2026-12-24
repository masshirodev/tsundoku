import { spawn, type ChildProcess } from 'node:child_process';
import {
	closeSync,
	createReadStream,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	rmSync,
	statSync
} from 'node:fs';
import { Readable } from 'node:stream';
import { join } from '../fspath.ts';
import { dataPaths } from '../data-dirs.ts';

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

/** A track's copy, as the player is told of it: its playlist. */
export const copyRoute = (entry: number, track: number, sound: Sound = 'copy') =>
	`/api/anime/file/${entry}/audio/${track}${sound === 'aac' ? '?sound=aac' : ''}`;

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
	holder?: string
): string {
	const named = `${base}/${version}${sound === 'aac' ? '.aac' : ''}${holder ? `.${holder}` : ''}`;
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
 * converted copy, `.<holder>` for the player that asked, then `init.mp4` or
 * `<n>.m4s`.
 */
export type PieceName = {
	version: string;
	sound: Sound;
	holder?: string;
	index: number | 'init';
};
export function pieceName(raw: string): PieceName | null {
	const m =
		/^([0-9a-z]{1,14}-[0-9a-z]{1,14})(\.aac)?(?:\.([0-9a-f]{32}))?\.(?:(init)\.mp4|(0|[1-9]\d{0,5})\.m4s)$/.exec(
			raw
		);
	if (!m) return null;
	return {
		version: m[1],
		sound: m[2] ? 'aac' : 'copy',
		...(m[3] ? { holder: m[3] } : {}),
		index: m[4] ? 'init' : Number(m[5])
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

/** What a copy needs to know of its file: each audio track's channels (null where unread), and where the pieces fall. */
export type FileFacts = { audio: number; channels: (number | null)[]; cuts: Cuts | null };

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
				'stream=codec_type,channels:format=start_time',
				'-of',
				'json',
				path
			])) || '{}'
		) as {
			streams?: { codec_type?: string; channels?: number }[];
			format?: { start_time?: string };
		};
		const tracks = (head.streams ?? []).filter((s) => s.codec_type === 'audio');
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
		return {
			audio: tracks.length,
			channels: tracks.map((t) => (Number.isInteger(t.channels) ? t.channels! : null)),
			cuts: cutsOf(packets, Number.isFinite(origin) ? origin : 0)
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
	const channels = o.channels ?? null;
	const sound =
		o.sound === 'aac'
			? [
					'-c:a',
					'aac',
					'-b:a',
					aacRate(channels),
					...(channels !== null && channels > MOST_CHANNELS ? ['-ac', String(MOST_CHANNELS)] : [])
				]
			: ['-c:a', 'copy'];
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

// ---- the copies -----------------------------------------------------------------------------------

export type Copy = {
	entry: number;
	path: string;
	version: string;
	track: number;
	sound: Sound;
	/** Its pieces: a folder of its own each run, so a copy started again never meets the old one's removal. */
	dir: string;
	/** The ffmpeg writing it, until it ends. */
	child: ChildProcess | null;
	pid: number | null;
	/** `done` once ffmpeg ended well; `failed` and its pieces are gone otherwise. */
	state: 'running' | 'done' | 'failed';
	/** When a piece or its playlist was last asked for (a wall clock, ms). */
	askedAt: number;
	/**
	 * The players holding it, each by its id and when it last asked (`letGo`).
	 * An ask with no holder holds nothing: such a copy stops at `IDLE_MS`.
	 */
	holders: Map<string, number>;
	/** Resolves once its ffmpeg has ended. */
	ended: Promise<void>;
};

/**
 * The copies, by entry, file version, track and sound: one each, however many
 * requests ask at once (the map is written before anything is awaited).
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

const keyOf = (c: { entry: number; version: string; track: number; sound: Sound }) =>
	`${c.entry}:${c.version}:${c.track}:${c.sound}`;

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

/** Stops a copy's ffmpeg by the child it holds, and its pieces go once it has ended. */
function stopCopy(c: Copy): Promise<void> {
	const key = keyOf(c);
	if (copies.get(key) === c) copies.delete(key);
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
 * entry's file goes first, and past `KEPT_COPIES` (of either sound) the least
 * recently asked. [channels]: the track's, for a converted copy's downmix.
 */
export function copyFor(o: {
	entry: number;
	path: string;
	version: string;
	track: number;
	sound?: Sound;
	channels?: number | null;
	holder?: string;
}): Copy {
	firstUse();
	const now = Date.now();
	for (const c of [...copies.values()])
		if (c.entry === o.entry && c.version !== o.version) void stopCopy(c);
	const sound = o.sound ?? 'copy';
	const key = keyOf({ ...o, sound });
	const had = copies.get(key);
	if (had) {
		had.askedAt = now;
		hold(had, o.holder, now);
		return had;
	}
	const kept = [...copies.values()].sort((a, b) => a.askedAt - b.askedAt);
	while (kept.length >= KEPT_COPIES) void stopCopy(kept.shift()!);
	const dir = join(repackRoot(), `${o.entry}-${o.version}-${o.track}-${sound}-${++runs}`);
	let ended!: () => void;
	const c: Copy = {
		entry: o.entry,
		path: o.path,
		version: o.version,
		track: o.track,
		sound,
		dir,
		child: null,
		pid: null,
		state: 'running',
		askedAt: now,
		holders: new Map(),
		ended: new Promise<void>((ok) => (ended = ok))
	};
	hold(c, o.holder, now);
	copies.set(key, c);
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

/**
 * Stops what nobody asked for in `IDLE_MS`, and what was made from a file
 * downloaded again or deleted since, and drops a holder that asked nothing in
 * that time. On a timer from the first use; [now] for the tests.
 */
export async function sweepRepacks(now = Date.now()): Promise<void> {
	for (const c of copies.values())
		for (const [holder, at] of c.holders) if (now - at > IDLE_MS) c.holders.delete(holder);
	await Promise.all(
		[...copies.values()]
			.filter((c) => now - c.askedAt > IDLE_MS || fileVersion(c.path) !== c.version)
			.map(stopCopy)
	);
}

/**
 * A player let go of its copy of [track] with its [sound] (it left, or
 * attached something else): its hold is dropped, and a copy nobody holds any
 * more is stopped by its child, its pieces with it. Another tab holding the
 * same copy keeps it. A holder the server does not know changes nothing.
 */
export async function letGo(
	entry: number,
	track: number,
	sound: Sound,
	holder: string
): Promise<void> {
	const freed: Copy[] = [];
	for (const c of copies.values()) {
		if (c.entry !== entry || c.track !== track || c.sound !== sound) continue;
		if (c.holders.delete(holder) && c.holders.size === 0) freed.push(c);
	}
	await Promise.all(freed.map(stopCopy));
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
 * leave them. The next use sweeps and starts again.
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
	await Promise.all(going);
	children.clear();
	facts.clear();
	if (sweeper) clearInterval(sweeper);
	sweeper = null;
	for (const s of SIGNALS) process.off(s as NodeJS.Signals, stopping);
	inUse = false;
}

/** For the tests: every copy kept, its ffmpeg's pid while it runs, and where its pieces are. */
export const repackCopies = () =>
	[...copies.values()].map((c) => ({
		entry: c.entry,
		track: c.track,
		sound: c.sound,
		version: c.version,
		state: c.state,
		pid: c.child ? c.pid : null,
		dir: c.dir,
		holders: [...c.holders.keys()]
	}));

/**
 * The piece [index] of a copy, as it comes: waited for while its ffmpeg has
 * not reached it, up to `PIECE_WAIT_MS` (then a 503, which hls.js asks
 * again), and never longer than the player waits (its [signal]). The init
 * segment is whole only once the first piece is: ffmpeg opens it empty at the
 * start and fills it then (measured, ffmpeg 9).
 */
export async function servePiece(
	c: Copy,
	index: number | 'init',
	signal?: AbortSignal
): Promise<Response> {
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
	let fd: number;
	try {
		// Open before answering: a sweep may remove the folder, and an open piece still reads whole.
		fd = openSync(join(c.dir, name), 'r');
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

/** The copy's playlist for the file at [path], or null where there is no such track or no picture to cut. */
export async function answerPlaylist(
	entry: number,
	track: number,
	path: string,
	sound: Sound = 'copy',
	holder?: string
): Promise<Response | null> {
	const version = fileVersion(path);
	if (!version) return null;
	const f = await fileFacts(path, version);
	if (track >= f.audio || !f.cuts) return null;
	// The playlist's ask starts the copy: hls.js asks for the first piece next.
	copyFor({ entry, path, version, track, sound, channels: f.channels[track], holder });
	const base = copyRoute(entry, track);
	return new Response(playlistOf(f.cuts, base, version, sound, holder), {
		headers: {
			'content-type': 'application/vnd.apple.mpegurl',
			'cache-control': 'private, no-store'
		}
	});
}

/** A piece of the copy, or null for a name, a track or a version that is not the file's now. */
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
