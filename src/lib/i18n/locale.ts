import { baseLocale, isLocale, locales, toLocale, type Locale } from '../paraglide/runtime.js';

/**
 * Which language a device reads tsundoku in (doc/I18N.md). AUTO follows the
 * browser (Accept-Language; its `navigator.languages` in the web edition); a choice in SETTINGS › 08 — DEVICES is this
 * cookie, set only by that choice, so AUTO stays AUTO when the browser's
 * language changes later.
 */
export const LANG_COOKIE = 'tsundoku_lang';

export type LangChoice = 'auto' | Locale;

/** The cookie's value as a locale, or none (AUTO, or something we never wrote). */
export function chosenLocale(raw: string | null | undefined): Locale | undefined {
	return raw && isLocale(raw) ? raw : undefined;
}

/** A request's cookie header, read for the language cookie alone. */
export function localeFromCookieHeader(header: string | null): Locale | undefined {
	const hit = header
		?.split(';')
		.map((c) => c.trim())
		.find((c) => c.startsWith(`${LANG_COOKIE}=`));
	return chosenLocale(hit ? decodeURIComponent(hit.slice(LANG_COOKIE.length + 1)) : undefined);
}

/**
 * The first of a browser's languages that is one of ours, matched the way
 * Paraglide's `preferredLanguage` matches Accept-Language on the self-hosted
 * server (`extractLocaleFromHeader`), so a reader lands on the same language
 * in every edition: the whole tag first, then its base (`en-GB` is `en`),
 * either without case. Ours is `pt-BR`, whose base is not a locale of ours, so
 * `pt` and `pt-PT` match nothing and the next language decides.
 */
export function localeFromLanguages(
	languages: readonly string[] | null | undefined
): Locale | undefined {
	for (const tag of languages ?? []) {
		const hit = toLocale(tag.trim()) ?? toLocale(tag.trim().split('-')[0]);
		if (hit) return hit;
	}
	return undefined;
}

/**
 * The web edition's one decision (doc/I18N.md, "Which language a device
 * reads"): the device's choice, then the browser's languages, then English.
 * Its shell is built once, so the tab makes it before the app starts
 * (web/boot.js, onto <html lang>), and the in-tab server makes the same one
 * for every request (hooks.server.ts), from the same cookie and the same list.
 */
export const tabLocale = (
	cookieHeader: string | null | undefined,
	languages: readonly string[] | null | undefined
): Locale =>
	localeFromCookieHeader(cookieHeader ?? null) ?? localeFromLanguages(languages) ?? baseLocale;

/**
 * The tab's own `navigator.languages`, carried with every request it relays
 * to the in-tab server (web/boot.js). A worker's `navigator` is not the tab's
 * to count on: Chromium driven by Playwright answers a worker in `en-US` while
 * the page has the context's locale.
 */
export const LANGUAGES_HEADER = 'x-tsundoku-languages';

/** That header's list, or none when the request did not come through the tab. */
export const languagesFromHeader = (value: string | null | undefined): string[] | undefined =>
	value
		? value
				.split(',')
				.map((l) => l.trim())
				.filter(Boolean)
		: undefined;

/**
 * This device's languages, best first, as an `Accept-Language`-shaped list for
 * BROWSE's first languages (`firstBrowseLanguages`). The self-hosted app reads
 * the request's own header. The web edition reads the tab's list, as its app
 * language does (hooks.server.ts): the relayed Accept-Language is each
 * browser's service worker's own, and can disagree with the tab.
 */
export function browserLanguages(request: Request, web: boolean = __WEB_EDITION__): string | null {
	if (!web) return request.headers.get('accept-language');
	const tab =
		languagesFromHeader(request.headers.get(LANGUAGES_HEADER)) ?? globalThis.navigator?.languages;
	return tab?.length ? tab.join(',') : null;
}

/** What <html lang> says, for the client: the server already decided (hooks.server.ts). */
export const localeFromLang = (lang: string | undefined): Locale =>
	chosenLocale(lang) ?? baseLocale;

/** Each language by its own name, as a picker lists them: a reader finds theirs without reading ours. */
export const ENDONYMS: Record<Locale, string> = {
	en: 'ENGLISH',
	'pt-BR': 'PORTUGUÊS (BRASIL)'
};

export const LOCALES: readonly Locale[] = locales;
