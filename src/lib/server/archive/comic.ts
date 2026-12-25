import { inTab, keptInfo, unpacked } from './cache.ts';
import type { FileFormat } from './format.ts';
import { wasmUnpack } from './libarchive.ts';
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
 */
export type Packed = Extract<FileFormat, 'rar' | '7z' | 'tar'>;

/** Whether a format is one of these. */
export const isPacked = (f: FileFormat | null): f is Packed =>
	f === 'rar' || f === '7z' || f === 'tar';

/** The word a file of each is told by. */
const WORD: Record<Packed, string> = { rar: 'CBR', '7z': '7Z', tar: 'CBT' };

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
	return { pages: got.files.length, info: await keptInfo(got.dir) };
}
