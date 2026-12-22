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
 * kept before this, which is then kept again once.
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
