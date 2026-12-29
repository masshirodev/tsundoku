import type { PackId } from '../languages/types.ts';
import { num } from '../i18n/format.ts';
import { m } from '../paraglide/messages.js';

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
 * A pack's language by the library's name for it (`japanese`), as SETTINGS
 * names it, in the reader's language; a name the table doesn't know is drawn
 * as the library writes it.
 */
const LANGUAGE: Record<string, () => string> = {
	japanese: m.settings_opt_japanese,
	english: m.settings_opt_english
};
const languageName = (language: string) =>
	Object.hasOwn(LANGUAGE, language) ? LANGUAGE[language]() : language.toUpperCase();

/**
 * The series screen's OCR row (Index Japanese 4a): two lines, a bar while
 * running, and OCR offered when the series isn't seen as the pack's language.
 * The sentences that name the workstation stay English, as every one of
 * their kind does (doc/I18N.md, "Limits"; tests/web/words.spec.ts counts them).
 */
export function ocrLines(p: OcrPlace): {
	a: string;
	b: string | null;
	bar: number | null;
	offer: boolean;
} {
	if (!p.reads)
		return {
			a: m.ocr_not_detected({ language: languageName(p.language) }),
			b: m.ocr_makes_ready(),
			bar: null,
			offer: true
		};
	const count = m.ocr_chapters_of({ count: p.total, n: num(p.done), total: num(p.total) });
	if (p.total === 0) return { a: m.ocr_no_chapters(), b: null, bar: null, offer: false };
	if (p.done >= p.total) return { a: count, b: null, bar: null, offer: false };
	if (p.ahead === null)
		return {
			a: count,
			b: m.ocr_failed({ count: p.failed, n: num(p.failed) }),
			bar: null,
			offer: false
		};
	if (p.ahead > 0)
		return {
			a: `${count} · ${m.downloads_status_queued()}`,
			b: `WAITING FOR ${p.ahead} SERIES ON THE WORKSTATION`,
			bar: null,
			offer: false
		};
	// `next` is the queue's own CH. 42 (src/lib/server/ocr/queue.ts), drawn as it comes.
	const next = p.next ? ` · ${m.ocr_next({ chapter: p.next })}` : '';
	return p.running
		? { a: count, b: `RUNNING ON THE WORKSTATION${next}`, bar: p.done / p.total, offer: false }
		: { a: count, b: `NEXT ON THE WORKSTATION · EVERY HALF HOUR`, bar: null, offer: false };
}

/**
 * The image reader's `ocr`: the pack that reads the chapter's pages, if any.
 *
 * A device's copy kept before migration 83 said `japanese` here. Those are
 * brought to this shape, or let go, by the sweep once per build
 * (`refreshOldReaders`, src/lib/cache/device.ts; doc/LANGUAGES.md, "A copy
 * kept before migration 83"), so nothing here reads the old one.
 */
export type ReaderOcrData = {
	pack?: PackId | null;
	done: number;
	total: number;
};

/** The pack that reads a chapter's pages, from the reader's `ocr`. */
export function readerPackId(ocr: ReaderOcrData): PackId | null {
	return ocr.pack ?? null;
}
