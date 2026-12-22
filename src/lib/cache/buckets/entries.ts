import type { Cached } from '../policy';

/**
 * `tsundoku-entries` (doc/OFFLINE.md, "How an entry is cached"): a chapter's
 * page images, manifest, OCR'd text, reader page and data, a novel's EPUB,
 * and a marker per kept entry. Filled and emptied by `$lib/cache/device`,
 * read by the service worker, counted by `$lib/offline.svelte`.
 */
export const ENTRIES = 'tsundoku-entries';

/** An entry's marker: what it belongs to, and the version it was kept at. */
export type EntryMarker = Cached & { version: string; pages: number };

/**
 * Whether an entry is kept already, by its marker:
 * - a chapter, at the manifest's version (its page images carry it);
 * - an entry of a novel, as part of this very book (its URL, with its `v=`).
 *   A marker from before markers named their book, or of an older version,
 *   is not.
 */
export function kept(
	marker: EntryMarker | null,
	at: { version: string } | { book: string }
): boolean {
	if (!marker) return false;
	return 'book' in at ? marker.book === at.book : marker.version === at.version;
}
