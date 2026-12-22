import { beforeEach, expect, it } from 'vitest';

process.env.DATABASE_PATH = ':memory:';
const { getDb } = await import('$lib/server/db');
const { askLanguages, fillLanguages } = await import('$lib/server/gallery-language');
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

const local = (n: number) => `Someone - Paper Comet - [${n}]/chapter_1`;
const PAGE = { title: 'Paper Comet', description: 'Languages: english\nPages: 4' };
const notes = () =>
	db.prepare(`SELECT entry_id, language, how FROM language_found ORDER BY entry_id`).all();

it('asks the site for what no copy says, once each', async () => {
	book(series('Paper Comet', 'japanese'), 'hentoid:NHENTAI:/1001/');
	book(series('Paper Comet'), local(1001));
	const s = series('Paper Comet');
	const e = book(s, local(1002));
	const gone = book(series('Paper Comet'), local(1003));
	const other = book(series('Another Name'), local(1004));
	const asked: string[] = [];
	const ask = async (g: string) => (asked.push(g), g === '1003' ? null : PAGE);
	expect(await askLanguages(ask, { pauseMs: 0 })).toEqual({
		filled: 1,
		unsettled: 2,
		left: 0,
		stopped: null
	});
	expect(asked).toEqual(['1002', '1003', '1004']);
	expect(languages(s)).toEqual(['english']);
	expect(notes().slice(1)).toEqual([
		{ entry_id: e, language: 'english', how: 'site' },
		{ entry_id: gone, language: '', how: 'site' },
		{ entry_id: other, language: '', how: 'site' }
	]);
	await askLanguages(ask, { pauseMs: 0 });
	expect(asked).toHaveLength(3);
});

it('a copy still gives a language to a book the site didn’t settle', async () => {
	const s = series('Paper Comet');
	const e = book(s, local(1002));
	await askLanguages(async () => null, { pauseMs: 0 });
	book(series('Paper Comet', 'english'), 'hentoid:NHENTAI:/1002/');
	expect(fillLanguages()).toBe(1);
	expect(languages(s)).toEqual(['english']);
	expect(notes()).toEqual([{ entry_id: e, language: 'english', how: 'copy' }]);
});

it('stops at the first refusal and goes on from that book', async () => {
	const ids = [1, 2, 3].map((n) => book(series('Paper Comet'), local(1000 + n)));
	let refuse = true;
	const ask = async (g: string) => {
		if (g === '1002' && refuse) throw new Error('HTTP error 403');
		return PAGE;
	};
	expect(await askLanguages(ask, { pauseMs: 0 })).toEqual({
		filled: 1,
		unsettled: 0,
		left: 2,
		stopped: 'HTTP error 403'
	});
	expect(notes()).toHaveLength(1);
	refuse = false;
	expect((await askLanguages(ask, { pauseMs: 0 })).filled).toBe(2);
	expect(notes()).toHaveLength(ids.length);
});

it('stops at a page it can’t read, and at ten missing in a row, noting none of them', async () => {
	for (let n = 0; n < 12; n++) book(series('Paper Comet'), local(1000 + n));
	const wall = await askLanguages(async () => ({ title: 'Just a moment…' }), { pauseMs: 0 });
	expect(wall).toMatchObject({ filled: 0, unsettled: 0, left: 12 });
	expect(wall.stopped).not.toBeNull();
	let calls = 0;
	const lost = await askLanguages(async () => (calls++, null), { pauseMs: 0 });
	expect(calls).toBe(10);
	expect(lost).toMatchObject({ unsettled: 0, left: 12 });
	expect(notes()).toEqual([]);
});

it('goes past ten that are gone, when a gallery it answered before still answers', async () => {
	for (let n = 0; n < 13; n++) book(series('Paper Comet'), local(1000 + n));
	const asked: string[] = [];
	const ask = async (g: string) => (asked.push(g), g === '1000' || g === '1012' ? PAGE : null);
	expect(await askLanguages(ask, { pauseMs: 0 })).toEqual({
		filled: 2,
		unsettled: 11,
		left: 0,
		stopped: null
	});
	expect(asked.filter((g) => g === '1000')).toHaveLength(2);
	expect(notes()).toHaveLength(13);
});

it.each([
	['is gone too', async () => null],
	['is a wall', async () => ({ title: 'Just a moment…' })],
	[
		'is refused',
		async () => {
			throw new Error('HTTP error 403');
		}
	]
])('stops at ten missing when the one it answered before %s', async (_, after) => {
	for (let n = 0; n < 12; n++) book(series('Paper Comet'), local(1000 + n));
	let calls = 0;
	const ask = async () => (++calls === 1 ? PAGE : calls <= 11 ? null : after());
	const r = await askLanguages(ask, { pauseMs: 0 });
	expect(calls).toBe(12);
	expect(r).toMatchObject({ filled: 1, unsettled: 0, left: 11 });
	expect(r.stopped).toMatch(/10 galleries in a row/);
	expect(notes()).toHaveLength(1);
	// The next run knows it from the notes.
	calls = 1;
	expect((await askLanguages(ask, { pauseMs: 0 })).stopped).toMatch(/10 galleries in a row/);
	expect(notes()).toHaveLength(1);
});

it('keeps to a limit', async () => {
	for (let n = 0; n < 3; n++) book(series('Paper Comet'), local(1000 + n));
	expect(await askLanguages(async () => PAGE, { pauseMs: 0, limit: 2 })).toMatchObject({
		filled: 2,
		left: 1
	});
});
