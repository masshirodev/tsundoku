import type { Cached } from '../policy';

/**
 * `tsundoku-episodes` (doc/ANIME.md, "Offline"): an anime's downloaded
 * episodes, a bucket of their own with their own budget (policy.ts). Written
 * by the player only (`$lib/cache/device`), never by the service worker,
 * which serves the file from it sliced for the player's ranges.
 */
export const EPISODES = 'tsundoku-episodes';

/**
 * `version`: the file's own (its `etag`, else its size), to tell a file
 * downloaded again on the workstation from the one kept. Absent on a marker
 * kept before this, whose `bytes` was the file answer's `content-length` (0
 * when the answer had none): the probe's version is taken for it when the
 * file is still that size (`adoptable`), and one kept with no size is kept
 * again once.
 */
export type EpisodeMarker = Cached & { subtitles: number; version?: string };

/**
 * Whether an episode is kept already: its marker, and the workstation's file
 * the same one (`now`, from a one-byte probe). A probe nobody answered, or one
 * that says nothing (`now` null), leaves the kept copy as it is.
 */
export function kept(marker: EpisodeMarker | null, now: string | null): boolean {
	return marker !== null && (now === null || now === marker.version);
}

/**
 * The version a marker kept before episodes had one takes without its file
 * being fetched again: the probe's own ([probe] `version`, what a fresh
 * keep's marker holds, so the next pass compares like with like), when the
 * workstation's file is the size the marker kept ([probe] `size`, the total
 * of the probe's `content-range`). Null when it may not: the marker has a
 * version (`kept` decides), the probe said no version or no size, the sizes
 * differ, or the marker kept no size (0: its answer had no length, through a
 * proxy that re-chunked it), which is never taken for an empty file.
 *
 * The one case it cannot tell: a file downloaded again on the workstation at
 * the very same size, before the marker took a version, keeps the copy kept
 * before until it is let go.
 */
export function adoptable(
	marker: EpisodeMarker,
	probe: { version: string | null; size: number | null }
): string | null {
	if (marker.version !== undefined || probe.version === null || probe.size === null) return null;
	return marker.bytes > 0 && probe.size === marker.bytes ? probe.version : null;
}
