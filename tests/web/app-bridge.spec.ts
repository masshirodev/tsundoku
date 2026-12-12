/**
 * The phone app's bridge (web/app-bridge.js): numbered calls as plain text, and
 * the app's own engine behind the same port the tab's engine has, so a video
 * reaches THIS PHONE a slice at a time as it does a tab (doc/ANDROID.md). The
 * app is stood in for; its own half is Kotlin (LocalHost.kt).
 */
import { describe, expect, it } from 'vitest';
import { SEP, appBridge, appEngine } from '../../web/app-bridge.js';
import { decodeHead, encodeAnswer } from '../../web/engine-frame.js';
import { ENGINE_ORIGIN, VIDEO_SLICE, enginePort } from '../../web/engine-port.js';

/** `window.tsundokuNative`: keeps what it was sent until `answer` is called. */
function nativeApp() {
	const calls: { id: string; op: string; args: string[] }[] = [];
	const port = {
		onmessage: null as ((e: { data: string }) => void) | null,
		postMessage(text: string) {
			const [id, op, ...args] = text.split(SEP);
			calls.push({ id, op, args });
			heard?.();
		}
	};
	let heard: (() => void) | undefined;
	return {
		win: { tsundokuNative: port },
		calls,
		answer: (i: number, text: string) => port.onmessage?.({ data: calls[i].id + SEP + text }),
		/** Answers every engine call as it comes. */
		serve(engine: (head: string) => string) {
			heard = () => {
				const i = calls.length - 1;
				setTimeout(() => this.answer(i, engine(calls[i].args[0])));
			};
		}
	};
}

const every = Uint8Array.from({ length: 256 }, (_, i) => i);

describe('the app’s bridge', () => {
	it('is not there in a browser', () => {
		expect(appBridge({})).toBeNull();
	});

	it('gives each call its own answer, whatever order they come back in', async () => {
		const app = nativeApp();
		const bridge = appBridge(app.win)!;
		const [a, b, c] = [bridge.call('engine', 'A'), bridge.call('fetch', 'B', ''), bridge.call('x')];
		expect(app.calls.map(({ op, args }) => [op, ...args])).toEqual([
			['engine', 'A'],
			['fetch', 'B', ''],
			['x']
		]);
		app.answer(2, 'third');
		app.answer(0, `first${SEP}with the separator in it`);
		app.answer(0, 'twice');
		app.answer(1, '');
		expect(await Promise.all([a, b, c])).toEqual([
			`first${SEP}with the separator in it`,
			'',
			'third'
		]);
	});

	it('carries a slice’s bytes exactly', async () => {
		const app = nativeApp();
		const slice = new Uint8Array(VIDEO_SLICE).map((_, i) => every[(i * 7) % 256]);
		const call = appBridge(app.win)!.call('engine', 'GET\n/video/a\n', '');
		const frame = encodeAnswer(206, [['content-type', 'video/mp4']], slice);
		app.answer(0, frame);
		expect((await call) === frame).toBe(true);
	});
});

describe('the app’s own engine, through the server worker’s port', () => {
	/** The server worker's fetch, its engine the app's, over a file of `length` bytes. */
	function phone(length: number) {
		const file = new Uint8Array(length).map((_, i) => (i * 31 + (i >> 8)) & 255);
		const app = nativeApp();
		const asked: (string | undefined)[] = [];
		app.serve((head) => {
			const range = decodeHead(head).headers.find(([k]) => k === 'range')?.[1];
			asked.push(range);
			const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')!.map(Number);
			const last = Math.min(to, length - 1);
			return encodeAnswer(
				206,
				[['content-range', `bytes ${from}-${last}/${length}`]],
				file.slice(from, last + 1)
			);
		});
		const engine = enginePort(fetch);
		appEngine(appBridge(app.win)!, {
			postMessage: (message, [port]) =>
				engine.set(message as { state: 'ready' }, port as MessagePort)
		});
		return { engine, file, asked };
	}

	it('is ready at once, and a file’s open range is one slice', async () => {
		const { engine, file, asked } = phone(VIDEO_SLICE * 2);
		expect(engine.state).toBe('ready');
		const r = await engine.fetch(`${ENGINE_ORIGIN}/video/a.mp4`, {
			headers: { range: 'bytes=5-' }
		});
		expect(r.headers.get('content-range')).toBe(`bytes 5-${4 + VIDEO_SLICE}/${file.length}`);
		expect(Buffer.from(await r.arrayBuffer()).equals(file.subarray(5, 5 + VIDEO_SLICE))).toBe(true);
		expect(asked).toHaveLength(1);
	});

	it('a segment longer than a slice comes whole, one call after another', async () => {
		const { engine, file, asked } = phone(VIDEO_SLICE + 1234);
		const r = await engine.fetch(`${ENGINE_ORIGIN}/video/a.ts`);
		expect(Buffer.from(await r.arrayBuffer()).equals(file)).toBe(true);
		expect(asked).toEqual([
			`bytes=0-${VIDEO_SLICE - 1}`,
			`bytes=${VIDEO_SLICE}-${VIDEO_SLICE * 2 - 1}`
		]);
	});
});
