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

it('is defined where the browser has none, and is not Node’s own', () => {
	expect(web).toBeTypeOf('function');
	expect(web).not.toBe(node.setImmediate);
});

it('leaves room between batches for a request that takes many turns', async () => {
	const { port1, port2 } = new MessageChannel();
	let turns = 0;
	// Each step of the answer waits for the one before, as a screen's data does.
	port1.onmessage = () => {
		turns += 1;
		if (turns < 20) setTimeout(() => port2.postMessage('next step'), 0);
	};
	port2.postMessage('a screen asks');
	await new Promise((resolve) => web(resolve));
	port1.close();
	expect(turns).toBe(20);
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
