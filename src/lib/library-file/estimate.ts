/**
 * How big a library file will be, before it is made (doc/LIBRARY-FILE.md, "How
 * big it will be"). A guess, and said as one: what a row weighs once deflated
 * depends on its words. Fitted to files really written at several sizes;
 * `tests/library-save-db.spec.ts` writes some again and holds this to them.
 */
export type Weighs = {
	series: number;
	entries: number;
	readings: number;
	highlights: number;
	pictures: { bytes: number };
};

/** Bytes a record of each kind takes in the file. */
const SERIES = 250;
const ENTRY = 21;
const READING = 19;
const HIGHLIGHT = 300;
/** The header, the manifest, the settings and the counts. */
const EMPTY = 600;

/** The file without the pictures and clips. */
export const textBytes = (h: Weighs): number =>
	EMPTY + h.series * SERIES + h.entries * ENTRY + h.readings * READING + h.highlights * HIGHLIGHT;

export const fileBytes = (h: Weighs, pictures: boolean): number =>
	textBytes(h) + (pictures ? h.pictures.bytes : 0);

/** To two figures: more would say the guess is a measurement. */
export function rounded(bytes: number): number {
	if (bytes <= 0) return 0;
	const step = 10 ** Math.max(0, Math.floor(Math.log10(bytes)) - 1);
	return Math.round(bytes / step) * step;
}

/**
 * How far along a file is, from 0 to 1, by what each part weighs: 340 MB of
 * clips take longer than the few thousand series before them. Never quite 1,
 * which only the file's own end says.
 */
export function madeShare(
	about: { text: number; pictures: number },
	made: { series: number; of: number; pictureBytes: number }
): number {
	const text = made.of > 0 ? about.text * Math.min(1, made.series / made.of) : 0;
	const all = about.text + about.pictures;
	if (all <= 0) return 0;
	return Math.min(0.99, (text + Math.min(made.pictureBytes, about.pictures)) / all);
}

/** What the same library weighs as a database: measured at 7,000 series, 50,000 entries and 210,000 readings. */
const ROW = { series: 900, entry: 300, reading: 75, highlight: 1_500 };
/** A database with nothing in it: its tables and their indexes. */
const BARE = 1_200_000;

export const databaseBytes = (h: Omit<Weighs, 'pictures'>): number =>
	BARE +
	h.series * ROW.series +
	h.entries * ROW.entry +
	h.readings * ROW.reading +
	h.highlights * ROW.highlight;

/**
 * The room opening a file takes beside the file itself: it is filled into a
 * database of its own, moved into the library's, whose journal holds it once
 * more meanwhile, with a copy of the library as it was.
 */
export const roomToOpen = (file: Weighs, here: Omit<Weighs, 'pictures'>, pictures: boolean) =>
	3 * databaseBytes(file) + databaseBytes(here) + (pictures ? file.pictures.bytes : 0);
