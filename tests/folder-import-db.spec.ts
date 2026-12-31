/**
 * A folder the web edition's reader picked, scanned (src/lib/server/import/
 * folder.ts; doc/WEB-FOLDER.md, doc/IMPORT-FORMATS.md "A plain folder of
 * comics"): the plain folder of comics written by the one writer, every
 * file claimed by exactly one importer, the files it does not read named,
 * and a RESCAN that adds a chapter and keeps what was read. On a real tree
 * under the worktree's temp/, CBZs from the zip writer, invented titles.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

/**
 * A read the file's backing fails, as a tab's mounts fail one (EIO for a
 * file changed since the walk or a cloud range refused): the `read`th read
 * through any handle on `path`, counted across handles, so the format's
 * sniff (the first) can be passed over, thrown with `code` (EIO unless the
 * case names another: ENOENT for a file gone, EACCES for a cloud sign-in
 * refused). And a write the storage refuses for
 * room, as a full share does (ENOSPC, web/kept-files.js' `noSpace`): the
 * `full`th write through any handle opened to write.
 */
const io = vi.hoisted(() => ({
	failing: null as { path: string; read: number; code?: string } | null,
	reads: 0,
	full: 0,
	writes: 0
}));
vi.mock('node:fs/promises', async (real) => {
	const fs = await real<typeof import('node:fs/promises')>();
	return {
		...fs,
		open: async (...a: Parameters<typeof fs.open>) => {
			const fh = await fs.open(...a);
			if (a[1] === 'w' && io.full) {
				const write = fh.write.bind(fh) as (...w: unknown[]) => ReturnType<typeof fh.write>;
				fh.write = ((...w: unknown[]) =>
					++io.writes === io.full
						? Promise.reject(
								Object.assign(new Error('ENOSPC: no space left on device, write'), {
									code: 'ENOSPC'
								})
							)
						: write(...w)) as typeof fh.write;
			}
			const failing = io.failing?.path === String(a[0]) ? io.failing : null;
			if (!failing) return fh;
			const read = fh.read.bind(fh) as (...r: unknown[]) => ReturnType<typeof fh.read>;
			fh.read = ((...r: unknown[]) =>
				++io.reads === failing.read
					? Promise.reject(
							Object.assign(new Error(`${failing.code ?? 'EIO'}: read '${failing.path}'`), {
								code: failing.code ?? 'EIO'
							})
						)
					: read(...r)) as typeof fh.read;
			return fh;
		}
	};
});

process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { readFacts, saveSeries } = await import('$lib/server/series-edit');
const { openedWith } = await import('$lib/library/series-edit');
const { runImport } = await import('$lib/server/import');
const { pickedSources } = await import('$lib/server/import/folder');
const { manifest } = await import('$lib/server/pages');
const { choosePicked, pickedRecord, recordPickedScan, removePicked } =
	await import('$lib/server/import/picked');
const { zip } = await import('./helpers/zip-writer');
const { rar5 } = await import('./fixtures/formats/rar');
const { writePdf } = await import('./fixtures/formats/pdf');
const { cbz, comicInfo } = await import('./helpers/mihon-fixture');
const { book, content, writeHentoidFolder } = await import('./helpers/hentoid-fixture');

const scratch = join(process.cwd(), 'temp');
mkdirSync(scratch, { recursive: true });
const base = mkdtempSync(join(scratch, 'folder-import-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const png = (n: number) => Buffer.alloc(24, n);
/** A made-up archive of tests/fixtures/formats/ (its README says what each holds). */
const made = (name: string) => readFileSync(join(process.cwd(), 'tests/fixtures/formats', name));
/** A RAR of `n` pages, written by hand. */
const rar = (n: number) =>
	rar5(Array.from({ length: n }, (_, i) => [`${String(i + 1).padStart(3, '0')}.png`, png(i)]));
/** A RAR cut off inside its page's data: bsdtar and the decoder both refuse it. */
const cutRar = () => rar(1).subarray(0, rar(1).length - 20);
const pages = (n: number) =>
	zip(
		Array.from({ length: n }, (_, i) => ({
			name: `${String(i + 1).padStart(3, '0')}.png`,
			data: png(i)
		}))
	);

/** A picked folder called `name`, laid out by `fill`. */
function folder(name: string, fill: (at: (...p: string[]) => string) => void): string {
	const root = join(mkdtempSync(join(base, 'pick-')), name);
	mkdirSync(root, { recursive: true });
	fill((...p) => {
		const path = join(root, ...p);
		mkdirSync(join(path, '..'), { recursive: true });
		return path;
	});
	return root;
}

async function scan(root: string, name: string) {
	const report: import('$lib/server/import/folder').PickedReport = { notRead: [], files: 0 };
	const summary = await runImport(root, { sources: () => pickedSources(root, name, report) });
	return { summary, report };
}

const db = () => getDb();
const seriesOf = (key: string) =>
	db().prepare(`SELECT id, title, kind, path, source FROM series WHERE origin_key = ?`).get(key) as
		{ id: number; title: string; kind: string; path: string; source: string } | undefined;
const entriesOf = (id: number) =>
	db()
		.prepare(
			`SELECT label, file, page_count, available, read_at FROM entries WHERE series_id = ? ORDER BY position`
		)
		.all(id) as {
		label: string;
		file: string;
		page_count: number;
		available: number;
		read_at: number | null;
	}[];

describe('a plain folder of comics', () => {
	let root = '';
	beforeAll(async () => {
		const jpeg = await sharp({
			create: { width: 40, height: 60, channels: 3, background: '#357' }
		})
			.jpeg()
			.toBuffer();
		root = folder('Comics', (at) => {
			// A series of CBZs.
			writeFileSync(at('Lantern Bay', 'Lantern Bay Ch. 2.cbz'), pages(2));
			writeFileSync(at('Lantern Bay', 'Lantern Bay Ch. 1.cbz'), pages(3));
			writeFileSync(at('Lantern Bay', 'Lantern Bay Ch. 10.cbz'), pages(1));
			// A series of image folders.
			for (const c of ['Chapter 1', 'Chapter 2'])
				for (const p of ['001.png', '002.png']) writeFileSync(at('Paper Moths', c, p), png(1));
			// A mixed one, with a CBR, a PDF of pictures, one called a CBZ, a PDF that
			// is only its header, a CBZ that ends early and a CBR cut short.
			writeFileSync(at('Glass Orchard', 'Vol 1.cbz'), pages(4));
			writeFileSync(at('Glass Orchard', 'Vol 2', '001.jpg'), png(2));
			writeFileSync(at('Glass Orchard', 'Vol 3.cbr'), rar(2));
			writeFileSync(at('Glass Orchard', 'Vol 5.cbr'), cutRar());
			writeFileSync(at('Glass Orchard', 'Art book.pdf'), Buffer.from('%PDF-1.4'));
			writeFileSync(at('Glass Orchard', 'Vol 6.pdf'), writePdf([{ jpeg }, { jpeg }, { jpeg }]));
			writeFileSync(at('Glass Orchard', 'Vol 7.cbz'), writePdf([{ jpeg }]));
			writeFileSync(at('Glass Orchard', 'Vol 4.cbz'), pages(4).subarray(0, 40));
			// 7z: one with its ComicInfo.xml, one called a CBZ, one cut short.
			writeFileSync(at('Paper Lantern', 'Vol 3.cb7'), made('paper-lantern.cb7'));
			writeFileSync(at('Paper Lantern', 'Vol 4.cbz'), made('method-copy.cb7'));
			writeFileSync(at('Paper Lantern', 'Vol 5.cb7'), made('cut-short.cb7'));
			// Not comics: neither read nor listed.
			writeFileSync(at('Glass Orchard', 'notes.txt'), 'hi');
			writeFileSync(at('cover.jpg'), png(9));
		});
		await scan(root, 'Comics');
	});

	it('writes a series per folder, chapters in a natural order', () => {
		const bay = seriesOf('folder:Comics/Lantern Bay')!;
		expect(bay).toMatchObject({
			title: 'Lantern Bay',
			source: 'folder',
			path: join(root, 'Lantern Bay')
		});
		expect(entriesOf(bay.id).map((e) => [e.label, e.page_count])).toEqual([
			['Ch. 1', 3],
			['Ch. 2', 2],
			['Ch. 10', 1]
		]);
		const moths = seriesOf('folder:Comics/Paper Moths')!;
		expect(entriesOf(moths.id).map((e) => [e.file, e.page_count])).toEqual([
			['Chapter 1', 2],
			['Chapter 2', 2]
		]);
		const orchard = seriesOf('folder:Comics/Glass Orchard')!;
		expect(entriesOf(orchard.id).map((e) => [e.file, e.page_count])).toEqual([
			['Vol 1.cbz', 4],
			['Vol 2', 1],
			['Vol 3.cbr', 2],
			['Vol 6.pdf', 3],
			['Vol 7.cbz', 1]
		]);
	});

	it('reads a 7z as a CBZ is, its ComicInfo.xml too, whatever it is called', () => {
		const lantern = seriesOf('folder:Comics/Paper Lantern')!;
		expect(lantern.title).toBe('Paper Lantern');
		expect(entriesOf(lantern.id).map((e) => [e.file, e.label, e.page_count])).toEqual([
			['Vol 3.cb7', 'Ch. 3', 3],
			['Vol 4.cbz', 'Vol 4', 1]
		]);
	});

	it('names every file it did not read, with why', async () => {
		const again = await scan(root, 'Comics');
		expect(again.report.notRead.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
			{ path: 'Glass Orchard/Art book.pdf', why: 'damaged' },
			{ path: 'Glass Orchard/Vol 4.cbz', why: 'broken' },
			{ path: 'Glass Orchard/Vol 5.cbr', why: 'broken' },
			{ path: 'Paper Lantern/Vol 5.cb7', why: 'broken' }
		]);
		// Every chapter it read is counted: 3 + 2 + 5 + 2.
		expect(again.report.files).toBe(12);
	});

	it('a RESCAN adds a chapter and keeps what was read', async () => {
		const bay = seriesOf('folder:Comics/Lantern Bay')!;
		db()
			.prepare(
				`UPDATE entries SET read_at = 5 WHERE series_id = ? AND file = 'Lantern Bay Ch. 1.cbz'`
			)
			.run(bay.id);
		writeFileSync(join(root, 'Lantern Bay', 'Lantern Bay Ch. 3.cbz'), pages(2));
		await scan(root, 'Comics');
		const after = entriesOf(bay.id);
		expect(after.map((e) => e.label)).toEqual(['Ch. 1', 'Ch. 2', 'Ch. 3', 'Ch. 10']);
		expect(after[0].read_at).toBe(5);
		expect(seriesOf('folder:Comics/Lantern Bay')!.id).toBe(bay.id);
	});

	it('with no bsdtar, as in a tab, a CBR reads through the decoder and one cut short is named', async () => {
		const root = folder('Decoded', (at) => {
			writeFileSync(at('Kiln Road', 'Kiln Road 01.cbr'), rar(3));
			writeFileSync(at('Kiln Road', 'Kiln Road 02.cbz'), rar(2));
			writeFileSync(at('Kiln Road', 'Kiln Road 03.cbr'), cutRar());
			writeFileSync(at('Kiln Road', 'Kiln Road 04.rar'), rar(4));
		});
		process.env.BSDTAR = join(base, 'no such program');
		try {
			const { report } = await scan(root, 'Decoded');
			const road = seriesOf('folder:Decoded/Kiln Road')!;
			expect(entriesOf(road.id).map((e) => [e.file, e.page_count])).toEqual([
				['Kiln Road 01.cbr', 3],
				['Kiln Road 02.cbz', 2],
				['Kiln Road 04.rar', 4]
			]);
			expect(report.notRead).toEqual([{ path: 'Kiln Road/Kiln Road 03.cbr', why: 'broken' }]);
			// Its pages are served by whatever name it was read under.
			const ids = db()
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position`)
				.pluck()
				.all(road.id) as number[];
			for (const [i, n] of [3, 2, 4].entries())
				expect((await manifest(ids[i], true))?.pages.length).toBe(n);
		} finally {
			delete process.env.BSDTAR;
		}
	});

	it('a chapter deleted from the folder is no longer available', async () => {
		rmSync(join(root, 'Lantern Bay', 'Lantern Bay Ch. 3.cbz'));
		await scan(root, 'Comics');
		const bay = seriesOf('folder:Comics/Lantern Bay')!;
		expect(entriesOf(bay.id).find((e) => e.file === 'Lantern Bay Ch. 3.cbz')?.available).toBe(0);
	});
});

describe('an archive the scan can’t read just now', () => {
	it('is named as such, not as damaged, the rest is read, and the next RESCAN reads it', async () => {
		const root = folder('Unread', (at) => {
			writeFileSync(at('Tide Pool', 'Vol 1.cb7'), made('paper-lantern.cb7'));
			writeFileSync(at('Tide Pool', 'Vol 2.cbz'), pages(2));
		});
		// The second read of the 7z is the decoder's, after the format's sniff.
		io.failing = { path: join(root, 'Tide Pool', 'Vol 1.cb7'), read: 2 };
		io.reads = 0;
		try {
			const { report } = await scan(root, 'Unread');
			expect(io.reads).toBeGreaterThanOrEqual(2);
			expect(report.notRead).toEqual([{ path: 'Tide Pool/Vol 1.cb7', why: 'unreadable' }]);
			const pool = seriesOf('folder:Unread/Tide Pool')!;
			expect(entriesOf(pool.id).map((e) => e.file)).toEqual(['Vol 2.cbz']);
		} finally {
			io.failing = null;
		}
		const again = await scan(root, 'Unread');
		expect(again.report.notRead).toEqual([]);
		const pool = seriesOf('folder:Unread/Tide Pool')!;
		expect(entriesOf(pool.id).map((e) => [e.file, e.page_count])).toEqual([
			['Vol 1.cb7', 3],
			['Vol 2.cbz', 2]
		]);
	});
});

describe('an archive the scan can’t even sniff just now', () => {
	it('is named as such, not as damaged, the rest is read, and the next RESCAN reads it', async () => {
		const root = folder('Unsniffed', (at) => {
			writeFileSync(at('Kelp Row', 'Vol 1.cb7'), made('paper-lantern.cb7'));
			writeFileSync(at('Kelp Row', 'Vol 2.cbz'), pages(2));
		});
		// The first read of the 7z is the format's sniff, before any decoder:
		// a picked file changed since the walk (EIO), gone (ENOENT), or a cloud
		// read refused for its sign-in (EACCES).
		try {
			for (const code of ['EIO', 'ENOENT', 'EACCES']) {
				io.failing = { path: join(root, 'Kelp Row', 'Vol 1.cb7'), read: 1, code };
				io.reads = 0;
				const { report } = await scan(root, 'Unsniffed');
				expect(io.reads).toBeGreaterThanOrEqual(1);
				expect([code, report.notRead]).toEqual([
					code,
					[{ path: 'Kelp Row/Vol 1.cb7', why: 'unreadable' }]
				]);
			}
			const row = seriesOf('folder:Unsniffed/Kelp Row')!;
			expect(entriesOf(row.id).map((e) => e.file)).toEqual(['Vol 2.cbz']);
		} finally {
			io.failing = null;
		}
		const again = await scan(root, 'Unsniffed');
		expect(again.report.notRead).toEqual([]);
		const row = seriesOf('folder:Unsniffed/Kelp Row')!;
		expect(entriesOf(row.id).map((e) => [e.file, e.page_count])).toEqual([
			['Vol 1.cb7', 3],
			['Vol 2.cbz', 2]
		]);
	});
});

describe('a CBZ the scan can’t read just now', () => {
	it('is named as such, not as one that ends early', async () => {
		const root = folder('UnreadZip', (at) => {
			writeFileSync(at('Salt Marsh', 'Vol 1.cbz'), pages(2));
			writeFileSync(at('Salt Marsh', 'Vol 2.cbz'), pages(2));
		});
		// Past the sniff: the ZIP's own reads (its directory), raw node:fs errors.
		io.failing = { path: join(root, 'Salt Marsh', 'Vol 1.cbz'), read: 2 };
		io.reads = 0;
		try {
			const { report } = await scan(root, 'UnreadZip');
			expect(io.reads).toBeGreaterThanOrEqual(2);
			expect(report.notRead).toEqual([{ path: 'Salt Marsh/Vol 1.cbz', why: 'unreadable' }]);
		} finally {
			io.failing = null;
		}
	});
});

describe('an archive whose pages the storage has no room for', () => {
	it('ends the scan, names it as such and reads the rest, and the next RESCAN reads it', async () => {
		const root = folder('Full', (at) => {
			writeFileSync(at('Reed Harbor', 'Vol 1.cb7'), made('paper-lantern.cb7'));
			writeFileSync(at('Reed Harbor', 'Vol 2.cbz'), pages(2));
		});
		// The 7z's second page refused, as a share that fills mid-unpack does.
		io.full = 2;
		io.writes = 0;
		let jobId: number;
		try {
			const { summary, report } = await scan(root, 'Full');
			jobId = summary.jobId;
			expect(io.writes).toBeGreaterThanOrEqual(2);
			expect(report.notRead).toEqual([{ path: 'Reed Harbor/Vol 1.cb7', why: 'full' }]);
		} finally {
			io.full = 0;
		}
		// The job ended: its end is written.
		expect(
			(
				db().prepare(`SELECT finished_at FROM scan_jobs WHERE id = ?`).get(jobId) as {
					finished_at: number | null;
				}
			).finished_at
		).not.toBeNull();
		const harbor = seriesOf('folder:Full/Reed Harbor')!;
		expect(entriesOf(harbor.id).map((e) => e.file)).toEqual(['Vol 2.cbz']);
		const again = await scan(root, 'Full');
		expect(again.report.notRead).toEqual([]);
		expect(entriesOf(harbor.id).map((e) => [e.file, e.page_count])).toEqual([
			['Vol 1.cb7', 3],
			['Vol 2.cbz', 2]
		]);
	});
});

describe('an empty folder', () => {
	it('brings nothing at all', async () => {
		const before = (db().prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		const root = folder('Empty', () => {});
		const { summary, report } = await scan(root, 'Empty');
		expect((db().prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(
			before
		);
		expect(summary.sources.every((s) => s.seriesCreated === 0)).toBe(true);
		expect(report).toEqual({ notRead: [], files: 0 });
	});
});

describe('a folder holding all four', () => {
	it('gives each file to exactly one importer', async () => {
		const root = folder('Everything', (at) => {
			writeHentoidFolder(at('placeholder'));
			// Mihon's downloads layout, at the top.
			writeFileSync(
				at('Made Up Scans (EN)', 'Harbor Lights', 'Ch 1_x.cbz'),
				cbz(
					comicInfo({
						title: 'Ch 1',
						series: 'Harbor Lights',
						number: 1,
						web: 'https://example.invalid/c/1',
						source: 'Made Up Scans'
					})
				)
			);
			// An EPUB, deep.
			const { zip: z } = { zip };
			writeFileSync(
				at('Books', 'deep', 'a.epub'),
				z([{ name: 'mimetype', data: 'application/epub+zip' }])
			);
			// A 7z among Mihon's chapters is read as one; one under Mihon/ outside its
			// downloads is named, as it was while 7z wasn't read, and so is a CBR.
			writeFileSync(
				at('Made Up Scans (EN)', 'Harbor Lights', 'Ch 2.cb7'),
				made('method-lzma2.cb7')
			);
			writeFileSync(at('Mihon', 'local', 'Old Kiln', '1.cb7'), made('method-copy.cb7'));
			writeFileSync(at('Mihon', 'local', 'Old Kiln', '2.cbr'), rar(1));
			// The plain folder.
			writeFileSync(at('Quiet Comet', '1.cbz'), pages(2));
			// Mihon's backup: named, not read.
			writeFileSync(
				at('Mihon', 'autobackup', 'app.mihon_2026-01-01_00-00.tachibk'),
				Buffer.from([0x1f, 0x8b])
			);
		});
		// The Hentoid fixture wrote under placeholder/H/.Hentoid: move it to the top.
		rmSync(join(root, 'placeholder'), { recursive: true, force: true });
		writeHentoidFolder(root);
		const { report } = await scan(root, 'Everything');
		const keys = (
			db().prepare(`SELECT origin_key FROM series WHERE path LIKE ?`).all(`${root}%`) as {
				origin_key: string;
			}[]
		).map((r) => r.origin_key);
		const kinds = new Set(keys.map((k) => k.split(':')[0]));
		// Hentoid's books key by site or, without one, by their folder.
		expect([...kinds].filter((k) => !k.startsWith('hentoid')).sort()).toEqual([
			'epub',
			'folder',
			'mihon-dir'
		]);
		expect([...kinds].some((k) => k.startsWith('hentoid'))).toBe(true);
		// Nothing claimed twice: no plain series made of another importer's folder.
		expect(keys.filter((k) => k.startsWith('folder:'))).toEqual(['folder:Everything/Quiet Comet']);
		expect(keys.filter((k) => k.startsWith('epub:'))).toEqual([
			'epub:Everything/Books/deep/a.epub'
		]);
		expect(report.notRead).toContainEqual({
			path: 'Mihon/autobackup/app.mihon_2026-01-01_00-00.tachibk',
			why: 'backup'
		});
		expect(report.notRead).toContainEqual({ path: 'Mihon/local/Old Kiln/1.cb7', why: 'outside' });
		expect(report.notRead).toContainEqual({ path: 'Mihon/local/Old Kiln/2.cbr', why: 'outside' });
		const harbor = db()
			.prepare(`SELECT id FROM series WHERE origin_key LIKE 'mihon-dir:%' AND path LIKE ?`)
			.pluck()
			.get(`${root}%`) as number;
		expect(entriesOf(harbor).map((e) => [e.file, e.page_count])).toEqual([
			['Ch 1_x.cbz', expect.any(Number)],
			['Ch 2.cb7', 1]
		]);
	});
});

describe('REMOVE, and the folder chosen again', () => {
	let root = '';
	const key = 'folder:Shelf/Quiet Comet';
	const seed = () => {
		const s = seriesOf(key)!;
		db().prepare(`UPDATE series SET rating = 8, favourite = 1 WHERE id = ?`).run(s.id);
		db()
			.prepare(
				`UPDATE entries SET read_at = 77, last_position = 2 WHERE series_id = ? AND file = '1.cbz'`
			)
			.run(s.id);
		db().prepare(`INSERT OR IGNORE INTO collections (name, position) VALUES ('Evenings', 0)`).run();
		db()
			.prepare(
				`INSERT INTO collection_series (collection_id, series_id) SELECT id, ? FROM collections WHERE name = 'Evenings'`
			)
			.run(s.id);
		db()
			.prepare(
				`INSERT INTO reading_events (at, series_id, entry_id, kind, page) SELECT 70, ?, id, 'finish', 2 FROM entries WHERE series_id = ? AND file = '1.cbz'`
			)
			.run(s.id, s.id);
		return s.id;
	};
	const facts = (id: number) => ({
		series: db().prepare(`SELECT rating, favourite FROM series WHERE id = ?`).get(id),
		read: db()
			.prepare(`SELECT file, read_at, last_position FROM entries WHERE series_id = ? ORDER BY file`)
			.all(id),
		shelves: db()
			.prepare(
				`SELECT c.name FROM collection_series cs JOIN collections c ON c.id = cs.collection_id WHERE cs.series_id = ?`
			)
			.all(id),
		events: db().prepare(`SELECT at, kind, page FROM reading_events WHERE series_id = ?`).all(id)
	});

	beforeAll(async () => {
		root = folder('Shelf', (at) => {
			writeFileSync(at('Quiet Comet', '1.cbz'), pages(2));
			writeFileSync(at('Quiet Comet', '2.cbz'), pages(2));
		});
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 1);
		const { report } = await scan(root, 'Shelf');
		recordPickedScan(db(), { ...report, bytes: 10 }, 2);
	});

	it('the record says what the scan read', () => {
		expect(pickedRecord(db(), true)).toMatchObject({
			name: 'Shelf',
			root,
			way: 'kept',
			readAt: 2,
			series: 1,
			files: 2
		});
	});

	it('keeping its series leaves them, read state and all, and forgets the folder', () => {
		const id = seed();
		const before = facts(id);
		expect(removePicked(db(), { takeOut: false }, 3)).toEqual([]);
		expect(pickedRecord(db(), true)).toBeNull();
		expect(facts(id)).toEqual(before);
	});

	it('taking them out, then choosing the same folder again, brings them back as they were', async () => {
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 4);
		const was = seriesOf(key)!.id;
		const before = facts(was);
		expect(before.read.find((r) => (r as { file: string }).file === '1.cbz')).toMatchObject({
			read_at: 77
		});
		expect(removePicked(db(), { takeOut: true }, 5)).toEqual([was]);
		expect(seriesOf(key)).toBeUndefined();
		expect(db().prepare(`SELECT COUNT(*) AS n FROM remembered_series`).get()).toEqual({ n: 1 });
		// The files on the computer are not touched.
		expect(existsSync(join(root, 'Quiet Comet', '1.cbz'))).toBe(true);

		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 6);
		await scan(root, 'Shelf');
		const back = seriesOf(key)!;
		expect(facts(back.id)).toEqual(before);
		// The memory is spent once it is used.
		expect(db().prepare(`SELECT COUNT(*) AS n FROM remembered_series`).get()).toEqual({ n: 0 });
	});

	it('brings back what was set here, whose it was with it, from an old memory too', async () => {
		const id = seriesOf(key)!.id;
		const k = readFacts(id)!;
		saveSeries(
			id,
			{
				title: { was: { value: k.title, set: null }, to: 'My Comet' },
				names: { was: { names: [], set: null }, add: ['Comet'], remove: [] },
				description: { was: openedWith(k, 'description'), to: 'Mine.' },
				status: { was: { value: k.status, set: null }, to: 'hiatus' }
			},
			true,
			7
		);
		const before = readFacts(id)!;
		removePicked(db(), { takeOut: true }, 8);
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 9);
		await scan(root, 'Shelf');
		expect(readFacts(seriesOf(key)!.id)).toEqual(before);
		// And stays so through the next scan, which finds the series by its key.
		await scan(root, 'Shelf');
		expect(readFacts(seriesOf(key)!.id)).toEqual(before);

		// One kept before whose each fact is was: the title was all it had.
		removePicked(db(), { takeOut: true }, 10);
		const row = db().prepare(`SELECT state FROM remembered_series`).get() as { state: string };
		const state = JSON.parse(row.state) as { facts?: unknown };
		delete state.facts;
		db().prepare(`UPDATE remembered_series SET state = ?`).run(JSON.stringify(state));
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 11);
		await scan(root, 'Shelf');
		expect(readFacts(seriesOf(key)!.id)).toMatchObject({
			title: 'My Comet',
			names: ['Quiet Comet'],
			description: '',
			set: { title: 0, description: null },
			source: { title: 'Quiet Comet' }
		});
		removePicked(db(), { takeOut: false }, 12);
	});

	it('another folder, with no remembered keys, brings nothing back', async () => {
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 7);
		removePicked(db(), { takeOut: true }, 8);
		const other = folder('Other', (at) => writeFileSync(at('Quiet Comet', '1.cbz'), pages(2)));
		choosePicked(db(), { name: 'Other', root: other, way: 'kept' }, 9);
		await scan(other, 'Other');
		const s = seriesOf('folder:Other/Quiet Comet')!;
		expect(facts(s.id)).toEqual({
			series: { rating: 0, favourite: 0 },
			read: [{ file: '1.cbz', read_at: null, last_position: null }],
			shelves: [],
			events: []
		});
		// Shelf's remembered series is still waiting for Shelf.
		expect(db().prepare(`SELECT origin_key FROM remembered_series`).all()).toEqual([
			{ origin_key: key }
		]);
	});
});

describe('the folder’s series and NOT READ, as the viewer may see them', () => {
	it('count no hidden series and name no file under one while reveal is off', async () => {
		const root = folder('Mixed', (at) => {
			writeFileSync(at('Tide Lamp', '1.cbz'), pages(2));
			writeFileSync(at('Tide Lamp', 'Extra.cbr'), cutRar());
		});
		// A Hentoid gallery of this case's own, under a hidden root. Another case
		// imports writeHentoidFolder's galleries first and keeps their keys, so
		// sharing them would leave nothing hidden under Mixed.
		book(
			join(root, 'H', '.Hentoid'),
			'nhentai/Mixed Only - [930001]',
			content({
				title: 'Lantern Harbour',
				site: 'NHENTAI',
				url: '/g/930001/',
				pages: [{ name: '0001' }, { name: '0002' }]
			}),
			['0001.jpg', '0002.jpg', 'thumb.jpg']
		);
		choosePicked(db(), { name: 'Mixed', root, way: 'kept' }, 1);
		const { report } = await scan(root, 'Mixed');
		recordPickedScan(db(), { ...report, bytes: 1 }, 2);
		const galleries = (
			db()
				.prepare(
					`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 1 AND s.path LIKE ?`
				)
				.get(`${root}/%`) as { n: number }
		).n;
		expect(galleries).toBeGreaterThan(0);

		expect(pickedRecord(db(), false)).toMatchObject({
			series: 1,
			notRead: [{ path: 'Tide Lamp/Extra.cbr', why: 'broken' }]
		});
		expect(pickedRecord(db(), true)?.series).toBe(1 + galleries);

		// The plain series hidden by hand: neither counted nor named with reveal off.
		db().prepare(`UPDATE series SET hidden = 1 WHERE origin_key = 'folder:Mixed/Tide Lamp'`).run();
		expect(pickedRecord(db(), false)).toMatchObject({ series: 0, notRead: [] });
		expect(pickedRecord(db(), true)).toMatchObject({
			series: 1 + galleries,
			notRead: [{ path: 'Tide Lamp/Extra.cbr', why: 'broken' }]
		});
		removePicked(db(), { takeOut: false }, 3);
	});
});

describe('a folder that moved since it was read', () => {
	it('refuses the scan a screen asks for, saying why, and opens no job or marks nothing gone', async () => {
		const { createMounts } = await import('../web/mount.js');
		const { startScan } = await import('$lib/server/import');
		const { walkBeforeScan } = await import('$lib/server/import/folder');
		// The real mount, over a folder on disk read once, then gone.
		const root = folder('Moving', (at) => writeFileSync(at('Paper Kite', '1.cbz'), pages(2)));
		choosePicked(db(), { name: 'Moving', root, way: 'kept' }, 1);
		await scan(root, 'Moving');
		const kite = seriesOf('folder:Moving/Paper Kite')!;
		const before = entriesOf(kite.id).map((e) => e.available);
		expect(before).toEqual([1]);
		let gone = false;
		const handle = {
			kind: 'directory',
			name: 'Moving',
			async *entries() {
				if (gone) throw Object.assign(new Error('moved'), { name: 'NotFoundError' });
				yield ['x', { kind: 'file', getFile: async () => new File(['x'], 'x') }];
			}
		} as unknown as FileSystemDirectoryHandle;
		const m = createMounts();
		await m.give('Moving', { kind: 'handle', handle });
		const bridge = { state: () => m.state(), rewalk: () => m.rewalk() };
		const jobs = () =>
			(db().prepare(`SELECT COUNT(*) AS n FROM scan_jobs`).get() as { n: number }).n;
		const g = globalThis as { __tsundokuFolder?: unknown };
		g.__tsundokuFolder = bridge;
		try {
			gone = true;
			const was = jobs();
			// A screen's door: the walk is waited for, and the answer refuses.
			await walkBeforeScan(bridge);
			const r = startScan(root);
			expect(r).toMatchObject({ started: false });
			expect(r.started ? '' : r.message).toBe(
				'MOVING CAN’T BE READ IN THIS VISIT · IT ISN’T WHERE IT WAS · CHOOSE IT AGAIN'
			);
			expect(m.state()).toMatchObject({ readable: false, why: 'moved' });
			expect(jobs()).toBe(was);
			expect(entriesOf(kite.id).map((e) => e.available)).toEqual(before);
		} finally {
			delete g.__tsundokuFolder;
		}
	});

	it('a door that answers at once still withholds the folder, and the next scan refuses', async () => {
		const { createMounts } = await import('../web/mount.js');
		const { startScan } = await import('$lib/server/import');
		const root = folder('Drifting', (at) => writeFileSync(at('Kite Line', '1.cbz'), pages(2)));
		choosePicked(db(), { name: 'Drifting', root, way: 'kept' }, 1);
		await scan(root, 'Drifting');
		let gone = false;
		const handle = {
			kind: 'directory',
			name: 'Drifting',
			async *entries() {
				if (gone) throw Object.assign(new Error('moved'), { name: 'NotFoundError' });
				yield ['x', { kind: 'file', getFile: async () => new File(['x'], 'x') }];
			}
		} as unknown as FileSystemDirectoryHandle;
		const m = createMounts();
		await m.give('Drifting', { kind: 'handle', handle });
		const g = globalThis as { __tsundokuFolder?: unknown };
		g.__tsundokuFolder = { state: () => m.state(), rewalk: () => m.rewalk() };
		try {
			gone = true;
			// `/api/scan`, the command palette: started at once, the walk after.
			expect(startScan(root)).toMatchObject({ started: true });
			await expect.poll(() => m.state().why).toBe('moved');
			expect(startScan(root)).toMatchObject({ started: false });
		} finally {
			delete g.__tsundokuFolder;
		}
	});
});

describe('the scan’s end, written inside the job', () => {
	it('runs beforeFinish while the job is open, so a finished job has the folder’s record', async () => {
		const root = folder('Ordered', (at) => writeFileSync(at('Moth Lantern', '1.cbz'), pages(2)));
		const open: (number | null)[] = [];
		const report: import('$lib/server/import/folder').PickedReport = { notRead: [], files: 0 };
		const summary = await runImport(root, {
			sources: () => pickedSources(root, 'Ordered', report),
			beforeFinish: (s) => {
				open.push(
					(
						db().prepare(`SELECT finished_at FROM scan_jobs WHERE id = ?`).get(s.jobId) as {
							finished_at: number | null;
						}
					).finished_at
				);
			}
		});
		expect(open).toEqual([null]);
		expect(
			(
				db().prepare(`SELECT finished_at FROM scan_jobs WHERE id = ?`).get(summary.jobId) as {
					finished_at: number | null;
				}
			).finished_at
		).not.toBeNull();
	});
});

describe('duplicate books in a picked folder', () => {
	/** A drawn page: shapes over a gradient, its own for each [seed]. */
	const drawn = (seed: number, width: number) => {
		const at = (n: number) => (seed * 37 + n * 53) % 100;
		return sharp(
			Buffer.from(
				`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140" width="${width}" height="${width * 1.4}">
				<rect width="100" height="140" fill="hsl(${at(1) * 3} 40% 70%)"/>
				${[1, 2, 3, 4, 5, 6].map((n) => `<circle cx="${at(n)}" cy="${at(n + 7) * 1.4}" r="${10 + (at(n + 3) % 20)}" fill="hsl(0 0% ${at(n * 5)}%)"/>`).join('')}
				</svg>`
			)
		)
			.png()
			.toBuffer();
	};
	const hentoidBook = (
		root: string,
		dir: string,
		title: string,
		pHash: bigint,
		files: Buffer[]
	) => {
		const names = files.map((_, i) => `${String(i + 1).padStart(4, '0')}.png`);
		const json = content({
			title,
			site: 'NHENTAI',
			url: `/g/${title.length}${files.length}${pHash % 997n}/`,
			pages: names.map((name) => ({ name }))
		});
		json.imageFiles[0].pHash = Number(pHash);
		book(root, dir, json, names);
		files.forEach((bytes, i) => writeFileSync(join(root, dir, names[i]), bytes));
	};
	const HASH = 0x5a3c_1e0f_5a3c_1c00n;

	it('are looked for after the scan; a page that will not draw is tried again at the next', async () => {
		const { startScan } = await import('$lib/server/import');
		const { reviewQueue } = await import('$lib/server/dupes');
		const broken = Buffer.from('not a picture');
		let root = '';
		const one = await Promise.all([1, 2, 3, 4].map((n) => drawn(n, 500)));
		const two = await Promise.all([1, 2, 3, 4].map((n) => drawn(n, 320)));
		root = folder('Shelf', () => {});
		const top = join(root, 'Hentoid', 'made-up');
		hentoidBook(top, 'a - Paper Comet - [1]', 'Paper Comet', HASH, one);
		hentoidBook(top, 'b - Paper Comet - [22]', 'Paper Comet (small)', HASH ^ (7n << 40n), [
			...two.slice(0, 3),
			broken
		]);
		choosePicked(db(), { name: 'Shelf', root, way: 'kept' }, 1);
		const g = globalThis as { __tsundokuFolder?: unknown };
		g.__tsundokuFolder = {
			state: () => ({ name: 'Shelf', root, readable: true, backing: 'handle', why: null }),
			rewalk: async () => ({ files: 10, bytes: 1000 })
		};
		const hashes = () =>
			db()
				.prepare(
					`SELECT h.page, h.hash FROM page_hashes h JOIN entries e ON e.id = h.entry_id
					JOIN series s ON s.id = e.series_id WHERE s.title = 'Paper Comet (small)' ORDER BY h.page`
				)
				.all() as { page: number; hash: string }[];
		const pair = () => reviewQueue(true).find((p) => p.a.title.startsWith('Paper Comet'));
		try {
			expect(startScan(root)).toMatchObject({ started: true });
			await expect.poll(() => pair()?.rows.length, { timeout: 20_000 }).toBeGreaterThan(0);
			// Hentoid's root is hidden: with reveal off nothing says so.
			expect(reviewQueue(false)).toEqual([]);
			// The page that would not draw has no hash, and nothing is kept of it.
			expect(hashes().map((h) => h.page)).toEqual([0, 1, 2]);
			const matched = () => pair()!.rows.filter((r) => r.a !== null && r.b !== null).length;
			expect(matched()).toBe(3);

			// Its file is whole again by the next scan.
			writeFileSync(join(top, 'b - Paper Comet - [22]', '0004.png'), two[3]);
			expect(startScan(root)).toMatchObject({ started: true });
			await expect.poll(matched, { timeout: 20_000 }).toBe(4);
			expect(hashes().map((h) => h.page)).toEqual([0, 1, 2, 3]);
		} finally {
			delete g.__tsundokuFolder;
		}
	}, 60_000);
});
