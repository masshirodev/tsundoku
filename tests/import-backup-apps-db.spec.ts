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
const { animeKeyOf } = await import('$lib/library/downloads');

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
 * episodes (one seen, one half watched: 754.4 s, kept in milliseconds), a film
 * from a source set to serve films, and one only browsed.
 */
function aniyomiFile(title = 'Lantern Keepers of the Tide', withManga = true): Uint8Array {
	const half = encode([
		anime(SHOWS, '/anime/lantern-keepers', title, [
			[16, episode('/anime/lantern-keepers/1', 1, 2, [[4, true]])],
			[16, episode('/anime/lantern-keepers/2', 2, 1, [[6, 754_400]])],
			[16, episode('/anime/lantern-keepers/3', 3, 0)],
			[17, 1]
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
		expect(p.preview.kinds).toEqual([
			{ kind: 'manhwa', series: 3 },
			{ kind: 'anime', series: 2 },
			{ kind: 'manga', series: 1 }
		]);
		expect(p.preview.units.map((u) => [u.unit.long, u.read, u.of])).toEqual([
			['CHAPTER', 1, 8],
			['EPISODE', 1, 4]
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
