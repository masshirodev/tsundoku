import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * IMPORT A BACKUP's server half (doc/IMPORT-BACKUP.md): the upload in pieces,
 * the import area, reading a file before anything is written, the preview,
 * IMPORT as a scan job, a second backup merging, and the log's counts
 * following reveal. Reached through the functions the routes call, from a
 * library that came in from a first backup, never from hand-seeded rows.
 */

const home = mkdtempSync(join(tmpdir(), 'tsundoku-import-upload-'));
const library = join(home, 'library');
const area = join(home, 'imports');
mkdirSync(library);
// Before anything imports db.ts or data-dirs.ts: both read these once.
process.env.DATABASE_PATH = ':memory:';
process.env.LIBRARY_ROOT = library;
process.env.IMPORT_DIR = area;

const { getDb } = await import('$lib/server/db');
const b = await import('$lib/server/import/backup');
const log = await import('$lib/server/import/log');
const { backup, CATEGORIES, WEEB } = await import('./helpers/mihon-fixture');
const { encode } = await import('./helpers/protobuf-writer');
const { zip } = await import('./helpers/zip-writer');
const mihonBackup = await import('$lib/import/mihon-backup');
const { encodeBackup } = mihonBackup;
const { setRating, setFavourite, setInCollection, setHidden } = await import('$lib/server/library');
const { setDirection } = await import('$lib/server/series');
const { setSourceKind } = await import('$lib/server/engine/source-kind');
const { saveSeries } = await import('$lib/server/series-edit');
const { groupIntoSeries } = await import('$lib/server/books');
const { BACKUP_LABEL } = await import('$lib/import/backup-preview');
const { runImport, runQueued, sourcesIn, startScan, SCAN_WAITS } =
	await import('$lib/server/import');

const db = () => getDb();
const NAME = 'app.mihon_2026-11-02_03-14.tachibk';
const gz = (raw: Uint8Array) => new Uint8Array(gzipSync(raw));

/** The browser's side: the file in pieces of CHUNK_BYTES, as /import/upload takes them. */
async function upload(bytes: Uint8Array, name = NAME, origin: 'desktop' | 'phone' = 'desktop') {
	let token: string | null = null;
	let offset = 0;
	let pieces = 0;
	for (;;) {
		const piece = bytes.subarray(offset, offset + b.CHUNK_BYTES);
		const a = await b.receiveChunk({ token, name, size: bytes.length, offset, origin }, piece);
		pieces += 1;
		if (a.state !== 'more') return { ...a, pieces };
		token = a.token;
		offset = a.written;
	}
}

const series = (title: string) =>
	db().prepare(`SELECT * FROM series WHERE title = ?`).get(title) as
		(Record<string, unknown> & { id: number }) | undefined;
const shelvesOf = (id: number) =>
	(
		db()
			.prepare(
				`SELECT c.name FROM collection_series cs JOIN collections c ON c.id = cs.collection_id
				WHERE cs.series_id = ? ORDER BY c.name`
			)
			.all(id) as { name: string }[]
	).map((r) => r.name);

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('the upload', () => {
	it('takes a multi-megabyte file in pieces under adapter-node’s 512 KB limit', async () => {
		// A real backup is megabytes (the board's is 2.4 MB): padding the
		// fixture's manga list with browsed-only series makes it one.
		const more = Array.from({ length: 6000 }, (_, i) => [
			[1, 2131019126180322627n],
			[2, `/series/pad-${i}`],
			[3, `Browsed ${i} ${'x'.repeat(400)}`],
			[100, false]
		]);
		const raw = backup([], more as never);
		const bytes = new Uint8Array(raw.length);
		bytes.set(raw);
		// Stored, not compressed: gzip at level 0 keeps it the size it is.
		const file = new Uint8Array(gzipSync(bytes, { level: 0 }));
		expect(file.length).toBeGreaterThan(2 * 1024 * 1024);
		expect(b.CHUNK_BYTES).toBeLessThan(512 * 1024);
		const r = await upload(file);
		expect(r.state).toBe('read');
		expect(r.pieces).toBe(Math.ceil(file.length / b.CHUNK_BYTES));
		const row = b.importRow(r.state === 'read' ? r.id : -1)!;
		expect(row).toMatchObject({ state: 'read', app: 'mihon', fileBytes: file.length });
		// Kept in the import area, never the library.
		expect(row.stored.startsWith(area)).toBe(true);
		expect(readdirSync(library)).toEqual([]);
	});

	it('refuses a file over the limit with a sentence, keeping nothing', async () => {
		const before = readdirSync(area).length;
		const r = await b.receiveChunk(
			{
				token: null,
				name: 'huge.tachibk',
				size: b.MAX_BACKUP_BYTES + 1,
				offset: 0,
				origin: 'desktop'
			},
			new Uint8Array(10)
		);
		expect(r).toEqual({
			state: 'refused',
			id: null,
			reason: `HUGE.TACHIBK · 105 MB · OVER THE 100 MB A BACKUP MAY BE · NOTHING CHANGED`
		});
		expect(readdirSync(area).length).toBe(before);
	});

	it('takes a file of exactly the limit’s size as far as its first piece', async () => {
		const r = await b.receiveChunk(
			{ token: null, name: 'edge.tachibk', size: b.MAX_BACKUP_BYTES, offset: 0, origin: 'desktop' },
			new Uint8Array(10)
		);
		expect(r.state).toBe('more');
		if (r.state === 'more') await b.cancelUpload(r.token);
	});

	it('refuses a piece that does not start where the last ended, and drops what it had', async () => {
		const file = gz(backup());
		const first = await b.receiveChunk(
			{ token: null, name: NAME, size: file.length, offset: 0, origin: 'desktop' },
			file.subarray(0, 100)
		);
		expect(first.state).toBe('more');
		const token = first.state === 'more' ? first.token : '';
		const skip = await b.receiveChunk(
			{ token, name: NAME, size: file.length, offset: 200, origin: 'desktop' },
			file.subarray(200, 300)
		);
		expect(skip).toMatchObject({ state: 'refused', reason: /INTERRUPTED/ });
		expect(readdirSync(area).some((n) => n.includes(token))).toBe(false);
	});

	it('CANCEL removes the pieces kept so far', async () => {
		const first = await b.receiveChunk(
			{ token: null, name: NAME, size: 1000, offset: 0, origin: 'desktop' },
			new Uint8Array(100)
		);
		const token = first.state === 'more' ? first.token : '';
		expect(readdirSync(area).some((n) => n.includes(token))).toBe(true);
		await b.cancelUpload(token);
		expect(readdirSync(area).some((n) => n.includes(token))).toBe(false);
	});
});

describe('a file that is not a backup it reads', () => {
	const refused = async (bytes: Uint8Array, name: string) => {
		const r = await upload(bytes, name);
		expect(r.state).toBe('refused');
		return r.state === 'refused' ? r : null!;
	};

	it('is refused on the pick screen with what it was taken for, and nothing kept', async () => {
		const series0 = (db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n;
		const cases: [Uint8Array, string, RegExp, string][] = [
			[
				new TextEncoder().encode('just some notes'),
				'notes.txt',
				/NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS/,
				''
			],
			[
				// A zip, and no LNReader novel in it.
				new Uint8Array(zip([{ name: 'notes.txt', data: 'just some notes' }])),
				'Notes.zip',
				/A ZIP WITH NO LNREADER NOVEL IN IT/,
				''
			],
			[
				gz(backup()).subarray(0, 200),
				'cut.tachibk',
				/ISN’T WHOLE \(CUT OFF IN THE COPY\)/,
				'mihon'
			],
			[gz(new Uint8Array([0xff, 0xff, 0xff])), 'odd.tachibk', /DON’T READ AS A BACKUP/, ''],
			[new Uint8Array(), 'empty.tachibk', /AN EMPTY FILE/, '']
		];
		for (const [bytes, name, reason, app] of cases) {
			const r = await refused(bytes, name);
			expect(r.reason, name).toMatch(reason);
			expect(r.reason, name).toMatch(/NOTHING CHANGED$/);
			const row = b.importRow(r.id!)!;
			expect(row, name).toMatchObject({ state: 'refused', app, stored: '' });
		}
		expect(readdirSync(area).filter((n) => !n.startsWith('1-'))).toEqual([]);
		expect((db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n).toBe(series0);
	});

	it('an Aniyomi file, its anime (field 3) beside its manga, is read as Aniyomi’s', async () => {
		const r = await upload(
			gz(
				encode([
					[
						3,
						[
							[1, 7n],
							[2, '/an-anime'],
							[3, 'An anime']
						]
					],
					[
						1,
						[
							[1, 8n],
							[2, '/a-manga'],
							[3, 'A manga']
						]
					]
				])
			),
			'ani.tachibk'
		);
		expect(r.state).toBe('read');
		expect(b.importRow(r.state === 'read' ? r.id : -1)).toMatchObject({
			state: 'read',
			app: 'aniyomi',
			seriesTotal: 2
		});
	});

	it('a small file that unpacks past the cap is refused with a sentence', async () => {
		// 2 MB of zeros gzips to about 2 KB; with a 1 MB cap it never inflates whole.
		const bomb = gz(new Uint8Array(2 * 1024 * 1024));
		expect(bomb.length).toBeLessThan(10_000);
		const r = await b.readBackupFile(bomb, 'bomb.tachibk', 1024 * 1024);
		expect(r).toMatchObject({ ok: false, app: 'mihon' });
		expect(!r.ok && r.reason).toBe(
			'BOMB.TACHIBK · IT UNPACKS TO MORE THAN THE 1 MB A BACKUP MAY HOLD · NOTHING CHANGED'
		);
		// The cap the upload reads with.
		expect(b.MAX_RAW_BYTES).toBe(10 * b.MAX_BACKUP_BYTES);
	});

	it('a backup whose library is empty says there is nothing to bring in', async () => {
		const onlyBrowsed = encodeBackup({
			manga: [
				{
					source: '1',
					url: '/a',
					title: 'Only Browsed',
					artist: '',
					author: '',
					description: '',
					genres: [],
					status: 0,
					thumbnailUrl: '',
					dateAdded: null,
					viewer: 0,
					chapters: [],
					categories: [],
					favorite: false,
					history: [],
					trackers: []
				}
			],
			categories: [{ name: 'Good', order: 0 }],
			sources: new Map([['1', 'Somewhere']])
		});
		const r = await refused(gz(onlyBrowsed), 'empty-library.tachibk');
		expect(r.reason).toBe(
			'NOTHING TO BRING IN · MIHON BACKUP · 0 SERIES IN ITS LIBRARY · 1 ONLY BROWSED'
		);
	});

	it('a backup none of whose series reads names them, as MIHON’s, instead of an empty library', async () => {
		// A chapter whose bytes are cut off: a URL claiming 5 bytes, holding 1. The title still reads.
		const broken = gz(
			encode([
				[
					1,
					[
						[3, 'Broken Reel'],
						[16, new Uint8Array([0x0a, 0x05, 0x41])]
					]
				]
			])
		);
		const r = await refused(broken, 'broken-reel.tachibk');
		expect(r.reason).toBe(
			'NOTHING TO BRING IN · MIHON BACKUP · 1 SERIES IN IT DOESN’T READ AS MIHON’S: Broken Reel'
		);
		expect(b.importRow(r.id!)).toMatchObject({ state: 'refused', app: 'mihon', stored: '' });
	});
});

describe('the preview, and IMPORT', () => {
	let first: number;
	beforeAll(async () => {
		const r = await upload(gz(backup()), NAME, 'phone');
		first = r.state === 'read' ? r.id : -1;
	});

	it('counts the file before anything is written', async () => {
		const p = (await b.previewImport(first, true))!;
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		// The fixture's library: four series in it, one only browsed, one local.
		expect(p.preview).toMatchObject({
			app: 'mihon',
			series: 4,
			alreadyHere: 0,
			same: null,
			leftOut: { browsed: 1, local: 1, damaged: [] }
		});
		expect(p.preview.kinds.reduce((a, k) => a + k.series, 0)).toBe(4);
		expect(p.preview.rows.map((r) => r.title).sort()).toEqual([
			'Academy’s Undercover Professor',
			'Bunk Beds',
			'Drawing: Saikyou Mangaka',
			'Myst, Might, Mayhem'
		]);
		// Every source is missing: no extension is installed in this library.
		expect(p.preview.missing.every((m) => m.found === null)).toBe(true);
		expect(p.preview.missing.reduce((a, m) => a + m.series, 0)).toBe(4);
		// Every category is a chip; the importer's rating names say RATES.
		expect(p.preview.categories.map((c) => c.name)).toEqual(CATEGORIES);
		const chip = (n: string) => p.preview.categories.find((c) => c.name === n)!;
		expect(chip('Good')).toMatchObject({ effect: 'rates', rating: 8 });
		expect(chip('Amazing+')).toMatchObject({ effect: 'rates', rating: 10 });
		expect(chip('To Read')).toMatchObject({ effect: 'shelf' });
		expect((db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n).toBe(0);
		expect(b.importRow(first)).toMatchObject({ state: 'read', origin: 'phone', seriesTotal: 4 });
	});

	it('counts a series as the kind its source is set to serve, as IMPORT writes it', async () => {
		const weeb = (p: Awaited<ReturnType<typeof b.previewImport>>) =>
			p?.ok
				? p.preview.rows.filter((r) => r.sourceId === String(WEEB)).map((r) => [r.title, r.kind])
				: [];
		setSourceKind(String(WEEB), 'mihon', 'manhwa', db());
		try {
			const p = (await b.previewImport(first, true))!;
			// The writer's own rule (`sourceKindOfKey`): its manga would be made a manhwa.
			expect(weeb(p)).toEqual([['Drawing: Saikyou Mangaka', 'manhwa']]);
			expect(p.ok && p.preview.kinds).toEqual([{ kind: 'manhwa', series: 4 }]);
		} finally {
			// AUTO again, for the cases after this one.
			setSourceKind(String(WEEB), 'mihon', null, db());
		}
		expect(weeb(await b.previewImport(first, true))).toEqual([
			['Drawing: Saikyou Mangaka', 'manga']
		]);
	});

	it('a category named like an existing shelf adds to it', async () => {
		db().prepare(`INSERT INTO collections (name, position) VALUES ('To Read', 0)`).run();
		const p = (await b.previewImport(first, true))!;
		expect(p.ok && p.preview.categories.find((c) => c.name === 'To Read')).toMatchObject({
			effect: 'adds'
		});
	});

	it('IMPORT brings the series in as a job, leaves an unticked category off the shelves, and keeps hiding', async () => {
		expect(await b.startBackupImport(first, { leaveOut: ['Dropped', 'Good+'] })).toEqual({
			started: true
		});
		await b.settled();
		const row = b.importRow(first)!;
		expect(row).toMatchObject({ state: 'done', seriesTotal: 4, seriesDone: 4 });
		expect(row.jobId).not.toBeNull();
		const job = db().prepare(`SELECT * FROM scan_jobs WHERE id = ?`).get(row.jobId) as {
			source_label: string;
			finished_at: number | null;
		};
		expect(job).toMatchObject({ source_label: 'MIHON BACKUP' });
		expect(job.finished_at).not.toBeNull();
		// The fixture's "+" series is in Good+: left out, it is not rated by it,
		// and it is still hidden.
		const plus = db().prepare(`SELECT * FROM series WHERE hidden = 1`).all() as {
			title: string;
			rating: number;
		}[];
		expect(plus.map((s) => s.title)).toEqual(['Bunk Beds']);
		expect(plus[0].rating).toBe(0);
		// The root a Mihon folder's backup writes to, whether the folder exists or not.
		const root = db()
			.prepare(`SELECT r.path FROM series s JOIN roots r ON r.id = s.root_id LIMIT 1`)
			.get() as { path: string };
		expect(root.path).toBe(join(library, 'Mihon'));
		expect(readdirSync(library)).toEqual([]);
		expect(row.outcome).toMatchObject({ leftOut: ['Dropped', 'Good+'], browsed: 1, local: 1 });
		expect(row.outcome.noSource!.map((s) => s.name).sort()).toEqual([
			'Asura Scans',
			'Weeb Central'
		]);
	});

	it('counts what it brought, following reveal', () => {
		expect(log.importCounts(first, true)).toEqual({ fresh: 4, merged: 0, noSource: 4 });
		expect(log.importCounts(first, false)).toEqual({ fresh: 3, merged: 0, noSource: 3 });
		const entry = log.importLog(false).find((e) => e.kind === 'backup' && e.id === first);
		expect(entry).toMatchObject({ kind: 'backup', state: 'done', counts: { fresh: 3 } });
		expect(log.lastImport(false)).toMatchObject({ id: first, counts: { fresh: 3 } });
		expect(log.sourcesLacking(first, true).sort()).toEqual(['Asura Scans', 'Weeb Central']);
	});

	it('names in its log entry only the sources a series the viewer may see still lacks', () => {
		const sources = (reveal: boolean) => {
			const entry = log.importLog(reveal).find((e) => e.kind === 'backup' && e.id === first);
			return entry?.kind === 'backup' ? entry.outcome.noSource?.map((x) => x.name).sort() : null;
		};
		// Weeb Central is the drawing series' alone: hidden, its source is its trail.
		const drawing = db()
			.prepare(`SELECT id FROM series WHERE origin_key LIKE 'mihon:2131019126180322627:%'`)
			.pluck()
			.all() as number[];
		expect(drawing).toHaveLength(1);
		db().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(drawing[0]);
		try {
			expect(log.sourcesLacking(first, false)).toEqual(['Asura Scans']);
			expect(sources(false)).toEqual(['Asura Scans']);
			expect(sources(true)).toEqual(['Asura Scans', 'Weeb Central']);
			// The result page sends the row as the viewer may see it too, and
			// everything else the stored row says.
			const row = log.visibleRow(b.importRow(first)!, false);
			expect(row.outcome.noSource!.map((x) => x.name)).toEqual(['Asura Scans']);
			expect(row.outcome).toMatchObject({ leftOut: ['Dropped', 'Good+'] });
		} finally {
			db().prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(drawing[0]);
		}
	});

	it('counts as rated only the series the viewer may see, and never more than it rated', () => {
		const stored = b.importRow(first)!.outcome;
		const made = db()
			.prepare(`SELECT series_id FROM import_series WHERE import_id = ? AND created = 1`)
			.pluck()
			.all(first) as number[];
		const shown = made.filter(
			(id) => db().prepare(`SELECT hidden FROM series WHERE id = ?`).pluck().get(id) === 0
		);
		expect(shown.length).toBeGreaterThan(2);
		const rate = db().prepare(`UPDATE series SET rating = ? WHERE id = ?`);
		const hide = db().prepare(`UPDATE series SET hidden = ? WHERE id = ?`);
		const setOutcome = db().prepare(`UPDATE imports SET outcome = ? WHERE id = ?`);
		const told = (reveal: boolean) => {
			const entry = log.importLog(reveal).find((e) => e.kind === 'backup' && e.id === first);
			const row = log.visibleRow(b.importRow(first)!, reveal).outcome.rated;
			expect(entry?.kind === 'backup' ? entry.outcome.rated : null).toBe(row);
			return row;
		};
		const before = shown.map((id) =>
			db().prepare(`SELECT rating FROM series WHERE id = ?`).pluck().get(id)
		);
		try {
			setOutcome.run(JSON.stringify({ ...stored, rated: 2 }), first);
			for (const id of shown) rate.run(0, id);
			rate.run(8, shown[0]);
			rate.run(6, shown[1]);
			expect([told(false), told(true)]).toEqual([2, 2]);
			hide.run(1, shown[0]);
			expect([told(false), told(true)]).toEqual([1, 2]);
			hide.run(0, shown[0]);
			// A third the reader rated since isn't one it did.
			rate.run(9, shown[2]);
			expect(told(false)).toBe(2);
			// One from before the count was kept has none to say.
			const { rated: _rated, ...older } = stored;
			void _rated;
			setOutcome.run(JSON.stringify(older), first);
			expect(told(false)).toBeUndefined();
		} finally {
			shown.forEach((id, i) => rate.run(before[i], id));
			hide.run(0, shown[0]);
			setOutcome.run(JSON.stringify(stored), first);
		}
	});

	it('names in its log entry only the shelves a series the viewer may see is on', () => {
		const stored = b.importRow(first)!.outcome;
		// What the import put on shelves: 'To Read', with only Myst on it.
		expect(stored.shelves).toEqual(['To Read']);
		const myst = series('Myst, Might, Mayhem')!.id;
		const drawing = series('Drawing: Saikyou Mangaka')!.id;
		const academy = series('Academy’s Undercover Professor')!.id;
		// Two more names, as a file could have brought them: one written in
		// another case than the shelf it went onto, and one that only a
		// series this import merged with is on.
		const outcome = { ...stored, shelves: ['To Read', 'open shelf', 'Merged Only'] };
		const add = db().prepare(`INSERT INTO collections (name, position) VALUES (?, 90)`);
		const open = Number(add.run('Open Shelf').lastInsertRowid);
		const merged = Number(add.run('Merged Only').lastInsertRowid);
		const on = db().prepare(
			`INSERT INTO collection_series (collection_id, series_id) VALUES (?, ?)`
		);
		on.run(open, drawing);
		on.run(merged, academy);
		const created = db().prepare(
			`UPDATE import_series SET created = ? WHERE import_id = ? AND series_id = ?`
		);
		const setOutcome = db().prepare(`UPDATE imports SET outcome = ? WHERE id = ?`);
		setOutcome.run(JSON.stringify(outcome), first);
		created.run(0, first, academy);
		db().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(myst);
		const shelves = (reveal: boolean) => {
			const entry = log.importLog(reveal).find((e) => e.kind === 'backup' && e.id === first);
			return entry?.kind === 'backup' ? entry.outcome.shelves : null;
		};
		try {
			// Myst is hidden and alone on To Read; Academy, merged, vouches for no
			// name a created series brought. The stored spelling is what is sent.
			expect(shelves(false)).toEqual(['open shelf']);
			const row = b.importRow(first)!;
			expect(log.visibleRow(row, false).outcome.shelves).toEqual(['open shelf']);
			// Shelves are filtered whether or not the import lacked a source.
			const noneLacking = { ...row, outcome: { ...row.outcome, noSource: undefined } };
			const plain = log.visibleRow(noneLacking, false).outcome;
			expect(plain.shelves).toEqual(['open shelf']);
			expect(plain.noSource).toBeUndefined();
			// With reveal on, every name as stored.
			expect(shelves(true)).toEqual(['To Read', 'open shelf', 'Merged Only']);
			expect(log.visibleRow(row, true).outcome.shelves).toEqual(outcome.shelves);
			// Myst visible again: To Read is named again.
			db().prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(myst);
			expect(shelves(false)).toEqual(['To Read', 'open shelf']);
		} finally {
			db().prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(myst);
			created.run(1, first, academy);
			setOutcome.run(JSON.stringify(stored), first);
			db().prepare(`DELETE FROM collections WHERE id IN (?, ?)`).run(open, merged);
		}
	});

	it('a refused file is in the log, a preview nobody imported is not', () => {
		const entries = log.importLog(true);
		expect(entries.some((e) => e.kind === 'backup' && e.state === 'refused')).toBe(true);
		expect(entries.some((e) => e.kind === 'backup' && e.state === 'read')).toBe(false);
	});
});

describe('a second backup of the same library', () => {
	let firstId: number;
	let second: number;
	beforeAll(() => {
		firstId = log.lastImport(true)!.id;
	});

	it('is called the same library, with what is new, here, newer and gone', async () => {
		// The user reads on in the app: Drawing's chapter 3 read, and one more
		// series added; Bunk Beds deleted on the phone.
		const raw = backup([4], [
			[
				[1, 2131019126180322627n],
				[2, '/series/new-one'],
				[3, 'A New One'],
				[
					16,
					[
						[1, '/chapters/N1'],
						[2, 'Chapter 1'],
						[4, true]
					]
				]
			]
		] as never);
		const r = await upload(gz(raw), 'app.mihon_2026-11-03_08-00.tachibk');
		second = r.state === 'read' ? r.id : -1;
		const p = (await b.previewImport(second, true))!;
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		expect(p.preview.same).toMatchObject({ importId: firstId, fresh: 1, here: 4, gone: 0 });
		expect(p.preview.alreadyHere).toBe(4);
	});

	it('merges: adds and updates, removes nothing, and leaves the user’s edits alone', async () => {
		const drawing = series('Drawing: Saikyou Mangaka')!;
		const bunk = series('Bunk Beds')!;
		// Through the app's own controls: rating, FAV, a shelf, hidden, direction.
		setRating([drawing.id], 3);
		setFavourite([drawing.id], true);
		const shelf = Number(
			db().prepare(`INSERT INTO collections (name, position) VALUES ('Mine', 9)`).run()
				.lastInsertRowid
		);
		setInCollection([drawing.id], shelf, true);
		setDirection(drawing.id, 'ltr');
		setHidden([bunk.id], true);
		// The writer never touches the title or kind of a series it finds again
		// (doc/IMPORT-BACKUP.md, "IMPORT"), so both are set by hand here.
		db().prepare(`UPDATE series SET title = 'My Title', kind = 'manhwa' WHERE id = ?`).run(bunk.id);
		const before = (db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n;

		await b.startBackupImport(second);
		await b.settled();
		expect(b.importRow(second)).toMatchObject({ state: 'done' });
		const after = (db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n;
		expect(after).toBe(before + 1);
		expect(series('A New One')).toBeDefined();
		const d = series('Drawing: Saikyou Mangaka')!;
		expect(d).toMatchObject({ rating: 3, favourite: 1, direction: 'ltr' });
		expect(shelvesOf(d.id)).toContain('Mine');
		const kept = db().prepare(`SELECT * FROM series WHERE id = ?`).get(bunk.id) as {
			title: string;
			kind: string;
			hidden: number;
		};
		expect(kept).toMatchObject({ title: 'My Title', kind: 'manhwa', hidden: 1 });
		// The new chapter came in.
		expect(
			db()
				.prepare(
					`SELECT COUNT(*) n FROM entries WHERE series_id = ? AND source_url = '/chapters/AAA4'`
				)
				.get(d.id)
		).toEqual({ n: 1 });
		expect(log.importCounts(second, true)).toMatchObject({ fresh: 1, merged: 4 });
	});

	it('says a shelf is here only to a viewer who may see what is on it', async () => {
		const d = series('Drawing: Saikyou Mangaka')!;
		const here = (reveal: boolean) =>
			['Mine', 'To Read', 'Empty One'].map((n) =>
				b.libraryFacts('mihon', -1, db(), reveal).shelves.has(n)
			);
		const empty = db().prepare(`INSERT INTO collections (name, position) VALUES ('Empty One', 91)`);
		const made = empty.run().lastInsertRowid;
		try {
			expect([here(false), here(true)]).toEqual([
				[true, true, true],
				[true, true, true]
			]);
			// Mine holds this one alone, and To Read a visible one.
			setHidden([d.id], true);
			expect([here(false), here(true)]).toEqual([
				[false, true, true],
				[true, true, true]
			]);
		} finally {
			setHidden([d.id], false);
			db().prepare(`DELETE FROM collections WHERE id = ?`).run(made);
		}
	});

	it('a series deleted in the app is counted as gone, and stays', async () => {
		// The app's library without Bunk Beds and the "+" series: three of the
		// five the last import brought, enough to be the same library.
		const { decodeBackup } = mihonBackup;
		const full = decodeBackup(
			backup([4], [
				[
					[1, 2131019126180322627n],
					[2, '/series/new-one'],
					[3, 'A New One']
				]
			] as never)
		);
		const lean = encodeBackup({
			...full,
			manga: full.manga.filter((m) => !['Bunk Beds', 'Myst, Might, Mayhem'].includes(m.title))
		});
		const r = await upload(gz(lean), 'app.mihon_2026-11-04_08-00.tachibk');
		const p = (await b.previewImport(r.state === 'read' ? r.id : -1, true))!;
		expect(p.ok && p.preview.same).toMatchObject({ importId: second, gone: 2, fresh: 0 });
		// Bunk Beds is hidden: with reveal off it is neither here nor gone.
		const off = (await b.previewImport(r.state === 'read' ? r.id : -1, false))!;
		expect(off.ok && off.preview.same).toMatchObject({ importId: second, gone: 1, fresh: 0 });
		expect(series('Bunk Beds') ?? series('My Title')).toBeDefined();
	});

	it('another library is not called the same', async () => {
		const other = encodeBackup({
			manga: [
				{
					source: '77',
					url: '/x',
					title: 'Someone Else’s',
					artist: '',
					author: '',
					description: '',
					genres: [],
					status: 0,
					thumbnailUrl: '',
					dateAdded: null,
					viewer: 0,
					chapters: [],
					categories: [],
					favorite: true,
					history: [],
					trackers: []
				}
			],
			categories: [],
			sources: new Map([['77', 'Elsewhere']])
		});
		const r = await upload(gz(other), 'friend.tachibk');
		const p = (await b.previewImport(r.state === 'read' ? r.id : -1, true))!;
		expect(p.ok && p.preview.same).toBeNull();
	});
});

describe('one import or scan at a time', () => {
	it('an import chosen while a scan runs waits, says so, then runs', async () => {
		// A backup dropped in the library's Mihon folder gives the scan something to do.
		const { writeFileSync } = await import('node:fs');
		mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });
		writeFileSync(join(library, 'Mihon', 'autobackup', NAME), gzipSync(backup()));
		expect(sourcesIn(library).length).toBe(1);
		const r = await upload(gz(backup([5])), 'app.mihon_2026-11-05_08-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		// Pressed as the scan starts: its file is read while the scan reads the
		// folder, so the scan is still running when the import is queued.
		const pressed = b.startBackupImport(id);
		const scan = runImport(library);
		await pressed;
		expect(b.importRow(id)!.state).toBe('waiting');
		await scan;
		await b.settled();
		const row = b.importRow(id)!;
		expect(row.state).toBe('done');
		const jobs = db().prepare(`SELECT id FROM scan_jobs ORDER BY id DESC LIMIT 2`).all() as {
			id: number;
		}[];
		// Its own job, opened after the scan's.
		expect(row.jobId).toBe(jobs[0].id);
		rmSync(join(library, 'Mihon'), { recursive: true });
	});

	it('the log lists the scan and the imports, newest first', () => {
		const entries = log.importLog(true);
		expect(entries.some((e) => e.kind === 'scan')).toBe(true);
		const ats = entries.map((e) => e.at);
		expect(ats).toEqual([...ats].sort((x, y) => y - x));
	});
});

/**
 * A backup's job whose plan is held open until `release()`: the queue
 * runQueued keeps for IMPORT, with nothing in the file.
 */
function heldBackup() {
	let release = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const job = runQueued({
		name: 'Mihon',
		label: BACKUP_LABEL,
		device: null,
		root: join(home, 'held'),
		hidden: false,
		markMissing: false,
		counts: 'series',
		bytes: async () => 0,
		plan: async () => {
			await gate;
			return { series: [], skipped: 0 };
		}
	});
	return { job, release };
}

const jobs = () =>
	db()
		.prepare(`SELECT id, started_at, finished_at, source_label FROM scan_jobs ORDER BY id`)
		.all() as {
		id: number;
		started_at: number;
		finished_at: number | null;
		source_label: string;
	}[];

describe('an import whose process died', () => {
	it('reads as stopped, and the log has nothing live', async () => {
		// Rows left `running` and `waiting` by a process that is gone: no queue here holds them.
		const ids: number[] = [];
		for (const name of [
			'app.mihon_2026-11-06_01-00.tachibk',
			'app.mihon_2026-11-06_02-00.tachibk'
		]) {
			const r = await upload(gz(backup()), name);
			ids.push(r.state === 'read' ? r.id : -1);
		}
		db()
			.prepare(`UPDATE imports SET state = 'running', started_at = ? WHERE id = ?`)
			.run(1, ids[0]);
		db()
			.prepare(`UPDATE imports SET state = 'waiting', started_at = ? WHERE id = ?`)
			.run(1, ids[1]);
		expect(log.liveImport()).toBeNull();
		for (const id of ids) {
			const row = b.importRow(id)!;
			expect(row.state).toBe('failed');
			expect(row.finishedAt).not.toBeNull();
		}
		const live = log
			.importLog(true)
			.filter((e) => (e.kind === 'scan' ? e.running : ['running', 'waiting'].includes(e.state)));
		expect(live).toEqual([]);
	});

	it('an import really queued behind a running job still waits, then runs', async () => {
		const held = heldBackup();
		const r = await upload(gz(backup([5])), 'app.mihon_2026-11-06_03-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		expect(await b.startBackupImport(id)).toEqual({ started: true });
		// Read through every path that reconciles: still waiting, in the log too.
		expect(b.importRow(id)!.state).toBe('waiting');
		expect(log.liveImport()!.id).toBe(id);
		expect(log.importLog(true).find((e) => e.kind === 'backup' && e.id === id)).toMatchObject({
			state: 'waiting'
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(b.importRow(id)!.state).toBe('waiting');
		held.release();
		await held.job;
		await b.settled();
		expect(b.importRow(id)!.state).toBe('done');
	});
});

describe('several series in one commit', () => {
	/** `extra(i)`: more fields for the `i`th manga. */
	const many = (from: string, n: number, extra: (i: number) => unknown[] = () => []) =>
		gz(
			backup(
				[],
				Array.from({ length: n }, (_, i) => [
					[1, 2131019126180322627n],
					[2, `/series/${from}-${i}`],
					[3, `${from} ${i}`],
					[
						16,
						[
							[1, `/chapters/${from}-${i}`],
							[2, 'Chapter 1'],
							[9, { f32: 1 }]
						]
					],
					[100, true],
					...extra(i)
				]) as never
			)
		);
	/**
	 * `many`, each series rated by "Good" (category order 1) and on "To Read" (5), and the
	 * one at `marked` on "IDR" (4) as well: a shelf only it brings.
	 */
	const ratedMany = (from: string, n: number, marked = -1) =>
		many(from, n, (i) => [[17, 1], [17, 5], ...(i === marked ? [[17, 4]] : [])]);
	const start = async (bytes: Uint8Array) => {
		const r = await upload(bytes);
		const id = r.state === 'read' ? r.id : -1;
		expect(await b.startBackupImport(id)).toEqual({ started: true });
		return id;
	};
	/** What STOPPED says, and the series the import is known to have written. */
	const counts = (id: number) => ({
		done: b.importRow(id)!.seriesDone,
		wrote: (
			db().prepare(`SELECT COUNT(*) AS n FROM import_series WHERE import_id = ?`).get(id) as {
				n: number;
			}
		).n
	});

	/** How many of the series an import is known to have written stand as `where` says. */
	const standing = (id: number, where: string) =>
		db()
			.prepare(
				`SELECT COUNT(*) FROM import_series i JOIN series s ON s.id = i.series_id
				WHERE i.import_id = ? AND ${where}`
			)
			.pluck()
			.get(id) as number;

	it('gives way between them, with the count right each time', async () => {
		const id = await start(many('batched', 70));
		const seen = new Set<number>();
		while (['running', 'waiting'].includes(b.importRow(id)!.state)) {
			const { done, wrote } = counts(id);
			expect(done).toBe(wrote);
			seen.add(done);
			await new Promise((r) => setImmediate(r));
		}
		await b.settled();
		expect(b.importRow(id)!.state).toBe('done');
		const total = b.importRow(id)!.seriesTotal!;
		const between = [...seen].filter((n) => n > 0 && n < total);
		expect(between.length).toBeGreaterThanOrEqual(3);
		for (const [i, n] of between.entries())
			expect(n - (between[i - 1] ?? 0)).toBeLessThanOrEqual(20);
		expect(counts(id)).toEqual({ done: total, wrote: total });
	});

	it.each([
		['a series', `BEFORE INSERT ON series WHEN NEW.title = 'thrown 24'`],
		[
			'its place in the count',
			`BEFORE UPDATE OF series_done ON imports WHEN NEW.series_done = OLD.series_total - 5`
		]
	])('one that throws (%s) is not there, and those before it are, counted', async (_, when) => {
		db().exec(`DELETE FROM series WHERE title LIKE 'thrown %';
			CREATE TRIGGER throwing ${when} BEGIN SELECT RAISE(ABORT, 'made to throw'); END`);
		let id: number;
		try {
			id = await start(ratedMany('thrown', 30));
			await b.settled();
		} finally {
			db().exec(`DROP TRIGGER throwing`);
		}
		expect(b.importRow(id)!.state).toBe('failed');
		const { done, wrote } = counts(id);
		expect(done).toBe(wrote);
		// The one that threw is not rated in the log, even when it threw after counting.
		expect(b.importRow(id)!.outcome.rated).toBe(standing(id, `i.created = 1 AND s.rating > 0`));
		const there = (
			db().prepare(`SELECT title FROM series WHERE title LIKE 'thrown %' ORDER BY id`).all() as {
				title: string;
			}[]
		).map((s) => s.title);
		// In the middle of the second commit: some of it stands, the one that threw doesn't.
		expect(there.length).toBeGreaterThan(20);
		expect(there).toEqual(Array.from({ length: there.length }, (_, i) => `thrown ${i}`));
		expect(there.length).toBeLessThan(30);
		expect(jobs().at(-1)!.finished_at).not.toBeNull();
		expect(done - there.length).toBeGreaterThanOrEqual(0);
		expect(done - there.length).toBeLessThanOrEqual(4);
	});

	/**
	 * The commit itself fails, not a series inside it: a deferred foreign key passes the
	 * insert and the series' savepoint, and fails the batch's COMMIT, which rolls the
	 * whole batch back. A RAISE in a trigger (above) is caught inside the batch instead,
	 * and the series before it commit.
	 */
	it('a commit that fails leaves none of its series, nor them in any count', async () => {
		db().exec(`DELETE FROM series WHERE title LIKE 'trapped %';
			CREATE TABLE trap_parent (id INTEGER PRIMARY KEY);
			CREATE TABLE trap (parent INTEGER REFERENCES trap_parent(id) DEFERRABLE INITIALLY DEFERRED);
			CREATE TRIGGER trapping AFTER INSERT ON series WHEN NEW.title = 'trapped 24'
				BEGIN INSERT INTO trap VALUES (-1); END`);
		try {
			const id = await start(ratedMany('trapped', 30, 24));
			await b.settled();
			expect(b.importRow(id)!.state).toBe('failed');
			const there = (
				db().prepare(`SELECT title FROM series WHERE title LIKE 'trapped %' ORDER BY id`).all() as {
					title: string;
				}[]
			).map((s) => s.title);
			const k = there.length;
			// A prefix of whole commits: the failed one's series are all absent, where a
			// RAISE leaves the part of its commit before it.
			expect(k).toBeGreaterThan(0);
			expect(k).toBeLessThanOrEqual(24);
			expect(there).toEqual(Array.from({ length: k }, (_, i) => `trapped ${i}`));
			const row = b.importRow(id)!;
			const job = db()
				.prepare(`SELECT series_found, bytes_done FROM scan_jobs WHERE id = ?`)
				.get(row.jobId) as { series_found: number; bytes_done: number };
			// Every count is of the series that stand: the backup's own series are new
			// too when this case runs alone, and written again beside the others.
			const { done, wrote } = counts(id);
			expect(done).toBe(wrote);
			expect(wrote - k).toBeGreaterThanOrEqual(0);
			expect(wrote - k).toBeLessThanOrEqual(4);
			expect(job).toEqual({
				series_found: standing(id, `i.created = 1 AND s.hidden = 0`),
				bytes_done: wrote
			});
			expect(job.series_found).toBeGreaterThanOrEqual(k);
			// The log's counts, as stored and as reveal shows them.
			const rated = standing(id, `i.created = 1 AND s.rating > 0`);
			expect(rated).toBeGreaterThanOrEqual(k);
			expect(row.outcome.rated).toBe(rated);
			expect(row.outcome.shelves).toContain('To Read');
			expect(row.outcome.shelves).not.toContain('IDR');
			const shown = log.visibleRow(row, true).outcome;
			expect(shown.rated).toBe(rated);
			expect(shown.shelves).not.toContain('IDR');
		} finally {
			db().exec(`DROP TRIGGER IF EXISTS trapping; DROP TABLE IF EXISTS trap;
				DROP TABLE IF EXISTS trap_parent; DELETE FROM series WHERE title LIKE 'trapped %'`);
		}
	});

	/**
	 * The drop lines wait for the commit (`run`, import/index.ts): a COMMIT that fails names
	 * no Work its batch folded, on the console or on the job. IMPORT A BACKUP's own run
	 * folds nothing (its plan carries no download's key), so the batch is a scan's:
	 * tsundoku's downloads hold a series and the library's backup names it, each
	 * grouped into a Work of its own while they shared no chapter, and the download that
	 * makes them share one folds the folder's series into the backup's.
	 */
	it('a commit that fails prints no DROPPED FROM line for a Work its batch folded', async () => {
		const { cbz, comicInfo, WEEB } = await import('./helpers/mihon-fixture');
		const { createWork } = await import('$lib/server/works');
		// The backup in the library's Mihon folder, the downloads in tsundoku's: one root.
		const mihon = join(library, 'Mihon');
		const devices = join(library, 'devices');
		const title = 'Quiet Kiln';
		const folder = (name: string) =>
			join(devices, 'tsundoku', 'Mihon', 'downloads', 'Weeb Central (EN)', name);
		const chapter = (name: string, slug: string, n: number) => {
			mkdirSync(folder(name), { recursive: true });
			writeFileSync(
				join(folder(name), `Chapter ${n}.cbz`),
				cbz(
					comicInfo({
						title: `Chapter ${n}`,
						series: name,
						number: n,
						web: `https://weebcentral.com/chapters/${slug}-${n}`,
						source: 'Weeb Central'
					})
				)
			);
		};
		const key = (name: string) =>
			db().prepare(`SELECT id FROM series WHERE origin_key = ?`).pluck().get(name) as
				number | undefined;
		const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		const said = () =>
			spy.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[import] DROPPED FROM'));
		try {
			for (const n of [1, 2]) chapter(title, 'quiet-kiln', n);
			chapter('Quiet Kiln Partner One', 'quiet-kiln-partner-one', 1);
			chapter('Quiet Kiln Partner Two', 'quiet-kiln-partner-two', 1);
			mkdirSync(join(mihon, 'autobackup'), { recursive: true });
			const named = [
				[1, WEEB],
				[2, '/series/quiet-kiln'],
				[3, title],
				...[5, 6].map((n) => [
					16,
					[
						[1, `/chapters/quiet-kiln-${n}`],
						[2, `Chapter ${n}`],
						[9, { f32: n }]
					]
				])
			];
			writeFileSync(
				join(mihon, 'autobackup', NAME),
				gzipSync(
					encode([
						[1, named],
						[
							101,
							[
								[1, 'Weeb Central'],
								[2, WEEB]
							]
						]
					] as never)
				)
			);
			await runImport(library);
			const from = key(`mihon-dir:Weeb Central (EN)/${title}`)!;
			const into = key(`mihon:${WEEB}:/series/quiet-kiln`)!;
			expect(from && into && from !== into).toBe(true);
			createWork({
				seriesIds: [from, key('mihon-dir:Weeb Central (EN)/Quiet Kiln Partner One')!],
				name: 'Kiln Work From'
			});
			createWork({
				seriesIds: [into, key('mihon-dir:Weeb Central (EN)/Quiet Kiln Partner Two')!],
				name: 'Kiln Work Into'
			});
			// The download both now share: the next scan folds `from` into `into`, and the
			// fold's own delete of `from` fails the batch's COMMIT.
			chapter(title, 'quiet-kiln', 5);
			db().exec(`CREATE TABLE trap_parent (id INTEGER PRIMARY KEY);
				CREATE TABLE trap (parent INTEGER REFERENCES trap_parent(id) DEFERRABLE INITIALLY DEFERRED);
				CREATE TRIGGER trapping AFTER DELETE ON series WHEN OLD.id = ${from}
					BEGIN INSERT INTO trap VALUES (-1); END`);
			spy.mockClear();
			await expect(runImport(library)).rejects.toThrow();
			expect(said()).toEqual([]);
			const job = db().prepare(`SELECT dropped FROM scan_jobs ORDER BY id DESC LIMIT 1`).get() as {
				dropped: string;
			};
			expect(JSON.parse(job.dropped)).toEqual([]);
			// Rolled back whole: the fold never happened.
			expect(key(`mihon-dir:Weeb Central (EN)/${title}`)).toBe(from);
			// The same scan with the commit let through folds, and says so: the fold was in
			// that batch, and the spy hears the line `run` prints.
			db().exec(`DROP TRIGGER trapping; DROP TABLE trap; DROP TABLE trap_parent`);
			spy.mockClear();
			await runImport(library);
			expect(key(`mihon-dir:Weeb Central (EN)/${title}`)).toBeUndefined();
			expect(said()).toEqual([
				'[import] DROPPED FROM KILN WORK FROM · Quiet Kiln · THE WORK ENDED'
			]);
		} finally {
			spy.mockRestore();
			db().exec(`DROP TRIGGER IF EXISTS trapping; DROP TABLE IF EXISTS trap;
				DROP TABLE IF EXISTS trap_parent; DELETE FROM series WHERE title LIKE 'Quiet Kiln%';
				DELETE FROM works WHERE name LIKE 'Kiln Work%'`);
			rmSync(mihon, { recursive: true, force: true });
			rmSync(devices, { recursive: true, force: true });
		}
	});
});

describe('a scan asked for during a backup’s import', () => {
	it('waits its turn, says so, then reads the folder in a job of its own', async () => {
		const { writeFileSync } = await import('node:fs');
		mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });
		writeFileSync(join(library, 'Mihon', 'autobackup', NAME), gzipSync(backup()));
		const label = sourcesIn(library)
			.map((s) => s.label ?? s.name.toUpperCase())
			.join(' + ');
		// The folder's series are gone first, so the scan's job is seen writing them.
		db().prepare(`DELETE FROM series`).run();
		const before = jobs().length;
		const held = heldBackup();
		const scan = startScan(library);
		expect(scan).toEqual({ started: true, waiting: true });
		// A second press while it waits joins the waiting scan: still one job to come.
		const a = runImport(library);
		const c = runImport(library);
		expect(a).toBe(c);
		held.release();
		const [backupDone, scanDone] = await Promise.all([held.job, a]);
		const after = jobs().slice(before);
		expect(after).toHaveLength(2);
		const [own, theScan] = after;
		expect(own.id).toBe(backupDone.jobId);
		expect(own.source_label).toBe(BACKUP_LABEL);
		expect(theScan.id).toBe(scanDone.jobId);
		expect(theScan.source_label).toBe(label);
		expect(theScan.started_at).toBeGreaterThanOrEqual(own.finished_at!);
		const written = db()
			.prepare(`SELECT COUNT(*) n FROM series WHERE scan_job_id = ?`)
			.get(theScan.id) as { n: number };
		expect(written.n).toBeGreaterThan(0);
		rmSync(join(library, 'Mihon'), { recursive: true });
	});

	it('two scans asked for during a scan are still one job', async () => {
		mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });
		const { writeFileSync } = await import('node:fs');
		writeFileSync(join(library, 'Mihon', 'autobackup', NAME), gzipSync(backup()));
		const before = jobs().length;
		const first = runImport(library);
		const second = runImport(library);
		expect(second).toBe(first);
		expect(startScan(library)).toEqual({ started: true, waiting: false });
		await first;
		await new Promise((r) => setTimeout(r, 20));
		expect(jobs().length - before).toBe(1);
		rmSync(join(library, 'Mihon'), { recursive: true });
	});

	it('RESCAN during a held import answers WAITING, and the sidebar’s line follows the queue past the scan’s end', async () => {
		const { writeFileSync } = await import('node:fs');
		mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });
		writeFileSync(join(library, 'Mihon', 'autobackup', NAME), gzipSync(backup()));
		const { actions } = await import('../src/routes/+page.server');
		// What the layout's load hands the sidebar on every page (`scanWaits`, from `scanQueued`).
		const { scanWaitsLine } = await import('$lib/server/import');
		const sidebar = async () => scanWaitsLine();
		expect(await sidebar()).toBeNull();
		const held = heldBackup();
		// A backup's import runs and nobody has asked for a scan: no line. A
		// scan asked for now would wait (`scanWaits`), but none is waiting, so
		// the sidebar must not say one is.
		const { scanWaits } = await import('$lib/server/import');
		expect(scanWaits()).toBe(true);
		expect(await sidebar()).toBeNull();
		await new Promise((r) => setTimeout(r, 20));
		expect(await sidebar()).toBeNull();
		// The library page's own `?/scan` action, the one RESCAN posts.
		const answer = await (actions.scan as () => Promise<unknown>)();
		expect(answer).toEqual({ scanMessage: SCAN_WAITS });
		expect(SCAN_WAITS).toBe('WAITING · THE SCAN STARTS WHEN THE BACKUP’S IMPORT ENDS');
		expect(await sidebar()).toBe(SCAN_WAITS);
		// Still waiting, a while later: the line is the queue's, not a timer's.
		await new Promise((r) => setTimeout(r, 50));
		expect(await sidebar()).toBe(SCAN_WAITS);
		held.release();
		await held.job;
		// The scan has started, and then ended: no line, where the action's
		// answer stayed drawn until the next press.
		const { importRunning } = await import('$lib/server/import');
		await importRunning();
		expect(await sidebar()).toBeNull();
		rmSync(join(library, 'Mihon'), { recursive: true });
	});
});

describe('an IMPORT that throws before its run', () => {
	it('fails where it stands, with a reason, and leaves nothing live', async () => {
		const r = await upload(gz(backup([7])), 'app.mihon_2026-11-07_01-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		// An added repository's listing the preview read, then spoiled: what
		// `libraryFacts` parses between the row's `running` and the queue.
		const repo = Number(
			db()
				.prepare(
					`INSERT INTO engine_repos (base, name, fingerprint, added_at) VALUES ('https://c512.example', 'C512', 'f', 1)`
				)
				.run().lastInsertRowid
		);
		db()
			.prepare(
				`INSERT INTO engine_listings (repo_id, pkg, listing) VALUES (?, 'c512.pkg', '{not json')`
			)
			.run(repo);
		try {
			expect(await b.startBackupImport(id)).toEqual({ started: false, reason: b.COULD_NOT_START });
			const row = b.importRow(id)!;
			expect(row.state).toBe('failed');
			expect(row.finishedAt).not.toBeNull();
			// Nothing live: the log has no running import, and a spec's wait ends.
			expect(log.liveImport()).toBeNull();
			await b.settled(500);
			// The second press: refused as what it now is, not run.
			expect(await b.startBackupImport(id)).toEqual({
				started: false,
				reason: 'NOT A PREVIEW WAITING'
			});
		} finally {
			db().prepare(`DELETE FROM engine_repos WHERE id = ?`).run(repo);
		}
	});
});

describe('IMPORT A BACKUP from a source with ADDED HIDDEN', () => {
	it('brings a series new to the library in hidden, and leaves one already here as it is', async () => {
		const { setSourceFlag } = await import('$lib/server/engine/source-flags');
		const SWITCHED = 9_200_000_000_000_000_001n;
		const manga = (title: string) => [
			[1, SWITCHED],
			[2, `/c503/${title.toLowerCase().replace(/ /g, '-')}`],
			[3, title],
			[
				16,
				[
					[1, `/c503/${title.toLowerCase().replace(/ /g, '-')}/1`],
					[2, 'Chapter 1']
				]
			],
			[17, 1]
		];
		const importFile = async (name: string, titles: string[]) => {
			const r = await upload(gz(backup([], titles.map(manga) as never)), name);
			const id = r.state === 'read' ? r.id : -1;
			expect(await b.startBackupImport(id)).toEqual({ started: true });
			await b.settled();
			expect(b.importRow(id)!.state).toBe('done');
		};
		await importFile('app.mihon_2026-11-08_01-00.tachibk', ['Upload Before']);
		expect(series('Upload Before')).toMatchObject({ hidden: 0 });
		setSourceFlag(String(SWITCHED), 'addedHidden', true, db());
		try {
			await importFile('app.mihon_2026-11-08_02-00.tachibk', ['Upload Before', 'Upload After']);
			expect(series('Upload After')).toMatchObject({ hidden: 1 });
			expect(series('Upload Before')).toMatchObject({ hidden: 0 });
		} finally {
			setSourceFlag(String(SWITCHED), 'addedHidden', false, db());
		}
	});
});

describe('what can happen while a file is being read', () => {
	const DAY = 24 * 60 * 60 * 1000;
	const rows = () => (db().prepare(`SELECT COUNT(*) n FROM imports`).get() as { n: number }).n;
	/** A file whose first piece is in, and what sends its last. */
	async function almost(name: string) {
		const file = gz(backup([8]));
		const head = { name, size: file.length, origin: 'desktop' as const };
		const cut = file.length - 10;
		const first = await b.receiveChunk({ ...head, token: null, offset: 0 }, file.subarray(0, cut));
		if (first.state !== 'more') throw new Error(first.state);
		const last = () =>
			b.receiveChunk({ ...head, token: first.token, offset: cut }, file.subarray(cut));
		return { token: first.token, last };
	}

	it('IMPORT pressed twice at once: one starts, the other is refused, and it runs once', async () => {
		const r = await upload(gz(backup([8])), 'app.mihon_2026-11-10_01-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		const before = jobs().length;
		const answers = await Promise.all([b.startBackupImport(id), b.startBackupImport(id)]);
		expect(answers).toEqual([
			{ started: true },
			{ started: false, reason: 'NOT A PREVIEW WAITING' }
		]);
		await b.settled();
		expect(b.importRow(id)!.state).toBe('done');
		expect(jobs().length - before).toBe(1);
	});

	it('a press refused because its file is gone can be pressed again', async () => {
		const r = await upload(gz(backup([8])), 'app.mihon_2026-11-10_02-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		rmSync(b.importRow(id)!.stored);
		const gone = { started: false, reason: 'THE FILE IS GONE · CHOOSE IT AGAIN' };
		expect(await b.startBackupImport(id)).toEqual(gone);
		expect(b.importRow(id)!.state).toBe('read');
		expect(await b.startBackupImport(id)).toEqual(gone);
	});

	it('the last piece sent twice makes one row, and the file it completed is kept', async () => {
		const { last } = await almost('app.mihon_2026-11-10_03-00.tachibk');
		const before = rows();
		const [one, two] = await Promise.all([last(), last()]);
		expect(one.state).toBe('read');
		expect(two).toMatchObject({ state: 'refused', id: null });
		expect(rows() - before).toBe(1);
		const p = await b.previewImport(one.state === 'read' ? one.id : -1, true);
		expect(p?.ok).toBe(true);
	});

	it('CANCEL while it is read keeps neither the file nor a row', async () => {
		const { token, last } = await almost('app.mihon_2026-11-10_04-00.tachibk');
		const before = rows();
		const files = b.storedFiles().length;
		const answer = last();
		await b.cancelUpload(token);
		expect(await answer).toMatchObject({ state: 'refused', id: null });
		expect(rows()).toBe(before);
		// The pieces kept before the last are gone too.
		expect(b.storedFiles().length).toBe(files - 1);
	});

	it('clearing what is a day old leaves a file being read, and a preview being imported', async () => {
		const r = await upload(gz(backup([8])), 'app.mihon_2026-11-10_05-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		const { last } = await almost('app.mihon_2026-11-10_06-00.tachibk');
		// Another upload ends two days on, and clears, while both are read.
		const other = gz(backup([9]));
		const [pressed, read, cleared] = await Promise.all([
			b.startBackupImport(id),
			last(),
			b.receiveChunk(
				{
					token: null,
					name: 'app.mihon_2026-11-10_07-00.tachibk',
					size: other.length,
					offset: 0,
					origin: 'desktop'
				},
				other,
				Date.now() + 2 * DAY
			)
		]);
		expect(pressed).toEqual({ started: true });
		expect(read.state).toBe('read');
		expect(cleared.state).toBe('read');
		await b.settled();
		expect(b.importRow(id)!.state).toBe('done');
		const p = await b.previewImport(read.state === 'read' ? read.id : -1, true);
		expect(p?.ok).toBe(true);
	});
});

describe('the TV never imports, refused on the server', () => {
	const TV =
		'Mozilla/5.0 (Linux; Android 9; BRAVIA 4K GB) AppleWebKit/537.36 Chrome/94.0 Safari/537.36 TsundokuTV/1.0.0';
	const PHONE =
		'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 TsundokuApp/2026.11.05';
	const BROWSER =
		'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
	const req = (ua: string, url = 'http://localhost/import', init: RequestInit = {}) =>
		new Request(url, { ...init, headers: { 'user-agent': ua, ...(init.headers ?? {}) } });
	const cookies = { get: () => undefined } as never;
	let pick: typeof import('../src/routes/import/+page.server');
	let one: typeof import('../src/routes/import/[id]/+page.server');
	let uploadRoute: typeof import('../src/routes/import/upload/+server');
	let tv: typeof import('$lib/server/import/tv');
	let id = -1;
	beforeAll(async () => {
		pick = await import('../src/routes/import/+page.server');
		one = await import('../src/routes/import/[id]/+page.server');
		uploadRoute = await import('../src/routes/import/upload/+server');
		tv = await import('$lib/server/import/tv');
		const r = await (
			await import('$lib/server/import/backup')
		).receiveChunk(
			{
				token: null,
				name: 'app.mihon_2026-11-09_01-00.tachibk',
				size: 0,
				offset: 0,
				origin: 'desktop'
			},
			new Uint8Array()
		);
		// An empty file is refused, but kept as a row: a page the TV could ask for.
		id = r.state === 'more' ? -1 : (r.id ?? -1);
		expect(id).toBeGreaterThan(0);
	});

	it('the TV’s user agent is told apart from the phone app’s', () => {
		expect(tv.fromTv(req(TV))).toBe(true);
		expect(tv.fromTv(req(PHONE))).toBe(false);
		expect(tv.fromTv(req(BROWSER))).toBe(false);
		expect(tv.fromTv(new Request('http://localhost/import'))).toBe(false);
	});

	it('/import’s load draws the refusal on a TV, and the pick screen elsewhere', async () => {
		const at = async (ua: string) =>
			(await pick.load({ request: req(ua) } as never)) as { tv: string | null };
		expect((await at(TV)).tv).toBe(
			'THE TV NEVER IMPORTS · CHOOSE THE FILE ON THE COMPUTER OR A PHONE · NOTHING CHANGED'
		);
		expect((await at(PHONE)).tv).toBeNull();
		expect((await at(BROWSER)).tv).toBeNull();
	});

	it('/import/<id>’s load refuses a TV before it reads the row; the phone reads it', async () => {
		const at = async (ua: string) =>
			(await one.load({
				params: { id: String(id) },
				cookies,
				request: req(ua, `http://localhost/import/${id}`)
			} as never)) as { view: string; reason?: string };
		expect(await at(TV)).toEqual({ view: 'tv', reason: tv.TV_REFUSAL });
		expect((await at(PHONE)).view).toBe('refused');
		expect((await at(BROWSER)).view).toBe('refused');
		// Even for an import that does not exist: nothing is read for a TV.
		expect(
			await one.load({
				params: { id: '999999' },
				cookies,
				request: req(TV, 'http://localhost/import/999999')
			} as never)
		).toEqual({ view: 'tv', reason: tv.TV_REFUSAL });
	});

	it('the upload refuses a TV’s first piece with the sentence, keeping nothing', async () => {
		const rows = () => (db().prepare(`SELECT COUNT(*) AS n FROM imports`).get() as { n: number }).n;
		const files = () => readdirSync(area).length;
		const before = { rows: rows(), files: files() };
		const bytes = gz(backup());
		const post = (ua: string) =>
			uploadRoute.POST({
				request: req(
					ua,
					`http://localhost/import/upload?name=x.tachibk&size=${bytes.length}&offset=0`,
					{ method: 'POST', body: bytes }
				),
				url: new URL(`http://localhost/import/upload?name=x.tachibk&size=${bytes.length}&offset=0`)
			} as never);
		const refused = await post(TV);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({ state: 'refused', id: null, reason: tv.TV_REFUSAL });
		expect({ rows: rows(), files: files() }).toEqual(before);
		// The phone app uploads as any browser does.
		const phone = await post(PHONE);
		expect(phone.status).toBe(200);
		const a = (await phone.json()) as { state: string; id: number };
		expect(a.state).toBe('read');
		expect(rows()).toBe(before.rows + 1);
	});

	it('IMPORT refuses a TV, and starts nothing', async () => {
		const r = await upload(gz(backup()), 'app.mihon_2026-11-09_02-00.tachibk');
		const read = r.state === 'read' ? r.id : -1;
		const form = () => {
			const f = new FormData();
			return new Request(`http://localhost/import/${read}?/import`, {
				method: 'POST',
				body: f,
				headers: { 'user-agent': TV }
			});
		};
		const answer = await one.actions.import({
			params: { id: String(read) },
			request: form()
		} as never);
		expect(answer).toMatchObject({ status: 403, data: { message: tv.TV_REFUSAL } });
		expect(b.importRow(read)!.state).toBe('read');
	});
});

describe('a book in a group', () => {
	/** Two one-offs at one source, as a backup lists them: one chapter each. */
	const pairBackup = () =>
		encodeBackup({
			manga: ['one', 'two'].map((n) => ({
				source: '88',
				url: `/g/pair-${n}`,
				title: `Paired ${n}`,
				artist: '',
				author: '',
				description: '',
				genres: [],
				status: 0,
				thumbnailUrl: '',
				dateAdded: null,
				viewer: 0,
				chapters: [
					{
						url: `/g/pair-${n}/read`,
						name: 'Chapter',
						scanlator: '',
						read: n === 'one',
						bookmark: false,
						lastPageRead: 0,
						dateFetch: 1_700_000_000_000,
						dateUpload: 1_700_000_000_000,
						number: 1,
						sourceOrder: 0
					}
				],
				categories: [],
				favorite: true,
				history: [],
				trackers: []
			})),
			categories: [],
			sources: new Map([['88', 'Pair Source']])
		});
	let group: number;

	beforeAll(async () => {
		const r = await upload(gz(pairBackup()), 'app.mihon_2026-11-10_08-00.tachibk');
		await b.startBackupImport(r.state === 'read' ? r.id : -1);
		await b.settled();
		// GROUP, after EDIT calls each a doujinshi: the group holds no key, each book its own.
		const ids = ['Paired one', 'Paired two'].map((t) => series(t)!.id);
		for (const id of ids)
			expect(saveSeries(id, { kind: { was: 'manga', to: 'doujin' } }, true)).not.toBeNull();
		group = groupIntoSeries({ seriesIds: ids, name: 'The Pair' }).seriesId;
		expect(series('The Pair')).toMatchObject({ id: group, origin_key: null });
	});

	it('is ALREADY HERE in a preview of a file that names it, its reading with it', async () => {
		const r = await upload(gz(pairBackup()), 'app.mihon_2026-11-11_08-00.tachibk');
		const p = (await b.previewImport(r.state === 'read' ? r.id : -1, true))!;
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		expect(p.preview.alreadyHere).toBe(2);
	});

	it('is kept as what IMPORT brought, on the group', async () => {
		const r = await upload(gz(pairBackup()), 'app.mihon_2026-11-12_08-00.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		await b.startBackupImport(id);
		await b.settled();
		expect(b.importRow(id)).toMatchObject({ state: 'done' });
		expect(
			db().prepare(`SELECT series_id AS s, created FROM import_series WHERE import_id = ?`).all(id)
		).toEqual([{ s: group, created: 0 }]);
		expect(series('Paired one')).toBeUndefined();
		// So the next file is the same library as that import's, both books here.
		const next = await upload(gz(pairBackup()), 'app.mihon_2026-11-13_08-00.tachibk');
		const p = (await b.previewImport(next.state === 'read' ? next.id : -1, true))!;
		expect(p.ok && p.preview.same).toMatchObject({ importId: id, fresh: 0, here: 2, gone: 0 });
	});
});
