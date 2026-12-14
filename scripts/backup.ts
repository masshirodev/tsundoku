/**
 * Snapshot the library database and prune old snapshots (doc/BACKUPS.md):
 *
 *   yarn run backup                  # DATABASE_PATH from .env, into BACKUP_DIR
 *   yarn run backup --verify <f>     # check an existing snapshot opens and is whole
 *
 * Safe while the server is running. The nightly timer in ops/systemd/ runs it.
 * After the snapshot it says what the highlights' mirror and the cover
 * pictures' did, then sweeps
 * covers/episodes/ of the pictures and sprites of entries that are gone
 * (src/lib/server/anime/episode-files.ts) and the cover pictures nothing names. A mirror that failed fails the
 * run, but only after the sweep: the snapshot is already in place.
 */
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import { databasePath } from '../src/lib/server/db.ts';
import { backupDir, takeSnapshot, verify, type Mirror } from '../src/lib/server/backup.ts';
import { sweepEpisodeFiles } from '../src/lib/server/anime/episode-files.ts';
import { sweepPictures } from '../src/lib/server/series-covers.ts';

try {
	process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch {
	// No .env: the defaults, or whatever the shell set.
}

const flag = process.argv.indexOf('--verify');
try {
	if (flag >= 0) {
		const file = process.argv[flag + 1];
		const v = verify(file);
		console.log(`${file}: ok, v${v.userVersion}, ${v.series} series, ${v.entries} entries`);
	} else {
		const s = takeSnapshot(databasePath(), { dir: backupDir() });
		const mb = (s.bytes / 1024 / 1024).toFixed(1);
		console.log(
			`saved ${s.path} (${mb} MB, v${s.userVersion}, ${s.series} series, ${s.entries} entries)`
		);
		for (const p of s.pruned) console.log(`pruned ${p}`);
		mirrorLine("highlights' copies", s.copies, s.copiesError);
		mirrorLine('cover pictures', s.covers, s.coversError);
		sweep();
		if (s.copiesError || s.coversError) process.exitCode = 1;
	}
} catch (e) {
	console.error(`backup failed: ${e instanceof Error ? e.message : String(e)}`);
	process.exit(1);
}

/**
 * What a mirror did (doc/BACKUPS.md, "Highlights' copies" and "Cover pictures"), so a
 * night skipped because the data folder was unmounted is said, not silent.
 */
function mirrorLine(what: string, copies: Mirror | null, failed: string | null): void {
	if (failed) console.error(`${what} failed: ${failed}`);
	else if (copies?.skipped)
		console.log(`${what}: skipped (${copies.skipped}), nothing copied or set aside`);
	else if (copies)
		console.log(
			`${what}: ${copies.copied} copied, ${copies.kept} kept, ${copies.missing} missing, ${copies.setAside} set aside, ${copies.pruned} pruned`
		);
}

/**
 * The episode files' sweep, and the one of cover pictures nothing has named for a
 * week (doc/COVERS.md): a failure is said, and never fails the backup that ran.
 */
function sweep(): void {
	try {
		// Read-only: this script never writes the live database (TSUNDOKU_MIGRATE=off).
		const db = new Database(databasePath(), { readonly: true, fileMustExist: true });
		try {
			const gone = sweepEpisodeFiles(db);
			if (gone.length) console.log(`swept ${gone.length} episode files of entries that are gone`);
			const pictures = sweepPictures(Date.now(), db);
			if (pictures.length) console.log(`swept ${pictures.length} cover pictures nothing names`);
		} finally {
			db.close();
		}
	} catch (e) {
		console.error(`sweep failed: ${e instanceof Error ? e.message : String(e)}`);
	}
}
