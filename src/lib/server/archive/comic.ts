import { keptInfo, unpacked } from './cache.ts';
import type { FileFormat } from './format.ts';
import { wasmUnpack } from './libarchive.ts';
import { countPages, unpacked as bsdtarUnpacked } from '../rar.ts';

/**
 * A comic file that isn't a ZIP, as every reader reads it
 * (doc/IMPORT-FORMATS.md, "Loose comics"): the computer's scan, a picked
 * folder's and cloud storage's, and the pages. One answer for all of them, so
 * one file never reads two ways.
 *
 * - A RAR on a computer is bsdtar's (rar.ts).
 * - A 7z or a tar is the WebAssembly decoder's (libarchive.ts) in every
 *   edition, and its ComicInfo.xml is read as a CBZ's is.
 */
export type Packed = Extract<FileFormat, 'rar' | '7z' | 'tar'>;

/** Whether a format is one of these. */
export const isPacked = (f: FileFormat | null): f is Packed =>
	f === 'rar' || f === '7z' || f === 'tar';

/** The word a file of each is told by. */
const WORD: Record<Packed, string> = { rar: 'CBR', '7z': '7Z', tar: 'CBT' };

/** Its pages, unpacked to the cache: a folder and its files in reading order. */
export function comicPages(
	path: string,
	format: Packed
): Promise<{ dir: string; files: string[] }> {
	if (format === 'rar') return bsdtarUnpacked(path);
	return unpacked(path, wasmUnpack(WORD[format], true));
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
	if (format === 'rar') return { pages: await countPages(path), info: null };
	const got = await comicPages(path, format);
	return { pages: got.files.length, info: await keptInfo(got.dir) };
}
