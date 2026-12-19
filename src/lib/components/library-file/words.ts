import { num, upper } from '$lib/i18n/format';
import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { isTablet } from '$lib/app/servers';
import { formatBytes } from '$lib/library/series';
import type { Edition } from '$lib/library/start';

/**
 * The words of SAVE that depend on where the library is or on a number
 * (doc/LIBRARY-FILE.md, "The screen"). What names a place takes the edition.
 */

/** 340 MB, never 340.0: a round number is said as one. */
export const size = (bytes: number): string =>
	(formatBytes(bytes) || '0 B').replace(/\.0 /, ' ').replace('.', decimal());
const decimal = () => (1.5).toLocaleString(getLocale()).charAt(1);

/** 3 DEC, and with the time 3 DEC, 22:10: day first in every language, as the app writes it. */
export function when(at: number, time = false): string {
	const d = new Date(at);
	const month = d.toLocaleDateString(getLocale(), { month: 'short' }).replace(/\.$/, '');
	const year = d.getFullYear() === new Date().getFullYear() ? '' : ` ${d.getFullYear()}`;
	const day = upper(`${d.getDate()} ${month}${year}`);
	if (!time) return day;
	const two = (n: number) => String(n).padStart(2, '0');
	return `${day}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The parts that say something, in one line. */
export const line = (...parts: (string | false | null | undefined)[]): string =>
	parts.filter(Boolean).join(' · ');

export const series = (n: number) => m.save_sum_series({ count: n, n: num(n) });

/** Where the file goes, before it does. */
export const goesTo = (on: Edition): string =>
	on === 'local' ? m.save_to_android() : m.save_to_downloads();

/** Whose name the file has. */
export const namedFor = (on: Edition, tablet = isTablet()): string =>
	on === 'self'
		? m.save_named_self()
		: on === 'web'
			? m.save_named_web()
			: tablet
				? m.save_named_tablet()
				: m.save_named_phone();

/** The chapters kept here, which stay here. */
export function keptHere(on: Edition, bytes: number, tablet = isTablet()): string {
	const s = { size: size(bytes) };
	if (on === 'self') return m.save_not_self(s);
	if (on === 'web') return m.save_not_web(s);
	return tablet ? m.save_not_tablet(s) : m.save_not_phone(s);
}

export const uninstalling = (tablet = isTablet()): string =>
	tablet ? m.save_row_uninstall_tablet() : m.save_row_uninstall_phone();

/** 212 PICTURES · 38 CLIPS · 340 MB · why. Chosen covers are in the size alone. */
export function picturesLine(p: {
	pages: number;
	clips: number;
	covers: number;
	bytes: number;
}): string {
	if (p.pages + p.clips + p.covers === 0) return m.save_pictures_none();
	return line(
		p.pages > 0 && m.save_pictures_n({ count: p.pages, n: num(p.pages) }),
		p.clips > 0 && m.save_clips_n({ count: p.clips, n: num(p.clips) }),
		size(p.bytes),
		m.save_pictures_why()
	);
}

/** ABOUT 40 SECONDS LEFT, by tens, then by minutes: closer than that it isn't known. */
export function left(ms: number): string {
	const s = ms / 1000;
	if (s < 55) return m.save_left_seconds({ n: num(Math.max(10, Math.ceil(s / 10) * 10)) });
	const n = Math.max(1, Math.round(s / 60));
	return m.save_left_minutes({ count: n, n: num(n) });
}

// ---- opening one -----------------------------------------------------------------------

/** 22:10 today, and with its day on any other: `2 DEC, 22:10`. */
export const atTime = (at: number): string =>
	new Date(at).toDateString() === new Date().toDateString()
		? when(at, true).split(', ').at(-1)!
		: when(at, true);

/** Where a file was saved, as its bar says it. */
export function savedWhere(
	from: { install: string; edition: Edition; savedAt: number } | null
): string {
	if (!from) return '';
	const day = when(from.savedAt);
	if (from.edition === 'web') return m.open_saved_web({ when: day });
	// The phone's model, or the plain word when nobody said it (server/library-file/name.ts).
	if (from.edition === 'local' && from.install === 'phone')
		return m.open_saved_local_plain({ when: day });
	const name = upper(from.install);
	return from.edition === 'local'
		? m.open_saved_local({ name, when: day })
		: m.open_saved_self({ name, when: day });
}

export function tookWords(ms: number): string {
	const s = Math.max(1, Math.round(ms / 1000));
	if (s < 90) return m.open_took_seconds({ count: s, n: num(s) });
	const n = Math.round(s / 60);
	return m.open_took_minutes({ count: n, n: num(n) });
}
