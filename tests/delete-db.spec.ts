import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { runImport } = await import('$lib/server/import');
const { deleteBook, deleteSeries } = await import('$lib/server/delete');
const { groupIntoSeries } = await import('$lib/server/books');
const { writeMihonFolder } = await import('./helpers/mihon-fixture');
const { writeHentoidFolder } = await import('./helpers/hentoid-fixture');

const library = mkdtempSync(join(tmpdir(), 'tsundoku-delete-'));
writeMihonFolder(join(library, 'devices', 'tsundoku'));
const hentoid = writeHentoidFolder(library);
const trash = mkdtempSync(join(tmpdir(), 'tsundoku-trash-'));
process.env.LIBRARY_ROOT = library;
process.env.TRASH_DIR = trash;

const db = getDb();
const idOf = (title: string) =>
	(db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number } | undefined)
		?.id;
const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
const inTrash = (rel: string) => {
	const stamps = readdirSync(trash);
	return stamps.some((s) => existsSync(join(trash, s, rel)));
};

beforeAll(async () => {
	await runImport(library, { now: 1_800_000_000_000 });
});

describe('deleting a series', () => {
	it('removes it, moves its files to the trash under their library path, and keeps it gone', async () => {
		const id = idOf('Drawing: Saikyou Mangaka')!;
		const weeb = join(
			'devices',
			'tsundoku',
			'Mihon',
			'downloads',
			'Weeb Central (EN)',
			'Drawing_ Saikyou Mangaka'
		);
		expect(existsSync(join(library, weeb, 'Unknown_Chapter 2_abc2.cbz'))).toBe(true);

		const r = await deleteSeries([id], false, 1_800_000_100_000);
		expect(r).toMatchObject({ series: 1, files: 2 });
		expect(idOf('Drawing: Saikyou Mangaka')).toBeUndefined();
		expect(count(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ${id}`)).toBe(0);
		expect(existsSync(join(library, weeb, 'Unknown_Chapter 2_abc2.cbz'))).toBe(false);
		expect(inTrash(join(weeb, 'Unknown_Chapter 2_abc2.cbz'))).toBe(true);

		// Mihon's backup still lists it: the rescan must not bring it back.
		await runImport(library, { now: 1_800_000_200_000 });
		expect(idOf('Drawing: Saikyou Mangaka')).toBeUndefined();
	});

	it('leaves the files of a twin sharing its folder, and the twin’s chapters', async () => {
		// A download imported by its folder before a backup knew it, then by its URL.
		const id = idOf('Academy’s Undercover Professor')!;
		const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(id) as { path: string };
		const twin = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, path, origin_key, source)
					SELECT root_id, 'Folder Twin', kind, added_at, path, ?, source FROM series WHERE id = ?`
				)
				.run('mihon-dir:Asura Scans (EN)/Academy’s Undercover Professor', id).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, source_url, available)
			SELECT ?, position, label, added_at, file, 'https://twin.example' || source_url, 1
			FROM entries WHERE series_id = ? AND file <> ''`
		).run(twin, id);
		const file = join(path, 'Chapter 98 - Lindenborough.cbz');

		const r = await deleteSeries([twin], false, 1_800_000_150_000);
		expect(r).toMatchObject({ series: 1, files: 0 });
		expect(existsSync(file)).toBe(true);
		expect(
			count(`SELECT COUNT(*) AS n FROM tombstones WHERE key LIKE 'https://twin.example%'`)
		).toBe(0);

		await runImport(library, { now: 1_800_000_160_000 });
		expect(idOf('Folder Twin')).toBeUndefined();
		expect(
			count(
				`SELECT COUNT(*) AS n FROM entries WHERE series_id = ${id} AND available = 1 AND file <> ''`
			)
		).toBeGreaterThan(0);
	});

	it('leaves a hidden series alone while reveal is off', async () => {
		const id = idOf('Summer Days')!;
		expect(await deleteSeries([id], false)).toMatchObject({ series: 0, files: 0 });
		expect(idOf('Summer Days')).toBe(id);
	});
});

describe('deleting one book of a series of books', () => {
	it('takes the book out for good, and the series keeps the rest', async () => {
		const books = db
			.prepare(
				`SELECT s.id, s.title FROM series s JOIN roots r ON r.id = s.root_id
				WHERE r.name = 'Hentoid' AND s.kind = 'doujin'
				AND (SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id) = 1 ORDER BY s.id LIMIT 3`
			)
			.all() as { id: number; title: string }[];
		expect(books.length).toBe(3);
		const g = groupIntoSeries({ seriesIds: books.map((b) => b.id), name: 'To Trim' });
		const [first] = g.entryIds;
		const file = db
			.prepare(
				`SELECT s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
			)
			.get(first) as { path: string; file: string };
		const r = await deleteBook(g.seriesId, first, true, 1_800_000_300_000);
		expect(r).toMatchObject({ entries: 1, seriesGone: false });
		expect(existsSync(join(file.path, file.file))).toBe(false);
		expect(count(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ${g.seriesId}`)).toBe(2);
		expect(
			db
				.prepare(`SELECT position FROM entries WHERE series_id = ? ORDER BY position`)
				.all(g.seriesId)
		).toEqual([{ position: 1 }, { position: 2 }]);

		// Neither a singleton of it nor the book comes back on a rescan.
		await runImport(library, { now: 1_800_000_400_000 });
		expect(idOf(books[0].title)).toBeUndefined();
		expect(count(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ${g.seriesId}`)).toBe(2);
		expect(hentoid).toBeTruthy();
	});
});

/**
 * Two sources that serve one site (mirrors, two extensions of the same site)
 * list the same chapter paths. A delete at one keeps its chapters gone there,
 * and only there: the mirror's series still scans and restores in full
 * (doc/DELETING.md, "A tombstone keeps it gone"). Plans come from the
 * importer's own planner, as a backup restore writes them; a source that
 * stores its chapters' whole addresses is the shape a ComicInfo `Web` shares.
 */
const { writeSeries, ensureRoot } = await import('$lib/server/import/write');
const { planMihon } = await import('$lib/import/mihon-plan');

describe('a delete at one source, and its mirror', () => {
	const ONE = '7100000000000000001';
	const TWO = '7100000000000000002';
	const T = 1_800_000_500_000;
	const root = ensureRoot(db, 'Mirrors', join(library, 'mirrors'), false);
	const url = (slug: string, n: number) => `https://mirror.example/chapters/${slug}-${n}`;
	const chapter = (slug: string, n: number, at: number, read: boolean) => ({
		url: url(slug, n),
		name: `Chapter ${n}`,
		scanlator: '',
		read,
		bookmark: false,
		lastPageRead: 0,
		dateFetch: at,
		dateUpload: at,
		number: n,
		sourceOrder: 3 - n
	});
	/** One source's backup entry for the series, `n` chapters long, read through or not. */
	const backupPlan = (source: string, slug: string, n: number, read = false, at = T) =>
		planMihon(
			{
				manga: [
					{
						source,
						url: `/series/${slug}`,
						title: `Mirrored ${slug}`,
						artist: '',
						author: '',
						description: '',
						genres: [],
						status: 1,
						thumbnailUrl: '',
						dateAdded: null,
						viewer: 0,
						chapters: Array.from({ length: n }, (_, i) => chapter(slug, i + 1, at, read)),
						categories: [],
						favorite: true,
						history: [],
						trackers: []
					}
				],
				categories: [],
				sources: new Map([[source, 'Mirror']])
			},
			[],
			at
		).series[0];
	/** A scan or a restore: the importer's write, tombstones honoured. */
	const write = (plan: ReturnType<typeof backupPlan>) =>
		writeSeries(plan, { rootId: root, jobId: null, now: T });
	/**
	 * ADD TO LIBRARY at that source: found by its key alone, so the same paths at
	 * two sources are two series (doc/BROWSE.md, "One series per source"). A
	 * scan finds a series by the chapter URLs it holds too, so only ADD makes a
	 * mirror's series beside the first: the owner's two series came that way.
	 */
	const add = (plan: ReturnType<typeof backupPlan>) =>
		writeSeries(plan, { rootId: root, jobId: null, now: T, asked: 'add' });
	const keyAt = (source: string, slug: string) => `mihon:${source}:/series/${slug}`;
	const seriesAt = (key: string) =>
		(
			db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as
				{ id: number } | undefined
		)?.id;
	const urlsOf = (id: number) =>
		(
			db
				.prepare(`SELECT source_url AS u FROM entries WHERE series_id = ? ORDER BY position`)
				.all(id) as { u: string }[]
		).map((r) => r.u);
	const scopes = (key: string) =>
		(
			db.prepare(`SELECT scope FROM tombstones WHERE key = ? ORDER BY scope`).all(key) as {
				scope: string;
			}[]
		).map((r) => r.scope);

	it('buries the chapters at their own source, and the mirror’s scan brings its own in full', async () => {
		add(backupPlan(ONE, 'pair', 2));
		add(backupPlan(TWO, 'pair', 2));
		const one = seriesAt(keyAt(ONE, 'pair'))!;
		const two = seriesAt(keyAt(TWO, 'pair'))!;
		expect(urlsOf(two)).toEqual([url('pair', 1), url('pair', 2)]);

		await deleteSeries([one], false, T + 1);
		// The series' key names its source; its chapters' URLs are kept gone there.
		expect(scopes(keyAt(ONE, 'pair'))).toEqual(['']);
		expect(scopes(url('pair', 1))).toEqual([`mihon:${ONE}`]);

		// A restore of the mirror, read through on the phone and a chapter longer:
		// the new chapter arrives, and those it had are refreshed (read), not passed by.
		const r = write(backupPlan(TWO, 'pair', 3, true));
		expect(r).toMatchObject({ created: false, entriesAdded: 1 });
		expect(urlsOf(two)).toEqual([url('pair', 1), url('pair', 2), url('pair', 3)]);
		expect(
			db
				.prepare(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ? AND read_at IS NULL`)
				.get(two)
		).toEqual({ n: 0 });

		// The same restore of the deleted one's still passes it by, chapters and all.
		expect(write(backupPlan(ONE, 'pair', 3))).toMatchObject({ created: false, entriesAdded: 0 });
		expect(seriesAt(keyAt(ONE, 'pair'))).toBeUndefined();
	});

	it('a mirror deleted too, at the same moment, keeps the chapters gone at both', async () => {
		add(backupPlan(ONE, 'both', 2));
		add(backupPlan(TWO, 'both', 2));
		await deleteSeries(
			[seriesAt(keyAt(ONE, 'both'))!, seriesAt(keyAt(TWO, 'both'))!],
			false,
			T + 2
		);
		expect(scopes(url('both', 1))).toEqual([`mihon:${ONE}`, `mihon:${TWO}`]);
		for (const s of [ONE, TWO]) {
			expect(write(backupPlan(s, 'both', 2))).toMatchObject({ entriesAdded: 0 });
			expect(seriesAt(keyAt(s, 'both'))).toBeUndefined();
		}
	});

	it('a folder rescanning what a source’s series was deleted with still passes every chapter by', async () => {
		add(backupPlan(ONE, 'folded', 2));
		await deleteSeries([seriesAt(keyAt(ONE, 'folded'))!], false, T + 3);
		// The phone's download folder for it, named by its ComicInfo before any backup
		// knows it: a `mihon-dir:` key names no source, so it can be no mirror.
		const info = (n: number) => ({
			title: `Chapter ${n}`,
			series: 'Mirrored folded',
			number: n,
			summary: '',
			writer: '',
			penciller: '',
			translator: '',
			genres: [],
			web: [url('folded', n)],
			status: '',
			categories: [],
			source: 'Mirror'
		});
		const folder = planMihon(
			null,
			[
				{
					sourceDir: 'Mirror (EN)',
					dir: 'Mirrored folded',
					path: join(library, 'mirrors', 'Mirror (EN)', 'Mirrored folded'),
					chapters: [1, 2].map((n) => ({
						file: `Chapter ${n}.cbz`,
						bytes: 1,
						pages: 1,
						info: info(n)
					}))
				}
			],
			T
		).series[0];
		expect(folder.originKey).toBe('mihon-dir:Mirror (EN)/Mirrored folded');
		expect(folder.entries.map((e) => e.sourceUrl)).toEqual([url('folded', 1), url('folded', 2)]);
		expect(write(folder)).toMatchObject({ created: false, entriesAdded: 0 });
		expect(seriesAt(folder.originKey)).toBeUndefined();
	});

	it('a book deleted alone is buried at its series’ source, and its mirror’s copy still arrives', async () => {
		add(backupPlan(ONE, 'single', 2));
		add(backupPlan(TWO, 'single', 2));
		const one = seriesAt(keyAt(ONE, 'single'))!;
		const first = (
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
				.get(one) as { id: number }
		).id;
		await deleteBook(one, first, false, T + 4);
		expect(scopes(url('single', 1))).toEqual([`mihon:${ONE}`]);
		const two = seriesAt(keyAt(TWO, 'single'))!;
		db.prepare(`DELETE FROM entries WHERE series_id = ? AND source_url = ?`).run(
			two,
			url('single', 1)
		);
		expect(write(backupPlan(TWO, 'single', 2))).toMatchObject({ entriesAdded: 1 });
		// At its own source it stays gone.
		expect(write(backupPlan(ONE, 'single', 2))).toMatchObject({ entriesAdded: 0 });
		expect(urlsOf(one)).toEqual([url('single', 2)]);
	});
});
