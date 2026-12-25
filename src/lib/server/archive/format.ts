import { open } from 'node:fs/promises';

/**
 * What a comic's file is, by its first bytes and never by its name
 * (doc/IMPORT-FORMATS.md, "Loose comics"). Every reader asks here: the
 * computer's scan, a picked folder's, and the pages themselves, so a file is
 * read one way wherever it is met. A name only decides which files are looked
 * at; plenty of files called CBR are a ZIP, some called CBZ are a RAR, and a
 * 7z or a PDF can be called either.
 */
export type FileFormat = 'zip' | 'rar' | '7z' | 'tar' | 'pdf';

/** How much of a file is read to tell: a PDF may start its header anywhere in its first 1024 bytes. */
export const HEAD_BYTES = 1024;

const starts = (head: Uint8Array, sign: number[]) =>
	head.length >= sign.length && sign.every((b, i) => head[i] === b);

const ZIP = [0x50, 0x4b, 0x03, 0x04];
/** A ZIP with no member at all is its end record alone. */
const EMPTY_ZIP = [0x50, 0x4b, 0x05, 0x06];
/** RAR 4 and RAR 5 both start `Rar!\x1a\x07`; the byte after says which. */
const RAR = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07];
const SEVEN_ZIP = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
/** A tar (`.cbt`) says `ustar` at 257, POSIX's and GNU's alike; the oldest tars say nothing and aren't told. */
const USTAR = [0x75, 0x73, 0x74, 0x61, 0x72];

/** What `head` (a file's first bytes) starts as, or null for none of them. */
export function formatOf(head: Uint8Array): FileFormat | null {
	if (starts(head, ZIP) || starts(head, EMPTY_ZIP)) return 'zip';
	if (starts(head, RAR)) return 'rar';
	if (starts(head, SEVEN_ZIP)) return '7z';
	if (starts(head.subarray(257), USTAR)) return 'tar';
	const end = Math.min(head.length, HEAD_BYTES) - PDF.length;
	for (let at = 0; at <= end; at++)
		if (head[at] === PDF[0] && starts(head.subarray(at), PDF)) return 'pdf';
	return null;
}

/** What the file at `path` is (`formatOf` on its first bytes). */
export async function formatOfFile(path: string): Promise<FileFormat | null> {
	const fh = await open(path, 'r');
	try {
		const buf = Buffer.alloc(HEAD_BYTES);
		const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
		return formatOf(buf.subarray(0, bytesRead));
	} finally {
		await fh.close();
	}
}
