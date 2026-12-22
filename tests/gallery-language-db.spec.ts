import { beforeEach, expect, it } from 'vitest';

process.env.DATABASE_PATH = ':memory:';
const { getDb } = await import('$lib/server/db');
const { fillLanguages } = await import('$lib/server/gallery-language');
const { reviewQueue } = await import('$lib/server/dupes');
const { pairKey } = await import('$lib/library/dupes');

const db = getDb();
const root = Number(
	db.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Books', '/books', 0)`).run()
		.lastInsertRowid
);
const LOCAL = 'Someone - Paper Comet - [1002]/chapter_1';

function series(title: string, language?: string): number {
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public) VALUES (?, ?, 'doujin', '', 1, 0, 1)`
			)
			.run(root, title).lastInsertRowid
	);
	if (language) {
		db.prepare(`INSERT OR IGNORE INTO tags (namespace, value) VALUES ('language', ?)`).run(
			language
		);
		db.prepare(
			`INSERT INTO series_tags (series_id, tag_id) SELECT ?, id FROM tags WHERE namespace = 'language' AND value = ?`
		).run(id, language);
	}
	return id;
}
const book = (seriesId: number, source: string, position = 1) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, page_count, available, source_url) VALUES (?, ?, 'Book', 1, 4, 1, ?)`
			)
			.run(seriesId, position, source).lastInsertRowid
	);
const languages = (seriesId: number) =>
	db
		.prepare(
			`SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id WHERE st.series_id = ? AND t.namespace = 'language'`
		)
		.pluck()
		.all(seriesId);

beforeEach(() => db.prepare(`DELETE FROM series`).run());

it('tags the book, notes where the language came from, and does it once', () => {
	book(series('Paper Comet', 'english'), 'hentoid:NHENTAI:/1002/');
	const s = series('Paper Comet');
	const e = book(s, LOCAL);
	expect(fillLanguages(7)).toBe(1);
	expect(languages(s)).toEqual(['english']);
	expect(db.prepare(`SELECT * FROM language_found`).all()).toEqual([
		{ entry_id: e, language: 'english', how: 'copy', gallery: '1002', at: 7 }
	]);
	// An edition's column stays empty: the book isn't folded.
	expect(db.prepare(`SELECT language FROM entries WHERE id = ?`).pluck().get(e)).toBeNull();
	expect(fillLanguages()).toBe(0);
});

it('a tag the reader takes off doesn’t come back', () => {
	book(series('Paper Comet', 'english'), 'hentoid:NHENTAI:/1002/');
	const s = series('Paper Comet');
	book(s, LOCAL);
	fillLanguages();
	db.prepare(`DELETE FROM series_tags WHERE series_id = ?`).run(s);
	expect(fillLanguages()).toBe(0);
	expect(languages(s)).toEqual([]);
});

it('a language found this way is no evidence once its own source is gone', () => {
	const from = series('Paper Comet', 'english');
	book(from, 'hentoid:NHENTAI:/1002/');
	book(series('Paper Comet'), LOCAL);
	fillLanguages();
	db.prepare(`DELETE FROM series WHERE id = ?`).run(from);
	const later = series('Paper Comet');
	book(later, LOCAL);
	expect(fillLanguages()).toBe(0);
	expect(languages(later)).toEqual([]);
});

it('leaves a series of books alone', () => {
	book(series('Paper Comet', 'english'), 'hentoid:NHENTAI:/1002/');
	const s = series('Paper Comet');
	book(s, LOCAL);
	book(s, 'Someone - Paper Comet 2 - [1003]/chapter_1', 2);
	expect(fillLanguages()).toBe(0);
	expect(languages(s)).toEqual([]);
});

it('a translation stops reading as a copy to delete, and is offered as a fold', () => {
	const ja = book(series('Paper Comet', 'japanese'), 'hentoid:NHENTAI:/900/');
	book(series('Paper Comet', 'english'), 'hentoid:NHENTAI:/1002/');
	const e = book(series('Paper Comet'), LOCAL);
	const rows = [1, 2, 3, 4].map((p) => ({ a: p, b: p }));
	db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, 1)`).run(
		ja,
		e,
		JSON.stringify({ rows, sizes: {} })
	);
	const kind = () => reviewQueue(true).find((p) => p.key === pairKey(ja, e))?.kind;
	expect(kind()).toBe('dup');
	fillLanguages();
	expect(kind()).toBe('fold');
});
