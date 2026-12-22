/**
 * The language of a book that says none (doc/DUPLICATE-BOOKS.md, "A book with
 * no language"), read off another copy of the same gallery. Pure: the
 * workstation (src/lib/server/gallery-language.ts) feeds it the rows.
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
