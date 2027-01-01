/**
 * The web edition's cloud storage, from the page (doc/WEB-CLOUD.md): signing
 * in (a popup on a computer, a redirect on a phone or when the popup is
 * blocked), Google's picker, and the words to the server worker (through
 * web/boot.js' relay, `window.__tsundokuCloud`) and to the library
 * (`/api/cloud`, `?/scan`).
 */
import { deserialize } from '$app/forms';
import { OAUTH_CHANNEL, RETURNED_KEY, SIGNIN_KEY, type Pending } from './callback';
import { browseOf, clientOf, tokenFor, withToken, type TokenStore } from './client';
import type { BrowseEntry } from './browse';
import {
	addPicks,
	driveFiles,
	driveFolderName,
	unnamedParents,
	type DrivePick,
	type PickerAnswer,
	picksOf
} from './drive';
import {
	readKept,
	updateKept,
	type ChosenFile,
	type ChosenFolder,
	type CloudKept,
	type CloudWay
} from './kept';
import {
	authorizeUrl,
	challengeOf,
	exchangeCode,
	failureOf,
	parseCallback,
	randomString,
	SignInError,
	tokenOfFragment,
	type Token
} from './oauth';
import { cloudConfig, redirectUri, type CloudService } from './services';
import { editionHere } from '../room';
import { takenOver } from '../takeover';
import { nobodyAnswered, notDone, refusedIt } from '../words';
import type { CloudAnswer, CloudEntry } from './view';

/** How a sign-in ended. */
export type SignedIn =
	| { ok: true; account: string }
	| { ok: false; why: 'refused' | 'popup' | 'cancelled' | 'quiet' | 'failed'; message?: string };

const pageFetch = (input: string, init?: RequestInit) => fetch(input, init);

export const tokenStore: TokenStore = {
	read: (service) => readKept(service),
	write: async (service, token) => {
		await updateKept(service, (k) => ({ ...k, token }));
	}
};

/** The service's token now, renewed with no window where it can be; else `SignInError('quiet')`. */
export const pageToken = (service: CloudService): Promise<string> =>
	tokenFor(service, cloudConfig(), tokenStore, pageFetch, Date.now());

type Waiting = { state: string; resolve: (r: SignedIn) => void; popup: Window | null };
let waiting: Waiting | null = null;

/** CANCEL in the waiting band: the window is closed if it can be, and nothing is kept. */
export function cancelSignIn(): void {
	const w = waiting;
	waiting = null;
	if (!w) return;
	try {
		w.popup?.close();
	} catch {
		// A window another site owns now may refuse it.
	}
	forgetPending(w.state);
	w.resolve({ ok: false, why: 'cancelled' });
}

/** SHOW IT AGAIN: the service's window, brought forward. */
export function showSignIn(): void {
	try {
		waiting?.popup?.focus();
	} catch {
		// Nothing to bring forward.
	}
}

function forgetPending(state: string) {
	try {
		localStorage.removeItem(`${SIGNIN_KEY}${state}`);
	} catch {
		// Storage refused: nothing was kept.
	}
}

/**
 * Signs in to a service, in its own window. A computer opens a popup; a
 * phone, or a popup the browser blocked and the reader chose SIGN IN IN THIS
 * TAB for, goes by redirect, and this tab leaves (finished by `finishReturn`
 * when it comes back). `quiet` renews a sign-in without showing anything,
 * or fails (`quiet`); it still needs the reader's tap to open its window.
 *
 * The popup is opened before anything is awaited: a browser lets a page open
 * a window only within the tap that asked for it.
 */
export async function signIn(
	service: CloudService,
	opts: { redirect?: boolean; quiet?: boolean; hint?: string; back?: string } = {}
): Promise<SignedIn> {
	// A sign-in still waiting is let go: its window is the one reused below.
	if (waiting) {
		const was = waiting;
		waiting = null;
		forgetPending(was.state);
		was.resolve({ ok: false, why: 'cancelled' });
	}
	const popup = opts.redirect
		? null
		: window.open('about:blank', 'tsundoku-signin', 'popup,width=520,height=680');
	if (!opts.redirect && !popup) return { ok: false, why: 'popup' };
	const state = randomString(32);
	const verifier = service === 'drive' ? '' : randomString(64);
	const pending: Pending = {
		service,
		mode: opts.redirect ? 'redirect' : 'popup',
		verifier,
		back: opts.back ?? `${location.pathname}${location.search}`,
		quiet: opts.quiet === true,
		at: Date.now()
	};
	try {
		localStorage.setItem(`${SIGNIN_KEY}${state}`, JSON.stringify(pending));
	} catch {
		popup?.close();
		return { ok: false, why: 'failed', message: 'this browser keeps no data for the site' };
	}
	const url = authorizeUrl(service, cloudConfig(), {
		redirect: redirectUri(location.origin),
		state,
		challenge: verifier ? await challengeOf(verifier) : undefined,
		prompt: opts.quiet ? 'none' : undefined,
		hint: opts.hint
	});
	if (opts.redirect) {
		location.assign(url);
		// The tab leaves; what follows is `finishReturn` on its way back.
		return new Promise<SignedIn>(() => {});
	}
	popup!.location.href = url;
	return new Promise<SignedIn>((resolve) => {
		const channel = new BroadcastChannel(OAUTH_CHANNEL);
		const done = (r: SignedIn) => {
			channel.close();
			if (waiting?.state === state) waiting = null;
			resolve(r);
		};
		waiting = { state, resolve: done, popup };
		channel.onmessage = ({ data }) => {
			if (data?.state !== state) return;
			// The popup's own answer: what a redirect would have kept is not needed.
			try {
				localStorage.removeItem(RETURNED_KEY);
			} catch {
				// Nothing kept.
			}
			void complete(service, String(data.href), pending).then(done);
			forgetPending(state);
		};
	});
}

/** The service's answer, made into a sign-in kept in this browser. */
async function complete(service: CloudService, href: string, pending: Pending): Promise<SignedIn> {
	const cb = parseCallback(href);
	if (!cb) return { ok: false, why: 'failed', message: 'the service answered nothing' };
	if (cb.error) {
		const why = failureOf(cb.error);
		return { ok: false, why: why === 'failed' ? 'failed' : why, message: cb.error };
	}
	try {
		const now = Date.now();
		const token: Token =
			service === 'drive'
				? tokenOfFragment(cb, now)
				: await exchangeCode(
						service,
						cloudConfig(),
						{
							code: cb.code ?? '',
							verifier: pending.verifier,
							redirect: redirectUri(location.origin)
						},
						pageFetch,
						now
					);
		const account = await clientOf(service)
			.account(pageFetch, token.access)
			.catch(() => '');
		await updateKept(service, (k) => ({ ...k, token, account: account || k.account }));
		return { ok: true, account };
	} catch (e) {
		if (e instanceof SignInError)
			return { ok: false, why: e.why === 'failed' ? 'failed' : e.why, message: e.message };
		return { ok: false, why: 'failed', message: String((e as Error)?.message ?? e) };
	}
}

/**
 * A redirect's answer, kept by the callback (callback.ts), taken up once the
 * app has started where the reader was: the sign-in finished, or why not.
 */
export async function finishReturn(): Promise<{ service: CloudService; result: SignedIn } | null> {
	let kept: { state: string; href: string } | null;
	try {
		kept = JSON.parse(localStorage.getItem(RETURNED_KEY) ?? 'null');
		localStorage.removeItem(RETURNED_KEY);
	} catch {
		kept = null;
	}
	if (!kept) return null;
	let pending: Pending | null;
	try {
		pending = JSON.parse(localStorage.getItem(`${SIGNIN_KEY}${kept.state}`) ?? 'null');
	} catch {
		pending = null;
	}
	forgetPending(kept.state);
	if (!pending) return null;
	const service = pending.service as CloudService;
	return { service, result: await complete(service, kept.href, pending) };
}

/** SIGN OUT (note n6): the sign-in is forgotten here; the picks and anything kept stay. */
export async function signOut(service: CloudService): Promise<void> {
	await updateKept(service, (k) => ({ ...k, token: null }));
}

// ---- Google's picker -------------------------------------------------------

type Gapi = { load(name: string, cb: () => void): void };
type PickerNS = {
	DocsView: new (id?: unknown) => {
		setIncludeFolders(b: boolean): unknown;
		setSelectFolderEnabled(b: boolean): unknown;
		setMode(m: unknown): unknown;
	};
	ViewId: { DOCS: unknown };
	DocsViewMode: { LIST: unknown };
	Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
	PickerBuilder: new () => Record<string, (...a: unknown[]) => unknown> & {
		build(): { setVisible(v: boolean): void };
	};
};

let pickerReady: Promise<PickerNS> | null = null;

/** Google's picker script, loaded once, from Google: the window is Google's own. */
function loadPicker(): Promise<PickerNS> {
	pickerReady ??= new Promise<PickerNS>((resolve, reject) => {
		const done = () =>
			(window as unknown as { gapi: Gapi }).gapi.load('picker', () =>
				resolve((window as unknown as { google: { picker: PickerNS } }).google.picker)
			);
		if ((window as unknown as { gapi?: Gapi }).gapi) return done();
		const s = document.createElement('script');
		s.src = 'https://apis.google.com/js/api.js';
		s.onload = done;
		s.onerror = () => {
			pickerReady = null;
			reject(new Error('Google’s picker could not be loaded'));
		};
		document.head.append(s);
	});
	return pickerReady;
}

/**
 * Google's picker, over this tab: folders shown and selectable (so a folder
 * picked on its own can be named as one), several at once, shared drives
 * too. Resolves with what was picked, or nothing when it was closed.
 */
export async function openPicker(token: string): Promise<PickerAnswer> {
	const picker = await loadPicker();
	const c = cloudConfig();
	return new Promise<PickerAnswer>((resolve) => {
		const view = new picker.DocsView(picker.ViewId.DOCS);
		view.setIncludeFolders(true);
		view.setSelectFolderEnabled(true);
		const b = new picker.PickerBuilder();
		b.addView(view);
		b.enableFeature(picker.Feature.MULTISELECT_ENABLED);
		b.enableFeature(picker.Feature.SUPPORT_DRIVES);
		b.setOAuthToken(token);
		b.setDeveloperKey(c.googlePickerKey);
		b.setAppId(c.googleProjectNumber);
		b.setOrigin(location.origin);
		b.setCallback((data: unknown) => {
			const a = data as PickerAnswer;
			if (a.action === 'picked' || a.action === 'cancel') resolve(a);
		});
		b.build().setVisible(true);
	});
}

/**
 * What the picker gave, added to what was picked before (ADD MORE adds,
 * nothing is replaced), with the folders' names Drive will say.
 */
export async function keepPicks(answer: PickerAnswer): Promise<CloudKept> {
	const more = picksOf(answer);
	const k = await updateKept('drive', (was) => ({ ...was, picks: addPicks(was.picks, more) }));
	const ask = unnamedParents(k.picks, k.names);
	if (ask.length === 0) return k;
	const token = await pageToken('drive');
	const names: Record<string, string> = { ...k.names };
	for (const id of ask.slice(0, 50)) {
		const name = await driveFolderName(pageFetch, token, id).catch(() => null);
		if (name) names[id] = name;
	}
	return updateKept('drive', (was) => ({ ...was, names }));
}

/** A pick taken back on the screen after the picker (a folder picked without its files, say). */
export async function dropPick(id: string): Promise<CloudKept> {
	return updateKept('drive', (was) => ({
		...was,
		picks: was.picks.filter((p: DrivePick) => p.id !== id)
	}));
}

// ---- The server worker and the library -----------------------------------

type Answer = { ok: boolean; error?: string; kind?: string; [k: string]: unknown };

/** A word to the server worker, through the tab that leads. */
export function tell(message: Record<string, unknown>): Promise<Answer> {
	const relay = (window as { __tsundokuCloud?: (m: unknown) => Promise<Answer> }).__tsundokuCloud;
	if (!relay) return Promise.resolve({ ok: false, error: 'not in the web edition' });
	return relay(message);
}

/** What the library says of every service now, and of a chapter when asked. */
export async function cloudNow(
	entry?: number
): Promise<{ services: CloudAnswer[]; entry: CloudEntry } | null> {
	try {
		const r = await fetch(entry === undefined ? '/api/cloud' : `/api/cloud?entry=${entry}`);
		return r.ok ? await r.json() : null;
	} catch {
		return null;
	}
}

async function post(body: Record<string, unknown>): Promise<boolean> {
	const r = await fetch('/api/cloud', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return r.ok;
}

/**
 * The files as listed now become the service's folder, here and in the
 * library: Drive's from its picks, Dropbox's and OneDrive's by listing each
 * chosen folder whole.
 */
export async function bringIn(service: CloudService, way: CloudWay): Promise<boolean> {
	const was = (await readKept(service)) ?? null;
	const files =
		service === 'drive'
			? driveFiles(was?.picks ?? [], was?.names ?? {})
			: was
				? (
						await withToken(service, cloudConfig(), tokenStore, pageFetch, (t) =>
							clientOf(service).relist(pageFetch, t, was)
						)
					).files
				: [];
	const k = await updateKept(service, (x) => ({ ...x, way, files }));
	const a = await tell({ op: 'give', service, files: k.files });
	if (!a.ok) return false;
	const folders =
		service === 'drive'
			? [
					...new Set(
						k.files
							.map((f) => f.path.split('/'))
							.filter((p) => p.length > 1)
							.map((p) => p[0]!)
					)
				]
			: k.folders.map((f) => f.path);
	return post({
		op: 'choose',
		service,
		account: k.account,
		way,
		picked: { files: k.files.length, folders }
	});
}

/** A folder of a browsed service, for its screen: its own entries, or all under it. */
export const browseList = (
	service: CloudService,
	id: string | null,
	deep = false
): Promise<BrowseEntry[]> =>
	withToken(service, cloudConfig(), tokenStore, pageFetch, (t) =>
		browseOf(service).list(pageFetch, t, id, deep)
	);

/** What the reader chose in the browse screen, kept so a later visit shows it again. */
export const keepChoice = (
	service: CloudService,
	folders: ChosenFolder[],
	chosen: ChosenFile[]
): Promise<CloudKept> => updateKept(service, (k) => ({ ...k, folders, chosen }));

/** CHANGE: copied in, or read from the cloud; a copy starts at once. */
export async function changeWay(service: CloudService, way: CloudWay): Promise<void> {
	await updateKept(service, (k) => ({ ...k, way }));
	await post({ op: 'way', service, way });
	if (way === 'copy') await tell({ op: 'copy', service });
}

/** The scan of one service, through the library's own `?/scan` (doc/WEB-CLOUD.md, "The scan"). */
export async function scanCloud(
	service: CloudService
): Promise<{ started: boolean; message?: string }> {
	const form = new FormData();
	form.set('cloud', service);
	const r = await fetch('/?/scan', {
		method: 'POST',
		body: form,
		headers: { 'x-sveltekit-action': 'true' }
	});
	const a = deserialize(await r.text());
	// Lost with the tab that ran the server (takeover.ts): the scan may have
	// started, so it is not said to have, nor called refused. SETTINGS and the
	// sidebar's row read `/api/cloud` again after, which shows one that did.
	if (a.type === 'failure' && takenOver(a.data))
		return { started: false, message: notDone(editionHere(), 'change') };
	if (a.type === 'failure') return { started: false, message: String(a.data?.scanMessage ?? '') };
	return { started: a.type === 'redirect' || a.type === 'success' };
}

/** COPY IN: every file not kept yet, into this browser; the progress is `/api/cloud`'s `copy`. */
export const copyCloud = (service: CloudService) => tell({ op: 'copy', service });

/** UNDO ALL: nothing of the copy is kept. */
export const undoCloudCopy = (service: CloudService) => tell({ op: 'undo-copy', service });

/** A chapter's file kept here before it opens (Later-Open); its progress is `keeping`. */
// The file's id travels as `file`: `id` is the relay's own, matching each answer to its word.
export const keepFile = (service: CloudService, id: string) =>
	tell({ op: 'keep', service, file: id });
export const keeping = (service: CloudService, id: string) =>
	tell({ op: 'keeping', service, file: id });

/** REMOVE's answer: confirmed with the series it took out, or the line its sheet says. */
export type CloudRemoved = { removed: true; takenOut: number } | { removed: false; said: string };

/**
 * REMOVE (note n6): the sign-in is forgotten, the copy deleted, the series
 * kept or taken out; nothing in the cloud is touched. The worker forgets the
 * service whatever the library answered: the reader asked for REMOVE, and the
 * library's next answer says what it still reads. An answer lost with the tab
 * is not confirmed (`nobodyAnswered`), never called refused.
 */
export async function removeCloud(service: CloudService, takeOut: boolean): Promise<CloudRemoved> {
	const r = await fetch('/api/cloud', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ op: 'remove', service, takeOut })
	}).catch(() => null);
	await tell({ op: 'forget', service });
	if (r?.ok)
		return { removed: true, takenOut: ((await r.json()) as { takenOut?: number }).takenOut ?? 0 };
	if (!r || nobodyAnswered(editionHere(), r))
		return { removed: false, said: notDone(editionHere(), 'change') };
	return { removed: false, said: refusedIt(editionHere()) };
}

/** TAKE THE N OUT (Err-Gone): the gone files' chapters leave the library. */
export const takeGoneOut = (service: CloudService) => post({ op: 'gone-out', service });
