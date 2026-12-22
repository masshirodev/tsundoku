import { m } from '../paraglide/messages.js';
import type { Kind, KindFacts } from '../library/kinds.ts';

/**
 * A kind's words in the reader's language (doc/I18N.md). The registry
 * (`src/lib/library/kinds.ts`) keeps its English and its rules; this only
 * draws them. A kind's name is keyed by the kind, exhaustively, so a new kind
 * is a compile error here rather than an English word on a Portuguese screen.
 */
const NAMES: Record<Kind, () => string> = {
	manga: m.kind_manga,
	manhwa: m.kind_manhwa,
	doujin: m.kind_doujin,
	novel: m.kind_novel,
	anime: m.kind_anime,
	movie: m.kind_movie,
	show: m.kind_show
};

/** MANGA, NOVEL, SHOW: what `kindLabel` says in English. */
export const kindName = (kind: Kind): string => NAMES[kind]();

/**
 * The registry's unit words by their English (`CH`, `CHAPTER`, `READ`…), never
 * by the kind, so a kind that shares a unit shares its words. A word the table
 * does not know is drawn as the registry wrote it.
 */
const UNIT_WORDS: Record<string, () => string> = {
	CH: m.unit_ch,
	CHAPTER: m.unit_chapter,
	EP: m.unit_ep,
	EPISODE: m.unit_episode,
	VOL: m.unit_vol,
	VOLUME: m.unit_volume,
	READ: m.unit_read,
	WATCHED: m.unit_watched
};

/** One registry word in the reader's language; '' stays '' (a film has no unit). */
export const unitWord = (word: string): string => (word ? (UNIT_WORDS[word]?.() ?? word) : word);

/** A kind's unit, each of its three words in the reader's language. */
export const unitWords = (u: NonNullable<KindFacts['unit']>): NonNullable<KindFacts['unit']> => ({
	short: unitWord(u.short),
	long: unitWord(u.long),
	done: unitWord(u.done)
});
