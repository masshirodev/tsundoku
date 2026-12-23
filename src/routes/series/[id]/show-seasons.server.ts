import { getDb } from '$lib/server/db';
import { seasonOfferFor, showSeasons, type SeasonOffer } from '$lib/server/books';
import { sourceLabel } from '$lib/server/move';
import { seasonOrigin, showRowFacts, type ShowRowFacts } from '$lib/server/season-facts';
import type { Kind } from '$lib/library/types';

/**
 * A merged show's seasons as its screen draws them (doc/ANIME.md, "A merged
 * show's screen"): the source's title for each season's head in the list, and
 * a SOURCE line each, with MOVE → for that season alone. Empty for any series
 * that is not a merged show, so every other screen draws as it did.
 */
export type ShowSeasonLine = {
	number: number;
	/** The series the season was before the merge: SEASONS · EDIT's ✕ names it. */
	seriesId: number;
	/** The source's own title for the season, as it listed it. */
	title: string;
	/** The source's name: "KickAssAnime". */
	source: string;
	/**
	 * "28 EP. LISTED", or "2 OF 12 OUT" where the catalogue counts more than the
	 * source lists: English, what a copy kept before `n` and `of` drew.
	 */
	listed: string;
	/** Episodes the source lists for the season, and the catalogue's count, or null: drawn in the reader's language. */
	n?: number;
	of?: number | null;
	/** FOLLOW follows this season: the last one (doc/ANIME.md, "FOLLOW and REFRESH"). */
	followed: boolean;
};

export function showSeasonLines(seriesId: number): ShowSeasonLine[] {
	const seasons = showSeasons(seriesId);
	if (seasons.length < 2) return [];
	const db = getDb();
	const series = db.prepare(`SELECT source, followed_at FROM series WHERE id = ?`).get(seriesId) as
		{ source: string; followed_at: number | null } | undefined;
	if (!series) return [];
	const counts = new Map(
		(
			db
				.prepare(
					`SELECT COALESCE(season, 0) AS season, COUNT(*) AS n FROM entries
					WHERE series_id = ? AND shadowed = 0 AND matter = '' GROUP BY COALESCE(season, 0)`
				)
				.all(seriesId) as { season: number; n: number }[]
		).map((r) => [r.season, r.n])
	);
	// The catalogue's count, where a link knows it: a two-part season is its parts summed.
	const aired = new Map(
		(
			db
				.prepare(
					`SELECT season, SUM(episodes) AS n FROM series_season_links
					WHERE series_id = ? AND episodes IS NOT NULL GROUP BY season`
				)
				.all(seriesId) as { season: number; n: number }[]
		).map((r) => [r.season, r.n])
	);
	const last = seasons[seasons.length - 1].number;
	return seasons.map((s) => {
		const n = counts.get(s.number) ?? 0;
		const of = aired.get(s.number) ?? null;
		return {
			number: s.number,
			seriesId: s.seriesId,
			title: s.title,
			source: sourceLabel(seriesId, seasonOrigin(seriesId, s.number, db), series.source),
			listed: of !== null && of > n ? `${n} OF ${of} OUT` : `${n} EP. LISTED`,
			n,
			of,
			followed: s.number === last && series.followed_at !== null
		};
	});
}

/** A row of the GROUP sheet, as ADD AS SEASON N opens it: its show line's facts with it. */
export type OfferBook = {
	seriesId: number;
	title: string;
	hue: number;
	addedAt: number;
	cover: number | null;
	kind: Kind;
	entryCount: number;
	readCount: number;
	show: ShowRowFacts | null;
};

/**
 * MIGHT BE SEASON N OF <SHOW> (doc/WORKS.md, "A season added later"), with
 * the rows its sheet opens on: the newcomer alone for a merged show (the
 * show's own seasons come from `/series/<id>/shows`), or the anime it would
 * be merged with first and the newcomer last.
 */
export function seasonOfferPage(
	seriesId: number,
	reveal: boolean
): (SeasonOffer & { books: OfferBook[] }) | null {
	const offer = seasonOfferFor(seriesId, reveal);
	if (!offer) return null;
	const ids = offer.merged ? [seriesId] : [offer.showId, seriesId];
	const facts = showRowFacts(ids, reveal);
	const row = getDb().prepare(
		`SELECT s.id AS seriesId, s.title, s.hue, s.added_at AS addedAt, s.cover_at AS cover, s.kind,
			(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.shadowed = 0 AND e.matter = '') AS entryCount,
			(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.read_at IS NOT NULL) AS readCount
		FROM series s WHERE s.id = ?`
	);
	const books = ids.map((id) => ({
		...(row.get(id) as Omit<OfferBook, 'show'>),
		show: facts[String(id)] ?? null
	}));
	return { ...offer, books };
}
