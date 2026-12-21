/**
 * Keeping the web edition's library (doc/WEB-EDITION.md, "Keeping the
 * library"). The library lives in the browser's own storage, which a browser
 * may clear under disk pressure unless the site has asked it not to
 * (`navigator.storage.persist()`). Chrome and Edge decide silently; Firefox
 * asks the visitor. The answer is the browser's to give, so this only reads
 * it, asks, and says what is true.
 *
 * Asked after the first series is added, never on arrival (the owner's choice,
 * 2026-11-25, from the handoff `web-edition-start`); SETTINGS can ask again.
 * Whether it was ever asked is remembered here, because a browser that said
 * no and one never asked both answer `persisted() === false`.
 */

import type { Edition } from '../library/start.ts';
import { m } from '../paraglide/messages.js';
import { keptPlace } from './words.ts';

/** What SETTINGS needs to know about the library's storage. */
export type KeepState = {
	/** The browser has agreed not to clear the site's storage by itself. */
	persisted: boolean;
	/** This browser was asked, here or earlier: a `false` above is then its answer. */
	asked: boolean;
	/** Its name, for "FIREFOX SAID NO"; null when unknown. */
	browser: string | null;
};

/** The browser's name as the screens say it, from its user agent. Edge first: it names Chrome too. */
export function browserName(userAgent: string): string | null {
	if (/\bEdg\//.test(userAgent)) return 'EDGE';
	if (/\bFirefox\//.test(userAgent)) return 'FIREFOX';
	if (/\bChrome\//.test(userAgent)) return 'CHROME';
	if (/\bSafari\//.test(userAgent)) return 'SAFARI';
	return null;
}

/**
 * A browser as the screens name it: `caps` in a label (FIREFOX, THE BROWSER),
 * `first` to start a sentence and `within` inside one (Firefox; Your browser,
 * your browser). `brand` is `browserName`'s answer, null when it has none, so
 * nothing compares a fallback's words.
 */
export function browserWords(brand: string | null): {
	caps: string;
	first: string;
	within: string;
} {
	const title = brand && brand.charAt(0) + brand.slice(1).toLowerCase();
	return {
		caps: brand ?? m.folder_browser_unknown_caps(),
		first: title || m.folder_browser_unknown_first(),
		within: title || m.folder_browser_unknown()
	};
}

/** What SETTINGS says (handoff `web-edition-start`, `Keep-Refused`). */
export type KeepLines = {
	/** The standing band over SETTINGS, or none. */
	band: { title: string; detail: string } | null;
	kept: { name: string; meta: string; ask: string | null };
	cleared: { name: string; meta: string };
};

/**
 * @param on the edition: in a tab the library is the browser's site data; on
 *   THIS PHONE it is the app's own storage, which no browser's answer decides
 * @param device how SETTINGS names this device, `THIS TABLET`
 * @param saved whether the library was ever saved to a file, in words: CLEARED BY's end
 */
export function keepLines(on: Edition, s: KeepState, device: string, saved: string): KeepLines {
	const noCopy = m.keep_no_copy({ saved });
	if (on === 'local')
		return {
			band: null,
			kept: { name: m.keep_local_where(), meta: keptPlace(on), ask: null },
			cleared: { name: m.keep_local_cleared(), meta: noCopy }
		};
	const where = m.keep_where({ device: device.toLowerCase() });
	const who = s.browser ?? m.folder_browser_unknown_caps();
	if (s.persisted)
		return {
			band: null,
			kept: { name: where, meta: m.keep_kept_meta({ browser: who }), ask: null },
			cleared: { name: m.keep_cleared_you(), meta: noCopy }
		};
	const cleared = { name: m.keep_cleared_browser(), meta: noCopy };
	if (!s.asked)
		return {
			band: null,
			kept: { name: where, meta: m.keep_not_asked(), ask: m.keep_ask() },
			cleared
		};
	return {
		band: {
			title: m.keep_band_title(),
			detail: s.browser ? m.keep_band_detail({ browser: s.browser }) : m.keep_band_detail_unnamed()
		},
		kept: { name: where, meta: m.keep_refused_meta({ browser: who }), ask: m.keep_ask_again() },
		cleared
	};
}

/** Where "it was asked" is remembered: this browser's own storage, like the library. */
export const ASKED_KEY = 'tsundoku-keep-asked';

/** The parts of the browser this reads, so a spec can stand in for them. */
export type KeepEnv = {
	storage?: Pick<StorageManager, 'persist' | 'persisted'>;
	local: Pick<Storage, 'getItem' | 'setItem'>;
	userAgent: string;
};

const browserEnv = (): KeepEnv => ({
	storage: navigator.storage,
	local: localStorage,
	userAgent: navigator.userAgent
});

export async function readKeep(env: KeepEnv = browserEnv()): Promise<KeepState> {
	return {
		persisted: (await env.storage?.persisted?.()) ?? false,
		asked: env.local.getItem(ASKED_KEY) !== null,
		browser: browserName(env.userAgent)
	};
}

/**
 * Asks the browser to keep the library, and remembers that it asked. Firefox
 * shows its own prompt, which needs a tap to reach it: call this from one.
 */
export async function askToKeep(env: KeepEnv = browserEnv()): Promise<KeepState> {
	const granted = (await env.storage?.persist?.()) ?? false;
	env.local.setItem(ASKED_KEY, new Date().toISOString());
	return { ...(await readKeep(env)), persisted: granted };
}

/**
 * What the first ADD does about keeping the library (handoff
 * `web-edition-start`, `Keep-Ask`; c1123), once per browser:
 *
 * - `band`: Firefox asks the visitor itself, and only from a tap, so a band
 *   under ADDED offers it: KEEP THIS LIBRARY IN FIREFOX / ASK FIREFOX →.
 * - `silent`: Chrome and Edge decide without asking anyone: ask at once, and
 *   say nothing unless they say no (SETTINGS' band says that).
 * - `none`: asked already, or already kept.
 *
 * Any other browser is asked silently too: one that prompts will prompt, and
 * one that doesn't decides, as Chrome does.
 */
export function onFirstAdd(s: KeepState): 'band' | 'silent' | 'none' {
	if (s.persisted || s.asked) return 'none';
	return s.browser === 'FIREFOX' ? 'band' : 'silent';
}

/** The band's words, for the browser that asks (Keep-Ask); `browser` null when it has no name. */
export function keepAskBand(browser: string | null): {
	title: string;
	detail: string;
	action: string;
} {
	const who = browser ?? m.folder_browser_unknown_caps();
	return {
		title: m.keep_ask_title({ browser: who }),
		detail: m.keep_ask_detail({ browser: who }),
		action: browser ? m.keep_ask_action({ browser }) : m.keep_ask_action_unnamed()
	};
}
