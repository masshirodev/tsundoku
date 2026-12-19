/**
 * The globals the server code expects in a browser (web/process.js): here
 * `setImmediate`, which Node has and a browser does not. The import waits on
 * it between batches so that requests run, and a request takes many turns of
 * the event loop, so it must leave room for more than one.
 */
import { afterAll, expect, it, vi } from 'vitest';

const node = { setImmediate, setTimeout, setInterval };
vi.stubGlobal('setImmediate', undefined);
// By its address, so the type checker does not follow it: what it puts in
// Node's place is a small part of each global, on purpose.
const module = new URL('../../web/process.js', import.meta.url).href;
await import(/* @vite-ignore */ module);
const web = globalThis.setImmediate;
// The spec's own timers stay Node's: the module wraps the globals it finds.
globalThis.setTimeout = node.setTimeout;
globalThis.setInterval = node.setInterval;

afterAll(() => vi.unstubAllGlobals());

/**
 * The timers `run` sets, held and never fired: the test fires them. No real
 * timer, because a process stalled past the pause finds it and the next turn
 * due at once, and then the order of the two says how busy the machine is.
 */
function timersSetBy(run: () => void): { fire: () => void; ms: number }[] {
	const timers: { fire: () => void; ms: number }[] = [];
	globalThis.setTimeout = ((fire: () => void, ms: number) => {
		timers.push({ fire, ms });
		return timers.length;
	}) as unknown as typeof setTimeout;
	try {
		run();
	} finally {
		globalThis.setTimeout = node.setTimeout;
	}
	return timers;
}

/** `count` turns of the event loop, each a message that waits for the one before. */
async function turns(count: number): Promise<void> {
	const { port1, port2 } = new MessageChannel();
	for (let i = 0; i < count; i++)
		await new Promise<void>((resolve) => {
			port1.onmessage = () => resolve();
			port2.postMessage('next step');
		});
	port1.close();
}

it('is defined where the browser has none, and is not Node’s own', () => {
	expect(web).toBeTypeOf('function');
	expect(web).not.toBe(node.setImmediate);
});

it('leaves room between batches for a request that takes many turns', async () => {
	const ran: unknown[] = [];
	const timers = timersSetBy(() => web((...args: unknown[]) => ran.push(args), 1, 'one'));
	// One pause, long enough for twenty of a browser's nested timers, which it
	// holds to 4 ms each.
	expect(timers).toHaveLength(1);
	expect(timers[0].ms).toBeGreaterThanOrEqual(20 * 4);
	// No number of turns calls back: only the pause's end does.
	await turns(20);
	expect(ran).toEqual([]);
	timers[0].fire();
	expect(ran).toEqual([[1, 'one']]);
});

it('runs each callback once, in order, with its arguments', async () => {
	const seen: unknown[] = [];
	await new Promise<void>((resolve) => {
		web((a: number, b: string) => seen.push([a, b]), 1, 'one');
		web(() => seen.push('two'));
		web(() => resolve());
	});
	expect(seen).toEqual([[1, 'one'], 'two']);
});
