import { overwriteGetLocale } from '$lib/paraglide/runtime';
import { localeFromLang } from '$lib/i18n/locale';

/**
 * The client never decides the language itself (doc/I18N.md): the server
 * did, from the device's choice or Accept-Language, and wrote it on <html>.
 * Reading it back means the hydrated page can't disagree with the first one.
 * The web edition's shell is built once, so there web/boot.js writes it
 * before the app starts, by the decision its in-tab server makes too
 * (`tabLocale`, src/lib/i18n/locale.ts).
 */
export const init = () => {
	const locale = localeFromLang(document.documentElement.lang);
	overwriteGetLocale(() => locale);
};
