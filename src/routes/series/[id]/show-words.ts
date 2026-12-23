import { m } from '$lib/paraglide/messages';
import { num } from '$lib/i18n/format';
import type { ShowSeasonLine } from './show-seasons.server';

/** A line from a server that sent its counts, not only its English. */
const counted = (l: ShowSeasonLine): l is ShowSeasonLine & { n: number; of: number | null } =>
	typeof l.n === 'number' && l.of !== undefined;

/**
 * Whether a merged show's season counts fewer episodes than its catalogue:
 * `2 OF 12 OUT`. A copy kept before `n` and `of` existed says so in its
 * English `listed`.
 */
export const seasonOut = (l: ShowSeasonLine): boolean =>
	counted(l) ? l.of != null && l.of > l.n : l.listed.endsWith(' OUT');

/**
 * What a season's source lists, in the reader's language: `28 EP. LISTED`, or
 * `2 OF 12 OUT`. A copy kept before `n` existed has only its English
 * `listed`, drawn as it was.
 */
export function listedWords(l: ShowSeasonLine): string {
	if (!counted(l)) return l.listed;
	return l.of != null && l.of > l.n
		? m.series_eps_out({ n: num(l.n), of: num(l.of) })
		: m.series_show_listed({ n: num(l.n) });
}
