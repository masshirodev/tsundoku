import type Database from 'better-sqlite3';
import { getDb } from '$lib/server/db';
import { kindOffers } from '$lib/server/kind-switch';
import { seriesDetail } from '$lib/server/library';
import { feedOfKey } from '$lib/server/opds/library';
import { serverFor } from '$lib/server/opds/servers';
import { kindDirection } from '$lib/server/series';
import { isShow, readFacts } from '$lib/server/series-edit';
import { automaticCover } from '$lib/server/covers';
import { linkCover } from '$lib/server/catalogue';
import { m } from '$lib/paraglide/messages';
import { coverParts, readChoice } from '$lib/server/series-covers';
import { AUTOMATIC, type CoverChoice } from '$lib/library/cover-pick';
import { coverLines } from '$lib/library/catalogue';
import { parseAnimeKey, parseKey, parseNovelKey } from '$lib/library/downloads';
import { kindFacts, type Kind } from '$lib/library/kinds';
import {
	defaultDirection,
	directionOptions,
	directionRowLabel,
	type Direction
} from '$lib/library/series';

/**
 * What the edit page shows (doc/SERIES.md, "The edit page"), read without the
 * series' entries: a page of fields must not wait for a thousand chapters.
 */

/**
 * The name of where a series comes from, for FROM ‹SOURCE›: its installed
 * source's or plugin's, the server's, the folder's, or the name it was imported
 * with. Null where nothing true can be said: a group the reader named has no
 * source, and a file of their own is none.
 */
export function sourceNameOf(seriesId: number, db: Database.Database = getDb()): string | null {
	const s = db.prepare(`SELECT origin_key AS key, kind FROM series WHERE id = ?`).get(seriesId) as
		{ key: string | null; kind: string } | undefined;
	const key = s?.key ?? null;
	if (!key) return null;
	const named = (sql: string, id: string) =>
		(db.prepare(sql).get(id) as { name: string } | undefined)?.name.trim() || null;
	const tag = () =>
		(
			db
				.prepare(
					`SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = ? AND t.namespace = 'source' AND t.value != 'mihon' LIMIT 1`
				)
				.get(seriesId) as { value: string } | undefined
		)?.value ?? null;
	const engine = parseKey(key) ?? parseAnimeKey(key);
	if (engine)
		return named(`SELECT name FROM engine_sources WHERE id = ?`, engine.sourceId) ?? tag();
	const novel = parseNovelKey(key);
	if (novel) return named(`SELECT name FROM novel_plugins WHERE id = ?`, novel.plugin) ?? tag();
	if (key.startsWith('opds:')) {
		const f = feedOfKey(key);
		return (f && serverFor(f.feed, db)?.name) || null;
	}
	const folder = /^folder:(?!cloud:)([^/]+)\//.exec(key);
	return folder ? folder[1] : tag();
}

/** A cover's choice with the name of the entry its page is from. */
export type CoverShown = { choice: CoverChoice; label: string };

/** What group 03 shows: the series' cover and its books' or volumes', and what automatic would give each. */
function coverView(seriesId: number, kind: Kind, source: string | null, db: Database.Database) {
	const { medium, grouping } = kindFacts(kind);
	const label = (entry: number | null) =>
		entry === null
			? ''
			: ((
					db.prepare(`SELECT label FROM entries WHERE id = ?`).get(entry) as
						{ label: string } | undefined
				)?.label ?? '');
	const shown = (of: number | null): CoverShown => {
		const choice = readChoice(seriesId, of, db) ?? AUTOMATIC;
		// A book's own page is its own: only its number is said.
		return { choice, label: of === null ? label(choice.entry) : '' };
	};
	const is = automaticCover(seriesId);
	const parts = coverParts(seriesId, db);
	const first = db
		.prepare(
			`SELECT label FROM entries WHERE series_id = ? AND available = 1 AND shadowed = 0
			ORDER BY position, id LIMIT 1`
		)
		.get(seriesId) as { label: string } | undefined;
	const link = is === 'link' ? linkCover(seriesId)?.provider : null;
	const epub = medium === 'text' && is === 'file';
	const volumes = grouping === 'volumes';
	const part = volumes ? m.series_cover_first_volume() : m.series_cover_first_book();
	const files = db.prepare(
		`SELECT cover_file IS NOT NULL AND cover_file != '' AS n FROM entries WHERE id = ?`
	);
	return {
		medium,
		volumes,
		own: shown(null),
		automatic: {
			is: epub ? ('epub' as const) : is,
			name:
				is === 'url'
					? (source ?? '')
					: is === 'link'
						? link === 'tmdb'
							? 'TMDB'
							: 'ANILIST'
						: is === 'book' || (epub && parts.length > 0)
							? part
							: is === 'page'
								? (first?.label ?? '')
								: ''
		},
		parts: parts.map((p) => ({
			...p,
			...shown(p.entry),
			automatic: {
				is: volumes
					? ('epub' as const)
					: (files.get(p.entry) as { n: number }).n
						? ('file' as const)
						: ('page' as const),
				name: ''
			}
		}))
	};
}

/** What the edit page shows: the facts it changes, and the rest of the series in a line each. */
export function editView(seriesId: number, reveal: boolean, db: Database.Database = getDb()) {
	const card = seriesDetail(seriesId, reveal);
	const facts = readFacts(seriesId, db);
	if (!card || !facts) return null;
	const row = db
		.prepare(
			`SELECT cover_key, cover_at, scanlator, direction,
				(SELECT COUNT(*) FROM series_tags WHERE series_id = s.id) AS tags,
				(SELECT COUNT(*) FROM collection_series WHERE series_id = s.id) AS shelves,
				COALESCE(edition_read, (SELECT e.language FROM entries e WHERE e.series_id = s.id AND e.language IS NOT NULL LIMIT 1)) AS language,
				(SELECT label FROM entries e WHERE e.series_id = s.id AND e.available = 1 AND e.shadowed = 0 ORDER BY position, id LIMIT 1) AS first,
				EXISTS (SELECT 1 FROM series_links WHERE series_id = s.id AND anilist_id IS NOT NULL)
					OR EXISTS (SELECT 1 FROM series_season_links WHERE series_id = s.id AND anilist_id IS NOT NULL) AS anilist,
				EXISTS (SELECT 1 FROM series_links WHERE series_id = s.id AND mal_id IS NOT NULL)
					OR EXISTS (SELECT 1 FROM series_season_links WHERE series_id = s.id AND mal_id IS NOT NULL) AS mal,
				EXISTS (SELECT 1 FROM series_tmdb_links WHERE series_id = s.id) AS tmdb,
				EXISTS (SELECT 1 FROM ranobe_links WHERE series_id = s.id) AS ranobe
			FROM series s WHERE s.id = ? AND s.in_library = 1`
		)
		.get(seriesId) as
		| {
				cover_key: string;
				cover_at: number | null;
				scanlator: string | null;
				direction: Direction | null;
				tags: number;
				shelves: number;
				language: string | null;
				first: string | null;
				anilist: number;
				mal: number;
				tmdb: number;
				ranobe: number;
		  }
		| undefined;
	// A browsing record has no page: its series screen sends it to its preview.
	if (!row) return null;
	const medium = kindFacts(card.kind).medium;
	return {
		/** A series' page, not a Work's (EditPage.svelte). */
		work: null,
		series: card,
		facts,
		/** Grouped from seasons: its title is its own, whatever its source calls the first of them. */
		show: isShow(seriesId, db),
		source: sourceNameOf(seriesId, db),
		cover: {
			...coverView(seriesId, card.kind, sourceNameOf(seriesId, db), db),
			/** What the tile was made from, in the series screen's own words. */
			line: coverLines({
				key: row.cover_key,
				drawn: row.cover_at !== null,
				url: false,
				urlFailed: false,
				downloaded: 1,
				kind: card.kind,
				linkCover: false,
				pageOf: row.first ?? undefined
			}).a
		},
		kind: {
			/** Every kind, with what it would take or why it can't be. */
			offers: kindOffers(seriesId, db),
			/** Whether the series has a direction of its own, which another kind leaves as it is. */
			ownDirection: row.direction !== null,
			/** Whether an AniList or MAL entry is linked: a doujin's progress goes to neither. */
			lists: !!(row.anilist || row.mal)
		},
		counts: { tags: row.tags, shelves: row.shelves },
		// Video has no page direction.
		direction:
			medium === 'video'
				? null
				: {
						label: directionRowLabel(card.kind),
						value:
							directionOptions(card.kind).find(
								(d) =>
									d.value ===
									(row.direction ?? kindDirection(card.kind) ?? defaultDirection(card.kind))
							)?.label ?? ''
					},
		language: row.language?.toUpperCase() ?? '',
		scanlator: row.scanlator ?? '',
		lists: [
			row.anilist && 'ANILIST',
			row.mal && 'MAL',
			row.tmdb && 'TMDB',
			row.ranobe && 'RANOBE'
		].filter((x): x is string => !!x)
	};
}
export type EditView = NonNullable<ReturnType<typeof editView>>;
