import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const move = await import('$lib/server/move');
const series = await import('$lib/server/series');
const library = await import('$lib/server/library');
const { writeSeries } = await import('$lib/server/import/write');
const { sourceMangaId } = await import('$lib/server/engine/backend');

/**
 * MOVE as one transaction (doc/MOVE.md): what it re-keys, what it
 * keeps, what it adds, what it leaves in the queue, and the way back. The
 * source answers are fabricated here; nothing reaches a network.
 */

const NOW = Date.UTC(2026, 10, 1, 12);

let manga = 0;
let extraEntry = 0;
let readEntry = 0;
let keptQueueEntry = 0;
let anime = 0;
let root = 0;

function source(db: Database.Database, id: string, pkg: string, name: string) {
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
		VALUES (?, ?, 'manga', 1, '1', '1', ?, 0, 0, '')`
	).run(pkg, name, `${pkg}`.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', '')`
	).run(id, pkg, name);
}

function candidate(
	n: number,
	season: number | null = null,
	url = `/c${n}`
): import('$lib/library/move').MoveCandidateEntry {
	return {
		number: n,
		season,
		title: `Chapter ${n}`,
		url,
		name: `Chapter ${n}`,
		uploaded: NOW,
		order: n
	};
}

/** The old source's own addresses, which is what MOVE BACK maps back to. */
const oldCandidate = (n: number) => candidate(n, null, `/old/c${n}`);

beforeAll(() => {
	const db = getDb();
	root = Number(
		db.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Library', '/l', 0)`).run()
			.lastInsertRowid
	);
	source(db, '100', 'e2e.asura', 'Asura Scans');
	source(db, '200', 'e2e.weeb', 'Weeb Central');
	manga = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key, followed_at)
				VALUES (?, 'Movenberg Heir', 'manga', 'mihon', 'ongoing', ?, ?, 'mihon:100:/old', ?)`
			)
			.run(root, NOW, NOW, NOW - 1000).lastInsertRowid
	);
	const entry = db.prepare(
		`INSERT INTO entries (series_id, position, label, title, added_at, read_at, last_position, available, file,
			bytes, page_count, source_url)
		VALUES (@series, @position, @label, @title, @added, @read, @at, @available, @file, 10, 10, @url)`
	);
	const put = (
		n: number,
		o: { read?: number | null; available?: number; file?: string; url?: string }
	) =>
		Number(
			entry.run({
				series: manga,
				position: n,
				label: `Ch. ${n}`,
				title: n === 4.5 ? 'Afterword' : '',
				added: NOW,
				read: o.read ?? null,
				at: o.read ? 4 : null,
				available: o.available ?? 0,
				file: o.file ?? '',
				url: o.url ?? `/old/c${n}`
			}).lastInsertRowid
		);
	readEntry = put(1, { read: NOW - 100, available: 1, file: 'Ch. 1.cbz' });
	keptQueueEntry = put(2, { read: NOW - 90, available: 1, file: 'Ch. 2.cbz' });
	put(3, {});
	put(4, {});
	extraEntry = put(4.5, { available: 1, file: 'Afterword.cbz' });
	const chapter = db.prepare(
		`INSERT INTO engine_chapters (entry_id, engine_url, name) VALUES (?, ?, ?)`
	);
	for (const n of [1, 2, 3, 4, 4.5]) chapter.run(putId(n), `/old/c${n}`, `Chapter ${n}`);
	const queue = db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at) VALUES (?, ?, ?, 'queued', ?)`
	);
	queue.run(keptQueueEntry, manga, 1, NOW);
	queue.run(extraEntry, manga, 2, NOW);
	db.prepare(
		`INSERT INTO reading_events (at, series_id, entry_id, kind, page) VALUES (?, ?, ?, 'page', 4)`
	).run(NOW - 100, manga, readEntry);
	db.prepare(
		`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at)
		VALUES (?, '100', '/old', 'Movenberg Heir', ?)`
	).run(manga, NOW - 60_000);

	// An anime with a season, for the NO VIDEO band and the player's line.
	anime = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key)
				VALUES (?, 'Movenberg Animation', 'anime', 'AnimePahe', 'ongoing', ?, ?, 'aniyomi:300:/show/a')`
			)
			.run(root, NOW, NOW).lastInsertRowid
	);
	for (let n = 1; n <= 4; n++)
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, episode_number, available)
			VALUES (?, ?, ?, ?, 2, ?, 0)`
		).run(anime, n, `Ep. ${n}`, NOW, n);

	function putId(n: number): number {
		return Number(
			(
				db.prepare(`SELECT id FROM entries WHERE series_id = ? AND position = ?`).get(manga, n) as {
					id: number;
				}
			).id
		);
	}
});

const row = (id: number) =>
	getDb()
		.prepare(
			`SELECT origin_key, former_key, former_at, former_source, source, followed_at, move_dismissed_at
			FROM series WHERE id = ?`
		)
		.get(id) as {
		origin_key: string;
		former_key: string | null;
		former_at: number | null;
		former_source: string;
		source: string;
		followed_at: number | null;
		move_dismissed_at: number | null;
	};

const entry = (id: number) =>
	getDb()
		.prepare(
			`SELECT id, position, source_url, former_url, origin_source, read_at, available, file, season,
				episode_number, title
			FROM entries WHERE id = ?`
		)
		.get(id) as {
		id: number;
		position: number;
		source_url: string;
		former_url: string;
		origin_source: string;
		read_at: number | null;
		available: number;
		file: string;
		season: number | null;
		episode_number: number | null;
		title: string;
	};

const chapter = (id: number) =>
	getDb().prepare(`SELECT engine_url FROM engine_chapters WHERE entry_id = ?`).get(id) as
		{ engine_url: string } | undefined;

const added = () =>
	getDb()
		.prepare(
			`SELECT id, position, source_url, origin_source, read_at, available, season, episode_number
			FROM entries WHERE series_id = ? AND source_url IN ('/c0','/c6','/c7') ORDER BY position`
		)
		.all(manga) as {
		id: number;
		position: number;
		source_url: string;
		origin_source: string;
		read_at: number | null;
		available: number;
		season: number | null;
		episode_number: number | null;
	}[];

describe('MOVE', () => {
	it('re-keys the series, remembers where it came from, and changes nothing the user set', () => {
		const before = row(manga);
		const result = move.applyMove(
			manga,
			{ key: 'mihon:200:/new', source: 'Weeb Central', sourceId: '200', url: '/new' },
			[
				candidate(0),
				candidate(1),
				candidate(2),
				candidate(3),
				candidate(4),
				candidate(6),
				candidate(7)
			],
			{ now: NOW }
		);
		expect(result).toMatchObject({
			matched: 4,
			kept: 1,
			added: 3,
			queuedMoved: 1,
			queuedDropped: 1
		});
		expect(result.detail).toBe('3 CHAPTERS ADDED, NOT DOWNLOADED · 1 KEPT FROM ASURA SCANS');
		expect(row(manga)).toMatchObject({
			origin_key: 'mihon:200:/new',
			former_key: 'mihon:100:/old',
			former_at: NOW,
			former_source: 'Asura Scans',
			source: 'Weeb Central',
			followed_at: before.followed_at
		});
	});

	it('moves a matched chapter to the new source and keeps its reading and its file', () => {
		const e = entry(readEntry);
		expect(e).toMatchObject({
			source_url: '/c1',
			former_url: '/old/c1',
			origin_source: '',
			available: 1,
			file: 'Ch. 1.cbz',
			read_at: NOW - 100
		});
		expect(chapter(readEntry)?.engine_url).toBe('/c1');
	});

	it('keeps a chapter the new source lacks, says whose it is, and takes it out of the queue', () => {
		expect(entry(extraEntry)).toMatchObject({
			source_url: '/old/c4.5',
			origin_source: '100',
			available: 1,
			read_at: null
		});
		expect(
			getDb().prepare(`SELECT 1 FROM download_queue WHERE entry_id = ?`).get(extraEntry)
		).toBeUndefined();
		// The matched one that was queued stays queued, now for the new source.
		expect(
			getDb().prepare(`SELECT 1 FROM download_queue WHERE entry_id = ?`).get(keptQueueEntry)
		).toBeDefined();
	});

	it('adds what only the new source has, unread, not downloaded, from that source', () => {
		const rows = added();
		expect(
			rows.map((r) => [r.source_url, r.position, r.available, r.read_at, r.origin_source])
		).toEqual([
			['/c0', 0, 0, null, ''],
			['/c6', 6, 0, null, ''],
			['/c7', 7, 0, null, '']
		]);
		for (const r of rows) expect(chapter(r.id)?.engine_url).toBe(r.source_url);
		// The new source is where the series' own engine calls go.
		const engine = getDb()
			.prepare(`SELECT source_id, engine_url FROM engine_series WHERE series_id = ?`)
			.get(manga) as { source_id: string; engine_url: string };
		expect(engine).toEqual({ source_id: '200', engine_url: '/new' });
	});

	it('keeps the reading log where it was', () => {
		expect(
			(
				getDb()
					.prepare(`SELECT COUNT(*) AS n FROM reading_events WHERE series_id = ? AND entry_id = ?`)
					.get(manga, readEntry) as { n: number }
			).n
		).toBe(1);
	});

	it('offers MOVE BACK for 30 days, by the old source’s name', () => {
		expect(move.moveState(manga, NOW).former).toEqual({
			name: 'Asura Scans',
			until: NOW + 30 * 86_400_000
		});
		expect(move.moveState(manga, NOW + 31 * 86_400_000).former).toBeNull();
		expect(move.moveBackTarget(manga)).toEqual({
			key: 'mihon:100:/old',
			source: 'Asura Scans',
			sourceId: '100',
			url: '/old'
		});
	});

	it('moves back: reading carries, a fileful addition stays, a fileless one goes, and the way back flips', () => {
		// The new source added 0, 6 and 7 without files; give 6 one, as an owner
		// who downloaded it would have.
		const six = added().find((r) => r.source_url === '/c6')!;
		getDb()
			.prepare(`UPDATE entries SET available = 1, file = 'Ch. 6.cbz' WHERE id = ?`)
			.run(six.id);
		const result = move.applyMoveBack(
			manga,
			[oldCandidate(1), oldCandidate(2), oldCandidate(3), oldCandidate(4), oldCandidate(5)],
			{ now: NOW + 1000 }
		);
		expect(result.matched).toBe(4);
		// 4.5 and 6 stay; 0 and 7 have no file and go; 5 is on the old source and comes back.
		expect(entry(entry(readEntry).id).read_at).toBe(NOW - 100);
		// 4.5 was kept from the source we are going back to, so it is current again.
		expect(entry(extraEntry)).toMatchObject({ available: 1, origin_source: '' });
		expect(entry(six.id).origin_source).toBe('200');
		const left = getDb()
			.prepare(`SELECT source_url FROM entries WHERE series_id = ? ORDER BY position`)
			.all(manga) as { source_url: string }[];
		expect(left.map((r) => r.source_url)).toEqual([
			'/old/c1',
			'/old/c2',
			'/old/c3',
			'/old/c4',
			'/old/c4.5',
			'/old/c5',
			'/c6'
		]);
		expect(row(manga)).toMatchObject({
			origin_key: 'mihon:100:/old',
			former_key: 'mihon:200:/new',
			former_source: 'Weeb Central',
			source: 'Asura Scans'
		});
	});

	it('the tablet’s backup, which still names the old key, resolves to this series and adds nothing', () => {
		// The backup of the source just left (200): its key is `former_key`, its
		// chapters' addresses are `former_url`. The writer finds the one series
		// and every chapter in it, so no twin and no duplicated chapter.
		const before = (
			getDb().prepare(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ?`).get(manga) as {
				n: number;
			}
		).n;
		const result = writeSeries(
			{
				originKey: 'mihon:200:/new',
				source: 'mihon',
				title: 'Movenberg Heir',
				kind: 'manga',
				rating: 0,
				favourite: false,
				hidden: false,
				shelves: [],
				tags: [],
				description: '',
				status: '',
				direction: null,
				addedAt: NOW,
				sourceUrl: '/new',
				path: '',
				entries: [1, 2, 3, 4].map((n) => ({
					position: n,
					label: `Ch. ${n}`,
					title: '',
					sourceUrl: `/c${n}`,
					available: false,
					file: '',
					bytes: 0,
					pageCount: 0,
					addedAt: NOW,
					readAt: null,
					lastPosition: null,
					lastOpenedAt: null,
					history: null
				}))
			},
			{ rootId: root, jobId: null, now: NOW + 5000 }
		);
		expect(result.created).toBe(false);
		expect(result.entriesAdded).toBe(0);
		expect(
			(
				getDb().prepare(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ?`).get(manga) as {
					n: number;
				}
			).n
		).toBe(before);
		expect(
			(
				getDb()
					.prepare(`SELECT COUNT(*) AS n FROM series WHERE title = 'Movenberg Heir'`)
					.get() as { n: number }
			).n
		).toBe(1);
		// The key stays where the series moved to, not where the backup thinks it is.
		expect(row(manga).origin_key).toBe('mihon:100:/old');
	});

	it('is the same series the tablet’s backup still names, not a twin', () => {
		// A backup names the source it was downloaded from; after a move that is
		// `former_key` (migration 57). One series holds it, and no second appears.
		const count = () =>
			(
				getDb()
					.prepare(`SELECT COUNT(*) AS n FROM series WHERE title = 'Movenberg Heir'`)
					.get() as { n: number }
			).n;
		expect(count()).toBe(1);
		expect(
			getDb().prepare(`SELECT id FROM series WHERE former_key = 'mihon:200:/new'`).get()
		).toBeDefined();
	});
});

describe('a hidden series', () => {
	it('answers 404 outside reveal and is there inside it', () => {
		const before = series.seriesPage(manga, false);
		expect(before).not.toBeNull();
		library.setHidden([manga], true);
		expect(series.seriesPage(manga, false)).toBeNull();
		expect(series.seriesPage(manga, true)).not.toBeNull();
		library.setHidden([manga], false);
	});
});

describe('NO SERVER', () => {
	it('counts failures per episode into the band, NOT NOW hides it, and a new failure brings it back', () => {
		const ids = (
			getDb()
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position`)
				.all(anime) as {
				id: number;
			}[]
		).map((r) => r.id);
		move.recordNoVideo(ids[0], NOW - 3000);
		move.recordNoVideo(ids[1], NOW - 2000);
		// Two of four: not three, and not every episode yet.
		expect(move.moveState(anime, NOW).band).toBeNull();
		move.recordNoVideo(ids[2], NOW - 1000);
		const state = move.moveState(anime, NOW);
		expect(state.band?.title).toBe('NO VIDEO FROM ANIMEPAHE');
		expect(state.band?.detail).toContain('3 EPISODES TRIED SINCE');
		expect(state.trouble).toContain('NO VIDEO FOR 3 EPISODES SINCE');

		move.dismissMoveBand(anime, NOW);
		expect(move.moveState(anime, NOW).band).toBeNull();
		// TRY AGAIN fails again: the band is back.
		move.recordNoVideo(ids[0], NOW + 1000);
		expect(move.moveState(anime, NOW + 1000).band).not.toBeNull();
	});

	it('says the player it is not just this episode', async () => {
		expect(await move.noVideoLine(anime, NOW + 1000)).toMatch(
			/^EPISODES 1, 2 AND 3 FAILED THE SAME WAY SINCE /
		);
		// One episode alone says nothing: it is just this one.
		const one = anime;
		getDb().prepare(`DELETE FROM episode_failures WHERE series_id = ?`).run(one);
		move.recordNoVideo(
			(
				getDb().prepare(`SELECT id FROM entries WHERE series_id = ? LIMIT 1`).get(anime) as {
					id: number;
				}
			).id,
			NOW
		);
		expect(await move.noVideoLine(anime, NOW)).toBeNull();
	});
});

describe('the sources MOVE asks', () => {
	/**
	 * `moveSources` keeps the sources whose medium is the map kind's
	 * (`sourceMedium`, engine/backend.ts), which agrees with the old rule
	 * `!id.startsWith('ln:') && isAnimeSource(id) === (kind === 'anime')`.
	 * Asserted for every kind of source id there is (a Mihon extension's, an
	 * Aniyomi one's, an LNReader plugin's, one with no row) against both map
	 * kinds, with the old predicate written out.
	 */
	it('answers the medium each source serves, and filters as the old rule did', async () => {
		const { isAnimeSource, sourceMedium } = await import('$lib/server/engine/backend');
		const { kindFacts } = await import('$lib/library/kinds');
		const db = getDb();
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('e2e.pahe', 'AnimePahe', 'anime', 1, '1', '1', ?, 0, 0, '')`
		).run('e2e.pahe'.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('300', 'e2e.pahe', 'AnimePahe', 'en', '')`
		).run();

		expect(sourceMedium('100')).toBe('pages');
		expect(sourceMedium('300')).toBe('video');
		expect(sourceMedium('ln:novelfire')).toBe('text');
		expect(sourceMedium('999')).toBeNull();

		const ids = ['100', '200', '300', 'ln:novelfire', '999'];
		const kinds = ['manga', 'anime'] as const;
		for (const kind of kinds)
			for (const id of ids) {
				const old = !id.startsWith('ln:') && isAnimeSource(id) === (kind === 'anime');
				// An id with no engine row was "not anime", so the old rule kept it
				// for a manga; no such id reaches moveSources (searchSources lists
				// engine rows and LNReader plugins only), and the new rule says
				// it serves nothing.
				const now = sourceMedium(id) === kindFacts(kind).medium;
				if (id === '999') expect([old, now], `${kind} ${id}`).toEqual([kind === 'manga', false]);
				else expect(now, `${kind} ${id}`).toBe(old);
			}
	});

	/**
	 * The test above checks the rule written out; this one asks `moveSources`
	 * itself, so a wrong medium or an inverted filter in move.ts goes
	 * red. One source of each family: a Mihon extension's (100, from
	 * beforeAll), an Aniyomi one's and an LNReader plugin's, all installed and
	 * asked inside reveal so no listing rule hides one.
	 */
	it('asks a video kind’s Aniyomi sources and a pages kind’s Mihon ones, never a plugin', async () => {
		const db = getDb();
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('e2e.kai', 'AnimeKai', 'anime', 1, '1', '1', ?, 0, 0, '')`
		).run('e2e.kai'.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('310', 'e2e.kai', 'AnimeKai', 'en', '')`
		).run();
		db.prepare(
			`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
			VALUES ('novelmove', 'Novel Move', 'https://novel.example/', 'en', '1.0.0', 'h', 0, 0, '')`
		).run();

		// Every one of them is a source a search asks, so the filter is what drops it.
		const { searchSources } = await import('$lib/server/downloads');
		const asked = (await searchSources(true)).map((s) => s.id);
		for (const id of ['100', '310', 'ln:novelmove']) expect(asked, id).toContain(id);

		const ids = async (kind: 'manga' | 'anime') =>
			(await move.moveSources(kind, true)).map((s) => s.id);
		const anime = await ids('anime');
		const manga = await ids('manga');
		expect(anime).toContain('310');
		expect(manga).toContain('100');
		for (const id of ['100', '200', 'ln:novelmove']) expect(anime, id).not.toContain(id);
		for (const id of ['310', 'ln:novelmove']) expect(manga, id).not.toContain(id);
	});
});

describe('PASTE A LINK asks the medium too', () => {
	/**
	 * The move route's pasted address (`pastedSourceId`, series/[id]/move/
	 * paste.server.ts) keeps the installed sources whose medium is the map
	 * kind's, which agrees with the old rule `isAnimeSource(id) === (kind === 'anime')`.
	 * One host served by a Mihon and an Aniyomi extension: each map kind must
	 * land on its own medium's source, and a host nothing serves on nothing.
	 */
	it('lands on the source of the map kind’s medium, as the old rule did', async () => {
		const { pastedSourceId } = await import('../src/routes/series/[id]/move/paste.server');
		const { isAnimeSource, sourceMangaId } = await import('$lib/server/engine/backend');
		const db = getDb();
		const ext = db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES (?, ?, ?, 1, '1', '1', ?, 0, 0, '')`
		);
		const src = db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', ?)`
		);
		ext.run('e2e.both.m', 'Both (comics)', 'manga', 'e2e.both.m'.padEnd(64, '0'));
		ext.run('e2e.both.a', 'Both (video)', 'anime', 'e2e.both.a'.padEnd(64, '0'));
		src.run('410', 'e2e.both.m', 'Both', 'https://www.both.example');
		src.run('420', 'e2e.both.a', 'Both', 'https://both.example');
		const url = 'https://both.example/title/abc';
		const id = (sourceId: string) => sourceMangaId(sourceId, url);
		for (const kind of ['manga', 'anime'] as const) {
			const old = ['410', '420'].find((s) => isAnimeSource(s) === (kind === 'anime'))!;
			expect(pastedSourceId(url, kind), kind).toBe(id(old));
		}
		expect(id('410')).not.toBe(id('420'));
		expect(pastedSourceId('https://nowhere.example/x', 'manga')).toBeNull();
		expect(pastedSourceId('not a url', 'anime')).toBeNull();
	});
});

describe('compares take turns per source, and a newer pick drops a waiting one', () => {
	const access = () => import('../src/routes/series/[id]/move/access.server');
	/** An ask the test answers by hand, recording that it reached "the engine". */
	function engine() {
		const asked: string[] = [];
		const answers = new Map<string, () => void>();
		const ask = (name: string) => () => {
			asked.push(name);
			return new Promise<{ ok: true; value: never }>((ok) =>
				answers.set(name, () => ok({ ok: true, value: name as never }))
			);
		};
		const answer = (name: string) => answers.get(name)!();
		return { asked, ask, answer };
	}
	const tick = () => new Promise((r) => setTimeout(r, 0));
	let source = 0;
	/** A fresh source per case: the queue is the module's, shared by every case. */
	const fresh = () => `src-${++source}`;

	it('a newer pick of the same series drops a waiting one before its socket says so', async () => {
		const { inTurn, DROPPED } = await access();
		const e = engine();
		const src = fresh();
		const live = () => new AbortController().signal;
		const a = inTurn({ source: src, series: 1, signal: live() }, e.ask('A'));
		const b = inTurn({ source: src, series: 1, signal: live() }, e.ask('B'));
		const c = inTurn({ source: src, series: 1, signal: live() }, e.ask('C'));
		await tick();
		expect(e.asked).toEqual(['A']);
		// B's page gave it up, but the server has not heard (no abort): C is newer.
		e.answer('A');
		expect(await b).toEqual(DROPPED);
		await tick();
		expect(e.asked).toEqual(['A', 'C']);
		e.answer('C');
		expect(await c).toMatchObject({ ok: true });
		await a;
	});

	it('a newer pick of another series, or of the same series from another source, drops nothing', async () => {
		const { inTurn } = await access();
		const e = engine();
		const src = fresh();
		const sig = () => new AbortController().signal;
		const a = inTurn({ source: src, series: 1, signal: sig() }, e.ask('A'));
		const b = inTurn({ source: src, series: 1, signal: sig() }, e.ask('B'));
		// Another series' page, on the same source: it waits its turn, and B stays B's.
		const other = inTurn({ source: src, series: 2, signal: sig() }, e.ask('other series'));
		// The same series, another source: its own lane, asked at once.
		const lane = inTurn({ source: fresh(), series: 1, signal: sig() }, e.ask('other source'));
		await tick();
		expect(e.asked).toEqual(['A', 'other source']);
		e.answer('A');
		await tick();
		expect(e.asked).toEqual(['A', 'other source', 'B']);
		e.answer('B');
		await tick();
		expect(e.asked).toEqual(['A', 'other source', 'B', 'other series']);
		e.answer('other series');
		e.answer('other source');
		await Promise.all([a, b, other, lane]);
	});

	it('the same pick twice asks once more, for the newer; a newer one that is itself aborted still drops the older', async () => {
		const { inTurn, DROPPED } = await access();
		const e = engine();
		const src = fresh();
		const sig = () => new AbortController().signal;
		const a = inTurn({ source: src, series: 1, signal: sig() }, e.ask('A'));
		const b1 = inTurn({ source: src, series: 1, signal: sig() }, e.ask('B1'));
		const b2 = inTurn({ source: src, series: 1, signal: sig() }, e.ask('B2'));
		await tick();
		e.answer('A');
		expect(await b1).toEqual(DROPPED);
		await tick();
		e.answer('B2');
		expect(await b2).toMatchObject({ ok: true });
		expect(e.asked).toEqual(['A', 'B2']);
		await a;

		// A newer pick aborted before its turn (the page left): neither asks.
		const f = engine();
		const x = inTurn({ source: src, series: 1, signal: sig() }, f.ask('X'));
		const y = inTurn({ source: src, series: 1, signal: sig() }, f.ask('Y'));
		const gone = new AbortController();
		const z = inTurn({ source: src, series: 1, signal: gone.signal }, f.ask('Z'));
		gone.abort();
		expect(await z).toEqual(DROPPED);
		await tick();
		f.answer('X');
		expect(await y).toEqual(DROPPED);
		await x;
		expect(f.asked).toEqual(['X']);
	});

	it('TRY AGAIN after a DROPPED is the newest pick and asks; an ask with no signal is never dropped but is newer', async () => {
		const { inTurn, DROPPED } = await access();
		const e = engine();
		const src = fresh();
		const sig = () => new AbortController().signal;
		const a = inTurn({ source: src, series: 1, signal: sig() }, e.ask('A'));
		// The page's own load (no signal): never dropped, though it is not the newest.
		const load = inTurn({ source: src, series: 1 }, e.ask('load'));
		const b = inTurn({ source: src, series: 1, signal: sig() }, e.ask('B'));
		await tick();
		e.answer('A');
		await tick();
		expect(e.asked).toEqual(['A', 'load']);
		e.answer('load');
		await tick();
		e.answer('B');
		expect(await b).toMatchObject({ ok: true });
		await Promise.all([a, load]);

		// A waiting ask a load supersedes is dropped: the load is a newer pick.
		const c = inTurn({ source: src, series: 1, signal: sig() }, e.ask('C'));
		const d = inTurn({ source: src, series: 1, signal: sig() }, e.ask('D'));
		const reload = inTurn({ source: src, series: 1 }, e.ask('reload'));
		await tick();
		e.answer('C');
		expect(await d).toEqual(DROPPED);
		await tick();
		e.answer('reload');
		await Promise.all([c, reload]);
		// TRY AGAIN on a page that read DROPPED: a fresh pick, the newest, asks.
		const again = inTurn({ source: src, series: 1, signal: sig() }, e.ask('D again'));
		await tick();
		e.answer('D again');
		expect(await again).toMatchObject({ ok: true });
		expect(e.asked).toEqual(['A', 'load', 'B', 'C', 'reload', 'D again']);
	});

	it('a slow source answering an older ask after a newer one was dropped changes nothing for the newest', async () => {
		const { inTurn, DROPPED } = await access();
		const e = engine();
		const src = fresh();
		const sig = () => new AbortController().signal;
		const a = inTurn({ source: src, series: 1, signal: sig() }, e.ask('A'));
		const b = inTurn({ source: src, series: 1, signal: sig() }, e.ask('B'));
		const c = inTurn({ source: src, series: 1, signal: sig() }, e.ask('C'));
		await tick();
		// A's page answer comes long after B and C were queued; B never asks.
		await new Promise((r) => setTimeout(r, 20));
		e.answer('A');
		expect(await a).toMatchObject({ ok: true });
		expect(await b).toEqual(DROPPED);
		await tick();
		e.answer('C');
		expect(await c).toMatchObject({ ok: true });
		expect(e.asked).toEqual(['A', 'C']);
	});
});

// A cell linking to MOVE asks whether MOVE opens first: the player's
// ANOTHER SOURCE on a browsing record linked to MOVE's 404.
describe('where MOVE opens', () => {
	let records = 0;
	const record = () =>
		Number(
			getDb()
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key, in_library)
					VALUES (?, 'Movenberg Preview', 'anime', 'AnimePahe', 'ongoing', ?, ?, ?, 0)`
				)
				.run(root, NOW, NOW, `aniyomi:300:/show/preview-${++records}`).lastInsertRowid
		);

	it('answers what MOVE’s own page answers, without its counts', () => {
		const preview = record();
		for (const id of [anime, preview])
			expect(move.moveOpens(id)).toBe(move.moveState(id, NOW).eligible);
		expect(move.moveOpens(anime)).toBe(true);
	});

	it('never opens on a browsing record, a missing series, or a key that does not parse', () => {
		expect(move.moveOpens(record())).toBe(false);
		expect(move.moveOpens(999_999)).toBe(false);
		const local = Number(
			getDb()
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key)
					VALUES (?, 'Movenberg Local', 'anime', '', 'ongoing', ?, ?, 'local:folder')`
				)
				.run(root, NOW, NOW).lastInsertRowid
		);
		expect(move.moveOpens(local)).toBe(false);
	});

	it('gives a quiet browsing record no END page line, whose way out would be MOVE', () => {
		const preview = record();
		const old = NOW - 90 * 86_400_000;
		getDb()
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, season, episode_number, available)
				VALUES (?, 1, 'Ep. 1', ?, 1, 1, 0)`
			)
			.run(preview, old);
		expect(move.staleSource(preview, NOW)).toBeNull();
		// The same quiet source in the library has the line.
		getDb().prepare(`UPDATE series SET in_library = 1 WHERE id = ?`).run(preview);
		expect(move.staleSource(preview, NOW)?.source).toBeTruthy();
	});
});

describe('a memo source: MOVE keys a manga without its memo, and the way back keeps it', () => {
	/**
	 * A 1.6 source hangs a memo off each url (`|mangayomi-memo|`), and after an
	 * engine restart answers only an ask that carries it: an ask by the bare url
	 * is a 500 here, as that engine answers. The plain source has no memo.
	 */
	const MEMO = '|mangayomi-memo|eyJ3aGVyZSI6Im1hZGUtdXAifQ';
	const MEMO_SOURCE = '520';
	const PLAIN_SOURCE = '530';
	const ENGINE = 'http://127.0.0.1:4567';
	const engine = { url: process.env.ENGINE_URL, token: process.env.ENGINE_TOKEN };
	/** Every details call the engine was asked, in order: by source and url. */
	const asked: { sourceId: string; url: string }[] = [];

	beforeAll(() => {
		const db = getDb();
		source(db, MEMO_SOURCE, 'e2e.memo', 'Memo Scans');
		source(db, PLAIN_SOURCE, 'e2e.plain', 'Plain Scans');
		process.env.ENGINE_URL = ENGINE;
		process.env.ENGINE_TOKEN = 'engine-token';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: string | URL, init?: RequestInit) => {
				if (String(u) !== `${ENGINE}/dalvik`) return new Response('', { status: 404 });
				const body = JSON.parse(String(init?.body)) as {
					method: string;
					sourceId: string;
					mangaData: { url: string };
				};
				const url = body.mangaData.url;
				const memo = body.sourceId === MEMO_SOURCE;
				if (memo && !url.includes('|mangayomi-memo|'))
					return Response.json({ error: 'no memo' }, { status: 500 });
				const bare = url.split('|mangayomi-memo|')[0];
				if (body.method === 'getDetailsManga') {
					asked.push({ sourceId: body.sourceId, url });
					return Response.json({ url: memo ? bare + MEMO : bare, title: '', thumbnail_url: '' });
				}
				return Response.json(
					[1, 2].map((n) => ({
						url: `${bare}/c${n}${memo ? MEMO : ''}`,
						name: `Chapter ${n}`,
						chapter_number: n,
						date_upload: NOW
					}))
				);
			})
		);
	});
	afterAll(() => {
		vi.unstubAllGlobals();
		for (const [name, value] of [
			['ENGINE_URL', engine.url],
			['ENGINE_TOKEN', engine.token]
		] as const)
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
	});

	/** A manga at `src`, keyed by `path`, with two chapters, and the engine row ADD leaves. */
	function mangaAt(title: string, src: string, path: string, engineUrl: string | null) {
		const db = getDb();
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key, source_url)
					VALUES (?, ?, 'manga', 'mihon', 'ongoing', ?, ?, ?, ?)`
				)
				.run(root, title, NOW, NOW, `mihon:${src}:${path}`, path).lastInsertRowid
		);
		for (const n of [1, 2])
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, available, source_url)
				VALUES (?, ?, ?, '', ?, 0, ?)`
			).run(id, n, `Ch. ${n}`, NOW, `${path}/c${n}`);
		if (engineUrl !== null)
			db.prepare(
				`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, ?, ?, ?)`
			).run(id, src, engineUrl, title, NOW - 60_000);
		return id;
	}
	const facts = (id: number) =>
		getDb()
			.prepare(
				`SELECT s.origin_key, s.former_key, s.source_url, es.source_id, es.engine_url, es.former_url
				FROM series s LEFT JOIN engine_series es ON es.series_id = s.id WHERE s.id = ?`
			)
			.get(id) as {
			origin_key: string;
			former_key: string | null;
			source_url: string;
			source_id: string | null;
			engine_url: string | null;
			former_url: string | null;
		};
	/** MOVE as the route drives it: the candidate, then the target built from it. */
	async function moveTo(id: number, src: string, url: string) {
		const c = await move.candidateOf('manga', sourceMangaId(src, url));
		return move.applyMove(
			id,
			{ key: c.key, source: c.source, sourceId: c.sourceId, url: c.url },
			c.chapters,
			{ now: NOW }
		);
	}

	it('MOVE onto a memo source keys the manga without its memo, and the engine row keeps it', async () => {
		const id = mangaAt('Memo Bound', PLAIN_SOURCE, '/plain/bound', '/plain/bound');
		// A hit of the memo source's search carries its memo, as the engine hands it out.
		await moveTo(id, MEMO_SOURCE, `/memo/bound${MEMO}`);
		expect(facts(id)).toEqual({
			origin_key: `mihon:${MEMO_SOURCE}:/memo/bound`,
			former_key: `mihon:${PLAIN_SOURCE}:/plain/bound`,
			source_url: '/memo/bound',
			source_id: MEMO_SOURCE,
			engine_url: `/memo/bound${MEMO}`,
			former_url: '/plain/bound'
		});
		expect(facts(id).origin_key).not.toContain('|mangayomi-memo|');
	});

	it('MOVE BACK to a memo source asks it by the url the series left, memo and all, and keeps it', async () => {
		// As ADD from BROWSE leaves it: the key bare, the engine row with the memo.
		const id = mangaAt('Memo Return', MEMO_SOURCE, '/memo/return', `/memo/return${MEMO}`);
		await moveTo(id, PLAIN_SOURCE, '/plain/return');
		expect(facts(id)).toEqual({
			origin_key: `mihon:${PLAIN_SOURCE}:/plain/return`,
			former_key: `mihon:${MEMO_SOURCE}:/memo/return`,
			source_url: '/plain/return',
			source_id: PLAIN_SOURCE,
			engine_url: '/plain/return',
			former_url: `/memo/return${MEMO}`
		});
		expect(move.moveBackTarget(id)).toMatchObject({
			key: `mihon:${MEMO_SOURCE}:/memo/return`,
			sourceId: MEMO_SOURCE,
			url: `/memo/return${MEMO}`
		});
		asked.length = 0;
		// The engine answers the memo source only with the memo: a bare ask would throw here.
		const back = await move.formerCandidate(id);
		expect(asked).toEqual([{ sourceId: MEMO_SOURCE, url: `/memo/return${MEMO}` }]);
		expect(back?.key).toBe(`mihon:${MEMO_SOURCE}:/memo/return`);
		move.applyMoveBack(id, back!.chapters, { now: NOW + 1000 });
		// The way back flips: what the series left now is the plain source's url.
		expect(facts(id)).toEqual({
			origin_key: `mihon:${MEMO_SOURCE}:/memo/return`,
			former_key: `mihon:${PLAIN_SOURCE}:/plain/return`,
			source_url: '/memo/return',
			source_id: MEMO_SOURCE,
			engine_url: `/memo/return${MEMO}`,
			former_url: '/plain/return'
		});
		expect(move.moveBackTarget(id)).toMatchObject({
			sourceId: PLAIN_SOURCE,
			url: '/plain/return'
		});
	});

	it('a series MOVEd before the column, or whose engine row another source left, goes back by its key’s url', async () => {
		const id = mangaAt('Plain Return', PLAIN_SOURCE, '/plain/old', null);
		await moveTo(id, MEMO_SOURCE, `/memo/old${MEMO}`);
		// No engine row before the move: nothing to keep, and the key's url is the way back.
		expect(facts(id).former_url).toBeNull();
		expect(move.moveBackTarget(id)).toMatchObject({ sourceId: PLAIN_SOURCE, url: '/plain/old' });
		const other = mangaAt('Other Row', PLAIN_SOURCE, '/plain/other', `/memo/elsewhere${MEMO}`);
		getDb()
			.prepare(`UPDATE engine_series SET source_id = ? WHERE series_id = ?`)
			.run(MEMO_SOURCE, other);
		await moveTo(other, MEMO_SOURCE, `/memo/other${MEMO}`);
		// The row it replaced named another source's url: not the plain source's to be asked.
		expect(facts(other).former_url).toBeNull();
		expect(move.moveBackTarget(other)).toMatchObject({
			sourceId: PLAIN_SOURCE,
			url: '/plain/other'
		});
	});

	it('refuses a MOVE onto a memo source’s manga that another series already holds by its bare key', async () => {
		// BROWSE's ADD keyed this one without the memo.
		mangaAt('Memo Twin', MEMO_SOURCE, '/memo/twin', `/memo/twin${MEMO}`);
		const id = mangaAt('Twin Seeker', PLAIN_SOURCE, '/plain/seeker', '/plain/seeker');
		await expect(moveTo(id, MEMO_SOURCE, `/memo/twin${MEMO}`)).rejects.toThrow(
			'That entry is already another series in the library'
		);
		expect(facts(id).origin_key).toBe(`mihon:${PLAIN_SOURCE}:/plain/seeker`);
	});
});
