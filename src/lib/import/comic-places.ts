import type { ComicInfo } from './comicinfo.ts';
import { formatNumber, positions } from './mihon-plan.ts';

/**
 * How a folder's comics are numbered and placed when their files say a volume
 * beside a chapter (doc/IMPORT-FORMATS.md, "Loose comics" and "A plain folder
 * of comics"): one rule for the self-hosted scan's loose comics
 * (src/lib/server/import/comics.ts) and a tab's plain folder
 * (folder-plan.ts). Each importer reads its own numbers (`readName` here for
 * loose comics, Mihon's `chapterNumberOf` in a tab); what they share is the
 * volume a name or ComicInfo.xml gives, the label naming it, and the walk
 * that places a series whose numbers collide.
 *
 * Pure, and imported by path with its extension: comics.ts loads under
 * `yarn run import`'s `node --experimental-strip-types`, which resolves no
 * `$lib`, and folder-plan.ts goes into the tab's worker bundle.
 */

/** A loose comic's file, under the library folder's `Library/`. */
export const COMIC = /\.(cbr|cbz|cb7|cbt|pdf)$/i;

/** A year standing alone: part of a name, never a number or a volume. */
const YEAR = /^(19|20)\d\d$/;

/** What is in brackets says nothing, and an underscore is a space. */
const tidy = (name: string) =>
	name
		.replace(/[([][^)\]]*[)\]]/g, ' ')
		.replace(/_/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

/** A number after `letters`, at the start of the name or after a space, `.`, `,` or `-`. */
const marked = (name: string, letters: string) =>
	new RegExp(`(?:^|[\\s.,-])${letters}\\.?\\s*(\\d+(?:\\.\\d+)?)(?![\\d\\p{L}])`, 'iu').exec(name);

/** `v01`, `Vol. 2`, `volume 3`. */
const VOLUME = 'v(?:ol(?:ume)?)?';

/**
 * The volume a name gives (`Night Ledger v02 c011` is in volume 2), or null:
 * `readName`'s rule, for a name with or without its extension.
 */
export function nameVolume(name: string): number | null {
	const m = marked(tidy(name), VOLUME);
	return m ? Number(m[1]) : null;
}

/**
 * What a comic's file name says: the series is what comes before its volume, its chapter
 * or its number, and what comes after is that volume's own name ("The Long Ferry v02 -
 * Wake (2019) (digital).cbr" is The Long Ferry's second). What is in brackets says nothing,
 * and a year standing alone is part of a name, not a number. A name with a chapter is that
 * chapter, and the volume it also names is kept beside it (`volume`), so `v01 c001` and
 * `v02 c001` are told apart; a volume alone is the number as well.
 */
export function readName(file: string): {
	series: string;
	number: number;
	unit: 'Vol.' | 'Ch.';
	volume: number | null;
} {
	const name = tidy(file.replace(COMIC, ''));
	const volume = marked(name, VOLUME);
	const chapter = marked(name, '(?:ch?|chapter)');
	const bare = [...name.matchAll(/(?:^|[\s-])#?(\d+(?:\.\d+)?)(?![\d\p{L}])/gu)]
		.filter((m) => !YEAR.test(m[1]))
		.at(-1);
	const at = chapter ?? volume ?? bare;
	const first = Math.min(...[volume, chapter, at].filter((m) => !!m).map((m) => m.index));
	const before = at ? name.slice(0, first).replace(/[\s.,:#–—-]+$/u, '') : '';
	return {
		series: before || name || file,
		number: at ? Number(at[1]) : -1,
		unit: chapter ? 'Ch.' : 'Vol.',
		volume: volume ? Number(volume[1]) : null
	};
}

/**
 * ComicInfo's `<Volume>`, when it counts: a number at or above 0 that is not a year. The
 * schema's default is -1, and taggers of western comics often write the run's first year
 * there (`<Volume>2016</Volume>`), which as a volume would label a whole run `Vol. 2016 Ch.
 * 7`; a year in a name is no number either (`readName`).
 */
export function infoVolume(info: Pick<ComicInfo, 'volume'> | null): number | null {
	const v = info?.volume ?? NaN;
	return Number.isFinite(v) && v >= 0 && !YEAR.test(String(v)) ? v : null;
}

/**
 * The volume a file is labelled by and the one it is walked by, from the volume its name
 * gives (`named`), its ComicInfo.xml, and whether its name gives a chapter
 * (`nameChapter`, each importer's own reading). ComicInfo's Volume counts beside a
 * chapter only: the name's, or its own Number, which is then that volume's chapter rather
 * than a volume. A name's volume wins over it: it is what labels said before, and what a
 * reader renames to put one right.
 *
 * - `label`: the volume the label names (`Vol. 2 Ch. 1`), for a file with a chapter and a
 *   volume; null for one labelled as it was before.
 * - `walk`: the volume it is placed by (`placesOf`); null when it says none.
 */
export function volumesOf(
	named: number | null,
	info: Pick<ComicInfo, 'volume' | 'number'> | null,
	nameChapter: boolean
): { label: number | null; walk: number | null } {
	const theirs = infoVolume(info);
	const chapter = nameChapter || (theirs !== null && !!info && info.number >= 0);
	const walk = named ?? (chapter ? theirs : null);
	return { label: chapter ? walk : null, walk };
}

/**
 * A chapter's label names its volume first when its file names both: `Vol. 2 Ch. 11`. The
 * label is all that carries the volume, since `entries.volume` is a grouped book's title.
 * It is the form Ranobe's chapter reading knows (`comicChapterOf`, library/ranobe.ts: a
 * volume, then `Ch.` straight after it), which maps a linked comic's entries to the work's
 * chapters by label; a separator between the two (` · `) reads as no chapter, and the
 * entry would send no read.
 */
export const volumeLabel = (volume: number, number: number) =>
	`Vol. ${formatNumber(volume)} Ch. ${formatNumber(number)}`;

/** A file as the walk reads it: its number (below 0 for none), its volume, its place in name order. */
export type Placed = { number: number; volume: number | null; order: number };

/**
 * Where each of a series' comics goes. A number is its place, as a chapter's is, while no
 * two of the series share one, so continuous numbering (`v02 c011` at 11) moves nothing.
 * Two that share a number (`v01 c001` and `v02 c001`, or two ComicInfo `Number`s alike)
 * would share a place, so then the series is walked in volume order, then by number, then
 * by name (a file naming no volume after those that do, one with no number last), and each
 * keeps its number while that moves forward, else takes one past the place before it:
 * `v01 c001`, `v01 c002`, `v02 c001` are 1, 2, 3. Keeping the numbers that do move forward
 * is what lets a file added later land after what a scan placed by number before (a rescan
 * never moves an entry already there): `v03 c010` beside `v01 c010` at 10 and `v02 c011` at
 * 11 is 12, where numbering 1..n would put it at 3, first. `positions` keeps two of one
 * number together on purpose, for a source's two scanlators' copies; a folder's files are
 * one person's, each its own volume or chapter.
 */
export function placesOf(rows: Placed[]): number[] {
	const numbers = rows.map((r) => r.number).filter((n) => n >= 0);
	if (new Set(numbers).size === numbers.length) return positions(rows);
	const last = (n: number | null) => (n === null || n < 0 ? Infinity : n);
	const byVolume = rows
		.map((_, i) => i)
		.sort(
			(a, b) =>
				last(rows[a].volume) - last(rows[b].volume) ||
				last(rows[a].number) - last(rows[b].number) ||
				rows[a].order - rows[b].order
		);
	const out: number[] = new Array(rows.length);
	let before = -Infinity;
	for (const i of byVolume) {
		const n = rows[i].number;
		before = n > before ? n : Math.floor(before) + 1;
		out[i] = before;
	}
	return out;
}
