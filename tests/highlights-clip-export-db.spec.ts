import { execFileSync, spawnSync } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { writePlexFonts } from '../ops/release/fonts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SAVE CLIP's MP4 (doc/HIGHLIGHTS.md, "The MP4"), with real ffmpeg on real bytes:
 * the clip is made by the lane's own writer (`keepClip`) from a downloaded
 * episode with two text tracks whose cues read differently, then exported with
 * each track and with none. The burn-in is proven by pixels. Runs on whichever
 * ffmpeg `FFMPEG` and `FFPROBE` name (the system's, or the release's pinned
 * LGPL build: `FFMPEG=<dir>/bin/ffmpeg FFPROBE=<dir>/bin/ffprobe npx vitest run
 * tests/highlights-clip-export-db.spec.ts`, doc/HIGHLIGHTS.md, "The MP4"); the fixtures are made by the
 * system ffmpeg, which has libx264, whichever is under test.
 * When `FFMPEG` or `FFPROBE` names a binary that does not start, the file stops
 * at once in `beforeAll`, naming the variable, its value and the last line the
 * binary wrote to stderr (for a build that cannot load, the loader's reason).
 *
 * The highlights folder's path holds a space, a `'` and a `:`, each of which
 * breaks a `subtitles=` filter string written with the path in it.
 */
const work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'export-db-'));
process.env.DATABASE_PATH = ':memory:';
const area = join(work, "high lights' a:b");
process.env.HIGHLIGHTS_DIR = area;

const stand = vi.hoisted(() => ({ file: null as string | null }));
vi.mock('$lib/server/anime/streams', async (orig) => ({
	...(await orig<typeof import('$lib/server/anime/streams')>()),
	episodeFile: () => stand.file
}));

const { getDb } = await import('$lib/server/db');
const clips = await import('$lib/server/highlights/clips');
const exp = await import('$lib/server/highlights/export');
const choices = await import('$lib/server/anime/choices');
const { getHighlight } = await import('$lib/server/highlights');
const { GET } = await import('../src/routes/api/highlights/[id]/mp4/+server');
const { GET: copyRoute } = await import('../src/routes/api/highlights/[id]/[file]/+server');

const db = () => getDb();
const src = join(work, 'src');
/** 640x360 so a burned line is many pixels; 25 fps, so a frame is 0.04 s. */
const W = 640;
const H = 360;
const FPS = 25;
const LENGTH_S = 12;
/** The clip: 2 s to 8 s of the episode. */
const FROM = 2;
const TO = 8;
/** One cue a track, 3 s to 5 s of the episode: 1 s to 3 s of the clip. */
const CUE = { from: 3, to: 5 };
const BINARIES = { ffmpeg: process.env.FFMPEG, ffprobe: process.env.FFPROBE };
/** Today's look, the default every other case burns in. */
const TODAY = { size: 100, color: 'white', bg: 60, outline: 'none', pos: 'bottom' } as const;
let entry = 0;

const ffmpeg = (args: string[]) =>
	execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'pipe' });
const probe = (path: string, what: string) =>
	JSON.parse(
		execFileSync('ffprobe', ['-v', 'error', '-show_entries', what, '-of', 'json', path], {
			stdio: ['ignore', 'pipe', 'ignore']
		}).toString()
	);

/** One decoded frame as grey bytes. */
function frameAt(path: string, t: number): Buffer {
	return execFileSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-ss',
			String(t),
			'-i',
			path,
			'-frames:v',
			'1',
			'-f',
			'rawvideo',
			'-pix_fmt',
			'gray',
			'-'
		],
		{ stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }
	);
}
/** The mean difference of two frames inside the bottom third, where a subtitle is drawn. */
function cueRegionDifference(a: Buffer, b: Buffer, from = Math.floor((H * 2) / 3), to = H): number {
	let n = 0;
	let sum = 0;
	for (let y = from; y < to; y++)
		for (let x = 0; x < W; x++) {
			sum += Math.abs(a[y * W + x] - b[y * W + x]);
			n++;
		}
	return sum / n;
}

function srt(name: string, text: string): string {
	const path = join(src, `${name}.srt`);
	writeFileSync(path, `1\n00:00:0${CUE.from},000 --> 00:00:0${CUE.to},000\n${text}\n`);
	return path;
}

/**
 * Each binary under test, run with `-version`, so that one that does not start
 * stops the file at once, naming it: otherwise every clip case fails alone, its
 * job's why only `file`. An empty name throws rather than answering an error.
 * A binary that exists but cannot load (a downloaded build missing a shared
 * library) exits 127 with the loader's reason as its last line on stderr, and
 * that line is the one that says why, so it is kept.
 */
function startsOrStop(variable: 'FFMPEG' | 'FFPROBE', value: string | undefined) {
	const bin = value ?? variable.toLowerCase();
	const named =
		value === undefined
			? `${variable} is unset, and the PATH's ${bin}`
			: value === ''
				? `${variable} is set but empty, which`
				: `${variable} names ${value}, which`;
	let why: string | null;
	try {
		const r = spawnSync(bin, ['-version'], {
			stdio: ['ignore', 'ignore', 'pipe'],
			timeout: 10_000
		});
		// Null when the spawn itself failed (ENOENT, EACCES): its error says why.
		const said = String(r.stderr ?? '')
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean)
			.at(-1);
		why = r.error
			? r.error.message
			: r.status !== 0
				? `${r.signal ?? `exit ${r.status}`} on -version${said ? `: ${said}` : ''}`
				: null;
	} catch (e) {
		why = (e as Error).message;
	}
	if (why) throw new Error(`${named} does not start (${why})`);
}

beforeAll(() => {
	startsOrStop('FFMPEG', BINARIES.ffmpeg);
	startsOrStop('FFPROBE', BINARIES.ffprobe);
	mkdirSync(src, { recursive: true });
	const plain = join(src, 'plain.mkv');
	ffmpeg([
		...['-f', 'lavfi', '-i', `testsrc=size=${W}x${H}:rate=${FPS}:duration=${LENGTH_S}`],
		...['-f', 'lavfi', '-i', `sine=frequency=440:duration=${LENGTH_S}`],
		...['-f', 'lavfi', '-i', `sine=frequency=880:duration=${LENGTH_S}`],
		...['-map', '0', '-map', '1', '-map', '2'],
		...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', String(FPS), '-c:a', 'aac'],
		...['-metadata:s:a:0', 'language=jpn', '-metadata:s:a:1', 'language=eng'],
		plain
	]);
	// Two tracks whose cues read differently: a wide line of capitals, and a short
	// word on the left. Burned, each covers different pixels.
	ffmpeg([
		...['-i', plain, '-i', srt('eng', 'WWWWWWWWWWWWWWWWWWWWWWWWWWWW'), '-i', srt('jpn', 'MMMMMM')],
		...['-map', '0', '-map', '1:s', '-map', '2:s', '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'srt'],
		...['-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=jpn'],
		join(src, 'episode.mkv')
	]);
	const d = db();
	d.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'Anime', '/a')`).run();
	d.prepare(
		`INSERT INTO series (id, root_id, title, kind, added_at, path, origin_key)
		VALUES (1, 1, 'Toudai no Mukou', 'anime', 1, '/a/t', 'aniyomi:1:/show/t')`
	).run();
	entry = Number(
		d
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, episode_number, season)
				VALUES (1, 7, 'Ep. 7', 'Lamp', 1, 1, 'e.mkv', '/ep/7', 7, 1)`
			)
			.run().lastInsertRowid
	);
}, 90_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

function restoreBinaries() {
	for (const [name, value] of [
		['FFMPEG', BINARIES.ffmpeg],
		['FFPROBE', BINARIES.ffprobe]
	] as const)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	delete process.env.FONTCONFIG_FILE;
}
beforeEach(() => {
	stand.file = join(src, 'episode.mkv');
	restoreBinaries();
});
afterEach(() => {
	clips.forgetClips();
	db().exec(`DELETE FROM highlights`);
	db().prepare(`UPDATE series SET hidden = 0`).run();
	rmSync(area, { recursive: true, force: true });
	restoreBinaries();
});

/** KEEP of FROM to TO, the JPN audio heard and the ENG track showing. */
const askClip = () =>
	clips.keepClip({ entryId: entry, from: FROM, to: TO, subtitle: 'EN', audio: 'EN' }, true);
/** The job once it is `made` or `failed`, red naming the step it sat at if neither comes in time. */
async function ended(id: string, timeout: number) {
	const job = () => clips.clipJobs(true).find((x) => x.id === id)!;
	await vi.waitFor(
		() => expect(['made', 'failed'], `the clip's job, at ${job().step}`).toContain(job().step),
		{ timeout, interval: 20 }
	);
	return job();
}
/**
 * A clip kept by the lane, as `askClip` asks it. It waits for the job to end,
 * not for `made`: a job that failed is red at once with its why, rather than
 * after the whole wait, which is for a slow cut that works.
 */
async function keptClip(): Promise<number> {
	const j = await ended(askClip().id, 60_000);
	expect(j.step, `the clip failed: ${j.why}`).toBe('made');
	return j.highlightId!;
}
const highlight = (id: number) => getHighlight(id, true)!;
const never = () => new AbortController().signal;

/** Makes the MP4 and keeps it at `out`, read to the end the way a response is. */
async function exported(id: number, burn: number | null, out: string): Promise<string> {
	const made = await exp.makeMp4(highlight(id), burn, never());
	const chunks: Buffer[] = [];
	for await (const c of made.stream) chunks.push(c as Buffer);
	writeFileSync(out, Buffer.concat(chunks));
	expect(Buffer.concat(chunks).length).toBe(made.bytes);
	return out;
}
const partsLeft = () => {
	try {
		return readdirSync(join(area, 'clips')).filter((f) => f.endsWith('.part'));
	} catch {
		return [];
	}
};
/** Parts in `clips/` and `stills/`: a cut writes its still beside the clip, as `<tag>.webp.part`. */
const lanePartsLeft = () =>
	(['clips', 'stills'] as const).flatMap((dir) => {
		try {
			return readdirSync(join(area, dir))
				.filter((f) => f.endsWith('.part'))
				.map((f) => `${dir}/${f}`);
		} catch {
			return [];
		}
	});
const rows = () => (db().prepare(`SELECT COUNT(*) AS n FROM highlights`).get() as { n: number }).n;
/** `p`, or a rejection naming `what` when it has not settled in `ms`: a hang is red in its own words. */
async function within<T>(p: Promise<T>, what: string, ms = 20_000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			p,
			new Promise<never>((_, no) => {
				timer = setTimeout(() => no(new Error(`${what} had not settled after ${ms} ms`)), ms);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe('the look a track is burned in', () => {
	it('is libass’s force_style in the frame’s own pixels: size, colour, box or edge, and place', () => {
		expect(exp.forceStyle({ ...TODAY }, { width: 1920, height: 1080 })).toBe(
			'PlayResX=1920,PlayResY=1080,FontName=IBM Plex Sans,Fontsize=45,PrimaryColour=&H00FFFFFF,' +
				'BorderStyle=3,OutlineColour=&H66000000,BackColour=&H19000000,Outline=4,Shadow=0,' +
				'Alignment=2,MarginV=76'
		);
		// No box: the outline round the letters, 9% of 21px; TOP from the top.
		expect(
			exp.forceStyle(
				{ size: 140, color: 'yellow', bg: 'none', outline: 'thick', pos: 'top' },
				{ width: W, height: H }
			)
		).toBe(
			'PlayResX=640,PlayResY=360,FontName=IBM Plex Sans,Fontsize=21,PrimaryColour=&H005CE4FF,' +
				'BorderStyle=1,OutlineColour=&H00000000,BackColour=&H19000000,Outline=2,Shadow=0,' +
				'Alignment=6,MarginV=25'
		);
		// The smallest step never under 12px; SHADOW a drop, RAISED 18% up.
		const small = exp.forceStyle(
			{ size: 70, color: 'cyan', bg: 'none', outline: 'shadow', pos: 'raised' },
			{ width: W, height: H }
		);
		expect(small).toContain('Fontsize=12,PrimaryColour=&H00F0E68A');
		expect(small).toContain('Outline=0,Shadow=1,Alignment=2,MarginV=65');
		// A solid box is opaque.
		expect(exp.forceStyle({ ...TODAY, bg: 100 }, { width: W, height: H })).toContain(
			'OutlineColour=&H00000000'
		);
	});

	it('is quoted inside the filter, whose `,` and `=` would otherwise end it', () => {
		expect(exp.burnFilter('0a1b.mkv', 1, { ...TODAY }, { width: W, height: H })).toBe(
			`subtitles=0a1b.mkv:si=1:force_style='${exp.forceStyle({ ...TODAY }, { width: W, height: H })}'`
		);
	});

	it('is the library’s of the day: a clip cut with TOP has its line along the top', async () => {
		const id = await keptClip();
		const out = mkdtempSync(join(work, 'look-'));
		const none = await exported(id, null, join(out, 'none.mp4'));
		const bottom = await exported(id, 0, join(out, 'bottom.mp4'));
		expect((await exp.exportFacts(highlight(id))).look).toBe('100% · WHITE · BOX 60%');
		expect(choices.setLook({ ...TODAY, pos: 'top', color: 'yellow' })).not.toBe(false);
		try {
			expect((await exp.exportFacts(highlight(id))).look).toBe('100% · YELLOW · BOX 60% · TOP');
			const top = await exported(id, 0, join(out, 'top.mp4'));
			const inside = 2;
			const third = Math.floor(H / 3);
			const plain = frameAt(none, inside);
			// Cut in today's look the line is in the bottom third and not the top;
			// cut with TOP it is in the top third and not the bottom.
			const b = frameAt(bottom, inside);
			const t = frameAt(top, inside);
			expect(cueRegionDifference(b, plain, 0, third)).toBeLessThan(1.5);
			expect(cueRegionDifference(b, plain)).toBeGreaterThan(2);
			expect(cueRegionDifference(t, plain, 0, third)).toBeGreaterThan(2);
			expect(cueRegionDifference(t, plain)).toBeLessThan(1.5);
		} finally {
			choices.setLook({ ...TODAY });
		}
		expect(partsLeft()).toEqual([]);
	}, 120_000);
});

describe('the fonts a burn is told of', () => {
	it('are the release’s beside its ffmpeg, and none for an ffmpeg that is not the bundle’s', () => {
		expect(exp.bundleFonts('ffmpeg')).toBeNull();
		const bare = mkdtempSync(join(work, 'bare-'));
		expect(exp.bundleFonts(join(bare, 'ffmpeg/bin/ffmpeg'))).toBeNull();
		mkdirSync(join(bare, 'ffmpeg/fonts'), { recursive: true });
		writeFileSync(join(bare, 'ffmpeg/fonts/LICENSE.txt'), 'no face');
		expect(exp.bundleFonts(join(bare, 'ffmpeg/bin/ffmpeg'))).toBeNull();
		writeFileSync(join(bare, 'ffmpeg/fonts/Face.ttf'), '');
		expect(exp.bundleFonts(join(bare, 'ffmpeg/bin/ffmpeg'))).toBe(join(bare, 'ffmpeg/fonts'));
	});

	it('come first, then what this machine read before: its own file, its system’s, or Windows’ folder', () => {
		const dir = mkdtempSync(join(work, 'conf-'));
		const read = (before: string | undefined, platform: NodeJS.Platform) =>
			readFileSync(exp.fontConfig('/f & <g>', dir, before, platform), 'utf8');
		const linux = read(undefined, 'linux');
		expect(linux).toContain('<dir>/f &amp; &lt;g&gt;</dir>');
		expect(linux).toContain(`<cachedir>${join(dir, 'cache')}</cachedir>`);
		expect(linux).toContain('<include ignore_missing="yes">/etc/fonts/fonts.conf</include>');
		expect(linux.indexOf('<dir>')).toBeLessThan(linux.indexOf('<include'));
		expect(read('/home/a/"x".conf', 'linux')).toContain(
			'<include ignore_missing="yes">/home/a/&quot;x&quot;.conf</include>'
		);
		const win = read(undefined, 'win32');
		expect(win).toContain('<dir>WINDOWSFONTDIR</dir>');
		expect(win).not.toContain('/etc/fonts');
	});
});

describe('the MP4', () => {
	it('with each track and with none: H.264 and AAC, one audio, no subtitle stream, the clip’s length, and the track in the pixels', async () => {
		const id = await keptClip();
		const clip = join(area, highlight(id).copyPath);
		const out = mkdtempSync(join(work, 'out-'));
		const eng = await exported(id, 0, join(out, 'eng.mp4'));
		const jpn = await exported(id, 1, join(out, 'jpn.mp4'));
		const none = await exported(id, null, join(out, 'none.mp4'));
		const clipLength = Number(probe(clip, 'format=duration').format.duration);
		for (const f of [eng, jpn, none]) {
			const s = probe(f, 'stream=codec_type,codec_name:stream_disposition=default').streams as {
				codec_type: string;
				codec_name: string;
			}[];
			expect(s.map((x) => `${x.codec_type}:${x.codec_name}`)).toEqual(['video:h264', 'audio:aac']);
			expect(Number(probe(f, 'format=duration').format.duration)).toBeCloseTo(clipLength, 0);
			expect(
				Math.abs(Number(probe(f, 'format=duration').format.duration) - clipLength)
			).toBeLessThanOrEqual(2 / FPS + 0.03);
		}
		// Inside the cue (2 s into the clip): track 1 is not NONE, and not track 2.
		const inside = 2;
		const outside = 4.5;
		const e2 = frameAt(eng, inside);
		const byNone = cueRegionDifference(e2, frameAt(none, inside));
		const byJpn = cueRegionDifference(e2, frameAt(jpn, inside));
		const jpnByNone = cueRegionDifference(frameAt(jpn, inside), frameAt(none, inside));
		// Outside every cue, the same picture whichever track was chosen.
		const quiet = cueRegionDifference(frameAt(eng, outside), frameAt(none, outside));
		expect(quiet).toBeLessThan(1.5);
		expect(byNone).toBeGreaterThan(quiet * 4 + 2);
		expect(byJpn).toBeGreaterThan(quiet * 4 + 2);
		expect(jpnByNone).toBeGreaterThan(quiet + 0.5);
		expect(partsLeft()).toEqual([]);
	}, 120_000);

	it('takes the clip’s default audio, the one heard at KEEP, and no other', async () => {
		const id = await keptClip();
		const out = await exported(id, null, join(work, 'audio.mp4'));
		const s = probe(out, 'stream=codec_type:stream_tags=language').streams as {
			codec_type: string;
		}[];
		expect(s.filter((x) => x.codec_type === 'audio')).toHaveLength(1);
		// The ENG track is 880 Hz and the JPN 440 Hz: the MP4's is the one heard.
		const pcm = execFileSync(
			'ffmpeg',
			[
				'-v',
				'error',
				'-i',
				out,
				'-map',
				'0:a:0',
				'-ac',
				'1',
				'-ar',
				'8000',
				'-t',
				'1',
				'-f',
				's16le',
				'-'
			],
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		);
		let crossings = 0;
		for (let i = 2; i + 1 < pcm.length; i += 2)
			if (pcm.readInt16LE(i - 2) < 0 !== pcm.readInt16LE(i) < 0) crossings++;
		// 880 Hz crosses zero about 1760 times a second; 440 Hz about 880.
		expect(crossings).toBeGreaterThan(1400);
	}, 120_000);

	it('what the sheet offers: the tracks as the file has them, its default first, the MKV’s size', async () => {
		const id = await keptClip();
		const f = await exp.exportFacts(highlight(id));
		expect(f.tracks).toEqual([
			{ index: 0, lang: 'EN', title: '', picture: false },
			{ index: 1, lang: 'JA', title: '', picture: false }
		]);
		expect(f.defaultTrack).toBe(0);
		expect(f.h264).toBe(true);
		expect(f.mkvBytes).toBe(highlight(id).copyBytes);
		expect(f.making).toBeNull();
	}, 120_000);

	it('a track the file does not have is refused, and so is a picture track', async () => {
		const id = await keptClip();
		await expect(exp.makeMp4(highlight(id), 2, never())).rejects.toMatchObject({ why: 'track' });
		// A picture track (PGS, DVD) as ffprobe names it: no encoder makes one from
		// text, so a stand-in ffprobe answers for the file, wrong only in its codec.
		const fake = join(work, 'ffprobe-pgs');
		const real = BINARIES.ffprobe ?? 'ffprobe';
		writeFileSync(
			fake,
			`#!/bin/sh\n"${real}" "$@" | sed 's/"codec_name": "subrip"/"codec_name": "hdmv_pgs_subtitle"/'\n`,
			{ mode: 0o755 }
		);
		process.env.FFPROBE = fake;
		const f = await exp.exportFacts(highlight(id));
		expect(f.tracks.map((t) => t.picture)).toEqual([true, true]);
		expect(f.defaultTrack).toBeNull();
		await expect(exp.makeMp4(highlight(id), 0, never())).rejects.toMatchObject({ why: 'track' });
		expect(partsLeft()).toEqual([]);
	}, 120_000);

	it('with no font to draw the words, fails rather than say made with no text', async () => {
		const id = await keptClip();
		const conf = join(work, 'nofont');
		mkdirSync(conf, { recursive: true });
		writeFileSync(
			join(conf, 'fonts.conf'),
			`<?xml version="1.0"?>\n<fontconfig><cachedir>${join(conf, 'cache')}</cachedir></fontconfig>\n`
		);
		process.env.FONTCONFIG_FILE = join(conf, 'fonts.conf');
		await expect(exp.makeMp4(highlight(id), 0, never())).rejects.toMatchObject({ why: 'font' });
		expect(partsLeft()).toEqual([]);
		// NONE draws no words and needs no font.
		const none = await exp.makeMp4(highlight(id), null, never());
		none.stream.destroy();
	}, 120_000);

	it('on a machine with no font at all, the release’s Plex beside its ffmpeg draws the line', async () => {
		const id = await keptClip();
		// The release's layout: ffmpeg/bin/ffmpeg, and ffmpeg/fonts/ beside it.
		const bundle = mkdtempSync(join(work, 'bundle-'));
		mkdirSync(join(bundle, 'ffmpeg/bin'), { recursive: true });
		const real =
			BINARIES.ffmpeg ?? execFileSync('sh', ['-c', 'command -v ffmpeg']).toString().trim();
		symlinkSync(real, join(bundle, 'ffmpeg/bin/ffmpeg'));
		writePlexFonts(
			join(process.cwd(), 'node_modules/@fontsource/ibm-plex-sans'),
			join(bundle, 'ffmpeg/fonts')
		);
		// What this machine's fontconfig read before: nothing.
		const conf = join(work, 'nofont-plex');
		mkdirSync(conf, { recursive: true });
		writeFileSync(
			join(conf, 'fonts.conf'),
			`<?xml version="1.0"?>\n<fontconfig><cachedir>${join(conf, 'cache')}</cachedir></fontconfig>\n`
		);
		process.env.FONTCONFIG_FILE = join(conf, 'fonts.conf');
		process.env.FFMPEG = join(bundle, 'ffmpeg/bin/ffmpeg');
		expect(exp.bundleFonts()).toBe(join(bundle, 'ffmpeg/fonts'));
		const out = mkdtempSync(join(work, 'plex-'));
		const eng = await exported(id, 0, join(out, 'eng.mp4'));
		const none = await exported(id, null, join(out, 'none.mp4'));
		// Plex is the only face there is, so the words in the pixels are Plex's.
		const quiet = cueRegionDifference(frameAt(eng, 4.5), frameAt(none, 4.5));
		expect(cueRegionDifference(frameAt(eng, 2), frameAt(none, 2))).toBeGreaterThan(quiet * 4 + 2);
		// Told of Plex first, and of what it read before after.
		const told = readFileSync(join(area, '.fontconfig/fonts.conf'), 'utf8');
		expect(told).toContain(`<dir>${join(bundle, 'ffmpeg/fonts')}</dir>`);
		expect(told).toContain(`<include ignore_missing="yes">${join(conf, 'fonts.conf')}</include>`);
		expect(partsLeft()).toEqual([]);
	}, 120_000);

	it('the asker going away kills ffmpeg and leaves no file', async () => {
		const id = await keptClip();
		const asker = new AbortController();
		const making = exp.makeMp4(highlight(id), 0, asker.signal);
		let pid: number | null = null;
		await vi.waitFor(
			() => {
				pid = exp.exportRunning()?.pid ?? null;
				expect(pid).not.toBeNull();
			},
			{ timeout: 20_000, interval: 5 }
		);
		asker.abort();
		await expect(making).rejects.toMatchObject({ why: 'gone' });
		expect(alive(pid!)).toBe(false);
		expect(partsLeft()).toEqual([]);
		expect(exp.exportRunning()).toBeNull();
	}, 120_000);

	it('past its time limit, it is stopped and leaves no file', async () => {
		const id = await keptClip();
		await expect(exp.makeMp4(highlight(id), 0, never(), 1)).rejects.toMatchObject({ why: 'slow' });
		expect(partsLeft()).toEqual([]);
	}, 120_000);

	it('a file sent, or cut short, is gone after', async () => {
		const id = await keptClip();
		await exported(id, null, join(work, 'sent.mp4'));
		expect(partsLeft()).toEqual([]);
		const made = await exp.makeMp4(highlight(id), null, never());
		expect(partsLeft()).toHaveLength(1);
		made.stream.destroy();
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
	}, 120_000);

	it('one at a time: two asks at once are one export and one BUSY', async () => {
		const id = await keptClip();
		const both = await Promise.allSettled([
			exp.makeMp4(highlight(id), 0, never()),
			exp.makeMp4(highlight(id), 1, never())
		]);
		expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		const no = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
		expect(no.reason).toMatchObject({ why: 'busy' });
		const yes = both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{
			stream: NodeJS.ReadableStream & { destroy(): void };
		}>;
		yes.value.stream.destroy();
		// Free again once it was made.
		const again = await exp.makeMp4(highlight(id), null, never());
		again.stream.destroy();
	}, 120_000);

	it('a part left by a crash is swept at the lane’s first use, and one being written is not', async () => {
		const id = await keptClip();
		clips.forgetClips();
		writeFileSync(join(area, 'clips', 'abc.mp4.part'), 'left by a crash');
		const asker = new AbortController();
		const making = exp.makeMp4(highlight(id), 0, asker.signal);
		await vi.waitFor(() => expect(exp.exportRunning()?.pid ?? null).not.toBeNull(), {
			timeout: 20_000,
			interval: 5
		});
		const writing = exp.exportRunning()!.part;
		// ffmpeg opens its output once it has read the input: the sweep comes after.
		await vi.waitFor(() => expect(readdirSync(join(area, 'clips'))).toContain(writing), {
			timeout: 20_000,
			interval: 5
		});
		// The lane's first KEEP sweeps.
		clips.keepClip({ entryId: entry, from: 1, to: 2 }, true);
		const left = readdirSync(join(area, 'clips'));
		expect(left).not.toContain('abc.mp4.part');
		expect(left).toContain(writing);
		const made = await making;
		made.stream.destroy();
	}, 120_000);

	it('on a binary with no H.264 encoder, there is no MP4', async () => {
		const id = await keptClip();
		const fake = join(work, 'ffmpeg-vp9-only');
		const real = BINARIES.ffmpeg ?? 'ffmpeg';
		writeFileSync(
			fake,
			`#!/bin/sh\nif [ "$2" = "-encoders" ]; then "${real}" "$@" | grep -v -e libx264 -e libopenh264; else exec "${real}" "$@"; fi\n`,
			{ mode: 0o755 }
		);
		process.env.FFMPEG = fake;
		expect((await exp.exportFacts(highlight(id))).h264).toBe(false);
		await expect(exp.makeMp4(highlight(id), null, never())).rejects.toMatchObject({
			why: 'encoder'
		});
	}, 120_000);
});

describe('a clip with its subtitles beside it (a tab’s, brought in by a library file)', () => {
	/**
	 * A language as a source may give it, whose `,` and `'` would end a filter
	 * string: the player reads it as Portuguese (PT, `por`).
	 */
	const ODD = "Português, it's";
	/**
	 * A clip kept from [file], its subtitles then laid beside it as a tab keeps
	 * them (`<id>.<lang>.vtt`): EN a wide line of capitals, ODD a short word on
	 * the left, each 1 s to 3 s of the clip. [track] is the language shown at KEEP.
	 */
	async function withSidecars(file: string, track: string | null) {
		stand.file = file;
		const id = await keptClip();
		db().prepare(`UPDATE highlights SET track = ? WHERE id = ?`).run(track, id);
		const cue = (text: string) => `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n${text}\n`;
		writeFileSync(join(area, 'clips', `${id}.en.vtt`), cue('WWWWWWWWWWWWWWWWWWWWWWWWWWWW'));
		writeFileSync(join(area, 'clips', `${id}.${ODD}.vtt`), cue('MMMMMM'));
		return id;
	}
	const plain = () => join(src, 'plain.mkv');
	/**
	 * The clips kept so far, rows and files, gone: each case asks the one range,
	 * which is otherwise the clip already kept, and a new row may take the old
	 * one's id and so its sidecars.
	 */
	const forget = () => {
		db().exec(`DELETE FROM highlights`);
		rmSync(join(area, 'clips'), { recursive: true, force: true });
	};
	const streamsOf = (path: string) =>
		probe(
			path,
			'stream=codec_type,codec_name:stream_disposition=default:stream_tags=language,title'
		).streams as {
			codec_type: string;
			codec_name: string;
			disposition: { default: number };
			tags?: { language?: string; title?: string };
		}[];

	it('what the sheet offers: the sidecars after the file’s own tracks, labelled, the one shown at KEEP the default', async () => {
		const id = await withSidecars(plain(), 'en');
		const f = await exp.exportFacts(highlight(id));
		expect(f.tracks).toEqual([
			{ index: 0, lang: 'EN', title: '', picture: false },
			{ index: 1, lang: 'PT', title: '', picture: false }
		]);
		expect(f.defaultTrack).toBe(0);
		db().prepare(`UPDATE highlights SET track = ? WHERE id = ?`).run(ODD, id);
		expect((await exp.exportFacts(highlight(id))).defaultTrack).toBe(1);
		db().prepare(`UPDATE highlights SET track = NULL WHERE id = ?`).run(id);
		expect((await exp.exportFacts(highlight(id))).defaultTrack).toBeNull();
		// A clip with tracks of its own: those first, as the file has them, and its own default.
		forget();
		const own = await withSidecars(join(src, 'episode.mkv'), ODD);
		const g = await exp.exportFacts(highlight(own));
		expect(g.tracks.map((t) => [t.index, t.lang])).toEqual([
			[0, 'EN'],
			[1, 'JA'],
			[2, 'EN'],
			[3, 'PT']
		]);
		expect(g.defaultTrack).toBe(0);
	}, 120_000);

	it("an MP4 burns a sidecar, one whose name holds `,` and `'` too, and refuses a track past them", async () => {
		const id = await withSidecars(plain(), 'en');
		const out = mkdtempSync(join(work, 'sidecar-'));
		const en = await exported(id, 0, join(out, 'en.mp4'));
		const odd = await exported(id, 1, join(out, 'odd.mp4'));
		const none = await exported(id, null, join(out, 'none.mp4'));
		const quiet = cueRegionDifference(frameAt(en, 4.5), frameAt(none, 4.5));
		expect(quiet).toBeLessThan(1.5);
		expect(cueRegionDifference(frameAt(en, 2), frameAt(none, 2))).toBeGreaterThan(quiet * 4 + 2);
		expect(cueRegionDifference(frameAt(odd, 2), frameAt(none, 2))).toBeGreaterThan(quiet + 0.5);
		expect(cueRegionDifference(frameAt(en, 2), frameAt(odd, 2))).toBeGreaterThan(quiet * 4 + 2);
		await expect(exp.makeMp4(highlight(id), 2, never())).rejects.toMatchObject({ why: 'track' });
		// Neither the MP4's part nor the sidecar's copy is left, and the sidecars are.
		expect(partsLeft()).toEqual([]);
		expect(readdirSync(join(area, 'clips')).sort()).toEqual(
			[`${id}.${ODD}.vtt`, `${id}.en.vtt`, `${id}.mkv`].sort()
		);
	}, 120_000);

	it('SAVE CLIP on a computer hands over the MKV with them inside as SubRip, the one shown at KEEP the default', async () => {
		const id = await withSidecars(plain(), ODD);
		const kept = join(area, highlight(id).copyPath);
		const url = new URL(`http://t/api/highlights/${id}/copy?save=1`);
		const r = (await copyRoute({
			params: { id: String(id), file: 'copy' },
			cookies: { get: () => undefined },
			url,
			request: new Request(url)
		} as never)) as Response;
		expect(r.status).toBe(200);
		expect(r.headers.get('accept-ranges')).toBeNull();
		expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.mkv"$/);
		const bytes = Buffer.from(await r.arrayBuffer());
		expect(r.headers.get('content-length')).toBe(String(bytes.length));
		const path = join(work, 'saved.mkv');
		writeFileSync(path, bytes);
		const keptStreams = streamsOf(kept);
		const all = streamsOf(path);
		// Copied, never encoded: the kept picture and sounds as they are, defaults with them.
		expect(all.slice(0, keptStreams.length)).toEqual(keptStreams);
		const subs = all.slice(keptStreams.length);
		expect(subs.map((s) => `${s.codec_type}:${s.codec_name}`)).toEqual([
			'subtitle:subrip',
			'subtitle:subrip'
		]);
		expect(subs.map((s) => s.tags?.language)).toEqual(['eng', 'por']);
		expect(subs.map((s) => s.tags?.title)).toEqual(['EN', 'PT']);
		expect(subs.map((s) => s.disposition.default)).toEqual([0, 1]);
		const srt = execFileSync(
			'ffmpeg',
			['-v', 'error', '-i', path, '-map', '0:s:1', '-f', 'srt', '-'],
			{
				stdio: ['ignore', 'pipe', 'ignore']
			}
		).toString();
		expect(srt).toMatch(/00:00:01,000 --> 00:00:03,000\r?\nMMMMMM/);
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
		// A clip with tracks of its own keeps them and their default; the sidecars follow, none default.
		forget();
		const own = await withSidecars(join(src, 'episode.mkv'), 'en');
		const made = await exp.savedClip(highlight(own), never());
		const ownPath = join(work, 'saved-own.mkv');
		writeFileSync(ownPath, Buffer.from(await new Response(made!.body).arrayBuffer()));
		const ownSubs = streamsOf(ownPath).filter((s) => s.codec_type === 'subtitle');
		expect(ownSubs.map((s) => s.tags?.language)).toEqual(['eng', 'jpn', 'eng', 'por']);
		expect(ownSubs.map((s) => s.disposition.default)).toEqual([1, 0, 0, 0]);
		// Cut short before a byte is read (the asker gone): the part goes all the same.
		const short = await exp.savedClip(highlight(own), never());
		expect(partsLeft()).toHaveLength(1);
		await short!.body.cancel();
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
		// No sidecars, or none with a cue: the kept file, which the route sends as it is.
		forget();
		const bare = await keptClip();
		expect(await exp.savedClip(highlight(bare), never())).toBeNull();
		writeFileSync(join(area, 'clips', `${bare}.en.vtt`), 'WEBVTT\n\n');
		expect(await exp.savedClip(highlight(bare), never())).toBeNull();
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
	}, 120_000);
});

describe('GET /api/highlights/<id>/mp4', () => {
	const get = async (id: number | string, query = '', signal?: AbortSignal) =>
		(await GET({
			params: { id: String(id) },
			url: new URL(`http://t/api/highlights/${id}/mp4${query}`),
			request: new Request(`http://t/api/highlights/${id}/mp4${query}`, { signal }),
			cookies: { get: () => undefined }
		} as never)) as Response;
	const status = async (p: Promise<Response>) => {
		try {
			return (await p).status;
		} catch (e) {
			return (e as { status: number }).status;
		}
	};

	it('answers the bytes named as SAVE CLIP names them, private and asked again each time', async () => {
		const id = await keptClip();
		const r = await get(id, '?burn=0');
		expect(r.status).toBe(200);
		expect(r.headers.get('content-type')).toBe('video/mp4');
		expect(r.headers.get('cache-control')).toBe('private, no-cache');
		expect(r.headers.get('content-disposition')).toBe(
			'attachment; filename="toudai-no-mukou-ep07-002.mp4"'
		);
		const body = Buffer.from(await r.arrayBuffer());
		expect(body.length).toBe(Number(r.headers.get('content-length')));
		expect(body.subarray(4, 8).toString()).toBe('ftyp');
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
	}, 120_000);

	it('the facts without a burn, and refusals: a track it lacks, a word that is no track, BUSY', async () => {
		const id = await keptClip();
		const f = await get(id);
		expect(f.status).toBe(200);
		expect(((await f.json()) as { tracks: unknown[] }).tracks).toHaveLength(2);
		expect((await get(id, '?burn=7')).status).toBe(400);
		expect((await get(id, '?burn=-1')).status).toBe(400);
		expect((await get(id, '?burn=0;rm')).status).toBe(400);
		const first = get(id, '?burn=0');
		await vi.waitFor(() => expect(exp.exportRunning()).not.toBeNull(), { interval: 5 });
		const busy = await get(id, '?burn=1');
		expect(busy.status).toBe(409);
		expect(await busy.json()).toEqual({ why: 'busy' });
		await (await first).arrayBuffer();
	}, 120_000);

	it('hidden means hidden, as the copy is: the same 404, and only a clip', async () => {
		const id = await keptClip();
		db().prepare(`UPDATE highlights SET hidden = 1 WHERE id = ?`).run(id);
		expect(await status(get(id))).toBe(404);
		expect(await status(get(id, '?burn=0'))).toBe(404);
		expect(await status(get(id + 1000))).toBe(404);
		expect(await status(get('x'))).toBe(404);
		db().prepare(`UPDATE highlights SET hidden = 0, kind = 'page' WHERE id = ?`).run(id);
		expect(await status(get(id, '?burn=none'))).toBe(404);
	}, 120_000);

	it('the request’s abort is the asker going away: ffmpeg killed, nothing left', async () => {
		const id = await keptClip();
		const asker = new AbortController();
		const answer = get(id, '?burn=0', asker.signal);
		let pid: number | null = null;
		await vi.waitFor(
			() => {
				pid = exp.exportRunning()?.pid ?? null;
				expect(pid).not.toBeNull();
			},
			{ timeout: 20_000, interval: 5 }
		);
		asker.abort();
		expect((await answer).status).toBe(499);
		expect(alive(pid!)).toBe(false);
		expect(partsLeft()).toEqual([]);
	}, 120_000);

	// An empty name never reaches ffmpeg's 'error' event: spawn throws it at once.
	it.each([
		['naming a binary that does not start', () => join(work, 'no-such-ffmpeg')],
		['set but empty', () => '']
	])(
		'with FFMPEG %s, ?burn=none answers 501 encoder at once',
		async (what, ffmpeg) => {
			const id = await keptClip();
			process.env.FFMPEG = ffmpeg();
			const r = await within(get(id, '?burn=none'), `GET ?burn=none with FFMPEG ${what}`);
			expect(r.status).toBe(501);
			expect(await r.json()).toEqual({ why: 'encoder' });
			// This one can fail: with no encoder listed, libx264 is assumed and the slot is
			// taken before the spawn fails.
			expect(exp.exportRunning()).toBeNull();
			// A guard that cannot fail with a binary that never started: only ffmpeg writes
			// the part, and makeMp4's finally removes it anyway. It would catch a part
			// written before the spawn and left behind.
			expect(partsLeft()).toEqual([]);
		},
		120_000
	);
});

describe('a binary that does not start', () => {
	/** The start check's refusal, or null when the binary starts. */
	const refusal = (variable: 'FFMPEG' | 'FFPROBE', bin: string) => {
		try {
			startsOrStop(variable, bin);
			return null;
		} catch (e) {
			return (e as Error).message;
		}
	};
	const script = (name: string, body: string) => {
		const path = join(work, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return path;
	};

	it('is named by the start check with the last line it wrote to stderr, the loader’s reason', () => {
		// A downloaded build missing a shared library: the loader says why on its
		// last line and exits 127. The line before it and the blank after it are not the reason.
		const loader = script(
			'ffmpeg-loader-127',
			[
				'echo "something said first" >&2',
				'echo "$0: error while loading shared libraries: libavdevice.so.62: cannot open shared object file: No such file or directory" >&2',
				'echo "" >&2',
				'exit 127'
			].join('\n')
		);
		expect(refusal('FFMPEG', loader)).toBe(
			`FFMPEG names ${loader}, which does not start (exit 127 on -version: ${loader}: ` +
				'error while loading shared libraries: libavdevice.so.62: cannot open shared object file: No such file or directory)'
		);
		// Nothing on stderr: the exit alone, with nothing dangling after it.
		const quiet = script('ffprobe-exit-3', 'exit 3');
		expect(refusal('FFPROBE', quiet)).toBe(
			`FFPROBE names ${quiet}, which does not start (exit 3 on -version)`
		);
		// Ended by a signal, as a crash is: the signal, and still its last line.
		const killed = script('ffmpeg-killed', 'echo "Illegal instruction" >&2\nkill -TERM $$');
		expect(refusal('FFMPEG', killed)).toBe(
			`FFMPEG names ${killed}, which does not start (SIGTERM on -version: Illegal instruction)`
		);
		// One that is not there: the spawn's own error, as before.
		expect(refusal('FFMPEG', join(work, 'no-such-ffmpeg'))).toBe(
			`FFMPEG names ${join(work, 'no-such-ffmpeg')}, which does not start (spawnSync ${join(work, 'no-such-ffmpeg')} ENOENT)`
		);
		// The system's starts.
		expect(refusal('FFPROBE', BINARIES.ffprobe ?? 'ffprobe')).toBeNull();
	});

	it('fails the lane’s clip as a file it could not read, with no part and no row, and the clip is cut once it is back', async () => {
		for (const [name, path] of [
			['FFMPEG', join(work, 'no-such-ffmpeg')],
			['FFPROBE', join(work, 'no-such-ffprobe')]
		] as const) {
			restoreBinaries();
			process.env[name] = path;
			// The same range each time: a new KEEP replaces the failed job.
			const j = await ended(askClip().id, 20_000);
			expect(j.step, name).toBe('failed');
			expect(j.why, name).toBe('file');
			// Guards that cannot fail with a binary that never started: only a cut that
			// ran writes a part or a row. They would catch a lane that wrote either before
			// or despite a failed spawn.
			expect(lanePartsLeft(), name).toEqual([]);
			expect(rows(), name).toBe(0);
		}
		restoreBinaries();
		const again = await ended(askClip().id, 60_000);
		expect(again.step, `the clip failed: ${again.why}`).toBe('made');
		expect(rows()).toBe(1);
		expect(lanePartsLeft()).toEqual([]);
	}, 120_000);

	it('refuses SAVE CLIP’s MP4 as an encoder it lacks, or a clip it cannot read, frees the slot, and makes it once both are back', async () => {
		const id = await keptClip();
		// Missing, and set but empty: spawn throws the second at once instead of emitting 'error'.
		for (const [ffmpeg, burn] of [
			[join(work, 'no-such-ffmpeg'), null],
			[join(work, 'no-such-ffmpeg'), 0],
			['', null],
			['', 0]
		] as const) {
			process.env.FFMPEG = ffmpeg;
			await expect(
				within(
					exp.makeMp4(highlight(id), burn, never()),
					`makeMp4 with burn ${burn}, FFMPEG ${ffmpeg ? 'missing' : 'empty'}`
				)
			).rejects.toMatchObject({ why: 'encoder' });
			// This one can fail: with no encoder listed, libx264 is assumed and the slot is
			// taken before the spawn fails.
			expect(exp.exportRunning()).toBeNull();
			// A guard that cannot fail with a binary that never started: only ffmpeg writes
			// the part, and makeMp4's finally removes it anyway. It would catch a part
			// written before the spawn and left behind.
			expect(partsLeft()).toEqual([]);
		}
		restoreBinaries();
		process.env.FFPROBE = join(work, 'no-such-ffprobe');
		// `within` is what catches a probe that never settles, its error and close both lost.
		await expect(
			within(exp.makeMp4(highlight(id), null, never()), 'makeMp4 with FFPROBE missing')
		).rejects.toMatchObject({ why: 'file' });
		// Guards that cannot fail with a binary that never started: the facts' probe
		// throws before makeMp4 takes its slot, so no slot and no part ever exist. They
		// would catch a makeMp4 that took its slot, or wrote its part, before the facts.
		expect(exp.exportRunning()).toBeNull();
		expect(partsLeft()).toEqual([]);
		restoreBinaries();
		const out = await within(
			exported(id, null, join(work, 'back.mp4')),
			'makeMp4 with both binaries back',
			60_000
		);
		expect(
			(probe(out, 'stream=codec_name').streams as { codec_name: string }[]).map((x) => x.codec_name)
		).toContain('h264');
		expect(partsLeft()).toEqual([]);
	}, 120_000);
});
