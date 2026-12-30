import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * IMPORT A BACKUP for the phone apps that aren't Mihon (doc/IMPORT-ANIYOMI.md,
 * doc/IMPORT-LNREADER.md), through the functions the routes call, as
 * tests/import-upload-db.spec.ts does for Mihon's: the upload, the preview,
 * IMPORT as a job, the roots each series lands in, a second backup merging
 * and speaking, the log's counts by family, and the job's label. The files are
 * made up from the notes the importers were written from: none was checked
 * against a real backup, and every title, source and plugin is invented.
 */

const home = mkdtempSync(join(tmpdir(), 'tsundoku-import-apps-'));
const library = join(home, 'library');
const area = join(home, 'imports');
mkdirSync(library);
// Before anything imports db.ts or data-dirs.ts: both read these once.
process.env.DATABASE_PATH = ':memory:';
process.env.LIBRARY_ROOT = library;
process.env.IMPORT_DIR = area;

const { getDb } = await import('$lib/server/db');
const b = await import('$lib/server/import/backup');
const log = await import('$lib/server/import/log');
const { backup, WEEB } = await import('./helpers/mihon-fixture');
const { encode } = await import('./helpers/protobuf-writer');
type Msg = import('./helpers/protobuf-writer').Msg;
const { lastScanTook } = await import('$lib/server/library');
const { setSourceKind } = await import('$lib/server/engine/source-kind');
const { runImport } = await import('$lib/server/import');
const { tvshowNfo, episodeNfo } = await import('$lib/library/anime-files');
const { animeKeyOf, novelKeyOf } = await import('$lib/library/downloads');
const { zip } = await import('./helpers/zip-writer');
const { planNovel } = await import('$lib/import/novel-plan');
const { ensureNamedRoot, writeSeries } = await import('$lib/server/import/write');

const db = () => getDb();
const gz = (raw: Uint8Array) => new Uint8Array(gzipSync(raw));

/** The browser's side: the file in pieces of CHUNK_BYTES, as /import/upload takes them. */
async function upload(bytes: Uint8Array, name: string, origin: 'desktop' | 'phone' = 'desktop') {
	let token: string | null = null;
	let offset = 0;
	for (;;) {
		const piece = bytes.subarray(offset, offset + b.CHUNK_BYTES);
		const a = await b.receiveChunk({ token, name, size: bytes.length, offset, origin }, piece);
		if (a.state !== 'more') return a;
		token = a.token;
		offset = a.written;
	}
}

afterAll(() => rmSync(home, { recursive: true, force: true }));

// ---- Aniyomi ---------------------------------------------------------------------

const SHOWS = 7300000000000000011n;
const FILMS = 7300000000000000012n;
const LANTERN = animeKeyOf(String(SHOWS), '/anime/lantern-keepers');
const FERRY = animeKeyOf(String(FILMS), '/film/last-ferry');

const episode = (url: string, n: number, order: number, extra: Msg = []): Msg => [
	[1, url],
	[2, `Episode ${n}`],
	[7, 1_700_000_000_000 + n],
	[9, { f32: n }],
	[10, order],
	...extra
];

/** One anime as Aniyomi's backup holds it: a manga's numbers, episodes at 16. */
const anime = (source: bigint, url: string, title: string, fields: Msg = []): Msg[number] => [
	3,
	[[1, source], [2, url], [3, title], ...fields]
];

/**
 * Mihon's fixture with an anime half appended: protobuf messages
 * concatenate, so the two are one Aniyomi top level. A show of three
 * episodes (one seen, one half watched: 754.4 s, kept in milliseconds) and a
 * MAL tracker, a film from a source set to serve films, and one only browsed.
 */
function aniyomiFile(title = 'Lantern Keepers of the Tide', withManga = true): Uint8Array {
	const half = encode([
		anime(SHOWS, '/anime/lantern-keepers', title, [
			[16, episode('/anime/lantern-keepers/1', 1, 2, [[4, true]])],
			[16, episode('/anime/lantern-keepers/2', 2, 1, [[6, 754_400]])],
			[16, episode('/anime/lantern-keepers/3', 3, 0)],
			[17, 1],
			// Tracked on MyAnimeList (Aniyomi's tracker 1, as Mihon's), with no score.
			[
				18,
				[
					[1, 1],
					[100, 91_002n]
				]
			]
		]),
		anime(FILMS, '/film/last-ferry', 'The Last Ferry Home', [
			[16, episode('/film/last-ferry', 1, 0)]
		]),
		anime(SHOWS, '/anime/passing-glance', 'Passing Glance', [[100, false]]),
		[
			4,
			[
				[1, 'Watching'],
				[2, 1]
			]
		],
		[
			103,
			[
				[1, 'Made-Up Shows'],
				[2, SHOWS]
			]
		],
		[
			103,
			[
				[1, 'Made-Up Films'],
				[2, FILMS]
			]
		]
	]);
	const manga = withManga ? backup() : new Uint8Array();
	const out = new Uint8Array(manga.length + half.length);
	out.set(manga);
	out.set(half, manga.length);
	return gz(out);
}

const seriesBy = (key: string) =>
	db()
		.prepare(
			`SELECT s.id, s.title, s.kind, s.hidden, r.path AS root FROM series s
			JOIN roots r ON r.id = s.root_id WHERE s.origin_key = ?`
		)
		.get(key) as
		{ id: number; title: string; kind: string; hidden: number; root: string } | undefined;

const entriesOf = (id: number) =>
	db()
		.prepare(
			`SELECT source_url, available, read_at, last_position FROM entries WHERE series_id = ? ORDER BY position`
		)
		.all(id) as {
		source_url: string;
		available: number;
		read_at: number | null;
		last_position: number | null;
	}[];

function installAnimeSource(id: bigint, name: string) {
	db()
		.prepare(
			`INSERT OR IGNORE INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('apps.anime', 'Made-Up Anime', 'anime', 1, '1', '1.5', 'h', 0, 0, '')`
		)
		.run();
	db()
		.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'apps.anime', ?, 'en', 'https://shows.example')`
		)
		.run(String(id), name);
}

describe('an Aniyomi backup', () => {
	let first: number;
	beforeAll(async () => {
		// A source set to serve films: its anime lands as a film, in Movies.
		setSourceKind(String(FILMS), 'aniyomi', 'movie', db());
		const r = await upload(aniyomiFile(), 'aniyomi_2026-12-01_10-00.tachibk', 'phone');
		expect(r.state).toBe('read');
		first = r.state === 'read' ? r.id : -1;
	});

	it('is read as Aniyomi’s, and previews its manga and anime as one file', async () => {
		expect(b.importRow(first)).toMatchObject({ state: 'read', app: 'aniyomi', seriesTotal: 6 });
		const p = (await b.previewImport(first, true))!;
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		expect(p.preview).toMatchObject({
			app: 'aniyomi',
			series: 6,
			alreadyHere: 0,
			same: null,
			leftOut: { browsed: 2, local: 1, damaged: [] }
		});
		// Each as IMPORT writes it: the films source's anime is a film.
		expect(p.preview.kinds).toEqual([
			{ kind: 'manhwa', series: 3 },
			{ kind: 'manga', series: 1 },
			{ kind: 'anime', series: 1 },
			{ kind: 'movie', series: 1 }
		]);
		expect(p.preview.rows.find((r) => r.title === 'The Last Ferry Home')).toMatchObject({
			kind: 'movie',
			chapters: 1
		});
		// A film has no unit: its one entry is in no unit's count.
		expect(p.preview.units.map((u) => [u.unit.long, u.read, u.of])).toEqual([
			['CHAPTER', 1, 8],
			['EPISODE', 1, 3]
		]);
		expect(p.preview.missing.map((m) => [m.name, m.tab])).toEqual([
			['Asura Scans', null],
			['Weeb Central', null],
			['Made-Up Shows', 'anime'],
			['Made-Up Films', 'anime']
		]);
		expect(p.preview.categories.find((c) => c.name === 'Watching')).toMatchObject({
			series: 1,
			effect: 'shelf'
		});
		expect((db().prepare(`SELECT COUNT(*) n FROM series`).get() as { n: number }).n).toBe(0);
	});

	it('asks each source’s kind of its own family, where a manga and an anime source share an id', async () => {
		// Both apps make a source's id the same way, from its name and language.
		const SHARED = 7300000000000000013n;
		const file = gz(
			encode([
				[
					1,
					[
						[1, SHARED],
						[2, '/manga/twin'],
						[3, 'Twin Pages'],
						[100, true]
					]
				],
				anime(SHARED, '/anime/twin', 'Twin Reels', [[16, episode('/anime/twin/1', 1, 0)]])
			])
		);
		setSourceKind(String(SHARED), 'aniyomi', 'movie', db());
		try {
			const r = await b.readBackupFile(file, 'twin.tachibk');
			if (!r.ok) throw new Error(r.reason);
			// A Mihon source can't serve films: the manga keeps the plan's kind, as the writer gives it.
			expect(b.plannedOf(r, Date.now()).series.map((s) => [s.title, s.kind])).toEqual([
				['Twin Pages', 'manga'],
				['Twin Reels', 'movie']
			]);
		} finally {
			setSourceKind(String(SHARED), 'aniyomi', null, db());
		}
	});

	it('an Aniyomi file with anime and no manga is not refused as empty', async () => {
		const r = await upload(aniyomiFile('Lantern Keepers of the Tide', false), 'anime-only.tachibk');
		expect(r).toMatchObject({ state: 'read' });
		const row = b.importRow(r.state === 'read' ? r.id : -1)!;
		expect(row).toMatchObject({ app: 'aniyomi', seriesTotal: 2 });
	});

	it('one with only browsed anime says so, as ANIYOMI’s', async () => {
		const r = await upload(
			gz(encode([anime(SHOWS, '/anime/passing-glance', 'Passing Glance', [[100, false]])])),
			'browsed.tachibk'
		);
		expect(r).toMatchObject({
			state: 'refused',
			reason: 'NOTHING TO BRING IN · ANIYOMI BACKUP · 0 SERIES IN ITS LIBRARY · 1 ONLY BROWSED'
		});
	});

	it('one whose only anime doesn’t read names it, as ANIYOMI’s, instead of an empty library', async () => {
		// An episode whose bytes are cut off: a URL claiming 5 bytes, holding 1. The title still reads.
		const broken = gz(
			encode([
				[
					3,
					[
						[3, 'Broken Reel'],
						[16, new Uint8Array([0x0a, 0x05, 0x41])]
					]
				]
			])
		);
		const r = await upload(broken, 'broken-reel.tachibk');
		expect(r).toEqual({
			state: 'refused',
			id: expect.any(Number),
			reason:
				'NOTHING TO BRING IN · ANIYOMI BACKUP · 1 SERIES IN IT DOESN’T READ AS ANIYOMI’S: Broken Reel'
		});
		expect(b.importRow(r.state === 'refused' ? r.id! : -1)).toMatchObject({
			state: 'refused',
			app: 'aniyomi'
		});
	});

	it('IMPORT lands each anime where ADD would, as its kind, and its manga in Mihon’s root', async () => {
		expect(await b.startBackupImport(first)).toEqual({ started: true });
		await b.settled();
		const row = b.importRow(first)!;
		expect(row).toMatchObject({ state: 'done', seriesTotal: 6, seriesDone: 6 });
		const job = db().prepare(`SELECT * FROM scan_jobs WHERE id = ?`).get(row.jobId) as {
			source_label: string;
		};
		expect(job.source_label).toBe('ANIYOMI BACKUP');
		expect(seriesBy(LANTERN)).toMatchObject({
			title: 'Lantern Keepers of the Tide',
			kind: 'anime',
			root: join(library, 'Anime')
		});
		expect(seriesBy(FERRY)).toMatchObject({ kind: 'movie', root: join(library, 'Movies') });
		const drawing = db()
			.prepare(
				`SELECT r.path FROM series s JOIN roots r ON r.id = s.root_id WHERE s.origin_key LIKE ?`
			)
			.get(`mihon:${WEEB}:%`) as { path: string };
		expect(drawing.path).toBe(join(library, 'Mihon'));
		// Every episode NOT DOWNLOADED, with what was watched: the place in seconds.
		expect(entriesOf(seriesBy(LANTERN)!.id)).toEqual([
			{
				source_url: '/anime/lantern-keepers/1',
				available: 0,
				read_at: 1_700_000_000_001,
				last_position: null
			},
			{ source_url: '/anime/lantern-keepers/2', available: 0, read_at: null, last_position: 754 },
			{ source_url: '/anime/lantern-keepers/3', available: 0, read_at: null, last_position: null }
		]);
		// Its MAL tracker is a link stored as a Mihon tracker's is: the series
		// screen tells the app from the series being an anime, not from `via`.
		expect(
			db()
				.prepare(`SELECT via, mal_id FROM series_links WHERE series_id = ?`)
				.get(seriesBy(LANTERN)!.id)
		).toEqual({ via: 'mihon', mal_id: 91_002 });
		// Nothing is written into the library folder: a backup brings no files.
		expect(readdirSync(library)).toEqual([]);
		expect(row.outcome.noSource!.map((s) => s.name).sort()).toEqual([
			'Asura Scans',
			'Made-Up Films',
			'Made-Up Shows',
			'Weeb Central'
		]);
	});

	it('the job is a backup’s, not a scan’s, to RESCAN’s last-scan time', () => {
		expect(lastScanTook()).toBeNull();
	});

	it('counts NO SOURCE by family: an anime against the extensions’ sources', () => {
		expect(log.importCounts(first, true)).toEqual({ fresh: 6, merged: 0, noSource: 6 });
		installAnimeSource(SHOWS, 'Made-Up Shows');
		try {
			expect(log.importCounts(first, true)).toEqual({ fresh: 6, merged: 0, noSource: 5 });
			expect(log.sourcesLacking(first, true).sort()).toEqual([
				'Asura Scans',
				'Made-Up Films',
				'Weeb Central'
			]);
		} finally {
			db().prepare(`DELETE FROM engine_extensions WHERE pkg = 'apps.anime'`).run();
		}
	});

	it('gives each lacking source the EXTENSIONS tab its series’ keys need, read when asked', () => {
		const tabs = () =>
			Object.fromEntries(
				log.visibleRow(b.importRow(first)!, true).outcome.noSource!.map((s) => [s.name, s.tabs])
			);
		// The stored row names the sources alone: no tab is kept.
		expect(b.importRow(first)!.outcome.noSource!.some((s) => 'tabs' in s)).toBe(false);
		expect(tabs()).toEqual({
			'Asura Scans': [null],
			'Made-Up Films': ['anime'],
			'Made-Up Shows': ['anime'],
			'Weeb Central': [null]
		});
		installAnimeSource(SHOWS, 'Made-Up Shows');
		try {
			expect(tabs()).toEqual({
				'Asura Scans': [null],
				'Made-Up Films': ['anime'],
				'Weeb Central': [null]
			});
		} finally {
			db().prepare(`DELETE FROM engine_extensions WHERE pkg = 'apps.anime'`).run();
		}
	});

	it('an outcome stored as ids and names alone still opens the anime tab for an aniyomi key', () => {
		const stored = db().prepare(`SELECT outcome FROM imports WHERE id = ?`).pluck().get(first);
		try {
			db()
				.prepare(`UPDATE imports SET outcome = ? WHERE id = ?`)
				.run(JSON.stringify({ noSource: [{ id: String(SHOWS), name: 'Made-Up Shows' }] }), first);
			expect(log.visibleRow(b.importRow(first)!, true).outcome.noSource).toEqual([
				{ id: String(SHOWS), name: 'Made-Up Shows', tabs: ['anime'] }
			]);
		} finally {
			db().prepare(`UPDATE imports SET outcome = ? WHERE id = ?`).run(stored, first);
		}
	});

	it('a source id both families use gives both tabs, and none only a hidden series needs', async () => {
		const TWINS = 7300000000000000014n;
		const file = gz(
			encode([
				[
					1,
					[
						[1, TWINS],
						[2, '/manga/twin-tides'],
						[3, 'Twin Tides'],
						[100, true]
					]
				],
				anime(TWINS, '/anime/twin-tides', 'Twin Tides on Screen', [
					[16, episode('/anime/twin-tides/1', 1, 0)]
				]),
				[
					101,
					[
						[1, 'Made-Up Twins'],
						[2, TWINS]
					]
				]
			])
		);
		const r = await upload(file, 'twin-tides.tachibk');
		const id = r.state === 'read' ? r.id : -1;
		expect(await b.startBackupImport(id)).toEqual({ started: true });
		await b.settled();
		const tabs = (reveal: boolean) =>
			log.visibleRow(b.importRow(id)!, reveal).outcome.noSource!.map((s) => [s.name, s.tabs]);
		expect(tabs(true)).toEqual([['Made-Up Twins', [null, 'anime']]]);
		const show = seriesBy(animeKeyOf(String(TWINS), '/anime/twin-tides'))!;
		db().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(show.id);
		try {
			expect(tabs(false)).toEqual([['Made-Up Twins', [null]]]);
			expect(tabs(true)).toEqual([['Made-Up Twins', [null, 'anime']]]);
		} finally {
			db().prepare(`UPDATE series SET hidden = ? WHERE id = ?`).run(show.hidden, show.id);
		}
	});

	it('says what came in by unit: the kinds the viewer may see, a film in none', () => {
		expect(log.importUnits(first, true)).toEqual(['CHAPTER', 'EPISODE']);
		const show = seriesBy(LANTERN)!;
		db().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(show.id);
		try {
			expect(log.importUnits(first, false)).toEqual(['CHAPTER']);
			expect(log.importUnits(first, true)).toEqual(['CHAPTER', 'EPISODE']);
		} finally {
			db().prepare(`UPDATE series SET hidden = ? WHERE id = ?`).run(show.hidden, show.id);
		}
	});

	it('a second backup is the same library: its anime are ALREADY HERE, and its words speak', async () => {
		const r = await upload(aniyomiFile('Lantern Keepers'), 'aniyomi_2026-12-08_10-00.tachibk');
		const second = r.state === 'read' ? r.id : -1;
		const p = (await b.previewImport(second, true))!;
		expect(p.ok && p.preview).toMatchObject({
			alreadyHere: 6,
			same: { importId: first, fresh: 0, here: 6, gone: 0 }
		});
		expect(await b.startBackupImport(second)).toEqual({ started: true });
		await b.settled();
		expect(log.importCounts(second, true)).toMatchObject({ fresh: 0, merged: 6 });
		// A title not set here follows the app (doc/SERIES.md, "Who speaks for the source").
		expect(seriesBy(LANTERN)!.title).toBe('Lantern Keepers');
	});

	it('a scan of the anime folder whose NFO says another title does not speak', async () => {
		const show = join(library, 'Anime', 'Lantern Keepers');
		mkdirSync(join(show, 'Season 1'), { recursive: true });
		writeFileSync(
			join(show, 'tvshow.nfo'),
			tvshowNfo({
				key: LANTERN,
				title: 'A Title tsundoku Wrote',
				plot: '',
				status: '',
				genres: [],
				source: 'Made-Up Shows'
			})
		);
		writeFileSync(join(show, 'Season 1', 'S01E01.mkv'), Buffer.alloc(64, 1));
		writeFileSync(
			join(show, 'Season 1', 'S01E01.nfo'),
			episodeNfo({
				sourceUrl: '/anime/lantern-keepers/1',
				title: '',
				season: 1,
				number: 1,
				position: 1,
				durationS: 1440,
				note: ''
			})
		);
		try {
			await runImport(library, { now: 1_800_002_000_000 });
			expect(seriesBy(LANTERN)!.title).toBe('Lantern Keepers');
		} finally {
			rmSync(join(library, 'Anime'), { recursive: true, force: true });
		}
	});
});

// ---- LNReader --------------------------------------------------------------------

const FERRY_NOVEL = novelKeyOf('madeup.novels', 'novel/moonlit-ferry');
const GLASS = novelKeyOf('madeXup', 'novel/glass-orchard');

const lnChapter = (path: string, n: number, read = false) => ({
	path,
	name: `Chapter ${n}`,
	position: n,
	chapterNumber: n,
	unread: !read,
	readTime: read ? '2026-11-02 10:30:00' : null,
	releaseTime: null
});

/**
 * An LNReader backup: a zip of JSON, as the planning read recalled it
 * (doc/IMPORT-LNREADER.md). Two novels in the library: one from a plugin
 * whose id holds a `.`, one from `madeXup`, which a LIKE with an installed
 * `made_up` would take for that plugin's.
 */
function lnFile(title = 'The Moonlit Ferry', more: object[] = []): Uint8Array {
	const novels = [
		{
			id: 11,
			path: 'novel/moonlit-ferry',
			pluginId: 'madeup.novels',
			name: title,
			inLibrary: true,
			isLocal: false,
			chapters: [lnChapter('novel/moonlit-ferry/1', 1, true), lnChapter('novel/moonlit-ferry/2', 2)]
		},
		{
			id: 12,
			path: 'novel/glass-orchard',
			pluginId: 'madeXup',
			name: 'Glass Orchard',
			inLibrary: true,
			isLocal: false,
			chapters: [lnChapter('novel/glass-orchard/1', 1)]
		},
		...more
	];
	return new Uint8Array(
		zip([
			{ name: 'Version.json', data: JSON.stringify({ version: '2.0.0' }), deflate: true },
			{
				name: 'Category.json',
				data: JSON.stringify([
					{ id: 1, name: 'Default', sort: 1, novelIds: [12] },
					{ id: 2, name: 'Reading Now', sort: 2, novelIds: [11] }
				]),
				deflate: true
			},
			...novels.map((n) => ({
				name: `NovelAndChapters/${(n as { id: number }).id}.json`,
				data: JSON.stringify(n),
				deflate: true
			}))
		])
	);
}

const installPlugin = (id: string, name: string) =>
	db()
		.prepare(
			`INSERT INTO novel_plugins (id, name, version, hash, installed_at, updated_at) VALUES (?, ?, '1.0.0', 'h', 0, 0)`
		)
		.run(id, name);

describe('an LNReader backup', () => {
	let first: number;
	beforeAll(async () => {
		// An added repository lists one of the plugins: its name, and INSTALL.
		const repo = Number(
			db()
				.prepare(
					`INSERT INTO novel_repos (url, name, added_at) VALUES ('https://repo.example/plugins.min.json', 'Made-Up Repo', 0)`
				)
				.run().lastInsertRowid
		);
		db()
			.prepare(
				`INSERT INTO novel_listings (repo_id, plugin, listing) VALUES (?, 'madeup.novels', ?)`
			)
			.run(repo, JSON.stringify({ id: 'madeup.novels', name: 'Made-Up Novels', version: '1.0.0' }));
		const r = await upload(lnFile(), 'lnreader_backup_2026-12-01_10-00.zip', 'phone');
		expect(r.state).toBe('read');
		first = r.state === 'read' ? r.id : -1;
	});

	it('is read as LNReader’s, and previews its novels with the plugins they need', async () => {
		expect(b.importRow(first)).toMatchObject({ state: 'read', app: 'lnreader', seriesTotal: 2 });
		const p = (await b.previewImport(first, true))!;
		expect(p.ok).toBe(true);
		if (!p.ok) return;
		expect(p.preview).toMatchObject({ app: 'lnreader', series: 2, sources: 2, alreadyHere: 0 });
		expect(p.preview.missing).toEqual([
			{
				id: 'ln:madeup.novels',
				name: 'Made-Up Novels',
				series: 1,
				found: { pkg: 'ln:madeup.novels', extension: 'Made-Up Novels', repo: 'Made-Up Repo' },
				tab: 'novels'
			},
			{ id: 'ln:madeXup', name: 'madeXup', series: 1, found: null, tab: 'novels' }
		]);
		// LNReader's default category is no chip.
		expect(p.preview.categories.map((c) => c.name)).toEqual(['Reading Now']);
		// A novel counts in the registry's unit, as every screen after IMPORT
		// counts these entries (doc/IMPORT-LNREADER.md, "Limits").
		expect(p.preview.units).toEqual([
			{ unit: { short: 'VOL', long: 'VOLUME', done: 'READ' }, read: 1, of: 3 }
		]);
	});

	it('IMPORT lands each novel where ADD would, NOT DOWNLOADED, with what was read', async () => {
		expect(await b.startBackupImport(first)).toEqual({ started: true });
		await b.settled();
		const row = b.importRow(first)!;
		expect(row).toMatchObject({ state: 'done', seriesTotal: 2, seriesDone: 2 });
		const job = db().prepare(`SELECT * FROM scan_jobs WHERE id = ?`).get(row.jobId) as {
			source_label: string;
		};
		expect(job.source_label).toBe('LNREADER BACKUP');
		expect(seriesBy(FERRY_NOVEL)).toMatchObject({
			title: 'The Moonlit Ferry',
			kind: 'novel',
			root: join(library, 'devices', 'tsundoku', 'Library')
		});
		expect(entriesOf(seriesBy(FERRY_NOVEL)!.id)).toEqual([
			{
				source_url: 'novel/moonlit-ferry/1',
				available: 0,
				read_at: new Date(2026, 10, 2, 10, 30).getTime(),
				last_position: null
			},
			{ source_url: 'novel/moonlit-ferry/2', available: 0, read_at: null, last_position: null }
		]);
		// Not installed: the name an added repository lists it by.
		expect(
			db()
				.prepare(
					`SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
					WHERE st.series_id = ? AND t.namespace = 'source'`
				)
				.pluck()
				.all(seriesBy(FERRY_NOVEL)!.id)
		).toEqual(['Made-Up Novels']);
		expect(row.outcome.noSource!.map((s) => s.name).sort()).toEqual(['Made-Up Novels', 'madeXup']);
	});

	it('counts NO SOURCE by family, a plugin id’s prefix compared exactly', () => {
		expect(log.importCounts(first, true)).toEqual({ fresh: 2, merged: 0, noSource: 2 });
		// `made_up` would match `madeXup` as a LIKE pattern.
		installPlugin('made_up', 'Made Up');
		installPlugin('madeup.novels', 'Made-Up Novels');
		try {
			expect(log.importCounts(first, true)).toEqual({ fresh: 2, merged: 0, noSource: 1 });
			expect(log.sourcesLacking(first, true)).toEqual(['madeXup']);
		} finally {
			db().prepare(`DELETE FROM novel_plugins WHERE id IN ('made_up', 'madeup.novels')`).run();
		}
	});

	it('gives each lacking plugin EXTENSIONS’ novels tab', () => {
		expect(
			Object.fromEntries(
				log.visibleRow(b.importRow(first)!, true).outcome.noSource!.map((s) => [s.name, s.tabs])
			)
		).toEqual({ 'Made-Up Novels': ['novels'], madeXup: ['novels'] });
	});

	it('says what came in in a novel’s unit', () => {
		expect(log.importUnits(first, true)).toEqual(['VOLUME']);
	});

	it('a second backup is the same library: its novels are ALREADY HERE, and its words speak', async () => {
		const r = await upload(
			lnFile('The Moonlit Ferry Home'),
			'lnreader_backup_2026-12-08_10-00.zip'
		);
		const second = r.state === 'read' ? r.id : -1;
		const p = (await b.previewImport(second, true))!;
		expect(p.ok && p.preview).toMatchObject({
			alreadyHere: 2,
			same: { importId: first, fresh: 0, here: 2, gone: 0 }
		});
		expect(await b.startBackupImport(second)).toEqual({ started: true });
		await b.settled();
		expect(log.importCounts(second, true)).toMatchObject({ fresh: 0, merged: 2 });
		// Its root is tsundoku's own device folder, and it still speaks: the file says it is a phone app's.
		expect(seriesBy(FERRY_NOVEL)!.title).toBe('The Moonlit Ferry Home');
		expect(seriesBy(GLASS)!.title).toBe('Glass Orchard');
	});

	it('a damaged novel is refused by its name, and the rest come in', async () => {
		const bytes = new Uint8Array(
			zip([
				{ name: 'NovelAndChapters/31.json', data: '{ "name": "Torn Page", "pluginId": 7 }' },
				{
					name: 'NovelAndChapters/32.json',
					data: JSON.stringify({
						id: 32,
						path: 'novel/whole',
						pluginId: 'madeup.novels',
						name: 'A Whole One',
						chapters: []
					})
				},
				{ name: 'NovelAndChapters/33.json', data: '{ cut' }
			])
		);
		const r = await b.readBackupFile(bytes, 'damaged.zip');
		expect(r).toMatchObject({ ok: true, app: 'lnreader', damaged: ['Torn Page', ''] });
	});

	it('a zip that isn’t LNReader’s is refused with a sentence, and nothing is kept', async () => {
		const cbz = new Uint8Array(zip([{ name: 'page-001.jpg', data: Buffer.alloc(32, 7) }]));
		const r = await upload(cbz, 'Some Chapter.cbz');
		expect(r).toMatchObject({
			state: 'refused',
			reason: 'SOME CHAPTER.CBZ · A ZIP WITH NO LNREADER NOVEL IN IT · NOTHING CHANGED'
		});
		expect(b.importRow(r.state === 'refused' ? r.id! : -1)).toMatchObject({ app: '', stored: '' });
		const broken = await b.readBackupFile(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), 'cut.zip');
		expect(broken).toEqual({
			ok: false,
			app: '',
			reason: 'CUT.ZIP · A ZIP THAT DOESN’T READ · NOTHING CHANGED'
		});
	});

	it('an LNReader backup of an empty library says there is nothing to bring in', async () => {
		const empty = new Uint8Array(
			zip([
				{ name: 'Version.json', data: '{"version":"2.0.0"}' },
				{
					name: 'NovelAndChapters/41.json',
					data: JSON.stringify({
						id: 41,
						path: 'n/a',
						pluginId: 'madeup.novels',
						name: 'Browsed',
						inLibrary: false
					})
				}
			])
		);
		expect(await b.readBackupFile(empty, 'empty.zip')).toEqual({
			ok: false,
			app: 'lnreader',
			reason: 'NOTHING TO BRING IN · LNREADER BACKUP · 0 SERIES IN ITS LIBRARY · 1 ONLY BROWSED'
		});
	});

	it('one none of whose novels reads names them, as LNREADER’s, instead of an empty library', async () => {
		// A renamed field, the likeliest change in a real file: `plugin_id`, not `pluginId`.
		const renamed = (id: number, name: string) => ({
			name: `NovelAndChapters/${id}.json`,
			data: JSON.stringify({
				id,
				path: `novel/${id}`,
				plugin_id: 'madeup.novels',
				name,
				inLibrary: true,
				chapters: [lnChapter(`novel/${id}/1`, 1, true)]
			}),
			deflate: true
		});
		const bytes = new Uint8Array(
			zip([
				{ name: 'Version.json', data: '{"version":"2.0.0"}' },
				renamed(61, 'The Harbour Clockmaker'),
				renamed(62, 'Salt and Lanterns'),
				{ name: 'NovelAndChapters/63.json', data: '{ cut' }
			])
		);
		const r = await upload(bytes, 'lnreader_backup_2026-12-20_10-00.zip');
		expect(r).toEqual({
			state: 'refused',
			id: expect.any(Number),
			reason:
				'NOTHING TO BRING IN · LNREADER BACKUP · 3 NOVELS IN IT DON’T READ AS LNREADER’S: The Harbour Clockmaker · Salt and Lanterns · UNTITLED'
		});
		expect(b.importRow(r.state === 'refused' ? r.id! : -1)).toMatchObject({
			state: 'refused',
			app: 'lnreader',
			stored: ''
		});
	});

	it('a novel whose bytes don’t inflate is named untitled there too, beside what was only browsed', async () => {
		const name = 'NovelAndChapters/71.json';
		const bytes = new Uint8Array(
			zip([
				{
					name,
					data: JSON.stringify({ id: 71, path: 'n/71', pluginId: 'madeup.novels' }),
					deflate: true
				},
				{ name: 'Version.json', data: '{"version":"2.0.0"}' },
				{
					name: 'NovelAndChapters/72.json',
					data: JSON.stringify({
						id: 72,
						path: 'n/72',
						pluginId: 'madeup.novels',
						name: 'Browsed',
						inLibrary: false
					})
				}
			])
		);
		// The first member's deflate stream, from its first byte: a block of type 3, which no inflater takes.
		bytes[30 + name.length] = 0xff;
		expect(await b.readBackupFile(bytes, 'torn.zip')).toEqual({
			ok: false,
			app: 'lnreader',
			reason:
				'NOTHING TO BRING IN · LNREADER BACKUP · 1 ONLY BROWSED · 1 NOVEL IN IT DOESN’T READ AS LNREADER’S: UNTITLED'
		});
	});

	it('one whose library holds only novels no key can carry is refused naming them, not offered as IMPORT 0 SERIES', async () => {
		const odd = (id: number, name: string) => ({
			name: `NovelAndChapters/${id}.json`,
			data: JSON.stringify({ id, path: `novel/${id}`, pluginId: 'bad id!', name, inLibrary: true }),
			deflate: true
		});
		const probe = new Uint8Array(
			zip([{ name: 'Version.json', data: '{"version":"2.0.0"}' }, odd(81, 'Novel 1')])
		);
		const r = await upload(probe, 'lnreader_backup_2026-12-21_10-00.zip');
		expect(r).toEqual({
			state: 'refused',
			id: expect.any(Number),
			reason:
				'NOTHING TO BRING IN · LNREADER BACKUP · 1 NOVEL FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 1'
		});
		expect(b.importRow(r.state === 'refused' ? r.id! : -1)).toMatchObject({
			state: 'refused',
			app: 'lnreader',
			seriesTotal: 0,
			stored: ''
		});

		// No novel a key can carry, one that can't be, and one that doesn't read: both named.
		const mixed = new Uint8Array(
			zip([
				{ name: 'Version.json', data: '{"version":"2.0.0"}' },
				odd(82, 'Novel 2'),
				{ name: 'NovelAndChapters/83.json', data: '{ "name": "Torn Page", "pluginId": 7 }' }
			])
		);
		expect(await b.readBackupFile(mixed, 'mixed.zip')).toEqual({
			ok: false,
			app: 'lnreader',
			reason:
				'NOTHING TO BRING IN · LNREADER BACKUP · 1 NOVEL FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 2 · 1 NOVEL IN IT DOESN’T READ AS LNREADER’S: Torn Page'
		});

		// A preview read before this rule was kept with 0 series; it reads its file
		// again, so it is refused now, and its IMPORT starts nothing.
		const stored = join(area, 'kept-before.zip');
		writeFileSync(stored, probe);
		const before = Number(
			db()
				.prepare(
					`INSERT INTO imports (created_at, app, file_name, file_bytes, origin, state, refusal, series_total, stored)
					VALUES (?, 'lnreader', 'kept-before.zip', ?, 'desktop', 'read', '', 0, ?)`
				)
				.run(Date.now(), probe.length, stored).lastInsertRowid
		);
		const why =
			'NOTHING TO BRING IN · LNREADER BACKUP · 1 NOVEL FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 1';
		expect(await b.previewImport(before, true)).toMatchObject({ ok: false, reason: why });
		expect(await b.startBackupImport(before)).toEqual({ started: false, reason: why });
		expect(b.importRow(before)).toMatchObject({ state: 'read', seriesTotal: 0 });
	});

	it('a novel ADD made keeps its cover when the backup holds LNReader’s blank for it', async () => {
		// Written as ADD writes it: planNovel's plan, the cover publicCover dropped.
		const path = 'novel/blank-cover';
		const key = novelKeyOf('madeup.novels', path);
		const plan = planNovel(
			{
				name: 'Lantern Without a Picture',
				path,
				chapters: [{ name: 'Chapter 1', path: `${path}/1` }]
			},
			{ plugin: 'madeup.novels', name: 'Made-Up Novels' },
			Date.now()
		);
		plan.coverUrl = undefined;
		const rootId = ensureNamedRoot(
			db(),
			'Library',
			join(library, 'devices', 'tsundoku', 'Library'),
			false
		);
		writeSeries(plan, { rootId, jobId: null, now: Date.now(), asked: 'add' });
		const coverOf = () =>
			db().prepare(`SELECT cover_url FROM series WHERE origin_key = ?`).pluck().get(key);
		expect(coverOf()).toBe('');

		const r = await upload(
			lnFile('The Moonlit Ferry', [
				{
					id: 13,
					path,
					pluginId: 'madeup.novels',
					name: 'Lantern Without a Picture',
					cover:
						'https://github.com/LNReader/lnreader-plugins/blob/master/icons/coverNotAvailable.webp?raw=true',
					inLibrary: true,
					chapters: [lnChapter(`${path}/1`, 1, true)]
				}
			]),
			'lnreader_backup_2026-12-15_10-00.zip'
		);
		const id = r.state === 'read' ? r.id : -1;
		expect(await b.startBackupImport(id)).toEqual({ started: true });
		await b.settled();
		expect(b.importRow(id)).toMatchObject({ state: 'done', seriesDone: 3 });
		// The read state came in; the blank did not.
		expect(entriesOf(seriesBy(key)!.id)[0].read_at).not.toBeNull();
		expect(coverOf()).toBe('');
	});

	it('members whose claimed sizes add up past the cap are refused before any is read', async () => {
		// Each well under the cap alone, deflated to almost nothing; together past it.
		const big = (id: number) => ({
			name: `NovelAndChapters/${id}.json`,
			data: JSON.stringify({
				id,
				path: `n/${id}`,
				pluginId: 'madeup.novels',
				name: 'x'.repeat(600_000)
			}),
			deflate: true
		});
		const bomb = new Uint8Array(zip([big(51), big(52)]));
		expect(bomb.length).toBeLessThan(20_000);
		expect(await b.readBackupFile(bomb, 'bomb.zip', 1024 * 1024)).toEqual({
			ok: false,
			app: 'lnreader',
			reason: 'BOMB.ZIP · IT UNPACKS TO MORE THAN THE 1 MB A BACKUP MAY HOLD · NOTHING CHANGED'
		});
		// One of them alone is read.
		expect(
			await b.readBackupFile(new Uint8Array(zip([big(51)])), 'one.zip', 1024 * 1024)
		).toMatchObject({
			ok: true
		});
	});
});

describe('what can happen while a zip is being read', () => {
	const rows = () => (db().prepare(`SELECT COUNT(*) n FROM imports`).get() as { n: number }).n;
	/** An LNReader zip whose first piece is in, and what sends its last. */
	async function almost(name: string) {
		const file = lnFile('Almost Read');
		const head = { name, size: file.length, origin: 'desktop' as const };
		const cut = file.length - 10;
		const first = await b.receiveChunk({ ...head, token: null, offset: 0 }, file.subarray(0, cut));
		if (first.state !== 'more') throw new Error(first.state);
		const last = () =>
			b.receiveChunk({ ...head, token: first.token, offset: cut }, file.subarray(cut));
		return { token: first.token, last };
	}

	it('the last piece sent twice makes one row, and the file it completed is kept', async () => {
		const { last } = await almost('lnreader_backup_2026-12-10_01-00.zip');
		const before = rows();
		const [one, two] = await Promise.all([last(), last()]);
		expect(one.state).toBe('read');
		expect(two).toMatchObject({ state: 'refused', id: null });
		expect(rows() - before).toBe(1);
		const p = await b.previewImport(one.state === 'read' ? one.id : -1, true);
		expect(p?.ok).toBe(true);
	});

	it('CANCEL while it is read keeps neither the file nor a row', async () => {
		const { token, last } = await almost('lnreader_backup_2026-12-10_02-00.zip');
		const before = rows();
		const files = b.storedFiles().length;
		const answer = last();
		await b.cancelUpload(token);
		expect(await answer).toMatchObject({ state: 'refused', id: null });
		expect(rows()).toBe(before);
		expect(b.storedFiles().length).toBe(files - 1);
	});

	it('a press refused because its file is gone can be pressed again', async () => {
		const r = await upload(lnFile('Gone Away'), 'lnreader_backup_2026-12-10_03-00.zip');
		const id = r.state === 'read' ? r.id : -1;
		rmSync(b.importRow(id)!.stored);
		const gone = { started: false, reason: 'THE FILE IS GONE · CHOOSE IT AGAIN' };
		expect(await b.startBackupImport(id)).toEqual(gone);
		expect(b.importRow(id)!.state).toBe('read');
		expect(await b.startBackupImport(id)).toEqual(gone);
	});
});
