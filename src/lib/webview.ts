/**
 * The engine's headless WebView, in tsundoku's words (doc/EXTENSION-ENGINE.md,
 * "Cloudflare and WebView extensions"; tsundoku-engine's doc/FORK.md, "Headless WebView"). The
 * engine runs extensions that use `android.webkit.WebView` in a Chromium
 * nobody sees, downloaded the first time one needs it, when the launcher starts
 * it with `ENGINE_WEBVIEW=on`. Off by default: it runs sites' scripts in
 * Chromium 111, unsandboxed, so an install turns it on in SETTINGS.
 *
 * Pure, so the server, the pages and the tests share one reading of the
 * engine's answers and one set of words for them.
 */

import { m } from './paraglide/messages.js';
import { num } from './i18n/format.ts';

/** `GET /webview`'s `state`. */
export type WebViewState = 'off' | 'idle' | 'starting' | 'ready' | 'failed';

/** `GET /webview`, and the `webview` object on a WebView extension's error. */
export type WebViewStatus = {
	state: WebViewState;
	/** While starting: locating, downloading, extracting, installing, initializing, starting. */
	phase: string | null;
	/** While downloading. */
	percent: number | null;
	/** When failed: why, written by the engine for a person to act on. */
	error: string | null;
	openPages: number;
	waitingPages: number;
	/** Where Chromium lives, as the engine says (only while on). */
	dir: string | null;
};

const STATES: readonly WebViewState[] = ['off', 'idle', 'starting', 'ready', 'failed'];

const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

/** The engine's status object, or null when `v` isn't one (an older engine answers 404). */
export function parseWebViewStatus(v: unknown): WebViewStatus | null {
	if (!v || typeof v !== 'object') return null;
	const o = v as Record<string, unknown>;
	const state = STATES.find((s) => s === o.state);
	if (!state) return null;
	const percent = finite(o.percent);
	return {
		state,
		phase: str(o.phase),
		percent: percent === null ? null : Math.max(0, Math.min(100, Math.round(percent))),
		error: str(o.error),
		openPages: finite(o.openPages) ?? 0,
		waitingPages: finite(o.waitingPages) ?? 0,
		dir: str(o.dir)
	};
}

/**
 * Whether this install's engine runs WebView extensions:
 *
 * - `on`: it does (`/capabilities` says `webview: true`);
 * - `off`: it could, and this install has it turned off (`webview: false`);
 * - `unsupported`: an engine older than the support (no `webview` at all);
 * - `unknown`: the engine isn't answering, and nothing else says.
 *
 * `switchOn` is SETTINGS' switch where the launcher reads it (null where the
 * engine is started some other way): while the engine is down, or restarting
 * to take a change, the switch is what the install has asked for.
 */
export type WebViewSupport = 'on' | 'off' | 'unsupported' | 'unknown';

export function webviewSupport(caps: unknown, switchOn: boolean | null): WebViewSupport {
	if (!caps || typeof caps !== 'object')
		return switchOn === null ? 'unknown' : switchOn ? 'on' : 'off';
	const c = caps as Record<string, unknown>;
	if (!('webview' in c)) return 'unsupported';
	return c.webview === true ? 'on' : 'off';
}

/** What Chromium costs to download, rounded (169-186 MB per platform; FORK.md). */
export const CHROMIUM_MB = 180;

/**
 * "NEEDS A WEBVIEW", the quiet mark on an extension and its sources that use
 * one. An identity as well as words: pages compare a mark with it to know the
 * install can give one, so it stays in English; `needsWord` draws it.
 */
export const NEEDS = 'NEEDS A WEBVIEW';

/** NEEDS in the reader's language, where it is drawn. */
export const needsWord = (): string => m.webview_needs();

/** A page's mark as drawn: NEEDS in the reader's language, any other as it came. */
export const markWord = (mark: string | null): string =>
	mark === NEEDS ? needsWord() : (mark ?? '');

/**
 * The mark, said in words when this install can't give it one. Where it can,
 * the mark is NEEDS itself, since pages compare it with NEEDS.
 */
export function webviewMark(support: WebViewSupport, o?: Say): string {
	if (support === 'off') return m.webview_needs_off({}, o);
	if (support === 'unsupported') return m.webview_needs_unsupported({}, o);
	return NEEDS;
}

/**
 * `{ locale: 'en' }` where a line is thrown and may be kept (`webviewFailure`):
 * a stored line stays in English. Absent, the reader's language.
 */
type Say = { locale: 'en' } | undefined;
const ENGLISH: Say = { locale: 'en' };

/** Each starting phase's word, by the engine's name for it; any other is STARTING. */
const PHASES: Record<string, (i: object, o?: Say) => string> = {
	locating: m.webview_phase_locating,
	downloading: m.webview_phase_downloading,
	extracting: m.webview_phase_extracting,
	installing: m.webview_phase_installing
};

/** A starting phase in a word: "UNPACKING". */
const phaseWord = (phase: string | null, o?: Say): string =>
	phase !== null && Object.hasOwn(PHASES, phase)
		? PHASES[phase]({}, o)
		: m.webview_phase_starting({}, o);

/**
 * SETTINGS' state line: "NOT NEEDED YET", "DOWNLOADING 40 %", "READY · 1 PAGE
 * OPEN", or "FAILED: <the engine's words>". `status` is null when the engine
 * didn't answer `/webview`.
 */
export function stateLine(status: WebViewStatus | null, support: WebViewSupport): string {
	if (support === 'unsupported') return m.webview_state_unsupported();
	if (!status) return support === 'off' ? m.settings_off() : m.webview_state_silent();
	switch (status.state) {
		case 'off':
			return m.settings_off();
		case 'idle':
			return m.webview_state_idle();
		case 'starting':
			return status.phase === 'downloading' && status.percent !== null
				? m.webview_state_downloading({ percent: num(status.percent) })
				: phaseWord(status.phase);
		case 'ready':
			return [
				m.webview_state_ready(),
				m.webview_state_open({ count: status.openPages, n: num(status.openPages) }),
				status.waitingPages ? m.webview_state_waiting({ n: num(status.waitingPages) }) : ''
			]
				.filter(Boolean)
				.join(' · ');
		case 'failed':
			return m.webview_state_failed({ error: status.error ?? m.webview_no_reason() });
	}
}

/**
 * The line where a WebView extension was installed or first opened, while
 * Chromium comes: "GETTING THE BROWSER THIS SOURCE NEEDS · 40 % OF ABOUT 180
 * MB". When it failed, the engine's own words, which are written for people.
 * Null when there's nothing to say (ready, idle, off).
 */
export function firstUseLine(status: WebViewStatus | null, o?: Say): string | null {
	if (!status) return null;
	if (status.state === 'failed') return status.error ?? m.webview_first_failed({}, o);
	if (status.state !== 'starting') return null;
	const n = (v: number) => (o ? String(v) : num(v));
	const mb = n(CHROMIUM_MB);
	if (status.phase === 'downloading' && status.percent !== null)
		return m.webview_first_percent({ percent: n(status.percent), mb }, o);
	if (status.phase === null || status.phase === 'locating' || status.phase === 'downloading')
		return m.webview_first_about({ mb }, o);
	return m.webview_first_phase({ phase: phaseWord(status.phase, o) }, o);
}

/**
 * A call to a WebView extension that failed while its browser wasn't there:
 * what to say instead of the extension's own "timed out", and whether asking
 * again can help yet. Starting: wait, no RETRY (the page asks how it goes and
 * offers RETRY once it's ready). Failed: the engine's reason. Off: this
 * install turned it off. Null for a status in which the extension's own words
 * stand (ready, idle): its WebView was there, so the failure is the site's.
 * Its line is thrown as the call's error and can be kept (the download
 * queue's), so it is English whatever the request's language: a page that
 * draws it translates it there.
 */
export function webviewFailure(
	status: WebViewStatus | null
): { line: string; state: 'starting' | 'failed' | 'off' } | null {
	if (!status) return null;
	if (status.state === 'starting')
		return {
			line: firstUseLine(status, ENGLISH) ?? m.webview_first({}, ENGLISH),
			state: 'starting'
		};
	if (status.state === 'failed') return { line: firstUseLine(status, ENGLISH)!, state: 'failed' };
	if (status.state === 'off') return { line: webviewMark('off', ENGLISH), state: 'off' };
	return null;
}

/**
 * A failed call's reason as a page's settled answer carries it (a string):
 * `webview:<state>:<line>`, so the page can draw the WebView's band instead
 * of the extension's own "timed out". `parseWebViewError` reads it back.
 */
export const webviewError = (state: 'starting' | 'failed' | 'off', line: string) =>
	`webview:${state}:${line}`;

export function parseWebViewError(
	error: string
): { state: 'starting' | 'failed' | 'off'; line: string } | null {
	const hit = /^webview:(starting|failed|off):([\s\S]*)$/.exec(error);
	return hit ? { state: hit[1] as 'starting' | 'failed' | 'off', line: hit[2] } : null;
}

/** "359 MB", for Chromium's folder. */
export function sizeWords(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
	return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
