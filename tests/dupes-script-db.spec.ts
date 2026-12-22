import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, it } from 'vitest';

// The script runs as its own process, so the library it reads is a file.
const dir = mkdtempSync(join(tmpdir(), 'tsundoku-dupes-script-'));
const file = join(dir, 'library.sqlite');
process.env.DATABASE_PATH = file;
const { getDb } = await import('$lib/server/db');
const db = getDb();
afterAll(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

it('yarn run dupes hashes every cover, more than an import’s pass does', async () => {
	const books = 1001;
	// Blank pages: hashed like any other, and never a pair with each other.
	const blank = await sharp({
		create: { width: 9, height: 8, channels: 3, background: '#fff' }
	})
		.png()
		.toBuffer();
	const root = db
		.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Books', ?, 0)`)
		.run(dir).lastInsertRowid;
	const series = db.prepare(
		`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public) VALUES (?, ?, 'doujin', ?, 1, 0, 1)`
	);
	const entry = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, page_count, available) VALUES (?, 1, 'One', 1, 1, 1)`
	);
	db.transaction(() => {
		for (let i = 0; i < books; i++) {
			const path = join(dir, `Book ${i}`);
			mkdirSync(path);
			writeFileSync(join(path, '1.png'), blank);
			entry.run(series.run(root, `Book ${i}`, path).lastInsertRowid);
		}
	})();
	const said = execFileSync(
		process.execPath,
		['--experimental-strip-types', join(process.cwd(), 'scripts/dupes.ts')],
		{
			env: { ...process.env, DATABASE_PATH: file, COVER_DIR: join(dir, 'covers') },
			encoding: 'utf8'
		}
	);
	expect(said).not.toContain('not hashed yet');
	expect(db.prepare(`SELECT COUNT(*) FROM page_hashes WHERE page = 0`).pluck().get()).toBe(books);
}, 60_000);
