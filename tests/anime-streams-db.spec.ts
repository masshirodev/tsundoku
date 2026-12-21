import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 'engine-secret';

// An episode's streams through tsundoku (doc/ANIME.md, "Streams"):
// a fake engine whose videos are its own /video/ proxy (as AnimePahe's are)
// and a site's playlist with headers (as KickAssAnime's are), behind a fake web.
const SOURCE = '7000';
let engineSeen: { url: string; auth: string; range: string }[] = [];
let siteSeen: { url: string; referer: string }[] = [];
let videoAnswer: unknown[] = [];
let server: Server;
// What the engine itself hands out: its loopback address, inside its container.
const ENGINE_SELF = 'http://127.0.0.1:34567';

/**
 * Hosts that turn a video away, by the last part of the address, each as a
 * real one was seen to or may: the engine's proxy and the site both answer
 * from here, so both ways a stream is fetched meet the same hosts.
 */
const PAGE = '<!DOCTYPE html><html><body>Not here</body></html>';
const SEGMENT = Buffer.concat([Buffer.from([0x47, 0x40, 0x11, 0x10]), Buffer.alloc(5000, 7)]);
const HOSTS: Record<
	string,
	{ status: number; headers?: Record<string, string>; body?: string | Buffer }
> = {
	'400.mkv': { status: 400, body: 'Bad Request' },
	'429.mkv': { status: 429, body: 'slow down' },
	'500.mkv': { status: 500, body: 'oops' },
	// The host's own quota, spent: a redirect to a page that answers 200, or 404.
	'quota.mkv': { status: 301, headers: { location: '404?msg=Quota+exceeded' } },
	'404': { status: 200, headers: { 'content-type': 'text/html' }, body: PAGE },
	'gone.mkv': { status: 302, headers: { location: 'error' } },
	error: { status: 404, headers: { 'content-type': 'text/html' }, body: PAGE },
	'page.mkv': { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: PAGE },
	// A playlist's address that answers the site's own page.
	'page.m3u8': { status: 200, headers: { 'content-type': 'text/html' }, body: PAGE },
	'ok.mkv': {
		status: 206,
		headers: { 'content-type': 'video/x-matroska', 'content-range': 'bytes 0-3/4' },
		body: Buffer.from([1, 2, 3, 4])
	},
	// A segment dressed as a page, as some hosts do: it plays.
	'dressed.ts': { status: 200, headers: { 'content-type': 'text/html' }, body: SEGMENT },
	'list.m3u8': {
		status: 200,
		headers: { 'content-type': 'application/vnd.apple.mpegurl' },
		body: ['#EXTM3U', '#EXTINF:6,', '400.mkv', '#EXTINF:6,', 'ok.mkv', '#EXT-X-ENDLIST'].join('\n')
	},
	'top.m3u8': {
		status: 200,
		headers: { 'content-type': 'application/vnd.apple.mpegurl' },
		body: ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=1000', 'list.m3u8'].join('\n')
	},
	// A master of two variants: the first's segment is refused, the second
	// plays and later fails another way, as hls.js recovering by a switch meets.
	'two.m3u8': {
		status: 200,
		headers: { 'content-type': 'application/vnd.apple.mpegurl' },
		body: [
			'#EXTM3U',
			'#EXT-X-STREAM-INF:BANDWIDTH=2000',
			'first.m3u8',
			'#EXT-X-STREAM-INF:BANDWIDTH=1000',
			'second.m3u8'
		].join('\n')
	},
	'first.m3u8': {
		status: 200,
		headers: { 'content-type': 'application/vnd.apple.mpegurl' },
		body: ['#EXTM3U', '#EXTINF:6,', '400.mkv', '#EXT-X-ENDLIST'].join('\n')
	},
	'second.m3u8': {
		status: 200,
		headers: { 'content-type': 'application/vnd.apple.mpegurl' },
		body: ['#EXTM3U', '#EXTINF:6,', 'ok.mkv', '#EXTINF:6,', '500.mkv', '#EXT-X-ENDLIST'].join('\n')
	}
};
/** Set to make a host answer something else from now on. */
let changed: Record<string, string> = {};
/** While set, a host that was asked waits on it before its answer leaves. */
let held: Promise<void> | null = null;
const hostOf = (url: string) => {
	const name = /\/host\/([^?]+)/.exec(url)?.[1];
	return name ? HOSTS[changed[name] ?? name] : undefined;
};

beforeAll(async () => {
	server = createServer((req, res) => {
		engineSeen.push({
			url: req.url ?? '',
			auth: req.headers.authorization ?? '',
			range: (req.headers.range as string) ?? ''
		});
		const host = hostOf(req.url ?? '');
		if (host) {
			const wait = held;
			const send = () => res.writeHead(host.status, host.headers).end(host.body);
			return wait ? void wait.then(send) : void send();
		}
		if (req.url === '/video/master.m3u8')
			return res
				.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
				.end(
					[
						'#EXTM3U',
						'#EXT-X-STREAM-INF:BANDWIDTH=2300000,RESOLUTION=1920x1080',
						`${ENGINE_SELF}/video/v1080.m3u8`
					].join('\n')
				);
		if (req.url === '/video/v1080.m3u8')
			return res
				.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
				.end(
					[
						'#EXTM3U',
						'#EXTINF:600,',
						`${ENGINE_SELF}/video/seg0`,
						'#EXTINF:840,',
						`${ENGINE_SELF}/video/seg1`,
						'#EXT-X-ENDLIST'
					].join('\n')
				);
		if (req.url === '/video/seg0') {
			const body = Buffer.from([0x47, 1, 2, 3, 4, 5, 6, 7]);
			if (req.headers.range === 'bytes=2-3')
				return res
					.writeHead(206, {
						'content-type': 'video/mp2t',
						'content-range': 'bytes 2-3/8',
						'content-length': '2'
					})
					.end(body.subarray(2, 4));
			return res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': '8' }).end(body);
		}
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as { method: string };
			if (b.method === 'getVideoList')
				return res
					.writeHead(200, { 'content-type': 'application/json' })
					.end(JSON.stringify(videoAnswer));
			res.writeHead(404).end('{}');
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
});

// The web: site.example is on the internet; inside.example is the workstation's own network.
vi.mock('node:dns/promises', () => ({
	lookup: async (host: string) => [
		{ address: host === 'inside.example' ? '10.0.0.5' : '93.184.215.14', family: 4 }
	]
}));
let aniSkipCalls = 0;
const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	// AniSkip: the player's resolve asks it when the source gave no marks.
	if (url.startsWith('https://api.aniskip.com/v2/skip-times/')) {
		aniSkipCalls++;
		return new Response(
			JSON.stringify({
				found: true,
				results: [
					{ interval: { startTime: 60, endTime: 150 }, skipType: 'op' },
					{ interval: { startTime: 1320, endTime: 1410 }, skipType: 'ed' }
				]
			}),
			{ headers: { 'content-type': 'application/json' } }
		);
	}
	if (!url.startsWith('https://site.example/')) return realFetch(input, init);
	siteSeen.push({ url, referer: new Headers(init?.headers).get('referer') ?? '' });
	const host = hostOf(url);
	if (host && held) await held;
	if (host)
		return new Response(host.body ? new Uint8Array(Buffer.from(host.body)) : null, {
			status: host.status,
			headers: host.headers
		});
	if (url.endsWith('/master.m3u8'))
		return new Response(
			[
				'#EXTM3U',
				'#EXTINF:12,',
				'seg/0.jpg',
				'#EXTINF:12,',
				'http://inside.example/seg/1.jpg',
				'#EXT-X-ENDLIST'
			].join('\n'),
			{ headers: { 'content-type': 'application/x-mpegurl' } }
		);
	if (url.endsWith('/seg/0.jpg'))
		return new Response(new Uint8Array([0x47, 9]), { headers: { 'content-type': 'image/jpeg' } });
	if (url.endsWith('/en.srt')) return new Response('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
	return new Response('no', { status: 404 });
});

const { getDb } = await import('$lib/server/db');
const { ensureRoot } = await import('$lib/server/import/write');
const streams = await import('$lib/server/anime/streams');

const db = getDb();
db.prepare(
	`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
	VALUES ('e2e.anime', 'AnimePahe', 'anime', 1, '1.0', '16', ?, 0, 0, '')`
).run('e2e.anime'.padEnd(64, '0'));
db.prepare(
	`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'e2e.anime', 'AnimePahe', 'en', 'https://site.example')`
).run(SOURCE);
const root = ensureRoot(db, 'Anime', '/nowhere/Anime', false);
const series = (hidden: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden) VALUES (?, 'Show', 'anime', 0, ?, ?)`
			)
			.run(root, `aniyomi:${SOURCE}:/show/${hidden}`, hidden).lastInsertRowid
	);
const episode = (seriesId: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, source_url) VALUES (?, 1, 'Ep. 1', 0, '/ep/1')`
			)
			.run(seriesId).lastInsertRowid
	);
const shown = episode(series(0));
const hidden = episode(series(1));

const text = async (src: string, range: string | null = null) => {
	const token = src.split('/').pop()!;
	const r = await streams.serveMedia(token, range);
	return {
		status: r.status,
		type: r.headers.get('content-type'),
		body: Buffer.from(await r.arrayBuffer())
	};
};

const KWIK_AND_VIDSTREAM = [
	{
		quality: 'Kwik - 1080p',
		videoUrl: `${ENGINE_SELF}/video/master.m3u8`,
		timestamps: [
			{ start: 85, end: 175, name: 'Opening', type: 'Opening' },
			{ start: 1290, end: 1380, name: 'Ending', type: 'Ending' }
		]
	},
	{
		quality: 'Vidstream - 720p',
		videoUrl: 'https://site.example/hls/master.m3u8',
		headers: { namesAndValues$okhttp: ['Referer', 'https://site.example/watch'] },
		subtitleTracks: [{ url: 'https://site.example/subs/en.srt', lang: 'English' }]
	}
];

// Each case starts from the source's two servers and nothing kept: several
// set an answer of their own, and a stream resolved by one was served from
// memory to the next, so the order decided what a case saw.
beforeEach(() => {
	videoAnswer = KWIK_AND_VIDSTREAM;
	changed = {};
	streams.forgetStreams();
});

describe('an episode’s streams', () => {
	it('are servers whose every address is tsundoku’s, its opening and ending kept', async () => {
		const s = (await streams.episodeStreams(shown, false))!;
		expect(s.servers.map((x) => [x.n, x.name, x.qualities.map((q) => q.label)])).toEqual([
			[1, 'Kwik', ['1080p']],
			[2, 'Vidstream', ['720p']]
		]);
		expect(s.intro).toEqual({ start: 85, end: 175 });
		expect(s.ending).toEqual({ start: 1290, end: 1380 });
		expect(db.prepare(`SELECT ending_at FROM entries WHERE id = ?`).get(shown)).toEqual({
			ending_at: 1290
		});
		const json = JSON.stringify(s);
		expect(json).not.toMatch(/127\.0\.0\.1|site\.example|engine-secret/);
		expect(s.servers[1].qualities[0].subtitles).toEqual([
			{
				lang: 'EN',
				name: 'English',
				src: expect.stringMatching(/^\/api\/anime\/subtitle\/[A-Za-z0-9_-]{32}$/)
			}
		]);
	});

	it('are a 404 for a hidden series with reveal off', async () => {
		expect(await streams.episodeStreams(hidden, false)).toBeNull();
		expect(await streams.episodeStreams(hidden, true)).not.toBeNull();
	});

	it('keep a recent full answer when the source, asked again too soon, answers with none', async () => {
		const full = (await streams.episodeStreams(shown, false, true, 1_000))!;
		const saved = videoAnswer;
		videoAnswer = [];
		try {
			const again = (await streams.episodeStreams(shown, false, true, 2_000))!;
			expect(again.servers.map((x) => x.name)).toEqual(['Kwik', 'Vidstream']);
			expect(again.resolvedAt).toBe(full.resolvedAt);
			// Long after, none is none.
			const later = (await streams.episodeStreams(shown, false, true, 1_000 + 11 * 60_000))!;
			expect(later.servers).toEqual([]);
		} finally {
			videoAnswer = saved;
		}
	});

	it('ask the source again when the entry’s address is not the one its kept answer was asked at', async () => {
		const ep = episode(
			(db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(shown) as { series_id: number })
				.series_id
		);
		const first = (await streams.episodeStreams(ep, false, false, 1_000))!;
		expect(first.servers.map((x) => x.name)).toEqual(['Kwik', 'Vidstream']);
		const saved = videoAnswer;
		try {
			// Same address, inside the ten minutes: the kept answer, the source not asked.
			videoAnswer = [KWIK_AND_VIDSTREAM[1]];
			expect((await streams.episodeStreams(ep, false, false, 2_000))!.resolvedAt).toBe(1_000);
			// The id now names another episode (SQLite gave a deleted row's id out
			// again, or the address changed): the source is asked for it.
			db.prepare(`UPDATE entries SET source_url = '/ep/other' WHERE id = ?`).run(ep);
			const other = (await streams.episodeStreams(ep, false, false, 3_000))!;
			expect(other.resolvedAt).toBe(3_000);
			expect(other.servers.map((x) => x.name)).toEqual(['Vidstream']);
			// And a source that answers that address with nothing is not given the
			// other address's servers as its "recent full answer".
			db.prepare(`UPDATE entries SET source_url = '/ep/third' WHERE id = ?`).run(ep);
			videoAnswer = [];
			expect((await streams.episodeStreams(ep, false, true, 4_000))!.servers).toEqual([]);
		} finally {
			videoAnswer = saved;
		}
	});

	it('come through the engine’s proxy with its token, playlists rewritten and segments streamed, Range and all', async () => {
		const s = (await streams.episodeStreams(shown, false))!;
		engineSeen = [];
		const master = await text(s.servers[0].qualities[0].src);
		expect(master.type).toBe('application/vnd.apple.mpegurl');
		const variant = master.body
			.toString()
			.split('\n')
			.find((l) => l.startsWith('/api/'))!;
		expect(master.body.toString()).not.toContain('127.0.0.1');
		const media = await text(variant);
		const seg = media.body
			.toString()
			.split('\n')
			.filter((l) => l.startsWith('/api/'));
		expect(seg).toHaveLength(2);
		const whole = await text(seg[0]);
		expect([...whole.body]).toEqual([0x47, 1, 2, 3, 4, 5, 6, 7]);
		const part = await text(seg[0], 'bytes=2-3');
		expect(part.status).toBe(206);
		expect([...part.body]).toEqual([2, 3]);
		expect(engineSeen.map((c) => c.url)).toEqual([
			'/video/master.m3u8',
			'/video/v1080.m3u8',
			'/video/seg0',
			'/video/seg0'
		]);
		expect(engineSeen.every((c) => c.auth === 'Bearer engine-secret')).toBe(true);
		expect(engineSeen[3].range).toBe('bytes=2-3');
	});

	it('come from the site with the source’s headers, never into the workstation, subtitles as WebVTT', async () => {
		const s = (await streams.episodeStreams(shown, false))!;
		siteSeen = [];
		const master = await text(s.servers[1].qualities[0].src);
		const [ok, inside] = master.body
			.toString()
			.split('\n')
			.filter((l) => l.startsWith('/api/'));
		expect((await text(ok)).body.length).toBe(2);
		await expect(text(inside)).rejects.toMatchObject({ status: 502 });
		expect(siteSeen.map((r) => [r.url, r.referer])).toEqual([
			['https://site.example/hls/master.m3u8', 'https://site.example/watch'],
			['https://site.example/hls/seg/0.jpg', 'https://site.example/watch']
		]);
		const vtt = await streams.serveSubtitle(
			s.servers[1].qualities[0].subtitles[0].src.split('/').pop()!
		);
		expect(vtt.headers.get('content-type')).toMatch(/^text\/vtt/);
		expect(await vtt.text()).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHello\n');
	});

	it('never take a site’s loopback address for the engine’s', async () => {
		videoAnswer = [{ quality: '1080p', videoUrl: 'https://site.example/evil/master.m3u8' }];
		const s = (await streams.episodeStreams(shown, false, true))!;
		const token = streams.register({
			url: `${ENGINE_SELF}/video/master.m3u8`,
			headers: {},
			engine: false
		});
		engineSeen = [];
		await expect(streams.serveMedia(token, null)).rejects.toMatchObject({ status: 502 });
		expect(engineSeen).toEqual([]);
		expect(s.servers).toHaveLength(1);
	});

	it('say how long and how heavy a stream is, from its playlists', async () => {
		videoAnswer = [{ quality: 'Kwik - 1080p', videoUrl: `${ENGINE_SELF}/video/master.m3u8` }];
		const s = (await streams.episodeStreams(shown, false, true))!;
		expect(await streams.probe(s.servers[0].qualities[0].src)).toEqual({
			seconds: 1440,
			bandwidth: 2300000
		});
	});

	it('name a source’s separate audio as alternate audio, in a master playlist of tsundoku’s own', async () => {
		videoAnswer = [
			{
				quality: 'KickAssAnime - 1080p',
				videoUrl: `${ENGINE_SELF}/video/v1080.m3u8`,
				audioTracks: [
					{ url: `${ENGINE_SELF}/video/ja.m3u8`, lang: 'Japanese' },
					{ url: `${ENGINE_SELF}/video/en.m3u8`, lang: 'English' },
					// KickAssAnime names each language twice.
					{ url: `${ENGINE_SELF}/video/ja2.m3u8`, lang: 'Japanese' }
				]
			}
		];
		const s = (await streams.episodeStreams(shown, false, true))!;
		const q = s.servers[0].qualities[0];
		expect(q.kind).toBe('hls');
		expect(q.audio.map((a) => a.lang)).toEqual(['JA', 'EN']);
		expect((await streams.probe(q.src)).seconds).toBe(1440);
		const master = (await text(q.src)).body.toString();
		expect(master).toMatch(/^#EXTM3U/);
		expect(master).toMatch(
			/#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="JA",LANGUAGE="ja",DEFAULT=YES/
		);
		expect(master).toMatch(/NAME="EN",LANGUAGE="en",DEFAULT=NO/);
		expect(master).toMatch(
			/#EXT-X-STREAM-INF:BANDWIDTH=\d+,AUDIO="aud"\n\/api\/anime\/media\/[A-Za-z0-9_-]{32}$/
		);
		expect(master).not.toContain('127.0.0.1');
		// A video that is a master playlist already isn't nested: it's served as it is.
		videoAnswer = [{ ...(videoAnswer[0] as object), videoUrl: `${ENGINE_SELF}/video/master.m3u8` }];
		const again = (await streams.episodeStreams(shown, false, true))!;
		expect((await text(again.servers[0].qualities[0].src)).body.toString()).toMatch(
			/#EXT-X-STREAM-INF:BANDWIDTH=2300000,RESOLUTION=1920x1080\n\/api\/anime\/media\//
		);
	});

	it('name every track by a short code of its own, the language in full beside it', async () => {
		// As seen on VidStreaming, KickAssAnime: most
		// labels were codes, Hungarian and Italian whole words, and dozens of
		// subtitles printed over each other.
		const sub = (lang: string, i: number) => ({ url: `${ENGINE_SELF}/subs/${i}.vtt`, lang });
		videoAnswer = [
			{
				quality: 'VidStreaming - 1080p',
				videoUrl: `${ENGINE_SELF}/video/v1080.m3u8`,
				audioTracks: ['Japanese', 'English', 'Hungarian', 'Italian', 'Portuguese (Brazil)'].map(
					(lang, i) => ({ url: `${ENGINE_SELF}/video/a${i}.m3u8`, lang })
				),
				subtitleTracks: [
					'English',
					'Chinese (Traditional)',
					'Chinese (Simplified)',
					'Norwegian (nob)',
					'Spanish',
					'Español',
					'Klingon'
				].map(sub)
			}
		];
		const q = (await streams.episodeStreams(shown, false, true))!.servers[0].qualities[0];
		expect(q.audio.map((a) => [a.lang, a.name])).toEqual([
			['JA', 'Japanese'],
			['EN', 'English'],
			['HU', 'Hungarian'],
			['IT', 'Italian'],
			['PT-BR', 'Portuguese (Brazil)']
		]);
		expect(q.subtitles.map((t) => [t.lang, t.name])).toEqual([
			['EN', 'English'],
			['ZH-HANT', 'Chinese (Traditional)'],
			['ZH-HANS', 'Chinese (Simplified)'],
			['NB', 'Norwegian Bokmål'],
			['ES', 'Spanish'],
			// Two labels that come to one code stay two choices.
			['ES-2', 'Spanish'],
			['KLI', 'Klingon']
		]);
		// The master playlist names the alternate audio by the same code the player matches.
		const master = (await text(q.src)).body.toString();
		expect(master).toMatch(/NAME="PT-BR",LANGUAGE="pt-br"/);
	});

	it('keep a choice of every code the sheet can show, and never a whole word', async () => {
		const { cleanChoice } = await import('$lib/server/anime/choices');
		const { LANGS, langCode, trackCodes } = await import('$lib/library/streams');
		// Every language, every variant a label can carry, an unknown one, and
		// the second of two that share a code: each must be a choice the
		// workstation keeps, or a pick from the sheet is refused and forgotten.
		const labels = LANGS.flatMap(([, name]) => [
			name,
			`${name} (Brazil)`,
			`${name} (Latin America)`,
			`${name} (Traditional)`,
			`${name} (Simplified)`,
			`${name} (Canada)`
		]);
		const codes = [
			...new Set([
				...labels.map(langCode),
				...trackCodes([
					'Spanish',
					'Español',
					'Klingon',
					'Klingonese',
					'Chinese (Traditional)',
					'zh-TW',
					'Indonesia',
					'',
					'',
					'Тагальский'
				])
			])
		];
		expect(codes.filter((c) => cleanChoice('audio', c) !== c)).toEqual([]);
		expect(codes.filter((c) => cleanChoice('subs', c) !== c)).toEqual([]);
		for (const word of ['HUNGARIAN', 'ITALIAN', 'pt-BR', 'PT-', 'EN-TOOLONG', ''])
			expect(cleanChoice('subs', word)).toBeUndefined();
	});

	it('tell a file a hoster links to from HLS', async () => {
		videoAnswer = [{ quality: '720p', videoUrl: 'https://site.example/files/ep1.mp4?sig=1' }];
		const s = (await streams.episodeStreams(shown, false, true))!;
		expect(s.servers[0].qualities[0].kind).toBe('file');
	});

	it('ask AniSkip for what the source left empty, and only once', async () => {
		const linked = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden)
					VALUES (?, 'Linked Show', 'anime', 0, 'aniyomi:${SOURCE}:/show/linked', 0)`
				)
				.run(root).lastInsertRowid
		);
		db.prepare(
			// An anime's entry (TV): AniSkip is asked under no other link.
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at, format) VALUES (?, 1, 21, 'mihon', 0, 'TV')`
		).run(linked);
		const ep = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, source_url, season, episode_number, duration_s)
					VALUES (?, 1, 'Ep. 3', 0, '/ep/3', 1, 3, 1440)`
				)
				.run(linked).lastInsertRowid
		);
		const saved = videoAnswer;
		videoAnswer = [{ quality: 'Kwik - 1080p', videoUrl: `${ENGINE_SELF}/video/master.m3u8` }];
		try {
			aniSkipCalls = 0;
			const s = (await streams.episodeStreams(ep, false, true, Date.now(), true))!;
			expect(s.intro).toEqual({ start: 60, end: 150 });
			expect(s.ending).toEqual({ start: 1320, end: 1410 });
			expect(db.prepare(`SELECT ending_at FROM entries WHERE id = ?`).get(ep)).toEqual({
				ending_at: 1320
			});
			// Asked again, the answer is the one already kept.
			const again = (await streams.episodeStreams(ep, false, true, Date.now(), true))!;
			expect(again.ending).toEqual({ start: 1320, end: 1410 });
			expect(aniSkipCalls).toBe(1);
		} finally {
			videoAnswer = saved;
		}
	});
});

// Both ways a stream is fetched (doc/ANIME.md, "Two ways to fetch"): the
// engine's proxy follows a redirect itself, and the site's is followed by
// net-guard.ts, so where an answer really came from is learnt differently.
describe.each([
	['the engine’s proxy', `${ENGINE_SELF}/video/host/`, true],
	['the site', 'https://site.example/host/', false]
])('a host that turns the stream away, through %s', (_, base, engine) => {
	const at = (name: string) => streams.register({ url: base + name, headers: {}, engine });
	const fails = async (name: string) => {
		const token = at(name);
		const e = await streams.serveMedia(token, 'bytes=0-').then(
			() => null,
			(e: unknown) => e as InstanceType<typeof streams.StreamError>
		);
		return { status: e?.status, host: e?.host, why: streams.hostFailureOf(token) };
	};
	const inside = async (token: string) =>
		(await (await streams.serveMedia(token, null)).text())
			.split('\n')
			.filter((l) => l.startsWith('/api/'))
			.map((l) => l.split('/').pop()!);

	it('is told apart by what the host answered, and kept for the player to ask', async () => {
		expect(await fails('400.mkv')).toEqual({ status: 502, host: 'refused', why: 'refused' });
		expect(await fails('429.mkv')).toEqual({ status: 502, host: 'limit', why: 'limit' });
		expect(await fails('quota.mkv')).toEqual({ status: 502, host: 'limit', why: 'limit' });
		expect(await fails('gone.mkv')).toEqual({ status: 502, host: 'limit', why: 'limit' });
		expect(await fails('page.mkv')).toEqual({
			status: 502,
			host: 'not-video',
			why: 'not-video'
		});
		expect(await fails('page.m3u8')).toEqual({
			status: 502,
			host: 'not-video',
			why: 'not-video'
		});
		// Not the host's word on this video: what it always was.
		expect(await fails('500.mkv')).toEqual({ status: 502, host: null, why: null });
	});

	it('streams what answers untouched, a segment dressed as a page whole', async () => {
		const ok = await streams.serveMedia(at('ok.mkv'), 'bytes=0-3');
		expect([ok.status, ok.headers.get('content-range')]).toEqual([206, 'bytes 0-3/4']);
		expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3, 4]);
		const token = at('dressed.ts');
		const dressed = await streams.serveMedia(token, null);
		expect(Buffer.from(await dressed.arrayBuffer()).equals(SEGMENT)).toBe(true);
		expect(streams.hostFailureOf(token)).toBeNull();
	});

	it('is the stream’s reason when one of its segments is refused, up to the master', async () => {
		const top = at('top.m3u8');
		const [list] = await inside(top);
		const [refused, ok] = await inside(list);
		await expect(streams.serveMedia(refused, null)).rejects.toMatchObject({ host: 'refused' });
		expect([top, list, refused].map((t) => streams.hostFailureOf(t))).toEqual([
			'refused',
			'refused',
			'refused'
		]);
		// Another segment answering doesn't take back why that one failed...
		await (await streams.serveMedia(ok, null)).arrayBuffer();
		expect(streams.hostFailureOf(top)).toBe('refused');
		// ...but the segment itself answering on a retry does.
		await new Promise((ok) => setTimeout(ok, 5));
		changed = { '400.mkv': 'ok.mkv' };
		await (await streams.serveMedia(refused, null)).arrayBuffer();
		expect([top, list, refused].map((t) => streams.hostFailureOf(t))).toEqual([null, null, null]);
	});

	it('is not the stream’s reason once a later failure under it was not the host’s', async () => {
		const top = at('two.m3u8');
		const [first, second] = await inside(top);
		const [refused] = await inside(first);
		const [ok, broken] = await inside(second);
		const before = Date.now();
		await expect(streams.serveMedia(refused, null)).rejects.toMatchObject({ host: 'refused' });
		expect(streams.hostFailureOf(top, before)).toBe('refused');
		// hls.js moves to the other variant, which plays...
		await (await streams.serveMedia(ok, null)).arrayBuffer();
		expect(streams.hostFailureOf(top, before)).toBe('refused');
		// ...and then stops on a 5xx, which is not the host turning it away.
		await new Promise((ok) => setTimeout(ok, 5));
		await expect(streams.serveMedia(broken, null)).rejects.toMatchObject({ host: null });
		expect([top, second, broken].map((t) => streams.hostFailureOf(t, before))).toEqual([
			null,
			null,
			null
		]);
		// The refused variant's own record is its own, and stands.
		expect(streams.hostFailureOf(first, before)).toBe('refused');
		expect(streams.hostFailureOf(refused, before)).toBe('refused');
	});

	it('stays the stream’s reason when an earlier request fails late in another way', async () => {
		const top = at('two.m3u8');
		const [first] = await inside(top);
		const [refused] = await inside(first);
		// A request already on its way, which will end in a 5xx...
		let release = () => {};
		held = new Promise((ok) => (release = ok));
		changed = { '400.mkv': '500.mkv' };
		const early = streams.serveMedia(refused, null).catch((e: unknown) => e);
		await new Promise((ok) => setTimeout(ok, 20));
		changed = {};
		const gate = held;
		held = null;
		// ...while a later one is refused: that refusal ended the stream.
		await expect(streams.serveMedia(refused, null)).rejects.toMatchObject({ host: 'refused' });
		release();
		await gate;
		expect(await early).toMatchObject({ host: null });
		expect([top, first, refused].map((t) => streams.hostFailureOf(t))).toEqual([
			'refused',
			'refused',
			'refused'
		]);
	});

	it('is not the stream’s reason once a later fetch under it threw', async () => {
		const top = at('two.m3u8');
		const [first, second] = await inside(top);
		const [refused] = await inside(first);
		const [ok] = await inside(second);
		const before = Date.now();
		await expect(streams.serveMedia(refused, null)).rejects.toMatchObject({ host: 'refused' });
		await new Promise((ok) => setTimeout(ok, 5));
		// A timeout or a dropped connection: the fetch itself throws.
		const fetchOf = globalThis.fetch;
		globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'));
		try {
			await expect(streams.serveMedia(ok, null)).rejects.toBeTruthy();
		} finally {
			globalThis.fetch = fetchOf;
		}
		expect(streams.hostFailureOf(top, before)).toBeNull();
	});

	it('is forgotten once the stream answers anything else, and never by an answer to an earlier request', async () => {
		const token = at('429.mkv');
		await expect(streams.serveMedia(token, null)).rejects.toMatchObject({ host: 'limit' });
		// A fresh list registers the same address again: why it failed still stands.
		expect(at('429.mkv')).toBe(token);
		expect(streams.hostFailureOf(token)).toBe('limit');
		expect(streams.hostFailureOf(token, Date.now() + 1)).toBeNull();
		// A request already on its way when the host gave out answers late.
		let release = () => {};
		held = new Promise((ok) => (release = ok));
		changed = { '429.mkv': 'ok.mkv' };
		const early = streams.serveMedia(token, null);
		await new Promise((ok) => setTimeout(ok, 20));
		changed = {};
		const gate = held;
		held = null;
		await expect(streams.serveMedia(token, null)).rejects.toMatchObject({ host: 'limit' });
		release();
		await gate;
		await (await early).arrayBuffer();
		expect(streams.hostFailureOf(token)).toBe('limit');
		await new Promise((ok) => setTimeout(ok, 5));
		changed = { '429.mkv': '500.mkv' };
		await expect(streams.serveMedia(token, null)).rejects.toMatchObject({ host: null });
		expect(streams.hostFailureOf(token)).toBeNull();
	});

	it('is learnt by the length probe too, which still answers nothing', async () => {
		const token = at('quota.mkv');
		expect(await streams.probe(streams.mediaRoute(token))).toEqual({
			seconds: null,
			bandwidth: null
		});
		expect(streams.hostFailureAt(streams.mediaRoute(token))).toBe('limit');
	});

	it('of a video with separate audio is its video’s or its audio’s, from this try alone', async () => {
		const audio = at('429.mkv');
		const master = streams.register({
			url: `master:${base}`,
			headers: {},
			engine: false,
			master: { video: at('list.m3u8'), audio: [{ lang: 'JA', token: audio }] }
		});
		expect(streams.hostFailureOf(master)).toBeNull();
		await expect(streams.serveMedia(audio, null)).rejects.toMatchObject({ host: 'limit' });
		expect(streams.hostFailureOf(master)).toBe('limit');
		expect(streams.hostFailureOf(master, Date.now() + 1)).toBeNull();
	});
});

describe('the media routes', () => {
	const get = async (path: '' | '/why', token: string, query = '') => {
		const { GET } =
			path === '/why'
				? await import('../src/routes/api/anime/media/[token]/why/+server')
				: await import('../src/routes/api/anime/media/[token]/+server');
		return (GET as (e: unknown) => Response | Promise<Response>)({
			params: { token },
			url: new URL(`http://localhost/${query}`),
			request: new Request('http://localhost/')
		});
	};

	it('answer a host’s failure with its kind, and say why when asked after', async () => {
		const token = streams.register({
			url: 'https://site.example/host/400.mkv',
			headers: {},
			engine: false
		});
		expect(await (await get('/why', token)).json()).toEqual({ host: null });
		const r = await get('', token);
		expect(r.status).toBe(502);
		expect(await r.json()).toEqual({ message: 'the stream answered 400', host: 'refused' });
		expect(await (await get('/why', token)).json()).toEqual({ host: 'refused' });
		// Only what happened while the player was on it.
		expect(await (await get('/why', token, '?within=60000')).json()).toEqual({ host: 'refused' });
		await new Promise((ok) => setTimeout(ok, 30));
		expect(await (await get('/why', token, '?within=5')).json()).toEqual({ host: null });
	});

	it('know nothing of a token that was forgotten', async () => {
		expect(await (await get('/why', 'x'.repeat(32))).json()).toEqual({ host: null });
		await expect(get('/why', 'short')).rejects.toMatchObject({ status: 404 });
		await expect(get('', 'x'.repeat(32))).rejects.toMatchObject({ status: 404 });
	});
});
