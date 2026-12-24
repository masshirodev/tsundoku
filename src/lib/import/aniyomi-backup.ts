import { Message } from './protobuf.ts';
import {
	readBackupLenient,
	readCategories,
	readManga,
	readRecords,
	readSources,
	type MihonBackup,
	type MihonCategory,
	type MihonManga
} from './mihon-backup.ts';
import { categoryEffect, leftOutEffect, malLinkOf } from './mihon-plan.ts';
import { planAnime } from './anime-plan.ts';
import type { PlannedSeries, PlannedTag } from './plan.ts';
import { addChips, mihonRead, type BackupRead } from './backup-preview.ts';
import type { Rating } from '../library/types.ts';

/**
 * Aniyomi's `.tachibk` (doc/IMPORT-ANIYOMI.md): Mihon's backup, which its manga
 * are and are read as, plus anime. Pure.
 *
 * Where each number comes from. None was checked against a real Aniyomi
 * backup or Aniyomi's source: neither is at hand.
 * - The manga half (1, 2, 101) is Mihon's schema as `mihon-backup.ts` reads it,
 *   checked against a real Mihon backup.
 * - The four top-level numbers only Aniyomi writes are the ones the repository
 *   already named (anime 3, anime categories 4, anime sources 102 and 103).
 * - An anime is assumed to mirror a manga number for number (`readManga`), its
 *   episodes where the chapters are (16), its categories at 17 and its history
 *   at 104; an episode mirrors a chapter (`readChapter`): 4 seen where Mihon
 *   has read, 6 the place watched where Mihon has the last page, 9 the number
 *   as a 32-bit float, 10 the source's order.
 * - The place watched is taken to be in **milliseconds**, as the planning read
 *   recalled Aniyomi keeps it; tsundoku keeps seconds (`secondsOf`).
 */

export type AniyomiEpisode = {
	url: string;
	name: string;
	scanlator: string;
	seen: boolean;
	bookmark: boolean;
	/** The place watched, as the file keeps it: milliseconds, by assumption (`secondsOf`). */
	lastSecondSeen: number;
	dateFetch: number;
	dateUpload: number;
	/** -1 when the source gave no number. */
	number: number;
	/** 0 is the newest episode in the source's own list. */
	sourceOrder: number;
};

export type AniyomiAnime = Omit<MihonManga, 'chapters' | 'viewer'> & {
	episodes: AniyomiEpisode[];
};

export type AniyomiBackup = {
	/** Its manga, categories and sources: a Mihon backup, read as one. */
	manga: MihonBackup;
	anime: AniyomiAnime[];
	/** The anime's own categories: an anime's `categories` are orders of these, never of the manga's. */
	animeCategories: MihonCategory[];
	/** Anime source id -> name, from 102 and 103. */
	animeSources: Map<string, string>;
};

/**
 * The top-level fields only Aniyomi's backup has: its anime (3), their
 * categories (4), and their sources (102, 103). Mihon's schema has none of
 * them (its 100 is broken sources, 104-106 preferences and repositories).
 */
export const ANIYOMI_FIELDS: readonly number[] = [3, 4, 102, 103];

/** Whether a backup's top-level fields say Aniyomi wrote it: any of `ANIYOMI_FIELDS`. */
export const isAniyomi = (fields: Set<number>): boolean =>
	ANIYOMI_FIELDS.some((f) => fields.has(f));

function readAnime(m: Message): AniyomiAnime {
	const { chapters, ...rest } = readManga(m);
	// A reading mode is a manga's alone.
	delete (rest as Partial<MihonManga>).viewer;
	return {
		...rest,
		episodes: chapters.map((c) => ({
			url: c.url,
			name: c.name,
			scanlator: c.scanlator,
			seen: c.read,
			bookmark: c.bookmark,
			lastSecondSeen: c.lastPageRead,
			dateFetch: c.dateFetch,
			dateUpload: c.dateUpload,
			number: c.number,
			sourceOrder: c.sourceOrder
		}))
	};
}

/**
 * An Aniyomi backup, read as `readBackupLenient` reads Mihon's: one series at
 * a time, a manga or an anime that doesn't decode refused by its title.
 * `mihon`: the file's Mihon half, when the caller has read it already.
 * Throws ProtobufError when the top level is not a message at all.
 */
export function readAniyomiLenient(
	raw: Uint8Array,
	mihon: { backup: MihonBackup; damaged: string[] } = readBackupLenient(raw)
): { backup: AniyomiBackup; damaged: string[] } {
	const root = new Message(raw);
	const anime = readRecords(root, 3, readAnime);
	return {
		backup: {
			manga: mihon.backup,
			anime: anime.list,
			animeCategories: readCategories(root, 4),
			animeSources: readSources(root, [102, 103], true)
		},
		damaged: [...mihon.damaged, ...anime.damaged]
	};
}

/** The place watched in tsundoku's unit, whole seconds, from the file's milliseconds (assumed: see the top). */
export const secondsOf = (ms: number): number => Math.max(0, Math.floor(ms / 1000));

/** An anime the importer reads as a library series: in the app's library, from a source (0 is the local folder). */
const isLibraryAnime = (a: AniyomiAnime) => a.favorite && a.source !== '0';

/** An anime's category names, against the anime's own categories alone. */
function animeCategoryNames(a: AniyomiAnime, backup: AniyomiBackup): string[] {
	return a.categories
		.map((order) => backup.animeCategories.find((c) => c.order === order)?.name)
		.filter((n): n is string => !!n);
}

/**
 * One anime as a series: planned by `planAnime`, the planner BROWSE's ADD
 * uses, so its key (`aniyomi:<source>:<url>`), seasons and episode numbers are
 * the ones ADD would give it, and a series ADD made is the same series. Every
 * episode NOT DOWNLOADED. The backup's own state is laid on after, by episode
 * URL, as Mihon's is (`fromBackup`, mihon-plan.ts): seen, the place watched,
 * history, the categories and the date added.
 */
export function planAniyomiAnime(
	a: AniyomiAnime,
	backup: AniyomiBackup,
	now: number,
	leaveOut: ReadonlySet<string> = new Set()
): PlannedSeries {
	const names = animeCategoryNames(a, backup);
	// Mihon's convention, applied to every app's categories alike
	// (doc/IMPORT-ANIYOMI.md, "Categories"): a rating name rates, a "+" hides.
	const effects = names.map((n) => (leaveOut.has(n) ? leftOutEffect(n) : categoryEffect(n)));
	const history = new Map(a.history.map((h) => [h.url, h]));
	const addedAt =
		a.dateAdded ?? (Math.min(...a.episodes.map((e) => e.dateFetch || Infinity)) || now);
	const seriesAdded = Number.isFinite(addedAt) ? addedAt : now;
	// planAnime reads its list in the source's order, newest first, and places
	// an unnumbered episode by where it is listed: 0 is the newest, as Mihon's.
	const listed = a.episodes.slice().sort((x, y) => x.sourceOrder - y.sourceOrder);
	const plan = planAnime(
		{
			sourceId: a.source,
			sourceName: backup.animeSources.get(a.source) ?? '',
			url: a.url,
			title: a.title,
			description: a.description,
			author: a.author,
			artist: a.artist,
			genres: a.genres,
			status: a.status,
			thumbnailUrl: a.thumbnailUrl
		},
		// A number absent reads -1, and planAnime numbers such an episode by its place.
		listed.map((e) => ({
			url: e.url,
			name: e.name,
			episode_number: e.number,
			date_upload: e.dateUpload,
			scanlator: e.scanlator
		})),
		now
	);
	const byUrl = new Map(a.episodes.map((e) => [e.url, e]));
	const entries = plan.entries.map((entry) => {
		const e = byUrl.get(entry.sourceUrl);
		if (!e) return entry;
		const h = history.get(e.url) ?? null;
		const readAt = e.seen ? h?.lastRead || e.dateFetch || seriesAdded : null;
		const place = secondsOf(e.lastSecondSeen);
		return {
			...entry,
			addedAt: e.dateFetch || e.dateUpload || seriesAdded,
			readAt,
			// A place is kept for an episode not seen through, as a chapter's page is.
			lastPosition: !e.seen && (place > 0 || h) ? place : null,
			lastOpenedAt: h?.lastRead || (e.seen ? readAt : null),
			// The reading log's `page` is seconds for an episode (doc/ANIME.md).
			history: h
				? { at: h.lastRead, finished: e.seen, page: place, durationMs: h.readDuration }
				: null
		};
	});
	const tags: PlannedTag[] = [...plan.tags];
	for (const n of names) {
		const v = n.trim();
		if (
			v &&
			!tags.some((t) => t.namespace === 'aniyomi' && t.value.toLowerCase() === v.toLowerCase())
		)
			tags.push({ namespace: 'aniyomi', value: v });
	}
	return {
		...plan,
		rating: effects.reduce<Rating>((r, e) => (e.rating > r ? e.rating : r), 0),
		hidden: effects.some((e) => e.adult),
		shelves: [...new Set(effects.map((e) => e.shelf).filter((s): s is string => s !== null))],
		tags,
		addedAt: seriesAdded,
		// Aniyomi's tracker 1 is MyAnimeList, as Mihon's, and holds a MAL anime
		// id: the link resolves in AniList's anime catalogue by the series' kind.
		malLink: malLinkOf(a),
		entries
	};
}

/**
 * An Aniyomi backup read for the preview and IMPORT: its manga exactly as a
 * Mihon backup's (`mihonRead`), and its anime as anime series. The two
 * category lists are resolved each against its own, and merged into one
 * chip per name only for the preview and `leaveOut`, which go by name.
 */
export function aniyomiRead(
	backup: AniyomiBackup,
	damaged: string[] = [],
	now = Date.now(),
	leaveOut: ReadonlySet<string> = new Set()
): BackupRead {
	const manga = mihonRead(backup.manga, [], now, leaveOut);
	const library = backup.anime.filter(isLibraryAnime);
	const planned = library.map((a) => planAniyomiAnime(a, backup, now, leaveOut));
	const categories = manga.categories.map((c) => ({ ...c }));
	addChips(categories, backup.animeCategories, library, (a) => a.categories);
	const categoriesOf = new Map(manga.categoriesOf);
	planned.forEach((s, i) => categoriesOf.set(s.originKey, animeCategoryNames(library[i], backup)));
	const sourceNames = new Map(manga.sourceNames);
	for (const [id, name] of backup.animeSources) if (!sourceNames.has(id)) sourceNames.set(id, name);
	const named = new Map(manga.sourcesNamed.map((s) => [s.id, s]));
	for (const a of backup.anime)
		if (a.source !== '0' && !named.has(a.source))
			named.set(a.source, {
				id: a.source,
				name: backup.animeSources.get(a.source) ?? `Source ${a.source}`
			});
	return {
		app: 'aniyomi',
		series: [...manga.series, ...planned],
		categoriesOf,
		categories,
		sourceNames,
		sourcesNamed: [...named.values()],
		browsed: manga.browsed + backup.anime.filter((a) => !a.favorite && a.source !== '0').length,
		local: manga.local + backup.anime.filter((a) => a.source === '0').length,
		damaged,
		unkeyed: []
	};
}

/** The series an Aniyomi file's library holds: manga and anime, local and browsed ones not counted. */
export function aniyomiLibrary(backup: AniyomiBackup): { library: number; browsed: number } {
	const manga = backup.manga.manga;
	return {
		library:
			manga.filter((m) => m.favorite && m.source !== '0').length +
			backup.anime.filter(isLibraryAnime).length,
		browsed:
			manga.filter((m) => !m.favorite).length + backup.anime.filter((a) => !a.favorite).length
	};
}
