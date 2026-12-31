import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
// Thumbnails of this file's own, never the platform's data folder, gone after it.
const work = mkdtempSync(join(tmpdir(), 'tsundoku-catalogue-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const covers = join(work, 'covers');
process.env.COVER_DIR = covers;

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const cat = await import('$lib/server/catalogue');
const seasons = await import('$lib/server/season-links');

const db = getDb();
const NOW = Date.UTC(2026, 8, 24);
seedSample(db, NOW);

const idOf = (title: string) =>
	(db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number }).id;
const ratingOf = (id: number) =>
	(db.prepare(`SELECT rating FROM series WHERE id = ?`).get(id) as { rating: number }).rating;
/**
 * The row that holds a series' link, wherever its kind puts it: `series_links`
 * for a comic or a novel, `series_season_links` for an anime, whose link is
 * one season's.
 */
const linkRow = (id: number) =>
	(db.prepare(`SELECT * FROM series_links WHERE series_id = ?`).get(id) ??
		db
			.prepare(
				`SELECT * FROM series_season_links WHERE series_id = ? ORDER BY season, part LIMIT 1`
			)
			.get(id)) as Record<string, unknown> | undefined;

/** An AniList entry as the API sends it. */
const media = (o: {
	id: number;
	idMal?: number | null;
	english?: string | null;
	romaji?: string;
	format?: string;
	country?: string;
	chapters?: number | null;
	episodes?: number | null;
	season?: string | null;
	seasonYear?: number | null;
	year?: number;
}) => ({
	id: o.id,
	idMal: o.idMal ?? null,
	format: o.format ?? 'MANGA',
	countryOfOrigin: o.country ?? 'KR',
	status: 'RELEASING',
	chapters: o.chapters ?? null,
	volumes: null,
	episodes: o.episodes ?? null,
	season: o.season ?? null,
	seasonYear: o.seasonYear ?? null,
	synonyms: [],
	title: { romaji: o.romaji ?? `Romaji ${o.id}`, english: o.english ?? null, native: null },
	startDate: { year: o.year ?? 2021 },
	coverImage: { extraLarge: `https://s4.anilist.co/cover/${o.id}.jpg`, large: null }
});

/** An anime entry: AniList's other catalogue. */
const anime = (o: {
	id: number;
	idMal?: number | null;
	english: string;
	year?: number;
	episodes?: number;
}) =>
	media({
		...o,
		format: 'TV',
		country: 'JP',
		chapters: null,
		episodes: o.episodes ?? 24,
		season: 'FALL',
		seasonYear: o.year ?? 2024,
		year: o.year ?? 2024
	});

/** What the fake AniList holds, by id, and what each search finds. */
let entries: ReturnType<typeof media>[] = [];
let searches: Record<string, ReturnType<typeof media>[]> = {};
const asked: string[] = [];
const formatsAsked: string[] = [];
const queriesAsked: string[] = [];
/** AniList should never send one kind's entries for another's search; a test can
 * make it leak, to prove the client's own kind rule as a second belt. */
let leakFormats = false;

const fake: typeof fetch = async (_url, init) => {
	const { query, variables } = JSON.parse(String(init?.body)) as {
		query: string;
		variables: Record<string, unknown>;
	};
	asked.push(query.includes('search:') ? 'search' : 'ids');
	queriesAsked.push(query);
	const reply = (data: unknown) =>
		new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
	if (query.includes('idMal_in')) {
		const ids = variables.ids as number[];
		const type = /type: (ANIME|MANGA)/.exec(query)?.[1] ?? 'MANGA';
		return reply({
			Page: {
				media: entries.filter(
					(m) => ids.includes(m.idMal ?? -1) && (m.format === 'TV') === (type === 'ANIME')
				)
			}
		});
	}
	if (query.includes('id_in')) {
		const ids = variables.ids as number[];
		const type = /type: (ANIME|MANGA)/.exec(query)?.[1] ?? 'MANGA';
		return reply({
			Page: {
				media: entries.filter(
					(m) => ids.includes(m.id) && (m.format === 'TV') === (type === 'ANIME')
				)
			}
		});
	}
	const out: Record<string, unknown> = {};
	for (const [k, q] of Object.entries(variables)) {
		if (!k.startsWith('q')) continue;
		const formats = variables[k.replace('q', 'f')] as string[];
		formatsAsked.push(formats.join(','));
		out[k.replace('q', 's')] = {
			media: (searches[q as string] ?? []).filter((m) => leakFormats || formats.includes(m.format))
		};
	}
	return reply(out);
};

beforeEach(() => {
	cat.setAnilistFetch(fake);
	entries = [];
	searches = {};
	asked.length = 0;
	formatsAsked.length = 0;
	queriesAsked.length = 0;
	leakFormats = false;
	delete process.env.TSUNDOKU_ANILIST;
	for (const t of ['series_links', 'link_searches', 'link_candidates', 'link_decisions'])
		db.prepare(`DELETE FROM ${t}`).run();
});

/** An anime in the library, keyed as an Aniyomi ADD writes one; removed after its test. */
const animeSeries = (title: string) => {
	const root = (db.prepare(`SELECT id FROM roots WHERE hidden = 0 LIMIT 1`).get() as { id: number })
		.id;
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, source, in_library)
				VALUES (?, ?, 'anime', ?, ?, 'KickAssAnime', 1)`
			)
			.run(root, title, NOW, `aniyomi:9000:/${title.replace(/\W+/g, '-').toLowerCase()}`)
			.lastInsertRowid
	);
	return id;
};
const forgetSerie = (id: number) => {
	db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
};

/**
 * Two series with no key, the lower id drawing a picture kept for a pass to
 * replace (doc/COVERS.md) and the higher drawing none, so a tie on anything but
 * "drawn" puts the kept one first. Their covers are put back after `body`, since
 * the sample is the whole file's.
 */
const keptAndBare = async (ids: [number, number], body: () => Promise<void> | void) => {
	const [kept, bare] = [...ids].sort((a, b) => a - b);
	const was = ids.map(
		(id) =>
			db.prepare(`SELECT id, cover_key, cover_at FROM series WHERE id = ?`).get(id) as {
				id: number;
				cover_key: string;
				cover_at: number | null;
			}
	);
	try {
		db.prepare(`UPDATE series SET cover_key = '', cover_at = ? WHERE id = ?`).run(NOW, kept);
		db.prepare(`UPDATE series SET cover_key = '', cover_at = NULL WHERE id = ?`).run(bare);
		await body();
	} finally {
		for (const w of was)
			db.prepare(`UPDATE series SET cover_key = ?, cover_at = ? WHERE id = ?`).run(
				w.cover_key,
				w.cover_at,
				w.id
			);
	}
};

describe('what the pass searches', () => {
	it('is manga, manhwa and novels in view: never a hidden series, a doujin or Hentoid’s', () => {
		const rows = cat.searchable(10_000);
		const kinds = new Set(rows.map((r) => r.kind));
		expect(kinds.has('doujin')).toBe(false);
		const hidden = db
			.prepare(
				`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id WHERE s.hidden = 1 OR (r.hidden = 1 AND s.public = 0)`
			)
			.all() as { id: number }[];
		const ids = new Set(rows.map((r) => r.id));
		for (const h of hidden) expect(ids.has(h.id)).toBe(false);
		expect(rows.length).toBeGreaterThan(3);
	});

	it('passes by what’s linked, settled, or searched already', () => {
		const tog = idOf('Tower of God');
		expect(cat.searchable(10_000).some((r) => r.id === tog)).toBe(true);
		cat.noneOfThese(tog, NOW);
		expect(cat.searchable(10_000).some((r) => r.id === tog)).toBe(false);
	});

	it('puts a SEARCH AGAIN first, with the user’s title', () => {
		const frieren = idOf('Sousou no Frieren');
		cat.queueSearch(frieren, 'Frieren: Beyond Journey’s End');
		const [first] = cat.searchable(3);
		expect(first).toMatchObject({ id: frieren, query: 'Frieren: Beyond Journey’s End' });
	});

	it('searches a series drawing no picture before one drawing a picture kept with no key', async () => {
		const ids = cat
			.searchable(10_000)
			.filter((r) => r.season == null)
			.map((r) => r.id);
		const pair: [number, number] = [ids[0], ids[1]];
		await keptAndBare(pair, () => {
			// The kept one is the lower id, so only "drawn" can put it second.
			const order = cat
				.searchable(10_000)
				.map((r) => r.id)
				.filter((id) => pair.includes(id));
			expect(order).toEqual([Math.max(...pair), Math.min(...pair)]);
		});
	});
});

describe('searching', () => {
	it('links an exact title at once, and offers the rest to the review', async () => {
		const tog = idOf('Tower of God');
		const hua = idOf('Return of the Mount Hua Sect');
		searches['Tower of God'] = [media({ id: 85143, idMal: 122663, english: 'Tower of God' })];
		searches['Return of the Mount Hua Sect'] = [
			media({ id: 1, english: 'Mount Hua Returns', chapters: 20 }),
			media({ id: 2, english: 'The Hua Sect Chronicle' })
		];
		const rows = cat.searchable(10_000).filter((r) => r.id === tog || r.id === hua);
		const r = await cat.searchSeries(rows, NOW);
		expect(r).toEqual({ linked: 1, offered: 1 });
		expect(linkRow(tog)).toMatchObject({ anilist_id: 85143, mal_id: 122663, via: 'exact' });
		const queue = cat.linkQueue(false);
		expect(queue.map((q) => q.seriesId)).toEqual([hua]);
		expect(queue[0].candidates.map((c) => c.anilistId)).toEqual([1, 2]);
		expect(queue[0].candidates[1].why).toContain('SHARES HUA · SECT');
		expect(cat.linkQueueCount(false)).toBe(1);
		// Both titles went in one request.
		expect(asked).toEqual(['search']);
	});

	it('asks for a comic’s formats for a comic and a novel’s for a novel: TBATE is both', async () => {
		const tog = idOf('Tower of God');
		const novel = idOf('Mushoku Tensei');
		const both = [
			media({ id: 1, english: 'Tower of God', format: 'NOVEL' }),
			media({ id: 2, english: 'Tower of God' })
		];
		searches['Tower of God'] = both;
		searches['Mushoku Tensei'] = [
			media({ id: 3, english: 'Mushoku Tensei' }),
			media({ id: 4, english: 'Mushoku Tensei', format: 'NOVEL' })
		];
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === tog || r.id === novel),
			NOW
		);
		expect(formatsAsked.sort()).toEqual(['MANGA,ONE_SHOT', 'NOVEL']);
		expect(linkRow(tog)).toMatchObject({ anilist_id: 2 });
		expect(linkRow(novel)).toMatchObject({ anilist_id: 4 });
	});

	it('cleans a title before searching, and falls back to the part before a subtitle', async () => {
		const tog = idOf('Tower of God');
		db.prepare(`UPDATE series SET title = 'Tower of God: Season 3 (Official)' WHERE id = ?`).run(
			tog
		);
		searches['Tower of God'] = [media({ id: 9, english: 'Tower of God' })];
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === tog),
			NOW
		);
		// Cleaned, the title is equal: a sure link.
		expect(linkRow(tog)).toMatchObject({ anilist_id: 9, via: 'exact' });
		db.prepare(`UPDATE series SET title = 'Tower of God' WHERE id = ?`).run(tog);
	});

	it('keeps a search that found nothing in the review, for SEARCH AGAIN or a link', async () => {
		const frieren = idOf('Sousou no Frieren');
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === frieren),
			NOW
		);
		const [item] = cat.linkQueue(false);
		expect(item).toMatchObject({ seriesId: frieren, found: 0, candidates: [] });
	});

	it('is no error when AniList can’t be reached: the next pass tries', async () => {
		process.env.TSUNDOKU_ANILIST = 'off';
		const r = await cat.refreshLinks({ now: NOW });
		expect(r.unreachable).toBe(true);
		expect(r.searched).toBe(0);
	});
});

describe('an anime', () => {
	it('searches a season drawing no picture before one drawing a picture kept with no key', async () => {
		const pair: [number, number] = [animeSeries('Kept Lantern'), animeSeries('Bare Lantern')];
		try {
			await keptAndBare(pair, () => {
				const rows = cat.searchable(10_000).filter((r) => pair.includes(r.id));
				// Each is searched by its season, against the season's own row.
				expect(rows.every((r) => r.season != null)).toBe(true);
				expect(rows.map((r) => r.id)).toEqual([Math.max(...pair), Math.min(...pair)]);
			});
		} finally {
			pair.forEach(forgetSerie);
		}
	});

	it('is in the pass, and is searched in AniList’s anime catalogue with its own formats', async () => {
		const id = animeSeries('Trigun Stampede');
		try {
			expect(cat.searchable(10_000).some((r) => r.id === id)).toBe(true);
			searches['Trigun Stampede'] = [anime({ id: 155783, english: 'Trigun Stampede' })];
			const r = await cat.searchSeries(
				cat.searchable(10_000).filter((x) => x.id === id),
				NOW
			);
			expect(r).toEqual({ linked: 1, offered: 0 });
			expect(linkRow(id)).toMatchObject({ anilist_id: 155783, via: 'exact', format: 'TV' });
			expect(formatsAsked).toEqual(['TV,TV_SHORT,MOVIE,OVA,ONA,SPECIAL']);
			expect(queriesAsked.some((q) => q.includes('type: ANIME'))).toBe(true);
			expect(queriesAsked.some((q) => q.includes('type: MANGA'))).toBe(false);
		} finally {
			forgetSerie(id);
		}
	});

	it('never takes a manga’s exact title, even when the manga matches better', async () => {
		const id = animeSeries('Ranma ½ (2024)');
		try {
			// AniList holds the manga (MANGA) and the 2024 anime under one title,
			// the manga first and exactly the series' own. Alone, it links nothing
			// at all; beside the anime, the anime is the one.
			// The catalogue answers with the manga though it asked for anime: the
			// client's own rule is the second belt, and it is what this pins.
			leakFormats = true;
			searches['Ranma ½'] = [media({ id: 30023, idMal: 23, english: 'Ranma ½', year: 2024 })];
			db.prepare(`UPDATE series SET title = 'Ranma ½ (2024)' WHERE id = ?`).run(id);
			const row = {
				id,
				title: 'Ranma ½ (2024)',
				alt_titles: '[]',
				source_title: null,
				kind: 'anime' as const,
				query: null
			};
			await cat.searchSeries([row], NOW);
			expect(linkRow(id)).toBeUndefined();
			// The same year on both, so only the kind can decide.
			searches['Ranma ½'] = [
				media({ id: 30023, idMal: 23, english: 'Ranma ½', year: 2024 }),
				anime({ id: 30024, idMal: 23, english: 'Ranma ½', year: 2024 })
			];
			const r = await cat.searchSeries([row], NOW);
			expect(r).toEqual({ linked: 1, offered: 0 });
			expect(linkRow(id)).toMatchObject({ anilist_id: 30024, mal_id: 23, format: 'TV' });
		} finally {
			forgetSerie(id);
		}
	});

	it('SEARCH AGAIN’s UNDO on a season takes back its own search only: searched or queued again since, it takes nothing', async () => {
		const id = animeSeries('Undo Lantern (2024)');
		const row = () =>
			db
				.prepare(
					`SELECT query, searched_at FROM season_link_searches WHERE series_id = ? AND season = 2`
				)
				.get(id);
		const offered = () =>
			db
				.prepare(
					`SELECT anilist_id FROM season_link_candidates WHERE series_id = ? AND season = 2 ORDER BY rank`
				)
				.pluck()
				.all(id);
		try {
			searches['Undo Lantern'] = [anime({ id: 40001, english: 'Undo Lantern' })];
			searches['Undo Lantern Again'] = [anime({ id: 40002, english: 'Undo Lantern Again' })];
			await cat.searchNow(id, 'Undo Lantern', NOW, { season: 2 });
			await cat.searchNow(id, 'Undo Lantern Again', NOW + 1, { season: 2 });
			expect(() => cat.undoSearch(id, undefined, { season: 2 }, { searchedAt: NOW })).toThrow(
				seasons.RELINKED
			);
			expect(offered()).toEqual([40002]);
			process.env.TSUNDOKU_ANILIST = 'off';
			const q = await cat.searchNow(id, 'Undo Lantern Later', NOW + 2, { season: 2 });
			expect(q.outcome).toBe('queued');
			expect(cat.undoSearch(id, undefined, { season: 2 }, { searchedAt: NOW + 1 })).toBe(false);
			expect(row()).toEqual({ query: 'Undo Lantern Later', searched_at: null });
		} finally {
			forgetSerie(id);
		}
	});

	it('a search the user runs offers even one equal result, and links nothing until LINK', async () => {
		const id = animeSeries('Ranma ½ (2024)');
		try {
			searches['Ranma ½'] = [anime({ id: 30024, idMal: 23, english: 'Ranma ½' })];
			const r = await cat.searchNow(id, 'Ranma ½', NOW);
			expect(r).toEqual({ outcome: 'found', found: 1 });
			expect(linkRow(id)).toBeUndefined();
			const item = cat.reviewItem(id, false)!;
			expect(item.candidates.map((c) => c.anilistId)).toEqual([30024]);
			expect(item.candidates[0].rows.map((x) => x.label)).toEqual([
				'FORMAT',
				'SEASON',
				'EPISODES',
				'STATUS'
			]);
			// LINK is the user's press; UNDO of it puts the series back as it was.
			cat.link(id, cat.offered(id, 30024)!, 'review', NOW);
			expect(linkRow(id)).toMatchObject({ anilist_id: 30024, via: 'review' });
			expect(cat.undoLink(id, { anilistId: 30024, linkedAt: NOW })).toBe(true);
			expect(cat.reviewItem(id, false)!.candidates).toHaveLength(1);
		} finally {
			forgetSerie(id);
		}
	});

	it('flags a link to the other kind as wrong, and never unlinks it by itself', () => {
		const id = animeSeries('Ranma ½ (2024)');
		try {
			// A link found live: the manga 30023 on the anime series.
			cat.link(
				id,
				{
					anilistId: 30023,
					malId: 23,
					title: 'Ranma ½',
					alts: [],
					format: 'MANGA',
					country: 'JP',
					year: 1989,
					chapters: 407,
					volumes: null,
					episodes: null,
					season: null,
					seasonYear: null,
					status: 'FINISHED',
					coverUrl: ''
				},
				'exact',
				NOW
			);
			expect(linkRow(id)).toBeDefined();
			expect(cat.linkState(id)?.linked).toMatchObject({
				wrongKind: true,
				coverOnly: false,
				// OPEN and the sheet follow the entry's own kind, not the series':
				// this is the manga 30023, so it opens anilist.co/manga/30023.
				kind: 'manga'
			});
			// A link of its own kind is not flagged.
			cat.link(
				id,
				{
					anilistId: 30024,
					malId: 23,
					title: 'Ranma ½',
					alts: [],
					format: 'TV',
					country: 'JP',
					year: 2024,
					chapters: null,
					volumes: null,
					episodes: 24,
					season: 'FALL',
					seasonYear: 2024,
					status: 'RELEASING',
					coverUrl: ''
				},
				'review',
				NOW
			);
			expect(cat.linkState(id)?.linked).toMatchObject({ wrongKind: false, kind: 'anime' });
		} finally {
			forgetSerie(id);
		}
	});

	it('resolves a MAL tracker in its own catalogue: an anime id is not a manga’s', async () => {
		const id = animeSeries('Trigun Stampede');
		try {
			cat.linkFromTracker(db, id, { id: 52093, score: 0 }, NOW);
			entries = [anime({ id: 155783, idMal: 52093, english: 'Trigun Stampede' })];
			expect(await cat.resolveLinks(NOW)).toBe(1);
			expect(linkRow(id)).toMatchObject({ anilist_id: 155783, title: 'Trigun Stampede' });
			expect(queriesAsked.some((q) => q.includes('type: ANIME'))).toBe(true);
		} finally {
			forgetSerie(id);
		}
	});

	it('resolves the same MAL id in each catalogue, never across them', async () => {
		const manga = idOf('Tower of God');
		const show = animeSeries('Ranma ½ (2024)');
		try {
			cat.linkFromTracker(db, manga, { id: 23, score: 0 }, NOW);
			cat.linkFromTracker(db, show, { id: 23, score: 0 }, NOW);
			entries = [
				media({ id: 30023, idMal: 23, english: 'Ranma ½' }),
				anime({ id: 30024, idMal: 23, english: 'Ranma ½' })
			];
			expect(await cat.resolveLinks(NOW)).toBe(2);
			expect(linkRow(manga)).toMatchObject({ anilist_id: 30023, mal_id: 23 });
			expect(linkRow(show)).toMatchObject({ anilist_id: 30024, mal_id: 23 });
		} finally {
			forgetSerie(show);
			cat.unlink(manga, NOW);
			db.prepare(`DELETE FROM link_decisions WHERE series_id = ?`).run(manga);
		}
	});
});

describe('the review', () => {
	const offer = async () => {
		const hua = idOf('Return of the Mount Hua Sect');
		searches['Return of the Mount Hua Sect'] = [
			media({ id: 1, idMal: 11, english: 'Mount Hua Returns' }),
			media({ id: 2, english: 'Another' })
		];
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === hua),
			NOW
		);
		return hua;
	};

	it('LINK takes it out of the queue; UNDO puts it back as it was', async () => {
		const hua = await offer();
		const c = cat.offered(hua, 1)!;
		cat.link(hua, c, 'review', NOW);
		expect(linkRow(hua)).toMatchObject({ anilist_id: 1, mal_id: 11, via: 'review' });
		expect(cat.linkQueue(false)).toEqual([]);
		expect(cat.undoLink(hua, { anilistId: 1, linkedAt: NOW })).toBe(true);
		expect(cat.linkQueue(false)[0].candidates).toHaveLength(2);
	});

	it('UNDO takes back only the link its LINK made: one linked again since stands', async () => {
		const hua = await offer();
		cat.link(hua, cat.offered(hua, 1)!, 'review', NOW);
		const first = { anilistId: 1, linkedAt: NOW };
		// Another tab's LINK, of another entry, then of the first one again.
		cat.link(hua, cat.offered(hua, 2)!, 'review', NOW + 1);
		expect(() => cat.undoLink(hua, first)).toThrow('LINKED OR DECIDED AGAIN SINCE');
		expect(linkRow(hua)).toMatchObject({ anilist_id: 2, linked_at: NOW + 1 });
		cat.link(hua, cat.offered(hua, 1)!, 'review', NOW + 2);
		expect(() => cat.undoLink(hua, first)).toThrow('LINKED OR DECIDED AGAIN SINCE');
		expect(linkRow(hua)).toMatchObject({ anilist_id: 1, linked_at: NOW + 2 });
		// A band drawn before claims were kept posts none: refused too, the safe side.
		expect(() => cat.undoLink(hua, null)).toThrow('LINKED OR DECIDED AGAIN SINCE');
		expect(linkRow(hua)).toMatchObject({ anilist_id: 1 });
		// The last LINK's own claim takes it back.
		expect(cat.undoLink(hua, { anilistId: 1, linkedAt: NOW + 2 })).toBe(true);
		expect(linkRow(hua)).toBeUndefined();
		// Nothing linked is nothing to take back.
		expect(cat.undoLink(hua, { anilistId: 1, linkedAt: NOW + 2 })).toBe(false);
	});

	it('NONE OF THESE doesn’t come back; its UNDO does', async () => {
		const hua = await offer();
		cat.noneOfThese(hua, NOW);
		expect(cat.linkQueueCount(false)).toBe(0);
		expect(cat.undoNone(hua)).toBe(true);
		expect(cat.linkQueueCount(false)).toBe(1);
	});

	it('SKIP sends it to the back', async () => {
		const hua = await offer();
		const frieren = idOf('Sousou no Frieren');
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === frieren),
			NOW
		);
		cat.skip(hua, NOW);
		expect(cat.linkQueue(false).map((q) => q.seriesId)).toEqual([frieren, hua]);
	});

	it('puts a series drawing a picture kept with no key behind one drawing none', async () => {
		const hua = await offer();
		const frieren = idOf('Sousou no Frieren');
		searches['Sousou no Frieren'] = [media({ id: 3, english: 'Frieren Elsewhere' })];
		await cat.searchSeries(
			cat.searchable(10_000).filter((r) => r.id === frieren),
			NOW
		);
		await keptAndBare([hua, frieren], () => {
			const order = cat.linkQueue(false).map((q) => q.seriesId);
			expect(order).toEqual([Math.max(hua, frieren), Math.min(hua, frieren)]);
		});
	});

	it('SEARCH AGAIN leaves the review until the next pass; UNDO puts it back', async () => {
		const hua = await offer();
		const was = cat.queueSearch(hua, 'Hwasan Gwihwan');
		expect(cat.linkQueueCount(false)).toBe(0);
		expect(cat.linkState(hua)).toMatchObject({ linked: null, queued: true });
		cat.unqueueSearch(hua, was);
		expect(cat.linkQueue(false)[0]).toMatchObject({
			seriesId: hua,
			query: 'Return of the Mount Hua Sect'
		});
		expect(cat.linkQueue(false)[0].candidates).toHaveLength(2);
		// Run, the search replaces what it found before.
		cat.queueSearch(hua, 'Hwasan Gwihwan');
		searches['Hwasan Gwihwan'] = [media({ id: 7, english: 'Return of the Blossoming Blade' })];
		await cat.searchSeries(cat.searchable(1), NOW);
		expect(cat.linkQueue(false)[0].candidates.map((c) => c.anilistId)).toEqual([7]);
	});

	describe('SEARCH AGAIN’s UNDO takes back only its own search', () => {
		const queryOf = (id: number) =>
			db.prepare(`SELECT query, searched_at FROM link_searches WHERE series_id = ?`).get(id) as
				{ query: string; searched_at: number | null } | undefined;
		const offeredIds = (id: number) =>
			db
				.prepare(`SELECT anilist_id FROM link_candidates WHERE series_id = ? ORDER BY rank`)
				.pluck()
				.all(id) as number[];
		const twoSearches = async () => {
			const hua = await offer();
			searches['Hwasan'] = [media({ id: 5, english: 'Hwasan One' })];
			searches['Hwasan Again'] = [media({ id: 6, english: 'Hwasan Two' })];
			expect(await cat.searchNow(hua, 'Hwasan', NOW)).toEqual({ outcome: 'found', found: 1 });
			return hua;
		};

		it('another SEARCH AGAIN since: refused, and the newer candidates stand', async () => {
			const hua = await twoSearches();
			await cat.searchNow(hua, 'Hwasan Again', NOW + 1);
			expect(() => cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toThrow(
				seasons.SeasonUndoRefused
			);
			expect(() => cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toThrow(
				seasons.RELINKED
			);
			expect(offeredIds(hua)).toEqual([6]);
			expect(queryOf(hua)).toEqual({ query: 'Hwasan Again', searched_at: NOW + 1 });
			// The newer search's own UNDO puts back what it replaced.
			expect(cat.undoSearch(hua, undefined, {}, { searchedAt: NOW + 1 })).toBe(true);
			expect(offeredIds(hua)).toEqual([5]);
		});

		it('another tab’s queued SEARCH AGAIN since: nothing undone, and the queued search stands', async () => {
			const hua = await twoSearches();
			process.env.TSUNDOKU_ANILIST = 'off';
			const queued = await cat.searchNow(hua, 'Hwasan Later', NOW + 1);
			expect(queued.outcome).toBe('queued');
			expect(cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toBe(false);
			expect(queryOf(hua)).toEqual({ query: 'Hwasan Later', searched_at: null });
		});

		it('the pass’s search since (the row changed, the journal not): refused', async () => {
			const hua = await twoSearches();
			searches['Return of the Mount Hua Sect'] = [media({ id: 8, english: 'Passed' })];
			// The pass's own writer, as a pass hands it a series it searches again.
			const row = db
				.prepare(`SELECT id, title, alt_titles, source_title, kind FROM series WHERE id = ?`)
				.get(hua) as Parameters<typeof cat.searchSeries>[0][number];
			await cat.searchSeries([{ ...row, query: 'Return of the Mount Hua Sect' }], NOW + 1);
			expect(queryOf(hua)?.searched_at).toBe(NOW + 1);
			expect(() => cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toThrow(
				seasons.RELINKED
			);
			expect(offeredIds(hua)).toEqual([8]);
		});

		it('a kind switch’s search since (askCatalogue): refused', async () => {
			const { askCatalogue } = await import('$lib/server/kind-switch');
			const hua = await twoSearches();
			searches['Return of the Mount Hua Sect'] = [media({ id: 9, english: 'Switched' })];
			await new Promise((r) => setTimeout(r, 2));
			await askCatalogue(hua);
			expect(() => cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toThrow(
				seasons.RELINKED
			);
			expect(offeredIds(hua)).toEqual([9]);
		});

		it('a queued SEARCH AGAIN’s UNDO takes back its own query only', async () => {
			const hua = await offer();
			process.env.TSUNDOKU_ANILIST = 'off';
			const mine = await cat.searchNow(hua, 'Hwasan Mine', NOW);
			expect(mine.outcome).toBe('queued');
			const was = mine.outcome === 'queued' ? mine.was : null;
			// Another tab's queued search writes its own query over this one.
			const theirs = await cat.searchNow(hua, 'Hwasan Theirs', NOW + 1);
			expect(() => cat.undoSearch(hua, was, {}, { queued: 'Hwasan Mine' })).toThrow(
				seasons.RELINKED
			);
			expect(queryOf(hua)).toEqual({ query: 'Hwasan Theirs', searched_at: null });
			// Its own UNDO puts back what it found.
			const back = theirs.outcome === 'queued' ? theirs.was : null;
			expect(cat.undoSearch(hua, back, {}, { queued: 'Hwasan Theirs' })).toBe(true);
			expect(queryOf(hua)).toEqual({ query: 'Hwasan Mine', searched_at: null });
		});

		it('through /api/links: the search answers its claim, a post with none is refused, and its own is taken back', async () => {
			const { POST } = await import('../src/routes/api/links/+server');
			const api = async (body: object) => {
				try {
					const r = await POST({
						request: new Request('http://x/api/links', {
							method: 'POST',
							body: JSON.stringify(body)
						}),
						cookies: { get: () => undefined }
					} as never);
					return { status: r.status, body: (await r.json()) as Record<string, unknown> };
				} catch (e) {
					const x = e as { status: number; body: { message: string } };
					if (typeof x?.status !== 'number') throw e;
					return { status: x.status, body: { message: x.body.message } };
				}
			};
			const hua = await offer();
			searches['Hwasan'] = [media({ id: 5, english: 'Hwasan One' })];
			const searched = await api({ series: hua, search: 'Hwasan' });
			expect(searched.status).toBe(200);
			const claim = searched.body.claim as { searchedAt: number };
			expect(claim).toEqual({ searchedAt: queryOf(hua)!.searched_at });
			// Answered beside the search's own answer, which keeps its shape.
			expect(searched.body).toMatchObject({ outcome: 'found', found: 1 });
			for (const none of [undefined, {}, { searchedAt: 1.5 }, { searchedAt: '1' }])
				expect(await api({ series: hua, undo: 'search', claim: none })).toEqual({
					status: 409,
					body: { message: seasons.RELINKED }
				});
			expect(offeredIds(hua)).toEqual([5]);
			expect(await api({ series: hua, undo: 'search', claim })).toEqual({
				status: 200,
				body: { ok: true }
			});
			expect(offeredIds(hua)).toEqual([1, 2]);
			// Nothing left to take back: a 200 that says so.
			expect(await api({ series: hua, undo: 'search', claim })).toEqual({
				status: 200,
				body: { ok: false }
			});
			process.env.TSUNDOKU_ANILIST = 'off';
			const queued = await api({ series: hua, search: '  Hwasan Queued  ' });
			expect(queued.body).toMatchObject({ outcome: 'queued', claim: { queued: 'Hwasan Queued' } });
			expect(
				await api({ series: hua, undo: 'search', was: queued.body.was, claim: queued.body.claim })
			).toEqual({ status: 200, body: { ok: true } });
			expect(queryOf(hua)?.query).toBe('Return of the Mount Hua Sect');
		});

		it('the plain UNDO, found and queued, still puts back what was there', async () => {
			const hua = await twoSearches();
			expect(cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toBe(true);
			expect(offeredIds(hua)).toEqual([1, 2]);
			expect(queryOf(hua)?.query).toBe('Return of the Mount Hua Sect');
			// Taken back, nothing is left to take back.
			expect(cat.undoSearch(hua, undefined, {}, { searchedAt: NOW })).toBe(false);
			process.env.TSUNDOKU_ANILIST = 'off';
			const q = await cat.searchNow(hua, 'Hwasan Queued', NOW + 2);
			expect(
				cat.undoSearch(hua, q.outcome === 'queued' ? q.was : null, {}, { queued: 'Hwasan Queued' })
			).toBe(true);
			expect(queryOf(hua)?.query).toBe('Return of the Mount Hua Sect');
			expect(offeredIds(hua)).toEqual([1, 2]);
		});
	});

	it('a FIND on a series never searched undoes to never searched', () => {
		const frieren = idOf('Sousou no Frieren');
		const was = cat.queueSearch(frieren, 'Frieren');
		expect(was).toBeNull();
		cat.unqueueSearch(frieren, was);
		expect(
			db.prepare(`SELECT 1 FROM link_searches WHERE series_id = ?`).get(frieren)
		).toBeUndefined();
	});

	it('reads a pasted link by its id alone', async () => {
		entries = [media({ id: 171204, idMal: 160388, english: 'I Became the Sword Saint’s Son' })];
		expect((await cat.readPasted({ service: 'mal', id: 160388 }, 'manga')).anilistId).toBe(171204);
		expect((await cat.readPasted({ service: 'anilist', id: 171204 }, 'manga')).malId).toBe(160388);
		await expect(cat.readPasted({ service: 'anilist', id: 5 }, 'manga')).rejects.toThrow();
		expect(asked).toEqual(['ids', 'ids', 'ids']);
	});

	it('reads an anime’s MAL id in AniList’s anime catalogue, never the manga’s', async () => {
		entries = [
			anime({ id: 30024, idMal: 23, english: 'Ranma ½' }),
			media({ id: 30023, idMal: 23, english: 'Ranma ½' })
		];
		const c = await cat.readPasted({ service: 'mal', id: 23 }, 'anime');
		expect(c).toMatchObject({ anilistId: 30024, format: 'TV', episodes: 24, season: 'FALL' });
		expect(queriesAsked[0]).toContain('type: ANIME');
	});
});

describe('Mihon’s MAL tracker', () => {
	const tracked = (title: string) => {
		const id = idOf(title);
		db.prepare(`UPDATE series SET rating = 0 WHERE id = ?`).run(id);
		return id;
	};

	it('links at once, and an unrated series takes the score (out of 10, as the score is)', () => {
		const id = tracked('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 9 }, NOW);
		expect(linkRow(id)).toMatchObject({ mal_id: 122663, via: 'mihon', filled_rating: 9 });
		expect(ratingOf(id)).toBe(9);
		// Found again on the next import: nothing changes.
		cat.linkFromTracker(db, id, { id: 122663, score: 9 }, NOW + 1);
		expect(linkRow(id)).toMatchObject({ linked_at: NOW, filled_rating: 9 });
	});

	it('leaves a rated series’ rating alone', () => {
		const id = idOf('Tower of God');
		db.prepare(`UPDATE series SET rating = 2 WHERE id = ?`).run(id);
		cat.linkFromTracker(db, id, { id: 122663, score: 10 }, NOW);
		expect(ratingOf(id)).toBe(2);
		expect(linkRow(id)).toMatchObject({ filled_rating: null });
	});

	it('never brings back a link the user unlinked, nor replaces one they chose', () => {
		const id = tracked('Tower of God');
		cat.unlink(id, NOW);
		cat.linkFromTracker(db, id, { id: 122663, score: 9 }, NOW);
		expect(linkRow(id)).toBeUndefined();
		db.prepare(`DELETE FROM link_decisions`).run();
		cat.link(
			id,
			{
				anilistId: 9,
				malId: 99,
				title: 'Chosen',
				alts: [],
				format: 'MANGA',
				country: 'KR',
				year: null,
				chapters: null,
				volumes: null,
				episodes: null,
				season: null,
				seasonYear: null,
				status: '',
				coverUrl: ''
			},
			'pasted',
			NOW
		);
		cat.linkFromTracker(db, id, { id: 122663, score: 9 }, NOW);
		expect(linkRow(id)).toMatchObject({ mal_id: 99, via: 'pasted' });
	});

	it('learns the AniList entry and its cover, sending the MAL id only', async () => {
		const id = tracked('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		entries = [media({ id: 85143, idMal: 122663, english: 'Tower of God' })];
		expect(await cat.resolveLinks(NOW)).toBe(1);
		expect(linkRow(id)).toMatchObject({
			anilist_id: 85143,
			title: 'Tower of God',
			cover_url: 'https://s4.anilist.co/cover/85143.jpg',
			resolved_at: NOW
		});
		expect(cat.linkCover(id)).toEqual({
			provider: 'anilist',
			id: 85143,
			url: 'https://s4.anilist.co/cover/85143.jpg'
		});
		expect(cat.linkState(id)?.linked).toMatchObject({
			ids: 'ANILIST 85143 · MAL 122663',
			via: 'mihon',
			resolving: false
		});
	});

	it('drops the old entry’s format when the tracker moves, so the resolve refills it', async () => {
		const id = idOf('Tower of God');
		// A link the tracker made whose resolve left the wrong kind's format:
		// this branch now trusts `format` for the send guard, the MAL list and
		// the wrong-kind flag, so a stale one must not outlive the move.
		db.prepare(
			`INSERT INTO series_links (series_id, mal_id, via, linked_at, resolved_at, format)
			VALUES (?, 1000, 'mihon', ?, ?, 'TV')`
		).run(id, NOW, NOW);
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		expect(linkRow(id)).toMatchObject({
			mal_id: 122663,
			anilist_id: null,
			format: null,
			resolved_at: null
		});
		entries = [media({ id: 85143, idMal: 122663, english: 'Tower of God' })];
		expect(await cat.resolveLinks(NOW)).toBe(1);
		expect(linkRow(id)).toMatchObject({ mal_id: 122663, anilist_id: 85143, format: 'MANGA' });
	});

	it('UNDO right after a link takes back the rating it gave', () => {
		const id = tracked('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 8 }, NOW);
		expect(ratingOf(id)).toBe(8);
		const { anilist_id, linked_at } = linkRow(id) as {
			anilist_id: number | null;
			linked_at: number;
		};
		cat.undoLink(id, { anilistId: anilist_id, linkedAt: linked_at });
		expect(ratingOf(id)).toBe(0);
	});
});

describe('the series screen', () => {
	it('has no LINK row for a doujin', () => {
		const doujin = db.prepare(`SELECT id FROM series WHERE kind = 'doujin' LIMIT 1`).get() as {
			id: number;
		};
		expect(cat.linkState(doujin.id)).toBeNull();
	});

	it('says where the cover comes from', () => {
		const id = idOf('Tower of God');
		db.prepare(`UPDATE series SET cover_key = 'link:anilist:85143' WHERE id = ?`).run(id);
		expect(cat.linkState(id)?.cover.a).toBe('FROM THE ANILIST LINK');
	});
});

/**
 * LINK's line on the review: whether the cover pass LINK starts would draw the
 * link's cover over what is drawn now, by what that pass reads first
 * (covers.ts, `refreshCover`), not by whether anything is drawn.
 */
describe('what LINK says of the cover', () => {
	const site = 'https://covers.example/quiet-harbour.jpg';
	let id = 0;
	let entry = 0;
	beforeEach(() => {
		const root = (
			db.prepare(`SELECT id FROM roots WHERE hidden = 0 LIMIT 1`).get() as { id: number }
		).id;
		id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, in_library) VALUES (?, 'Quiet Harbour', 'manga', ?, 1)`
				)
				.run(root, NOW).lastInsertRowid
		);
		entry = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, file, available) VALUES (?, 1, 'Ch. 1', ?, 'Ch. 1.cbz', 1)`
				)
				.run(id, NOW).lastInsertRowid
		);
	});
	afterEach(() => {
		forgetSerie(id);
		// Ids are handed out again: no file of this series is the next one's.
		rmSync(join(covers, `${id}.webp`), { force: true });
	});

	const item = () => cat.reviewItem(id, false)!;
	const cover = (o: Record<string, string | number | null>) =>
		db
			.prepare(
				`UPDATE series SET ${Object.keys(o)
					.map((k) => `${k} = ?`)
					.join(', ')} WHERE id = ?`
			)
			.run(...Object.values(o), id);

	it('says the link’s cover over a first page drawn in its place', () => {
		cover({ cover_key: `page:${entry}:Ch. 1.cbz`, cover_at: NOW });
		expect(item().hasCover).toBe(true);
		expect(item().coverFromLink).toBe(true);
	});

	/** A file under the id, as a picture kept with no key has. */
	const drawnFile = () => {
		mkdirSync(covers, { recursive: true });
		writeFileSync(join(covers, `${id}.webp`), 'thumb');
	};
	// Kept with no key over a file made under another, as a take-out leaves it.
	const other = `url:https://covers.example/the-show.jpg`;

	it('says the link’s cover over a picture kept with no key, its site inside its week', () => {
		drawnFile();
		cover({
			cover_key: '',
			cover_file_key: other,
			cover_at: NOW,
			cover_url: site,
			cover_failed_at: Date.now() - 3600_000
		});
		expect(item().hasCover).toBe(true);
		expect(item().coverFromLink).toBe(true);
	});

	it('says the cover stays over a picture nobody stamped while its site may answer', () => {
		drawnFile();
		cover({ cover_key: '', cover_at: NOW, cover_url: site, cover_failed_at: null });
		expect(item().coverFromLink).toBe(false);
		// Inside its week too: only its site replaces it.
		cover({ cover_failed_at: Date.now() - 3600_000 });
		expect(item().coverFromLink).toBe(false);
	});

	it('says the link’s cover when the site is due again: it most often fails again', () => {
		drawnFile();
		cover({
			cover_key: '',
			cover_file_key: other,
			cover_at: NOW,
			cover_url: site,
			cover_failed_at: null
		});
		expect(item().coverFromLink).toBe(true);
	});

	it('says the link’s cover when nothing is drawn', () => {
		expect(item().hasCover).toBe(false);
		expect(item().coverFromLink).toBe(true);
	});

	it('says the cover stays when the site’s picture under its address is drawn', () => {
		mkdirSync(covers, { recursive: true });
		writeFileSync(join(covers, `${id}.webp`), 'thumb');
		// Made by a pass: the file was made under the key it wears.
		cover({
			cover_key: `url:${site}`,
			cover_file_key: `url:${site}`,
			cover_at: NOW,
			cover_url: site
		});
		expect(item().coverFromLink).toBe(false);
		// Its file gone, or the site's address changed since, it is made again: the site is asked, then the link.
		rmSync(join(covers, `${id}.webp`));
		expect(item().coverFromLink).toBe(true);
		writeFileSync(join(covers, `${id}.webp`), 'thumb');
		cover({ cover_url: 'https://covers.example/moved.jpg' });
		expect(item().coverFromLink).toBe(true);
	});

	it('says the link’s cover over the site’s key on a file made under another', () => {
		mkdirSync(covers, { recursive: true });
		writeFileSync(join(covers, `${id}.webp`), 'thumb');
		// What a move that copies a key without its file leaves: the pass makes it again.
		cover({
			cover_key: `url:${site}`,
			cover_file_key: `page:${entry}:Ch. 1.cbz`,
			cover_at: NOW,
			cover_url: site
		});
		expect(item().coverFromLink).toBe(true);
	});

	it('says the cover stays when a page of the series is chosen, even one not drawn yet', () => {
		cover({ cover_entry: entry, cover_page: 0, cover_key: '', cover_at: null });
		expect(item().coverFromLink).toBe(false);
	});
});

describe('a novel AniList lacks', () => {
	beforeEach(() => {
		cat.setAnilistFetch(fake);
		for (const t of ['series_links', 'link_searches', 'link_candidates', 'link_decisions'])
			db.prepare(`DELETE FROM ${t}`).run();
	});

	it('is offered its comic’s entry, never linked to it by itself, and says it’s cover only', async () => {
		const novel = idOf('Mushoku Tensei');
		searches['Mushoku Tensei'] = [media({ id: 21, english: 'Mushoku Tensei', format: 'MANGA' })];
		const r = await cat.searchSeries(
			cat.searchable(10_000).filter((x) => x.id === novel),
			NOW
		);
		// An equal title, but a comic: offered, not linked.
		expect(r).toEqual({ linked: 0, offered: 1 });
		expect(formatsAsked).toEqual(['NOVEL', 'MANGA,ONE_SHOT']);
		const [item] = cat.linkQueue(false).filter((q) => q.seriesId === novel);
		expect(item.candidates[0].why).toMatch(/^A COMIC · COVER ONLY, NEVER TRACKED/);
		cat.link(novel, cat.offered(novel, 21)!, 'review', NOW);
		expect(cat.linkState(novel)?.linked).toMatchObject({ coverOnly: true });
		expect(linkRow(novel)).toMatchObject({ format: 'MANGA' });
	});
});

describe('the season a field names', () => {
	it('reads absent or empty as no season, never season 0, which is a real one', async () => {
		const { seasonNamed } = await import('$lib/library/catalogue');
		// What `FormData.get` and `URLSearchParams.get` give for a missing field.
		expect(seasonNamed(null)).toBeUndefined();
		expect(seasonNamed('')).toBeUndefined();
		expect(seasonNamed(undefined)).toBeUndefined();
		expect(seasonNamed('0')).toBe(0);
		expect(seasonNamed('2')).toBe(2);
		expect(seasonNamed('1.5')).toBeUndefined();
		expect(seasonNamed('two')).toBeUndefined();
	});
});

describe('UNDO on UNLINK’s band', () => {
	const row = (id: number) =>
		db.prepare(`SELECT * FROM series_links WHERE series_id = ?`).get(id) as
			Record<string, unknown> | undefined;
	const decisionOf = (id: number) =>
		db.prepare(`SELECT decision, at FROM link_decisions WHERE series_id = ?`).get(id);
	const undo = (facts: unknown, id: number) => {
		// Through the band's own post: the facts as JSON, read back field by field.
		const parsed = cat.parseUnlinkFacts(JSON.stringify(facts), id);
		expect(parsed).not.toBeNull();
		return () => cat.undoUnlink(parsed!);
	};
	const candidate = (
		anilistId: number,
		o: { mal?: number; episodes?: number; title?: string } = {}
	) => ({
		anilistId,
		malId: o.mal ?? null,
		title: o.title ?? `Entry ${anilistId}`,
		alts: [] as string[],
		format: 'TV',
		country: 'JP',
		year: 2018,
		chapters: null,
		volumes: null,
		episodes: o.episodes ?? 12,
		season: 'FALL',
		seasonYear: 2018,
		status: 'FINISHED',
		coverUrl: ''
	});

	it('puts a comic’s link back with every column, and its decision goes with it', () => {
		const id = idOf('Tower of God');
		db.prepare(`UPDATE series SET rating = 0 WHERE id = ?`).run(id);
		cat.linkFromTracker(db, id, { id: 122663, score: 9 }, NOW);
		db.prepare(
			`UPDATE series_links SET anilist_id = 85143, title = 'Tower of God', cover_url = 'https://x/1.jpg', resolved_at = ?, format = 'MANHWA' WHERE series_id = ?`
		).run(NOW + 5, id);
		const before = row(id);
		const facts = cat.unlink(id, NOW + 10);
		expect(row(id)).toBeUndefined();
		expect(decisionOf(id)).toEqual({ decision: 'unlinked', at: NOW + 10 });
		expect(facts).toMatchObject({ seriesId: id, title: 'Tower of God', season: null });
		expect(undo(facts, id)()).toBe('undone');
		expect(row(id)).toEqual(before);
		// No 'unlinked' decision left: the series is linked again, for the pass too.
		expect(decisionOf(id)).toBeUndefined();
		expect(cat.linkState(id)?.linked).toMatchObject({ anilistId: 85143 });
		// The second UNDO of the same facts finds the row back, and says so.
		expect(undo(facts, id)).toThrow('ALREADY UNDONE');
		expect(row(id)).toEqual(before);
	});

	it('puts back the decision the UNLINK replaced, never one of its own', () => {
		const id = idOf('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		// A stale NONE OF THESE from before the link, which a link from Mihon leaves.
		db.prepare(`INSERT INTO link_decisions (series_id, decision, at) VALUES (?, 'none', ?)`).run(
			id,
			NOW - 1
		);
		const facts = cat.unlink(id, NOW + 10);
		undo(facts, id)();
		expect(decisionOf(id)).toEqual({ decision: 'none', at: NOW - 1 });
	});

	it('refuses after something else linked the series, or decided it, and changes nothing', () => {
		const id = idOf('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		const facts = cat.unlink(id, NOW + 10);
		// Linked again meanwhile, by FIND: the newer link stays.
		cat.link(
			id,
			{ ...candidate(9), format: 'MANHWA', country: 'KR', episodes: null },
			'review',
			NOW + 20
		);
		const newer = row(id);
		expect(undo(facts, id)).toThrow('LINKED OR DECIDED AGAIN SINCE');
		expect(row(id)).toEqual(newer);
		// Decided meanwhile: UNLINK, then NONE OF THESE, and the UNDO of the first.
		db.prepare(`DELETE FROM series_links WHERE series_id = ?`).run(id);
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		const again = cat.unlink(id, NOW + 30);
		cat.noneOfThese(id, NOW + 40);
		expect(undo(again, id)).toThrow('LINKED OR DECIDED AGAIN SINCE');
		expect(row(id)).toBeUndefined();
		expect(decisionOf(id)).toEqual({ decision: 'none', at: NOW + 40 });
	});

	it('reads a posted band only as this series’ UNLINK could have written it', () => {
		const id = idOf('Tower of God');
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		const facts = cat.unlink(id, NOW + 10);
		const raw = JSON.stringify(facts);
		// Its own output reads back unchanged.
		expect(cat.parseUnlinkFacts(raw, id)).toEqual(facts);
		expect(cat.parseUnlinkFacts(JSON.stringify(cat.parseUnlinkFacts(raw, id)), id)).toEqual(facts);
		// Another series' band, junk, a word the table refuses, a part 3.
		expect(cat.parseUnlinkFacts(raw, idOf('Lookism'))).toBeNull();
		expect(cat.parseUnlinkFacts('{', id)).toBeNull();
		expect(
			cat.parseUnlinkFacts(JSON.stringify({ ...facts, link: { ...facts.link, via: 'x' } }), id)
		).toBeNull();
		expect(
			cat.parseUnlinkFacts(
				JSON.stringify({ ...facts, parts: [{ season: 1, part: 3, link: null, decision: null }] }),
				id
			)
		).toBeNull();
		expect(row(id)).toBeUndefined();
	});

	it('a band drawn before migration 74 still undoes, and its mirror is not put back', () => {
		const id = animeSeries('Undo Pending Band');
		try {
			expect(
				seasons.linkSeason(id, 1, 1, candidate(211, { mal: 611, episodes: 12 }), 'review', NOW)
			).toBe(true);
			const facts = cat.unlink(id, NOW + 10, 1);
			// What the page held from before the upgrade: the same facts, and the
			// `mirror` the old UNLINK copied out of `series_links`.
			const old = {
				...facts,
				mirror: {
					anilist_id: 211,
					mal_id: 611,
					via: 'review',
					title: 'T',
					cover_url: '',
					linked_at: NOW,
					resolved_at: NOW,
					filled_rating: null,
					score: 8,
					format: 'TV',
					country: null,
					year: null
				}
			};
			expect(undo(old, id)()).toBe('undone');
			expect(seasons.seasonLinks(id).map((l) => [l.season, l.anilistId])).toEqual([[1, 211]]);
			expect(row(id)).toBeUndefined();
			// A garbled one is no reason to refuse: the field is simply not read.
			const again = cat.unlink(id, NOW + 20, 1);
			expect(undo({ ...again, mirror: { via: 'nonsense' } }, id)()).toBe('undone');
			expect(row(id)).toBeUndefined();
		} finally {
			db.prepare(`DELETE FROM season_link_decisions WHERE series_id = ?`).run(id);
			db.prepare(`DELETE FROM series_season_links WHERE series_id = ?`).run(id);
			forgetSerie(id);
		}
	});

	it('an anime: a season’s two parts come back, and the other season stays', () => {
		const id = animeSeries('Undo Two Parts');
		const ep = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, episode_number) VALUES (?, ?, ?, ?, ?, ?)`
		);
		let position = 0;
		for (let n = 1; n <= 23; n++) ep.run(id, ++position, `Episode ${n}`, NOW, 1, n);
		for (let n = 1; n <= 3; n++) ep.run(id, ++position, `Episode ${n}`, NOW, 2, n);
		const parts = () =>
			db
				.prepare(`SELECT * FROM series_season_links WHERE series_id = ? ORDER BY season, part`)
				.all(id);
		try {
			expect(
				seasons.linkSeason(id, 1, 1, candidate(201, { mal: 601, episodes: 12 }), 'review', NOW)
			).toBe(true);
			expect(
				seasons.linkSeason(id, 1, 2, candidate(202, { mal: 602, episodes: 11 }), 'relations', NOW)
			).toBe(true);
			expect(seasons.linkSeason(id, 2, 1, candidate(203, { episodes: 3 }), 'pasted', NOW)).toBe(
				true
			);
			db.prepare(
				`UPDATE series_season_links SET score = 7 WHERE series_id = ? AND season = 1 AND part = 2`
			).run(id);
			const before = { parts: parts(), row: row(id) };
			expect(before.row).toBeUndefined();
			const facts = cat.unlink(id, NOW + 10, 1);
			expect(facts.season).toBe(1);
			expect(facts.parts.map((p) => [p.season, p.part])).toEqual([
				[1, 1],
				[1, 2]
			]);
			// Season 2 is left alone; season 1 went with both its parts.
			expect((parts() as { season: number }[]).map((p) => p.season)).toEqual([2]);
			expect(row(id)).toBeUndefined();
			expect(undo(facts, id)()).toBe('undone');
			expect({ parts: parts(), row: row(id) }).toEqual(before);
			expect(
				db.prepare(`SELECT COUNT(*) AS n FROM season_link_decisions WHERE series_id = ?`).get(id)
			).toEqual({ n: 0 });
			expect(undo(facts, id)).toThrow('ALREADY UNDONE');

			// The sibling season: UNLINK season 2 alone, and UNDO it; season 1 never moves.
			const two = cat.unlink(id, NOW + 20, 2);
			expect(two.parts.map((p) => [p.season, p.part])).toEqual([[2, 1]]);
			undo(two, id)();
			expect({ parts: parts(), row: row(id) }).toEqual(before);

			// A part linked again meanwhile refuses the whole UNDO: part 1 stays gone too.
			const three = cat.unlink(id, NOW + 30, 1);
			expect(
				seasons.linkSeason(id, 1, 2, candidate(209, { episodes: 11 }), 'pasted', NOW + 40)
			).toBe(true);
			expect(undo(three, id)).toThrow('LINKED OR DECIDED AGAIN SINCE');
			expect(
				(parts() as { season: number; part: number; anilist_id: number }[]).map((p) => [
					p.season,
					p.part,
					p.anilist_id
				])
			).toEqual([
				[1, 2, 209],
				[2, 1, 203]
			]);
		} finally {
			for (const t of ['series_season_links', 'season_link_decisions', 'entries'])
				db.prepare(`DELETE FROM ${t} WHERE series_id = ?`).run(id);
			forgetSerie(id);
		}
	});

	it('an anime: a part the UNLINK found with no link, linked since, refuses the whole UNDO', () => {
		// The review's own UNLINK names no season: every season goes, a part
		// with only NONE OF THESE included. Linking that part afterwards is a
		// newer act the UNDO must not lay a stale decision over.
		const id = animeSeries('Undo Unlinked Part');
		const ep = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, episode_number) VALUES (?, ?, ?, ?, ?, ?)`
		);
		let position = 0;
		for (let n = 1; n <= 12; n++) ep.run(id, ++position, `Episode ${n}`, NOW, 1, n);
		for (let n = 1; n <= 3; n++) ep.run(id, ++position, `Episode ${n}`, NOW, 2, n);
		const partsOf = () =>
			db
				.prepare(
					`SELECT season, part, anilist_id FROM series_season_links WHERE series_id = ? ORDER BY season, part`
				)
				.all(id);
		const decisionsOf = () =>
			db
				.prepare(
					`SELECT season, part, decision, at FROM season_link_decisions WHERE series_id = ? ORDER BY season, part`
				)
				.all(id);
		try {
			expect(seasons.linkSeason(id, 1, 1, candidate(301, { episodes: 12 }), 'review', NOW)).toBe(
				true
			);
			seasons.noneOfSeason(id, 2, 1, NOW + 1);
			const facts = cat.unlink(id, NOW + 10);
			expect(facts.parts.map((p) => [p.season, p.part, !!p.link])).toEqual([
				[1, 1, true],
				[2, 1, false]
			]);
			expect(
				seasons.linkSeason(id, 2, 1, candidate(302, { episodes: 3 }), 'pasted', NOW + 20)
			).toBe(true);
			const linked = partsOf();
			const decided = decisionsOf();
			expect(linked).toEqual([{ season: 2, part: 1, anilist_id: 302 }]);
			expect(undo(facts, id)).toThrow('LINKED OR DECIDED AGAIN SINCE');
			// Nothing changed: S2 keeps its new link and no NONE OF THESE beside
			// it, and S1 stays unlinked.
			expect(partsOf()).toEqual(linked);
			expect(decisionsOf()).toEqual(decided);
			expect(decisionsOf()).not.toContainEqual(
				expect.objectContaining({ season: 2, decision: 'none' })
			);
		} finally {
			for (const t of ['series_season_links', 'season_link_decisions', 'entries'])
				db.prepare(`DELETE FROM ${t} WHERE series_id = ?`).run(id);
			db.prepare(`DELETE FROM series_links WHERE series_id = ?`).run(id);
			forgetSerie(id);
		}
	});
});

describe('a comic’s link keeps its country and start year (migration 70)', () => {
	const cols = (id: number) =>
		db.prepare(`SELECT country, year FROM series_links WHERE series_id = ?`).get(id);

	it('is written where a link is made: FIND, the review, a paste', () => {
		const id = idOf('Tower of God');
		cat.link(
			id,
			cat.toCandidate(media({ id: 85143, idMal: 122663, english: 'Tower of God', year: 2010 })),
			'review',
			NOW
		);
		expect(cols(id)).toEqual({ country: 'KR', year: 2010 });
		expect(cat.linkState(id)?.linked).toMatchObject({ country: 'KR', year: 2010 });
		// CHANGE to another entry takes the other entry's.
		cat.link(
			id,
			cat.toCandidate(media({ id: 9, english: 'Other', country: 'CN', year: 2019 })),
			'pasted',
			NOW
		);
		expect(cols(id)).toEqual({ country: 'CN', year: 2019 });
	});

	it('is asked on the next pass for a link made before the migration, once, and never for an anime’s season link', async () => {
		const id = idOf('Tower of God');
		const lost = idOf('Lookism');
		// Two links as migration 70 found them: resolved, their format known, no country.
		const before = db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, title, linked_at, resolved_at, format)
			VALUES (?, ?, NULL, 'review', ?, ?, ?, 'MANGA')`
		);
		before.run(id, 85143, 'Tower of God', NOW, NOW);
		before.run(lost, 404404, 'Gone from AniList', NOW, NOW);
		expect(cat.linkState(id)?.linked).toMatchObject({ country: null, year: null });
		asked.length = 0;
		// AniList's title and cover have moved on since: a backfill takes neither.
		entries = [media({ id: 85143, english: 'Tower of God (Renamed)', year: 2010 })];
		expect(await cat.resolveLinks(NOW + 1)).toBe(1);
		expect(cols(id)).toEqual({ country: 'KR', year: 2010 });
		expect(linkRow(id)).toMatchObject({
			title: 'Tower of God',
			cover_url: '',
			resolved_at: NOW,
			format: 'MANGA'
		});
		// An entry AniList no longer has is asked once: '' says it was.
		expect(cols(lost)).toEqual({ country: '', year: null });
		expect(asked.length).toBeGreaterThan(0);
		asked.length = 0;
		expect(await cat.resolveLinks(NOW + 2)).toBe(0);
		expect(asked).toEqual([]);

		// An anime's season link is not a comic's link: never asked.
		const show = animeSeries('Season Link Only');
		try {
			expect(
				seasons.linkSeason(
					show,
					1,
					1,
					cat.toCandidate(anime({ id: 5114, english: 'Season Link Only' })),
					'review',
					NOW
				)
			).toBe(true);
			expect(cols(show)).toBeUndefined();
			asked.length = 0;
			expect(await cat.resolveLinks(NOW + 3)).toBe(0);
			expect(asked).toEqual([]);
		} finally {
			db.prepare(`DELETE FROM series_season_links WHERE series_id = ?`).run(show);
			forgetSerie(show);
		}
	});

	it('goes when Mihon’s tracker moves to another entry, and the resolve asks the new one', async () => {
		const id = idOf('Tower of God');
		db.prepare(
			`INSERT INTO series_links (series_id, mal_id, via, linked_at, resolved_at, format, country, year)
			VALUES (?, 1000, 'mihon', ?, ?, 'MANGA', 'JP', 1999)`
		).run(id, NOW, NOW);
		cat.linkFromTracker(db, id, { id: 122663, score: 0 }, NOW);
		expect(cols(id)).toEqual({ country: null, year: null });
		entries = [media({ id: 85143, idMal: 122663, english: 'Tower of God', year: 2010 })];
		expect(await cat.resolveLinks(NOW)).toBe(1);
		expect(cols(id)).toEqual({ country: 'KR', year: 2010 });
	});

	it('comes back with UNLINK’s UNDO', () => {
		const id = idOf('Tower of God');
		cat.link(
			id,
			cat.toCandidate(media({ id: 85143, english: 'Tower of God', year: 2010 })),
			'review',
			NOW
		);
		const facts = cat.unlink(id, NOW + 1);
		cat.undoUnlink(cat.parseUnlinkFacts(JSON.stringify(facts), id)!);
		expect(cols(id)).toEqual({ country: 'KR', year: 2010 });
	});
});

describe('a 429 from AniList', () => {
	/** A stand-in that answers the first ask with a 429 saying `after`, then answers. */
	const limited = (after: string) => {
		const calls: { q: string; at: number }[] = [];
		cat.setAnilistFetch(async (_input, init) => {
			const q = (JSON.parse(String(init?.body)) as { query: string }).query;
			calls.push({ q, at: Date.now() - NOW });
			if (calls.length === 1)
				return new Response('', { status: 429, headers: { 'retry-after': after } });
			return Response.json({ data: { q } });
		});
		return calls;
	};
	/** A stand-in that answers each ask with the next of `answers`, then answers. */
	const answering = (answers: Response[]) => {
		const calls: { q: string; at: number }[] = [];
		cat.setAnilistFetch(async (_input, init) => {
			const q = (JSON.parse(String(init?.body)) as { query: string }).query;
			calls.push({ q, at: Date.now() - NOW });
			return answers.shift() ?? Response.json({ data: { q } });
		});
		return calls;
	};
	const limit = (after: string) =>
		new Response('', { status: 429, headers: { 'retry-after': after } });
	const DAY_MS = 86_400_000;
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW }));
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('waits as long as it says, asks again, and the next call waits behind it', async () => {
		const calls = limited('5');
		const a = cat.anilistPublic('{ a }');
		const b = cat.anilistPublic('{ b }');
		await vi.advanceTimersByTimeAsync(4_999);
		expect(calls).toEqual([{ q: '{ a }', at: 0 }]);
		await vi.advanceTimersByTimeAsync(1);
		expect(await a).toEqual({ q: '{ a }' });
		expect(await b).toEqual({ q: '{ b }' });
		expect(calls).toEqual([
			{ q: '{ a }', at: 0 },
			{ q: '{ a }', at: 5_000 },
			{ q: '{ b }', at: 5_000 }
		]);
	});

	it('reads a date as well as seconds, and waits until it', async () => {
		const calls = limited(new Date(NOW + 8_000).toUTCString());
		const a = cat.anilistPublic('{ a }');
		await vi.advanceTimersByTimeAsync(7_999);
		expect(calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(await a).toEqual({ q: '{ a }' });
		expect(calls[1]).toEqual({ q: '{ a }', at: 8_000 });
	});

	it('past the cap, answers unreachable at once, and asks nothing more until then', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const calls = limited('3600');
		// Settles with no clock moved: nothing was waited out.
		await expect(cat.anilistPublic('{ a }')).rejects.toBeInstanceOf(cat.Unreachable);
		await expect(cat.anilistPublic('{ b }')).rejects.toBeInstanceOf(cat.Unreachable);
		expect(calls).toEqual([{ q: '{ a }', at: 0 }]);
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(await cat.anilistPublic('{ c }')).toEqual({ q: '{ c }' });
		expect(calls).toEqual([
			{ q: '{ a }', at: 0 },
			{ q: '{ c }', at: 3_600_000 }
		]);
		// An hour is the bound itself: the window was set once, and said once.
		expect(log).toHaveBeenCalledTimes(1);
	});

	it('asked for a day, or a date a month ahead, stays quiet an hour at most; then one request asks for every call', async () => {
		expect(cat.ANILIST_QUIET_MAX_MS).toBe(3_600_000);
		const HOUR = cat.ANILIST_QUIET_MAX_MS;
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		for (const after of ['86400', () => new Date(Date.now() + 30 * DAY_MS).toUTCString()]) {
			const t0 = Date.now() - NOW;
			const asked = typeof after === 'string' ? after : after();
			log.mockClear();
			const calls = answering([limit(asked), limit('86400')]);
			// Unreachable at once, with no clock moved, and said once.
			await expect(cat.anilistPublic('{ a }')).rejects.toBeInstanceOf(cat.Unreachable);
			expect(log, asked).toHaveBeenCalledTimes(1);
			// Every call until the bound is unreachable and unasked, and says nothing.
			await vi.advanceTimersByTimeAsync(HOUR - 1);
			await expect(cat.anilistPublic('{ b }')).rejects.toBeInstanceOf(cat.Unreachable);
			expect(calls, asked).toEqual([{ q: '{ a }', at: t0 }]);
			expect(log, asked).toHaveBeenCalledTimes(1);
			// At the bound, two calls made together make one request; it is
			// answered with another day's 429, so both are unreachable, and a
			// second line is said.
			await vi.advanceTimersByTimeAsync(1);
			const c = cat.anilistPublic('{ c }');
			const d = cat.anilistPublic('{ d }');
			await expect(c).rejects.toBeInstanceOf(cat.Unreachable);
			await expect(d).rejects.toBeInstanceOf(cat.Unreachable);
			expect(calls, asked).toEqual([
				{ q: '{ a }', at: t0 },
				{ q: '{ c }', at: t0 + HOUR }
			]);
			expect(log, asked).toHaveBeenCalledTimes(2);
			// At the next bound the request is answered, and so are both calls.
			await vi.advanceTimersByTimeAsync(HOUR);
			const e = cat.anilistPublic('{ e }');
			const f = cat.anilistPublic('{ f }');
			expect(await e).toEqual({ q: '{ e }' });
			expect(await f).toEqual({ q: '{ f }' });
			expect(calls.slice(2), asked).toEqual([
				{ q: '{ e }', at: t0 + 2 * HOUR },
				{ q: '{ f }', at: t0 + 2 * HOUR }
			]);
			expect(log, asked).toHaveBeenCalledTimes(2);
		}
	});

	it('says one line when it goes quiet: what AniList asked for and when it is asked again, and no query or token', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		answering([limit('86400')]);
		await expect(cat.anilistAs('secret-token', '{ Viewer { id } }')).rejects.toBeInstanceOf(
			cat.Unreachable
		);
		expect(log).toHaveBeenCalledTimes(1);
		const line = log.mock.calls[0].join(' ');
		expect(line).toMatch(/^tsundoku: AniList: /);
		expect(line).toContain('86400 s');
		expect(line).toContain(new Date(NOW + cat.ANILIST_QUIET_MAX_MS).toISOString());
		expect(line).not.toContain('secret-token');
		expect(line).not.toContain('Viewer');
	});

	it('waits out a date that does not exist as no date at all: the default minute', async () => {
		// 31 Feb 2027, which Date.parse rolls to 3 March: about 160 days ahead.
		const calls = limited('Sun, 31 Feb 2027 00:00:00 GMT');
		const a = cat.anilistPublic('{ a }');
		await vi.advanceTimersByTimeAsync(59_999);
		expect(calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(await a).toEqual({ q: '{ a }' });
		expect(calls[1]).toEqual({ q: '{ a }', at: 60_000 });
	});
});
