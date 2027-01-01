import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import type Database from 'better-sqlite3';
import { dirname, join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { highlightsArea } from '../data-dirs.ts';
import { loopback } from '../anime/loopback.ts';
import { SUBTITLE_ROUTE, askRoute, streamsToTry } from '../anime/download.ts';
import { episodeFile, episodeRow, episodeStreams, serveSubtitle } from '../anime/streams.ts';
import { EngineError } from '../engine/client.ts';
import { foundNoRoom, roomFor } from '../engine/lane.ts';
import { drawsFrames, edition, runsFfmpeg } from '../edition.ts';
import { forgetEncoders, listedEncoders } from '../encoders.ts';
import { inTurn } from '../media/turn.ts';
// Erased: the module itself is loaded only by `await import`, where no ffmpeg runs.
import type { Episode } from '../media/clip.ts';
import { drain } from '../../in-line.ts';
import { fits } from '../../web/room.ts';
import { iso3, progressSeconds, sidecarsOf, subtitleSidecar } from '../../library/anime-files.ts';
import { isPlaylist } from '../../library/streams.ts';
import { parseVtt } from '../../library/player.ts';
import { clipAsk, cutCues, toVtt } from '../../library/highlights.ts';
import { snapshot } from './pages.ts';

/**
 * The clip job (doc/HIGHLIGHTS.md, "Clips"; Main 05, "The clip's job"):
 * one lane of its own beside the anime lane, in memory, so a clip never waits
 * behind a 400 MB episode and a restart forgets a clip half-made (no rung: the
 * row is written once the clip exists). ffmpeg fetches nothing itself, as for
 * downloads: a stream is read through the loopback proxy. Exact to the frame, so
 * the video is encoded: a stream copy can only start on a keyframe.
 *
 * Where no ffmpeg runs (a tab) that copy is the clip: the packets from the key
 * frame at or before MARK IN (`cutInTab`, media/clip.ts), of the kept episode
 * or read from its stream a slice at a time, and the row's `clip_in` is that
 * key frame's second, the file's real start.
 *
 * Partial files are `.part`, swept at the lane's first use, so a restart mid-cut
 * leaves neither a row nor a file.
 */

const FFMPEG = () => process.env.FFMPEG ?? 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE ?? 'ffprobe';
/** How far before the in point a stream's fetch starts, for the encoder's preroll. */
const FETCH_PAD_S = 8;
/** A stalled read gives up rather than holding the lane for good. */
const STALL_US = '60000000';
/** Made and failed jobs stay this long for the player to read. */
const KEEP_FINISHED_MS = 10 * 60_000;
/** Read no more of an answer than a playlist could be: the proxy's own limit. */
const MAX_PLAYLIST = 5 * 1024 * 1024;

export type ClipFailure = 'stream' | 'down' | 'disk' | 'file' | 'gone';
export type ClipStep = 'waiting' | 'fetching' | 'cutting' | 'made' | 'failed';

export type ClipJob = {
	id: string;
	entryId: number;
	seriesId: number;
	seriesTitle: string;
	entryLabel: string;
	from: number;
	to: number;
	/** Downloaded (one step) or streamed (fetch, then cut). */
	streamed: boolean;
	step: ClipStep;
	percent: number;
	why: ClipFailure | null;
	/** The second the stream stopped answering at, when it did. */
	stoppedAt: number | null;
	highlightId: number | null;
	finishedAt: number | null;
};

type Job = ClipJob & {
	subtitle: string | null;
	audio: string | null;
	audioAt: number | null;
	height: number | null;
	fresh: boolean;
	/**
	 * The episode's streams as a tab's clip reads them, asked once per job
	 * (`picksOf`): a source asked again too soon answers with fewer videos.
	 */
	picks: Promise<ReturnType<typeof streamsToTry>> | null;
	/**
	 * A downloaded episode's picture length, read once per job on a computer
	 * (`pictureOf`): the dedupe before the cut and the cut's end are one reading.
	 */
	picture: Promise<number | null> | null;
	child: ChildProcess | null;
	dropped: boolean;
};

const jobs = new Map<string, Job>();
const queue: Job[] = [];
let swept = false;

// Plain fields, not constructor parameter properties, as engine/client.ts' EngineError: Node's
// type stripping, which the scripts run under, can't load those (tests/strip-types-db.spec.ts).
export class ClipError extends Error {
	readonly why: 'not_found' | 'bad_range' | 'not_here';
	constructor(message: string, why: 'not_found' | 'bad_range' | 'not_here') {
		super(message);
		this.why = why;
	}
}

const publicJob = (j: Job): ClipJob => ({
	id: j.id,
	entryId: j.entryId,
	seriesId: j.seriesId,
	seriesTitle: j.seriesTitle,
	entryLabel: j.entryLabel,
	from: j.from,
	to: j.to,
	streamed: j.streamed,
	step: j.step,
	percent: j.percent,
	why: j.why,
	stoppedAt: j.stoppedAt,
	highlightId: j.highlightId,
	finishedAt: j.finishedAt
});

/** Parts being written beside the lane (the MP4 export's): a sweep leaves them. */
const held = new Set<string>();
/** Keeps a part in `clips/` from the sweep until the returned function is called. */
export function holdPart(name: string): () => void {
	held.add(name);
	return () => held.delete(name);
}

/**
 * A file a cut was part-way through, or one no row points at (a crash at the
 * last step). A row's copy, its still and its subtitle sidecars stay.
 */
export function sweepClips(db: Database.Database = getDb()): void {
	const area = highlightsArea();
	const kept = new Set(
		(
			db.prepare(`SELECT copy_path, still_path FROM highlights WHERE kind = 'clip'`).all() as {
				copy_path: string;
				still_path: string;
			}[]
		).flatMap((r) => [r.copy_path, r.still_path])
	);
	// A tab's clip keeps its subtitles beside its copy, named from it (`writeRow`).
	let clips: string[] = [];
	try {
		clips = readdirSync(area.clips);
	} catch {
		// No folder yet: nothing in it to keep or sweep.
	}
	for (const copy of [...kept])
		if (copy.startsWith('clips/'))
			for (const s of sidecarsOf(copy, clips)) kept.add(`clips/${s.name}`);
	for (const [dir, name] of [
		[area.clips, 'clips'],
		[area.stills, 'stills']
	] as const) {
		let files: string[];
		try {
			files = readdirSync(dir);
		} catch {
			continue;
		}
		for (const f of files)
			if (!held.has(f) && (f.endsWith('.part') || !kept.has(`${name}/${f}`)))
				rmSync(join(dir, f), { force: true });
	}
}

function ranFfmpeg(
	args: string[],
	job: Job,
	progress: (seconds: number) => void
): Promise<{ stderr: string }> {
	return new Promise((ok, no) => {
		const p = spawn(FFMPEG(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
		job.child = p;
		let out = '';
		let err = '';
		p.stdout?.on('data', (d) => {
			out += String(d);
			const blocks = out.split('progress=');
			out = blocks.pop() ?? '';
			for (const b of blocks) {
				const at = progressSeconds(b);
				if (at !== null) progress(at);
			}
		});
		p.stderr?.on('data', (d) => (err += String(d)));
		p.on('error', (e) => no(new Error(`ffmpeg didn't start: ${e.message}`)));
		p.on('close', (code) => {
			job.child = null;
			if (code === 0) ok({ stderr: err });
			else
				no(
					Object.assign(new Error(err.trim().split('\n').pop() || 'ffmpeg failed'), { stderr: err })
				);
		});
	});
}

function probeJson(path: string): Promise<Record<string, unknown>> {
	return new Promise((ok, no) => {
		const p = spawn(FFPROBE(), [
			'-v',
			'error',
			'-show_entries',
			'format=start_time,duration:stream=index,codec_type,codec_name,width,height:stream_tags=language',
			'-of',
			'json',
			path
		]);
		let out = '';
		p.stdout.on('data', (d) => (out += String(d)));
		p.on('error', no);
		p.on('close', () => {
			try {
				ok(JSON.parse(out) as Record<string, unknown>);
			} catch (e) {
				no(e as Error);
			}
		});
	});
}

/** What ffprobe prints for [args], whole; empty when it fails. */
function probeText(args: string[]): Promise<string> {
	return new Promise((ok) => {
		const p = spawn(FFPROBE(), ['-v', 'error', ...args]);
		let out = '';
		p.stdout.on('data', (d) => (out += String(d)));
		p.on('error', () => ok(''));
		p.on('close', () => ok(out));
	});
}

/** A clock as a Matroska track's DURATION tag says it, `H:MM:SS.fraction`, in seconds. */
const clockSeconds = (text: string): number | null => {
	const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(text.trim());
	return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

/** How much of a file's end [pictureLength] reads for its last packet. */
const TAIL_S = 60;

/**
 * The latest end among ffprobe's `pts_time,duration_time` lines; null when
 * none has a time. A loop, not a spread: a spread of one number a packet
 * throws past about 125,000 of them, a feature film's picture at 24 a second.
 */
function lastEnd(csv: string): number | null {
	let last = 0;
	for (const line of csv.split('\n')) {
		const [pts, d] = line.split(',');
		if (!pts) continue;
		const end = Number(pts) + (Number.isFinite(Number(d)) ? Number(d) : 0);
		if (end > last) last = end;
	}
	return last > 0 ? last : null;
}

/**
 * How long [path]'s picture runs, which its container may not: a subtitle cue
 * or a sound past the last frame stretches the file's own length (`facts`'
 * `format=duration`), never the picture. The video stream's duration (an
 * MP4's), else its DURATION tag (a Matroska track's, as ffmpeg and mkvmerge
 * write it to a file), else its last packet's end; null when none reads.
 *
 * The last packet is read from the file's last minute (`-read_intervals`),
 * from the container's length: a Matroska file mediabunny wrote (a tab's kept
 * episode) has one and no tag, and reading its whole picture before every
 * KEEP would read the whole episode. ffprobe's times stay the file's own under
 * `-read_intervals`, and a start past the picture lands on its last key frame,
 * so the minute's last end is the picture's. A file with no length at all (a
 * Matroska ffmpeg wrote to a pipe) is read whole, as is one whose last minute
 * read no packet: there is no other way to its end.
 */
async function pictureLength(path: string): Promise<number | null> {
	const head = await probeText([
		'-select_streams',
		'v:0',
		'-show_entries',
		'stream=duration:stream_tags:format=duration',
		'-of',
		'json',
		path
	]);
	let read: {
		streams?: { duration?: string; tags?: Record<string, string> }[];
		format?: { duration?: string };
	};
	try {
		read = JSON.parse(head) as typeof read;
	} catch {
		read = {};
	}
	const stream = read.streams?.[0];
	const own = Number(stream?.duration);
	if (own > 0) return own;
	const tag = Object.entries(stream?.tags ?? {}).find(([k]) => /^duration(-\w+)?$/i.test(k));
	const tagged = tag ? clockSeconds(tag[1]) : null;
	if (tagged !== null && tagged > 0) return tagged;
	const packets = (from: string[]) =>
		probeText([
			...from,
			'-select_streams',
			'v:0',
			'-show_entries',
			'packet=pts_time,duration_time',
			'-of',
			'csv=p=0',
			path
		]);
	const file = Number(read.format?.duration);
	if (file > TAIL_S) {
		const tail = lastEnd(await packets(['-read_intervals', `${file - TAIL_S}%`]));
		if (tail !== null) return tail;
	}
	return lastEnd(await packets([]));
}

/** [job]'s downloaded episode's picture length, read once per job. */
const pictureOf = (job: Job, file: string) => (job.picture ??= pictureLength(file));

/**
 * Where a computer's clip of a downloaded episode ends: MARK OUT, or the
 * picture's end before it, as a tab's does (`clipEnd`, media/clip.ts). A range
 * that starts past the picture keeps the MARK OUT asked: there is nothing to cut.
 */
const fileEnd = (job: Job, picture: number | null) =>
	picture !== null && picture > job.from ? Math.min(job.to, picture) : job.to;

type Probed = {
	start: number;
	seconds: number | null;
	width: number | null;
	height: number | null;
	audio: string[];
	subtitles: string[];
	/** Each subtitle stream's codec, in the file's order beside `subtitles`. */
	subtitleCodecs: string[];
};
async function facts(path: string): Promise<Probed> {
	const j = (await probeJson(path)) as {
		format?: { start_time?: string; duration?: string };
		streams?: {
			codec_type: string;
			codec_name?: string;
			width?: number;
			height?: number;
			tags?: { language?: string };
		}[];
	};
	const video = j.streams?.find((s) => s.codec_type === 'video');
	const tagsOf = (type: string) =>
		(j.streams ?? [])
			.filter((s) => s.codec_type === type)
			.map((s) => (s.tags?.language ?? '').toLowerCase());
	return {
		start: Number(j.format?.start_time ?? 0) || 0,
		seconds: Number(j.format?.duration) || null,
		width: video?.width ?? null,
		height: video?.height ?? null,
		audio: tagsOf('audio'),
		subtitles: tagsOf('subtitle'),
		subtitleCodecs: (j.streams ?? [])
			.filter((s) => s.codec_type === 'subtitle')
			.map((s) => s.codec_name ?? '')
	};
}

/**
 * Subtitle codecs a clip takes as text: cut by their cues (`cutCues`) and
 * written as SubRip. Matroska cannot hold mov_text (an MP4's), so a copy of
 * one failed every clip from such a file; and an input seek drops a cue that
 * starts before the in point, where cutting keeps it.
 */
const CUT_AS_TEXT = new Set(['mov_text', 'subrip', 'srt', 'webvtt', 'text']);
/**
 * SubStation keeps its own styling as itself, in band. Pictures (PGS, DVD,
 * DVB) are copied as they are: Matroska holds them, and they have no text to
 * cut, so a picture shown across the in point is lost with the seek.
 */
const KEPT_AS_ASS = new Set(['ass', 'ssa']);

/**
 * The video encoder this ffmpeg has, as the one place says it (`listedEncoders`,
 * server/encoders.ts, which the player's converted copy asks too). The release
 * bundles an LGPL build (`ops/release/versions.json`), which has no libx264; it
 * has libopenh264, so that is what a real install cuts with. A distro's ffmpeg
 * usually has x264, which is the better encoder at the same size. Asked once
 * per binary. A clip is never cut on a graphics card: its encoders are the
 * player's alone.
 */
const AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '192k'];
const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'];
const OPENH264 = ['-c:v', 'libopenh264', '-b:v', '8M', '-pix_fmt', 'yuv420p'];
const VP9 = ['-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-pix_fmt', 'yuv420p'];
/** The video half of `encodeArgs`: the one rule, which the MP4 export reads too. A binary that cannot be asked is taken to have libx264, as always. */
async function videoArgs(): Promise<string[]> {
	const has = await listedEncoders(FFMPEG());
	if (!has) return X264;
	return has.has('libx264') ? X264 : has.has('libopenh264') ? OPENH264 : VP9;
}
async function encodeArgs(): Promise<string[]> {
	return [...(await videoArgs()), ...AUDIO_ARGS];
}
/** What the row says cut it (/highlights prints it): the encoder `videoArgs` chose. */
async function clipQuality(): Promise<string> {
	return (await videoArgs()) === VP9 ? 'mkv vp9' : 'mkv h264';
}
/**
 * H.264 as this ffmpeg makes it (libx264, else libopenh264), or null when it has
 * neither: an MP4 that "plays anywhere" is never VP9.
 */
export async function h264Args(): Promise<string[] | null> {
	const v = await videoArgs();
	return v === VP9 ? null : v;
}
/** A language as the player names a track (EN, PT-BR) against a file's tag (eng, por). */
const sameLang = (track: string, tag: string) =>
	track.toLowerCase() === tag.toLowerCase() || iso3(track.split('-')[0]) === tag.toLowerCase();
/** `-disposition` so that the track showing at KEEP is the clip's default, and only that one. */
function dispositions(langs: string[], showing: string | null): string[] {
	const at = showing ? langs.findIndex((l) => sameLang(showing, l)) : -1;
	return langs.flatMap((_, i) => [`-disposition:s:${i}`, i === at ? 'default' : '0']);
}
/**
 * `-disposition` so that the track heard at KEEP is the clip's default. [place]
 * is where it is among [langs], for a downloaded file whose two tracks share a
 * language (ES and ES-2 are both `spa`): it wins where the tag there agrees
 * with [heard], else (a file downloaded again in another order) the first
 * track of that language does. With no match the track at `otherwise` is, or
 * the file's own say stands when that is -1.
 */
function audioDispositions(
	langs: string[],
	heard: string | null,
	otherwise: number,
	place: number | null = null
): string[] {
	const placed =
		heard && place !== null && place >= 0 && place < langs.length && sameLang(heard, langs[place])
			? place
			: -1;
	const found = placed >= 0 ? placed : heard ? langs.findIndex((l) => sameLang(heard, l)) : -1;
	const at = found >= 0 ? found : otherwise;
	return at < 0 ? [] : langs.flatMap((_, i) => [`-disposition:a:${i}`, i === at ? 'default' : '0']);
}

class Failed extends Error {
	readonly why: ClipFailure;
	readonly stoppedAt: number | null;
	constructor(why: ClipFailure, stoppedAt: number | null = null) {
		super(why);
		this.why = why;
		this.stoppedAt = stoppedAt;
	}
}

function classify(e: unknown, fallback: ClipFailure): Failed {
	if (e instanceof Failed) return e;
	if (e instanceof EngineError && e.failure === 'down') return new Failed('down');
	const text = `${(e as Error)?.message ?? ''} ${(e as { stderr?: string })?.stderr ?? ''}`;
	// A browser's storage refusing a write is no room too, as for every lane (`foundNoRoom`).
	if (foundNoRoom(e) || /No space left on device/i.test(text)) return new Failed('disk');
	return new Failed(fallback);
}

/** What ffmpeg logs when an HLS segment did not arrive; it logs it and carries on, exit 0. */
const SEGMENT_LOST =
	/Failed to open segment|Server returned|HTTP error|Connection (refused|reset)/i;

/** Every `URI=` of a tag resolved against the playlist it came from. */
const resolveUris = (tag: string, base: string) =>
	tag.replace(/URI=(["'])(.*?)\1/g, (whole, q: string, uri: string) => {
		try {
			return `URI=${q}${new URL(uri, base).href}${q}`;
		} catch {
			return whole;
		}
	});

/**
 * Keeps only the segments that cover the range, and their tags, so ffmpeg asks
 * for those and nothing else: given the whole list it opens the first segment to
 * probe the stream, whatever `-ss` says. A segment's URI, and the `URI=` of a key
 * or an init segment, are resolved against the playlist they came from and left
 * pointing at the proxy: the trimmed list is served from another port, where a
 * root-relative one answers 404. Its sequence is the first kept segment's own,
 * because a key with no IV decrypts by that number. Null when no segment reaches
 * the range. `start` is the episode second the first kept segment begins.
 */
export function trimPlaylist(
	text: string,
	base: string,
	from: number,
	to: number,
	pad = FETCH_PAD_S
): { text: string; start: number; end: number; total: number; segments: number } | null {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const head: string[] = [];
	const segs: { tags: string[]; uri: string; at: number; d: number }[] = [];
	let pending: string[] = [];
	let d = 0;
	let at = 0;
	let firstSequence = 0;
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) continue;
		if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
			firstSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length)) || 0;
		} else if (line.startsWith('#EXTINF:')) {
			d = Number(line.slice(8).split(',')[0]) || 0;
			pending.push(line);
		} else if (line.startsWith('#EXT-X-ENDLIST')) {
			continue;
		} else if (line.startsWith('#')) {
			if (segs.length === 0 && d === 0 && !/^#EXT-X-(KEY|MAP|DISCONTINUITY)/.test(line))
				head.push(line);
			else pending.push(line);
		} else {
			segs.push({ tags: pending, uri: new URL(line, base).href, at, d });
			at += d;
			pending = [];
			d = 0;
		}
	}
	const total = at;
	const kept = segs.filter((s) => s.at + s.d > Math.max(0, from - pad) && s.at < to);
	if (!kept.length) return null;
	// An encrypted stream's key tag sits on the first segment it applies to,
	// which may be before the range: carried onto the first kept one. Only the
	// last KEY and the last MAP before it are in force there; a list whose keys
	// go A, B, A must not end the carried tags on B.
	const firstKept = segs.indexOf(kept[0]);
	const seen = segs
		.slice(0, firstKept + 1)
		.flatMap((s) => s.tags.filter((t) => /^#EXT-X-(KEY|MAP)/.test(t)));
	const lastOf = (tag: string) => seen.findLastIndex((t) => t.startsWith(tag));
	const carried = [lastOf('#EXT-X-MAP'), lastOf('#EXT-X-KEY')]
		.filter((i) => i >= 0)
		.sort((a, b) => a - b)
		.map((i) => seen[i]);
	const body = kept
		.flatMap((s, i) =>
			i === 0
				? [...carried, ...s.tags.filter((t) => !/^#EXT-X-(KEY|MAP)/.test(t)), s.uri]
				: [...s.tags, s.uri]
		)
		.map((l) => (l.startsWith('#') ? resolveUris(l, base) : l));
	const end = kept.at(-1)!.at + kept.at(-1)!.d;
	return {
		text: [
			...head.map((l) => resolveUris(l, base)),
			`#EXT-X-MEDIA-SEQUENCE:${firstSequence + firstKept}`,
			...body,
			'#EXT-X-ENDLIST',
			''
		].join('\n'),
		start: kept[0].at,
		end,
		total,
		segments: kept.length
	};
}

const attribute = (line: string, name: string): string | null => {
	const m = new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line);
	return m ? (m[1] ?? m[2]) : null;
};

/** A track a master names for a variant. No `uri`: it is inside the variant's own stream. */
export type AudioRendition = { uri: string | null; lang: string; isDefault: boolean };

/**
 * The variant of a master playlist nearest a height, and the audio its group
 * names; null for a media playlist.
 */
export function pickVariant(
	text: string,
	base: string,
	height: number | null
): { uri: string; audio: AudioRendition[] } | null {
	const lines = text
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((l) => l.trim());
	const found: { uri: string; h: number; group: string | null }[] = [];
	lines.forEach((line, i) => {
		if (!line.startsWith('#EXT-X-STREAM-INF')) return;
		const uri = lines[i + 1];
		if (uri)
			found.push({
				uri,
				h: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
				group: attribute(line, 'AUDIO')
			});
	});
	if (!found.length) return null;
	const want = height ?? 1080;
	const best = [...found].sort((a, b) => Math.abs(a.h - want) - Math.abs(b.h - want))[0];
	const audio = lines
		.filter(
			(l) =>
				best.group !== null &&
				l.startsWith('#EXT-X-MEDIA:') &&
				attribute(l, 'TYPE') === 'AUDIO' &&
				attribute(l, 'GROUP-ID') === best.group
		)
		.map((l) => {
			const uri = attribute(l, 'URI');
			return {
				uri: uri === null ? null : new URL(uri, base).href,
				lang: attribute(l, 'LANGUAGE') ?? attribute(l, 'NAME') ?? '',
				isDefault: attribute(l, 'DEFAULT') === 'YES'
			};
		});
	return { uri: new URL(best.uri, base).href, audio };
}

/**
 * A playlist's text, or null when the answer isn't one: `serveMaster` wraps a
 * hoster's plain file as a variant, and reading a whole episode to find that out
 * would hold it all in memory, so only its first bytes are looked at.
 */
async function playlistOrNull(url: string, secret: string): Promise<string | null> {
	const r = await fetch(url, { headers: { 'x-tsundoku': secret } });
	if (!r.ok || !r.body) {
		await r.body?.cancel();
		throw new Failed('stream');
	}
	const reader = r.body.getReader();
	const decoder = new TextDecoder();
	let text = '';
	let bytes = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.length;
		text += decoder.decode(value, { stream: true });
		const enough = text.trimStart().length >= '#EXTM3U'.length;
		if ((enough && !isPlaylist(text)) || bytes > MAX_PLAYLIST) {
			await reader.cancel();
			return null;
		}
	}
	return isPlaylist(text) ? text : null;
}

/**
 * A trimmed playlist, served for the length of one fetch. Over http and not from a
 * file, because ffmpeg's HLS reader carries the secret header to a segment only
 * from a playlist it opened over http: from a file every segment answers 403.
 */
function servedOnce(text: string): Promise<{ url: string; close: () => void }> {
	const path = `/${randomBytes(12).toString('hex')}.m3u8`;
	const server = createServer((req, res) => {
		if (req.url !== path) return res.writeHead(404).end();
		res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end(text);
	});
	return new Promise((ok) =>
		server.listen(0, '127.0.0.1', () =>
			ok({
				url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
				close: () => server.close()
			})
		)
	);
}

/** Where a stream's input is: its playlist's text, or null for a plain file. */
type Source = { url: string; listing: string | null };

/**
 * One input, the part of it the range needs, into `part`. `start` is the episode
 * second `part` begins at: a video's and an audio's segments start at different
 * seconds, so each input keeps its own.
 */
async function fetchTrack(
	job: Job,
	source: Source,
	part: string,
	map: string[],
	secret: string,
	report: (done: number) => void
): Promise<{ start: number; end: number }> {
	let server: { url: string; close: () => void } | null = null;
	try {
		const hls = source.listing !== null;
		let input: string[];
		let start: number;
		let end: number;
		if (source.listing !== null) {
			const kept = trimPlaylist(source.listing, source.url, job.from, job.to);
			if (!kept) throw new Failed('stream', job.from);
			start = kept.start;
			end = kept.end;
			server = await servedOnce(kept.text);
			input = ['-extension_picky', '0', '-f', 'hls', '-i', server.url];
		} else {
			// A file a hoster links to has no segments: ffmpeg seeks it by range.
			// `-t` is an input option here, before `-i`, so it counts from the seek:
			// after `-i` it is an output option, and under `-copyts` an output's time
			// is the file's own, so it stopped at second `end - start` of the episode
			// and a range past the first minute came back empty.
			start = Math.max(0, job.from - FETCH_PAD_S);
			end = job.to + FETCH_PAD_S;
			input = [
				'-copyts',
				'-start_at_zero',
				'-ss',
				String(start),
				'-t',
				String(end - start),
				'-i',
				source.url
			];
		}
		const { stderr } = await ranFfmpeg(
			[
				'-nostdin',
				'-y',
				'-loglevel',
				'warning',
				'-progress',
				'pipe:1',
				'-rw_timeout',
				STALL_US,
				'-headers',
				`x-tsundoku: ${secret}\r\n`,
				...input,
				...map,
				'-c',
				'copy',
				'-f',
				'matroska',
				part
			],
			job,
			(s) => report(s / Math.max(1, end - start))
		);
		if (job.dropped) throw new Failed('stream');
		const f = await facts(part);
		// Where the part ends, in episode seconds. An HLS part starts at zero, so
		// its duration is its length and it ends that far after the first kept
		// segment. A plain file's part keeps the episode's own timestamps
		// (`-copyts`), and a Matroska file's probed duration is then its last
		// timestamp, the absolute end, not a length: adding its start would put
		// the end a whole fetch window late, and a short fetch would pass for the
		// whole range.
		const fileStart = hls ? start : f.start;
		const fileEnd = hls ? start + (f.seconds ?? 0) : (f.seconds ?? 0);
		if (SEGMENT_LOST.test(stderr) || f.seconds === null || fileEnd - fileStart <= 0)
			throw new Failed('stream', hls ? fileEnd : fileStart);
		// ffmpeg's HLS reader skips a segment it could not get and exits 0, so a
		// file shorter than its segments add up to is a hole, not a short stream.
		if (hls && fileEnd - start < end - start - 1) throw new Failed('stream', fileEnd);
		return { start: fileStart, end: fileEnd };
	} finally {
		server?.close();
	}
}

/** The video to fetch for a pick, and the audio that goes with it. */
async function ladderOf(
	pick: { quality: { kind: string; audio: { lang: string; src: string }[] } },
	url: string,
	local: (src: string) => string,
	secret: string,
	height: number | null
): Promise<Source & { audio: AudioRendition[] }> {
	// A master that names no audio (a video that was a master already, served as
	// it is) still has the tracks the source listed, as for a download.
	const listed = pick.quality.audio.map((a) => ({
		uri: local(a.src),
		lang: a.lang,
		isDefault: false
	}));
	const top = pick.quality.kind === 'hls' ? await playlistOrNull(url, secret) : null;
	if (top === null) return { url, listing: null, audio: listed };
	const variant = pickVariant(top, url, height);
	if (!variant) return { url, listing: top, audio: listed };
	return {
		url: variant.uri,
		listing: await playlistOrNull(variant.uri, secret),
		audio: variant.audio.length ? variant.audio : listed
	};
}

type FetchedAudio = { path: string; start: number; lang: string };

/**
 * Fetches what the range needs under `stem`: the video, then each separate audio
 * track, one input each (`parts` names every file made, for whoever cleans up). A
 * track the stream names and doesn't deliver fails the attempt: a clip that says
 * made and is silent is worse than one that says why it wasn't.
 */
async function fetchPart(
	job: Job,
	stem: string,
	parts: string[]
): Promise<{
	path: string;
	start: number;
	end: number;
	subtitles: { lang: string; src: string }[];
	audio: FetchedAudio[];
	/** Tracks inside the video's own stream, in its order. */
	inBand: string[];
	/** Which of inBand then audio the master calls the default. */
	defaultAudio: number;
}> {
	const { port, secret } = await loopback();
	const local = (src: string) => `http://127.0.0.1:${port}${src}`;
	let streams;
	try {
		streams = await episodeStreams(job.entryId, true, job.fresh);
	} catch (e) {
		throw classify(e, 'stream');
	}
	const tries = streams ? streamsToTry(streams.servers, job.height ?? 1080) : [];
	if (!tries.length) throw new Failed('stream', job.from);
	let last: Failed = new Failed('stream', job.from);
	for (const pick of tries) {
		const url = local(pick.quality.src);
		try {
			const ladder = await ladderOf(pick, url, local, secret, job.height);
			const separate = ladder.audio.filter(
				(a): a is AudioRendition & { uri: string } => a.uri !== null
			);
			const named = ladder.audio.filter((a) => a.uri === null);
			const inputs = 1 + separate.length;
			const shareOf = (i: number) => (done: number) => {
				job.percent = Math.min(99, Math.round(((i + Math.min(1, done)) / inputs) * 100));
			};
			const videoPart = `${stem}.fetch.part`;
			parts.push(videoPart);
			// Separate tracks replace whatever the video carries, as in a download;
			// a track the master says is inside the video is kept beside them.
			const video = await fetchTrack(
				job,
				ladder,
				videoPart,
				separate.length && !named.length ? ['-map', '0:v:0'] : ['-map', '0:v:0', '-map', '0:a?'],
				secret,
				shareOf(0)
			);
			const inside = separate.length && !named.length ? [] : (await facts(videoPart)).audio;
			if (named.length && !inside.length) throw new Failed('stream', job.from);
			const audio: FetchedAudio[] = [];
			for (const [i, a] of separate.entries()) {
				if (job.dropped) throw new Failed('stream');
				let listing = await playlistOrNull(a.uri, secret);
				let uri = a.uri;
				const nested = listing === null ? null : pickVariant(listing, a.uri, null);
				if (nested) {
					uri = nested.uri;
					listing = await playlistOrNull(uri, secret);
				}
				const path = `${stem}.a${i}.fetch.part`;
				parts.push(path);
				const got = await fetchTrack(
					job,
					{ url: uri, listing },
					path,
					['-map', '0:a:0'],
					secret,
					shareOf(i + 1)
				);
				// Named, there, and over long before the picture is: nearly silent all the same.
				if (got.end < Math.min(job.to, video.end) - 1) throw new Failed('stream', got.end);
				audio.push({ path, start: got.start, lang: a.lang });
			}
			const inBand = inside.map((tag, i) => named[i]?.lang ?? tag);
			const master = [...named, ...separate];
			return {
				path: videoPart,
				start: video.start,
				end: video.end,
				subtitles: pick.quality.subtitles,
				audio,
				inBand,
				defaultAudio: Math.max(
					0,
					master.findIndex((a) => a.isDefault)
				)
			};
		} catch (e) {
			if (job.dropped) throw e;
			for (const f of parts.splice(0)) rmSync(f, { force: true });
			last = classify(e, 'stream');
			if (last.why === 'disk' || last.why === 'down') throw last;
			if (last.stoppedAt === null) last = new Failed('stream', job.from);
		}
	}
	throw last;
}

/** Each subtitle track fetched, cut and shifted to zero, in the order the player lists them. */
async function subtitleParts(
	job: Job,
	tracks: { lang: string; src: string }[],
	stem: string,
	to: number
): Promise<{ path: string; lang: string }[]> {
	const { port, secret } = await loopback();
	const out: { path: string; lang: string }[] = [];
	for (const [i, t] of tracks.entries()) {
		try {
			const r = await fetch(`http://127.0.0.1:${port}${t.src}`, {
				headers: { 'x-tsundoku': secret }
			});
			if (!r.ok) continue;
			const path = `${stem}.${i}.vtt.part`;
			writeFileSync(path, toVtt(cutCues(parseVtt(await r.text()), job.from, to)));
			out.push({ path, lang: t.lang });
		} catch {
			// A track that wouldn't come is left out; the clip still is.
		}
	}
	return out;
}

/**
 * A downloaded file's text tracks (`CUT_AS_TEXT`), each read out as WebVTT up
 * to the out point in one ffmpeg run, cut to the range and written beside the
 * clip, as a streamed episode's are (`subtitleParts`). [index] is the track's
 * place among the file's subtitles. A run that fails leaves them out; the clip
 * still is.
 */
async function fileSubtitleParts(
	job: Job,
	file: string,
	f: Probed,
	stem: string,
	to: number
): Promise<{ path: string; lang: string; index: number }[]> {
	const text = f.subtitleCodecs.flatMap((c, index) =>
		CUT_AS_TEXT.has(c)
			? [{ index, lang: f.subtitles[index] ?? '', path: `${stem}.s${index}.vtt.part` }]
			: []
	);
	if (!text.length) return [];
	try {
		await ranFfmpeg(
			[
				'-nostdin',
				'-y',
				'-loglevel',
				'error',
				'-t',
				String(to),
				'-i',
				file,
				...text.flatMap((t) => ['-map', `0:s:${t.index}`, '-c:s', 'webvtt', '-f', 'webvtt', t.path])
			],
			job,
			() => {}
		);
	} catch (e) {
		for (const t of text) rmSync(t.path, { force: true });
		if (job.dropped) throw e;
		return [];
	}
	const out: { path: string; lang: string; index: number }[] = [];
	for (const t of text) {
		try {
			const cues = parseVtt(readFileSync(t.path, 'utf8'));
			writeFileSync(t.path, toVtt(cutCues(cues, job.from, to)));
			out.push(t);
		} catch {
			// A track that wouldn't read is left out; the clip still is.
			rmSync(t.path, { force: true });
		}
	}
	return out;
}

/**
 * A downloaded file's subtitle tracks as the clip takes them, in the file's
 * order: a text track from its cut part (inputs 1 on, in `parts`' order) as
 * SubRip, SubStation in band as itself, anything else copied in band. A text
 * track whose part did not come is left out.
 */
type SubTrack = { map: string; codec: string; lang: string; cut: boolean };
function fileSubtitles(f: Probed, parts: { index: number }[]): SubTrack[] {
	return f.subtitleCodecs.flatMap((c, index): SubTrack[] => {
		const lang = f.subtitles[index] ?? '';
		if (CUT_AS_TEXT.has(c)) {
			const at = parts.findIndex((p) => p.index === index);
			return at < 0 ? [] : [{ map: `${at + 1}:s:0`, codec: 'srt', lang, cut: true }];
		}
		return [{ map: `0:s:${index}`, codec: KEPT_AS_ASS.has(c) ? 'ass' : 'copy', lang, cut: false }];
	});
}

/**
 * What a cut leaves for the row: the clip's part, its still's (none where
 * nothing could draw one), the clip's real start, its facts and its subtitle
 * sidecars' parts.
 */
type Made = {
	clip: string;
	still: { path: string; ext: 'webp' | 'png' } | null;
	/** The clip's first second in the episode: MARK IN, or the key frame a copy starts on. */
	start: number;
	/**
	 * Its last: MARK OUT, or where the episode or the stream ended before it. The
	 * job keeps the range asked until the row is written (`runJob`), so a failure
	 * after the cut shows, and TRY AGAIN posts, what was asked.
	 */
	end: number;
	facts: { width: number | null; height: number | null };
	quality: string;
	/** Sidecars beside the copy, in the order kept: a tab's subtitles (`subtitleSidecar`). */
	subs: { path: string; lang: string }[];
};

/** The clip lane's parts end in `.part`: the sweep takes every one no cut is holding. */
const partsOf = (made: Made | null) =>
	made
		? [made.clip, ...(made.still ? [made.still.path] : []), ...made.subs.map((s) => s.path)]
		: [];

const cut = (job: Job, area: ReturnType<typeof highlightsArea>): Promise<Made> =>
	runsFfmpeg(edition()) ? cutWithFfmpeg(job, area) : cutInTab(job, area);

/**
 * A tab's clip, with no ffmpeg (src/lib/server/media/clip.ts): the packets
 * copied from the key frame at or before MARK IN, in the media jobs' turn. Of
 * the kept episode, or, with none, of its stream (`fromStream`), read through
 * the server's own route a slice at a time while it is copied. Its subtitles
 * are the episode's sidecars, or the stream's tracks, cut from the clip's real
 * start to its real end, and its still the clip's first frame, where the
 * worker can draw one (`drawsFrames`). A MARK OUT past the episode's end is
 * its end in `Made`, and reaches the job only with the row.
 */
async function cutInTab(job: Job, area: ReturnType<typeof highlightsArea>): Promise<Made> {
	const file = episodeFile(job.entryId);
	job.streamed = file === null;
	const tag = randomBytes(6).toString('hex');
	const names = [`${tag}.mkv.part`, `${tag}.mkv.body.part`, `${tag}.still.part`];
	const made: Made = {
		clip: join(area.clips, names[0]),
		still: null,
		start: job.from,
		end: job.to,
		facts: { width: null, height: null },
		quality: '',
		subs: []
	};
	const stillPart = join(area.stills, names[2]);
	const released = names.map(holdPart);
	const media = await import('../media/clip.ts');
	// A stream is read while it is copied, so that is its fetch (1 of 2) and the
	// still its cut; a kept file's copy is the cut. [reach] hears where the copy
	// has got to, in episode seconds.
	const copy = (episode: Episode, reach?: (at: number) => void) =>
		inTurn(async () => {
			job.step = job.streamed ? 'fetching' : 'cutting';
			job.percent = 0;
			const got = await media.cutClip({
				...episode,
				from: job.from,
				to: job.to,
				path: made.clip,
				fits: async (need) => {
					const room = await roomFor(area.clips);
					return !room || fits(room, need);
				},
				progress: (done, at) => {
					job.percent = Math.min(99, Math.round(done * 100));
					reach?.(at);
				}
			});
			made.start = got.start;
			made.end = got.end;
			made.facts = { width: got.width, height: got.height };
			made.quality = `mkv ${got.codec ?? 'video'} · copied`;
			if (job.dropped) return;
			job.step = 'cutting';
			if (drawsFrames(edition())) made.still = await stillOf(made.clip, stillPart);
		});
	try {
		if (file) {
			await copy({ file });
			if (!job.dropped) made.subs = cutSidecars(file, made.start, made.end, area.clips, tag);
		} else {
			const pick = await fromStream(job, copy, media);
			if (!job.dropped)
				made.subs = await streamSubtitles(
					pick.quality.subtitles,
					made.start,
					made.end,
					area.clips,
					tag
				);
		}
		return made;
	} catch (e) {
		for (const f of [...partsOf(made), stillPart]) rmSync(f, { force: true });
		throw e instanceof media.NoRoom ? new Failed('disk') : e;
	} finally {
		for (const release of released) release();
	}
}

/** The episode's streams to read, nearest the quality asked first, as a download tries them. */
async function streamPicks(job: Job) {
	let streams;
	try {
		streams = await episodeStreams(job.entryId, true, job.fresh);
	} catch (e) {
		throw classify(e, 'stream');
	}
	return streams ? streamsToTry(streams.servers, job.height ?? 1080) : [];
}

/**
 * `streamPicks`, resolved once per job and shared by whoever asks first: the
 * key frame's look (`keptFromKey`) and the cut (`fromStream`). TRY AGAIN is a
 * new job, so it asks afresh, once. `episodeStreams`' own comment says why
 * twice is worse: a source asked again too soon answers with fewer videos.
 * A first ask that failed fails the cut too, rather than being asked again.
 */
const picksOf = (job: Job) => (job.picks ??= streamPicks(job));

/**
 * A stream as `cutClip` reads it: a ✕ stops the reading at the next slice, not
 * the copy's end. A master is read at the variant nearest the QUALITY asked,
 * as `streamPicks` picks the stream and a computer reads its master
 * (`pickVariant`), so a tab and a computer read the same variant of the same
 * ask, and the key frame's look (`keptFromKey`) reads the cut's.
 */
const streamed = (job: Job, src: string): Episode => ({
	src,
	height: job.height ?? 1080,
	ask: (route, range) =>
		job.dropped ? Promise.reject(new Failed('stream')) : askRoute(route, range)
});

/**
 * A streamed episode's clip in a tab: each of its streams in turn until one
 * is copied, as a tab's keep tries them, and the one that was. A stream of a
 * kind no tab reads (media/keep.ts' `NotKeptYet`: an HLS of MPEG-TS segments,
 * encrypted, or with its audio apart) is THE FILE COULDN'T BE READ, since the
 * stream did answer; one whose host failed is THE STREAM STOPPED ANSWERING.
 * No room and a server that isn't answering end the tries.
 */
async function fromStream(
	job: Job,
	copy: (episode: Episode, reach?: (at: number) => void) => Promise<void>,
	media: typeof import('../media/clip.ts')
) {
	const tries = await picksOf(job);
	let last = new Failed('stream', job.from);
	for (const pick of tries) {
		// Where this try's copy got to, never before MARK IN: one server's reach
		// never dates another's failure, and one that failed before a packet
		// stopped at MARK IN. A computer's stream keeps its last server's stop
		// the same way (`fetchPart`).
		let reached = job.from;
		try {
			await copy(streamed(job, pick.quality.src), (at) => (reached = Math.max(reached, at)));
			return pick;
		} catch (e) {
			if (job.dropped || e instanceof media.NoRoom) throw e;
			const f = e instanceof media.NotKeptYet ? new Failed('file') : classify(e, 'stream');
			if (f.why === 'disk' || f.why === 'down') throw f;
			last = f.why === 'stream' && f.stoppedAt === null ? new Failed('stream', reached) : f;
		}
	}
	throw last;
}

/**
 * A stream's subtitle tracks, each asked of the server's own route, cut to the
 * clip and shifted to its real start, as parts in [dir], in the stream's order.
 * A track that won't come is left out; the clip still is.
 */
async function streamSubtitles(
	tracks: { lang: string; src: string }[],
	from: number,
	to: number,
	dir: string,
	tag: string
): Promise<Made['subs']> {
	const out: Made['subs'] = [];
	for (const [i, t] of tracks.entries()) {
		const token = SUBTITLE_ROUTE.exec(t.src)?.[1];
		if (!token) continue;
		const path = join(dir, `${tag}.s${i}.vtt.part`);
		try {
			const res = await serveSubtitle(token);
			writeFileSync(path, toVtt(cutCues(parseVtt(await res.text()), from, to)));
			out.push({ path, lang: t.lang });
		} catch {
			rmSync(path, { force: true });
		}
	}
	return out;
}

/** The clip's first frame, as a WebP where the browser writes one, else the PNG it gave. */
async function stillOf(clip: string, part: string): Promise<Made['still']> {
	const frames = await import('../media/frames.ts');
	const png = await frames.frameAt(clip, 0).catch(() => null);
	if (!png) return null;
	const sharp = (await import('sharp')).default;
	const { data, info } = await sharp(Buffer.from(png.buffer, png.byteOffset, png.byteLength))
		.webp({ quality: 80 })
		.toBuffer({ resolveWithObject: true });
	writeFileSync(part, data);
	return { path: part, ext: info.format === 'webp' ? 'webp' : 'png' };
}

/**
 * The kept episode's subtitle sidecars, cut to the clip and shifted to its real
 * start, as parts in [dir]. A track that won't read is left out; the clip
 * still is.
 */
function cutSidecars(
	file: string,
	from: number,
	to: number,
	dir: string,
	tag: string
): Made['subs'] {
	let names: string[];
	try {
		names = readdirSync(dirname(file));
	} catch {
		return [];
	}
	const out: Made['subs'] = [];
	sidecarsOf(file, names).forEach((t, i) => {
		const path = join(dir, `${tag}.s${i}.vtt.part`);
		try {
			const cues = parseVtt(readFileSync(join(dirname(file), t.name), 'utf8'));
			writeFileSync(path, toVtt(cutCues(cues, from, to)));
			out.push({ path, lang: t.lang });
		} catch {
			rmSync(path, { force: true });
		}
	});
	return out;
}

async function cutWithFfmpeg(job: Job, area: ReturnType<typeof highlightsArea>): Promise<Made> {
	const tag = randomBytes(6).toString('hex');
	const clip = join(area.clips, `${tag}.mkv.part`);
	const still = join(area.stills, `${tag}.webp.part`);
	const fetched: string[] = [];
	// Where the clip ends: MARK OUT, or the picture's or the stream's end before it. The
	// job keeps the MARK OUT asked until its row is written (`Made.end`).
	let to: number;
	let subs: { path: string; lang: string }[] = [];
	const clean = () => {
		for (const f of [...fetched, ...subs.map((s) => s.path)]) rmSync(f, { force: true });
	};
	try {
		const file = episodeFile(job.entryId);
		let args: string[];
		if (file) {
			job.streamed = false;
			// The picture's end, not the container's: a cue past it would stretch the clip.
			to = fileEnd(job, await pictureOf(job, file));
			const f = await facts(file);
			const parts = await fileSubtitleParts(job, file, f, join(area.clips, tag), to);
			subs = parts;
			const tracks = fileSubtitles(f, parts);
			args = [
				'-ss',
				String(job.from),
				'-t',
				String(to - job.from),
				'-i',
				file,
				...parts.flatMap((s) => ['-f', 'webvtt', '-i', s.path]),
				'-map',
				'0:v:0',
				'-map',
				'0:a?',
				...tracks.flatMap((t) => ['-map', t.map]),
				...(await encodeArgs()),
				...tracks.flatMap((t, i) => [`-c:s:${i}`, t.codec]),
				// A cut part comes untagged: its language is the file's track's.
				...tracks.flatMap((t, i) =>
					t.cut && t.lang ? [`-metadata:s:s:${i}`, `language=${t.lang}`] : []
				),
				// The output's track i is the file's track i (`0:a?`), so its place holds.
				...audioDispositions(f.audio, job.audio, -1, job.audioAt),
				...dispositions(
					tracks.map((t) => t.lang),
					job.subtitle
				)
			];
		} else {
			job.step = 'fetching';
			job.percent = 0;
			job.streamed = true;
			const got = await fetchPart(job, join(area.clips, tag), fetched);
			// The stream ended before the out point: what there was is the clip.
			to = Math.min(job.to, got.end);
			if (to - job.from < 0.5) throw new Failed('stream', got.end);
			subs = await subtitleParts(job, got.subtitles, join(area.clips, tag), to);
			// Each input seeks by its own start, so the tracks line up with the picture.
			const span = to - job.from;
			const firstSub = 1 + got.audio.length;
			args = [
				'-ss',
				String(Math.max(0, job.from - got.start)),
				'-t',
				String(span),
				'-i',
				got.path,
				...got.audio.flatMap((a) => [
					'-ss',
					String(Math.max(0, job.from - a.start)),
					'-t',
					String(span),
					'-i',
					a.path
				]),
				...subs.flatMap((s) => ['-f', 'webvtt', '-i', s.path]),
				'-map',
				'0:v:0',
				...(got.inBand.length || !got.audio.length ? ['-map', '0:a?'] : []),
				...got.audio.flatMap((_, i) => ['-map', `${i + 1}:a:0`]),
				...subs.flatMap((_, i) => ['-map', `${i + firstSub}:s:0`]),
				...(await encodeArgs()),
				'-c:s',
				'srt',
				...got.audio.flatMap((a, i) => [
					`-metadata:s:a:${got.inBand.length + i}`,
					`language=${iso3(a.lang)}`
				]),
				...subs.flatMap((s, i) => [`-metadata:s:s:${i}`, `language=${iso3(s.lang)}`]),
				...audioDispositions(
					[...got.inBand, ...got.audio.map((a) => a.lang)],
					job.audio,
					got.defaultAudio
				),
				...dispositions(
					subs.map((s) => s.lang),
					job.subtitle
				)
			];
		}
		job.step = 'cutting';
		job.percent = 0;
		const span = to - job.from;
		await ranFfmpeg(
			[
				'-nostdin',
				'-y',
				'-loglevel',
				'error',
				'-progress',
				'pipe:1',
				...args,
				'-f',
				'matroska',
				clip
			],
			job,
			(s) => (job.percent = Math.min(99, Math.round((s / span) * 100)))
		);
		await ranFfmpeg(
			[
				'-nostdin',
				'-y',
				'-loglevel',
				'error',
				'-i',
				clip,
				'-frames:v',
				'1',
				'-c:v',
				'libwebp',
				'-f',
				'webp',
				still
			],
			job,
			() => {}
		);
		const f = await facts(clip);
		return {
			clip,
			still: { path: still, ext: 'webp' },
			start: job.from,
			end: to,
			facts: { width: f.width, height: f.height },
			quality: await clipQuality(),
			subs: []
		};
	} catch (e) {
		for (const f of [clip, still]) rmSync(f, { force: true });
		throw e;
	} finally {
		clean();
	}
}

function writeRow(
	job: Job,
	made: Made,
	area: ReturnType<typeof highlightsArea>,
	db: Database.Database,
	now: number
): number {
	return db
		.transaction(() => {
			// Read now: a series hidden while its clip was cut is hidden in the row.
			const snap = snapshot(job.entryId, true, db);
			if (!snap) throw new Failed('gone');
			// The subtitle showing at KEEP is the one /highlights plays by default: a tab's
			// sidecars have no flag of their own, so the row keeps the matched one's language.
			// Only the lane knows it, and only a tab's clip has sidecars; an ffmpeg clip
			// carries its default inside (`dispositions`).
			const shown = job.subtitle;
			const track = shown ? (made.subs.find((t) => sameLang(shown, t.lang))?.lang ?? null) : null;
			const id = Number(
				db
					.prepare(
						`INSERT INTO highlights (kind, series_id, entry_id, origin_key, number, season, clip_in,
							clip_out, series_title, series_kind, entry_label, entry_title, volume, made_at, hidden,
							copy_bytes, copy_width, copy_height, quality, track)
						VALUES ('clip', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
					)
					.run(
						snap.series_id,
						snap.entry_id,
						snap.origin_key,
						snap.number,
						snap.season,
						made.start,
						made.end,
						snap.series_title,
						snap.series_kind,
						snap.label,
						snap.title,
						snap.volume,
						now,
						snap.hidden,
						statSync(made.clip).size,
						made.facts.width,
						made.facts.height,
						made.quality,
						track
					).lastInsertRowid
			);
			const copy = `clips/${id}.mkv`;
			const still = made.still ? `stills/${id}.${made.still.ext}` : '';
			renameSync(made.clip, join(area.root, copy));
			if (made.still) renameSync(made.still.path, join(area.root, still));
			// Named from the copy, so the sweep and a DELETE find them by it (`sidecarsOf`).
			const seen = new Map<string, number>();
			for (const t of made.subs) {
				const k = (seen.get(t.lang) ?? 0) + 1;
				seen.set(t.lang, k);
				renameSync(t.path, subtitleSidecar(join(area.root, copy), t.lang, k));
			}
			db.prepare(`UPDATE highlights SET copy_path = ?, still_path = ? WHERE id = ?`).run(
				copy,
				still,
				id
			);
			return id;
		})
		.immediate();
}

/**
 * A tab's clip already kept from the same key frame to the same end: the
 * row's `clip_in` is the key frame's, not MARK IN, and its `clip_out` the
 * episode's end when MARK OUT ran past it, so `standing` alone can't find it
 * when it is asked again. The key frame and the episode's length are looked
 * for only when a clip starts before MARK IN and ends at MARK OUT, or inside
 * the range, where the episode's end would be: over a stream that costs a
 * slice or a few of the host's, asked of the first stream a cut would read.
 * A clip that ends before MARK IN is never this range's, and costs nothing.
 */
async function keptFromKey(job: Job, db: Database.Database): Promise<number | null> {
	const near = db
		.prepare(
			`SELECT 1 FROM highlights WHERE kind = 'clip' AND entry_id = ? AND deleted_at IS NULL
			AND clip_in < ? + 0.05
			AND (ABS(clip_out - ?) < 0.05 OR (clip_out < ? AND clip_out > ?)) LIMIT 1`
		)
		.get(job.entryId, job.from, job.to, job.to, job.from);
	if (!near) return null;
	const file = episodeFile(job.entryId);
	const media = await import('../media/clip.ts');
	let episode: Episode | null = file ? { file } : null;
	if (!episode) {
		const first = (await picksOf(job).catch(() => []))[0];
		episode = first ? streamed(job, first.quality.src) : null;
	}
	if (!episode) return null;
	const at = episode;
	const found = await inTurn(() => media.keyBefore(at, job.from)).catch(() => null);
	return found === null
		? null
		: standing(db, job.entryId, found.key, media.clipEnd(job.to, found.length));
}

/**
 * A computer's clip of a downloaded episode already kept to the picture's
 * end: its row's `clip_out` is where the picture ended when MARK OUT ran past
 * it, so `keepClip`'s own `standing` of the range asked can't find it.
 * Compares the end the cut would write (`fileEnd`), from the same reading.
 */
async function keptToEnd(job: Job, db: Database.Database): Promise<number | null> {
	const file = episodeFile(job.entryId);
	if (!file) return null;
	return standing(db, job.entryId, job.from, fileEnd(job, await pictureOf(job, file)));
}

async function runJob(job: Job): Promise<void> {
	const db = getDb();
	const area = highlightsArea();
	let made: Made | null = null;
	const forgetMade = () => {
		for (const f of partsOf(made)) rmSync(f, { force: true });
	};
	try {
		mkdirSync(area.clips, { recursive: true });
		mkdirSync(area.stills, { recursive: true });
		const before = runsFfmpeg(edition()) ? await keptToEnd(job, db) : await keptFromKey(job, db);
		if (before !== null) {
			// The job says what the row does, as once a cut has written one (below).
			const kept = db
				.prepare(`SELECT clip_in, clip_out FROM highlights WHERE id = ?`)
				.get(before) as { clip_in: number; clip_out: number };
			job.highlightId = before;
			job.from = kept.clip_in;
			job.to = kept.clip_out;
			job.step = 'made';
			job.percent = 100;
			return;
		}
		made = await cut(job, area);
		if (job.dropped) {
			forgetMade();
			return;
		}
		job.highlightId = writeRow(job, made, area, db, Date.now());
		// The job says what the row does once there is one, and not before: a tab's
		// clip starts on its key frame, and a clip ends where its episode or stream did.
		job.from = made.start;
		job.to = made.end;
		job.step = 'made';
		job.percent = 100;
	} catch (e) {
		// A finished clip no row will point at: the row failed, or the series went.
		forgetMade();
		if (job.dropped) return;
		const f = classify(e, job.streamed ? 'stream' : 'file');
		job.step = 'failed';
		job.why = f.why;
		job.stoppedAt = f.stoppedAt;
	} finally {
		job.finishedAt = Date.now();
		job.child = null;
	}
}

// One drain at a time, which looks again once it is done, so a KEEP pushed
// as the last job ended is never left waiting for the next one.
const pump = drain(
	async () => {
		for (let next = queue.shift(); next; next = queue.shift())
			if (!next.dropped) await runJob(next);
	},
	() => queue.length > 0
);

function forgetOld(now: number): void {
	for (const [id, j] of jobs)
		if (j.finishedAt !== null && now - j.finishedAt > KEEP_FINISHED_MS) jobs.delete(id);
}

/** A kept clip with this range already, not deleted. */
function standing(db: Database.Database, entryId: number, from: number, to: number): number | null {
	const r = db
		.prepare(
			`SELECT id FROM highlights WHERE kind = 'clip' AND entry_id = ? AND deleted_at IS NULL
			AND ABS(clip_in - ?) < 0.05 AND ABS(clip_out - ?) < 0.05 ORDER BY id LIMIT 1`
		)
		.get(entryId, from, to) as { id: number } | undefined;
	return r?.id ?? null;
}

export type KeepClip = {
	entryId: number;
	from: unknown;
	to: unknown;
	/** The track showing at KEEP, the clip's default; null when none shows. */
	subtitle?: string | null;
	/** The track heard at KEEP, the clip's default; null when there's no choice of one. */
	audio?: string | null;
	/**
	 * Its place among a downloaded file's audio tracks, which tells two of one
	 * language apart; none from a stream, or from a page older than this.
	 */
	audioAt?: number | null;
	height?: number | null;
	/** TRY AGAIN asks the stream afresh, as the player does, and replaces the failure. */
	fresh?: boolean;
};

/**
 * KEEP: a job, or the one already going for the same range (a second press), or
 * the clip already kept (`step: 'made'`). The lane picks it up in the background.
 */
export function keepClip(ask: KeepClip, reveal: boolean, db: Database.Database = getDb()): ClipJob {
	if (!swept) {
		swept = true;
		sweepClips(db);
	}
	// THIS PHONE cuts none: its MARK IN says so, and no other door makes one.
	if (edition() === 'local') throw new ClipError('this phone keeps no clip', 'not_here');
	const range = clipAsk(ask.from, ask.to);
	if (!range) throw new ClipError('no such range', 'bad_range');
	const ep = episodeRow(ask.entryId, reveal);
	if (!ep) throw new ClipError('no such episode', 'not_found');
	const snap = snapshot(ask.entryId, reveal, db);
	if (!snap) throw new ClipError('no such episode', 'not_found');
	const now = Date.now();
	forgetOld(now);
	// The page mirrors this to drop its own copy of a replaced failure (clip-marks.svelte.ts).
	const sameRange = (j: Job) =>
		j.entryId === ask.entryId &&
		Math.abs(j.from - range.from) < 0.05 &&
		Math.abs(j.to - range.to) < 0.05;
	// A new ask of a range replaces its failure, TRY AGAIN or a plain KEEP alike,
	// so a poll, a reload or a second device can't read the failure as the newest
	// word on this range over the clip that follows it. `fresh` only decides
	// whether the stream is asked afresh.
	for (const [id, j] of jobs) if (sameRange(j) && j.step === 'failed') jobs.delete(id);
	const twin = [...jobs.values()].find(
		(j) => sameRange(j) && !j.dropped && j.step !== 'failed' && j.step !== 'made'
	);
	if (twin) return publicJob(twin);
	const before = standing(db, ask.entryId, range.from, range.to);
	const job: Job = {
		id: randomBytes(8).toString('hex'),
		entryId: ask.entryId,
		seriesId: snap.series_id,
		seriesTitle: snap.series_title,
		entryLabel: snap.label,
		from: range.from,
		to: range.to,
		streamed: episodeFile(ask.entryId) === null,
		step: before !== null ? 'made' : 'waiting',
		percent: before !== null ? 100 : 0,
		why: null,
		stoppedAt: null,
		highlightId: before,
		finishedAt: before !== null ? now : null,
		subtitle: ask.subtitle ?? null,
		audio: ask.audio ?? null,
		audioAt: ask.audioAt ?? null,
		height: ask.height ?? null,
		fresh: ask.fresh ?? false,
		picks: null,
		picture: null,
		child: null,
		dropped: false
	};
	jobs.set(job.id, job);
	if (before === null) {
		queue.push(job);
		void pump();
	}
	return publicJob(job);
}

/** ✕: stops it and forgets it. Leaving the page does not come here (A6). */
export function dropClip(id: string, reveal: boolean): boolean {
	const j = jobs.get(id);
	if (!j || !episodeRow(j.entryId, reveal)) return false;
	j.dropped = true;
	j.child?.kill('SIGKILL');
	jobs.delete(id);
	return true;
}

/** Jobs the viewer may see: hidden means hidden, a job over a hidden series is none of theirs. */
export function clipJobs(reveal: boolean, entryId?: number): ClipJob[] {
	forgetOld(Date.now());
	const present = getDb().prepare(`SELECT 1 FROM highlights WHERE id = ? AND deleted_at IS NULL`);
	return (
		[...jobs.values()]
			// A clip deleted since it was made is no box on the scrubber.
			.filter((j) => j.step !== 'made' || !!present.get(j.highlightId))
			.filter(
				(j) => (entryId === undefined || j.entryId === entryId) && !!episodeRow(j.entryId, reveal)
			)
			.map(publicJob)
	);
}

/** For a test: the lane's own state back to nothing. */
export function forgetClips(): void {
	jobs.clear();
	queue.length = 0;
	swept = false;
	forgetEncoders();
}

/** The boxes on the scrubber for one episode: kept clips, hidden means hidden. */
export function keptClipRanges(
	entryId: number,
	reveal: boolean,
	db: Database.Database = getDb()
): { from: number; to: number; id: number }[] {
	return db
		.prepare(
			`SELECT id, clip_in AS "from", clip_out AS "to" FROM highlights
			WHERE kind = 'clip' AND entry_id = ? AND deleted_at IS NULL
				AND clip_in IS NOT NULL AND clip_out IS NOT NULL ${reveal ? '' : 'AND hidden = 0'}
			ORDER BY clip_in`
		)
		.all(entryId) as { from: number; to: number; id: number }[];
}
