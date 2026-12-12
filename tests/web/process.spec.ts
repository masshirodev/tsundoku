/**
 * The globals the server code expects in a browser (web/process.js): here
 * `setImmediate`, which Node has and a browser does not. The import waits on
 * it between batches so that requests run, so it must be a turn of the event
 * loop of its own, never a microtask.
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

it('lets a message in between batches, as a request to the server worker is', async () => {
	const order: string[] = [];
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = () => order.push('request');
	port2.postMessage('a screen asks');
	// The import's own loop: a batch, then a wait. A browser delivers one
	// message a turn; Node hands a busy port up to a thousand, so the loop is
	// longer than that. Waiting on microtasks, it would end with none delivered.
	const BATCHES = 3000;
	for (let batch = 1; batch <= BATCHES; batch++) {
		order.push(`batch ${batch}`);
		await new Promise((resolve) => web(resolve));
	}
	port1.close();
	expect(order).toContain('request');
	expect(order.indexOf('request')).toBeLessThan(order.indexOf(`batch ${BATCHES}`));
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
