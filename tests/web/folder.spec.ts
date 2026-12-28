/**
 * The web edition's folder from the page (src/lib/web/folder.ts;
 * doc/WEB-FOLDER.md), over stand-ins for what a tab has: the relay to the
 * server worker (`__tsundokuFolder`), the record in IndexedDB (folder-idb.ts,
 * here a variable), and the library's `?/scan` and `/api/folder`.
 *
 * `$app/forms` is tests/stubs/app-forms.ts, whose `deserialize` reads devalue
 * as SvelteKit's does, so the relay's own `lostAnswer` is answered whole.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'devalue';
import type { KeptFolder } from '$lib/web/folder-idb';
import { lostAnswer } from '$lib/web/takeover';
import { notDone } from '$lib/web/words';
import { editionHere } from '$lib/web/room';

let kept: KeptFolder | null;
let keptWrites: KeptFolder[];
vi.mock('$lib/web/folder-idb', () => ({
	keepFolder: async (k: KeptFolder) => {
		keptWrites.push(k);
		kept = k;
	},
	readKeptFolder: async () => kept
}));

const { openPickedFolder, pickedName, scanFolder, TREE_NAME } = await import('$lib/web/folder');

let told: Record<string, unknown>[];
let requests: { url: string; init?: RequestInit }[];
let answer: (url: string, init?: RequestInit) => Response | Promise<Response>;

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
/** An ActionResult as SvelteKit writes one: `data` in devalue's form. */
const action = (type: string, data?: unknown, status = 200) =>
	new Response(JSON.stringify({ type, status, data: data && stringify(data) }), { status });

beforeEach(() => {
	kept = null;
	keptWrites = [];
	told = [];
	requests = [];
	answer = () => json({}, 404);
	vi.stubGlobal('window', globalThis);
	vi.stubGlobal('__tsundokuFolder', async (m: Record<string, unknown>) => {
		told.push(m);
		return { ok: true, counts: { files: (m.files as File[] | undefined)?.length ?? 0, bytes: 0 } };
	});
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		requests.push({ url, init });
		return answer(url, init);
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the folder’s scan', () => {
	it('does not call a scan lost with the tab refused, nor started', async () => {
		answer = (url) =>
			lostAnswer(
				new Request(`https://t.test${url}`, {
					method: 'POST',
					headers: { 'x-sveltekit-action': 'true' }
				})
			);
		expect(await scanFolder()).toEqual({
			started: false,
			message: notDone(editionHere(), 'change')
		});
		expect(requests.map((r) => r.url)).toEqual(['/?/scan']);
		expect(requests[0]!.init!.headers).toEqual({ 'x-sveltekit-action': 'true' });
	});

	it('says why a refused scan did not start, in the library’s words', async () => {
		answer = () => action('failure', { scanMessage: 'CHOOSE THE FOLDER AGAIN' }, 400);
		expect(await scanFolder()).toEqual({ started: false, message: 'CHOOSE THE FOLDER AGAIN' });
	});

	it('says a scan started when the library answers', async () => {
		answer = () => action('redirect');
		expect(await scanFolder()).toEqual({ started: true });
		answer = () => action('success');
		expect(await scanFolder()).toEqual({ started: true });
	});
});

/** A File as an input hands it: with `webkitRelativePath` when `rel` is given. */
function file(name: string, rel?: string): File {
	const f = new File(['cbz'], name);
	if (rel !== undefined) Object.defineProperty(f, 'webkitRelativePath', { value: rel });
	return f;
}
const chosen = () =>
	requests
		.filter((r) => r.url === '/api/folder')
		.map((r) => JSON.parse(String(r.init!.body)) as Record<string, unknown>);

describe('a folder picked through an input', () => {
	beforeEach(() => {
		answer = (url) => (url === '/api/folder' ? json({ folders: [] }) : json({}, 404));
	});

	it('is named by its Files’ relative path, and kept and chosen by that name', async () => {
		const files = [file('1.cbz', 'Manga/A/1.cbz'), file('2.cbz', 'Manga/B/2.cbz')];
		expect(await openPickedFolder(files)).toEqual({ opened: true, name: 'Manga', files: 2 });
		expect(told).toEqual([{ op: 'give', name: 'Manga', files }]);
		expect(chosen()).toEqual([{ op: 'choose', name: 'Manga', way: 'pick' }]);
		expect(keptWrites).toEqual([{ name: 'Manga', way: 'pick' }]);
	});

	it('opens a tree’s Files, which carry no relative path, under the fixed name', async () => {
		// The phone app's folder sheet: an empty path, or (Node's File) none at all.
		const files = [file('1.cbz', ''), file('2.cbz', ''), file('book.epub')];
		expect(pickedName(files)).toBe(TREE_NAME);
		expect(await openPickedFolder(files)).toEqual({ opened: true, name: TREE_NAME, files: 3 });
		expect(told).toEqual([{ op: 'give', name: TREE_NAME, files }]);
		expect(chosen()).toEqual([{ op: 'choose', name: TREE_NAME, way: 'pick' }]);
		expect(keptWrites).toEqual([{ name: TREE_NAME, way: 'pick' }]);
	});

	it('is cancelled when nothing was picked, and tells nobody', async () => {
		expect(pickedName([])).toBe('');
		expect(await openPickedFolder([])).toEqual({ opened: false, cancelled: true });
		expect([told, requests, keptWrites]).toEqual([[], [], []]);
	});

	it('picked again as a tree is the same folder, and another name is refused, naming both', async () => {
		kept = { name: TREE_NAME, way: 'pick' };
		const tree = [file('1.cbz', '')];
		expect(await openPickedFolder(tree, { expect: TREE_NAME })).toEqual({
			opened: true,
			name: TREE_NAME,
			files: 1
		});
		expect(told).toEqual([{ op: 'give', name: TREE_NAME, files: tree }]);
		// CHOOSE AGAIN reads the folder the library already reads: nothing is chosen.
		expect(chosen()).toEqual([]);

		told = [];
		expect(await openPickedFolder(tree, { expect: 'Manga' })).toEqual({
			opened: false,
			cancelled: false,
			error: `not Manga: ${TREE_NAME}`
		});
		expect(told).toEqual([]);
		expect(chosen()).toEqual([]);
	});
});
