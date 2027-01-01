/**
 * OPEN A FILE into an empty library, and UNDO (doc/LIBRARY-FILE.md, "Opening"),
 * through the upload, the run and the database: what comes in is what was
 * filled, a run cut off anywhere changes nothing, and UNDO gives back every
 * table it should and leaves the others.
 */
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import fs, {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Each case opens whole files, some of them three times.
vi.setConfig({ testTimeout: 30_000 });

const home = mkdtempSync(join(tmpdir(), 'library-open-db-'));
process.env.TSUNDOKU_HOME = home;
process.env.DATABASE_PATH = join(home, 'tsundoku.sqlite');

const { climb, closeDb, getDb } = await import('$lib/server/db');
const { coverPicturesArea, highlightsArea, importArea } = await import('$lib/server/data-dirs');
const { CHUNK_BYTES, importRow, receiveChunk } = await import('$lib/server/import/backup');
const { openDatabases, undoPath } = await import('$lib/server/library-file/databases');
const { forgetAll } = await import('$lib/server/library-file/kept');
const { cutAt, openAgain, startOpen, tidyOpens, undoOpen, undoUntil, unlock, UNDO_MS } =
	await import('$lib/server/library-file/open');
const { COVERS, pictureBytes, sampleLibrary, T0 } = await import('$lib/server/library-file/sample');
const { mirrorNamed } = await import('$lib/server/backup');
const { putPicture, sweepPictures } = await import('$lib/server/series-covers');
const { isPictureName } = await import('$lib/library/cover-pick');
const { infoOf, pointersIndexed, tablesOf } = await import('$lib/server/library-file/tables');
const { saveLibrary } = await import('$lib/server/library-file/write');
const { PUT_BACK } = await import('$lib/library-file/putback');
const { TABLES } = await import('$lib/library-file/tables');
import type { Table } from '$lib/library-file/tables';

type Db = Database.Database;
type Row = Record<string, unknown>;

afterAll(() => {
	closeDb();
	rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
	cutAt(null);
	forgetAll();
	closeDb();
	for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
	getDb();
});

const elsewhere = (): Db => {
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	return db;
};

/** A file of the sample library, saved as another install would. */
async function sampleFile(
	opts: {
		mode?: 'shown' | 'all';
		hidden?: boolean;
		password?: string;
		pictures?: boolean;
		/** Anything more the other install holds, written before it saves; `there` is its highlights folder. */
		also?: (db: Db, there: string) => void;
	} = {}
): Promise<Uint8Array> {
	const there = mkdtempSync(join(tmpdir(), 'library-open-there-'));
	try {
		const db = elsewhere();
		sampleLibrary(db, {
			hidden: opts.hidden ?? true,
			area: there,
			covers: (process.env.COVER_PICTURES_DIR = join(there, 'cover-pictures'))
		});
		opts.also?.(db, there);
		const stream = saveLibrary(db, {
			mode: opts.mode ?? 'all',
			pictures: opts.pictures ?? true,
			password: opts.password,
			rounds: 1_000,
			area: highlightsArea({ HIGHLIGHTS_DIR: there }),
			by: { app: '2.1', install: 'made-up', edition: 'web', savedAt: T0 }
		});
		return new Uint8Array(await new Response(stream).arrayBuffer());
	} finally {
		delete process.env.COVER_PICTURES_DIR;
		rmSync(there, { recursive: true, force: true });
	}
}

async function upload(bytes: Uint8Array, name = 'tsundoku-made-up-2026-03-03.tsundoku') {
	let token: string | null = null;
	for (let offset = 0; ; offset += CHUNK_BYTES) {
		const a = await receiveChunk(
			{ token, name, size: bytes.length, offset, origin: 'desktop' },
			bytes.subarray(offset, offset + CHUNK_BYTES)
		);
		if (a.state !== 'more') return a;
		token = a.token;
	}
}
async function taken(bytes: Uint8Array): Promise<number> {
	const a = await upload(bytes);
	if (a.state !== 'read') throw new Error(`not read: ${JSON.stringify(a)}`);
	return a.id;
}

async function settled(id: number) {
	for (let i = 0; i < 1_000; i++) {
		const row = importRow(id)!;
		if (row.state !== 'running' && row.state !== 'waiting') {
			// The run lets go of its row just after it closes it.
			await new Promise((r) => setTimeout(r, 5));
			return row;
		}
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error('the open did not settle');
}
async function opened(bytes: Uint8Array): Promise<number> {
	const id = await taken(bytes);
	expect(await startOpen(id)).toEqual({ started: true });
	const row = await settled(id);
	expect(row.outcome.file?.failure).toBeUndefined();
	expect(row.state).toBe('done');
	return id;
}

/** Every row of every table, by the table; what an open's own run writes left out when asked. */
function everything(db: Db, skip: string[] = []): Record<string, Row[]> {
	return Object.fromEntries(
		tablesOf(db)
			.filter((t) => !skip.includes(t))
			.map((t) => {
				const { names } = infoOf(db, t);
				return [t, db.prepare(`SELECT * FROM ${t} ORDER BY ${names.join(', ')}`).all() as Row[]];
			})
	);
}
const OWN = ['imports', 'scan_jobs'];

const filesUnder = (dir: string): string[] =>
	existsSync(dir)
		? readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((d) => d.isFile())
				.map((d) => join(d.parentPath, d.name).slice(dir.length + 1))
				.sort()
		: [];

/** A tab's clip's subtitles, by what follows its copy's id in their names. */
const SIDECARS: Record<string, string> = {
	en: 'WEBVTT\n\n00:00.000 --> 00:01.000\nOne\n',
	ja: 'WEBVTT\n\n00:00.000 --> 00:01.000\nIchi\n',
	'en.2': 'WEBVTT\n\n00:00.000 --> 00:02.000\nOne, signs\n'
};
/** Beside the sample's clip, `clips/3.mkv`, in another install's highlights folder. */
const putSidecars = (there: string) => {
	for (const [tail, text] of Object.entries(SIDECARS))
		writeFileSync(join(there, `clips/3.${tail}.vtt`), text);
};

/** A file of [records] as they are, a picture's bytes among them, as no writer of the app's would make. */
async function crafted(records: (object | Uint8Array)[]): Promise<Uint8Array> {
	const { seal } = await import('$lib/library-file/container');
	const { pack } = await import('$lib/library-file/pieces');
	async function* items() {
		for (const r of records)
			yield r instanceof Uint8Array ? { bytes: r } : { line: JSON.stringify(r) };
	}
	const parts: Uint8Array[] = [];
	for await (const p of seal(pack(items()), null)) parts.push(p.slice());
	return new Uint8Array(Buffer.concat(parts));
}

/**
 * A file the version before this one's facts had marks saved: its own code, on a
 * made-up library of one series renamed twice, one never renamed, and a show
 * named as it was grouped ('Two Tides', its first season 'Two Tides Season 1').
 */
const BEFORE_MARKS = Uint8Array.from(
	Buffer.from(
		'iVRTVU4NChoBADfaKAAb+2Z1AQAAAWaNUk1rGzEQvedXiHdKQXZWLq1BtxwKgUJa2r2VHMbW7HroriQkbYIx/u9lxZ' +
			'Y0JQm+DZqZ9zF6JxRYDLJLlI7Q6EIaqcAaDYoRFpu1gYb4XGgYYDGS49UUocFOigQPi8xDB41Mj+xu5+XtdvPJNNvm' +
			'c9M056tT5cichDM0ipSBYdEeWH2nyEndUdqFKUHjt3hXSXxP0CDnXkHUoKG0M0qG/YUXGOr6W9fJXmj4AP2yhQeNXK' +
			'hMGRbB90F8Dw3HeZ8kLlZu1WEBCp2K8/oaGiFJL/4rH2dtcgjeGntTu6tlHG/avOdHTuoHexrZXW7xVUo/Y71N1T4F' +
			'1YqrbwsNeRn5Qhrycgyj2I29KU9hVWakVZ6/PzPl4Odrn5a6JuTC5TClPbf/a1Q/K5AyOD/8dcS+1BTGkJdsGY2Bdj' +
			'wn70tcK/OOlX+EcZQcHN9P444TrHm+WCni+4xnQlft1UPaj7oqqLU5X/0B8TCv2W42KPqWQDl6L/kDxlRTVU4tRU5E',
		'base64'
	)
);

describe('a file opened into an empty library', () => {
	it('opens one saved before whose each fact is was kept, and reads its renames', async () => {
		await opened(BEFORE_MARKS);
		const { readFacts } = await import('$lib/server/series-edit');
		const facts = (title: string) =>
			readFacts(
				(getDb().prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number }).id
			);
		expect(facts('The Paper Harbour')).toMatchObject({
			names: ['Paper Harbour (Official)', 'Paper Harbour'],
			description: 'A harbour of paper.',
			set: { title: 0, names: null, description: null, status: null },
			source: { title: 'Paper Harbour (Official)' }
		});
		expect(facts('Never Renamed')).toMatchObject({ set: { title: null }, source: { title: null } });
		expect(facts('Two Tides')).toMatchObject({ set: { title: 0 }, source: { title: null } });
	});

	it('is the library that was saved, row for row, by every column the file holds', async () => {
		const bytes = await sampleFile();
		const id = await opened(bytes);

		// What the file says, filled into a database of its own by the reader alone.
		const { fillLibrary } = await import('$lib/server/library-file/fill');
		const { rootsUnder } = await import('$lib/server/library-file/roots');
		const { libraryRoot } = await import('$lib/server/import');
		const { openLibraryFile } = await import('$lib/library-file/read');
		const { fromBlob } = await import('$lib/library-file/container');
		const want = elsewhere();
		await fillLibrary(want, await openLibraryFile(fromBlob(new Blob([bytes as BlobPart]))), {
			rootFor: rootsUnder(libraryRoot()),
			// The chosen covers with them; a highlight's goes nowhere here.
			pictures: () => ({ write: () => {}, end: () => '', abort: () => {} })
		});

		let compared = 0;
		for (const [name, t] of Object.entries(TABLES) as [string, Table][]) {
			if (!('cols' in t) || name === 'settings') continue;
			const cols = Object.keys(t.cols);
			if (cols.length === 0) continue;
			const read = (db: Db) =>
				db
					.prepare(`SELECT ${cols.join(', ')} FROM ${name}`)
					.all()
					.map((r) => JSON.stringify(r))
					.sort();
			expect(read(getDb()), name).toEqual(read(want));
			compared += read(want).length;
		}
		expect(compared).toBeGreaterThan(80);
		// And what points at what: each side's rows said by what they point at.
		for (const sql of [
			`SELECT s.title, e.label, x.at, x.kind FROM reading_events x JOIN series s ON s.id = x.series_id LEFT JOIN entries e ON e.id = x.entry_id`,
			`SELECT s.title, c.name FROM collection_series x JOIN series s ON s.id = x.series_id JOIN collections c ON c.id = x.collection_id`,
			`SELECT s.title, t.namespace, t.value FROM series_tags x JOIN series s ON s.id = x.series_id JOIN tags t ON t.id = x.tag_id`,
			`SELECT e.label, t.value FROM entry_tags x JOIN entries e ON e.id = x.entry_id JOIN tags t ON t.id = x.tag_id`,
			`SELECT w.name, s.title, x.position FROM work_series x JOIN works w ON w.id = x.work_id JOIN series s ON s.id = x.series_id`,
			`SELECT s.title, e.label FROM series s JOIN entries e ON e.id = s.cover_entry`,
			`SELECT e.label, o.label AS of FROM entries e JOIN entries o ON o.id = e.edition_of`,
			`SELECT h.note, h.quote, s.title, e.label, h.state FROM highlights h LEFT JOIN series s ON s.id = h.series_id LEFT JOIN entries e ON e.id = h.entry_id`,
			`SELECT s.title, r.path FROM series s JOIN roots r ON r.id = s.root_id`
		]) {
			const read = (db: Db) =>
				db
					.prepare(sql)
					.all()
					.map((r) => JSON.stringify(r))
					.sort();
			expect(read(want).length, sql).toBeGreaterThan(0);
			expect(read(getDb()), sql).toEqual(read(want));
		}
		expect(getDb().pragma('foreign_key_check')).toEqual([]);

		const row = importRow(id)!;
		expect(row.stored).toBe('');
		expect(row.seriesDone).toBe(row.seriesTotal);
		// The copy for UNDO, and nothing else of the open.
		expect(openDatabases().map((d) => `${d.what}-${d.id}`)).toEqual([`undo-${id}`]);
		expect(readdirSync(importArea())).toEqual([`undo-${id}.sqlite`]);
		expect(getDb().prepare(`SELECT finished_at IS NOT NULL AS done FROM scan_jobs`).all()).toEqual([
			{ done: 1 }
		]);
	});

	it('names each picture by its highlight’s new id, with the bytes it had', async () => {
		// One was made here and deleted: its number is never given again.
		getDb()
			.prepare(
				`INSERT INTO highlights (id, kind, series_title, series_kind, made_at) VALUES (50, 'quote', 'x', 'novel', 1)`
			)
			.run();
		getDb().prepare(`DELETE FROM highlights`).run();
		await opened(await sampleFile());
		const rows = getDb()
			.prepare(`SELECT id, copy_path, still_path, copy_bytes FROM highlights WHERE copy_path != ''`)
			.all() as { id: number; copy_path: string; still_path: string; copy_bytes: number }[];
		expect(rows.length).toBeGreaterThan(1);
		const named = rows.flatMap((r) => [r.copy_path, r.still_path]).filter(Boolean);
		expect(filesUnder(highlightsArea().root)).toEqual([...named].sort());
		for (const r of rows) {
			expect(r.id).toBeGreaterThan(50);
			expect(r.copy_path).toMatch(new RegExp(`^(pages|clips)/${r.id}\\.`));
			const got = readFileSync(join(highlightsArea().root, r.copy_path));
			expect(got.length).toBe(r.copy_bytes);
			expect(
				Array.from({ length: 40 }, (_, seed) => pictureBytes(seed, got.length)).some((p) =>
					got.equals(Buffer.from(p))
				)
			).toBe(true);
		}
	});

	it('puts a tab’s clip’s subtitles beside its copy, named by its new id, and its UNDO takes them', async () => {
		// One was made here and deleted: the clip's number there is not its id here.
		getDb()
			.prepare(
				`INSERT INTO highlights (id, kind, series_title, series_kind, made_at) VALUES (50, 'quote', 'x', 'novel', 1)`
			)
			.run();
		getDb().prepare(`DELETE FROM highlights`).run();
		const id = await opened(await sampleFile({ also: (_, there) => putSidecars(there) }));
		const clip = getDb()
			.prepare(`SELECT id, copy_path, still_path FROM highlights WHERE kind = 'clip'`)
			.get() as { id: number; copy_path: string; still_path: string };
		expect(clip.copy_path).toBe(`clips/${clip.id}.mkv`);
		const root = highlightsArea().root;
		expect(readdirSync(join(root, 'clips')).sort()).toEqual(
			[`${clip.id}.en.2.vtt`, `${clip.id}.en.vtt`, `${clip.id}.ja.vtt`, `${clip.id}.mkv`].sort()
		);
		for (const [tail, text] of Object.entries(SIDECARS))
			expect(readFileSync(join(root, `clips/${clip.id}.${tail}.vtt`), 'utf8'), tail).toBe(text);
		// The library before the open had none: its UNDO leaves nothing of the file's.
		expect(await undoOpen(id)).toEqual({ undone: true });
		expect(filesUnder(root)).toEqual([]);
	});

	it('puts a tab’s PNG still of a clip under its new id, as a PNG, and its UNDO takes it', async () => {
		// A tab keeps a still its browser can't encode as WebP as `stills/<id>.png`.
		const png = Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			Buffer.from(pictureBytes(8, 900))
		]);
		const id = await opened(
			await sampleFile({
				also: (db, there) => {
					writeFileSync(join(there, 'stills/3.png'), png);
					db.prepare(`UPDATE highlights SET still_path = 'stills/3.png' WHERE kind = 'clip'`).run();
				}
			})
		);
		const clip = getDb()
			.prepare(`SELECT id, still_path FROM highlights WHERE kind = 'clip'`)
			.get() as { id: number; still_path: string };
		expect(clip.still_path).toBe(`stills/${clip.id}.png`);
		const root = highlightsArea().root;
		expect(readFileSync(join(root, clip.still_path))).toEqual(png);
		expect(filesUnder(root)).toContain(clip.still_path);
		expect(await undoOpen(id)).toEqual({ undone: true });
		expect(filesUnder(root)).toEqual([]);
	});

	describe('a clip’s subtitles from a file no writer of the app’s made', () => {
		const vtt = (text: string) => Buffer.from(`WEBVTT\n\n00:00.000 --> 00:01.000\n${text}\n`);
		const copy = Buffer.from('a clip');
		/** A file of one clip, its copy whole or not, and a subtitle of each of [langs]. */
		async function clipFile(langs: string[], whole = true) {
			const { FORMAT, noCounts } = await import('$lib/library-file/records');
			return crafted([
				{
					t: 'library',
					format: FORMAT,
					app: '2.1',
					install: 'made-up',
					edition: 'web',
					savedAt: T0
				},
				{ t: 'series', title: 'Harbour of Glass', kind: 'anime' },
				{ t: 'highlight', kind: 'clip', seriesKind: 'anime', madeAt: T0 },
				{ t: 'picture', what: 'copy', type: 'mkv' },
				copy,
				{ t: 'picture-end', bytes: copy.length, whole },
				...langs.flatMap((lang) => [
					{ t: 'picture', what: 'subtitle', type: 'vtt', lang },
					vtt(lang),
					{ t: 'picture-end', bytes: vtt(lang).length, whole: true }
				]),
				{
					t: 'end',
					...noCounts(),
					series: 1,
					highlights: 1,
					pictures: langs.length + (whole ? 1 : 0),
					missingPictures: whole ? 0 : 1,
					pictureBytes: (whole ? copy.length : 0) + langs.reduce((a, l) => a + vtt(l).length, 0)
				}
			]);
		}
		const clipId = () =>
			getDb().prepare(`SELECT id FROM highlights WHERE kind = 'clip'`).pluck().get() as number;

		it('names one from its language made safe, whatever the file says it is', async () => {
			await opened(await clipFile(['../x', '', 'en.us', '..']));
			const id = clipId();
			const root = highlightsArea().root;
			const names: [string, string][] = [
				['../x', '_x'],
				['', 'und'],
				['en.us', 'enus'],
				['..', '(untitled)']
			];
			expect(filesUnder(root)).toEqual(
				[`clips/${id}.mkv`, ...names.map(([, n]) => `clips/${id}.${n}.vtt`)].sort()
			);
			for (const [lang, name] of names)
				expect(readFileSync(join(root, `clips/${id}.${name}.vtt`)), lang).toEqual(vtt(lang));
			// Nothing beside the highlights' folder.
			expect(readdirSync(join(root, '..')).filter((n) => n.endsWith('.vtt'))).toEqual([]);
		});

		it('passes over one whose copy didn’t come whole: no row would name it', async () => {
			await opened(await clipFile(['en'], false));
			expect(getDb().prepare(`SELECT copy_path FROM highlights`).pluck().all()).toEqual(['']);
			expect(filesUnder(highlightsArea().root)).toEqual([]);
		});
	});

	const pictures = () => filesUnder(coverPicturesArea()).filter((f) => isPictureName(f));
	const chosen = () =>
		(
			getDb()
				.prepare(
					`SELECT title AS t, cover_picture AS p, cover_cut AS c, cover_from AS f, cover_set_at AS at FROM series WHERE cover_picture != ''
					UNION ALL SELECT label, cover_picture, cover_cut, cover_from, cover_set_at FROM entries WHERE cover_picture != '' ORDER BY t, at`
				)
				.all() as { t: string; p: string }[]
		).map((r) => ({ ...r }));

	it('brings a reader’s own pictures, named by their bytes, and UNDO names none of them', async () => {
		const id = await opened(await sampleFile());
		// The shown series' and the hidden one's entry share one.
		expect(pictures()).toHaveLength(3);
		expect(chosen()).toHaveLength(4);
		for (const { p } of chosen()) expect(pictures()).toContain(p);
		expect(chosen()).toContainEqual({
			t: 'Salt Road',
			p: expect.any(String),
			c: 0.75,
			f: 'web:pictures.example',
			at: T0 + 18
		});
		expect(await undoOpen(id)).toEqual({ undone: true });
		expect(chosen()).toEqual([]);
	});

	it('is automatic where the file was saved or opened without its pictures', async () => {
		const bare = await opened(await sampleFile({ pictures: false }));
		expect(chosen()).toEqual([]);
		// Nothing is said of what there was.
		const marks = `SELECT COUNT(*) AS n FROM series WHERE cover_from != '' OR (cover_set_at IS NOT NULL AND cover_page IS NULL)`;
		expect(getDb().prepare(marks).get()).toEqual({ n: 0 });
		await undoOpen(bare);
		const id = await taken(await sampleFile());
		await startOpen(id, { pictures: false });
		await settled(id);
		expect(chosen()).toEqual([]);
		expect(getDb().prepare(marks).get()).toEqual({ n: 0 });
		expect(pictures()).toEqual([]);
	});

	it('leaves a picture that was here already where it is, whatever becomes of the open', async () => {
		const file = await sampleFile();
		const name = putPicture(COVERS.series);
		const id = await taken(file);
		cutAt((at) => {
			if (at === 'committing') throw new Error('cut');
		});
		await startOpen(id);
		await settled(id);
		cutAt(null);
		expect(pictures()).toEqual([name]);
	});

	it('brings them where the covers and the highlights are on two disks, and leaves none waiting', async () => {
		const file = await sampleFile();
		const highlights = highlightsArea().root;
		const covers = coverPicturesArea();
		const on = (path: unknown) => [highlights, covers].find((d) => `${path}`.startsWith(`${d}/`));
		const { renameSync } = fs;
		let within = 0;
		// What the system answers for a rename from one disk to another.
		fs.renameSync = (from, to) => {
			if (on(from) !== on(to))
				throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
			if (on(to) === covers && !`${from}`.endsWith('.partial')) within++;
			renameSync(from, to);
		};
		syncBuiltinESMExports();
		try {
			await opened(file);
		} finally {
			fs.renameSync = renameSync;
			syncBuiltinESMExports();
		}
		expect(within).toBe(3);
		expect(pictures()).toHaveLength(3);
		for (const { p } of chosen()) expect(pictures()).toContain(p);
		expect(readdirSync(covers).filter((n) => n.startsWith('.opening'))).toEqual([]);
		expect(readdirSync(highlights).filter((n) => n.startsWith('.opening'))).toEqual([]);
	});

	it('takes no id that was given here, or by an open undone since', async () => {
		const top = () =>
			getDb()
				.prepare(
					`SELECT (SELECT MAX(id) FROM series) AS s, (SELECT MAX(id) FROM entries) AS e,
					(SELECT MIN(id) FROM series) AS fs, (SELECT MIN(id) FROM entries) AS fe`
				)
				.get() as { s: number; e: number; fs: number; fe: number };
		const bytes = await sampleFile();
		const first = await opened(bytes);
		const one = top();
		expect(await undoOpen(first)).toEqual({ undone: true });
		await opened(bytes);
		const two = top();
		expect(two.fs).toBeGreaterThan(one.s);
		expect(two.fe).toBeGreaterThan(one.e);
	});

	it('lifts what was deleted here, and only at its own source', async () => {
		const bytes = await sampleFile();
		const there = elsewhere();
		sampleLibrary(there, { hidden: false });
		const { key, url } = there
			.prepare(
				`SELECT s.origin_key AS key, e.source_url AS url FROM series s JOIN entries e ON e.series_id = s.id
				WHERE s.origin_key LIKE 'mihon:%' AND e.source_url != '' LIMIT 1`
			)
			.get() as { key: string; url: string };
		const bury = getDb().prepare(
			`INSERT INTO tombstones (key, scope, deleted_at) VALUES (?, ?, 1)`
		);
		bury.run(key, '');
		bury.run(url, key.split(':').slice(0, 2).join(':'));
		bury.run(url, 'mihon:31337');
		await opened(bytes);
		expect(getDb().prepare(`SELECT key, scope FROM tombstones`).all()).toEqual([
			{ key: url, scope: 'mihon:31337' }
		]);
	});

	it('leaves the pictures in the file when asked', async () => {
		const id = await taken(await sampleFile());
		await startOpen(id, { pictures: false });
		expect((await settled(id)).state).toBe('done');
		expect(filesUnder(highlightsArea().root)).toEqual([]);
		const n = getDb()
			.prepare(`SELECT COUNT(*) AS n, SUM(copy_path != '') AS kept FROM highlights`)
			.get();
		expect(n).toMatchObject({ kept: 0 });
	});

	it('is opened once, however often it is pressed', async () => {
		const id = await taken(await sampleFile());
		const presses = await Promise.all([startOpen(id), startOpen(id)]);
		expect(presses).toEqual([{ started: true }, { started: false, why: 'not-waiting' }]);
		await settled(id);
		expect(await startOpen(id)).toEqual({ started: false, why: 'not-waiting' });
	});
});

describe('a locked file', () => {
	it('says only its size until its password is right, and the password is kept nowhere', async () => {
		const id = await taken(await sampleFile({ password: 'a made-up password' }));
		const row = importRow(id)!;
		expect(row).toMatchObject({ state: 'read', madeAt: null, seriesTotal: 0 });
		expect(row.outcome).toEqual({ file: { locked: true } });
		expect(await unlock(id, null)).toEqual({ ok: false, why: 'locked' });
		expect(await unlock(id, 'another')).toEqual({ ok: false, why: 'wrong' });
		expect(await startOpen(id)).toEqual({ started: false, why: 'locked' });
		expect((await unlock(id, 'a made-up password')).ok).toBe(true);
		expect((await unlock(id, null)).ok).toBe(true);
		// As after a restart: asked again.
		forgetAll();
		expect(await unlock(id, null)).toEqual({ ok: false, why: 'locked' });
		await unlock(id, 'a made-up password');
		await startOpen(id);
		expect((await settled(id)).state).toBe('done');
		getDb().pragma('wal_checkpoint(TRUNCATE)');
		for (const f of [process.env.DATABASE_PATH!, undoPath(id)])
			expect(readFileSync(f).includes('a made-up password')).toBe(false);
	});
});

describe('a process killed', () => {
	/** Another process on the same data folder, which opens the file and kills itself at a step. */
	function killedAt(id: number, step: string) {
		const script = `
			const { cutAt, startOpen, unlock } = await import('./src/lib/server/library-file/open.ts');
			cutAt((at) => { if (at === ${JSON.stringify(step)}) { console.log('at ' + at); process.kill(process.pid, 'SIGKILL'); } });
			await unlock(${id}, null);
			await startOpen(${id});
			await new Promise((r) => setTimeout(r, 20_000));`;
		return spawnSync(
			process.execPath,
			['--experimental-strip-types', '--input-type=module', '-e', script],
			{ encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } }
		);
	}

	it.each(['filled', 'committing'])(
		'at “%s” leaves the library as it was',
		async (step) => {
			const first = await opened(await sampleFile());
			expect(await undoOpen(first)).toEqual({ undone: true });
			const again = await opened(await sampleFile({ hidden: false }));
			// An empty library with an open before it, whose copy must outlive the crash.
			getDb().exec(`DELETE FROM series; DELETE FROM highlights;`);
			rmSync(highlightsArea().root, { recursive: true, force: true });
			// A clip's subtitles with it, named by an id never given once it dies.
			const id = await taken(await sampleFile({ also: (_, there) => putSidecars(there) }));
			const before = everything(getDb(), OWN);
			closeDb();

			const died = killedAt(id, step);
			expect(died.signal, died.stderr).toBe('SIGKILL');
			expect(died.stdout).toContain(`at ${step}`);
			// It had really begun.
			expect(existsSync(join(importArea(), `open-${id}.sqlite`))).toBe(true);
			expect(existsSync(undoPath(id))).toBe(true);
			const waiting = join(coverPicturesArea(), `.opening-${id}`);
			expect(existsSync(waiting)).toBe(true);
			// It is not the sweep's to take, nor one the nightly copy reads.
			sweepPictures();
			mirrorNamed(
				coverPicturesArea(),
				join(home, 'mirror'),
				new Set(readdirSync(waiting).map((n) => `.opening-${id}/${n}`))
			);
			expect(filesUnder(join(home, 'mirror'))).toEqual([]);
			expect(existsSync(waiting)).toBe(true);

			tidyOpens();
			expect(existsSync(waiting)).toBe(false);
			expect(importRow(id)!.state).toBe('failed');
			expect(importRow(id)!.outcome.file?.progress?.all[1]).toBeGreaterThan(0);
			expect(everything(getDb(), OWN)).toEqual(before);
			expect(openDatabases().map((d) => `${d.what}-${d.id}`)).toEqual([`undo-${again}`]);
			expect(filesUnder(highlightsArea().root)).toEqual([]);
			expect(openAgain(id)).not.toBeNull();
		},
		60_000
	);
});

describe('cut off', () => {
	/** The library before, everything but the open's own row and job. */
	async function cutOff(step: string) {
		const id = await taken(await sampleFile());
		const before = everything(getDb(), OWN);
		let reached = 0;
		cutAt((at) => {
			if (at !== step) return;
			reached++;
			throw Object.assign(new Error('cut'), step === 'filled' ? { code: 'ENOSPC' } : {});
		});
		await startOpen(id);
		const row = await settled(id);
		cutAt(null);
		expect(reached).toBe(1);
		expect(row.state).toBe('failed');
		expect(everything(getDb(), OWN)).toEqual(before);
		expect(openDatabases()).toEqual([]);
		expect(filesUnder(highlightsArea().root)).toEqual([]);
		expect(filesUnder(coverPicturesArea())).toEqual([]);
		return row;
	}
	it.each(['copied', 'committing'])(
		'at “%s” it changes nothing and leaves nothing',
		async (step) => {
			expect((await cutOff(step)).outcome.file?.failure).toBe('error');
		}
	);
	it('says there was no room when there was none', async () => {
		expect((await cutOff('filled')).outcome.file?.failure).toBe('no-room');
	});

	it('can be opened again from its file, for a day', async () => {
		const row = await cutOff('copied');
		const next = openAgain(row.id)!;
		expect(importRow(row.id)).toMatchObject({ stored: '', state: 'failed' });
		expect(importRow(row.id)!.outcome.file?.seen).toBe(true);
		expect(openAgain(row.id)).toBeNull();
		await startOpen(next);
		expect((await settled(next)).state).toBe('done');

		const other = await taken(await sampleFile());
		cutAt(() => {
			throw new Error('cut');
		});
		await startOpen(other);
		const failed = await settled(other);
		cutAt(null);
		expect(failed.state).toBe('failed');
		tidyOpens(failed.finishedAt! + 23 * 3_600_000);
		expect(existsSync(importRow(other)!.stored)).toBe(true);
		tidyOpens(failed.finishedAt! + 25 * 3_600_000);
		expect(importRow(other)!.stored).toBe('');
		expect(readdirSync(importArea()).filter((n) => n.startsWith(`${other}-`))).toEqual([]);
	});
});

describe('UNDO', () => {
	it('says for every table whether it goes back', () => {
		expect(Object.keys(PUT_BACK).sort()).toEqual(tablesOf(getDb()));
	});

	it('gives the empty library back, and keeps what was installed and signed in since', async () => {
		const before = everything(getDb(), OWN);
		const id = await opened(await sampleFile());
		const db = getDb();
		const since = Date.now() + 1;
		const first = db.prepare(`SELECT id FROM series WHERE in_library = 1 LIMIT 1`).get() as {
			id: number;
		};
		db.prepare(`UPDATE series SET rating = 9, title = 'Renamed' WHERE id = ?`).run(first.id);
		db.prepare(`INSERT INTO collections (name, position) VALUES ('Made since', 9)`).run();
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES ('since.pkg', 'Since', 'manga', 1, '1', '1', 'h', 1, 1)`
		).run();
		db.prepare(
			`INSERT INTO tracker_accounts (service, user_id, user_name, access_token, signed_in_at) VALUES ('anilist', '1', 'me', 't', 1)`
		).run();
		db.prepare(
			`INSERT INTO tracker_sends (series_id, service, progress, wanted_at) VALUES (?, 'anilist', 4, ?)`
		).run(first.id, since);
		db.prepare(`INSERT INTO settings (key, value) VALUES ('tmdb_key', 'secret')`).run();
		const stays = everything(db);

		expect(await undoOpen(id)).toEqual({ undone: true });
		const after = everything(db);
		let compared = 0;
		for (const [table, way] of Object.entries(PUT_BACK)) {
			if (OWN.includes(table)) continue;
			if (way === 'stay') {
				const hangs = infoOf(db, table).names.some((n) => n === 'series_id' || n === 'entry_id');
				if (!hangs) expect(after[table], table).toEqual(stays[table]);
			} else if (table === 'settings')
				expect(after.settings).toEqual([...before.settings, { key: 'tmdb_key', value: 'secret' }]);
			else expect(after[table], table).toEqual(before[table]);
			compared += stays[table].length;
		}
		expect(compared).toBeGreaterThan(100);
		expect(after.engine_extensions).toHaveLength(1);
		expect(after.tracker_accounts).toHaveLength(1);
		expect(after.engine_repos.length).toBeGreaterThan(0);
		expect(db.pragma('foreign_key_check')).toEqual([]);
		expect(filesUnder(highlightsArea().root)).toEqual([]);
		expect(openDatabases()).toEqual([]);

		expect(importRow(id)!.outcome.file?.undone).toBeGreaterThan(0);
		expect(await undoOpen(id)).toEqual({ undone: false, why: 'gone' });
	});

	it('makes a library in use equal to its copy, whatever was done since', async () => {
		const { seedSample } = await import('$lib/server/fixtures');
		const { attached } = await import('$lib/server/library-file/databases');
		const { copyInto } = await import('$lib/server/backup');
		const { putBack } = await import('$lib/server/library-file/putback');
		const db = getDb();
		seedSample(db);
		sampleLibrary(db, { hidden: true });
		db.prepare(
			`INSERT INTO settings (key, value) VALUES ('reveal_key', 'k') ON CONFLICT DO NOTHING`
		).run();
		const send = (id: number, at: number) =>
			db
				.prepare(
					`INSERT OR REPLACE INTO tracker_sends (series_id, service, progress, wanted_at) VALUES (?, 'mal', 4, ?)`
				)
				.run(id, at);
		mkdirSync(importArea(), { recursive: true });
		const path = undoPath(1);
		copyInto(db, path);
		const before = everything(db);
		const ids = (sql: string) => (db.prepare(sql).all() as { id: number }[]).map((r) => r.id);
		const all = ids(
			`SELECT id FROM series WHERE in_library = 1 AND reserve_at IS NULL ORDER BY id`
		);

		// One deleted whose id and key another takes, two whose keys change hands,
		// two shelves that swap names, an entry gone and one added, a reading, a tag.
		const [a, b, c] = ids(
			`SELECT id FROM series WHERE origin_key IS NOT NULL AND in_library = 1 ORDER BY id LIMIT 3`
		);
		const key = (id: number) =>
			(db.prepare(`SELECT origin_key AS k FROM series WHERE id = ?`).get(id) as { k: string }).k;
		const [ka, kb, kc] = [a, b, c].map(key);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(a);
		db.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at, origin_key) SELECT ?, MIN(id), 'Another', 'manga', 5, ? FROM roots`
		).run(a, ka);
		db.prepare(`UPDATE series SET origin_key = NULL WHERE id IN (?, ?)`).run(b, c);
		db.prepare(`UPDATE series SET origin_key = ?, rating = 3 WHERE id = ?`).run(kc, b);
		db.prepare(`UPDATE series SET origin_key = ?, title = 'Renamed' WHERE id = ?`).run(kb, c);
		const shelves = db.prepare(`SELECT id, name FROM collections ORDER BY id LIMIT 2`).all() as {
			id: number;
			name: string;
		}[];
		expect(shelves).toHaveLength(2);
		db.prepare(`UPDATE collections SET name = 'x' WHERE id = ?`).run(shelves[0].id);
		db.prepare(`UPDATE collections SET name = ? WHERE id = ?`).run(shelves[0].name, shelves[1].id);
		db.prepare(`UPDATE collections SET name = ? WHERE id = ?`).run(shelves[1].name, shelves[0].id);
		db.exec(`DELETE FROM entries WHERE id IN (SELECT MAX(id) FROM entries GROUP BY series_id LIMIT 4);
			UPDATE entries SET read_at = 99, last_position = 7 WHERE id IN (SELECT id FROM entries LIMIT 9);
			DELETE FROM reading_events WHERE id % 3 = 0; DELETE FROM tags WHERE id % 2 = 0;
			DELETE FROM works; UPDATE highlights SET note = 'since'; DELETE FROM highlights WHERE id % 2 = 0;
			UPDATE series SET hidden = 1 - hidden WHERE id % 5 = 0; DELETE FROM person_favourites;`);
		db.prepare(`INSERT INTO reading_events (at, series_id, kind) VALUES (5, ?, 'open')`).run(
			all.at(-1)
		);
		db.prepare(`UPDATE settings SET value = 'changed' WHERE key = 'reveal_key'`).run();
		// Waiting to be told to a service: one from before the open, one made since of
		// a reading that is about to be gone.
		const [kept, gone] = all.slice(-2);
		db.exec(`DELETE FROM tracker_sends`);
		send(kept, 1_000);
		send(gone, 1_001);
		expect(everything(db)).not.toEqual(before);

		attached(db, path, 'kept', () =>
			db.transaction(() => pointersIndexed(db, () => putBack(db, 1_000))).immediate()
		);
		const after = everything(db);
		for (const [table, way] of Object.entries(PUT_BACK))
			if (way === 'back' && table !== 'settings')
				expect(after[table], table).toEqual(before[table]);
		expect(after.settings).toContainEqual({ key: 'reveal_key', value: 'changed' });
		expect(after.tracker_sends.map((s) => s.series_id)).toEqual([kept]);
		expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'pointer_%'`).all()).toEqual(
			[]
		);
		expect(db.pragma('foreign_key_check')).toEqual([]);
	});

	it('leaves a thumbnail’s stamp as it is now, beside the live key and file', async () => {
		const { seedSample } = await import('$lib/server/fixtures');
		const { attached } = await import('$lib/server/library-file/databases');
		const { copyInto } = await import('$lib/server/backup');
		const { putBack } = await import('$lib/server/library-file/putback');
		const db = getDb();
		seedSample(db);
		const id = (
			db.prepare(`SELECT id FROM series WHERE in_library = 1 ORDER BY id LIMIT 1`).get() as {
				id: number;
			}
		).id;
		const cover = (key: string, at: number) =>
			db
				.prepare(`UPDATE series SET cover_key = ?, cover_file_key = ?, cover_at = ? WHERE id = ?`)
				.run(key, key, at, id);
		const thumbnail = () =>
			db
				.prepare(
					`SELECT cover_key AS key, cover_file_key AS stamp, cover_at AS at FROM series WHERE id = ?`
				)
				.get(id);
		cover('url:https://pictures.example/before.jpg', 1);
		const rating = () => db.prepare(`SELECT rating FROM series WHERE id = ?`).pluck().get(id);
		const was = rating();
		mkdirSync(importArea(), { recursive: true });
		const path = undoPath(1);
		copyInto(db, path);
		// Made again since the copy: the file under the id is the new key's picture.
		cover('url:https://pictures.example/since.jpg', 2);
		db.prepare(`UPDATE series SET rating = ? WHERE id = ?`).run(was === 9 ? 8 : 9, id);
		attached(db, path, 'kept', () =>
			db.transaction(() => pointersIndexed(db, () => putBack(db, 1_000))).immediate()
		);
		// The row went back to the copy, but for what is true of this disk now.
		expect(rating()).toBe(was);
		expect(thumbnail()).toEqual({
			key: 'url:https://pictures.example/since.jpg',
			stamp: 'url:https://pictures.example/since.jpg',
			at: 2
		});
	});

	it('is there for seven days and no longer', async () => {
		const id = await opened(await sampleFile());
		const at = importRow(id)!.finishedAt!;
		tidyOpens(at + UNDO_MS - 1);
		expect(undoUntil(id, at + UNDO_MS - 1)).toBe(at + UNDO_MS);
		expect(undoUntil(id, at + UNDO_MS)).toBeNull();
		expect(await undoOpen(id, at + UNDO_MS)).toEqual({ undone: false, why: 'gone' });
		tidyOpens(at + UNDO_MS);
		expect(openDatabases()).toEqual([]);
		expect(undoUntil(id, at + 1)).toBeNull();
	});

	it('climbs a copy an older tsundoku made', async () => {
		const id = await opened(await sampleFile());
		const copy = new Database(undoPath(id));
		let rung = copy.pragma('user_version', { simple: true }) as number;
		copy.close();
		// The last rung where a table that goes back still lacked a column of today's.
		const going = Object.entries(PUT_BACK).flatMap(([t, way]) => (way === 'back' ? [t] : []));
		const columns = (db: Db) =>
			going.map((t) => (db.pragma(`table_info(${t})`) as unknown[]).length).join();
		let old: Db;
		do {
			old = new Database(':memory:');
			climb(old, --rung);
		} while (columns(old) === columns(getDb()));
		expect(rung).toBeGreaterThan(0);
		rmSync(undoPath(id));
		old.exec(`VACUUM INTO '${undoPath(id)}'`);
		old.close();
		expect(await undoOpen(id)).toEqual({ undone: true });
		expect(getDb().prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 0 });
	});

	it('crosses a crash as the open does', async () => {
		const id = await opened(await sampleFile());
		const before = everything(getDb(), OWN);
		cutAt((at) => {
			if (at === 'undoing') throw new Error('cut');
		});
		expect(await undoOpen(id)).toEqual({ undone: false, why: 'error' });
		cutAt(null);
		expect(everything(getDb(), OWN)).toEqual(before);
		expect(undoUntil(id)).not.toBeNull();
		expect(await undoOpen(id)).toEqual({ undone: true });
	});

	it('keeps the last one’s copy through an open that fails', async () => {
		const id = await opened(await sampleFile());
		const next = await taken(await sampleFile());
		cutAt(() => {
			throw new Error('cut');
		});
		await startOpen(next);
		expect((await settled(next)).state).toBe('failed');
		cutAt(null);
		expect(undoUntil(id)).not.toBeNull();
		expect(await undoOpen(id)).toEqual({ undone: true });
	});
});

describe('with reveal off', () => {
	/** Every answer a page is given about one file, from its preview to UNDO's sheet. */
	async function answers(bytes: Uint8Array, reveal: boolean) {
		closeDb();
		forgetAll();
		for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
		const told = await import('$lib/server/library-file/opened');
		const { importLog, lastImport, tickingImport } = await import('$lib/server/import/log');
		const { currentScan } = await import('$lib/server/library');
		const { startFacts } = await import('$lib/server/start');
		const progress: unknown[] = [];
		const id = await taken(bytes);
		const open = await unlock(id, null);
		if (!open.ok) throw new Error('not unlocked');
		const preview = told.filePreview(importRow(id)!, open.holds, reveal);
		cutAt((at) => {
			if (at !== 'copied' && at !== 'filled') return;
			progress.push(told.fileProgress(importRow(id)!, reveal), importLog(reveal), {
				...currentScan()!,
				startedAt: 0
			});
		});
		await startOpen(id);
		await settled(id);
		cutAt(null);
		const row = importRow(id)!;
		const all = {
			preview,
			progress,
			result: told.fileResult(row, reveal),
			log: importLog(reveal),
			last: lastImport(reveal),
			ticked: tickingImport(reveal),
			// The app lists every repository added, whatever reveal is (EXTENSIONS), so
			// GET STARTED's count of them is the library's and not the file's.
			start: { ...startFacts(reveal), repositories: 0 },
			sheet: told.undoSheet(id, reveal)
		};
		expect(await undoOpen(id)).toEqual({ undone: true });
		const undone = told.fileResult(importRow(id)!, reveal);
		// What may differ: the file's own size, and when things were.
		const text = JSON.stringify({ ...all, undone }, (key, v: unknown) =>
			['at', 'until', 'took', 'to', 'startedAt', 'finishedAt', 'undo'].includes(key) &&
			typeof v === 'number'
				? 0
				: key === 'free'
					? 'WHAT THE DISK HAS'
					: key === 'bytes' && v === bytes.length
						? 'SIZE'
						: v
		);
		return { all, text };
	}

	it('every answer about a file is the one the same file without its hidden series gets', async () => {
		const with_ = await sampleFile({ mode: 'all', hidden: true });
		const shown = await sampleFile({ mode: 'shown', hidden: true });
		const off = await answers(with_, false);
		const never = await answers(shown, false);
		// The parsed answers, so a red names the field.
		expect(JSON.parse(off.text)).toEqual(JSON.parse(never.text));
		expect(off.text).toBe(never.text);
		expect(off.text).not.toMatch(/qzv/i);
		// They can differ: with reveal on they do, in every one of them.
		const on = await answers(with_, true);
		for (const key of [
			'preview',
			'progress',
			'result',
			'log',
			'last',
			'ticked',
			'start',
			'sheet'
		] as const)
			expect(JSON.stringify(on.all[key]), key).not.toBe(JSON.stringify(off.all[key]));
		expect(on.text).toMatch(/Qzvplant/);
	});

	it('the row itself would tell, which is why no page is handed it', async () => {
		const id = await opened(await sampleFile());
		expect(JSON.stringify(importRow(id)!.outcome)).toMatch(/Qzvplant/);
		expect(importRow(id)!.seriesTotal).toBe(importRow(id)!.outcome.file!.progress!.shown[1]);
	});
});

describe('what is left to do', () => {
	it('is asked of the library each time, and ticks wherever it was done', async () => {
		const told = await import('$lib/server/library-file/opened');
		const id = await opened(await sampleFile({ hidden: false }));
		const left = () => told.fileResult(importRow(id)!, false);
		const row = <W extends string>(what: W) => left().entry.left.find((r) => r.what === what)!;
		const db = getDb();
		expect(row('repositories').done).toBe(true);
		expect(row('settings')).toMatchObject({ done: true });
		expect(row('extensions').done).toBe(false);
		expect(row('server').done).toBe(false);
		const before = left().standing;

		const sources = new Set(
			(
				db
					.prepare(
						`SELECT origin_key AS k FROM series UNION SELECT origin_key FROM series_season_facts
					UNION SELECT origin_key FROM entry_origins`
					)
					.all() as { k: string | null }[]
			).flatMap((r) => /^(?:mihon|aniyomi):(\d+):/.exec(r.k ?? '')?.[1] ?? [])
		);
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES ('some.pkg', 'Some', 'manga', 1, '1', '1', 'h', 1, 1)`
		).run();
		for (const s of sources)
			db.prepare(
				`INSERT INTO engine_sources (id, pkg, name, lang) VALUES (?, 'some.pkg', 'S', 'en')`
			).run(s);
		for (const p of db
			.prepare(
				`SELECT DISTINCT substr(origin_key, 10, instr(substr(origin_key, 10), ':') - 1) AS id FROM series WHERE origin_key LIKE 'lnreader:%'`
			)
			.all() as { id: string }[])
			db.prepare(
				`INSERT INTO novel_plugins (id, name, version, hash, installed_at, updated_at) VALUES (?, 'P', '1', 'h', 1, 1)`
			).run(p.id);
		expect(row('extensions').done).toBe(true);
		expect(left().standing.extension).toBe(0);
		expect(left().standing.now).toBeGreaterThan(before.now);

		const server = row('server') as { address: string };
		db.prepare(
			`INSERT INTO opds_servers (name, catalog, version, added_at) VALUES ('Mine', ?, '1.2', 1)`
		).run(server.address);
		expect(row('server').done).toBe(true);

		db.exec(`DELETE FROM engine_repos`);
		expect(row('repositories').done).toBe(false);
	});

	it('has no row for what only a hidden series needs, hidden before or since', async () => {
		const told = await import('$lib/server/library-file/opened');
		const id = await opened(await sampleFile({ hidden: false }));
		const names = () => told.fileResult(importRow(id)!, false).entry.left.map((r) => r.what);
		expect(names()).toContain('server');
		getDb().exec(`UPDATE series SET hidden = 1 WHERE origin_key LIKE 'opds:%'`);
		expect(names()).not.toContain('server');
		expect(told.fileResult(importRow(id)!, true).entry.left.map((r) => r.what)).toContain('server');
	});
});

/**
 * A tracker the file names is one to sign in to later where this install can
 * sign in at all (doc/TRACKING.md, "In the web edition"): with its own app, or
 * with the web build's public one at this server's origin, which in the web
 * edition's server worker is the tab's `location`. Elsewhere it is not yet.
 */
describe('a tracker the file names', () => {
	const WEB = 'https://tsundoku.lt';
	const OWN = ['ANILIST_CLIENT_ID', 'ANILIST_CLIENT_SECRET', 'MAL_CLIENT_ID', 'MAL_CLIENT_SECRET'];
	const saved = Object.fromEntries(OWN.map((k) => [k, process.env[k]]));
	let tr: typeof import('$lib/server/tracking');
	beforeEach(async () => {
		tr = await import('$lib/server/tracking');
		for (const k of OWN) delete process.env[k];
		tr.setTrackerApps(null);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		tr.setTrackerApps(null);
		for (const k of OWN)
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
	});

	/** The sample's AniList account, and a MyAnimeList one beside it. */
	let bytes: Uint8Array | null = null;
	const bothTrackers = async () =>
		(bytes ??= await sampleFile({
			hidden: false,
			also: (db) =>
				db
					.prepare(
						`INSERT INTO tracker_accounts (service, user_id, user_name, access_token, refresh_token, signed_in_at)
						VALUES ('mal', 'made-up-mal-user', 'made-up-reader', 'made-up-access', 'made-up-refresh', ?)`
					)
					.run(T0)
		}));

	/** Which trackers the preview and the open's result call later, and which not yet. */
	async function told() {
		const said = await import('$lib/server/library-file/opened');
		const id = await taken(await bothTrackers());
		const open = await unlock(id, null);
		if (!open.ok) throw new Error('not unlocked');
		const preview = said.filePreview(importRow(id)!, open.holds, true);
		expect(await startOpen(id)).toEqual({ started: true });
		await settled(id);
		const result = said.fileResult(importRow(id)!, true);
		const names = (rows: { what: string; name?: string }[]) =>
			rows
				.filter((r) => r.what === 'tracker')
				.map((r) => r.name)
				.sort();
		return {
			later: names(preview.signIns.filter((r) => r.later)),
			notLater: names(preview.signIns.filter((r) => !r.later)),
			left: names(result.entry.left),
			notYet: names(result.notYet)
		};
	}

	it('is not yet anywhere when the install has no app and the build none', async () => {
		expect(await told()).toEqual({
			later: [],
			notLater: ['AniList', 'MyAnimeList'],
			left: [],
			notYet: ['AniList', 'MyAnimeList']
		});
	});

	it('is later for a public id the build has for any origin, and not for another origin’s', async () => {
		tr.setTrackerApps({ anilist: `${WEB}=plant-al`, mal: 'plant-mal' });
		expect(await told()).toEqual({
			later: ['MyAnimeList'],
			notLater: ['AniList'],
			left: ['MyAnimeList'],
			notYet: ['AniList']
		});
	});

	it('is later for the build’s public ids at the server worker’s own origin', async () => {
		tr.setTrackerApps({ anilist: `${WEB}=plant-al`, mal: 'plant-mal' });
		vi.stubGlobal('location', { origin: WEB });
		expect(await told()).toEqual({
			later: ['AniList', 'MyAnimeList'],
			notLater: [],
			left: ['AniList', 'MyAnimeList'],
			notYet: []
		});
	});

	it('does not borrow a public id paired with another origin than the tab’s', async () => {
		tr.setTrackerApps({ anilist: 'https://local.tsundoku.invalid=plant-al-local' });
		vi.stubGlobal('location', { origin: WEB });
		expect(await told()).toEqual({
			later: [],
			notLater: ['AniList', 'MyAnimeList'],
			left: [],
			notYet: ['AniList', 'MyAnimeList']
		});
	});

	it('is later with the install’s own app, with no public id at all', async () => {
		process.env.MAL_CLIENT_ID = 'plant-own-mal';
		process.env.MAL_CLIENT_SECRET = 'plant-own-secret';
		expect(await told()).toEqual({
			later: ['MyAnimeList'],
			notLater: ['AniList'],
			left: ['MyAnimeList'],
			notYet: ['AniList']
		});
	});
});
