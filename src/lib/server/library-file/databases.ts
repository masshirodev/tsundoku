import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { importArea } from '../data-dirs.ts';
import { join } from '../fspath.ts';

/**
 * The databases an open makes beside the library's own (doc/LIBRARY-FILE.md,
 * "Opening"): the one a file is filled into, and the copy UNDO reads. They live
 * in the import area, the data folder's own, so the disk is the library's.
 *
 * **In a tab a database is no file of `node:fs`**: it is the SQLite pool's, which
 * web/sqlite.js answers for (`Database.files`). Everything that asks whether one
 * is there, or takes one away, comes through here.
 */
type Files = {
	has(path: string): boolean;
	remove(path: string): boolean;
	names(): string[];
};
const pool = (): Files | undefined => (Database as unknown as { files?: Files }).files;

export const openingPath = (id: number): string => join(importArea(), `open-${id}.sqlite`);
export const undoPath = (id: number): string => join(importArea(), `undo-${id}.sqlite`);

export const hasDatabase = (path: string): boolean => pool()?.has(path) ?? existsSync(path);

export function removeDatabase(path: string): void {
	const files = pool();
	if (files) return void files.remove(path);
	for (const end of ['', '-journal', '-wal', '-shm']) rmSync(path + end, { force: true });
}

/** Its folder, which a tab's pool has no need of. */
export function makeRoom(): void {
	if (!pool()) mkdirSync(importArea(), { recursive: true });
}

/** The opens whose databases are here, by what they are. */
export function openDatabases(): { what: 'open' | 'undo'; id: number; path: string }[] {
	const area = importArea();
	const files = pool();
	const names = files
		? files.names().flatMap((n) => (n.startsWith(`${area}/`) ? n.slice(area.length + 1) : []))
		: existsSync(area)
			? readdirSync(area)
			: [];
	return names.flatMap((name) => {
		const m = /^(open|undo)-(\d+)\.sqlite$/.exec(name);
		return m ? [{ what: m[1] as 'open' | 'undo', id: Number(m[2]), path: join(area, name) }] : [];
	});
}

/**
 * Runs `work` with another database attached as `name`. **Never one that isn't
 * there**: SQLite makes an empty one of it without a word, in a tab too.
 * Synchronous, because the app has one connection and a request let in between
 * would find it attached.
 */
export function attached<T>(
	db: Database.Database,
	path: string,
	name: string,
	work: () => T extends Promise<unknown> ? never : T
): T {
	if (!hasDatabase(path)) throw new Error(`library file: no database at ${path}`);
	db.prepare(`ATTACH ? AS ${name}`).run(path);
	try {
		return work();
	} finally {
		db.exec(`DETACH ${name}`);
	}
}
