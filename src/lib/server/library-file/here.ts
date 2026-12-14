import type Database from 'better-sqlite3';
import {
	canOpen,
	opensHere,
	placeOf,
	serverOfFeed,
	type CanOpen,
	type Place
} from '../../library-file/places.ts';
import { cloudConfig, offered, SERVICES } from '../../web/cloud/services.ts';
import { getDb } from '../db.ts';
import { edition } from '../edition.ts';
import { listServers } from '../opds/servers.ts';

/**
 * What this install can open now (doc/LIBRARY-FILE.md, "What opens here"): asked
 * of the library each time, never remembered, so what was done elsewhere in the
 * app counts the next time a list is drawn.
 */
export type Here = {
	can: CanOpen;
	/** Sources an extension or a plugin that runs provides. */
	installed: Set<string>;
	/** What an added repository lists, by the source's id: what INSTALL asks for. */
	found: Map<string, { pkg: string; name: string; repo: string }>;
	servers: { catalog: string }[];
	clouds: Set<string>;
	folder: string | null;
};

export function whatIsHere(db: Database.Database = getDb()): Here {
	const all = <T>(sql: string) => db.prepare(sql).all() as T[];
	const found: Here['found'] = new Map();
	for (const r of all<{ listing: string; repo: string }>(
		`SELECT l.listing, r.name AS repo FROM engine_listings l JOIN engine_repos r ON r.id = l.repo_id
		ORDER BY r.failed_at IS NOT NULL, r.id`
	)) {
		const l = JSON.parse(r.listing) as { pkg: string; name: string; sources: { id: string }[] };
		for (const s of l.sources)
			if (!found.has(s.id)) found.set(s.id, { pkg: l.pkg, name: l.name, repo: r.repo });
	}
	for (const r of all<{ plugin: string; listing: string; repo: string }>(
		`SELECT l.plugin, l.listing, r.name AS repo FROM novel_listings l JOIN novel_repos r ON r.id = l.repo_id
		ORDER BY r.failed_at IS NOT NULL, r.id`
	)) {
		const id = `ln:${r.plugin}`;
		const { name } = JSON.parse(r.listing) as { name?: string };
		if (!found.has(id)) found.set(id, { pkg: id, name: name ?? r.plugin, repo: r.repo });
	}
	return {
		can: canOpen(
			edition(),
			SERVICES.filter((s) => offered(s, cloudConfig()))
		),
		installed: new Set([
			...all<{ id: string }>(
				`SELECT s.id FROM engine_sources s JOIN engine_extensions e ON e.pkg = s.pkg WHERE e.failed = ''`
			).map((s) => s.id),
			...all<{ id: string }>(`SELECT id FROM novel_plugins WHERE failed = ''`).map(
				(p) => `ln:${p.id}`
			)
		]),
		found,
		servers: listServers(db).map((s) => ({ catalog: s.catalog })),
		clouds: new Set(
			all<{ service: string }>(`SELECT service FROM cloud_source`).map((c) => c.service)
		),
		folder: all<{ name: string }>(`SELECT name FROM picked_folder WHERE id = 1`)[0]?.name ?? null
	};
}

/**
 * - `now`: it opens.
 * - `extension`: once its source's extension is installed.
 * - `files`: once what it is read from can be reached from here.
 * - `not-yet`: this edition has no way to it.
 */
export type Standing = 'now' | 'extension' | 'files' | 'not-yet';

/** `sources`: every one it is from; a merged show reads when all of them do. `files`: some of its files are here. */
export function standingOf(
	s: { place: Place; sources: readonly string[]; files: boolean },
	here: Here
): Standing {
	if (s.files) return 'now';
	if (s.place.at === 'source')
		return s.sources.every((id) => here.installed.has(id)) ? 'now' : 'extension';
	if (!opensHere(s.place, here.can)) return 'not-yet';
	return s.place.at === 'server' && serverOfFeed(s.place.feed, here.servers) ? 'now' : 'files';
}

/** A library's series as `standingOf` asks of them, by what only the database knows. */
export type Placed = {
	id: number;
	source: string;
	place: Place;
	sources: string[];
	files: boolean;
};

export function placedSeries(
	where: string,
	args: unknown[],
	db: Database.Database = getDb()
): Placed[] {
	const rows = db
		.prepare(
			`SELECT s.id, s.source, s.origin_key AS key, EXISTS (SELECT 1 FROM entries e
				WHERE e.series_id = s.id AND e.available = 1) AS files
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.in_library = 1 AND ${where}`
		)
		.all(...args) as { id: number; source: string; key: string | null; files: number }[];
	// In one read: one each is thousands of statements, which a tab takes seconds over.
	const more = Map.groupBy(
		db
			.prepare(
				`SELECT series_id AS id, origin_key AS key FROM series_season_facts WHERE origin_key IS NOT NULL
				UNION ALL SELECT e.series_id, o.origin_key FROM entry_origins o JOIN entries e ON e.id = o.entry_id`
			)
			.all() as { id: number; key: string }[],
		(r) => r.id
	);
	return rows.map((r) => {
		const keys = [r.key, ...(more.get(r.id) ?? []).map((m) => m.key)];
		const places = keys.map((k) => placeOf([k]));
		return {
			id: r.id,
			source: r.source,
			place: placeOf(keys),
			sources: [...new Set(places.flatMap((p) => (p.at === 'source' ? [p.id] : [])))],
			files: r.files === 1
		};
	});
}
