import type Database from 'better-sqlite3';
import { readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { getDb } from './db.ts';
import { heldElsewhere, holdersOf } from './delete.ts';
import { TSUNDOKU_DEVICE } from './engine/device.ts';
import { expectedFiles, roomMayHaveCome } from './engine/worker.ts';
import { join, relative } from './fspath.ts';
import { libraryRoot } from './import/index.ts';
import { isUnder } from './paths.ts';
import { sweepDownloads } from './partials.ts';

/**
 * The chapters a tab or the phone downloaded for itself (doc/DOWNLOADS.md,
 * "Removing a chapter"): which they are, taking one back off the device, and
 * making the library and the files agree after a visit that ended midway. The
 * self-hosted app has none of it: there the files are the reader's, in a
 * folder, and a scan says what is in it.
 */

/** Where this edition's own downloads are: the only files REMOVE may touch. */
export const downloadsFolder = (): string =>
	join(libraryRoot(), 'devices', TSUNDOKU_DEVICE, 'Mihon', 'downloads');

type Row = { id: number; path: string; file: string };
const fileOf = (r: Row) => (r.file === '' || r.path === '' ? '' : join(r.path, r.file));

function rowsWhere(db: Database.Database, where: string, ...args: number[]): Row[] {
	return db
		.prepare(
			`SELECT e.id, s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
			WHERE e.available = 1 AND e.file != '' AND ${where}`
		)
		.all(...args) as Row[];
}

/** The entries of a series whose file is one of this edition's own downloads. */
export function downloadedHere(seriesId: number, db: Database.Database = getDb()): number[] {
	const folder = downloadsFolder();
	return rowsWhere(db, 'e.series_id = ?', seriesId)
		.filter((r) => isUnder(fileOf(r), folder))
		.map((r) => r.id);
}

/**
 * A chapter with no file again: NOT DOWNLOADED, as it was before its download.
 * What the reader did with it stays: its progress, its log, its highlights, and
 * when it first arrived; and what it weighed, which no screen says of a chapter
 * with no file, and which is the best guess at the next one's
 * (engine/worker.ts, `likelySize`). `downloaded_at` goes with the file, or it would read
 * IMPORTING for ever. Its place in the queue goes too, if it had one, or it
 * would be fetched straight back.
 */
function noFile(db: Database.Database, ids: number[]): void {
	const entry = db.prepare(`UPDATE entries SET available = 0, file = '' WHERE id = ?`);
	const mark = db.prepare(`UPDATE engine_chapters SET downloaded_at = NULL WHERE entry_id = ?`);
	const queued = db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`);
	db.transaction(() => {
		for (const id of ids) {
			entry.run(id);
			mark.run(id);
			queued.run(id);
		}
	})();
}

/**
 * Takes chapters of a series back off this device, and gives the space back.
 * Only files this edition downloaded: one in the reader's own folder is theirs.
 * A file another chapter still reads stays until the last of them goes. The
 * file goes before its row says so: a visit ending between the two leaves a
 * chapter whose file is gone, which the next start puts right, where the other
 * way round its file would be found and attached again. Pressed twice, the
 * second finds nothing to do. Returns the chapters that went.
 */
export async function removeDownloaded(
	seriesId: number,
	ids: number[],
	db: Database.Database = getDb()
): Promise<number[]> {
	const here = new Set(downloadedHere(seriesId, db));
	const going = rowsWhere(db, 'e.series_id = ?', seriesId).filter(
		(r) => ids.includes(r.id) && here.has(r.id)
	);
	const gone = new Set(going.map((r) => r.id));
	const holders = holdersOf(db);
	const removed: number[] = [];
	for (const r of going) {
		const abs = fileOf(r);
		if (!heldElsewhere(holders, abs, gone)) await rm(abs, { force: true });
		noFile(db, [r.id]);
		removed.push(r.id);
	}
	if (removed.length > 0) roomMayHaveCome();
	return removed;
}

/**
 * Every file under a folder, whole paths; none when there is no such folder.
 * One that can't be read now throws: on THIS PHONE that is an app that has not
 * said what it keeps, and taken for an empty folder it would mark every chapter gone.
 */
function filesUnder(folder: string): string[] {
	if (!statSync(folder, { throwIfNoEntry: false })) return [];
	return readdirSync(folder, { withFileTypes: true }).flatMap((d) => {
		const path = join(folder, d.name);
		return d.isDirectory() ? filesUnder(path) : [path];
	});
}

/**
 * Makes the library and the downloads agree at the start of a visit: what was
 * being written goes, a chapter whose file is gone says so, and the files of
 * chapters not attached yet are answered, to be attached. A file that is no
 * chapter's here (its series was deleted as it landed) is erased: attached, it
 * would bring the series back under its folder's name.
 */
export async function settleDownloaded(db: Database.Database = getDb()): Promise<string[]> {
	const folder = downloadsFolder();
	// What was being written goes first: the one sweep's (partials.ts), here because the phone's app has answered.
	sweepDownloads();
	const files = filesUnder(folder);
	const whole = new Set<string>();
	for (const f of files) if (/\.cbz$/i.test(f)) whole.add(f);
	const named = new Set<string>();
	const lost: number[] = [];
	for (const r of rowsWhere(db, '1')) {
		const abs = fileOf(r);
		if (!isUnder(abs, folder)) continue;
		named.add(abs);
		if (!whole.has(abs)) lost.push(r.id);
	}
	if (lost.length > 0) noFile(db, lost);
	const left = [...whole].filter((f) => !named.has(f));
	if (left.length === 0) return left;
	const expected = expectedFiles(db);
	const known = (f: string) => expected.has(relative(folder, f));
	for (const f of left) if (!known(f)) await rm(f, { force: true });
	return left.filter(known);
}

/**
 * The last of it, once those files are attached: a chapter attached leaves the
 * queue it was still in, and one still said to be IMPORTING had no file after
 * all, so it is NOT DOWNLOADED again.
 */
export function settled(db: Database.Database = getDb()): void {
	db.exec(
		`DELETE FROM download_queue WHERE entry_id IN (SELECT id FROM entries WHERE available = 1);
		UPDATE engine_chapters SET downloaded_at = NULL
			WHERE downloaded_at IS NOT NULL AND entry_id IN (SELECT id FROM entries WHERE available = 0);`
	);
}
