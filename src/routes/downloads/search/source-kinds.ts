import { KINDS, kindFacts, type Kind } from '$lib/library/kinds';
import { m } from '$lib/paraglide/messages';

/**
 * SEARCH THE SOURCES' KIND band (doc/DOWNLOADS.md, "Finding a series, and
 * adding it"): which kinds the installed sources serve, and which sources a
 * kind asks. A source's kind is its family's, from the registry
 * (`kinds.server.ts` beside this file), never a kind's name here.
 */
export type KindedSource = { id: string; name: string; lang: string; kind: Kind | null };

/**
 * The band's word for a kind: the library's KIND band's words, plural where
 * the band says them so (DOUJINS, NOVELS). Keyed by the kind, exhaustively, as
 * `kindName` is (src/lib/i18n/kinds.ts), so a new kind is a compile error here.
 */
const TAB_WORDS: Record<Kind, () => string> = {
	manga: m.downloads_kind_tab_manga,
	manhwa: m.downloads_kind_tab_manhwa,
	doujin: m.downloads_kind_tab_doujin,
	novel: m.downloads_kind_tab_novel,
	anime: m.downloads_kind_tab_anime,
	movie: m.downloads_kind_tab_movie,
	show: m.downloads_kind_tab_show
};

/** A kind's word on the band, in the reader's language. */
export const kindTab = (kind: Kind): string => TAB_WORDS[kind]();

/**
 * The same words as a table, read per access: each read asks the message
 * then, so a value is never one language's for good (BROWSE and the library's
 * search read it by kind).
 */
export const KIND_TAB = Object.defineProperties(
	{} as Record<Kind, string>,
	Object.fromEntries(KINDS.map((k) => [k, { get: () => kindTab(k), enumerable: true }]))
);

/** The kinds at least one source serves, in the registry's order (the band's cells after ALL). */
export function kindsServed(sources: readonly { kind: Kind | null }[]): Kind[] {
	const served = new Set(sources.map((s) => s.kind));
	return KINDS.filter((k) => served.has(k));
}

/**
 * The source kind a `?kind=` asks, of those a source serves. A kind no source
 * family stores (a library filtered to MANHWA or DOUJINS) asks the kind
 * that serves its medium: the registry says a manhwa is pages, and pages are
 * what the Mihon sources' kind serves. A word that is no kind, or a kind whose
 * medium no installed source serves, is ALL, today's search, rather than a
 * band with nothing under it.
 */
export function kindAsked(raw: string | null, served: readonly Kind[]): Kind | null {
	const asked = KINDS.find((k) => k === raw);
	if (!asked) return null;
	const medium = kindFacts(asked).medium;
	return (
		served.find((k) => k === asked) ?? served.find((k) => kindFacts(k).medium === medium) ?? null
	);
}

/** The sources a kind asks; every one under ALL. */
export function sourcesOfKind<S extends { kind: Kind | null }>(
	sources: readonly S[],
	kind: Kind | null
): S[] {
	return kind === null ? [...sources] : sources.filter((s) => s.kind !== null && s.kind === kind);
}
