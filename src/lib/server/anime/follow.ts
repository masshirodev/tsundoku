import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { writeSeries } from '../import/write.ts';
import { sourceSays } from '../series-edit.ts';
import { enqueue, queueRows } from '../engine/queue.ts';
import { EngineError } from '../engine/client.ts';
import { extensionFor } from '../engine/extensions.ts';
import { sourceMangaId } from '../engine/backend.ts';
import { fetchAnime, planOf } from '../engine/anime-source.ts';
import { followQueue, parseAnimeKey } from '../../library/downloads.ts';
import { followOrigin, resequenceAnime, seasonFacts } from '../season-facts.ts';
import type { FollowOrigin } from '../season-facts.ts';
import type { PlannedEntry } from '../../import/plan.ts';

/**
 * FOLLOW for an anime (doc/ANIME.md, "FOLLOW"), as for a manga
 * and a novel: its source asked at once when turned on, then every six
 * hours by FOLLOW's step; an episode it lists that no entry is becomes one
 * with ADD's own plan through the one writer, queued unless watched, fifty
 * a series a run at most, oldest first.
 */

const FOLLOW_EVERY = 6 * 60 * 60 * 1000;
const checking = new Set<number>();

function animeOf(db: Database.Database, seriesId: number, asking?: FollowOrigin) {
	const s = db
		.prepare(`SELECT id, root_id, origin_key, followed_at FROM series WHERE id = ?`)
		.get(seriesId) as
		| { id: number; root_id: number; origin_key: string | null; followed_at: number | null }
		| undefined;
	// The last season's source, the one that can still air: the
	// series' own key for a series with no season rows, or whose last season
	// has none (season-facts.ts). REFRESH names each season's key itself.
	const origin = asking ?? followOrigin(seriesId, db);
	const key = parseAnimeKey(origin.key);
	return s && key ? { ...s, key, asked: origin.key!, season: origin.season } : null;
}

/** FOLLOW and FOLLOWING ✓ on an anime: followed from now on, and its source asked at once. */
export function setAnimeFollowed(
	seriesId: number,
	on: boolean,
	now = Date.now(),
	db: Database.Database = getDb()
): void {
	const s = animeOf(db, seriesId);
	if (!s || !extensionFor(s.key.sourceId, db))
		throw new EngineError('only an anime from an installed source can be followed', 'not-found');
	db.prepare(`UPDATE series SET followed_at = ? WHERE id = ?`).run(on ? now : null, seriesId);
	if (!on || checking.has(seriesId)) return;
	checking.add(seriesId);
	void checkAnime(seriesId, Date.now(), db)
		.catch(() => {})
		.finally(() => checking.delete(seriesId));
}

export const animeCheckedAt = (seriesId: number, db: Database.Database = getDb()) =>
	(
		db.prepare(`SELECT checked_at FROM anime_checks WHERE series_id = ?`).get(seriesId) as
			{ checked_at: number } | undefined
	)?.checked_at ?? null;

/**
 * Asks an anime's source for its episodes, makes entries of the new ones,
 * moves what the source renumbered, and queues what FOLLOW should. Returns
 * how many arrived, and how many were queued. Throws when the source can't
 * answer (the check isn't recorded, so the next step asks again).
 *
 * FOLLOW is not a condition: REFRESH asks a series the user
 * doesn't follow, and it downloads nothing (`queue: false`), so the two
 * can't disagree about what arriving means.
 *
 * `origin` is the key to ask and the season it stamps. Left out, it is
 * FOLLOW's, the last season's (`followOrigin`); a manual REFRESH passes each
 * of `refreshOrigins` in turn.
 */
export async function checkAnime(
	seriesId: number,
	now = Date.now(),
	db: Database.Database = getDb(),
	opts: { queue?: boolean; origin?: FollowOrigin } = {}
): Promise<{ added: number; queued: number }> {
	const s = animeOf(db, seriesId, opts.origin);
	if (!s) return { added: 0, queued: 0 };
	const got = await fetchAnime(sourceMangaId(s.key.sourceId, s.key.url));
	if (!got) throw new EngineError('The source no longer lists this anime', 'not-found');
	const plan = planOf(got, now);
	// The plan finds the series by the series' own key: the season's is where
	// the episodes came from, and a series need not have one of its own.
	plan.originKey = s.origin_key ?? s.asked;
	// A source that is this one season's alone numbers from its own first
	// episode and may say nothing of a season: every episode it lists is
	// this season's, in this series' count.
	if (s.season !== null)
		plan.entries = plan.entries.map((e) =>
			e.episode ? { ...e, episode: { ...e.episode, season: s.season } } : e
		);
	const had = new Set(
		db
			.prepare(`SELECT source_url FROM entries WHERE series_id = ? AND source_url != ''`)
			.pluck()
			.all(seriesId) as string[]
	);
	const fresh = plan.entries.filter((e) => !had.has(e.sourceUrl));
	db.transaction(() => {
		// What it says of the series, new episodes or none; a season's own source says nothing of the show.
		sourceSays(
			seriesId,
			s.asked,
			{ title: got.details.title, description: plan.description, status: plan.status },
			now,
			db
		);
		if (fresh.length)
			// Only the new episodes; nothing the user set on the series moves.
			writeSeries(
				{ ...plan, coverUrl: undefined, entries: fresh },
				{ rootId: s.root_id, jobId: null, now, markMissing: false },
				db
			);
		replanEpisodes(db, seriesId, plan.entries, s.season);
		db.prepare(
			`INSERT INTO anime_checks (series_id, checked_at) VALUES (?, ?)
			ON CONFLICT (series_id) DO UPDATE SET checked_at = excluded.checked_at`
		).run(seriesId, now);
	})();
	if (fresh.length === 0) return { added: 0, queued: 0 };
	const rows = db
		.prepare(`SELECT id, source_url, read_at FROM entries WHERE series_id = ?`)
		.all(seriesId) as { id: number; source_url: string; read_at: number | null }[];
	const byUrl = new Map(rows.map((r) => [r.source_url, r]));
	const arrived = fresh
		.map((e) => byUrl.get(e.sourceUrl))
		.filter((r) => r !== undefined)
		.map((r) => ({ id: r.id, url: r.source_url, fetchedAt: now, downloaded: false }));
	if (opts.queue === false || s.followed_at === null) return { added: arrived.length, queued: 0 };
	const watched = new Set(rows.filter((r) => r.read_at !== null).map((r) => r.source_url));
	const pick = followQueue(
		arrived,
		s.followed_at,
		new Set(queueRows(db).map((r) => r.entryId)),
		watched
	);
	return { added: arrived.length, queued: enqueue(pick, now, db) };
}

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

/** FOLLOW's step for anime, beside the engine's manga and the plugins' novels. */
export async function followAnime(
	now = Date.now(),
	db: Database.Database = getDb()
): Promise<{ series: number; queued: number }> {
	const due = db
		.prepare(
			`SELECT s.id FROM series s LEFT JOIN anime_checks c ON c.series_id = s.id
			WHERE s.followed_at IS NOT NULL
				AND (s.origin_key LIKE 'aniyomi:%' OR EXISTS (SELECT 1 FROM series_season_facts f
					WHERE f.series_id = s.id AND f.origin_key LIKE 'aniyomi:%'))
				AND (c.checked_at IS NULL OR c.checked_at < ?)`
		)
		.all(now - FOLLOW_EVERY) as { id: number }[];
	let queued = 0;
	for (const s of due) {
		try {
			queued += (await checkAnime(s.id, now, db)).queued;
		} catch {
			// Asked again next time.
		}
	}
	return { series: due.length, queued };
}
