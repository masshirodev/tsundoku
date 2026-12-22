import type Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { cp, mkdir, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join, relative } from './fspath.ts';
import { getDb } from './db.ts';
import { seriesDetail } from './library.ts';
import { libraryRoot } from './import/index.ts';
import { coverDir } from './covers.ts';
import { isUnder } from './paths.ts';
import { SAMPLE_PREFIX } from './pages/sample.ts';
import { dataPaths } from './data-dirs.ts';
import { heldBy, heldByEntry, removeHighlightRows, unlinkCopies } from './highlights.ts';
import { bury, scopesOf } from './tombstones.ts';
import { edition, hasDisk } from './edition.ts';
import { roomMayHaveCome, syncPhone } from './engine/worker.ts';

/**
 * Deleting books and series (doc/DELETING.md). A delete does three things:
 *
 * 1. the rows go: the series or book, its chapters, its reading log;
 * 2. its files move to the trash folder on the library disk, under the path
 *    they had in the library folder, never erased: a slip is undone by moving
 *    them back. In a browser tab and on the phone nobody can open that folder,
 *    and it would hold the space the reader wanted back, so there they are
 *    erased (`hasDisk`);
 * 3. a tombstone keeps it gone: the importers find things by their origin key
 *    and source URLs, and both stay in Mihon's backup and on the other
 *    devices, so without one the next scan or sync would bring it back.
 *    Only an ADD the reader presses lifts it (tombstones.ts).
 *
 * Highlights are kept (doc/HIGHLIGHTS.md): migration 72's triggers mark
 * them ORPHAN as the rows go, whatever deletes them. DELETE THEM TOO
 * (`highlights: true`) removes them and their copies as well, in the same
 * transaction as the rows.
 *
 * Only files inside the library folder are ever moved.
 */

export function trashDir(): string {
	return dataPaths().trash;
}

export class DeleteError extends Error {}

type EntryFile = { id: number; file: string; source_url: string };

function entriesOf(db: Database.Database, seriesId: number, only?: number): EntryFile[] {
	return db
		.prepare(
			`SELECT id, file, source_url FROM entries WHERE series_id = ? AND (? IS NULL OR id = ?)`
		)
		.all(seriesId, only ?? null, only ?? null) as EntryFile[];
}

/** The files to move: each once (a book's chapters can share one EPUB), inside the library only. */
function filesOf(path: string, entries: EntryFile[]): string[] {
	if (path === '' || path.startsWith(SAMPLE_PREFIX)) return [];
	const library = libraryRoot();
	const out = new Set<string>();
	for (const e of entries) {
		if (e.file === '') continue;
		const abs = join(path, e.file);
		if (isUnder(abs, library) && abs !== library) out.add(abs);
	}
	return [...out];
}

/**
 * Which entries hold each file. Two series can share a folder: a Mihon download
 * imports keyed by its folder until a backup knows the manga, then once more by
 * its URL (doc/IMPORT-MIHON.md), and both point at the same CBZs. Deleting one
 * must leave the other's files where they are.
 */
export function holdersOf(db: Database.Database): Map<string, number[]> {
	const rows = db
		.prepare(
			`SELECT e.id, s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
			WHERE e.file <> '' AND s.path <> ''`
		)
		.all() as { id: number; path: string; file: string }[];
	const out = new Map<string, number[]>();
	for (const r of rows) {
		const abs = join(r.path, r.file);
		const list = out.get(abs);
		if (list) list.push(r.id);
		else out.set(abs, [r.id]);
	}
	return out;
}

/** True when an entry outside `gone` still reads this file. */
export function heldElsewhere(
	holders: Map<string, number[]>,
	abs: string,
	gone: Set<number>
): boolean {
	return (holders.get(abs) ?? []).some((id) => !gone.has(id));
}

/**
 * Of these books, the ones whose own files go with them: inside the library
 * folder, and read by nothing that stays. The rest only leave the library.
 */
export function takesFiles(entryIds: number[]): Set<number> {
	const db = getDb();
	const holders = holdersOf(db);
	const gone = new Set(entryIds);
	const row = db.prepare(
		`SELECT s.path, e.id, e.file, e.source_url FROM entries e JOIN series s ON s.id = e.series_id
		WHERE e.id = ?`
	);
	return new Set(
		entryIds.filter((id) => {
			const e = row.get(id) as (EntryFile & { path: string }) | undefined;
			return !!e && filesOf(e.path, [e]).some((abs) => !heldElsewhere(holders, abs, gone));
		})
	);
}

async function moveToTrash(files: string[], stamp: string): Promise<number> {
	const library = libraryRoot();
	let moved = 0;
	if (!hasDisk(edition())) {
		for (const abs of files) {
			if (!existsSync(abs)) continue;
			await rm(abs, { recursive: true, force: true });
			moved += 1;
		}
		if (moved > 0) roomMayHaveCome();
		return moved;
	}
	for (const abs of files) {
		if (!existsSync(abs)) continue;
		const dest = join(trashDir(), stamp, relative(library, abs));
		await mkdir(dirname(dest), { recursive: true });
		try {
			await rename(abs, dest);
		} catch (e) {
			// Another disk: copied, then removed.
			if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
			await cp(abs, dest, { recursive: true });
			await rm(abs, { recursive: true, force: true });
		}
		moved += 1;
	}
	return moved;
}

const stampOf = (now: number) => new Date(now).toISOString().replace(/[:.]/g, '-');

export type DeleteResult = {
	series: number;
	entries: number;
	files: number;
	/** Highlights removed with it (DELETE THEM TOO); the rest are kept, ORPHAN. */
	highlights: number;
};

export type DeleteOptions = { now?: number; highlights?: boolean };

/** `now` alone is how older callers pass it; both shapes are taken. */
/**
 * The scopes a series' chapters are buried at (`scopesOf`): its own key's
 * source, and every source it is also found by, its seasons' keys and the
 * keys a MOVE left, so a scan of any of them still passes a deleted chapter
 * by. Read before the series row goes, which takes those rows with it.
 */
function seriesScopes(
	db: Database.Database,
	seriesId: number,
	originKey: string | null,
	...more: (string | null)[]
): string[] {
	const others = db
		.prepare(
			`SELECT origin_key AS k FROM series_season_facts WHERE series_id = ?
			UNION ALL SELECT origin_key FROM series_former_keys WHERE series_id = ?`
		)
		.all(seriesId, seriesId) as { k: string | null }[];
	return scopesOf(originKey, [...others.map((r) => r.k), ...more]);
}

const optionsOf = (o: number | DeleteOptions | undefined): Required<DeleteOptions> =>
	typeof o === 'number'
		? { now: o, highlights: false }
		: { now: o?.now ?? Date.now(), highlights: o?.highlights ?? false };

/**
 * Delete whole series. Each must be one the viewer can see: a hidden series
 * is only deleted with reveal on, as it's only seen then.
 */
export async function deleteSeries(
	ids: number[],
	reveal: boolean,
	options?: number | DeleteOptions
): Promise<DeleteResult> {
	const { now, highlights } = optionsOf(options);
	const db = getDb();
	const result: DeleteResult = { series: 0, entries: 0, files: 0, highlights: 0 };
	const stamp = stampOf(now);
	const holders = holdersOf(db);
	const gone = new Set<number>();
	for (const id of ids) {
		const card = seriesDetail(id, reveal);
		if (!card) continue;
		const row = db.prepare(`SELECT path, origin_key, title FROM series WHERE id = ?`).get(id) as {
			path: string;
			origin_key: string | null;
			title: string;
		};
		const entries = entriesOf(db, id);
		for (const e of entries) gone.add(e.id);
		const shared = (e: EntryFile) =>
			e.file !== '' && row.path !== '' && heldElsewhere(holders, join(row.path, e.file), gone);
		result.files += await moveToTrash(
			filesOf(row.path, entries).filter((abs) => !heldElsewhere(holders, abs, gone)),
			stamp
		);
		// A chapter another series still holds isn't gone: burying its URL would
		// keep the next import from refreshing it there.
		const buried = entries.filter((e) => !shared(e)).map((e) => e.source_url);
		// Only what the viewer can see goes with it: a hidden highlight the
		// viewer can't see is never deleted blind (doc/HIGHLIGHTS.md).
		const theirs = highlights ? heldBy([id], reveal, db).ids : [];
		const copies = db
			.transaction((): string[] => {
				// A grouped book's own key, and a merged show's seasons' keys:
				// the deletion buries each at its source, as its own series'
				// deletion would, so no scan of a season brings it back. Read
				// here, before the series row's delete cascades both tables away.
				const ownKeys = (
					db
						.prepare(
							`SELECT eo.origin_key AS k FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
							WHERE e.series_id = ?
							UNION SELECT origin_key FROM series_season_facts
							WHERE series_id = ? AND origin_key IS NOT NULL`
						)
						.all(id, id) as { k: string }[]
				).map((r) => r.k);
				bury(db, [row.origin_key ?? '', ...ownKeys], row.title, now);
				// Its chapters at its own source, and at every source it is found by:
				// the same paths at a mirror are another series' (tombstones.ts).
				for (const scope of seriesScopes(db, id, row.origin_key))
					bury(db, buried, row.title, now, scope);
				db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
				const { gone, files } = removeHighlightRows(theirs, db);
				result.highlights += gone;
				return files;
			})
			.immediate();
		// Only once the rows' delete has committed (doc/HIGHLIGHTS.md).
		unlinkCopies(copies);
		await unlink(join(coverDir(), `${id}.webp`)).catch(() => undefined);
		result.series += 1;
		result.entries += entries.length;
	}
	// Its queued chapters went with it: on THIS PHONE the app stops fetching them now.
	void syncPhone();
	return result;
}

/**
 * Delete one book of a series of books. The series keeps the rest; one left
 * with none is deleted too.
 */
export async function deleteBook(
	seriesId: number,
	entryId: number,
	reveal: boolean,
	options?: number | DeleteOptions
): Promise<DeleteResult & { seriesGone: boolean }> {
	const { now, highlights } = optionsOf(options);
	const db = getDb();
	if (!seriesDetail(seriesId, reveal)) throw new DeleteError('no such series');
	const row = db
		.prepare(`SELECT path, title, origin_key FROM series WHERE id = ?`)
		.get(seriesId) as {
		path: string;
		title: string;
		origin_key: string | null;
	};
	const entries = entriesOf(db, seriesId, entryId);
	if (entries.length === 0) throw new DeleteError('that book is not in this series');
	const holders = holdersOf(db);
	const gone = new Set([entryId]);
	const files = await moveToTrash(
		filesOf(row.path, entries).filter((abs) => !heldElsewhere(holders, abs, gone)),
		stampOf(now)
	);
	const theirs = highlights ? heldByEntry(entryId, reveal, db) : [];
	let removed = 0;
	let copies: string[] = [];
	const seriesGone = db
		.transaction((): boolean => {
			({ gone: removed, files: copies } = removeHighlightRows(theirs, db));
			const title = (
				db.prepare(`SELECT title FROM entries WHERE id = ?`).get(entryId) as { title: string }
			).title;
			const own = db
				.prepare(`SELECT origin_key AS k FROM entry_origins WHERE entry_id = ?`)
				.get(entryId) as { k: string } | undefined;
			bury(db, [own?.k ?? ''], title || row.title, now);
			// Its URL at its series' sources and its own key's: a mirror's copy stays.
			for (const scope of seriesScopes(db, seriesId, row.origin_key, own?.k ?? null))
				bury(db, [entries[0].source_url], title || row.title, now, scope);
			db.prepare(`DELETE FROM entries WHERE id = ?`).run(entryId);
			const left = db
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position, id`)
				.all(seriesId) as { id: number }[];
			if (left.length === 0) {
				db.prepare(`DELETE FROM series WHERE id = ?`).run(seriesId);
				return true;
			}
			const set = db.prepare(`UPDATE entries SET position = ? WHERE id = ?`);
			left.forEach((e, i) => set.run(i + 1, e.id));
			return false;
		})
		.immediate();
	// Only once the book's delete has committed: a rollback keeps both row and copy.
	unlinkCopies(copies);
	return { series: seriesGone ? 1 : 0, entries: 1, files, seriesGone, highlights: removed };
}
