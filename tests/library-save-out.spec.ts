import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => ({ files: [] as { name: string; size: number }[] }));
vi.mock('$lib/web/download', () => ({
	saveBlob: (blob: Blob, name: string) => void saved.files.push({ name, size: blob.size })
}));
const { browserOut, phoneOut } = await import('$lib/components/library-file/out');

/**
 * How a library file leaves the page, apart from the page (doc/LIBRARY-FILE.md,
 * "Each edition's way out"): a browser's own gathering, and the app's answers.
 */
beforeEach(() => void (saved.files = []));
afterEach(() => vi.restoreAllMocks());

describe('a browser’s way out', () => {
	it('hands the whole file to the downloads under its name', async () => {
		const out = browserOut();
		expect(await out.write(new Uint8Array(3))).toBeNull();
		expect(await out.write(new Uint8Array(4))).toBeNull();
		expect(await out.finish('a.tsundoku')).toEqual({
			end: 'saved',
			name: 'a.tsundoku',
			place: 'downloads'
		});
		expect(saved.files).toEqual([{ name: 'a.tsundoku', size: 7 }]);
	});

	it('downloads nothing once let go, even while the browser finishes the file', async () => {
		const real = Response.prototype.blob;
		let letGo = () => {};
		const held = new Promise<void>((go) => (letGo = go));
		vi.spyOn(Response.prototype, 'blob').mockImplementation(async function (this: Response) {
			const whole = await real.call(this);
			await held;
			return whole;
		});
		const out = browserOut();
		await out.write(new Uint8Array(3));
		const end = out.finish('a.tsundoku');
		// The stream is closed and the file whole: only the browser's last step is left.
		await new Promise((r) => setTimeout(r, 0));
		out.drop();
		letGo();
		expect(await end).toEqual({ end: 'closed' });
		expect(saved.files).toEqual([]);
	});
});

describe('the phone’s way out', () => {
	const app = (sheet: string) => ({
		call: async (op: string) =>
			op === 'save-begin' ? 'OK\nthe-save' : op === 'save-sheet' ? sheet : 'OK'
	});
	const finished = async (sheet: string) => {
		const out = phoneOut(app(sheet));
		await out.begin();
		return out.finish('asked-for.tsundoku');
	};

	it('is called what the place called it, or what was asked for where it gives no name', async () => {
		expect(await finished('SAVED\ndownloads\nreally (1).tsundoku')).toEqual({
			end: 'saved',
			name: 'really (1).tsundoku',
			place: 'downloads'
		});
		for (const none of ['SAVED\n\n', 'SAVED\n\n  ', 'SAVED'])
			expect(await finished(none)).toEqual({
				end: 'saved',
				name: 'asked-for.tsundoku',
				place: null
			});
	});
	it('calls nothing else saved', async () => {
		expect(await finished('CLOSED')).toEqual({ end: 'closed' });
		expect(await finished('')).toEqual({ end: 'failed', left: false });
		expect(await finished('ERR IOException\nleft')).toEqual({ end: 'failed', left: true });
	});
	it('says an earlier file was lost on the way, with or without what was left of the new one', async () => {
		expect(await finished('ERR IOException\ngone')).toEqual({
			end: 'failed',
			left: false,
			gone: true
		});
		expect(await finished('ERR IOException\nleft\ngone')).toEqual({
			end: 'failed',
			left: true,
			gone: true
		});
		expect(await finished('FULL\ngone')).toEqual({
			end: 'full',
			free: null,
			left: false,
			gone: true
		});
		// Read as lines, not by place: the app writes `left` first, and either order reads the same.
		expect(await finished('ERR IOException\ngone\nleft')).toEqual({
			end: 'failed',
			left: true,
			gone: true
		});
		// An older app says no `gone`: nothing is lost that it knows of.
		expect(await finished('FULL\nleft')).toEqual({ end: 'full', free: null, left: true });
	});
	it('reads a saved file named gone or left as its name, and nothing else', async () => {
		for (const word of ['gone', 'left'])
			expect(await finished(`SAVED\n\n${word}`)).toEqual({ end: 'saved', name: word, place: null });
	});
});
