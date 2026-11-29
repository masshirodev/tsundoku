import { execFile } from 'node:child_process';
import { readdir, readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from '../../fspath.ts';
import { dataPaths } from '../../data-dirs.ts';
import * as shared from '../../ocr/queue.ts';
import { storeChapter as store } from '../../ocr/text.ts';
import { LANGUAGE } from '../../../languages/ja/ocr.ts';
import type { OcrPlace } from '../../../languages/ja/ocr.ts';
import { pagesOf, type MokuroPage } from './mokuro.ts';

/**
 * The Japanese pack's OCR on the workstation (doc/JAPANESE.md, "OCR"): mokuro,
 * on the GPU, reads a Japanese chapter's pages into text blocks, one per
 * speech bubble. What every pack shares (the queue, the batch, the store, NOT
 * TEXT) is `src/lib/server/ocr/`; this file is what Japanese brings to it, and
 * the shared calls bound to this pack, as the Japanese tests and the routes
 * ask them.
 */

const run = promisify(execFile);

export function mokuroBin(): string {
	return dataPaths().mokuro;
}

/**
 * Read a batch with one mokuro run (`--parent_dir`), so its models load once,
 * with the Hugging Face hub offline: the models are cached after the first
 * run, and a batch never waits on the network.
 */
async function read(batch: string): Promise<Map<number, shared.PageBlocks[]>> {
	const scratch = shared.scratchDir();
	try {
		// 0.2.5 takes no --disable_html (its README says otherwise, and the run
		// then exits 2): the HTML it writes goes with the batch folder.
		await run(mokuroBin(), ['--parent_dir', batch, '--disable_confirmation=true'], {
			cwd: scratch,
			maxBuffer: 64 * 1024 * 1024,
			timeout: 3 * 3600_000,
			env: { ...process.env, HF_HUB_OFFLINE: '1' }
		});
		const out = new Map<number, shared.PageBlocks[]>();
		for (const file of await readdir(batch)) {
			const m = /^(\d+)\.mokuro$/.exec(file);
			if (!m) continue;
			const parsed = JSON.parse(await readFile(join(batch, file), 'utf8')) as {
				pages: MokuroPage[];
			};
			out.set(Number(m[1]), pagesOf(parsed.pages));
		}
		return out;
	} finally {
		// mokuro keeps a cache of what it read beside the folder it's given.
		await rm(join(scratch, '_ocr'), { recursive: true, force: true });
	}
}

/**
 * The Japanese pack, as the shared OCR code takes it. It is the registry's
 * first batch pack, so it yields to none, and the calls below are the
 * registry's own answers for it (tests/language-packs.spec.ts holds the order).
 */
export const JA_OCR: shared.OcrPack = {
	id: 'ja',
	ocr: {
		mode: 'batch',
		language: LANGUAGE,
		runner: 'mokuro',
		// Tagged `language:japanese` (Hentoid's untranslated books), or
		// downloaded from a Mihon source whose folder says "(JA)".
		matches: (s) => `(
		${s}.path LIKE '%(JA)%'
		OR EXISTS (SELECT 1 FROM series_tags st JOIN tags t ON t.id = st.tag_id
			WHERE st.series_id = ${s}.id AND t.namespace = 'language' AND t.value = '${LANGUAGE}')
	)`,
		read
	}
};

export type { OcrJob, BatchResult } from '../../ocr/queue.ts';
export type { OcrPlace } from '../../../languages/ja/ocr.ts';
export type OcrStatus = { japanese: boolean; done: number; total: number };

/** The Japanese chapters waiting, most recently read series first. */
export const ocrQueue = (limit: number, now?: number) => shared.ocrQueue(JA_OCR, limit, now);

/** How far a series' Japanese OCR has got: its downloaded chapters, and those read. */
export function ocrStatus(seriesId: number): OcrStatus {
	const { reads, ...s } = shared.ocrStatus(JA_OCR, seriesId);
	return { japanese: reads, ...s };
}

/** Where a series stands in the Japanese line on the workstation. */
export function ocrPlace(seriesId: number, now?: number): OcrPlace {
	const p = shared.ocrPlace(JA_OCR, seriesId, now);
	return {
		japanese: p.reads,
		done: p.done,
		total: p.total,
		ahead: p.ahead,
		next: p.next,
		failed: p.failed,
		running: p.running,
		notText: p.notText
	};
}

/** Japanese OCR on for a series (it's Japanese the workstation didn't see), off, or back to by language. */
export const setSeriesOcr = (seriesId: number, on: boolean | null) =>
	shared.setSeriesOcr(JA_OCR, seriesId, on);

/** Read a batch of waiting Japanese chapters with one mokuro run. */
export const runOcrBatch = (o?: Parameters<typeof shared.runOcrBatch>[1]) =>
	shared.runOcrBatch(JA_OCR, o);

/** Store a chapter's pages from its `.mokuro` file, and mark it read. */
export const storeChapter = (entryId: number, pages: MokuroPage[], now?: number) =>
	store(entryId, pagesOf(pages), now);
