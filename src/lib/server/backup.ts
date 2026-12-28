import Database from 'better-sqlite3';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync
} from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, normalize, relative } from './fspath.ts';
import {
	parseSnapshot,
	snapshotName,
	stamp,
	toPrune,
	DEFAULT_TIERS,
	type Tiers
} from '../backup/retention.ts';
import { sidecarsOf } from '../library/anime-files.ts';
import { isPictureName, pictureNamesIn } from '../library/cover-pick.ts';
import { coverPicturesArea, dataPaths, highlightsArea } from './data-dirs.ts';

/**
 * Database snapshots (doc/BACKUPS.md). The files on disk can be scanned again;
 * the database can't -- ratings, shelves, groupings, hidden flags and the
 * reading log exist nowhere else.
 *
 * A snapshot is `VACUUM INTO`: a consistent copy of the database as of one
 * transaction, taken while the server keeps it open in WAL mode, which a file
 * copy is not. It's written under a temporary name, checked, and only then
 * renamed into place, so a half-written or corrupt file is never counted as a
 * backup and never lets retention delete a good one.
 */

export function backupDir(): string {
	return dataPaths().backups;
}

/** `library` for data/library.sqlite: what the snapshots are named after. */
export const baseName = (dbPath: string) => basename(dbPath, extname(dbPath));

/** The database's own copies, for SETTINGS' NIGHTLY COPY row. */
export type NightlyCopy = {
	/** When the newest was taken. */
	at: number;
	/** Another was taken within the day and a half before it, and it is no older: a timer runs. */
	nightly: boolean;
	dir: string;
	tiers: Tiers;
};

/** A night and a late start: a timer that missed none has a copy this recent. */
const NIGHT_MS = 36 * 60 * 60 * 1000;

/**
 * The newest snapshot of this database in `dir`, or null: none, or a folder
 * that can't be read. Nothing in the app takes one (doc/BACKUPS.md, the timer),
 * so what is said is what is there. Reads names only, and off the event loop:
 * the disk may be asleep.
 */
export async function newestSnapshot(
	dbPath: string,
	dir = backupDir(),
	now = Date.now()
): Promise<NightlyCopy | null> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return null;
	}
	const base = baseName(dbPath);
	const [at, before] = names
		.flatMap((n) => parseSnapshot(base, n)?.getTime() ?? [])
		.sort((a, b) => b - a);
	if (at === undefined) return null;
	const nightly = now - at <= NIGHT_MS && before !== undefined && at - before <= NIGHT_MS;
	return { at, nightly, dir, tiers: DEFAULT_TIERS };
}

export type Snapshot = {
	path: string;
	bytes: number;
	userVersion: number;
	series: number;
	entries: number;
	pruned: string[];
	/**
	 * The highlights' copies mirrored beside it: null when it was told not
	 * to, or when the mirror failed (then `copiesError` says why).
	 */
	copies: Mirror | null;
	/**
	 * Why the mirror failed, or null. The snapshot is in place and pruned
	 * either way: a copy's failure never costs the database its night, and the
	 * caller decides what it costs the run (scripts/backup.ts exits 1 once its
	 * sweep has run).
	 */
	copiesError: string | null;
	/** The pictures chosen as covers, mirrored the same way, apart: one failing never stops the other. */
	covers: Mirror | null;
	coversError: string | null;
};

export class BackupError extends Error {}

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** Open a snapshot read-only and make sure it's a database worth keeping. */
export function verify(
	path: string
): Omit<
	Snapshot,
	'path' | 'bytes' | 'pruned' | 'copies' | 'copiesError' | 'covers' | 'coversError'
> {
	const db = new Database(path, { readonly: true, fileMustExist: true });
	try {
		const check = db.pragma('integrity_check', { simple: true });
		if (check !== 'ok') throw new BackupError(`integrity_check: ${String(check)}`);
		const count = (table: string) =>
			(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
		return {
			userVersion: db.pragma('user_version', { simple: true }) as number,
			series: count('series'),
			entries: count('entries')
		};
	} finally {
		db.close();
	}
}

/**
 * A consistent copy of an open database at `path`, which must not be there.
 * Never inside a transaction. The nightly snapshots are made with it, and so is
 * the copy UNDO keeps when a library file is opened (doc/LIBRARY-FILE.md),
 * which is no backup: it goes after a week.
 */
export function copyInto(conn: Database.Database, path: string): void {
	conn.exec(`VACUUM INTO ${quote(path)}`);
}

/** Write one snapshot of an open connection into `dir` under `name`. */
function writeInto(conn: Database.Database, dir: string, name: string): string {
	mkdirSync(dir, { recursive: true });
	const final = join(dir, name);
	const partial = `${final}.partial`;
	rmSync(partial, { force: true });
	try {
		copyInto(conn, partial);
		verify(partial);
	} catch (e) {
		rmSync(partial, { force: true });
		throw e instanceof BackupError ? e : new BackupError(String(e));
	}
	renameSync(partial, final);
	return final;
}

/**
 * Snapshot the database at `dbPath` into `dir`, then prune `dir` to the
 * retention tiers. Opens its own read-only connection, so it runs beside the
 * server as well as without it.
 */
export function takeSnapshot(
	dbPath: string,
	opts: {
		dir?: string;
		now?: Date;
		tiers?: Tiers;
		/** The highlights folder to mirror; null mirrors nothing. The data folder's by default. */
		highlights?: string | null;
		/** The folder of pictures chosen as covers, the same way. */
		covers?: string | null;
	} = {}
): Snapshot {
	const dir = opts.dir ?? backupDir();
	const base = baseName(dbPath);
	const src = new Database(dbPath, { readonly: true, fileMustExist: true });
	let path: string;
	try {
		src.pragma('busy_timeout = 5000');
		path = writeInto(src, dir, snapshotName(base, opts.now ?? new Date()));
	} finally {
		src.close();
	}
	const pruned = toPrune(base, readdirSync(dir), opts.tiers ?? DEFAULT_TIERS);
	for (const name of pruned) rmSync(join(dir, name), { force: true });
	// After the snapshot, so a copy that fails to mirror never costs the
	// database its night: the snapshot is on disk, and the error is returned,
	// not thrown, so the caller still runs what comes after it. Its
	// partial counts are lost with it; the next night copies what this one didn't.
	const mirrored = (
		source: string | null,
		to: string,
		named: () => ReadonlySet<string>
	): [Mirror | null, string | null] => {
		try {
			if (source === null) return [null, null];
			return [mirrorNamed(source, join(dir, to), named(), opts.now ?? new Date()), null];
		} catch (e) {
			return [null, e instanceof Error ? e.message : String(e)];
		}
	};
	const highlights = opts.highlights === undefined ? highlightsArea().root : opts.highlights;
	const [copies, copiesError] = mirrored(highlights, HIGHLIGHTS_MIRROR, () =>
		withSidecars(namedCopies(path), [highlights!, join(dir, HIGHLIGHTS_MIRROR)])
	);
	const [covers, coversError] = mirrored(
		opts.covers === undefined ? coverPicturesArea() : opts.covers,
		COVERS_MIRROR,
		() => picturesOfSnapshot(path)
	);
	return {
		path,
		bytes: statSync(path).size,
		...verify(path),
		pruned,
		copies,
		copiesError,
		covers,
		coversError
	};
}

// ---- the highlights' copies (doc/BACKUPS.md, "Highlights' copies") -------------------

/** The mirror's folder inside BACKUP_DIR. Retention never reads it: it is no snapshot's name. */
export const HIGHLIGHTS_MIRROR = 'highlights';
/** And the pictures chosen as covers', beside it. */
export const COVERS_MIRROR = 'cover-pictures';
/** Where a copy whose highlight was deleted waits, by the night it was set aside. */
const GONE = '.gone';
/** How long a set-aside copy is kept: as long as the daily snapshots that still name it, and more. */
export const GONE_DAYS = 30;

export type Mirror = {
	copied: number;
	kept: number;
	setAside: number;
	pruned: number;
	/** Copies a row names that the source folder does not have: their mirrored copy stays. */
	missing: number;
	/**
	 * Why nothing was copied, set aside or pruned: the source folder is absent,
	 * or lists no file while rows name copies (an unmounted data folder, a wrong
	 * HIGHLIGHTS_DIR). Null on a night that ran.
	 */
	skipped: 'no source' | null;
};

/**
 * Every copy the snapshot's rows name (`copy_path`, `still_path`), the
 * deleted ones inside their UNDO window included, since a row is what a
 * restore brings back. Read from the snapshot just taken, read-only: the
 * mirror then matches exactly the database it sits beside.
 */
export function namedCopies(snapshot: string): Set<string> {
	const db = new Database(snapshot, { readonly: true, fileMustExist: true });
	try {
		const has = db
			.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'highlights'`)
			.get();
		if (!has) return new Set();
		const rows = db
			.prepare(
				`SELECT copy_path AS p FROM highlights WHERE copy_path != ''
				UNION SELECT still_path FROM highlights WHERE still_path != ''`
			)
			.all() as { p: string }[];
		const out = new Set<string>();
		for (const { p } of rows) {
			// The folder's own spelling, and never a name that climbs out of it:
			// the mirror copies to and from `<root>/<name>` with what a row says.
			const rel = normalize(p);
			if (!isAbsolute(rel) && rel !== '.' && rel !== '..' && !rel.startsWith('../')) out.add(rel);
		}
		return out;
	} finally {
		db.close();
	}
}

/**
 * [named] and the subtitle sidecars a tab's clip keeps beside its copy, which
 * no row names: found by the copy's name (`sidecarsOf`) in [roots], the
 * source's folder and the mirror's together. On a night the source has lost a
 * clip, the mirror keeps its copy, its only one, and its sidecars are only in
 * the mirror: found in the source alone, they would be set aside with nothing
 * naming them, and pruned a month later. The highlights' alone: covers have none.
 */
function withSidecars(named: ReadonlySet<string>, roots: string[]): Set<string> {
	const out = new Set(named);
	const listed = new Map<string, string[]>();
	const namesIn = (dir: string) => {
		let names = listed.get(dir);
		if (!names) {
			names = roots.flatMap((root) => {
				try {
					return readdirSync(join(root, dir));
				} catch {
					return [];
				}
			});
			listed.set(dir, names);
		}
		return names;
	};
	for (const rel of named) {
		if (!/\.mkv$/i.test(rel)) continue;
		const dir = dirname(rel);
		for (const s of sidecarsOf(rel, namesIn(dir))) out.add(join(dir, s.name));
	}
	return out;
}

const hasColumn = (db: Database.Database, table: string, column: string) =>
	(db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(table) as string[]).includes(
		column
	);

/**
 * Every picture a database names: its series', its books' and volumes', its
 * Works', one that ended within the week too (a row past it may still be there),
 * and the ones in what UNGROUP and a folder's return would put back, which hold
 * whole rows as JSON. A database from before any of them names none there.
 */
export function namedPictures(db: Database.Database): Set<string> {
	const out = new Set<string>();
	const week = `AND ended_at >= (CAST(strftime('%s', 'now') AS INTEGER) - 604800) * 1000`;
	for (const table of ['series', 'entries', 'works', 'works_ended'])
		if (hasColumn(db, table, 'cover_picture'))
			for (const name of db
				.prepare(
					`SELECT DISTINCT cover_picture FROM ${table}
					WHERE cover_picture != '' ${table === 'works_ended' ? week : ''}`
				)
				.pluck()
				.all() as string[])
				if (isPictureName(name)) out.add(name);
	for (const [table, column] of [
		['season_merges', 'facts'],
		['remembered_series', 'state']
	])
		if (hasColumn(db, table, column))
			for (const text of db
				.prepare(
					`SELECT ${column} FROM ${table} WHERE ${column} LIKE '%cover_picture%' OR ${column} LIKE '%"picture"%'`
				)
				.pluck()
				.all() as string[])
				for (const name of pictureNamesIn(text)) out.add(name);
	return out;
}

/** The same, of the snapshot just taken, read-only as `namedCopies` is. */
function picturesOfSnapshot(snapshot: string): Set<string> {
	const db = new Database(snapshot, { readonly: true, fileMustExist: true });
	try {
		return namedPictures(db);
	} finally {
		db.close();
	}
}

function filesUnder(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const d of readdirSync(dir, { withFileTypes: true })) {
			// `.gone`, and what each folder keeps for itself: no copy is named in a hidden one.
			if (d.name.startsWith('.') || d.name.endsWith('.partial')) continue;
			const abs = join(dir, d.name);
			if (d.isDirectory()) walk(abs);
			else if (d.isFile()) out.push(relative(root, abs));
		}
	};
	if (existsSync(root)) walk(root);
	return out;
}

/**
 * A folder of files the database's rows name: the highlights' copies (a page's
 * image, a clip's video), or the pictures chosen as covers. They are the part
 * of it a database snapshot cannot hold, and they never change once made. So the
 * mirror copies what the rows name and is new or changed in size, under a
 * temporary name and renamed into place.
 *
 * What is gone is decided by the rows (`named`, from the snapshot), never by
 * the folder: a mirrored copy no row names (its highlight deleted for good)
 * is set aside under `.gone/<night>/`, not erased, and those go after
 * GONE_DAYS, so a restored snapshot from within that time still finds its
 * copies. A copy a row names but the source lacks keeps its mirrored copy:
 * the mirror is then the only one left. And when the source folder is
 * absent, or empty while rows name copies, the night touches nothing at all
 * (`skipped`): read as "everything was deleted", an unmounted folder would
 * set every copy aside and prune it a month later.
 */
export function mirrorNamed(
	source: string,
	dest: string,
	named: ReadonlySet<string>,
	now = new Date()
): Mirror {
	const out: Mirror = { copied: 0, kept: 0, setAside: 0, pruned: 0, missing: 0, skipped: null };
	const have = filesUnder(source);
	if (!existsSync(source) || (have.length === 0 && named.size > 0)) {
		out.skipped = 'no source';
		return out;
	}
	const present = new Set(have);
	for (const rel of named) {
		if (!present.has(rel)) {
			out.missing += 1;
			continue;
		}
		const from = join(source, rel);
		const to = join(dest, rel);
		const size = statSync(from).size;
		if (existsSync(to) && statSync(to).size === size) {
			out.kept += 1;
			continue;
		}
		mkdirSync(dirname(to), { recursive: true });
		const partial = `${to}.partial`;
		copyFileSync(from, partial);
		renameSync(partial, to);
		out.copied += 1;
	}
	const night = stamp(now);
	for (const rel of filesUnder(dest)) {
		if (named.has(rel)) continue;
		const to = join(dest, GONE, night, rel);
		mkdirSync(dirname(to), { recursive: true });
		renameSync(join(dest, rel), to);
		out.setAside += 1;
	}
	const gone = join(dest, GONE);
	if (existsSync(gone))
		for (const name of readdirSync(gone)) {
			const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name);
			if (!m) continue;
			const [, y, mo, d, h, mi, sec] = m.map(Number);
			const at = new Date(y, mo - 1, d, h, mi, sec).getTime();
			if (now.getTime() - at > GONE_DAYS * 86_400_000) {
				rmSync(join(gone, name), { recursive: true, force: true });
				out.pruned += 1;
			}
		}
	return out;
}

/**
 * Before a migration runs: a copy of the database as it was, named for the
 * schema version it was on. Retention never prunes these; migrations are rare
 * and this is the one copy from before the schema moved.
 */
export function snapshotBeforeMigration(
	conn: Database.Database,
	dbPath: string,
	fromVersion: number,
	now = new Date()
): string {
	return writeInto(
		conn,
		backupDir(),
		`${baseName(dbPath)}-pre-v${fromVersion + 1}-${stamp(now)}.sqlite`
	);
}
