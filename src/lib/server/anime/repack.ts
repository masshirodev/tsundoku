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
 * A downloaded episode's other audio tracks (doc/ANIME.md, "A downloaded copy
 * always wins"). A `<video>` plays a file's first audio track and offers no
 * dependable way to pick another, so a track other than that one plays from a
 * copy the workstation makes when it is asked for: the picture stream-copied
 * with that one track, as fMP4 HLS, which hls.js plays. Nothing is encoded.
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
 * A copy no piece was asked of for this long is stopped and its pieces go.
 * Nothing tells the server that a player left, closed or crashed, and a
 * paused one with its buffer full (60 s, hlsConfig) asks for nothing at all:
 * after a pause this long, the next piece asked for starts the copy again.
 */
export const IDLE_MS = 2 * 60 * 1000;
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

/** A track's copy, as the player is told of it: its playlist. */
export const copyRoute = (entry: number, track: number) =>
	`/api/anime/file/${entry}/audio/${track}`;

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
 * file's version. hls.js never sees ffmpeg's own (written only when it ends,
 * and naming the track `audio_1`).
 */
export function playlistOf(cuts: Cuts, base: string, version: string): string {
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
		`#EXT-X-MAP:URI="${base}/${version}.init.mp4"`
	];
	lengths.forEach((l, i) => lines.push(`#EXTINF:${l.toFixed(6)},`, `${base}/${version}.${i}.m4s`));
	lines.push('#EXT-X-ENDLIST', '');
	return lines.join('\n');
}

/** A track's place among the file's audio streams, as a route's path says it: `0` to `31`, nothing else. */
export const trackParam = (raw: string): number | null =>
	/^(0|[1-9]|[12]\d|3[01])$/.test(raw) ? Number(raw) : null;

/** A piece's name as the playlist writes it: the file's version, then `init.mp4` or `<n>.m4s`. */
export function pieceName(raw: string): { version: string; index: number | 'init' } | null {
	const m = /^([0-9a-z]{1,14}-[0-9a-z]{1,14})\.(?:(init)\.mp4|(0|[1-9]\d{0,5})\.m4s)$/.exec(raw);
	if (!m) return null;
	return { version: m[1], index: m[2] ? 'init' : Number(m[3]) };
}

/** What a copy needs to know of its file: how many audio tracks, and where the pieces fall. */
export type FileFacts = { audio: number; cuts: Cuts | null };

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
				'stream=codec_type:format=start_time',
				'-of',
				'json',
				path
			])) || '{}'
		) as { streams?: { codec_type?: string }[]; format?: { start_time?: string } };
		const audio = (head.streams ?? []).filter((s) => s.codec_type === 'audio').length;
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
		return { audio, cuts: cutsOf(packets, Number.isFinite(origin) ? origin : 0) };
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
 * The ffmpeg arguments for one track's copy: the picture and audio track
 * [track] (by its place among the audio streams, never its language: two
 * tracks can share one), copied as they are into fMP4 pieces of `PIECE_S`,
 * each named only once it is whole (`temp_file`).
 */
export function copyArgs(o: { input: string; track: number; dir: string }): string[] {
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
		'-c',
		'copy',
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
	/** Its pieces: a folder of its own each run, so a copy started again never meets the old one's removal. */
	dir: string;
	/** The ffmpeg writing it, until it ends. */
	child: ChildProcess | null;
	pid: number | null;
	/** `done` once ffmpeg ended well; `failed` and its pieces are gone otherwise. */
	state: 'running' | 'done' | 'failed';
	/** When a piece or its playlist was last asked for (a wall clock, ms). */
	askedAt: number;
	/** Resolves once its ffmpeg has ended. */
	ended: Promise<void>;
};

/**
 * The copies, by entry, file version and track: one each, however many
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

const keyOf = (entry: number, version: string, track: number) => `${entry}:${version}:${track}`;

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

/** Stops a copy's ffmpeg by the child it holds, and its pieces go once it has ended. */
function stopCopy(c: Copy): Promise<void> {
	const key = keyOf(c.entry, c.version, c.track);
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
 * The copy of [track] of the file at [path], started if none is running for
 * this version. What was made from another version of the entry's file goes
 * first, and past `KEPT_COPIES` the least recently asked.
 */
export function copyFor(o: { entry: number; path: string; version: string; track: number }): Copy {
	firstUse();
	const now = Date.now();
	for (const c of [...copies.values()])
		if (c.entry === o.entry && c.version !== o.version) void stopCopy(c);
	const key = keyOf(o.entry, o.version, o.track);
	const had = copies.get(key);
	if (had) {
		had.askedAt = now;
		return had;
	}
	const kept = [...copies.values()].sort((a, b) => a.askedAt - b.askedAt);
	while (kept.length >= KEPT_COPIES) void stopCopy(kept.shift()!);
	const dir = join(repackRoot(), `${o.entry}-${o.version}-${o.track}-${++runs}`);
	let ended!: () => void;
	const c: Copy = {
		...o,
		dir,
		child: null,
		pid: null,
		state: 'running',
		askedAt: now,
		ended: new Promise<void>((ok) => (ended = ok))
	};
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
			copyArgs({ input: o.path, track: o.track, dir }),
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
 * downloaded again or deleted since. On a timer from the first use; [now] for
 * the tests.
 */
export async function sweepRepacks(now = Date.now()): Promise<void> {
	await Promise.all(
		[...copies.values()]
			.filter((c) => now - c.askedAt > IDLE_MS || fileVersion(c.path) !== c.version)
			.map(stopCopy)
	);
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
		version: c.version,
		state: c.state,
		pid: c.child ? c.pid : null,
		dir: c.dir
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
	path: string
): Promise<Response | null> {
	const version = fileVersion(path);
	if (!version) return null;
	const f = await fileFacts(path, version);
	if (track >= f.audio || !f.cuts) return null;
	// The playlist's ask starts the copy: hls.js asks for the first piece next.
	copyFor({ entry, path, version, track });
	return new Response(playlistOf(f.cuts, copyRoute(entry, track), version), {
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
	name: { version: string; index: number | 'init' },
	path: string,
	signal?: AbortSignal
): Promise<Response | null> {
	const version = fileVersion(path);
	// A piece of the file as it was: nothing of it is served for the file there is now.
	if (!version || name.version !== version) return null;
	const f = await fileFacts(path, version);
	if (track >= f.audio || !f.cuts) return null;
	if (name.index !== 'init' && name.index >= f.cuts.starts.length) return null;
	return servePiece(copyFor({ entry, path, version, track }), name.index, signal);
}
