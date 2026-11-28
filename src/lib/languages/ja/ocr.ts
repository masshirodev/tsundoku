import { ocrLines as lines, type OcrPlace as Place } from '../../ocr/place.ts';

/**
 * The Japanese pack's OCR, as the series screen and the workstation name it
 * (doc/JAPANESE.md, "OCR"). Pure: the workstation's half
 * (`src/lib/server/languages/ja/ocr.ts`) imports the language's name from here,
 * so it is written once.
 */

/**
 * The library's name for the language: the `language:japanese` tag and an
 * edition's `entries.language` (doc/EDITIONS.md). The pack's id is `ja` and
 * the device's locale is BCP 47 `ja`; this is the third spelling, kept here.
 */
export const LANGUAGE = 'japanese';

/** Where a series stands with the Japanese pack's OCR: the shared place, said in Japanese terms. */
export type OcrPlace = Omit<Place, 'reads' | 'language'> & { japanese: boolean };

/** The series screen's OCR row for the Japanese pack. */
export const ocrLines = ({ japanese, ...p }: OcrPlace) =>
	lines({ ...p, reads: japanese, language: LANGUAGE });
