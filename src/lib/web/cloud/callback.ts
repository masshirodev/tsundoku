/**
 * The address every service sends the reader back to, `/oauth/callback`
 * (doc/WEB-CLOUD.md, "Signing in"), answered by web/boot.js before anything
 * of the app starts: the tab that comes back holds only the service's answer.
 *
 * - **A popup** (a computer): the answer goes to the tab that opened it, over
 *   a BroadcastChannel (a service's window may cut `window.opener`), and the
 *   window closes.
 * - **A redirect** (a phone, or SIGN IN IN THIS TAB): the answer is kept in
 *   this browser's storage and the tab goes back where it was; the app takes
 *   the answer up when it starts there (page.ts, `finishReturn`).
 *
 * The code is traded for tokens by the app, never here: the PKCE verifier
 * stays with the sign-in it began, in this browser's storage.
 */
import { CALLBACK_PATH } from './services.ts';

/** The channel a popup's answer travels on. */
export const OAUTH_CHANNEL = 'tsundoku-oauth';
/** A sign-in under way, by its state: `<SIGNIN_KEY><state>`. */
export const SIGNIN_KEY = 'tsundoku.cloud.signin.';
/** A redirect's answer, waiting for the app to take it up. */
export const RETURNED_KEY = 'tsundoku.cloud.returned';

/** What the app keeps of a sign-in it began, until the answer comes. */
export type Pending = {
	service: string;
	mode: 'popup' | 'redirect';
	/** PKCE's verifier (Dropbox, Microsoft). */
	verifier: string;
	/** Where a redirect comes back to. */
	back: string;
	/** A renewal with no window to see (`prompt=none`). */
	quiet: boolean;
	at: number;
};

type Win = {
	location: { href: string; pathname: string; replace(url: string): void };
	localStorage: Pick<Storage, 'getItem' | 'setItem'>;
	close(): void;
	closed?: boolean;
	BroadcastChannel?: typeof BroadcastChannel;
	setTimeout(f: () => void, ms: number): unknown;
};

/**
 * Answers the callback when this tab is at it: true when it did, and the app
 * must not start. A callback that carries no sign-in this browser began (an
 * old address, a bookmark) goes to the library instead.
 */
export function answerCallback(win: Win): boolean {
	if (win.location.pathname !== CALLBACK_PATH) return false;
	const href = win.location.href;
	const url = new URL(href);
	const state =
		new URLSearchParams(url.hash.replace(/^#/, '')).get('state') ?? url.searchParams.get('state');
	let pending: Pending | null = null;
	try {
		pending = state
			? (JSON.parse(win.localStorage.getItem(`${SIGNIN_KEY}${state}`) ?? 'null') as Pending)
			: null;
	} catch {
		pending = null;
	}
	if (!pending) {
		win.location.replace('/');
		return true;
	}
	const back = () => {
		try {
			win.localStorage.setItem(RETURNED_KEY, JSON.stringify({ state, href }));
		} catch {
			// Storage refused: the sign-in is asked again.
		}
		win.location.replace(pending.back || '/');
	};
	if (pending.mode === 'popup' && win.BroadcastChannel) {
		const channel = new win.BroadcastChannel(OAUTH_CHANNEL);
		channel.postMessage({ state, href });
		channel.close();
		win.close();
		// A window the browser won't let a script close (it was not opened as a
		// popup after all) goes on as a redirect would.
		win.setTimeout(() => {
			if (!win.closed) back();
		}, 500);
		return true;
	}
	back();
	return true;
}
