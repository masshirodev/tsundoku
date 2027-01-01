import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PlannedEntry } from '$lib/import/plan';
import { storedPlace } from '$lib/reader/strip-place';

// A carried-out KEEP queues a cover pass off the request: not what this spec is about.
vi.mock('$lib/server/covers', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/covers')>()),
	refreshCovers: vi.fn(async () => ({ made: 0, kept: 0, none: 0, failed: 0 }))
}));

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.TRASH_DIR = mkdtempSync(join(tmpdir(), 'tsundoku-progress-writers-trash-'));

const { getDb } = await import('$lib/server/db');
const { seedSample, EDITION_ROWS } = await import('$lib/server/fixtures');
const dupes = await import('$lib/server/dupes');
const { pairKey } = await import('$lib/library/dupes');
const { reconcileDuplicates } = await import('$lib/server/duplicates');
const { forgetRecord } = await import('$lib/server/browsing');
const books = await import('$lib/server/books');
const { baseToEdition } = await import('$lib/library/editions');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { restoreRemembered } = await import('$lib/server/import/picked');
const { remember } = await import('$lib/server/remove-series');

/**
 * `entries.last_offset` is the place inside the page `last_position` names
 * (doc/READING-LOG.md, "The place beside the page"): a text's character in its
 * paragraph, or a strip's place stored with its page. Every writer that moves
 * or clears the page clears it, so a text never opens a moved paragraph at the
 * old character. Each writer is run over both shapes.
 */

const db = getDb();
seedSample(db, Date.UTC(2026, 8, 24));
const root = ensureRoot(db, 'Writers', '/nowhere/Writers', false);

/** A text's character in its paragraph. */
const TEXT = 42;
/** A strip's place, 0.7 down page 3. */
const STRIP = storedPlace(2, 7000);

const place = (entryId: number) =>
	db
		.prepare(`SELECT last_position AS page, last_offset AS offset FROM entries WHERE id = ?`)
		.get(entryId) as { page: number | null; offset: number | null };
const put = (entryId: number, page: number | null, offset: number | null) =>
	db
		.prepare(`UPDATE entries SET last_position = ?, last_offset = ? WHERE id = ?`)
		.run(page, offset, entryId);

const seriesIdOf = (title: string) =>
	db.prepare(`SELECT id FROM series WHERE title = ?`).pluck().get(title) as number | undefined;
const entryOfTitle = (title: string) =>
	db
		.prepare(`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?`)
		.pluck()
		.get(title) as number;

describe('KEEP of a duplicate book', () => {
	/** Two single books of four pages, found as a pair, every page lined up with its own. */
	const pair = (title: string) => {
		const book = () => {
			const s = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public) VALUES (?, ?, 'doujin', '', 1, 0, 1)`
					)
					.run(root, title).lastInsertRowid
			);
			return Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, added_at, page_count, available) VALUES (?, 1, 'Book', '', 1, 4, 1)`
					)
					.run(s).lastInsertRowid
			);
		};
		const [a, b] = [book(), book()];
		db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, 1)`).run(
			a,
			b,
			JSON.stringify({
				rows: [1, 2, 3, 4].map((n) => ({ a: n, b: n })),
				sizes: { [a]: [0, 0], [b]: [0, 0] }
			})
		);
		return [a, b];
	};
	const keep = async (stays: number, goes: number) => {
		await dupes.decide(pairKey(stays, goes), 'keep', stays, true, 1);
		expect(await dupes.applyPending()).toMatchObject({ applied: 1, refused: [], failed: [] });
		expect(db.prepare(`SELECT 1 FROM entries WHERE id = ?`).get(goes)).toBeUndefined();
	};

	it('of a copy unread where the other was read: the page and its place go', async () => {
		// The seed's pair.
		const stays = entryOfTitle('Rakugaki Collection Vol. 3');
		const goes = entryOfTitle('Rakugaki Collection Vol. 3 [Digital]');
		db.prepare(`UPDATE entries SET read_at = NULL WHERE id = ?`).run(stays);
		db.prepare(`UPDATE entries SET read_at = 123 WHERE id = ?`).run(goes);
		put(stays, 1, TEXT);
		await keep(stays, goes);
		expect(place(stays)).toEqual({ page: null, offset: null });

		const [a, b] = pair('Lantern Errand');
		db.prepare(`UPDATE entries SET read_at = 123 WHERE id = ?`).run(b);
		put(a, 2, STRIP);
		await keep(a, b);
		expect(place(a)).toEqual({ page: null, offset: null });
	});

	it('of a copy behind the other: the further page, with no place inside it', async () => {
		for (const offset of [TEXT, STRIP]) {
			const [a, b] = pair('Quiet Orchard');
			put(a, 1, offset);
			// The other copy's own place is another copy's page: not carried either.
			put(b, 3, storedPlace(3, 5000));
			await keep(a, b);
			expect(place(a)).toEqual({ page: 3, offset: null });
		}
	});

	it('of a copy already further than the other: its page and place stay', async () => {
		for (const offset of [TEXT, STRIP]) {
			const [a, b] = pair('Salt Meadow');
			put(a, 2, offset);
			put(b, 1, null);
			await keep(a, b);
			expect(place(a)).toEqual({ page: 2, offset });
		}
	});
});

describe('the duplicate chapters pass', () => {
	const entry = (n: number, scanlator: string, o: Partial<PlannedEntry> = {}): PlannedEntry => ({
		position: n,
		label: `Ch. ${n}`,
		title: '',
		sourceUrl: `/ch/${n}/${scanlator}`,
		scanlator,
		available: false,
		file: '',
		bytes: 0,
		pageCount: 0,
		addedAt: 1_700_000_000_000,
		readAt: null,
		lastPosition: null,
		lastOpenedAt: null,
		history: null,
		...o
	});
	// Each chapter from two groups: the copy on disk represents it.
	const chapters = [1, 2, 3, 4, 5].flatMap((n) => [
		entry(n, 'Inkwell', { available: true, file: `c${n}.cbz` }),
		entry(n, 'Paperkite')
	]);
	writeSeries(
		{
			originKey: 'mihon:1:/two-groups',
			source: 'mihon',
			title: 'Two Groups',
			kind: 'manhwa',
			rating: 0,
			favourite: false,
			hidden: false,
			shelves: [],
			tags: [],
			description: '',
			status: '',
			direction: null,
			addedAt: 1_700_000_000_000,
			sourceUrl: '/two-groups',
			path: '',
			entries: chapters
		},
		{ rootId: root, jobId: null, now: 1_800_000_000_000, markMissing: false },
		db
	);
	const sid = seriesIdOf('Two Groups')!;
	const copy = (n: number, scanlator: string) =>
		db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND position = ? AND scanlator = ?`)
			.pluck()
			.get(sid, n, scanlator) as number;
	const opened = (entryId: number, at: number) =>
		db.prepare(`UPDATE entries SET last_opened_at = ? WHERE id = ?`).run(at, entryId);

	it('carries the other copy’s page onto one with none, and clears the place left beside it', () => {
		for (const [n, offset] of [
			[1, TEXT],
			[2, STRIP]
		]) {
			put(copy(n, 'Inkwell'), null, offset);
			put(copy(n, 'Paperkite'), 3, storedPlace(3, 5000));
			opened(copy(n, 'Paperkite'), 50);
		}
		reconcileDuplicates([sid]);
		for (const n of [1, 2]) expect(place(copy(n, 'Inkwell'))).toEqual({ page: 3, offset: null });
	});

	it('writes a page of the copy’s own back with its place, as it does after every import', () => {
		for (const [n, offset] of [
			[3, STRIP],
			[4, TEXT]
		]) {
			put(copy(n, 'Inkwell'), 2, offset);
			opened(copy(n, 'Inkwell'), 40);
			// Opened later, further on: the copy that represents the chapter keeps its own page.
			put(copy(n, 'Paperkite'), 5, null);
			opened(copy(n, 'Paperkite'), 60);
		}
		// Neither copy has a page: nothing moves, so nothing clears.
		put(copy(5, 'Inkwell'), null, TEXT);
		reconcileDuplicates([sid]);
		reconcileDuplicates([sid]);
		expect(place(copy(3, 'Inkwell'))).toEqual({ page: 2, offset: STRIP });
		expect(place(copy(4, 'Inkwell'))).toEqual({ page: 2, offset: TEXT });
		expect(place(copy(5, 'Inkwell'))).toEqual({ page: null, offset: TEXT });
	});
});

describe('FORGET of a browsing record', () => {
	it('clears the place inside the page with the page', () => {
		const sid = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, path, added_at, in_library) VALUES (?, 'Passing Tide', 'manga', '', 1, 0)`
				)
				.run(root).lastInsertRowid
		);
		const chapter = (n: number) =>
			Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, added_at, last_opened_at) VALUES (?, ?, ?, 1, 5)`
					)
					.run(sid, n, `Ch. ${n}`).lastInsertRowid
			);
		const [one, two] = [chapter(1), chapter(2)];
		put(one, 4, TEXT);
		put(two, 2, STRIP);
		expect(forgetRecord(sid, 5_000, db)).toBe(true);
		expect(place(one)).toEqual({ page: null, offset: null });
		expect(place(two)).toEqual({ page: null, offset: null });
	});
});

describe('UNFOLD of a book in two languages', () => {
	const unfold = (seriesId: number) =>
		books.unfoldEditions(seriesId, (rows, p) => baseToEdition(rows, p).page);
	const edition = (seriesId: number) =>
		db
			.prepare(
				`SELECT id FROM entries WHERE edition_of = (SELECT id FROM entries WHERE series_id = ? AND edition_of IS NULL)`
			)
			.pluck()
			.get(seriesId) as number;

	it('gives each edition the book’s page on its own pages, with no place inside it; the book keeps its own', () => {
		// The seed's folded book.
		const book = seriesIdOf(EDITION_ROWS[0].title)!;
		const own = db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND edition_of IS NULL`)
			.pluck()
			.get(book) as number;
		const identity = () => Array.from({ length: 20 }, (_, i) => ({ a: i + 1, b: i + 1 }));
		for (const [ownPlace, left] of [
			[storedPlace(4, 2500), TEXT],
			[TEXT, STRIP]
		]) {
			const other = edition(book);
			put(own, 4, ownPlace);
			// An edition read on its own before the fold keeps its old columns under the book.
			put(other, 9, left);
			const [single] = unfold(book);
			expect(db.prepare(`SELECT series_id FROM entries WHERE id = ?`).pluck().get(other)).toBe(
				single
			);
			expect(place(other)).toEqual({ page: 4, offset: null });
			expect(place(own)).toEqual({ page: 4, offset: ownPlace });
			// Folded again, for the other shape.
			db.prepare(`DELETE FROM dupe_decisions`).run();
			books.foldEditions(book, [single], identity);
		}
	});
});

describe('a take-out brought back by the scan', () => {
	it('restores each remembered page at its top', () => {
		const sid = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, path, added_at, source, origin_key) VALUES (?, 'Kept Lanterns', 'manga', '', 1, 'Folder', 'folder:kept-lanterns')`
				)
				.run(root).lastInsertRowid
		);
		const chapter = (n: number) =>
			Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, added_at, file, source_url) VALUES (?, ?, ?, 1, ?, '')`
					)
					.run(sid, n, `Ch. ${n}`, `c${n}.cbz`).lastInsertRowid
			);
		const [one, two] = [chapter(1), chapter(2)];
		put(one, 4, null);
		put(two, 2, null);
		db.prepare(
			`INSERT INTO remembered_series (origin_key, remembered_at, state) VALUES ('folder:kept-lanterns', 1, ?)`
		).run(JSON.stringify(remember(db, sid)));
		// The rows the scan made again, with an offset each that no reading left there.
		put(one, null, TEXT);
		put(two, null, STRIP);
		expect(restoreRemembered(db, 'folder:kept-lanterns')).toBe(true);
		expect(place(one)).toEqual({ page: 4, offset: null });
		expect(place(two)).toEqual({ page: 2, offset: null });
	});
});

describe('an import of an entry opened more recently in the other app', () => {
	const entry = (n: number, o: Partial<PlannedEntry> = {}): PlannedEntry => ({
		position: n,
		label: `Ch. ${n}`,
		title: '',
		sourceUrl: `/elsewhere/${n}`,
		scanlator: '',
		available: false,
		file: '',
		bytes: 0,
		pageCount: 0,
		addedAt: 1_700_000_000_000,
		readAt: null,
		lastPosition: null,
		lastOpenedAt: null,
		history: null,
		...o
	});
	const write = (entries: PlannedEntry[]) =>
		writeSeries(
			{
				originKey: 'mihon:1:/read-elsewhere',
				source: 'mihon',
				title: 'Read Elsewhere',
				kind: 'manga',
				rating: 0,
				favourite: false,
				hidden: false,
				shelves: [],
				tags: [],
				description: '',
				status: '',
				direction: null,
				addedAt: 1_700_000_000_000,
				sourceUrl: '/read-elsewhere',
				path: '',
				entries
			},
			{ rootId: root, jobId: null, now: 1_800_000_000_000, markMissing: false },
			db
		);
	write([
		entry(1, { lastPosition: 1, lastOpenedAt: 10 }),
		entry(2, { lastPosition: 1, lastOpenedAt: 10 })
	]);
	const sid = seriesIdOf('Read Elsewhere')!;
	const chapter = (n: number) =>
		db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND position = ?`)
			.pluck()
			.get(sid, n) as number;

	it('takes its page with no place inside it', () => {
		put(chapter(1), 1, TEXT);
		put(chapter(2), 1, STRIP);
		write([
			entry(1, { lastPosition: 4, lastOpenedAt: 20 }),
			entry(2, { lastPosition: 4, lastOpenedAt: 20 })
		]);
		expect(place(chapter(1))).toEqual({ page: 4, offset: null });
		expect(place(chapter(2))).toEqual({ page: 4, offset: null });
	});

	it('with no page keeps the page and the place it had', () => {
		put(chapter(1), 4, TEXT);
		put(chapter(2), 4, STRIP);
		write([
			entry(1, { lastPosition: null, lastOpenedAt: 30 }),
			entry(2, { lastPosition: null, lastOpenedAt: 30 })
		]);
		expect(place(chapter(1))).toEqual({ page: 4, offset: TEXT });
		expect(place(chapter(2))).toEqual({ page: 4, offset: STRIP });
		expect(
			db.prepare(`SELECT last_opened_at FROM entries WHERE id = ?`).pluck().get(chapter(1))
		).toBe(30);
	});
});
