import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { HIDDEN_SQL, visibleWhere } from '../visibility.ts';
import { droppedLine, type Dropped } from './fold.ts';
import type { StartImport } from '../../library/start.ts';
import { FILE_LABEL } from '../../library-file/name.ts';
import { sourceOfKey } from '../../library/downloads.ts';
import { kindUnit } from '../../library/kinds.ts';
import type { Kind } from '../../library/types.ts';
import {
	EXTENSIONS_TABS,
	extensionsTabOf,
	type MissingSource
} from '../../import/backup-preview.ts';
import { whatIsHere } from '../library-file/here.ts';
import { tidyOpens } from '../library-file/open.ts';
import { fileEntry, type FileEntry } from '../library-file/opened.ts';
import {
	closeDeadImports,
	importRow,
	type ImportOutcome,
	type ImportRow,
	type ImportState
} from './backup.ts';

/**
 * The IMPORT LOG (doc/IMPORT-BACKUP.md, "The log"): every import of a backup
 * and every scan, newest first, a running or waiting one too. Counts are read
 * through `series` and its root, so a series deleted since stops counting.
 *
 * An import takes everything, whatever the reveal mode, and its report says so:
 * with reveal off, what belongs to hidden series is counted apart
 * (`HiddenReport`, the section `HiddenFold.svelte` draws) and named nowhere.
 * Hidden means hidden on this screen too: the entry's own counts and lines
 * leave it out, and its titles and Work names appear only with reveal on.
 */

/**
 * What a job brought that belongs to hidden series, with reveal off: how many
 * and nothing else. Null when there is none, and
 * always with reveal on, where the entry's own counts and lines say it all.
 */
export type HiddenReport = {
	/** New series, hidden now. */
	fresh: number;
	/** Series already here and merged, hidden now. */
	merged: number;
	noSource: number;
	/** Lines of WORKS kept off the list because they name something hidden. */
	dropped: number;
};

/** What an import brought, as the viewer may see it. */
export type ImportCounts = {
	/** New series. */
	fresh: number;
	/** Series already here, merged. */
	merged: number;
	/** Series it brought whose source no installed extension provides now. */
	noSource: number;
};

/**
 * SQL: series `alias` has a source nothing installed provides, by its key's
 * family: a `mihon:` or an `aniyomi:` key against the extensions' sources
 * (one table holds both), an `lnreader:` one against the plugins, each loaded
 * and not failed. A key no family reads has none. The prefix is compared
 * exactly: a plugin id may hold `_`, which LIKE reads as any one character.
 */
export const lacksSource = (alias: string): string => `(NOT EXISTS (
	SELECT 1 FROM engine_sources es JOIN engine_extensions e ON e.pkg = es.pkg
	WHERE e.failed = '' AND (substr(${alias}.origin_key, 1, length(es.id) + 7) = 'mihon:' || es.id || ':'
		OR substr(${alias}.origin_key, 1, length(es.id) + 9) = 'aniyomi:' || es.id || ':'))
	AND NOT EXISTS (
		SELECT 1 FROM novel_plugins np WHERE np.failed = ''
			AND substr(${alias}.origin_key, 1, length(np.id) + 10) = 'lnreader:' || np.id || ':'))`;

export function importCounts(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): ImportCounts {
	const r = db
		.prepare(
			`SELECT
				COALESCE(SUM(i.created), 0) AS fresh,
				COALESCE(SUM(1 - i.created), 0) AS merged,
				COALESCE(SUM(${lacksSource('s')}), 0) AS noSource
			FROM import_series i JOIN series s ON s.id = i.series_id JOIN roots r ON r.id = s.root_id
			WHERE i.import_id = ? AND ${visibleWhere(reveal)}`
		)
		.get(id) as ImportCounts;
	return r;
}

/**
 * The units the series an import brought count their entries in, of those the
 * viewer may see: `kindUnit`'s long word (CHAPTER, EPISODE, VOLUME), each once,
 * sorted. The result's 03 names the one unit no files came in of. A kind with
 * no unit (a film) adds none, and with reveal off a unit only hidden series
 * have is not given: it would say what kind of series is hidden.
 */
export function importUnits(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): string[] {
	const kinds = db
		.prepare(
			`SELECT DISTINCT s.kind
			FROM import_series i JOIN series s ON s.id = i.series_id JOIN roots r ON r.id = s.root_id
			WHERE i.import_id = ? AND ${visibleWhere(reveal)}`
		)
		.pluck()
		.all(id) as Kind[];
	return [...new Set(kinds.map((k) => kindUnit(k).long).filter(Boolean))].sort();
}

/**
 * The sources an import's series still lack, by name: the ones it lacked when
 * it ran, less any installed since. Named from what the file called them.
 */
export function sourcesLacking(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): string[] {
	const row = importRow(id, db);
	return row ? lackingSources(row, reveal, db).map((x) => x.name) : [];
}

/**
 * An import's row as a viewer may be sent it. Both the log's entry and the
 * result page send this, never the stored row.
 *
 * - `noSource`: only the sources a series this viewer may see still lacks
 *   (`sourcesLacking`'s rule), each with the EXTENSIONS tabs those series'
 *   keys are on (`lackingSources`). With reveal off a source only a hidden
 *   series needs is not named, and a tab only a hidden series needs is not
 *   given: the name and the family are the series' trail.
 * - `shelves`: with reveal on, as stored. With reveal off, a name stays only
 *   while a series this import created, that the viewer may see, is on a
 *   shelf of that name now, matched as `ensureShelf` found it, so without
 *   regard to case (`visibleShelves`). A shelf only hidden
 *   series are on is not named, and neither is one the visible series were
 *   taken off since, or one renamed or deleted: like the sources, it reads
 *   the present, and fails toward hiding.
 * - `rated`: with reveal on, as stored. With reveal off, the series among them this
 *   viewer may see (`visibleRated`).
 *
 * Each field is filtered on its own: an import that lacked no source still
 * has its shelves filtered, which is the usual case.
 */
export function visibleRow(
	row: ImportRow,
	reveal: boolean,
	db: Database.Database = getDb()
): ImportRow {
	const outcome = { ...row.outcome };
	if (outcome.noSource) outcome.noSource = lackingSources(row, reveal, db);
	if (outcome.shelves && !reveal) outcome.shelves = visibleShelves(row, db);
	if (outcome.rated !== undefined && !reveal) outcome.rated = visibleRated(row, db);
	return { ...row, outcome };
}

/**
 * How many series the import rated, of those this viewer may see: the visible series it
 * created that have a rating now. Which ones a category rated is not kept, and one rated
 * since by the reader would be counted too, so it is never more than the number stored.
 * It can be less: a rating taken off since, or a rated series deleted, is not counted.
 */
function visibleRated(row: ImportRow, db: Database.Database): number {
	const now = db
		.prepare(
			`SELECT COUNT(*) FROM import_series i JOIN series s ON s.id = i.series_id
			JOIN roots r ON r.id = s.root_id
			WHERE i.import_id = ? AND i.created = 1 AND s.rating > 0 AND ${visibleWhere(false)}`
		)
		.pluck()
		.get(row.id) as number;
	return Math.min(now, row.outcome.rated ?? 0);
}

/**
 * The stored shelf names a visible series this import created is on now.
 * Only created series vouch for a name, since `outcome.shelves` was only
 * ever filled from them (backup.ts, `committed`): a visible series merged into
 * and put by hand on a shelf of the same name must not name a shelf a hidden
 * created series brought. Matched as `ensureShelf` finds a shelf, by
 * `c.name = ?`, so with the column's own `COLLATE NOCASE`: the file's
 * `to read` went onto a `To Read` already here, and is named while a visible
 * series is on it. One query over the import's series, whatever the count of
 * names; the stored names and their order are what is sent.
 */
function visibleShelves(row: ImportRow, db: Database.Database): string[] {
	const shelves = row.outcome.shelves ?? [];
	if (shelves.length === 0) return [];
	const kept = new Set(
		db
			.prepare(
				`SELECT DISTINCT j.key FROM json_each(?) j
				WHERE EXISTS (
					SELECT 1 FROM import_series i JOIN series s ON s.id = i.series_id
					JOIN roots r ON r.id = s.root_id
					JOIN collection_series cs ON cs.series_id = s.id
					JOIN collections c ON c.id = cs.collection_id
					WHERE i.import_id = ? AND i.created = 1 AND ${visibleWhere(false)}
						AND c.name = j.value)`
			)
			.pluck()
			.all(JSON.stringify(shelves), row.id) as number[]
	);
	return shelves.filter((_, i) => kept.has(i));
}

/**
 * The stored sources a series of the import that the viewer may see still
 * lacks, each with the EXTENSIONS tabs those series' keys are on
 * (`extensionsTabOf`, the preview's own rule), in EXTENSIONS' order. The tab is
 * read from the keys, never from the stored id: an id is a bare number for a
 * Mihon and an Aniyomi source alike, and one id can be both, so a source a
 * manga and an anime of this import lack gives both tabs.
 */
function lackingSources(
	row: ImportRow,
	reveal: boolean,
	db: Database.Database
): { id: string; name: string; tabs: MissingSource['tab'][] }[] {
	// Each key's source as the outcome names it (`sourceIdOf`): a number, or `ln:<plugin>`.
	const tabs = new Map<string, Set<MissingSource['tab']>>();
	const keys = db
		.prepare(
			`SELECT DISTINCT s.origin_key
			FROM import_series i JOIN series s ON s.id = i.series_id JOIN roots r ON r.id = s.root_id
			WHERE i.import_id = ? AND s.origin_key IS NOT NULL AND ${visibleWhere(reveal)}
				AND ${lacksSource('s')}`
		)
		.pluck()
		.all(row.id) as string[];
	for (const key of keys) {
		const id = sourceOfKey(key);
		if (id === null) continue;
		const of = tabs.get(id) ?? new Set();
		of.add(extensionsTabOf(key));
		tabs.set(id, of);
	}
	return (row.outcome.noSource ?? []).flatMap((x) => {
		const of = tabs.get(x.id);
		return of ? [{ ...x, tabs: EXTENSIONS_TABS.filter((t) => of.has(t)) }] : [];
	});
}

/**
 * One Work a job's folds took a series out of (migration 71): the line the
 * summary printed (`droppedLine`), and the Work's id while that Work still
 * exists and the viewer may see it, so the line can open it.
 */
export type DroppedEntry = { line: string; workId: number | null };

/**
 * A drop as the job's row keeps it: fold.ts's record, whether the survivor
 * was hidden the moment the fold finished, and the parts the Work still had
 * then (both written by `runQueued`). A fold hides the survivor when the part
 * folded in was hidden, so `hiddenAtFold` remembers a Work hidden at the fold
 * once the Work has ended and its parts are plain series. `parts` (each by id
 * and `added_at`, as ids are reused) remembers what the Work was made of, so
 * a Work hidden whole after the fold and ended after that is still known as
 * hidden while any of them is (a Work is hidden whole, never in part); empty
 * for a Work the fold itself ended. Each is absent on a job from before it
 * was kept: nothing recorded it.
 */
export type KeptDrop = Dropped & {
	hiddenAtFold?: boolean;
	parts?: { seriesId: number; seriesAt: number }[];
};

/**
 * What a job's folds dropped, as the viewer may see it, and how many lines
 * that leaves out for belonging to something hidden. Hidden means hidden, and
 * with reveal off a line is drawn only when two things hold. First, its
 * survivor (the fold's own series) is visible now: a survivor deleted since,
 * or whose id another series has taken (`series.id` is reused, so the id
 * counts only with its `added_at`), cannot be read either way, and is shown
 * only with reveal on. Second, when the dropped Work still exists (its id
 * **and** `created_at` match a `works` row, and it did not end at the fold),
 * it has a visible part now. The second exists because a Work can be hidden
 * after its fold: the line prints that Work's name, and a Work that kept
 * three or more parts can be HIDE ALL'd later while the survivor stays
 * shown. A Work that ended, or whose id another Work now holds, can't be
 * asked, so the fold's own record answers, and fails safe: the line is drawn
 * only when the record says the survivor was shown at the fold (unhiding the
 * survivor alone must not bring back the name of a Work whose other part is
 * still hidden; a job from before the record has none, and its line is left
 * out), and, where the record keeps the parts the Work had then, when every
 * one of them is visible now (one deleted since cannot say, and keeps it
 * out). The record speaks only for the fold and for those parts: a Work
 * hidden after its fold, whose parts were then deleted or given away, is
 * past what anything kept can tell. The link is to the Work by the same id
 * and `created_at`, so a Work that ended is never linked through the id a
 * new Work took.
 *
 * A line left out is counted as hidden unless nothing can say it belongs to
 * something hidden: a survivor and a Work both gone, with the record saying
 * the survivor was shown, is neither drawn nor counted.
 */
function readDropped(
	json: string,
	reveal: boolean,
	db: Database.Database
): { shown: DroppedEntry[]; hidden: number } {
	let list: unknown;
	try {
		list = JSON.parse(json);
	} catch {
		return { shown: [], hidden: 0 };
	}
	if (!Array.isArray(list)) return { shown: [], hidden: 0 };
	const seen = db.prepare(
		`SELECT 1 FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.id = ? AND s.added_at = ? AND ${visibleWhere(reveal)}`
	);
	const here = db.prepare(`SELECT 1 FROM series WHERE id = ? AND added_at = ?`);
	const work = db.prepare(
		`SELECT 1 FROM works w WHERE w.id = ? AND w.created_at = ? AND (? OR EXISTS (
			SELECT 1 FROM work_series ws JOIN series s ON s.id = ws.series_id JOIN roots r ON r.id = s.root_id
			WHERE ws.work_id = w.id AND ${visibleWhere(false)}))`
	);
	const alive = db.prepare(`SELECT 1 FROM works WHERE id = ? AND created_at = ?`);
	const shownNow = db.prepare(
		`SELECT 1 FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.id = ? AND s.added_at = ? AND ${visibleWhere(false)}`
	);
	const partsShown = (d: KeptDrop) =>
		(d.parts ?? []).every((p) => !!shownNow.get(p.seriesId, p.seriesAt));
	const shown: DroppedEntry[] = [];
	let hidden = 0;
	for (const d of (list as Partial<KeptDrop>[]).filter(
		(d): d is KeptDrop => !!d && typeof d.work === 'string' && typeof d.series === 'string'
	)) {
		const series = [d.seriesId ?? -1, d.seriesAt ?? -1];
		const owner = [d.workId ?? -1, d.workAt ?? -1];
		const gone = d.ended || !alive.get(...owner);
		const shownWork = !gone && !!work.get(...owner, 0);
		const visible = !!seen.get(...series);
		// The fold's record, for a Work that can't be asked: shown then, and
		// every part it kept shown now. No record is no proof.
		const recordShown = d.hiddenAtFold === false && (!gone || partsShown(d));
		if (reveal || (visible && (gone ? recordShown : shownWork)))
			shown.push({
				line: droppedLine(d),
				workId: !d.ended && work.get(...owner, reveal ? 1 : 0) ? d.workId : null
			});
		else if (!recordShown || (!visible && here.get(...series)) || (!gone && !shownWork))
			hidden += 1;
	}
	return { shown, hidden };
}

/** The lines of `readDropped` the viewer may see. */
export function droppedOf(
	json: string,
	reveal: boolean,
	db: Database.Database = getDb()
): DroppedEntry[] {
	return readDropped(json, reveal, db).shown;
}

/** What belongs to hidden series, or null when nothing does. */
function hiddenReport(counts: HiddenReport): HiddenReport | null {
	return Object.values(counts).some((n) => n > 0) ? counts : null;
}

export type LogEntry =
	/** A library file: every word of it is for its viewer already (library-file/opened.ts). */
	| FileEntry
	| {
			kind: 'backup';
			id: number;
			/** Its scan job, which the library's band knows it by (`?job=`). */
			jobId: number | null;
			at: number;
			app: string;
			fileName: string;
			fileBytes: number;
			origin: string;
			state: ImportState;
			refusal: string;
			seriesTotal: number;
			seriesDone: number;
			counts: ImportCounts;
			outcome: ImportOutcome;
			/** Works its folds took a series out of. */
			dropped: DroppedEntry[];
			/** What belongs to hidden series, with reveal off. */
			hidden: HiddenReport | null;
	  }
	| {
			kind: 'scan';
			id: number;
			at: number;
			label: string;
			running: boolean;
			progress: number;
			series: number;
			failedFiles: number;
			/** Works its folds took a series out of. */
			dropped: DroppedEntry[];
			/** What belongs to hidden series, with reveal off. */
			hidden: HiddenReport | null;
	  };

/** What a job's folds dropped (`readDropped`); none for a job forgotten since. */
function jobDropped(jobId: number, reveal: boolean, db: Database.Database = getDb()) {
	const r = db.prepare(`SELECT dropped FROM scan_jobs WHERE id = ?`).get(jobId) as
		{ dropped: string } | undefined;
	return r ? readDropped(r.dropped, reveal, db) : { shown: [], hidden: 0 };
}

/** One import's entry, as the log and the result page draw it. */
export function backupEntry(row: ImportRow, reveal: boolean): LogEntry & { kind: 'backup' } {
	const counts = importCounts(row.id, reveal);
	const dropped = row.jobId === null ? { shown: [], hidden: 0 } : jobDropped(row.jobId, reveal);
	// Everything less what the viewer may see, so the two can't disagree.
	const all = reveal ? counts : importCounts(row.id, true);
	return {
		kind: 'backup',
		id: row.id,
		jobId: row.jobId,
		at: row.finishedAt ?? row.startedAt ?? row.createdAt,
		app: row.app,
		fileName: row.fileName,
		fileBytes: row.fileBytes,
		origin: row.origin,
		state: row.state,
		refusal: row.refusal,
		seriesTotal: row.seriesTotal,
		seriesDone: row.seriesDone,
		counts,
		outcome: visibleRow(row, reveal).outcome,
		dropped: dropped.shown,
		hidden: hiddenReport({
			fresh: all.fresh - counts.fresh,
			merged: all.merged - counts.merged,
			noSource: all.noSource - counts.noSource,
			dropped: dropped.hidden
		})
	};
}

/**
 * Every import and scan, newest first, a running or waiting one at the top.
 * A preview nobody imported is not an import and is not listed.
 */
export function importLog(reveal: boolean, db: Database.Database = getDb()): LogEntry[] {
	// Closes what a dead process left, and lets UNDO's copy go after its week.
	tidyOpens(Date.now(), db);
	let here: ReturnType<typeof whatIsHere> | null = null;
	const imports = (
		db.prepare(`SELECT id FROM imports WHERE state != 'read' ORDER BY id DESC`).all() as {
			id: number;
		}[]
	)
		.map((r) => importRow(r.id, db))
		.filter((r): r is ImportRow => r !== null)
		.map((r): LogEntry =>
			r.app === 'tsundoku'
				? fileEntry(r, reveal, (here ??= whatIsHere(db)), db)
				: backupEntry(r, reveal)
		);
	const scans = (
		db
			.prepare(
				`SELECT j.id, j.started_at, j.finished_at, j.source_label, j.bytes_done, j.bytes_total,
					j.failed_files, j.dropped,
					(SELECT COUNT(*) FROM series s JOIN roots r ON r.id = s.root_id
						WHERE s.scan_job_id = j.id AND ${visibleWhere(reveal)}) AS series,
						(SELECT COUNT(*) FROM series s JOIN roots r ON r.id = s.root_id
							WHERE s.scan_job_id = j.id AND ${reveal ? '0' : HIDDEN_SQL}) AS hidden_series
				FROM scan_jobs j
				WHERE NOT EXISTS (SELECT 1 FROM imports i WHERE i.job_id = j.id)
					-- UNDO takes its turn as a job too; its open's entry says it was undone.
					AND j.source_label != ?
				ORDER BY j.id DESC`
			)
			.all(FILE_LABEL) as {
			id: number;
			started_at: number;
			finished_at: number | null;
			source_label: string;
			bytes_done: number;
			bytes_total: number;
			failed_files: number;
			dropped: string;
			series: number;
			hidden_series: number;
		}[]
	).map((j): LogEntry => {
		const dropped = readDropped(j.dropped, reveal, db);
		return {
			kind: 'scan',
			id: j.id,
			at: j.finished_at ?? j.started_at,
			label: j.source_label,
			running: j.finished_at === null,
			progress: j.bytes_total > 0 ? j.bytes_done / j.bytes_total : 0,
			series: j.series,
			failedFiles: j.failed_files,
			dropped: dropped.shown,
			hidden: hiddenReport({
				fresh: j.hidden_series,
				merged: 0,
				noSource: 0,
				dropped: dropped.hidden
			})
		};
	});
	const live = (e: LogEntry) =>
		e.kind === 'scan' ? e.running : e.state === 'running' || e.state === 'waiting';
	return [...imports, ...scans].sort(
		(a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at || b.id - a.id
	);
}

/** The last import that came in, for SETTINGS > 05 and GET STARTED's done row. One undone since is none. */
export function lastImport(
	reveal: boolean,
	db: Database.Database = getDb()
): { id: number; at: number; app: string; counts: ImportCounts } | null {
	const r = db
		.prepare(
			`SELECT id FROM imports WHERE state = 'done' AND json_extract(outcome, '$.file.undone') IS NULL
			ORDER BY finished_at DESC, id DESC LIMIT 1`
		)
		.get() as { id: number } | undefined;
	const row = r ? importRow(r.id, db) : null;
	return row
		? {
				id: row.id,
				at: row.finishedAt ?? row.createdAt,
				app: row.app,
				counts: importCounts(row.id, reveal, db)
			}
		: null;
}

/**
 * The import that ticked GET STARTED's 03, as its done row names it. "The
 * series that first ticked 03" is not recorded anywhere: nothing keeps the
 * moment a step ticks. It is derived from the first series 03 still counts --
 * the lowest insertion id among the visible series a scan or a backup brought
 * in (`startFacts`'s own rule) -- and that series' job. SQLite hands a new row
 * the highest id plus one, so the first row that made the count non-zero is the
 * lowest id still there; a row deleted since cannot be read either way. When
 * the job is an import's, the row names that import and its count; a scan's
 * job, a series with no job at all (written before jobs, or by hand), or no
 * series at all answers null, and the step keeps the scan's line. Only a
 * finished import names it: one still running, or one that failed partway, has
 * a partial count and has not ticked anything as done yet, so the step keeps
 * the scan's line until it is `done` (the same rule `lastImport` holds).
 */
export function tickingImport(
	reveal: boolean,
	db: Database.Database = getDb()
): StartImport | null {
	const first = db
		.prepare(
			`SELECT s.scan_job_id AS job FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.in_library = 1
				AND NOT (s.scan_job_id IS NULL AND s.origin_key IS NOT NULL)
				AND ${visibleWhere(reveal)}
			ORDER BY s.id LIMIT 1`
		)
		.get() as { job: number | null } | undefined;
	if (!first?.job) return null;
	const imp = db
		.prepare(`SELECT id FROM imports WHERE job_id = ? AND state = 'done' ORDER BY id DESC LIMIT 1`)
		.get(first.job) as { id: number } | undefined;
	if (!imp) return null;
	const row = importRow(imp.id, db);
	if (!row) return null;
	const counts = importCounts(imp.id, reveal, db);
	return { id: row.id, app: row.app, series: counts.fresh + counts.merged };
}

/** The import running or waiting, if one is: the sidebar's IMPORT LOG row counts it. */
export function liveImport(db: Database.Database = getDb()): ImportRow | null {
	closeDeadImports(db);
	const r = db
		.prepare(`SELECT id FROM imports WHERE state IN ('running', 'waiting') ORDER BY id LIMIT 1`)
		.get() as { id: number } | undefined;
	return r ? importRow(r.id, db) : null;
}
