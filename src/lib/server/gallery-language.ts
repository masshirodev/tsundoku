import { getDb } from './db.ts';
import { kindsGrouped } from '../library/kinds.ts';
import {
	galleryId,
	languageFromPage,
	languagesFromCopies,
	type GalleryBook,
	type GalleryPage
} from '../library/gallery-language.ts';

const BOOK_KINDS = kindsGrouped('books')
	.map((k) => `'${k}'`)
	.join(', ');

type Single = GalleryBook & {
	seriesId: number;
	/** `language_found`'s word on it: null never looked for, '' asked and not settled. */
	found: string | null;
};

/** The books that are a series by themselves, and the language each says. */
const singles = (): Single[] =>
	getDb()
		.prepare(
			`SELECT e.id AS entryId, e.series_id AS seriesId, s.title, e.source_url AS source,
				e.page_count AS pages,
				lower(COALESCE(e.language, (SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = s.id AND t.namespace = 'language'
						AND t.value NOT IN ('translated', 'rewrite') LIMIT 1), '')) AS language,
				(SELECT f.language FROM language_found f WHERE f.entry_id = e.id) AS found
			FROM entries e JOIN series s ON s.id = e.series_id
			WHERE s.kind IN (${BOOK_KINDS}) AND e.shadowed = 0
				AND (SELECT COUNT(*) FROM entries x WHERE x.series_id = s.id) = 1
			ORDER BY e.id`
		)
		.all() as Single[];

type Found = { entryId: number; seriesId: number; language: string; gallery: string };

/** Tag each book and note where its language came from; '' is noted and tags nothing. */
function put(found: Found[], how: 'copy' | 'site', now: number): void {
	const db = getDb();
	const tag = db.prepare(
		`INSERT INTO tags (namespace, value) VALUES ('language', ?)
		ON CONFLICT (namespace, value) DO UPDATE SET value = value RETURNING id`
	);
	const give = db.prepare(`INSERT OR IGNORE INTO series_tags (series_id, tag_id) VALUES (?, ?)`);
	// Only a note that settled nothing is written over.
	const note = db.prepare(
		`INSERT INTO language_found (entry_id, language, how, gallery, at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (entry_id) DO UPDATE SET language = excluded.language, how = excluded.how,
			gallery = excluded.gallery, at = excluded.at WHERE language_found.language = ''`
	);
	db.transaction(() => {
		for (const f of found) {
			if (f.language) give.run(f.seriesId, (tag.get(f.language) as { id: number }).id);
			note.run(f.entryId, f.language, how, f.gallery, now);
		}
	}).immediate();
}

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
	const rows = singles();
	const byEntry = new Map(rows.map((r) => [r.entryId, r]));
	// A language found here is no evidence for the next book: only what a source said is.
	const said = languagesFromCopies(rows.filter((r) => !r.found));
	if (!said.length) return 0;
	put(
		said.map((f) => ({ ...f, seriesId: byEntry.get(f.entryId)!.seriesId })),
		'copy',
		now
	);
	return said.length;
}

/** A gallery the site had a page for: only one that gave a language is sure to be such. */
const lastAnswered = (): string | null =>
	(getDb()
		.prepare(
			`SELECT gallery FROM language_found WHERE how = 'site' AND language <> ''
			ORDER BY at DESC, entry_id DESC LIMIT 1`
		)
		.pluck()
		.get() as string | undefined) ?? null;

/** What the site answered for one gallery; null when it has no such gallery. */
export type AskGallery = (gallery: string) => Promise<GalleryPage | null>;

export type Asked = {
	filled: number;
	/** Asked, and the page did not agree, named no one language, or is not there. */
	unsettled: number;
	/** Not asked yet. */
	left: number;
	/** Why it stopped before the end; null when it didn't. */
	stopped: string | null;
};

/**
 * So many galleries in a row that aren't there may be the site changed, and not
 * that they went: one it answered before is asked again to tell which.
 */
const MISSING_IN_A_ROW = 10;

/**
 * Ask the site for the language of every book no copy speaks for, one gallery at
 * a time with `pauseMs` between (doc/DUPLICATE-BOOKS.md, "Asking the site").
 * Started by hand only. Each answer is written as it comes, so a run that stops
 * goes on from there; a book asked once is not asked again. It stops at the first
 * refusal or silence and at a page it can't read, leaving that book unasked.
 */
export async function askLanguages(
	ask: AskGallery,
	o: { pauseMs: number; limit?: number; log?: (line: string) => void }
): Promise<Asked> {
	const copies = fillLanguages();
	if (copies) o.log?.(`languages: ${copies} from another copy`);
	const waiting = singles().flatMap((b) => {
		const gallery = b.language || b.found !== null ? null : galleryId(b.source);
		return gallery ? [{ ...b, gallery }] : [];
	});
	const books = waiting.slice(0, o.limit);
	const r: Asked = { filled: 0, unsettled: 0, left: waiting.length, stopped: null };
	let missing: Found[] = [];
	let answered = lastAnswered();
	/** With a gallery's page: a wall in the site's place is no answer. */
	const stillAnswers = async (b: GalleryBook) => {
		if (!answered) return false;
		await new Promise((done) => setTimeout(done, o.pauseMs));
		const page = await ask(answered).catch(() => null);
		return page !== null && languageFromPage(b, page) !== 'unread';
	};
	for (const [i, b] of books.entries()) {
		if (i) await new Promise((done) => setTimeout(done, o.pauseMs));
		let page: GalleryPage | null;
		try {
			page = await ask(b.gallery);
		} catch (e) {
			r.stopped = e instanceof Error ? e.message : String(e);
			break;
		}
		const said = page ? languageFromPage(b, page) : 'none';
		if (said === 'unread') {
			r.stopped = 'the answer is not a gallery’s page';
			break;
		}
		const found = {
			entryId: b.entryId,
			seriesId: b.seriesId,
			language: said === 'none' ? '' : said.language,
			gallery: b.gallery
		};
		// Held back until another answers: a site that lost them all says nothing of these.
		if (!page) {
			missing.push(found);
			if (missing.length < MISSING_IN_A_ROW) continue;
			if (await stillAnswers(b)) {
				put(missing, 'site', Date.now());
				r.unsettled += missing.length;
				missing = [];
				continue;
			}
			r.stopped = `${missing.length} galleries in a row are not there`;
			missing = [];
			break;
		}
		answered = b.gallery;
		put([...missing, found], 'site', Date.now());
		r.unsettled += missing.length + (found.language ? 0 : 1);
		r.filled += found.language ? 1 : 0;
		missing = [];
		r.left = waiting.length - r.filled - r.unsettled;
		if ((i + 1) % 100 === 0)
			o.log?.(`languages: ${r.filled} found, ${r.unsettled} not settled, ${r.left} left`);
	}
	if (!r.stopped && missing.length) {
		put(missing, 'site', Date.now());
		r.unsettled += missing.length;
	}
	r.left = waiting.length - r.filled - r.unsettled;
	return r;
}
