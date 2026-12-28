import { getDb } from './db.ts';
import { rewriteVideoNfos } from './anime/download.ts';
import { libraryRoot } from './import/index.ts';
import { HIDDEN_SQL, IN_LIBRARY_SQL, VISIBLE_SQL, visibleWhere } from './visibility.ts';
import { catalogueConfigured } from './catalogues.ts';
import { catalogueClient } from './catalogue-clients.ts';
import { KINDS, kindFacts, type Kind } from '../library/kinds.ts';
import { shownTitles, titlesOfRow } from './catalogue.ts';
import { catalogueType } from '../library/catalogues.ts';
import {
	tmdbMatchTitles,
	tmdbQuery,
	tmdbRows,
	tmdbSure,
	tmdbTitles,
	tmdbWhy,
	type TmdbTitle
} from '../library/tmdb.ts';
import { tmdbMedia } from './tmdb.ts';
import { normaliseTitle, PUBLIC_STALE_MS, publicRetryAt, type Row } from '../library/catalogue.ts';
import { RELINKED, SeasonUndoRefused } from './season-links.ts';

/**
 * TMDB links, a film's and a show's (doc/LINKS.md, "TMDB links").
 * The AniList link's rules in TMDB's terms, kept in their own tables
 * (migration 80): the pass searches what was never searched and links only a sure match,
 * the review offers the rest, and the user's NONE OF THESE and UNLINK are
 * never undone by a pass.
 *
 * **No key is a state.** Every entry point asks `catalogueConfigured('tmdb')` first:
 * with no key the pass searches nothing and marks nothing, so a key added
 * later finds the whole library unsearched and the next pass is the backfill
 * (doc/FILMS-SHOWS.md, "How it is shaped, and why": "a key added later backfills … and never
 * invents one").
 *
 * A show links **once, as the whole show**: TMDB's seasons are inside its one
 * entry, and the source's seasons are the source's.
 */

export type TmdbKind = 'movie' | 'show';
export type TmdbVia = 'exact' | 'review' | 'pasted';

/** The kinds TMDB holds: asked of the registry, never spelled. */
export const TMDB_KINDS = KINDS.filter(
	(k) => kindFacts(k).catalogue.provider === 'tmdb'
) as readonly TmdbKind[];

export const isTmdbKind = (kind: Kind | null | undefined): kind is TmdbKind =>
	!!kind && (TMDB_KINDS as readonly Kind[]).includes(kind);

const KIND_IN = `s.kind IN (${TMDB_KINDS.map((k) => `'${k}'`).join(', ')})`;
/** What the pass and the queue may ask about: a film or a show in the library. Hidden is the caller's. */
const LINKABLE = `${KIND_IN} AND ${IN_LIBRARY_SQL}`;

type LinkRow = {
	series_id: number;
	tmdb_id: number;
	media: 'movie' | 'tv';
	via: TmdbVia;
	title: string;
	original_title: string;
	year: number | null;
	overview: string;
	poster_url: string;
	runtime: number | null;
	seasons: number | null;
	collection_id: number | null;
	collection_name: string;
	linked_at: number;
	backdrop_url: string;
	public_score: number | null;
	public_votes: number | null;
	/** When its score was last asked for; NULL for never (`refreshScores`). */
	public_at: number | null;
};

type SearchRow = {
	series_id: number;
	query: string;
	year: number | null;
	searched_at: number | null;
	found: number;
	decision: 'none' | 'unlinked' | null;
	decided_at: number | null;
};

const linkOf = (seriesId: number) =>
	(getDb().prepare(`SELECT * FROM series_tmdb_links WHERE series_id = ?`).get(seriesId) as
		LinkRow | undefined) ?? null;

const searchOf = (seriesId: number) =>
	(getDb().prepare(`SELECT * FROM tmdb_link_searches WHERE series_id = ?`).get(seriesId) as
		SearchRow | undefined) ?? null;

/** A stored link as the TMDB entry it names. */
export const titleOfLink = (l: LinkRow): TmdbTitle => ({
	id: l.tmdb_id,
	media: l.media,
	title: l.title,
	originalTitle: l.original_title,
	year: l.year,
	overview: l.overview,
	poster: l.poster_url || null,
	backdrop: l.backdrop_url || null,
	runtime: l.runtime,
	seasons: l.seasons,
	collection: l.collection_id !== null ? { id: l.collection_id, name: l.collection_name } : null,
	// With no key there is no score, not the one from when there was.
	...(l.public_score && catalogueConfigured('tmdb')
		? { score: l.public_score, votes: l.public_votes }
		: {})
});

/** The candidates the last search kept, best first. */
export function candidatesOf(seriesId: number): TmdbTitle[] {
	return (
		getDb()
			.prepare(`SELECT data FROM tmdb_link_candidates WHERE series_id = ? ORDER BY rank`)
			.all(seriesId) as { data: string }[]
	).map((r) => JSON.parse(r.data) as TmdbTitle);
}

function kindOfSeries(seriesId: number): TmdbKind | null {
	const r = getDb().prepare(`SELECT kind FROM series WHERE id = ?`).get(seriesId) as
		{ kind: Kind } | undefined;
	return r && isTmdbKind(r.kind) ? r.kind : null;
}

function titlesOfSeries(seriesId: number): { title: string; titles: string[] } {
	const r = getDb()
		.prepare(`SELECT title, alt_titles, source_title FROM series WHERE id = ?`)
		.get(seriesId) as
		{ title: string; alt_titles: string | null; source_title: string | null } | undefined;
	if (!r) return { title: '', titles: [] };
	return { title: r.title, titles: titlesOfRow(r) };
}

// ---- the writes ---------------------------------------------------------------------------

/**
 * What a link replaced, so UNDO puts it back: the link before it (or none),
 * and the decision it cleared. Kept by the caller (the action's answer), as
 * the AniList review's UNDO keeps its own.
 */
export type TmdbBefore = { link: LinkRow | null; decision: SearchRow['decision'] };

const beforeOf = (seriesId: number): TmdbBefore => ({
	link: linkOf(seriesId),
	decision: searchOf(seriesId)?.decision ?? null
});

function writeLink(seriesId: number, t: TmdbTitle, via: TmdbVia, now: number): void {
	const db = getDb();
	db.prepare(
		`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, title, original_title, year,
			overview, poster_url, runtime, seasons, collection_id, collection_name, linked_at, backdrop_url,
			public_score, public_votes, public_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (series_id) DO UPDATE SET tmdb_id = excluded.tmdb_id, media = excluded.media,
			via = excluded.via, title = excluded.title, original_title = excluded.original_title,
			year = excluded.year, overview = excluded.overview, poster_url = excluded.poster_url,
			runtime = excluded.runtime, seasons = excluded.seasons,
			collection_id = excluded.collection_id, collection_name = excluded.collection_name,
			linked_at = excluded.linked_at, backdrop_url = excluded.backdrop_url,
			public_score = excluded.public_score, public_votes = excluded.public_votes,
			public_at = excluded.public_at`
	).run(
		seriesId,
		t.id,
		t.media,
		via,
		t.title,
		t.originalTitle,
		t.year,
		t.overview,
		t.poster ?? '',
		t.runtime,
		t.seasons,
		t.collection?.id ?? null,
		t.collection?.name ?? '',
		now,
		t.backdrop ?? '',
		t.score ?? null,
		t.votes ?? null,
		now
	);
	db.prepare(
		`UPDATE tmdb_link_searches SET decision = NULL, decided_at = NULL WHERE series_id = ?`
	).run(seriesId);
}

/**
 * Link a film or a show to a TMDB entry: one the user chose in the review,
 * pasted, or the pass's sure match. The entry is read by id first, so the
 * link keeps a film's runtime and collection and a show's season count, which
 * a search result does not carry. Answers what it replaced, for UNDO.
 */
export async function tmdbLink(
	seriesId: number,
	tmdbId: number,
	via: TmdbVia,
	now = Date.now()
): Promise<TmdbBefore> {
	const kind = kindOfSeries(seriesId);
	if (!kind) throw new Error('not a film or a show');
	const t = await catalogueClient('tmdb').byId(kind, tmdbId);
	if (!t) throw new Error('no such TMDB entry');
	const before = beforeOf(seriesId);
	getDb().transaction(() => writeLink(seriesId, t, via, now))();
	nfosAgain(seriesId);
	return before;
}

/**
 * A downloaded film's or show's NFOs say its TMDB id, so a link, an
 * UNLINK or an UNDO writes them again. After the database, never instead of
 * it, and a disk that refuses is the next download's to mend: the link stands.
 */
function nfosAgain(seriesId: number): void {
	void rewriteVideoNfos(seriesId, libraryRoot()).catch((e: unknown) =>
		console.warn(`tsundoku: rewriting a film's NFO: ${(e as Error).message}`)
	);
}

/** UNDO a link, an UNLINK or a NONE OF THESE: what stood before comes back. */
export function tmdbUndo(seriesId: number, before: TmdbBefore): void {
	getDb().transaction(() => putBack(seriesId, before))();
	nfosAgain(seriesId);
}

/** `tmdbUndo`'s writes, for a caller's own transaction. */
function putBack(seriesId: number, before: TmdbBefore): void {
	const db = getDb();
	if (before.link) {
		const l = before.link;
		db.prepare(`DELETE FROM series_tmdb_links WHERE series_id = ?`).run(seriesId);
		db.prepare(
			`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, title, original_title, year,
				overview, poster_url, runtime, seasons, collection_id, collection_name, linked_at, backdrop_url,
				public_score, public_votes, public_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			seriesId,
			l.tmdb_id,
			l.media,
			l.via,
			l.title,
			l.original_title,
			l.year,
			l.overview,
			l.poster_url,
			l.runtime,
			l.seasons,
			l.collection_id,
			l.collection_name,
			l.linked_at,
			l.backdrop_url,
			l.public_score,
			l.public_votes,
			l.public_at
		);
	} else db.prepare(`DELETE FROM series_tmdb_links WHERE series_id = ?`).run(seriesId);
	decide(seriesId, before.decision, before.decision ? Date.now() : null);
}

function decide(seriesId: number, decision: SearchRow['decision'], at: number | null): void {
	const db = getDb();
	const changed = db
		.prepare(`UPDATE tmdb_link_searches SET decision = ?, decided_at = ? WHERE series_id = ?`)
		.run(decision, at, seriesId).changes;
	if (!changed && decision) {
		// Never searched (an UNLINK of a pasted link): the decision still needs its row.
		const { title } = titlesOfSeries(seriesId);
		db.prepare(
			`INSERT INTO tmdb_link_searches (series_id, query, searched_at, decision, decided_at)
			VALUES (?, ?, NULL, ?, ?)`
		).run(seriesId, tmdbQuery(title).query, decision, at);
	}
}

/**
 * UNLINK: the link goes, and so does every later pass's chance to make it
 * again. A NONE OF THESE leaves the review the same way, with no link to take.
 */
export function tmdbUnlink(seriesId: number, now = Date.now()): TmdbBefore {
	const before = beforeOf(seriesId);
	getDb().transaction(() => {
		getDb().prepare(`DELETE FROM series_tmdb_links WHERE series_id = ?`).run(seriesId);
		decide(seriesId, 'unlinked', now);
	})();
	nfosAgain(seriesId);
	return before;
}

export function tmdbNone(seriesId: number, now = Date.now()): TmdbBefore {
	const before = beforeOf(seriesId);
	decide(seriesId, 'none', now);
	return before;
}

// ---- searching ----------------------------------------------------------------------------

function saveSearch(
	seriesId: number,
	query: string,
	year: number | null,
	found: TmdbTitle[],
	now: number
): void {
	const db = getDb();
	db.prepare(
		`INSERT INTO tmdb_link_searches (series_id, query, year, searched_at, found)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (series_id) DO UPDATE SET query = excluded.query, year = excluded.year,
			searched_at = excluded.searched_at, found = excluded.found`
	).run(seriesId, query, year, now, found.length);
	db.prepare(`DELETE FROM tmdb_link_candidates WHERE series_id = ?`).run(seriesId);
	const put = db.prepare(
		`INSERT OR IGNORE INTO tmdb_link_candidates (series_id, tmdb_id, rank, data) VALUES (?, ?, ?, ?)`
	);
	found.forEach((t, rank) => put.run(seriesId, t.id, rank, JSON.stringify(t)));
}

/**
 * One search: the source title's query with its year, and, should a year
 * find nothing, the query alone (a source's year is sometimes the upload's).
 */
async function find(kind: TmdbKind, query: string, year: number | null): Promise<TmdbTitle[]> {
	const client = catalogueClient('tmdb');
	const hits = await client.search(kind, query, year);
	return hits.length || year === null ? hits : client.search(kind, query, null);
}

export type TmdbPassResult = {
	searched: number;
	linked: number;
	offered: number;
	/** Links whose score was asked for again; absent for none. */
	scored?: number;
};

/**
 * The scores that are a week old, or were never asked for, asked again by id: each
 * linked film or show shown in the library, the longest ago first, up to `limit`.
 * Only the score is written; the link keeps what it was made with. One that can't be
 * had waits a day and ends the turn, so it isn't the first asked at the next tick.
 */
async function refreshScores(
	limit: number,
	now: number,
	log?: (line: string) => void
): Promise<number> {
	const db = getDb();
	const due = db
		.prepare(
			`SELECT s.id, s.kind, l.tmdb_id AS tmdb FROM series_tmdb_links l
			JOIN series s ON s.id = l.series_id JOIN roots r ON r.id = s.root_id
			WHERE ${LINKABLE} AND ${VISIBLE_SQL} AND (l.public_at IS NULL OR l.public_at <= ?)
			ORDER BY l.public_at IS NOT NULL, l.public_at, s.id LIMIT ?`
		)
		.all(now - PUBLIC_STALE_MS, limit) as { id: number; kind: TmdbKind; tmdb: number }[];
	// By the entry too: the link may be another's by the time TMDB answers.
	const put = db.prepare(
		`UPDATE series_tmdb_links SET public_score = ?, public_votes = ?, public_at = ?
		WHERE series_id = ? AND tmdb_id = ?`
	);
	const later = db.prepare(
		`UPDATE series_tmdb_links SET public_at = ? WHERE series_id = ? AND tmdb_id = ?`
	);
	let n = 0;
	for (const r of due) {
		let t: TmdbTitle | null;
		try {
			t = await catalogueClient('tmdb').byId(r.kind, r.tmdb);
		} catch (e) {
			later.run(publicRetryAt(now), r.id, r.tmdb);
			log?.(`tmdb: a score: ${e instanceof Error ? e.message : String(e)}`);
			break;
		}
		// Gone from TMDB: asked, and what it had stays.
		if (t) put.run(t.score ?? null, t.votes ?? null, now, r.id, r.tmdb);
		else later.run(now, r.id, r.tmdb);
		n += 1;
	}
	return n;
}

/**
 * The pass (after an import and in `yarn run links`, beside AniList's): up to
 * `limit` films and shows never searched, or waiting on a SEARCH AGAIN, are
 * searched; a sure match links (`via = 'exact'`), the rest wait in the review.
 * A hidden series is never searched (doc/LINKS.md, decision 1), a settled one
 * never again. With no key it does nothing at all.
 */
export async function tmdbPass(
	opts: { limit?: number; now?: number; log?: (line: string) => void } = {}
): Promise<TmdbPassResult> {
	const out: TmdbPassResult = { searched: 0, linked: 0, offered: 0 };
	if (!catalogueConfigured('tmdb')) return out;
	const now = opts.now ?? Date.now();
	const rows = getDb()
		.prepare(
			`SELECT s.id, s.kind, s.title, s.link_asks AS asks, ls.query AS queued FROM series s JOIN roots r ON r.id = s.root_id
			LEFT JOIN tmdb_link_searches ls ON ls.series_id = s.id
			WHERE ${LINKABLE} AND ${VISIBLE_SQL}
				AND NOT EXISTS (SELECT 1 FROM series_tmdb_links l WHERE l.series_id = s.id)
				AND (ls.series_id IS NULL OR (ls.searched_at IS NULL AND ls.decision IS NULL))
			ORDER BY s.id LIMIT ?`
		)
		.all(opts.limit ?? 60) as {
		id: number;
		kind: TmdbKind;
		title: string;
		/** Its kind was changed here (kind-switch.ts): what is found waits for the reader. */
		asks: number;
		queued: string | null;
	}[];
	for (const r of rows) {
		const own = tmdbQuery(r.title);
		// A SEARCH AGAIN the user typed is asked as typed, with no year.
		const query = r.queued ?? own.query;
		const year = r.queued && r.queued !== own.query ? null : own.year;
		const found = await find(r.kind, query, year);
		const sure = r.asks ? null : tmdbSure(titlesOfSeries(r.id).titles, year, found);
		const linked = sure ? await catalogueClient('tmdb').byId(r.kind, sure.id) : null;
		getDb().transaction(() => {
			saveSearch(r.id, query, year, found, now);
			if (linked) writeLink(r.id, linked, 'exact', now);
		})();
		if (linked) nfosAgain(r.id);
		out.searched += 1;
		if (linked) out.linked += 1;
		else if (found.length) out.offered += 1;
	}
	if (rows.length) opts.log?.(`tmdb: ${out.searched} searched, ${out.linked} linked`);
	const scored = await refreshScores(opts.limit ?? 60, now, opts.log);
	if (scored) out.scored = scored;
	return out;
}

/**
 * FIND and SEARCH AGAIN from the review or the series screen: TMDB asked at
 * once with the user's words. A search the user runs never links by
 * itself, even on one equal title (the AniList review's rule).
 */
export async function tmdbSearchNow(
	seriesId: number,
	query: string,
	now = Date.now()
): Promise<number> {
	const q = query.trim();
	if (!q) throw new Error('a title to search');
	const kind = kindOfSeries(seriesId);
	if (!kind) throw new Error('not a film or a show');
	const own = tmdbQuery(q);
	const found = await find(kind, own.query, own.year);
	saveSearch(seriesId, q, own.year, found, now);
	return found.length;
}

// ---- what the screens read ----------------------------------------------------------------

export type TmdbLinkState = {
	/** This install has a TMDB key. Without one, every other field is empty and the line says SET UP. */
	configured: boolean;
	linked: {
		tmdbId: number;
		media: 'movie' | 'tv';
		title: string;
		year: number | null;
		via: TmdbVia;
		runtime: number | null;
		seasons: number | null;
		collection: { id: number; name: string } | null;
	} | null;
	decision: 'none' | 'unlinked' | null;
	candidates: number;
	searched: boolean;
	/** A SEARCH AGAIN waiting for the next pass. */
	queued: boolean;
	/** Hidden series are never searched: FIND is a pasted link only. */
	hidden: boolean;
	/** Where the title and cover come from without TMDB: the source's own name (`MOVIES MOD`). */
	source: string;
};

/** The LINK state of a film or a show, or null for any other kind. */
export function tmdbLinkState(seriesId: number): TmdbLinkState | null {
	const r = getDb()
		.prepare(
			`SELECT s.kind, s.source, ${HIDDEN_SQL} AS hidden,
				(SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = s.id AND t.namespace = 'source' LIMIT 1) AS site
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`
		)
		.get(seriesId) as
		{ kind: Kind; source: string; site: string | null; hidden: number } | undefined;
	if (!r || !isTmdbKind(r.kind)) return null;
	const l = linkOf(seriesId);
	const s = searchOf(seriesId);
	return {
		configured: catalogueConfigured('tmdb'),
		linked: l
			? {
					tmdbId: l.tmdb_id,
					media: l.media,
					title: l.title,
					year: l.year,
					via: l.via,
					runtime: l.runtime,
					seasons: l.seasons,
					collection:
						l.collection_id !== null ? { id: l.collection_id, name: l.collection_name } : null
				}
			: null,
		decision: l ? null : (s?.decision ?? null),
		candidates: l ? 0 : candidatesOf(seriesId).length,
		searched: !!s?.searched_at,
		queued: !!s && s.searched_at === null && s.decision === null,
		hidden: !!r.hidden,
		source: (r.site || r.source).toUpperCase()
	};
}

/** What a linked film or show knows from TMDB, for the screen's count line and ABOUT. */
export function tmdbFacts(seriesId: number): TmdbTitle | null {
	const l = linkOf(seriesId);
	return l ? titleOfLink(l) : null;
}

/**
 * SEARCH AGAIN that waits for the pass, with the user's words: the row's
 * search is cleared, its candidates go, and a decision stays (the user asked
 * for a search, not to take back NONE OF THESE; FIND clears that).
 */
export function tmdbQueueSearch(seriesId: number, query: string): void {
	const db = getDb();
	db.transaction(() => {
		db.prepare(
			`INSERT INTO tmdb_link_searches (series_id, query, searched_at, found) VALUES (?, ?, NULL, 0)
			ON CONFLICT (series_id) DO UPDATE SET query = excluded.query, searched_at = NULL, found = 0,
				decision = NULL, decided_at = NULL`
		).run(seriesId, query.trim());
		db.prepare(`DELETE FROM tmdb_link_candidates WHERE series_id = ?`).run(seriesId);
	})();
}

/**
 * A TMDB candidate as the review draws it, in the shape Ranobe's already has
 * (`key`, `href`, `coverUrl`, its rows and why-line), so the page draws either
 * the same way. `exact` is `tmdbSure`'s title rule for the EXACT TITLE chip.
 */
export type TmdbReviewCandidate = {
	key: string;
	tmdbId: number;
	media: 'movie' | 'tv';
	title: string;
	alts: string[];
	why: string;
	rows: Row[];
	ids: string;
	coverUrl: string | null;
	coverNote: null;
	href: string;
	exact: boolean;
};

/**
 * One film's or show's review item (`service: 'tmdb'`), in the shape the
 * page reads of every item, with THIS SERIES' rows and the searched line
 * drawn here, as Ranobe's are, since the page's own are AniList's.
 */
export type TmdbReviewItem = {
	service: 'tmdb';
	seriesId: number;
	title: string;
	alts: string[];
	kind: TmdbKind;
	hue: number;
	sourceKind: string;
	chapters: number;
	hasCover: boolean;
	coverAt: number | null;
	query: string;
	found: number;
	searched: boolean;
	searchedAt: number | null;
	queued: boolean;
	cutShort: boolean;
	year: number | null;
	hidden: boolean;
	rows: { label: string; value: string }[];
	searchedLine: string;
	candidates: TmdbReviewCandidate[];
};

export const tmdbHref = (media: 'movie' | 'tv', id: number) =>
	`https://www.themoviedb.org/${media}/${id}`;

function reviewCandidate(series: { titles: string[]; year: number | null }, c: TmdbTitle) {
	const ours = new Set(tmdbMatchTitles(series.titles).map(normaliseTitle).filter(Boolean));
	return {
		key: `tmdb:${c.id}`,
		tmdbId: c.id,
		media: c.media,
		title: c.title,
		alts: tmdbTitles(c).slice(1),
		why: tmdbWhy(series, c),
		rows: tmdbRows(series, c),
		ids: `TMDB ${c.id}`,
		coverUrl: c.poster,
		coverNote: null,
		href: tmdbHref(c.media, c.id),
		exact: tmdbTitles(c).some((t) => ours.has(normaliseTitle(t)))
	} satisfies TmdbReviewCandidate;
}

type ItemRow = {
	id: number;
	kind: Kind;
	title: string;
	alt_titles: string | null;
	source_title: string | null;
	hue: number;
	source: string;
	cover_key: string;
	cover_at: number | null;
	chapters: number;
	site: string | null;
	hidden: number;
};

/** "THE LONG FERRY · 2024", the review's word for what was asked. */
const asked = (query: string, year: number | null) =>
	year ? `“${query}” · ${year}` : `“${query}”`;

/** One film's or show's review item: its titles and what the last search found. */
export function tmdbReviewItem(seriesId: number): TmdbReviewItem | null {
	const r = getDb()
		.prepare(
			`SELECT s.id, s.kind, s.title, s.alt_titles, s.source_title, s.hue, s.source, s.cover_key, s.cover_at,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.shadowed = 0) AS chapters,
				(SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = s.id AND t.namespace = 'source' LIMIT 1) AS site,
				${HIDDEN_SQL} AS hidden
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`
		)
		.get(seriesId) as ItemRow | undefined;
	if (!r || !isTmdbKind(r.kind)) return null;
	const s = searchOf(seriesId);
	const titles = titlesOfRow(r);
	const own = tmdbQuery(r.title);
	const year = s?.year ?? own.year;
	const query = s?.query ?? own.query;
	const candidates = candidatesOf(seriesId).map((c) => reviewCandidate({ titles, year }, c));
	const searched = !!s?.searched_at;
	const queued = !!s && s.searched_at === null && s.decision === null;
	const film = catalogueType(r.kind) === 'movie';
	const site = (r.site ?? '').toUpperCase();
	return {
		service: 'tmdb',
		seriesId: r.id,
		title: r.title,
		alts: shownTitles(r).slice(1),
		kind: r.kind,
		hue: r.hue,
		sourceKind: site || r.source.toUpperCase(),
		chapters: r.chapters,
		// Drawn is `cover_at`'s to say: a thumbnail kept with no key is still drawn.
		hasCover: r.cover_at !== null,
		coverAt: r.cover_at,
		query,
		found: s?.found ?? 0,
		searched,
		searchedAt: s?.searched_at ?? null,
		queued,
		cutShort: false,
		year,
		hidden: !!r.hidden,
		rows: [
			{
				label: 'SOURCE',
				value: [...new Set([site, r.source.toUpperCase()].filter(Boolean))].join(' · ')
			},
			film
				? { label: 'FILE', value: r.chapters === 1 ? 'ONE FILM' : `${r.chapters} ENTRIES` }
				: { label: 'EPISODES', value: String(r.chapters) },
			{ label: 'YEAR', value: year ? `${year} · FROM ITS TITLE` : 'NOT IN ITS TITLE' }
		],
		searchedLine: r.hidden
			? 'HIDDEN SERIES ARE NEVER SEARCHED · ONLY A PASTED LINK, WHICH SENDS NOTHING BUT ITS ID'
			: queued
				? `A SEARCH FOR ${asked(query, null)} WAITS FOR THE NEXT PASS`
				: !searched
					? 'NOT SEARCHED YET · SEARCH AGAIN ASKS TMDB NOW'
					: `SEARCHED TMDB FOR ${asked(query, year)} · ${s?.found ?? 0} FOUND${candidates.length ? ' · TAP ONE TO LINK' : ''}`,
		candidates
	};
}

/** A pasted TMDB link, read as one candidate. Only its id leaves; a film's link on a show is refused. */
export async function tmdbPastedCandidate(
	seriesId: number,
	ref: { media: 'movie' | 'tv'; id: number }
): Promise<TmdbReviewCandidate | null> {
	const item = tmdbReviewItem(seriesId);
	if (!item) return null;
	if (tmdbMedia(item.kind) !== ref.media) throw new Error('wrong kind');
	const t = await catalogueClient('tmdb').byId(item.kind, ref.id);
	return t
		? reviewCandidate({ titles: titlesOfSeries(seriesId).titles, year: item.year }, t)
		: null;
}

// ---- UNDO, as the review posts it ---------------------------------------------------------

/**
 * What a review's LINK, NONE OF THESE or UNLINK claims (doc/UNDO.md), as its
 * answer gave it: the link it wrote (`tmdb_id` and `linked_at`), or the
 * decision it wrote and its moment. Only those, never the whole row: the pass's
 * score refresh (`refreshScores`) rewrites a link's `public_*` in place, and
 * that is not a relink.
 */
export type TmdbClaim =
	{ tmdbId: number; linkedAt: number } | { decision: 'none' | 'unlinked'; decidedAt: number };

/** A claim read from a request body; anything else is none, which UNDO refuses. */
export function parseTmdbClaim(raw: unknown): TmdbClaim | null {
	const c = raw as Record<string, unknown> | null;
	if (!c || typeof c !== 'object') return null;
	if (Number.isSafeInteger(c.tmdbId) && Number.isSafeInteger(c.linkedAt))
		return { tmdbId: c.tmdbId as number, linkedAt: c.linkedAt as number };
	if ((c.decision === 'none' || c.decision === 'unlinked') && Number.isSafeInteger(c.decidedAt))
		return { decision: c.decision, decidedAt: c.decidedAt as number };
	return null;
}

const sameClaim = (a: TmdbClaim, b: TmdbClaim): boolean =>
	'tmdbId' in a
		? 'tmdbId' in b && a.tmdbId === b.tmdbId && a.linkedAt === b.linkedAt
		: 'decision' in b && a.decision === b.decision && a.decidedAt === b.decidedAt;

/** The claim still holds on the live rows: nothing linked or decided since. */
function claimStands(seriesId: number, claim: TmdbClaim): boolean {
	if ('tmdbId' in claim) {
		const l = linkOf(seriesId);
		return !!l && l.tmdb_id === claim.tmdbId && l.linked_at === claim.linkedAt;
	}
	const s = searchOf(seriesId);
	return !!s && s.decision === claim.decision && s.decided_at === claim.decidedAt;
}

/**
 * What the review's last decision on a series replaced, so its UNDO takes it
 * back, as Ranobe's endpoint does, with the decision's own claim. One process
 * serves the review, and a restart forgets it: then UNDO answers false and the
 * band says nothing was undone, which is the truth.
 */
const lastBefore = new Map<number, { before: TmdbBefore; claim: TmdbClaim }>();
type SearchSnapshot = {
	row: SearchRow | null;
	candidates: { tmdb_id: number; rank: number; data: string }[];
	/**
	 * The search's own moment, which its answer gives as `claim`, and the
	 * series as the search left it: its decision and its link, which a search
	 * never writes. A decision or a link since is an act since.
	 */
	claim: {
		searchedAt: number;
		decision: SearchRow['decision'];
		decidedAt: number | null;
		link: { tmdbId: number; linkedAt: number } | null;
	};
};
const lastSearch = new Map<number, SearchSnapshot>();

/** LINK from the review or a paste: the entry's title, for the band. Its claim is `{ tmdbId, linkedAt: now }`. */
export async function tmdbLinkFromReview(
	seriesId: number,
	tmdbId: number,
	via: 'review' | 'pasted',
	now = Date.now()
): Promise<string> {
	const before = await tmdbLink(seriesId, tmdbId, via, now);
	lastBefore.set(seriesId, { before, claim: { tmdbId, linkedAt: now } });
	return linkOf(seriesId)?.title ?? '';
}

/** NONE OF THESE from the review. Its claim is `{ decision: 'none', decidedAt: now }`. */
export function tmdbNoneFromReview(seriesId: number, now = Date.now()): void {
	lastBefore.set(seriesId, {
		before: tmdbNone(seriesId, now),
		claim: { decision: 'none', decidedAt: now }
	});
}

/** UNLINK from the review. Its claim is `{ decision: 'unlinked', decidedAt: now }`. */
export function tmdbUnlinkFromReview(seriesId: number, now = Date.now()): void {
	lastBefore.set(seriesId, {
		before: tmdbUnlink(seriesId, now),
		claim: { decision: 'unlinked', decidedAt: now }
	});
}

/**
 * UNDO of the review's last LINK, NONE OF THESE or UNLINK: only while the
 * journal's entry is the decision `claim` names and the live row still is
 * what it wrote. Linked or decided since (another tab, the pass's link), or
 * no claim, is refused (`SeasonUndoRefused`, `RELINKED`) and stands. No
 * entry (undone already, or a restart forgot it) is nothing to take back
 * (false). The compare and the writes are one transaction.
 */
export function tmdbUndoLast(seriesId: number, claim: TmdbClaim | null): boolean {
	const b = lastBefore.get(seriesId);
	if (!b) return false;
	getDb().transaction(() => {
		if (!claim || !sameClaim(b.claim, claim) || !claimStands(seriesId, claim))
			throw new SeasonUndoRefused(RELINKED);
		putBack(seriesId, b.before);
	})();
	lastBefore.delete(seriesId);
	nfosAgain(seriesId);
	return true;
}

/**
 * SEARCH AGAIN from the review: what it replaced is kept for its UNDO, once
 * the search has run. Its claim is `{ searchedAt: now }`.
 */
export async function tmdbSearchAgain(
	seriesId: number,
	query: string,
	now = Date.now()
): Promise<number> {
	const db = getDb();
	const row = searchOf(seriesId);
	const candidates = db
		.prepare(`SELECT tmdb_id, rank, data FROM tmdb_link_candidates WHERE series_id = ?`)
		.all(seriesId) as SearchSnapshot['candidates'];
	const found = await tmdbSearchNow(seriesId, query, now);
	const left = searchOf(seriesId);
	const link = linkOf(seriesId);
	lastSearch.set(seriesId, {
		row,
		candidates,
		claim: {
			searchedAt: now,
			decision: left?.decision ?? null,
			decidedAt: left?.decided_at ?? null,
			link: link ? { tmdbId: link.tmdb_id, linkedAt: link.linked_at } : null
		}
	});
	return found;
}

/** A SEARCH AGAIN's claim read from a request body: its `searchedAt`, or none. */
export function parseTmdbSearchClaim(raw: unknown): number | null {
	const at = (raw as { searchedAt?: unknown } | null)?.searchedAt;
	return Number.isSafeInteger(at) ? (at as number) : null;
}

/**
 * UNDO of SEARCH AGAIN: the search row, decision included, and the
 * candidates it replaced come back, only while the journal's entry is the
 * search `searchedAt` names and the series is as it left it: the same
 * `searched_at`, the same decision and the same link. Searched again since
 * (another tab, the pass, a kind switch's `askCatalogue`), decided since (a
 * NONE OF THESE, which the old row would wipe) or linked since is refused
 * (`SeasonUndoRefused`, `RELINKED`) and stands. No entry is nothing to take
 * back (false).
 */
export function tmdbUndoSearch(seriesId: number, searchedAt: number | null): boolean {
	const was = lastSearch.get(seriesId);
	if (!was) return false;
	const db = getDb();
	db.transaction(() => {
		const live = searchOf(seriesId);
		const link = linkOf(seriesId);
		const c = was.claim;
		if (
			searchedAt === null ||
			c.searchedAt !== searchedAt ||
			live?.searched_at !== searchedAt ||
			live.decision !== c.decision ||
			live.decided_at !== c.decidedAt ||
			(link?.tmdb_id ?? null) !== (c.link?.tmdbId ?? null) ||
			(link?.linked_at ?? null) !== (c.link?.linkedAt ?? null)
		)
			throw new SeasonUndoRefused(RELINKED);
		db.prepare(`DELETE FROM tmdb_link_searches WHERE series_id = ?`).run(seriesId);
		db.prepare(`DELETE FROM tmdb_link_candidates WHERE series_id = ?`).run(seriesId);
		if (was.row)
			db.prepare(
				`INSERT INTO tmdb_link_searches (series_id, query, year, searched_at, found, decision, decided_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)`
			).run(
				seriesId,
				was.row.query,
				was.row.year,
				was.row.searched_at,
				was.row.found,
				was.row.decision,
				was.row.decided_at
			);
		const put = db.prepare(
			`INSERT INTO tmdb_link_candidates (series_id, tmdb_id, rank, data) VALUES (?, ?, ?, ?)`
		);
		for (const c of was.candidates) put.run(seriesId, c.tmdb_id, c.rank, c.data);
	})();
	lastSearch.delete(seriesId);
	return true;
}

const QUEUE_SQL = (reveal: boolean) => `SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
	JOIN tmdb_link_searches ls ON ls.series_id = s.id
	WHERE ${LINKABLE} AND ${visibleWhere(reveal)} AND ls.searched_at IS NOT NULL AND ls.decision IS NULL
		AND NOT EXISTS (SELECT 1 FROM series_tmdb_links l WHERE l.series_id = s.id)`;

/**
 * The films and shows that wait for the user: searched, not linked, not
 * settled. A search that found nothing waits too, as AniList's does, since
 * FIND with other words is what it wants.
 */
export function tmdbQueue(reveal: boolean): TmdbReviewItem[] {
	if (!catalogueConfigured('tmdb')) return [];
	return (
		getDb()
			.prepare(`${QUEUE_SQL(reveal)} ORDER BY s.title`)
			.all() as { id: number }[]
	)
		.map((r) => tmdbReviewItem(r.id))
		.filter((x): x is TmdbReviewItem => x !== null);
}

export function tmdbQueueCount(reveal: boolean): number {
	if (!catalogueConfigured('tmdb')) return 0;
	return (
		getDb()
			.prepare(`SELECT COUNT(*) AS n FROM (${QUEUE_SQL(reveal)})`)
			.get() as { n: number }
	).n;
}

/** How many films and shows are linked: the CATALOGUES line's count. */
export function tmdbLinkCount(): number {
	return (getDb().prepare(`SELECT COUNT(*) AS n FROM series_tmdb_links`).get() as { n: number }).n;
}
