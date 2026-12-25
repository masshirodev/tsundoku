import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Msg } from './helpers/protobuf-writer';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { runImport } = await import('$lib/server/import');
const { ROWS_IN_SQL, familyBounds } = await import('$lib/server/import/fold');
const { readFacts, saveSeries } = await import('$lib/server/series-edit');
const { openedWith } = await import('$lib/library/series-edit');
/** A new title, as the edit page saves one. */
const renameSeries = (id: number, to: string) =>
	saveSeries(id, { title: { was: openedWith(readFacts(id)!, 'title'), to } }, true);
const { ASURA, backup, cbz, comicInfo, writeMihonFolder } = await import('./helpers/mihon-fixture');

/**
 * A download imported by its folder before a backup knew the manga, then
 * seen again once one does (src/lib/server/import/fold.ts).
 */
const library = mkdtempSync(join(tmpdir(), 'tsundoku-fold-'));
const root = writeMihonFolder(join(library, 'devices', 'tsundoku'));
process.env.LIBRARY_ROOT = library;

// A second download the first backup doesn't know.
const twinDir = join(root, 'downloads', 'Asura Scans (EN)', 'Second Orphan');
mkdirSync(twinDir, { recursive: true });
for (const n of [1, 2])
	writeFileSync(
		join(twinDir, `Chapter ${n}.cbz`),
		cbz(
			comicInfo({
				title: `Chapter ${n}`,
				series: 'Second Orphan',
				number: n,
				web: `https://asura.example/series/second-orphan/${n}`,
				source: 'Asura Scans'
			})
		)
	);

const db = getDb();
const one = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T;
const all = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as T[];
const byKey = (key: string) =>
	one<{ id: number } | undefined>(`SELECT id FROM series WHERE origin_key = ?`, key)?.id;

const ORPHAN_DIR = 'mihon-dir:Asura Scans (EN)/Not In The Backup';
const ORPHAN_URL = `mihon:${ASURA}:/series/not-in-the-backup`;
const TWIN_DIR = 'mihon-dir:Asura Scans (EN)/Second Orphan';
const TWIN_URL = `mihon:${ASURA}:/series/second-orphan`;

const manga = (url: string, title: string, chapters: number[]): Msg => [
	[1, ASURA],
	[2, url],
	[3, title],
	...chapters.map((n): [number, Msg] => [
		16,
		[
			[1, `${url}/${n}`],
			[2, `Chapter ${n}`],
			[9, { f32: n }],
			[10, 10 - n]
		]
	]),
	// "Good"
	[17, 1]
];

let orphan: number;
let twin: number;
let current: number;

beforeAll(async () => {
	await runImport(library, { now: 1_800_000_000_000 });
	orphan = byKey(ORPHAN_DIR)!;
	twin = byKey(TWIN_DIR)!;
	expect(orphan).toBeTruthy();
	expect(twin).toBeTruthy();

	// What the user did with the folder's series while it was the only one.
	db.prepare(`UPDATE entries SET read_at = 1_800_000_010_000 WHERE series_id = ?`).run(orphan);
	const [first] = all<{ id: number }>(
		`SELECT id FROM entries WHERE series_id = ? ORDER BY position`,
		twin
	);
	db.prepare(
		`UPDATE entries SET read_at = 1_800_000_020_000, last_opened_at = 1_800_000_020_000 WHERE id = ?`
	).run(first.id);
	db.prepare(`UPDATE series SET favourite = 1, rating = 6 WHERE id = ?`).run(twin);
	db.prepare(
		`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms) VALUES (?, ?, ?, 'finish', 3, 60000)`
	).run(1_800_000_020_000, twin, first.id);

	// The old importer made a second series under the URL key, on the same files.
	current = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, path, origin_key, source, rating)
				SELECT root_id, title, kind, added_at, path, ?, source, 8 FROM series WHERE id = ?`
			)
			.run(TWIN_URL, twin).lastInsertRowid
	);
	db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, file, source_url, available)
		SELECT ?, position, label, added_at, file, '/series/second-orphan/' || CAST(position AS INTEGER), 1
		FROM entries WHERE series_id = ?`
	).run(current, twin);

	// A newer backup, taken after both were added to Mihon's library.
	writeFileSync(
		join(root, 'autobackup', 'app.mihon_2026-10-04_08-00.tachibk'),
		gzipSync(
			backup(
				[],
				[
					manga('/series/not-in-the-backup', 'Not In The Backup', [1]),
					manga('/series/second-orphan', 'Second Orphan', [1, 2])
				]
			)
		)
	);
	await runImport(library, { now: 1_800_000_100_000 });
});

describe('a download a backup now knows', () => {
	it('alone: the folder’s series takes the URL key, and keeps everything', () => {
		expect(byKey(ORPHAN_DIR)).toBeUndefined();
		expect(byKey(ORPHAN_URL)).toBe(orphan);
		const entries = all<{ source_url: string; read_at: number | null; available: number }>(
			`SELECT source_url, read_at, available FROM entries WHERE series_id = ? AND file LIKE 'Chapter 1%'`,
			orphan
		);
		expect(entries).toEqual([
			{ source_url: '/series/not-in-the-backup/1', read_at: 1_800_000_010_000, available: 1 }
		]);
	});

	it('beside a series under the URL key: folded into it, and gone', () => {
		expect(byKey(TWIN_DIR)).toBeUndefined();
		expect(byKey(TWIN_URL)).toBe(current);
		expect(
			one<{ n: number }>(`SELECT COUNT(*) AS n FROM series WHERE title = 'Second Orphan'`).n
		).toBe(1);

		const s = one<{ rating: number; favourite: number }>(
			`SELECT rating, favourite FROM series WHERE id = ?`,
			current
		);
		// Its own rating stays; the FAV only the folder's series had comes across.
		expect(s).toEqual({ rating: 8, favourite: 1 });

		const entries = all<{ label: string; read_at: number | null; available: number }>(
			`SELECT label, read_at, available FROM entries WHERE series_id = ? ORDER BY position`,
			current
		);
		expect(entries).toEqual([
			{ label: 'Ch. 1', read_at: 1_800_000_020_000, available: 1 },
			{ label: 'Ch. 2', read_at: null, available: 1 }
		]);
		const events = all<{ series_id: number; entry_id: number | null }>(
			`SELECT series_id, entry_id FROM reading_events WHERE at = 1_800_000_020_000`
		);
		expect(events).toHaveLength(1);
		expect(events[0].series_id).toBe(current);
		expect(events[0].entry_id).not.toBeNull();
	});

	it('stays settled on the next scan', async () => {
		await runImport(library, { now: 1_800_000_200_000 });
		expect(byKey(ORPHAN_DIR)).toBeUndefined();
		expect(byKey(TWIN_DIR)).toBeUndefined();
		expect(
			one<{ n: number }>(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ?`, current).n
		).toBe(2);
	});
});

/**
 * The same-device case (`adoptFormer`, the both-exist branch): a folder's
 * series the user renamed, the second series the old importer made under the
 * URL key on the same files, and a newer backup that names both. The folder's
 * series is folded into the URL's -- and the fold keeps only one side's title,
 * kind and direction, so the user's must be carried across
 * (doc/IMPORT-MIHON.md, "Both exist").
 */
describe('a renamed folder series this device’s backup names', () => {
	const at = 1_800_000_300_000;
	const dir = join(root, 'downloads', 'Asura Scans (EN)', 'Renamed Orphan');
	const RENAMED_DIR = 'mihon-dir:Asura Scans (EN)/Renamed Orphan';
	const RENAMED_URL = `mihon:${ASURA}:/series/renamed-orphan`;
	let renamed: number;
	let urlSeries: number;

	beforeAll(async () => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'Chapter 1.cbz'),
			cbz(
				comicInfo({
					title: 'Chapter 1',
					series: 'Renamed Orphan',
					number: 1,
					web: 'https://asura.example/series/renamed-orphan/1',
					source: 'Asura Scans'
				})
			)
		);
		// A scan while no backup names it: the download's own series.
		await runImport(library, { now: at });
		renamed = byKey(RENAMED_DIR)!;
		expect(renamed).toBeTruthy();

		// What the user did with it while it was the only one.
		renameSeries(renamed, 'My Own Name');
		db.prepare(`UPDATE series SET kind = 'manhwa', direction = 'rtl' WHERE id = ?`).run(renamed);
		db.prepare(`UPDATE entries SET read_at = ? WHERE series_id = ?`).run(at + 1_000, renamed);

		// The old importer made a second series under the URL key, on the same files.
		urlSeries = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, path, origin_key, source, rating)
					SELECT root_id, 'Renamed Orphan', 'manga', added_at, path, ?, source, 0
					FROM series WHERE id = ?`
				)
				.run(RENAMED_URL, renamed).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, source_url, available)
			SELECT ?, position, label, added_at, file, '/series/renamed-orphan/1', 1
			FROM entries WHERE series_id = ?`
		).run(urlSeries, renamed);

		// A newer backup, taken after it was added to Mihon's library.
		writeFileSync(
			join(root, 'autobackup', 'app.mihon_2026-10-05_08-00.tachibk'),
			gzipSync(
				backup(
					[],
					[
						manga('/series/not-in-the-backup', 'Not In The Backup', [1]),
						manga('/series/second-orphan', 'Second Orphan', [1, 2]),
						manga('/series/renamed-orphan', 'Renamed Orphan', [1])
					]
				)
			)
		);
		await runImport(library, { now: at + 10_000 });
	});

	it('folds the folder into the URL’s series, keeping the URL’s id', () => {
		expect(byKey(RENAMED_DIR)).toBeUndefined();
		expect(byKey(RENAMED_URL)).toBe(urlSeries);
		expect(
			one<{ n: number }>(
				`SELECT COUNT(*) AS n FROM series WHERE title IN ('My Own Name', 'Renamed Orphan')`
			).n
		).toBe(1);
	});

	it('carries the user’s name, kind and direction onto the survivor', () => {
		expect(
			one<{ title: string; kind: string; direction: string | null }>(
				`SELECT title, kind, direction FROM series WHERE id = ?`,
				urlSeries
			)
		).toEqual({ title: 'My Own Name', kind: 'manhwa', direction: 'rtl' });
	});

	it('moves the folder’s chapter across, with its file and its reading', () => {
		expect(
			all<{ label: string; file: string; available: number; read_at: number | null }>(
				`SELECT label, file, available, read_at FROM entries WHERE series_id = ? ORDER BY position`,
				urlSeries
			)
		).toEqual([{ label: 'Ch. 1', file: 'Chapter 1.cbz', available: 1, read_at: at + 1_000 }]);
	});

	it('settles: a rescan creates neither series again', async () => {
		await runImport(library, { now: at + 20_000 });
		expect(byKey(RENAMED_DIR)).toBeUndefined();
		expect(byKey(RENAMED_URL)).toBe(urlSeries);
		expect(
			one<{ n: number }>(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ?`, urlSeries).n
		).toBe(1);
	});
});

/**
 * The candidates `adoptFolder` and `adoptNamed` gather are read through the
 * key's index, not by reading every series of the root: a library holding a
 * download folder's series pays that for each new series of a backup. The
 * plan is asked of the very text fold.ts prepares, on this file's database
 * with its whole schema, so a copy in the spec cannot stay green alone.
 */
describe('the fold’s candidate lookups', () => {
	const rootId = () => one<{ id: number }>(`SELECT id FROM roots ORDER BY id LIMIT 1`).id;

	it.each(['mihon:', 'mihon-dir:'])('%s asks the key’s index, not the root’s', (family) => {
		const plan = all<{ detail: string }>(
			`EXPLAIN QUERY PLAN ${ROWS_IN_SQL}`,
			rootId(),
			...familyBounds(family)
		).map((r) => r.detail);
		// `series_root` is a SEARCH too, so "not a SCAN" would pass on the root's index.
		expect(plan).toHaveLength(1);
		expect(plan[0]).toMatch(
			/^SEARCH series USING INDEX series_origin \(origin_key>\? AND origin_key<\?\)$/
		);
	});

	it('bounds a family by its prefix and the prefix’s successor', () => {
		expect(familyBounds('mihon:')).toEqual(['mihon:', 'mihon;']);
		expect(familyBounds('mihon-dir:')).toEqual(['mihon-dir:', 'mihon-dir;']);
		expect(() => familyBounds('')).toThrow();
		expect(() => familyBounds('mihon\u00e9')).toThrow();
	});

	it('takes the rows LIKE took, in this root and this family only', () => {
		const keys = [
			'mihon:1:/a',
			'mihon:',
			'mihon-dir:Asura Scans (EN)/A',
			'mihon-dir:',
			'mihon',
			'mihon;',
			'mihon-dir',
			'mihonx:1:/a',
			'mihon_dir:x',
			'lnreader:1:/a',
			// Upper case: LIKE took it and the range does not. No writer spells a family so.
			'MIHON:2:/a'
		];
		const rolledBack = new Error('rolled back');
		try {
			db.transaction(() => {
				const own = rootId();
				const other = Number(
					db
						.prepare(`INSERT INTO roots (name, path) VALUES ('fold lookups', '/fold-lookups')`)
						.run().lastInsertRowid
				);
				const add = db.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, ?, 'manga', 1, ?)`
				);
				for (const key of keys) add.run(own, `lookup ${key}`, key);
				add.run(other, 'lookup elsewhere', 'mihon:9:/elsewhere');
				const range = (family: string) =>
					(
						db.prepare(ROWS_IN_SQL).all(own, ...familyBounds(family)) as {
							title: string;
							origin_key: string;
						}[]
					)
						.filter((r) => r.title.startsWith('lookup'))
						.map((r) => r.origin_key)
						.sort();
				const like = (family: string) =>
					all<{ origin_key: string }>(
						`SELECT origin_key FROM series WHERE root_id = ? AND origin_key LIKE ? AND title LIKE 'lookup%'`,
						own,
						`${family}%`
					)
						.map((r) => r.origin_key)
						.filter((k) => k !== 'MIHON:2:/a')
						.sort();
				expect(range('mihon:')).toEqual(['mihon:', 'mihon:1:/a']);
				expect(range('mihon:')).toEqual(like('mihon:'));
				expect(range('mihon-dir:')).toEqual(['mihon-dir:', 'mihon-dir:Asura Scans (EN)/A']);
				expect(range('mihon-dir:')).toEqual(like('mihon-dir:'));
				throw rolledBack;
			})();
		} catch (e) {
			if (e !== rolledBack) throw e;
		}
		expect(
			one<{ n: number }>(`SELECT COUNT(*) AS n FROM series WHERE title LIKE 'lookup%'`).n
		).toBe(0);
	});
});
