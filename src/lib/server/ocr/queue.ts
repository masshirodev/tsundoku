import { existsSync } from 'node:fs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import type { ReadStream } from 'node:fs';
import { join } from '../fspath.ts';
import { getDb } from '../db.ts';
import { manifest, readPage } from '../pages/index.ts';
import { dataPaths } from '../data-dirs.ts';
import { KINDS, kindFacts } from '../../library/kinds.ts';
import type { PackId } from '../../languages/types.ts';
import type { OcrPlace } from '../../ocr/place.ts';
import type { TextBlock } from '../../ocr/blocks.ts';
import { notTextCount, storeChapter } from './text.ts';

/**
 * OCR on the workstation, the same for every pack that reads pages
 * (doc/LANGUAGES.md, "OCR"): which series a pack reads, the queue, the batch
 * and the series' place in line. A pack brings only its rule for which series
 * are in its language, the language's name, and the runner that reads a batch
 * of pages into blocks (for Japanese, mokuro: `src/lib/server/languages/ja/ocr.ts`).
 *
 * - **Which series:** only a kind read in pages, and among those `series_ocr`
 *   per series and pack, 1 always, 0 never, no row by the pack's rule. A
 *   novel is text already, and an episode has no pages.
 * - **How:** a batch of chapters is written, page by page, into a scratch
 *   folder on the library disk -- never inside the synced folders, which are
 *   receive-only -- and the pack's runner reads the lot at once, so its models
 *   load once. Each chapter's blocks are stored per page, and the scratch goes.
 * - **Order:** the series read most recently first, then its chapters in
 *   order. A chapter that fails waits a week before it's tried again.
 */

/** A page's blocks, as a runner read them: the page by its index, 0-based. */
export type PageBlocks = { page: number; blocks: TextBlock[] };

/** What a pack brings to OCR (doc/LANGUAGES.md, "OCR"). */
export type OcrHalf = {
	/** The workstation reads the pack's pages in batches, on the timer (scripts/ocr.ts). */
	mode: 'batch';
	/** The library's name for the language: its `language:` tag and an edition's `entries.language`. */
	language: string;
	/** The runner's name, for the timer's log. */
	runner: string;
	/** SQL a series (`alias`) matches when it is in the pack's language. */
	matches(alias: string): string;
	/**
	 * Read every chapter folder in `batch` (`<entry id>/0000.jpg`, …): each
	 * entry's pages it read, by entry id. A chapter it could not read is left
	 * out; a run that fails throws.
	 */
	read(batch: string): Promise<Map<number, PageBlocks[]>>;
};

/**
 * A pack that reads pages, as the shared OCR code takes it. `yieldsTo` is the
 * batch packs before it in the registry (`batchPacks`): a series one of them
 * reads is theirs, so two rules that both take a series never both queue it.
 */
export type OcrPack = { id: PackId; ocr: OcrHalf; yieldsTo?: readonly OcrPack[] };

export function scratchDir(): string {
	return dataPaths().ocrScratch;
}

/** The lock a timer run holds while it is on the GPU (scripts/ocr.ts). */
export function lockPath(): string {
	return join(scratchDir(), 'ocr.lock');
}

const RETRY_MS = 7 * 24 * 3600_000;

/**
 * The kinds OCR may read: those read in pages, asked of the registry's
 * `medium` (the registry is not a column, so the SQL spells the kinds). A
 * novel is text already, and a video kind's episodes have no pages, so a show
 * tagged with the language would only fail every batch, a week apart.
 */
const PAGES = KINDS.filter((k) => kindFacts(k).medium === 'pages');
const pagesSql = (alias: string) => `${alias}.kind IN (${PAGES.map((k) => `'${k}'`).join(', ')})`;

/** The pack's id as an SQL literal: ids are the registry's own, but quoted all the same. */
const packSql = (pack: OcrPack) => `'${pack.id.replaceAll("'", "''")}'`;

/**
 * Whether series `alias` is read with the pack's OCR: only a series in pages,
 * and then switched on or off by hand (`series_ocr`, migration 83; no row is
 * "by the rule"), else by its rule.
 */
export function readsSql(pack: OcrPack, alias = 's'): string {
	const own = ownSql(pack, alias);
	const earlier = (pack.yieldsTo ?? []).map((p) => ` AND NOT ${ownSql(p, alias)}`).join('');
	return earlier ? `(${own}${earlier})` : own;
}

/**
 * The pack's own answer, before the packs ahead of it in the registry have
 * theirs. The pages clause is around the whole answer, the override included:
 * the series screen refuses OCR for a kind not in pages, so a row of 1 on one
 * was written before its kind changed, and it must not make an anime "read by"
 * the pack while the queue leaves it out.
 *
 * Never NULL: with no row, `override = 1` is NULL, and a series the rule does
 * not take would answer NULL rather than false, which `NOT` keeps NULL and a
 * later pack's queue would then never see.
 */
function ownSql(pack: OcrPack, alias: string): string {
	const override = `(SELECT o.ocr FROM series_ocr o WHERE o.series_id = ${alias}.id AND o.pack = ${packSql(pack)})`;
	return `IFNULL(${pagesSql(alias)} AND (${override} = 1 OR (${override} IS NULL AND ${pack.ocr.matches(alias)})), 0)`;
}

/**
 * Which of a series' entries the pack's OCR reads: its chapters, and in a book
 * folded from several languages (doc/EDITIONS.md) only the pack's edition,
 * which may be an edition rather than the book's own entry.
 */
function entrySql(pack: OcrPack, e: string): string {
	const language = `'${pack.ocr.language.replaceAll("'", "''")}'`;
	return `(${e}shadowed = 0 OR ${e}edition_of IS NOT NULL) AND (${e}language IS NULL OR ${e}language = ${language})`;
}

export type OcrJob = { entryId: number; seriesId: number };

/** The chapters waiting for the pack's OCR, most recently read series first. */
export function ocrQueue(pack: OcrPack, limit: number, now = Date.now()): OcrJob[] {
	return getDb()
		.prepare(
			`SELECT e.id AS entryId, s.id AS seriesId FROM entries e JOIN series s ON s.id = e.series_id
			WHERE ${readsSql(pack)}
				AND e.available = 1 AND ${entrySql(pack, 'e.')} AND e.ocr_at IS NULL
				AND (e.ocr_failed_at IS NULL OR e.ocr_failed_at < ?)
			ORDER BY (SELECT MAX(x.last_opened_at) FROM entries x WHERE x.series_id = s.id) DESC NULLS LAST,
				s.id, e.position
			LIMIT ?`
		)
		.all(now - RETRY_MS, limit) as OcrJob[];
}

async function bytesOf(body: Buffer | ReadStream): Promise<Buffer> {
	if (Buffer.isBuffer(body)) return body;
	const chunks: Buffer[] = [];
	for await (const c of body) chunks.push(c as Buffer);
	return Buffer.concat(chunks);
}

const EXT: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

/** Write a chapter's pages as `0000.jpg`, `0001.jpg`…: a runner's input, named by page. */
async function extract(entryId: number, dir: string): Promise<number> {
	const m = await manifest(entryId, true);
	if (!m) return 0;
	await mkdir(dir, { recursive: true });
	let n = 0;
	for (let i = 0; i < m.pages.length; i++) {
		const page = await readPage(entryId, i, true);
		if (!page) continue;
		const ext = EXT[page.type] ?? 'jpg';
		await writeFile(join(dir, `${String(i).padStart(4, '0')}.${ext}`), await bytesOf(page.body));
		n += 1;
	}
	return n;
}

export type BatchResult = { chapters: number; blocks: number; failed: number };

/**
 * Read a batch of the pack's waiting chapters with one run of its runner.
 * `log` hears what happens; nothing here prints page text.
 */
export async function runOcrBatch(
	pack: OcrPack,
	o: { limit?: number; now?: number; log?: (line: string) => void } = {}
): Promise<BatchResult> {
	const log = o.log ?? (() => {});
	const jobs = ocrQueue(pack, o.limit ?? 10, o.now);
	const result: BatchResult = { chapters: 0, blocks: 0, failed: 0 };
	if (jobs.length === 0) return result;
	const batch = join(scratchDir(), `batch-${Date.now()}`);
	const db = getDb();
	const fail = db.prepare(`UPDATE entries SET ocr_failed_at = ? WHERE id = ?`);
	try {
		const ready: number[] = [];
		for (const j of jobs) {
			const n = await extract(j.entryId, join(batch, String(j.entryId)));
			if (n > 0) ready.push(j.entryId);
			else fail.run(o.now ?? Date.now(), j.entryId);
		}
		log(`ocr: ${ready.length} chapters, ${jobs.length - ready.length} without pages`);
		if (ready.length === 0) return { ...result, failed: jobs.length };
		const read = await pack.ocr.read(batch);
		for (const id of ready) {
			const pages = read.get(id);
			if (!pages) {
				fail.run(o.now ?? Date.now(), id);
				result.failed += 1;
				continue;
			}
			result.blocks += storeChapter(id, pages, o.now);
			result.chapters += 1;
		}
		result.failed += jobs.length - ready.length;
		return result;
	} catch (e) {
		// The runner itself failed: the batch is tried again in a week, one by one.
		for (const j of jobs) fail.run(o.now ?? Date.now(), j.entryId);
		log(`ocr: ${pack.ocr.runner} failed: ${(e as Error).message.split('\n')[0]}`);
		return { ...result, failed: jobs.length };
	} finally {
		await rm(batch, { recursive: true, force: true });
	}
}

export type OcrStatus = { reads: boolean; done: number; total: number };

/** How far a series' OCR has got with the pack: its downloaded chapters, and those read. */
export function ocrStatus(pack: OcrPack, seriesId: number): OcrStatus {
	const db = getDb();
	const s = db
		.prepare(`SELECT ${readsSql(pack)} AS reads FROM series s WHERE s.id = ?`)
		.get(seriesId) as { reads: number } | undefined;
	const c = db
		.prepare(
			`SELECT COUNT(*) AS total, SUM(ocr_at IS NOT NULL) AS done FROM entries
			WHERE series_id = ? AND available = 1 AND ${entrySql(pack, '')}`
		)
		.get(seriesId) as { total: number; done: number | null };
	return { reads: !!s?.reads, done: c.done ?? 0, total: c.total };
}

/** Where a series stands in the pack's line on the workstation: the series screen's OCR row. */
export function ocrPlace(pack: OcrPack, seriesId: number, now = Date.now()): OcrPlace {
	const status = ocrStatus(pack, seriesId);
	const none = {
		...status,
		language: pack.ocr.language,
		ahead: null,
		next: null,
		failed: 0,
		running: false,
		notText: notTextCount(seriesId)
	};
	if (!status.reads) return none;
	const db = getDb();
	const queue = ocrQueue(pack, 1_000_000, now);
	const order = [...new Set(queue.map((j) => j.seriesId))];
	const at = order.indexOf(seriesId);
	const first = queue.find((j) => j.seriesId === seriesId);
	const next = first
		? ((
				db.prepare(`SELECT label FROM entries WHERE id = ?`).get(first.entryId) as
					{ label: string } | undefined
			)?.label.toUpperCase() ?? null)
		: null;
	const failed = (
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM entries WHERE series_id = ? AND available = 1 AND ${entrySql(pack, '')}
				AND ocr_at IS NULL AND ocr_failed_at >= ?`
			)
			.get(seriesId, now - RETRY_MS) as { n: number }
	).n;
	return {
		...none,
		ahead: at < 0 ? null : at,
		next,
		failed,
		// scripts/ocr.ts holds this while a run is on the GPU.
		running: at === 0 && existsSync(lockPath())
	};
}

/** The pack's OCR on for a series (it's in the language, unseen), off, or back to by its rule. */
export function setSeriesOcr(pack: OcrPack, seriesId: number, on: boolean | null): void {
	const db = getDb();
	if (on === null)
		db.prepare(`DELETE FROM series_ocr WHERE series_id = ? AND pack = ?`).run(seriesId, pack.id);
	// A series that is gone has nothing to switch: the foreign key would refuse the row.
	else
		db.prepare(
			`INSERT INTO series_ocr (series_id, pack, ocr) SELECT id, ?, ? FROM series WHERE id = ?
			ON CONFLICT (series_id, pack) DO UPDATE SET ocr = excluded.ocr`
		).run(pack.id, on ? 1 : 0, seriesId);
}
