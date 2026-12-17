import { describe, expect, it } from 'vitest';
import { decodeHead, encodeAnswer, encodeHead } from '../../web/engine-frame.js';
import { ENGINE_ORIGIN, VIDEO_SLICE, enginePort } from '../../web/engine-port.js';
import { engineProfile } from '../../web/engine-profile.js';
import {
	DOWNLOAD_HEADER,
	DOWNLOAD_PASSES,
	engineQueue,
	isMedia,
	unmarked
} from '../../web/engine-queue.js';

/** A request frame as web/engine-frame.js writes one. */
const frame = (path: string) => `GET\nhttp://engine.tsundoku.invalid${path}\nAccept: */*`;

/** A fake Java: records when each call starts and ends, and fails on /boom. */
function fakeJava() {
	const log: string[] = [];
	let inside = 0;
	let most = 0;
	const release: (() => void)[] = [];
	const handle = async (head: string) => {
		const path = new URL(head.split('\n')[1]).pathname;
		inside++;
		most = Math.max(most, inside);
		log.push(`start ${path}`);
		await new Promise<void>((r) => release.push(r));
		inside--;
		log.push(`end ${path}`);
		if (path === '/boom') throw new Error('kaboom');
		return `200 ${path}`;
	};
	/** Lets the running call finish, then lets the queue start the next. */
	const step = async () => {
		release.shift()?.();
		for (let i = 0; i < 5; i++) await Promise.resolve();
	};
	return { handle, log, step, most: () => most };
}

describe('the engine queue', () => {
	it('tells media from pages by the frame’s path', () => {
		expect(isMedia(frame('/image/abc'))).toBe(true);
		expect(isMedia(frame('/video/v?range=1'))).toBe(true);
		expect(isMedia(frame('/dalvik'))).toBe(false);
		expect(isMedia('GET\n/image/relative')).toBe(true);
		expect(isMedia('')).toBe(false);
	});

	// CheerpJ refuses a second call into Java while one runs: "Java code still
	// running, check for a missing 'await'".
	it('runs one call at a time, pages before the covers already waiting', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		const answers = [
			call(frame('/image/1'), ''),
			call(frame('/image/2'), ''),
			call(frame('/image/3'), ''),
			call(frame('/dalvik'), '')
		];
		for (let i = 0; i < 4; i++) await java.step();
		expect(await Promise.all(answers)).toEqual([
			'200 /image/1',
			'200 /image/2',
			'200 /image/3',
			'200 /dalvik'
		]);
		expect(java.most()).toBe(1);
		// The first cover was already running; the page jumps the two waiting.
		expect(java.log).toEqual([
			'start /image/1',
			'end /image/1',
			'start /dalvik',
			'end /dalvik',
			'start /image/2',
			'end /image/2',
			'start /image/3',
			'end /image/3'
		]);
	});

	it('runs the newest of a video’s waiting slices first, and a page before any', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		for (const path of ['/video/1', '/video/2', '/video/3', '/dalvik']) void call(frame(path), '');
		for (let i = 0; i < 4; i++) await java.step();
		expect(java.log.filter((l) => l.startsWith('start'))).toEqual([
			'start /video/1',
			'start /dalvik',
			'start /video/3',
			'start /video/2'
		]);
	});

	/**
	 * Streams as web/engine-port.js makes them (inSlices): a segment's next slice
	 * is asked only when its last one has been answered. Java answers a part
	 * of a file with its Content-Range, one step a call.
	 */
	function streams() {
		const log: string[] = [];
		const release: (() => void)[] = [];
		const call = engineQueue(async (head: string) => {
			const { url, headers } = decodeHead(head);
			const range = headers.find(([k]) => k === 'range')?.[1] ?? '';
			const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
			log.push(`${url.split('/').pop()}${range && `@${from}`}`);
			await new Promise<void>((r) => release.push(r));
			const total = Number(new URLSearchParams(url.split('?')[1]).get('of') ?? 10_000);
			if (!range) return encodeAnswer(200, [], new Uint8Array());
			const end = Math.min(Number(to), total - 1);
			return encodeAnswer(
				206,
				[['Content-Range', `bytes ${from}-${end}/${total}`]],
				new Uint8Array()
			);
		});
		const ask = (name: string, from: number, to: number) =>
			call(encodeHead('GET', `/video/${name}`, [['range', `bytes=${from}-${to}`]]), '');
		return {
			log,
			ask,
			/** A segment of `slices`, each asked as the last one lands. */
			async segment(name: string, slices: number, from = 0) {
				for (let i = 0; i < slices; i++) await ask(name, from + i * 10, from + i * 10 + 9);
			},
			plain: (name: string) => call(encodeHead('GET', `/video/${name}`, []), ''),
			async step(times = 1) {
				for (let i = 0; i < times; i++) {
					release.shift()?.();
					await new Promise((r) => setTimeout(r));
				}
			}
		};
	}

	it('after a seek, the segment wanted goes before the next slice of the one it left', async () => {
		const s = streams();
		void s.segment('old', 3);
		await s.step(0);
		// The seek: the new segment, and the separate audio, one after another.
		void s.segment('video', 3);
		void (async () => {
			for (let n = 1; n <= 6; n++) await s.segment(`audio${n}`, 1);
		})();
		await s.step(14);
		expect(s.log).toHaveLength(12);
		const at = (call: string) => s.log.indexOf(call);
		expect(at('video@0')).toBeLessThan(at('old@10'));
		expect(at('video@20')).toBeLessThan(at('old@10'));
		// Both of what plays keep moving: neither has two turns in a row while the other waits.
		expect(s.log.slice(0, 7)).toEqual([
			'old@0',
			'audio1@0',
			'video@0',
			'audio2@0',
			'video@10',
			'audio3@0',
			'video@20'
		]);
		// And the old one still ends.
		expect(at('old@20')).toBeGreaterThan(0);
	});

	it('a seek in one file goes before the waiting next slice of the old place, and the slice after it keeps that rank', async () => {
		const s = streams();
		void s.ask('film.mp4', 0, 9);
		await s.step();
		void s.plain('running.vtt');
		void s.plain('a.vtt');
		void s.plain('b.vtt');
		// The seek, and then the old place going on: queued last, and wanted least.
		void s.ask('film.mp4', 500, 509).then(() => s.ask('film.mp4', 510, 519));
		void s.ask('film.mp4', 10, 19);
		await s.step(6);
		expect(s.log).toEqual([
			'film.mp4@0',
			'running.vtt',
			'film.mp4@500',
			'b.vtt',
			'film.mp4@510',
			'a.vtt',
			'film.mp4@10'
		]);
	});

	it('two places of one file are two streams: the old one’s next slice is not a new start', async () => {
		// `#EXT-X-BYTERANGE`: every segment of an episode at one address.
		const s = streams();
		void s.segment('all.mp4', 3);
		void s.segment('all.mp4', 3, 500);
		void s.segment('audio', 4, 100);
		await s.step(10);
		expect(s.log.indexOf('all.mp4@520')).toBeLessThan(s.log.indexOf('all.mp4@10'));
		expect(s.log).toHaveLength(10);
	});

	it('nothing goes on from a file’s last byte: a range there is a new start', async () => {
		const s = streams();
		void s.ask('a.ts?of=25', 0, 99);
		await s.step();
		void s.ask('run', 0, 9);
		void s.ask('b.ts', 0, 9);
		void s.ask('a.ts?of=25', 25, 34);
		await s.step(3);
		expect(s.log).toEqual(['a.ts?of=25@0', 'run@0', 'a.ts?of=25@25', 'b.ts@0']);
	});

	it('a host that sends less than was asked is gone on from where it stopped', async () => {
		const call: string[] = [];
		const asked: (() => void)[] = [];
		const run = engineQueue(async (head: string) => {
			const { url, headers } = decodeHead(head);
			call.push(`${url} ${headers[0]?.[1] ?? ''}`.trim());
			await new Promise<void>((r) => asked.push(r));
			return encodeAnswer(206, [['Content-Range', 'bytes 0-4/99']], new Uint8Array());
		});
		const step = async () => {
			asked.shift()?.();
			await new Promise((r) => setTimeout(r));
		};
		const ask = (path: string, range?: string) =>
			void run(encodeHead('GET', path, range ? [['range', range]] : []), '');
		ask('/video/a.ts', 'bytes=0-9');
		await step();
		ask('/video/run');
		ask('/video/new');
		ask('/video/a.ts', 'bytes=5-14');
		await step();
		await step();
		expect(call.slice(2)).toEqual(['/video/new', '/video/a.ts bytes=5-14']);
	});

	it('an end is forgotten after a few answers, so a seek back to it is a new start', async () => {
		const s = streams();
		void s.ask('film.mp4', 0, 9);
		await s.step();
		for (let n = 0; n < 4; n++) {
			void s.ask(`other${n}`, 0, 9);
			await s.step();
		}
		void s.ask('running', 0, 9);
		void s.ask('left', 0, 9);
		void s.ask('film.mp4', 10, 19);
		await s.step(3);
		expect(s.log.slice(-3)).toEqual(['running@0', 'film.mp4@10', 'left@0']);
	});

	it('the same through the real port: a seek with separate audio, the old segment read to its end', async () => {
		const SEGMENT = VIDEO_SLICE * 2 + 1000;
		const log: string[] = [];
		let asked = 0;
		let seek = () => {};
		const waiting = new Promise<void>((r) => (seek = r));
		const { port1, port2 } = new MessageChannel();
		const call = engineQueue(async (head: string) => {
			const { url, headers } = decodeHead(head);
			const range = headers.find(([k]) => k === 'range')![1];
			const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range)!.map(Number);
			log.push(`${/(\w+)\.ts$/.exec(url)![1]}@${from / VIDEO_SLICE}`);
			// The old segment's first slice runs until the seek's calls are waiting.
			if (log.length === 1) await waiting;
			await new Promise((r) => setTimeout(r));
			const size = url.includes('audio') ? 1000 : SEGMENT;
			const end = Math.min(to, size - 1);
			return encodeAnswer(
				206,
				[['Content-Range', `bytes ${from}-${end}/${size}`]],
				new Uint8Array(end - from + 1)
			);
		});
		port2.onmessage = async ({ data }) => {
			const answer = call(data.head, data.body);
			if (++asked === 3) seek();
			port2.postMessage({ id: data.id, answer: await answer });
		};
		const engine = enginePort(fetch);
		engine.set({ state: 'ready' }, port1);
		const read = async (name: string) =>
			(await (await engine.fetch(`${ENGINE_ORIGIN}/video/${name}.ts`)).arrayBuffer()).byteLength;

		const old = read('old');
		const video = read('video');
		const audio = (async () => {
			for (let n = 1; n <= 5; n++) await read(`audio${n}`);
		})();
		expect(await video).toBe(SEGMENT);
		// The first video slice waits for one audio at most, and none of the old is between.
		expect(log.indexOf('video@0')).toBeLessThanOrEqual(2);
		expect(log.indexOf('old@1') < 0 || log.indexOf('old@1') > log.indexOf('video@2')).toBe(true);
		expect(await old).toBe(SEGMENT);
		await audio;
		port2.close();
	});

	it('covers and slices take turns, so a video that keeps asking starves no cover', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		for (const n of [1, 2, 3]) void call(frame(`/image/${n}`), '');
		// A player that asks for the next slice as each one lands.
		for (let n = 1; n <= 4; n++) {
			void call(frame(`/video/${n}`), '');
			await java.step();
		}
		for (let i = 0; i < 4; i++) await java.step();
		expect(java.log.filter((l) => l.startsWith('start'))).toEqual([
			'start /image/1',
			'start /video/1',
			'start /image/2',
			'start /video/3',
			'start /image/3',
			'start /video/4',
			'start /video/2'
		]);
	});

	it('answers a call that throws with ERR, and carries on', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		const boom = call(frame('/boom'), '');
		const after = call(frame('/dalvik'), '');
		await java.step();
		await java.step();
		expect(await boom).toBe('ERR kaboom');
		expect(await after).toBe('200 /dalvik');
	});

	it('reports each call’s wait and run when asked (web/timing.js)', async () => {
		let clock = 0;
		const seen: unknown[] = [];
		const call = engineQueue(
			async () => {
				await Promise.resolve();
				clock += 30;
				return 'ok';
			},
			{ onTiming: (t) => seen.push(t), now: () => clock }
		);
		await Promise.all([call(frame('/dalvik?q=secret'), ''), call(frame('/image/1'), '')]);
		await call('POST\n/dalvik\nAccept: */*', '');
		expect(seen.at(-1)).toMatchObject({ path: '/dalvik' });
		seen.pop();
		expect(seen).toEqual([
			{ kind: 'call', path: '/dalvik', waited: 0, ran: 30 },
			{ kind: 'call', path: '/image/1', waited: 30, ran: 30 }
		]);
	});

	it('survives a thrown value whose String() itself throws, as a Java exception can', async () => {
		const call = engineQueue(async () => {
			throw {
				toString() {
					throw new Error('no');
				}
			};
		});
		expect(await call(frame('/dalvik'), '')).toBe('ERR the engine failed');
	});
});

describe('a download’s pages in the engine queue', () => {
	const download = (path: string) => `${frame(path)}\n${DOWNLOAD_HEADER}: 1\n`;
	const started = (log: string[]) =>
		log.filter((l) => l.startsWith('start')).map((l) => l.slice('start '.length));

	it('wait behind a page the reader turned to, and behind covers and video', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		for (const f of [
			download('/image/d1'),
			download('/image/d2'),
			download('/image/d3'),
			frame('/image/turned'),
			frame('/video/v'),
			frame('/dalvik')
		])
			void call(f, '');
		for (let i = 0; i < 6; i++) await java.step();
		// The first was already in Java; everything the reader waits for passes the rest.
		expect(started(java.log)).toEqual([
			'/image/d1',
			'/dalvik',
			'/video/v',
			'/image/turned',
			'/image/d2',
			'/image/d3'
		]);
	});

	it('still move while an episode plays: one after every few that pass', async () => {
		const java = fakeJava();
		const call = engineQueue(java.handle);
		void call(frame('/video/0'), '');
		void call(download('/image/d1'), '');
		void call(download('/image/d2'), '');
		for (let i = 1; i <= DOWNLOAD_PASSES * 2; i++) void call(frame(`/video/${i}`), '');
		for (let i = 0; i < DOWNLOAD_PASSES * 2 + 3; i++) await java.step();
		const order = started(java.log);
		expect(order.indexOf('/image/d1')).toBe(1 + DOWNLOAD_PASSES);
		expect(order.indexOf('/image/d2')).toBe(2 + DOWNLOAD_PASSES * 2);
		expect(order).toHaveLength(DOWNLOAD_PASSES * 2 + 3);
	});

	it('reach the engine without the mark, and the rest of the frame as it was', async () => {
		const seen: string[] = [];
		const call = engineQueue(async (head: string) => {
			seen.push(head);
			return 'ok';
		});
		const headers: [string, string][] = [
			['user-agent', 'tsundoku'],
			['X-Tsundoku-Download', '1'],
			['authorization', 'Bearer t']
		];
		await call(encodeHead('GET', '/image/a', headers), '');
		expect(decodeHead(seen[0])).toEqual({
			method: 'GET',
			url: '/image/a',
			headers: [
				['user-agent', 'tsundoku'],
				['authorization', 'Bearer t']
			]
		});
		// One with no mark is not taken apart at all.
		expect(unmarked(frame('/image/a'))).toEqual({ head: frame('/image/a'), download: false });
	});
});

describe('the engine queue with a profile (web/engine-profile.js)', () => {
	const JAR = '/engine/engine-browser.jar';

	it('adds the split to each call’s record, keeping `waited` and `ran` as they were', async () => {
		let clock = 0;
		const now = () => clock;
		const profile = engineProfile({ jar: JAR, now });
		let settle = () => {};
		const fetchNative = profile.natives.fetch(
			() => new Promise<string>((r) => (settle = () => r('ok')))
		);
		const seen: unknown[] = [];
		const call = engineQueue(
			async () => {
				clock += 10;
				const fetched = fetchNative();
				clock += 40;
				settle();
				await fetched;
				clock += 20;
				return 'answer';
			},
			{ onTiming: (t) => seen.push(t), profile, now }
		);
		expect(await call('GET\nhttp://engine.tsundoku.invalid/dalvik?q=secret\n', '')).toBe('answer');
		expect(seen).toEqual([
			{
				kind: 'call',
				path: '/dalvik',
				waited: 0,
				ran: 70,
				fetching: 40,
				fetches: 1,
				scripting: 0,
				scripts: 0,
				java: 30,
				jar: { reads: 0, bytes: 0, ms: 0 }
			}
		]);
	});

	it('never tells a profile anything when there is no log', async () => {
		const told: string[] = [];
		const call = engineQueue(async () => 'answer', {
			profile: {
				begin: () => told.push('begin'),
				end: () => (told.push('end'), {})
			}
		});
		expect(await call('GET\nhttp://engine.tsundoku.invalid/dalvik\n', '')).toBe('answer');
		expect(told).toEqual([]);
	});
});
