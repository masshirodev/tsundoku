import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import {
	backupBytes,
	backupFolder,
	downloadBytes,
	hasBackup,
	mihonRoot,
	planMihonBackup,
	planMihonFolder,
	planMihonSeries
} from './mihon.ts';
import { join, relative } from '../fspath.ts';
import { readdirSync } from 'node:fs';
import { isUnder } from '../paths.ts';
import { hentoidBytes, hentoidRoot, planHentoidFolder } from './hentoid.ts';
import { comicBytes, hasComics, planComicFolder } from './comics.ts';
import { epubBytes, epubRoot, planEpubFile, planEpubFolder } from './epub.ts';
import { animeBytes, animeSeriesDirs, planAnimeFolders, planAnimeSeries } from './anime.ts';
import { VIDEO_STORAGE } from '../../library/kinds.ts';
import { closeDeadJobs, ensureRoot, ensureNamedRoot, finishJob, writeSeries } from './write.ts';
import { droppedLine, type Dropped } from './fold.ts';
import type { KeptDrop } from './log.ts';
import { reconcileDuplicates } from '../duplicates.ts';
import { seriesHolding } from '../season-facts.ts';
import { folderBridge, startPickedScan } from './folder.ts';
import { forgetSourceUse } from '../library-sources.ts';
import { refreshCovers } from '../covers.ts';
import { refreshLinks } from '../catalogue.ts';
import type { PlannedSeries } from '../../import/plan.ts';
import { dataPaths } from '../data-dirs.ts';
import { HIDDEN_SQL } from '../visibility.ts';
import {
	addLeftovers,
	dropLeftoversLater,
	noLeftovers,
	removeSeries,
	touchedSql
} from '../remove-series.ts';

/**
 * Running an import (doc/IMPORT-MIHON.md, doc/IMPORT-HENTOID.md). One scan
 * job covers every device folder found under the library folder, one step
 * each, with the library's IMPORTING band following `scan_jobs`.
 */

/**
 * Where the library lives: a folder holding `<library>/Mihon` (a backup, and
 * tsundoku's downloads under `devices/tsundoku/`), `H/.Hentoid/` and the rest.
 */
export function libraryRoot(): string {
	return dataPaths().library;
}

export type Source = {
	name: 'Mihon' | 'Hentoid' | 'Library' | 'Folder' | (typeof VIDEO_STORAGE)[number]['folder'];
	/** What the band and the log call the job, when not the source's name: MIHON BACKUP. */
	label?: string;
	/** The job opened for it: IMPORT A BACKUP ties its row to the job. */
	started?(db: Database.Database, jobId: number): void;
	/**
	 * What the job's progress counts: bytes read (a scan), or series written (a
	 * backup, whose bytes are read in one go before anything is written). The
	 * job's `bytes_done`/`bytes_total` then hold series, and its label says so
	 * (MIHON BACKUP): the band reads `162 OF 384 SERIES`.
	 */
	counts?: 'series';
	/**
	 * After each series is written, inside its commit: IMPORT A BACKUP keeps which series it
	 * brought, and its place in the count. What it writes rolls back with the series, or with
	 * the commit, so only the database belongs here.
	 */
	written?(db: Database.Database, series: PlannedSeries, created: boolean): void;
	/**
	 * Once a commit has returned, with the series it wrote: what a source counts in memory
	 * (IMPORT A BACKUP's rated series and shelves, which its outcome reports) is counted
	 * here, so a commit that fails, or a series whose savepoint rolls back, counts nothing.
	 */
	committed?(batch: { series: PlannedSeries; created: boolean }[]): void;
	/**
	 * Another device's copy (doc/SYNC.md, "Other devices"): `devices/<name>/`
	 * under the library folder. Null for the library folder's own.
	 */
	device: string | null;
	root: string;
	/**
	 * Mihon's one root (doc/SYNC.md, "One root per source"): the library's
	 * backup, IMPORT A BACKUP and tsundoku's downloads all write to the root
	 * named `Mihon`, whatever its path, and make it here, the library's own
	 * `Mihon` folder, when there is none yet. Unset, a source's root is found by
	 * its path (the library folder's) or by name at its own folder (a device's).
	 */
	mihonRootAt?: string;
	/**
	 * A series' own root, when it isn't the Source's: IMPORT A BACKUP's anime
	 * and novels land where ADD puts them, its manga in Mihon's root (null).
	 * One job and one Source still, so the band counts the whole file.
	 */
	rootFor?(db: Database.Database, series: PlannedSeries): number | null;
	/**
	 * The plan is a phone app's backup file, chosen on OPEN A FILE: its words
	 * speak for the source whatever the key or the root (`writeSeries`'
	 * `phoneApp`, doc/SERIES.md, "Who speaks for the source"). A scan's are
	 * told by the writer's own rule.
	 */
	phoneApp?: boolean;
	/** The Hentoid root is hidden: its books show only with /reveal. */
	hidden: boolean;
	bytes(): Promise<number>;
	plan(
		progress: (p: { bytes: number; failed: boolean }) => void,
		now: number
	): Promise<{
		series: PlannedSeries[];
		skipped: number;
		backup?: string | null;
		/** After writing: mark what vanished from disk. */
		after?: (db: Database.Database, rootId: number) => void;
	}>;
	markMissing: boolean;
	/**
	 * The series one file of it belongs to, planned as `plan` plans it: what a
	 * download attaches at once (attachWritten). Only the sources tsundoku's
	 * own downloaders write to.
	 */
	planOne?(file: string, now: number): Promise<PlannedSeries[]>;
};

/**
 * Every source the library reads. The library folder's own: a Mihon backup, a
 * Hentoid copy, EPUBs, the episodes tsundoku downloaded. Then each folder
 * under `devices/`: tsundoku's own `Mihon/` (its downloads) and any device's
 * `Hentoid/` and `Library/` (doc/SYNC.md, "Other devices").
 */
export function sourcesIn(library: string): Source[] {
	const devices = join(library, 'devices');
	let names: string[] = [];
	try {
		names = readdirSync(devices, { withFileTypes: true })
			.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
			.map((d) => d.name)
			.sort();
	} catch {
		// No other device.
	}
	return [
		...sourcesAt(library, null, library),
		...names.flatMap((n) => sourcesAt(join(devices, n), n, library))
	];
}

/**
 * The entries of `rootId` whose files are in `folder`, named from there: what
 * one device's copy answers for, when another device's files share the root.
 */
/**
 * What earlier imports made of folders that turn out to hold no pages: an
 * entry planned from nothing but the thumbnail, and a series left with no
 * entries at all. An entry goes only while never opened, unrated and not a
 * favourite; a series only while the reader has not touched it
 * (`touchedSql`, remove-series.ts: a rating, a favourite, HIDE, a kind, cover
 * or fact set here, a shelf, a reading log, a Work, a link or a link
 * decision), and never a merge's placeholder. Not a delete: no tombstone,
 * so a download finished later imports as it would have.
 *
 * A link's rows and a Work's membership are the reader's answers: the
 * cascade would take them with the series, and a Work's delete would end the
 * Work it leaves with one (migration 61's trigger).
 */
export function prunePageless(
	db: Database.Database,
	rootId: number,
	folder: string,
	pageless: Set<string>
): { entries: number; series: number } {
	const all = db
		.prepare(
			`SELECT e.id, s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
			WHERE s.root_id = ? AND e.read_at IS NULL AND e.last_position IS NULL
				AND e.last_opened_at IS NULL AND e.rating = 0 AND e.favourite = 0`
		)
		.all(rootId) as { id: number; path: string; file: string }[];
	const drop = db.prepare(`DELETE FROM entries WHERE id = ?`);
	let entries = 0;
	for (const r of all) {
		const abs = join(r.path, r.file);
		if (isUnder(abs, folder) && pageless.has(relative(folder, abs))) {
			drop.run(r.id);
			entries += 1;
		}
	}
	const empty = db
		.prepare(
			`SELECT s.id FROM series s WHERE s.root_id = ? AND s.reserve_at IS NULL
				AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id)
				AND NOT ${touchedSql('s')}`
		)
		.pluck()
		.all(rootId) as number[];
	// Inside the import's transaction: their cover files go once it has ended.
	const left = noLeftovers();
	for (const id of empty) addLeftovers(left, removeSeries(db, id));
	dropLeftoversLater(db, left);
	return { entries, series: empty.length };
}

function entriesIn(
	db: Database.Database,
	rootId: number,
	folder: string
): { id: number; rel: string }[] {
	return (
		db
			.prepare(
				`SELECT e.id, s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id
				WHERE s.root_id = ? AND e.available = 1`
			)
			.all(rootId) as { id: number; path: string; file: string }[]
	)
		.map((r) => ({ id: r.id, abs: join(r.path, r.file) }))
		.filter((r) => isUnder(r.abs, folder))
		.map((r) => ({ id: r.id, rel: relative(folder, r.abs) }));
}

/**
 * A Hentoid folder as a source: the library folder's, a device's, or one
 * inside a folder the web edition's reader picked (import/folder.ts).
 */
export function hentoidSource(hentoid: string, device: string | null): Source {
	return {
		name: 'Hentoid',
		device,
		root: hentoid,
		hidden: true,
		markMissing: false,
		bytes: () => hentoidBytes(hentoid),
		plan: async (progress, now) => {
			const { series, folders, pageless } = await planHentoidFolder(hentoid, progress, now);
			return {
				series,
				skipped: 0,
				after: (db, rootId) => {
					// A book folder deleted from the device: its entries stay, not downloaded.
					for (const r of entriesIn(db, rootId, hentoid))
						if (!folders.has(r.rel))
							db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(r.id);
					// A folder with no pages was never a book: what an earlier
					// import made of it goes, unless the user touched it.
					prunePageless(db, rootId, hentoid, pageless);
				}
			};
		}
	};
}

function sourcesAt(library: string, device: string | null, home: string): Source[] {
	const out: Source[] = [];
	const mihon = mihonRoot(library);
	// Devices' `Mihon/` folders are not scanned; what a library reads from a
	// `Mihon/` folder is a backup, and tsundoku's own downloads in the one device it writes
	// (doc/IMPORT-MIHON.md, "Where it reads from"). A folder with no backup in
	// it is no source: a scan of it would find nothing and leave
	// no band, where refusing says where it looked. Asked here rather than in
	// the plan, so no job is opened for it and the same answer serves the
	// refusal's sentence.
	if (mihon && device === null && hasBackup(mihon))
		out.push({
			name: 'Mihon',
			device,
			root: mihon,
			mihonRootAt: join(home, 'Mihon'),
			hidden: false,
			// Nothing on disk is this source's to mark gone: a folder is not a device's copy.
			markMissing: false,
			bytes: () => backupBytes(mihon),
			plan: (progress, now) => planMihonBackup(mihon, now)
		});
	// tsundoku's own downloads, in Mihon's layout, read back the way they were
	// written (doc/DOWNLOADS.md): the one folder source left.
	if (mihon && device === 'tsundoku')
		out.push({
			name: 'Mihon',
			device,
			root: mihon,
			mihonRootAt: join(home, 'Mihon'),
			hidden: false,
			markMissing: true,
			bytes: () => downloadBytes(mihon),
			plan: (progress, now) => planMihonFolder(mihon, progress, now),
			planOne: (file, now) => planMihonSeries(mihon, file, now)
		});
	const hentoid = hentoidRoot(library);
	if (hentoid) out.push(hentoidSource(hentoid, device));
	// Moon+ Reader's books: every EPUB under Library/ (doc/IMPORT-EPUB.md).
	const books = epubRoot(library);
	if (books)
		out.push({
			name: 'Library',
			device,
			root: books,
			hidden: false,
			markMissing: false,
			bytes: () => epubBytes(books),
			plan: async (progress, now) => ({
				// Named from the device's own folder, so the same book on two devices
				// has one key (`epub:Library/…`).
				series: await planEpubFolder(books, library, progress, now),
				skipped: 0
			}),
			planOne: async (file, now) => [await planEpubFile(file, library, () => {}, now)]
		});
	// Episodes and films tsundoku downloaded, in Jellyfin's layout (doc/ANIME.md,
	// "Downloading"; doc/DOWNLOADS.md, "Where files go"): the library folder's
	// own, since only the server downloads them. One source a video kind,
	// each rooted at its own folder (`Anime/`, `Shows/`, `Movies/`), so a
	// file just written attaches under the root that holds it, and a file gone
	// from one is marked missing by that one alone. Named by the folder, as the
	// Anime root always was, so an install's existing root keeps its identity.
	if (device === null)
		for (const v of VIDEO_STORAGE) {
			if (animeSeriesDirs(library, v.kind).length === 0) continue;
			out.push({
				name: v.folder,
				device,
				root: join(library, v.folder),
				hidden: false,
				// An episode file deleted from the folder is NOT DOWNLOADED again; it still streams.
				markMissing: true,
				bytes: async () => animeBytes(library, v.kind),
				plan: async (progress, now) => ({
					series: planAnimeFolders(library, progress, now, v.kind),
					skipped: 0
				}),
				planOne: async (file, now) => planAnimeSeries(library, file, now, v.kind)
			});
		}
	// Loose comics beside them: every CBZ, CBR, 7z, tar and PDF under Library/ (doc/IMPORT-FORMATS.md, "Loose comics").
	if (books && hasComics(books))
		out.push({
			name: 'Library',
			device,
			root: books,
			hidden: false,
			markMissing: false,
			bytes: () => comicBytes(books),
			plan: async (progress, now) => ({
				series: await planComicFolder(books, library, progress, now),
				skipped: 0
			})
		});
	return out;
}

export type SourceSummary = {
	name: string;
	seriesCreated: number;
	seriesUpdated: number;
	entriesAdded: number;
	filesAttached: number;
	skipped: number;
	backup?: string | null;
	/**
	 * Works a fold took a series out of (doc/IMPORT-MIHON.md, "Both
	 * exist"): the user's grouping the import could not keep. `droppedLine`
	 * (fold.ts) is the line the summary prints for each.
	 */
	dropped: Dropped[];
};

export type ImportSummary = { jobId: number; failedFiles: number; sources: SourceSummary[] };

let running: Promise<ImportSummary> | null = null;
/**
 * Whether the running job is a scan of the library folder (runImport's) and
 * not one backup's import (runQueued's): only a scan is joined, because a
 * backup's job reads one file and never the folder.
 */
let runningScan = false;
/** A scan waiting its turn behind a backup's import: a second call joins it. */
let queuedScan: Promise<ImportSummary> | null = null;

/** The import under way, if one is: a caller whose files arrived after it began waits for it, then starts its own. */
export const importRunning = (): Promise<ImportSummary> | null => running;

/** Whether a scan asked for now waits its turn: a backup's import runs, or one is queued before it. */
export const scanWaits = (): boolean => queuedScan !== null || (running !== null && !runningScan);

/**
 * Whether a scan really is queued behind a backup's import:
 * someone asked for one and it has not started. Unlike `scanWaits`, false for
 * the whole of an IMPORT A BACKUP nobody asked a scan of. runImport sets the
 * queue synchronously when it queues and clears it just before the scan claims
 * its job, so this is true for exactly the wait.
 */
export const scanQueued = (): boolean => queuedScan !== null;

/**
 * How a scan runs: `sources` in place of the library folder's (a folder the
 * web edition's reader picked), and `beforeFinish`, written inside the job
 * just before it is marked finished. A screen that sees the job finished
 * stops asking after it, so whatever the scan's end reads must be written by
 * then: the picked folder's own record (series, files not read) was written
 * after, and a reload in between showed the scan over with nothing found.
 */
export type ScanOptions = {
	now?: number;
	covers?: boolean;
	sources?: () => Source[];
	beforeFinish?: (summary: ImportSummary) => void;
};

/**
 * Import every device folder under `library`. One at a time: a second call
 * while a scan runs gets the running one. While a backup's import runs, the
 * scan waits its turn and then reads the folder itself (one job each), and a
 * call while it waits gets the waiting one.
 */
export function runImport(library: string, opts: ScanOptions = {}): Promise<ImportSummary> {
	if (running && runningScan) return running;
	if (queuedScan) return queuedScan;
	if (!running) return claimScan(library, opts);
	const turn = (async () => {
		while (running) await running.catch(() => {});
		queuedScan = null;
		return claimScan(library, opts);
	})();
	queuedScan = turn;
	return turn;
}

/**
 * Open the scan's own job; nothing runs (the caller has made sure). The
 * sources are the library folder's, or what `opts.sources` names (a folder
 * the web edition's reader picked, import/folder.ts), asked for when the
 * scan claims its turn.
 */
function claimScan(library: string, opts: ScanOptions) {
	runningScan = true;
	const job = run(
		opts.sources?.() ?? sourcesIn(library),
		opts.now ?? Date.now(),
		opts.beforeFinish
	).finally(() => {
		running = null;
		runningScan = false;
	});
	running = job;
	if (opts.covers) afterImport(job);
	return job;
}

/**
 * One source run as its own job once nothing else runs (IMPORT A
 * BACKUP). One import or scan at a time, as runImport keeps it; this one
 * waits its turn rather than joining the running one, because it reads a file
 * the running one knows nothing of. `waiting` is called when it has to wait.
 */
export async function runQueued(
	source: Source,
	opts: { covers?: boolean; waiting?: () => void } = {}
): Promise<ImportSummary> {
	if (running || queuedScan) opts.waiting?.();
	// A scan queued first goes first: it is awaiting the same promise, ahead.
	while (running) await running.catch(() => {});
	runningScan = false;
	const job = run([source], Date.now()).finally(() => {
		running = null;
	});
	running = job;
	if (opts.covers) afterImport(job);
	return job;
}

/**
 * Work that isn't a planned source's, as its own job and in the same turn: a
 * library file opened, or its UNDO (library-file/open.ts). It waits as
 * `runQueued` does. The job is finished by the work itself, in the transaction
 * that changes the library; one it left open is closed here, as a run that brought nothing.
 */
export async function runTask<T>(
	label: string,
	work: (jobId: number, db: Database.Database) => Promise<T>,
	opts: { covers?: boolean; waiting?: () => void } = {}
): Promise<T> {
	if (running || queuedScan) opts.waiting?.();
	while (running) await running.catch(() => {});
	runningScan = false;
	const db = getDb();
	closeDeadJobs(db);
	const jobId = Number(
		db
			.prepare(`INSERT INTO scan_jobs (started_at, source_label, steps, step) VALUES (?, ?, 1, 1)`)
			.run(Date.now(), label).lastInsertRowid
	);
	let out: T;
	const job = (async (): Promise<ImportSummary> => {
		try {
			out = await work(jobId, db);
			return { jobId, failedFiles: 0, sources: [] };
		} finally {
			db.prepare(
				`UPDATE scan_jobs SET finished_at = ?, dismissed_at = ? WHERE id = ? AND finished_at IS NULL`
			).run(Date.now(), Date.now(), jobId);
			forgetSourceUse();
		}
	})().finally(() => {
		running = null;
	});
	running = job;
	if (opts.covers) afterImport(job);
	await job;
	return out!;
}

function afterImport(running: Promise<ImportSummary>): void {
	// Covers follow the scan, in the background: the library is usable at once,
	// and tiles gain their covers as they're made (doc/COVERS.md). Opt-in, so
	// the specs never write to the library disk or reach the internet.
	// Catalogue links go first (doc/LINKS.md): a series linked in this pass
	// has its cover from the link in the same pass.
	void running
		.then(() =>
			refreshLinks({ log: (line) => console.log(`[import] ${line}`) }).catch((e: unknown) => {
				console.error('tsundoku: links after the scan failed:', e);
			})
		)
		// The user's lists, when signed in: links and what each says (doc/TRACKING.md).
		.then(() => import('../tracking.ts').then((t) => t.readLists()))
		// Novels and comics to Ranobe: links by id, editions, units, reads (doc/RANOBE.md).
		.then(() =>
			import('../ranobe.ts').then((r) =>
				r.syncRanobe().catch((e: unknown) => console.error('tsundoku: Ranobe pass failed:', e))
			)
		)
		.then(() => refreshCovers())
		.catch((e: unknown) => {
			console.error('tsundoku: covers after the scan failed:', e);
		});
}

/**
 * Another device's copy joins the library folder's root of the same name:
 * one hidden Hentoid shelf, and a grouped book found on either.
 */
/** Whether SQL's rule reads this series as hidden: its own flag, or its root's. */
/** A Work's parts as the log keeps them (`KeptDrop.parts`): each by id and `added_at`. */
function partsOf(
	db: Database.Database,
	workId: number,
	workAt: number
): { seriesId: number; seriesAt: number }[] {
	return db
		.prepare(
			`SELECT s.id AS seriesId, s.added_at AS seriesAt FROM work_series ws
			JOIN works w ON w.id = ws.work_id JOIN series s ON s.id = ws.series_id
			WHERE w.id = ? AND w.created_at = ? ORDER BY ws.position, s.id`
		)
		.all(workId, workAt) as { seriesId: number; seriesAt: number }[];
}

function hiddenNow(db: Database.Database, id: number): boolean {
	const row = db
		.prepare(
			`SELECT ${HIDDEN_SQL} AS hidden FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`
		)
		.get(id) as { hidden: number } | undefined;
	return (row?.hidden ?? 0) !== 0;
}

function rootOf(db: Database.Database, source: Source): number {
	if (source.mihonRootAt) return ensureNamedRoot(db, 'Mihon', source.mihonRootAt, source.hidden);
	return source.device
		? ensureNamedRoot(db, source.name, source.root, source.hidden)
		: ensureRoot(db, source.name, source.root, source.hidden);
}

/**
 * What tsundoku's own downloaders just wrote, attached at once
 * (doc/DOWNLOADS.md, "Attaching"): each file's series planned by the source
 * that holds it, exactly as a scan plans it, and written by the same writer
 * with the same root and the same marking of what's gone. A later scan reads
 * the same files and changes nothing; it stays the cross-check, and the way
 * in for anything that arrives otherwise.
 *
 * Returns the files no source could take, which the caller leaves to a scan.
 */
export async function attachWritten(
	library: string,
	files: string[],
	now = Date.now()
): Promise<string[]> {
	const db = getDb();
	const sources = sourcesIn(library);
	const left: string[] = [];
	const touched = new Set<number>();
	// One plan per series: a batch of chapters is one folder.
	const planned = new Set<string>();
	let created = false;
	for (const file of files) {
		// The innermost root holding it: a device's own folder sits inside the
		// library's, so the deepest match is the one that owns the file.
		const source = sources
			.filter((s) => s.planOne && isUnder(file, s.root))
			.sort((a, b) => b.root.length - a.root.length)[0];
		if (!source) {
			left.push(file);
			continue;
		}
		const series = await source.planOne!(file, now);
		if (series.length === 0) left.push(file);
		const rootId = rootOf(db, source);
		for (const s of series) {
			if (planned.has(s.path)) continue;
			planned.add(s.path);
			const r = writeSeries(
				s,
				{
					rootId,
					jobId: null,
					now,
					markMissing: source.markMissing,
					deviceRoot: source.root,
					addedHidden: true
				},
				db
			);
			for (const d of r.dropped ?? []) console.log(`[import] ${droppedLine(d)}`);
			if (r.created) created = true;
			// The series that holds the key: a group, for a book in one.
			const id = seriesHolding(s.originKey, db);
			if (id) touched.add(id.id);
		}
	}
	if (touched.size > 0) reconcileDuplicates([...touched], db);
	// As a run does: BROWSE's per-source counts (`mostlyHidden`) are asked
	// again once a series is new, ADDED HIDDEN's hidden ones included.
	if (created) forgetSourceUse();
	return left;
}

/** How much one commit holds: it has the write lock while it lasts. */
const BATCH = 20;
const BATCH_MS = 250;

async function run(
	sources: Source[],
	now: number,
	beforeFinish?: (summary: ImportSummary) => void
): Promise<ImportSummary> {
	const db = getDb();
	// A job left unfinished by a process that died is over.
	closeDeadJobs(db, now);
	const jobId = Number(
		db
			.prepare(`INSERT INTO scan_jobs (started_at, source_label, steps, step) VALUES (?, ?, ?, 1)`)
			.run(
				now,
				[...new Set(sources.map((s) => s.label ?? s.name.toUpperCase()))].join(' + '),
				sources.length
			).lastInsertRowid
	);
	for (const s of sources) s.started?.(db, jobId);
	const p = { bytesDone: 0, bytesTotal: 0, seriesFound: 0, failedFiles: 0, step: 1 };
	const update = db.prepare(
		`UPDATE scan_jobs SET bytes_done = @bytesDone, bytes_total = @bytesTotal, series_found = @seriesFound,
			failed_files = @failedFiles, step = @step WHERE id = @id`
	);
	const flush = () => update.run({ ...p, id: jobId });
	const summary: ImportSummary = { jobId, failedFiles: 0, sources: [] };
	let created = 0;
	/** Every Work dropped so far, across sources, for a run that throws part-way. */
	const dropping: KeptDrop[] = [];

	try {
		for (const s of sources) p.bytesTotal += await s.bytes();
		flush();
		for (const [i, source] of sources.entries()) {
			p.step = i + 1;
			flush();
			let last = 0;
			const plan = await source.plan(({ bytes, failed }) => {
				p.bytesDone += bytes;
				if (failed) p.failedFiles += 1;
				if (Date.now() - last > 500) {
					last = Date.now();
					flush();
				}
			}, now);
			if (source.counts === 'series') {
				p.bytesTotal += plan.series.length;
				flush();
			}
			const rootId = rootOf(db, source);
			const out: SourceSummary = {
				name: source.device ? `${source.name} · ${source.device}` : source.name,
				seriesCreated: 0,
				seriesUpdated: 0,
				entriesAdded: 0,
				filesAttached: 0,
				skipped: plan.skipped,
				backup: plan.backup,
				dropped: []
			};
			const writeOne = db.transaction((series: PlannedSeries) => {
				const r = writeSeries(
					series,
					{
						rootId: source.rootFor?.(db, series) ?? rootId,
						jobId,
						now,
						markMissing: source.markMissing,
						deviceRoot: source.root,
						addedHidden: true,
						phoneApp: source.phoneApp
					},
					db
				);
				source.written?.(db, series, r.created);
				return {
					...r,
					kept: (r.dropped ?? []).map((d) => ({
						...d,
						hiddenAtFold: hiddenNow(db, d.seriesId),
						parts: d.ended ? [] : partsOf(db, d.workId, d.workAt)
					}))
				};
			});
			/** Where a batch stopped, what threw, and what it wrote and dropped, for after its commit. */
			type Batch = {
				next: number;
				threw: unknown[];
				wrote: { series: PlannedSeries; created: boolean }[];
				dropped: Dropped[];
			};
			/**
			 * Several series in one commit, each whole with its place in the count or not
			 * there at all. A commit is what is slow in a tab (doc/IMPORT-BACKUP.md, "How
			 * long it takes"). One that throws leaves those before it written. Nothing is
			 * awaited here, or another request's writes would join it.
			 *
			 * The counts are bumped as each series is written, so the band's flush inside the
			 * commit is right the moment it lands, with no commit of its own. What the drop
			 * lines and the source's `committed` say waits for the commit to return.
			 */
			const writeSome = db.transaction((from: number): Batch => {
				const since = Date.now();
				const batch: Batch = { next: from, threw: [], wrote: [], dropped: [] };
				while (batch.next < plan.series.length) {
					const series = plan.series[batch.next];
					let r: ReturnType<typeof writeOne>;
					try {
						r = writeOne(series);
					} catch (e) {
						batch.threw.push(e);
						break;
					}
					batch.next += 1;
					batch.wrote.push({ series, created: r.created });
					if (r.created) out.seriesCreated += 1;
					else out.seriesUpdated += 1;
					if (source.counts === 'series') p.bytesDone += 1;
					out.entriesAdded += r.entriesAdded;
					out.filesAttached += r.filesAttached;
					dropping.push(...r.kept);
					out.dropped.push(...(r.dropped ?? []));
					batch.dropped.push(...(r.dropped ?? []));
					// The band counts arrivals ("N SERIES SO FAR") and is shown while
					// reveal may be off: nothing hidden, by series or by root, counts.
					// A series its source's ADDED HIDDEN hid is hidden too.
					if (r.created && !series.hidden && !r.addedHidden && !source.hidden) p.seriesFound += 1;
					if (batch.next - from >= BATCH || Date.now() - since >= BATCH_MS) break;
				}
				// A series that threw leaves those before it to commit, and the count of them.
				flush();
				return batch;
			});
			for (let at = 0; at < plan.series.length;) {
				// What the batch moves in memory, put back if its commit fails: the database
				// rolls back by itself (better-sqlite3's transaction, and web/sqlite.js', run
				// ROLLBACK when COMMIT throws), and the outer catch's flush would otherwise
				// write a count of series that are not there.
				const before = {
					kept: dropping.length,
					seriesFound: p.seriesFound,
					bytesDone: p.bytesDone,
					seriesCreated: out.seriesCreated,
					seriesUpdated: out.seriesUpdated,
					entriesAdded: out.entriesAdded,
					filesAttached: out.filesAttached,
					dropped: out.dropped.length
				};
				let some: Batch;
				try {
					some = writeSome.immediate(at);
				} catch (e) {
					// The commit itself failed: none of it stands, nor its place in any count,
					// and the log names no fold of it.
					dropping.length = before.kept;
					p.seriesFound = before.seriesFound;
					p.bytesDone = before.bytesDone;
					out.seriesCreated = before.seriesCreated;
					out.seriesUpdated = before.seriesUpdated;
					out.entriesAdded = before.entriesAdded;
					out.filesAttached = before.filesAttached;
					out.dropped.length = before.dropped;
					throw e;
				}
				for (const d of some.dropped) console.log(`[import] ${droppedLine(d)}`);
				source.committed?.(some.wrote);
				if (some.threw.length > 0) throw some.threw[0];
				at = some.next;
				// Let requests in between batches: the library polls this job.
				if (at < plan.series.length) await new Promise((r) => setImmediate(r));
			}
			plan.after?.(db, rootId);
			created += out.seriesCreated;
			summary.sources.push(out);
		}
		// Once every source is in: a chapter from two scanlators is one chapter.
		reconcileDuplicates(undefined, db);
		summary.failedFiles = p.failedFiles;
		p.bytesDone = p.bytesTotal;
		flush();
		beforeFinish?.(summary);
		finishJob(db, jobId, created, dropping);
		// BROWSE's per-source counts (and so `mostlyHidden`) are asked again:
		// the run added series, and ADDED HIDDEN may have hidden some.
		forgetSourceUse();
		return summary;
	} catch (e) {
		flush();
		// Each series before the throw was written, so a fold of one of them
		// stands: the log names what it dropped, the source that threw
		// included (`dropping`), as it would at the end.
		db.prepare(
			`UPDATE scan_jobs SET finished_at = ?, failed_files = failed_files + 1, dropped = ? WHERE id = ?`
		).run(Date.now(), JSON.stringify(dropping), jobId);
		throw e;
	}
}

/**
 * Where a scan with nothing to import looked: the library folder, and, when it
 * has a `Mihon/` folder, the folder in it a backup is read from, so an
 * empty `Mihon/` answers with where the backup should have been.
 */
export type Looked = { looked: string; backups: string | null };

export function whereItLooked(root: string): Looked {
	const mihon = mihonRoot(root);
	return { looked: root, backups: mihon ? backupFolder(mihon) : null };
}

/**
 * The sentence a refused scan shows (START SCAN, RESCAN, `/scan`): what it
 * found nothing in, by the folders it read.
 */
export function nothingToImport(l: Looked): string {
	return l.backups
		? `NOTHING TO IMPORT · NO BACKUP IN ${l.backups} AND NO H/.Hentoid/ FOLDER IN ${l.looked}`
		: `NOTHING TO IMPORT · NO Mihon/ FOLDER OR H/.Hentoid/ FOLDER IN ${l.looked}`;
}

/**
 * START SCAN and `/scan`: start the import in the background and return at
 * once. `started: false` when there is nothing to import, with where it looked;
 * `waiting` when a backup's import runs first and the scan starts after it.
 */
export function startScan(
	root = libraryRoot()
): { started: true; waiting: boolean } | ({ started: false; message: string } & Looked) {
	// The web edition reads the folder its reader picked, by its own sources
	// (import/folder.ts): every door that starts a scan comes here.
	const picked = folderBridge();
	if (picked) {
		const r = startPickedScan(picked);
		return r.started ? r : { ...r, looked: root, backups: null };
	}
	if (sourcesIn(root).length === 0) {
		const looked = whereItLooked(root);
		return { started: false, ...looked, message: nothingToImport(looked) };
	}
	const waiting = scanWaits();
	runImport(root, { covers: true })
		// New books are compared with the rest (doc/DUPLICATE-BOOKS.md). Loaded
		// here, not above: finding also runs from a plain node script.
		.then(() => import('../dupes.ts'))
		.then(({ findDuplicates }) =>
			findDuplicates({ log: (line) => console.log(`[import] ${line}`) })
		)
		.catch((e: unknown) => {
			// The job row is already marked finished with a failure; the log says why.
			console.error('[import] failed:', e);
		});
	return { started: true, waiting };
}

/** What START SCAN and RESCAN say when the scan waits its turn behind a backup's import. */
export const SCAN_WAITS = 'WAITING · THE SCAN STARTS WHEN THE BACKUP’S IMPORT ENDS';

/**
 * RESCAN's WAITING line as the sidebar draws it: the sentence while a
 * scan someone asked for is queued behind a backup's import (`scanQueued`, the
 * queue itself), and null before anyone asks and once it has started. Not
 * `scanWaits`: that answers whether a scan asked for now would wait, which is
 * true for a backup's whole import even when nobody pressed RESCAN.
 * The layout's load hands it over on every page.
 */
export const scanWaitsLine = (): string | null => (scanQueued() ? SCAN_WAITS : null);
