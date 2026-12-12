/**
 * The engine's state in every tab (src/lib/web/engine-state.ts): the step and
 * the clock a waiting page draws, and the board that carries the leader's word
 * to the other tabs. `web/tests/engine-starting.e2e.ts` holds the wiring.
 */
import { describe, expect, it } from 'vitest';
import {
	afterNews,
	engineBoard,
	engineWait,
	type EngineNews,
	type EngineNow
} from '$lib/web/engine-state';

const after = (...said: [EngineNews, number][]) =>
	said.reduce<EngineNow | null>((now, [news, at]) => afterNews(now, news, at), null);
const runtime = { state: 'starting', step: 'runtime' };
const engine = { state: 'starting', step: 'engine' };
const ready = { state: 'ready' };

describe('the engine’s state', () => {
	it('counts a start from the first time it is said', () => {
		expect(after([runtime, 100], [runtime, 150], [engine, 900])).toEqual({
			state: 'starting',
			step: 'engine',
			since: 100,
			readyAt: null
		});
	});

	it('counts a start after a failure, or after none was possible, from itself', () => {
		for (const before of ['failed', 'off'])
			expect(after([runtime, 100], [{ state: before }, 200], [runtime, 300])).toMatchObject({
				state: 'starting',
				since: 300
			});
	});

	it('reads a word it does not know as off', () => {
		expect(after([{ state: 'asleep' }, 5])).toMatchObject({ state: 'off', since: null });
	});
});

describe('what a waiting page draws', () => {
	it('is the step while the engine starts, whenever the page asked', () => {
		for (const began of [0, 5000]) {
			expect(engineWait(after([runtime, 100]), began)).toEqual({ step: 1, since: 100 });
			expect(engineWait(after([runtime, 100], [engine, 900]), began)).toEqual({
				step: 2,
				since: 100
			});
		}
	});

	it('is the first call only for a page that asked before the engine was ready', () => {
		const now = after([runtime, 100], [engine, 900], [ready, 5000]);
		expect(engineWait(now, 4999)).toEqual({ step: 3, since: 100 });
		expect(engineWait(now, 5000)).toBeNull();
		expect(engineWait(now, 9000)).toBeNull();
	});

	it('is nothing before the first word, off, failed, or where the engine never starts', () => {
		expect(engineWait(null, 0)).toBeNull();
		expect(engineWait(after([{ state: 'off' }, 1]), 0)).toBeNull();
		expect(engineWait(after([runtime, 1], [{ state: 'failed' }, 2]), 0)).toBeNull();
		// Inside the app the engine is ready as the app is: no start was ever said.
		expect(engineWait(after([ready, 100]), 0)).toBeNull();
	});
});

/** Tabs of one browser: each hears the others, never itself, as a BroadcastChannel. */
function browser() {
	const tabs: { onmessage: ((e: MessageEvent) => void) | null }[] = [];
	let at = 0;
	return {
		at: (ms: number) => (at = ms),
		tab() {
			const seen: (EngineNow | null)[] = [];
			const channel = {
				onmessage: null as ((e: MessageEvent) => void) | null,
				postMessage(data: unknown) {
					for (const t of tabs)
						if (t !== channel) t.onmessage?.({ data: structuredClone(data) } as MessageEvent);
				}
			};
			tabs.push(channel);
			const board = engineBoard({ channel, show: (now) => void seen.push(now), clock: () => at });
			return { ...board, seen, close: () => void tabs.splice(tabs.indexOf(channel), 1) };
		}
	};
}

describe('the board', () => {
	it('carries the leader’s word to a tab open beside it, and to one that opens later', () => {
		const b = browser();
		const [first, second] = [b.tab(), b.tab()];
		first.lead();
		b.at(100);
		first.say(runtime);
		expect(second.seen.at(-1)).toEqual(first.seen.at(-1));
		b.at(900);
		first.say(engine);
		const late = b.tab();
		expect(late.seen).toEqual([]);
		late.ask();
		expect(late.seen.at(-1)).toEqual({
			state: 'starting',
			step: 'engine',
			since: 100,
			readyAt: null
		});
	});

	it('a tab that takes the lead clears the last one’s ready at once', () => {
		const b = browser();
		const [first, second, third] = [b.tab(), b.tab(), b.tab()];
		first.lead();
		first.say(ready);
		expect(third.seen.at(-1)).toMatchObject({ state: 'ready' });
		first.close();
		second.lead();
		expect(second.seen.at(-1)).toBeNull();
		expect(third.seen.at(-1)).toBeNull();
		b.at(700);
		second.say(runtime);
		expect(third.seen.at(-1)).toMatchObject({ state: 'starting', since: 700 });
	});

	it('only the leader answers a question, and it takes no one else’s word', () => {
		const b = browser();
		const [leader, other, asker] = [b.tab(), b.tab(), b.tab()];
		leader.lead();
		leader.say(runtime);
		const before = asker.seen.length;
		asker.ask();
		expect(asker.seen.length).toBe(before + 1);
		const own = leader.seen.length;
		other.say(ready);
		expect(leader.seen.length).toBe(own);
	});
});
