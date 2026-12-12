import { describe, expect, it } from 'vitest';
import { engineQueue, isMedia } from '../../web/engine-queue.js';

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
