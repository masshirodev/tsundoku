import type { PackId } from '../languages/types.ts';

/**
 * Where a series stands with OCR on the workstation (src/lib/server/ocr/),
 * and the series screen's OCR row drawn from it. Pure and the same for every
 * pack that reads pages: only the language's name in the first line is the
 * pack's (doc/LANGUAGES.md, "OCR").
 */

export type OcrPlace = {
	/** The pack's OCR reads this series: by its language, or switched on by hand. */
	reads: boolean;
	/** The library's name for the pack's language: "japanese". */
	language: string;
	done: number;
	total: number;
	/** Series ahead of it in the queue; null when none of its chapters wait. */
	ahead: number | null;
	/** Its first chapter waiting: "CH. 42". */
	next: string | null;
	/** Chapters that didn't read, waiting a week to be tried again. */
	failed: number;
	/** A run is on the GPU, and this series is first. */
	running: boolean;
	/** Blocks marked NOT TEXT, kept for RESTORE. */
	notText: number;
};

/**
 * The series screen's OCR row (Index Japanese 4a): two lines, a bar while
 * running, and OCR offered when the series isn't seen as the pack's language.
 */
export function ocrLines(kept: KeptOcrPlace): {
	a: string;
	b: string | null;
	bar: number | null;
	offer: boolean;
} {
	const p = ocrPlaceOf(kept);
	if (!p.reads)
		return {
			a: `NOT DETECTED AS ${p.language.toUpperCase()}`,
			b: 'OCR MAKES THE PAGES LOOKUP-READY',
			bar: null,
			offer: true
		};
	const count = `${p.done} OF ${p.total} CHAPTERS`;
	if (p.total === 0) return { a: 'NO CHAPTERS DOWNLOADED', b: null, bar: null, offer: false };
	if (p.done >= p.total) return { a: count, b: null, bar: null, offer: false };
	if (p.ahead === null)
		return {
			a: count,
			b: `${p.failed} DIDN'T READ · TRIED AGAIN IN A WEEK`,
			bar: null,
			offer: false
		};
	if (p.ahead > 0)
		return {
			a: `${count} · QUEUED`,
			b: `WAITING FOR ${p.ahead} SERIES ON THE WORKSTATION`,
			bar: null,
			offer: false
		};
	const next = p.next ? ` · ${p.next} NEXT` : '';
	return p.running
		? { a: count, b: `RUNNING ON THE WORKSTATION${next}`, bar: p.done / p.total, offer: false }
		: { a: count, b: `NEXT ON THE WORKSTATION · EVERY HALF HOUR`, bar: null, offer: false };
}

/**
 * The image reader's `ocr` as a device may hold it: the page's own answer
 * (`{ pack, done, total }`), or, from a copy kept before migration 83, the
 * Japanese-only one (`{ japanese, done, total }`).
 */
export type ReaderOcrData = {
	pack?: PackId | null;
	japanese?: boolean;
	done: number;
	total: number;
};

/**
 * The pack that reads a chapter's pages, from the reader's `ocr`. A device's
 * kept copy of `/read/<id>` and its `__data.json` from before migration 83
 * says `japanese` and has no `pack`. `src/lib/cache/device.ts` replaces it on
 * the next keep pass, but a pass runs only for the series being read online,
 * so a chapter kept from another series holds it until then: without this,
 * it would open offline with no blocks and no LOOK UP (doc/OFFLINE.md, "How
 * an entry is cached", for the sweep that would let this go).
 */
export function readerPackId(ocr: ReaderOcrData): PackId | null {
	return ocr.pack ?? (ocr.japanese ? 'ja' : null);
}

/**
 * The series screen's `ocr` as a device may hold it: the screen's own answer,
 * or, from the service worker's copy of `/series/<id>/__data.json` kept before
 * migration 83, the Japanese-only one (`japanese` for `reads`, and no
 * `language`). That copy is the network-first cache's, replaced only when the
 * series screen is opened online again.
 */
export type KeptOcrPlace = Omit<OcrPlace, 'reads' | 'language'> & {
	reads?: boolean;
	language?: string;
	japanese?: boolean;
};

/**
 * Today's place from a kept one (`KeptOcrPlace`). Without it a series screen
 * kept before migration 83 would say NOT DETECTED and offer OCR offline for a
 * series that reads, and throw on the missing language for one that doesn't.
 * Only the Japanese layer wrote the old shape, so its language is Japanese's.
 */
export function ocrPlaceOf(p: KeptOcrPlace): OcrPlace {
	const { japanese, ...rest } = p;
	return {
		...rest,
		reads: p.reads ?? japanese ?? false,
		language: p.language ?? 'japanese'
	};
}
