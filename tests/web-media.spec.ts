/**
 * An episode kept with no ffmpeg (src/lib/server/media/; doc/ANIME.md,
 * "Downloading", in a tab), the parts that run in Node: the playlist read, the
 * ranges asked (never more than a slice, never one with no end), the room
 * asked (twice the episode), and the MKV made by copying packets, read back.
 * The videos are the web suite's own (web/tests/video/), asked through a stand-in
 * that answers as web/engine-port.js does. Playing it is the browser suite's.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import {
	boundRange,
	bestVariant,
	likelyBytes,
	notYet,
	readPlaylist,
	totalOf
} from '../src/lib/server/media/playlist';
import { HEAD, NoRoom, NotKeptYet, ROOM_TIMES, SLICE, keep } from '../src/lib/server/media/keep';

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
