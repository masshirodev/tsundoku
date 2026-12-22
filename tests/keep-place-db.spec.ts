import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/covers', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/covers')>()),
	refreshCovers: vi.fn(async () => ({ made: 0, kept: 0, none: 0, failed: 0 }))
}));
process.env.DATABASE_PATH = ':memory:';
const { getDb } = await import('$lib/server/db');
const { applyPending } = await import('$lib/server/dupes');
const { createWork } = await import('$lib/server/works');

/**
 * What KEEP hands over (doc/DUPLICATE-BOOKS.md, "Deciding"): the copy that goes
 * leaves its whole place to the one that stays.
 */
const db = getDb();
const rootOf = (name: string, hidden = 0) =>
	Number(
		db
			.prepare(`INSERT INTO roots (name, path, hidden) VALUES (?, ?, ?)`)
			.run(name, `/${name}`, hidden).lastInsertRowid
	);
const root = rootOf('Books');
const hiddenRoot = rootOf('Hidden', 1);

const series = (title: string, inRoot = root, open = 1) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public) VALUES (?, ?, 'doujin', '', 1, 0, ?)`
			)
			.run(inRoot, title, open).lastInsertRowid
	);
const book = (seriesId: number, position = 1, title = '') =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, available) VALUES (?, ?, 'Book', ?, 1, 4, 1)`
			)
			.run(seriesId, position, title).lastInsertRowid
	);
const tag = (seriesId: number, namespace: string, value: string) => {
	db.prepare(`INSERT OR IGNORE INTO tags (namespace, value) VALUES (?, ?)`).run(namespace, value);
	db.prepare(
		`INSERT INTO series_tags (series_id, tag_id) SELECT ?, id FROM tags WHERE namespace = ? AND value = ?`
	).run(seriesId, namespace, value);
};
const tagsOf = (table: 'series' | 'entry', id: number) =>
	db
		.prepare(
			`SELECT t.namespace || ':' || t.value FROM ${table}_tags x JOIN tags t ON t.id = x.tag_id WHERE x.${table}_id = ? ORDER BY 1`
		)
		.pluck()
		.all(id);
const read = (seriesId: number, entryId: number, page: number, at = 5) =>
	db
		.prepare(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms) VALUES (?, ?, ?, 'page', ?, 1000)`
		)
		.run(at, seriesId, entryId, page);
const history = () =>
	db
		.prepare(
			`SELECT series_id AS s, entry_id AS e, page, duration_ms AS ms FROM reading_events ORDER BY id`
		)
		.all();
const seriesOf = (entryId: number) =>
	db.prepare(`SELECT series_id FROM entries WHERE id = ?`).pluck().get(entryId);

/** The two lined up with one page more at the front of the copy that goes, and that copy settled. */
async function keep(stays: number, goes: number) {
	const [a, b] = [Math.min(stays, goes), Math.max(stays, goes)];
	const rows = [1, 2, 3].map((n) => (goes === a ? { a: n + 1, b: n } : { a: n, b: n + 1 }));
	db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, 1)`).run(
		a,
		b,
		JSON.stringify({ rows, sizes: {} })
	);
	db.prepare(`INSERT INTO dupe_decisions (pair, decision, keep, at) VALUES (?, 'keep', ?, 1)`).run(
		`${a},${b}`,
		stays
	);
	return applyPending();
}

beforeEach(() => {
	for (const t of ['series', 'works', 'dupe_decisions', 'reading_events', 'highlights'])
		db.prepare(`DELETE FROM ${t}`).run();
});

describe('KEEP hands over', () => {
	it('the reading history as it was recorded, and where to go on from', async () => {
		const [sa, sb] = [series('Paper Comet'), series('Paper Comet')];
		const [a, b] = [book(sa), book(sb)];
		read(sa, a, 2);
		read(sb, b, 0);
		db.prepare(`UPDATE entries SET last_position = 3 WHERE id = ?`).run(a);
		expect((await keep(b, a)).applied).toBe(1);
		expect(history()).toEqual([
			{ s: sb, e: b, page: 2, ms: 1000 },
			{ s: sb, e: b, page: 0, ms: 1000 }
		]);
		expect(db.prepare(`SELECT last_position FROM entries WHERE id = ?`).pluck().get(b)).toBe(2);
	});

	it('the tags and people, but not the language and the site, which are the file’s', async () => {
		const [sa, sb] = [series('Paper Comet'), series('Paper Comet')];
		const [a, b] = [book(sa), book(sb)];
		tag(sa, 'author', 'someone');
		tag(sa, 'tag', 'space');
		tag(sa, 'language', 'english');
		tag(sa, 'source', 'one');
		tag(sb, 'source', 'two');
		await keep(b, a);
		expect(tagsOf('series', sb)).toEqual(['author:someone', 'source:two', 'tag:space']);
	});

	it('the place in a series of books, with the kept copy’s own title and tags', async () => {
		const sa = series('Comets');
		const [first, a, last] = [book(sa, 1, 'One'), book(sa, 2, 'Two'), book(sa, 3, 'Three')];
		const sb = series('Paper Comet 2');
		const b = book(sb);
		tag(sb, 'tag', 'space');
		tag(sb, 'language', 'english');
		read(sa, a, 1);
		await keep(b, a);
		expect(
			db.prepare(`SELECT id, title FROM entries WHERE series_id = ? ORDER BY position`).all(sa)
		).toEqual([
			{ id: first, title: 'One' },
			{ id: b, title: 'Paper Comet 2' },
			{ id: last, title: 'Three' }
		]);
		expect(tagsOf('entry', b)).toEqual(['language:english', 'tag:space']);
		expect(history()).toEqual([{ s: sa, e: b, page: 1, ms: 1000 }]);
	});

	it('the highlights, each at the page it was kept at', async () => {
		const [sa, sb] = [series('Paper Comet'), series('Paper Comet')];
		const [a, b] = [book(sa), book(sb)];
		const put = db.prepare(
			`INSERT INTO highlights (kind, series_id, entry_id, number, page, series_title, series_kind, note, made_at)
			VALUES ('page', ?, ?, 1, 2, 'Paper Comet', 'doujin', ?, 1)`
		);
		put.run(sa, a, 'theirs');
		put.run(sb, b, 'mine');
		await keep(b, a);
		expect(
			db
				.prepare(
					`SELECT note, series_id AS s, entry_id AS e, page, state FROM highlights ORDER BY id`
				)
				.all()
		).toEqual([
			{ note: 'theirs', s: sb, e: b, page: 2, state: 'ok' },
			{ note: 'mine', s: sb, e: b, page: 2, state: 'ok' }
		]);
	});

	it('a series’ cover chosen from it, as the same page', async () => {
		const sa = series('Comets');
		const a = book(sa, 1, 'One');
		book(sa, 2, 'Two');
		db.prepare(`UPDATE series SET cover_entry = ?, cover_page = 2 WHERE id = ?`).run(a, sa);
		const b = book(series('Paper Comet'));
		await keep(b, a);
		expect(db.prepare(`SELECT cover_entry, cover_page FROM series WHERE id = ?`).get(sa)).toEqual({
			cover_entry: b,
			cover_page: 1
		});
	});
});

describe('KEEP and a Work', () => {
	const members = () =>
		db.prepare(`SELECT series_id FROM work_series ORDER BY work_id, position`).pluck().all();
	const work = (name: string, ids: number[]) => createWork({ name, seriesIds: ids } as never);

	it('the kept copy takes the other’s place in it', async () => {
		const [sa, sb, other] = [series('Paper Comet'), series('Paper Comet'), series('Glass Harbour')];
		const [a, b] = [book(sa), book(sb)];
		book(other);
		work('Skies', [sa, other]);
		await keep(b, a);
		expect(members()).toEqual([sb, other]);
	});

	it('a kept copy that moves into the other’s series leaves its own place to that series', async () => {
		const [sa, sb, other] = [series('Comets'), series('Paper Comet'), series('Glass Harbour')];
		const a = book(sa, 1, 'One');
		book(sa, 2, 'Two');
		const b = book(sb);
		book(other);
		work('Skies', [sb, other]);
		await keep(b, a);
		expect(seriesOf(b)).toBe(sa);
		expect(members()).toEqual([sa, other]);
	});

	it('stays in its own when both are in one', async () => {
		const s = ['A', 'B', 'C', 'D', 'E'].map((t) => series(t));
		const e = s.map((id) => book(id));
		work('Skies', [s[0], s[2], s[3]]);
		work('Seas', [s[1], s[4]]);
		await keep(e[1], e[0]);
		expect(members()).toEqual([s[2], s[3], s[1], s[4]]);
	});

	it('is refused, nothing changed, when one is in a hidden folder and one is not', async () => {
		const [sa, sb, other] = [
			series('Paper Comet'),
			series('Paper Comet', hiddenRoot, 0),
			series('Glass Harbour')
		];
		const [a, b] = [book(sa), book(sb)];
		book(other);
		read(sa, a, 2);
		work('Skies', [sa, other]);
		const r = await keep(b, a);
		expect(r.refused.map((x) => x.reason)).toEqual([
			"hidden and visible series can't share a Work"
		]);
		expect(members()).toEqual([sa, other]);
		expect(history()).toEqual([{ s: sa, e: a, page: 2, ms: 1000 }]);
	});
});
