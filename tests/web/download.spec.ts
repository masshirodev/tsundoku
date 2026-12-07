/**
 * Saving a file the web edition's server makes (src/lib/web/download.ts):
 * the name a Content-Disposition gives, and which clicks are taken over.
 */
import { describe, expect, it } from 'vitest';
import { downloadLink, filenameFrom } from '$lib/web/download';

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
