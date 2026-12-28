import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candidate } from '$lib/library/catalogue';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
delete process.env.TMDB_API_RC_TOKEN;

const { getDb } = await import('$lib/server/db');
const cat = await import('$lib/server/catalogue');
const seasons = await import('$lib/server/season-links');
const { fillLoop } = await import('$lib/server/relations-fill');
const films = await import('$lib/server/tmdb-links');
const { setTmdbFetch } = await import('$lib/server/tmdb');
const { mergeSeasons, ungroupSeasons } = await import('$lib/server/books');
const { createWork } = await import('$lib/server/works');
const lib = await import('$lib/server/library');
const { setSetting } = await import('$lib/server/settings');
const { SORTS, parseSort } = await import('$lib/library/labels');
const { anilistScoreWords, PUBLIC_STALE_MS } = await import('$lib/library/catalogue');
const { tmdbScoreWords } = await import('$lib/library/tmdb');
const { NO_FILTERS } = await import('$lib/library/filters');
import type { Kind } from '$lib/library/types';

/**
 * What everyone gives an entry (doc/RATINGS.md): AniList's and TMDB's public scores,
 * kept beside the link, asked again after a week, drawn in each catalogue's own words
 * and never mixed with the reader's rating. No network: both catalogues are stand-ins.
 */

const db = getDb();
const NOW = Date.UTC(2026, 10, 14);
const DAY = 24 * 3600_000;

/** What the stand-in AniList gives each entry: its average and its mean. */
let world: Record<number, { score: number | null; mean: number | null; format?: string }> = {};
let asked: number[][] = [];
let down = false;
const anilist = (async (_url: unknown, init: RequestInit) => {
	const { query, variables } = JSON.parse(String(init.body)) as {
		query: string;
		variables: { ids?: number[] };
	};
	if (!variables.ids)
		return new Response(JSON.stringify({ data: {} }), {
			headers: { 'content-type': 'application/json' }
		});
	asked.push(variables.ids);
	if (down) return new Response('{}', { status: 503 });
	const byMal = query.includes('idMal_in');
	const media = variables.ids
		.map((n) => (byMal ? n - 5000 : n))
		.filter((id) => world[id])
		.map((id) => ({
			id,
			idMal: id + 5000,
			format: world[id].format ?? 'MANGA',
			countryOfOrigin: 'JP',
			status: 'FINISHED',
			title: { english: `Entry ${id}`, romaji: null, native: null },
			averageScore: world[id].score,
			meanScore: world[id].mean
		}));
	return new Response(JSON.stringify({ data: { Page: { media } } }), {
		headers: { 'content-type': 'application/json' }
	});
}) as typeof fetch;

/** What the stand-in TMDB gives each entry: its average and its votes. */
let votes: Record<number, [number, number] | null> = {};
let filmsAsked: number[] = [];
let filmsDown = false;
const tmdb = (async (url: URL) => {
	const id = Number(/\/(?:movie|tv)\/(\d+)$/.exec(url.pathname)?.[1] ?? 0);
	if (!id) return new Response(JSON.stringify({ results: [] }));
	filmsAsked.push(id);
	if (filmsDown) return new Response('{}', { status: 500 });
	if (!(id in votes)) return new Response('{}', { status: 404 });
	const v = votes[id];
	return new Response(
		JSON.stringify({
			id,
			title: `Film ${id}`,
			release_date: '2020-01-01',
			...(v ? { vote_average: v[0], vote_count: v[1] } : { vote_average: 0, vote_count: 0 })
		})
	);
}) as unknown as typeof fetch;

beforeEach(() => {
	db.exec(`DELETE FROM season_merges; DELETE FROM works; DELETE FROM series; DELETE FROM roots;
		INSERT INTO roots (id, name, path, hidden) VALUES (1, 'R', '/r', 0)`);
	process.env.TMDB_API_KEY = 'k';
	delete process.env.TSUNDOKU_ANILIST;
	world = {};
	votes = {};
	asked = [];
	filmsAsked = [];
	down = filmsDown = false;
	cat.setAnilistFetch(anilist);
	setTmdbFetch(tmdb);
});
afterEach(() => {
	cat.setAnilistFetch(null);
	setTmdbFetch(null);
	delete process.env.TMDB_API_KEY;
});

let serial = 0;
const add = (title: string, kind: Kind = 'manga', hidden = 0) => {
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, hidden, public, in_library, origin_key, indexed_at)
				VALUES (1, ?, ?, ?, ?, 1, 1, ?, 1)`
			)
			.run(title, kind, NOW + ++serial, hidden, `k:${serial}`).lastInsertRowid
	);
	db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, season, episode_number) VALUES (?, 1, 'One', 1, ?, 1)`
	).run(id, kind === 'anime' ? 1 : null);
	return id;
};
const candidate = (anilistId: number, over: Partial<Candidate> = {}): Candidate => ({
	anilistId,
	malId: anilistId + 5000,
	title: `Entry ${anilistId}`,
	alts: [],
	format: 'MANGA',
	country: 'JP',
	year: 2020,
	chapters: null,
	volumes: null,
	episodes: 12,
	season: null,
	seasonYear: null,
	status: 'FINISHED',
	coverUrl: '',
	publicScore: 84,
	publicMean: 85,
	...over
});
type Kept = { score: number | null; mean: number | null; at: number | null };
const kept = (id: number, table = 'series_links', season?: number) =>
	db
		.prepare(
			`SELECT public_score AS score, public_mean AS mean, public_at AS at FROM ${table}
			WHERE series_id = ?${season === undefined ? '' : ` AND season = ${season}`}`
		)
		.get(id) as Kept | undefined;
const film = (id: number) =>
	db
		.prepare(
			`SELECT public_score AS score, public_votes AS votes, public_at AS at FROM series_tmdb_links WHERE series_id = ?`
		)
		.get(id) as { score: number | null; votes: number | null; at: number | null } | undefined;
const order = (dir: 'asc' | 'desc', reveal = false) =>
	lib.listSeries({ reveal, sort: 'public', dir }).map((c) => c.title);

describe('the words', () => {
	it('each scale is its own, with its source named, and none is nothing at all', () => {
		expect(anilistScoreWords(84, 80)).toBe('ANILIST 84%');
		expect(anilistScoreWords(null, 71)).toBe('ANILIST 71%');
		expect(anilistScoreWords(null, null)).toBe('');
		expect(tmdbScoreWords({ score: 7.812, votes: 12_345 })).toBe('TMDB 7.8 · 12K VOTES');
		expect(tmdbScoreWords({ score: 8, votes: 1_290 })).toBe('TMDB 8.0 · 1.2K VOTES');
		expect(tmdbScoreWords({ score: 6.5, votes: 999 })).toBe('TMDB 6.5 · 999 VOTES');
		expect(tmdbScoreWords({ score: 9, votes: 2_500_000 })).toBe('TMDB 9.0 · 2.5M VOTES');
		expect(tmdbScoreWords({ score: 10, votes: 1 })).toBe('TMDB 10.0 · 1 VOTE');
		for (const none of [null, {}, { score: 0, votes: 0 }, { score: 7, votes: 0 }])
			expect(tmdbScoreWords(none)).toBe('');
	});
});

describe('AniList’s, with the link', () => {
	it('is kept by a link, never as the reader’s rating or tracker score', () => {
		const id = add('Tide');
		cat.link(id, candidate(1), 'exact', NOW);
		expect(kept(id)).toEqual({ score: 84, mean: 85, at: NOW });
		expect(cat.linkState(id)!.linked!.publicScore).toBe('ANILIST 84%');
		expect(db.prepare(`SELECT rating FROM series WHERE id = ?`).get(id)).toEqual({ rating: 0 });
		expect(db.prepare(`SELECT score, filled_rating FROM series_links`).get()).toEqual({
			score: null,
			filled_rating: null
		});
		// Another entry's is another score, and one with none has none.
		cat.link(id, candidate(2, { publicScore: null, publicMean: null }), 'pasted', NOW + 1);
		expect(kept(id)).toEqual({ score: null, mean: null, at: NOW + 1 });
		expect(cat.linkState(id)!.linked!.publicScore).toBe('');
	});

	it('is due at once from a candidate the review kept, whatever its age', () => {
		const id = add('Tide');
		cat.link(id, candidate(1), 'review', NOW);
		expect(kept(id)).toEqual({ score: 84, mean: 85, at: null });
	});

	it('is none for an entry of another kind, which is another work’s', async () => {
		const novel = add('Tide', 'novel');
		cat.link(novel, candidate(1), 'pasted', NOW);
		expect(kept(novel)).toMatchObject({ score: null, mean: null });
		world = { 1: { score: 90, mean: 90 } };
		db.prepare(`UPDATE series_links SET public_at = NULL`).run();
		await cat.refreshPublicScores(NOW);
		expect(kept(novel)).toEqual({ score: null, mean: null, at: NOW });
	});

	it('comes with the MAL id a backup brought, and goes with the one before it', async () => {
		const id = add('Tide');
		world = { 1: { score: 77, mean: 70 } };
		cat.linkFromTracker(db, id, { id: 5001, score: 0 }, NOW);
		await cat.resolveLinks(NOW);
		expect(kept(id)).toEqual({ score: 77, mean: 70, at: NOW });
		cat.linkFromTracker(db, id, { id: 5002, score: 0 }, NOW);
		expect(kept(id)).toEqual({ score: null, mean: null, at: null });
	});

	it('comes back with UNLINK’s UNDO, and from a band that knew of none', () => {
		const comic = add('Tide');
		cat.link(comic, candidate(1), 'exact', NOW);
		const show = add('Show', 'anime');
		seasons.linkSeason(show, 1, 1, candidate(3, { format: 'TV' }), 'exact', NOW);
		for (const [id, table] of [
			[comic, 'series_links'],
			[show, 'series_season_links']
		] as const) {
			const raw = JSON.stringify(cat.unlink(id, NOW + 1));
			expect(kept(id, table)).toBeUndefined();
			cat.undoUnlink(cat.parseUnlinkFacts(raw, id)!);
			expect(kept(id, table)).toEqual({ score: 84, mean: 85, at: NOW });
			const old = JSON.stringify(cat.unlink(id, NOW + 2), (k, v: unknown) =>
				k.startsWith('public_') ? undefined : v
			);
			cat.undoUnlink(cat.parseUnlinkFacts(old, id)!);
			expect(kept(id, table)).toEqual({ score: null, mean: null, at: null });
		}
	});
});

describe('the turn that asks again', () => {
	it('asks for what is a week old or never asked, and never for a hidden series', async () => {
		const [old, fresh, never, hidden] = [
			add('Old'),
			add('Fresh'),
			add('Never'),
			add('Hidden', 'manga', 1)
		];
		cat.link(old, candidate(1), 'exact', NOW - PUBLIC_STALE_MS);
		cat.link(fresh, candidate(2), 'exact', NOW - PUBLIC_STALE_MS + 1);
		cat.link(never, candidate(3, { publicScore: undefined }), 'exact', NOW);
		cat.link(hidden, candidate(4), 'exact', NOW - 10 * PUBLIC_STALE_MS);
		world = Object.fromEntries([1, 2, 3, 4].map((id) => [id, { score: 60 + id, mean: 50 }]));
		expect(await cat.refreshPublicScores(NOW)).toBe(2);
		expect(asked).toEqual([[3, 1]]);
		expect(kept(old)).toEqual({ score: 61, mean: 50, at: NOW });
		expect(kept(never)).toEqual({ score: 63, mean: 50, at: NOW });
		expect(kept(fresh)!.score).toBe(84);
		expect(kept(hidden)!.score).toBe(84);
		// Nothing due asks nothing.
		expect(await cat.refreshPublicScores(NOW)).toBe(0);
		expect(asked).toHaveLength(1);
	});

	it('asks fifty at most, each kind in its own catalogue, the longest ago first', async () => {
		for (let i = 1; i <= 55; i++)
			cat.link(add(`C ${i}`), candidate(i), 'exact', NOW - PUBLIC_STALE_MS - i);
		const show = add('Show', 'anime');
		seasons.linkSeason(
			show,
			1,
			1,
			candidate(99, { format: 'TV' }),
			'exact',
			NOW - 9 * PUBLIC_STALE_MS
		);
		world[99] = { score: 70, mean: 70, format: 'TV' };
		await cat.refreshPublicScores(NOW);
		expect(asked.map((a) => a.length)).toEqual([1, 49]);
		expect(asked[1][0]).toBe(55);
		expect(kept(show, 'series_season_links')!.score).toBe(70);
		await cat.refreshPublicScores(NOW);
		expect(asked[2]).toHaveLength(6);
	});

	it('one that fails waits a day, and one AniList no longer has keeps its score', async () => {
		const id = add('Tide');
		cat.link(id, candidate(1), 'exact', NOW - PUBLIC_STALE_MS);
		down = true;
		await expect(cat.refreshPublicScores(NOW)).rejects.toThrow();
		expect(kept(id)!.score).toBe(84);
		down = false;
		expect(await cat.refreshPublicScores(NOW + DAY - 1)).toBe(0);
		expect(await cat.refreshPublicScores(NOW + DAY)).toBe(1);
		expect(kept(id)).toEqual({ score: 84, mean: 85, at: NOW + DAY });
	});

	it('asks nothing while AniList is switched off', async () => {
		const id = add('Tide');
		cat.link(id, candidate(1), 'exact', NOW - PUBLIC_STALE_MS);
		process.env.TSUNDOKU_ANILIST = 'off';
		expect(await cat.refreshPublicScores(NOW)).toBe(0);
		expect(asked).toEqual([]);
		expect(kept(id)!.at).toBe(NOW - PUBLIC_STALE_MS);
	});

	it('runs in the relations’ timer and in no link pass, and a failure of its own is only said', async () => {
		const id = add('Tide');
		cat.link(id, candidate(1), 'exact', 1);
		world = { 1: { score: 50, mean: 50 } };
		await cat.refreshLinks({ relations: 0 });
		expect(asked).toEqual([]);
		const said: string[] = [];
		const log = vi.spyOn(console, 'log').mockImplementation((l) => void said.push(String(l)));
		const error = vi.spyOn(console, 'error').mockImplementation((l) => void said.push(String(l)));
		const loop = fillLoop({ first: 1e9, every: 1e9 });
		try {
			await loop.tick();
			expect(kept(id)!.score).toBe(50);
			expect(said.filter((l) => l.includes('public scores'))).toEqual([]);
			db.prepare(`UPDATE series_links SET public_at = NULL`).run();
			down = true;
			await loop.tick();
			expect(said.filter((l) => l.startsWith('[relations] public scores: '))).toHaveLength(1);
			expect(said.filter((l) => /unreachable|pass failed/.test(l))).toEqual([]);
			expect(kept(id)!.score).toBe(50);
		} finally {
			loop.stop();
			log.mockRestore();
			error.mockRestore();
		}
	});
});

describe('a show’s seasons', () => {
	it('each keeps its own: an UNDO still stands after a pass, and a merge carries a link from before seasons', () => {
		const one = add('Show', 'anime');
		const two = add('Show 2', 'anime');
		// Linked before seasons had links: its row is the series'.
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, linked_at, resolved_at, public_score, public_mean, public_at)
			VALUES (?, 7, 'exact', 1, 1, 66, 67, 68)`
		).run(one);
		expect(cat.linkState(one)!.linked!.publicScore).toBe('ANILIST 66%');
		seasons.linkSeason(two, 1, 1, candidate(8, { format: 'TV' }), 'exact', NOW);
		mergeSeasons({ seriesIds: [one, two] });
		expect(kept(one, 'series_season_links', 1)).toEqual({ score: 66, mean: 67, at: 68 });
		expect(kept(one, 'series_season_links', 2)).toEqual({ score: 84, mean: 85, at: NOW });
		const state = cat.linkState(one, 2)!;
		expect([state.season, state.linked!.publicScore]).toEqual([2, 'ANILIST 84%']);
		ungroupSeasons(one);
		expect(kept(one)).toEqual({ score: 66, mean: 67, at: 68 });
		expect(kept(two, 'series_season_links')).toEqual({ score: 84, mean: 85, at: NOW });
	});

	it('a score asked again since is no act of the reader’s: LINK’s UNDO still goes through', () => {
		const id = add('Show', 'anime');
		seasons.linkSeason(id, 1, 1, candidate(8, { format: 'TV' }), 'exact', NOW);
		const row = db.prepare(`SELECT * FROM series_season_links WHERE series_id = ?`).get(id);
		const facts = seasons.parseSeasonUndoFacts(
			{
				seriesId: id,
				at: NOW,
				seasons: [{ season: 1, parts: [{ part: 1, before: null, after: row, decision: null }] }]
			},
			id
		)!;
		db.prepare(`UPDATE series_season_links SET public_score = 1, public_at = 2`).run();
		expect(seasons.undoSeasonLinks(facts)).toBe('undone');
		expect(kept(id, 'series_season_links')).toBeUndefined();
		// A band drawn before links kept a score names none: it is still read, and the
		// link it puts back has none yet.
		const none = (r: unknown) =>
			Object.fromEntries(Object.entries(r as object).filter(([k]) => !k.startsWith('public_')));
		seasons.linkSeason(id, 1, 1, candidate(9, { format: 'TV' }), 'exact', NOW);
		const now = db.prepare(`SELECT * FROM series_season_links WHERE series_id = ?`).get(id);
		const band = seasons.parseSeasonUndoFacts(
			{
				seriesId: id,
				at: NOW,
				seasons: [
					{ season: 1, parts: [{ part: 1, before: none(row), after: none(now), decision: null }] }
				]
			},
			id
		);
		expect(band).not.toBeNull();
		expect(seasons.undoSeasonLinks(band!)).toBe('undone');
		expect(kept(id, 'series_season_links')).toEqual({ score: null, mean: null, at: null });
	});
});

describe('TMDB’s', () => {
	it('is kept with the link and its votes, and no votes is no score', async () => {
		const [a, b] = [add('A', 'movie'), add('B', 'movie')];
		votes = { 1: [7.8, 12_345], 2: null };
		await films.tmdbLink(a, 1, 'review', NOW);
		const before = await films.tmdbLink(b, 2, 'review', NOW);
		expect(film(a)).toEqual({ score: 7.8, votes: 12_345, at: NOW });
		expect(film(b)).toEqual({ score: null, votes: null, at: NOW });
		expect(tmdbScoreWords(films.tmdbFacts(a))).toBe('TMDB 7.8 · 12K VOTES');
		expect(tmdbScoreWords(films.tmdbFacts(b))).toBe('');
		expect(before.link).toBeNull();
		const taken = films.tmdbUnlink(a, NOW);
		expect(film(a)).toBeUndefined();
		films.tmdbUndo(a, taken);
		expect(film(a)).toEqual({ score: 7.8, votes: 12_345, at: NOW });
	});

	it('is asked again after a week, the score alone, and a failure waits a day', async () => {
		const [id, hidden] = [add('A', 'movie'), add('H', 'movie', 1)];
		votes = { 1: [7, 10], 2: [7, 10] };
		await films.tmdbLink(id, 1, 'review', NOW);
		await films.tmdbLink(hidden, 2, 'review', NOW);
		db.prepare(`UPDATE series_tmdb_links SET title = 'Mine'`).run();
		filmsAsked = [];
		expect((await films.tmdbPass({ now: NOW + PUBLIC_STALE_MS - 1 })).scored).toBeUndefined();
		filmsDown = true;
		await films.tmdbPass({ now: NOW + PUBLIC_STALE_MS });
		expect(filmsAsked).toEqual([1]);
		filmsDown = false;
		votes = { 1: [8, 20] };
		await films.tmdbPass({ now: NOW + PUBLIC_STALE_MS + DAY - 1 });
		expect(filmsAsked).toEqual([1]);
		const at = NOW + PUBLIC_STALE_MS + DAY;
		expect((await films.tmdbPass({ now: at })).scored).toBe(1);
		expect(film(id)).toEqual({ score: 8, votes: 20, at });
		expect(films.tmdbFacts(id)!.title).toBe('Mine');
		expect(filmsAsked).toEqual([1, 1]);
	});

	it('with no key: no request, no score on the screen or in the order', async () => {
		const id = add('A', 'movie');
		add('0 no score', 'movie');
		votes = { 1: [7, 10] };
		await films.tmdbLink(id, 1, 'review', NOW);
		expect(order('desc')).toEqual(['A', '0 no score']);
		filmsAsked = [];
		delete process.env.TMDB_API_KEY;
		setSetting('tmdb_key', '');
		await films.tmdbPass({ now: NOW + 2 * PUBLIC_STALE_MS });
		expect(filmsAsked).toEqual([]);
		expect(films.tmdbFacts(id)!.title).toBe('Film 1');
		expect(tmdbScoreWords(films.tmdbFacts(id))).toBe('');
		expect(order('desc')).toEqual(['0 no score', 'A']);
	});
});

describe('PUBLIC SCORE, the order', () => {
	const shelf = async () => {
		const [low, mean, high, film] = [add('Low'), add('Mean'), add('High'), add('Film', 'movie')];
		add('B none');
		add('A none');
		cat.link(low, candidate(1, { publicScore: 40 }), 'exact', NOW);
		cat.link(mean, candidate(2, { publicScore: null, publicMean: 60 }), 'exact', NOW);
		cat.link(high, candidate(3, { publicScore: 90 }), 'exact', NOW);
		votes = { 1: [7.5, 10] };
		await films.tmdbLink(film, 1, 'review', NOW);
		return { low, mean, high, film };
	};

	it('puts both scales in one order, and what has none last either way', async () => {
		await shelf();
		expect(order('desc')).toEqual(['High', 'Film', 'Mean', 'Low', 'A none', 'B none']);
		expect(order('asc')).toEqual(['Low', 'Mean', 'Film', 'High', 'A none', 'B none']);
		for (const dir of ['asc', 'desc'] as const)
			expect(lib.listTiles({ reveal: false, sort: 'public', dir }).map((c) => c.title)).toEqual(
				order(dir)
			);
	});

	it('a show of seasons and a Work stand at their average, of the parts shown', async () => {
		const { low, high } = await shelf();
		const show = add('Show', 'anime');
		seasons.linkSeason(show, 1, 1, candidate(8, { format: 'TV', publicScore: 60 }), 'exact', NOW);
		seasons.linkSeason(show, 2, 1, candidate(9, { format: 'TV', publicScore: 100 }), 'exact', NOW);
		expect(order('desc').slice(0, 3)).toEqual(['High', 'Show', 'Film']);
		createWork({ seriesIds: [low, high], name: 'Work' });
		const tiles = () =>
			lib
				.listTiles({ reveal: false, sort: 'public', dir: 'desc' })
				.map((c) => c.work?.name ?? c.title);
		expect(tiles()).toEqual(['Show', 'Film', 'Work', 'Mean', 'A none', 'B none']);
		// A part hidden here moves nothing: the Work stands where the part shown does.
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(low);
		expect(tiles().slice(1)).toEqual(['Show', 'Film', 'Mean', 'A none', 'B none']);
	});

	it('reads TMDB at the tenth it is drawn at: two films drawn alike tie, A–Z either way', async () => {
		const [b, a, below] = [add('B film', 'movie'), add('A film', 'movie'), add('C film', 'movie')];
		// 7.04 and 6.96 are both drawn TMDB 7.0; 6.94 is drawn 6.9.
		votes = { 1: [7.04, 10], 2: [6.96, 10], 3: [6.94, 10] };
		await films.tmdbLink(b, 1, 'review', NOW);
		await films.tmdbLink(a, 2, 'review', NOW);
		await films.tmdbLink(below, 3, 'review', NOW);
		expect(tmdbScoreWords(films.tmdbFacts(a))).toMatch(/^TMDB 7\.0 /);
		expect(tmdbScoreWords(films.tmdbFacts(b))).toMatch(/^TMDB 7\.0 /);
		expect(order('desc')).toEqual(['A film', 'B film', 'C film']);
		expect(order('asc')).toEqual(['C film', 'A film', 'B film']);
		// The filter reads the same value: both pass AT LEAST 70, the third does not.
		const at70 = lib.listSeries({ reveal: false, filters: { ...NO_FILTERS, publicMin: 70 } });
		expect(at70.map((c) => c.title).sort()).toEqual(['A film', 'B film']);
	});

	it('is in the menu, and a saved order nobody knows still opens the library', () => {
		expect(SORTS).toContain('public');
		expect(parseSort('public')).toBe('public');
		expect(parseSort('score')).toBe('recent');
	});
});
