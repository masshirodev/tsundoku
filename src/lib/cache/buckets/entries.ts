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
