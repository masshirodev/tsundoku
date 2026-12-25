import { inTab, keptInfo, unpacked } from './cache.ts';
import type { FileFormat } from './format.ts';
import { wasmUnpack } from './libarchive.ts';
import { pdfUnpack, type Draw } from './pdf.ts';
import { countPages, NoTool, unpacked as bsdtarUnpacked } from '../rar.ts';

/**
 * A comic file that isn't a ZIP, as every reader reads it
 * (doc/IMPORT-FORMATS.md, "Loose comics"): the computer's scan, a picked
 * folder's and cloud storage's, and the pages. One answer for all of them, so
 * one file never reads two ways.
 *
 * - A RAR on a computer is bsdtar's (rar.ts), which runs in a process of its
 *   own. A computer with no bsdtar, a tab and THIS PHONE, which start no
 *   program, read it with the WebAssembly decoder (libarchive.ts) instead.
 *   Its ComicInfo.xml is read by neither, so it has one title everywhere.
 * - A 7z or a tar is the decoder's in every edition, and its ComicInfo.xml is
 *   read as a CBZ's is.
 * - A PDF is pdf.ts': a page that is one JPEG is taken as it is, in every
 *   edition, and a tab and THIS PHONE draw the rest with pdf.js. It has no
 *   ComicInfo.xml.
 */
export type Packed = Extract<FileFormat, 'rar' | '7z' | 'tar' | 'pdf'>;

/** Whether a format is one of these. */
export const isPacked = (f: FileFormat | null): f is Packed =>
	f === 'rar' || f === '7z' || f === 'tar' || f === 'pdf';

/** The word a file of each is told by. */
const WORD: Record<Packed, string> = { rar: 'CBR', '7z': '7Z', tar: 'CBT', pdf: 'PDF' };

/** pdf-draw.ts, once a page has had to be drawn: nothing loads pdf.js before. */
let drawer: Promise<typeof import('./pdf-draw.ts')> | null = null;

/**
 * A page drawn by pdf.js, in a tab and on THIS PHONE; null on a computer,
 * which has no canvas. The guard is written out where the import is, so the
 * computer's build drops the import with it and never names pdfjs-dist.
 */
const drawInTab = (): Draw | null =>
	typeof __WEB_EDITION__ !== 'undefined' && __WEB_EDITION__
		? async (path, index, size) =>
				(await (drawer ??= import('./pdf-draw.ts'))).draw(path, index, size)
		: null;

/** A PDF's pages, each by the picture rule or drawn (pdf.ts). */
async function pdfPages(path: string): Promise<{ dir: string; files: string[] }> {
	try {
		return await unpacked(path, pdfUnpack(drawInTab()));
	} finally {
		// The document pdf.js held while its pages were drawn goes.
		if (drawer) await (await drawer).done(path);
	}
}

/**
 * bsdtar's answer where there may be one, else the decoder's. bsdtar missing
 * (`BSDTAR` naming no program, as the specs set it) is the only failure that
 * falls back: one that read the file and refused it has said what it is.
 */
async function withBsdtar<T>(bsdtar: () => Promise<T>, decoder: () => Promise<T>): Promise<T> {
	if (inTab()) return decoder();
	try {
		return await bsdtar();
	} catch (e) {
		if (!(e instanceof NoTool)) throw e;
	}
	return decoder();
}

/** Unpacked by the decoder, a RAR's ComicInfo.xml left out. */
const decoded = (path: string, format: Packed) =>
	unpacked(path, wasmUnpack(WORD[format], format !== 'rar'));

/** Its pages, unpacked to the cache: a folder and its files in reading order. */
export function comicPages(
	path: string,
	format: Packed
): Promise<{ dir: string; files: string[] }> {
	if (format === 'pdf') return pdfPages(path);
	if (format === 'rar')
		return withBsdtar(
			() => bsdtarUnpacked(path),
			() => decoded(path, format)
		);
	return decoded(path, format);
}

/**
 * What a scan needs of it: how many pages, and its ComicInfo.xml. bsdtar
 * counts a RAR from its headers; the decoder unpacks the rest whole, once,
 * which the cover read right after would have done anyway.
 */
export async function comicContents(
	path: string,
	format: Packed
): Promise<{ pages: number; info: string | null }> {
	if (format === 'rar')
		return withBsdtar(
			async () => ({ pages: await countPages(path), info: null }),
			async () => ({ pages: (await decoded(path, format)).files.length, info: null })
		);
	const got = await comicPages(path, format);
	return { pages: got.files.length, info: format === 'pdf' ? null : await keptInfo(got.dir) };
}
