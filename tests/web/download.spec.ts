/**
 * Saving a file the web edition's server makes (src/lib/web/download.ts):
 * the name a Content-Disposition gives, which clicks are taken over, and
 * where the bytes go: a browser's downloads, or inside the phone app its door.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PIECE } from '$lib/components/library-file/out';
import { downloadLink, filenameFrom, saveBlob, takesDownloadLinks } from '$lib/web/download';

describe('filenameFrom', () => {
	it('reads a quoted name, an unquoted one, and prefers filename*', () => {
		expect(filenameFrom('attachment; filename="tsundoku-report-2026-12-07.txt"', 'x')).toBe(
			'tsundoku-report-2026-12-07.txt'
		);
		expect(filenameFrom('attachment; filename=clip.mp4', 'x')).toBe('clip.mp4');
		expect(
			filenameFrom(`attachment; filename="a.txt"; filename*=UTF-8''%E7%A9%8D%20b.txt`, 'x')
		).toBe('積 b.txt');
	});

	it('falls back when there is no header, no name, or a broken encoding', () => {
		expect(filenameFrom(null, 'report')).toBe('report');
		expect(filenameFrom('inline', 'report')).toBe('report');
		expect(filenameFrom(`attachment; filename*=UTF-8''%E7%A9`, 'report')).toBe('report');
		expect(filenameFrom(`attachment; filename*=UTF-8''%E7%A9; filename="ok.txt"`, 'r')).toBe(
			'ok.txt'
		);
	});
});

describe('downloadLink', () => {
	const ORIGIN = 'https://tsundoku.lt';
	// Enough of the DOM for the rule: an anchor class, and closest().
	class Anchor {
		constructor(
			public href: string,
			private isDownload = true
		) {}
		closest(sel: string) {
			return sel === 'a[download]' && this.isDownload ? this : null;
		}
	}
	(globalThis as { HTMLAnchorElement?: unknown }).HTMLAnchorElement = Anchor;
	const click = (target: unknown, over: Partial<MouseEvent> = {}) =>
		({
			target,
			defaultPrevented: false,
			button: 0,
			metaKey: false,
			ctrlKey: false,
			shiftKey: false,
			altKey: false,
			...over
		}) as unknown as MouseEvent;

	it('takes a plain click on a same-origin download link', () => {
		const a = new Anchor(`${ORIGIN}/api/report`);
		expect(downloadLink(click(a), ORIGIN)).toBe(a);
	});

	it('leaves the rest to the browser', () => {
		const a = new Anchor(`${ORIGIN}/api/report`);
		expect(downloadLink(click(a, { defaultPrevented: true }), ORIGIN)).toBeNull();
		expect(downloadLink(click(a, { button: 1 }), ORIGIN)).toBeNull();
		expect(downloadLink(click(a, { ctrlKey: true }), ORIGIN)).toBeNull();
		expect(downloadLink(click(new Anchor('https://elsewhere.example/f')), ORIGIN)).toBeNull();
		expect(downloadLink(click(new Anchor(`${ORIGIN}/api/report`, false)), ORIGIN)).toBeNull();
		expect(downloadLink(click(null), ORIGIN)).toBeNull();
	});

	it('never takes its own blob link back', () => {
		expect(downloadLink(click(new Anchor(`blob:${ORIGIN}/1f0c`)), ORIGIN)).toBeNull();
	});
});

describe('saveBlob', () => {
	type Port = {
		onmessage: ((e: { data: string }) => void) | null;
		postMessage(text: string): void;
	};
	const g = globalThis as {
		tsundokuSave?: Port;
		__tsundokuApp?: unknown;
		document?: unknown;
		URL: typeof URL;
	};
	/** The app's door as SaveDoor.kt answers it: the six calls, a sheet that says `sheet`. */
	function door(sheet = 'SAVED\ndownloads\n') {
		const said: string[][] = [];
		const pieces: Buffer[] = [];
		const port: Port = {
			onmessage: null,
			postMessage(text) {
				const [id, op, ...args] = text.split('\u0001');
				said.push([op, ...args.map((a) => (op === 'save-piece' && a === args[2] ? '…' : a))]);
				if (op === 'save-piece') pieces.push(Buffer.from(args[2], 'base64'));
				const answer =
					op === 'save-begin'
						? 'OK\nthe-save'
						: op === 'save-sheet'
							? sheet.startsWith('SAVED')
								? sheet + args[1]
								: sheet
							: 'OK';
				queueMicrotask(() => port.onmessage?.({ data: `${id}\u0001${answer}` }));
			}
		};
		return { port, said, pieces };
	}
	/** Enough of a document for the anchor: each one clicked is counted. */
	let anchors: string[] = [];
	const settled = () => new Promise((r) => setTimeout(r, 20));
	beforeEach(() => {
		anchors = [];
		g.document = {
			createElement: () => {
				const a = {
					href: '',
					download: '',
					style: {},
					click: () => anchors.push(a.download),
					remove() {}
				};
				return a;
			},
			body: { append() {} }
		};
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
		vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
	});
	afterEach(() => {
		delete g.tsundokuSave;
		delete g.__tsundokuApp;
		delete g.document;
		vi.restoreAllMocks();
	});

	it('in a browser, clicks a blob’s anchor under the name, and the layout leaves links alone', () => {
		saveBlob(new Blob(['report']), 'tsundoku-report-2026-12-07.txt');
		expect(anchors).toEqual(['tsundoku-report-2026-12-07.txt']);
		expect(takesDownloadLinks()).toBe(false);
	});

	it('inside the app on a computer’s page, goes through the door in pieces, in order, then the sheet, and no anchor', async () => {
		const d = door();
		g.tsundokuSave = d.port;
		expect(takesDownloadLinks()).toBe(true);
		const bytes = new Uint8Array(PIECE * 2 + 5).map((_, i) => i % 251);
		saveBlob(new Blob([bytes]), 'tsundoku-report-2026-12-07.txt');
		await vi.waitFor(() => expect(d.said.at(-1)?.[0]).toBe('save-sheet'));
		expect(d.said).toEqual([
			['save-begin'],
			['save-piece', 'the-save', '0', '…'],
			['save-piece', 'the-save', '1', '…'],
			['save-piece', 'the-save', '2', '…'],
			['save-done', 'the-save', '3'],
			['save-sheet', 'the-save', 'tsundoku-report-2026-12-07.txt']
		]);
		expect(Buffer.concat(d.pieces).equals(Buffer.from(bytes))).toBe(true);
		await settled();
		expect(anchors).toEqual([]);
	});

	it('on THIS PHONE, goes through LOCAL’s own calls, not the door', async () => {
		const d = door();
		g.tsundokuSave = d.port;
		const ops: string[] = [];
		g.__tsundokuApp = {
			call: async (op: string, ...args: string[]) => {
				ops.push(op);
				return op === 'save-begin'
					? 'OK\nlocal'
					: op === 'save-sheet'
						? `SAVED\n\n${args[1]}`
						: 'OK';
			}
		};
		saveBlob(new Blob(['x']), 'a.md');
		await vi.waitFor(() => expect(ops.at(-1)).toBe('save-sheet'));
		expect(ops).toEqual(['save-begin', 'save-piece', 'save-done', 'save-sheet']);
		expect(d.said).toEqual([]);
		expect(anchors).toEqual([]);
	});

	it('says what the door could not do, and never falls back to an anchor that does nothing', async () => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue();
		for (const sheet of ['NOBODY', 'ERR IOException']) {
			const d = door(sheet);
			g.tsundokuSave = d.port;
			saveBlob(new Blob(['x']), 'a.md');
			await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(sheet === 'NOBODY' ? 1 : 2));
		}
		expect(warn.mock.calls.map((c) => c[0])).toEqual([
			'the app did not save a.md: nobody',
			'the app did not save a.md: failed'
		]);
		// A sheet the person closed is their answer, not a failure.
		const d = door('CLOSED');
		g.tsundokuSave = d.port;
		saveBlob(new Blob(['x']), 'a.md');
		await vi.waitFor(() => expect(d.said.at(-1)?.[0]).toBe('save-sheet'));
		await settled();
		expect(warn).toHaveBeenCalledTimes(2);
		expect(anchors).toEqual([]);
	});

	it('a door that refuses (an unpaired page, a save already going) is a failure, not a wait', async () => {
		const warn = vi.spyOn(console, 'warn').mockReturnValue();
		const port: Port = {
			onmessage: null,
			postMessage(text) {
				// SaveDoor.kt's refusal: the empty answer.
				queueMicrotask(() => port.onmessage?.({ data: `${text.split('\u0001')[0]}\u0001` }));
			}
		};
		g.tsundokuSave = port;
		saveBlob(new Blob(['x']), 'a.md');
		await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('the app did not save a.md: failed'));
		expect(anchors).toEqual([]);
	});
});
