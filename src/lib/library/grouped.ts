/**
 * A series grouped from volumes, or a show merged from seasons, as the
 * library's tile draws it (doc/LIBRARY.md, "Grouped series"). Pure: what
 * counts as grouped, the face and the stack, the badge's words, and the words
 * CONTINUE and a TV's focus line say are decided here. The one aggregate that
 * reads the facts is `cardQuery` in `src/lib/server/library.ts`.
 *
 * What a volume is, is the series screen's rule (`volumesIn`,
 * `isVolumeSeries`, `volumePlace` in `series.ts`): a run of entries from one
 * file, or of one title where a chapter has none (and of one novel, where both
 * entries know the key GROUP kept), once some entry names its volume, with a
 * chapter counted inside its volume and front and back matter not counted.
 * The card query says the same
 * in SQL, and `tests/grouped-tile-db.spec.ts` holds the two side by side.
 *
 * What a merged show is, is the app's own test (`showRowFacts`): a series of a
 * video kind holding season rows (`series_season_facts`), counted live, two or
 * more -- a show taken down to one season is a series again.
 */

import type { BookChoice } from './cover.ts';
import { kindFacts, type Kind } from './kinds.ts';
import { kindLabel } from './labels.ts';
import type { LibraryCard } from './works.ts';

/**
 * One volume on the tile: the first entry whose cover the route may be asked
 * for (an available `.epub`, as `readVolumeCover` answers), or null when the
 * volume has none -- its spot is stripes, never an ask. `chosen` is the cover
 * picked for the volume, if one was: its version is what makes a newly chosen
 * cover a new URL (`volumeCoverSrc`).
 */
export type VolumeSpot = { entry: number | null; chosen: BookChoice | null };

/**
 * What a card carries when its series is grouped from volumes. Optional on
 * the card (`works.ts` is not this rule's to change): a plain card has none,
 * and the tile renders exactly as it always did.
 */
export type GroupedVolumes = {
	/** How many volumes, two or more: a one-file novel is a book. */
	count: number;
	/**
	 * The first four volumes, in reading order. Four, because the face may
	 * borrow the first volume that has a cover: V1, V2 and V3 can each be asked
	 * before one answers, and when all three are striped V4 is asked too -- four
	 * is the last place a cover is looked for.
	 */
	spots: VolumeSpot[];
	/**
	 * Where the reader is, when anything has been opened: the volume's place,
	 * and the chapter's place inside it (null on front or back matter, as
	 * `volumePlace` says). The TV's focus line says it, from the card itself --
	 * never a read per tile.
	 */
	at: { volume: number; chapter: number | null } | null;
};

/**
 * One season on the tile, and the cover kept for it when it joined the show
 * (`seasonCoverSrc`), or null for none: its sheet is stripes, never an ask.
 */
export type SeasonSpot = { series: number; season: number; cover: string | null };

/** What a card carries when its series is a show merged from seasons. */
export type GroupedSeasons = {
	/** How many seasons, two or more. */
	count: number;
	/** The one or two behind the show's own cover, nearest first: never the season it came from. */
	behind: SeasonSpot[];
};

/** A card of the library's grid, with the group a grouped series carries. */
export type GroupedCard = LibraryCard & {
	volumes?: GroupedVolumes | null;
	seasons?: GroupedSeasons | null;
};

/**
 * A grouped novel's place for CONTINUE's line: `volumePlace`'s own answer,
 * so the row and the series screen cannot disagree.
 */
export type VolumeAt = { volume: number; chapter: number | null; of: number };

/**
 * A series the tile groups: its kind groups into volumes -- asked of the
 * registry, never of the kind's name (doc/KINDS.md) -- and it holds two or
 * more volumes.
 */
export function groupedVolumes(kind: Kind, count: number): boolean {
	return kindFacts(kind).grouping === 'volumes' && count > 1;
}

/**
 * A show the tile groups: its kind's medium is video -- the registry again --
 * and it holds two or more seasons.
 */
export function groupedSeasons(kind: Kind, count: number): boolean {
	return kindFacts(kind).medium === 'video' && count > 1;
}

/**
 * How many sheets stand behind a merged show's face: one for two seasons, two
 * for three or more, as a Work's stack and a group of volumes draw them.
 */
export function seasonDepth(seasons: Pick<GroupedSeasons, 'count'>): number {
	return Math.max(0, Math.min(2, seasons.count - 1));
}

/** The face's borrowed volume, and at most two volumes standing behind it. */
export type VolumesFace = { face: VolumeSpot | null; behind: VolumeSpot[] };

/**
 * The tile's face and stack at the `at`th volume:
 *
 * - the series has a cover: the face is its own (`face: null`), and the two
 *   volumes after the first stand behind it;
 * - it has none: the face borrows the `at`th volume -- V1 to begin with -- and
 *   the two after that stand behind. When the face and both behind it have
 *   answered with nothing, `at` advances so the next volume is asked, until
 *   the last spot; so the face borrows the first that has one, wherever it is.
 * - the stack never draws more than there is: a group of two stands one deep.
 */
export function volumeStack(volumes: GroupedVolumes, hasCover: boolean, at = 0): VolumesFace {
	// The card carries four spots whatever the group holds (the face may look
	// past one that has no cover); the stack never draws a volume it lacks.
	const spots = volumes.spots.slice(0, Math.max(0, volumes.count));
	if (hasCover) return { face: null, behind: spots.slice(1, 3) };
	// The last spot is a real place: a 404 there means stripes, not another ask.
	const i = Math.max(0, Math.min(at, spots.length - 1));
	return { face: spots[i] ?? null, behind: spots.slice(i + 1, i + 3) };
}

/**
 * The badge's words, long and short: `VOLUMES · 5` and `VOL · 5`, or
 * `SEASONS · 2` and `SEAS · 2`. Both are drawn and the tile's container width
 * shows one (doc/LIBRARY.md, "Grouped series"), so a narrow face keeps the
 * count clear of FAV; the long words are the badge's accessible name at every
 * width. Null for a card that is not grouped.
 */
export function groupBadge(group: {
	volumes?: GroupedVolumes | null;
	seasons?: Pick<GroupedSeasons, 'count'> | null;
}): { long: string; short: string } | null {
	if (group.volumes)
		return { long: `VOLUMES · ${group.volumes.count}`, short: `VOL · ${group.volumes.count}` };
	if (group.seasons)
		return { long: `SEASONS · ${group.seasons.count}`, short: `SEAS · ${group.seasons.count}` };
	return null;
}

/** "NOVEL · 6 VOLUMES · VOL. 1 · CH. 4", a TV's focus line for a grouped tile. */
export function volumeMeta(card: { kind: Kind; volumes?: GroupedVolumes | null }): string {
	const parts = [kindLabel(card.kind)];
	const v = card.volumes;
	if (v) {
		parts.push(`${v.count} ${v.count === 1 ? 'VOLUME' : 'VOLUMES'}`);
		if (v.at) {
			parts.push(`VOL. ${v.at.volume}`);
			// Front or back matter is not a chapter: the line names only the volume.
			if (v.at.chapter !== null) parts.push(`CH. ${v.at.chapter}`);
		}
	}
	return parts.join(' · ');
}

/**
 * CONTINUE's meta for a grouped novel: "NOVEL · VOL. 1 · CH. 4 OF 9". Offline,
 * it keeps the row's own contract: not cached replaces the place, and cached
 * appends the word (`continueSub`).
 */
export function volumeSub(kind: Kind, at: VolumeAt, offline?: { cached: boolean }): string {
	const label = kindLabel(kind);
	if (offline && !offline.cached) return `${label} · NOT CACHED`;
	const parts = [label, `VOL. ${at.volume}`];
	// Front or back matter opened has no chapter to name, and says only where
	// it is.
	if (at.chapter !== null && at.of > 0) parts.push(`CH. ${at.chapter} OF ${at.of}`);
	if (offline) parts.push('CACHED');
	return parts.join(' · ');
}
