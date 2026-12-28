import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import sharp from 'sharp';

/**
 * The clip lane where no ffmpeg runs (doc/HIGHLIGHTS.md, "Clips", in a tab):
 * a kept episode's packets copied from the key frame before MARK IN, the
 * row's facts from mediabunny, its subtitles as the episode's sidecars cut
 * from that key frame, its still where the worker draws frames, the room asked
 * first, and the sweep and THIS PHONE. The episode is the web suite's MP4,
 * kept as a tab keeps it (media/keep.ts): key frames each 2 s, from 0.007.
 * ffmpeg is pointed at nothing, so a step that reached for it would fail.
 */
const work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'clips-tab-db-'));
process.env.DATABASE_PATH = ':memory:';
process.env.HIGHLIGHTS_DIR = join(work, 'highlights');
process.env.FFMPEG = join(work, 'no-ffmpeg');
process.env.FFPROBE = join(work, 'no-ffprobe');

const on = vi.hoisted(() => ({
	edition: 'web' as 'self' | 'web' | 'local',
	file: null as string | null,
	room: null as { usage: number; quota: number } | null,
	/** The worker's frame: a PNG where it draws frames, none where it doesn't. */
	frame: null as Uint8Array | null
}));
vi.mock('$lib/server/edition', async (orig) => ({
	...(await orig<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
vi.mock('$lib/server/anime/streams', async (orig) => ({
	...(await orig<typeof import('$lib/server/anime/streams')>()),
	episodeFile: () => on.file
}));
vi.mock('$lib/server/media/frames', async (orig) => ({
	...(await orig<typeof import('$lib/server/media/frames')>()),
	frameAt: async () => {
		if (!on.frame) throw new Error('no VideoDecoder here');
		return on.frame;
	}
}));

const { getDb } = await import('$lib/server/db');
const clips = await import('$lib/server/highlights/clips');
const { removeHighlights } = await import('$lib/server/highlights');
const { keep } = await import('$lib/server/media/keep');
const { POST } = await import('../src/routes/api/highlights/clips/+server');

const db = () => getDb();
const area = join(work, 'highlights');
const folder = join(work, 'Show');
const episode = join(folder, 'Show - S01E07.mkv');
let entry = 0;

/** One cue a second, "line i" from i to i + 1: where a cue lands says where the cut was shifted from. */
const vtt = (name: string) =>
	`WEBVTT\n\n${Array.from({ length: 60 }, (_, i) => {
		const t = (s: number) => `00:00:${String(s).padStart(2, '0')}.000`;
		return `${t(i)} --> ${i + 1 === 60 ? '00:01:00.000' : t(i + 1)}\n${name} line ${i}`;
	}).join('\n\n')}\n`;

beforeAll(async () => {
	mkdirSync(folder, { recursive: true });
	const bytes = readFileSync(join(process.cwd(), 'web', 'tests', 'video', 'episode.mp4'));
	await keep({
		src: '/v.mp4',
		ask: async (_route, range) => {
			const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
			const from = Number(m[1]);
			const to = Math.min(Number(m[2]), bytes.length - 1);
			return new Response(new Uint8Array(bytes.subarray(from, to + 1)), {
				status: 206,
				headers: {
					'content-type': 'video/mp4',
					'content-range': `bytes ${from}-${to}/${bytes.length}`
				}
			});
		},
		path: episode,
		fits: async () => true
	});
	// As a tab keeps them (subtitleSidecar): two English, one Japanese.
	writeFileSync(join(folder, 'Show - S01E07.en.vtt'), vtt('en'));
	writeFileSync(join(folder, 'Show - S01E07.en.2.vtt'), vtt('en2'));
	writeFileSync(join(folder, 'Show - S01E07.ja.vtt'), vtt('ja'));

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
}, 60_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

beforeEach(() => {
	on.edition = 'web';
	on.file = episode;
	on.room = null;
	on.frame = null;
	vi.stubGlobal('navigator', {
		storage: { estimate: async () => on.room ?? {} }
	});
});
afterEach(() => {
	clips.forgetClips();
	db().exec(`DELETE FROM highlights`);
	rmSync(area, { recursive: true, force: true });
	vi.unstubAllGlobals();
});

const ask = (from: number, to: number) =>
	clips.keepClip({ entryId: entry, from, to, subtitle: 'EN' }, true);
const job = (id: string) => clips.clipJobs(true).find((j) => j.id === id)!;
async function finished(id: string) {
	await vi.waitFor(() => expect(['made', 'failed']).toContain(job(id).step), {
		timeout: 30_000,
		interval: 10
	});
	return job(id);
}
const row = (id: number) =>
	db().prepare(`SELECT * FROM highlights WHERE id = ?`).get(id) as Record<string, unknown>;
const rowCount = () => (db().prepare(`SELECT COUNT(*) n FROM highlights`).get() as { n: number }).n;
const inFolder = (d: 'clips' | 'stills') => {
	try {
		return readdirSync(join(area, d)).sort();
	} catch {
		return [];
	}
};
const partsLeft = () =>
	[...inFolder('clips'), ...inFolder('stills')].filter((f) => f.endsWith('.part'));

async function readBack(path: string) {
	const input = new Input({ source: new BufferSource(readFileSync(path)), formats: ALL_FORMATS });
	const video = (await input.getPrimaryVideoTrack())!;
	const first = await new EncodedPacketSink(video).getFirstPacket({ metadataOnly: true });
	const out = {
		seconds: await input.computeDuration(),
		first: first!.timestamp,
		width: video.displayWidth,
		height: video.displayHeight
	};
	input.dispose();
	return out;
}

/** A file's length as mediabunny reads it, the way the cut does. */
async function lengthOf(path: string) {
	const input = new Input({ source: new BufferSource(readFileSync(path)), formats: ALL_FORMATS });
	const seconds = await input.computeDuration();
	input.dispose();
	return seconds;
}

describe('a kept episode, in a tab', () => {
	it('is cut from the key frame before MARK IN, with no ffmpeg, and the row says so', async () => {
		const asked = ask(13.3, 21.7);
		expect(asked).toMatchObject({ from: 13.3, to: 21.7, streamed: false });
		const j = await finished(asked.id);
		expect(j.step).toBe('made');
		// The job says what the row does: the file starts on the key frame.
		expect(j.from).toBeCloseTo(12.007, 3);
		const r = row(j.highlightId!);
		expect(r).toMatchObject({
			kind: 'clip',
			copy_path: `clips/${j.highlightId}.mkv`,
			quality: 'mkv vp9 · copied'
		});
		expect(r.clip_in).toBeCloseTo(12.007, 3);
		expect(r.clip_out).toBe(21.7);
		const back = await readBack(join(area, String(r.copy_path)));
		expect(back.first).toBe(0);
		expect(Math.abs(back.seconds - (21.7 - Number(r.clip_in)))).toBeLessThan(0.1);
		expect(r).toMatchObject({ copy_width: back.width, copy_height: back.height });
		expect(r.copy_bytes).toBe(readFileSync(join(area, String(r.copy_path))).length);
		// No VideoDecoder in Node: no still, and the clip still is.
		expect(r.still_path).toBe('');
		expect(partsLeft()).toEqual([]);
	});

	it('keeps the episode’s subtitles beside it, cut and shifted from the key frame, named from the copy', async () => {
		const j = await finished(ask(13.3, 21.7).id);
		const id = j.highlightId!;
		expect(inFolder('clips')).toEqual([
			`${id}.en.2.vtt`,
			`${id}.en.vtt`,
			`${id}.ja.vtt`,
			`${id}.mkv`
		]);
		const en = readFileSync(join(area, 'clips', `${id}.en.vtt`), 'utf8');
		// Line 12 runs over the key frame (12.007) and starts the clip; line 13 is
		// 0.993 in, where the picture of second 13 is. Shifted from MARK IN it would be at 0.
		expect(en).toContain('00:00:00.000 --> 00:00:00.993\nen line 12');
		expect(en).toContain('00:00:00.993 --> 00:00:01.993\nen line 13');
		expect(en).not.toContain('en line 11');
		expect(en).not.toContain('en line 22');
		expect(readFileSync(join(area, 'clips', `${id}.en.2.vtt`), 'utf8')).toContain('en2 line 13');
		expect(readFileSync(join(area, 'clips', `${id}.ja.vtt`), 'utf8')).toContain('ja line 13');
	});

	it('takes its still from the clip’s first frame where the worker draws frames, as a WebP', async () => {
		on.frame = new Uint8Array(
			await sharp({
				create: { width: 32, height: 18, channels: 3, background: { r: 200, g: 40, b: 40 } }
			})
				.png()
				.toBuffer()
		);
		vi.stubGlobal('VideoDecoder', class {});
		vi.stubGlobal('OffscreenCanvas', class {});
		const j = await finished(ask(13.3, 21.7).id);
		const r = row(j.highlightId!);
		expect(r.still_path).toBe(`stills/${j.highlightId}.webp`);
		expect((await sharp(join(area, String(r.still_path))).metadata()).format).toBe('webp');
		expect(partsLeft()).toEqual([]);
	});

	it('asked again for the same range, is the clip already kept: one row', async () => {
		const first = await finished(ask(13.3, 21.7).id);
		const again = await finished(ask(13.3, 21.7).id);
		expect(again).toMatchObject({ step: 'made', highlightId: first.highlightId });
		expect(again.from).toBeCloseTo(12.007, 3);
		expect(rowCount()).toBe(1);
	});

	it('a MARK OUT past the episode’s end that fails after the cut keeps the range asked, and the next ask replaces it', async () => {
		const length = await lengthOf(episode);
		// A sidecar of the case's own, with a cue past the episode's end: the clip's
		// subtitles stop where its picture does, not at the MARK OUT asked.
		const fr = join(folder, 'Show - S01E07.fr.vtt');
		writeFileSync(
			fr,
			'WEBVTT\n\n00:00:55.000 --> 00:00:59.000\nfr inside\n\n00:01:02.000 --> 00:01:10.000\nfr past the end\n'
		);
		try {
			// The row is refused after the cut, so the job fails with its clamped end in hand.
			db().exec(
				`CREATE TEMP TRIGGER refuse_row BEFORE INSERT ON highlights BEGIN SELECT RAISE(ABORT, 'refused'); END`
			);
			let failed;
			try {
				failed = await finished(ask(50, 75).id);
			} finally {
				db().exec(`DROP TRIGGER IF EXISTS refuse_row`);
			}
			// TRY AGAIN posts what the job says: the range asked, not the one cut.
			expect(failed).toMatchObject({ step: 'failed', why: 'file', from: 50, to: 75 });
			expect(failed.highlightId).toBeNull();
			expect(rowCount()).toBe(0);
			expect(partsLeft()).toEqual([]);
			expect(inFolder('clips')).toEqual([]);

			const made = await finished(ask(50, 75).id);
			// The new ask of the same range replaced the failure.
			expect(clips.clipJobs(true).map((j) => j.id)).toEqual([made.id]);
			expect(made.step).toBe('made');
			const r = row(made.highlightId!);
			expect(r.clip_in).toBeCloseTo(48.007, 3);
			expect(r.clip_out).toBeCloseTo(length, 3);
			// Once the row is written, the job says what it does.
			expect(made.to).toBe(r.clip_out);
			const sub = readFileSync(join(area, 'clips', `${made.highlightId}.fr.vtt`), 'utf8');
			expect(sub).toContain('fr inside');
			expect(sub).not.toContain('fr past the end');
		} finally {
			rmSync(fr, { force: true });
		}
	});

	it('says NO ROOM before a byte where the browser’s storage would not hold twice the clip', async () => {
		on.room = { usage: 0, quota: 50_000 };
		const j = await finished(ask(13.3, 21.7).id);
		expect(j).toMatchObject({ step: 'failed', why: 'disk' });
		expect(rowCount()).toBe(0);
		expect(partsLeft()).toEqual([]);
		expect(inFolder('clips')).toEqual([]);
	});

	it('a sweep keeps a row’s copy and sidecars, and takes a part and a file no row names', async () => {
		const j = await finished(ask(13.3, 21.7).id);
		const id = j.highlightId!;
		const kept = inFolder('clips');
		writeFileSync(join(area, 'clips', 'abc.mkv.body.part'), 'x');
		writeFileSync(join(area, 'clips', 'abc.s0.vtt.part'), 'x');
		writeFileSync(join(area, 'clips', '9999.en.vtt'), 'x');
		writeFileSync(join(area, 'stills', 'abc.still.part'), 'x');
		clips.sweepClips();
		expect(inFolder('clips')).toEqual(kept);
		expect(kept).toContain(`${id}.ja.vtt`);
		expect(inFolder('stills')).toEqual([]);
	});

	it('gone for good, takes its sidecars with it', async () => {
		const j = await finished(ask(13.3, 21.7).id);
		const other = await finished(ask(41.5, 50).id);
		expect(removeHighlights([j.highlightId!])).toBe(1);
		// The other clip's files are its own: `1.` is not `12.`.
		expect(inFolder('clips').every((f) => f.startsWith(`${other.highlightId}.`))).toBe(true);
		expect(inFolder('clips')).toHaveLength(4);
		expect(existsSync(join(area, 'clips', `${j.highlightId}.en.vtt`))).toBe(false);
	});
});

describe('what a tab and THIS PHONE refuse', () => {
	const post = async (body: Record<string, unknown>) => {
		try {
			return (await POST({
				request: new Request('http://t/api/highlights/clips', {
					method: 'POST',
					body: JSON.stringify(body)
				}),
				cookies: { get: () => undefined }
			} as never)) as Response;
		} catch (e) {
			return e as { status: number };
		}
	};

	it('a tab cuts no streamed episode: the KEEP is refused, nothing queued', async () => {
		on.file = null;
		expect((await post({ entry, from: 13.3, to: 21.7 })).status).toBe(409);
		expect(() => ask(13.3, 21.7)).toThrow(clips.ClipError);
		expect(clips.clipJobs(true)).toEqual([]);
	});

	it('THIS PHONE makes none, kept or not', async () => {
		on.edition = 'local';
		expect((await post({ entry, from: 13.3, to: 21.7 })).status).toBe(501);
		expect(clips.clipJobs(true)).toEqual([]);
		expect(rowCount()).toBe(0);
	});

	it('a tab’s KEEP is taken and answered at once', async () => {
		const r = (await post({ entry, from: 13.3, to: 21.7 })) as Response;
		expect(r.status).toBe(202);
		const j = await finished(((await r.json()) as { id: string }).id);
		expect(j.step).toBe('made');
	});
});
