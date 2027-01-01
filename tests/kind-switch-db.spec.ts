import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tsundoku-switch-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
process.env.TMDB_API_KEY = '';
process.env.TMDB_API_RC_TOKEN = '';

/**
 * An anime made a show or a film, and back (doc/FILMS-SHOWS.md, "Changing a
 * video's kind"): the plan, what is refused, every file and row a switch moves
 * and its UNDO puts back, and a switch that fails at each place it can. The
 * files are made up and real; what a film does is also in
 * tests/anime-download-db.spec.ts, on a file ffmpeg made.
 */
const index = await import('$lib/server/import/index');
const { getDb } = await import('$lib/server/db');
const { linkableByTitle, refreshLinks, setAnilistFetch } = await import('$lib/server/catalogue');
const { setTmdbFetch } = await import('$lib/server/tmdb');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const ks = await import('$lib/server/kind-switch');
const { MOVING, settleMoves } = await import('$lib/server/import/anime');
const { rewriteVideoNfos, seriesFolder } = await import('$lib/server/anime/download');
const { episodeFile } = await import('$lib/server/anime/streams');
const { currentSprite, spritePath } = await import('$lib/server/anime/sprites');
const { chosenMarks, saveMark } = await import('$lib/server/anime/marks');
const { appendSeasons, mergeSeasons, takeOutSeason, undoAppend } =
	await import('$lib/server/books');
const { readFacts, writeFacts } = await import('$lib/server/series-edit');
const { RELINKED } = await import('$lib/server/season-links');
const { tmdbNone } = await import('$lib/server/tmdb-links');
import type { Kind } from '$lib/library/kinds';

const db = getDb();
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** What each catalogue was asked for, in order. Both answer with one entry of that very title: a sure match. */
let asked: string[] = [];
/** Out of reach: nothing is answered. */
let down = false;
const answer = (d: unknown) => new Response(JSON.stringify(d), { status: 200 });
beforeEach(() => {
	asked = [];
	down = false;
	setAnilistFetch((async (_: unknown, init: RequestInit) => {
		if (down) throw new TypeError('fetch failed');
		const { query, variables } = JSON.parse(String(init.body)) as {
			query: string;
			variables: Record<string, string>;
		};
		const titles = Object.entries(variables)
			.filter(([k]) => /^q\d+$/.test(k))
			.sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)));
		if (!query.includes('search:')) return answer({ data: { Page: { media: [] } } });
		asked.push(...titles.map(([, t]) => `anilist: ${t}`));
		return answer({
			data: Object.fromEntries(titles.map(([k, t]) => [`s${k.slice(1)}`, { media: [media(t)] }]))
		});
	}) as unknown as typeof fetch);
	setTmdbFetch((async (url: URL) => {
		if (down) throw new TypeError('fetch failed');
		if (!url.pathname.includes('/search/'))
			return answer({ id: 77, name: 'Found', title: 'Found', first_air_date: '2020-01-01' });
		const q = url.searchParams.get('query')!;
		asked.push(`tmdb: ${q}`);
		return answer({ results: [{ id: 77, name: q, title: q }] });
	}) as unknown as typeof fetch);
});
afterEach(() => {
	setAnilistFetch(null);
	setTmdbFetch(null);
	vi.unstubAllEnvs();
	db.prepare(`UPDATE series SET in_library = 0`).run();
});
let ids = 9000;
const known = new Map<string, number>();
function media(title: string) {
	if (!known.has(title)) known.set(title, ++ids);
	return {
		id: known.get(title)!,
		idMal: null,
		format: 'TV',
		countryOfOrigin: 'JP',
		status: 'FINISHED',
		chapters: null,
		volumes: null,
		episodes: 12,
		season: 'FALL',
		seasonYear: 2018,
		synonyms: [],
		title: { romaji: title, english: title, native: null },
		startDate: { year: 2018 },
		coverImage: { extraLarge: null, large: null }
	};
}

/** Every file in the library, by its path there, with what is in it. */
function disk(dir = library): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(dir)) return out;
	for (const n of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, n.name);
		if (n.isDirectory()) Object.assign(out, disk(p));
		else out[relative(library, p)] = readFileSync(p, 'utf8');
	}
	return out;
}
const tables = db
	.prepare(
		`SELECT m.name FROM sqlite_master m WHERE type = 'table' AND EXISTS
			(SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'series_id') ORDER BY 1`
	)
	.pluck()
	.all() as string[];
/** Every row that names the series, and the series' own. */
const rows = (id: number) => ({
	series: db.prepare(`SELECT * FROM series WHERE id = ?`).get(id),
	...Object.fromEntries(
		tables.map((t) => [t, db.prepare(`SELECT * FROM ${t} WHERE series_id = ?`).all(id)])
	)
});

let made = 0;
/** A downloaded series: `seasons` are how many episodes each has, its files and NFOs written as a download writes them. */
async function series(
	kind: Kind,
	title: string,
	seasons: number[] = [2],
	over: { hidden?: boolean } = {}
) {
	const n = ++made;
	const top = { anime: 'Anime', show: 'Shows', movie: 'Movies' }[kind as 'anime']!;
	const folder = `${top}${over.hidden ? ' (hidden)' : ''}/${title}`;
	const path = join(library, folder);
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, description, path)
				VALUES (?, ?, ?, 0, ?, ?, 'Made Up', 'A plot.', ?)`
			)
			.run(
				ensureNamedRoot(db, top, join(library, top), false),
				title,
				kind,
				`aniyomi:7:/made/${n}`,
				over.hidden ? 1 : 0,
				path
			).lastInsertRowid
	);
	db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, folder);
	const entries: number[] = [];
	let position = 0;
	for (const [i, count] of seasons.entries())
		for (let e = 1; e <= count; e++) {
			position += 1;
			const file =
				kind === 'movie' ? `${title}.mkv` : `Season 0${i + 1}/${title} S0${i + 1}E0${e}.mkv`;
			mkdirSync(dirname(join(path, file)), { recursive: true });
			writeFileSync(join(path, file), `${title} ${i + 1} ${e}`);
			entries.push(
				Number(
					db
						.prepare(
							`INSERT INTO entries (series_id, position, label, added_at, source_url, season, episode_number, file, available, read_at, duration_s, bytes)
							VALUES (?, ?, ?, 0, ?, ?, ?, ?, 1, ?, 1400, ?)`
						)
						.run(
							id,
							position,
							`Ep. ${e}`,
							`/made/${n}/${position}`,
							kind === 'movie' ? null : i + 1,
							kind === 'movie' ? null : e,
							file,
							position === 1 ? 99 : null,
							`${title} ${i + 1} ${e}`.length
						).lastInsertRowid
				)
			);
		}
	await rewriteVideoNfos(id, library, db);
	return { id, entries, path, folder };
}
/** Everything AniList, MAL, Ranobe and the lists hold of an anime of two seasons, one send waiting. */
function linked(id: number) {
	const put = (sql: string, ...args: unknown[]) => db.prepare(sql).run(id, ...args);
	put(
		`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at) VALUES (?, 11, 12, 'exact', 1)`
	);
	for (const s of [1, 2])
		put(
			`INSERT INTO series_season_links (series_id, season, part, anilist_id, mal_id, via, title, linked_at) VALUES (?, ?, 1, ?, ?, 'review', 'E', 1)`,
			s,
			10 + s,
			20 + s
		);
	put(
		`INSERT INTO season_link_searches (series_id, season, part, query, searched_at, found) VALUES (?, 3, 1, 'q', 1, 1)`
	);
	put(
		`INSERT INTO season_link_candidates (series_id, season, part, anilist_id, rank, data) VALUES (?, 3, 1, 5, 0, '{}')`
	);
	put(
		`INSERT INTO season_link_decisions (series_id, season, part, decision, at) VALUES (?, 4, 1, 'none', 1)`
	);
	put(
		`INSERT INTO season_tracker_state (series_id, season, part, service, status, progress, read_at) VALUES (?, 1, 1, 'anilist', 'CURRENT', 1, 1)`
	);
	put(
		`INSERT INTO season_tracker_sends (series_id, season, part, service, progress, wanted_at) VALUES (?, 1, 1, 'mal', 2, 1)`
	);
	put(
		`INSERT INTO series_relations (series_id, graph, fetched_at, tried_at) VALUES (?, '{"nodes":{}}', 1, 1)`
	);
	put(
		`INSERT INTO ranobe_links (series_id, work, lang, via, title, linked_at) VALUES (?, 'w1', 'en', 'review', 'R', 1)`
	);
}
const plan = (id: number, to: Kind) => ks.planKindSwitch(id, to, library, db)!;
const go = (id: number, to: Kind) => ks.switchKind(id, to, library, db, 500);
const back = (id: number) => ks.undoKindSwitch(id, library, db);

describe('an anime becomes a show', () => {
	it('by a plan that says every path, what goes and what stays', async () => {
		const a = await series('anime', 'Salt Wind', [2, 1]);
		linked(a.id);
		const p = plan(a.id, 'show');
		expect(p).toMatchObject({ refused: null, why: null, busy: null, here: true });
		expect(p.folder).toEqual({ from: 'Anime/Salt Wind', to: 'Shows/Salt Wind' });
		expect(p.files).toEqual(
			[
				['Season 01', 'S01E01'],
				['Season 01', 'S01E02'],
				['Season 02', 'S02E01']
			].map(([dir, e]) => ({
				from: { dir: `Anime/Salt Wind/${dir}/`, name: `Salt Wind ${e}.mkv` },
				to: { dir: `Shows/Salt Wind/${dir}/`, name: `Salt Wind ${e}.mkv` }
			}))
		);
		expect(p.changes).toEqual([
			'LOSES ITS ANILIST LINKS, ONE FOR EACH OF 2 SEASONS',
			'ANILIST AND MAL KEEP WHAT THEY HAVE, AND NOTHING MORE IS SENT TO THEM',
			'LOSES ITS RANOBE LINK',
			'TMDB HAS NO KEY HERE, SO IT HAS NO LINK YET'
		]);
		expect(p.stays).toEqual([
			'1 EPISODE WATCHED',
			'RATING AND FAV',
			'ITS NAMES',
			'SHELVES AND TAGS',
			'THE WORK IT IS IN',
			'THE SOURCE',
			'SKIP MARKS AND PICTURES'
		]);
		vi.stubEnv('TMDB_API_KEY', 'k');
		expect(plan(a.id, 'show').changes.at(-1)).toBe(
			'TMDB IS ASKED BY ITS TITLE, AND ASKS YOU BEFORE IT LINKS'
		);
		vi.stubEnv('TMDB_API_KEY', '');
		// A plan reads, and nothing else.
		expect(readFacts(a.id)!.kind!.is).toBe('anime');
		expect(existsSync(a.path)).toBe(true);
	});

	it('moving its folder whole, and UNDO puts back every file and every row', async () => {
		const a = await series('anime', 'Quiet Tide', [2, 1]);
		linked(a.id);
		// A file of the reader's own beside an episode goes where it goes.
		writeFileSync(join(a.path, 'Season 01', 'Quiet Tide S01E01.srt'), 'words');
		saveMark(a.entries[0], 'fingerprint', { intro: { start: 10, end: 100 }, ending: null });
		mkdirSync(dirname(spritePath(1)), { recursive: true });
		const ep1 = join(a.path, 'Season 01/Quiet Tide S01E01.mkv');
		const st = statSync(ep1);
		writeFileSync(spritePath(a.entries[0]), 'sheet');
		writeFileSync(
			spritePath(a.entries[0]).replace(/\.jpg$/, '.json'),
			JSON.stringify({
				file: ep1,
				bytes: st.size,
				mtimeMs: Math.floor(st.mtimeMs),
				everyS: 10,
				w: 1,
				h: 1,
				cols: 1,
				count: 3,
				madeAt: 1
			})
		);
		// One cut from another file than the episode has now stays wrong, and goes.
		writeFileSync(spritePath(a.entries[1]), 'old sheet');
		writeFileSync(
			spritePath(a.entries[1]).replace(/\.jpg$/, '.json'),
			JSON.stringify({ file: ep1, bytes: 1, mtimeMs: 1 })
		);
		const before = { disk: disk(), rows: rows(a.id), marks: chosenMarks(a.entries[0], db) };
		expect(await currentSprite(a.entries[0])).toMatchObject({ count: 3 });
		expect(before.marks.intro).not.toBeNull();

		expect(await go(a.id, 'show')).toEqual({
			done: 'NOW A SHOW · 3 FILES MOVED',
			where: 'TO SHOWS/QUIET TIDE/',
			moved: 3
		});
		const there = disk();
		const moved = (p: string) => p.replace('Anime/Quiet Tide/', 'Shows/Quiet Tide/');
		expect(Object.keys(there).sort()).toEqual(Object.keys(before.disk).map(moved).sort());
		for (const [p, words] of Object.entries(before.disk))
			if (!p.endsWith('tvshow.nfo')) expect(there[moved(p)], p).toBe(words);
		expect(there['Shows/Quiet Tide/tvshow.nfo']).toContain('<tsundokukind>show</tsundokukind>');
		expect(there['Shows/Quiet Tide/tvshow.nfo']).not.toContain('anilist');
		const now = rows(a.id) as Record<string, unknown[]>;
		expect(now.series).toEqual({
			...(before.rows.series as object),
			kind: 'show',
			kind_set_at: 500,
			source_kind: 'anime',
			link_asks: 1,
			root_id: (
				db.prepare(`SELECT id FROM roots WHERE path = ?`).get(join(library, 'Shows')) as {
					id: number;
				}
			).id,
			path: join(library, 'Shows/Quiet Tide')
		});
		// Its entries are as they were, every one: watched, named, numbered and filed.
		expect(now.entries).toEqual((before.rows as Record<string, unknown>).entries);
		for (const t of tables.filter((t) => /link|tracker|relations|ranobe|tmdb/.test(t)))
			expect(now[t], t).toEqual([]);
		// What is kept by the episode follows it.
		expect(chosenMarks(a.entries[0], db)).toEqual(before.marks);
		expect(await currentSprite(a.entries[0])).toMatchObject({ count: 3 });
		expect(
			JSON.parse(readFileSync(spritePath(a.entries[1]).replace(/\.jpg$/, '.json'), 'utf8')).file
		).toBe(ep1);
		expect(await currentSprite(a.entries[1])).toBeNull();

		// A scan finds it where it is, as what it is.
		await index.runImport(library, { now: 600, covers: false });
		expect((rows(a.id) as Record<string, unknown[]>).entries).toEqual(now.entries);
		expect(readFacts(a.id)!.kind).toEqual({ is: 'show', set: 500, source: 'anime' });

		expect(await back(a.id)).toBe(true);
		expect(disk()).toEqual(before.disk);
		const after = rows(a.id);
		const scanned = { scan_job_id: 0, indexed_at: 0 };
		expect({ ...after, series: { ...(after.series as object), ...scanned } }).toEqual({
			...before.rows,
			series: { ...(before.rows.series as object), ...scanned }
		});
		expect(await currentSprite(a.entries[0])).toMatchObject({ count: 3 });
		expect(await back(a.id)).toBe(false);
	});

	it('and a show an anime, back by the switch itself: no one’s choice then, and no link', async () => {
		const a = await series('show', 'Iron Orchard', [1]);
		db.prepare(
			`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, title, linked_at) VALUES (?, 5, 'tv', 'exact', 'T', 1)`
		).run(a.id);
		expect(plan(a.id, 'anime').changes).toEqual([
			'LOSES ITS TMDB LINK',
			'ANILIST IS ASKED BY ITS TITLE, AND ASKS YOU BEFORE IT LINKS'
		]);
		expect((await go(a.id, 'anime')).done).toBe('NOW AN ANIME · 1 FILE MOVED');
		expect(existsSync(join(library, 'Anime/Iron Orchard/Season 01/Iron Orchard S01E01.mkv'))).toBe(
			true
		);
		expect((rows(a.id) as Record<string, unknown[]>).series_tmdb_links).toEqual([]);
		await go(a.id, 'show');
		expect(readFacts(a.id)!.kind).toEqual({ is: 'show', set: null, source: null });
		expect(existsSync(a.path)).toBe(true);
	});

	it('hidden, it stays in a hidden folder', async () => {
		const a = await series('anime', 'Behind Glass', [1], { hidden: true });
		expect(plan(a.id, 'show').folder.to).toBe('Shows (hidden)/Behind Glass');
	});

	it('asks its new catalogue once, by its title, and never for a hidden one', async () => {
		const a = await series('anime', 'Asked For', [1]);
		const h = await series('anime', 'Not Asked For', [1], { hidden: true });
		vi.stubEnv('TMDB_API_KEY', 'k');
		await ks.askCatalogue(a.id, db);
		await go(a.id, 'show');
		expect(asked).toEqual(['anilist: Asked For']);
		await ks.askCatalogue(a.id, db);
		await ks.askCatalogue(h.id, db);
		expect(asked).toEqual(['anilist: Asked For', 'tmdb: Asked For']);
	});

	it('with nothing downloaded, is a change of rows alone', async () => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (1, 'Only Listed', 'anime', 0, 'aniyomi:7:/listed')`
				)
				.run().lastInsertRowid
		);
		const before = rows(id);
		expect(plan(id, 'show')).toMatchObject({ files: [], moves: [], here: true });
		expect(await go(id, 'show')).toEqual({
			done: 'NOW A SHOW',
			where: 'TO SHOWS/ONLY LISTED/',
			moved: 0
		});
		expect((rows(id) as Record<string, unknown[]>).anime_series).toEqual([]);
		expect(await back(id)).toBe(true);
		expect(rows(id)).toEqual(before);
	});
});

describe('what its new catalogue finds waits for the reader', () => {
	const seasonsOf = (id: number) =>
		db
			.prepare(
				`SELECT season, query, searched_at IS NOT NULL AS done, found FROM season_link_searches WHERE series_id = ? ORDER BY season`
			)
			.all(id);
	const links = (id: number) => [
		...db.prepare(`SELECT * FROM series_season_links WHERE series_id = ?`).all(id),
		...db.prepare(`SELECT * FROM series_links WHERE series_id = ?`).all(id),
		...db.prepare(`SELECT * FROM series_tmdb_links WHERE series_id = ?`).all(id)
	];
	const both = (title: string) => [
		{ season: 1, query: title, done: 1, found: 1 },
		{ season: 2, query: `${title} Season 2`, done: 1, found: 1 }
	];

	it('an anime’s every season, asked by its own title, and no later pass links one', async () => {
		const a = await series('show', 'Harbour Lights', [1, 2]);
		await go(a.id, 'anime');
		await ks.askCatalogue(a.id, db);
		expect(asked).toEqual(['anilist: Harbour Lights', 'anilist: Harbour Lights Season 2']);
		expect(seasonsOf(a.id)).toEqual(both('Harbour Lights'));
		await refreshLinks({ now: 900 });
		expect(links(a.id)).toEqual([]);
		// A season its source lists later is searched by the pass, and waits too.
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, episode_number) VALUES (?, 9, 'Ep. 1', 0, 3, 1)`
		).run(a.id);
		expect(await refreshLinks({ now: 901 })).toMatchObject({ linked: 0, offered: 1 });
		expect(asked.at(-1)).toBe('anilist: Harbour Lights Season 3');
		expect(links(a.id)).toEqual([]);
	});

	it('and one the reader linked already isn’t asked about', async () => {
		const a = await series('show', 'Linked At Once', [1, 1]);
		await go(a.id, 'anime');
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at) VALUES (?, 1, 1, 4, 'review', 'E', 1)`
		).run(a.id);
		await ks.askCatalogue(a.id, db);
		expect(asked).toEqual(['anilist: Linked At Once Season 2']);
	});

	it('nor when AniList was out of reach at the change and not at the pass', async () => {
		const a = await series('show', 'Far Bell', [1, 2]);
		await go(a.id, 'anime');
		down = true;
		await ks.askCatalogue(a.id, db);
		expect(seasonsOf(a.id)).toMatchObject([
			{ season: 1, query: 'Far Bell', done: 0 },
			{ season: 2, query: 'Far Bell Season 2', done: 0 }
		]);
		down = false;
		expect(await refreshLinks({ now: 900 })).toMatchObject({ linked: 0, offered: 2 });
		expect(seasonsOf(a.id)).toEqual(both('Far Bell'));
		expect(links(a.id)).toEqual([]);
	});

	it('nor from the reader’s list, which names it by its title', async () => {
		const a = await series('show', 'Listed Already', [1]);
		const b = await series('anime', 'Never Changed', [1]);
		await go(a.id, 'anime');
		const named = [...linkableByTitle().values()].flat().map((s) => s.id);
		expect(named).toContain(b.id);
		expect(named).not.toContain(a.id);
	});

	it('nor TMDB’s, out of reach at the change or not; a series never changed is linked as ever', async () => {
		vi.stubEnv('TMDB_API_KEY', 'k');
		for (const out of [false, true]) {
			const a = await series('anime', `Paper Boat ${out}`, [1]);
			await go(a.id, 'show');
			down = out;
			await ks.askCatalogue(a.id, db).catch(() => undefined);
			down = false;
			expect((await refreshLinks({ now: 900 })).tmdb).toMatchObject({ linked: 0 });
			expect(links(a.id)).toEqual([]);
		}
		const [s, n] = [await series('show', 'As It Came', [1]), await series('anime', 'It Too', [1])];
		expect(await refreshLinks({ now: 901 })).toMatchObject({ linked: 1, tmdb: { linked: 1 } });
		expect([links(s.id).length, links(n.id).length]).toEqual([1, 1]);
	});

	it('until its UNDO, after which it is linked as it was', async () => {
		const a = await series('anime', 'Put Back', [1]);
		await go(a.id, 'show');
		await back(a.id);
		expect(await refreshLinks({ now: 900 })).toMatchObject({ linked: 1 });
	});

	it('also once its seasons are grouped with another', async () => {
		const [a, b] = [
			await series('anime', 'First Half', [1]),
			await series('show', 'Second Half', [1])
		];
		await go(b.id, 'anime');
		mergeSeasons({ seriesIds: [a.id, b.id], name: 'Whole' });
		await refreshLinks({ now: 900 });
		expect(links(a.id)).toEqual([]);
	});

	const asks = (...ids: number[]) =>
		ids.map((id) => db.prepare(`SELECT link_asks FROM series WHERE id = ?`).pluck().get(id));
	/** `count` anime, the `changed`th of them a show made an anime. */
	async function animeWith(changed: number, count: number, name: string): Promise<number[]> {
		const out: number[] = [];
		for (let n = 1; n <= count; n++) {
			const s = await series(n === changed ? 'show' : 'anime', `${name} ${n}`, [1]);
			if (n === changed) await go(s.id, 'anime');
			out.push(s.id);
		}
		return out;
	}

	it.each([
		['the first season of three, the last changed', 3, 3, 1],
		['the first season of three, the one after it changed', 2, 3, 1],
		['the first season of three, itself the one changed', 1, 3, 1],
		['a later season of three, the last changed', 3, 3, 2],
		['a later season of three, itself the one changed', 2, 3, 2],
		['one of two', 2, 2, 1]
	])('also once a season is taken out of the show: %s', async (_, changed, count, out) => {
		const ids = await animeWith(changed, count, `Taken ${changed} ${count} ${out}`);
		mergeSeasons({ seriesIds: ids, name: `Taken ${changed} ${count} ${out} Whole` });
		const taken = takeOutSeason(ids[0], out);
		expect(taken).toBe(ids[out - 1]);
		const show = count === 2 ? ids[1] : out === 1 ? ids[1] : ids[0];
		// The one whose kind was changed asks wherever it is now, and the other doesn't.
		const inShow = changed !== out;
		expect(asks(show, taken)).toEqual(inShow ? [1, 0] : [0, 1]);
		await refreshLinks({ now: 900 });
		expect(links(inShow ? show : taken)).toEqual([]);
		expect(links(inShow ? taken : show)).not.toEqual([]);
	});

	it('also once it is added to a show, until that is undone', async () => {
		const [a, b, c] = await animeWith(3, 3, 'Added Late');
		mergeSeasons({ seriesIds: [a, b], name: 'Added Late Whole' });
		const { at } = appendSeasons({ showId: a, seriesIds: [c] });
		expect(asks(a)).toEqual([1]);
		await refreshLinks({ now: 900 });
		expect(links(a)).toEqual([]);
		undoAppend(a, at);
		expect(asks(a, c)).toEqual([0, 1]);
		await refreshLinks({ now: 901 });
		expect(links(c)).toEqual([]);
	});
});

describe('an episode first downloaded after the change', () => {
	const FOLDER = { anime: 'Anime', show: 'Shows', movie: 'Movies' } as Record<string, string>;
	/** Listed by its source, with no file and no folder yet. */
	function listed(kind: Kind, title: string) {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, source) VALUES (?, ?, ?, 0, ?, 'Made Up')`
				)
				.run(
					ensureNamedRoot(db, FOLDER[kind], join(library, FOLDER[kind]), false),
					title,
					kind,
					`aniyomi:7:/later/${++made}`
				).lastInsertRowid
		);
		const entry = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, source_url, available) VALUES (?, 1, 'Ep. 1', 0, ?, 0)`
				)
				.run(id, `/later/${made}/1`).lastInsertRowid
		);
		return { id, entry };
	}
	/** As a download ends: the folder it picks, the file, its NFO, and the importer attaching it. */
	async function download(id: number, entry: number, title: string) {
		const s = db.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as {
			kind: Kind;
			hidden: number;
		};
		const folder = join(library, seriesFolder(db, s as never));
		const name = folder.split('/').at(-1)!;
		const file = join(folder, s.kind === 'movie' ? `${name}.mkv` : `Season 01/${name} S01E01.mkv`);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, title);
		// `downloadEpisode` writes the NFOs before the row knows the file.
		db.prepare(`UPDATE series SET path = ? WHERE id = ?`).run(folder, id);
		db.prepare(`UPDATE entries SET file = ?, available = 1 WHERE id = ?`).run(
			relative(folder, file),
			entry
		);
		await rewriteVideoNfos(id, library, db);
		db.prepare(`UPDATE series SET path = '' WHERE id = ?`).run(id);
		db.prepare(`UPDATE entries SET file = '', available = 0 WHERE id = ?`).run(entry);
		expect(await index.attachWritten(library, [file], 1_000)).toEqual([]);
		expect(episodeFile(entry)).toBe(file);
	}

	it.each([
		['anime', 'show'],
		['show', 'anime'],
		['anime', 'movie'],
		['movie', 'anime'],
		['movie', 'show'],
		['show', 'movie']
	] as const)('%s to %s: UNDO takes it along, and a scan leaves it there', async (from, to) => {
		const title = `Came Later ${from} ${to}`;
		const { id, entry } = listed(from, title);
		await go(id, to);
		await download(id, entry, title);
		expect(await back(id)).toBe(true);
		const stands = () => {
			const file = episodeFile(entry);
			expect(file && readFileSync(file, 'utf8')).toBe(title);
			expect(relative(library, file!).split('/')[0]).toBe(FOLDER[from]);
			expect(readFacts(id)!.kind).toEqual({ is: from, set: null, source: null });
			expect(
				db.prepare(`SELECT folder FROM anime_series WHERE series_id = ?`).pluck().get(id)
			).toBe(`${FOLDER[from]}/${title}`);
			// Nothing of it is left in the other kind's folder.
			expect(existsSync(join(library, FOLDER[to], title))).toBe(false);
		};
		stands();
		await index.runImport(library, { now: 2_000, covers: false });
		stands();
	});

	it('into the folder it had picked before, whatever its title says since', async () => {
		const { id, entry } = listed('anime', 'Renamed Since');
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, 'Anime/First Name')`).run(
			id
		);
		await go(id, 'movie');
		await download(id, entry, 'words');
		expect(await back(id)).toBe(true);
		expect(relative(library, episodeFile(entry)!)).toBe(
			'Anime/First Name/Season 01/First Name S01E01.mkv'
		);
	});

	it('its UNDO takes back a folder picked for a download that never came', async () => {
		const { id } = listed('anime', 'Never Came');
		await go(id, 'show');
		seriesFolder(db, db.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as never);
		expect(await back(id)).toBe(true);
		expect(db.prepare(`SELECT 1 FROM anime_series WHERE series_id = ?`).get(id)).toBeUndefined();
	});

	it('its UNDO is refused once its seasons were grouped, with nothing moved', async () => {
		const [a, b] = [
			await series('show', 'Grouped Since', [1]),
			await series('anime', 'With This', [1])
		];
		await go(a.id, 'anime');
		mergeSeasons({ seriesIds: [a.id, b.id], name: 'Grouped Since' });
		const was = disk();
		await expect(back(a.id)).rejects.toThrow(/grouped/);
		expect(disk()).toEqual(was);
		expect(readFacts(a.id)!.kind!.is).toBe('anime');
	});

	it('a tvshow.nfo stays where episodes still are', async () => {
		const a = await series('anime', 'One Of Two', [1]);
		// A second episode’s file nothing in the library knows.
		writeFileSync(join(a.path, 'Season 01', 'stray.mkv'), 'stray');
		await go(a.id, 'movie');
		expect(Object.keys(disk())).toEqual(
			expect.arrayContaining([
				'Anime/One Of Two/tvshow.nfo',
				'Anime/One Of Two/Season 01/stray.mkv'
			])
		);
	});
});

describe('an anime of one episode becomes a film', () => {
	it('laid out flat, and back', async () => {
		const a = await series('anime', 'One Night', [1]);
		const before = { disk: disk(), rows: rows(a.id) };
		expect(plan(a.id, 'movie').changes).toContain('THE EPISODE BECOMES THE FILM');
		await go(a.id, 'movie');
		const film = Object.keys(disk()).filter((p) => p.includes('One Night'));
		expect(film.sort()).toEqual([
			'Movies/One Night/One Night.mkv',
			'Movies/One Night/One Night.nfo'
		]);
		await back(a.id);
		expect(disk()).toEqual(before.disk);
		expect(rows(a.id)).toEqual(before.rows);
	});
	it('but not one of several', async () => {
		const a = await series('anime', 'Three Nights', [3]);
		expect(plan(a.id, 'movie')).toMatchObject({
			refused: 'ONE ENTRY · THIS HAS 3',
			why: { why: 'episodes', n: 3 }
		});
		await expect(go(a.id, 'movie')).rejects.toThrow(/ONE ENTRY/);
	});
	it('and its UNDO waits where more episodes came since than a film holds', async () => {
		const f = await series('movie', 'Grew Since', [1]);
		await go(f.id, 'show');
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 2, 'Ep. 2', 0)`
		).run(f.id);
		const was = disk();
		await expect(back(f.id)).rejects.toThrow(/2 episodes/);
		expect(disk()).toEqual(was);
		expect(readFacts(f.id)!.kind!.is).toBe('show');
	});
});

describe('what is refused, with nothing moved', () => {
	const stays = async (id: number, to: Kind, why: RegExp) => {
		const was = { disk: disk(), rows: rows(id) };
		await expect(go(id, to)).rejects.toThrow(why);
		expect({ disk: disk(), rows: rows(id) }).toEqual(was);
	};

	it('a file on its way, and its UNDO too; one that failed is not on its way', async () => {
		const a = await series('anime', 'On Its Way', [2]);
		const queue = db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, state, done_pages, pages, queued_at) VALUES (?, ?, 1, ?, 64, 100, 0)`
		);
		queue.run(a.entries[1], a.id, 'downloading');
		expect(plan(a.id, 'show').busy).toBe('DOWNLOADING · 64%');
		await stays(a.id, 'show', /downloading · 64%/);
		db.prepare(`UPDATE download_queue SET state = 'queued'`).run();
		expect(plan(a.id, 'show').busy).toBe('QUEUED');
		db.prepare(`UPDATE download_queue SET state = 'failed'`).run();
		expect(plan(a.id, 'show').busy).toBeNull();
		await go(a.id, 'show');
		db.prepare(`UPDATE download_queue SET state = 'downloading'`).run();
		const was = disk();
		await expect(back(a.id)).rejects.toThrow(/downloading/);
		expect(disk()).toEqual(was);
		db.prepare(`DELETE FROM download_queue`).run();
		expect(await back(a.id)).toBe(true);
	});

	it('a show grouped from seasons, and one whose season has a folder of its own', async () => {
		const [a, b] = [await series('anime', 'Part One', [1]), await series('anime', 'Part Two', [1])];
		mergeSeasons({ seriesIds: [a.id, b.id], name: 'Both Parts' });
		expect(plan(a.id, 'show')).toMatchObject({
			refused: '2 SEASONS GROUPED · UNGROUP FIRST',
			why: { why: 'grouped', n: 2 }
		});
		await stays(a.id, 'show', /UNGROUP/);
		const c = await series('anime', 'Apart', [1]);
		db.prepare(
			`INSERT INTO series_season_facts (series_id, season, origin_key, folder) VALUES (?, 2, 'aniyomi:8:/x', 'Anime/Elsewhere')`
		).run(c.id);
		expect(plan(c.id, 'show').why).toEqual({ why: 'folders', n: 1 });
		await stays(c.id, 'show', /FOLDER/);
	});

	it('a kind its source can’t serve, or of another medium', async () => {
		const a = await series('anime', 'Only Video', [1]);
		expect(ks.kindSwitchTargets('anime', 'aniyomi')).toEqual(['movie', 'show']);
		expect(ks.kindSwitchTargets('show')).toEqual(['anime', 'movie']);
		expect(ks.kindSwitchTargets('anime', 'mihon')).toEqual([]);
		expect(ks.kindSwitchTargets('manga')).toEqual([]);
		expect(ks.planKindSwitch(a.id, 'manga', library, db)).toBeNull();
		await stays(a.id, 'manga', /not a kind/);
		await stays(a.id, 'anime', /not a kind/);
	});

	it('where no file can move: an edition that keeps none, with one to move', async () => {
		const a = await series('anime', 'Elsewhere Kept', [1]);
		expect(ks.planKindSwitch(a.id, 'show', library, db, 'local')!.here).toBe(false);
		await expect(ks.switchKind(a.id, 'show', library, db, 1, 'local')).rejects.toThrow(/not yet/);
		db.prepare(`UPDATE entries SET available = 0 WHERE series_id = ?`).run(a.id);
		expect(ks.planKindSwitch(a.id, 'show', library, db, 'local')!.here).toBe(true);
	});

	it('while the library is being read, which would write the old place back', async () => {
		const a = await series('anime', 'Being Read', [1]);
		const scan = index.runImport(library, { now: 700, covers: false });
		await expect(go(a.id, 'show')).rejects.toThrow(/being read/);
		await scan;
		await go(a.id, 'show');
		const again = index.runImport(library, { now: 701, covers: false });
		await expect(back(a.id)).rejects.toThrow(/being read/);
		await again;
		expect(await back(a.id)).toBe(true);
	});

	it('a kind changed again since: the old UNDO is refused, and nothing moves', async () => {
		const a = await series('anime', 'Twice Over', [1]);
		await go(a.id, 'show');
		db.prepare(`UPDATE series SET kind = 'anime' WHERE id = ?`).run(a.id);
		await expect(ks.undoKindSwitch(a.id, library, db, 500)).rejects.toThrow(RELINKED);
		await expect(back(a.id)).rejects.toThrow(RELINKED);
	});
});

describe('a switch that fails leaves every file and every row where it was', () => {
	const fails = async (id: number, to: Kind, why: RegExp) => {
		const was = { disk: disk(), rows: rows(id) };
		await expect(go(id, to)).rejects.toThrow(why);
		expect({ disk: disk(), rows: rows(id) }).toEqual(was);
		expect(db.prepare(`SELECT 1 FROM settings WHERE key = ?`).get(MOVING)).toBeUndefined();
	};

	it('when the database won’t take it, one folder or file by file', async () => {
		db.exec(
			`CREATE TEMP TRIGGER no_switch BEFORE UPDATE OF kind ON series BEGIN SELECT RAISE(ABORT, 'disk is full'); END`
		);
		try {
			await fails((await series('anime', 'Full Disk', [2])).id, 'show', /disk is full/);
			await fails((await series('anime', 'Full Disk Film', [1])).id, 'movie', /disk is full/);
		} finally {
			db.exec(`DROP TRIGGER no_switch`);
		}
		// The folder it would have gone to isn't left behind, empty.
		expect(existsSync(join(library, 'Movies/Full Disk Film'))).toBe(false);
	});

	it('when a file won’t move after others did', async () => {
		const a = await series('anime', 'Half Way', [1]);
		// The episode and its NFO go; the poster is in a folder that gives nothing up.
		writeFileSync(join(a.path, 'poster.jpg'), 'poster');
		expect(plan(a.id, 'movie').moves).toHaveLength(3);
		chmodSync(a.path, 0o555);
		try {
			await fails(a.id, 'movie', /EACCES/);
		} finally {
			chmodSync(a.path, 0o755);
		}
		expect(existsSync(join(library, 'Movies/Half Way'))).toBe(false);
	});

	it('when the UNDO does: the show stays whole, and can be undone later', async () => {
		const a = await series('anime', 'Undone Late', [1]);
		const first = disk();
		await go(a.id, 'show');
		const was = { disk: disk(), rows: rows(a.id) };
		// Another series took the old folder's name since.
		mkdirSync(a.path, { recursive: true });
		await expect(back(a.id)).rejects.toThrow(/already there/);
		expect({ disk: disk(), rows: rows(a.id) }).toEqual(was);
		rmSync(a.path, { recursive: true });
		expect(await back(a.id)).toBe(true);
		expect(disk()).toEqual(first);
	});

	it('when the server stopped between two renames: the next scan or switch puts the files back first', async () => {
		const a = await series('anime', 'Cut Short', [1]);
		const was = disk();
		const moves = plan(a.id, 'movie').moves;
		const cut = () => {
			mkdirSync(dirname(moves[0].to), { recursive: true });
			writeFileSync(moves[0].to, readFileSync(moves[0].from));
			rmSync(moves[0].from);
			db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run(
				MOVING,
				JSON.stringify(moves)
			);
		};
		cut();
		await index.runImport(library, { now: 800, covers: false });
		expect(disk()).toEqual(was);
		expect(db.prepare(`SELECT available FROM entries WHERE id = ?`).get(a.entries[0])).toEqual({
			available: 1
		});
		cut();
		await go(a.id, 'show');
		expect(Object.keys(disk())).toContain('Shows/Cut Short/Season 01/Cut Short S01E01.mkv');
		settleMoves(db);
	});

	it('a folder of the reader’s own with that name is never moved into', async () => {
		const a = await series('anime', 'Same Name', [1]);
		mkdirSync(join(library, 'Shows/Same Name'), { recursive: true });
		writeFileSync(join(library, 'Shows/Same Name/mine.txt'), 'mine');
		expect(plan(a.id, 'show').folder.to).toBe('Shows/Same Name (2)');
		await go(a.id, 'show');
		expect(disk()['Shows/Same Name/mine.txt']).toBe('mine');
		await back(a.id);
		expect(readdirSync(join(library, 'Shows/Same Name'))).toEqual(['mine.txt']);
	});
});

describe('a highlight of it', () => {
	it('says its entry by the kind it is now, and again by the one it was', async () => {
		const f = await series('movie', 'Clipped', [1]);
		const cols = db
			.prepare(
				`SELECT name, type, "notnull" AS need, dflt_value AS d FROM pragma_table_info('highlights')`
			)
			.all() as { name: string; type: string; need: number; d: unknown }[];
		const row: Record<string, unknown> = {
			kind: 'clip',
			series_id: f.id,
			entry_id: f.entries[0],
			series_kind: 'movie'
		};
		for (const c of cols)
			if (c.need && c.d === null && !(c.name in row) && c.name !== 'id')
				row[c.name] = c.type === 'TEXT' ? '' : 0;
		db.prepare(
			`INSERT INTO highlights (${Object.keys(row)}) VALUES (${Object.keys(row).map((k) => `@${k}`)})`
		).run(row);
		const says = () =>
			(
				db.prepare(`SELECT series_kind AS k FROM highlights WHERE series_id = ?`).get(f.id) as {
					k: string;
				}
			).k;
		await go(f.id, 'show');
		expect(says()).toBe('show');
		await back(f.id);
		expect(says()).toBe('movie');
	});
});

describe('UNDO takes back only its own switch: switched, linked or decided since, it is refused', () => {
	const undo = (id: number, at: number) => ks.undoKindSwitch(id, library, db, at);
	const where = (id: number) =>
		db.prepare(`SELECT kind, path FROM series WHERE id = ?`).get(id) as {
			kind: Kind;
			path: string;
		};

	it('a LINK in its new catalogue since: refused, the link stands, and the files stay', async () => {
		const a = await series('show', 'Linked Since', [1, 2]);
		await go(a.id, 'anime');
		const moved = where(a.id);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at) VALUES (?, 1, 1, 4, 'review', 'E', 600)`
		).run(a.id);
		await expect(undo(a.id, 500)).rejects.toThrow(RELINKED);
		expect(where(a.id)).toEqual(moved);
		expect(existsSync(moved.path)).toBe(true);
		expect(
			db.prepare(`SELECT COUNT(*) FROM series_season_links WHERE series_id = ?`).pluck().get(a.id)
		).toBe(1);

		const b = await series('show', 'Linked Whole', [1]);
		await go(b.id, 'anime');
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at) VALUES (?, 21, 22, 'review', 600)`
		).run(b.id);
		await expect(undo(b.id, 500)).rejects.toThrow(RELINKED);
		expect(where(b.id).kind).toBe('anime');
	});

	it('switched back and forth since (another tab): the first UNDO is refused, the last one’s is not', async () => {
		const a = await series('anime', 'Back And Forth', [1]);
		await go(a.id, 'show');
		await ks.switchKind(a.id, 'anime', library, db, 501);
		await ks.switchKind(a.id, 'show', library, db, 502);
		await expect(undo(a.id, 500)).rejects.toThrow(RELINKED);
		expect(where(a.id).kind).toBe('show');
		expect(await undo(a.id, 502)).toBe(true);
		expect(where(a.id).kind).toBe('anime');
		expect(await undo(a.id, 502)).toBe(false);
	});

	it('its kind set again since, by another hand: refused', async () => {
		const a = await series('anime', 'Set Again', [1]);
		await go(a.id, 'show');
		expect(readFacts(a.id)!.kind).toEqual({ is: 'show', set: 500, source: 'anime' });
		const kind = (set: number, source: Kind) =>
			writeFacts(a.id, { ...readFacts(a.id)!, kind: { is: 'show', set, source } }, db);
		kind(600, 'anime');
		await expect(undo(a.id, 500)).rejects.toThrow(RELINKED);
		expect(where(a.id).kind).toBe('show');
		kind(500, 'movie');
		await expect(undo(a.id, 500)).rejects.toThrow(RELINKED);
		// As the switch wrote it again: its own.
		kind(500, 'anime');
		expect(await undo(a.id, 500)).toBe(true);
		expect(where(a.id).kind).toBe('anime');
	});

	it('what its new catalogue’s first search wrote is no act since: UNDO takes the switch back', async () => {
		vi.stubEnv('TMDB_API_KEY', 'k');
		const a = await series('anime', 'Searched After', [1]);
		await go(a.id, 'show');
		await ks.askCatalogue(a.id, db);
		expect(
			db.prepare(`SELECT COUNT(*) FROM tmdb_link_candidates WHERE series_id = ?`).pluck().get(a.id)
		).toBe(1);
		expect(
			db.prepare(`SELECT decision FROM tmdb_link_searches WHERE series_id = ?`).pluck().get(a.id)
		).toBeNull();
		expect(await undo(a.id, 500)).toBe(true);
		expect(where(a.id).kind).toBe('anime');

		const b = await series('show', 'Searched Seasons', [1, 2]);
		await go(b.id, 'anime');
		await ks.askCatalogue(b.id, db);
		expect(
			db
				.prepare(`SELECT COUNT(*) FROM season_link_candidates WHERE series_id = ?`)
				.pluck()
				.get(b.id)
		).toBe(2);
		expect(await undo(b.id, 500)).toBe(true);
		expect(where(b.id).kind).toBe('show');
	});

	it('NONE OF THESE on TMDB since: refused, and the decision stands', async () => {
		vi.stubEnv('TMDB_API_KEY', 'k');
		const a = await series('anime', 'Decided Since', [1]);
		await go(a.id, 'show');
		await ks.askCatalogue(a.id, db);
		tmdbNone(a.id, 600);
		await expect(undo(a.id, 500)).rejects.toThrow(RELINKED);
		expect(
			db.prepare(`SELECT decision FROM tmdb_link_searches WHERE series_id = ?`).pluck().get(a.id)
		).toBe('none');
		expect(where(a.id).kind).toBe('show');
	});

	/**
	 * The series screen's own UNDO post, as series-db calls its actions: the
	 * band posts its switch's moment (`at`), and the action hands it on. A
	 * stale one, or none (`Number(null)` is 0, a moment no switch has), is
	 * refused with the kind as it is; not a number is refused by the action
	 * itself. Its own moment takes the switch back.
	 */
	it('through the series screen’s ?/undoKindSwitch: a stale `at`, none, or not a number is refused, and its own takes it back', async () => {
		type Act = (e: unknown) => Promise<unknown>;
		const screen = await import('../src/routes/series/[id]/+page.server');
		const post = (id: number, at: string | null) => {
			const body = new FormData();
			if (at !== null) body.set('at', at);
			return (screen.actions.undoKindSwitch as unknown as Act)({
				request: new Request(`http://localhost/series/${id}?/undoKindSwitch`, {
					method: 'POST',
					body
				}),
				params: { id: String(id) },
				url: new URL(`http://localhost/series/${id}`),
				cookies: { get: () => undefined }
			});
		};
		const a = await series('anime', 'Posted Back', [1]);
		await go(a.id, 'show');
		const moved = where(a.id);
		for (const wrong of ['501', null, 'x']) {
			expect(await post(a.id, wrong), String(wrong)).toMatchObject({
				status: 409,
				data: { message: RELINKED }
			});
			expect(where(a.id)).toEqual(moved);
		}
		expect(await post(a.id, '500')).toEqual({ kindUndone: true });
		expect(where(a.id).kind).toBe('anime');
	});
});
