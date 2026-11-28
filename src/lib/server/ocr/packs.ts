import { batchPacks } from '../languages/index.ts';
import type { PackId } from '../../languages/types.ts';
import type { OcrPlace } from '../../ocr/place.ts';
import { ocrPlace, ocrStatus, type OcrPack } from './queue.ts';

/**
 * Which pack's OCR a series gets (doc/LANGUAGES.md, "OCR"). With more than one
 * batch pack two rules could take the same series: the first in the
 * registry's order wins, so the answer never depends on which pack asked.
 */

/** The pack whose OCR reads a series, by its rule or by hand; null when none does. */
export function ocrPackOf(seriesId: number, packs = batchPacks()): OcrPack | null {
	return packs.find((p) => ocrStatus(p, seriesId).reads) ?? null;
}

/**
 * The pack OCR is offered in on a series none reads (the series screen's
 * OCR): the one that would read it, and with none, the registry's first.
 */
export function offeredPack(seriesId: number, packs = batchPacks()): OcrPack | null {
	return ocrPackOf(seriesId, packs) ?? packs[0] ?? null;
}

/** The series screen's OCR row: where the series stands with the pack that reads it, or is offered. */
export function seriesOcrPlace(
	seriesId: number,
	now?: number,
	packs = batchPacks()
): OcrPlace | null {
	const pack = offeredPack(seriesId, packs);
	return pack ? ocrPlace(pack, seriesId, now) : null;
}

/** What the image reader needs: the pack that reads the series' pages (null: none), and how far it has got. */
export type ReaderOcr = { pack: PackId | null; done: number; total: number };

export function readerOcr(seriesId: number, packs = batchPacks()): ReaderOcr {
	const pack = ocrPackOf(seriesId, packs);
	if (!pack) return { pack: null, done: 0, total: 0 };
	const { done, total } = ocrStatus(pack, seriesId);
	return { pack: pack.id, done, total };
}
