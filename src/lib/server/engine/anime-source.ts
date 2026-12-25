import { join } from '../fspath.ts';
import { storageOf } from '../../library/kinds.ts';
import { sourceKindOfKey } from './source-kind.ts';
import { getDb } from '../db.ts';
import { ensureNamedRoot, writeSeries } from '../import/write.ts';
import { libraryRoot } from '../import/index.ts';
import { fetchNewCover } from '../covers.ts';
import { keepOrPromote } from '../browsing.ts';
import { forgetSourceUse } from '../library-sources.ts';
import { replanEpisodes } from '../anime/replan.ts';
import { checkPublic } from '../net-guard.ts';
import { coverRoute } from '../novels/source.ts';
import { planAnime, type AnimeEpisode } from '../../import/anime-plan.ts';
import { animeKeyOf, parseAnimeKey } from '../../library/downloads.ts';
import type { SourceManga } from '../download-types.ts';
import { engineImageToken } from './client.ts';
import { splitMemo } from './protocol.ts';
import { hideIfAddedHidden } from './source-flags.ts';
import { seriesHolding } from '../season-facts.ts';
import {
	AddError,
	callSource,
	imageRoute,
	parseSourceMangaId,
	sourceName,
	type EngineManga
} from './backend.ts';

/**
 * An Aniyomi source's anime, previewed and added (doc/ANIME.md),
 * as backend.ts does a Mihon source's manga. BROWSE and search ask an anime
 * source through the same calls (callSource names them for it), so only
 * the preview, ADD and the key differ: an anime series is
 * `aniyomi:<source>:<url>`, its entries episodes, in the Anime root.
 */

/** An anime's cover: the engine's /image/ proxy when it gave one, else the site's, fetched by the server. */
function coverOf(url: string | null | undefined): string {
	if (!url) return '';
	return imageRoute(url) || coverRoute(url);
}

export async function fetchAnime(id: string): Promise<{
	sourceId: string;
	details: EngineManga & { url: string; title: string };
	episodes: AnimeEpisode[];
} | null> {
	const ref = parseSourceMangaId(id);
	if (!ref) return null;
	const details = await callSource<EngineManga>(
		ref.sourceId,
		'getDetailsManga',
		{ mangaData: { url: ref.url } },
		60_000
	);
	const url = details.url || ref.url;
	const episodes = await callSource<AnimeEpisode[]>(
		ref.sourceId,
		'getChapterList',
		{ mangaData: { ...details, url } },
		60_000
	);
	return {
		sourceId: ref.sourceId,
		details: { ...details, url, title: details.title || '' },
		episodes: Array.isArray(episodes) ? episodes : []
	};
}

type Fetched = NonNullable<Awaited<ReturnType<typeof fetchAnime>>>;

/**
 * What a preview was just shown, for the ▶ or ADD pressed on it. Asking the
 * source again seconds later is a second round of the site's pages, and a
 * site that lets the first through can turn the second away: Movies Mod then
 * answers "Only Zip Pack Available" for a show whose episodes the preview
 * listed. The press acts on the list the reader saw; FOLLOW and REFRESH still
 * ask afresh, since finding what is new is their whole point.
 */
export const SHOWN_MS = 10 * 60_000;
const shown = new Map<string, { at: number; anime: Fetched }>();

function rememberShown(id: string, anime: Fetched) {
	shown.delete(id);
	shown.set(id, { at: Date.now(), anime });
	if (shown.size > 100) shown.delete(shown.keys().next().value!);
}

function lastShown(id: string): Fetched | null {
	const s = shown.get(id);
	if (!s) return null;
	if (Date.now() - s.at > SHOWN_MS) {
		shown.delete(id);
		return null;
	}
	return s.anime;
}

/** The plan both the preview and ADD read, so the preview numbers episodes as the series will. */
export function planOf(a: NonNullable<Awaited<ReturnType<typeof fetchAnime>>>, now: number) {
	return planAnime(
		{
			sourceId: a.sourceId,
			sourceName: sourceName(a.sourceId),
			url: splitMemo(a.details.url).url,
			title: a.details.title,
			description: a.details.description,
			author: a.details.author,
			artist: a.details.artist,
			genres: (a.details.genre ?? '')
				.split(',')
				.map((g) => g.trim())
				.filter(Boolean),
			status: a.details.status
		},
		a.episodes.map((e) => ({ ...e, url: splitMemo(e.url).url })),
		now
	);
}

const STATUS_NAME = ['', 'ONGOING', 'COMPLETED', 'LICENSED', 'COMPLETED', 'CANCELLED', 'ON_HIATUS'];

/** The preview of an anime: its episodes newest first, as a source's chapters are listed there. */
export async function animeManga(id: string): Promise<SourceManga | null> {
	const a = await fetchAnime(id);
	if (!a) return null;
	rememberShown(id, a);
	const now = Date.now();
	const plan = planOf(a, now);
	// "S3" in the preview wherever the plan knows a season at all, which
	// includes the entry's own title: it's the only place the season is
	// said before ADD.
	const seasons = plan.entries.some((e) => e.episode?.season != null);
	const lang = (
		getDb().prepare(`SELECT lang FROM engine_sources WHERE id = ?`).get(a.sourceId) as
			{ lang: string } | undefined
	)?.lang;
	return {
		id,
		kind: 'anime',
		title: plan.title,
		description: plan.description,
		author: a.details.author ?? '',
		artist: a.details.artist ?? '',
		genres: plan.tags.filter((t) => t.namespace === 'genre').map((t) => t.value),
		status: STATUS_NAME[a.details.status ?? 0] ?? '',
		source: sourceName(a.sourceId),
		sourceId: a.sourceId,
		url: a.details.url,
		inLibrary: false,
		thumbnailUrl: a.details.thumbnail_url ?? '',
		cover: coverOf(a.details.thumbnail_url),
		realUrl: '',
		lang: (lang ?? '').toUpperCase(),
		chapters: [...plan.entries].reverse().map((e, i) => {
			const s = e.episode?.season;
			const name = [seasons && s != null ? `S${s}` : '', e.label, e.title].filter(Boolean);
			return {
				id: String(i),
				url: e.sourceUrl,
				name: name.join(' · '),
				number: e.episode?.number ?? -1,
				scanlator: e.scanlator ?? '',
				sourceOrder: i,
				uploadDate: e.addedAt === now ? 0 : e.addedAt,
				fetchedAt: now
			};
		})
	};
}

/** The key an anime result would have here, for opening the series instead of its preview. */
export function animeKey(id: string): string | null {
	const ref = parseSourceMangaId(id);
	return ref ? animeKeyOf(ref.sourceId, splitMemo(ref.url).url) : null;
}

/**
 * ADD TO LIBRARY for an anime: a series at once, every episode NOT DOWNLOADED,
 * through the one writer. A browsing record of it (doc/READING-ONLINE.md) becomes
 * the library's series, its progress and history kept: it was the same series
 * all along.
 */
export async function addAnime(id: string, now = Date.now()): Promise<number> {
	const key = animeKey(id);
	if (!key) throw new AddError('That isn’t an anime');
	const db = getDb();
	const existing = seriesHolding(key, db);
	if (existing) {
		if (existing.in_library === 0) await replanRecord(id, existing.id, now);
		return keepOrPromote(existing, false, now, db);
	}
	const seriesId = await writeAnime(id, key, now, false);
	db.prepare(`UPDATE series SET arrived_at = ? WHERE id = ?`).run(now, seriesId);
	// ADD from a source that adds hidden: it starts hidden.
	if (hideIfAddedHidden(seriesId, db)) forgetSourceUse();
	return seriesId;
}

/**
 * A browsing record ADD is about to promote, re-planned first: it was written
 * when first opened, maybe by a planner fixed since, and the series ADD makes
 * must say what the preview says (`replanEpisodes`: seasons, numbers, places;
 * its progress kept). Only a record: ADD on a library series asks no source.
 * The plan is the preview's (`lastShown`), else the source's; a source that
 * cannot answer leaves the record as it is, and ADD promotes it as before.
 */
async function replanRecord(id: string, seriesId: number, now: number): Promise<void> {
	try {
		const a = lastShown(id) ?? (await fetchAnime(id));
		if (!a) return;
		const plan = planOf(a, now);
		const db = getDb();
		db.transaction(() => replanEpisodes(db, seriesId, plan.entries, null))();
	} catch {
		// As before: the record is promoted as it stands.
	}
}

/**
 * Opening an anime from its preview without ADD (doc/READING-ONLINE.md):
 * the series it is, the library's when it's in it, else a browsing record,
 * written on the first open, so the player, its progress and HISTORY work on
 * it as on any series. On no shelf until ADD.
 */
export async function browseAnime(id: string, now = Date.now()): Promise<number> {
	const key = animeKey(id);
	if (!key) throw new AddError('That isn’t an anime');
	const db = getDb();
	const existing = seriesHolding(key, db);
	if (existing) return keepOrPromote(existing, true, now, db);
	return writeAnime(id, key, now, true);
}

async function writeAnime(
	id: string,
	key: string,
	now: number,
	browsing: boolean
): Promise<number> {
	const db = getDb();
	const a = lastShown(id) ?? (await fetchAnime(id));
	if (!a) throw new AddError('That anime isn’t at its source');
	const plan = planOf(a, now);
	// The key is the URL asked for, as a novel's is the path: an answer with
	// another spelling of it mustn't make a second series.
	plan.originKey = key;
	plan.coverUrl = await coverAddress(a.details.thumbnail_url);
	// The root of the kind it will have: the source's own kind first, as
	// writeSeries decides it, so a film is the Movies root's and its file,
	// under Movies/, is scanned by the root that holds the series.
	const st = storageOf(sourceKindOfKey(key, db) ?? plan.kind);
	const rootId = ensureNamedRoot(db, st.folder, join(libraryRoot(), st.folder), false);
	// ADD lifts what a DELETE buried; an online watch passes it (doc/DELETING.md).
	writeSeries(plan, { rootId, jobId: null, now, browsing, asked: browsing ? 'browse' : 'add' });
	const row = db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as
		{ id: number } | undefined;
	if (!row) throw new AddError('it couldn’t be added');
	if (!browsing) forgetSourceUse();
	fetchNewCover(row.id);
	return row.id;
}

/**
 * An anime's poster address asked of its source again, as ADD makes it
 * (`coverAddress`), by the url in its key, as FOLLOW asks it: for the cover
 * pass, when the engine has forgotten the token in the address it stored (a
 * restart; covers.ts, `askedAgain`). Undefined where the source gives none;
 * throws as `callSource` does. Only the details, never the episode list.
 */
export async function animeCoverAgain(key: string): Promise<string | undefined> {
	const k = parseAnimeKey(key);
	if (!k) return undefined;
	const details = await callSource<EngineManga>(
		k.sourceId,
		'getDetailsManga',
		{ mangaData: { url: k.url } },
		60_000
	);
	return coverAddress(details?.thumbnail_url);
}

/**
 * The cover the library keeps: the engine's /image/ proxy for the cover
 * pass (with the engine's token, as a manga's), or the site's address when
 * it's on the internet.
 */
async function coverAddress(url: string | null | undefined): Promise<string | undefined> {
	if (!url) return undefined;
	const engine = process.env.ENGINE_URL?.replace(/\/$/, '');
	const token = engineImageToken(url);
	if (token) return engine ? `${engine}/image/${token}` : undefined;
	try {
		return (await checkPublic(url)).toString();
	} catch {
		return undefined;
	}
}
