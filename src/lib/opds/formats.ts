/**
 * What an OPDS book's files are, and which of them tsundoku reads
 * (doc/OPDS.md, "A series from a server"; the handoff's note n4).
 *
 * A server that streams pages (OPDS-PSE in 1.2, a page manifest in 2.0) reads
 * any comic page by page, whatever its file, because the pages are pictures.
 * A server that only sends whole files (Calibre-Web) is read where the file
 * is a comic the library opens: a CBZ, a CBR, a 7z or a PDF, downloaded first
 * and then read by its bytes, as any comic is. An EPUB sent whole is listed as
 * NOT READ YET, never left out.
 */

import { bytes } from '../i18n/format.ts';

export type Format = 'cbz' | 'cbr' | 'cb7' | 'pdf' | 'epub' | 'other';

/** A format read when a server sends the file whole. */
export type WholeFormat = Extract<Format, 'cbz' | 'cbr' | 'cb7' | 'pdf'>;

/**
 * The formats read when a server sends the file whole, in the order one is
 * picked when a book comes in several: a CBZ is read in place in every
 * edition, a CBR or a 7z is unpacked once to the cache first, and a computer
 * refuses a PDF with a page to draw (doc/IMPORT-FORMATS.md, "A PDF"). An EPUB
 * waits for the text reader to take a downloaded book (doc/OPDS.md,
 * "Departures").
 */
export const READ_WHOLE: readonly WholeFormat[] = ['cbz', 'cbr', 'cb7', 'pdf'];

const BY_TYPE: Record<string, Format> = {
	'application/zip': 'cbz',
	'application/x-zip-compressed': 'cbz',
	'application/x-cbz': 'cbz',
	'application/vnd.comicbook+zip': 'cbz',
	'application/x-cbr': 'cbr',
	'application/x-rar': 'cbr',
	'application/x-rar-compressed': 'cbr',
	'application/vnd.rar': 'cbr',
	'application/vnd.comicbook-rar': 'cbr',
	'application/x-cb7': 'cb7',
	'application/x-7z-compressed': 'cb7',
	'application/pdf': 'pdf',
	'application/epub+zip': 'epub'
};

const BY_EXTENSION: Record<string, Format> = {
	cbz: 'cbz',
	zip: 'cbz',
	cbr: 'cbr',
	rar: 'cbr',
	cb7: 'cb7',
	'7z': 'cb7',
	pdf: 'pdf',
	epub: 'epub',
	kepub: 'epub'
};

/**
 * A file's format, from its media type first (parameters dropped), then the
 * extension at the end of its address or its title (Calibre-Web titles each
 * acquisition link with the format's name, `title="CBZ"`).
 */
export function formatOf(type: string, href = '', title = ''): Format {
	const bare = type.split(';')[0].trim().toLowerCase();
	if (BY_TYPE[bare]) return BY_TYPE[bare];
	const path = href.split(/[?#]/)[0].replace(/\/+$/, '');
	const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
	if (path.includes('.') && BY_EXTENSION[ext]) return BY_EXTENSION[ext];
	// Calibre-Web's `/opds/download/<id>/<format>/`: the format is the last part.
	const last = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
	if (BY_EXTENSION[last]) return BY_EXTENSION[last];
	const named = title.trim().toLowerCase();
	return BY_EXTENSION[named] ?? 'other';
}

export type BookFile = {
	href: string;
	type: string;
	format: Format;
	/** Bytes, when the feed says (`length` in 1.2, `properties.size`/`length` in 2.0). */
	size: number | null;
};

/** A file in a format read whole. */
export type WholeFile = BookFile & { format: WholeFormat };

/** How a book's pages come: one by one from the server, or inside its file. */
export type Stream =
	/** OPDS-PSE (1.2): an address template with `{pageNumber}` from 0, and the count. */
	| { kind: 'pse'; href: string; count: number; lastRead: number | null }
	/** OPDS 2.0: a Readium/DiViNa manifest whose reading order is the pages. */
	| { kind: 'manifest'; href: string; count: number | null };

export type ReadWay =
	/** Page by page from the server: any comic, the file's format aside. */
	| { way: 'pages'; format: Format | null; pictures: boolean }
	/** The file, downloaded into the library first, then read as any file is. */
	| { way: 'file'; file: WholeFile; others: Format[] }
	/** Nothing tsundoku reads yet: listed, named, never missing. */
	| { way: 'none'; format: Format | null };

/**
 * How a book is read here. Pages streamed win: no disk, and any comic reads,
 * because its pages are pictures. `pictures` says when the row names that
 * (A CBR READS HERE: THE PAGES ARE PICTURES): for a file streamed in any
 * format but a CBZ, and but one of no format known. Otherwise the file in the
 * first format of `READ_WHOLE` the book comes in, whatever order the feed
 * lists them in; otherwise nothing, with the format named.
 */
export function howRead(book: { files: BookFile[]; stream: Stream | null }): ReadWay {
	const primary = book.files[0]?.format ?? null;
	if (book.stream) {
		return {
			way: 'pages',
			format: primary,
			pictures: primary !== null && primary !== 'cbz' && primary !== 'other'
		};
	}
	for (const format of READ_WHOLE) {
		const file = book.files.find((f): f is WholeFile => f.format === format);
		if (!file) continue;
		const others = [...new Set(book.files.map((f) => f.format))].filter((f) => f !== format);
		return { way: 'file', file, others };
	}
	return { way: 'none', format: primary };
}

/** A format's name as the screens write it. */
export const formatName = (f: Format): string => (f === 'other' ? 'FILE' : f.toUpperCase());

/** A size the way the rows write it: format.ts' `bytes`, and 0 B for nothing. */
export const sizeName = (n: number): string => bytes(n, { zero: '0 B' });
