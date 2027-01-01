import { describe, expect, it } from 'vitest';
import { drain, makeLine, skipIfBusy } from '../src/lib/in-line';

/**
 * The one-at-a-time rule every sender, the device's outbox, AniList's chain
 * and the other lines doc/SENDING.md's "One at a time" names take their line
 * from, the count of its keys and the wait for every key's tail that specs
 * use, the timers' skip beside it, and the clip lane's drain. Each case makes
 * lines, guards and drains of its own.
 */

/** A promise and the hand that settles it, for holding a run open. */
function gate<T = void>() {
	let open!: (v: T) => void;
	let fail!: (e: unknown) => void;
	const p = new Promise<T>((res, rej) => {
		open = res;
		fail = rej;
	});
	return { p, open, fail };
}

/** Let every queued promise callback run (a few macrotask turns). */
const settle = async (turns = 5) => {
	for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('a line', () => {
	it('starts a run only once the one before it under the key has settled', async () => {
		const line = makeLine();
		const order: string[] = [];
		const first = gate();
		const a = line.run('t:order', async () => {
			order.push('a starts');
			await first.p;
			order.push('a ends');
			return 'a';
		});
		const b = line.run('t:order', async () => {
			order.push('b starts');
			return 'b';
		});
		await settle();
		expect(order).toEqual(['a starts']);
		first.open();
		expect(await a).toBe('a');
		expect(await b).toBe('b');
		expect(order).toEqual(['a starts', 'a ends', 'b starts']);
	});

	it('goes on after a run that threw, and each answers with its own result or error', async () => {
		const line = makeLine();
		const first = gate();
		const a = line.run('t:throw', async () => {
			await first.p;
			throw new Error('a failed');
		});
		let bRan = false;
		const b = line.run('t:throw', async () => {
			bRan = true;
			return 2;
		});
		first.open();
		await expect(a).rejects.toThrow('a failed');
		expect(await b).toBe(2);
		expect(bRan).toBe(true);
	});

	it('runs two keys side by side', async () => {
		const line = makeLine();
		const held = gate();
		const order: string[] = [];
		const a = line.run('t:one', async () => {
			await held.p;
			order.push('one');
		});
		const b = line.run('t:two', async () => void order.push('two'));
		await b;
		expect(order).toEqual(['two']);
		held.open();
		await a;
		expect(order).toEqual(['two', 'one']);
	});

	it('forgets a key once its last run has settled, and only then', async () => {
		const line = makeLine();
		const held = gate();
		const a = line.run('t:forget', () => held.p);
		const b = line.run('t:forget', async () => 1);
		expect(line.has('t:forget')).toBe(true);
		held.open();
		await a;
		await b;
		await settle();
		expect(line.has('t:forget')).toBe(false);
	});

	// The decision (doc/SENDING.md): re-entry is not refused, it waits forever,
	// so no caller may do it. This case pins that it is never quietly allowed
	// to run out of order.
	it('a run that waits on its own key never finishes: callers must not re-enter', async () => {
		const line = makeLine();
		let inner = false;
		let outer = false;
		void line.run('t:reenter', async () => {
			await line.run('t:reenter', async () => void (inner = true));
			outer = true;
		});
		await settle(20);
		expect(inner).toBe(false);
		expect(outer).toBe(false);
	});

	it('counts the keys with something in line, a key once however many wait under it', async () => {
		const line = makeLine();
		expect(line.size()).toBe(0);
		const first = gate();
		const second = gate();
		const other = gate();
		const a1 = line.run('t:a', () => first.p);
		const a2 = line.run('t:a', () => second.p);
		const b = line.run('t:b', () => other.p);
		await settle();
		// Two runs under one key count once.
		expect(line.size()).toBe(2);
		other.open();
		await b;
		await settle();
		expect(line.size()).toBe(1);
		first.open();
		await a1;
		await settle();
		// The later run still waits under the key: it still counts.
		expect(line.size()).toBe(1);
		second.open();
		await a2;
		await settle();
		expect(line.size()).toBe(0);
	});

	it('settled() waits for every key’s tail, a throw included, and answers without rejecting', async () => {
		const line = makeLine();
		const one = gate();
		const two = gate();
		const a = line.run('t:one', () => one.p);
		const b = line.run('t:two', () => two.p);
		const thrown = line.run('t:two', async () => {
			throw new Error('the last run failed');
		});
		const settled = line.settled();
		let done = false;
		let sizeWhenSettled = -1;
		void settled.then(() => {
			done = true;
			sizeWhenSettled = line.size();
		});
		await settle();
		expect(done).toBe(false);
		one.open();
		await a;
		await settle();
		// One key's tail is still held, behind it a run that will throw.
		expect(done).toBe(false);
		two.open();
		await b;
		await expect(thrown).rejects.toThrow('the last run failed');
		await expect(settled).resolves.toBeUndefined();
		expect(done).toBe(true);
		// Read in settled()'s own continuation: each key's forgetting was
		// registered when its run was put in line, before settled() looked at
		// the tails, so it has run by the time settled() answers.
		expect(sizeWhenSettled).toBe(0);
	});

	it('settled() answers at once on an empty line, and waits only for what was in line when it was called', async () => {
		const line = makeLine();
		const first = await Promise.race([
			line.settled().then(() => 'settled'),
			new Promise((r) => setTimeout(() => r('a turn went by'), 0))
		]);
		expect(first).toBe('settled');
		const early = gate();
		const late = gate();
		const lateSameKey = gate();
		const a = line.run('t:early', () => early.p);
		const settled = line.settled();
		// Put in line after the call: neither is waited for, under a new key or
		// behind the run that was.
		const b = line.run('t:late', () => late.p);
		const c = line.run('t:early', () => lateSameKey.p);
		early.open();
		await a;
		const next = await Promise.race([
			settled.then(() => 'settled'),
			settle(10).then(() => 'still waiting')
		]);
		expect(next).toBe('settled');
		expect(line.has('t:late')).toBe(true);
		expect(line.has('t:early')).toBe(true);
		late.open();
		lateSameKey.open();
		await b;
		await c;
	});

	it('keeps lines apart: the same key on two lines runs side by side', async () => {
		const one = makeLine();
		const two = makeLine();
		const held = gate();
		const order: string[] = [];
		const a = one.run('same', async () => {
			await held.p;
			order.push('one');
		});
		const b = two.run('same', async () => void order.push('two'));
		await b;
		expect(order).toEqual(['two']);
		expect(one.has('same')).toBe(true);
		held.open();
		await a;
		expect(order).toEqual(['two', 'one']);
	});
});

describe('skipIfBusy', () => {
	it('a call made while its run is out does nothing, and settles at once', async () => {
		const held = gate<string>();
		let runs = 0;
		const guarded = skipIfBusy(() => {
			runs += 1;
			return held.p;
		});
		const first = guarded();
		// Settles with the run still out, never queued behind it.
		expect(await guarded()).toBeUndefined();
		expect(await guarded()).toBeUndefined();
		expect(runs).toBe(1);
		held.open('done');
		expect(await first).toBe('done');
		await settle();
		// Skipped, not queued: nothing ran when the run ended.
		expect(runs).toBe(1);
	});

	it('starts the run in the caller’s own turn', () => {
		let runs = 0;
		const guarded = skipIfBusy(async () => void (runs += 1));
		void guarded();
		expect(runs).toBe(1);
	});

	it('runs the next call after the run resolves, and after it throws, either way; the error reaches the call that started it', async () => {
		let turn = 0;
		const guarded = skipIfBusy(async () => {
			turn += 1;
			if (turn === 2) throw new Error('a late failure');
			return turn;
		});
		expect(await guarded()).toBe(1);
		await expect(guarded()).rejects.toThrow('a late failure');
		expect(await guarded()).toBe(3);

		let calls = 0;
		const sync = skipIfBusy((): Promise<number> => {
			calls += 1;
			if (calls === 1) throw new Error('thrown before any promise');
			return Promise.resolve(calls);
		});
		await expect(sync()).rejects.toThrow('thrown before any promise');
		expect(await sync()).toBe(2);
	});

	it('hands its arguments to the run', async () => {
		const guarded = skipIfBusy(async (a: number, b: string) => `${a}${b}`);
		expect(await guarded(1, 'x')).toBe('1x');
	});

	it('keeps two guarded functions apart', async () => {
		const held = gate();
		const one = skipIfBusy(() => held.p);
		let ran = false;
		const two = skipIfBusy(async () => void (ran = true));
		const first = one();
		await two();
		expect(ran).toBe(true);
		held.open();
		await first;
	});
});

describe('drain', () => {
	// The clip lane's shape: a queue the caller keeps, a push, then a call.
	it('drains an item pushed at each hop after the run before it settles, in order, never two at once', async () => {
		for (let hop = 0; hop <= 10; hop++) {
			const queue = [0];
			const done: number[] = [];
			const runs: Promise<void>[] = [];
			let running = 0;
			let most = 0;
			const first = gate();
			const item = async (n: number) => {
				most = Math.max(most, ++running);
				try {
					if (n === 0) await first.p;
					done.push(n);
				} finally {
					running--;
				}
			};
			const pump = drain(
				async () => {
					for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
						const run = item(next);
						runs.push(run);
						await run;
					}
				},
				() => queue.length > 0
			);
			const drained = pump();
			// `hop` microtask turns after the first item's run settles, the next
			// is pushed and its own call made, as a KEEP is.
			const pushed = runs[0].then(async () => {
				for (let i = 0; i < hop; i++) await Promise.resolve();
				queue.push(1);
				void pump();
			});
			first.open();
			await pushed;
			await drained;
			await settle();
			expect({ hop, done, left: queue, most }).toEqual({ hop, done: [0, 1], left: [], most: 1 });
		}
	});

	it('a call during a drain starts no second one and settles at once, and more is asked only after a run that ran', async () => {
		const queue = [1, 2];
		const done: number[] = [];
		let starts = 0;
		let asked = 0;
		const pump = drain(
			async () => {
				starts += 1;
				for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
					await new Promise((r) => setTimeout(r, 20));
					done.push(next);
				}
			},
			// Bounded, so asking after a skip shows as a count rather than a spin.
			() => ++asked < 1000 && queue.length > 0
		);
		const first = pump();
		expect(await pump()).toBeUndefined();
		queue.push(3);
		expect(await pump()).toBeUndefined();
		expect(await pump()).toBeUndefined();
		// Settled while the first item is still on its timer.
		expect([done, starts, asked]).toEqual([[], 1, 0]);
		await first;
		expect([done, starts, asked]).toEqual([[1, 2, 3], 1, 1]);
	});

	it('a throw reaches the call that ran it, frees the drain with no look again, and the next call drains', async () => {
		const queue = ['bad', 'good'];
		const done: string[] = [];
		let asked = 0;
		const pump = drain(
			async () => {
				for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
					await Promise.resolve();
					if (next === 'bad') throw new Error('a bug in the drain');
					done.push(next);
				}
			},
			() => {
				asked += 1;
				return queue.length > 0;
			}
		);
		await expect(pump()).rejects.toThrow('a bug in the drain');
		await settle();
		expect([done, queue, asked]).toEqual([[], ['good'], 0]);
		await pump();
		expect(done).toEqual(['good']);
	});
});
