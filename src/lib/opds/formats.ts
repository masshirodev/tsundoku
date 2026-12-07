/**
 * What an OPDS book's files are, and which of them tsundoku reads
 * (doc/OPDS.md, "Formats"; the handoff's note n4).
 *
 * A server that streams pages (OPDS-PSE in 1.2, a page manifest in 2.0) reads
 * any comic page by page, whatever its file, because the pages are pictures.
 * A server that only sends whole files (Calibre-Web) is read only where the
 * file is one tsundoku opens: a CBZ. The rest is listed as NOT READ YET, never
 * left out.
 */

export type Format = 'cbz' | 'cbr' | 'cb7' | 'pdf' | 'epub' | 'other';

/** The formats read when a server sends the file whole. EPUB waits for the text reader (doc/OPDS.md). */
export const READ_WHOLE: readonly Format[] = ['cbz'];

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
	| { way: 'file'; file: BookFile; others: Format[] }
	/** Nothing tsundoku reads yet: listed, named, never missing. */
	| { way: 'none'; format: Format | null };

/**
 * How a book is read here. Pages streamed win: no disk, and a CBR or a PDF
 * reads because its pages are pictures (`pictures` says when that is the
 * reason it reads at all). Otherwise the first file in a format read whole;
 * otherwise nothing, with the format named.
 */
export function howRead(book: { files: BookFile[]; stream: Stream | null }): ReadWay {
	const primary = book.files[0]?.format ?? null;
	if (book.stream) {
		return {
			way: 'pages',
			format: primary,
			pictures: primary !== null && !READ_WHOLE.includes(primary) && primary !== 'other'
		};
	}
	const readable = book.files.find((f) => READ_WHOLE.includes(f.format));
	if (readable) {
		const others = [...new Set(book.files.map((f) => f.format))].filter(
			(f) => f !== readable.format
		);
		return { way: 'file', file: readable, others };
	}
	return { way: 'none', format: primary };
}

/** A format's name as the screens write it. */
export const formatName = (f: Format): string => (f === 'other' ? 'FILE' : f.toUpperCase());

/** A size the way the rows write it: `182 MB`, `4.1 MB`, `2.4 GB`. */
export function sizeName(bytes: number): string {
	const mb = bytes / 1_000_000;
	if (mb >= 1000) {
		const gb = mb / 1000;
		return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
	}
	if (mb >= 10) return `${Math.round(mb)} MB`;
	if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
	return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}
