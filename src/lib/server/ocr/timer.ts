import { runOcrBatch, type BatchResult, type OcrPack } from './queue.ts';

/**
 * One timer run's reading (scripts/ocr.ts; doc/LANGUAGES.md, "OCR"): every
 * batch pack in the registry's order, each one's batches until none of its
 * chapters waits, and all of it inside one time budget. The caller holds the
 * lock, so the packs share the GPU one batch at a time.
 */
export async function runTimer(
	packs: readonly OcrPack[],
	o: {
		limit: number;
		budgetMs: number;
		log?: (line: string) => void;
		/** The clock the budget is read on; a test moves it. */
		clock?: () => number;
	}
): Promise<BatchResult> {
	const clock = o.clock ?? Date.now;
	const started = clock();
	const total: BatchResult = { chapters: 0, blocks: 0, failed: 0 };
	for (const pack of packs)
		for (;;) {
			const r = await runOcrBatch(pack, { limit: o.limit, log: o.log });
			total.chapters += r.chapters;
			total.blocks += r.blocks;
			total.failed += r.failed;
			if (clock() - started > o.budgetMs) return total;
			if (r.chapters + r.failed === 0) break;
		}
	return total;
}
