/**
 * Where a call into the engine spends its time (web/engine-profile.js): the
 * split of a call's `ran` into Java, the network and an extension's scripts,
 * and the jar's range reads, as web/engine-worker.js keeps them when the
 * timing log is on.
 *
 * The natives here stand in for CheerpJ's: plain functions called by the
 * spec, answering a Promise the spec settles. They differ from CheerpJ in that
 * no class is loaded, no Java thread is suspended on the Promise, and the
 * clock moves only when a case moves it. The Resource Timing entries are
 * objects of the shape a PerformanceObserver hands over, made by hand.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineProfile, outstanding } from '../../web/engine-profile.js';

const JAR = '/engine/engine-browser.jar';

/** A clock a case moves, and a profile on it. */
function world(pending: () => PerformanceEntryList = () => []) {
	let clock = 0;
	const now = () => clock;
	const profile = engineProfile({ jar: JAR, now, pending });
	const at = (t: number) => {
		clock = t;
	};
	/** A native answering a Promise the case settles, timed as a fetch or a script. */
	const native = (kind: 'fetch' | 'script') => {
		const settles: (() => void)[] = [];
		const bare = () => new Promise<string>((r) => settles.push(() => r('ok')));
		const wrapped = profile.natives[kind](bare);
		return {
			call: () => wrapped(),
			/** Settles the oldest outstanding one at `t`. */
			settle: async (t: number) => {
				at(t);
				settles.shift()?.();
				// The wrapper's own `then` runs a turn later.
				await Promise.resolve();
				await Promise.resolve();
			}
		};
	};
	return { profile, at, native };
}

/** A Resource Timing entry of the shape the worker's observer sees. */
const read = (name: string, startTime: number, duration: number, encodedBodySize: number) =>
	({
		entryType: 'resource',
		name,
		startTime,
		duration,
		encodedBodySize
	}) as unknown as PerformanceEntry;

describe('how long something was outstanding', () => {
	it('is the union of the spans, cut to the window, not their sum', () => {
		expect(outstanding([], 0, 100)).toBe(0);
		expect(outstanding([{ start: 10, end: 30 }], 0, 100)).toBe(20);
		// Two at once are one wait.
		expect(
			outstanding(
				[
					{ start: 10, end: 50 },
					{ start: 20, end: 40 }
				],
				0,
				100
			)
		).toBe(40);
		// Overlapping in part, and given out of order.
		expect(
			outstanding(
				[
					{ start: 30, end: 60 },
					{ start: 10, end: 40 }
				],
				0,
				100
			)
		).toBe(50);
		// Cut to the window on both sides; one still open counts to its end.
		expect(outstanding([{ start: -20, end: 10 }], 0, 100)).toBe(10);
		expect(outstanding([{ start: 90 }], 0, 100)).toBe(10);
		expect(outstanding([{ start: 200, end: 300 }], 0, 100)).toBe(0);
	});
});

describe('a call’s split', () => {
	it('with no native time, all of it is Java', () => {
		const { profile, at } = world();
		const call = profile.begin(0);
		at(120);
		expect(profile.end(call, 120, 120)).toEqual({
			fetching: 0,
			fetches: 0,
			scripting: 0,
			scripts: 0,
			java: 120,
			jar: { reads: 0, bytes: 0, ms: 0 }
		});
	});

	it('takes a fetch’s wait out of Java', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const call = profile.begin(0);
		at(10);
		void fetch.call();
		await fetch.settle(70);
		at(100);
		expect(profile.end(call, 100, 100)).toMatchObject({
			fetching: 60,
			fetches: 1,
			java: 40
		});
	});

	it('counts two fetches at once as one wait, never Java below nothing', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const call = profile.begin(0);
		at(10);
		void fetch.call();
		at(20);
		void fetch.call();
		await fetch.settle(80);
		await fetch.settle(90);
		at(100);
		// Summed, the two would be 70 + 70 = 140 of a 100 ms call.
		expect(profile.end(call, 100, 100)).toMatchObject({
			fetching: 80,
			fetches: 2,
			scripting: 0,
			java: 20
		});
	});

	it('cuts a fetch that ends after the answer at the answer, and the next call does not take it', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const first = profile.begin(0);
		at(50);
		void fetch.call();
		at(100);
		expect(profile.end(first, 100, 100)).toMatchObject({ fetching: 50, fetches: 1, java: 50 });
		// Still outstanding while the next call runs: the earlier call's wait.
		const next = profile.begin(100);
		await fetch.settle(150);
		at(200);
		expect(profile.end(next, 100, 200)).toMatchObject({ fetching: 0, fetches: 0, java: 100 });
	});

	it('leaves out a fetch begun between two calls, by a thread of Java’s own', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const first = profile.begin(0);
		expect(profile.end(first, 100, 100)).toMatchObject({ java: 100 });
		at(105);
		void fetch.call();
		const next = profile.begin(110);
		await fetch.settle(150);
		at(200);
		expect(profile.end(next, 90, 200)).toMatchObject({ fetching: 0, fetches: 0, java: 90 });
	});

	it('counts a script inside a fetch’s wait as the network’s, and a script alone as scripting', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const script = native('script');
		const call = profile.begin(0);
		at(10);
		void fetch.call();
		at(20);
		void script.call();
		await script.settle(40);
		await fetch.settle(60);
		at(70);
		void script.call();
		await script.settle(90);
		at(100);
		const split = profile.end(call, 100, 100);
		expect(split).toEqual({
			fetching: 50,
			fetches: 1,
			scripting: 20,
			scripts: 2,
			java: 30,
			jar: { reads: 0, bytes: 0, ms: 0 }
		});
		if ('java' in split) expect(split.java + split.fetching + split.scripting).toBe(100);
	});

	it('gives no split for calls that overlapped, since a native names no call', async () => {
		const { profile, at, native } = world();
		const fetch = native('fetch');
		const a = profile.begin(0);
		at(10);
		const b = profile.begin(10);
		void fetch.call();
		await fetch.settle(30);
		expect(profile.end(a, 40, 40)).toEqual({ concurrent: true });
		expect(profile.end(b, 50, 60)).toEqual({ concurrent: true });
		// Alone again, a call is split again, and the overlap's fetch is not its.
		const c = profile.begin(60);
		expect(profile.end(c, 40, 100)).toMatchObject({ fetches: 0, java: 40 });
	});

	it('counts the jar’s range reads a call began, by path, with any query', () => {
		let pending: PerformanceEntry[] = [];
		const { profile } = world(() => {
			const taken = pending;
			pending = [];
			return taken;
		});
		profile.observed([read(`https://app.example${JAR}`, 5, 10, 1000)]);
		const call = profile.begin(20);
		profile.observed([
			read(`https://app.example${JAR}`, 25, 20, 4096),
			read(`https://app.example${JAR}?v=2`, 30, 20, 2048),
			read('https://app.example/engine/other.jar', 30, 5, 99),
			read('https://cjrtnc.leaningtech.com/5.0/loader.js', 30, 5, 0)
		]);
		// Observed, not yet handed over: taken when the call answers.
		pending = [read(`https://app.example${JAR}`, 60, 10, 512)];
		expect(profile.end(call, 80, 100)).toMatchObject({
			jar: { reads: 3, bytes: 4096 + 2048 + 512, ms: 35 }
		});
		// A later call whose classes are all loaded reads nothing.
		const next = profile.begin(100);
		expect(profile.end(next, 10, 110)).toMatchObject({ jar: { reads: 0, bytes: 0, ms: 0 } });
	});

	it('counts the jar’s reads during the start apart', () => {
		const { profile, at } = world();
		profile.observed([read(JAR, 10, 100, 2_000_000), read(JAR, 50, 100, 1_000_000)]);
		at(500);
		expect(profile.started(0)).toEqual({ reads: 2, bytes: 3_000_000, ms: 140 });
		const call = profile.begin(500);
		expect(profile.end(call, 10, 510)).toMatchObject({ jar: { reads: 0 } });
	});
});

describe('the timed natives', () => {
	it('answer exactly what the bare ones answer: the same Promise, or the same value', async () => {
		const { profile } = world();
		const promise = Promise.resolve('frame');
		const asynchronous = async () => 'frame';
		const bareAnswer = asynchronous();
		const timedAnswer = profile.natives.fetch(asynchronous)();
		expect(timedAnswer).toBeInstanceOf(Promise);
		expect(bareAnswer).toBeInstanceOf(Promise);
		expect(await timedAnswer).toBe('frame');
		// The very Promise the native gave, not one made around it.
		expect(profile.natives.fetch(() => promise)()).toBe(promise);
		// A synchronous answer stays synchronous.
		const answer = profile.natives.script(() => '{"value":1}')();
		expect(answer).toBe('{"value":1}');
		expect(answer).not.toBeInstanceOf(Promise);
		// And its arguments and `this` reach it as given.
		const self = { lib: true };
		const seen: unknown[] = [];
		profile.natives
			.script(function (this: unknown, ...args: unknown[]) {
				seen.push(this, ...args);
				return 'x';
			})
			.call(self, 'lib', 'script');
		expect(seen).toEqual([self, 'lib', 'script']);
	});

	it('still time a native that throws, and let the throw through', () => {
		const { profile, at } = world();
		const call = profile.begin(0);
		const boom = profile.natives.script(() => {
			at(30);
			throw new Error('boom');
		});
		at(10);
		expect(() => boom()).toThrow('boom');
		expect(profile.end(call, 50, 50)).toMatchObject({ scripting: 20, scripts: 1, java: 30 });
	});

	it('end a rejected one’s wait when it rejects', async () => {
		const { profile, at } = world();
		let fail = () => {};
		const failing = profile.natives.fetch(
			() => new Promise<string>((_, no) => (fail = () => no(new Error('network'))))
		);
		const call = profile.begin(0);
		at(10);
		const answer = failing();
		at(40);
		fail();
		await expect(answer).rejects.toThrow('network');
		at(100);
		expect(profile.end(call, 100, 100)).toMatchObject({ fetching: 30, java: 70 });
	});
});

describe('the worker’s start record', () => {
	/**
	 * The worker itself (web/engine-worker.js), with a stood-in `self`: CheerpJ's
	 * loader cannot be fetched here, so the start fails at once and posts its
	 * `start` record with `state: 'failed'`, carrying the `cold` it was given.
	 */
	async function startRecord(message: Record<string, unknown>) {
		const posted: unknown[] = [];
		const self: { onmessage?: (e: { data: unknown; ports: unknown[] }) => void } & Record<
			string,
			unknown
		> = { postMessage: (m: unknown) => posted.push(m) };
		vi.stubGlobal('self', self);
		vi.stubGlobal('importScripts', () => {
			throw new Error('no CheerpJ in a spec');
		});
		vi.resetModules();
		await import('../../web/engine-worker.js');
		self.onmessage!({
			data: {
				type: 'engine-start',
				jar: JAR,
				origin: 'http://engine.test',
				timing: true,
				...message
			},
			ports: [{}]
		});
		await vi.waitFor(() =>
			expect(posted.some((m) => (m as { type?: string }).type === 'engine-timing')).toBe(true)
		);
		const record = posted.find((m) => (m as { type?: string }).type === 'engine-timing') as {
			timing: { kind: string; state: string; cold: unknown };
		};
		return record.timing;
	}

	afterEach(() => vi.unstubAllGlobals());

	it('carries `cold: true` as true', async () => {
		expect(await startRecord({ cold: true })).toMatchObject({
			kind: 'start',
			state: 'failed',
			cold: true
		});
	});

	it('is not cold when the tab said nothing of it', async () => {
		expect((await startRecord({})).cold).toBe(false);
	});

	it('is cold only for true itself, not for a word that looks like it', async () => {
		expect((await startRecord({ cold: 'yes' })).cold).toBe(false);
	});
});
