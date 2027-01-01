/**
 * An episode kept with no ffmpeg (src/lib/server/media/; doc/ANIME.md,
 * "Downloading", in a tab), the parts that run in Node: the playlist read, the
 * ranges asked (never more than a slice, never one with no end), the room
 * asked (twice the episode), and the MKV made by copying packets, read back.
 * Then the writer both go through, and a clip cut from a kept episode the same
 * way (doc/HIGHLIGHTS.md, "Clips"): from the key frame before MARK IN, at zero,
 * its length and its room; and one cut from a stream, read a slice at a time
 * from where its range starts. And what a kept episode holds, read with no ffmpeg
 * (`media/holds.ts`), on files ffmpeg makes here. And the turn every one of
 * those jobs takes in a tab (`media/turn.ts`): one at a time, in the order
 * asked, a failed one freeing the next.
 * The videos are the web suite's own (web/tests/video/), asked through a stand-in
 * that answers as web/engine-port.js does. Playing it is the browser suite's.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import {
	boundRange,
	bestVariant,
	likelyBytes,
	nearestVariant,
	notYet,
	readPlaylist,
	totalOf
} from '../src/lib/server/media/playlist';
import { HEAD, NoRoom, NotKeptYet, ROOM_TIMES, SLICE, keep } from '../src/lib/server/media/keep';
import { headAndBody, joinInto } from '../src/lib/server/media/write';
import {
	NoRoom as ClipNoRoom,
	NotKeptYet as ClipNotKeptYet,
	ROOM_TIMES as CLIP_ROOM_TIMES,
	clipEnd,
	cutClip,
	keyBefore
} from '../src/lib/server/media/clip';
import { keptCodecs } from '../src/lib/server/media/holds';
import { inTurn } from '../src/lib/server/media/turn';

const video = (name: string) => readFileSync(join(process.cwd(), 'web', 'tests', 'video', name));
const work = mkdtempSync(join(tmpdir(), 'tsundoku-web-media-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A `free` box of [n] bytes, which every reader of an MP4 skips: how world.ts weighs a segment. */
const free = (n: number) => {
	const b = Buffer.alloc(n);
	b.writeUInt32BE(n, 0);
	b.write('free', 4, 'latin1');
	return b;
};

/** The 360p HLS cut into an init and a file per segment, each weighed past a slice, as world.ts serves it. */
function segmented(): Map<string, Buffer> {
	const whole = video('hls-360.mp4');
	const list = video('hls-360.m3u8').toString();
	const init = /BYTERANGE="(\d+)@(\d+)"/.exec(list)!;
	const parts = [...list.matchAll(/#EXT-X-BYTERANGE:(\d+)@(\d+)/g)].map((m) => [
		Number(m[2]),
		Number(m[2]) + Number(m[1])
	]);
	const files = new Map<string, Buffer>();
	files.set('/s/init.mp4', whole.subarray(Number(init[2]), Number(init[2]) + Number(init[1])));
	parts.forEach(([a, b], i) =>
		files.set(`/s/${i}.m4s`, Buffer.concat([whole.subarray(a, b), free(SLICE + 4096)]))
	);
	files.set(
		'/s/list.m3u8',
		Buffer.from(
			[
				'#EXTM3U',
				'#EXT-X-VERSION:7',
				'#EXT-X-TARGETDURATION:6',
				'#EXT-X-MAP:URI="init.mp4"',
				...parts.flatMap((_, i) => ['#EXTINF:6.0,', `${i}.m4s`]),
				'#EXT-X-ENDLIST'
			].join('\n')
		)
	);
	return files;
}

/**
 * The server's video route as the engine port answers it: a playlist whole, a
 * file's range as a 206 with its true length, a request's end kept. Records
 * every ask, and fails one with no end or longer than a slice.
 */
function server(files: Map<string, Buffer>, { ranges = true } = {}) {
	const asked: { route: string; range: string; bytes: number }[] = [];
	const ask = async (route: string, range: string) => {
		const body = files.get(route);
		const m = /^bytes=(\d+)-(\d+)$/.exec(range);
		if (!m || Number(m[2]) - Number(m[1]) + 1 > SLICE) throw new Error(`asked ${range}`);
		if (!body) return new Response('no', { status: 404 });
		if (route.endsWith('.m3u8')) {
			asked.push({ route, range, bytes: body.length });
			return new Response(new Uint8Array(body), {
				headers: { 'content-type': 'application/vnd.apple.mpegurl' }
			});
		}
		if (!ranges) {
			asked.push({ route, range, bytes: body.length });
			return new Response(new Uint8Array(body), {
				headers: { 'content-type': 'video/mp4', 'content-length': String(body.length) }
			});
		}
		const from = Number(m[1]);
		const to = Math.min(Number(m[2]), body.length - 1);
		asked.push({ route, range, bytes: to - from + 1 });
		return new Response(new Uint8Array(body.subarray(from, to + 1)), {
			status: 206,
			headers: {
				'content-type': 'video/mp4',
				'content-range': `bytes ${from}-${to}/${body.length}`,
				'content-length': String(to - from + 1)
			}
		});
	};
	return { ask, asked };
}

/** The MKV's tracks and length, read back. */
async function readBack(path: string) {
	const input = new Input({
		source: new BufferSource(readFileSync(path)),
		formats: ALL_FORMATS
	});
	const format = (await input.getFormat()).name;
	const tracks = (await input.getTracks()).map((t) => `${t.type}:${t.codec}`);
	const seconds = await input.computeDuration();
	input.dispose();
	return { format, tracks, seconds };
}

let n = 0;
const place = () => join(work, `S01E0${++n}.mkv`);
const left = () => readdirSync(work).filter((f) => f.includes('.partial'));

describe('a playlist', () => {
	it('says what it is made of, and why it isn’t kept yet', () => {
		const media = readPlaylist(video('hls-360.m3u8').toString())!;
		expect(media).toMatchObject({ kind: 'media', map: true, key: null });
		if (media.kind !== 'media') throw new Error();
		expect(media.segments).toHaveLength(10);
		expect(media.seconds).toBeCloseTo(60, 0);
		expect(notYet(media)).toBeNull();
		// Every segment has its byte range: their sum, with no ask.
		expect(likelyBytes(media, null)).toBe(media.segments.reduce((a, s) => a + s.length!, 0));
		expect(
			likelyBytes(
				{
					...media,
					segments: [
						{ uri: 'a', length: null },
						{ uri: 'b', length: null }
					]
				},
				700
			)
		).toBe(1400);

		const ts = readPlaylist('#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST')!;
		expect(notYet(ts)).toMatch(/MPEG-TS/);
		const aes = readPlaylist(
			'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:6,\na.m4s'
		)!;
		expect(notYet(aes)).toMatch(/AES-128/);
		const none = readPlaylist(
			'#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:6,\na.m4s'
		)!;
		expect(notYet(none)).toBeNull();

		const master = readPlaylist(
			'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhigh.m3u8'
		)!;
		expect(master.kind).toBe('master');
		if (master.kind !== 'master') throw new Error();
		expect(bestVariant(master.variants)?.uri).toBe('high.m3u8');
		expect(master.variants.map((v) => v.height)).toEqual([null, 720]);
		// A clip reads the variant nearest the quality on the screen, by a computer's
		// rule (`pickVariant`): one that names no RESOLUTION reads as 0, a tie goes to
		// the first.
		expect(nearestVariant(master.variants, 1080)?.uri).toBe('high.m3u8');
		expect(nearestVariant(master.variants, 360)?.uri).toBe('low.m3u8');
		const three = readPlaylist(
			'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3,RESOLUTION=1920x1080\nfhd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\nsd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1280x720\nhd.m3u8'
		)!;
		if (three.kind !== 'master') throw new Error();
		expect(nearestVariant(three.variants, 480)?.uri).toBe('sd.m3u8');
		expect(nearestVariant(three.variants, 900)?.uri).toBe('fhd.m3u8');
		expect(nearestVariant([], 720)).toBeNull();
		expect(notYet(master)).toBeNull();
		const apart = readPlaylist(
			'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8'
		)!;
		expect(notYet(apart)).toMatch(/audio apart/);
		expect(readPlaylist('<html>')).toBeNull();
	});

	it('bounds every range to a slice', () => {
		expect(boundRange(null, 100)).toBe('bytes=0-99');
		expect(boundRange('bytes=500-', 100)).toBe('bytes=500-599');
		expect(boundRange('bytes=500-520', 100)).toBe('bytes=500-520');
		expect(boundRange('bytes=0-999', 100)).toBe('bytes=0-99');
		expect(boundRange('bytes=-200', 100)).toBe('bytes=0-99');
		expect(totalOf('bytes 0-99/4000')).toBe(4000);
		expect(totalOf(null)).toBeNull();
	});
});

describe('keeping an episode', () => {
	const yes = async () => true;

	it('keeps an HLS of fragmented MP4 segments, each past a slice, as an MKV of the same picture and sound', async () => {
		const { ask, asked } = server(segmented());
		const path = place();
		const done: number[] = [];
		const kept = await keep({
			src: '/s/list.m3u8',
			ask,
			path,
			fits: yes,
			progress: (p) => done.push(p)
		});
		expect(kept.video).toBe(true);
		expect(kept.seconds).toBeCloseTo(60, 0);
		expect(await readBack(path)).toMatchObject({
			format: 'Matroska',
			tracks: ['video:vp9', 'audio:opus']
		});
		expect(kept.bytes).toBe(readFileSync(path).length);
		// Each segment asked in slices: the padding past the first slice is asked too, never all at once.
		expect(asked.every((a) => a.bytes <= SLICE)).toBe(true);
		expect(asked.filter((a) => a.route === '/s/0.m4s').length).toBeGreaterThan(1);
		expect(done.at(-1)).toBe(1);
		expect(left()).toEqual([]);
	});

	it('keeps a plain MP4, read in slices from its first, which is asked once', async () => {
		const { ask, asked } = server(new Map([['/v.mp4', video('episode.mp4')]]));
		const path = place();
		const kept = await keep({ src: '/v.mp4', ask, path, fits: yes });
		expect(await readBack(path)).toMatchObject({ tracks: ['video:vp9', 'audio:opus'] });
		expect(kept.seconds).toBeCloseTo(60, 0);
		// The first slice, asked to know what the video is, is the one mediabunny reads.
		expect(asked.filter((a) => a.range === `bytes=0-${SLICE - 1}`)).toHaveLength(1);
	});

	it('keeps a small MP4 from a host that ignores Range, and refuses a large one before a byte', async () => {
		const small = server(new Map([['/v.mp4', video('episode.mp4')]]), { ranges: false });
		await keep({ src: '/v.mp4', ask: small.ask, path: place(), fits: yes });
		const big = Buffer.concat([video('episode.mp4'), free(32 * 1024 * 1024)]);
		const large = server(new Map([['/v.mp4', big]]), { ranges: false });
		const path = place();
		await expect(keep({ src: '/v.mp4', ask: large.ask, path, fits: yes })).rejects.toBeInstanceOf(
			NotKeptYet
		);
		expect(existsSync(path)).toBe(false);
	});

	it('asks for twice the episode’s room, and refuses one that doesn’t fit before a byte is written', async () => {
		const files = new Map([['/v.mp4', video('episode.mp4')]]);
		const { ask, asked } = server(files);
		const needs: number[] = [];
		const path = place();
		const err = await keep({
			src: '/v.mp4',
			ask,
			path,
			fits: async (need) => (needs.push(need), false)
		}).catch((e) => e);
		expect(err).toBeInstanceOf(NoRoom);
		expect(needs).toEqual([video('episode.mp4').length * ROOM_TIMES]);
		expect(asked).toHaveLength(1);
		expect(existsSync(path)).toBe(false);
		expect(left()).toEqual([]);

		// A playlist's: its segments' byte ranges, summed.
		const hls = new Map([
			['/h/hls-360.m3u8', video('hls-360.m3u8')],
			['/h/hls-360.mp4', video('hls-360.mp4')]
		]);
		const media = readPlaylist(video('hls-360.m3u8').toString())!;
		if (media.kind !== 'media') throw new Error();
		const seen: number[] = [];
		await keep({
			src: '/h/hls-360.m3u8',
			ask: server(hls).ask,
			path: place(),
			fits: async (need) => (seen.push(need), true)
		});
		expect(seen).toEqual([likelyBytes(media, null)! * ROOM_TIMES]);
	});

	it('refuses what it doesn’t keep yet, and leaves nothing of a failed one', async () => {
		const ts = new Map([['/t.m3u8', Buffer.from('#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST')]]);
		await expect(
			keep({ src: '/t.m3u8', ask: server(ts).ask, path: place(), fits: yes })
		).rejects.toBeInstanceOf(NotKeptYet);
		// A segment that isn't there, after the first.
		const files = segmented();
		files.delete('/s/4.m4s');
		const path = place();
		await expect(
			keep({ src: '/s/list.m3u8', ask: server(files).ask, path, fits: yes })
		).rejects.toThrow();
		expect(existsSync(path)).toBe(false);
		expect(left()).toEqual([]);
	});

	it('holds only the head in memory: a file longer than it is written through the body', async () => {
		const { ask } = server(new Map([['/v.mp4', video('episode.mp4')]]));
		const path = place();
		const kept = await keep({ src: '/v.mp4', ask, path, fits: yes });
		expect(kept.bytes).toBeGreaterThan(HEAD / 8);
		// The head and the body joined: what was written back into the head is there.
		const bytes = readFileSync(path);
		expect(bytes.readUInt32BE(0)).toBe(0x1a45dfa3);
		expect((await readBack(path)).seconds).toBeCloseTo(60, 0);
	});
});

describe('the writer an MKV goes through', () => {
	it('keeps the head in memory, writes the rest in order, and joins the two', async () => {
		const sink = await headAndBody(join(work, 'w.body.part'));
		const writer = sink.writable.getWriter();
		const past = new Uint8Array(HEAD + 10).fill(7);
		await writer.write({ type: 'write', data: past, position: 0 });
		// Matroska's writer going back into its header: kept in memory, not on disk.
		await writer.write({ type: 'write', data: new Uint8Array([1, 2, 3]), position: 4 });
		await writer.write({ type: 'write', data: new Uint8Array([9]), position: HEAD + 10 });
		await writer.close();
		await sink.close();
		expect(sink.size()).toBe(HEAD + 11);
		expect(readFileSync(join(work, 'w.body.part')).length).toBe(11);
		await joinInto(
			join(work, 'w.part'),
			sink.head(),
			join(work, 'w.body.part'),
			sink.size() - HEAD
		);
		const whole = readFileSync(join(work, 'w.part'));
		expect(whole.length).toBe(HEAD + 11);
		expect([...whole.subarray(3, 8)]).toEqual([7, 1, 2, 3, 7]);
		expect(whole.at(-1)).toBe(9);
		rmSync(join(work, 'w.part'));
		rmSync(join(work, 'w.body.part'));
	});

	it('refuses a write that goes back past the head', async () => {
		const sink = await headAndBody(join(work, 'x.body.part'));
		const writer = sink.writable.getWriter();
		await writer.write({ type: 'write', data: new Uint8Array(HEAD + 100), position: 0 });
		await expect(
			writer.write({ type: 'write', data: new Uint8Array(4), position: HEAD + 10 })
		).rejects.toThrow(/out of order/);
		await sink.close();
		rmSync(join(work, 'x.body.part'));
	});
});

describe('a clip cut from a kept episode', () => {
	const yes = async () => true;
	/** The web suite's MP4 and HLS, each kept as a tab keeps them: key frames every 2 s, from 0.007. */
	const kept: Record<'mp4' | 'hls', string> = { mp4: '', hls: '' };
	const keptOf = async (show: 'mp4' | 'hls') => {
		if (kept[show]) return kept[show];
		const path = place();
		if (show === 'mp4')
			await keep({
				src: '/v.mp4',
				ask: server(new Map([['/v.mp4', video('episode.mp4')]])).ask,
				path,
				fits: yes
			});
		else await keep({ src: '/s/list.m3u8', ask: server(segmented()).ask, path, fits: yes });
		return (kept[show] = path);
	};
	const clips = () => readdirSync(work).filter((f) => f.startsWith('clip-'));
	const firstPacket = async (path: string, type: 'video' | 'audio') => {
		const input = new Input({ source: new BufferSource(readFileSync(path)), formats: ALL_FORMATS });
		const track =
			type === 'video' ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack();
		const first = await new EncodedPacketSink(track!).getFirstPacket({ metadataOnly: true });
		input.dispose();
		return first!.timestamp;
	};

	it.each(['mp4', 'hls'] as const)(
		'%s: starts on the key frame before MARK IN, at zero, and lasts to MARK OUT',
		async (show) => {
			const file = await keptOf(show);
			const path = join(work, `clip-${show}.mkv.part`);
			const got = await cutClip({ file, from: 13.3, to: 21.7, path, fits: yes });
			// The key frame at or before 13.3: one each 2 s from 0.007.
			expect(got.start).toBeCloseTo(12.007, 3);
			expect((await keyBefore({ file }, 13.3)).key).toBe(got.start);
			expect(got.end).toBe(21.7);
			const back = await readBack(path);
			expect(back.tracks).toEqual(['video:vp9', 'audio:opus']);
			// Its length is the file's from the key frame, within a frame (10 fps).
			expect(Math.abs(back.seconds - (21.7 - got.start))).toBeLessThan(0.1);
			expect(await firstPacket(path, 'video')).toBe(0);
			expect(await firstPacket(path, 'audio')).toBeGreaterThanOrEqual(0);
			expect(got).toMatchObject({ codec: 'vp9', bytes: readFileSync(path).length });
			expect(got.width).toBeGreaterThan(0);
			expect(got.height).toBeGreaterThan(0);
			// Only the part asked for: the body was joined into it and is gone.
			expect(clips()).toEqual([`clip-${show}.mkv.part`]);
			rmSync(path);
		}
	);

	it('hands on where the copy has got to, in the episode’s seconds, from the key frame to MARK OUT', async () => {
		const file = await keptOf('mp4');
		const path = join(work, 'clip-progress.mkv.part');
		const heard: { done: number; at: number }[] = [];
		const got = await cutClip({
			file,
			from: 30.5,
			to: 41.7,
			path,
			fits: yes,
			progress: (done, at) => heard.push({ done, at })
		});
		expect(heard.length).toBeGreaterThan(2);
		// mediabunny counts from the trim's start, the key frame at 30.007; an episode
		// second is that plus its count, so none is before the key frame.
		expect(heard.every((h) => h.at >= got.start)).toBe(true);
		expect(heard.some((h) => h.at > 35)).toBe(true);
		expect(heard.at(-1)!.at).toBeCloseTo(41.7, 0);
		expect(heard.every((h, i) => i === 0 || h.at >= heard[i - 1].at)).toBe(true);
		rmSync(path);
	});

	it('from before the first key frame starts at the episode’s first, and ends at its end', async () => {
		const file = await keptOf('mp4');
		const path = join(work, 'clip-edges.mkv.part');
		const got = await cutClip({ file, from: 0, to: 600, path, fits: yes });
		expect(got.start).toBeLessThan(0.01);
		expect(got.end).toBeCloseTo(60, 0);
		expect((await readBack(path)).seconds).toBeCloseTo(60 - got.start, 1);
		// The end a second KEEP looks for is the cut's own, to the bit: one reading.
		const found = await keyBefore({ file }, 0);
		expect(found.key).toBe(got.start);
		expect(clipEnd(600, found.length)).toBe(got.end);
		expect(clipEnd(21.7, found.length)).toBe(21.7);
		expect(clipEnd(21.7, 0)).toBe(21.7);
		rmSync(path);
	});

	it('asks for twice the clip’s likely room, and refuses one that doesn’t fit before a byte', async () => {
		const file = await keptOf('mp4');
		const path = join(work, 'clip-room.mkv.part');
		const needs: number[] = [];
		const err = await cutClip({
			file,
			from: 30.5,
			to: 40,
			path,
			fits: async (need) => (needs.push(need), false)
		}).catch((e) => e);
		expect(err).toBeInstanceOf(ClipNoRoom);
		// The episode's bytes in the clip's share of its 60 s, twice.
		const share = (40 - 30.007) / 60;
		expect(needs).toHaveLength(1);
		expect(needs[0] / (readFileSync(file).length * share * CLIP_ROOM_TIMES)).toBeCloseTo(1, 1);
		expect(clips()).toEqual([]);
	});

	it('leaves nothing of a cut that fails', async () => {
		const path = join(work, 'clip-bad.mkv.part');
		const notVideo = join(work, 'clip-not-video.mkv');
		writeFileSync(notVideo, 'not a video');
		await expect(cutClip({ file: notVideo, from: 1, to: 3, path, fits: yes })).rejects.toThrow();
		rmSync(notVideo);
		expect(clips()).toEqual([]);
	});
});

describe('a clip cut from a stream', () => {
	const yes = async () => true;
	const clips = () => readdirSync(work).filter((f) => f.startsWith('stream-'));
	const segment = (route: string) => Number(/^\/s\/(\d+)\.m4s$/.exec(route)?.[1] ?? NaN);

	it.each(['mp4', 'hls'] as const)(
		'%s: starts on the key frame before MARK IN, as the kept one does, read a slice at a time',
		async (show) => {
			const { ask, asked } = server(
				show === 'mp4' ? new Map([['/v.mp4', video('episode.mp4')]]) : segmented()
			);
			const src = show === 'mp4' ? '/v.mp4' : '/s/list.m3u8';
			const path = join(work, `stream-${show}.mkv.part`);
			const got = await cutClip({ src, ask, height: 360, from: 13.3, to: 21.7, path, fits: yes });
			const cutAsked = asked.slice();
			// The stream's own key frame: a tab's keep moves the kept one to 12.007 (its sound's pre-skip).
			expect(got.start).toBeCloseTo(12, 3);
			expect(got.end).toBe(21.7);
			expect((await keyBefore({ src, ask, height: 360 }, 13.3)).key).toBe(got.start);
			const back = await readBack(path);
			expect(back.tracks).toEqual(['video:vp9', 'audio:opus']);
			expect(Math.abs(back.seconds - (21.7 - got.start))).toBeLessThan(0.1);
			expect(got).toMatchObject({ codec: 'vp9', bytes: readFileSync(path).length });
			// The stand-in throws on an ask past a slice; none was.
			expect(cutAsked.every((a) => a.bytes <= SLICE)).toBe(true);
			if (show === 'mp4') {
				// The first slice, asked to know what the video is, is the one mediabunny reads.
				expect(cutAsked.filter((a) => a.range === `bytes=0-${SLICE - 1}`)).toHaveLength(1);
			} else {
				// 12 to 21.7 is segments 2 and 3. mediabunny reads the first and the last for
				// where the episode starts and ends, and the one before the range for its key
				// frame, a slice each; the segments after the range are never asked.
				const read = new Set(cutAsked.map((a) => segment(a.route)));
				expect(read.has(2) && read.has(3)).toBe(true);
				expect([4, 5, 6, 7, 8].filter((i) => read.has(i))).toEqual([]);
			}
			expect(clips()).toEqual([`stream-${show}.mkv.part`]);
			rmSync(path);
		}
	);

	it('reads a master at the variant nearest the quality on the screen, where a kept episode takes the best', async () => {
		// The 360p set under /s/, and a 720p one, said to be worth more, under /h/.
		const files = segmented();
		for (const [route, body] of [...files]) files.set(route.replace(/^\/s\//, '/h/'), body);
		files.set(
			'/m.m3u8',
			Buffer.from(
				[
					'#EXTM3U',
					'#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
					's/list.m3u8',
					'#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
					'h/list.m3u8'
				].join('\n')
			)
		);
		const { ask, asked } = server(files);
		const under = (prefix: string) => asked.filter((a) => a.route.startsWith(prefix)).length;
		const path = join(work, 'stream-master.mkv.part');
		const got = await cutClip({
			src: '/m.m3u8',
			ask,
			height: 360,
			from: 13.3,
			to: 21.7,
			path,
			fits: yes
		});
		expect(got.start).toBeCloseTo(12, 3);
		expect(under('/s/')).toBeGreaterThan(0);
		expect(under('/h/')).toBe(0);
		rmSync(path);
		// The key frame a TRY AGAIN looks for is the cut's own, read on the same variant.
		asked.length = 0;
		expect((await keyBefore({ src: '/m.m3u8', ask, height: 360 }, 13.3)).key).toBe(got.start);
		expect(under('/s/')).toBeGreaterThan(0);
		expect(under('/h/')).toBe(0);
		// An episode kept is the best the host has.
		asked.length = 0;
		const kept = place();
		await keep({ src: '/m.m3u8', ask, path: kept, fits: yes });
		expect(under('/h/')).toBeGreaterThan(0);
		expect(under('/s/')).toBe(0);
		rmSync(kept);
		expect(clips()).toEqual([]);
	});

	it('asks for twice the clip’s likely room from the host’s size, and refuses before a byte', async () => {
		const bytes = video('episode.mp4');
		const { ask } = server(new Map([['/v.mp4', bytes]]));
		const needs: number[] = [];
		const path = join(work, 'stream-room.mkv.part');
		const err = await cutClip({
			src: '/v.mp4',
			ask,
			height: 360,
			from: 30.5,
			to: 40,
			path,
			fits: async (need) => (needs.push(need), false)
		}).catch((e) => e);
		expect(err).toBeInstanceOf(ClipNoRoom);
		const share = (40 - 30) / 60;
		expect(needs).toHaveLength(1);
		expect(needs[0] / (bytes.length * share * CLIP_ROOM_TIMES)).toBeCloseTo(1, 1);
		expect(clips()).toEqual([]);
	});

	it('refuses a kind no tab reads before a byte, and leaves nothing of a host that failed', async () => {
		const ts = new Map([['/t.m3u8', Buffer.from('#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST')]]);
		const path = join(work, 'stream-bad.mkv.part');
		await expect(
			cutClip({ src: '/t.m3u8', ask: server(ts).ask, height: 360, from: 1, to: 3, path, fits: yes })
		).rejects.toBeInstanceOf(ClipNotKeptYet);
		expect(clips()).toEqual([]);
		// A segment inside the range that isn't there.
		const files = segmented();
		files.delete('/s/3.m4s');
		await expect(
			cutClip({
				src: '/s/list.m3u8',
				ask: server(files).ask,
				height: 360,
				from: 13.3,
				to: 21.7,
				path,
				fits: yes
			})
		).rejects.toThrow();
		expect(clips()).toEqual([]);
	});
});

describe('what a kept episode holds, read with no ffmpeg', () => {
	/** [name] made by ffmpeg here, [args] its inputs and codecs. */
	const made = (name: string, ...args: string[]) => {
		const out = join(work, name);
		execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-threads', '4', ...args, out]);
		return out;
	};
	const picture = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=1'];
	const tone = ['-f', 'lavfi', '-i', 'sine=duration=1'];

	it('names what a tab keeps as the workstation’s answer does: its container, its picture and each sound', async () => {
		// As a tab keeps one: the web suite's MP4, copied into an MKV.
		const { ask } = server(new Map([['/v.mp4', video('episode.mp4')]]));
		const path = place();
		await keep({ src: '/v.mp4', ask, path, fits: async () => true });
		const kept = await keptCodecs(path);
		expect(kept).toMatchObject({ type: 'video/x-matroska', audio: [{ codec: 'opus' }] });
		expect(kept!.video).toMatch(/^vp09\.00\.\d\d\.08/);
		expect(kept!.audio[0].channels).toBeGreaterThan(0);
	});

	it('takes the picture’s own string from the file, and names each sound by the workstation’s table', async () => {
		const rows: [string, string[], Awaited<ReturnType<typeof keptCodecs>>][] = [
			[
				'h264-aac.mp4',
				[
					...picture,
					...tone,
					'-c:v',
					'libx264',
					'-profile:v',
					'main',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'aac',
					'-ac',
					'2'
				],
				{ type: 'video/mp4', video: 'avc1.4d400d', audio: [{ codec: 'mp4a.40.2', channels: 2 }] }
			],
			[
				'hevc-flac.mkv',
				[
					...picture,
					...tone,
					'-c:v',
					'libx265',
					'-preset',
					'ultrafast',
					'-x265-params',
					'log-level=error',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'flac'
				],
				{
					type: 'video/x-matroska',
					video: 'hev1.1.6.L60.90',
					audio: [{ codec: 'flac', channels: 1 }]
				}
			],
			[
				'h264-ac3-eac3.mkv',
				[
					...picture,
					...tone,
					...tone,
					'-map',
					'0',
					'-map',
					'1',
					'-map',
					'2',
					'-c:v',
					'libx264',
					'-profile:v',
					'high',
					'-pix_fmt',
					'yuv420p',
					'-c:a:0',
					'ac3',
					'-c:a:1',
					'eac3'
				],
				{
					type: 'video/x-matroska',
					video: 'avc1.64000d',
					audio: [
						{ codec: 'ac-3', channels: 1 },
						{ codec: 'ec-3', channels: 1 }
					]
				}
			],
			// WebM is Matroska, as the workstation's ffprobe reads it.
			[
				'vp9-opus.webm',
				[
					...picture,
					...tone,
					'-c:v',
					'libvpx-vp9',
					'-deadline',
					'realtime',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'libopus'
				],
				{
					type: 'video/x-matroska',
					video: 'vp09.00.20.08.01.02.02.02.00',
					audio: [{ codec: 'opus', channels: 1 }]
				}
			],
			// MP3, which two browsers answer differently, is not named: unknown, as on a computer.
			[
				'vp9-mp3.mkv',
				[
					...picture,
					...tone,
					'-c:v',
					'libvpx-vp9',
					'-deadline',
					'realtime',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'libmp3lame'
				],
				{
					type: 'video/x-matroska',
					video: 'vp09.00.20.08.01.02.02.02.00',
					audio: [{ codec: null, channels: 1 }]
				}
			]
		];
		for (const [name, args, want] of rows)
			expect(await keptCodecs(made(name, ...args)), name).toEqual(want);
	});

	it('knows nothing of a file it cannot read, or one with no picture, and never throws', async () => {
		const bytes = join(work, 'a-video.mkv');
		writeFileSync(bytes, 'a video');
		expect(await keptCodecs(bytes)).toBeNull();
		expect(await keptCodecs(made('sound.mka', ...tone, '-c:a', 'libopus'))).toBeNull();
		expect(await keptCodecs(join(work, 'not-there.mkv'))).toBeNull();
	});
});

describe('the media jobs’ turn', () => {
	// The turn is the module's, one per file run: the case ends with all three
	// settled, red or green.
	it('runs one job at a time in the order asked, and one that fails fails alone and frees the next', async () => {
		let open = () => {};
		const held = new Promise<void>((r) => (open = r));
		const started: string[] = [];
		let running = 0;
		let most = 0;
		const job =
			<T>(name: string, body: () => Promise<T>) =>
			() => {
				started.push(name);
				most = Math.max(most, ++running);
				return body().finally(() => void running--);
			};
		const first = inTurn(
			job('first', async () => {
				await held;
				return 'first';
			})
		);
		const second = inTurn(
			job('second', async () => {
				throw new Error('the second failed');
			})
		);
		const third = inTurn(job('third', async () => 'third'));
		const all = Promise.allSettled([first, second, third]);
		try {
			for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
			// Held: the two behind it have not started, turns of the loop later.
			expect(started).toEqual(['first']);
		} finally {
			open();
			await all;
		}
		expect(await all).toEqual([
			{ status: 'fulfilled', value: 'first' },
			{ status: 'rejected', reason: new Error('the second failed') },
			{ status: 'fulfilled', value: 'third' }
		]);
		expect(started).toEqual(['first', 'second', 'third']);
		expect(most).toBe(1);
	});
});
