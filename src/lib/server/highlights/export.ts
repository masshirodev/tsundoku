import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
	copyFileSync,
	createReadStream,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
	type ReadStream
} from 'node:fs';
import { dirname, isAbsolute, join } from '../fspath.ts';
import { highlightsArea } from '../data-dirs.ts';
import { clipSubtitles, copyFile, sidecarFiles } from '../highlights.ts';
import { edition, runsFfmpeg } from '../edition.ts';
import { foundNoRoom, roomFor } from '../engine/lane.ts';
import { inTurn } from '../media/turn.ts';
import { langCode } from '../../library/streams.ts';
import { iso3, progressSeconds } from '../../library/anime-files.ts';
import { toVtt } from '../../library/highlights.ts';
import { fits } from '../../web/room.ts';
import { h264Args, holdPart } from './clips.ts';
import { look as libraryLook } from '../anime/choices.ts';
import {
	LINE_SHARE,
	LOOK_OUTLINE_SHARE,
	SUB_COLORS,
	lookSummary,
	parseVtt,
	subtitlePx,
	type SubLook
} from '../../library/player.ts';

/**
 * SAVE CLIP's MP4 (doc/HIGHLIGHTS.md, "The MP4"; Out.dc.html X2): the kept MKV
 * encoded when asked, with one subtitle track burned into the picture, one
 * audio track, and nothing kept. The file is a `.part` in the highlights area's
 * `clips/`, so `sweepClips` removes one a crash left (it names no row, and the
 * backup mirror goes by the rows), served only once ffmpeg exited 0 and ffprobe
 * read it, and removed when it has been sent, when it failed, and when the asker
 * went away (the request's abort kills ffmpeg).
 *
 * One at a time, in a slot of its own beside the clip lane: a cut is never held
 * behind an export, and a second export while one runs is answered BUSY at once.
 */

const FFMPEG = () => process.env.FFMPEG ?? 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE ?? 'ffprobe';

/**
 * How long one export may take before it is stopped. Measured on
 * n8.1.3-25, the earlier pin, with libopenh264: a 3:00 clip at 1080p with a track burned in took
 * 110 s and 114 s at a load average of 40 on a 12-thread Ryzen 5 5600X; ten
 * minutes is five times that, for a slower workstation.
 */
export const EXPORT_LIMIT_MS = 10 * 60_000;

/** Text tracks libass draws: what ffmpeg decodes as text. Anything else is pictures. */
const TEXT = new Set([
	'subrip',
	'srt',
	'ass',
	'ssa',
	'webvtt',
	'mov_text',
	'text',
	'microdvd',
	'subviewer',
	'subviewer1',
	'jacosub',
	'realtext',
	'sami',
	'stl',
	'pjs',
	'mpl2',
	'vplayer'
]);

export type ExportTrack = {
	/**
	 * Its place among the file's subtitle tracks, the `si` the filter takes;
	 * past them, a sidecar's, in the order kept (`sidecarTracks`).
	 */
	index: number;
	/** As the player names it: EN, PT-BR; UND with no language tag. */
	lang: string;
	title: string;
	/** A picture track (PGS, DVD): listed, never burned. */
	picture: boolean;
};

export type ExportFacts = {
	tracks: ExportTrack[];
	/** The clip's default subtitle track, when it has one it can burn. */
	defaultTrack: number | null;
	/** Whether this ffmpeg has an H.264 encoder: without one there is no MP4. */
	h264: boolean;
	mkvBytes: number;
	/** The export running now, of this clip: its percent. */
	making: number | null;
	/** The look a track is burned in, as the player names it: "100% · WHITE · BOX 60%". */
	look: string;
};

export type ExportFailure =
	| 'busy'
	| 'font'
	| 'encoder'
	| 'track'
	| 'file'
	| 'disk'
	| 'slow'
	/** The asker went away. */
	| 'gone';

export class ExportError extends Error {
	constructor(readonly why: ExportFailure) {
		super(why);
	}
}

/**
 * The burned-in line's 100% as a share of the clip's own frame height: a
 * picture on its own, seen as our picture-in-picture window and a tablet
 * are (4.2%, the handoff's 05). Never under 12px, as everywhere.
 */
export const BURN_SHARE = 0.042;

/** An ASS colour, `&HAABBGGRR`, from `#RRGGBB`: alpha 00 is opaque. */
export function assColour(hex: string, opacity = 1): string {
	const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2).toUpperCase());
	const a = Math.round(255 * (1 - opacity))
		.toString(16)
		.toUpperCase()
		.padStart(2, '0');
	return `&H${a}${b}${g}${r}`;
}

/**
 * The look as libass's `force_style` for a clip of [frame] (doc/HIGHLIGHTS.md,
 * "The MP4"). The play resolution is the frame, so every size is its pixels:
 * the size a share of its height; the colour; a box as `BorderStyle=3` in
 * black at the box's opacity, padded 4px; with no box the outline's width
 * round the letters (THIN 5%, THICK 9% of the size) or a soft shadow beneath;
 * BOTTOM and RAISED along the bottom (`Alignment=2`), TOP along the top,
 * 7% or 18% of the frame from that edge, with no controls to clear. TOP is
 * `Alignment=6`: ffmpeg hands `force_style`'s alignment to libass in the old
 * SSA numbering, for a converted SRT and a v4.00+ ASS track alike (measured
 * on n9.0.1: 8, the numpad's top centre, drew the line mid-frame). libass
 * draws a box or an outline, not both, so a boxed line has no outline. The
 * face is asked for by name, and the release ships it beside its ffmpeg
 * (`bundleFonts`); another ffmpeg on a machine without Plex draws its own sans.
 */
export function forceStyle(look: SubLook, frame: { width: number; height: number }): string {
	const px = subtitlePx(look.size, Math.round(frame.height * BURN_SHARE));
	const boxed = look.bg !== 'none';
	const ring = look.outline === 'thin' || look.outline === 'thick';
	const fields: [string, string | number][] = [
		['PlayResX', frame.width],
		['PlayResY', frame.height],
		['FontName', 'IBM Plex Sans'],
		['Fontsize', px],
		['PrimaryColour', assColour(SUB_COLORS[look.color])],
		['BorderStyle', boxed ? 3 : 1],
		['OutlineColour', assColour('#000000', boxed ? Number(look.bg) / 100 : 1)],
		['BackColour', assColour('#000000', 0.9)],
		[
			'Outline',
			boxed ? 4 : ring ? Math.max(1, Math.round(px * LOOK_OUTLINE_SHARE[look.outline])) : 0
		],
		['Shadow', !boxed && look.outline === 'shadow' ? Math.max(1, Math.round(px * 0.06)) : 0],
		['Alignment', look.pos === 'top' ? 6 : 2],
		['MarginV', Math.round(LINE_SHARE[look.pos] * frame.height)]
	];
	return fields.map(([k, v]) => `${k}=${v}`).join(',');
}

/**
 * The fonts the release puts beside its ffmpeg (`ffmpeg/fonts/`, from
 * ops/release/fonts.ts): IBM Plex Sans as TTF, which fontconfig reads and the
 * app's WOFF2 is not. Null for an ffmpeg that isn't the bundle's (a PATH name,
 * the system's), which finds the machine's fonts as it always did.
 */
export function bundleFonts(ffmpeg = FFMPEG()): string | null {
	if (!isAbsolute(ffmpeg)) return null;
	const dir = join(dirname(dirname(ffmpeg)), 'fonts');
	try {
		return readdirSync(dir).some((f) => /\.(ttf|otf)$/i.test(f)) ? dir : null;
	} catch {
		return null;
	}
}

const xml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A fontconfig file that reads [fonts] first, then whatever this machine's
 * ffmpeg read before: the file `FONTCONFIG_FILE` named, else the system's own
 * (`/etc/fonts/fonts.conf`; Windows' font folder, which fontconfig calls
 * `WINDOWSFONTDIR`). So the look's `FontName=IBM Plex Sans` finds Plex on a
 * machine without it, and a line Plex has no glyphs for (Japanese) still falls
 * back to the machine's fonts. Its cache is kept beside it.
 */
export function fontConfig(
	fonts: string,
	dir: string,
	before = process.env.FONTCONFIG_FILE,
	platform: NodeJS.Platform = process.platform
): string {
	mkdirSync(dir, { recursive: true });
	const after = before
		? `<include ignore_missing="yes">${xml(before)}</include>`
		: platform === 'win32'
			? '<dir>WINDOWSFONTDIR</dir>'
			: '<include ignore_missing="yes">/etc/fonts/fonts.conf</include>';
	const file = join(dir, 'fonts.conf');
	writeFileSync(
		file,
		`<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">\n<fontconfig>\n` +
			`\t<dir>${xml(fonts)}</dir>\n\t<cachedir>${xml(join(dir, 'cache'))}</cachedir>\n\t${after}\n</fontconfig>\n`
	);
	return file;
}

/**
 * The `-vf` that burns track [si] of [name] in [look], or [name]'s one track
 * with [si] null (a sidecar's copy). `force_style`'s value holds `,` and `=`,
 * so it is quoted; [name] is a bare hex name in its own folder (the cwd),
 * never a path.
 */
export const burnFilter = (
	name: string,
	si: number | null,
	look: SubLook,
	frame: { width: number; height: number }
) => `subtitles=${name}${si === null ? '' : `:si=${si}`}:force_style='${forceStyle(look, frame)}'`;

/** A clip as SAVE CLIP reads it: its copy, and the language shown at KEEP (`track`). */
type SavedOf = { id: number; copyPath: string | null; track?: string | null };

/**
 * A clip's subtitle sidecars as SAVE CLIP carries them and the export offers
 * them: in the order kept, labelled as /highlights labels them (EN, EN-2),
 * tagged in ISO 639-2 (`und` for a language the source didn't name), and the
 * default the one `clipSubtitles` marks (the first of the language shown at
 * KEEP), so the `<track>`s, the saved MKV and the sheet agree. A tab's clip
 * has them, and one a library file brought in; a computer's clip has none.
 */
function sidecarTracks(
	h: SavedOf
): { path: string; label: string; language: string; default: boolean }[] {
	const copyPath = h.copyPath ?? '';
	const files = sidecarFiles(copyFile(copyPath));
	return clipSubtitles({ kind: 'clip', copyPath, track: h.track ?? null }).flatMap((s) => {
		const file = files[s.n];
		return file
			? [{ path: file.path, label: s.label, language: iso3(file.lang), default: s.default }]
			: [];
	});
}

type Probe = {
	format?: { duration?: string };
	streams?: {
		index: number;
		codec_type: string;
		codec_name?: string;
		width?: number;
		height?: number;
		disposition?: { default?: number };
		tags?: { language?: string; title?: string };
	}[];
};

function probe(path: string, cwd?: string): Promise<Probe> {
	return new Promise((ok, no) => {
		const p = spawn(
			FFPROBE(),
			[
				'-v',
				'error',
				'-show_entries',
				'format=duration:stream=index,codec_type,codec_name,width,height:stream_disposition=default:stream_tags=language,title',
				'-of',
				'json',
				path
			],
			{ cwd, stdio: ['ignore', 'pipe', 'ignore'] }
		);
		let out = '';
		p.stdout.on('data', (d) => (out += String(d)));
		p.on('error', no);
		p.on('close', () => {
			try {
				ok(JSON.parse(out) as Probe);
			} catch (e) {
				no(e as Error);
			}
		});
	});
}

/** A stored clip's bare name, `<id>.mkv`, as the lane writes it: safe inside a filter string. */
function bareName(copyPath: string): string | null {
	const m = /^clips\/([0-9a-f]+\.mkv)$/.exec(copyPath);
	return m ? m[1] : null;
}

let running: {
	highlightId: number;
	child: ChildProcess | null;
	percent: number;
	part: string;
} | null = null;

/**
 * What SAVE CLIP's sheet offers for a kept clip: the file's own subtitle
 * tracks in its order, then its sidecars (`sidecarTracks`). The default is
 * the file's, else the sidecar `clipSubtitles` marks.
 */
export async function exportFacts(h: SavedOf): Promise<ExportFacts> {
	const area = highlightsArea();
	const name = h.copyPath ? bareName(h.copyPath) : null;
	if (!name) throw new ExportError('file');
	let j: Probe;
	let bytes: number;
	try {
		bytes = statSync(join(area.clips, name)).size;
		j = await probe(name, area.clips);
	} catch {
		throw new ExportError('file');
	}
	const subs = (j.streams ?? []).filter((s) => s.codec_type === 'subtitle');
	const tracks = subs.map((s, i) => ({
		index: i,
		lang: s.tags?.language ? langCode(s.tags.language) : 'UND',
		title: s.tags?.title ?? '',
		picture: !TEXT.has(s.codec_name ?? '')
	}));
	const own = subs.findIndex((s, i) => s.disposition?.default === 1 && !tracks[i].picture);
	const sidecars = sidecarTracks(h);
	const marked = sidecars.findIndex((t) => t.default);
	for (const [k, t] of sidecars.entries())
		tracks.push({ index: subs.length + k, lang: t.label, title: '', picture: false });
	const def = own >= 0 ? own : marked >= 0 ? subs.length + marked : -1;
	return {
		tracks,
		defaultTrack: def >= 0 ? def : null,
		h264: (await h264Args()) !== null,
		mkvBytes: bytes,
		making: running?.highlightId === h.id ? running.percent : null,
		look: lookSummary(libraryLook())
	};
}

/**
 * libass logs this and carries on when no font can draw the words, and ffmpeg
 * exits 0 with an MP4 that has no text in it: measured on the pinned build with
 * a fontconfig that finds no font. A made file with no subtitles in it is the
 * worse outcome, so it is a failure.
 */
const NO_FONT = /Failed to load fontconfig fonts|fontselect: failed to find any fallback/;

export type MadeMp4 = {
	/** The bytes, which remove the file once read to the end, cut short or failed. */
	stream: ReadStream;
	bytes: number;
};

/**
 * Makes the MP4 of a kept clip with track `burn` (null: none) in the picture.
 * `signal` is the asker's: when it aborts, ffmpeg is killed and the part goes.
 */
export async function makeMp4(
	h: SavedOf,
	burn: number | null,
	signal: AbortSignal,
	limitMs = EXPORT_LIMIT_MS
): Promise<MadeMp4> {
	if (running) throw new ExportError('busy');
	const area = highlightsArea();
	const facts = await exportFacts(h);
	if (!facts.h264) throw new ExportError('encoder');
	if (burn !== null && !facts.tracks.some((t) => t.index === burn && !t.picture))
		throw new ExportError('track');
	const name = bareName(h.copyPath ?? '')!;
	const video = (await h264Args())!;
	// Asked again after the awaits, with none after it before the slot is taken:
	// two asks in the same moment are one export and one BUSY.
	if (running) throw new ExportError('busy');
	const tag = randomBytes(6).toString('hex');
	const part = `${tag}.mp4.part`;
	const slot = { highlightId: h.id, child: null as ChildProcess | null, percent: 0, part };
	running = slot;
	// A sidecar is burned from a copy with a bare name: its own holds the language
	// as the source gave it, whose `,` or `'` would break the filter string.
	const sidecars = sidecarTracks(h);
	const ownSubs = facts.tracks.length - sidecars.length;
	const sidecar = burn !== null && burn >= ownSubs ? (sidecars[burn - ownSubs] ?? null) : null;
	const text = sidecar ? `${tag}.vtt.part` : null;
	// The lane's first sweep must not take a part being written.
	const released = [part, ...(text ? [text] : [])].map(holdPart);
	const release = () => released.forEach((r) => r());
	const full = join(area.clips, part);
	let handed = false;
	try {
		mkdirSync(area.clips, { recursive: true });
		if (sidecar && text) copyFileSync(sidecar.path, join(area.clips, text));
		const source = await probe(name, area.clips);
		const length = Number(source.format?.duration) || 0;
		// The line is sized and placed in the frame's own pixels.
		const picture = (source.streams ?? []).find((s) => s.codec_type === 'video');
		const frame = { width: picture?.width || 1280, height: picture?.height || 720 };
		// One audio track: the clip's default, which the lane set to the one heard at KEEP.
		const audio = (source.streams ?? []).filter((s) => s.codec_type === 'audio');
		const heard = Math.max(
			0,
			audio.findIndex((s) => s.disposition?.default === 1)
		);
		// Plex for the burn, where the bundle has it beside its ffmpeg.
		const fonts = burn !== null ? bundleFonts() : null;
		const env = fonts
			? {
					...process.env,
					FONTCONFIG_FILE: fontConfig(fonts, join(area.root, '.fontconfig'))
				}
			: undefined;
		const stderr = await run(
			[
				'-nostdin',
				'-nostats',
				'-y',
				'-loglevel',
				'info',
				'-progress',
				'pipe:1',
				'-i',
				name,
				'-map',
				'0:v:0',
				'-map',
				`0:a:${heard}?`,
				// The cwd is the clip's folder and the name its bare hex: a path with
				// `:`, `\`, `'` or `,` (every Windows path) would break the filter string.
				// The line is cut in the library's look of the day.
				...(burn !== null
					? ['-vf', burnFilter(text ?? name, text ? null : burn, libraryLook(), frame)]
					: []),
				...video,
				'-c:a',
				'aac',
				'-b:a',
				'192k',
				'-sn',
				'-dn',
				'-map_metadata',
				'-1',
				'-movflags',
				'+faststart',
				'-f',
				'mp4',
				part
			],
			area.clips,
			env,
			slot,
			signal,
			limitMs,
			(s) => (slot.percent = Math.min(99, Math.round((s / Math.max(0.1, length)) * 100)))
		);
		if (burn !== null && NO_FONT.test(stderr)) throw new ExportError('font');
		const made = await probe(part, area.clips).catch(() => null);
		const types = (made?.streams ?? []).map((s) => `${s.codec_type}:${s.codec_name}`);
		if (!made || !types.includes('video:h264') || types.some((t) => t.startsWith('subtitle')))
			throw new ExportError('file');
		const bytes = statSync(full).size;
		// Opened now, so a stream cut short before it read anything still has its file.
		const stream = createReadStream(full, { fd: openSync(full, 'r') });
		stream.on('close', () => {
			rmSync(full, { force: true });
			release();
		});
		handed = true;
		return { stream, bytes };
	} finally {
		// The burned copy is done with once ffmpeg has exited, sent or not.
		if (text) rmSync(join(area.clips, text), { force: true });
		if (!handed) {
			rmSync(full, { force: true });
			release();
		}
		running = null;
	}
}

/**
 * SAVE CLIP's MKV of a clip whose subtitles are kept beside it (a tab's, or
 * one a library file brought in): the kept file's packets copied, never
 * encoded, with each sidecar inside as a SubRip track, as the lane writes
 * subtitles and every player reads them (`sidecarTracks`: its order, its ISO
 * 639-2 language, its label as the track's name, and the one default
 * `clipSubtitles` marks, every other said not to be). A sidecar with no cue
 * is left out. The sidecars stay where they are, the kept form. Null for a
 * clip with none: its kept file is what SAVE CLIP hands over, byte for byte.
 *
 * Made whole before a byte is sent, into a `.part` in `clips/` held from the
 * sweep, and removed once sent, cut short or failed, as the MP4 is: a
 * download needs no range, and a range of this file is not one of the kept
 * file. In a tab mediabunny copies it in the media jobs' turn (`inTurn`,
 * `withSubtitles`), asking the room first; on a computer ffmpeg does, the
 * file's own tracks as they are and its own default subtitle, if it has one,
 * still the default. [signal] is the asker's: on a computer, ffmpeg is
 * killed when it aborts.
 */
/** SAVE CLIP's MKV made: its bytes, which remove the file once read to the end, cancelled or failed. */
export type SavedMkv = { body: ReadableStream<Uint8Array>; bytes: number };

/**
 * [body], calling [done] once: when it has been read to the end, when its
 * reader cancels it (the asker gone), or when it fails. A web stream on both
 * doors: in a tab `createReadStream` already makes one (web/fs.js), with no
 * Node stream's `close` to hear.
 */
function removedOnceRead(
	body: ReadableStream<Uint8Array>,
	done: () => void
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let over = false;
	const end = () => {
		if (over) return;
		over = true;
		done();
	};
	return new ReadableStream<Uint8Array>({
		async pull(c) {
			try {
				const next = await reader.read();
				if (next.done) {
					c.close();
					end();
				} else c.enqueue(next.value);
			} catch (e) {
				end();
				c.error(e);
			}
		},
		async cancel(why) {
			await reader.cancel(why).catch(() => {});
			end();
		}
	});
}

export async function savedClip(h: SavedOf, signal: AbortSignal): Promise<SavedMkv | null> {
	// A sidecar with no cue inside the clip has nothing to show: it is left out on both doors.
	const tracks = sidecarTracks(h).flatMap((t) => {
		const cues = parseVtt(readFileSync(t.path, 'utf8'));
		return cues.length ? [{ ...t, cues }] : [];
	});
	if (!tracks.length) return null;
	const area = highlightsArea();
	const name = h.copyPath ? bareName(h.copyPath) : null;
	if (!name) throw new ExportError('file');
	const tag = randomBytes(6).toString('hex');
	const part = `${tag}.mkv.part`;
	// The tab's writer keeps its body beside the part (`bodyOf`, media/clip.ts).
	const released = [part, `${tag}.mkv.body.part`].map(holdPart);
	const release = () => released.forEach((r) => r());
	const full = join(area.clips, part);
	let handed = false;
	try {
		if (runsFfmpeg(edition())) await muxWithFfmpeg(name, tracks, part, area.clips, signal);
		else {
			const media = await import('../media/clip.ts');
			await inTurn(() =>
				media.withSubtitles({
					file: join(area.clips, name),
					path: full,
					// A muxer takes cues in order: parseVtt sorts them already, and this keeps
					// that so should the reading ever change.
					tracks: tracks.map((t) => ({
						vtt: toVtt([...t.cues].sort((a, b) => a.start - b.start)),
						language: t.language,
						name: t.label,
						default: t.default
					})),
					fits: async (need) => {
						const room = await roomFor(area.clips);
						return !room || fits(room, need);
					}
				})
			).catch((e) => {
				throw e instanceof media.NoRoom || foundNoRoom(e) ? new ExportError('disk') : e;
			});
		}
		const bytes = statSync(full).size;
		const body = removedOnceRead(
			Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>,
			() => {
				rmSync(full, { force: true });
				release();
			}
		);
		handed = true;
		return { body, bytes };
	} finally {
		if (!handed) {
			rmSync(full, { force: true });
			release();
		}
	}
}

/** The computer's half of `savedClip`: ffmpeg copies [name] into [part] with [tracks] after its own. */
async function muxWithFfmpeg(
	name: string,
	tracks: { path: string; label: string; language: string; default: boolean }[],
	part: string,
	cwd: string,
	signal: AbortSignal
): Promise<void> {
	const subs = ((await probe(name, cwd)).streams ?? []).filter((s) => s.codec_type === 'subtitle');
	const ownDefault = subs.some((s) => s.disposition?.default === 1);
	await run(
		[
			'-nostdin',
			'-nostats',
			'-y',
			'-loglevel',
			'error',
			'-i',
			name,
			...tracks.flatMap((t) => ['-f', 'webvtt', '-i', t.path]),
			'-map',
			'0',
			...tracks.flatMap((_, i) => ['-map', `${i + 1}:s:0`]),
			'-c',
			'copy',
			...tracks.flatMap((t, i) => {
				const at = subs.length + i;
				return [
					`-c:s:${at}`,
					'srt',
					`-metadata:s:s:${at}`,
					`language=${t.language}`,
					`-metadata:s:s:${at}`,
					`title=${t.label}`,
					`-disposition:s:${at}`,
					t.default && !ownDefault ? 'default' : '0'
				];
			}),
			'-f',
			'matroska',
			part
		],
		cwd,
		undefined,
		{ child: null },
		signal,
		EXPORT_LIMIT_MS,
		() => {}
	);
}

function run(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv | undefined,
	slot: { child: ChildProcess | null },
	signal: AbortSignal,
	limitMs: number,
	progress: (seconds: number) => void
): Promise<string> {
	return new Promise((ok, no) => {
		if (signal.aborted) return no(new ExportError('gone'));
		let p: ChildProcess;
		try {
			p = spawn(FFMPEG(), args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
		} catch {
			// An empty or malformed name (FFMPEG set but empty) throws here instead of
			// emitting 'error', as listed() in encoders.ts finds: it is as missing.
			return no(new ExportError('encoder'));
		}
		slot.child = p;
		let out = '';
		let err = '';
		let why: ExportFailure | null = null;
		const stop = (w: ExportFailure) => {
			why = w;
			p.kill('SIGKILL');
		};
		const onAbort = () => stop('gone');
		signal.addEventListener('abort', onAbort, { once: true });
		const timer = setTimeout(() => stop('slow'), limitMs);
		p.stdout?.on('data', (d) => {
			out += String(d);
			const blocks = out.split('progress=');
			out = blocks.pop() ?? '';
			for (const b of blocks) {
				const at = progressSeconds(b);
				if (at !== null) progress(at);
			}
		});
		p.stderr?.on('data', (d) => {
			err += String(d);
			// The log is read for the font's words; the rest need not pile up.
			if (err.length > 1 << 20) err = err.slice(-(1 << 19));
		});
		p.on('error', () => no(new ExportError('encoder')));
		p.on('close', (code) => {
			clearTimeout(timer);
			signal.removeEventListener('abort', onAbort);
			slot.child = null;
			if (why) return no(new ExportError(why));
			if (code === 0) return ok(err);
			no(new ExportError(/No space left on device/i.test(err) ? 'disk' : 'file'));
		});
	});
}

/** For a test: the slot as it is. */
export const exportRunning = () =>
	running
		? { highlightId: running.highlightId, pid: running.child?.pid ?? null, part: running.part }
		: null;
