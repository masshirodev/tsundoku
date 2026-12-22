import { getDb } from './db.ts';
import { kindsGrouped } from '../library/kinds.ts';
import { languagesFromCopies, type GalleryBook } from '../library/gallery-language.ts';

const BOOK_KINDS = kindsGrouped('books')
	.map((k) => `'${k}'`)
	.join(', ');

/**
 * Give a book that says no language the one another copy of its gallery has
 * (doc/DUPLICATE-BOOKS.md, "A book with no language"), as a `language:` tag:
 * `entries.language` is an edition's, and would make a plain book look folded.
 *
 * Only single books: a tag on one book of a series is on the series too, where
 * it would speak for the others. Each is written down in `language_found`, so
 * what a source gave can be told from what an importer or the reader did, and a
 * book is filled once: a tag the reader takes off doesn't come back. Returns
 * how many it filled.
 */
export function fillLanguages(now = Date.now()): number {
	const db = getDb();
	const rows = db
		.prepare(
			`SELECT e.id AS entryId, e.series_id AS seriesId, s.title, e.source_url AS source,
				e.page_count AS pages,
				lower(COALESCE(e.language, (SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = s.id AND t.namespace = 'language'
						AND t.value NOT IN ('translated', 'rewrite') LIMIT 1), '')) AS language,
				EXISTS (SELECT 1 FROM language_found f WHERE f.entry_id = e.id) AS found
			FROM entries e JOIN series s ON s.id = e.series_id
			WHERE s.kind IN (${BOOK_KINDS}) AND e.shadowed = 0
				AND (SELECT COUNT(*) FROM entries x WHERE x.series_id = s.id) = 1`
		)
		.all() as (GalleryBook & { seriesId: number; found: number })[];
	const byEntry = new Map(rows.map((r) => [r.entryId, r]));
	// A language found here is no evidence for the next book: only what a source said is.
	const said = languagesFromCopies(rows.filter((r) => !r.found));
	if (!said.length) return 0;
	const tag = db.prepare(
		`INSERT INTO tags (namespace, value) VALUES ('language', ?)
		ON CONFLICT (namespace, value) DO UPDATE SET value = value RETURNING id`
	);
	const put = db.prepare(`INSERT OR IGNORE INTO series_tags (series_id, tag_id) VALUES (?, ?)`);
	const note = db.prepare(
		`INSERT INTO language_found (entry_id, language, how, gallery, at) VALUES (?, ?, 'copy', ?, ?)`
	);
	db.transaction(() => {
		for (const f of said) {
			const { id } = tag.get(f.language) as { id: number };
			put.run(byEntry.get(f.entryId)!.seriesId, id);
			note.run(f.entryId, f.language, f.gallery, now);
		}
	}).immediate();
	return said.length;
}
