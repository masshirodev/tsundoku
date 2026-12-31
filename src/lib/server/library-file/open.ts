import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { viewOf, type Holds, type View } from '../../library-file/holds.ts';
import type { Checked } from '../../library-file/check.ts';
import { FILE_LABEL } from '../../library-file/name.ts';
import { LibraryFileRefused } from '../../library-file/refusal.ts';
import { copyInto, namedPictures } from '../backup.ts';
import { coverPicturesArea, highlightsArea, importArea } from '../data-dirs.ts';
import { climb, getDb } from '../db.ts';
import { dirname, join } from '../fspath.ts';
import { clipSidecars, copyFile, folderOf, unlinkCopies, type Folder } from '../highlights.ts';
import { subtitleSidecar } from '../../library/anime-files.ts';
import {
	closeDeadImports,
	holdLive,
	importIsLive,
	importRow,
	isFull,
	letLive
} from '../import/backup.ts';
import { libraryRoot, runTask } from '../import/index.ts';
import { finishJob } from '../import/write.ts';
import {
	attached,
	hasDatabase,
	makeRoom,
	openDatabases,
	openingPath,
	removeDatabase,
	undoPath
} from './databases.ts';
import { adoptPicture, takePictures } from '../series-covers.ts';
import { refreshSeriesCover } from '../covers.ts';
import { fillLibrary, type PictureSink } from './fill.ts';
import { factsOf, matcher, toldOfFile } from './facts.ts';
import { forget, keep, keptOf, readHolds, withFile } from './kept.ts';
import type { FileOutcome, Needs } from './outcome.ts';
import { putBack } from './putback.ts';
import { rootsUnder } from './roots.ts';
import { goesIn } from './rule.ts';
import { idsAbove, planOpen, takeIn, type Above, type How, type Pictures } from './swap.ts';
import { pointersIndexed } from './tables.ts';
import { whatGoesIn } from './write.ts';

/**
 * OPEN A FILE (doc/LIBRARY-FILE.md, "Opening"). A copy of the library for UNDO,
 * the file filled into a database of its own, then everything moved in one
 * transaction that writes the import's own row too. So a closed tab, a crash or
 * a full disk leaves the library as it was: only the last step touches it.
 */

/** How long UNDO is there, when nothing is opened after. */
export const UNDO_MS = 7 * 24 * 60 * 60 * 1000;

const picturesOf = (id: number) => `.opening-${id}`;
/**
 * Pictures chosen as covers wait in the folder they will live in, so putting them
 * there is a rename: that folder and the highlights' can be on different disks.
 * Its name has a dot first, which no sweep and no mirror reads.
 */
const coversOf = (id: number) => join(coverPicturesArea(), picturesOf(id));
/** The pictures of the highlights REPLACE took away, for as long as UNDO is there. */
const asideOf = (id: number) => `.undo-${id}`;

// ---- the row's own JSON ----------------------------------------------------------------

export const fileOutcome = (id: number, db = getDb()): FileOutcome =>
	importRow(id, db)?.outcome.file ?? {};

export function tell(id: number, more: Partial<FileOutcome>, db = getDb()): FileOutcome {
	const file = { ...fileOutcome(id, db), ...more };
	db.prepare(`UPDATE imports SET outcome = ? WHERE id = ?`).run(JSON.stringify({ file }), id);
	return file;
}

// ---- unlocking -------------------------------------------------------------------------

export type Unlocked = { ok: true; holds: Holds } | { ok: false; why: 'locked' | 'wrong' | 'gone' };

/** One password tried at a time a file: each is most of a second's work. */
const trying = new Map<number, Promise<Unlocked>>();

/**
 * What the file holds, from memory or read again. Null as a password reads a
 * file that isn't locked.
 */
export async function unlock(id: number, password: string | null): Promise<Unlocked> {
	const known = keptOf(id);
	if (known && password === null) return { ok: true, holds: known.holds };
	const before = trying.get(id);
	if (before) await before.catch(() => {});
	const run = (async (): Promise<Unlocked> => {
		const row = importRow(id);
		if (!row?.stored || !existsSync(row.stored)) return { ok: false, why: 'gone' };
		try {
			const holds = await readHolds(row.stored, password);
			keep(id, { path: row.stored, password, holds });
			return { ok: true, holds };
		} catch (e) {
			if (!(e instanceof LibraryFileRefused)) throw e;
			if (e.refusal.reason === 'locked') return { ok: false, why: 'locked' };
			if (e.refusal.reason === 'wrong-password') return { ok: false, why: 'wrong' };
			// Locked, its damage shows only now: refused as one that isn't would have been.
			tell(id, { refusal: e.refusal });
			getDb()
				.prepare(`UPDATE imports SET state = 'refused', refusal = ? WHERE id = ?`)
				.run(e.refusal.reason, id);
			rmSync(row.stored, { force: true });
			return { ok: false, why: 'gone' };
		}
	})();
	trying.set(id, run);
	try {
		return await run;
	} finally {
		if (trying.get(id) === run) trying.delete(id);
	}
}

// ---- the open --------------------------------------------------------------------------

const needsOf = (v: View): Needs => ({
	shelves: v.shelves,
	repositories: v.repositories,
	sources: v.sources,
	servers: v.servers,
	trackers: v.trackers
});

/**
 * The file as a viewer here with reveal off is told of it, by the library as it
 * stands when OPEN is pressed, which is the one the preview showed: whatever the
 * preview leaves out for a series or a part hidden here, LEFT TO DO leaves out too
 * (`toldOfFile`). Kept apart from what the progress counts, which is every series
 * the file shows, as `follow` counts them.
 */
function toldOff(holds: Holds, db = getDb()): View {
	const { besides, parts } = toldOfFile(
		holds.series,
		matcher(factsOf(db, 'main', goesIn('shown')), false)
	);
	return viewOf(holds, false, besides, parts);
}

/** Why an open that began stopped, for the row. */
class Stopped extends Error {
	why: NonNullable<FileOutcome['failure']>;
	constructor(why: NonNullable<FileOutcome['failure']>) {
		super(`library file: ${why}`);
		this.why = why;
	}
}

/** A spec's way to cut it off at a step, as a closed tab does. */
let cut: ((step: string) => void | Promise<void>) | null = null;
export const cutAt = (at: typeof cut): void => void (cut = at);

export type Started =
	{ started: true } | { started: false; why: 'not-waiting' | 'locked' | 'gone' };

/**
 * OPEN: queued behind any scan or import, and followed by its row. `pictures`
 * false leaves the highlights' pictures and clips in the file.
 */
export async function startOpen(
	id: number,
	opts: { pictures?: boolean; covers?: boolean; how?: Partial<How> } = {}
): Promise<Started> {
	const row = importRow(id);
	if (!row || row.app !== 'tsundoku' || row.state !== 'read' || importIsLive(id))
		return { started: false, why: 'not-waiting' };
	// Live before anything is awaited: what refuses a second press.
	holdLive(id);
	try {
		const open = await unlock(id, null);
		if (!open.ok) {
			letLive(id);
			return { started: false, why: open.why === 'gone' ? 'gone' : 'locked' };
		}
		const password = keptOf(id)?.password ?? null;
		const { holds } = open;
		const views = { shown: viewOf(holds, false), all: viewOf(holds, true) };
		const n = { shown: views.shown.series.length, all: views.all.series.length };
		const needs = { shown: needsOf(toldOff(holds)), all: needsOf(views.all) };
		const { install, edition, savedAt, app } = holds.manifest;
		tell(id, {
			locked: undefined,
			from: { install, edition, savedAt, app },
			step: 'copy',
			progress: { shown: [0, n.shown], all: [0, n.all] }
		});
		getDb()
			.prepare(
				`UPDATE imports SET state = 'running', started_at = ?, series_total = ? WHERE id = ?`
			)
			.run(Date.now(), n.shown, id);
		const reveal = opts.how?.reveal ?? false;
		// Into a library with nothing in it, as far as its reader sees, there is nothing
		// of theirs to keep: the file's settings come too.
		const bare = whatGoesIn(getDb(), reveal ? 'all' : 'shown').series === 0;
		const run = runTask(
			FILE_LABEL,
			(jobId, db) =>
				openInto(db, {
					id,
					jobId,
					stored: row.stored,
					password,
					pictures: opts.pictures !== false,
					how: {
						replace: false,
						reveal: false,
						takeRatings: false,
						...opts.how,
						takeSettings: bare || opts.how?.takeSettings === true
					},
					needs
				}),
			{
				covers: opts.covers,
				waiting: () => getDb().prepare(`UPDATE imports SET state = 'waiting' WHERE id = ?`).run(id)
			}
		);
		void run
			.then(() => (opts.covers ? readRepositories() : undefined))
			.catch((e: unknown) => failed(id, e))
			.finally(() => letLive(id))
			.catch((e: unknown) => console.error('[library file] its row could not be closed:', e));
		return { started: true };
	} catch (e) {
		letLive(id);
		throw e;
	}
}

/**
 * What the file's repositories list, which INSTALL needs. Only now: a file's
 * addresses are asked nothing before its reader opened it. One that doesn't
 * answer says so in EXTENSIONS, as any does.
 */
async function readRepositories(db = getDb()): Promise<void> {
	const unread = (table: string) =>
		(db.prepare(`SELECT id FROM ${table} WHERE checked_at IS NULL`).all() as { id: number }[]).map(
			(r) => r.id
		);
	try {
		const { refreshRepo } = await import('../engine/extensions.ts');
		const { refreshNovelRepo } = await import('../novels/plugins.ts');
		for (const id of unread('engine_repos')) await refreshRepo(id);
		for (const id of unread('novel_repos')) await refreshNovelRepo(id);
	} catch (e) {
		console.warn('[library file] its repositories were not read:', e);
	}
}

function failed(id: number, e: unknown): void {
	const why: FileOutcome['failure'] =
		e instanceof Stopped
			? e.why
			: isFull(e)
				? 'no-room'
				: e instanceof LibraryFileRefused
					? 'changed'
					: 'error';
	if (why === 'error') console.error('[library file] the open failed:', e);
	const db = getDb();
	clearOpening(id);
	// The copy was for an open that changed nothing: the one before it stays UNDO's.
	removeUndo(id);
	tell(id, { failure: why }, db);
	db.prepare(
		`UPDATE imports SET state = 'failed', finished_at = ? WHERE id = ? AND state IN ('running', 'waiting')`
	).run(Date.now(), id);
}

type Work = {
	id: number;
	jobId: number;
	stored: string;
	password: string | null;
	pictures: boolean;
	how: How;
	needs: { shown: Needs; all: Needs };
};

async function openInto(db: Database.Database, w: Work): Promise<void> {
	const { id, jobId } = w;
	db.prepare(`UPDATE imports SET state = 'running', job_id = ?, started_at = ? WHERE id = ?`).run(
		jobId,
		Date.now(),
		id
	);
	// What an open that died left goes back first, or this one's UNDO would not have it.
	tidyOpens(Date.now(), db);
	makeRoom();
	removeDatabase(undoPath(id));
	const copiedAt = Date.now();
	copyInto(db, undoPath(id));
	tell(id, { step: 'read', copiedAt, copyBytes: usedBytes(db) }, db);
	await cut?.('copied');

	removeDatabase(openingPath(id));
	const filled = new Database(openingPath(id));
	try {
		// Thrown away if anything goes wrong, so nothing of it waits for the disk.
		filled.pragma('journal_mode = MEMORY');
		filled.pragma('synchronous = OFF');
		filled.pragma('foreign_keys = ON');
		filled.pragma(`cache_size = ${CACHE}`);
		climb(filled);
		const progress = follow(db, id, jobId);
		await withFile(w.stored, w.password, (file) =>
			fillLibrary(
				filled,
				{ records: () => progress(file.records()) },
				{
					rootFor: rootsUnder(libraryRoot()),
					pictures: w.pictures ? sinkInto(join(highlightsArea().root, picturesOf(id))) : null,
					covers: (bytes) => adoptPicture(bytes, coversOf(id))
				}
			)
		);
	} finally {
		filled.close();
	}
	await cut?.('filled');
	swapIn(db, w, copiedAt);
	tidyAfter(id, w.stored);
}

/**
 * 64 MB of pages, where SQLite keeps 2: in a tab each one past that is read from
 * the browser's storage again, and a fill took longer by the square of its size.
 */
const CACHE = -64 * 1024;

/** Runs the step that writes the library with room to hold it. */
function roomy<T>(db: Database.Database, work: () => T): T {
	const before = db.pragma('cache_size', { simple: true }) as number;
	db.pragma(`cache_size = ${CACHE}`);
	try {
		return work();
	} finally {
		db.pragma(`cache_size = ${before}`);
	}
}

/** What the library weighs, without the room its file keeps of rows deleted. */
export function usedBytes(db: Database.Database): number {
	const n = (what: string) => db.pragma(what, { simple: true }) as number;
	return (n('page_count') - n('freelist_count')) * n('page_size');
}

/** Counts the series as they pass, shown and all, and writes it twice a second. */
function follow(db: Database.Database, id: number, jobId: number) {
	const now = fileOutcome(id, db);
	const [, shownOf] = now.progress?.shown ?? [0, 0];
	const [, allOf] = now.progress?.all ?? [0, 0];
	let shown = 0;
	let all = 0;
	let last = 0;
	const job = db.prepare(
		// Every reader draws the band, whatever reveal is: what shows, and no more.
		`UPDATE scan_jobs SET bytes_done = ?, bytes_total = ?, series_found = ? WHERE id = ?`
	);
	const row = db.prepare(`UPDATE imports SET series_done = ? WHERE id = ?`);
	const write = () => {
		last = Date.now();
		db.transaction(() => {
			tell(id, { step: 'write', progress: { shown: [shown, shownOf], all: [all, allOf] } }, db);
			job.run(shown, shownOf, shown, jobId);
			row.run(shown, id);
		})();
	};
	return async function* <R>(records: AsyncGenerator<Checked, R>): AsyncGenerator<Checked, R> {
		write();
		try {
			for (;;) {
				const { done, value } = await records.next();
				if (done) {
					write();
					return value;
				}
				yield value;
				if ('bytes' in value || value.t !== 'series' || value.v.browsed === true) continue;
				all++;
				if (value.v.hidden !== true) shown++;
				if (Date.now() - last > 500) {
					write();
					await cut?.('writing');
					// Let requests in: the page asks how far it is.
					await new Promise((r) => setImmediate(r));
				}
			}
		} finally {
			await records.return(undefined as never);
		}
	};
}

/**
 * The highlights' files, in a folder of the open's own until the rows that name
 * them are in. A clip's subtitle goes beside its copy, by the name a tab gives
 * one, made of its language and its number: nothing from the file names a file.
 */
function sinkInto(root: string): PictureSink {
	const FOLDER: Record<'copy' | 'still', Record<string, string>> = {
		copy: { webp: 'pages', mkv: 'clips' },
		still: { webp: 'stills', mkv: 'stills' }
	};
	return async ({ highlight, what, type, lang, k }) => {
		const rel =
			what === 'subtitle'
				? subtitleSidecar(`clips/${highlight}.mkv`, lang ?? '', k)
				: `${FOLDER[what][type]}/${highlight}.${type}`;
		const path = join(root, rel);
		mkdirSync(dirname(path), { recursive: true });
		const handle = await open(path, 'w');
		let closed = false;
		const close = async () => {
			if (closed) return;
			closed = true;
			await handle.close();
		};
		return {
			async write(bytes) {
				await handle.write(bytes);
			},
			async end() {
				await close();
				return rel;
			},
			async abort() {
				await close().catch(() => {});
				rmSync(path, { force: true });
			}
		};
	};
}

/**
 * The one step that changes the library. Everything in it is synchronous: no
 * request of this process runs between the ids being chosen and the commit.
 */
function swapIn(db: Database.Database, w: Work, copiedAt: number): void {
	const { id, jobId } = w;
	const area = highlightsArea();
	const waiting = join(area.root, picturesOf(id));
	const moved: string[] = [];
	const aside: [from: string, to: string][] = [];
	const work = () =>
		attached(db, undoPath(id), 'kept', () => {
			const above = idsAbove(db, 'kept', tops(db));
			const plan = planOpen(db, above, w.how);
			movePictures(waiting, area.root, plan.pictures, moved);
			// What REPLACE takes away goes aside, not out: UNDO brings it back.
			setAside(db, area.root, join(area.root, asideOf(id)), plan.unmarked, aside);
			db.transaction(() => {
				// Another process had its turn first.
				const again = idsAbove(db, 'kept', tops(db));
				if (Object.keys(above).some((k) => above[k as keyof Above] !== again[k as keyof Above]))
					throw new Error('library file: ids were given while it was swapped in');
				const took = takeIn(db, plan, { importId: id, jobId });
				// Named by their content, so one already here is the same picture, and stays if this fails.
				moved.push(...takePictures(coversOf(id), namedPictures(db)));
				// Of the shelves each view names, the ones that were made.
				const made = new Set(took.shelves);
				const withMade = (n: Needs): Needs => ({
					...n,
					shelves: n.shelves.filter((s) => made.has(s))
				});
				const needs = { shown: withMade(w.needs.shown), all: withMade(w.needs.all) };
				const at = Date.now();
				tell(
					id,
					{
						step: undefined,
						needs,
						settings: took.settings,
						top: took.top,
						copiedAt,
						...(w.how.replace ? { replaced: true as const } : {}),
						moved: took.moved,
						apart: took.apart
					},
					db
				);
				db.prepare(
					`UPDATE imports SET state = 'done', finished_at = ?, series_done = series_total, stored = '' WHERE id = ?`
				).run(at, id);
				// No IMPORT FINISHED band, whose TIDY NEW is about what a scan brought:
				// a library comes in as it was saved, its NEW shelf included.
				finishJob(db, jobId, 0);
				void cut?.('committing');
			}).immediate();
		});
	try {
		roomy(db, () => attached(db, openingPath(id), 'opened', work));
	} catch (e) {
		for (const path of moved) rmSync(path, { force: true });
		for (const [from, to] of aside) if (existsSync(to)) renameSync(to, from);
		throw e;
	}
}

/** Ids every open before gave, whose rows an UNDO may have taken since. */
const tops = (db: Database.Database): { series: number; entries: number }[] =>
	(
		db.prepare(`SELECT outcome FROM imports WHERE app = 'tsundoku'`).all() as { outcome: string }[]
	).flatMap((r) => (JSON.parse(r.outcome) as { file?: FileOutcome }).file?.top ?? []);

function movePictures(from: string, to: string, pictures: Pictures, moved: string[]): void {
	const ids = new Map(pictures.map((p) => [String(p.was), p.id]));
	for (const folder of ['pages', 'clips', 'stills']) {
		const dir = join(from, folder);
		if (!existsSync(dir)) continue;
		mkdirSync(join(to, folder), { recursive: true });
		for (const name of readdirSync(dir)) {
			// A clip's subtitle is `<id>.<lang>[.<k>].vtt`: all of it after the id stays.
			const dot = name.indexOf('.');
			const id = dot > 0 ? ids.get(name.slice(0, dot)) : undefined;
			// Here already: its own picture stays.
			if (id === undefined) continue;
			const path = join(to, folder, `${id}${name.slice(dot)}`);
			renameSync(join(dir, name), path);
			moved.push(path);
		}
	}
}

/**
 * Takes the pictures of `ids` out of the folders a sweep reads: a clip no row names
 * is deleted there (highlights/clips.ts, `sweepClips`).
 */
function setAside(
	db: Database.Database,
	root: string,
	to: string,
	ids: number[],
	aside: [string, string][]
): void {
	const of = db.prepare(
		`SELECT copy_path AS copy, still_path AS still FROM main.highlights WHERE id = ?`
	);
	// A clip's subtitles go with its copy: the lane's sweep takes those of a copy no row names.
	let clips: Folder | null = null;
	for (const id of ids) {
		const h = of.get(id) as { copy: string; still: string };
		const beside = h.copy.startsWith('clips/')
			? clipSidecars(h.copy, (clips ??= liveClips())).map((s) => `clips/${s.name}`)
			: [];
		for (const path of [h.copy, h.still, ...beside]) {
			const from = copyFile(path);
			if (!from || !existsSync(from)) continue;
			const there = join(to, path);
			mkdirSync(dirname(there), { recursive: true });
			renameSync(from, there);
			aside.push([from, there]);
		}
	}
}

/**
 * Back to where the rows that name them say, and only those: an UNDO has put its
 * rows back, and an open that died before its commit took none away.
 */
function bringBack(id: number, db: Database.Database): void {
	const root = highlightsArea().root;
	const from = join(root, asideOf(id));
	if (!existsSync(from)) return;
	// A clip's subtitles by the names set aside with its copy: the live folder has none of them.
	const named = new Set(highlightFiles(db, folderIn(join(from, 'clips'))));
	for (const folder of ['pages', 'clips', 'stills']) {
		const dir = join(from, folder);
		if (!existsSync(dir)) continue;
		mkdirSync(join(root, folder), { recursive: true });
		for (const name of readdirSync(dir)) {
			const there = join(root, folder, name);
			if (named.has(`${folder}/${name}`) && !existsSync(there)) renameSync(join(dir, name), there);
		}
	}
}

/**
 * The copy and the pictures set aside with it: gone together, but for a picture the
 * library still names, whichever step a process died at.
 */
function removeUndo(id: number, db: Database.Database = getDb()): void {
	bringBack(id, db);
	removeDatabase(undoPath(id));
	rmSync(join(highlightsArea().root, asideOf(id)), { recursive: true, force: true });
}

/** What the open made and no longer needs; each is litter if it stays, so none of it fails the open. */
function clearOpening(id: number): void {
	for (const clear of [
		() => removeDatabase(openingPath(id)),
		() => rmSync(join(highlightsArea().root, picturesOf(id)), { recursive: true, force: true }),
		() => rmSync(coversOf(id), { recursive: true, force: true })
	])
		try {
			clear();
		} catch (e) {
			console.warn('[library file] something it made stays until the next start:', e);
		}
}

/** It succeeded: only now does the open before it lose its UNDO. */
function tidyAfter(id: number, stored: string): void {
	forget(id);
	clearOpening(id);
	try {
		rmSync(stored, { force: true });
		for (const d of openDatabases()) if (d.what === 'undo' && d.id !== id) removeUndo(d.id);
	} catch (e) {
		console.warn('[library file] something it made stays until the next start:', e);
	}
}

// ---- UNDO ------------------------------------------------------------------------------

/** Until when an open can be undone, or null: undone already, followed by another, or past its week. */
export function undoUntil(id: number, now = Date.now(), db = getDb()): number | null {
	const row = importRow(id, db);
	const file = row?.outcome.file;
	if (row?.state !== 'done' || !file?.copiedAt || file.undone || row.finishedAt === null)
		return null;
	const until = row.finishedAt + UNDO_MS;
	return now < until && hasDatabase(undoPath(id)) ? until : null;
}

export type Undone = { undone: true } | { undone: false; why: 'gone' | 'busy' | 'error' };

/** One press at a time: a second waits for nothing and changes nothing. */
let undoing: number | null = null;

export async function undoOpen(id: number, now = Date.now()): Promise<Undone> {
	if (undoing !== null) return { undone: false, why: 'busy' };
	if (undoUntil(id, now) === null) return { undone: false, why: 'gone' };
	undoing = id;
	try {
		return await runTask(FILE_LABEL, async (jobId, db) => {
			// Asked again: another open may have had its turn while this one waited.
			const file = fileOutcome(id, db);
			if (undoUntil(id, now, db) === null || !file.copiedAt) return { undone: false, why: 'gone' };
			const path = undoPath(id);
			climbCopy(path);
			await cut?.('undoing');
			// The opened library's clips' subtitles go with their copies.
			const files = highlightFiles(db, liveClips());
			const chosen = choices(db);
			roomy(db, () =>
				attached(db, path, 'kept', () =>
					db
						.transaction(() => {
							pointersIndexed(db, () => putBack(db, file.copiedAt!));
							tell(id, { undone: Date.now() }, db);
							finishJob(db, jobId, 0);
						})
						.immediate()
				)
			);
			// Only once the rows that name them are back: a sweep takes a picture no row
			// names. A process that dies here leaves them for `tidyOpens`.
			await cut?.('undone');
			bringBack(id, db);
			const left = new Set(highlightFiles(db, liveClips()));
			unlinkCopies(files.filter((f) => !left.has(f)).flatMap((f) => copyFile(f) || []));
			removeUndo(id);
			// A tile made from a choice that has gone back is another's now.
			for (const [series, cover] of choices(db))
				if (chosen.get(series) !== cover) await refreshSeriesCover(series).catch(() => {});
			return { undone: true };
		});
	} catch (e) {
		console.error('[library file] the UNDO failed:', e);
		return { undone: false, why: 'error' };
	} finally {
		undoing = null;
	}
}

/** An app updated since the copy was made has a longer ladder. */
function climbCopy(path: string): void {
	const copy = new Database(path);
	try {
		climb(copy);
	} finally {
		copy.close();
	}
}

/** What is chosen for each series' tile, its own or a book's of it. */
const choices = (db: Database.Database): Map<number, string> =>
	new Map(
		(
			db
				.prepare(
					`SELECT s.id, json_array(s.cover_entry, s.cover_page, s.cover_picture, s.cover_cut,
						(SELECT json_group_array(json_array(e.id, e.cover_page, e.cover_picture, e.cover_cut)) FROM entries e
							WHERE e.series_id = s.id AND (e.cover_picture != '' OR e.cover_page IS NOT NULL))) AS cover
					FROM series s`
				)
				.all() as { id: number; cover: string }[]
		).map((r) => [r.id, r.cover])
	);

/**
 * What the rows name: copies and stills, and the subtitles beside a clip's copy
 * among [clips], a listing of the folder they are in now, the live one or the
 * one set aside.
 */
function highlightFiles(db: Database.Database, clips: Folder = new Map()): string[] {
	const named = (
		db
			.prepare(
				`SELECT copy_path AS p FROM highlights WHERE copy_path != ''
				UNION SELECT still_path FROM highlights WHERE still_path != ''`
			)
			.all() as { p: string }[]
	).map((r) => r.p);
	return [
		...named,
		...named.flatMap((p) =>
			p.startsWith('clips/') ? clipSidecars(p, clips).map((s) => `clips/${s.name}`) : []
		)
	];
}

/** A folder's names, or none where it isn't. */
function folderIn(dir: string): Folder {
	try {
		return folderOf(readdirSync(dir));
	} catch {
		return new Map();
	}
}
const liveClips = () => folderIn(highlightsArea().clips);

// ---- what is left behind ---------------------------------------------------------------

/**
 * Clears what a process that died left, copies past their week, and files nobody
 * opened: with the library's first page after a start and hourly from there, and
 * where the log is read.
 * Nothing of an open under way is touched.
 */
export function tidyOpens(now = Date.now(), db = getDb()): void {
	closeDeadImports(db, now);
	for (const d of openDatabases()) {
		if (importIsLive(d.id) || undoing === d.id) continue;
		if (d.what === 'open') dropUnnamedPictures(db);
		if (d.what === 'open') removeDatabase(d.path);
		else if (undoUntil(d.id, now, db) === null) removeUndo(d.id, db);
	}
	const root = highlightsArea().root;
	if (existsSync(root))
		for (const name of readdirSync(root)) {
			const aside = Number(/^\.undo-(\d+)$/.exec(name)?.[1] ?? NaN);
			if (
				!Number.isNaN(aside) &&
				!importIsLive(aside) &&
				undoing !== aside &&
				!hasDatabase(undoPath(aside))
			)
				removeUndo(aside, db);
		}
	for (const folder of [root, coverPicturesArea()])
		if (existsSync(folder))
			for (const name of readdirSync(folder)) {
				const id = /^\.opening-(\d+)$/.exec(name)?.[1];
				if (id && !importIsLive(Number(id)))
					rmSync(join(folder, name), { recursive: true, force: true });
			}
	// A file whose open is done, left by a process that died before it was removed.
	if (existsSync(importArea()))
		for (const name of readdirSync(importArea())) {
			const file = Number(/^(\d+)-/.exec(name)?.[1] ?? NaN);
			const row = Number.isNaN(file) ? null : importRow(file, db);
			if (row?.app === 'tsundoku' && row.state === 'done' && !importIsLive(file))
				rmSync(join(importArea(), name), { force: true });
		}
	// One that stopped can be opened again from its file, for a day.
	const DAY = 24 * 60 * 60 * 1000;
	for (const r of db
		.prepare(
			`SELECT id, stored FROM imports WHERE app = 'tsundoku' AND state = 'failed' AND stored != '' AND finished_at < ?`
		)
		.all(now - DAY) as { id: number; stored: string }[]) {
		rmSync(r.stored, { force: true });
		db.prepare(`UPDATE imports SET stored = '' WHERE id = ?`).run(r.id);
	}
}

let tidied = 0;
/** `tidyOpens` where the library is drawn: with the first page after a start, then once an hour. */
export function tidyNowAndThen(now = Date.now()): void {
	if (now - tidied < 60 * 60 * 1000) return;
	tidied = now;
	tidyOpens(now);
}

/**
 * Pictures an open had put in their place when its process died, before the rows
 * that name them were in: named by ids that were never given. The next
 * highlights would take those names, with their own pictures.
 */
function dropUnnamedPictures(db: Database.Database): void {
	const { highlights: given } = idsAbove(db, null, []);
	const area = highlightsArea();
	for (const dir of [area.pages, area.clips, area.stills]) {
		if (!existsSync(dir)) continue;
		for (const name of readdirSync(dir)) {
			// A clip's subtitles too, `<id>.<lang>[.<k>].vtt`, named from its copy.
			const id = /^(\d+)\.(?:webp|mkv|[^/]+\.vtt)$/.exec(name)?.[1];
			if (id && Number(id) > given) rmSync(join(dir, name), { force: true });
		}
	}
}

/** The band that says an open was cut off was drawn: it is said once. */
export function seeOpen(id: number, db = getDb()): void {
	const row = Number.isInteger(id) ? importRow(id, db) : null;
	if (row?.app === 'tsundoku' && row.state === 'failed') tell(id, { seen: true }, db);
}

/**
 * OPEN IT AGAIN: a new row on the same file, so the log keeps the one that
 * stopped. Its id, or null when the file is gone.
 */
export function openAgain(id: number, now = Date.now(), db = getDb()): number | null {
	const row = importRow(id, db);
	if (row?.app !== 'tsundoku' || row.state !== 'failed' || !row.stored || !existsSync(row.stored))
		return null;
	return db.transaction(() => {
		const next = Number(
			db
				.prepare(
					`INSERT INTO imports (created_at, app, file_name, file_bytes, made_at, stored, origin, state, outcome)
					VALUES (?, 'tsundoku', ?, ?, ?, ?, ?, 'read', '{}')`
				)
				.run(now, row.fileName, row.fileBytes, row.madeAt, row.stored, row.origin).lastInsertRowid
		);
		tell(id, { seen: true }, db);
		db.prepare(`UPDATE imports SET stored = '' WHERE id = ?`).run(id);
		return next;
	})();
}
