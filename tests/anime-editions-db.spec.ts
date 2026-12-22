import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Edition } from '$lib/library/start';

/**
 * An episode where no program can be started: the web edition's tab and THIS
 * PHONE (doc/ANIME.md, "In a tab and on THIS PHONE"). What needs ffmpeg is
 * never begun, which is told by what the source was asked: each door used to
 * resolve the streams first and find out afterwards. What ffprobe only adds
 * is left out with no error.
 */

// Before anything imports db.ts or data-dirs.ts: both read these once.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 'engine-secret';
const scratch = mkdtempSync(join(tmpdir(), 'tsundoku-anime-editions-'));
process.env.COVER_DIR = join(scratch, 'covers');

const on = vi.hoisted(() => ({ edition: 'self' as Edition, spawned: 0 }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
// As the web build's stub has it (web/node-stubs.js): the call itself throws.
// With the self-hosted edition the program is missing, so nothing is waited for.
vi.mock('node:child_process', async (real) => {
	const cp = await real<typeof import('node:child_process')>();
	const spawn = (...args: unknown[]) => {
		on.spawned++;
		if (on.edition !== 'self')
			throw new Error('node:child_process.spawn is not in the web edition');
		return (cp.spawn as (...a: unknown[]) => unknown)('/nowhere/ffmpeg', ...args.slice(1));
	};
	return { ...cp, spawn, default: { ...cp, spawn } };
});

const SOURCE = '7200';
const ENGINE_SELF = 'http://127.0.0.1:34567';
/** The episodes the source was asked the videos of, in order. */
let asked: string[] = [];
let picture: Buffer;
let server: Server;

beforeAll(async () => {
	picture = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#357' } })
		.png()
		.toBuffer();
	server = createServer((req, res) => {
		if (req.url === '/image/own')
			return res.writeHead(200, { 'content-type': 'image/png' }).end(picture);
		if (req.url === '/video/1.m3u8')
			return res
				.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
				.end('#EXTM3U\n#EXTINF:1440,\n/video/s.ts\n#EXT-X-ENDLIST');
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as { method?: string; episodeData?: { url: string } };
			if (b.method !== 'getVideoList') return res.writeHead(404).end('{}');
			asked.push(b.episodeData!.url);
			res
				.writeHead(200, { 'content-type': 'application/json' })
				.end(JSON.stringify([{ quality: 'Kwik - 360p', videoUrl: `${ENGINE_SELF}/video/1.m3u8` }]));
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
	rmSync(scratch, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
const aniskip = async (input: string | URL | Request, init?: RequestInit) =>
	String(input).startsWith('https://api.aniskip.com/')
		? Response.json({
				found: true,
				results: [
					{ interval: { startTime: 60, endTime: 150 }, skipType: 'op' },
					{ interval: { startTime: 1320, endTime: 1410 }, skipType: 'ed' }
				]
			})
		: realFetch(input, init);
vi.stubGlobal('fetch', aniskip);

const { getDb } = await import('$lib/server/db');
const { ensureRoot } = await import('$lib/server/import/write');
const { forgetStreams } = await import('$lib/server/anime/streams');
const { picturesIdle, wantPictures } = await import('$lib/server/anime/pictures');
const { skipMarksIdle } = await import('$lib/server/anime/skip-marks');
const { spritesIdle } = await import('$lib/server/anime/sprites');
const { drawsFrames, runsFfmpeg } = await import('$lib/server/edition');
const { GET: videos } = await import('../src/routes/api/anime/episode/[entry]/videos/+server');
const { GET: coverPick } = await import('../src/routes/api/series/[id]/cover/pick/+server');

const db = getDb();
db.prepare(
	`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
	VALUES ('e2e.anime', 'Lantern Shows', 'anime', 1, '1.0', '16', ?, 0, 0, '')`
).run('e2e.anime'.padEnd(64, '0'));
db.prepare(
	`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'e2e.anime', 'Lantern Shows', 'en', 'https://site.example')`
).run(SOURCE);
const root = ensureRoot(db, 'Anime', scratch, false);

let shows = 0;
/** A series of `n` episodes of its own, each with the source's picture when `thumb`. */
function show(n: number, thumb = ''): { series: number; episodes: number[] } {
	const key = `/show/${++shows}`;
	const path = join(scratch, `show-${shows}`);
	mkdirSync(path);
	const series = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, path, title, kind, added_at, origin_key) VALUES (?, ?, 'Paper Comet', 'anime', 0, ?)`
			)
			.run(root, path, `aniyomi:${SOURCE}:${key}`).lastInsertRowid
	);
	const add = db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, source_url, thumb_url, season, episode_number)
		VALUES (?, ?, ?, 0, ?, ?, 1, ?)`
	);
	return {
		series,
		episodes: Array.from({ length: n }, (_, i) =>
			Number(
				add.run(series, i + 1, `Ep. ${i + 1}`, `${key}/${i + 1}`, thumb, i + 1).lastInsertRowid
			)
		)
	};
}

/** The player asking for an episode's videos, and everything it starts finishing. */
async function play(entry: number) {
	const res = await videos({
		params: { entry: String(entry) },
		cookies: { get: () => undefined },
		url: new URL(`http://t/api/anime/episode/${entry}/videos`)
	} as never);
	await Promise.all([picturesIdle(), skipMarksIdle(), spritesIdle()]);
	return { status: res.status, body: await res.json() };
}

beforeEach(() => {
	asked = [];
	on.spawned = 0;
	forgetStreams();
});

it('only the self-hosted edition runs ffmpeg', () => {
	expect((['self', 'web', 'local'] as const).map(runsFfmpeg)).toEqual([true, false, false]);
});

it('an edition with no ffmpeg draws frames only in a worker that decodes, and Node is none', () => {
	const worker = { VideoDecoder: class {}, OffscreenCanvas: class {} };
	const all = ['self', 'web', 'local'] as const;
	expect(all.map((e) => drawsFrames(e, worker))).toEqual([false, true, true]);
	expect(all.map((e) => drawsFrames(e, { VideoDecoder: class {} }))).toEqual([false, false, false]);
	expect(all.map((e) => drawsFrames(e))).toEqual([false, false, false]);
});

/** The cover picker's frames for a series: each episode, and whether it can be picked. */
async function frameCells(series: number) {
	const res = await coverPick({
		params: { id: String(series) },
		cookies: { get: () => undefined },
		url: new URL(`http://t/api/series/${series}/cover/pick?way=frame`)
	} as never);
	const body = (await res.json()) as { episodes: { id: number; can: boolean }[] };
	return body.episodes.map((e) => [e.id, e.can]);
}

/** Gives the episode a kept file, as a download would have. */
function keep(series: number, entry: number) {
	const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(series) as {
		path: string;
	};
	writeFileSync(join(path, `${entry}.mkv`), 'a video');
	db.prepare(`UPDATE entries SET available = 1, file = ? WHERE id = ?`).run(`${entry}.mkv`, entry);
}

describe.each(['web', 'local'] as const)('in the %s edition', (edition) => {
	beforeEach(() => void (on.edition = edition));

	it('a series’ screen asks its source for no video, however many episodes lack a picture', async () => {
		const { episodes } = show(4);
		wantPictures(episodes);
		await picturesIdle();
		expect(asked).toEqual([]);
		expect(on.spawned).toBe(0);
	}, 20_000);

	it('the source’s own picture is still kept', async () => {
		const { episodes } = show(1, `${ENGINE_SELF}/image/own`);
		wantPictures(episodes);
		await picturesIdle();
		expect(
			db.prepare(`SELECT thumb_at FROM entries WHERE id = ?`).get(episodes[0])
		).not.toMatchObject({ thumb_at: null });
		expect(asked).toEqual([]);
	});

	it('playing an episode asks for that one alone, and AniSkip still fills its opening and ending', async () => {
		const { series, episodes } = show(4);
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at, format) VALUES (?, ?, ?, 'mihon', 0, 'TV')`
		).run(series, shows, shows);
		const { status, body } = await play(episodes[1]);
		expect(status).toBe(200);
		expect(body.servers).toHaveLength(1);
		expect(asked).toEqual([`/show/${shows}/2`]);
		expect(on.spawned).toBe(0);
		expect([body.intro, body.ending]).toEqual([
			{ start: 60, end: 150 },
			{ start: 1320, end: 1410 }
		]);
	}, 20_000);

	it('an episode that has its file plays from it, with no track or height told and no error', async () => {
		const { series, episodes } = show(1);
		const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(series) as {
			path: string;
		};
		writeFileSync(join(path, '1.mp4'), 'a video');
		db.prepare(`UPDATE entries SET available = 1, file = '1.mp4' WHERE id = ?`).run(episodes[0]);
		const { status, body } = await play(episodes[0]);
		expect(status).toBe(200);
		expect(body.servers[0]).toMatchObject({
			name: 'DOWNLOADED',
			qualities: [{ label: 'Downloaded', height: null, subtitles: [] }]
		});
		expect(on.spawned).toBe(0);
		expect(asked).toEqual([]);
	});

	it('an engine that is off or still starting is not counted against the episode', async () => {
		const { episodes } = show(1);
		const up = process.env.ENGINE_URL;
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		try {
			const { status, body } = await play(episodes[0]);
			expect([status, body.failed]).toEqual([503, 'down']);
			expect(
				db.prepare(`SELECT * FROM episode_failures WHERE entry_id = ?`).all(episodes[0])
			).toEqual([]);
		} finally {
			process.env.ENGINE_URL = up;
		}
	});
});

describe.each(['web', 'local'] as const)(
	'in the %s edition, in a worker that decodes',
	(edition) => {
		beforeEach(() => {
			on.edition = edition;
			vi.stubGlobal('VideoDecoder', class {});
			vi.stubGlobal('OffscreenCanvas', class {});
		});
		afterEach(() => {
			vi.unstubAllGlobals();
			vi.stubGlobal('fetch', aniskip);
		});

		it('the cover picker can take a kept episode’s frame, and not a streamed one’s', async () => {
			const { series, episodes } = show(3);
			db.prepare(`UPDATE entries SET thumb_url = ? WHERE id = ?`).run(
				`${ENGINE_SELF}/image/own`,
				episodes[2]
			);
			keep(series, episodes[0]);
			expect(await frameCells(series)).toEqual([
				[episodes[0], true],
				[episodes[1], false],
				[episodes[2], true]
			]);
			expect(asked).toEqual([]);
		});

		it('a streamed episode’s picture still asks its source for no video', async () => {
			const { episodes } = show(3);
			wantPictures(episodes);
			await picturesIdle();
			expect(asked).toEqual([]);
			expect(on.spawned).toBe(0);
		}, 20_000);
	}
);

describe('in the self-hosted edition', () => {
	beforeEach(() => void (on.edition = 'self'));

	it('the same two doors do ask, so the counts above are the edition’s', async () => {
		const { episodes } = show(3);
		wantPictures(episodes.slice(0, 2));
		await picturesIdle();
		expect(asked).toEqual([`/show/${shows}/1`, `/show/${shows}/2`]);
		expect(on.spawned).toBeGreaterThan(0);
		asked = [];
		forgetStreams();
		await play(episodes[0]);
		expect(asked).toContain(`/show/${shows}/2`);
	}, 30_000);
});
