import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync
} from 'node:fs';
import { chmodSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 'engine-secret';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-anime-download-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The edition each case runs as: a computer's, but for the cases in a tab. */
const on = vi.hoisted(() => ({
	edition: 'self' as 'self' | 'web',
	/** What the disk says of itself, in bytes, where a case stands it in; else the real one's. */
	disk: null as { used: number; free: number } | null
}));
vi.mock('node:fs', async (real) => {
	const fs = await real<typeof import('node:fs')>();
	const statfsSync = ((...a: Parameters<typeof fs.statfsSync>) => {
		if (!on.disk) return fs.statfsSync(...a);
		const bsize = 4096;
		return {
			...fs.statfsSync(...a),
			bsize,
			bavail: Math.floor(on.disk.free / bsize),
			blocks: Math.floor((on.disk.used + on.disk.free) / bsize)
		};
	}) as typeof fs.statfsSync;
	return { ...fs, statfsSync, default: { ...fs, statfsSync } };
});
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

// Downloading episodes (doc/ANIME.md, "Downloading"), with the real
// ffmpeg, from a fake engine whose first server is broken and whose second
// is the fixture clip (tests/fixtures/video), through its /video/ proxy.
const CLIP = readFileSync('tests/fixtures/video/clip.webm');
const SUBS = readFileSync('tests/fixtures/video/en.vtt');
const SELF = 'http://127.0.0.1:34567';
let server: Server;
const seen: string[] = [];
let empty = 0;
/**
 * Set to have getVideoList name these servers instead, each a host that turns
 * the file away, or the clip under another name.
 */
let servers: { name: string; file: string }[] | null = null;
/**
 * Set to have the engine stop answering once it has given the list: an
 * engine restarting mid-episode, so the stream through its proxy is refused.
 */
let stopAfterList = false;
/** How often a host answered, for one that refuses only the first request. */
const asked = new Map<string, number>();
beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push(req.url ?? '');
		if (req.url === '/video/clip.webm')
			return res.writeHead(200, { 'content-type': 'video/webm' }).end(CLIP);
		if (req.url === '/video/en.vtt')
			return res.writeHead(200, { 'content-type': 'text/vtt' }).end(SUBS);
		if (req.url === '/video/refused.webm') return res.writeHead(400).end('Bad Request');
		// An HLS of MPEG-TS segments, which a tab doesn't keep yet.
		if (req.url === '/video/ts.webm')
			return res
				.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
				.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg.ts\n#EXT-X-ENDLIST\n');
		if (req.url === '/video/down.webm') return res.writeHead(503).end('down');
		if (req.url === '/video/limited.webm')
			return res.writeHead(301, { location: '/video/404?msg=Quota+exceeded' }).end();
		// Over its limit for the length probe, and broken its own way for ffmpeg.
		if (req.url === '/video/first.webm') {
			const n = (asked.get(req.url) ?? 0) + 1;
			asked.set(req.url, n);
			return res.writeHead(n === 1 ? 429 : 503).end();
		}
		if (req.url === '/video/page.webm' || req.url?.startsWith('/video/404'))
			return res
				.writeHead(200, { 'content-type': 'text/html' })
				.end('<!DOCTYPE html><html><body>Not here</body></html>');
		if (req.url?.startsWith('/video/')) return res.writeHead(404).end('gone');
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as { method: string };
			if (b.method !== 'getVideoList') return res.writeHead(404).end('{}');
			// A source asked too soon (AnimePahe's, live): no videos, for a while.
			if (empty > 0) {
				empty--;
				return res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
			}
			if (stopAfterList) process.env.ENGINE_URL = 'http://127.0.0.1:1';
			if (servers)
				return res.writeHead(200, { 'content-type': 'application/json' }).end(
					JSON.stringify(
						servers.map((s) => ({
							quality: `${s.name} - 360p`,
							videoUrl: `${SELF}/video/${s.file}.webm`
						}))
					)
				);
			res.writeHead(200, { 'content-type': 'application/json' }).end(
				JSON.stringify([
					{ quality: 'Broken - 720p', videoUrl: `${SELF}/video/broken.webm` },
					{
						quality: 'Kwik - 360p',
						videoUrl: `${SELF}/video/clip.webm`,
						// Two the mux's own 19 languages left untagged.
						subtitleTracks: [
							{ url: `${SELF}/video/en.vtt`, lang: 'English' },
							{ url: `${SELF}/video/en.vtt`, lang: 'Hungarian' },
							{ url: `${SELF}/video/en.vtt`, lang: 'Norwegian Bokmål' }
						]
					}
				])
			);
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
});

const { getDb } = await import('$lib/server/db');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const { attachWritten, runImport } = await import('$lib/server/import/index');
const queue = await import('$lib/server/engine/queue');
const { engineDownSince } = await import('$lib/server/engine/client');
const { downloadStatus } = await import('$lib/library/downloads');
const downloads = await import('$lib/server/downloads');
const anime = await import('$lib/server/anime/download');
const seasons = await import('$lib/server/season-links');
const streams = await import('$lib/server/anime/streams');
const { roomFor, roomMayHaveCome } = await import('$lib/server/engine/lane');

const db = getDb();
db.prepare(
	`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
	VALUES ('e2e.anime', 'AnimePahe', 'anime', 1, '1.0', '16', ?, 0, 0, '')`
).run('e2e.anime'.padEnd(64, '0'));
db.prepare(
	`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('7000', 'e2e.anime', 'AnimePahe', 'en', 'https://site.example')`
).run();
const root = ensureNamedRoot(db, 'Anime', join(library, 'Anime'), false);
const series = (title: string, hidden: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, description) VALUES (?, ?, 'anime', 0, ?, ?, 'AnimePahe', 'A plot.')`
			)
			.run(root, title, `aniyomi:7000:/show/${hidden}`, hidden).lastInsertRowid
	);
const episode = (s: number, n: number, title: string) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available) VALUES (?, ?, ?, ?, 0, ?, 1, ?, 0)`
			)
			.run(s, n, `Ep. ${n}`, title, `/ep/${s}/${n}`, n).lastInsertRowid
	);
const shown = series('Moonlit: Travellers', 0);
const ep1 = episode(shown, 1, 'The First Snow');
const ep2 = episode(shown, 2, '');
const secret = series('A Hidden One', 1);
const hidden1 = episode(secret, 1, 'Quiet');
const deps = { db, library, now: () => 1_800_000_000_000 };
const show = join(library, 'Anime', 'Moonlit_ Travellers');
const file1 = join(show, 'Season 01', 'Moonlit_ Travellers S01E01 The First Snow.mkv');
const entry = (id: number) =>
	db.prepare(`SELECT available, file, bytes, duration_s FROM entries WHERE id = ?`).get(id) as {
		available: number;
		file: string;
		bytes: number;
		duration_s: number | null;
	};

describe('downloading an episode', () => {
	it('queues in its own lane, at the quality ALL chose', async () => {
		await downloads.enqueue(shown, [ep1, ep2], 720);
		expect(queue.queueRows(db).map((r) => r.kind)).toEqual(['anime', 'anime']);
		expect(queue.nextUp(3, Date.now(), db, 'manga')).toEqual([]);
		expect(db.prepare(`SELECT quality FROM anime_episodes WHERE entry_id = ?`).get(ep1)).toEqual({
			quality: 720
		});
	});

	it('muxes the next server that answers into one MKV, in Jellyfin’s layout, beside its NFOs', async () => {
		expect(await anime.runAnimeOnce(deps)).toBe(1);
		expect(existsSync(file1)).toBe(true);
		expect(existsSync(`${file1}.partial`)).toBe(false);
		const probe = JSON.parse(
			execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file1]).toString()
		) as { streams: { codec_type: string; codec_name: string; tags?: { language?: string } }[] };
		expect(probe.streams.map((s) => [s.codec_type, s.codec_name])).toEqual([
			['video', 'vp9'],
			['audio', 'opus'],
			['subtitle', 'subrip'],
			['subtitle', 'subrip'],
			['subtitle', 'subrip']
		]);
		expect(probe.streams.slice(2).map((s) => s.tags?.language)).toEqual(['eng', 'hun', 'nob']);
		const nfo = readFileSync(file1.replace(/\.mkv$/, '.nfo'), 'utf8');
		expect(nfo).toContain(`<uniqueid type="tsundoku" default="true">/ep/${shown}/1</uniqueid>`);
		expect(nfo).toContain('<episode>1</episode>');
		const tv = readFileSync(join(show, 'tvshow.nfo'), 'utf8');
		expect(tv).toContain(
			'<uniqueid type="tsundoku" default="true">aniyomi:7000:/show/0</uniqueid>'
		);
		expect(tv).toContain('<plot>A plot.</plot>');
		// ffmpeg fetched nothing itself: the engine was asked only for what the proxy passed it.
		expect(seen.filter((u) => u.startsWith('/video/'))).toEqual(
			expect.arrayContaining(['/video/broken.webm', '/video/clip.webm', '/video/en.vtt'])
		);
		expect(queue.queueRows(db).map((r) => r.entryId)).toEqual([ep2]);
		const d = await downloads.seriesDownloads(shown, [
			{ id: ep1, available: false },
			{ id: ep2, available: false }
		]);
		expect(d.kind === 'ok' && d.states[ep1]).toEqual({ kind: 'importing' });
	});

	it('attaches onto its episode as it is written, and plays from the file from then on', async () => {
		const before = (db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		expect(await attachWritten(library, [file1], deps.now())).toEqual([]);
		expect((db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(before);
		expect(entry(ep1)).toMatchObject({
			available: 1,
			file: 'Season 01/Moonlit_ Travellers S01E01 The First Snow.mkv',
			bytes: statSync(file1).size
		});
		expect(entry(ep1).duration_s).toBeCloseTo(8, 0);
		expect(db.prepare(`SELECT path FROM series WHERE id = ?`).get(shown)).toEqual({ path: show });
		const s = (await streams.episodeStreams(ep1, false))!;
		expect(s.servers).toHaveLength(1);
		expect(s.servers[0]).toMatchObject({
			name: 'DOWNLOADED',
			qualities: [{ kind: 'file', src: `/api/anime/file/${ep1}` }]
		});
		expect(s.servers[0].qualities[0].subtitles).toEqual([
			{ lang: 'EN', src: `/api/anime/file/${ep1}/subtitle/0` },
			{ lang: 'HU', src: `/api/anime/file/${ep1}/subtitle/1` },
			{ lang: 'NB', src: `/api/anime/file/${ep1}/subtitle/2` }
		]);
	});

	// The scan stays the cross-check: it reads the same files and agrees.
	it('is left exactly as it was by the scan that follows', async () => {
		const before = snapshot(shown);
		await runImport(library, { now: deps.now() });
		expect(snapshot(shown)).toEqual(before);
	});

	// A device that keeps the episode asks one byte to know whether the file
	// changed since (doc/ANIME.md, "Offline"): the version is on every answer.
	it('says its file’s version on the whole answer and a range alike, and a new one once it changes', async () => {
		const { GET } = await import('../src/routes/api/anime/file/[entry]/+server');
		const ask = async (range?: string) => {
			const res = await GET({
				params: { entry: String(ep1) },
				cookies: { get: () => undefined },
				request: new Request(`http://tsundoku.test/api/anime/file/${ep1}`, {
					headers: range ? { range } : {}
				})
			} as unknown as Parameters<typeof GET>[0]);
			await res.arrayBuffer();
			return res;
		};
		const whole = await ask();
		const one = await ask('bytes=0-0');
		expect(one.status).toBe(206);
		expect(one.headers.get('content-range')).toBe(`bytes 0-0/${statSync(file1).size}`);
		expect(whole.headers.get('etag')).toMatch(/^"[0-9a-z]+-[0-9a-z]+"$/);
		expect(one.headers.get('etag')).toBe(whole.headers.get('etag'));
		expect(new Date(whole.headers.get('last-modified')!).getTime()).toBe(
			Math.floor(statSync(file1).mtimeMs / 1000) * 1000
		);
		// The same size downloaded again: only its time tells it apart.
		const { atime, mtime } = statSync(file1);
		utimesSync(file1, atime, new Date(mtime.getTime() + 60_000));
		try {
			expect((await ask('bytes=0-0')).headers.get('etag')).not.toBe(whole.headers.get('etag'));
		} finally {
			utimesSync(file1, atime, mtime);
		}
	});

	it('goes under Anime (hidden) for a hidden series, never where Jellyfin reads', async () => {
		await downloads.enqueue(secret, [hidden1]);
		db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(ep2);
		expect(await anime.runAnimeOnce(deps)).toBe(1);
		expect(
			existsSync(
				join(
					library,
					'Anime (hidden)',
					'A Hidden One',
					'Season 01',
					'A Hidden One S01E01 Quiet.mkv'
				)
			)
		).toBe(true);
		expect(existsSync(join(library, 'Anime', 'A Hidden One'))).toBe(false);
		await runImport(library, { now: deps.now() + 1 });
		expect(entry(hidden1).available).toBe(1);
	});

	it('is NOT DOWNLOADED again when its file is deleted, and streams', async () => {
		rmSync(file1);
		await runImport(library, { now: deps.now() + 2 });
		expect(entry(ep1).available).toBe(0);
		const s = (await streams.episodeStreams(ep1, false))!;
		expect(s.servers.map((x) => x.name)).toEqual(['Broken', 'Kwik']);
	});

	it('asks a source that answered with no videos again, before the queue counts a try', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const ep3 = episode(shown, 3, 'Asked Again');
		await downloads.enqueue(shown, [ep3], 720);
		empty = 2;
		const waits: number[] = [];
		const waiting = { ...deps, wait: async (ms: number) => void waits.push(ms) };
		expect(await anime.runAnimeOnce(waiting)).toBe(1);
		expect(waits).toEqual(anime.REASK_MS);
		const ep4 = episode(shown, 4, '');
		await downloads.enqueue(shown, [ep4], 720);
		empty = 1 + anime.REASK_MS.length;
		expect(await anime.runAnimeOnce(waiting)).toBe(0);
		expect(
			db.prepare(`SELECT state, tries, error FROM download_queue WHERE entry_id = ?`).get(ep4)
		).toEqual({ state: 'queued', tries: 1, error: 'No server answered' });
	});

	it('fails with the player’s line when the host turned the file away, and only then', async () => {
		const tries = async (n: number, list: NonNullable<typeof servers>) => {
			db.prepare(`DELETE FROM download_queue`).run();
			const id = episode(shown, n, `Turned Away ${n}`);
			await downloads.enqueue(shown, [id], 720);
			servers = list;
			try {
				const arrived = await anime.runAnimeOnce(deps);
				const row = db
					.prepare(`SELECT state, tries, failure, error FROM download_queue WHERE entry_id = ?`)
					.get(id) as { state: string; tries: number; failure: string; error: string } | undefined;
				return { arrived, row };
			} finally {
				servers = null;
			}
		};
		const refused = { name: 'Rosebay', file: 'refused' };
		const limited = { name: 'Tidewater', file: 'limited' };
		expect((await tries(40, [refused])).row).toEqual({
			state: 'queued',
			tries: 1,
			failure: 'source',
			error: 'ROSEBAY · THE HOST REFUSED THIS VIDEO'
		});
		// Each server is tried, and the last one's reason is the try's.
		expect((await tries(41, [refused, limited])).row?.error).toBe(
			'TIDEWATER · THE HOST IS OVER ITS LIMIT · TRY LATER'
		);
		expect((await tries(42, [{ name: 'Fernhill', file: 'page' }])).row?.error).toBe(
			'FERNHILL · THE HOST SENT A PAGE, NOT A VIDEO'
		);
		// The length is asked first, and may be what met the quota.
		expect((await tries(43, [{ name: 'Millrace', file: 'first' }])).row?.error).toBe(
			'MILLRACE · THE HOST IS OVER ITS LIMIT · TRY LATER'
		);
		// A host that is down said nothing about the video, whatever the one before it did.
		const down = (await tries(44, [refused, { name: 'Saltmarsh', file: 'down' }])).row;
		expect(down).toMatchObject({ failure: 'source', tries: 1 });
		expect(down?.error).not.toMatch(/THE HOST/);
		// And a host that refused is no failure when the next one sends the episode.
		expect(await tries(45, [refused, { name: 'Kwik', file: 'clip' }])).toEqual({
			arrived: 1,
			row: undefined
		});
	});

	it('says why on the queue screen where a host said, and nothing more where none did', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const said = episode(shown, 50, 'Said');
		const unsaid = episode(shown, 51, 'Unsaid');
		await downloads.enqueue(shown, [said, unsaid], 720);
		const put = db.prepare(
			`UPDATE download_queue SET state = 'failed', tries = 3, failure = 'source', error = ? WHERE entry_id = ?`
		);
		put.run('ROSEBAY · THE HOST REFUSED THIS VIDEO', said);
		put.run('Server returned 5XX Server Error reply', unsaid);
		const { load } = await import('../src/routes/downloads/+page.server');
		const out = (await (load as (e: unknown) => unknown)({
			cookies: { get: () => undefined },
			url: new URL('http://localhost/downloads')
		})) as { view: { failures: { chapterId: number; why: string | null; tries: number }[] } };
		expect(out.view.failures.map((f) => [f.chapterId, f.why, f.tries])).toEqual([
			[said, 'THE HOST REFUSED THIS VIDEO', 3],
			[unsaid, null, 3]
		]);
		// The series screen's row is told the same, and only where a host said.
		const rows = anime.animeSeriesDownloads(
			shown,
			[said, unsaid].map((id) => ({ id, available: false }))
		);
		expect(rows).toMatchObject({ kind: 'ok' });
		expect((rows as { states: unknown }).states).toEqual({
			[said]: { kind: 'failed', chapterId: said, tries: 3, why: 'refused' },
			[unsaid]: { kind: 'failed', chapterId: unsaid, tries: 3 }
		});
		db.prepare(`DELETE FROM download_queue`).run();
	});

	it('names its catalogue entry to Jellyfin only when the link is an anime’s', async () => {
		// A link to the manga (a wrong-kind link an older version could make): its ids are
		// another work's, so tvshow.nfo carries only tsundoku's own key.
		db.prepare(`DELETE FROM download_queue`).run();
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at, format)
			VALUES (?, 30023, 23, 'exact', 0, 'MANGA')`
		).run(shown);
		const tv = () => readFileSync(join(show, 'tvshow.nfo'), 'utf8');
		const ep5 = episode(shown, 5, 'The Manga’s');
		await downloads.enqueue(shown, [ep5], 720);
		expect(await anime.runAnimeOnce(deps)).toBe(1);
		expect(tv()).toContain('<uniqueid type="tsundoku" default="true">');
		expect(tv()).not.toContain('type="anilist"');
		expect(tv()).not.toContain('type="mal"');
		// Relinked to the anime, the next download names it.
		db.prepare(
			`UPDATE series_links SET anilist_id = 178533, mal_id = 58616, format = 'TV' WHERE series_id = ?`
		).run(shown);
		const ep6 = episode(shown, 6, 'The Anime’s');
		await downloads.enqueue(shown, [ep6], 720);
		expect(await anime.runAnimeOnce(deps)).toBe(1);
		expect(tv()).toContain('<uniqueid type="anilist">178533</uniqueid>');
		expect(tv()).toContain('<uniqueid type="mal">58616</uniqueid>');
		db.prepare(`DELETE FROM series_links WHERE series_id = ?`).run(shown);
	});

	it('names the show by its season links, so one with only season 2 linked has ids', async () => {
		// An anime's ids are its season rows': with season 2 linked alone there
		// is still something for tvshow.nfo to name.
		db.prepare(`DELETE FROM download_queue`).run();
		const tv = () => readFileSync(join(show, 'tvshow.nfo'), 'utf8');
		const fetchIt = async (n: number) => {
			const id = Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available) VALUES (?, ?, ?, '', 0, ?, 2, ?, 0)`
					)
					.run(shown, 100 + n, `Ep. ${n}`, `/ep/${shown}/s2/${n}`, n).lastInsertRowid
			);
			await downloads.enqueue(shown, [id], 720);
			expect(await anime.runAnimeOnce(deps)).toBe(1);
		};
		const entryOf = (anilistId: number, malId: number, format: string) => ({
			anilistId,
			malId,
			title: `Entry ${anilistId}`,
			alts: [],
			format,
			country: 'JP',
			year: 2024,
			chapters: null,
			volumes: null,
			episodes: 12,
			season: null,
			seasonYear: 2024,
			status: 'FINISHED',
			coverUrl: ''
		});
		try {
			expect(seasons.linkSeason(shown, 2, 1, entryOf(20002, 30002, 'TV'), 'review')).toBe(true);
			expect(db.prepare(`SELECT 1 FROM series_links WHERE series_id = ?`).get(shown)).toBe(
				undefined
			);
			await fetchIt(1);
			expect(tv()).toContain('<uniqueid type="anilist">20002</uniqueid>');
			expect(tv()).toContain('<uniqueid type="mal">30002</uniqueid>');
			// Season 1 linked to the manga: not the show's own kind of entry,
			// so season 2's ids still name it.
			expect(seasons.linkSeason(shown, 1, 1, entryOf(30023, 23, 'MANGA'), 'review')).toBe(true);
			await fetchIt(2);
			expect(tv()).toContain('<uniqueid type="anilist">20002</uniqueid>');
			expect(tv()).not.toContain('type="mal">23<');
			// Season 1 linked to its anime: season 1's ids are the show's.
			expect(seasons.linkSeason(shown, 1, 1, entryOf(40001, 50001, 'TV'), 'review')).toBe(true);
			await fetchIt(3);
			expect(tv()).toContain('<uniqueid type="anilist">40001</uniqueid>');
			expect(tv()).toContain('<uniqueid type="mal">50001</uniqueid>');
			// A series row that says otherwise is not read: the season rows are.
			db.prepare(
				`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at) VALUES (?, 1, 2, 'review', 0)`
			).run(shown);
			await fetchIt(4);
			expect(tv()).toContain('<uniqueid type="anilist">40001</uniqueid>');
		} finally {
			db.prepare(`DELETE FROM series_season_links WHERE series_id = ?`).run(shown);
			db.prepare(`DELETE FROM series_links WHERE series_id = ?`).run(shown);
		}
	});
});

describe('an engine that is not answering', () => {
	const row = (id: number) =>
		db
			.prepare(`SELECT state, tries, failure, next_at FROM download_queue WHERE entry_id = ?`)
			.get(id);

	it('holds an episode without spending a try, and the episode comes when it answers', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const id = episode(shown, 60, 'Held');
		await downloads.enqueue(shown, [id], 720);
		const real = process.env.ENGINE_URL;
		let now = 1_800_000_100_000;
		const lane = { ...deps, now: () => now, wait: async () => {} };
		// Nothing listens there: the connection is refused, as while a container restarts.
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		try {
			for (let i = 1; i <= queue.MAX_TRIES + 1; i++) {
				expect(await anime.runAnimeOnce(lane)).toBe(0);
				expect(row(id)).toEqual({
					state: 'queued',
					tries: 0,
					failure: 'down',
					next_at: now + queue.DOWN_WAIT_MS
				});
				// Not asked again before its wait is over.
				expect(await anime.runAnimeOnce(lane)).toBe(0);
				now += queue.DOWN_WAIT_MS;
			}
			// What the screens read: QUEUED with no try, never FAILED or TRY n.
			const q = await downloads.queue();
			expect(q.items.filter((i) => i.chapterId === id)).toMatchObject([
				{ state: 'QUEUED', tries: 0 }
			]);
			const d = await downloads.seriesDownloads(shown, [{ id, available: false }]);
			const state = d.kind === 'ok' ? d.states[id] : undefined;
			expect(state).toEqual({ kind: 'queued', chapterId: id });
			expect(downloadStatus(state)).toBe('QUEUED');
		} finally {
			process.env.ENGINE_URL = real;
		}
		expect(await anime.runAnimeOnce(lane)).toBe(1);
		expect(row(id)).toBeUndefined();
	});

	it('holds one whose engine stopped after the list, which ffmpeg says only as a failed input', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const id = episode(shown, 61, 'Cut Off');
		await downloads.enqueue(shown, [id], 720);
		const real = process.env.ENGINE_URL;
		const lane = { ...deps, wait: async () => {} };
		stopAfterList = true;
		servers = [{ name: 'Kwik', file: 'clip' }];
		try {
			expect(await anime.runAnimeOnce(lane)).toBe(0);
		} finally {
			stopAfterList = false;
			servers = null;
			process.env.ENGINE_URL = real;
		}
		expect(row(id)).toEqual({
			state: 'queued',
			tries: 0,
			failure: 'down',
			next_at: deps.now() + queue.DOWN_WAIT_MS
		});
		// The engine back, the list asked afresh clears its mark: a host's own
		// refusal is the source's again, and spends its try.
		db.prepare(`UPDATE download_queue SET next_at = 0 WHERE entry_id = ?`).run(id);
		servers = [{ name: 'Rosebay', file: 'refused' }];
		try {
			expect(await anime.runAnimeOnce(lane)).toBe(0);
		} finally {
			servers = null;
		}
		expect(row(id)).toMatchObject({ state: 'queued', tries: 1, failure: 'source' });
	});

	it('counts only a mark this try left: a failure that asks the engine nothing spends its try', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const held = episode(shown, 62, 'Before');
		await downloads.enqueue(shown, [held], 720);
		const real = process.env.ENGINE_URL;
		const lane = { ...deps, wait: async () => {} };
		// A refusal leaves the client's mark, and nothing answers after it to clear it.
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		try {
			expect(await anime.runAnimeOnce(lane)).toBe(0);
		} finally {
			process.env.ENGINE_URL = real;
		}
		expect(engineDownSince()).not.toBeNull();
		db.prepare(`DELETE FROM download_queue`).run();
		// A source no installed extension has: refused before anything is posted.
		const orphan = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, description) VALUES (?, 'No Extension', 'anime', 0, 'aniyomi:7999:/show/none', 0, 'Gone', '')`
				)
				.run(root).lastInsertRowid
		);
		const id = episode(orphan, 1, 'Nobody');
		await downloads.enqueue(orphan, [id], 720);
		for (let i = 1; i <= queue.MAX_TRIES; i++) {
			db.prepare(`UPDATE download_queue SET next_at = 0 WHERE entry_id = ?`).run(id);
			expect(await anime.runAnimeOnce(lane)).toBe(0);
			expect(row(id)).toMatchObject({
				state: i < queue.MAX_TRIES ? 'queued' : 'failed',
				tries: i,
				failure: 'source'
			});
		}
		// Still marked: the try was spent though the mark outlived it.
		expect(engineDownSince()).not.toBeNull();
	});
});

describe('a full disk on a computer', () => {
	const MB = 1024 * 1024;
	const row = (id: number) =>
		db.prepare(`SELECT state, tries, failure FROM download_queue WHERE entry_id = ?`).get(id) as
			{ state: string; tries: number; failure: string } | undefined;
	/** What the disk says, as `diskRoom` would answer it. */
	let room: { used: number; free: number } | null = null;
	const lane = { ...deps, wait: async () => {}, room: async () => room };
	/** What the stand-in ffmpeg has written of the episode when the disk refuses it. */
	const WROTE = 3 * MB;
	/**
	 * ffmpeg on a disk that fills under it, as it says so: `WROTE` bytes of the
	 * file down, the refusal, then a last line that names nothing. Anything else
	 * it is asked (its demuxer's help) it answers as nothing.
	 */
	const full = join(work, 'ffmpeg-full');
	writeFileSync(
		full,
		`#!/bin/sh
for a; do last="$a"; done
case "$last" in *.partial) head -c ${WROTE} /dev/zero > "$last";; *) exit 0;; esac
echo "[matroska @ 0x5581] Starting new cluster at offset 1048576 bytes" >&2
echo "av_interleaved_write_frame(): No space left on device" >&2
echo "Error writing trailer of $last: No space left on device" >&2
echo "Conversion failed!" >&2
exit 1
`
	);
	chmodSync(full, 0o755);
	const was = process.env.FFMPEG;
	/** The ffmpeg on the path again: unset, as it was, not the string "undefined". */
	const realFfmpeg = () => {
		if (was === undefined) delete process.env.FFMPEG;
		else process.env.FFMPEG = was;
	};
	afterAll(() => {
		realFfmpeg();
		on.disk = null;
		servers = null;
	});

	/** The episode refused by a disk with [free] bytes free, waiting as full with no try. */
	async function refusedAt(free: number, number: number, title: string) {
		db.prepare(`DELETE FROM download_queue`).run();
		const id = episode(shown, number, title);
		await downloads.enqueue(shown, [id], 720);
		servers = [{ name: 'Kwik', file: 'clip' }];
		room = { used: 0, free };
		process.env.FFMPEG = full;
		try {
			expect(await anime.runAnimeOnce(lane)).toBe(0);
		} finally {
			realFfmpeg();
		}
		expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
		return id;
	}

	it('an episode ffmpeg found no room for waits as full: no try, no part left, not asked again until the disk has more than it took', async () => {
		const id = await refusedAt(10_000 * MB, 70, 'Spill');
		expect(readdirSync(join(show, 'Season 01')).filter((f) => f.includes('.partial'))).toEqual([]);
		// The disk says what it said: the source is not asked, nothing is started.
		const asked = seen.length;
		expect(await anime.runAnimeOnce(lane)).toBe(0);
		expect(seen.length).toBe(asked);
		// A little more free is not room: the try filled all there was. The real
		// ffmpeg is back, so a try let go here would download the episode.
		room = { used: 0, free: 10_002 * MB };
		expect(await anime.runAnimeOnce(lane)).toBe(0);
		expect(seen.length).toBe(asked);
		expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
		// More than it took, and the reserve beside it: it goes, and arrives.
		room = { used: 0, free: 10_000 * MB + WROTE + 512 * MB };
		expect(await anime.runAnimeOnce(lane)).toBe(1);
		expect(row(id)).toBeUndefined();
	});

	it('a REMOVE asks the room again, and still holds an episode the disk has less room for than it took', async () => {
		const id = await refusedAt(10_000 * MB, 74, 'Undertow');
		const asked = seen.length;
		// A file removed (DELETE, REMOVE FILE) says room may have come: the lane
		// reads it again, and the need the refused try proved still stands.
		roomMayHaveCome();
		room = { used: 0, free: 10_010 * MB };
		expect(await anime.runAnimeOnce(lane)).toBe(0);
		expect(seen.length).toBe(asked);
		expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
		roomMayHaveCome();
		room = { used: 0, free: 11_000 * MB };
		expect(await anime.runAnimeOnce(lane)).toBe(1);
		expect(row(id)).toBeUndefined();
	});

	it('holds the lane before an episode the disk has no room for, asking the source nothing', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const id = episode(shown, 71, 'Low Tide');
		const next = episode(shown, 72, 'Ebb Tide');
		await downloads.enqueue(shown, [id, next], 720);
		servers = [{ name: 'Kwik', file: 'clip' }];
		// Under the reserve a disk keeps.
		room = { used: 900 * MB, free: 100 * MB };
		const asked = seen.length;
		for (let i = 0; i < 3; i++) expect(await anime.runAnimeOnce(lane)).toBe(0);
		expect(seen.length).toBe(asked);
		expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
		expect(row(next)).toEqual({ state: 'queued', tries: 0, failure: '' });
		// A chapter's lane finding room lets its own rows go, not an episode's.
		queue.roomCame(db, 'manga');
		expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
		room = { used: 0, free: 10_000 * MB };
		expect(await anime.runAnimeOnce(lane)).toBe(1);
		expect(row(id)).toBeUndefined();
		expect(row(next)).toEqual({ state: 'queued', tries: 0, failure: '' });
		db.prepare(`DELETE FROM download_queue`).run();
	});

	it('the app’s lane reads the disk’s own room, and holds on a full one', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		const id = episode(shown, 73, 'Dry Dock');
		await downloads.enqueue(shown, [id], 720);
		on.disk = { used: 999 * MB, free: MB };
		const asked = seen.length;
		vi.useFakeTimers();
		let started: ReturnType<typeof anime.startAnimeWorker> | null = null;
		try {
			started = anime.startAnimeWorker(library, () => {}, db);
			await vi.advanceTimersByTimeAsync(2000);
			expect(row(id)).toEqual({ state: 'queued', tries: 0, failure: 'full' });
			expect(seen.length).toBe(asked);
		} finally {
			await started?.stop();
			vi.useRealTimers();
			on.disk = null;
			db.prepare(`DELETE FROM download_queue`).run();
		}
	});
});

describe('a film', () => {
	const filmRoot = ensureNamedRoot(db, 'Movies', join(library, 'Movies'), false);
	const film = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, description)
				VALUES (?, 'Lupin [Hindi-English] 1080p', 'movie', 0, 'aniyomi:7000:/film/lupin', 0, 'AnimePahe', '')`
			)
			.run(filmRoot).lastInsertRowid
	);
	const play = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, available)
				VALUES (?, 1, 'Lupin', '', 0, '/film/lupin/play', 0)`
			)
			.run(film).lastInsertRowid
	);
	// Linked to TMDB before it downloads: its folder is TMDB's title and year.
	db.prepare(
		`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, title, year, linked_at)
		VALUES (?, 96677, 'movie', 'review', 'Lupin', 2021, 0)`
	).run(film);
	const dir = join(library, 'Movies', 'Lupin (2021)');
	const file = join(dir, 'Lupin (2021).mkv');
	const nfo = () => readFileSync(join(dir, 'Lupin (2021).nfo'), 'utf8');

	it('downloads flat into Movies/<Title (Year)>, beside its <movie> NFO and no tvshow.nfo', async () => {
		db.prepare(`DELETE FROM download_queue`).run();
		await downloads.enqueue(film, [play]);
		// The cases above leave the fake engine as they found it; the waits are
		// stubbed so a slow answer fails here rather than timing out.
		empty = 0;
		const d = { ...deps, wait: async () => {} };
		const got = await anime.runAnimeOnce(d);
		const why = db.prepare(`SELECT state, error FROM download_queue WHERE entry_id = ?`).get(play);
		expect([got, why]).toEqual([1, undefined]);
		expect(existsSync(file)).toBe(true);
		expect(existsSync(join(dir, 'tvshow.nfo'))).toBe(false);
		expect(nfo()).toContain('<movie>');
		expect(nfo()).toContain('<uniqueid type="tmdb">96677</uniqueid>');
		expect(nfo()).toContain('<tsundokuepisode>/film/lupin/play</tsundokuepisode>');
	});

	it('attaches by the Movies root, and the scan after it changes nothing', async () => {
		expect(await attachWritten(library, [file], deps.now())).toEqual([]);
		expect(entry(play)).toMatchObject({ available: 1, file: 'Lupin (2021).mkv' });
		expect(db.prepare(`SELECT kind, path FROM series WHERE id = ?`).get(film)).toEqual({
			kind: 'movie',
			path: dir
		});
		const before = snapshot(film);
		await runImport(library, { now: deps.now() + 3 });
		expect(snapshot(film)).toEqual(before);
	});

	it('writes its NFO again when the TMDB link goes, and never a file that is not there', async () => {
		db.prepare(`DELETE FROM series_tmdb_links WHERE series_id = ?`).run(film);
		expect(await anime.rewriteVideoNfos(film, library)).toBe(1);
		expect(nfo()).not.toContain('type="tmdb"');
		expect(await anime.rewriteVideoNfos(shown, join(work, 'nowhere'))).toBe(0);
	});

	it('switched to a show, moves its file into a show’s place, and UNDO puts it back', async () => {
		const ks = await import('$lib/server/kind-switch');
		const plan = ks.planKindSwitch(film, 'show', library, db)!;
		expect(plan.refused).toBeNull();
		expect(plan.folder).toEqual({
			from: 'Movies/Lupin (2021)',
			to: 'Shows/Lupin (2021)'
		});
		expect(plan.changes).toEqual(['THE FILM BECOMES EPISODE 1 OF A LIST']);
		expect(plan.busy).toBeNull();
		const shows = join(library, 'Shows', 'Lupin (2021)');
		const ep = join(shows, 'Season 01', 'Lupin (2021) S01E01.mkv');
		expect(await ks.switchKind(film, 'show', library, db)).toEqual({
			done: 'NOW A SHOW · 1 FILE MOVED',
			where: 'TO SHOWS/LUPIN (2021)/SEASON 01/',
			moved: 1
		});
		expect(existsSync(ep)).toBe(true);
		expect(existsSync(dir)).toBe(false);
		expect(readFileSync(ep.replace(/\.mkv$/, '.nfo'), 'utf8')).toContain('<episodedetails>');
		expect(readFileSync(join(shows, 'tvshow.nfo'), 'utf8')).toContain(
			'<tsundokukind>show</tsundokukind>'
		);
		expect(db.prepare(`SELECT kind, path FROM series WHERE id = ?`).get(film)).toEqual({
			kind: 'show',
			path: shows
		});
		expect(entry(play)).toMatchObject({
			available: 1,
			file: 'Season 01/Lupin (2021) S01E01.mkv'
		});
		// The scan reads the moved folder as the show it now is, and changes nothing.
		const before = snapshot(film);
		await runImport(library, { now: deps.now() + 4 });
		expect(snapshot(film)).toEqual(before);

		expect(await ks.undoKindSwitch(film, library, db)).toBe(true);
		expect(existsSync(file)).toBe(true);
		expect(existsSync(shows)).toBe(false);
		expect(nfo()).toContain('<movie>');
		expect(db.prepare(`SELECT kind, path FROM series WHERE id = ?`).get(film)).toEqual({
			kind: 'movie',
			path: dir
		});
		expect(entry(play).file).toBe('Lupin (2021).mkv');
		expect(await ks.undoKindSwitch(film, library, db)).toBe(false);
	});

	it('refuses a show of several episodes as a film, saying why', async () => {
		const ks = await import('$lib/server/kind-switch');
		const many = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source)
					VALUES (?, 'Eight Nights', 'show', 0, 'aniyomi:7000:/show/eight', 0, 'AnimePahe')`
				)
				.run(filmRoot).lastInsertRowid
		);
		for (let n = 1; n <= 8; n++)
			db.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, source_url) VALUES (?, ?, ?, 0, ?)`
			).run(many, n, `Ep. ${n}`, `/eight/${n}`);
		expect(ks.planKindSwitch(many, 'movie', library, db)?.refused).toBe('ONE ENTRY · THIS HAS 8');
		await expect(ks.switchKind(many, 'movie', library, db)).rejects.toThrow(/ONE ENTRY/);
	});
});

describe('in a tab, with no ffmpeg', () => {
	/** What the browser says this site may still use, as `navigator.storage.estimate()` answers. */
	const room = { usage: 0, quota: 1e12 };
	/** The tab's lane, reading the room as the app hands it: the browser's estimate. */
	const inTab = { ...deps, room: () => roomFor(library) };
	const was = process.env.FFMPEG;
	beforeAll(() => {
		on.edition = 'web';
		servers = null;
		// Nothing may be spawned: a run of ffmpeg or ffprobe fails at once.
		process.env.FFMPEG = join(work, 'no-ffmpeg');
		process.env.FFPROBE = join(work, 'no-ffprobe');
		vi.stubGlobal('navigator', { onLine: true, storage: { estimate: async () => room } });
	});
	afterAll(() => {
		on.edition = 'self';
		process.env.FFMPEG = was;
		delete process.env.FFPROBE;
		vi.unstubAllGlobals();
		servers = null;
	});
	const tabShow = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, description) VALUES (?, 'Glass Tide', 'anime', 0, 'aniyomi:7000:/show/tab', 0, 'AnimePahe', 'A tide.')`
			)
			.run(root).lastInsertRowid
	);
	const tabFile = (n: number, title: string) =>
		join(library, 'Anime', 'Glass Tide', 'Season 01', `Glass Tide S01E0${n} ${title}.mkv`);
	const state = (id: number) =>
		db
			.prepare(`SELECT state, tries, failure, error FROM download_queue WHERE entry_id = ?`)
			.get(id) as { state: string; tries: number; failure: string; error: string } | undefined;

	it('copies the next server that answers into an MKV, its subtitles beside it, which the player reads', async () => {
		const one = episode(tabShow, 1, 'Ebb');
		await downloads.enqueue(tabShow, [one], 360);
		const r = await anime.runAnimeOnce(inTab);
		expect(r).toBe(1);
		const file = tabFile(1, 'Ebb');
		expect(existsSync(file)).toBe(true);
		expect(readdirSync(join(file, '..')).filter((f) => f.includes('.partial'))).toEqual([]);
		const { ALL_FORMATS, BufferSource, Input } = await import('mediabunny');
		const input = new Input({ source: new BufferSource(readFileSync(file)), formats: ALL_FORMATS });
		expect((await input.getFormat()).name).toBe('Matroska');
		expect((await input.getTracks()).map((t) => `${t.type}:${t.codec}`)).toEqual([
			'video:vp9',
			'audio:opus'
		]);
		input.dispose();
		// Its three subtitles beside it, in the order kept, each the source's WebVTT.
		const { sidecarsOf } = await import('$lib/library/anime-files');
		const sides = sidecarsOf(file, readdirSync(join(file, '..')));
		expect(sides).toHaveLength(3);
		for (let n = 0; n < 3; n++) expect(streams.sidecarSubtitle(file, n)).toBe(SUBS.toString());
		expect(streams.sidecarSubtitle(file, 3)).toBeNull();
		expect(readFileSync(file.replace(/\.mkv$/, '.nfo'), 'utf8')).toContain('<episode>1</episode>');
		expect(state(one)).toBeUndefined();
	});

	it('waits for room as a lane: no try spent, no other episode started, and both go once there is room', async () => {
		const two = episode(tabShow, 2, 'Flood');
		const three = episode(tabShow, 3, 'Neap');
		await downloads.enqueue(tabShow, [two, three], 360);
		room.quota = 1000;
		expect(await anime.runAnimeOnce(inTab)).toBe(0);
		expect(state(two)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		expect(state(three)).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		// While it waits, the next pass asks nothing of the source.
		const asked = seen.length;
		expect(await anime.runAnimeOnce(inTab)).toBe(0);
		expect(seen.length).toBe(asked);
		expect(state(three)).toMatchObject({ state: 'queued', failure: '' });
		room.quota = 1e12;
		expect(await anime.runAnimeOnce(inTab)).toBe(1);
		expect(existsSync(tabFile(2, 'Flood'))).toBe(true);
		expect(await anime.runAnimeOnce(inTab)).toBe(1);
		expect(existsSync(tabFile(3, 'Neap'))).toBe(true);
	});

	it('fails at once, with no try left, a way of sending video it doesn’t keep yet', async () => {
		const four = episode(tabShow, 4, 'Slack');
		await downloads.enqueue(tabShow, [four], 360);
		servers = [{ name: 'Strait', file: 'ts' }];
		expect(await anime.runAnimeOnce(inTab)).toBe(0);
		expect(state(four)).toMatchObject({ state: 'failed', tries: 1, failure: 'not-yet' });
		expect(state(four)?.error).toMatch(/MPEG-TS/);
		servers = null;
	});
});

/** A series and its entries as rows, for a scan to leave alone. */
function snapshot(id: number) {
	return {
		series: db.prepare(`SELECT * FROM series WHERE id = ?`).get(id),
		entries: db.prepare(`SELECT * FROM entries WHERE series_id = ? ORDER BY id`).all(id)
	};
}
