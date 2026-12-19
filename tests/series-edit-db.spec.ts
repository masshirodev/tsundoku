import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Msg } from './helpers/protobuf-writer';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tsundoku-edit-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.ENGINE_STORE = join(work, 'store');
process.env.NOVEL_STORE = join(work, 'novel-store');
process.env.COVER_DIR = join(work, 'covers');
mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });

/**
 * Whose each of a series' facts is, through every path that meets the series
 * again (doc/SERIES.md, "How a fact is kept"): one manga, one plugin's novel and
 * one anime with every fact set here, and one of each with none, added from a
 * source through the app's own doors.
 *
 * The stand-in source answers as an extension does, its worst habit included:
 * one that has no title gives back the title it was sent. What it does not do
 * is fail or answer late; the engine's own specs have those.
 */
type Words = { title: string; description: string; status: number };
const STATUS = ['', 'ongoing', 'completed', 'licensed', 'completed', 'cancelled', 'hiatus'];
const says = new Map<string, Words>();
/** A source that has moved its chapters' addresses, so only their names say which is which. */
const moved = new Set<string>();
/** How many chapters each lists. */
const lists = new Map<string, number>();
/** What was asked, with the title it was sent. */
let asked: { method: string; url: string; title?: string }[] = [];
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const CLIP = readFileSync('tests/fixtures/video/clip.webm');
const SELF = 'http://127.0.0.1:34567';

const fakeHost = {
	info: async () => ({ id: 'good', name: 'Good Novels', site: 'https://good.example/' }),
	chapter: async (_file: string, path: string) => ({
		html: `<p>Text of ${path}.</p>`,
		url: new URL(path, 'https://good.example/').href
	}),
	call: async (_file: string, method: string, args: unknown[]) => {
		const path = String(args[0]);
		if (method === 'resolveUrl') return null;
		if (method !== 'parseNovel') throw new Error(`no ${method}`);
		const w = says.get(path)!;
		const word = ['Unknown', 'Ongoing', 'Completed', '', '', 'Cancelled', 'On Hiatus'][w.status];
		return {
			name: w.title,
			path,
			status: word,
			summary: w.description,
			chapters: Array.from({ length: lists.get(path)! }, (_, i) => ({
				name: `Chapter ${i + 1}`,
				path: `${path}/${i + 1}`
			}))
		};
	}
};
vi.mock('$lib/server/novels/plugins', async (original) => ({
	...(await original<typeof import('$lib/server/novels/plugins')>()),
	novelHost: () => fakeHost
}));

const { getDb } = await import('$lib/server/db');
const { runImport } = await import('$lib/server/import');
const { addToLibrary, followNew, sourceMangaId } = await import('$lib/server/engine/backend');
const { addAnime } = await import('$lib/server/engine/anime-source');
const { addNovel, novelMangaId } = await import('$lib/server/novels/source');
const { followNovels } = await import('$lib/server/novels/follow');
const { followAnime } = await import('$lib/server/anime/follow');
const { resolveSeries, runOnce } = await import('$lib/server/engine/worker');
const { runNovelOnce } = await import('$lib/server/novels/downloader');
const { runAnimeOnce } = await import('$lib/server/anime/download');
const { enqueue } = await import('$lib/server/engine/queue');
const { refreshSeries } = await import('$lib/server/refresh');
const { refreshCovers } = await import('$lib/server/covers');
const { search } = await import('$lib/server/library');
const { libraryIndex } = await import('$lib/server/library-sources');
const { linkableByTitle } = await import('$lib/server/catalogue');
const { readFacts, saveSeries, undoSave } = await import('$lib/server/series-edit');
const { newerWord, openedFacts, openedWith } = await import('$lib/library/series-edit');
const { applyMove, applyMoveBack } = await import('$lib/server/move');
const { mergeSeasons, takeOutSeason, ungroupSeasons } = await import('$lib/server/books');
const { writeSeries } = await import('$lib/server/import/write');
const { remember } = await import('$lib/server/import/picked');
const { editUndo } = await import('../src/routes/series/[id]/posted-facts');
const { actions: editActions } = await import('../src/routes/series/[id]/edit/+page.server');
const { backup } = await import('./helpers/mihon-fixture');
import type { SeriesEdit, SeriesFacts, SeriesUndo, Told } from '$lib/library/series-edit';
import type { PlannedSeries } from '$lib/import/plan';

const db = getDb();
const MANGA = '2001';
const ANIME = '7000';
const one = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T;
const all = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as T[];
const facts = (id: number) => readFacts(id)!;
const count = () => one<{ n: number }>(`SELECT COUNT(*) AS n FROM series`).n;
let now = 1_800_000_000_000;
const later = (ms = 1_000) => (now += ms);

let server: Server;
beforeAll(async () => {
	server = createServer((req, res) => {
		if (req.url?.startsWith('/image/'))
			return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(JPEG);
		if (req.url?.startsWith('/video/'))
			return res.writeHead(200, { 'content-type': 'video/webm' }).end(CLIP);
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			type Data = { url: string; title?: string };
			const b = JSON.parse(raw || '{}') as {
				method: string;
				mangaData?: Data;
				animeData?: Data;
			};
			const data = b.animeData ?? b.mangaData;
			const url = data?.url ?? '';
			asked.push({ method: b.method, url, ...(data?.title ? { title: data.title } : {}) });
			const json = (v: unknown) =>
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			if (b.method.startsWith('getDetails')) {
				const w = says.get(url)!;
				return json({ url, ...w, title: w.title || (data?.title ?? '') });
			}
			const listed = Array.from({ length: lists.get(url) ?? 0 }, (_, i) => i + 1).reverse();
			if (b.method === 'getChapterList')
				return json(
					listed.map((n) => ({
						url: `${moved.has(url) ? '/moved' : ''}${url}/${n}`,
						// As a 1.6 source does: no number, and the title in the name.
						name: `${says.get(url)!.title || 'Squad 100'} ${n}`,
						scanlator: null,
						chapter_number: -1
					}))
				);
			if (b.method === 'getEpisodeList')
				return json(
					listed.map((n) => ({ url: `${url}/${n}`, name: `Episode ${n}`, episode_number: n }))
				);
			if (b.method === 'getPageList')
				return json([{ index: 0, url: '', imageUrl: `${SELF}/image/p` }]);
			if (b.method === 'getVideoList')
				return json([{ quality: 'Kwik - 360p', videoUrl: `${SELF}/video/clip.webm` }]);
			res.writeHead(404).end('{}');
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	for (const [pkg, kind, id, name] of [
		['e2e.manga', 'manga', MANGA, 'Open Source'],
		['e2e.manga2', 'manga', '2002', 'Other Source'],
		['e2e.anime', 'anime', ANIME, 'Open Anime']
	]) {
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES (?, ?, ?, 1, '1.0', '16', ?, 0, 0, '')`
		).run(pkg, name, kind, pkg.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
		).run(id, pkg, name);
	}
	db.prepare(
		`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
		VALUES ('good', 'Good Novels', 'https://good.example/', 'en', '1.0.0', 'h1', 0, 0, '')`
	).run();
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
	rmSync(work, { recursive: true, force: true });
});

type Family = 'manga' | 'novel' | 'anime';
function atSource(url: string, title: string, chapters = 2) {
	says.set(url, { title, description: `What the source says of ${title}.`, status: 1 });
	lists.set(url, chapters);
}
async function add(family: Family, url: string, title: string, chapters = 2): Promise<number> {
	atSource(url, title, chapters);
	if (family === 'novel') return addNovel(novelMangaId('ln:good', url), now);
	if (family === 'anime') return addAnime(sourceMangaId(ANIME, url), now);
	return addToLibrary(sourceMangaId(MANGA, url), now);
}
/** A save as the page makes one: from the facts it opened with. */
function edit(id: number, over: Partial<Record<Told, string>>, names?: [string[], string[]]) {
	const k = facts(id);
	const e: SeriesEdit = {};
	for (const [f, to] of Object.entries(over) as [Told, string][])
		e[f] = { was: openedWith(k, f), to };
	if (names)
		e.names = { was: { names: k.names, set: k.set.names }, add: names[0], remove: names[1] };
	const s = saveSeries(id, e, false, later());
	if (s?.kind !== 'saved') throw new Error(JSON.stringify(s));
	return s;
}
const MINE = { title: 'My Name For It', description: 'My words.', status: 'hiatus' };
const shown = ({ title, description, status }: SeriesFacts) => ({ title, description, status });
const words = (url: string) => {
	const w = says.get(url)!;
	// A plugin's own word for it, kept as it says it.
	const status = w.status === 6 && url.startsWith('/novel/') ? 'on-hiatus' : STATUS[w.status];
	return { title: w.title, description: w.description, status };
};
const download = async (family: Family, id: number, n: number) => {
	const e = one<{ id: number }>(
		`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1 OFFSET ?`,
		id,
		n - 1
	);
	enqueue([e.id], now, db);
	const d = { db, library, now: () => now };
	const run =
		family === 'manga'
			? runOnce(d)
			: family === 'anime'
				? runAnimeOnce(d)
				: runNovelOnce({ ...d, pause: async () => {}, fetchImage: async () => null });
	expect(await run).toBe(1);
	// Attached by a scan, which reads the file back.
	await runImport(library, { now: later(), covers: false });
	expect(one(`SELECT available FROM entries WHERE id = ?`, e.id)).toEqual({ available: 1 });
};

describe.each(['manga', 'novel', 'anime'] as const)('a %s, through every path', (family) => {
	const mine = `/${family}/mine`;
	const theirs = `/${family}/theirs`;
	let set = 0;
	let unset = 0;
	let total = 0;
	let names: string[] = [];
	const comic = family === 'manga';
	/** The set one shows what was typed, the other what the source says now, and neither has a twin. */
	const holds = () => {
		expect(shown(facts(set))).toEqual(MINE);
		expect(facts(set).names).toEqual(names);
		expect(facts(set).source).toEqual(words(mine));
		expect(shown(facts(unset))).toEqual(words(theirs));
		expect(facts(unset).set).toEqual({ title: null, names: null, description: null, status: null });
		// Its kind too, where a save can change one: nothing that reads the source sets it back.
		expect(facts(set).kind).toMatchObject(
			comic ? { is: 'manhwa', source: 'manga' } : { set: null }
		);
		expect(facts(unset).kind).toMatchObject({ set: null });
		expect(count()).toBe(total);
	};
	const speak = (round: string, status: number) => {
		for (const url of [mine, theirs])
			says.set(url, { title: `${round} of ${url}`, description: `${round}, again.`, status });
	};

	beforeAll(async () => {
		set = await add(family, mine, `The First Title ${family}`);
		unset = await add(family, theirs, `Another Title ${family}`);
		total = count();
		edit(set, MINE, [['Added Name'], []]);
		if (comic) saveSeries(set, { kind: { was: 'manga', to: 'manhwa' } }, false, later());
		names = [`The First Title ${family}`, 'Added Name'];
	});

	it('is as it was saved', holds);

	it('a REFRESH with other words and nothing new: only the source’s side of what is set here', async () => {
		speak('Second', 2);
		asked = [];
		for (const id of [set, unset])
			expect(await refreshSeries(id, later())).toMatchObject({ added: 0 });
		// Never asked with a name given here, which an extension could hand back as its own.
		expect(asked.map((a) => a.title)).not.toContain(MINE.title);
		holds();
		expect(newerWord(facts(set), 'title')).toBe(`Second of ${mine}`);
	});

	it('a REFRESH that brings a chapter too', async () => {
		speak('Third', 5);
		for (const url of [mine, theirs]) lists.set(url, 3);
		for (const id of [set, unset])
			expect(await refreshSeries(id, later())).toMatchObject({ added: 1 });
		holds();
		expect(
			all(`SELECT position FROM entries WHERE series_id = ? ORDER BY position`, unset)
		).toEqual([{ position: 1 }, { position: 2 }, { position: 3 }]);
	});

	it('FOLLOW’s own turn', async () => {
		speak('Fourth', 6);
		db.prepare(`UPDATE series SET followed_at = 1 WHERE id IN (?, ?)`).run(set, unset);
		later(7 * 60 * 60 * 1000);
		const turn = { manga: followNew, novel: followNovels, anime: followAnime }[family];
		expect((await turn(now)).series).toBe(2);
		db.prepare(`UPDATE series SET followed_at = NULL`).run();
		holds();
	});

	it('a source that answers no title, a blank synopsis and no status says nothing', async () => {
		const before = [facts(set), facts(unset)];
		const kept = [says.get(mine)!, says.get(theirs)!];
		for (const url of [mine, theirs]) says.set(url, { title: '', description: ' ', status: 0 });
		for (const id of [set, unset]) await refreshSeries(id, later());
		expect([facts(set), facts(unset)]).toEqual(before);
		says.set(mine, kept[0]);
		says.set(theirs, kept[1]);
		holds();
	});

	it('a cover pass', async () => {
		await refreshCovers({ ids: [set, unset], remote: false });
		holds();
	});

	it('a download, its file read back by two scans: our own words are not the source’s', async () => {
		await download(family, set, 1);
		await download(family, unset, 1);
		await runImport(library, { now: later(), covers: false });
		holds();
	}, 60_000);

	it('a synopsis emptied here stays empty, and is not filled from the file or the source', async () => {
		const s = edit(set, { description: '' });
		await runImport(library, { now: later(), covers: false });
		await refreshSeries(set, later());
		expect(facts(set).description).toBe('');
		undoSave(s.undo, false);
		holds();
	});

	it('USE THE SOURCE’S has the source’s words of now, its title among no names', async () => {
		const k = facts(set);
		const s = saveSeries(
			set,
			{
				title: { was: openedWith(k, 'title'), source: true },
				description: { was: openedWith(k, 'description'), source: true },
				status: { was: openedWith(k, 'status'), source: true }
			},
			false,
			later()
		);
		expect(s?.kind).toBe('saved');
		expect(shown(facts(set))).toEqual(words(mine));
		expect(facts(set).names).toEqual([...names, MINE.title]);
	});
});

describe('a backup of another app', () => {
	const url = '/manga/from-backup';
	const manga = (title: string, description: string, status: number): Msg => [
		[1, BigInt(MANGA)],
		[2, url],
		[3, title],
		[6, description],
		[8, status],
		[
			16,
			[
				[1, `${url}/1`],
				[2, 'Chapter 1'],
				[9, { f32: 1 }]
			]
		],
		[17, 1]
	];
	const put = (day: string, m: Msg) =>
		writeFileSync(
			join(library, 'Mihon', 'autobackup', `app.mihon_2026-11-${day}_08-00.tachibk`),
			gzipSync(backup([], [m]))
		);
	const scan = () => runImport(library, { now: later(), covers: false });
	let id = 0;

	it('makes the series, and a newer one with other words speaks for the source', async () => {
		put('01', manga('Backed Up', 'As the backup had it.', 1));
		await scan();
		id = one<{ id: number }>(
			`SELECT id FROM series WHERE origin_key = ?`,
			`mihon:${MANGA}:${url}`
		).id;
		expect(shown(facts(id))).toEqual({
			title: 'Backed Up',
			description: 'As the backup had it.',
			status: 'ongoing'
		});
		put('02', manga('Backed Up Again', 'Other words.', 2));
		const before = count();
		await scan();
		expect(shown(facts(id))).toEqual({
			title: 'Backed Up Again',
			description: 'Other words.',
			status: 'completed'
		});
		expect(facts(id).names).toEqual(['Backed Up']);
		expect(count()).toBe(before);
	});

	it('read again at each RESCAN, does not take back what the source said since', async () => {
		atSource(url, 'The Source’s Own', 1);
		await refreshSeries(id, later());
		expect(facts(id).title).toBe('The Source’s Own');
		await scan();
		await scan();
		expect(shown(facts(id))).toEqual(words(url));
	});

	it('never writes over what is set here', async () => {
		edit(id, MINE);
		saveSeries(id, { kind: { was: 'manga', to: 'manhwa' } }, false, later());
		put('03', manga('A Third Title', 'Third words.', 5));
		await scan();
		expect(shown(facts(id))).toEqual(MINE);
		expect(facts(id).kind).toMatchObject({ is: 'manhwa', source: 'manga' });
		expect(facts(id).source).toEqual({
			title: 'A Third Title',
			description: 'Third words.',
			status: 'cancelled'
		});
	});

	it('says nothing by a key the series left', async () => {
		atSource('/manga/elsewhere', 'The Other Source’s', 1);
		applyMove(
			id,
			{
				key: 'mihon:2002:/manga/elsewhere',
				source: 'Other Source',
				sourceId: '2002',
				url: '/manga/elsewhere'
			},
			[
				{
					number: 1,
					season: null,
					title: 'Chapter 1',
					url: '/manga/elsewhere/1',
					name: 'Chapter 1',
					uploaded: 0,
					order: 0
				}
			],
			{ now: later() }
		);
		const before = facts(id);
		put('04', manga('A Fourth Title', 'Fourth words.', 1));
		const n = count();
		await scan();
		expect(facts(id)).toEqual(before);
		expect(count()).toBe(n);
	});
});

describe('a backup that holds a moved series by both its keys', () => {
	it('is read again at each RESCAN, and takes back nothing the source said since', async () => {
		const [A, B] = ['/manga/twice-a', '/manga/twice-b'];
		const id = await add('manga', A, 'Twice At A', 1);
		atSource(B, 'Twice At B', 1);
		const target = {
			key: `mihon:2002:${B}`,
			source: 'Other Source',
			sourceId: '2002',
			url: B
		};
		const chapter = {
			number: 1,
			season: null,
			title: 'Chapter 1',
			url: `${B}/1`,
			name: 'Chapter 1',
			uploaded: 0,
			order: 0
		};
		applyMove(id, target, [chapter], { now: later() });
		edit(id, { title: 'Twice' });
		const entry = (source: string, url: string, title: string): Msg => [
			[1, BigInt(source)],
			[2, url],
			[3, title],
			[6, `What the backup says of ${title}.`],
			[8, 2],
			[
				16,
				[
					[1, `${url}/1`],
					[2, 'Chapter 1'],
					[9, { f32: 1 }]
				]
			],
			[17, 1]
		];
		const both = [entry(MANGA, A, 'Old At A'), entry('2002', B, 'Old At B')];
		const scan = () => runImport(library, { now: later(), covers: false });
		// In either order: whichever comes last, the key it holds now is the one heard.
		for (const [day, list] of [
			['05', both],
			['06', [...both].reverse()]
		] as const) {
			writeFileSync(
				join(library, 'Mihon', 'autobackup', `app.mihon_2026-11-${day}_08-00.tachibk`),
				gzipSync(backup([], [...list]))
			);
			await scan();
			says.set(B, { title: `Newer At B ${day}`, description: `Newer ${day}.`, status: 1 });
			await refreshSeries(id, later());
			const after = facts(id);
			expect(after).toMatchObject({
				title: 'Twice',
				description: `Newer ${day}.`,
				status: 'ongoing',
				source: { title: `Newer At B ${day}` }
			});
			await scan();
			await scan();
			expect(facts(id)).toEqual(after);
		}
	});
});

describe('the source’s own title, taken off the other names', () => {
	const url = '/manga/squad';
	let id = 0;
	beforeAll(async () => {
		id = await add('manga', url, 'Squad 100', 2);
		edit(id, { title: 'My Squad' });
		edit(id, {}, [[], ['Squad 100']]);
	});

	it('is off the list and out of the search', () => {
		expect(facts(id).names).toEqual([]);
		expect(search('Squad 100', false).titles.map((t) => t.id)).not.toContain(id);
		expect(search('My Squad', false).titles.map((t) => t.id)).toContain(id);
	});

	it('still tells its chapters apart by their names', async () => {
		moved.add(url);
		const unmatched = await resolveSeries(id, { db, now: () => later() }, true);
		moved.delete(url);
		expect(unmatched).toEqual([]);
	});

	it('still numbers its chapters', async () => {
		lists.set(url, 4);
		db.prepare(`DELETE FROM engine_chapters`).run();
		expect(await refreshSeries(id, later())).toMatchObject({ added: 2 });
		// "Squad 100 4" is chapter 4, never chapter 100.
		expect(all(`SELECT position FROM entries WHERE series_id = ? ORDER BY position`, id)).toEqual(
			[1, 2, 3, 4].map((position) => ({ position }))
		);
	});

	it('is still matched: SAME TITLE, the catalogue', () => {
		expect(libraryIndex(false).sameTitle('mihon:999:/x', 'Squad 100')).toBe(MANGA);
		expect(
			linkableByTitle()
				.get('squad 100')
				?.map((r) => r.id)
		).toEqual([id]);
	});

	it('is still matched by a server’s feed and by a pasted entry, and drawn by neither review', async () => {
		const { sameTitleElsewhere } = await import('$lib/server/opds/library');
		expect(sameTitleElsewhere('opds:x', 'Squad 100', false)).not.toBeNull();
		const { asReviewCandidate, reviewItem } = await import('$lib/server/catalogue');
		const { candidate } = {
			candidate: {
				anilistId: 5,
				malId: null,
				title: 'Squad 100',
				alts: [],
				format: 'MANGA',
				country: 'JP',
				year: 2020,
				status: 'RELEASING',
				chapters: 4,
				volumes: null,
				episodes: null,
				cover: null
			}
		};
		const item = reviewItem(id, false)!;
		expect(item.alts).toEqual([]);
		expect(asReviewCandidate(item, candidate as never).why).toContain('SHARES SQUAD · 100');

		const { tmdbReviewItem } = await import('$lib/server/tmdb-links');
		db.prepare(`UPDATE series SET kind = 'movie' WHERE id = ?`).run(id);
		db.prepare(
			`INSERT INTO tmdb_link_candidates (series_id, tmdb_id, rank, data) VALUES (?, 9, 0, ?)`
		).run(
			id,
			JSON.stringify({
				id: 9,
				media: 'movie',
				title: 'Squad 100',
				originalTitle: 'Squad 100',
				year: null
			})
		);
		const film = tmdbReviewItem(id)!;
		db.prepare(`DELETE FROM tmdb_link_candidates`).run();
		db.prepare(`UPDATE series SET kind = 'manga' WHERE id = ?`).run(id);
		expect(film.alts).toEqual([]);
		expect(film.candidates.map((c) => c.exact)).toEqual([true]);
	});

	it('is what USE THE SOURCE’S gives, and stays off the list when the source offers it again', async () => {
		const k = facts(id);
		saveSeries(id, { title: { was: openedWith(k, 'title'), source: true } }, false, later());
		expect(facts(id).title).toBe('Squad 100');
		says.set(url, { ...says.get(url)!, title: 'Squad 200' });
		await refreshSeries(id, later());
		expect(facts(id).title).toBe('Squad 200');
		expect(facts(id).names).toEqual(['My Squad']);
	});
});

describe('a source that renames a series', () => {
	it('has its one new chapter numbered under the new title too', async () => {
		const url = '/manga/numbered';
		const id = await add('manga', url, 'Route 66', 2);
		says.set(url, { ...says.get(url)!, title: 'Route 77' });
		lists.set(url, 3);
		expect(await refreshSeries(id, later())).toMatchObject({ added: 1 });
		expect(facts(id)).toMatchObject({ title: 'Route 77', names: ['Route 66'] });
		expect(all(`SELECT position FROM entries WHERE series_id = ? ORDER BY position`, id)).toEqual(
			[1, 2, 3].map((position) => ({ position }))
		);
	});
});

describe('a folder’s series and the one a backup names', () => {
	const rootId = () => one<{ id: number }>(`SELECT id FROM roots WHERE name = 'Mihon'`).id;
	/** A plan as the importers make it: one chapter, in a folder or named by a backup. */
	const plan = (key: string, title: string, dir: string | null): PlannedSeries => ({
		originKey: key,
		folder: { source: 'Open Source', title: dir ?? title },
		source: 'mihon',
		title,
		kind: 'manga',
		rating: 0,
		favourite: false,
		hidden: false,
		shelves: [],
		tags: [{ namespace: 'source', value: 'Open Source' }],
		description: dir ? '' : `The backup’s words of ${title}.`,
		status: '',
		direction: null,
		addedAt: now,
		sourceUrl: '',
		path: dir ? join(work, 'elsewhere', dir) : '',
		entries: [
			{
				position: 1,
				label: 'Ch. 1',
				title: '',
				sourceUrl: dir ? `https://example.org/${dir}/1` : `/${title}/1`,
				available: dir !== null,
				file: dir ? '1.cbz' : '',
				bytes: 1,
				pageCount: 1,
				addedAt: now,
				readAt: null,
				lastPosition: null,
				lastOpenedAt: null,
				history: null
			}
		]
	});
	const write = (p: PlannedSeries, deviceRoot = join(library, 'Mihon')) =>
		writeSeries(p, { rootId: rootId(), jobId: null, now: later(), deviceRoot }, db);
	const byKey = (key: string) =>
		one<{ id: number } | undefined>(`SELECT id FROM series WHERE origin_key = ?`, key)?.id;

	it('keep what was set on the folder’s, and the backup’s first words are nothing newer', () => {
		write(plan('mihon-dir:Open Source (EN)/Kept Folder', 'Kept Folder', 'Kept Folder'));
		const id = byKey('mihon-dir:Open Source (EN)/Kept Folder')!;
		edit(id, { title: 'My Folder' });
		const key = `mihon:${MANGA}:/kept`;
		write({
			...plan(key, 'Kept Folder: The Full Title', null),
			folder: { source: 'Open Source', title: 'Kept Folder' }
		});
		expect(byKey(key)).toBe(id);
		expect(facts(id)).toMatchObject({
			title: 'My Folder',
			description: 'The backup’s words of Kept Folder: The Full Title.',
			source: { title: 'Kept Folder: The Full Title' }
		});
		expect(newerWord(facts(id), 'title')).toBeNull();
	});

	it('are one by a title the source has changed since', () => {
		const key = `mihon:${MANGA}:/renamed-there`;
		write(plan(key, 'Old There', null));
		const id = byKey(key)!;
		write(plan(key, 'New There', null));
		expect(facts(id)).toMatchObject({ title: 'New There', names: ['Old There'] });
		const before = count();
		write(plan('mihon-dir:Open Source (EN)/Old There', 'Old There', 'Old There'));
		expect(count()).toBe(before);
	});

	it('a status set here to none by a file is not filled either', () => {
		const key = `mihon:${MANGA}:/none`;
		write(plan(key, 'No Status', null));
		const id = byKey(key)!;
		db.prepare(`UPDATE series SET status = '', status_set_at = 5 WHERE id = ?`).run(id);
		write({ ...plan(key, 'No Status', null), status: 'ongoing' });
		expect(facts(id).status).toBe('');
	});
});

describe('a save and its UNDO', () => {
	let id = 0;
	/** The series and all that hangs off it, its facts aside. */
	const rest = () => {
		const s = one<Record<string, unknown>>(`SELECT * FROM series WHERE id = ?`, id);
		for (const c of Object.keys(s))
			if (
				/^(title|alt_titles|description|status|source_title|names_|seen_)|_set_at$|source_(description|status)/.test(
					c
				)
			)
				delete s[c];
		const tables = all<{ name: string }>(
			`SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name = 'series_id'`
		).map((t) => t.name);
		return [s, ...tables.map((t) => [t, all(`SELECT * FROM ${t} WHERE series_id = ?`, id)])];
	};
	beforeAll(async () => {
		id = await add('manga', '/manga/whole', 'Whole Life', 3);
		const other = await add('manga', '/manga/part', 'Whole Life II', 1);
		db.prepare(`UPDATE series SET rating = 8, favourite = 1 WHERE id = ?`).run(id);
		db.prepare(
			`UPDATE entries SET read_at = 5, rating = 7, last_opened_at = 5 WHERE series_id = ? AND position = 1`
		).run(id);
		db.prepare(`INSERT INTO collections (name, position) VALUES ('Shelf', 0)`).run();
		db.prepare(
			`INSERT INTO collection_series (collection_id, series_id) SELECT id, ? FROM collections WHERE name = 'Shelf'`
		).run(id);
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, title, linked_at) VALUES (?, 31, 'exact', 'Whole Life', 1)`
		).run(id);
		const { createWork } = await import('$lib/server/works');
		createWork({ seriesIds: [id, other], name: 'Whole', now });
	});

	it('touch the facts and nothing else of the series, its id and its hue with it', () => {
		const before = rest();
		const was = facts(id);
		const s = edit(id, MINE, [['Extra'], []]);
		expect(rest()).toEqual(before);
		const back = undoSave(editUndo(JSON.parse(JSON.stringify(s.undo)), id)!, false)!;
		expect(back.back).toEqual(['title', 'names', 'description', 'status']);
		expect(facts(id)).toEqual(was);
		expect(rest()).toEqual(before);
		// Pressed again.
		expect(undoSave(s.undo, false)).toMatchObject({ already: true, back: [], not: [] });
		expect(facts(id)).toEqual(was);
	});

	it('write nothing at all when one fact was changed elsewhere', () => {
		const open = facts(id);
		edit(id, { title: 'From The Phone' });
		const before = facts(id);
		const s = saveSeries(
			id,
			{
				title: { was: openedWith(open, 'title'), to: 'From The Desk' },
				description: { was: openedWith(open, 'description'), to: 'From the desk.' }
			},
			false,
			later()
		);
		expect(s).toEqual({
			kind: 'conflict',
			conflicts: [
				{
					fact: 'title',
					yours: 'From The Desk',
					theirs: 'From The Phone',
					at: before.set.title
				}
			]
		});
		expect(facts(id)).toEqual(before);
	});

	it('answer nothing for a hidden series with reveal off, a browsing record or no series', () => {
		const s = edit(id, { status: 'cancelled' });
		const e: SeriesEdit = { status: { was: openedWith(facts(id), 'status'), to: 'ongoing' } };
		const before = facts(id);
		for (const [off, on] of [
			['hidden = 1', 'hidden = 0'],
			['in_library = 0', 'in_library = 1']
		]) {
			db.prepare(`UPDATE series SET ${off} WHERE id = ?`).run(id);
			expect(saveSeries(id, e, false, later())).toBeNull();
			expect(undoSave(s.undo, false)).toBeNull();
			expect(facts(id)).toEqual(before);
			if (off === 'hidden = 1') expect(undoSave(s.undo, true)?.back).toEqual(['status']);
			db.prepare(`UPDATE series SET ${on} WHERE id = ?`).run(id);
			saveSeries(
				id,
				{ status: { was: openedWith(facts(id), 'status'), to: 'cancelled' } },
				false,
				later()
			);
			Object.assign(before, facts(id));
		}
		expect(saveSeries(999_999, e, true, later())).toBeNull();
	});

	it('the posted UNDO is read field by field, for this series only', () => {
		const s = edit(id, { title: 'Posted' }, [['P'], []]);
		const good = JSON.parse(JSON.stringify(s.undo)) as Record<string, never>;
		expect(editUndo(good, id)).toEqual(s.undo);
		expect(editUndo(good, id + 1)).toBeNull();
		const bad = (path: string, value: unknown) => {
			const copy = JSON.parse(JSON.stringify(good));
			const keys = path.split('.');
			const last = keys.pop()!;
			const at = keys.reduce((o, k) => o[k], copy);
			if (value === undefined) delete at[last];
			else at[last] = value;
			return editUndo(copy, id);
		};
		for (const path of [
			'at',
			'told',
			'names',
			'kept',
			'told.title.was',
			'told.title.now',
			'told.title.given',
			'names.was',
			'names.now',
			'names.old',
			'names.removed'
		])
			for (const value of [undefined, null, { nested: 1 }, 7.5, ['x', 3]])
				expect(bad(path, value), `${path} = ${JSON.stringify(value)}`).toBeNull();
		expect(bad('told.title.was', ' ')).toBeNull();
		expect(bad('told.title.was', 'x'.repeat(2_001))).toBeNull();
		expect(bad('told.title.set', 'now')).toBeNull();
		expect(
			bad('told.description', {
				was: 'x'.repeat(100_001),
				now: '',
				set: null,
				seen: null,
				given: false
			})
		).toBeNull();
		expect(
			bad(
				'names.was',
				Array.from({ length: 501 }, (_, i) => `${i}`)
			)
		).toBeNull();
		undoSave(s.undo, false);
	});
});

describe('MOVE', () => {
	const A = '/manga/moved-a';
	const B = '/manga/moved-b';
	const target = (id: string, url: string) => ({
		key: `mihon:${id}:${url}`,
		source: id === MANGA ? 'Open Source' : 'Other Source',
		sourceId: id,
		url
	});
	const chapters = (url: string) =>
		[1, 2].map((n) => ({
			number: n,
			season: null,
			title: `Chapter ${n}`,
			url: `${url}/${n}`,
			name: `Chapter ${n}`,
			uploaded: 0,
			order: n
		}));

	it('keeps the title, set here from then on when the new source has another, and follows its synopsis and status', async () => {
		const id = await add('manga', A, 'Title At A');
		atSource(B, 'Title At B');
		applyMove(id, target('2002', B), chapters(B), { now: later() });
		expect(shown(facts(id))).toEqual(words(A));
		await refreshSeries(id, later());
		expect(shown(facts(id))).toEqual({ ...words(B), title: 'Title At A' });
		expect(facts(id).set.title).not.toBeNull();
		expect(facts(id).source.title).toBe('Title At B');
		expect(newerWord(facts(id), 'title')).toBeNull();

		// MOVE BACK: the old source says the title that is shown, so it is its own again.
		applyMoveBack(id, chapters(A), { now: later() });
		await refreshSeries(id, later());
		expect(shown(facts(id))).toEqual(words(A));
		expect(facts(id).set).toEqual({ title: null, names: null, description: null, status: null });
		expect(facts(id).names).toEqual([]);
	});

	it('leaves what is set here, and its UNDO doesn’t call the old source’s words the new one’s', async () => {
		const id = await add('manga', '/manga/set-a', 'Set At A');
		const s = edit(id, MINE);
		atSource('/manga/set-b', 'Set At B');
		applyMove(id, target('2002', '/manga/set-b'), chapters('/manga/set-b'), { now: later() });
		expect(shown(facts(id))).toEqual(MINE);
		expect(undoSave(s.undo, false)!.back).toEqual(['title', 'description', 'status']);
		expect(facts(id).title).toBe('Set At A');
		await refreshSeries(id, later());
		expect(shown(facts(id))).toEqual({ ...words('/manga/set-b'), title: 'Set At A' });
	});
});

describe('a show made of seasons', () => {
	const season = (n: number) => `/anime/season-${n}`;
	const ids: number[] = [];
	beforeAll(async () => {
		for (const n of [1, 2, 3]) ids.push(await add('anime', season(n), `Lamps Season ${n}`, 1));
	});

	it('keeps the name it was given, whatever its first season’s source says, and none of its seasons’ words', async () => {
		mergeSeasons({ seriesIds: ids, name: 'Lamps', now: later() });
		expect(facts(ids[0])).toMatchObject({ title: 'Lamps', source: { title: 'Lamps Season 1' } });
		says.set(season(3), { title: 'Third', description: 'Of the third.', status: 5 });
		await refreshSeries(ids[0], later());
		expect(shown(facts(ids[0]))).toEqual({ ...words(season(1)), title: 'Lamps' });
	});

	it.each([
		['typed as its first season is called', 'Lanterns'],
		['left blank', undefined],
		['left with spaces', '  ']
	])('keeps a name %s when that season’s source says another', async (_how, name) => {
		const url = (n: number) => `/anime/lanterns-${name === undefined}-${name?.trim()}-${n}`;
		const seasons = [
			await add('anime', url(1), 'Lanterns', 1),
			await add('anime', url(2), 'Lanterns Season 2', 1),
			await add('anime', url(3), 'Lanterns Season 3', 1)
		];
		const hold = async (show: number, first: string) => {
			expect(facts(show)).toMatchObject({ title: 'Lanterns', names: [] });
			expect(facts(show).set.title).not.toBeNull();
			// It says the very same once, then another.
			says.set(first, { title: 'Lanterns', description: 'A.', status: 1 });
			await refreshSeries(show, later());
			says.set(first, { title: 'Lanterns Season One (TV)', description: 'B.', status: 1 });
			await refreshSeries(show, later());
			expect(facts(show)).toMatchObject({
				title: 'Lanterns',
				names: [],
				description: 'B.',
				source: { title: 'Lanterns Season One (TV)' }
			});
		};
		mergeSeasons({ seriesIds: seasons, name, now: later() });
		await hold(seasons[0], url(1));

		// Apart, the first one is its source's again.
		ungroupSeasons(seasons[0], later());
		expect(facts(seasons[0])).toMatchObject({ title: 'Lanterns', set: { title: null } });
		await refreshSeries(seasons[0], later());
		expect(facts(seasons[0]).title).toBe('Lanterns Season One (TV)');

		// Together again under that name, and the first one leaves.
		mergeSeasons({ seriesIds: seasons, name: 'Lanterns', now: later() });
		expect(takeOutSeason(seasons[0], 1, later())).toBe(seasons[0]);
		expect(facts(seasons[0]).set.title).toBeNull();
		await hold(seasons[1], url(2));
	});

	it('keeps its name when nobody knew what its source said, and that is the name', async () => {
		const pair = [
			await add('anime', '/anime/unknown-1', 'Harbour Season 1', 1),
			await add('anime', '/anime/unknown-2', 'Harbour Season 2', 1)
		];
		mergeSeasons({ seriesIds: pair, name: 'Harbour', now: later() });
		// As migration 92 leaves a show grouped before it.
		db.prepare(
			`UPDATE series SET title_set_at = 0, source_title = NULL, seen_title = NULL WHERE id = ?`
		).run(pair[0]);
		for (const title of ['Harbour', 'Harbour Season 1 (TV)']) {
			says.set('/anime/unknown-1', { title, description: 'C.', status: 1 });
			await refreshSeries(pair[0], later());
		}
		expect(facts(pair[0])).toMatchObject({ title: 'Harbour', set: { title: 0 } });
	});

	it('keeps a title typed back to its first season’s, and gives it back when the page asks for that one', async () => {
		const url = '/anime/typed-back-1';
		const pair = [
			await add('anime', url, 'Beacons', 1),
			await add('anime', '/anime/typed-back-2', 'Beacons Season 2', 1)
		];
		const show = pair[0];
		const refresh = async (title: string) => {
			says.set(url, { title, description: 'E.', status: 1 });
			await refreshSeries(show, later());
		};
		/** SAVE as the page posts it: what it opened with, the title, and whether that was asked for. */
		const post = async (title: string, asked = false) => {
			const form = new FormData();
			form.set('opened', JSON.stringify(openedFacts(facts(show))));
			form.set('title', title);
			if (asked) form.set('asked', '1');
			form.set('description', facts(show).description);
			const request = new Request('http://x/', {
				method: 'POST',
				body: form,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const a = (await editActions.default({
				request,
				params: { id: String(show) },
				cookies: { get: () => undefined }
			} as never)) as { kind: string; undo: SeriesUndo };
			expect(a.kind).toBe('saved');
			return editUndo(JSON.parse(JSON.stringify(a.undo)), show)!;
		};
		mergeSeasons({ seriesIds: pair, name: 'Beacons', now: later() });
		await post('Signals');
		const typed = await post('Beacons');
		expect(facts(show)).toMatchObject({ title: 'Beacons', source: { title: 'Beacons' } });
		await refresh('Beacons S1 (TV)');
		expect(facts(show)).toMatchObject({ title: 'Beacons', source: { title: 'Beacons S1 (TV)' } });
		undoSave(typed, true);
		expect(facts(show).title).toBe('Signals');

		const asked = await post('Beacons S1 (TV)', true);
		expect(facts(show)).toMatchObject({ title: 'Beacons S1 (TV)', set: { title: null } });
		await refresh('Beacons First');
		expect(facts(show).title).toBe('Beacons First');
		undoSave(asked, true);
		expect(facts(show)).toMatchObject({ title: 'Signals', source: { title: 'Beacons First' } });
		await refresh('Beacons');
		expect(facts(show).title).toBe('Signals');
	});

	it('goes on under its name when its first season leaves, over the next season’s own', async () => {
		edit(ids[0], { description: 'Of the show.' });
		const taken = takeOutSeason(ids[0], 1, later());
		expect(facts(taken)).toMatchObject({ title: 'Lamps Season 1', set: { title: null } });
		const show = ids[1];
		expect(facts(show)).toMatchObject({ title: 'Lamps', description: 'Of the show.' });
		await refreshSeries(show, later());
		expect(facts(show)).toMatchObject({
			title: 'Lamps',
			description: 'Of the show.',
			status: STATUS[says.get(season(2))!.status],
			source: { title: 'Lamps Season 2' }
		});
	});

	it('leaves nothing of an absorbed season on the row that holds its id', async () => {
		const a = await add('anime', '/anime/held-1', 'Held Season 1', 1);
		const b = await add('anime', '/anime/held-2', 'Held Season 2', 1);
		edit(b, MINE, [['Extra'], []]);
		// Its kind was set here too: a switch before the two were grouped.
		db.prepare(`UPDATE series SET kind_set_at = 5, source_kind = 'show' WHERE id = ?`).run(b);
		const mine = facts(b);
		mergeSeasons({ seriesIds: [a, b], name: 'Held', now: later() });
		const blank = { title: null, description: null, status: null };
		expect(facts(b)).toEqual({
			title: '',
			names: [],
			description: '',
			status: '',
			set: { ...blank, names: null },
			source: blank,
			seen: blank,
			old: [],
			removed: [],
			kind: { is: 'anime', set: null, source: null }
		});
		ungroupSeasons(a, later());
		expect(facts(b)).toEqual(mine);
		expect(facts(a)).toMatchObject({ title: 'Held Season 1', set: { title: null } });
	});

	it('gives each season back its own facts, from a journal of before they were kept too', () => {
		const show = ids[1];
		const row = one<{ facts: string }>(`SELECT facts FROM season_merges WHERE series_id = ?`, show);
		const old = JSON.parse(row.facts) as {
			snapshots: Record<string, { series: Record<string, unknown> }>;
		};
		for (const snap of Object.values(old.snapshots)) {
			for (const c of Object.keys(snap.series))
				if (/_set_at$|^source_(title|description|status)$|^seen_|^names_|^backup_said$/.test(c))
					delete snap.series[c];
		}
		const first = old.snapshots[String(show)].series;
		first.title = 'Named Before';
		first.alt_titles = JSON.stringify(['Lamps Season 2']);
		db.prepare(`UPDATE season_merges SET facts = ? WHERE series_id = ?`).run(
			JSON.stringify(old),
			show
		);
		ungroupSeasons(show, later());
		expect(facts(show)).toMatchObject({
			title: 'Named Before',
			set: { title: 0, description: null },
			source: { title: 'Lamps Season 2', description: null }
		});
		expect(facts(ids[2])).toMatchObject({ title: 'Lamps Season 3', set: { title: null } });
	});
});

describe('what a take-out remembers', () => {
	it('is every fact set here, with whose it is', async () => {
		const id = await add('manga', '/manga/taken', 'Taken Out');
		edit(id, MINE, [['Extra'], []]);
		expect(remember(db, id).facts).toEqual(facts(id));
	});
});
