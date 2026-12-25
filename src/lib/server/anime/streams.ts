import { spawn } from 'node:child_process';
import { videoKindsSql } from '../../library/kinds.ts';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { edition, runsFfmpeg } from '../edition.ts';
import { VISIBLE_SQL } from '../visibility.ts';
import { publicFetchAt, readCappedText } from '../net-guard.ts';
import { engineMedia, engineMediaPath, EngineError } from '../engine/client.ts';
import { callSource } from '../engine/backend.ts';
import { USER_AGENT } from '../engine/protocol.ts';
import { parseAnimeKey } from '../../library/downloads.ts';
import { readerSubtitles, sidecarsOf } from '../../library/anime-files.ts';
import { entryOriginSql } from '../season-facts.ts';
import { chosenMarks, saveSourceMarks } from './marks.ts';
import { lookupAniSkip } from './aniskip.ts';
import { currentSprite } from './sprites.ts';
import {
	codecString,
	containerType,
	copyRoute,
	MOST_CHANNELS,
	PICTURE_SUBTITLES,
	type ProbedStream
} from './repack.ts';
import { pictureHeights } from './convert.ts';
import { HIGH_42 } from '../encoders.ts';
import type { FileHolds, Sprite } from '../../library/player.ts';
import {
	chaptersOf,
	headersOf,
	hostFailure,
	isPlaylist,
	langName,
	onePerLanguage,
	PAGE_SNIFF,
	playlistSeconds,
	rewritePlaylist,
	serversOf,
	toVtt,
	trackCodes,
	variantsOf,
	videoKind,
	type EngineVideo,
	type HostFailure,
	type Range
} from '../../library/streams.ts';

/**
 * An episode's streams, through tsundoku (doc/ANIME.md,
 * "Streams"). The engine resolves an episode's videos (getVideoList); every
 * address in them, and in every playlist behind them, becomes a token of
 * tsundoku's own (`/api/anime/media/<token>`), so the browser never reaches
 * the engine (it has no route to it, and mustn't hold its token) or the site
 * (doc/PRIVACY.md). A token stands for an address and the headers the source
 * asked for, kept in memory: a restart forgets them, and the player resolves
 * again, as a stream gone stale is resolved again anyway.
 */

/**
 * An address and the headers its source asked for. [engine]: it's the
 * engine's own /video/ proxy, which only the engine's answers can name -- a
 * site's playlist naming a loopback address is fetched as any site address,
 * and refused (net-guard.ts).
 */
type Target = {
	url: string;
	headers: Record<string, string>;
	engine: boolean;
	/**
	 * A master playlist tsundoku writes itself: a video whose audio the source
	 * gives as separate tracks (KickAssAnime's), named as alternate audio so
	 * the player switches them as any HLS stream's.
	 */
	master?: { video: string; audio: { lang: string; token: string }[] };
	/**
	 * The playlist this address was found in, as a token: a segment a host
	 * refuses is why its playlist's stream stopped (`noteFailure`).
	 */
	parent?: string;
};

const KEPT = 50_000;
const targets = new Map<string, Target>();

/** One address as a token, the same token for the same address and headers. */
export function register(t: Target): string {
	const token = createHash('sha256')
		.update(`${t.engine ? 'e' : 's'}\n${t.url}\n${JSON.stringify(t.headers)}`)
		.digest('base64url')
		.slice(0, 32);
	// An address the source lists and one of its playlists names keeps that playlist.
	const parent = t.parent ?? targets.get(token)?.parent;
	targets.delete(token);
	targets.set(token, parent ? { ...t, parent } : t);
	if (targets.size > KEPT) targets.delete(targets.keys().next().value!);
	return token;
}

export const targetOf = (token: string) => targets.get(token) ?? null;

/**
 * The picture alone of a stream: tsundoku's own master (a video with
 * separate audio) names its video; anything else is itself. An episode's
 * picture takes a frame from it without fetching the audio.
 */
export function videoOnly(src: string): string {
	const token = tokenOf(src);
	const master = token ? targetOf(token)?.master : undefined;
	return master ? mediaRoute(master.video) : src;
}
export const mediaRoute = (token: string) => `/api/anime/media/${token}`;
export const subtitleRoute = (token: string) => `/api/anime/subtitle/${token}`;

export class StreamError extends Error {
	readonly status: number;
	/** Set when the stream's own host turned it away, and how (`hostFailure`). */
	readonly host: HostFailure | null;
	constructor(message: string, status: number, host: HostFailure | null = null) {
		super(message);
		this.status = status;
		this.host = host;
	}
}

// ---- why a stream's host turned it away ---------------------------------------------------------

/**
 * Each token's last answer from its host, while that answer is a failure. A
 * `<video>` and hls.js are told nothing but that it failed, and ffmpeg little
 * more, so the reason is kept here and asked for (`hostFailureOf`). Beside the
 * targets rather than in them: a fresh list registers the same address again,
 * and why it last failed still stands. [by] is the address that failed, which
 * for a playlist is one of its segments. [kind] is null for a failure that was
 * not the host's (a 5xx, a fetch that threw): it is recorded all the same, so
 * the newest failure under a playlist is what that playlist last failed with,
 * and an old refusal of one variant is not the reason a later stall on
 * another gets.
 */
type Failure = { kind: HostFailure | null; at: number; by: string };
const failures = new Map<string, Failure>();

/** A token, the playlist it was found in, and so on up. */
function upFrom(token: string): string[] {
	const up: string[] = [];
	for (let t: string | undefined = token; t && !up.includes(t); t = targets.get(t)?.parent)
		up.push(t);
	return up;
}

/**
 * [token] failed, its host turning it away as [kind] or (null) in some other
 * way: kept for it and for every playlist above it, since the player knows
 * only the address it opened. A failure that was not the host's, asked for at
 * [asked], leaves standing a host's failure newer than the asking: a `<video>`
 * asks for one address several times at once, and a late timeout must not
 * take back the refusal that ended it.
 */
function noteFailure(token: string, kind: HostFailure | null, asked = Date.now()): void {
	for (const t of upFrom(token)) {
		const f = failures.get(t);
		if (kind === null && f && f.kind !== null && f.at >= asked) continue;
		failures.delete(t);
		failures.set(t, { kind, at: Date.now(), by: token });
		if (failures.size > KEPT) failures.delete(failures.keys().next().value!);
	}
}

/**
 * [token], asked for at [asked], answered, so what it failed with before is
 * over, for the playlists above it too. What another address of theirs left
 * stays. So does a failure newer than the asking: a `<video>` asks for one
 * address several times at once, and an answer to an earlier request must not
 * take back the one that ended it.
 */
function forgetFailure(token: string, asked: number): void {
	for (const t of upFrom(token)) {
		const f = failures.get(t);
		if (f?.by === token && f.at < asked) failures.delete(t);
	}
}

const tokenOf = (src: string) => /\/api\/anime\/media\/([A-Za-z0-9_-]{32})$/.exec(src)?.[1];

/**
 * Why a stream's host last turned it away, or null: no failure, or one that
 * wasn't the host's. [since] leaves out what was there before a try, which may
 * have ended without any answer at all.
 * A video with separate audio (tsundoku's own master) is its video and its
 * audio, whichever failed last.
 */
export function hostFailureOf(token: string, since = 0): HostFailure | null {
	const m = targets.get(token)?.master;
	const last = [token, ...(m ? [m.video, ...m.audio.map((a) => a.token)] : [])]
		.map((t) => failures.get(t))
		.filter((f): f is Failure => !!f && f.at >= since)
		.sort((a, b) => b.at - a.at)[0];
	return last?.kind ?? null;
}

/** `hostFailureOf` by a stream's address, as a download holds it. */
export function hostFailureAt(src: string, since = 0): HostFailure | null {
	const token = tokenOf(src);
	return token ? hostFailureOf(token, since) : null;
}

/**
 * The bytes behind a token: the engine's /video/ proxy through ENGINE_URL,
 * anything else from the site with the source's headers, internet only,
 * every redirect too. Returns the response, the address its playlists resolve
 * against, and [landed], where it really ended: the engine's own address is
 * never a playlist's base, but a redirect behind it says what the host did.
 */
async function fetchTarget(
	t: Target,
	range: string | null
): Promise<{ res: Response; url: string; landed: string; redirected: boolean }> {
	const path = t.engine ? engineMediaPath(t.url) : null;
	if (path) {
		const res = await engineMedia(path, { range });
		return { res, url: t.url, landed: res.url || t.url, redirected: res.redirected };
	}
	const { res, url } = await publicFetchAt(t.url, {
		headers: {
			'user-agent': USER_AGENT,
			...t.headers,
			...(range ? { range } : {})
		},
		signal: AbortSignal.timeout(60_000)
	});
	return { res, url, landed: url, redirected: url !== t.url };
}

/**
 * The start of [res]'s body as text, and a response that still has all of it:
 * what was read is put back in front of the rest, and no more than the start
 * is ever held (an episode is hundreds of megabytes).
 */
async function peek(res: Response): Promise<{ head: string; res: Response }> {
	if (!res.body) return { head: '', res };
	const reader = res.body.getReader();
	const read: Uint8Array[] = [];
	let size = 0;
	let ended = false;
	while (size < PAGE_SNIFF) {
		const { done, value } = await reader.read();
		if (done) {
			ended = true;
			break;
		}
		read.push(value);
		size += value.byteLength;
	}
	const body = new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of read) c.enqueue(chunk);
			if (ended) c.close();
		},
		async pull(c) {
			const { done, value } = await reader.read();
			if (done) c.close();
			else c.enqueue(value);
		},
		cancel: (why) => reader.cancel(why)
	});
	return {
		head: Buffer.concat(read).subarray(0, PAGE_SNIFF).toString('utf8'),
		res: new Response(body, { status: res.status, headers: res.headers })
	};
}

/**
 * `fetchTarget`, with a host that turned it away told from one that answered:
 * that throws a StreamError carrying the kind, and is kept for whoever asks
 * why (`hostFailureOf`). The body is looked into only where it can decide: a
 * page where a video should be, or where a redirect ended.
 */
async function askHost(
	token: string,
	t: Target,
	range: string | null
): Promise<{ res: Response; url: string }> {
	const asked = Date.now();
	const got = await fetchTarget(t, range).catch((e: unknown) => {
		noteFailure(token, null, asked);
		throw e;
	});
	const { status } = got.res;
	const type = got.res.headers.get('content-type') ?? '';
	let { res } = got;
	let head = '';
	if ((res.ok && /html/i.test(type)) || (got.redirected && status >= 400 && status < 500))
		({ head, res } = await peek(res));
	const kind = hostFailure({ status, url: got.landed, redirected: got.redirected, type, head });
	if (kind) noteFailure(token, kind);
	else if (!res.ok) noteFailure(token, null, asked);
	else forgetFailure(token, asked);
	if (kind || !res.ok) {
		await res.body?.cancel().catch(() => {});
		throw new StreamError(
			res.ok ? 'the stream answered with a web page' : `the stream answered ${status}`,
			502,
			kind
		);
	}
	return { res, url: got.url };
}

const MAX_PLAYLIST = 5 * 1024 * 1024;

/**
 * GET /api/anime/media/<token>: a playlist rewritten into tokens, or a
 * segment (or a whole file) streamed through as it comes, Range and all.
 */
export async function serveMedia(token: string, range: string | null): Promise<Response> {
	const t = targetOf(token);
	if (!t) throw new StreamError('not found', 404);
	if (t.master) return serveMaster(t.master);
	let got: { res: Response; url: string };
	try {
		got = await askHost(token, t, range);
	} catch (e) {
		if (e instanceof StreamError) throw e;
		throw new StreamError((e as Error).message, e instanceof EngineError ? 503 : 502);
	}
	const { res, url } = got;
	const type = res.headers.get('content-type') ?? '';
	const length = Number(res.headers.get('content-length') ?? 0);
	const looksLikePlaylist =
		/mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(new URL(url).pathname + new URL(url).search);
	if (looksLikePlaylist && (!length || length <= MAX_PLAYLIST)) {
		// Counted, not trusted: a playlist sent in chunks has no length to check.
		let text: string;
		try {
			text = await readCappedText(res, MAX_PLAYLIST);
		} catch (e) {
			throw new StreamError(`the playlist could not be read (${(e as Error).message})`, 502);
		}
		if (isPlaylist(text))
			return new Response(
				rewritePlaylist(text, url, (abs) =>
					mediaRoute(
						register({
							url: abs,
							headers: t.headers,
							engine: t.engine && engineMediaPath(abs) !== null,
							parent: token
						})
					)
				),
				{
					headers: {
						'content-type': 'application/vnd.apple.mpegurl',
						'cache-control': 'private, no-store'
					}
				}
			);
		return new Response(text, { headers: { 'content-type': type || 'text/plain' } });
	}
	const headers: Record<string, string> = {
		'content-type': type || 'application/octet-stream',
		'cache-control': 'private, max-age=3600'
	};
	for (const h of ['content-length', 'content-range', 'accept-ranges'])
		if (res.headers.get(h)) headers[h] = res.headers.get(h)!;
	return new Response(res.body, { status: res.status, headers });
}

/**
 * The master playlist for a video with separate audio. A video that is a
 * master playlist already can't be nested in another: it's served as it is,
 * its own audio with it.
 */
async function serveMaster(m: NonNullable<Target['master']>): Promise<Response> {
	const video = targetOf(m.video);
	if (!video) throw new StreamError('not found', 404);
	let head = '';
	try {
		const { res } = await fetchTarget(video, null);
		head = res.ok ? await readCappedText(res, MAX_PLAYLIST) : '';
	} catch {
		// The video's own request says what's wrong, when the player makes it.
	}
	if (/#EXT-X-STREAM-INF/i.test(head)) return serveMedia(m.video, null);
	const quote = (s: string) => s.replace(/"/g, '');
	const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
	m.audio.forEach((a, i) =>
		lines.push(
			`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${quote(a.lang) || `AUDIO ${i + 1}`}",LANGUAGE="${quote(a.lang.toLowerCase())}",DEFAULT=${i === 0 ? 'YES' : 'NO'},AUTOSELECT=YES,URI="${mediaRoute(a.token)}"`
		)
	);
	lines.push('#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aud"', mediaRoute(m.video));
	return new Response(lines.join('\n'), {
		headers: {
			'content-type': 'application/vnd.apple.mpegurl',
			'cache-control': 'private, no-store'
		}
	});
}

/** GET /api/anime/subtitle/<token>: a subtitle track as WebVTT, whatever it was. */
export async function serveSubtitle(token: string): Promise<Response> {
	const t = targetOf(token);
	if (!t) throw new StreamError('not found', 404);
	let got: { res: Response; url: string };
	try {
		got = await fetchTarget(t, null);
	} catch (e) {
		throw new StreamError((e as Error).message, 502);
	}
	if (!got.res.ok) throw new StreamError(`the subtitles answered ${got.res.status}`, 502);
	const text = await got.res.text();
	return new Response(toVtt(text), {
		headers: { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'private, max-age=3600' }
	});
}

// ---- an episode -----------------------------------------------------------------------------

/**
 * A track: [lang] its code, which the sheet shows and a choice keeps
 * (langCode), and [name] the language in full, for the cell's title
 * and MORE's list. A downloaded file's tracks have codes alone. A stream's
 * audio [src] is its own playlist; a downloaded file's is what plays that
 * track (`fileTrack`).
 */
export type Track = { lang: string; name?: string; src: string };
export type StreamQuality = {
	label: string;
	height: number | null;
	/** HLS, or a file the browser plays itself (videoKind). */
	kind: 'hls' | 'file';
	src: string;
	audio: Track[];
	subtitles: Track[];
	/**
	 * Set only on a downloaded file whose audio tracks switch: the track the
	 * file plays by itself (its first, which a browser plays). That track's
	 * `src` is the file's own; every other track's is its copy's playlist
	 * (repack.ts), which hls.js plays. A file without it offers no choice of
	 * track; `holds` decides whether it plays as it is or from its copy with
	 * the sound converted.
	 */
	fileTrack?: number;
	/**
	 * What a downloaded file holds, where a workstation read it: what the
	 * player asks the device about before it picks the file as it is, a copy,
	 * or a copy with its sound encoded to AAC (`whatPlays`). Every track is
	 * here, the first and a lone one included, whatever `audio` lists: one
	 * track is no choice, but its sound may still need converting. Every
	 * address in it is the server's (`FileHolds`, in the player's module, which
	 * the browser reads it with).
	 */
	holds?: FileHolds;
	/**
	 * A downloaded file's seek preview, once the workstation has made it for
	 * the file there is now (sprites.ts). A stream has none: its
	 * preview is the player's hidden second picture.
	 */
	sprite?: Sprite | null;
	/**
	 * Set only on a downloaded file's lower quality: the height its picture
	 * is converted at (doc/ANIME.md, "Lower qualities"). It is the file's
	 * own quality with another picture, so it is `file` and carries the
	 * file's tracks, `holds` and subtitles; its `src` is its first track's
	 * converted copy, an address of its own, and [from] is the file's, which
	 * plays where the copy cannot (offline, or once a copy failed). Only a
	 * choice by hand attaches one: no automatic pick starts an encode.
	 */
	picture?: number;
	from?: string;
};
export type StreamServer = { n: number; name: string; qualities: StreamQuality[] };
export type EpisodeStreams = {
	entryId: number;
	servers: StreamServer[];
	intro: Range | null;
	ending: Range | null;
	resolvedAt: number;
};

type EpisodeRow = {
	id: number;
	source_url: string;
	label: string;
	title: string;
	origin_source: string;
	origin_key: string | null;
};

/** An anime episode the viewer may see: hidden means hidden, a 404 like any other. */
export function episodeRow(entryId: number, reveal: boolean): EpisodeRow | null {
	return (
		(getDb()
			.prepare(
				`SELECT e.id, e.source_url, e.label, e.title, e.origin_source,
					${entryOriginSql('e', 's')} AS origin_key FROM entries e
				JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
				WHERE e.id = ? AND ${videoKindsSql('s')} AND (? OR ${VISIBLE_SQL})`
			)
			.get(entryId, reveal ? 1 : 0) as EpisodeRow | undefined) ?? null
	);
}

/** The names in the folder of [path], or none. */
function namesBeside(path: string): string[] {
	try {
		return readdirSync(dirname(path));
	} catch {
		return [];
	}
}

/**
 * A downloaded episode's [n]th subtitle sidecar as WebVTT, where its file
 * keeps none inside (a tab): null when there is no such one.
 */
export function sidecarSubtitle(path: string, n: number): string | null {
	const t = sidecarsOf(path, namesBeside(path))[n];
	if (!t) return null;
	try {
		return readFileSync(join(dirname(path), t.name), 'utf8');
	} catch {
		return null;
	}
}

/** A downloaded episode's file, under the library folder, or null: a downloaded copy always wins. */
export function episodeFile(entryId: number): string | null {
	const r = getDb()
		.prepare(
			`SELECT s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
			WHERE e.id = ? AND e.available = 1 AND e.file != '' AND ${videoKindsSql('s')}`
		)
		.get(entryId) as { path: string; file: string } | undefined;
	if (!r || !r.path) return null;
	const p = join(r.path, r.file);
	try {
		return statSync(p).isFile() ? p : null;
	} catch {
		return null;
	}
}

/**
 * What `fileTracks` reads of a file's codecs, before the copies' addresses are
 * written; [drawn], its subtitle tracks that are pictures (`PICTURE_SUBTITLES`),
 * by their place among its subtitle streams.
 */
type FileCodecs = {
	type: string | null;
	video: string | null;
	audio: { codec: string | null; channels: number | null }[];
	drawn: number[];
};

/**
 * A file's audio and subtitle tracks, each by its place among its own kind's
 * streams, its picture's height, and its codecs: all from the one ffprobe an
 * open already ran, so a file played as it is costs nothing more. After its
 * own subtitle tracks, the reader's own subtitle files beside it, by name
 * (`readerSubtitles`; the subtitle route counts on into them). Without
 * ffprobe (a tab) the file plays with none of its tracks told but its
 * subtitles beside it, and its codecs as mediabunny reads them
 * (`media/holds.ts`, loaded only there), so the player can say what this
 * browser cannot play.
 */
async function fileTracks(path: string): Promise<{
	audio: string[];
	subtitles: string[];
	height: number | null;
	width: number | null;
	codecs: FileCodecs | null;
}> {
	// Kept with no ffmpeg (a tab): its subtitles are beside it, by name.
	if (!runsFfmpeg(edition())) {
		const { keptCodecs } = await import('../media/holds.ts');
		const kept = await keptCodecs(path);
		return {
			audio: [],
			subtitles: sidecarsOf(path, namesBeside(path)).map((t) => t.lang),
			height: null,
			width: null,
			codecs: kept ? { ...kept, drawn: [] } : null
		};
	}
	const out = await new Promise<string>((ok) => {
		const p = spawn(process.env.FFPROBE ?? 'ffprobe', [
			'-v',
			'error',
			'-show_entries',
			'stream=codec_type,codec_name,profile,level,pix_fmt,width,height,channels:stream_tags=language:format=format_name',
			'-of',
			'json',
			path
		]);
		let text = '';
		p.stdout.on('data', (b: Buffer) => (text += b.toString()));
		p.on('error', () => ok('{}'));
		p.on('close', () => ok(text || '{}'));
	});
	const j = JSON.parse(out) as {
		streams?: (ProbedStream & { codec_type: string; tags?: { language?: string } })[];
		format?: { format_name?: string };
	};
	const streams = j.streams ?? [];
	const video = streams.find((s) => s.codec_type === 'video');
	return {
		// A download tags each track with its three letters (iso3): two
		// Spanish are ES and ES-2, and an untagged one UND.
		audio: trackCodes(
			streams.filter((s) => s.codec_type === 'audio').map((s) => s.tags?.language ?? '')
		),
		// Matroska's three letters ("eng", "ger") are read as any source's
		// label is (langCode knows ISO 639-2), each its own code; then the
		// reader's own files beside it (`readerSubtitles`), by the language
		// their names give, coded with them so no two share a code.
		subtitles: trackCodes([
			...streams.filter((s) => s.codec_type === 'subtitle').map((s) => s.tags?.language ?? ''),
			...readerSubtitles(path, namesBeside(path)).map((t) => t.lang)
		]),
		height: video?.height ?? null,
		width: video?.width ?? null,
		// No picture read, nothing to decide on: the file plays as it is.
		codecs: video
			? {
					type: containerType(j.format?.format_name),
					video: codecString(video),
					audio: streams
						.filter((s) => s.codec_type === 'audio')
						.map((s) => ({
							codec: codecString(s),
							channels: Number.isInteger(s.channels) ? s.channels! : null
						})),
					drawn: streams
						.filter((s) => s.codec_type === 'subtitle')
						.flatMap((s, i) => (PICTURE_SUBTITLES.has(s.codec_name ?? '') ? [i] : []))
				}
			: null
	};
}

/**
 * What the file holds, with each track's copies written by the server; and
 * the heights its picture can be converted at, each with its tracks' copies
 * at that height and the codec the device is asked about (doc/ANIME.md, "A
 * picture the device cannot take"); and the subtitle tracks that are
 * pictures, which only a converted picture can draw (doc/ANIME.md, "A
 * subtitle track drawn as pictures"). Named without asking whether this ffmpeg
 * has an H.264 encoder: the answer starts nothing, and the playlist's ask
 * finds out (a 502 where it has none, which the player takes as a copy that
 * failed). Where nothing makes a copy ([copies] false: a tab, with no ffmpeg)
 * no address is written, no lower picture is offered and no track is drawn.
 */
export function holdsOf(
	entryId: number,
	codecs: FileCodecs,
	width: number | null,
	height: number | null,
	copies: boolean
): FileHolds {
	const copyOf = (channels: number | null, i: number, picture: number | null) =>
		!copies || (channels !== null && channels > MOST_CHANNELS)
			? null
			: copyRoute(entryId, i, 'copy', picture);
	const pictures = (copies ? pictureHeights(width, height) : []).map((h) => ({
		height: h,
		codec: HIGH_42,
		audio: codecs.audio.map((a, i) => ({
			copy: copyOf(a.channels, i, h),
			aac: copyRoute(entryId, i, 'aac', h)
		}))
	}));
	return {
		type: codecs.type,
		video: codecs.video,
		audio: codecs.audio.map((a, i) => ({
			...a,
			copy: copyOf(a.channels, i, null),
			aac: copies ? copyRoute(entryId, i, 'aac') : null
		})),
		...(pictures.length ? { pictures } : {}),
		// Drawn only into a converted picture: none where none can be made.
		...(pictures.length && codecs.drawn.length ? { burns: codecs.drawn } : {})
	};
}

/** The downloaded episode as a server of its own, first: DOWNLOADED, played from the file. */
async function localServer(entryId: number): Promise<StreamServer | null> {
	const path = episodeFile(entryId);
	if (!path) return null;
	const t = await fileTracks(path);
	const sprite = await currentSprite(entryId).catch(() => null);
	const src = `/api/anime/file/${entryId}`;
	// Two tracks or more switch: the first plays from the file as it is (a
	// browser plays a file's first), every other from its copy. One track is
	// no choice, and the answer stays as it was: no AUDIO row, no code in the
	// bar's label. Only a workstation lists them: fileTracks reads none
	// elsewhere, where nothing could make a copy.
	const switches = t.audio.length >= 2;
	const holds = t.codecs
		? holdsOf(entryId, t.codecs, t.width, t.height, runsFfmpeg(edition()))
		: undefined;
	const subtitles = t.subtitles.map((lang, i) => ({
		lang,
		src: `/api/anime/file/${entryId}/subtitle/${i}`
	}));
	const file: StreamQuality = {
		label: t.height ? `${t.height}p` : 'Downloaded',
		height: t.height,
		kind: 'file',
		src,
		audio: switches
			? t.audio.map((lang, i) => ({ lang, src: i === 0 ? src : copyRoute(entryId, i) }))
			: [],
		...(switches ? { fileTrack: 0 } : {}),
		...(holds ? { holds } : {}),
		subtitles,
		sprite
	};
	// Below the file, each height it can be converted at: its own first
	// (`qualities[0]`, which a device keeps and the service worker answers),
	// then each lower one, each a converted copy with an address of its own.
	// None for a file at the bottom of the ladder, or whose picture was not read.
	const lower = (holds?.pictures ?? [])
		.filter((p) => t.height !== null && p.height < t.height)
		.map((p): StreamQuality => ({
			...file,
			label: `${p.height}p`,
			height: p.height,
			src: copyRoute(entryId, 0, 'copy', p.height),
			audio: switches
				? t.audio.map((lang, i) => ({ lang, src: copyRoute(entryId, i, 'copy', p.height) }))
				: [],
			picture: p.height,
			from: src
		}));
	return { n: 0, name: 'DOWNLOADED', qualities: [file, ...lower] };
}

// Resolving takes seconds (minutes through a challenge), and a player asks
// again on every reload: an answer is kept briefly, and TRY AGAIN asks fresh.
const KEEP_MS = 10 * 60 * 1000;
/**
 * Each entry's kept answer, beside the address it was asked at (the source and
 * the episode's `source_url`). An entry id is not the episode: SQLite gives a
 * deleted row's id to the next one written, and a series moved to another
 * source keeps its ids, so a kept answer for another address is not used.
 * Beside the answer rather than in it, since the player reads the answer.
 */
const resolved = new Map<number, { streams: EpisodeStreams; address: string }>();

/** A first call through a site's browser check took 42 s in the spike; hosters have 30 s each. */
const RESOLVE_MS = 120_000;

/**
 * AniSkip fills an episode's opening and ending when the source gave none (or
 * only one). It needs the episode's length; one it hasn't learnt yet is taken
 * from the stream's own playlist, as probe reads it for ALL's ABOUT sizes.
 * Only a player's resolve asks (lookup); a picture's or a fingerprint's does
 * not, and neither does incognito.
 */
async function fillAniSkip(entryId: number, servers: StreamServer[], now: number): Promise<void> {
	const db = getDb();
	// Both already found, by the source or by an earlier AniSkip: nothing to fill.
	const chosen = chosenMarks(entryId, db);
	if (chosen.intro && chosen.ending) return;
	const row = db.prepare(`SELECT duration_s FROM entries WHERE id = ?`).get(entryId) as
		{ duration_s: number | null } | undefined;
	let duration = row?.duration_s ?? null;
	if (duration === null) {
		const quality = servers[0]?.qualities[0];
		if (quality?.kind === 'hls') {
			const measured = await Promise.race([
				probe(quality.src).catch(() => null),
				new Promise<null>((ok) => setTimeout(() => ok(null), 4000))
			]);
			if (measured?.seconds) {
				duration = measured.seconds;
				db.prepare(`UPDATE entries SET duration_s = COALESCE(duration_s, ?) WHERE id = ?`).run(
					Math.round(duration),
					entryId
				);
			}
		}
	}
	if (duration) await lookupAniSkip(entryId, { durationS: duration, now, db });
}

/**
 * The episode's servers and their qualities, every address a token.
 * [fresh] asks the source again: after a failure,
 * since a stream that stopped may simply have gone stale. [lookup] lets the
 * player's resolve ask AniSkip for marks the source didn't give.
 */
export async function episodeStreams(
	entryId: number,
	reveal: boolean,
	fresh = false,
	now = Date.now(),
	lookup = false
): Promise<EpisodeStreams | null> {
	const e = episodeRow(entryId, reveal);
	const key = parseAnimeKey(e?.origin_key ?? null);
	if (!e || !key || !e.source_url) return null;
	// A downloaded copy always wins (Anime Calls 01, default 1): the file plays, and the
	// source isn't asked at all. TRY AGAIN after the file failed (fresh) streams instead.
	if (!fresh) {
		const local = await localServer(entryId);
		if (local) {
			// The file plays without the source, but its marks are still the
			// episode's: the source's own, AniSkip's, or a fingerprint's.
			if (lookup) await fillAniSkip(entryId, [local], now);
			const marks = chosenMarks(entryId);
			return {
				entryId,
				servers: [local],
				intro: marks.intro,
				ending: marks.ending,
				resolvedAt: now
			};
		}
	}
	// An episode kept from the source the series left plays from there (doc/MOVE.md).
	const source = e.origin_source || key.sourceId;
	const address = `${source}\n${e.source_url}`;
	const held = resolved.get(entryId);
	const kept = held?.address === address ? held.streams : undefined;
	if (!fresh && kept && now - kept.resolvedAt < KEEP_MS) {
		if (lookup && (!kept.intro || !kept.ending)) {
			await fillAniSkip(entryId, kept.servers, now);
			const marks = chosenMarks(entryId);
			kept.intro = marks.intro;
			kept.ending = marks.ending;
		}
		return kept;
	}
	const videos = await callSource<EngineVideo[]>(
		source,
		'getVideoList',
		{ episodeData: { url: e.source_url, name: e.title || e.label } },
		RESOLVE_MS
	);
	const list = Array.isArray(videos) ? videos : [];
	const tracks = (
		ts: { url: string; lang: string }[] | null | undefined,
		h: Record<string, string>,
		sub: boolean
	) => {
		const kept = (ts ?? []).filter((t) => t?.url);
		const codes = trackCodes(kept.map((t) => t.lang || ''));
		return kept.map((t, i) => {
			const token = register({ url: t.url, headers: h, engine: engineMediaPath(t.url) !== null });
			return {
				lang: codes[i],
				name: langName(t.lang || ''),
				src: sub ? subtitleRoute(token) : mediaRoute(token)
			};
		});
	};
	const servers = serversOf(list).map((s) => ({
		n: s.n,
		name: s.name,
		qualities: s.qualities.map((q) => {
			const headers = headersOf(q.video.headers);
			const address = (q.video.videoUrl || q.video.url)!;
			const video = register({
				url: address,
				headers,
				engine: engineMediaPath(address) !== null
			});
			const sources = onePerLanguage((q.video.audioTracks ?? []).filter((t) => t?.url));
			const codes = trackCodes(sources.map((t) => t.lang || ''));
			const audio = sources.map((t, i) => ({
				lang: codes[i],
				name: langName(t.lang || ''),
				token: register({ url: t.url, headers, engine: engineMediaPath(t.url) !== null })
			}));
			// Separate audio: a master playlist of tsundoku's own names it.
			const src = audio.length
				? mediaRoute(
						register({
							url: `master:${video}`,
							headers: {},
							engine: false,
							master: { video, audio }
						})
					)
				: mediaRoute(video);
			return {
				label: q.label,
				height: q.height,
				kind: audio.length ? ('hls' as const) : videoKind(address),
				src,
				audio: audio.map((a) => ({ lang: a.lang, name: a.name, src: mediaRoute(a.token) })),
				subtitles: tracks(q.video.subtitleTracks, headers, true)
			};
		})
	}));
	const found = list.map(chaptersOf).find((c) => c.intro || c.ending) ?? {
		intro: null,
		ending: null
	};
	// The source's own timestamps are the first finder: kept as its answer, so
	// AniSkip and fingerprints can fill only what it left empty.
	saveSourceMarks(entryId, found, getDb(), now);
	// A source asked again too soon answers with fewer videos or none (AnimePahe,
	// measured: 6, then 2, then 0, then 6 after 20 s), which isn't the
	// episode losing its videos: a recent full answer stays the one kept.
	if (!servers.length && kept?.servers.length && now - kept.resolvedAt < KEEP_MS) {
		if (lookup && (!kept.intro || !kept.ending)) {
			await fillAniSkip(entryId, kept.servers, now);
			const marks = chosenMarks(entryId);
			kept.intro = marks.intro;
			kept.ending = marks.ending;
		}
		return kept;
	}
	if (lookup) await fillAniSkip(entryId, servers, now);
	const marks = chosenMarks(entryId);
	const out: EpisodeStreams = {
		entryId,
		servers,
		intro: marks.intro,
		ending: marks.ending,
		resolvedAt: now
	};
	if (servers.length) resolved.set(entryId, { streams: out, address });
	if (resolved.size > 500) resolved.delete(resolved.keys().next().value!);
	return out;
}

/**
 * What a stream is: its length and bits a second, from its playlists (a
 * master's best variant's BANDWIDTH; a media playlist's segments). For
 * ALL N's ABOUT sizes; getVideoList gives no bitrate.
 */
export async function probe(
	src: string
): Promise<{ seconds: number | null; bandwidth: number | null }> {
	const token = tokenOf(src);
	const t = token ? targetOf(token) : null;
	if (!token || !t) return { seconds: null, bandwidth: null };
	// tsundoku's own master (separate audio) is as long as the video it names.
	if (t.master) return probe(mediaRoute(t.master.video));
	const text = async (token: string, target: Target) => {
		try {
			const { res, url } = await askHost(token, target, null);
			// A file that is not a playlist (an MP4) is not read to its end to find that out.
			return { text: await readCappedText(res, MAX_PLAYLIST).catch(() => ''), url };
		} catch (e) {
			// An answer that wasn't the stream says nothing about its length.
			if (e instanceof StreamError) return { text: '', url: target.url };
			throw e;
		}
	};
	const top = await text(token, t);
	if (!isPlaylist(top.text)) return { seconds: null, bandwidth: null };
	const variants = variantsOf(top.text);
	if (variants.length === 0) return { seconds: playlistSeconds(top.text), bandwidth: null };
	// The best variant's own playlist says how long the episode is.
	let first: string | null = null;
	rewritePlaylist(top.text, top.url, (abs, hint) => {
		if (hint === 'playlist' && !first) first = abs;
		return abs;
	});
	let media: { text: string } | null = null;
	if (first) {
		const at = register({
			url: first,
			headers: t.headers,
			engine: t.engine && engineMediaPath(first) !== null,
			parent: token
		});
		media = await text(at, targetOf(at)!);
	}
	return { seconds: media ? playlistSeconds(media.text) : null, bandwidth: variants[0].bandwidth };
}

/** For tests: forget what's kept. */
export function forgetStreams(): void {
	targets.clear();
	failures.clear();
	resolved.clear();
}
