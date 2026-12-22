/**
 * The words of MODE's and LAYOUT's N SERIES DIFFER → list
 * (doc/SETTINGS.md): what the series reads by, its kind, and where it was
 * chosen. A novel kept R→L says so beside its own layout, or alone
 * when its layout is the default's.
 */

import { m } from '$lib/paraglide/messages';
import { kindName } from '$lib/i18n/kinds';
import { KINDS, type Kind } from '$lib/library/kinds';

/** Functions, not words: the language is the request's, known only when one is drawn. */
export const MODE_WORD: Record<string, () => string> = {
	rtl: m.settings_opt_rtl,
	ltr: m.settings_opt_ltr,
	vertical: m.settings_mode_vertical,
	paged: m.settings_opt_paged,
	scroll: m.settings_opt_scroll
};

/** One series that differs, as `modeOverrides` (settings-page.ts) gives it. */
export type ModeItem = { kind: string; direction: string | null; rtl: boolean };

/** A word the table lacks is said as it is stored. */
const word = (d: string) => (Object.hasOwn(MODE_WORD, d) ? MODE_WORD[d]() : d.toUpperCase());

export function modeLine(o: ModeItem): string {
	return [
		...(o.direction ? [word(o.direction)] : []),
		...(o.rtl ? [MODE_WORD.rtl()] : []),
		KINDS.includes(o.kind as Kind) ? kindName(o.kind as Kind) : o.kind.toUpperCase(),
		m.settings_mode_chosen()
	].join(' · ');
}
