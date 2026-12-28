import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const work = mkdtempSync(join(tmpdir(), 'tsundoku-remove-series-'));
const covers = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));
// Before anything imports db.ts: getDb() reads this once and memoises. A cover
// folder of this file's own, which no other spec's sweep reaches.
process.env.DATABASE_PATH = ':memory:';
process.env.COVER_DIR = covers;
process.env.TRASH_DIR = join(work, 'trash');
process.env.LIBRARY_ROOT = join(work, 'library');

const { getDb } = await import('$lib/server/db');
const rs = await import('$lib/server/remove-series');
const books = await import('$lib/server/books');
const { readCover } = await import('$lib/server/covers');
const { deleteBook, deleteSeries } = await import('$lib/server/delete');
const { prunePageless } = await import('$lib/server/import/index');
const { foldSeries } = await import('$lib/server/import/fold');
const { removePicked, restoreRemembered } = await import('$lib/server/import/picked');

/**
 * Taking a series out (doc/DELETING.md, "One way out"): one function writes
 * the rows, the files go only after the commit, a merge's ids keep theirs,
 * and one predicate says whether the reader has touched a series.
 */

const db = getDb();
const T = Date.UTC(2026, 10, 9);
const ROOT = '/lib/Shelf';
const tick = () => new Promise((r) => setImmediate(r));

const series = (id: number, extra: Record<string, unknown> = {}) => {
	const row = {
		id,
		root_id: 1,
		title: `Series ${id}`,
		kind: 'manga',
		hue: 1,
		added_at: T,
		source: 'Folder',
		path: `${ROOT}/s${id}`,
		origin_key: `folder:s${id}`,
		public: 0,
		in_library: 1,
		cover_at: T,
		...extra
	};
	const cols = Object.keys(row);
	db.prepare(
		`INSERT INTO series (${cols.join(', ')}) VALUES (${cols.map((c) => '@' + c).join(', ')})`
	).run(row);
	writeFileSync(join(covers, `${id}.webp`), `cover of ${id}`);
	return id;
};
const entry = (seriesId: number, position = 1, extra: Record<string, unknown> = {}) => {
	const row = {
		series_id: seriesId,
		position,
		label: `Ch. ${position}`,
		added_at: T,
		file: `c${position}.cbz`,
		source_url: '',
		...extra
	};
	const cols = Object.keys(row);
	return Number(
		db
			.prepare(
				`INSERT INTO entries (${cols.join(', ')}) VALUES (${cols.map((c) => '@' + c).join(', ')})`
			)
			.run(row).lastInsertRowid
	);
};
/** Every file the cover folder keeps by an entry's id. */
const entryFiles = (id: number) => [
	join(covers, 'episodes', `${id}.webp`),
	join(covers, 'episodes', `${id}.sprite.jpg`),
	join(covers, 'episodes', `${id}.sprite.json`),
	join(covers, 'pages', String(id), '0-abc.webp'),
	join(covers, 'books', `${id}-abc.webp`)
];
const makeEntryFiles = (id: number) => {
	for (const f of entryFiles(id)) {
		mkdirSync(join(f, '..'), { recursive: true });
		writeFileSync(f, `of ${id}`);
	}
};
const there = (id: number) => !!db.prepare(`SELECT 1 FROM series WHERE id = ?`).get(id);
const coverThere = (id: number) => existsSync(join(covers, `${id}.webp`));

beforeEach(() => {
	db.exec(`DELETE FROM season_merges; DELETE FROM remembered_series; DELETE FROM works;
		DELETE FROM picked_folder; DELETE FROM collections; DELETE FROM series; DELETE FROM roots`);
	rmSync(covers, { recursive: true, force: true });
	mkdirSync(covers, { recursive: true });
	db.prepare(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Shelf', ?, 0)`).run(ROOT);
});

describe('removeSeries', () => {
	it('leaves the row and its files when the transaction rolls back', () => {
		const id = series(10);
		const e = entry(id);
		makeEntryFiles(e);
		let left = rs.noLeftovers();
		expect(() =>
			db.transaction(() => {
				left = rs.removeSeries(db, id);
				throw new Error('a later step of the same path failed');
			})()
		).toThrow('a later step');
		expect(there(id)).toBe(true);
		expect(coverThere(id)).toBe(true);
		// Even dropped by mistake, what a row still names stays.
		rs.dropLeftovers(db, left);
		expect(coverThere(id)).toBe(true);
		for (const f of entryFiles(e)) expect(existsSync(f)).toBe(true);
	});

	it('removes the cover and its chapters’ files only once dropped, and no one else’s', () => {
		const id = series(10);
		const other = series(11);
		const e = entry(id);
		const kept = entry(other);
		makeEntryFiles(e);
		makeEntryFiles(kept);
		const left = db.transaction(() => rs.removeSeries(db, id))();
		expect(there(id)).toBe(false);
		// Nothing on disk until the caller drops it, after its commit.
		expect(coverThere(id)).toBe(true);
		rs.dropLeftovers(db, left);
		expect(coverThere(id)).toBe(false);
		for (const f of entryFiles(e)) expect(existsSync(f)).toBe(false);
		expect(coverThere(other)).toBe(true);
		for (const f of entryFiles(kept)) expect(existsSync(f)).toBe(true);
	});

	it('keeps a file whose id a new row has taken before the drop', () => {
		const id = series(10);
		const left = rs.removeSeries(db, id);
		series(10, { title: 'A newcomer' });
		rs.dropLeftovers(db, left);
		expect(coverThere(id)).toBe(true);
	});

	it('keeps the files where the id comes back (`files: false`)', () => {
		const id = series(10);
		rs.dropLeftovers(db, rs.removeSeries(db, id, { files: false }));
		expect(existsSync(join(covers, `${id}.webp`))).toBe(true);
	});

	it('remembers what the reader made of it by its key, `public` included', () => {
		const id = series(10, { rating: 8, favourite: 1, hidden: 1, public: 1 });
		rs.removeSeries(db, id, { remember: { now: T, also: { browsing: false } } });
		const state = JSON.parse(
			db
				.prepare(`SELECT state FROM remembered_series WHERE origin_key = 'folder:s10'`)
				.pluck()
				.get() as string
		);
		expect(state.series).toMatchObject({ rating: 8, favourite: 1, hidden: 1, public: 1 });
		expect(state.browsing).toBe(false);
	});
});

describe('the paths that take a series out', () => {
	it('DELETE of a book: the series its last book leaves goes with its cover file', async () => {
		const id = series(10, { path: '' });
		const e = entry(id, 1, { file: '' });
		const r = await deleteBook(id, e, true, T);
		expect(r.seriesGone).toBe(true);
		expect(coverThere(id)).toBe(false);
	});

	it('DELETE of one book of several takes that book’s cover-folder files after the commit, and no one else’s', async () => {
		const id = series(10, { path: '' });
		const first = entry(id, 1, { file: '' });
		const second = entry(id, 2, { file: '' });
		makeEntryFiles(first);
		makeEntryFiles(second);
		// A book cover's prefix is `<entry>-`: another entry whose id starts with
		// this one's digits keeps its own.
		const neighbour = join(covers, 'books', `${first}0-x.webp`);
		writeFileSync(neighbour, 'not this book’s');
		const r = await deleteBook(id, first, true, T);
		expect(r.seriesGone).toBe(false);
		for (const f of entryFiles(first)) expect(existsSync(f)).toBe(false);
		expect(existsSync(join(covers, 'pages', String(first)))).toBe(false);
		for (const f of entryFiles(second)) expect(existsSync(f)).toBe(true);
		expect(existsSync(neighbour)).toBe(true);
		expect(coverThere(id)).toBe(true);
	});

	it('DELETE of a series’ last book takes that book’s cover-folder files with the series’ cover', async () => {
		const id = series(10, { path: '' });
		const e = entry(id, 1, { file: '' });
		makeEntryFiles(e);
		const r = await deleteBook(id, e, true, T);
		expect(r.seriesGone).toBe(true);
		expect(coverThere(id)).toBe(false);
		for (const f of entryFiles(e)) expect(existsSync(f)).toBe(false);
	});

	it('DELETE of one book that rolls back keeps its row and its files', async () => {
		const id = series(10, { path: '' });
		const first = entry(id, 1, { file: '' });
		entry(id, 2, { file: '' });
		makeEntryFiles(first);
		// A later step of the same transaction fails: the renumbering of the books left.
		db.exec(`CREATE TEMP TRIGGER held BEFORE UPDATE OF position ON entries
			BEGIN SELECT RAISE(ABORT, 'a later step failed'); END`);
		try {
			await expect(deleteBook(id, first, true, T)).rejects.toThrow('a later step failed');
		} finally {
			db.exec(`DROP TRIGGER held`);
		}
		expect(db.prepare(`SELECT 1 FROM entries WHERE id = ?`).get(first)).toBeTruthy();
		for (const f of entryFiles(first)) expect(existsSync(f)).toBe(true);
	});

	it('keeps a book’s files whose id a new entry has taken before the drop', () => {
		const id = series(10, { path: '' });
		const e = entry(id, 1, { file: '' });
		db.prepare(`DELETE FROM entries WHERE id = ?`).run(e);
		// The id is taken again, and the new row makes its own files.
		expect(entry(id, 1, { file: '', id: e })).toBe(e);
		makeEntryFiles(e);
		rs.dropLeftovers(db, { ...rs.noLeftovers(), entries: [e] });
		for (const f of entryFiles(e)) expect(existsSync(f)).toBe(true);
	});

	it('DELETE of a series still takes its cover file', async () => {
		const id = series(10, { path: '' });
		entry(id, 1, { file: '' });
		await deleteSeries([id], true, T);
		expect(coverThere(id)).toBe(false);
	});

	it('a fold inside the writer’s transaction drops the folded series’ cover once it has ended', async () => {
		const from = series(10, { path: '' });
		const into = series(11, { path: '' });
		db.transaction(() => foldSeries(db, from, into))();
		expect(there(from)).toBe(false);
		await tick();
		expect(coverThere(from)).toBe(false);
		expect(coverThere(into)).toBe(true);
	});

	it('REMOVE’s take-out remembers `public`, and bringing it back writes it again', () => {
		db.prepare(
			`INSERT INTO picked_folder (id, name, root, way, added_at) VALUES (1, 'Shelf', ?, 'kept', ?)`
		).run(ROOT, T);
		const id = series(10, { public: 1, rating: 6 });
		expect(removePicked(db, { takeOut: true }, T)).toEqual([id]);
		expect(coverThere(id)).toBe(false);
		series(10, { public: 0 });
		expect(restoreRemembered(db, 'folder:s10')).toBe(true);
		expect(db.prepare(`SELECT public, rating FROM series WHERE id = 10`).get()).toEqual({
			public: 1,
			rating: 6
		});
	});

	it('a memory kept before `public` was brings a series back with the column’s default', () => {
		const id = series(10, { public: 1 });
		const was = rs.remember(db, id);
		delete was.series.public;
		db.prepare(
			`INSERT INTO remembered_series (origin_key, remembered_at, state) VALUES ('folder:s10', ?, ?)`
		).run(T, JSON.stringify(was));
		expect(restoreRemembered(db, 'folder:s10')).toBe(true);
		expect(db.prepare(`SELECT public FROM series WHERE id = 10`).pluck().get()).toBe(0);
	});
});

describe('a merge’s ids come back', () => {
	const anime = (id: number) =>
		series(id, {
			kind: 'anime',
			source: 'Aniyomi',
			path: '',
			origin_key: `aniyomi:7:/tide-${id}`,
			public: 1
		});

	it('UNGROUP brings an absorbed season back with its cover served', async () => {
		const [one, two] = [anime(21), anime(22)];
		for (const id of [one, two])
			entry(id, 1, { file: '', season: 1, episode_number: 1, label: 'Ep. 1' });
		const show = books.mergeSeasons({ seriesIds: [one, two], now: T }).seriesId;
		await tick();
		books.ungroupSeasons(show, T);
		await tick();
		const back = show === one ? two : one;
		expect(there(back)).toBe(true);
		expect(await readCover(back, true)).toMatchObject({ body: Buffer.from(`cover of ${back}`) });
	});

	it('a season taken out of a show of three, then UNGROUP: every season keeps its cover', async () => {
		const ids = [anime(21), anime(22), anime(23)];
		for (const id of ids) entry(id, 1, { file: '', season: 1, episode_number: 1, label: 'Ep. 1' });
		const show = books.mergeSeasons({ seriesIds: ids, now: T }).seriesId;
		books.takeOutSeason(show, 3);
		await tick();
		books.ungroupSeasons(show, T);
		await tick();
		for (const id of ids) expect(coverThere(id)).toBe(true);
	});

	/** A merge's placeholder: the row that holds an absorbed id for UNGROUP. */
	const held = (id: number) =>
		!!db.prepare(`SELECT 1 FROM series WHERE id = ? AND reserve_at IS NOT NULL`).get(id);
	/** Two shows of two seasons each, from 21 and 22 and from 23 and 24, and the id each absorbed. */
	const twoShows = async () => {
		for (const id of [21, 22, 23, 24])
			entry(anime(id), 1, { file: '', season: 1, episode_number: 1, label: 'Ep. 1' });
		const show = books.mergeSeasons({ seriesIds: [21, 22], now: T }).seriesId;
		const other = books.mergeSeasons({ seriesIds: [23, 24], now: T }).seriesId;
		await tick();
		return { show, absorbed: show === 21 ? 22 : 21, other, otherAbsorbed: other === 23 ? 24 : 23 };
	};

	it('DELETE of a merged show takes the cover of the id it held, and leaves another show’s', async () => {
		const { show, absorbed, other, otherAbsorbed } = await twoShows();
		// Kept for UNGROUP while the show stands.
		expect(held(absorbed)).toBe(true);
		expect(coverThere(absorbed)).toBe(true);

		await deleteSeries([show], true, T);
		expect([there(show), there(absorbed)]).toEqual([false, false]);
		expect([coverThere(show), coverThere(absorbed)]).toEqual([false, false]);
		expect(readdirSync(covers).filter((f) => f === '21.webp' || f === '22.webp')).toEqual([]);
		// The other show, and the id it holds, keep their rows and their covers.
		expect(there(other)).toBe(true);
		expect(held(otherAbsorbed)).toBe(true);
		expect([coverThere(other), coverThere(otherAbsorbed)]).toEqual([true, true]);
	});

	it('DELETE of a show a season was taken out of: the id still held loses its cover, the season out keeps its own', async () => {
		const ids = [anime(21), anime(22), anime(23)];
		for (const id of ids) entry(id, 1, { file: '', season: 1, episode_number: 1, label: 'Ep. 1' });
		const show = books.mergeSeasons({ seriesIds: ids, now: T }).seriesId;
		const out = books.takeOutSeason(show, 3);
		await tick();
		const still = ids.find((id) => id !== show && id !== out)!;
		expect(held(still)).toBe(true);
		expect(coverThere(still)).toBe(true);

		await deleteSeries([show], true, T);
		expect([there(show), there(still)]).toEqual([false, false]);
		expect([coverThere(show), coverThere(still)]).toEqual([false, false]);
		expect(there(out)).toBe(true);
		expect(held(out)).toBe(false);
		expect(coverThere(out)).toBe(true);
	});

	it('removeSeries lists the ids a merged show holds beside its own, never another show’s, and a rollback keeps them', async () => {
		const { show, absorbed, other, otherAbsorbed } = await twoShows();
		let left = rs.noLeftovers();
		expect(() =>
			db.transaction(() => {
				left = rs.removeSeries(db, show);
				throw new Error('a later step of the same path failed');
			})()
		).toThrow('a later step');
		expect([...left.series].sort((a, b) => a - b)).toEqual([show, absorbed].sort((a, b) => a - b));
		// Rolled back: the placeholder is there again, and so its cover stays.
		rs.dropLeftovers(db, left);
		expect([there(show), held(absorbed)]).toEqual([true, true]);
		expect([coverThere(show), coverThere(absorbed)]).toEqual([true, true]);
		expect([held(otherAbsorbed), coverThere(other), coverThere(otherAbsorbed)]).toEqual([
			true,
			true,
			true
		]);
		// Where the same ids come back on UNDO, nothing is listed, the held ids included.
		expect(() =>
			db.transaction(() => {
				left = rs.removeSeries(db, show, { files: false });
				throw new Error('rolled back');
			})()
		).toThrow('rolled back');
		expect(left.series).toEqual([]);
	});
});

describe('touched', () => {
	const touched = (id: number) =>
		!!db.prepare(`SELECT 1 FROM series s WHERE s.id = ? AND ${rs.touchedSql('s')}`).get(id);

	it('is false for a series nobody has marked', () => {
		expect(touched(series(10))).toBe(false);
	});

	// One case per line of the predicate: each makes the series the reader's alone.
	const marks: Record<string, (id: number) => void> = {
		rating: (id) => db.prepare(`UPDATE series SET rating = 6 WHERE id = ?`).run(id),
		favourite: (id) => db.prepare(`UPDATE series SET favourite = 1 WHERE id = ?`).run(id),
		hidden: (id) => db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id),
		public: (id) => db.prepare(`UPDATE series SET public = 1 WHERE id = ?`).run(id),
		kind: (id) => db.prepare(`UPDATE series SET kind_set_at = ? WHERE id = ?`).run(T, id),
		cover: (id) => db.prepare(`UPDATE series SET cover_set_at = ? WHERE id = ?`).run(T, id),
		facts: (id) => db.prepare(`UPDATE series SET status_set_at = ? WHERE id = ?`).run(T, id),
		shelves: (id) => {
			db.exec(`INSERT INTO collections (id, name, position) VALUES (1, 'Keep', 0)`);
			db.prepare(`INSERT INTO collection_series (collection_id, series_id) VALUES (1, ?)`).run(id);
		},
		entries: (id) => entry(id, 1, { read_at: T }),
		events: (id) =>
			db
				.prepare(
					`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms)
					VALUES (?, ?, NULL, 'open', NULL, 0)`
				)
				.run(T, id),
		work: (id) => {
			const other = series(id + 1);
			db.exec(
				`INSERT INTO works (id, name, created_at, order_mode) VALUES (1, 'A Work', ${T}, 'hand')`
			);
			db.prepare(
				`INSERT INTO work_series (work_id, series_id, position) VALUES (1, ?, 1), (1, ?, 2)`
			).run(id, other);
		},
		links: (id) =>
			db
				.prepare(
					`INSERT INTO series_links (series_id, anilist_id, via, linked_at) VALUES (?, 1, 'exact', ?)`
				)
				.run(id, T)
	};

	it('has a case for every line of the predicate', () => {
		expect(Object.keys(marks).sort()).toEqual(rs.TOUCHED.map(([name]) => name).sort());
	});

	for (const [name, mark] of Object.entries(marks))
		it(`is true for ${name}`, () => {
			const id = series(10);
			mark(id);
			expect(touched(id)).toBe(true);
		});
});

describe('a scan’s empty series (prunePageless)', () => {
	it('prunes an untouched one, spares one hidden by hand, and never a placeholder', async () => {
		const bare = series(10);
		const hidden = series(11, { hidden: 1 });
		const held = series(12, { reserve_at: T });
		const read = series(13);
		entry(read);
		expect(prunePageless(db, 1, ROOT, new Set())).toEqual({ entries: 0, series: 1 });
		expect([bare, hidden, held, read].map(there)).toEqual([false, true, true, true]);
		await tick();
		expect(coverThere(bare)).toBe(false);
	});

	it('spares one whose kind the reader set', () => {
		const id = series(10, { kind_set_at: T });
		prunePageless(db, 1, ROOT, new Set());
		expect(there(id)).toBe(true);
	});
});

describe('the one list', () => {
	it('the folder’s take-out still finds `remember` where REMOVE’s callers did', async () => {
		const picked = await import('$lib/server/import/picked');
		expect(picked.remember).toBe(rs.remember);
	});

	it('names every file it leaves under the cover folder', () => {
		const id = series(10);
		const e = entry(id);
		makeEntryFiles(e);
		rs.dropLeftovers(db, rs.removeSeries(db, id));
		expect(
			readdirSync(covers).filter((f) => f !== 'episodes' && f !== 'pages' && f !== 'books')
		).toEqual([]);
		expect(readdirSync(join(covers, 'episodes'))).toEqual([]);
		expect(readdirSync(join(covers, 'books'))).toEqual([]);
		expect(readdirSync(join(covers, 'pages'))).toEqual([]);
	});
});
