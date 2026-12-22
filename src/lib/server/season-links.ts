import type Database from 'better-sqlite3';
import { getDb } from './db.ts';
import { HIDDEN_SQL } from './visibility.ts';
import {
	MEDIA,
	Unreachable,
	anilistAs,
	anilistPublic,
	toCandidate,
	type Media,
	type Via,
	kindOf,
	publicOf
} from './catalogue.ts';
import { clearAniSkip } from './anime/marks.ts';
import { askAlone, askEntries, voided, type Ask } from './relations.ts';
import {
	candidateKind,
	coverOnly,
	isAnime,
	normaliseTitle,
	wrongKind,
	type Candidate,
	type SeasonDecision
} from '../library/catalogue.ts';
import {
	openSeason,
	partOf,
	partsOf,
	seasonSearchTitle,
	seasonsOf,
	type PartSpan,
	type SeasonSpan
} from '../library/anime.ts';
import type { Kind } from '../library/types.ts';

/**
 * An anime's catalogue links, one per season (doc/LINKS.md, doc/TRACKING.md).
 * AniList and MAL list each season as its
 * own entry, and a tsundoku series holds several, so `series_links` -- one row
 * a series, which is right for a manga or a novel -- cannot say which entry a
 * season's episodes belong to. This module owns the row that can:
 * `series_season_links`, keyed by series, season and part.
 *
 * - **Season 0 is a flat list**, and one entry covering the whole run. A link
 *   made before migration 62 lived in `series_links` alone; migration 68 moved
 *   each onto its season's row -- the lowest numbered season, or season 0 for
 *   a flat list (doc/LINKS.md, "A link from before the seasons"). `legacyLink`
 *   still reads such a row wherever no season row exists, for a route that
 *   might write one; none does for an anime. Migration 74 took away
 *   every anime's row that had a season row beside it, so a `series_links`
 *   row of an anime is only ever this fallback.
 * - **Two parts** are one season a catalogue split in two: part 2 begins
 *   after part 1's episode count (`episodes`, stored with the link).
 * - **The other seasons** come from the linked entry's own PREQUEL/SEQUEL
 *   relations, matched by order along the chain and checked by episode count.
 */

export type SeasonVia = Via | 'relations';

export type SeasonLink = {
	seriesId: number;
	season: number;
	part: number;
	anilistId: number | null;
	malId: number | null;
	via: SeasonVia;
	title: string;
	coverUrl: string;
	linkedAt: number;
	resolvedAt: number | null;
	filledRating: number | null;
	score: number | null;
	format: string | null;
	episodes: number | null;
	year: number | null;
};

type Row = {
	series_id: number;
	season: number;
	part: number;
	anilist_id: number | null;
	mal_id: number | null;
	via: SeasonVia;
	title: string;
	cover_url: string;
	linked_at: number;
	resolved_at: number | null;
	filled_rating: number | null;
	score: number | null;
	format: string | null;
	episodes: number | null;
	year: number | null;
};

const asLink = (r: Row): SeasonLink => ({
	seriesId: r.series_id,
	season: r.season,
	part: r.part,
	anilistId: r.anilist_id,
	malId: r.mal_id,
	via: r.via,
	title: r.title,
	coverUrl: r.cover_url,
	linkedAt: r.linked_at,
	resolvedAt: r.resolved_at,
	filledRating: r.filled_rating,
	score: r.score,
	format: r.format,
	episodes: r.episodes,
	year: r.year
});

export function seasonLink(seriesId: number, season: number, part = 1): SeasonLink | null {
	const r = getDb()
		.prepare(`SELECT * FROM series_season_links WHERE series_id = ? AND season = ? AND part = ?`)
		.get(seriesId, season, part) as Row | undefined;
	return r ? asLink(r) : null;
}

export function seasonLinks(seriesId: number, db: Database.Database = getDb()): SeasonLink[] {
	return (
		db
			.prepare(`SELECT * FROM series_season_links WHERE series_id = ? ORDER BY season, part`)
			.all(seriesId) as Row[]
	).map(asLink);
}

/**
 * The link a series had before migration 62, read as season 0's: `series_links`
 * kept meaning what it always meant -- one entry for the series -- and an
 * anime nobody split has one season (or none given), which is exactly that.
 * The caller says which season it is attributed to (the first one in its
 * list), since only the list knows. Migration 68 gave every such anime its
 * season row, so for an anime this answers only beside no season row at all:
 * a `series_links` row nothing writes for an anime (the import's
 * `linkFromTracker` is Mihon's, whose series are comics).
 */
export function legacyLink(seriesId: number, db: Database.Database = getDb()): SeasonLink | null {
	const r = db.prepare(`SELECT * FROM series_links WHERE series_id = ?`).get(seriesId) as
		| {
				anilist_id: number | null;
				mal_id: number | null;
				via: Via;
				title: string;
				cover_url: string;
				linked_at: number;
				resolved_at: number | null;
				filled_rating: number | null;
				score: number | null;
				format: string | null;
		  }
		| undefined;
	if (!r || (!r.anilist_id && !r.mal_id)) return null;
	return {
		seriesId,
		season: 0,
		part: 1,
		anilistId: r.anilist_id,
		malId: r.mal_id,
		via: r.via,
		title: r.title,
		coverUrl: r.cover_url,
		linkedAt: r.linked_at,
		resolvedAt: r.resolved_at,
		filledRating: r.filled_rating,
		score: r.score,
		format: r.format,
		episodes: null,
		year: null
	};
}

/**
 * The season (and part) of this series that already holds the entry, other
 * than the one named: no two seasons or parts of one show are ever the same
 * AniList or MAL entry. AniList's search for "Show Season
 * 2" lists "Show" too, so season 1's entry turns up among season 2's hits;
 * linking it there would send season 2's episode numbers to season 1's entry.
 * A link of the series' from before migration 62, with no season row beside it,
 * is its first season's (as `seriesSeasons` reads it).
 */
export function seasonHolding(
	seriesId: number,
	season: number,
	part: number,
	c: { anilistId: number | null; malId: number | null }
): { season: number; part: number } | null {
	let held = seasonLinks(seriesId);
	if (!held.length) {
		const old = legacyLink(seriesId);
		const first = seasonEntries(seriesId)[0]?.season ?? 0;
		held = old ? [{ ...old, season: first }] : [];
	}
	const other = held.find(
		(l) =>
			!(l.season === season && l.part === part) &&
			((c.anilistId !== null && l.anilistId === c.anilistId) ||
				(c.malId !== null && l.malId === c.malId))
	);
	return other ? { season: other.season, part: other.part } : null;
}

/** A series' kind, its title, and whether it is hidden: what every season action asks first. */
export function seriesRow(seriesId: number, db: Database.Database = getDb()) {
	return db
		.prepare(
			`SELECT s.kind, s.title, ${HIDDEN_SQL} AS hidden
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`
		)
		.get(seriesId) as { kind: Kind; title: string; hidden: number } | undefined;
}

/** The season an anime's actions write and read by default: the one CONTINUE is in, or the first. */
export function openSeasonOf(seriesId: number): number {
	const view = seriesSeasons(seriesId);
	return view?.open ?? 0;
}

/**
 * The season of an anime that still wants a look: the one an action that names
 * no season acts on (`link`, `noneOfThese`, `offered`, `searchNow`, SKIP and a
 * pass row with no season, `/links?series=N` with no `&season`). The pass and
 * the review queue name their own season, a row and an item a season, so
 * they do not ask this. That is the open season when it has neither a link
 * nor a decision, otherwise the first season in list order with neither,
 * otherwise none.
 *
 * This is the TypeScript twin of `NEEDS_LOOK` in `catalogue.ts`: a season is
 * `COALESCE(entries.season, 0)` over the series' unshadowed entries, and it is
 * settled by any `series_season_links` or `season_link_decisions` row at that
 * season, whatever the part. A series with no season rows at all keeps the
 * series-level gate there, so a link or decision of the series' own (one made
 * before migration 62) leaves nothing to look at here either. The two must agree:
 * a series `NEEDS_LOOK` lets in has a season here, and one it keeps out has
 * none.
 *
 * Not the season being watched: that is `openSeasonOf`, which rating, the
 * sheet and tracking read.
 */
export function seasonToLook(seriesId: number): number | undefined {
	const s = seriesRow(seriesId);
	if (!s || !isAnime(s.kind)) return undefined;
	const db = getDb();
	const rows = (
		db
			.prepare(
				`SELECT season FROM series_season_links WHERE series_id = ?
				UNION SELECT season FROM season_link_decisions WHERE series_id = ?`
			)
			.all(seriesId, seriesId) as { season: number }[]
	).map((r) => r.season);
	// No season rows: `NEEDS_LOOK`'s series-level arm, and the open season is
	// open by definition -- season 0 for a show whose source gave no episodes yet.
	if (!rows.length)
		return db.prepare(`SELECT 1 FROM series_links WHERE series_id = ?`).get(seriesId) ||
			db.prepare(`SELECT 1 FROM link_decisions WHERE series_id = ?`).get(seriesId)
			? undefined
			: openSeasonOf(seriesId);
	const settled = new Set(rows);
	const order: number[] = [];
	for (const e of seasonEntries(seriesId, db)) if (!order.includes(e.season)) order.push(e.season);
	const open = openSeasonOf(seriesId);
	if (order.includes(open) && !settled.has(open)) return open;
	return order.find((n) => !settled.has(n));
}

/** The episode numbers of a season, in list order, as a catalogue counts them. */
function seasonEntries(
	seriesId: number,
	db: Database.Database = getDb()
): {
	id: number;
	season: number;
	number: number;
	readAt: number | null;
	note: string;
	position: number;
}[] {
	return db
		.prepare(
			`SELECT id, COALESCE(season, 0) AS season, COALESCE(episode_number, position) AS number,
				read_at AS readAt, COALESCE(episode_note, '') AS note, position
			FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position, id`
		)
		.all(seriesId) as {
		id: number;
		season: number;
		number: number;
		readAt: number | null;
		note: string;
		position: number;
	}[];
}

/** A series' seasons, in the order its episode list holds them, with what each link says. */
export type SeasonView = SeasonSpan & {
	/** Part 1 of the season, which is the line the LINK row draws. */
	link: SeasonLink | null;
	parts: { part: number; from: number; to: number; link: SeasonLink | null }[];
	/** The last search for the season: "4 CANDIDATES", "NOTHING FOUND". */
	candidates: number;
	searched: boolean;
	queued: boolean;
	/** NONE OF THESE (`none`) or UNLINK (`unlinked`) settled it: no pass asks again. */
	decision: SeasonDecision | null;
	/** What FIND asks AniList for. */
	searchTitle: string;
};

export type SeriesSeasons = {
	kind: Kind;
	title: string;
	hidden: boolean;
	seasons: SeasonView[];
	/** The season CONTINUE is in, which the rows fold round. */
	open: number;
};

/**
 * Every season of an anime with its link, its parts and its last search. Null
 * for a series with no episodes, or one that isn't an anime: only an anime
 * links a season at a time.
 */
export function seriesSeasons(
	seriesId: number,
	db: Database.Database = getDb()
): SeriesSeasons | null {
	const s = seriesRow(seriesId, db);
	if (!s || !isAnime(s.kind)) return null;
	const entries = seasonEntries(seriesId, db);
	const spans: SeasonSpan[] = seasonsOf(
		entries.map((e) => ({
			id: e.id,
			number: e.number,
			label: '',
			readAt: e.readAt,
			lastPosition: null,
			lastOpenedAt: null,
			episode: {
				durationS: null,
				season: e.season,
				number: e.number,
				note: (e.note as '' | 'filler' | 'recap') ?? '',
				thumb: '',
				endingAt: null
			}
		}))
	);
	const links = seasonLinks(seriesId, db);
	// A series whose source gave no episodes yet still has one season: the row
	// its link is in, which is what a pasted or listed link can be made on.
	if (!spans.length) {
		const own = links[0] ?? legacyLink(seriesId, db);
		if (own)
			spans.push({
				season: own.season,
				from: 1,
				to: own.episodes ?? 0,
				count: 0,
				aired: own.episodes ?? 0,
				watched: 0
			});
	}
	// The season's own search is part 1's: a `+ A SECOND PART` visit writes
	// part 2's row, which never stands for the season's.
	const searched = db
		.prepare(
			`SELECT season, searched_at, found FROM season_link_searches WHERE series_id = ? AND part = 1`
		)
		.all(seriesId) as { season: number; searched_at: number | null; found: number }[];
	return {
		kind: s.kind,
		title: s.title,
		hidden: !!s.hidden,
		open:
			openSeason(
				entries.map((e) => ({
					id: e.id,
					number: e.number,
					readAt: e.readAt,
					lastPosition: null,
					lastOpenedAt: null,
					episode: {
						durationS: null,
						season: e.season,
						number: e.number,
						note: '',
						thumb: '',
						endingAt: null
					}
				}))
			) ??
			spans[0]?.season ??
			0,
		seasons: spans.map((span) => {
			const own = links.filter((l) => l.season === span.season);
			// The series' own link before migration 62 is the first season's (or the
			// flat list's), never a later season's: it covers the whole run.
			const first = spans[0]?.season ?? 0;
			// A link from before migration 62 stands for the series, so it is read as a
			// season's only when no season has a row of its own.
			const old =
				!links.length && (span.season === 0 || span.season === first)
					? legacyLink(seriesId, db)
					: null;
			const legacy = old ? { ...old, season: span.season } : null;
			const head = own.find((l) => l.part === 1) ?? own[0] ?? legacy;
			const partRows = own.length ? own : head ? [head] : [];
			const parts: PartSpan[] = partsOf(
				partRows.map((l) => ({ part: l.part, episodes: l.episodes })),
				span.aired
			);
			const search = searched.find((x) => x.season === span.season);
			return {
				...span,
				link: head,
				parts: parts.map((p) => ({
					...p,
					link: partRows.find((l) => l.part === p.part) ?? null
				})),
				candidates: search?.searched_at ? search.found : 0,
				searched: !!search?.searched_at,
				queued:
					!!search?.searched_at === false &&
					!!db
						.prepare(
							`SELECT 1 FROM season_link_searches WHERE series_id = ? AND season = ? AND part = 1`
						)
						.get(seriesId, span.season),
				decision: seasonDecision(seriesId, span.season, db),
				searchTitle: seasonSearchTitle(s.title, span.season)
			};
		})
	};
}

/**
 * The catalogue entry an anime's episode is in, and its number there: what
 * AniSkip is keyed by. An episode is its season's, so it is read from
 * that season's own row (`series_season_links`) -- part 2 of a season split
 * in two from part 2's, numbered from 1 within it (the season's EP. 13 is
 * part 2's EP. 1) -- and never from another season's, so season 2's EP. 3 is
 * season 2's entry and season 1's EP. 3 season 1's. A season with no row of
 * its own has no entry.
 *
 * One part is the whole season, however its episodes are numbered, and its
 * span is not consulted: a season the source lists longer than the entry is
 * still that entry's. The exception is a season whose only row is a later
 * part (an orphaned part 2): its `partsOf` span is empty, because part
 * 1's count is what would place it and that row is gone, so `partOf` answers
 * null for every episode and no skip times are asked for any of them.
 * Reading "one part" as the whole season regardless would ask part 2's entry
 * for the season's EP. 3 as its EP. 3.
 *
 * Only a series with no season rows at all, linked before migration 62, reads
 * `series_links`: its one link is its first season's or its flat list's
 * (`legacyLink`), so an episode of season 0 or 1 is that entry's and a later
 * season's is nobody's. Null for no entry, or an episode its parts don't
 * number.
 */
export function episodeEntry(
	seriesId: number,
	season: number | null,
	number: number,
	db: Database.Database = getDb()
): {
	anilistId: number | null;
	malId: number | null;
	format: string | null;
	number: number;
} | null {
	const s = season ?? 0;
	if (!seasonLinks(seriesId, db).length) {
		const old = s <= 1 ? legacyLink(seriesId, db) : null;
		return old ? { anilistId: old.anilistId, malId: old.malId, format: old.format, number } : null;
	}
	const sv = seriesSeasons(seriesId, db)?.seasons.find((x) => x.season === s);
	if (!sv) return null;
	// One part is the whole season, however its episodes are numbered -- unless
	// that one part is a later one (an orphaned part 2): its span is
	// empty and `partOf` answers null, where reading it as the whole season
	// would number EP. 3 as part 2's.
	const at =
		sv.parts.length > 1 || (sv.parts[0]?.part ?? 1) > 1
			? partOf(sv.parts, number)
			: { part: sv.parts[0]?.part ?? 1, number };
	const l = at ? sv.parts.find((p) => p.part === at.part)?.link : null;
	return at && l
		? { anilistId: l.anilistId, malId: l.malId, format: l.format, number: at.number }
		: null;
}

/**
 * The show's own ids, for what names the whole show to another service
 * (Jellyfin's `tvshow.nfo`): season 1's link, else the earliest season
 * linked, part 1 first, among links to an anime's own kind of entry
 * (`ownEntry`'s rule, which the caller passes in). Read from the season rows,
 * so a show with only season 2 linked still has ids; `series_links` answers
 * only for a series linked before migration 62, with no season rows.
 */
export function showEntry(
	seriesId: number,
	own: (format: string | null) => boolean,
	db: Database.Database = getDb()
): { anilistId: number | null; malId: number | null } | null {
	const rows = seasonLinks(seriesId, db).filter((l) => own(l.format));
	if (!rows.length) {
		if (seasonLinks(seriesId, db).length) return null;
		const old = legacyLink(seriesId, db);
		return old && own(old.format) ? { anilistId: old.anilistId, malId: old.malId } : null;
	}
	const order = (n: number) => (n === 1 ? -1 : n);
	const l = rows.reduce((a, b) =>
		order(b.season) < order(a.season) || (b.season === a.season && b.part < a.part) ? b : a
	);
	return { anilistId: l.anilistId, malId: l.malId };
}

// ---- writing -------------------------------------------------------------------------------

/**
 * Link a season (or one of its parts) to an entry the reader chose. Replaces a
 * link it had; a link of the series' before migration 62 goes with it, since the
 * season's own row now says what that one said. AniSkip's answers go too, as
 * at every other way of linking.
 *
 * Refused (false, nothing written) when another season or part of the show
 * holds the entry (`seasonHolding`), whatever the route: the pass's sure
 * match, the reader's list, the relations, the queue's LINK and a pasted link
 * all come through here, so the rule holds at every one.
 */
export function linkSeason(
	seriesId: number,
	season: number,
	part: number,
	c: Candidate,
	via: SeasonVia,
	now = Date.now()
): boolean {
	const db = getDb();
	return db.transaction(() => {
		if (seasonHolding(seriesId, season, part, c)) return false;
		db.prepare(
			`INSERT INTO series_season_links
				(series_id, season, part, anilist_id, mal_id, via, title, cover_url, linked_at, resolved_at, format, episodes, year,
				public_score, public_mean, public_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (series_id, season, part) DO UPDATE SET anilist_id = excluded.anilist_id,
				mal_id = excluded.mal_id, via = excluded.via, title = excluded.title,
				cover_url = excluded.cover_url, linked_at = excluded.linked_at,
				resolved_at = excluded.resolved_at, filled_rating = NULL, score = NULL,
				format = excluded.format, episodes = excluded.episodes, year = excluded.year,
				public_score = excluded.public_score, public_mean = excluded.public_mean,
				public_at = excluded.public_at`
		).run(
			seriesId,
			season,
			part,
			c.anilistId,
			c.malId,
			via,
			c.title,
			c.coverUrl,
			now,
			now,
			c.format,
			c.episodes ?? null,
			c.year ?? null,
			...publicOf(kindOf(seriesId), c, via, now)
		);
		db.prepare(
			`DELETE FROM season_link_decisions WHERE series_id = ? AND season = ? AND part = ?`
		).run(seriesId, season, part);
		clearAniSkip(seriesId, db);
		dropLegacyLink(seriesId, db);
		return true;
	})();
}

/**
 * A season has its own say, so the link from before migration 62 is over: at a
 * LINK its row has replaced it, and at an UNLINK the reader asked for it to go.
 * This is the one write an anime's `series_links` row gets, and it
 * is a delete: a comic's row is never touched, since a comic has no seasons to
 * link and never comes here.
 */
function dropLegacyLink(seriesId: number, db: Database.Database): void {
	db.prepare(`DELETE FROM series_links WHERE series_id = ?`).run(seriesId);
}

/**
 * The season that stands for the show: its first, season 1 or a flat list,
 * part 1. A later season's entry is not the show's, so with only a later
 * one linked there is none. The cover chain's second answer (`linkCover`).
 */
export function firstSeasonLink(
	seriesId: number,
	db: Database.Database = getDb()
): SeasonLink | null {
	const links = seasonLinks(seriesId, db).filter((l) => l.part === 1);
	const l = links.reduce((a, b) => (b.season < a.season ? b : a), links[0]);
	return l && l.season <= 1 ? l : null;
}

/**
 * A season's second part by hand (`+ A SECOND PART`, `FROM EP. 13`): where it starts, or why there is none to link.
 *
 * `series_season_links` keeps no start for a part: part 2 begins after part
 * 1's episode count (`partsOf`), and the send counts within it from there
 * (`targets()`, tracking.ts). So `FROM EP. n` is part 1's count + 1, filled
 * from part 1's entry, and a different `n` has nowhere to
 * live: the action refuses it (`secondPartRefusal`) rather than store a start
 * that every reader would ignore. A season can hold two parts at most
 * (`CHECK (part IN (1, 2))`).
 */
export type SecondPart = {
	/** Part 1's count: part 2 starts after it. */
	after: number;
	/** The season's own episode part 2 starts at: `FROM EP. 13`. */
	from: number;
	/** Part 1's entry, as its row names it. */
	part1: string;
	/** Part 2's link, when there is one: a LINK here replaces it. */
	linked: SeasonLink | null;
};

export function secondPart(
	seriesId: number,
	season: number
): { ok: SecondPart } | { refused: string } {
	const view = seriesSeasons(seriesId);
	const at = view?.seasons.find((s) => s.season === season);
	if (!view || !at) return { refused: 'NO SUCH SEASON' };
	const one = seasonLink(seriesId, season, 1);
	if (!one) return { refused: 'PART 1 IS NOT LINKED · LINK IT FIRST' };
	const n = one.episodes ?? 0;
	if (n <= 0)
		return {
			refused: 'PART 1’S ENTRY LISTS NO EPISODE COUNT · A SECOND PART HAS NOWHERE TO START'
		};
	if (n >= at.aired)
		return {
			refused: `PART 1 LISTS ${n} EPISODES, ALL ${at.aired} HERE · NO EPISODE IS LEFT FOR A SECOND PART`
		};
	return {
		ok: {
			after: n,
			from: n + 1,
			part1: one.title || 'LINKED',
			linked: seasonLink(seriesId, season, 2)
		}
	};
}

/**
 * Why a second part asked to start at `from` is refused, or null: it must
 * start where part 1's count ends, the one start the schema can keep.
 */
export function secondPartRefusal(seriesId: number, season: number, from: number): string | null {
	const p = secondPart(seriesId, season);
	if ('refused' in p) return p.refused;
	return from === p.ok.from
		? null
		: `PART 2 STARTS WHERE PART 1’S ${p.ok.after} EPISODES END · FROM EP. ${p.ok.from}, NOT ${from}`;
}

/** A season the relations page ticked: the entry, and the season and part it goes on. */
export type SeasonPick = { season: number; part: number; anilistId: number };

/**
 * A pick that was not linked, and why: another season or part of the show
 * holds the entry (`heldBy`), or it is no longer among the season's offers
 * (`heldBy` null). The page names each one.
 */
export type RefusedPick = {
	season: number;
	part: number;
	heldBy: { season: number; part: number } | null;
	/** What the page says: "SEASON 1 NOT LINKED · SEASON 3 HOLDS ITS ENTRY". */
	why: string;
};

/** A season's stored candidate as it was found, the holding rule not yet applied. */
function storedCandidate(
	seriesId: number,
	season: number,
	part: number,
	anilistId: number
): Candidate | null {
	const r = getDb()
		.prepare(
			`SELECT data FROM season_link_candidates WHERE series_id = ? AND season = ? AND part = ? AND anilist_id = ?`
		)
		.get(seriesId, season, part, anilistId) as { data: string } | undefined;
	return r ? (JSON.parse(r.data) as Candidate) : null;
}

/** Thrown inside a season's write to undo every part of it. */
class PairRefused extends Error {}

/** What a pass writes over a link by itself: never a sign the reader touched it since. */
const PUBLIC_COLUMNS = ['public_score', 'public_mean', 'public_at'] as const;
/** Every column of a season's link row past its key: what a LINK N SEASONS UNDO puts back. */
const SEASON_COLUMNS = [
	'anilist_id',
	'mal_id',
	'via',
	'title',
	'cover_url',
	'linked_at',
	'resolved_at',
	'filled_rating',
	'score',
	'format',
	'episodes',
	'year',
	...PUBLIC_COLUMNS
] as const;

type RowFacts = Record<string, string | number | null>;
type DecisionFacts = { decision: 'none' | 'unlinked'; at: number };

/**
 * What LINK N SEASONS wrote, season by season, and each part as it stood
 * before the post: the band's UNDO carries it, so a wrong pick across
 * several seasons is taken back whole and never from a fresh read. `after` is
 * the row the post wrote at a part (null where it wrote none); `before` and
 * `decision` are what stood there, restored by the UNDO. A season's facts
 * cover both parts, so an act on either since refuses the UNDO.
 */
export type SeasonUndoFacts = {
	seriesId: number;
	at: number;
	seasons: {
		season: number;
		parts: {
			part: number;
			before: RowFacts | null;
			after: RowFacts | null;
			decision: DecisionFacts | null;
		}[];
	}[];
};

const SEASON_VIAS = ['mihon', 'exact', 'review', 'pasted', 'list', 'relations'];

function rowFacts(
	db: Database.Database,
	seriesId: number,
	season: number,
	part: number
): RowFacts | null {
	const r = db
		.prepare(`SELECT * FROM series_season_links WHERE series_id = ? AND season = ? AND part = ?`)
		.get(seriesId, season, part) as Record<string, unknown> | undefined;
	return r
		? Object.fromEntries(SEASON_COLUMNS.map((c) => [c, (r[c] ?? null) as string | number | null]))
		: null;
}

function decisionFacts(
	db: Database.Database,
	seriesId: number,
	season: number,
	part: number
): DecisionFacts | null {
	return (
		(db
			.prepare(
				`SELECT decision, at FROM season_link_decisions WHERE series_id = ? AND season = ? AND part = ?`
			)
			.get(seriesId, season, part) as DecisionFacts | undefined) ?? null
	);
}

const sameRow = (a: RowFacts | null, b: RowFacts | null) =>
	(a === null && b === null) ||
	(!!a &&
		!!b &&
		SEASON_COLUMNS.every(
			(c) => (PUBLIC_COLUMNS as readonly string[]).includes(c) || a[c] === b[c]
		));
const sameDecision = (a: DecisionFacts | null, b: DecisionFacts | null) =>
	(!a && !b) || (!!a && !!b && a.decision === b.decision && a.at === b.at);

/** A row as posted, read back as the columns it may carry and nothing else. */
function rowFromFacts(raw: unknown): RowFacts | null {
	if (!raw || typeof raw !== 'object') return null;
	const o = raw as Record<string, unknown>;
	const out: RowFacts = {};
	for (const c of SEASON_COLUMNS) {
		// A band drawn before migration 99 names no public score: none, and the next pass asks.
		const v = o[c] === undefined && (PUBLIC_COLUMNS as readonly string[]).includes(c) ? null : o[c];
		if (v !== null && typeof v !== 'string' && typeof v !== 'number') return null;
		out[c] = v;
	}
	// The table's own CHECK on `via`: a posted word outside it is refused here,
	// not by SQLite halfway through the UNDO.
	return typeof out.linked_at === 'number' && SEASON_VIAS.includes(out.via as string) ? out : null;
}

function decisionFromFacts(raw: unknown): DecisionFacts | null {
	if (!raw || typeof raw !== 'object') return null;
	const o = raw as Record<string, unknown>;
	return (o.decision === 'none' || o.decision === 'unlinked') && typeof o.at === 'number'
		? { decision: o.decision, at: o.at }
		: null;
}

/**
 * The band's facts, as posted: checked field by field, so UNDO writes only
 * what a LINK N SEASONS of this series could have written. Null when they
 * are not.
 */
export function parseSeasonUndoFacts(raw: unknown, seriesId: number): SeasonUndoFacts | null {
	if (!raw || typeof raw !== 'object') return null;
	const f = raw as Record<string, unknown>;
	if (f.seriesId !== seriesId || typeof f.at !== 'number' || !Array.isArray(f.seasons)) return null;
	const seasons: SeasonUndoFacts['seasons'] = [];
	for (const s of f.seasons) {
		const o = (s ?? {}) as Record<string, unknown>;
		if (!Number.isInteger(o.season) || !Array.isArray(o.parts)) return null;
		const parts: SeasonUndoFacts['seasons'][number]['parts'] = [];
		for (const p of o.parts) {
			const q = (p ?? {}) as Record<string, unknown>;
			if (q.part !== 1 && q.part !== 2) return null;
			const before = q.before == null ? null : rowFromFacts(q.before);
			const after = q.after == null ? null : rowFromFacts(q.after);
			const decision = q.decision == null ? null : decisionFromFacts(q.decision);
			if ((q.before != null && !before) || (q.after != null && !after)) return null;
			if (q.decision != null && !decision) return null;
			if (parts.some((x) => x.part === q.part)) return null;
			parts.push({ part: q.part as number, before, after, decision });
		}
		if (seasons.some((x) => x.season === o.season)) return null;
		seasons.push({ season: o.season as number, parts });
	}
	return { seriesId, at: f.at, seasons };
}

/** The insert a restored row takes: its key, then every column it was read with. */
function putRow(
	db: Database.Database,
	seriesId: number,
	season: number,
	part: number,
	row: RowFacts
) {
	const cols = ['series_id', 'season', 'part', ...SEASON_COLUMNS];
	db.prepare(
		`INSERT INTO series_season_links (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
	).run(seriesId, season, part, ...SEASON_COLUMNS.map((c) => row[c] ?? null));
}

/**
 * UNDO on LINK N SEASONS' band: every season the post wrote, back as
 * it stood, and only those. All or nothing -- one transaction, since a band
 * that said "UNDO" and took back half a post would be a lie -- and never over
 * a newer act: a part linked, unlinked (a decision) or decided again since
 * refuses the whole UNDO, and nothing changes. A second UNDO of the same
 * facts finds its parts back as they were and says so. A part the post never
 * touched must still be as the facts read it, so an act on a sibling part
 * refuses it too.
 */
export function undoSeasonLinks(facts: SeasonUndoFacts): 'undone' {
	const db = getDb();
	return db
		.transaction(() => {
			if (!facts.seasons.length) throw new SeasonUndoRefused('NOTHING TO UNDO');
			const undone = facts.seasons.every((s) =>
				s.parts.every(
					(p) =>
						sameRow(rowFacts(db, facts.seriesId, s.season, p.part), p.before) &&
						sameDecision(decisionFacts(db, facts.seriesId, s.season, p.part), p.decision)
				)
			);
			if (undone) throw new SeasonUndoRefused('ALREADY UNDONE');
			for (const s of facts.seasons)
				for (const p of s.parts) {
					const now = rowFacts(db, facts.seriesId, s.season, p.part);
					const decision = decisionFacts(db, facts.seriesId, s.season, p.part);
					const untouched = p.after
						? sameRow(now, p.after) && !decision
						: sameRow(now, p.before) && sameDecision(decision, p.decision);
					if (!untouched) throw new SeasonUndoRefused('LINKED OR DECIDED AGAIN SINCE');
				}
			for (const s of facts.seasons)
				for (const p of s.parts) {
					db.prepare(
						`DELETE FROM series_season_links WHERE series_id = ? AND season = ? AND part = ?`
					).run(facts.seriesId, s.season, p.part);
					if (p.before) putRow(db, facts.seriesId, s.season, p.part, p.before);
					db.prepare(
						`DELETE FROM season_link_decisions WHERE series_id = ? AND season = ? AND part = ?`
					).run(facts.seriesId, s.season, p.part);
					if (p.decision)
						db.prepare(
							`INSERT INTO season_link_decisions (series_id, season, part, decision, at)
						VALUES (?, ?, ?, ?, ?)`
						).run(facts.seriesId, s.season, p.part, p.decision.decision, p.decision.at);
				}
			// Restoring a row is a link too: after the post moved a season off an
			// entry, a season outside its facts may have taken that entry, and the
			// table has no unique index to stop two seasons holding one. Ask the
			// check every link asks, and take the whole UNDO back rather than
			// write the state no link allows.
			for (const s of facts.seasons)
				for (const p of s.parts) {
					if (!p.before) continue;
					const held = seasonHolding(facts.seriesId, s.season, p.part, {
						anilistId: typeof p.before.anilist_id === 'number' ? p.before.anilist_id : null,
						malId: typeof p.before.mal_id === 'number' ? p.before.mal_id : null
					});
					if (held) throw new SeasonUndoRefused(`SEASON ${held.season} HOLDS ITS ENTRY NOW`);
				}
			clearAniSkip(facts.seriesId, db);
			return 'undone' as const;
		})
		.immediate();
}

/**
 * LINK N SEASONS: each pick read back through `offeredSeason`, at its
 * own part (a pair's part 2 is part 2's offer), then written by `linkSeason`.
 * What was linked and what was refused, so the page says the true count and
 * names the rest, rather than counting its own ticks. Seasons are taken in
 * the order their first pick comes, so two seasons' picks of one entry link
 * the first and refuse the second.
 *
 * **A season is written whole or not at all**: its
 * picks -- a split season's two parts -- go in one transaction, and when any
 * part is refused (held by another season or part, or no longer offered) the
 * others are taken back with it, so a season never tracks half its
 * episodes. Every part of a season refused that way is in `refused`, each
 * carrying the season's one why, which names the season, the part refused
 * and what holds it: `SEASON 2 NOT LINKED · SEASON 4 HOLDS PART 2’S ENTRY`.
 * A season picked alone at one part keeps its own words,
 * `SEASON 2 NOT LINKED · SEASON 3 HOLDS ITS ENTRY`. The same pick twice is
 * one pick.
 *
 * `facts` is what the band's UNDO carries: every season written
 * whole, its parts as the post left them and as they stood before, for
 * `undoSeasonLinks`. Null when nothing was written.
 */
export function linkPicks(
	seriesId: number,
	kind: Kind,
	picks: SeasonPick[],
	now = Date.now()
): {
	linked: { season: number; part: number }[];
	refused: RefusedPick[];
	facts: SeasonUndoFacts | null;
} {
	const linked: { season: number; part: number }[] = [];
	const refused: RefusedPick[] = [];
	const facts: SeasonUndoFacts = { seriesId, at: now, seasons: [] };
	const bySeason = new Map<number, SeasonPick[]>();
	for (const p of picks) {
		const g = bySeason.get(p.season) ?? [];
		if (!g.some((q) => q.part === p.part && q.anilistId === p.anilistId)) g.push(p);
		bySeason.set(p.season, g);
	}
	const db = getDb();
	for (const [season, group] of bySeason) {
		const pair = group.length > 1;
		// Each refused part, and what it says: the holder, as the page names it.
		const off: { pick: SeasonPick; heldBy: RefusedPick['heldBy']; reason: string }[] = [];
		try {
			// IMMEDIATE: the write lock is taken before the first check, so nothing
			// another connection writes can land between a check and its write.
			const parts = db
				.transaction(() => {
					const before = [1, 2].map((part) => ({
						part,
						before: rowFacts(db, seriesId, season, part),
						decision: decisionFacts(db, seriesId, season, part)
					}));
					const wrote = new Map<number, RowFacts>();
					const written: SeasonPick[] = [];
					for (const p of group) {
						// A part picked twice with two entries is no season to write.
						if (group.some((q) => q !== p && q.part === p.part)) {
							off.push({ pick: p, heldBy: null, reason: `TWO ENTRIES PICKED FOR PART ${p.part}` });
							continue;
						}
						const c = offeredSeason(seriesId, p.season, kind, p.anilistId, p.part);
						if (c && linkSeason(seriesId, p.season, p.part, c, 'relations', now)) {
							const row = rowFacts(db, seriesId, season, p.part);
							if (row) wrote.set(p.part, row);
							written.push(p);
							continue;
						}
						// A held offer is never kept as a candidate (`rememberOffers`), so the
						// pick's own id is asked too: whichever holds it is named.
						const asked = c ??
							storedCandidate(seriesId, p.season, p.part, p.anilistId) ?? {
								anilistId: p.anilistId,
								malId: null
							};
						const heldBy = seasonHolding(seriesId, p.season, p.part, asked);
						// Held by the part just written in this same pick list: both parts
						// were given one entry, which no stored row says.
						const own = heldBy?.season === season && written.some((w) => w.part === heldBy.part);
						off.push({
							pick: p,
							heldBy: own ? null : heldBy,
							reason: own
								? 'BOTH PARTS PICKED ONE ENTRY'
								: heldBy
									? `${seasonWords(heldBy)} HOLDS ${pair ? `PART ${p.part}’S` : 'ITS'} ENTRY`
									: pair
										? `PART ${p.part} IS NO LONGER OFFERED`
										: 'NO LONGER OFFERED'
						});
					}
					if (off.length) throw new PairRefused();
					return before.map((b) => ({
						part: b.part,
						before: b.before,
						after: wrote.get(b.part) ?? null,
						decision: b.decision
					}));
				})
				.immediate();
			facts.seasons.push({ season, parts });
			for (const p of group) linked.push({ season: p.season, part: p.part });
		} catch (e) {
			if (!(e instanceof PairRefused)) throw e;
			const reasons = [...new Set(off.map((o) => o.reason))];
			const why = `${seasonWords(pair ? { season, part: 1 } : group[0])} NOT LINKED · ${reasons.join(' · ')}`;
			for (const p of group)
				refused.push({
					season: p.season,
					part: p.part,
					heldBy: off.find((o) => o.pick === p)?.heldBy ?? null,
					why
				});
		}
	}
	return { linked, refused, facts: facts.seasons.length ? facts : null };
}

/**
 * LINK N SEASONS' band counts seasons, not parts: a pair
 * linked whole is one season, and a pair with a part refused is that one
 * season refused, its part named by the refusal's own line. `of` is every
 * season picked; `linked` the seasons every picked part of which was written.
 * `linkPicks` never writes half a pair, so a season is in one
 * list or the other; a season in both still counts as refused.
 */
export function seasonsLinked(
	linked: { season: number }[],
	refused: { season: number }[]
): { linked: number; of: number } {
	const off = new Set(refused.map((p) => p.season));
	const all = new Set([...linked.map((p) => p.season), ...off]);
	return { linked: [...all].filter((n) => !off.has(n)).length, of: all.size };
}

/** Why an UNDO put nothing back: the band says it, and nothing changed. */
export class SeasonUndoRefused extends Error {}

/**
 * What UNDO of a LINK claims to take back (doc/UNDO.md): the entry the LINK
 * wrote and when, as its answer gave them to the page. A row that is not
 * that one was linked again since, here or in another tab, and is not the
 * band's to take.
 */
export type LinkClaim = { anilistId: number | null; linkedAt: number };

/** The words a claim that no longer holds is refused with: `undoSeasonLinks`' own. */
export const RELINKED = 'LINKED OR DECIDED AGAIN SINCE';

/** A claim read from a request body; anything else is none, which UNDO refuses. */
export function parseLinkClaim(raw: unknown): LinkClaim | null {
	const c = raw as Partial<LinkClaim> | null;
	// A link a tracker made may name a MAL entry alone (`anilist_id` NULL).
	return c &&
		(c.anilistId === null || Number.isInteger(c.anilistId)) &&
		Number.isInteger(c.linkedAt)
		? { anilistId: c.anilistId ?? null, linkedAt: Number(c.linkedAt) }
		: null;
}

/** Whether `row` is the link `claim` names. */
export const isClaimed = (
	row: { anilist_id: number | null; linked_at: number },
	claim: LinkClaim | null
): boolean => !!claim && row.anilist_id === claim.anilistId && row.linked_at === claim.linkedAt;

/**
 * UNDO, just after a LINK: the row goes; a link of the series' before migration 62
 * is NOT brought back. A part 1 whose season also holds a part 2 is refused:
 * taking it back alone would leave part 2 without the part 1 its
 * numbering starts after, and a season whose only row was part 1 and part 2
 * would then send part 1's episodes to part 2's entry. The reader unlinks part
 * 2 first (that writes no decision), or leaves the season whole.
 *
 * Only the link `claim` names goes: one linked again since (another tab's
 * LINK, a pass's) is refused with `RELINKED`, and so is an UNDO with no
 * claim, a band drawn before claims were kept. A part already gone is
 * nothing to take back (false).
 */
export function undoSeasonLink(
	seriesId: number,
	season: number,
	part: number,
	claim: LinkClaim | null
): boolean {
	const db = getDb();
	return db.transaction(() => {
		const row = db
			.prepare(
				`SELECT anilist_id, linked_at FROM series_season_links
				WHERE series_id = ? AND season = ? AND part = ?`
			)
			.get(seriesId, season, part) as { anilist_id: number | null; linked_at: number } | undefined;
		if (!row) return false;
		if (!isClaimed(row, claim)) throw new SeasonUndoRefused(RELINKED);
		if (part === 1 && seasonLink(seriesId, season, 2))
			throw new SeasonUndoRefused('PART 2 IS LINKED · UNLINK IT BEFORE UNDOING PART 1');
		return dropPart(db, seriesId, season, part);
	})();
}

function dropPart(db: Database.Database, seriesId: number, season: number, part: number): boolean {
	const gone =
		db
			.prepare(`DELETE FROM series_season_links WHERE series_id = ? AND season = ? AND part = ?`)
			.run(seriesId, season, part).changes > 0;
	if (gone) clearAniSkip(seriesId, db);
	return gone;
}

/**
 * A second part's own UNLINK: part 2's row alone, and no decision, since
 * part 1 is still linked and so is the season. Not an UNDO: it takes
 * whatever part 2 is now, as UNLINK does.
 */
export function unlinkSecondPart(seriesId: number, season: number): boolean {
	return dropPart(getDb(), seriesId, season, 2);
}

/** UNLINK on a season: gone, and a pass won't search it again (a decision, as for a series). */
export function unlinkSeason(seriesId: number, season: number, part = 1, now = Date.now()): void {
	const db = getDb();
	db.transaction(() => {
		db.prepare(
			`DELETE FROM series_season_links WHERE series_id = ? AND season = ? AND part = ?`
		).run(seriesId, season, part);
		db.prepare(
			`INSERT OR REPLACE INTO season_link_decisions (series_id, season, part, decision, at)
			VALUES (?, ?, ?, 'unlinked', ?)`
		).run(seriesId, season, part, now);
		clearAniSkip(seriesId, db);
		dropLegacyLink(seriesId, db);
	})();
}

/** NONE OF THESE on a season: remembered, so it doesn't come back. */
export function noneOfSeason(seriesId: number, season: number, part = 1, now = Date.now()): void {
	getDb()
		.prepare(
			`INSERT OR REPLACE INTO season_link_decisions (series_id, season, part, decision, at)
			VALUES (?, ?, ?, 'none', ?)`
		)
		.run(seriesId, season, part, now);
}

export function undoNoneSeason(seriesId: number, season: number, part = 1): boolean {
	return (
		getDb()
			.prepare(
				`DELETE FROM season_link_decisions WHERE series_id = ? AND season = ? AND part = ? AND decision = 'none'`
			)
			.run(seriesId, season, part).changes > 0
	);
}

/** A season settled by a decision: never searched again by the pass. */
export function seasonSettled(seriesId: number, season: number): boolean {
	return seasonDecision(seriesId, season) !== null;
}

/**
 * Which decision settled a season, the latest of its parts': the season's
 * line says UNLINKED for an UNLINK and NONE OF THESE only for that.
 */
export function seasonDecision(
	seriesId: number,
	season: number,
	db: Database.Database = getDb()
): SeasonDecision | null {
	const r = db
		.prepare(
			`SELECT decision FROM season_link_decisions WHERE series_id = ? AND season = ?
			ORDER BY at DESC, part LIMIT 1`
		)
		.get(seriesId, season) as { decision: SeasonDecision } | undefined;
	return r?.decision ?? null;
}

// ---- searching a season --------------------------------------------------------------------

export type SeasonSearch = { query: string; searchedAt: number | null; found: number };

export function seasonSearch(seriesId: number, season: number, part = 1): SeasonSearch | null {
	const r = getDb()
		.prepare(
			`SELECT query, searched_at AS searchedAt, found FROM season_link_searches WHERE series_id = ? AND season = ? AND part = ?`
		)
		.get(seriesId, season, part) as SeasonSearch | undefined;
	return r ?? null;
}

/**
 * What a season's search found, less any entry another season or part of the
 * show holds (`seasonHolding`): season 2's search lists season 1's entry too,
 * and that one is never offered for season 2. Asked at read time as well as
 * at the save, since season 1 may be linked after season 2 was searched.
 */
export function seasonCandidates(seriesId: number, season: number, part = 1): Candidate[] {
	return (
		getDb()
			.prepare(
				`SELECT data FROM season_link_candidates WHERE series_id = ? AND season = ? AND part = ? ORDER BY rank`
			)
			.all(seriesId, season, part) as { data: string }[]
	)
		.map((x) => JSON.parse(x.data) as Candidate)
		.filter((c) => !seasonHolding(seriesId, season, part, c));
}

export function offeredSeason(
	seriesId: number,
	season: number,
	kind: Kind,
	anilistId: number,
	part = 1
): Candidate | null {
	const r = getDb()
		.prepare(
			`SELECT data FROM season_link_candidates WHERE series_id = ? AND season = ? AND part = ? AND anilist_id = ?`
		)
		.get(seriesId, season, part, anilistId) as { data: string } | undefined;
	if (r) {
		const c = JSON.parse(r.data) as Candidate;
		// Another season's entry is no candidate of this one.
		return seasonHolding(seriesId, season, part, c) ? null : c;
	}
	// A season already linked to it: CHANGE asks again from the row's own entry.
	const own = seasonLink(seriesId, season, part);
	if (own && own.anilistId === anilistId && own.title)
		return {
			anilistId: own.anilistId!,
			malId: own.malId,
			title: own.title,
			alts: [],
			format: own.format ?? '',
			country: '',
			year: own.year,
			chapters: null,
			volumes: null,
			episodes: own.episodes,
			season: null,
			seasonYear: null,
			status: '',
			coverUrl: own.coverUrl
		};
	return null;
}

/**
 * Keep what a search found for a season, replacing the last one's. An entry
 * another season or part of the show holds is left out (`seasonHolding`), so
 * the four kept are all this season's to choose from; how many were kept is
 * returned, and is the row's `found`.
 */
export function saveSeasonSearch(
	seriesId: number,
	season: number,
	part: number,
	query: string,
	hits: Candidate[],
	now: number
): number {
	const db = getDb();
	const found = hits.filter((c) => !seasonHolding(seriesId, season, part, c));
	db.transaction(() => {
		db.prepare(
			`INSERT INTO season_link_searches (series_id, season, part, query, searched_at, found)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (series_id, season, part) DO UPDATE SET query = excluded.query,
				searched_at = excluded.searched_at, found = excluded.found`
		).run(seriesId, season, part, query, now, found.length);
		db.prepare(
			`DELETE FROM season_link_candidates WHERE series_id = ? AND season = ? AND part = ?`
		).run(seriesId, season, part);
		const put = db.prepare(
			`INSERT OR REPLACE INTO season_link_candidates (series_id, season, part, anilist_id, rank, data)
			VALUES (?, ?, ?, ?, ?, ?)`
		);
		found
			.slice(0, 4)
			.forEach((c, rank) => put.run(seriesId, season, part, c.anilistId, rank, JSON.stringify(c)));
	})();
	return found.length;
}

// ---- the relations ----------------------------------------------------------------------

type RelNode = {
	id: number;
	idMal: number | null;
	format: string | null;
	episodes: number | null;
	seasonYear: number | null;
	title: { english: string | null; romaji: string | null; native: string | null };
};

type RelAnswer = {
	Media:
		| (RelNode & {
				relations: { edges: { relationType: string; node: RelNode }[] } | null;
		  })
		| null;
};

const REL_FIELDS = `id idMal format episodes seasonYear title { english romaji native }`;

/**
 * One request for several entries at once (aliases), so a chain is two round
 * trips. AniList voids a request of several when one id can't be answered
 * (404, every alias null, the good ones too), so a void is asked again an
 * entry at a time (relations.ts' `voided`, `askAlone`): one deleted neighbour
 * costs the ring one request per id, not its offers. Asked with no type, as
 * an offer may be any anime format.
 */
async function mediaMany(
	token: string | null,
	ids: number[]
): Promise<Map<number, RelAnswer['Media']>> {
	if (!ids.length) return new Map();
	const ask: Ask = (query, vars) =>
		token ? anilistAs(token, query, vars) : anilistPublic(query, vars);
	const how = { fields: REL_FIELDS };
	const answers = await askEntries<NonNullable<RelAnswer['Media']>>(ids, how, ask);
	if (voided(answers)) await askAlone(answers, how, ask);
	return answers;
}

export type RelationOffer = {
	/** The season it would go on. */
	season: number;
	part: number;
	anilistId: number;
	malId: number | null;
	title: string;
	format: string;
	episodes: number | null;
	year: number | null;
	/** "PREQUEL", "PREQUEL’S PREQUEL", "SEQUEL"; "SIDE STORY", "SPIN-OFF, NOT A SEQUEL". */
	how: string;
	/** Why it is ticked, or why it isn't: "COUNT AGREES", "24 EP. HERE · ANILIST LISTS 22". */
	why: string;
	ticked: boolean;
	/** The season is already linked to another entry: "REPLACES …", and never ticked. */
	replaces: string | null;
	/**
	 * Another season or part of the show already holds this entry: the
	 * offer is shown, says which, and is never ticked, since `linkSeason`
	 * would refuse it.
	 */
	heldBy: { season: number; part: number } | null;
	/**
	 * A movie, a special, a side story, a spin-off: outside the seasons'
	 * numbering, dimmed, never ticked, never a season's candidate.
	 */
	outside: boolean;
	candidate: Candidate;
};

const ABOVE: Record<number, string> = {
	[-1]: 'PREQUEL',
	[-2]: 'PREQUEL’S PREQUEL',
	[-3]: 'PREQUEL’S PREQUEL’S PREQUEL',
	1: 'SEQUEL',
	2: 'SEQUEL’S SEQUEL',
	3: 'SEQUEL’S SEQUEL’S SEQUEL'
};

/** The edges the seasons are numbered along: a SEQUEL is the next one, a PREQUEL the one before. */
const CHAIN: Record<string, 1 | -1> = { SEQUEL: 1, PREQUEL: -1 };

/**
 * The edges collected beside the chain, and the word each is listed under
 * (`SPECIAL Sword Art Online: Extra Edition`, `SPIN-OFF Gun Gale Online`). Never followed further: a spin-off's own
 * sequel is the spin-off's, not this show's.
 */
const SIDE: Record<string, string> = {
	SIDE_STORY: 'SIDE STORY',
	SPIN_OFF: 'SPIN-OFF, NOT A SEQUEL'
};

/**
 * The part of a season an entry's own title says it is: 2 for `… Part 2`,
 * `… 2nd Part`, `… Cour 2`, `… 2nd Cour` or `…第2クール`, and so on; null when
 * no title says. AniList's usual shape for one season split in two is
 * part 2 as part 1's SEQUEL, which a walk that counts every SEQUEL as the next
 * season places a season too far. Only a title that names a part of 2 or more
 * says so: `Season 2`, `2nd Season`, `II`, `Part 1`, a subtitle or a year say
 * nothing about parts, and a SEQUEL titled so is the next season.
 */
export function partNumber(title: {
	english: string | null;
	romaji: string | null;
	native: string | null;
}): number | null {
	const WORDS: Record<string, number> = { ii: 2, iii: 3, two: 2, three: 3, second: 2, third: 3 };
	const num = (x: string) =>
		WORDS[x.toLowerCase()] ??
		Number(x.replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - 0xff10)));
	for (const t of [title.english, title.romaji, title.native]) {
		if (!t) continue;
		const m =
			/\b(?:part|cour)\s*(\d+|ii|iii|two|three)\b/i.exec(t) ??
			/\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b/i.exec(t) ??
			/\b(second|third)\s+(?:part|cour)\b/i.exec(t) ??
			/第\s*([0-9０-９]+)\s*クール/.exec(t);
		const n = m ? num(m[1]) : NaN;
		if (Number.isFinite(n) && n >= 2) return n;
	}
	return null;
}

/** "SEASON 3 HOLDS THIS ENTRY": what a page offering a held entry says of it. */
export const holdsLine = (h: { season: number; part: number }): string =>
	`${seasonWords(h)} HOLDS THIS ENTRY`;

/** Side stories before spin-offs; the chain's own first. */
const sideOrder = (how: string) => Object.values(SIDE).indexOf(how);

/** "SEASON 3", "SEASON 3 PART 2"; season 0, a flat list's, is named by none. */
const seasonWords = (h: { season: number; part: number }): string =>
	`${h.season > 0 ? `SEASON ${h.season}` : 'THE EPISODES WITH NO SEASON'}${h.part > 1 ? ` PART ${h.part}` : ''}`;

/**
 * The other seasons, from the chosen entry's own relations: the chain walked
 * both ways (PREQUEL, SEQUEL), each entry placed at the season that far from
 * the one just linked, and ticked where its episode count agrees with the
 * season's -- or where two entries add up to it, one season in two parts.
 * A movie or a special standing on that chain, and a SIDE_STORY or SPIN_OFF
 * of any entry the walk asked about, is listed outside the numbering:
 * dimmed, never ticked, and never kept as a season's candidate. An entry
 * another season or part of the show already holds is listed unticked, with
 * the season that holds it. Null when the linked entry is unknown or
 * AniList can't be reached. A ring AniList voids for one entry it can't
 * answer is asked again an entry at a time (`mediaMany`): its one request
 * plus one per entry, and the others' offers stand.
 *
 * A season AniList splits in two is usually chained part 1 → part 2:
 * a SEQUEL whose title says it is a part (`partNumber`) of an entry shorter
 * than the season here is placed beside that entry, as its season's other
 * part, not a season further out. The linked season's own other part is
 * offered at the part its link does not hold.
 *
 * The walk asks two rings: the linked entry, then its chain neighbours, in
 * one request; their own chain neighbours are placed from that answer. A part
 * placed in that second ring took no step, so it is asked once more, alone,
 * for the season after it, and so is what a first-ring part reached: that
 * part took no step either, so a walk from a part reaches two seasons either
 * way, as a walk from a whole season does. AniList answers every edge an entry has, of every
 * kind and in both directions, and a chain can loop back or branch, so each
 * entry is placed once, at the first place the walk reaches it, and a chain
 * place always outranks a side one.
 */
export async function seasonRelations(
	seriesId: number,
	season: number,
	/** The reader's token, when there is one; the catalogue is public without it. */
	token: string | null = null
): Promise<RelationOffer[] | null> {
	const view = seriesSeasons(seriesId);
	if (!view) return null;
	const own = view.seasons.find((s) => s.season === season);
	const linked = own?.link;
	if (!own || !linked?.anilistId) return null;
	const at = view.seasons.findIndex((s) => s.season === season);
	const first = await mediaMany(token, [linked.anilistId]);
	const start = first.get(linked.anilistId);
	if (!start) return null;
	// Level 0 is the entry just linked; a PREQUEL is -1, a SEQUEL +1. `part`
	// marks an entry placed beside its neighbour as the other part of its
	// season, rather than a step from it.
	const level = new Map<number, { node: RelNode; at: number; part: boolean; dir: 1 | -1 }>([
		[start.id, { node: start, at: 0, part: false, dir: 1 }]
	]);
	const side = new Map<number, { node: RelNode; how: string }>();
	// A season the local list holds, `at` steps from the linked one: what a
	// catalogue's entry is checked against.
	const airedAt = (n: number) => view.seasons[at + n]?.aired ?? 0;
	/**
	 * Whether `next`, the SEQUEL of `from` (standing `fromAt` from the linked
	 * season), is the second half of `from`'s season rather than the next
	 * season: its title says it is a part (`partNumber`), and the season here
	 * holds more episodes than `from` alone, so `from` is not all of it. Both,
	 * so a sequel a catalogue numbers by parts as seasons (JoJo's `Part 3`) is
	 * still the next season where `from` already is a whole season here.
	 */
	const continues = (from: RelNode, fromAt: number, next: RelNode) =>
		partNumber(next.title) !== null &&
		from.episodes !== null &&
		from.episodes > 0 &&
		from.episodes < airedAt(fromAt);
	/** One entry's edges: the chain's placed a step from it, the side kinds kept aside. */
	const collect = (
		from: RelNode,
		fromAt: number,
		edges: { relationType: string; node: RelNode }[]
	) => {
		const placed: number[] = [];
		for (const e of edges) {
			const dir = CHAIN[e.relationType];
			if (dir) {
				if (level.has(e.node.id)) continue;
				// A part 2 SEQUEL of part 1, or part 1 the PREQUEL of a part 2: one season.
				const part = dir === 1 ? continues(from, fromAt, e.node) : continues(e.node, fromAt, from);
				level.set(e.node.id, { node: e.node, at: part ? fromAt : fromAt + dir, part, dir });
				placed.push(e.node.id);
			} else if (SIDE[e.relationType] && !side.has(e.node.id))
				side.set(e.node.id, { node: e.node, how: SIDE[e.relationType] });
		}
		return placed;
	};
	const inner = collect(start, 0, start.relations?.edges ?? []);
	// One more step out, asked in one request: the second season either way.
	const second = inner.length ? await mediaMany(token, inner) : new Map();
	const outer: number[] = [];
	// What a first-ring part reached: that part took no step, so these stand
	// one season out, not two (linking S2 P1 reaches season 3 through part 2).
	const short: number[] = [];
	for (const id of inner) {
		const answer = second.get(id);
		if (!answer) continue;
		const placed = collect(answer, level.get(id)!.at, answer.relations?.edges ?? []);
		outer.push(...placed);
		if (level.get(id)!.part) short.push(...placed);
	}
	// A part placed beside its neighbour took no step, so the season after it
	// is one ring further: asked once more, for those parts alone, and
	// for what a first-ring part reached, so a walk from a part reaches two
	// seasons either way, as a walk from a whole season does.
	const parts = outer.filter((id) => level.get(id)!.part || short.includes(id));
	const third = parts.length ? await mediaMany(token, parts) : new Map();
	for (const id of parts) {
		const answer = third.get(id);
		if (answer) collect(answer, level.get(id)!.at, answer.relations?.edges ?? []);
	}
	// `dir` is the edge that reached a chain entry, which the linked season's
	// other part is checked against.
	type Placed = { node: RelNode; at: number; outside: boolean; how: string; dir?: 1 | -1 };
	const bySeason = new Map<number, Placed[]>();
	const put = (key: number, x: Placed) => bySeason.set(key, [...(bySeason.get(key) ?? []), x]);
	for (const [id, v] of level) {
		if (id === start.id) continue;
		const kind = candidateKind({ format: v.node.format ?? '', country: '' });
		// The linked season's own other part stands at step 0, and is
		// named by the edge that reached it.
		const how = ABOVE[v.at] ?? (v.part && v.at === 0 ? ABOVE[v.dir] : undefined);
		const outside =
			!isAnime(kind) || v.node.format === 'MOVIE' || v.node.format === 'SPECIAL' || !how;
		const seasonAt = at + v.at;
		if (!outside && (seasonAt < 0 || seasonAt >= view.seasons.length)) continue;
		put(outside ? -1 : seasonAt, {
			node: v.node,
			at: v.at,
			outside,
			how: how ?? 'OUTSIDE THE SEASONS’ NUMBERING',
			dir: v.dir
		});
	}
	// Beside the chain, whatever its format: a TV side story is no season either.
	for (const [id, v] of side)
		if (id !== start.id && !level.has(id))
			put(-2, { node: v.node, at: 0, outside: true, how: v.how });
	const offers: RelationOffer[] = [];
	// The linked season's other part offered at the slot whose edge disagrees:
	// when that slot already holds it, the season's halves are
	// stored reversed, and the closing pass says so rather than "settled".
	const reversed = new Set<RelationOffer>();
	// A season's own count is what a catalogue's entry is checked against.
	const aired = (i: number) => view.seasons[i].aired;
	for (const [key, list] of bySeason) {
		if (key < 0) {
			// Outside the numbering: listed, dimmed, never ticked. Movie and special
			// first, then the side stories and spin-offs.
			list.sort(
				(a, b) =>
					Number(a.node.format !== 'MOVIE') - Number(b.node.format !== 'MOVIE') ||
					sideOrder(a.how) - sideOrder(b.how) ||
					(a.node.seasonYear ?? 0) - (b.node.seasonYear ?? 0) ||
					a.node.id - b.node.id
			);
			for (const x of list)
				offers.push(offerOf(view, -1, 0, x, 'OUTSIDE THE SEASONS’ NUMBERING', false));
			continue;
		}
		const target = view.seasons[key];
		if (!target) continue;
		// In the order they aired (AniList's ids follow it within a year): part 1
		// is the earlier entry, whichever is longer. Sorting by count made SAO's
		// War of Underworld, 12 + 11, part 1 the 11-episode Part 2.
		const parts = list
			.filter((x) => !x.outside)
			.sort((a, b) => (a.node.seasonYear ?? 0) - (b.node.seasonYear ?? 0) || a.node.id - b.node.id);
		const have = aired(key);
		const already = target.link;
		if (key === at) {
			// The linked season's other part: the entry just linked is one
			// half, and this the other, at the part the link does not hold.
			const mine = own.parts.find((p) => p.link?.anilistId === linked.anilistId)?.part ?? 1;
			const other = mine === 1 ? 2 : 1;
			const free = !own.parts.find((p) => p.part === other)?.link;
			for (const x of parts) {
				// The edge says which half it is: a PREQUEL is the earlier, a SEQUEL
				// the later. It agrees with the slot only when the link holds the
				// other half; when it doesn't (Part 2 linked on part 1's line), ticking
				// it would write the season's halves in reverse, and every episode of
				// it would be sent to the wrong entry under the wrong number.
				const earlier = x.dir === -1;
				const agrees = earlier ? mine === 2 : mine === 1;
				const adds = (start.episodes ?? 0) + (x.node.episodes ?? 0) === have;
				const why = adds
					? `${start.episodes} + ${x.node.episodes} = ${have}: ONE SEASON HERE, TWO ENTRIES THERE`
					: `${have} EP. HERE · ANILIST LISTS ${start.episodes ?? '—'} + ${x.node.episodes ?? '—'}`;
				if (!agrees) {
					const o = offerOf(
						view,
						key,
						other,
						{ ...x, how: earlier ? 'THE EARLIER HALF' : 'THE LATER HALF' },
						why,
						false,
						earlier
							? 'THE LINK HOLDS THE LATER HALF AT PART 1 · NEVER TICKED'
							: 'THE LINK HOLDS THE EARLIER HALF AT PART 2 · NEVER TICKED'
					);
					reversed.add(o);
					offers.push(o);
					continue;
				}
				offers.push(
					offerOf(
						view,
						key,
						other,
						x,
						why,
						adds && free,
						adds ? why : `${why} · A COUNT THAT DOESN’T IS LEFT UNTICKED`
					)
				);
			}
			continue;
		}
		if (
			parts.length >= 2 &&
			(parts[0].node.episodes ?? 0) + (parts[1].node.episodes ?? 0) === have
		) {
			// One season here, two entries there: the pair is ticked as one.
			const [a, b] = parts;
			const why = `${a.node.episodes} + ${b.node.episodes} = ${have}: ONE SEASON HERE, TWO ENTRIES THERE`;
			offers.push(offerOf(view, key, 1, a, why, !already, why));
			offers.push(offerOf(view, key, 2, b, why, !already, why));
			continue;
		}
		for (const x of parts) {
			const counts = x.node.episodes === have;
			const why = counts
				? `COUNT AGREES · ${have} EP.`
				: `${have} EP. HERE · ANILIST LISTS ${x.node.episodes ?? '—'}`;
			offers.push(
				offerOf(
					view,
					key,
					1,
					x,
					why,
					counts && !already,
					counts ? why : `${why} · A COUNT THAT DOESN’T IS LEFT UNTICKED`
				)
			);
		}
	}
	for (const o of offers) {
		if (o.outside) continue;
		const target = view.seasons.find((s) => s.season === o.season);
		const mine = target?.parts.find((p) => p.part === o.part)?.link ?? null;
		// The season's own entry, offered back to it: nothing to replace or tick.
		if (mine && mine.anilistId === o.anilistId) {
			o.ticked = false;
			// Already its link, but in the wrong half: written by the
			// round-1 walker or by hand, so each half's episodes go to the other
			// entry. Drawn as settled, nobody would look again.
			o.why = reversed.has(o) ? 'ALREADY ITS LINK · THE HALVES ARE REVERSED' : 'ALREADY ITS LINK';
			continue;
		}
		// A season linked already says what its ticks would replace. On the
		// linked season itself only its other part is offered, and only
		// that part's own link would be replaced.
		const replaced = o.season === season ? mine : target?.link;
		if (replaced) o.replaces = replaced.title || 'LINKED';
		// Held by another season or part: `linkSeason` refuses it, so the
		// offer says by which, and is never ticked.
		const held = seasonHolding(seriesId, o.season, o.part, o.candidate);
		if (held) {
			o.ticked = false;
			o.heldBy = held;
			o.why = `${holdsLine(held)} · NEVER TICKED`;
		}
	}
	// One season in two parts is ticked as one: a held part unticks its pair.
	const pairs = new Set(offers.filter((o) => !o.outside && o.part > 1).map((o) => o.season));
	const heldPair = new Set(
		offers.filter((o) => !o.outside && o.heldBy && pairs.has(o.season)).map((o) => o.season)
	);
	for (const o of offers)
		if (!o.outside && !o.heldBy && o.ticked && heldPair.has(o.season)) {
			o.ticked = false;
			o.why = `${o.why} · ITS OTHER PART IS HELD`;
		}
	// The seasons in order, then what is outside their numbering: NOT OFFERED,
	// at the end.
	offers.sort(
		(a, b) => Number(a.outside) - Number(b.outside) || a.season - b.season || a.part - b.part
	);
	// Kept as each season's candidates, so LINK 3 SEASONS reads them back by id
	// through the same check a searched candidate goes through, rather than
	// trusting the page's own copy of the entry.
	rememberOffers(seriesId, offers);
	return offers;
}

/**
 * The offers as a season's candidates, without touching the search that found
 * it. Only a season's: nothing outside the numbering, and nothing
 * another season holds, which nothing would link anyway.
 */
function rememberOffers(seriesId: number, offers: RelationOffer[]): void {
	const db = getDb();
	const put = db.prepare(
		`INSERT OR REPLACE INTO season_link_candidates (series_id, season, part, anilist_id, rank, data)
		VALUES (?, ?, ?, ?, ?, ?)`
	);
	db.transaction(() => {
		offers
			.filter((o) => !o.outside && !o.heldBy)
			.forEach((o, rank) =>
				put.run(seriesId, o.season, o.part, o.anilistId, rank, JSON.stringify(o.candidate))
			);
	})();
}

function offerOf(
	view: SeriesSeasons,
	key: number,
	part: number,
	x: { node: RelNode; at: number; outside: boolean; how: string },
	why: string,
	ticked: boolean,
	said?: string
): RelationOffer {
	const node = x.node;
	const c = toCandidate({
		...(node as unknown as Media),
		countryOfOrigin: 'JP'
	});
	const season = key >= 0 ? view.seasons[key] : view.seasons[0];
	return {
		season: season?.season ?? 0,
		part,
		anilistId: node.id,
		malId: node.idMal ?? null,
		title: c.title,
		format: c.format,
		episodes: node.episodes,
		year: node.seasonYear,
		how: x.how,
		why: said ?? why,
		ticked,
		replaces: null,
		heldBy: null,
		outside: x.outside,
		candidate: c
	};
}

/** Resolve a season link's MAL half, as `resolveLinks` does for a series' (a link can be pasted as one id). */
export async function resolveSeasonLinks(now = Date.now()): Promise<number> {
	const db = getDb();
	const waiting = db
		.prepare(
			`SELECT series_id, season, part, anilist_id, mal_id FROM series_season_links
			WHERE resolved_at IS NULL OR (format IS NULL AND anilist_id IS NOT NULL)`
		)
		.all() as {
		series_id: number;
		season: number;
		part: number;
		anilist_id: number | null;
		mal_id: number | null;
	}[];
	if (!waiting.length) return 0;
	const set = db.prepare(
		`UPDATE series_season_links SET anilist_id = ?, mal_id = COALESCE(?, mal_id), title = ?,
			cover_url = ?, resolved_at = ?, format = ?, episodes = ?, year = ?,
			public_score = ?, public_mean = ?, public_at = ?
		WHERE series_id = ? AND season = ? AND part = ?`
	);
	const none = db.prepare(
		`UPDATE series_season_links SET resolved_at = ?, format = COALESCE(format, '')
		WHERE series_id = ? AND season = ? AND part = ?`
	);
	const byAl = new Map<number, Candidate>();
	const byMal = new Map<number, Candidate>();
	const ids = waiting.flatMap((w) => (w.anilist_id ? [w.anilist_id] : w.mal_id ? [w.mal_id] : []));
	try {
		// Fifty ids a request; a season's own id is read in AniList's ANIME catalogue.
		for (let i = 0; i < ids.length; i += 50) {
			const data = (await anilistAs(
				(
					getDb()
						.prepare(`SELECT access_token FROM tracker_accounts WHERE service = 'anilist'`)
						.get() as { access_token: string } | undefined
				)?.access_token ?? '',
				`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: ANIME) { ...M } } } ${MEDIA}`,
				{ ids: ids.slice(i, i + 50) }
			)) as { Page: { media: Media[] } } | null;
			for (const c of (data?.Page.media ?? []).map(toCandidate)) {
				byAl.set(c.anilistId, c);
				if (c.malId !== null) byMal.set(c.malId, c);
			}
		}
	} catch (e) {
		if (e instanceof Unreachable) return 0;
		throw e;
	}
	let n = 0;
	db.transaction(() => {
		for (const w of waiting) {
			const c = w.anilist_id ? byAl.get(w.anilist_id) : w.mal_id ? byMal.get(w.mal_id) : undefined;
			if (c) {
				set.run(
					c.anilistId,
					c.malId,
					c.title,
					c.coverUrl,
					now,
					c.format,
					c.episodes ?? null,
					c.year,
					...publicOf(kindOf(w.series_id), c, null, now),
					w.series_id,
					w.season,
					w.part
				);
				n += 1;
			} else none.run(now, w.series_id, w.season, w.part);
		}
	})();
	return n;
}

/** The entry's own kind, from its stored format: what OPEN and the send use. */
export const seasonKind = (l: SeasonLink): Kind | null =>
	l.format ? candidateKind({ format: l.format, country: '' }) : null;

/** Whether a season's link sends nothing: across kinds, or the other kind's entry. */
export const seasonUntracked = (seriesKind: Kind, l: SeasonLink): boolean =>
	coverOnly(seriesKind, l.format ?? '') || wrongKind(seriesKind, l.format ?? '');

/**
 * Which season an entry on the reader's list is, by the titles it carries: a
 * season's own search title ("Sword Art Online Season 3") or the series' own
 * for season 1. The open season when nothing matches -- the list gave no
 * season, and the one being watched is the best guess there is.
 */
export function seasonForTitles(seriesId: number, titles: string[]): number {
	const view = seriesSeasons(seriesId);
	if (!view) return 0;
	const keys = new Set(titles.map(normaliseTitle));
	const hit = view.seasons.find(
		(s) =>
			keys.has(normaliseTitle(s.searchTitle)) ||
			(s.season <= 1 && keys.has(normaliseTitle(view.title)))
	);
	return hit?.season ?? view.open;
}
