import type { Cached } from '../policy';

/**
 * `tsundoku-entries` (doc/OFFLINE.md, "How an entry is cached"): a chapter's
 * page images, manifest, OCR'd text, reader page and data, a novel's EPUB,
 * and a marker per kept entry. Filled and emptied by `$lib/cache/device`,
 * read by the service worker, counted by `$lib/offline.svelte`.
 */
export const ENTRIES = 'tsundoku-entries';

/**
 * An entry's marker: what it belongs to, and the version it was kept at.
 * `chapter`: written by a chapter's keep (`cacheEntry`), so a chapter whose
 * manifest listed no page (`pages: 0`, 0 bytes) is never taken for a marker
 * kept before markers named their book, which has that same shape. A field of
 * its own rather than `book: null`: a build from before it reads a marker it
 * does not know the field of as it always did, and its budget (`evict`) keys
 * an item by `book !== undefined`, so a null would weigh every chapter as one.
 * Absent on a marker kept before it (`bookOf` in `$lib/cache/device` tells
 * those by the manifest kept beside them).
 */
export type EntryMarker = Cached & { version: string; pages: number; chapter?: true };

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

/**
 * Whether a kept reader copy has the shape from before migration 83, when the
 * reader's `ocr` said `japanese` where it now says `pack`
 * (doc/LANGUAGES.md, "A copy kept before migration 83"). Read off the copy
 * itself, with no request:
 * - `__data.json` is devalue's: every node's `data` is a flat list, and an
 *   object in it maps each key to an index, so the old `ocr` is an object
 *   with `japanese`, `done` and `total` and no `pack`;
 * - the page has its data written into it as JavaScript: `ocr:{japanese:`.
 */
export function oldReader(copy: { data: string | null; page: string | null }): boolean {
	if (copy.page !== null && /\bocr:\{japanese:/.test(copy.page)) return true;
	if (copy.data === null) return false;
	try {
		const [head] = copy.data.split('\n', 1);
		const body = JSON.parse(head) as { nodes?: ({ data?: unknown } | null)[] };
		return (body.nodes ?? []).some(
			(node) =>
				Array.isArray(node?.data) &&
				node.data.some(
					(v) =>
						!!v &&
						typeof v === 'object' &&
						!Array.isArray(v) &&
						'japanese' in v &&
						'done' in v &&
						'total' in v &&
						!('pack' in v)
				)
		);
	} catch {
		return false;
	}
}
