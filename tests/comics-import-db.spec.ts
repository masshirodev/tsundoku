import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rar4, rar5 as rar } from './fixtures/formats/rar';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zip } from './helpers/zip-writer';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const top = mkdtempSync(join(tmpdir(), 'tsundoku-comics-'));
process.env.COVER_DIR = join(top, 'covers');

const { getDb } = await import('$lib/server/db');
const { runImport } = await import('$lib/server/import');
const { readName } = await import('$lib/import/comic-places');
const { comicChapterOf } = await import('$lib/library/ranobe');
const { manifest, readPage } = await import('$lib/server/pages');
const { readCover, refreshSeriesCover } = await import('$lib/server/covers');
const { reconcileDuplicates } = await import('$lib/server/duplicates');
const { groupIntoSeries, reorderBooks, takeOut } = await import('$lib/server/books');
const { readFacts, saveSeries } = await import('$lib/server/series-edit');
const { kindsGrouped } = await import('$lib/library/kinds');
const { kindOf } = await import('$lib/import/mihon-plan');
const { planFolderSeries } = await import('$lib/import/folder-plan');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');

/** Loose comics under Library/ (doc/IMPORT-FORMATS.md, "Loose comics"), of made-up pages. */
const there = spawnSync('bsdtar', ['--version']).status === 0;

const db = getDb();
const library = join(top, 'library');
const put = (path: string, data: Uint8Array) => {
	mkdirSync(join(library, path, '..'), { recursive: true });
	writeFileSync(join(library, path), data);
};
const pages = (...names: string[]): [string, Buffer][] => names.map((n) => [n, Buffer.from(n)]);
const cbz = (names: string[], info = '') =>
	zip([
		...pages(...names).map(([name, data]) => ({ name, data })),
		...(info ? [{ name: 'ComicInfo.xml', data: Buffer.from(info) }] : [])
	]);
const rows = () =>
	db
		.prepare(
			`SELECT s.title, s.kind, s.direction, e.label, e.position, e.page_count AS pages, e.available, e.file
			FROM entries e JOIN series s ON s.id = e.series_id ORDER BY s.title, s.path, e.position`
		)
		.all() as {
		title: string;
		kind: string;
		direction: string | null;
		label: string;
		position: number;
		pages: number;
		available: number;
		file: string;
	}[];
const brief = () => rows().map((r) => `${r.title} | ${r.label} | ${r.pages}`);
/**
 * Ranobe maps a linked comic's entries to the work's chapters by label (`comicChapterOf`):
 * a label naming a volume and a chapter must still read as that chapter, or the entry
 * sends no read.
 */
const ranobeReads = (chapters: (string | null)[]) =>
	expect(rows().map((r) => [r.label, comicChapterOf(r.label)])).toEqual(
		rows().map((r, i) => [r.label, chapters[i]])
	);
const entry = (title: string) =>
	db
		.prepare(`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?`)
		.pluck()
		.get(title) as number;

beforeEach(() => {
	db.exec('DELETE FROM series; DELETE FROM roots');
	rmSync(library, { recursive: true, force: true });
	rmSync(process.env.COVER_DIR!, { recursive: true, force: true });
	mkdirSync(join(library, 'Library'), { recursive: true });
});
afterEach(() => void delete process.env.BSDTAR);
afterAll(() => rmSync(top, { recursive: true, force: true }));

describe('what a comic’s name says', () => {
	it.each([
		['The Long Ferry v01 - Wake (1991) (digital).cbr', 'The Long Ferry', 1, 'Vol.', 1],
		['The Long Ferry v10.cbr', 'The Long Ferry', 10, 'Vol.', 10],
		['The Long Ferry, Vol. 2.5.cbz', 'The Long Ferry', 2.5, 'Vol.', 2.5],
		['The_Long_Ferry_012_(2015)_[scan-3].cbz', 'The Long Ferry', 12, 'Vol.', null],
		['The Long Ferry #7 - 1984.cbz', 'The Long Ferry', 7, 'Vol.', null],
		// A chapter keeps the volume its name also gives.
		['The Long Ferry v02 c011.cbz', 'The Long Ferry', 11, 'Ch.', 2],
		['The Long Ferry Vol. 3 Chapter 4.cbz', 'The Long Ferry', 4, 'Ch.', 3],
		['The Long Ferry - Chapter 12.cbz', 'The Long Ferry', 12, 'Ch.', null],
		['99 Ferries v03.cbz', '99 Ferries', 3, 'Vol.', 3],
		['Harbour 2049.cbz', 'Harbour 2049', -1, 'Vol.', null],
		['Harbour 51 003.cbz', 'Harbour 51', 3, 'Vol.', null],
		['Wake.cbz', 'Wake', -1, 'Vol.', null],
		['012.cbz', '012', 12, 'Vol.', null]
	])('%s', (file, series, number, unit, volume) => {
		expect(readName(file)).toEqual({ series, number, unit, volume });
	});
});

describe('a scan', () => {
	it.skipIf(!there)(
		'a file is a volume, the files of one name one series, each folder by itself (skipped with no bsdtar)',
		async () => {
			put('Library/The Long Ferry v02 - Wake.cbr', rar(pages('2.png', '10.png', '1.png')));
			put('Library/The Long Ferry v01 - Ash (1991).cbr', rar(pages('1.png', '2.png')));
			put('Library/the long ferry v10.cbz', cbz(['1.png']));
			put('Library/Deep/The Long Ferry v01.cbz', cbz(['1.png', '2.png', '3.png', '4.png']));
			// A ZIP somebody called a CBR.
			put('Library/Wake.cbr', cbz(['1.png', '2.png', '3.png', '4.png', '5.png']));
			put('Library/.hidden v01.cbz', cbz(['1.png']));
			await runImport(library);
			expect(brief()).toEqual([
				'The Long Ferry | Vol. 1 | 2',
				'The Long Ferry | Vol. 2 | 3',
				'The Long Ferry | Vol. 10 | 1',
				'The Long Ferry | Vol. 1 | 4',
				'Wake | Wake | 5'
			]);
			expect(rows().every((r) => r.direction === 'ltr' && r.available === 1)).toBe(true);
			const before = [rows(), db.prepare(`SELECT id, origin_key, path FROM series`).all()];
			await runImport(library);
			expect([rows(), db.prepare(`SELECT id, origin_key, path FROM series`).all()]).toEqual(before);
		}
	);

	it('takes the series, the number and the kind from ComicInfo.xml when it has one', async () => {
		put(
			'Library/lf-a.cbz',
			cbz(
				['1.png'],
				`<ComicInfo><Series>The Long Ferry</Series><Number>3</Number><Genre>Manhwa, Drama</Genre></ComicInfo>`
			)
		);
		await runImport(library);
		expect(brief()).toEqual(['The Long Ferry | Vol. 3 | 1']);
		expect(rows()[0]).toMatchObject({ kind: 'manhwa', direction: null });
	});

	it('a name with a volume and a chapter keeps both: one number in two volumes is two places', async () => {
		put('Library/Night Ledger v02 c001.cbz', cbz(['1.png', '2.png', '3.png']));
		put('Library/Night Ledger v01 c002.cbz', cbz(['1.png', '2.png']));
		put('Library/Night Ledger v01 c001.cbz', cbz(['1.png']));
		await runImport(library);
		expect(db.prepare(`SELECT COUNT(*) FROM series`).pluck().get()).toBe(1);
		const got = rows();
		expect(got.map((r) => [r.file, r.label, r.position])).toEqual([
			['Night Ledger v01 c001.cbz', 'Vol. 1 Ch. 1', 1],
			['Night Ledger v01 c002.cbz', 'Vol. 1 Ch. 2', 2],
			['Night Ledger v02 c001.cbz', 'Vol. 2 Ch. 1', 3]
		]);
		ranobeReads(['1', '2', '1']);
		expect(new Set(got.map((r) => r.position)).size).toBe(3);
		const before = [rows(), db.prepare(`SELECT id, origin_key, path FROM series`).all()];
		await runImport(library);
		expect([rows(), db.prepare(`SELECT id, origin_key, path FROM series`).all()]).toEqual(before);
	});

	it('takes volume order, not the names’ order, when two spell it differently', async () => {
		// By name, `v02` sorts before `Vol. 1` (0 before o): the volume decides.
		put('Library/Night Ledger v02 c001.cbz', cbz(['1.png']));
		put('Library/Night Ledger Vol. 1 Ch. 1.cbz', cbz(['1.png']));
		put('Library/Night Ledger - Chapter 1.cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.position])).toEqual([
			['Vol. 1 Ch. 1', 1],
			['Vol. 2 Ch. 1', 2],
			// No volume named: after those that name one.
			['Ch. 1', 3]
		]);
		ranobeReads(['1', '1', '1']);
	});

	it('keeps chapter numbers as places while they differ, across volumes', async () => {
		put('Library/Night Ledger v01 c010.cbz', cbz(['1.png']));
		put('Library/Night Ledger v02 c011.cbz', cbz(['1.png']));
		put('Library/Night Ledger v02 c012.5.cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.position])).toEqual([
			['Vol. 1 Ch. 10', 10],
			['Vol. 2 Ch. 11', 11],
			['Vol. 2 Ch. 12.5', 12.5]
		]);
		ranobeReads(['10', '11', '12.5']);
	});

	it('a file added later that shares a number lands after what was placed by number', async () => {
		put('Library/Night Ledger v01 c010.cbz', cbz(['1.png']));
		put('Library/Night Ledger v02 c011.cbz', cbz(['1.png']));
		await runImport(library);
		// The walk keeps each number that moves forward: the rescan writes the two old files'
		// places again as they were, and the new file's after them.
		put('Library/Night Ledger v03 c010.cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.position])).toEqual([
			['Vol. 1 Ch. 10', 10],
			['Vol. 2 Ch. 11', 11],
			['Vol. 3 Ch. 10', 12]
		]);
		ranobeReads(['10', '11', '10']);
	});

	it('a chapter 0 keeps its place when numbers are shared', async () => {
		put('Library/Night Ledger v01 c000.cbz', cbz(['1.png']));
		put('Library/Night Ledger v01 c001.cbz', cbz(['1.png']));
		put('Library/Night Ledger v02 c001.cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.position])).toEqual([
			['Vol. 1 Ch. 0', 0],
			['Vol. 1 Ch. 1', 1],
			['Vol. 2 Ch. 1', 2]
		]);
		ranobeReads(['0', '1', '1']);
	});

	it('two ComicInfo numbers alike take their volumes’ order, as two names alike do', async () => {
		const info = (n: number) =>
			`<ComicInfo><Series>Night Ledger</Series><Number>${n}</Number></ComicInfo>`;
		put('Library/nl-b v02.cbz', cbz(['1.png'], info(1)));
		put('Library/nl-a v01.cbz', cbz(['1.png'], info(1)));
		put('Library/nl-c v03.cbz', cbz(['1.png'], info(2)));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.position])).toEqual([
			['nl-a v01.cbz', 1],
			['nl-b v02.cbz', 2],
			['nl-c v03.cbz', 3]
		]);
	});

	it('takes ComicInfo’s volume when the name gives none: its Number is then that volume’s chapter', async () => {
		const info = (volume: number) =>
			`<ComicInfo><Series>Night Ledger</Series><Number>1</Number><Volume>${volume}</Volume></ComicInfo>`;
		// By name `nl-a` comes first, so name order is the wrong answer here.
		put('Library/nl-a.cbz', cbz(['1.png'], info(2)));
		put('Library/nl-b.cbz', cbz(['1.png'], info(1)));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.label, r.position])).toEqual([
			['nl-b.cbz', 'Vol. 1 Ch. 1', 1],
			['nl-a.cbz', 'Vol. 2 Ch. 1', 2]
		]);
		ranobeReads(['1', '1']);
	});

	it('a chapter in the name takes ComicInfo’s volume beside it', async () => {
		// By name `- Chapter 1` comes first ('-' before 'v'): its volume, 2, puts it after.
		put(
			'Library/Night Ledger - Chapter 1.cbz',
			cbz(['1.png'], `<ComicInfo><Series>Night Ledger</Series><Volume>2</Volume></ComicInfo>`)
		);
		put('Library/Night Ledger v01 c001.cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.label, r.position])).toEqual([
			['Night Ledger v01 c001.cbz', 'Vol. 1 Ch. 1', 1],
			['Night Ledger - Chapter 1.cbz', 'Vol. 2 Ch. 1', 2]
		]);
	});

	it('the name’s volume wins over ComicInfo’s when the two disagree', async () => {
		const info = (volume: number) =>
			`<ComicInfo><Series>Night Ledger</Series><Number>1</Number><Volume>${volume}</Volume></ComicInfo>`;
		put('Library/Night Ledger v02 c001.cbz', cbz(['1.png'], info(5)));
		put('Library/Night Ledger v03 c001.cbz', cbz(['1.png'], info(1)));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.label, r.position])).toEqual([
			['Night Ledger v02 c001.cbz', 'Vol. 2 Ch. 1', 1],
			['Night Ledger v03 c001.cbz', 'Vol. 3 Ch. 1', 2]
		]);
	});

	it('a ComicInfo Volume that is a year, or the schema’s -1, is no volume', async () => {
		const info = (n: number, volume: number) =>
			`<ComicInfo><Series>Tin Harbour</Series><Number>${n}</Number><Volume>${volume}</Volume></ComicInfo>`;
		// A western run's taggers often write its first year there.
		put('Library/th-a.cbz', cbz(['1.png'], info(7, 2016)));
		put('Library/th-b.cbz', cbz(['1.png'], info(8, 2016)));
		put('Library/th-c.cbz', cbz(['1.png'], info(9, -1)));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.position])).toEqual([
			['Vol. 7', 7],
			['Vol. 8', 8],
			['Vol. 9', 9]
		]);
	});

	it('a name’s volume keeps its label: ComicInfo’s Number beside a Volume makes no chapter of it', async () => {
		const info = (n: number) =>
			`<ComicInfo><Series>Night Ledger</Series><Number>${n}</Number><Volume>${n}</Volume></ComicInfo>`;
		put('Library/Night Ledger v03.cbz', cbz(['1.png'], info(3)));
		put('Library/Night Ledger v04.cbz', cbz(['1.png'], info(4)));
		await runImport(library);
		const labelled = () => rows().map((r) => [r.file, r.label, r.position]);
		expect(labelled()).toEqual([
			['Night Ledger v03.cbz', 'Vol. 3', 3],
			['Night Ledger v04.cbz', 'Vol. 4', 4]
		]);
		// A volume file is no chapter to Ranobe: it sends no read.
		ranobeReads([null, null]);
		// What a scan that read the Volume first wrote: the rescan puts it right.
		db.prepare(`UPDATE entries SET label = ? WHERE file = ?`).run(
			'Vol. 3 Ch. 3',
			'Night Ledger v03.cbz'
		);
		await runImport(library);
		expect(labelled()).toEqual([
			['Night Ledger v03.cbz', 'Vol. 3', 3],
			['Night Ledger v04.cbz', 'Vol. 4', 4]
		]);
	});

	it('leaves the EPUB importer’s books alone, and it leaves these', async () => {
		put('Library/The Long Ferry v01.cbz', cbz(['1.png']));
		put('Library/The Long Ferry v01.epub', cbz(['1.png']));
		await runImport(library);
		const keys = () =>
			db.prepare(`SELECT origin_key FROM series ORDER BY origin_key`).pluck().all() as string[];
		const first = keys();
		expect(first.map((k) => k.split(':')[0])).toEqual(['comic', 'epub']);
		await runImport(library);
		expect(keys()).toEqual(first);
	});

	it('a library with none has no such source', async () => {
		put('Library/.hidden v01.cbz', cbz(['1.png']));
		expect((await runImport(library)).sources).toHaveLength(1);
		put('Library/Deep/Wake.cbz', cbz(['1.png']));
		expect((await runImport(library)).sources).toHaveLength(2);
	});

	it('a file that went stays as an EPUB that went does: nothing is marked or deleted', async () => {
		put('Library/The Long Ferry v01.cbz', cbz(['1.png']));
		put('Library/The Long Ferry v02.cbz', cbz(['1.png']));
		await runImport(library);
		rmSync(join(library, 'Library/The Long Ferry v01.cbz'));
		await runImport(library);
		expect(rows().map((r) => [r.label, r.available])).toEqual([
			['Vol. 1', 1],
			['Vol. 2', 1]
		]);
	});
});

/**
 * A rescan writes each comic's label and place from the plan (doc/IMPORT-FORMATS.md, "Loose
 * comics", "Places"): only in a series whose own key is the plan's and whose kind collapses
 * copies, and around the entries of files that went, which keep a place of their own.
 */
describe('a rescan', () => {
	const ledger = [
		'Night Ledger v01 c001.cbz',
		'Night Ledger v01 c002.cbz',
		'Night Ledger v02 c001.cbz'
	];
	const placed = () => rows().map((r) => [r.file, r.label, r.position]);
	const shadowed = () =>
		db.prepare(`SELECT COUNT(*) FROM entries WHERE shadowed = 1`).pluck().get() as number;
	const idOf = (file: string) =>
		db.prepare(`SELECT id FROM entries WHERE file = ?`).pluck().get(file) as number;
	const readAt = (file: string) =>
		db.prepare(`SELECT read_at FROM entries WHERE file = ?`).pluck().get(file) as number | null;
	const seriesOf = (file: string) =>
		db.prepare(`SELECT series_id FROM entries WHERE file = ?`).pluck().get(file) as number;
	const setKind = (id: number, to: string) => {
		const saved = saveSeries(id, { kind: { was: readFacts(id)!.kind!.is, to } as never }, true);
		expect(saved?.kind).toBe('saved');
	};
	const books = kindsGrouped('books')[0];

	it('gives a series scanned before volumes were kept its labels and places, shadowing nothing', async () => {
		for (const f of ledger) put(`Library/${f}`, cbz(['1.png']));
		await runImport(library);
		// What a scan before a chapter kept its volume wrote: both chapter 1s at 1.
		const old = db.prepare(`UPDATE entries SET label = ?, position = ? WHERE file = ?`);
		old.run('Ch. 1', 1, ledger[0]);
		old.run('Ch. 2', 2, ledger[1]);
		old.run('Ch. 1', 1, ledger[2]);
		db.prepare(`UPDATE entries SET read_at = 5 WHERE file = ?`).run(ledger[2]);
		db.prepare(`UPDATE entries SET read_at = 7 WHERE file = ?`).run(ledger[1]);
		reconcileDuplicates(undefined, db);
		expect(shadowed()).toBe(1);
		await runImport(library);
		expect(placed()).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1],
			[ledger[1], 'Vol. 1 Ch. 2', 2],
			[ledger[2], 'Vol. 2 Ch. 1', 3]
		]);
		expect(shadowed()).toBe(0);
		ranobeReads(['1', '2', '1']);
		// Read state is the writer's never to move: the copy's, carried onto the one that
		// stood for it while they shared a place, stays carried.
		expect(ledger.map(readAt)).toEqual([5, 7, 5]);
	});

	it('a file added in the middle of a walked series takes a place of its own, and moves the rest on', async () => {
		for (const f of ledger) put(`Library/${f}`, cbz(['1.png']));
		await runImport(library);
		put('Library/Night Ledger v01 c003.cbz', cbz(['1.png']));
		await runImport(library);
		expect(placed()).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1],
			[ledger[1], 'Vol. 1 Ch. 2', 2],
			['Night Ledger v01 c003.cbz', 'Vol. 1 Ch. 3', 3],
			[ledger[2], 'Vol. 2 Ch. 1', 4]
		]);
		expect(shadowed()).toBe(0);
	});

	it('a file that went keeps its entry and its place, and no other entry is moved onto it', async () => {
		for (const f of ledger) put(`Library/${f}`, cbz(['1.png']));
		await runImport(library);
		db.prepare(`UPDATE entries SET read_at = 9 WHERE file = ?`).run(ledger[1]);
		rmSync(join(library, 'Library', ledger[1]));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.label, r.position, r.available])).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1, 1],
			[ledger[1], 'Vol. 1 Ch. 2', 2, 1],
			[ledger[2], 'Vol. 2 Ch. 1', 3, 1]
		]);
		expect(shadowed()).toBe(0);
		expect(readAt(ledger[1])).toBe(9);
	});

	it('a file that went from a series scanned before volumes were kept is walked by its file’s volume', async () => {
		const four = [...ledger, 'Night Ledger v02 c002.cbz'];
		for (const f of four) put(`Library/${f}`, cbz(['1.png']));
		await runImport(library);
		const old = db.prepare(`UPDATE entries SET label = ?, position = ? WHERE file = ?`);
		old.run('Ch. 1', 1, four[0]);
		old.run('Ch. 2', 2, four[1]);
		old.run('Ch. 1', 1, four[2]);
		old.run('Ch. 2', 2, four[3]);
		reconcileDuplicates(undefined, db);
		rmSync(join(library, 'Library', four[1]));
		await runImport(library);
		// Its label says only Ch. 2; its file says volume 1, so it stays among volume 1's.
		expect(rows().map((r) => [r.file, r.label, r.position, r.available])).toEqual([
			[four[0], 'Vol. 1 Ch. 1', 1, 1],
			[four[1], 'Ch. 2', 2, 1],
			[four[2], 'Vol. 2 Ch. 1', 3, 1],
			[four[3], 'Vol. 2 Ch. 2', 4, 1]
		]);
		expect(shadowed()).toBe(0);
	});

	it('a comic grouped since keeps the place GROUP gave it, and one taken out keeps TAKE OUT’s', async () => {
		put('Library/Night Ledger v03.cbz', cbz(['1.png']));
		put('Library/Tin Harbour v07.cbz', cbz(['1.png']));
		await runImport(library);
		const ledgerId = seriesOf('Night Ledger v03.cbz');
		const harbourId = seriesOf('Tin Harbour v07.cbz');
		// EDIT makes a series of one chapter a kind of books; GROUP binds books only.
		setKind(ledgerId, books);
		setKind(harbourId, books);
		const { seriesId } = groupIntoSeries({
			seriesIds: [harbourId, ledgerId],
			name: 'Shelf of Two'
		});
		const at = () =>
			rows()
				.sort((a, b) => a.file.localeCompare(b.file))
				.map((r) => [r.file, seriesOf(r.file) === seriesId ? 'grouped' : 'own', r.position]);
		expect(at()).toEqual([
			['Night Ledger v03.cbz', 'grouped', 2],
			['Tin Harbour v07.cbz', 'grouped', 1]
		]);
		await runImport(library);
		expect(at()).toEqual([
			['Night Ledger v03.cbz', 'grouped', 2],
			['Tin Harbour v07.cbz', 'grouped', 1]
		]);
		// TAKE OUT gives Tin Harbour its key back, a book at 1, and leaves Night Ledger at 1
		// in a series of one, which EDIT may then make a kind that collapses copies: its
		// place is still GROUP's, since the series holds no plan's key as its own.
		takeOut(seriesId, [idOf('Tin Harbour v07.cbz')]);
		setKind(seriesId, kindOf([], 0));
		await runImport(library);
		expect(at()).toEqual([
			['Night Ledger v03.cbz', 'grouped', 1],
			['Tin Harbour v07.cbz', 'own', 1]
		]);
	});

	it('a comic made a kind of books keeps the order the reader gave it', async () => {
		put('Library/Night Ledger v01.cbz', cbz(['1.png']));
		await runImport(library);
		const id = seriesOf('Night Ledger v01.cbz');
		// Of one chapter, as EDIT asks; the files after it join it as books.
		setKind(id, books);
		put('Library/Night Ledger v02.cbz', cbz(['1.png']));
		put('Library/Night Ledger v03.cbz', cbz(['1.png']));
		await runImport(library);
		reorderBooks(id, [
			idOf('Night Ledger v03.cbz'),
			idOf('Night Ledger v01.cbz'),
			idOf('Night Ledger v02.cbz')
		]);
		const order = [
			['Night Ledger v03.cbz', 'Vol. 3', 1],
			['Night Ledger v01.cbz', 'Vol. 1', 2],
			['Night Ledger v02.cbz', 'Vol. 2', 3]
		];
		expect(placed()).toEqual(order);
		await runImport(library);
		expect(placed()).toEqual(order);
	});

	it('a tab’s file that went is marked gone, keeps its place, and no other is moved onto it', () => {
		const rootId = ensureRoot(db, 'Folder', join(top, 'picked'), false);
		const plan = (files: string[]) =>
			planFolderSeries(
				{
					folder: 'Picked',
					rel: 'Night Ledger',
					title: 'Night Ledger',
					path: join(top, 'picked', 'Night Ledger'),
					chapters: files.map((file) => ({ file, bytes: 10, pages: 1, info: null }))
				},
				1
			);
		writeSeries(plan(ledger), { rootId, jobId: null, now: 1, markMissing: true }, db);
		writeSeries(
			plan([ledger[0], ledger[2]]),
			{ rootId, jobId: null, now: 2, markMissing: true },
			db
		);
		reconcileDuplicates(undefined, db);
		expect(rows().map((r) => [r.file, r.label, r.position, r.available])).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1, 1],
			[ledger[1], 'Vol. 1 Ch. 2', 2, 0],
			[ledger[2], 'Vol. 2 Ch. 1', 3, 1]
		]);
		expect(shadowed()).toBe(0);
	});

	it('a tab’s file replaced under another name shares its replacement’s place, and the copy you can open stands for it', () => {
		const rootId = ensureRoot(db, 'Folder', join(top, 'picked'), false);
		const plan = (files: string[]) =>
			planFolderSeries(
				{
					folder: 'Picked',
					rel: 'Night Ledger',
					title: 'Night Ledger',
					path: join(top, 'picked', 'Night Ledger'),
					chapters: files.map((file) => ({ file, bytes: 10, pages: 1, info: null }))
				},
				1
			);
		const five = [1, 2, 3, 4, 5].map((n) => `Night Ledger c00${n}.cbz`);
		writeSeries(plan(five), { rootId, jobId: null, now: 1, markMissing: true }, db);
		const read = db.prepare(`UPDATE entries SET read_at = 9 WHERE file = ?`);
		for (const f of five.slice(0, 3)) read.run(f);
		const replaced = five.map((f, i) => (i === 2 ? 'Night Ledger c003 (HQ).cbz' : f));
		writeSeries(plan(replaced), { rootId, jobId: null, now: 2, markMissing: true }, db);
		reconcileDuplicates(undefined, db);
		expect(
			db
				.prepare(
					`SELECT file, label, position, available, shadowed, read_at FROM entries
					ORDER BY position, available DESC, file`
				)
				.all()
				.map((r) => Object.values(r as object))
		).toEqual([
			[five[0], 'Ch. 1', 1, 1, 0, 9],
			[five[1], 'Ch. 2', 2, 1, 0, 9],
			['Night Ledger c003 (HQ).cbz', 'Ch. 3', 3, 1, 0, 9],
			[five[2], 'Ch. 3', 3, 0, 1, 9],
			[five[3], 'Ch. 4', 4, 1, 0, null],
			[five[4], 'Ch. 5', 5, 1, 0, null]
		]);
	});

	it('a tab’s gone copy shares a place with its own chapter only: the same number in another volume is another chapter', () => {
		const rootId = ensureRoot(db, 'Folder', join(top, 'picked'), false);
		const four = [...ledger, 'Night Ledger v02 c002.cbz'];
		const plan = (files: string[]) =>
			planFolderSeries(
				{
					folder: 'Picked',
					rel: 'Night Ledger',
					title: 'Night Ledger',
					path: join(top, 'picked', 'Night Ledger'),
					chapters: files.map((file) => ({ file, bytes: 10, pages: 1, info: null }))
				},
				1
			);
		writeSeries(plan(four), { rootId, jobId: null, now: 1, markMissing: true }, db);
		writeSeries(
			plan(four.filter((f) => f !== four[1])),
			{ rootId, jobId: null, now: 2, markMissing: true },
			db
		);
		reconcileDuplicates(undefined, db);
		expect(rows().map((r) => [r.file, r.label, r.position, r.available])).toEqual([
			[four[0], 'Vol. 1 Ch. 1', 1, 1],
			[four[1], 'Vol. 1 Ch. 2', 2, 0],
			[four[2], 'Vol. 2 Ch. 1', 3, 1],
			[four[3], 'Vol. 2 Ch. 2', 4, 1]
		]);
		expect(shadowed()).toBe(0);
	});

	it('a tab’s gone file with no number is no copy of another with none', () => {
		const rootId = ensureRoot(db, 'Folder', join(top, 'picked'), false);
		const files = ['Night Ledger c001.cbz', 'Night Ledger c002.cbz', 'Extra.cbz', 'Omake.cbz'];
		const plan = (chosen: string[]) =>
			planFolderSeries(
				{
					folder: 'Picked',
					rel: 'Night Ledger',
					title: 'Night Ledger',
					path: join(top, 'picked', 'Night Ledger'),
					chapters: chosen.map((file) => ({ file, bytes: 10, pages: 1, info: null }))
				},
				1
			);
		writeSeries(plan(files), { rootId, jobId: null, now: 1, markMissing: true }, db);
		writeSeries(plan(files.slice(0, 3)), { rootId, jobId: null, now: 2, markMissing: true }, db);
		reconcileDuplicates(undefined, db);
		expect(
			rows()
				.filter((r) => r.available === 0)
				.map((r) => r.file)
		).toEqual(['Omake.cbz']);
		// It keeps a place no other entry holds.
		expect(new Set(rows().map((r) => r.position)).size).toBe(4);
		expect(shadowed()).toBe(0);
	});

	it('a loose comic’s file replaced under another name is walked as a file that went: nothing marks it gone', async () => {
		for (const f of ledger) put(`Library/${f}`, cbz(['1.png']));
		await runImport(library);
		rmSync(join(library, 'Library', ledger[1]));
		put('Library/Night Ledger v01 c002 (HQ).cbz', cbz(['1.png']));
		await runImport(library);
		expect(rows().map((r) => [r.file, r.label, r.position, r.available])).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1, 1],
			['Night Ledger v01 c002 (HQ).cbz', 'Vol. 1 Ch. 2', 2, 1],
			[ledger[1], 'Vol. 1 Ch. 2', 3, 1],
			[ledger[2], 'Vol. 2 Ch. 1', 4, 1]
		]);
		expect(shadowed()).toBe(0);
	});

	it('a tab’s folder written before volumes were kept gets its labels and places at the next RESCAN', () => {
		const rootId = ensureRoot(db, 'Folder', join(top, 'picked'), false);
		const plan = () =>
			planFolderSeries(
				{
					folder: 'Picked',
					rel: 'Night Ledger',
					title: 'Night Ledger',
					path: join(top, 'picked', 'Night Ledger'),
					chapters: ledger.map((file) => ({ file, bytes: 10, pages: 1, info: null }))
				},
				1
			);
		writeSeries(plan(), { rootId, jobId: null, now: 1, markMissing: true }, db);
		const old = db.prepare(`UPDATE entries SET label = ?, position = ? WHERE file = ?`);
		old.run('Ch. 1', 1, ledger[0]);
		old.run('Ch. 2', 2, ledger[1]);
		old.run('Ch. 1', 1, ledger[2]);
		reconcileDuplicates(undefined, db);
		expect(shadowed()).toBe(1);
		writeSeries(plan(), { rootId, jobId: null, now: 2, markMissing: true }, db);
		reconcileDuplicates(undefined, db);
		expect(placed()).toEqual([
			[ledger[0], 'Vol. 1 Ch. 1', 1],
			[ledger[1], 'Vol. 1 Ch. 2', 2],
			[ledger[2], 'Vol. 2 Ch. 1', 3]
		]);
		expect(shadowed()).toBe(0);
	});
});

describe('reading one', () => {
	it.skipIf(!there)('in natural order, from the cache (skipped with no bsdtar)', async () => {
		put('Library/Wake.cbr', rar(pages('10.png', '2.png')));
		await runImport(library);
		const m = await manifest(entry('Wake'), false);
		expect(m!.pages).toHaveLength(2);
		const read = async (i: number) => {
			const p = (await readPage(entry('Wake'), i, false))!;
			const out: Buffer[] = [];
			for await (const c of p.body as AsyncIterable<Buffer>) out.push(c);
			return [p.type, Buffer.concat(out).toString()];
		};
		expect([await read(0), await read(1)]).toEqual([
			['image/png', '2.png'],
			['image/png', '10.png']
		]);
		// Another file under the name is another version, or a page kept would be the old one's.
		put('Library/Wake.cbr', rar(pages('1.png', '2.png', '3.png')));
		const again = await manifest(entry('Wake'), false);
		expect(again!.pages).toHaveLength(3);
		expect(again!.version).not.toBe(m!.version);
		// The same file is the same version, its cache gone or not, and a page kept stays good.
		rmSync(join(process.env.COVER_DIR!, 'comics'), { recursive: true });
		await new Promise((r) => setTimeout(r, 20));
		expect((await manifest(entry('Wake'), false))!.version).toBe(again!.version);
		// One of as many pages and the same date is told by its size.
		const at = statSync(join(library, 'Library/Wake.cbr')).mtime;
		put('Library/Wake.cbr', rar(pages('1.png', '2.png', '13.png')));
		utimesSync(join(library, 'Library/Wake.cbr'), at, at);
		expect((await manifest(entry('Wake'), false))!.version).not.toBe(again!.version);
	});

	it('a ZIP called a CBR reads as the ZIP it is, with no bsdtar', async () => {
		process.env.BSDTAR = join(top, 'no such program');
		put('Library/Wake.cbr', cbz(['1.png', '2.png']));
		await runImport(library);
		expect((await manifest(entry('Wake'), false))!.pages).toHaveLength(2);
		expect((await readPage(entry('Wake'), 1, false))!.type).toBe('image/png');
	});

	it.skipIf(!there)(
		'a RAR called a CBZ reads as the RAR it is, its cover too (skipped with no bsdtar)',
		async () => {
			const png = await sharp({
				create: { width: 60, height: 90, channels: 3, background: '#274' }
			})
				.png()
				.toBuffer();
			put(
				'Library/The Long Ferry v01.cbz',
				rar([
					['10.png', Buffer.from('ten')],
					['2.png', png]
				])
			);
			await runImport(library);
			expect(brief()).toEqual(['The Long Ferry | Vol. 1 | 2']);
			const id = entry('The Long Ferry');
			expect((await manifest(id, true))!.pages).toHaveLength(2);
			const first = (await readPage(id, 0, true))!;
			const out: Buffer[] = [];
			for await (const c of first.body as AsyncIterable<Buffer>) out.push(c);
			expect([first.type, Buffer.concat(out)]).toEqual(['image/png', png]);
			const series = db.prepare(`SELECT id FROM series`).pluck().get() as number;
			await refreshSeriesCover(series);
			expect(await readCover(series, true)).not.toBeNull();
		}
	);

	/** A made-up archive of tests/fixtures/formats/ (its README says what each holds). */
	const made = (name: string) => readFileSync(join(process.cwd(), 'tests/fixtures/formats', name));
	const body = async (id: number, i: number) => {
		const p = (await readPage(id, i, true))!;
		// A page read whole (a ZIP's, a PDF's) is a Buffer; one from a folder, a stream.
		if (Buffer.isBuffer(p.body)) return { type: p.type, bytes: p.body };
		const out: Buffer[] = [];
		for await (const c of p.body as AsyncIterable<Buffer>) out.push(c);
		return { type: p.type, bytes: Buffer.concat(out) };
	};

	it('a 7z reads as a CBZ does: its ComicInfo.xml, its pages in order, its cover', async () => {
		put('Library/Lantern/Paper Lantern 03.cb7', made('paper-lantern.cb7'));
		await runImport(library);
		expect(brief()).toEqual(['Paper Lantern | Vol. 3 | 3']);
		const id = entry('Paper Lantern');
		const m = (await manifest(id, true))!;
		expect(m.pages).toEqual([
			{ w: 40, h: 60 },
			{ w: 40, h: 60 },
			{ w: 40, h: 60 }
		]);
		expect((await Promise.all([0, 1, 2].map((i) => body(id, i)))).map((p) => p.type)).toEqual([
			'image/png',
			'image/jpeg',
			'image/png'
		]);
		const series = db.prepare(`SELECT id FROM series`).pluck().get() as number;
		await refreshSeriesCover(series);
		expect(await readCover(series, true)).not.toBeNull();
	});

	it('a 7z called a CBZ, and a tar (.cbt), read as what they are', async () => {
		put('Library/Odd/Night Kiln v01.cbz', made('method-bzip2.cb7'));
		put('Library/Odd/Paper Lantern 04.cbt', made('paper-lantern.cbt'));
		await runImport(library);
		expect(brief()).toEqual(['Night Kiln | Vol. 1 | 1', 'Paper Lantern | Vol. 3 | 2']);
		expect((await body(entry('Night Kiln'), 0)).type).toBe('image/png');
		expect((await manifest(entry('Paper Lantern'), true))!.pages).toHaveLength(2);
	});

	it('a 7z that doesn’t open is listed, its failure counted, and the reader says why', async () => {
		put('Library/Ember v01.cb7', made('cut-short.cb7'));
		const summary = await runImport(library);
		expect(summary.failedFiles).toBe(1);
		expect(rows()[0]).toMatchObject({ available: 1, pages: 0 });
		await expect(manifest(entry('Ember'), false)).rejects.toMatchObject({
			status: 415,
			body: {
				message: 'THIS 7Z DOESN’T OPEN: IT IS DAMAGED OR CUT SHORT. THE FILE IS STILL THERE.'
			}
		});
	});

	it('a PDF whose pages are pictures reads as pages: each its JPEG as it is, nothing copied, and its cover', async () => {
		put('Library/Harbor/Tide Charts 01.pdf', made('tide-charts.pdf'));
		// A PDF called a CBZ is read as the PDF it is.
		put('Library/Harbor/Tide Charts 02.cbz', made('tide-charts-objstm.pdf'));
		await runImport(library);
		expect(brief()).toEqual(['Tide Charts | Vol. 1 | 3', 'Tide Charts | Vol. 2 | 3']);
		const id = entry('Tide Charts');
		expect((await manifest(id, true))!.pages).toEqual([
			{ w: 40, h: 60 },
			{ w: 40, h: 60 },
			{ w: 40, h: 60 }
		]);
		const got = await Promise.all([0, 1, 2].map((i) => body(id, i)));
		expect(got.map((p) => p.type)).toEqual(['image/jpeg', 'image/jpeg', 'image/jpeg']);
		// The JPEG's own start and end: the bytes the file holds, unchanged.
		expect(got.map((p) => [p.bytes[0], p.bytes[1], p.bytes.at(-2), p.bytes.at(-1)])).toEqual(
			Array(3).fill([0xff, 0xd8, 0xff, 0xd9])
		);
		const series = db.prepare(`SELECT id FROM series`).pluck().get() as number;
		await refreshSeriesCover(series);
		expect(await readCover(series, true)).not.toBeNull();
		expect(existsSync(join(process.env.COVER_DIR!, 'comics'))).toBe(false);
	});

	it('a PDF with a page to draw, or locked, is listed and here, its failure counted, and the reader says why', async () => {
		put('Library/Harbor Charts v02.pdf', made('mixed.pdf'));
		put('Library/Harbor Charts v04.pdf', made('locked.pdf'));
		const summary = await runImport(library);
		expect(summary.failedFiles).toBe(2);
		expect(rows().map((r) => [r.label, r.available, r.pages])).toEqual([
			['Vol. 2', 1, 0],
			['Vol. 4', 1, 0]
		]);
		const [drawn, locked] = db
			.prepare(`SELECT id FROM entries ORDER BY position`)
			.pluck()
			.all() as number[];
		await expect(manifest(drawn, false)).rejects.toMatchObject({
			status: 415,
			body: {
				message:
					'THIS PDF HAS PAGES THAT AREN’T ONE PICTURE EACH, AND A COMPUTER CAN’T DRAW THOSE YET. THE WEB EDITION AND THIS PHONE OPEN IT. THE FILE IS STILL THERE.'
			}
		});
		await expect(manifest(locked, false)).rejects.toMatchObject({
			status: 415,
			body: {
				message:
					'THIS PDF IS LOCKED WITH A PASSWORD, AND NONE IS ASKED HERE. THE FILE IS STILL THERE.'
			}
		});
	});

	it('with no bsdtar the decoder reads it: its pages in order, a RAR 4 too, and its cover', async () => {
		process.env.BSDTAR = join(top, 'no such program');
		const png = await sharp({
			create: { width: 60, height: 90, channels: 3, background: '#274' }
		})
			.png()
			.toBuffer();
		put(
			'Library/Wake v01.cbr',
			rar([
				['Wake/10.png', Buffer.from('ten')],
				['Wake/2.png', Buffer.from('two')],
				['Wake/1.png', png]
			])
		);
		put('Library/Wake v02.cbr', rar4(pages('2.png', '1.png')));
		await runImport(library);
		expect(brief()).toEqual(['Wake | Vol. 1 | 3', 'Wake | Vol. 2 | 2']);
		const [one, two] = rows().map((r) => r.file);
		const id = (file: string) =>
			db.prepare(`SELECT id FROM entries WHERE file = ?`).pluck().get(file) as number;
		expect((await Promise.all([0, 1, 2].map((i) => body(id(one), i)))).map((p) => p.bytes)).toEqual(
			[png, Buffer.from('two'), Buffer.from('ten')]
		);
		expect((await body(id(two), 1)).bytes.toString()).toBe('2.png');
		const series = db.prepare(`SELECT id FROM series`).pluck().get() as number;
		await refreshSeriesCover(series);
		expect(await readCover(series, true)).not.toBeNull();
	});

	it('a RAR’s ComicInfo.xml is read by neither bsdtar nor the decoder: one title everywhere', async () => {
		const info = '<ComicInfo><Series>Another Name</Series><Number>9</Number></ComicInfo>';
		const file = rar([...pages('1.png'), ['ComicInfo.xml', Buffer.from(info)]]);
		for (const bsdtar of there
			? [undefined, join(top, 'no such program')]
			: [join(top, 'no such program')]) {
			db.exec('DELETE FROM series; DELETE FROM roots');
			if (bsdtar) process.env.BSDTAR = bsdtar;
			else delete process.env.BSDTAR;
			put('Library/Wake v01.cbr', file);
			await runImport(library);
			expect(brief()).toEqual(['Wake | Vol. 1 | 1']);
		}
	});

	it('locked, with no bsdtar: listed and here, its failure counted, and the reader says why', async () => {
		process.env.BSDTAR = join(top, 'no such program');
		put('Library/Wake.cbr', rar(pages('1.png'), { locked: true }));
		const summary = await runImport(library);
		expect(summary.failedFiles).toBe(1);
		await expect(manifest(entry('Wake'), false)).rejects.toMatchObject({
			status: 415,
			body: {
				message:
					'THIS CBR IS LOCKED WITH A PASSWORD, AND NONE IS ASKED HERE. THE FILE IS STILL THERE.'
			}
		});
	});

	it('when bsdtar is missing and the decoder can’t read it either, it is listed and here, and the reader says why', async () => {
		put('Library/Wake.cbr', rar(pages('1.png', '2.png')).subarray(0, 40));
		process.env.BSDTAR = join(top, 'no such program');
		const summary = await runImport(library);
		expect(summary.failedFiles).toBe(1);
		expect(rows()[0]).toMatchObject({ available: 1, pages: 0 });
		await expect(manifest(entry('Wake'), false)).rejects.toMatchObject({
			status: 415,
			body: {
				message: 'THIS CBR DOESN’T OPEN: IT IS DAMAGED OR CUT SHORT. THE FILE IS STILL THERE.'
			}
		});
		// Hidden is not found, not "can't be opened".
		db.prepare(`UPDATE series SET hidden = 1`).run();
		expect(await manifest(entry('Wake'), false)).toBeNull();
	});

	it('a scan that can’t read it doesn’t forget how many pages it has', async () => {
		put('Library/Wake.cbr', rar(pages('1.png', '2.png')).subarray(0, 40));
		process.env.BSDTAR = join(top, 'no such program');
		await runImport(library);
		db.prepare(`UPDATE entries SET page_count = 2`).run();
		await runImport(library);
		expect(rows()[0]).toMatchObject({ available: 1, pages: 2 });
	});
});
