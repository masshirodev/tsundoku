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

const { scanFolder } = await import('$lib/web/folder');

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
