import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { runImport } = await import('$lib/server/import');
const { writeMihonFolder, backup } = await import('./helpers/mihon-fixture');

/**
 * A database made new over a library whose downloads are already there
 * (doc/SYNC.md, "One root per source"): `devices/tsundoku/Mihon` holds what
 * tsundoku downloaded, with no backup of its own, so every download is known
 * only by its folder (`mihon-dir:`); `<library>/Mihon/autobackup` is empty
 * when the first scan runs, and a backup lands there before the second. Its
 * own file and database, because devices-import-db's world is the other
 * order (the backup first) in one memoised database.
 */
const library = mkdtempSync(join(tmpdir(), 'tsundoku-mihon-rebuild-'));
afterAll(() => rmSync(library, { recursive: true, force: true }));
const libraryMihon = join(library, 'Mihon');
mkdirSync(join(libraryMihon, 'autobackup'), { recursive: true });
const downloads = writeMihonFolder(join(library, 'devices', 'tsundoku'));
rmSync(join(downloads, 'autobackup'), { recursive: true });

const db = () => getDb();
const mihonRoots = () =>
	db().prepare(`SELECT id, path FROM roots WHERE name = 'Mihon' ORDER BY id`).all() as {
		id: number;
		path: string;
	}[];
const twice = () =>
	db().prepare(`SELECT title FROM series GROUP BY title HAVING COUNT(*) > 1 ORDER BY title`).all();
const downloaded = () =>
	db()
		.prepare(
			`SELECT title, origin_key AS key, root_id AS root FROM series
			WHERE title IN ('Drawing: Saikyou Mangaka', 'Academy’s Undercover Professor') ORDER BY title`
		)
		.all() as { title: string; key: string; root: number }[];

describe('a database made new over downloads already there', () => {
	it('makes the one Mihon root at the library’s own Mihon folder, from the downloads alone', async () => {
		await runImport(library, { now: 1_800_000_000_000 });
		expect(mihonRoots()).toEqual([{ id: expect.any(Number), path: libraryMihon }]);
		// Known by their folder only: no backup names them yet.
		expect(downloaded().map((s) => s.key.split(':')[0])).toEqual(['mihon-dir', 'mihon-dir']);
	});

	it('writes a backup landing later into that root, and adopts the folders’ series by key', async () => {
		writeFileSync(
			join(libraryMihon, 'autobackup', 'app.mihon_2026-09-23_08-00.tachibk'),
			gzipSync(backup([4]))
		);
		await runImport(library, { now: 1_800_000_100_000 });
		const roots = mihonRoots();
		expect(roots).toEqual([{ id: expect.any(Number), path: libraryMihon }]);
		expect(twice()).toEqual([]);
		const got = downloaded();
		expect(got.map((s) => s.title)).toEqual([
			'Academy’s Undercover Professor',
			'Drawing: Saikyou Mangaka'
		]);
		for (const s of got) {
			expect(s.key, s.title).toMatch(/^mihon:/);
			expect(s.root, s.title).toBe(roots[0].id);
		}
	});
});
