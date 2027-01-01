import { execFileSync } from 'node:child_process';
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
import {
	ALL_FORMATS,
	BufferSource,
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	EncodedVideoPacketSource,
	Input,
	MkvOutputFormat,
	Output
} from 'mediabunny';
import sharp from 'sharp';

/**
 * The clip lane where no ffmpeg runs (doc/HIGHLIGHTS.md, "Clips", in a tab):
 * a kept episode's packets copied from the key frame before MARK IN, the
 * row's facts from mediabunny, its subtitles as the episode's sidecars cut
 * from that key frame, its still where the worker draws frames, the room asked
 * first, and the sweep and THIS PHONE. The episode is the web suite's MP4,
 * kept as a tab keeps it (media/keep.ts): key frames each 2 s, from 0.007.
 * With none kept, the same MP4 is its stream, served as the server's media
 * route serves it (`serveMedia`), its key frames from 0.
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
	frame: null as Uint8Array | null,
	/** The episode's streams, as `episodeStreams` answers; [fresh] each time it was asked. */
	streams: null as unknown,
	fresh: [] as boolean[],
	/** What the media route serves by token: a video's bytes, or a playlist's text. */
	media: new Map<string, { type: string; body: Uint8Array }>(),
	subtitles: new Map<string, string>(),
	/** Each range the media route was asked, by token. */
	asked: [] as { token: string; range: string }[],
	/** Runs at each ask, before it is answered. */
	onAsk: null as null | (() => void),
	/** Thrown instead of an answer, by token and the ask's place (0 on): the relay failing. */
	fail: null as null | ((token: string, n: number) => Error | null),
	/** The engine client's down mark (`engineDownSince`): null while it answers. */
	downSince: null as number | null
}));
vi.mock('$lib/server/edition', async (orig) => ({
	...(await orig<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
vi.mock('$lib/server/engine/client', async (orig) => ({
	...(await orig<typeof import('$lib/server/engine/client')>()),
	// The mark clears only when a post answers, and nothing here posts: read it from the case.
	engineDownSince: () => on.downSince
}));
vi.mock('$lib/server/anime/streams', async (orig) => {
	const real = await orig<typeof import('$lib/server/anime/streams')>();
	return {
		...real,
		episodeFile: () => on.file,
		episodeStreams: async (_entry: number, _reveal: boolean, fresh = false) => {
			on.fresh.push(fresh);
			return on.streams;
		},
		// As the route answers a player: a range of a file as a 206, a playlist whole.
		serveMedia: async (token: string, range: string | null) => {
			on.asked.push({ token, range: range ?? '' });
			on.onAsk?.();
			const failed = on.fail?.(token, on.asked.length - 1);
			if (failed) throw failed;
			const f = on.media.get(token);
			if (!f) throw new real.StreamError('not found', 404);
			if (/mpegurl/.test(f.type))
				return new Response(new Uint8Array(f.body), { headers: { 'content-type': f.type } });
			const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')!;
			const from = Number(m[1]);
			const to = Math.min(Number(m[2]), f.body.length - 1);
			return new Response(new Uint8Array(f.body.subarray(from, to + 1)), {
				status: 206,
				headers: {
					'content-type': f.type,
					'content-range': `bytes ${from}-${to}/${f.body.length}`
				}
			});
		},
		serveSubtitle: async (token: string) => {
			const text = on.subtitles.get(token);
			if (text === undefined) throw new real.StreamError('not found', 404);
			return new Response(text, { headers: { 'content-type': 'text/vtt' } });
		}
	};
});
vi.mock('$lib/server/media/frames', async (orig) => ({
	...(await orig<typeof import('$lib/server/media/frames')>()),
	frameAt: async () => {
		if (!on.frame) throw new Error('no VideoDecoder here');
		return on.frame;
	}
}));

// First, so that its `serveMedia` is the mock above: the real streams module the
// mock spreads reaches anime/download.ts (through engine/backend.ts … tmdb-links.ts),
// and a module loaded inside a mock's factory is handed the real module. Loaded
// here, download.ts is mid-load when that chain comes back to it, and takes the
// mock once the factory ends. A tab's clip asks the relay through its `askRoute`.
await import('$lib/server/anime/download');
const { getDb } = await import('$lib/server/db');
const clips = await import('$lib/server/highlights/clips');
const { removeHighlights } = await import('$lib/server/highlights');
const { StreamError } = await import('$lib/server/anime/streams');
const { keep } = await import('$lib/server/media/keep');
const { inTurn } = await import('$lib/server/media/turn');
const { POST } = await import('../src/routes/api/highlights/clips/+server');
const { GET: copyRoute } = await import('../src/routes/api/highlights/[id]/[file]/+server');
const { load } = await import('../src/routes/highlights/+page.server');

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
	on.streams = null;
	on.fresh = [];
	on.media.clear();
	on.subtitles.clear();
	on.asked = [];
	on.onAsk = null;
	on.fail = null;
	on.downSince = null;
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

const ask = (from: number, to: number, o: Partial<Parameters<typeof clips.keepClip>[0]> = {}) =>
	clips.keepClip({ entryId: entry, from, to, subtitle: 'EN', ...o }, true);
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

	it('a second KEEP of the same past-end range is the clip already kept', async () => {
		const first = await finished(ask(50, 75).id);
		const again = await finished(ask(50, 75).id);
		expect(again).toMatchObject({ step: 'made', highlightId: first.highlightId });
		expect(rowCount()).toBe(1);
		// The job found kept says what its row does, as the one that cut it.
		expect(again.to).toBe(first.to);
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

describe('a streamed episode, in a tab', () => {
	const VIDEO = 'v'.repeat(32);
	const OTHER = 'o'.repeat(32);
	const EN = 'e'.repeat(32);
	const JA = 'j'.repeat(32);
	const quality = (token: string, height = 360) => ({
		label: `${height}p`,
		height,
		kind: 'file' as const,
		src: `/api/anime/media/${token}`,
		audio: [],
		subtitles: [
			{ lang: 'en', label: 'English', src: `/api/anime/subtitle/${EN}` },
			{ lang: 'ja', label: 'Japanese', src: `/api/anime/subtitle/${JA}` }
		]
	});
	const streams = (...tokens: string[]) => ({
		entryId: entry,
		servers: tokens.map((t, n) => ({ n, name: `Server ${n + 1}`, qualities: [quality(t)] })),
		intro: null,
		ending: null,
		resolvedAt: 1
	});
	const mp4 = () => ({
		type: 'video/mp4',
		body: new Uint8Array(readFileSync(join(process.cwd(), 'web', 'tests', 'video', 'episode.mp4')))
	});
	beforeEach(() => {
		on.file = null;
		on.media.set(VIDEO, mp4());
		on.subtitles.set(EN, vtt('en'));
		on.subtitles.set(JA, vtt('ja'));
		on.streams = streams(VIDEO);
	});
	/** The first slice of a video: asked once per read of what it is. */
	const heads = () => on.asked.filter((a) => a.range === `bytes=0-${2 * 1024 * 1024 - 1}`).length;

	it('is cut from the stream’s key frame before MARK IN, read a slice at a time, and the row says so', async () => {
		const seen = new Set<string>();
		on.onAsk = () => clips.clipJobs(true).forEach((j) => seen.add(j.step));
		const asked = ask(13.3, 21.7);
		expect(asked).toMatchObject({ from: 13.3, to: 21.7, streamed: true });
		const j = await finished(asked.id);
		expect(j).toMatchObject({ step: 'made', streamed: true });
		// The stream is read while it is copied: that is the fetch.
		expect([...seen]).toEqual(['fetching']);
		// The stream's own key frame: no keep moved it.
		expect(j.from).toBeCloseTo(12, 3);
		const r = row(j.highlightId!);
		expect(r).toMatchObject({ kind: 'clip', quality: 'mkv vp9 · copied', track: 'en' });
		expect(r.clip_in).toBeCloseTo(12, 3);
		expect(r.clip_out).toBe(21.7);
		const back = await readBack(join(area, String(r.copy_path)));
		expect(back.first).toBe(0);
		expect(Math.abs(back.seconds - (21.7 - Number(r.clip_in)))).toBeLessThan(0.1);
		// Each ask a bounded range of at most a slice, of the quality's own route.
		expect(on.asked.every((a) => a.token === VIDEO)).toBe(true);
		expect(
			on.asked.every((a) => {
				const m = /^bytes=(\d+)-(\d+)$/.exec(a.range);
				return !!m && Number(m[2]) - Number(m[1]) < 2 * 1024 * 1024;
			})
		).toBe(true);
		// Read once: no clip of this range was kept before, so no key frame is looked for first.
		expect(heads()).toBe(1);
		expect(on.fresh).toEqual([false]);
		expect(partsLeft()).toEqual([]);
	});

	it('keeps the stream’s subtitles beside it, cut and shifted from the key frame, named from the copy', async () => {
		const j = await finished(ask(13.3, 21.7).id);
		const id = j.highlightId!;
		expect(inFolder('clips')).toEqual([`${id}.en.vtt`, `${id}.ja.vtt`, `${id}.mkv`]);
		const en = readFileSync(join(area, 'clips', `${id}.en.vtt`), 'utf8');
		expect(en).toContain('00:00:00.000 --> 00:00:01.000\nen line 12');
		expect(en).toContain('00:00:01.000 --> 00:00:02.000\nen line 13');
		expect(en).not.toContain('en line 11');
		expect(en).not.toContain('en line 22');
		expect(readFileSync(join(area, 'clips', `${id}.ja.vtt`), 'utf8')).toContain('ja line 13');
		// A track that won't come is left out; the clip still is.
		on.subtitles.delete(JA);
		const other = await finished(ask(30.5, 33).id);
		expect(other.step).toBe('made');
		expect(inFolder('clips').filter((f) => f.startsWith(`${other.highlightId}.`))).toEqual([
			`${other.highlightId}.en.vtt`,
			`${other.highlightId}.mkv`
		]);
	});

	it('asked again for the same range, finds the clip kept from the key frame, cut once', async () => {
		const first = await finished(ask(13.3, 21.7).id);
		const read = on.asked.length;
		const again = await finished(ask(13.3, 21.7).id);
		expect(again).toMatchObject({ step: 'made', highlightId: first.highlightId });
		expect(again.from).toBeCloseTo(12, 3);
		expect(rowCount()).toBe(1);
		// Its key frame, looked for over the stream: a slice or a few, not the cut's.
		expect(on.asked.length - read).toBeGreaterThan(0);
		expect(on.asked.length - read).toBeLessThanOrEqual(read);
	});

	it('a KEEP after a kept clip that ends before its MARK IN looks for nothing: one first slice, the cut’s', async () => {
		const first = await finished(ask(13.3, 21.7).id);
		expect(first.step).toBe('made');
		const read = heads();
		const later = await finished(ask(30.5, 37).id);
		expect(later.step).toBe('made');
		expect(later.highlightId).not.toBe(first.highlightId);
		expect(heads() - read).toBe(1);
	});

	it('TRY AGAIN beside a nearby kept clip resolves the stream once, for the look and the cut', async () => {
		// A row ending at the same MARK OUT from an earlier key frame: the look for the
		// key frame runs, finds another range, and the cut follows it.
		const first = await finished(ask(5, 21.7).id);
		expect(first.step).toBe('made');
		expect(row(first.highlightId!).clip_in).toBeCloseTo(4, 3);
		on.fresh = [];
		const read = on.asked.length;
		const again = await finished(ask(13.3, 21.7, { fresh: true }).id);
		expect(again.step).toBe('made');
		expect(again.highlightId).not.toBe(first.highlightId);
		// The look ran: it read the stream before the cut did.
		expect(heads()).toBeGreaterThanOrEqual(3);
		expect(on.asked.length).toBeGreaterThan(read);
		expect(on.fresh).toEqual([true]);
		expect(rowCount()).toBe(2);
	});

	it('tries the next server when one fails, and says the stream stopped when none answers', async () => {
		on.streams = streams(OTHER, VIDEO);
		const j = await finished(ask(13.3, 21.7).id);
		expect(j.step).toBe('made');
		expect(new Set(on.asked.map((a) => a.token))).toEqual(new Set([OTHER, VIDEO]));

		on.streams = streams(OTHER);
		const failed = await finished(ask(30.5, 33).id);
		expect(failed).toMatchObject({ step: 'failed', why: 'stream', stoppedAt: 30.5 });
		on.streams = null;
		const none = await finished(ask(40.5, 43).id);
		expect(none).toMatchObject({ step: 'failed', why: 'stream', stoppedAt: 40.5 });
		expect(rowCount()).toBe(1);
		expect(partsLeft()).toEqual([]);
	});

	it('a stream of a kind no tab reads is the file’s failure, with nothing written', async () => {
		on.media.set(VIDEO, {
			type: 'application/vnd.apple.mpegurl',
			body: new TextEncoder().encode('#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST')
		});
		const j = await finished(ask(13.3, 21.7).id);
		expect(j).toMatchObject({ step: 'failed', why: 'file' });
		expect(rowCount()).toBe(0);
		expect(inFolder('clips')).toEqual([]);
	});

	it('asks the room for twice the clip’s share of the stream, and is refused before a byte', async () => {
		on.room = { usage: 0, quota: 1 };
		const j = await finished(ask(13.3, 21.7).id);
		expect(j).toMatchObject({ step: 'failed', why: 'disk' });
		expect(inFolder('clips')).toEqual([]);
		expect(rowCount()).toBe(0);
	});

	/** Segment [i]'s route token in `weighedHls`. */
	const segment = (i: number) => `s${i}`.padEnd(32, '_');
	/**
	 * The web suite's 360p HLS as VIDEO's stream, a route each segment of 6 s,
	 * each weighed past a slice with a `free` box, as world.ts serves it: many
	 * asks, where the MP4 is one. Answers how many segments it has.
	 */
	function weighedHls(): number {
		const video = (name: string) =>
			readFileSync(join(process.cwd(), 'web', 'tests', 'video', name));
		const file = video('hls-360.mp4');
		const list = video('hls-360.m3u8').toString();
		const token = (name: string) => name.padEnd(32, '_');
		const free = Buffer.alloc(2 * 1024 * 1024 + 4096);
		free.writeUInt32BE(free.length, 0);
		free.write('free', 4, 'latin1');
		const init = /BYTERANGE="(\d+)@(\d+)"/.exec(list)!;
		on.media.set(token('init'), {
			type: 'video/mp4',
			body: new Uint8Array(file.subarray(Number(init[2]), Number(init[2]) + Number(init[1])))
		});
		const segments = [...list.matchAll(/#EXT-X-BYTERANGE:(\d+)@(\d+)/g)].map((m, i) => {
			const at = Number(m[2]);
			on.media.set(segment(i), {
				type: 'video/mp4',
				body: new Uint8Array(Buffer.concat([file.subarray(at, at + Number(m[1])), free]))
			});
			return ['#EXTINF:6.0,', segment(i)];
		});
		on.media.set(VIDEO, {
			type: 'application/vnd.apple.mpegurl',
			body: new TextEncoder().encode(
				[
					'#EXTM3U',
					'#EXT-X-VERSION:7',
					'#EXT-X-TARGETDURATION:6',
					`#EXT-X-MAP:URI="${token('init')}"`,
					...segments.flat(),
					'#EXT-X-ENDLIST'
				].join('\n')
			)
		});
		return segments.length;
	}

	it('a stream that fails after its fifth slice says where it stopped, past MARK IN', async () => {
		weighedHls();
		// Segment 5 (30 to 36 s) is gone, a 404 by its route: the copy reads the segments
		// before it (2, 3 and 4 after the first and last the reading asks for first)
		// and stops there. By route, not by a count of asks: mediabunny reads ahead.
		on.media.delete(segment(5));
		const j = await finished(ask(13.3, 45, { subtitle: null }).id);
		expect(j).toMatchObject({ step: 'failed', why: 'stream' });
		expect(on.asked.map((a) => a.token)).toContain(segment(5));
		// Past segment 4's start, no later than the gone segment's end: measured 28.9.
		expect(j.stoppedAt).toBeGreaterThan(24);
		expect(j.stoppedAt).toBeLessThanOrEqual(36);
		expect(rowCount()).toBe(0);
		expect(partsLeft()).toEqual([]);
	});

	it('the engine down: one server tried, and the clip fails as the engine’s', async () => {
		on.streams = streams(OTHER, VIDEO);
		// What the relay throws for an `EngineError` out of the engine (`serveMedia`),
		// with the client's mark standing, as a refused connection leaves it.
		on.downSince = Date.now();
		on.fail = (token) =>
			token === OTHER ? new StreamError('The engine is not answering', 503) : null;
		const j = await finished(ask(13.3, 21.7).id);
		expect(j).toMatchObject({ step: 'failed', why: 'down', stoppedAt: null });
		expect(on.asked.length).toBeGreaterThan(0);
		expect(on.asked.every((a) => a.token === OTHER)).toBe(true);
		expect(rowCount()).toBe(0);
		expect(partsLeft()).toEqual([]);
	});

	it('a 503 with no down mark is the stream’s, a slow source: the next server is tried', async () => {
		on.streams = streams(OTHER, VIDEO);
		// The client's 60 s timeout is an `EngineError` too, and sets no mark.
		on.fail = (token) =>
			token === OTHER ? new StreamError('The source took longer than 60 s to answer', 503) : null;
		const j = await finished(ask(13.3, 21.7).id);
		expect(j.step).toBe('made');
		expect(new Set(on.asked.map((a) => a.token))).toEqual(new Set([OTHER, VIDEO]));
	});

	it('an engine that dies mid-cut fails as the engine’s, with no other server tried', async () => {
		weighedHls();
		on.streams = streams(VIDEO, OTHER);
		// The copy is under way when the relay starts to fail: from the seventh ask on,
		// the engine refuses, and the client marks it down as it does.
		on.fail = (_token, n) => {
			if (n < 6) return null;
			on.downSince ??= Date.now();
			return new StreamError('The engine is not answering', 503);
		};
		const j = await finished(ask(13.3, 45, { subtitle: null }).id);
		expect(j).toMatchObject({ step: 'failed', why: 'down', stoppedAt: null });
		expect(on.asked.length).toBeGreaterThan(6);
		expect(on.asked.some((a) => a.token === OTHER)).toBe(false);
		expect(rowCount()).toBe(0);
		expect(partsLeft()).toEqual([]);
	});

	it('✕ stops the reading at the next ask: no row, no part', async () => {
		weighedHls();
		const once = await finished(ask(13.3, 21.7).id);
		expect(once.step).toBe('made');
		const all = on.asked.length;
		expect(all).toBeGreaterThan(4);

		on.asked = [];
		let id = '';
		on.onAsk = () => {
			if (on.asked.length === 3) expect(clips.dropClip(id, true)).toBe(true);
		};
		id = ask(30.5, 37).id;
		await vi.waitFor(() => expect(on.asked.length).toBeGreaterThanOrEqual(3), {
			timeout: 5_000,
			interval: 10
		});
		// The copy runs in the media jobs' turn: the next turn is once it is over.
		await inTurn(async () => {});
		expect(on.asked).toHaveLength(3);
		expect(rowCount()).toBe(1);
		expect(partsLeft()).toEqual([]);
		// And the lane is free: the next KEEP is made.
		on.onAsk = null;
		expect((await finished(ask(40.5, 43).id)).step).toBe('made');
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

	it('a tab’s KEEP of a streamed episode is taken as one', async () => {
		on.file = null;
		const r = (await post({ entry, from: 13.3, to: 21.7 })) as Response;
		expect(r.status).toBe(202);
		expect(await r.json()).toMatchObject({ streamed: true, step: 'waiting' });
		expect(clips.clipJobs(true)).toHaveLength(1);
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

const SIZE = 5 * 1024 * 1024;
/** A clip row naming a file of the case's own: the route never reads what is inside. */
function clipRow(o: { copy?: string; still?: string; hidden?: 0 | 1; size?: number } = {}) {
	const id = Number(
		db()
			.prepare(
				`INSERT INTO highlights (kind, series_id, entry_id, series_title, series_kind, made_at, hidden)
				VALUES ('clip', 1, ?, 'Toudai no Mukou', 'anime', 1, ?)`
			)
			.run(entry, o.hidden ?? 0).lastInsertRowid
	);
	const copy = o.copy ?? `clips/${id}.mkv`;
	const still = o.still ?? '';
	db()
		.prepare(`UPDATE highlights SET copy_path = ?, still_path = ? WHERE id = ?`)
		.run(copy, still, id);
	const bytes = new Uint8Array(o.size ?? SIZE).map((_, i) => (i * 7 + (i >> 8)) & 0xff);
	for (const rel of [copy, still].filter(Boolean)) {
		mkdirSync(join(area, rel.split('/')[0]), { recursive: true });
		writeFileSync(join(area, rel), bytes);
	}
	return { id, bytes };
}
async function get(id: number, file: string, range?: string, query = '') {
	const url = new URL(`http://t/api/highlights/${id}/${file}${query}`);
	try {
		return (await copyRoute({
			params: { id: String(id), file },
			cookies: { get: () => undefined },
			url,
			request: new Request(url, { headers: range ? { range } : {} })
		} as never)) as Response;
	} catch (e) {
		return e as { status: number; headers?: undefined };
	}
}
const body = async (r: Response) => Buffer.from(await r.arrayBuffer());
/** Byte for byte, without a 5 MB element-wise diff. */
const same = (got: Buffer, want: Uint8Array) => expect(got.equals(want)).toBe(true);

describe('the copy route', () => {
	/** The slice a relayed answer holds at most: the route's own, as web/engine-port.js' VIDEO_SLICE. */
	const SLICE = 2 * 1024 * 1024;
	it('answers a bounded range with its bytes, 206, in every edition', async () => {
		const { id, bytes } = clipRow();
		for (const edition of ['self', 'web', 'local'] as const) {
			on.edition = edition;
			const r = (await get(id, 'copy', 'bytes=10-19')) as Response;
			expect(r.status).toBe(206);
			expect(r.headers.get('content-range')).toBe(`bytes 10-19/${SIZE}`);
			expect(r.headers.get('content-length')).toBe('10');
			expect(r.headers.get('accept-ranges')).toBe('bytes');
			expect(r.headers.get('content-type')).toBe('video/x-matroska');
			expect(r.headers.get('cache-control')).toBe('private, no-cache');
			same(await body(r), bytes.subarray(10, 20));
		}
	});

	it('answers a suffix range with the last bytes, a slice or not', async () => {
		const { id, bytes } = clipRow();
		for (const edition of ['self', 'web'] as const) {
			on.edition = edition;
			const r = (await get(id, 'copy', 'bytes=-100')) as Response;
			expect(r.status).toBe(206);
			expect(r.headers.get('content-range')).toBe(`bytes ${SIZE - 100}-${SIZE - 1}/${SIZE}`);
			same(await body(r), bytes.subarray(SIZE - 100));
		}
	});

	it('runs an open range to the end on a computer, whose stream waits for its reader', async () => {
		on.edition = 'self';
		const { id, bytes } = clipRow();
		const r = (await get(id, 'copy', 'bytes=1000-')) as Response;
		expect(r.status).toBe(206);
		expect(r.headers.get('content-range')).toBe(`bytes 1000-${SIZE - 1}/${SIZE}`);
		expect(r.headers.get('content-length')).toBe(String(SIZE - 1000));
		same(await body(r), bytes.subarray(1000));
	});

	it('answers an open range with one slice where a tab relays it, the web edition’s and THIS PHONE’s', async () => {
		const { id, bytes } = clipRow();
		for (const edition of ['web', 'local'] as const) {
			on.edition = edition;
			const r = (await get(id, 'copy', 'bytes=1000-')) as Response;
			expect(r.status).toBe(206);
			// The file's true length, so the browser asks again from where the slice ended.
			expect(r.headers.get('content-range')).toBe(`bytes 1000-${1000 + SLICE - 1}/${SIZE}`);
			expect(r.headers.get('content-length')).toBe(String(SLICE));
			expect(r.headers.get('cache-control')).toBe('private, no-cache');
			same(await body(r), bytes.subarray(1000, 1000 + SLICE));
			// The last slice is what is left.
			const last = (await get(id, 'copy', `bytes=${SIZE - 10}-`)) as Response;
			expect(last.headers.get('content-range')).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
			same(await body(last), bytes.subarray(SIZE - 10));
		}
	});

	it('answers 416 at the size, and the whole file with no range or with several', async () => {
		const { id, bytes } = clipRow();
		for (const edition of ['self', 'web'] as const) {
			on.edition = edition;
			const past = (await get(id, 'copy', `bytes=${SIZE}-`)) as Response;
			expect(past.status).toBe(416);
			expect(past.headers.get('content-range')).toBe(`bytes */${SIZE}`);
			expect(past.headers.get('cache-control')).toBe('private, no-cache');
			for (const range of [undefined, 'bytes=0-9,20-29']) {
				const whole = (await get(id, 'copy', range)) as Response;
				expect(whole.status).toBe(200);
				expect(whole.headers.get('content-length')).toBe(String(SIZE));
				expect(whole.headers.get('accept-ranges')).toBe('bytes');
				expect(whole.headers.get('cache-control')).toBe('private, no-cache');
				same(await body(whole), bytes);
			}
		}
	});

	it('keeps SAVE CLIP’s name on a range, and a hidden clip is the same 404 with a range', async () => {
		on.edition = 'web';
		const { id } = clipRow();
		const saved = (await get(id, 'copy', 'bytes=0-', '?save=1')) as Response;
		expect(saved.status).toBe(206);
		expect(saved.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.mkv"$/);
		const hidden = clipRow({ hidden: 1 });
		expect((await get(hidden.id, 'copy', 'bytes=0-')).status).toBe(404);
	});

	it('answers a still whole, with no ranges, as before', async () => {
		on.edition = 'web';
		const { id, bytes } = clipRow({ still: 'stills/x.webp', size: 3000 });
		const r = (await get(id, 'still', 'bytes=10-19')) as Response;
		expect(r.status).toBe(200);
		expect(r.headers.get('accept-ranges')).toBeNull();
		expect(r.headers.get('content-type')).toBe('image/webp');
		same(await body(r), bytes);
	});
});

describe('a tab’s clip’s subtitles', () => {
	const keepWith = (from: number, to: number, subtitle: string | null) =>
		clips.keepClip({ entryId: entry, from, to, subtitle }, true);
	type Listed = { subtitles: { n: number; lang: string; label: string; default: boolean }[] };
	const listed = async (id: number) =>
		(
			(await load({
				url: new URL(`http://t/highlights?open=${id}`),
				cookies: { get: () => undefined }
			} as never)) as unknown as Listed
		).subtitles;

	it('keeps the subtitle showing at KEEP as its sidecar’s language, or none', async () => {
		const asked: [number, number, string | null, string | null][] = [
			[13.3, 21.7, 'EN', 'en'],
			[23.3, 25.7, 'JA', 'ja'],
			[27.3, 29.7, 'en', 'en'],
			[31.3, 33.7, null, null],
			// A language the episode has no sidecar of is no default.
			[35.3, 37.7, 'FR', null]
		];
		for (const [from, to, subtitle, track] of asked) {
			const j = await finished(keepWith(from, to, subtitle).id);
			expect(j.step).toBe('made');
			expect(row(j.highlightId!).track).toBe(track);
		}
	});

	it('serves each sidecar by its place, byte for byte, as WebVTT, and 404s what it has not', async () => {
		const j = await finished(keepWith(13.3, 21.7, 'EN').id);
		const id = j.highlightId!;
		for (const [n, name] of ['en', 'ja', 'en.2'].entries()) {
			const r = (await get(id, `subtitle-${n}`)) as Response;
			expect(r.status).toBe(200);
			expect(r.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
			expect(r.headers.get('cache-control')).toBe('private, no-cache');
			same(await body(r), readFileSync(join(area, 'clips', `${id}.${name}.vtt`)));
		}
		for (const file of ['subtitle-3', 'subtitle-', 'subtitle-1x', 'subtitle-01', 'subtitles-0'])
			expect((await get(id, file)).status).toBe(404);
		// A clip with none, and a hidden one without reveal.
		expect((await get(clipRow({ size: 10 }).id, 'subtitle-0')).status).toBe(404);
		db().prepare(`UPDATE highlights SET hidden = 1 WHERE id = ?`).run(id);
		expect((await get(id, 'subtitle-0')).status).toBe(404);
	});

	it('serves no sidecar of a page, even one named as a clip’s would be', async () => {
		const page = Number(
			db()
				.prepare(
					`INSERT INTO highlights (kind, series_id, entry_id, series_title, series_kind, made_at, copy_path)
					VALUES ('page', 1, ?, 'Toudai no Mukou', 'anime', 1, 'pages/1.webp')`
				)
				.run(entry).lastInsertRowid
		);
		mkdirSync(join(area, 'pages'), { recursive: true });
		writeFileSync(join(area, 'pages', '1.webp'), 'x');
		writeFileSync(join(area, 'pages', '1.en.vtt'), 'WEBVTT\n');
		writeFileSync(join(area, 'pages', '1.webp.en.vtt'), 'WEBVTT\n');
		expect((await get(page, 'subtitle-0')).status).toBe(404);
	});

	it('lists the open clip’s subtitles from its folder, the one showing at KEEP the default', async () => {
		const en = await finished(keepWith(13.3, 21.7, 'EN').id);
		expect(await listed(en.highlightId!)).toEqual([
			{ n: 0, lang: 'en', label: 'EN', default: true },
			{ n: 1, lang: 'ja', label: 'JA', default: false },
			{ n: 2, lang: 'en', label: 'EN-2', default: false }
		]);
		// The rule, not the first: JA is second in the folder's order.
		const ja = await finished(keepWith(23.3, 25.7, 'JA').id);
		expect((await listed(ja.highlightId!)).map((t) => t.default)).toEqual([false, true, false]);
		// None showing at KEEP, and a clip made before the column was written: no default.
		const none = await finished(keepWith(27.3, 29.7, null).id);
		expect((await listed(none.highlightId!)).some((t) => t.default)).toBe(false);
		expect(await listed(clipRow({ size: 10 }).id)).toEqual([]);
	});

	/**
	 * A saved MKV's streams as ffprobe reads them, by its name on the PATH: the
	 * app's `FFPROBE` points at nothing here, and mediabunny reads no subtitle back.
	 */
	const streamsOf = (path: string) =>
		JSON.parse(
			execFileSync(
				'ffprobe',
				[
					...['-v', 'error', '-show_entries'],
					'stream=codec_type,codec_name:stream_disposition=default:stream_tags=language,title',
					...['-of', 'json', path]
				],
				{ stdio: ['ignore', 'pipe', 'ignore'] }
			).toString()
		).streams as {
			codec_type: string;
			codec_name: string;
			disposition: { default: number };
			tags?: { language?: string; title?: string };
		}[];
	const subtitlesOf = (path: string) => streamsOf(path).filter((s) => s.codec_type === 'subtitle');
	/** SAVE CLIP's answer for [id], its body kept at a file of its own. */
	async function saved(id: number) {
		const r = (await get(id, 'copy', undefined, '?save=1')) as Response;
		const bytes = await body(r);
		const path = join(work, `saved-${id}.mkv`);
		writeFileSync(path, bytes);
		return { r, bytes, path };
	}

	it('SAVE CLIP hands over the MKV with its sidecars inside, the one showing at KEEP the only default', async () => {
		const j = await finished(keepWith(13.3, 21.7, 'EN').id);
		const id = j.highlightId!;
		const kept = join(area, String(row(id).copy_path));
		const before = inFolder('clips');
		const { r, bytes, path } = await saved(id);
		expect(r.status).toBe(200);
		expect(r.headers.get('content-type')).toBe('video/x-matroska');
		expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.mkv"$/);
		expect(r.headers.get('cache-control')).toBe('private, no-cache');
		// Made whole: its length, and no ranges, since one of it is not one of the kept file.
		expect(r.headers.get('content-length')).toBe(String(bytes.length));
		expect(r.headers.get('accept-ranges')).toBeNull();
		expect(bytes.length).toBeGreaterThan(readFileSync(kept).length);
		// The picture and the sound as kept, the sound's default with them, then the
		// sidecars in the order kept: EN, JA, EN-2.
		const all = streamsOf(path);
		const keptStreams = streamsOf(kept);
		expect(all.slice(0, keptStreams.length)).toEqual(keptStreams);
		expect(all.map((s) => s.codec_type)).toEqual([
			...keptStreams.map((s) => s.codec_type),
			'subtitle',
			'subtitle',
			'subtitle'
		]);
		const subs = subtitlesOf(path);
		// SubRip, which ffmpeg and every player built on it read: not mediabunny's WebVTT.
		expect(subs.map((s) => s.codec_name)).toEqual(['subrip', 'subrip', 'subrip']);
		expect(subs.map((s) => s.tags?.language)).toEqual(['eng', 'jpn', 'eng']);
		expect(subs.map((s) => s.tags?.title)).toEqual(['EN', 'JA', 'EN-2']);
		expect(subs.map((s) => s.disposition.default)).toEqual([1, 0, 0]);
		// Each track holds its sidecar's cues, shifted from the key frame as they were kept.
		const cues = (n: number) =>
			execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', `0:s:${n}`, '-f', 'webvtt', '-'], {
				stdio: ['ignore', 'pipe', 'ignore']
			}).toString();
		expect(cues(0)).toMatch(/00:00(:00)?\.993 --> 00:0(0:0)?1\.993\nen line 13/);
		expect(cues(1)).toContain('ja line 13');
		expect(cues(2)).toContain('en2 line 13');
		// The sidecars stay the kept form, and nothing of the making is left.
		await vi.waitFor(() => expect(inFolder('clips')).toEqual(before));
		expect(partsLeft()).toEqual([]);
	});

	it('SAVE CLIP of a clip kept with no subtitle showing has no default track', async () => {
		const j = await finished(keepWith(27.3, 29.7, null).id);
		const { path } = await saved(j.highlightId!);
		const subs = subtitlesOf(path);
		expect(subs).toHaveLength(3);
		expect(subs.map((s) => s.disposition.default)).toEqual([0, 0, 0]);
		await vi.waitFor(() => expect(partsLeft()).toEqual([]));
	});

	it('SAVE CLIP of a clip with no sidecars is its kept file, byte for byte', async () => {
		for (const edition of ['web', 'local'] as const) {
			on.edition = edition;
			const { id, bytes } = clipRow({ size: 4096 });
			const { r, bytes: got } = await saved(id);
			expect(r.status).toBe(200);
			expect(r.headers.get('accept-ranges')).toBe('bytes');
			expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.mkv"$/);
			same(got, bytes);
		}
	});

	it('copies the kept episode’s audio as it is, its default included', async () => {
		const j = await finished(keepWith(13.3, 21.7, 'EN').id);
		const tracks = async (path: string) => {
			const input = new Input({
				source: new BufferSource(readFileSync(path)),
				formats: ALL_FORMATS
			});
			const out = [];
			for (const t of await input.getAudioTracks())
				out.push({ lang: await t.getLanguageCode(), ...(await t.getDisposition()) });
			input.dispose();
			return out;
		};
		const kept = await tracks(episode);
		const clip = await tracks(join(area, String(row(j.highlightId!).copy_path)));
		expect(kept.length).toBeGreaterThan(0);
		expect(clip).toEqual(kept);
	});

	it('keeps which of two sounds is the default, the second here, as the episode has it', async () => {
		// The web suite's episode has one sound, so the default cannot tell a copy from a
		// rule: an episode of its own with the same sound twice, the second the default.
		const two = join(folder, 'Two - S01E01.mkv');
		const input = new Input({
			source: new BufferSource(readFileSync(episode)),
			formats: ALL_FORMATS
		});
		const video = (await input.getPrimaryVideoTrack())!;
		const sound = (await input.getPrimaryAudioTrack())!;
		const output = new Output({ format: new MkvOutputFormat(), target: new BufferTarget() });
		const v = new EncodedVideoPacketSource(video.codec!);
		const a = [
			new EncodedAudioPacketSource(sound.codec!),
			new EncodedAudioPacketSource(sound.codec!)
		];
		output.addVideoTrack(v);
		output.addAudioTrack(a[0], { languageCode: 'eng', disposition: { default: false } });
		output.addAudioTrack(a[1], { languageCode: 'jpn', disposition: { default: true } });
		await output.start();
		const videoConfig = (await video.getDecoderConfig())!;
		let first = true;
		for await (const p of new EncodedPacketSink(video).packets()) {
			await v.add(p, first ? { decoderConfig: videoConfig } : undefined);
			first = false;
		}
		const soundConfig = (await sound.getDecoderConfig())!;
		for (const source of a) {
			let first = true;
			for await (const p of new EncodedPacketSink(sound).packets()) {
				await source.add(p, first ? { decoderConfig: soundConfig } : undefined);
				first = false;
			}
		}
		await output.finalize();
		input.dispose();
		writeFileSync(two, new Uint8Array((output.target as BufferTarget).buffer!));
		try {
			on.file = two;
			const j = await finished(keepWith(13.3, 21.7, null).id);
			expect(j.step).toBe('made');
			const of = async (path: string) => {
				const i = new Input({ source: new BufferSource(readFileSync(path)), formats: ALL_FORMATS });
				const out = [];
				for (const t of await i.getAudioTracks())
					out.push([await t.getLanguageCode(), (await t.getDisposition()).default]);
				i.dispose();
				return out;
			};
			expect(await of(two)).toEqual([
				['eng', false],
				['jpn', true]
			]);
			expect(await of(join(area, String(row(j.highlightId!).copy_path)))).toEqual(await of(two));
		} finally {
			rmSync(two, { force: true });
		}
	});
});
