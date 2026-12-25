import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { seedSample, BOOK_ROWS, BOOK_SERIES_TITLE } = await import('$lib/server/fixtures');
const lib = await import('$lib/server/library');
const series = await import('$lib/server/series');
const books = await import('$lib/server/books');
const { dataPaths } = await import('$lib/server/data-dirs');
// Reveal is a value only the server makes (prefs.ts), never a bare '1'.
const { revealValue } = await import('$lib/server/prefs');
const { booksCount, booksOf, continueAction, extrasOf, isBookSeries, seriesMeta } =
	await import('$lib/library/series');

/** A fresh library per test: grouping reshapes the data under test. */
beforeEach(() => {
	const db = getDb();
	db.exec(`DELETE FROM roots; DELETE FROM collections; DELETE FROM tags; DELETE FROM scan_jobs;
		DELETE FROM suggestion_dismissals; DELETE FROM person_favourites; DELETE FROM history_removed;`);
	seedSample(db, Date.UTC(2026, 8, 22));
});

const idOf = (title: string) => lib.listSeries({ reveal: true }).find((s) => s.title === title)?.id;
const logRows = (entryId: number) =>
	getDb().prepare(`SELECT series_id FROM reading_events WHERE entry_id = ?`).all(entryId) as {
		series_id: number;
	}[];

describe('a seeded series of books', () => {
	it('keeps each book’s own rating, favourite, title and tags', () => {
		const s = series.seriesPage(idOf(BOOK_SERIES_TITLE)!, true)!;
		expect(s.entries.map((e) => e.title)).toEqual(BOOK_ROWS.slice(0, 4).map((r) => r.title));
		expect(s.entries.map((e) => e.rating)).toEqual([8, 6, 0, 8]);
		expect(s.entries.map((e) => e.favourite)).toEqual([false, false, true, false]);
		expect(s.entries[0].tags).toContainEqual({ namespace: 'circle', value: 'Hakka Kousha' });
		// The series has its own rating, unrated until set: nothing was averaged.
		expect(s.rating).toBe(0);
	});
});

describe('grouping', () => {
	it('moves books in, in order, with their log rows, and deletes the emptied singletons', () => {
		const a = idOf(BOOK_ROWS[4].title)!;
		const b = idOf(BOOK_ROWS[5].title)!;
		const entryA = series.seriesPage(a, true)!.entries[0].id;
		getDb()
			.prepare(
				`INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (1, ?, ?, 'open')`
			)
			.run(a, entryA);
		const { seriesId } = books.groupIntoSeries({ seriesIds: [b, a], name: 'Extras' });
		const s = series.seriesPage(seriesId, true)!;
		expect(s.title).toBe('Extras');
		expect(s.entries.map((e) => e.title)).toEqual([BOOK_ROWS[5].title, BOOK_ROWS[4].title]);
		expect(idOf(BOOK_ROWS[4].title)).toBeUndefined();
		// The book's reading history followed it instead of cascading away.
		expect(logRows(entryA)).toEqual([{ series_id: seriesId }]);
	});

	it('adds singletons to the end of an existing series', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		books.groupIntoSeries({ seriesIds: [idOf(BOOK_ROWS[4].title)!], into: km });
		const s = series.seriesPage(km, true)!;
		expect(s.entries).toHaveLength(5);
		expect(s.entries[4].title).toBe(BOOK_ROWS[4].title);
		expect(s.entries.map((e) => e.number)).toEqual([1, 2, 3, 4, 5]);
	});

	it('refuses what is not a single doujin book, or a series of one, or no name', () => {
		const manga = idOf('Dungeon Meshi')!;
		const single = idOf(BOOK_ROWS[4].title)!;
		expect(() => books.groupIntoSeries({ seriesIds: [manga, single], name: 'X' })).toThrow(
			books.GroupingError
		);
		expect(() => books.groupIntoSeries({ seriesIds: [single], name: 'X' })).toThrow(
			books.GroupingError
		);
		expect(() =>
			books.groupIntoSeries({ seriesIds: [single, idOf(BOOK_ROWS[5].title)!], name: '  ' })
		).toThrow(books.GroupingError);
	});

	it('refuses to mix hidden and visible, so a hidden book never joins a visible series', () => {
		const visible = idOf('Hoshi no Umi no Tabibito')!;
		const hidden = idOf(BOOK_ROWS[4].title)!;
		expect(() => books.groupIntoSeries({ seriesIds: [visible, hidden], name: 'Mixed' })).toThrow(
			/hidden and visible/
		);
	});

	/**
	 * Two devices' downloads of one doujin's books, in a Mihon root at
	 * `<library>/Mihon` (doc/SYNC.md, "One root per source"). Their paths
	 * differ, so the group starts from the root's path and `rehome` widens it
	 * over each file. Each book has a file: with none, nothing would widen.
	 */
	const devicesBooks = (key: (dir: string) => string) => {
		const db = getDb();
		const { library } = dataPaths();
		const root = Number(
			db
				.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Mihon', ?, 0)`)
				.run(join(library, 'Mihon')).lastInsertRowid
		);
		// Two devices, so the books share `<library>/devices` and no folder below it.
		const dirs = [
			'devices/tablet/Mihon/downloads/Made Up Source (EN)/Paper Lanterns',
			'devices/phone/Mihon/downloads/Made Up Source (EN)/Salt Roads'
		];
		const ids = dirs.map((dir) => {
			const id = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, hue, added_at, indexed_at, origin_key, path)
						VALUES (?, ?, 'doujin', 1, 1, 1, ?, ?)`
					)
					.run(root, dir.split('/').pop(), key(dir), join(library, dir)).lastInsertRowid
			);
			db.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, file) VALUES (?, 1, 'Ch. 1', 1, 'Ch. 1.cbz')`
			).run(id);
			return id;
		});
		return { library, dirs, ids };
	};
	const pathAndFiles = (seriesId: number, entryIds: number[]) => {
		const db = getDb();
		const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(seriesId) as {
			path: string;
		};
		const fileOf = db.prepare(`SELECT file FROM entries WHERE id = ?`);
		return { path, files: entryIds.map((id) => (fileOf.get(id) as { file: string }).file) };
	};

	it('names a series of books from different folders from its root, widened over each file: under <library>/Mihon, the library itself', () => {
		// A device's download before a backup lists it carries a `mihon-dir:`
		// key, which is not a `mihon:` one: `nameFromRoot` doesn't run, so the
		// root's path is what the files widen, and nothing else decides it.
		const { library, dirs, ids } = devicesBooks(
			(dir) => `mihon-dir:${dir.split('/').slice(-2).join('/')}`
		);
		const { seriesId, entryIds } = books.groupIntoSeries({ seriesIds: ids, name: 'Two Devices' });
		const { path, files } = pathAndFiles(seriesId, entryIds);
		expect(path).toBe(library);
		expect(files).toEqual(dirs.map((d) => `${d}/Ch. 1.cbz`));
		expect(files.map((f) => join(path, f))).toEqual(dirs.map((d) => join(library, d, 'Ch. 1.cbz')));
	});

	it('ends at the library too when a backup lists the books (not the pin: nameFromRoot widens any start there)', () => {
		// The common case, for doc/SYNC.md's sentence. With a `mihon:` key
		// `nameFromRoot` widens the path over `<library>/Mihon/book` whatever it
		// started from, so this case stays green under a wrong fallback; the case
		// above is the one that pins it.
		const { library, dirs, ids } = devicesBooks(
			(dir) => `mihon:9:/${dir.split('/').pop()!.toLowerCase().replace(' ', '-')}`
		);
		const { seriesId, entryIds } = books.groupIntoSeries({ seriesIds: ids, name: 'Two Devices' });
		const { path, files } = pathAndFiles(seriesId, entryIds);
		expect(path).toBe(library);
		expect(files).toEqual(dirs.map((d) => `${d}/Ch. 1.cbz`));
	});
});

describe('taking out, moving and reordering', () => {
	it('takes a book back out as a singleton with its rating, favourite, tags, progress and log', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const night = series.seriesPage(km, true)!.entries[2];
		const before = logRows(night.id).length;
		const [single] = books.takeOut(km, [night.id]);
		const s = series.seriesPage(single, true)!;
		expect(s.title).toBe('Kaori Mama on Night Duty');
		expect(s.favourite).toBe(true);
		expect(s.entries[0]).toMatchObject({ id: night.id, lastPosition: night.lastPosition });
		expect(s.tags).toContainEqual({ namespace: 'artist', value: 'Aoi Rin' });
		expect(logRows(night.id)).toHaveLength(before);
		expect(logRows(night.id).every((r) => r.series_id === single)).toBe(true);
		expect(series.seriesPage(km, true)!.entries.map((e) => e.number)).toEqual([1, 2, 3]);
	});

	it('deletes a series that every book was taken out of', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const ids = series.seriesPage(km, true)!.entries.map((e) => e.id);
		expect(books.takeOut(km, ids)).toHaveLength(4);
		expect(idOf(BOOK_SERIES_TITLE)).toBeUndefined();
	});

	it('reorders, keeping anything left out at the end', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const [a, b, c, d] = series.seriesPage(km, true)!.entries.map((e) => e.id);
		books.reorderBooks(km, [c, a]);
		expect(series.seriesPage(km, true)!.entries.map((e) => e.id)).toEqual([c, a, b, d]);
	});

	it('moves a book into another series of books', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const other = books.groupIntoSeries({
			seriesIds: [idOf(BOOK_ROWS[4].title)!, idOf(BOOK_ROWS[5].title)!],
			name: 'Extras'
		}).seriesId;
		const bath = series.seriesPage(km, true)!.entries[0].id;
		books.moveBook(km, bath, other);
		expect(series.seriesPage(other, true)!.entries.map((e) => e.id)).toContain(bath);
		expect(series.seriesPage(km, true)!.entries).toHaveLength(3);
	});

	it('rates and favourites a book without touching the series or its siblings', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const [first, second] = series.seriesPage(km, true)!.entries;
		books.setBookRating(km, first.id, 1);
		books.setBookFavourite(km, first.id, true);
		const s = series.seriesPage(km, true)!;
		expect(s.entries[0]).toMatchObject({ rating: 1, favourite: true });
		expect(s.entries[1]).toMatchObject({ rating: second.rating, favourite: second.favourite });
		expect(s.rating).toBe(0);
		// A book of another series cannot be reached through this one.
		const stranger = series.seriesPage(idOf(BOOK_ROWS[4].title)!, true)!.entries[0].id;
		expect(books.setBookRating(km, stranger, 5)).toBe(0);
	});
});

describe('suggestions', () => {
	it('offers the singletons that share a stem, and only those', () => {
		const holiday = idOf(BOOK_ROWS[4].title)!;
		const sugg = books.suggestionFor(holiday, true)!;
		expect(sugg.books.map((b) => b.title).sort()).toEqual(
			[BOOK_ROWS[4].title, BOOK_ROWS[5].title].sort()
		);
		// The grouped series is not a singleton, so it is never suggested.
		expect(books.suggestionFor(idOf(BOOK_SERIES_TITLE)!, true)).toBeNull();
	});

	it('never mentions a hidden book while reveal is off', () => {
		expect(books.suggestionFor(idOf(BOOK_ROWS[4].title)!, false)).toBeNull();
	});

	it('stays dismissed, and can be undone', () => {
		const holiday = idOf(BOOK_ROWS[4].title)!;
		const key = books.dismissSuggestion(
			books.suggestionFor(holiday, true)!.books.map((b) => b.seriesId)
		);
		expect(books.suggestionFor(holiday, true)).toBeNull();
		books.undoDismissal(key);
		expect(books.suggestionFor(holiday, true)).not.toBeNull();
	});
});

describe('a book’s own tags', () => {
	const tagsOf = (entryId: number) =>
		(
			getDb()
				.prepare(
					`SELECT t.namespace || ':' || t.value AS k FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ?`
				)
				.all(entryId) as { k: string }[]
		).map((r) => r.k);
	const seriesTags = (id: number) =>
		series.seriesPage(id, true)!.tags.map((t) => `${t.namespace}:${t.value}`);

	it('tags the one book, and the series carries it too', () => {
		const id = idOf(BOOK_SERIES_TITLE)!;
		const [a, b] = series.seriesPage(id, true)!.entries;
		expect(books.addBookTag(id, a.id, { namespace: 'tag', value: 'beach' })).toBe(true);
		expect(tagsOf(a.id)).toContain('tag:beach');
		expect(tagsOf(b.id)).not.toContain('tag:beach');
		expect(seriesTags(id)).toContain('tag:beach');
		// A book that isn't in this series is refused.
		expect(books.addBookTag(id + 999, a.id, { namespace: 'tag', value: 'x' })).toBe(false);
	});

	it('keeps it on the series while another book has it, and drops it with the last', () => {
		const id = idOf(BOOK_SERIES_TITLE)!;
		const [a, b] = series.seriesPage(id, true)!.entries;
		const beach = { namespace: 'tag', value: 'beach' };
		books.addBookTag(id, a.id, beach);
		books.addBookTag(id, b.id, beach);
		expect(books.removeBookTag(id, a.id, beach)).toBe(true);
		expect(tagsOf(a.id)).not.toContain('tag:beach');
		expect(seriesTags(id)).toContain('tag:beach');
		books.removeBookTag(id, b.id, beach);
		expect(seriesTags(id)).not.toContain('tag:beach');
	});

	it('suggests with ✓ ON THIS for the book’s tags, not the series’', () => {
		const id = idOf(BOOK_SERIES_TITLE)!;
		const [a, b] = series.seriesPage(id, true)!.entries;
		books.addBookTag(id, a.id, { namespace: 'tag', value: 'beach' });
		const onA = series.suggestTags(id, { namespace: 'tag', value: 'bea' }, true, 6, a.id);
		const onB = series.suggestTags(id, { namespace: 'tag', value: 'bea' }, true, 6, b.id);
		expect(onA.find((s) => s.value === 'beach')?.onThis).toBe(true);
		expect(onB.find((s) => s.value === 'beach')?.onThis).toBe(false);
	});
});

describe('a hand-made extra beside a doujin', () => {
	/** An entry carrying front matter: what only a hand-made row writes on a doujin. */
	const addExtra = (seriesId: number, title = 'An Extra', position = 99) =>
		Number(
			getDb()
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file, bytes, matter)
					VALUES (?, ?, 'Extra', ?, 0, 1, '', 0, 'front')`
				)
				.run(seriesId, position, title).lastInsertRowid
		);

	it('is not a book: a single book beside it says 1 BOOK and is not a series of books', () => {
		const single = idOf(BOOK_ROWS[4].title)!;
		expect(single).toBeGreaterThan(0);
		const extra = addExtra(single);
		const s = series.seriesPage(single, true)!;
		expect(s.entries.map((e) => e.id)).toContain(extra);
		expect(isBookSeries(s)).toBe(false);
		expect(seriesMeta(s)).toBe('DOUJIN · HENTOID · 1 BOOK');
		expect(booksCount(s.entries)).toBe('1 · 0 READ');
		// And the extra is not where CONTINUE is: the book is.
		const cta = continueAction(s);
		expect(cta.entry?.id).toBe(s.entries[0].id);
		// The two that are apart are exactly the book and the extra.
		expect(booksOf(s.entries).map((e) => e.id)).toEqual([s.entries[0].id]);
		expect(extrasOf(s.entries).map((e) => e.id)).toEqual([extra]);
	});

	it('is never the book when its row sorts first: CONTINUE still reads the book', () => {
		const single = idOf(BOOK_ROWS[4].title)!;
		const extra = addExtra(single, 'Before The Book', -1);
		const s = series.seriesPage(single, true)!;
		// The setup: the extra's row sorts first (`ORDER BY position, id`).
		expect(s.entries[0].id).toBe(extra);
		expect(s.entries[1].matter).toBe('');
		expect(isBookSeries(s)).toBe(false);
		expect(seriesMeta(s)).toBe('DOUJIN · HENTOID · 1 BOOK');
		// The book is the one whose pages CONTINUE opens, not the extra's one.
		const cta = continueAction(s);
		expect(cta.entry?.id).toBe(s.entries[1].id);
		expect(cta.meta).toBe('30 PAGES');
		expect(booksOf(s.entries).map((e) => e.id)).toEqual([s.entries[1].id]);
		expect(extrasOf(s.entries).map((e) => e.id)).toEqual([extra]);
	});

	it('is not counted in a series of books: four books and an extra say 4 BOOKS', () => {
		const km = idOf(BOOK_SERIES_TITLE)!;
		const extra = addExtra(km);
		const s = series.seriesPage(km, true)!;
		expect(s.entries).toHaveLength(5);
		expect(isBookSeries(s)).toBe(true);
		expect(seriesMeta(s)).toBe('DOUJIN SERIES · 4 BOOKS');
		expect(booksCount(s.entries)).toBe('4 · 2 READ');
		expect(extrasOf(s.entries).map((e) => e.id)).toEqual([extra]);
		// BOOK n numbers the books: the extra has no place in the order.
		expect(booksOf(s.entries).map((e) => e.number)).toEqual([1, 2, 3, 4]);
		// Nothing read on the series is the extra's: CONTINUE reads a book.
		expect(continueAction(s).meta).toMatch(/^BOOK \d/);
		expect(continueAction(s).entry?.matter).toBe('');
	});

	it('opens ?book= for a doujin’s extra, and still ignores it on a novel', async () => {
		const { load } = await import('../src/routes/series/[id]/+page.server');
		const doujin = idOf(BOOK_ROWS[4].title)!;
		const extra = addExtra(doujin, 'An Extra', -1);
		// A novel's front matter is its own (the EPUB plans write it); it is not
		// a doujin's extra, so `?book=` is ignored for a novel.
		const novel = idOf('Mushoku Tensei')!;
		const front = Number(
			getDb()
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file, bytes, matter)
					VALUES (?, -1, 'Front', 'Front Matter', 0, 1, '', 0, 'front')`
				)
				.run(novel).lastInsertRowid
		);
		const ask = async (seriesId: number, book: number) =>
			(await load({
				params: { id: String(seriesId) },
				cookies: {
					get: (n: string) => (n === 'tsundoku_reveal' ? revealValue(undefined) : undefined)
				},
				url: new URL(`http://localhost/series/${seriesId}?book=${book}`),
				parent: async () => ({ shelves: [] })
			} as never)) as { book: { id: number } | null };
		expect((await ask(doujin, extra)).book?.id).toBe(extra);
		expect((await ask(novel, front)).book).toBeNull();
	});
});

/**
 * The path a new series of volumes takes (doc/BOOKS.md, "What grouping
 * does"). Nothing widens a volume's file afterwards, so the path holds every
 * one. A novel ADDed online with nothing downloaded has no folder (`path`
 * ''), and a chapter not downloaded has no file.
 */
describe('a new series of volumes’ path', () => {
	/** A root of its own, as a library's `Library` folder. */
	const libraryRoot = () => {
		const path = join(dataPaths().library, 'Library');
		const id = Number(
			getDb().prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Library', ?, 0)`).run(path)
				.lastInsertRowid
		);
		return { id, path };
	};
	const novel = (root: number, title: string, path: string, file: string) => {
		const db = getDb();
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, hue, added_at, indexed_at, path)
					VALUES (?, ?, 'novel', 1, 1, 1, ?)`
				)
				.run(root, title, path).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, available) VALUES (?, 1, 'Ch. 1', 1, ?, ?)`
		).run(id, file, file === '' ? 0 : 1);
		return { id, abs: file === '' ? null : join(path, file) };
	};
	/** An EPUB volume: its folder and its book in it. */
	const epub = (root: number, dir: string, title: string) =>
		novel(root, title, dir, `${title}.epub`);
	/** A novel ADDed from a source with nothing downloaded, as `planNovel` leaves it. */
	const online = (root: number, title: string) => novel(root, title, '', '');
	const grouped = (vols: { id: number; abs: string | null }[]) => {
		const { seriesId, entryIds } = books.groupIntoSeries({
			seriesIds: vols.map((v) => v.id),
			name: 'The Volumes'
		});
		const db = getDb();
		const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(seriesId) as {
			path: string;
		};
		const fileOf = db.prepare(`SELECT file FROM entries WHERE id = ?`);
		const files = entryIds.map((id) => (fileOf.get(id) as { file: string }).file);
		// Every volume that has a file is still found from the series' path.
		const found = files.map((f) => (f === '' ? null : join(path, f)));
		expect(found).toEqual(vols.map((v) => v.abs));
		return { path, files };
	};

	it('takes the root’s path for two volumes in different folders under it', () => {
		const root = libraryRoot();
		const g = grouped([
			epub(root.id, join(root.path, 'First Lantern'), 'Volume 1'),
			epub(root.id, join(root.path, 'Second Lantern'), 'Volume 2')
		]);
		expect(g).toEqual({
			path: root.path,
			files: ['First Lantern/Volume 1.epub', 'Second Lantern/Volume 2.epub']
		});
	});

	it('takes the folder two volumes share below the root', () => {
		const root = libraryRoot();
		const shared = join(root.path, 'Light Novels');
		const g = grouped([
			epub(root.id, join(shared, 'First Lantern'), 'Volume 1'),
			epub(root.id, join(shared, 'Second Lantern'), 'Volume 2')
		]);
		expect(g).toEqual({
			path: shared,
			files: ['First Lantern/Volume 1.epub', 'Second Lantern/Volume 2.epub']
		});
	});

	it('takes / for two folders that share nothing: the root’s path would not hold both', () => {
		const root = libraryRoot();
		const g = grouped([
			epub(root.id, '/x-made-up/First Lantern', 'Volume 1'),
			epub(root.id, '/y-made-up/Second Lantern', 'Volume 2')
		]);
		expect(g).toEqual({
			path: '/',
			files: ['x-made-up/First Lantern/Volume 1.epub', 'y-made-up/Second Lantern/Volume 2.epub']
		});
	});

	it('takes the root’s path for two novels with no folder, not /', () => {
		const root = libraryRoot();
		const g = grouped([online(root.id, 'Volume 1'), online(root.id, 'Volume 2')]);
		expect(g).toEqual({ path: root.path, files: ['', ''] });
	});

	it('takes the root’s path for a novel with no folder and an EPUB under the root', () => {
		const root = libraryRoot();
		const g = grouped([
			online(root.id, 'Volume 1'),
			epub(root.id, join(root.path, 'Second Lantern'), 'Volume 2')
		]);
		expect(g).toEqual({ path: root.path, files: ['', 'Second Lantern/Volume 2.epub'] });
	});

	it('widens the root’s path over an EPUB outside it when a novel has no folder', () => {
		// A device's `Library` joins the library's root of that name
		// (`ensureNamedRoot`), so its books sit outside the root's own folder.
		const root = libraryRoot();
		const phone = join(dataPaths().library, 'devices/phone/Library/Second Lantern');
		const g = grouped([online(root.id, 'Volume 1'), epub(root.id, phone, 'Volume 2')]);
		expect(g).toEqual({
			path: dataPaths().library,
			files: ['', 'devices/phone/Library/Second Lantern/Volume 2.epub']
		});
	});
});
