import type Database from 'better-sqlite3';
import { resequenceAnime, seasonFacts } from '../season-facts.ts';
import type { PlannedEntry } from '../../import/plan.ts';

/*
 * A module of its own: FOLLOW (follow.ts) and ADD (engine/anime-source.ts) both
 * write a plan over a series, and follow.ts already imports anime-source.ts.
 */

/**
 * What a fresh plan says of the episodes a series already has, written over
 * them: each one's season, number and label, and its place. A plan made by a
 * planner fixed since the episode was written (a season-packed list read as
 * S1 throughout, then as S1-S4) is then what the series says, on REFRESH and
 * on ADD's promotion of a browsing record alike. Nothing the user set moves:
 * not watched, the place in an episode, nor a filler or recap mark
 * (`episode_note`, which a plan always gives as '', so this is not the
 * writer's `setEpisode`).
 *
 * An episode is found by its `source_url`. One the source now lists under a
 * URL it had before (a MOVE's `former_url`, `entry_former_urls`) is not
 * found here: it is a new entry to `checkAnime`, and the writer matches it by
 * those and writes its episode itself.
 *
 * A series with season rows has several sources: their positions mean
 * nothing across them, so it is resequenced instead, and a plan stamped with
 * no season (`season` null: the show's own key, a flat list beside season
 * rows) keeps every stored season and rewrites the number alone.
 */
export function replanEpisodes(
	db: Database.Database,
	seriesId: number,
	entries: PlannedEntry[],
	season: number | null
): void {
	const several = seasonFacts(seriesId, db).length > 0;
	const keepSeason = several && season === null;
	const had = new Map(
		(
			db
				.prepare(`SELECT id, source_url FROM entries WHERE series_id = ? AND source_url != ''`)
				.all(seriesId) as { id: number; source_url: string }[]
		).map((e) => [e.source_url, e.id])
	);
	const episode = db.prepare(
		`UPDATE entries SET season = CASE WHEN ? THEN season ELSE ? END, episode_number = ?, label = ?
		WHERE id = ?`
	);
	// The plan's order, the whole series': an episode the source inserted moves the ones after it.
	const place = db.prepare(`UPDATE entries SET position = ? WHERE id = ? AND position != ?`);
	for (const e of entries) {
		const id = had.get(e.sourceUrl);
		if (id === undefined) continue;
		if (e.episode) episode.run(keepSeason ? 1 : 0, e.episode.season, e.episode.number, e.label, id);
		if (!several) place.run(e.position, id, e.position);
	}
	if (several) resequenceAnime(db, seriesId);
}
