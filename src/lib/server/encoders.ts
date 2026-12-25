import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Which video encoders and filters this ffmpeg really has: the one place both
 * lanes ask (doc/HIGHLIGHTS.md, "Encoded with what ships"; doc/ANIME.md, "A
 * downloaded copy always wins"). A lane then picks from the answer with
 * its own settings: the clip lane libx264, else libopenh264, else VP9, and
 * never a graphics card (`clips.ts`); the player's converted copy H.264 alone,
 * a graphics card's first where one passes its trial (`playerH264`).
 *
 * What a build lists is not what it can run: the release bundles an LGPL
 * build (`ops/release/versions.json`) with libopenh264 and no libx264, and a
 * distro's ffmpeg lists every graphics card's H.264 wrapper whether or not the
 * machine has the card or its driver. So a listed hardware encoder counts only
 * once a trial encode with the copy's own arguments has passed.
 *
 * Everything is asked once per binary (`FFMPEG`, else `ffmpeg` on the path),
 * when a lane first needs it, never at import and never while a file's answer
 * is written: a file a device decodes costs one ffprobe and no ffmpeg. Every
 * child is held here, so a stopping server ends it (`stopEncoders`).
 */

/** The ffmpeg a lane runs: `FFMPEG`, else the one on the path. */
export const ffmpegBin = () => process.env.FFMPEG ?? 'ffmpeg';

/**
 * Every listing and trial running now, so a stopping server ends it, each
 * with what forgets its answer: one cut short is no answer, and is asked again.
 */
const running = new Map<ChildProcess, () => void>();

/** One listing per binary and list: `-encoders` or `-filters`. */
const lists = new Map<string, Promise<Set<string> | null>>();

/**
 * What `ffmpeg -hide_banner <what>` names: the second word of each line,
 * which is the encoder's or the filter's name (the legend's lines add a few
 * words no encoder is called). Null when the binary could not be started.
 */
function listed(what: '-encoders' | '-filters', bin: string): Promise<Set<string> | null> {
	const key = `${bin}\n${what}`;
	let known = lists.get(key);
	if (!known) {
		known = new Promise<Set<string> | null>((ok) => {
			let p: ChildProcess;
			try {
				p = spawn(bin, ['-hide_banner', what], { stdio: ['ignore', 'pipe', 'ignore'] });
			} catch {
				return ok(null);
			}
			running.set(p, () => lists.get(key) === known && lists.delete(key));
			let out = '';
			p.stdout!.on('data', (d) => (out += String(d)));
			p.once('error', () => {
				running.delete(p);
				ok(null);
			});
			p.once('close', () => {
				running.delete(p);
				ok(new Set(out.split('\n').map((l) => l.trim().split(/\s+/)[1] ?? '')));
			});
		});
		lists.set(key, known);
	}
	return known;
}

/** The encoders this ffmpeg lists, or null where it could not be started. */
export const listedEncoders = (bin = ffmpegBin()) => listed('-encoders', bin);
/** The filters this ffmpeg lists, or null where it could not be started. */
export const listedFilters = (bin = ffmpegBin()) => listed('-filters', bin);

/**
 * The H.264 encoders on a graphics card, in the order the player tries them,
 * and what each needs to run: [input] before `-i` (its device), [upload] the
 * end of its filter chain (the picture into the card's memory, or the pixel
 * format it takes), [codec] its own encoder settings at a rate.
 *
 * **None of these has run on real hardware**: this box lists every wrapper
 * and has none of the cards (doc/ANIME.md, "Limits"). Each is taken only once
 * its trial, with the copy's own arguments, has passed, so a set that is
 * wrong for a card costs that card the trial, not a copy.
 */
export const HARDWARE_H264 = [
	'h264_nvenc',
	'h264_qsv',
	'h264_vaapi',
	'h264_amf',
	'h264_videotoolbox',
	'h264_mf',
	'h264_v4l2m2m'
] as const;
export type H264 = (typeof HARDWARE_H264)[number] | 'libx264' | 'libopenh264';

/** What an H.264 encoder needs around the copy's own arguments (`convertArgs` in anime/convert.ts). */
export type H264Flags = {
	input: string[];
	upload: string[];
	codec: (rate: string) => string[];
	/**
	 * The stream it writes, as a browser is asked about it (RFC 6381): the
	 * profile and level set in [codec], so MediaSource is asked exactly what
	 * it will be given (a bare `avc1` is refused where `avc1.640028` is taken).
	 */
	string: string;
	/**
	 * How many frames its decode clock runs behind its picture (`has_b_frames`):
	 * a piece's sound starts that much before the piece's picture, so a run
	 * started far in starts its own sound there too (`soundFrom` in
	 * anime/convert.ts). Too many costs that many frames of sound ahead of the
	 * picture; too few, a hole at the seam with the piece before.
	 */
	reorder: number;
};
/**
 * The reorder depth of an encoder that has not run here: none of the
 * hardware ones has, and their B-frames are each driver's default. Three is
 * past what B-pyramids write (two), so a guess costs a frame of lead, never
 * a hole.
 */
const UNMEASURED_REORDER = 3;
/**
 * High at level 4.2: 1080p at 60 frames a second fits it, and every lower
 * size. The codec a converted copy's picture is asked as, whatever encoder
 * writes it: the most any set here asks of a decoder. OpenH264's Constrained Baseline is a part of it, so
 * a device that takes this takes every encoder's; the device is asked before
 * any encoder is picked (`FileHolds.pictures`), never after.
 */
export const HIGH_42 = 'avc1.64002A';
const high = ['-profile:v', 'high', '-level', '4.2'];
export const H264_FLAGS: Record<H264, H264Flags> = {
	/** The best software encoder at a size, where a distro's build has it; the copy's speed was measured with it. */
	libx264: {
		input: [],
		upload: ['format=yuv420p'],
		// Key frames only where the copy forces them (scene cuts off, no
		// interval of its own): its pieces are cut at every key frame.
		codec: (rate) => [
			'-c:v',
			'libx264',
			'-preset',
			'veryfast',
			...high,
			'-crf',
			'21',
			'-maxrate',
			rate,
			'-bufsize',
			`${Number.parseFloat(rate) * 2}M`,
			'-sc_threshold',
			'0',
			'-g',
			'100000'
		],
		string: HIGH_42,
		// Measured: `has_b_frames` 2 (veryfast's three B-frames in a pyramid).
		reorder: 2
	},
	/**
	 * The release's: its LGPL build has this and no libx264. Unrun here (this
	 * box's ffmpeg does not list it): its key frames, its speed and the level
	 * it writes are the owner's to measure (doc/ANIME.md, "Limits").
	 * Constrained Baseline, which every build of it writes.
	 */
	libopenh264: {
		input: [],
		upload: ['format=yuv420p'],
		codec: (rate) => [
			'-c:v',
			'libopenh264',
			'-profile:v',
			'constrained_baseline',
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-g',
			'100000'
		],
		string: 'avc1.42E02A',
		// Constrained Baseline has no B-frames: decode order is picture order.
		reorder: 0
	},
	// Unrun on real hardware, each one (above).
	h264_nvenc: {
		input: [],
		upload: ['format=yuv420p'],
		codec: (rate) => [
			'-c:v',
			'h264_nvenc',
			'-preset',
			'p4',
			...high,
			'-rc',
			'vbr',
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-forced-idr',
			'1',
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	h264_qsv: {
		input: [],
		upload: ['format=nv12'],
		codec: (rate) => [
			'-c:v',
			'h264_qsv',
			'-preset',
			'faster',
			...high,
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-forced_idr',
			'1',
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	h264_vaapi: {
		input: ['-vaapi_device', '/dev/dri/renderD128'],
		upload: ['format=nv12', 'hwupload'],
		codec: (rate) => [
			'-c:v',
			'h264_vaapi',
			...high,
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	h264_amf: {
		input: [],
		upload: ['format=nv12'],
		codec: (rate) => [
			'-c:v',
			'h264_amf',
			'-quality',
			'speed',
			...high,
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	/** macOS: a self-hoster's own ffmpeg (the release ships Linux and Windows only). */
	h264_videotoolbox: {
		input: [],
		upload: ['format=nv12'],
		codec: (rate) => [
			'-c:v',
			'h264_videotoolbox',
			...high,
			'-b:v',
			rate,
			'-maxrate',
			rate,
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	/** Windows' Media Foundation, whatever card is in. */
	h264_mf: {
		input: [],
		upload: ['format=nv12'],
		codec: (rate) => [
			'-c:v',
			'h264_mf',
			'-hw_encoding',
			'1',
			'-profile:v',
			'high',
			'-b:v',
			rate,
			'-g',
			'100000'
		],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	},
	/** A single-board computer's, where one is the server. */
	h264_v4l2m2m: {
		input: [],
		upload: ['format=yuv420p'],
		codec: (rate) => ['-c:v', 'h264_v4l2m2m', ...high, '-b:v', rate, '-g', '100000'],
		string: HIGH_42,
		reorder: UNMEASURED_REORDER
	}
};

/** How long a trial may run: one second of picture, with room for a card waking up. A driver that hangs is killed then. */
export const TRIAL_MS = 10_000;

/** One trial per binary and encoder: its pass or fail is the binary's, for this process. */
const trials = new Map<string, Promise<boolean>>();

/**
 * Whether [name] encodes with [args] here: they ran to the end and exited 0
 * within [ms]. The child is held, and killed by it at [ms]: a trial that
 * never ends counts as failed, and never holds up a copy longer than that.
 */
export function trial(
	name: string,
	args: string[],
	bin = ffmpegBin(),
	ms = TRIAL_MS
): Promise<boolean> {
	const key = `${bin}\n${name}`;
	let known = trials.get(key);
	if (!known) {
		known = new Promise<boolean>((ok) => {
			let p: ChildProcess;
			try {
				p = spawn(bin, args, { stdio: 'ignore' });
			} catch {
				return ok(false);
			}
			running.set(p, () => trials.get(key) === known && trials.delete(key));
			const timer = setTimeout(() => {
				try {
					p.kill('SIGKILL');
				} catch {
					// Already gone.
				}
				ok(false);
			}, ms);
			p.once('error', () => {
				clearTimeout(timer);
				running.delete(p);
				ok(false);
			});
			p.once('close', (code) => {
				clearTimeout(timer);
				running.delete(p);
				ok(code === 0);
			});
		});
		trials.set(key, known);
	}
	return known;
}

/** One pick per binary: the encoder the player's converted copies use. */
const picks = new Map<string, Promise<H264 | null>>();

/**
 * The H.264 encoder the player's converted copy uses here: the first listed
 * graphics card's (`HARDWARE_H264`'s order) whose trial with [trialArgs]
 * passes, else libx264, else libopenh264, else null (this ffmpeg makes no
 * H.264: the copy is refused, and the player plays the file as it always
 * has). Never VP9: a device that cannot take H.264 says so before it asks.
 * The trials run side by side, each bounded by `TRIAL_MS`. Asked when a
 * converted copy is first wanted, never while a file's answer is written.
 */
export function playerH264(
	trialArgs: (name: H264) => string[],
	bin = ffmpegBin()
): Promise<H264 | null> {
	let known = picks.get(bin);
	if (!known) {
		known = (async () => {
			const has = await listedEncoders(bin);
			if (!has) return null;
			const cards = HARDWARE_H264.filter((n) => has.has(n));
			const passed = await Promise.all(cards.map((n) => trial(n, trialArgs(n), bin)));
			const card = cards.find((_, i) => passed[i]);
			if (card) return card;
			return has.has('libx264') ? 'libx264' : has.has('libopenh264') ? 'libopenh264' : null;
		})();
		picks.set(bin, known);
	}
	return known;
}

/**
 * Ends every listing and trial still running, by the child each holds: a
 * stopping server must not wait for them. What they would have answered is
 * forgotten, and so is a pick that waited on them: the next ask asks again.
 */
export function stopEncoders(): void {
	if (!running.size) return;
	for (const [p, forget] of running) {
		forget();
		try {
			p.kill('SIGKILL');
		} catch {
			// Already gone.
		}
	}
	running.clear();
	picks.clear();
}

/** For the tests: every answer asked again, as for a binary never seen. */
export function forgetEncoders(): void {
	stopEncoders();
	lists.clear();
	trials.clear();
	picks.clear();
}
