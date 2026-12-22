/**
 * The language of a book that says none (doc/DUPLICATE-BOOKS.md, "A book with
 * no language"), read off another copy of the same gallery, or off the gallery's
 * own page. Pure: the workstation (src/lib/server/gallery-language.ts) feeds it
 * the rows.
 *
 * Never from a book that only looks alike: a translation has the same
 * drawings, so covers and pages can't tell one from a copy.
 */

export type GalleryBook = {
	entryId: number;
	title: string;
	/** Where the importer found it: a gallery's address, or its folder and file. */
	source: string;
	pages: number;
	/** Its `language:` tag; '' when it has none. */
	language: string;
};

/**
 * The gallery's number on its site: Hentoid's `hentoid:SITE:/1002/`, an
 * extension's `/g/1002/`, or the `[1002]` that ends a downloaded folder's name.
 * Null for an address of any other shape: a guess here is a wrong language later.
 */
export function galleryId(source: string): string | null {
	const address =
		/^hentoid:[^:/]+:\/(\d{3,})(?:\/|$)/.exec(source) ?? /\/g\/(\d{3,})(?:\/|$)/.exec(source);
	if (address) return address[1];
	return /\[(\d{3,})\](?:\/[^/]*)?$/.exec(source)?.[1] ?? null;
}

/** A title without what a site or a folder adds: brackets, case, spacing, punctuation. */
const bare = (title: string) =>
	title
		.replace(/\[[^\]]*\]|\([^)]*\)/g, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');

/** One title holds the other: a folder's often starts with the artist. */
function titlesAgree(a: string, b: string): boolean {
	const [x, y] = [bare(a), bare(b)];
	return Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x));
}

/**
 * The language of each book that has none and whose gallery is here with one.
 * A folder doesn't name its site and two sites number their galleries alike, so
 * the title and the page count (within two) must agree as well as the number.
 * Copies that disagree on the language settle nothing.
 */
export function languagesFromCopies(
	books: GalleryBook[]
): { entryId: number; language: string; gallery: string }[] {
	const tagged = new Map<string, GalleryBook[]>();
	for (const b of books) {
		const id = b.language ? galleryId(b.source) : null;
		if (id) tagged.set(id, [...(tagged.get(id) ?? []), b]);
	}
	const out: { entryId: number; language: string; gallery: string }[] = [];
	for (const b of books) {
		const gallery = b.language ? null : galleryId(b.source);
		if (!gallery) continue;
		const said = new Set(
			(tagged.get(gallery) ?? [])
				.filter((t) => Math.abs(t.pages - b.pages) <= 2 && titlesAgree(t.title, b.title))
				.map((t) => t.language)
		);
		if (said.size === 1) out.push({ entryId: b.entryId, language: [...said][0], gallery });
	}
	return out;
}

/** What the site's extension answers for a gallery: its details' title and description. */
export type GalleryPage = { title?: string | null; description?: string | null };

/**
 * The language a gallery's own page gives a book, by the same rule as a copy's:
 * the title and the page count must agree, since the number alone may be
 * another site's. 'none' when it doesn't agree or names no one language, and
 * 'unread' when the page has neither line: not a gallery's page as this knows
 * it, so it says nothing about the book.
 */
export function languageFromPage(
	book: Pick<GalleryBook, 'title' | 'pages'>,
	page: GalleryPage
): { language: string } | 'none' | 'unread' {
	const line = (label: string) =>
		new RegExp(`^\\W*${label}\\W+(.+)$`, 'im').exec(page.description ?? '')?.[1];
	const pages = Number(/\d+/.exec(line('pages') ?? '')?.[0] ?? NaN);
	const said = line('languages?');
	if (!said && Number.isNaN(pages)) return 'unread';
	const languages = (said ?? '')
		.toLowerCase()
		.split(',')
		.map((l) => l.replace(/[^\p{L} ]/gu, '').trim())
		.filter((l) => l && l !== 'translated' && l !== 'rewrite');
	if (languages.length !== 1 || !(Math.abs(pages - book.pages) <= 2)) return 'none';
	return titlesAgree(page.title ?? '', book.title) ? { language: languages[0] } : 'none';
}
