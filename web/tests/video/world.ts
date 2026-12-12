/**
 * An anime source that does not exist, for the web edition's browser tests
 * (web/tests/anime.e2e.ts, csp.e2e.ts): an Aniyomi repository of one
 * extension, the hosts its videos are on, and the engine between them.
 *
 * The engine is a stand-in, in Node, for what the real one does in a worker or
 * in the phone app. It keeps the habits a player meets (tsundoku-engine,
 * MihonVideoProxy and BrowserEngine):
 *
 * - every address a video names, and every one in its playlists, becomes a
 *   `/video/<token><ending>` of its own, and a token it doesn't know is a 404;
 * - the tokens are in its memory: a reload of the tab forgets them;
 * - the host's status, type and Content-Range are passed on, a rewritten
 *   playlist's too, and no Content-Length;
 * - in a tab it answers one call at a time, through the real queue
 *   (web/engine-queue.js); in the app, side by side.
 *
 * It differs in that it runs no extension, starts at once, and asks its hosts
 * in Node rather than through the fetcher.
 */
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { decodeHead, encodeAnswer, fromBase64 } from '../../engine-frame.js';
import { engineQueue } from '../../engine-queue.js';
import { KEIYOUSHI, extensionRow } from '../extension';

const here = (name: string) => readFileSync(join(process.cwd(), 'web', 'tests', 'video', name));

// ---- the video, the size a real one is ----------------------------------------

/** Bytes nothing compresses or repeats, the same every run. */
function noise(length: number): Buffer {
	const blocks: Buffer[] = [];
	for (let i = 0; blocks.length * 32 < length; i++)
		blocks.push(createHash('sha256').update(`noise ${i}`).digest());
	return Buffer.concat(blocks).subarray(0, length);
}

/** Every box named `name` in an MP4, however deep in the index. */
function boxes(mp4: Buffer, name: string, from = 0, to = mp4.length): number[] {
	const found: number[] = [];
	for (let at = from; at + 8 <= to;) {
		const size = mp4.readUInt32BE(at);
		const type = mp4.toString('latin1', at + 4, at + 8);
		if (type === name) found.push(at);
		if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type))
			found.push(...boxes(mp4, name, at + 8, at + size));
		at += size;
	}
	return found;
}

/**
 * An MP4 made `total` bytes long: noise before each of its chunks, whose places
 * in the index are moved to match, so what plays is the same and a second of it
 * costs what a real episode's does.
 */
function weighed(mp4: Buffer, total: number): Buffer {
	const tables = boxes(mp4, 'stco');
	const places = tables.flatMap((at) =>
		Array.from({ length: mp4.readUInt32BE(at + 12) }, (_, i) => at + 16 + i * 4)
	);
	const chunks = [...new Set(places.map((p) => mp4.readUInt32BE(p)))].sort((a, b) => a - b);
	const each = Math.floor((total - mp4.length) / chunks.length);
	const filler = noise(each);
	const index = Buffer.from(mp4);
	for (const p of places) {
		const chunk = mp4.readUInt32BE(p);
		index.writeUInt32BE(chunk + each * (chunks.indexOf(chunk) + 1), p);
	}
	const [mdat] = boxes(mp4, 'mdat');
	index.writeUInt32BE(mp4.readUInt32BE(mdat) + each * chunks.length, mdat);
	const parts: Buffer[] = [];
	let done = 0;
	for (const chunk of chunks) {
		parts.push(index.subarray(done, chunk), filler);
		done = chunk;
	}
	return Buffer.concat([...parts, index.subarray(done)]);
}

/** A segment with a `free` box of noise after it, which every player skips. */
function weighedSegment(segment: Buffer, total: number): Buffer {
	const free = noise(total - segment.length);
	free.writeUInt32BE(free.length, 0);
	free.write('free', 4, 'latin1');
	return Buffer.concat([segment, free]);
}

/** A whole MP4, and a 360p segment: both several of the port's slices. */
export const MP4_BYTES = 32 * 1024 * 1024;
export const SEGMENT_BYTES = 5 * 1024 * 1024;

type Range = { start: number; end: number };
/** The init and the segments of a single-file playlist of ffmpeg's. */
function cut(playlist: string): { init: Range; segments: Range[] } {
	const range = (length: string, start: string) => ({
		start: Number(start),
		end: Number(start) + Number(length)
	});
	const init = /BYTERANGE="(\d+)@(\d+)"/.exec(playlist)!;
	return {
		init: range(init[1], init[2]),
		segments: [...playlist.matchAll(/#EXT-X-BYTERANGE:(\d+)@(\d+)/g)].map((m) => range(m[1], m[2]))
	};
}

// ---- the hosts ----------------------------------------------------------------

const CDN = 'https://cdn.lantern.example';
type HostAnswer = { status: number; type: string; body: Buffer; ranges?: boolean };

/** What the hosts serve, by address. */
function hosts(): Map<string, HostAnswer> {
	const out = new Map<string, HostAnswer>();
	const put = (path: string, type: string, body: Buffer | string, more: Partial<HostAnswer> = {}) =>
		out.set(CDN + path, { status: 200, type, body: Buffer.from(body), ...more });
	const HLS = 'application/vnd.apple.mpegurl';

	// 360p: a file for each segment, each longer than two slices.
	const high = here('hls-360.mp4');
	const parts = cut(here('hls-360.m3u8').toString());
	put('/hls/360/init.mp4', 'video/mp4', high.subarray(parts.init.start, parts.init.end));
	parts.segments.forEach((r, i) =>
		put(
			`/hls/360/${i}.m4s`,
			'video/mp4',
			weighedSegment(high.subarray(r.start, r.end), SEGMENT_BYTES)
		)
	);
	put(
		'/hls/360.m3u8',
		HLS,
		[
			'#EXTM3U',
			'#EXT-X-VERSION:7',
			'#EXT-X-TARGETDURATION:6',
			'#EXT-X-PLAYLIST-TYPE:VOD',
			'#EXT-X-MAP:URI="360/init.mp4"',
			...parts.segments.flatMap((_, i) => ['#EXTINF:6.0,', `360/${i}.m4s`]),
			'#EXT-X-ENDLIST'
		].join('\n')
	);
	// 180p: ffmpeg's own single file, read by byte ranges.
	put('/hls/180.m3u8', HLS, here('hls-180.m3u8'));
	put('/hls/hls-180.mp4', 'video/mp4', here('hls-180.mp4'));

	put('/comet.mp4', 'video/mp4', weighed(here('episode.mp4'), MP4_BYTES));
	// The same small, from a host that ignores Range.
	put('/whole.mp4', 'video/mp4', here('episode.mp4'), { ranges: false });

	const line = (n: number, from: number) =>
		`${n}\n00:00:${String(from).padStart(2, '0')},000 --> 00:00:${String(from + 9).padStart(2, '0')},900\nLine ${n}\n`;
	put(
		'/en.srt',
		'application/x-subrip',
		[0, 10, 20, 30, 40, 50].map((s, i) => line(i + 1, s)).join('\n')
	);

	put('/refused.mp4', 'text/plain', 'no', { status: 403 });
	put('/limit.m3u8', 'text/plain', 'slow down', { status: 429 });
	put('/page.mp4', 'text/html; charset=utf-8', '<!doctype html><title>Not here</title>');
	return out;
}

// ---- the source ---------------------------------------------------------------

const PKG = 'eu.kanade.tachiyomi.animeextension.en.lanternshows';
export const SOURCE = {
	id: '77',
	name: 'Lantern Shows',
	lang: 'en',
	baseUrl: 'https://example.org'
};

/** Its shows: each is one way a video comes. The first episode listed is the last one out. */
export const SHOWS = {
	hls: 'Paper Comet',
	mp4: 'Glass Tide',
	whole: 'Tin Harbour',
	refused: 'Ash Road'
} as const;
export type Show = keyof typeof SHOWS;

// The heights are the labels' alone (720p is the folder's 360p): SETTINGS'
// QUALITY has no step below 360P, and nothing measures the picture.
const ENGLISH = [{ url: `${CDN}/en.srt`, lang: 'English' }];
const VIDEOS: Record<Show, { quality: string; videoUrl: string; subtitleTracks?: unknown }[]> = {
	hls: [
		{ quality: 'Lantern - 720p', videoUrl: `${CDN}/hls/360.m3u8`, subtitleTracks: ENGLISH },
		{ quality: 'Lantern - 360p', videoUrl: `${CDN}/hls/180.m3u8`, subtitleTracks: ENGLISH },
		{ quality: 'Harbour - 360p', videoUrl: `${CDN}/comet.mp4` }
	],
	mp4: [{ quality: 'Comet - 180p', videoUrl: `${CDN}/comet.mp4`, subtitleTracks: ENGLISH }],
	whole: [{ quality: 'Tin - 180p', videoUrl: `${CDN}/whole.mp4` }],
	refused: [
		{ quality: 'Ash - 360p', videoUrl: `${CDN}/refused.mp4` },
		{ quality: 'Birch - 360p', videoUrl: `${CDN}/limit.m3u8` },
		{ quality: 'Cedar - 360p', videoUrl: `${CDN}/page.mp4` }
	]
};
const EPISODES = 4;

type Call = {
	method: string;
	animeData?: { url: string };
	episodeData?: { url: string };
};
const showOf = (url: string | undefined) => (url ?? '').split('/')[2] as Show;

/** One `/video/` call, as the engine saw it: the host's address, what was asked and what left. */
export type VideoCall = {
	url: string;
	range: string | null;
	status: number;
	bytes: number;
};

export type AnimeEngine = {
	/** The episodes whose videos the source was asked for, in order: `/ep/<show>/<n>`. */
	resolved: string[];
	videos: VideoCall[];
	/** Waits before a `/video/` answer leaves, ms, for a slow link. */
	delay: number;
	/** What a tab's engine waits for before it is ready: the real one takes 10 to 20 s. */
	starting: Promise<void>;
	/** Every token forgotten, as a tab's engine starts again. */
	forget(): void;
	/** One call, in the frame (web/engine-frame.js). */
	handle(head: string, body: string): Promise<string>;
	host(path: string): Buffer;
};

export function animeEngine(): AnimeEngine {
	const served = hosts();
	const tokens = new Map<string, string>();
	const byUrl = new Map<string, string>();
	const proxied = (url: string, hint = '') => {
		let token = byUrl.get(url);
		if (!token) {
			token = randomUUID();
			byUrl.set(url, token);
			tokens.set(token, url);
		}
		return `/video/${token}${/\.[A-Za-z0-9]{1,8}$/.exec(new URL(url).pathname)?.[0] ?? hint}`;
	};
	const absolute = (url: string) => `http://engine.tsundoku.invalid${proxied(url)}`;
	const rewritten = (text: string, base: string) =>
		text
			.split('\n')
			.map((l) =>
				l.startsWith('#')
					? l.replace(/URI="(.*?)"/g, (_, u) => `URI="${proxied(new URL(u, base).href)}"`)
					: l.trim()
						? proxied(new URL(l.trim(), base).href)
						: l
			)
			.join('\n');

	function video(path: string, range: string | null): string {
		const url = tokens.get(path.slice('/video/'.length).split('.')[0]);
		const answer = (status: number, headers: [string, string][], body: Buffer | string) => {
			const bytes = Buffer.from(body);
			engine.videos.push({ url: url ?? path, range, status, bytes: bytes.length });
			return encodeAnswer(status, headers, bytes);
		};
		const file = url ? served.get(url) : undefined;
		if (!url || !file) return answer(404, [['content-type', 'text/plain']], 'Video not found');
		const type: [string, string] = ['content-type', file.type];
		const isList = /mpegurl/.test(file.type);
		const out = (b: Buffer) => (isList ? rewritten(b.toString(), url) : b);
		const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
		if (file.status !== 200 || !m || file.ranges === false)
			return answer(file.status, [type], out(file.body));
		const { length } = file.body;
		const from = Number(m[1]);
		if (from >= length) return answer(416, [type, ['content-range', `bytes */${length}`]], '');
		const to = Math.min(m[2] ? Number(m[2]) : Infinity, length - 1);
		return answer(
			206,
			[type, ['accept-ranges', 'bytes'], ['content-range', `bytes ${from}-${to}/${length}`]],
			out(file.body.subarray(from, to + 1))
		);
	}

	function source(call: Call): unknown {
		const show = showOf(call.animeData?.url ?? call.episodeData?.url);
		switch (call.method) {
			case 'extensionInfo':
				return { name: SOURCE.name, versionName: '14.2', sources: [SOURCE] };
			case 'supportLatestAnime':
				return false;
			case 'filterSchemaAnime':
			case 'preferencesAnime':
				return [];
			case 'getPopularAnime':
				return {
					animes: Object.entries(SHOWS).map(([id, title]) => ({
						url: `/show/${id}`,
						title,
						status: 2
					})),
					hasNextPage: false
				};
			case 'getDetailsAnime':
				return { url: `/show/${show}`, title: SHOWS[show], genre: 'Fantasy', status: 2 };
			case 'getEpisodeList':
				return Array.from({ length: EPISODES }, (_, i) => ({
					url: `/ep/${show}/${EPISODES - i}`,
					name: `Episode ${EPISODES - i}`,
					episode_number: EPISODES - i
				}));
			case 'getVideoList':
				engine.resolved.push(call.episodeData!.url);
				return VIDEOS[show].map((v) => ({
					...v,
					videoUrl: absolute(v.videoUrl),
					subtitleTracks: ((v.subtitleTracks ?? []) as typeof ENGLISH).map((t) => ({
						...t,
						url: absolute(t.url)
					}))
				}));
			default:
				return null;
		}
	}

	const engine: AnimeEngine = {
		resolved: [],
		videos: [],
		delay: 0,
		starting: Promise.resolve(),
		forget() {
			tokens.clear();
			byUrl.clear();
		},
		async handle(head, body) {
			const { url, headers } = decodeHead(head);
			const path = new URL(url, 'http://x').pathname;
			if (path.startsWith('/video/')) {
				if (engine.delay) await new Promise((r) => setTimeout(r, engine.delay));
				return video(path, headers.find(([k]) => k === 'range')?.[1] ?? null);
			}
			if (path.startsWith('/image/')) return encodeAnswer(404, [], Buffer.alloc(0));
			const said =
				path === '/dalvik'
					? source(JSON.parse(new TextDecoder().decode(fromBase64(body))) as Call)
					: path === '/challenges'
						? { solving: {}, solved: {} }
						: null;
			return encodeAnswer(
				200,
				[['content-type', 'application/json']],
				Buffer.from(JSON.stringify(said))
			);
		},
		host: (path) => served.get(CDN + path)!.body
	};
	return engine;
}

/**
 * The tab's engine: `new Worker('/engine-worker.js')` answered by `engine`,
 * one call at a time, its tokens gone each time a tab starts it.
 */
export async function inATab(context: BrowserContext, engine: AnimeEngine): Promise<void> {
	await recordLandings(context);
	let call = engineQueue(engine.handle);
	await context.exposeBinding('__engineStarts', async () => {
		engine.forget();
		call = engineQueue(engine.handle);
		await engine.starting;
	});
	await context.exposeBinding('__engineCall', (_source, head: string, body: string) =>
		call(head, body)
	);
	await context.addInitScript(() => {
		const w = window as unknown as {
			__engineStarts: () => Promise<void>;
			__engineCall: (head: string, body: string) => Promise<string>;
		};
		const RealWorker = window.Worker;
		class EngineWorker {
			onmessage: ((e: { data: unknown }) => void) | null = null;
			terminate() {}
			postMessage(message: { type?: string }, [port]: MessagePort[] = []) {
				if (message.type !== 'engine-start') return;
				port.onmessage = async ({ data }) =>
					port.postMessage({
						id: data.id,
						answer: await w.__engineCall(data.head, data.body ?? '')
					});
				const say = (said: object) => this.onmessage?.({ data: { type: 'engine-state', ...said } });
				queueMicrotask(() => say({ state: 'starting', step: 'runtime' }));
				void w.__engineStarts().then(() => say({ state: 'ready' }));
			}
		}
		window.Worker = new Proxy(RealWorker, {
			construct: (real, args) =>
				String(args[0]).endsWith('/engine-worker.js')
					? new EngineWorker()
					: Reflect.construct(real, args)
		});
		// The tab starts an engine only where the build has its jar.
		const realFetch = window.fetch.bind(window);
		window.fetch = (input, init) =>
			input === '/engine/engine-browser.jar'
				? Promise.resolve(
						new Response('x', {
							status: 206,
							headers: { 'content-type': 'application/java-archive' }
						})
					)
				: realFetch(input, init);
	});
}

/**
 * The phone app, as LOCAL's origin sees it (local-start.e2e.ts): its bridge's
 * `engine` answered by `engine`, side by side as the app's eight threads do,
 * and its `fetch` by Node's.
 */
export async function inTheApp(context: BrowserContext, engine: AnimeEngine): Promise<void> {
	await recordLandings(context);
	await context.exposeBinding(
		'__appAnswer',
		async (_source, op: string, head: string, body: string) => {
			if (op === 'engine') return engine.handle(head, body);
			const { method, url, headers } = decodeHead(head);
			try {
				const res = await fetch(url, {
					method,
					headers,
					body: body ? Buffer.from(body, 'base64') : undefined
				});
				return encodeAnswer(res.status, [...res.headers], new Uint8Array(await res.arrayBuffer()));
			} catch (e) {
				return `ERR ${(e as Error).message}`;
			}
		}
	);
	await context.addInitScript(() => {
		const w = window as unknown as Record<string, unknown> & {
			__appAnswer: (op: string, head: string, body: string) => Promise<string>;
		};
		const SEP = '\u0001';
		const port = {
			onmessage: null as ((e: { data: string }) => void) | null,
			postMessage(text: string) {
				const [id, op, head = '', body = ''] = text.split(SEP);
				void w.__appAnswer(op, head, body).then((a) => port.onmessage?.({ data: id + SEP + a }));
			}
		};
		w.tsundokuNative = port;
		const here = {
			origin: location.origin,
			name: '',
			tvName: '',
			shown: '',
			opened: 1,
			inUse: true,
			local: true,
			series: 0,
			bytes: 0,
			free: 41_000_000_000
		};
		w.TsundokuTV = {
			servers: (which?: string) => JSON.stringify(which === 'local' ? [here] : []),
			welcome: () => undefined,
			open: () => undefined,
			holds: () => undefined,
			named: () => undefined
		};
	});
}

// ---- getting to it ------------------------------------------------------------

/** An Aniyomi repository of one extension: its package name is what makes it anime. */
export async function animeRepo(): Promise<{ address: string; close: () => void }> {
	const files: Record<string, string | Buffer> = {
		'/repo.json': JSON.stringify({
			meta: { name: 'Anime Repo', signingKeyFingerprint: KEIYOUSHI }
		}),
		'/index.min.json': JSON.stringify([
			{
				name: SOURCE.name,
				pkg: PKG,
				apk: 'shows.apk',
				lang: 'en',
				code: 2,
				version: '14.2',
				nsfw: 0,
				sources: [SOURCE]
			}
		]),
		// Any APK the repository's key signed: the stand-in engine never reads it.
		'/apk/shows.apk': readFileSync('tests/fixtures/apk/tachiyomi-all.webtoons-v1.6.2.apk')
	};
	const server = createServer((req, res) => {
		const file = files[new URL(req.url ?? '/', 'http://x').pathname];
		res.writeHead(file ? 200 : 404).end(file ?? '');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.min.json`,
		close: () => void server.close()
	};
}

/** The app up and running its own script, its engine too. */
export async function up(page: Page): Promise<void> {
	const html = page.locator('html');
	await expect(html).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
	await expect(html).toHaveAttribute('data-web-engine', 'ready', { timeout: 60_000 });
}

/** The repository added and the source installed, through the app's own screens. */
export async function installAnime(page: Page, address: string, base = ''): Promise<void> {
	await page.goto(`${base}/`);
	await up(page);
	await page.goto(`${base}/browse/extensions?tab=repos&add=${encodeURIComponent(address)}`);
	await page.getByRole('button', { name: 'ADD Anime Repo' }).click({ timeout: 60_000 });
	await expect(extensionRow(page, 'Anime Repo')).toBeVisible();
	await page.goto(`${base}/browse/extensions?tab=available&kind=anime`);
	const row = extensionRow(page, SOURCE.name);
	await row.getByRole('button', { name: 'INSTALL' }).click({ timeout: 60_000 });
	await expect(row).toContainText('INSTALLED ✓', { timeout: 60_000 });
}

/** BROWSE, the source, a show's preview, ▶: its first episode, in the player. */
export async function playFirst(page: Page, show: Show, base = ''): Promise<void> {
	await page.goto(`${base}/browse/${SOURCE.id}`);
	await page
		.locator('a[href^="/downloads/source/"]', { hasText: SHOWS[show] })
		.click({ timeout: 60_000 });
	await expect(page.getByRole('heading', { name: SHOWS[show] })).toBeVisible({ timeout: 60_000 });
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 60_000 });
}

/** Where the picture is, and whether it moves. */
export const clock = (page: Page) =>
	page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

/** Where each seek of the page's picture landed, kept by the page itself. */
const recordLandings = (context: BrowserContext) =>
	context.addInitScript(() => {
		const landed: number[] = [];
		(window as unknown as { __landed: number[] }).__landed = landed;
		document.addEventListener(
			'seeked',
			(e) => void landed.push((e.target as HTMLVideoElement).currentTime),
			true
		);
	});
export const forgetLandings = (page: Page) =>
	page.evaluate(() => void ((window as unknown as { __landed: number[] }).__landed.length = 0));

/** The picture moves: its own clock goes on by more than a second. */
export async function plays(page: Page): Promise<void> {
	await expect.poll(() => clock(page), { timeout: 90_000 }).toBeGreaterThan(0);
	const now = await clock(page);
	await expect.poll(() => clock(page), { timeout: 90_000 }).toBeGreaterThan(now + 1);
}

/**
 * The picture landed at `at`, and plays on. Read from what the page kept, since
 * a busy machine looks at the clock seconds after it has moved on.
 */
export async function landsAt(page: Page, at: number, within = 1.5): Promise<void> {
	await expect
		.poll(
			async () => {
				const last = await page.evaluate(() =>
					(window as unknown as { __landed: number[] }).__landed.at(-1)
				);
				return last === undefined ? 'nowhere' : Math.abs(last - at) <= within ? 'there' : last;
			},
			{ timeout: 90_000 }
		)
		.toBe('there');
	await plays(page);
}

/** The line drawn is the one for the second on screen: a line each ten (`/en.srt`). */
export async function lineFits(page: Page): Promise<void> {
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const t = document.querySelector('video')!.currentTime;
					const drawn = document.querySelector('.subs')?.textContent?.trim();
					return drawn === `Line ${Math.floor(t / 10) + 1}` || `${drawn} at ${t}`;
				}),
			{ timeout: 30_000 }
		)
		.toBe(true);
}
