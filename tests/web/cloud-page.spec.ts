/**
 * The cloud storage from the page (src/lib/web/cloud/page.ts;
 * doc/WEB-CLOUD.md, "Signing in" and "Between the page and the server
 * worker"), over stand-ins for what a tab has: a popup that is opened and
 * pointed at the service, the callback's answer on the real BroadcastChannel,
 * `localStorage`, the record in IndexedDB (kept.ts, here a map), the relay to
 * the server worker, `/api/cloud`, Drive, and Google's picker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudKept } from '$lib/web/cloud/kept';

const records = new Map<string, CloudKept>();
vi.mock('$lib/web/cloud/kept', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/web/cloud/kept')>();
	return {
		...real,
		readKept: async (s: string) => records.get(s) ?? null,
		updateKept: async (s: string, change: (k: CloudKept) => CloudKept) => {
			const next = change(records.get(s) ?? real.emptyKept(s as CloudKept['service']));
			records.set(s, next);
			return next;
		}
	};
});
vi.mock('$app/forms', () => ({ deserialize: (t: string) => JSON.parse(t) }));
// The page is the tab's: cloud/page.ts runs only in the web edition, and only
// there is the relay's plain 503 a lost answer (`nobodyAnswered`), where
// Vitest's build is the self-hosted app's.
vi.mock('$lib/web/room', async (orig) => ({
	...(await orig<typeof import('$lib/web/room')>()),
	editionHere: () => 'web'
}));

const page = await import('$lib/web/cloud/page');
const { notDone, refusedIt } = await import('$lib/web/words');
const { lostAnswer } = await import('$lib/web/takeover');
const { editionHere } = await import('$lib/web/room');
const { OAUTH_CHANNEL, RETURNED_KEY, SIGNIN_KEY } = await import('$lib/web/cloud/callback');

type Popup = { location: { href: string }; close: () => void; focus: () => void; closed: boolean };
let popup: Popup | null;
let opened: number;
let storage: Map<string, string>;
let told: Record<string, unknown>[];
let relayAnswer: (m: Record<string, unknown>) => Record<string, unknown>;
let requests: { url: string; init?: RequestInit }[];
let answer: (url: string, init?: RequestInit) => Response;

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

beforeEach(() => {
	records.clear();
	storage = new Map();
	told = [];
	requests = [];
	opened = 0;
	relayAnswer = () => ({ ok: true });
	answer = (url) =>
		url.includes('/about') ? json({ user: { emailAddress: 'reader@example.com' } }) : json({}, 404);
	popup = {
		location: { href: 'about:blank' },
		closed: false,
		close() {
			this.closed = true;
		},
		focus: vi.fn()
	};
	vi.stubGlobal('window', globalThis);
	vi.stubGlobal('open', () => {
		opened += 1;
		return popup;
	});
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v),
		removeItem: (k: string) => void storage.delete(k)
	});
	vi.stubGlobal('location', {
		origin: 'https://reader.example',
		pathname: '/start',
		search: '',
		assign: vi.fn()
	});
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		requests.push({ url, init });
		return answer(url, init);
	});
	vi.stubGlobal('__tsundokuCloud', async (m: Record<string, unknown>) => {
		told.push(m);
		return relayAnswer(m);
	});
	vi.stubGlobal('__CLOUD_CONFIG__', {
		googleClientId: 'client',
		googlePickerKey: 'key',
		googleProjectNumber: '42',
		dropboxAppKey: 'dbx',
		onedriveClientId: 'od'
	});
});
afterEach(() => {
	page.cancelSignIn();
	vi.unstubAllGlobals();
});

/** The callback's answer, as a popup at the callback address would send it. */
async function answerWith(fragment: (state: string) => string) {
	await vi.waitFor(() => expect(popup!.location.href).toMatch(/^https:\/\/accounts/));
	const state = new URL(popup!.location.href).searchParams.get('state')!;
	const channel = new BroadcastChannel(OAUTH_CHANNEL);
	channel.postMessage({ state, href: `https://reader.example/oauth/callback#${fragment(state)}` });
	channel.close();
	return state;
}

describe('signing in to Google Drive in a popup', () => {
	it('opens the window in the tap, then keeps the token and who signed in', async () => {
		const done = page.signIn('drive');
		expect(opened).toBe(1);
		const state = await answerWith((s) => `state=${s}&access_token=tok&expires_in=3600`);
		expect(await done).toEqual({ ok: true, account: 'reader@example.com' });
		expect(records.get('drive')).toMatchObject({
			account: 'reader@example.com',
			token: { access: 'tok', refresh: null }
		});
		// What the sign-in kept while it waited is gone once it is answered.
		expect(storage.has(`${SIGNIN_KEY}${state}`)).toBe(false);
		expect(await page.pageToken('drive')).toBe('tok');
	});

	it('says a refusal, and keeps nothing', async () => {
		const done = page.signIn('drive');
		await answerWith((s) => `state=${s}&error=access_denied`);
		expect(await done).toMatchObject({ ok: false, why: 'refused' });
		expect(records.has('drive')).toBe(false);
	});

	it('ignores an answer for another sign-in', async () => {
		const done = page.signIn('drive');
		await vi.waitFor(() => expect(popup!.location.href).toMatch(/^https:\/\/accounts/));
		const channel = new BroadcastChannel(OAUTH_CHANNEL);
		channel.postMessage({ state: 'not-this-one', href: 'https://reader.example/oauth/callback' });
		channel.close();
		page.cancelSignIn();
		expect(await done).toEqual({ ok: false, why: 'cancelled' });
		expect(popup!.closed).toBe(true);
	});

	it('says a popup the browser blocked', async () => {
		popup = null;
		expect(await page.signIn('drive')).toEqual({ ok: false, why: 'popup' });
	});

	it('lets an earlier sign-in still waiting go when another starts', async () => {
		const first = page.signIn('drive');
		await vi.waitFor(() => expect(popup!.location.href).toMatch(/^https:\/\/accounts/));
		const second = page.signIn('drive');
		expect(await first).toEqual({ ok: false, why: 'cancelled' });
		await answerWith((s) => `state=${s}&access_token=t2&expires_in=60`);
		expect(await second).toMatchObject({ ok: true });
	});

	it('brings the window forward, and fails when the browser keeps no data', async () => {
		const done = page.signIn('drive');
		page.showSignIn();
		expect(popup!.focus).toHaveBeenCalled();
		page.cancelSignIn();
		await done;
		vi.stubGlobal('localStorage', {
			getItem: () => null,
			setItem: () => {
				throw new Error('denied');
			},
			removeItem: () => {}
		});
		expect(await page.signIn('drive')).toMatchObject({ ok: false, why: 'failed' });
	});
});

describe('signing in by redirect', () => {
	it('leaves for the service, then takes the answer up where the reader was', async () => {
		void page.signIn('drive', { redirect: true, back: '/series/3' });
		await vi.waitFor(() =>
			expect(
				(location as unknown as { assign: ReturnType<typeof vi.fn> }).assign
			).toHaveBeenCalled()
		);
		expect(opened).toBe(0);
		const url = new URL(
			(location as unknown as { assign: ReturnType<typeof vi.fn> }).assign.mock.calls[0]![0]
		);
		const state = url.searchParams.get('state')!;
		expect(JSON.parse(storage.get(`${SIGNIN_KEY}${state}`)!)).toMatchObject({
			mode: 'redirect',
			back: '/series/3'
		});
		// The callback kept the answer and came back.
		storage.set(
			RETURNED_KEY,
			JSON.stringify({
				state,
				href: `https://reader.example/oauth/callback#state=${state}&access_token=r&expires_in=3600`
			})
		);
		expect(await page.finishReturn()).toEqual({
			service: 'drive',
			result: { ok: true, account: 'reader@example.com' }
		});
		expect(storage.has(RETURNED_KEY)).toBe(false);
		expect(storage.has(`${SIGNIN_KEY}${state}`)).toBe(false);
	});

	it('takes up nothing when nothing came back, or the sign-in isn’t this browser’s', async () => {
		expect(await page.finishReturn()).toBeNull();
		storage.set(RETURNED_KEY, JSON.stringify({ state: 'x', href: 'https://reader.example/' }));
		expect(await page.finishReturn()).toBeNull();
		storage.set(RETURNED_KEY, '{broken');
		expect(await page.finishReturn()).toBeNull();
	});

	it('says an answer with nothing in it', async () => {
		storage.set(`${SIGNIN_KEY}s`, JSON.stringify({ service: 'drive', verifier: '' }));
		storage.set(RETURNED_KEY, JSON.stringify({ state: 's', href: 'https://reader.example/x' }));
		expect(await page.finishReturn()).toMatchObject({ result: { ok: false, why: 'failed' } });
	});
});

describe('Google’s picker', () => {
	it('is built with the token, the key and the project, and answers what was picked', async () => {
		const seen: Record<string, unknown> = {};
		class PickerBuilder {
			cb: ((d: unknown) => void) | null = null;
			addView() {}
			enableFeature() {}
			setOAuthToken(t: string) {
				seen.token = t;
			}
			setDeveloperKey(k: string) {
				seen.key = k;
			}
			setAppId(a: string) {
				seen.appId = a;
			}
			setOrigin() {}
			setCallback(cb: (d: unknown) => void) {
				this.cb = cb;
			}
			build() {
				return {
					setVisible: () => {
						this.cb!({ action: 'loaded' });
						this.cb!({ action: 'picked', docs: [{ id: 'f1', name: 'a.cbz', parentId: 'p' }] });
					}
				};
			}
		}
		vi.stubGlobal('gapi', { load: (_: string, cb: () => void) => cb() });
		vi.stubGlobal('google', {
			picker: {
				DocsView: class {
					setIncludeFolders() {}
					setSelectFolderEnabled() {}
					setMode() {}
				},
				ViewId: { DOCS: 'docs' },
				DocsViewMode: { LIST: 'list' },
				Feature: { MULTISELECT_ENABLED: 'm', SUPPORT_DRIVES: 's' },
				PickerBuilder
			}
		});
		const a = await page.openPicker('tok');
		expect(a.action).toBe('picked');
		expect(seen).toEqual({ token: 'tok', key: 'key', appId: '42' });
	});

	it('keeps each pick, naming the folders Drive will say', async () => {
		records.set('drive', {
			...(await import('$lib/web/cloud/kept')).emptyKept('drive'),
			token: { access: 'tok', expiresAt: Date.now() + 3600_000, refresh: null, refreshUntil: null }
		});
		answer = (url) =>
			url.includes('/files/pA?fields=name') ? json({ name: 'Series A' }) : json({ error: {} }, 403);
		const k = await page.keepPicks({
			action: 'picked',
			docs: [
				{ id: 'f1', name: 'v01.cbz', parentId: 'pA' },
				{ id: 'f2', name: 'v01.cbz', parentId: 'pB' }
			]
		});
		expect(k.picks.map((p) => p.id)).toEqual(['f1', 'f2']);
		expect(k.names).toEqual({ pA: 'Series A' });
		expect((await page.dropPick('f2')).picks.map((p) => p.id)).toEqual(['f1']);
	});
});

describe('the server worker and the library', () => {
	const kept = async () => ({
		...(await import('$lib/web/cloud/kept')).emptyKept('drive'),
		account: 'reader@example.com',
		picks: [
			{ id: 'pA', name: 'Series A', folder: true, size: 0, mtime: 0, parentId: null },
			{ id: 'f1', name: 'v01.cbz', folder: false, size: 10, mtime: 0, parentId: 'pA' },
			{ id: 'f2', name: 'loose.cbz', folder: false, size: 5, mtime: 0, parentId: null }
		]
	});

	it('brings the picks in: the worker’s mount, then the library’s record', async () => {
		records.set('drive', await kept());
		answer = () => json({});
		expect(await page.bringIn('drive', 'copy')).toBe(true);
		expect(told[0]).toMatchObject({ op: 'give', service: 'drive' });
		expect((told[0]!.files as { path: string }[]).map((f) => f.path)).toEqual([
			'loose.cbz',
			'Series A/v01.cbz'
		]);
		expect(JSON.parse(String(requests.at(-1)!.init!.body))).toEqual({
			op: 'choose',
			service: 'drive',
			account: 'reader@example.com',
			way: 'copy',
			picked: { files: 2, folders: ['Series A'] }
		});
	});

	it('stops when the worker can’t take the files', async () => {
		records.set('drive', await kept());
		relayAnswer = () => ({ ok: false, error: 'no' });
		expect(await page.bringIn('drive', 'cloud')).toBe(false);
		expect(requests).toHaveLength(0);
	});

	it('says nothing of the worker outside the web edition', async () => {
		vi.stubGlobal('__tsundokuCloud', undefined);
		expect(await page.tell({ op: 'find' })).toMatchObject({ ok: false });
	});

	it('changes the way, starting a copy', async () => {
		answer = () => json({});
		await page.changeWay('drive', 'copy');
		expect(records.get('drive')!.way).toBe('copy');
		expect(told).toEqual([{ op: 'copy', service: 'drive' }]);
		await page.changeWay('drive', 'cloud');
		expect(told).toHaveLength(1);
	});

	it('starts a service’s scan through the library’s own action, or says why not', async () => {
		answer = () => new Response(JSON.stringify({ type: 'redirect', location: '/' }));
		expect(await page.scanCloud('drive')).toEqual({ started: true });
		expect((requests[0]!.init!.body as FormData).get('cloud')).toBe('drive');
		answer = () =>
			new Response(JSON.stringify({ type: 'failure', data: { scanMessage: 'SIGN IN AGAIN' } }));
		expect(await page.scanCloud('drive')).toEqual({ started: false, message: 'SIGN IN AGAIN' });
	});

	it('does not call a scan lost with the tab refused, nor started', async () => {
		// lostAnswer's failure once deserialized (takeover.ts): this file's
		// `$app/forms` is JSON.parse, so `data` is given as the object devalue reads.
		answer = () =>
			new Response(
				JSON.stringify({
					type: 'failure',
					status: 503,
					data: { lost: 'takeover', action: 'scan' }
				}),
				{ status: 503 }
			);
		expect(await page.scanCloud('drive')).toEqual({
			started: false,
			message: notDone(editionHere(), 'change')
		});
		expect(requests.at(-1)!.url).toBe('/?/scan');
	});

	it('asks what the library says, and nothing when it can’t answer', async () => {
		answer = (url) => json({ services: [], entry: url.includes('entry=7') ? { id: 'x' } : null });
		expect(await page.cloudNow()).toEqual({ services: [], entry: null });
		expect(await page.cloudNow(7)).toMatchObject({ entry: { id: 'x' } });
		answer = () => json({}, 500);
		expect(await page.cloudNow()).toBeNull();
		answer = () => {
			throw new TypeError('offline');
		};
		expect(await page.cloudNow()).toBeNull();
	});

	it('removes a service, saying how many series left, and forgets it in the worker', async () => {
		answer = () => json({ takenOut: 3 });
		expect(await page.removeCloud('drive', true)).toEqual({ removed: true, takenOut: 3 });
		expect(JSON.parse(String(requests[0]!.init!.body))).toEqual({
			op: 'remove',
			service: 'drive',
			takeOut: true
		});
		expect(told).toEqual([{ op: 'forget', service: 'drive' }]);
	});

	it('says a REMOVE lost with the tab is not confirmed, and forgets the service all the same', async () => {
		expect(editionHere()).toBe('web');
		const lost = () => lostAnswer(new Request('https://t.test/api/cloud', { method: 'POST' }));
		expect(lost().headers.get('content-type')).toMatch(/^text\/plain/);
		answer = lost;
		expect(await page.removeCloud('drive', false)).toEqual({
			removed: false,
			said: notDone('web', 'change')
		});
		answer = () => {
			throw new TypeError('Failed to fetch');
		};
		expect(await page.removeCloud('drive', false)).toEqual({
			removed: false,
			said: notDone('web', 'change')
		});
		expect(told).toEqual([
			{ op: 'forget', service: 'drive' },
			{ op: 'forget', service: 'drive' }
		]);
	});

	it('says a refused REMOVE was refused, and forgets the service all the same', async () => {
		for (const status of [500, 503]) {
			answer = () => Response.json({ message: 'no' }, { status });
			expect(await page.removeCloud('drive', false)).toEqual({
				removed: false,
				said: refusedIt('web')
			});
		}
		expect(told).toEqual([
			{ op: 'forget', service: 'drive' },
			{ op: 'forget', service: 'drive' }
		]);
	});

	it('sends the worker each word with the file as `file`', async () => {
		await page.keepFile('drive', 'f1');
		await page.keeping('drive', 'f1');
		await page.copyCloud('drive');
		await page.undoCloudCopy('drive');
		expect(told).toEqual([
			{ op: 'keep', service: 'drive', file: 'f1' },
			{ op: 'keeping', service: 'drive', file: 'f1' },
			{ op: 'copy', service: 'drive' },
			{ op: 'undo-copy', service: 'drive' }
		]);
		answer = () => json({});
		expect(await page.takeGoneOut('drive')).toBe(true);
	});

	it('signs out, keeping the picks', async () => {
		records.set('drive', {
			...(await kept()),
			token: { access: 't', expiresAt: 1, refresh: null, refreshUntil: null }
		});
		await page.signOut('drive');
		expect(records.get('drive')!.token).toBeNull();
		expect(records.get('drive')!.picks).toHaveLength(3);
	});
});

describe('a browsed service from the page', () => {
	const signedIn = async (service: 'dropbox' | 'onedrive') => ({
		...(await import('$lib/web/cloud/kept')).emptyKept(service),
		account: 'reader@example.com',
		token: { access: 'tok', expiresAt: Date.now() + 3600_000, refresh: 'r', refreshUntil: null }
	});
	const dropboxAnswers = (url: string, init?: RequestInit) => {
		const body = init?.body ? JSON.parse(String(init.body)) : {};
		if (url.endsWith('/files/get_metadata'))
			return json(
				body.path === 'id:a'
					? { '.tag': 'folder', id: 'id:a', name: 'Series A', path_display: '/Comics/Series A' }
					: { '.tag': 'file', id: 'id:l', name: 'Loose.cbz', path_display: '/Loose.cbz', size: 4 }
			);
		if (url.endsWith('/files/list_folder'))
			return json({
				entries:
					body.path === 'id:a'
						? [
								{
									'.tag': 'file',
									id: 'id:a1',
									name: 'v01.cbz',
									path_display: '/Comics/Series A/v01.cbz',
									size: 10
								}
							]
						: [{ '.tag': 'folder', id: 'id:c', name: 'Comics', path_display: '/Comics' }],
				cursor: 'c',
				has_more: false
			});
		return json({});
	};

	it('lists a folder with the kept token', async () => {
		records.set('dropbox', await signedIn('dropbox'));
		answer = dropboxAnswers;
		const top = await page.browseList('dropbox', null);
		expect(top.map((e) => e.name)).toEqual(['Comics']);
		expect((requests[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer tok');
	});

	it('keeps what was chosen, and brings it in listed whole', async () => {
		records.set('dropbox', await signedIn('dropbox'));
		answer = dropboxAnswers;
		await page.keepChoice(
			'dropbox',
			[{ id: 'id:a', path: '/Comics/Series A', name: 'Series A' }],
			[{ id: 'id:l', path: '/Loose.cbz', name: 'Loose.cbz', size: 4, mtime: 0 }]
		);
		expect(await page.bringIn('dropbox', 'cloud')).toBe(true);
		expect((told[0]!.files as { path: string }[]).map((f) => f.path)).toEqual([
			'Loose.cbz',
			'Series A/v01.cbz'
		]);
		expect(JSON.parse(String(requests.at(-1)!.init!.body))).toMatchObject({
			op: 'choose',
			service: 'dropbox',
			picked: { files: 2, folders: ['/Comics/Series A'] }
		});
	});

	it('brings in nothing for a service never signed in to', async () => {
		answer = () => json({});
		expect(await page.bringIn('onedrive', 'cloud')).toBe(true);
		expect(told[0]).toEqual({ op: 'give', service: 'onedrive', files: [] });
	});
});
