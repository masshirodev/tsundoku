import { expect, test } from './fixtures';
import type { Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_TOKEN } from '../playwright.config';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { loopbackMux } from './helpers/loopback-mux';
import {
	alive,
	copyRunsOf,
	ffmpegsOf,
	heard,
	landed,
	landing,
	listsAsked,
	pick,
	player,
	playingFrom,
	press,
	seekTo,
	state,
	tone
} from './helpers/player-probes';

/**
 * A downloaded file's sound in Firefox, where it differs from Chromium
 * (doc/ANIME.md, "What this device decodes"): a FLAC track whose container
 * alone Firefox refuses plays through its plain copy, untouched; an AC-3
 * track through its copy converted to AAC; a 7.1 FLAC track through its
 * copy converted and downmixed to 5.1, which Chromium plays from the file
 * itself, so this is the one place that copy is played in a browser; and a
 * file Firefox takes as it is (Opus, and HEVC, which Chromium does not
 * take) plays from the file, asking for no copy. Firefox's own answers are
 * asked first, so a later Firefox that takes FLAC in Matroska says so there.
 * Its own file because `browserName` is a worker's option, which a describe
 * in the Chromium file cannot change; on a seed and preview of its own,
 * with its media muxed as a download muxes them (tests/helpers/loopback-mux.ts),
 * and the probes the Chromium file uses (tests/helpers/player-probes.ts).
 */
test.use({
	browserName: 'firefox',
	viewport: { width: 1280, height: 800 },
	hasTouch: false,
	isMobile: false,
	deviceScaleFactor: 1,
	// The request lists are page.route's and page.on's to see, not the worker's.
	serviceWorkers: 'block'
});

const work = join(tmpdir(), `tsundoku-e2e-firefox-copies-${process.pid}`);
const show = join(work, 'library', 'anime', 'Firefox Copies');
const repack = join(work, 'home', 'repack');
let server: ChildProcess | null = null;
let base = '';
let seriesId = 0;
const ep = { flac: 0, ac3: 0, wide: 0, opus: 0, hevc: 0 };

// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
test.use({ baseURL: async ({}, use) => use(base) });
test.describe.configure({ mode: 'serial' });

const freePort = () =>
	new Promise<number>((ok, no) => {
		const probe = createServer();
		probe.once('error', no);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => ok(port));
		});
	});

test.beforeAll(async () => {
	test.setTimeout(180_000);
	rmSync(work, { recursive: true, force: true });
	const parts = join(work, 'parts');
	mkdirSync(parts, { recursive: true });
	mkdirSync(show, { recursive: true });
	const ffmpeg = (...args: string[]) =>
		execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=30'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k', '-g', '24'],
		join(parts, 'video.webm')
	);
	// HEVC 8-bit, which Firefox takes in Matroska and this Chromium does not.
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12:duration=30'],
		...['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
		...['-x265-params', 'log-level=error'],
		join(parts, 'hevc.mkv')
	);
	const sound = (name: string, hz: number, codec: string, channels: number) =>
		ffmpeg(
			...['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=30`],
			...['-ac', String(channels), '-c:a', codec, join(parts, name)]
		);
	sound('ja.webm', 440, 'libopus', 2);
	sound('en.webm', 660, 'libopus', 2);
	sound('ja-flac.mka', 440, 'flac', 2);
	sound('ja-ac3.mka', 440, 'ac3', 2);
	sound('wide-flac.mka', 550, 'flac', 8);
	// Eight channels, or the downmix below is never asked for.
	const wide = execFileSync('ffprobe', [
		...['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels'],
		...['-of', 'csv=p=0', join(parts, 'wide-flac.mka')]
	])
		.toString()
		.trim();
	expect(wide, 'the 7.1 FLAC holds eight channels').toBe('8');

	const site = await loopbackMux(parts);
	const en = { file: 'en.webm', lang: 'English' };
	try {
		const mux = (out: string, audio: { file: string; lang: string }[], video = 'video.webm') =>
			site.mux(join(show, out), { video, audio, title: out });
		// The track under test is the file's own, first: a second track goes to
		// its copy in any browser, so it would prove nothing about the container.
		await mux('flac.mkv', [{ file: 'ja-flac.mka', lang: 'Japanese' }, en]);
		await mux('ac3.mkv', [{ file: 'ja-ac3.mka', lang: 'Japanese' }, en]);
		await mux('wide.mkv', [{ file: 'wide-flac.mka', lang: 'Japanese' }]);
		await mux('opus.mkv', [{ file: 'ja.webm', lang: 'Japanese' }, en]);
		await mux('hevc.mkv', [{ file: 'ja.webm', lang: 'Japanese' }], 'hevc.mkv');
	} finally {
		await site.close();
	}

	const port = await freePort();
	base = `http://localhost:${port}`;
	const env = {
		...process.env,
		DATABASE_PATH: join(work, 'library.sqlite'),
		TSUNDOKU_HOME: join(work, 'home'),
		LIBRARY_ROOT: join(work, 'library')
	};
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(env.DATABASE_PATH);
	try {
		const root = Number(
			db
				.prepare(`INSERT INTO roots (name, path) VALUES ('Made', ?)`)
				.run(join(work, 'library', 'anime')).lastInsertRowid
		);
		seriesId = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
					VALUES (?, 'Firefox Copies', 'anime', 120, ?, ?, 'aniyomi:7000:/show/firefox-copies', 'Made Up Source')`
				)
				.run(root, Date.now(), show).lastInsertRowid
		);
		const episode = (n: number, file: string) =>
			Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s)
						VALUES (?, ?, ?, '', 0, 1, ?, ?, 1, ?, 30)`
					)
					.run(seriesId, n, `Ep. ${n}`, file, `/ep/firefox-copies/${n}`, n).lastInsertRowid
			);
		ep.flac = episode(1, 'flac.mkv');
		ep.ac3 = episode(2, 'ac3.mkv');
		ep.wide = episode(3, 'wide.mkv');
		ep.opus = episode(4, 'opus.mkv');
		ep.hevc = episode(5, 'hevc.mkv');
	} finally {
		db.close();
	}
	// Assigned inside `start`, so `afterAll` reaches it even while the poll waits.
	await startPreview(
		() =>
			(server = spawnPreview(port, {
				...env,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off'
			})),
		base,
		'the Firefox copies preview'
	);
});

test.afterAll(async () => {
	const pid = server?.pid;
	// The copies' ffmpegs, by pid: the server's own children named ffmpeg.
	const copies = pid ? ffmpegsOf(pid) : [];
	await stopPreview(server);
	await expect.poll(() => copies.filter(alive), { timeout: 15_000 }).toEqual([]);
	server = null;
	rmSync(work, { recursive: true, force: true });
});

/** The preview's ffmpegs writing a copy: one per copy a player holds. */
const writers = () => copyRunsOf(server!.pid!, repack);

/**
 * Each case starts with no copy being written, and leaves by a blank page:
 * the player lets go as its page goes, and nothing there starts work of its
 * own (the series screen behind the back link makes stills and a sprite).
 */
test.beforeEach(async () => {
	await expect.poll(writers, { timeout: 20_000 }).toEqual([]);
});
test.afterEach(async ({ page }) => {
	await page.goto('about:blank');
	await expect.poll(writers, { timeout: 10_000 }).toEqual([]);
});

async function choose(page: Page, v: string) {
	const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
		data: { what: 'audio', v }
	});
	expect(put.ok()).toBe(true);
}

/** Every GET the page makes from here on. */
function collect(page: Page): URL[] {
	const asked: URL[] = [];
	page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
	return asked;
}

/** The file itself, asked as a `<video>` asks it (never one of its copies). */
const fileAsked = (asked: URL[], id: number) =>
	asked.filter((u) => u.pathname === `/api/anime/file/${id}`).map(String);
/** Anything converted: a copy whose sound or picture is encoded. */
const converting = (asked: URL[]) =>
	asked.filter((u) => u.searchParams.has('sound') || u.searchParams.has('picture')).map(String);
/** Anything under the file's track copies: a playlist, an init or a piece. */
const copiesAsked = (asked: URL[], id: number) =>
	asked.filter((u) => u.pathname.startsWith(`/api/anime/file/${id}/audio/`)).map(String);

/** What the workstation says the episode's file holds: its container and codecs. */
async function fileHolds(page: Page, id: number) {
	const r = await page.request.get(`${base}/api/anime/episode/${id}/videos`);
	expect(r.ok()).toBe(true);
	const body = (await r.json()) as {
		servers: {
			n: number;
			qualities: {
				holds?: { type: string; video: string; audio: { codec: string; channels: number }[] };
			}[];
		}[];
	};
	const holds = body.servers.find((s) => s.n === 0)?.qualities[0]?.holds;
	expect(holds, 'the downloaded file’s holds').toBeTruthy();
	return holds!;
}

test('Firefox refuses FLAC and AC-3 in Matroska, takes FLAC in a copy, and takes Opus as it is', async ({
	page
}) => {
	await page.goto('/');
	// The strings the rule asks are the workstation's, read from each file.
	const flac = await fileHolds(page, ep.flac);
	const ac3 = await fileHolds(page, ep.ac3);
	const opus = await fileHolds(page, ep.opus);
	expect([flac.type, flac.audio[0].codec, ac3.audio[0].codec, opus.audio[0].codec]).toEqual([
		'video/x-matroska',
		'flac',
		'ac-3',
		'opus'
	]);
	const answers = await page.evaluate(
		({ type, video }) => {
			const v = document.createElement('video');
			const file = (c: string) => v.canPlayType(`${type}; codecs="${c}"`);
			return {
				video: file(video),
				flac: file('flac'),
				ac3: file('ac-3'),
				opus: file('opus'),
				copyFlac: MediaSource.isTypeSupported('audio/mp4; codecs="flac"'),
				copyAac: MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')
			};
		},
		{ type: flac.type, video: flac.video }
	);
	expect(answers.video, `canPlayType of ${flac.video} in Matroska`).not.toBe('');
	expect(answers.flac, 'canPlayType of FLAC in Matroska: a later Firefox takes it?').toBe('');
	expect(answers.copyFlac, 'MediaSource takes FLAC in fMP4').toBe(true);
	expect(answers.ac3, 'canPlayType of AC-3 in Matroska').toBe('');
	expect(answers.copyAac, 'MediaSource takes AAC in fMP4').toBe(true);
	expect(answers.opus, 'canPlayType of Opus in Matroska').not.toBe('');
});

test('a FLAC track Firefox refuses only in its container plays through its plain copy, seeks, and switches at the same second', async ({
	page
}) => {
	test.setTimeout(120_000);
	await choose(page, 'JA');
	const asked = collect(page);
	await page.goto(`/read/${ep.flac}?t=4`);
	await playingFrom(page);
	await press(page);
	// The plain copy, its FLAC untouched: never the file, which plays silent here.
	expect((await state(page)).src).toMatch(/^blob:/);
	expect(listsAsked(asked, ep.flac)).toEqual(['0 copy']);
	expect(fileAsked(asked, ep.flac)).toEqual([]);
	expect(converting(asked)).toEqual([]);
	await expect(player(page).locator('.cells .grow')).toContainText('JA');
	expect(tone(await heard(page))).toBe('JA');
	// Far ahead, paused: it lands there.
	const where = await seekTo(page, 22);
	expect(where - 22).toBeGreaterThanOrEqual(-0.25);
	expect(where - 22).toBeLessThan(1);

	// EN, Opus: its plain copy, at the same second.
	const at = await seekTo(page, 10);
	await landing(page);
	await pick(page, 'English');
	const there = await landed(page);
	expect(there - at).toBeGreaterThanOrEqual(-0.25);
	expect(there - at).toBeLessThan(1);
	expect(listsAsked(asked, ep.flac)).toEqual(['0 copy', '1 copy']);
	await expect(player(page).locator('.cells .grow')).toContainText('EN');
	expect(tone(await heard(page))).toBe('EN');

	// JA again: the FLAC's plain copy once more, never the file.
	await page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.pause());
	const back = (await state(page)).at;
	await landing(page);
	await pick(page, 'Japanese');
	const again = await landed(page);
	expect(again - back).toBeGreaterThanOrEqual(-0.25);
	expect(again - back).toBeLessThan(1);
	expect(listsAsked(asked, ep.flac)).toEqual(['0 copy', '1 copy', '0 copy']);
	expect((await state(page)).src).toMatch(/^blob:/);
	expect(fileAsked(asked, ep.flac)).toEqual([]);
	expect(converting(asked)).toEqual([]);
	expect(tone(await heard(page))).toBe('JA');
});

test('an AC-3 track plays through its copy converted to AAC, and switches to Opus and back at the same second', async ({
	page
}) => {
	test.setTimeout(120_000);
	await choose(page, 'JA');
	const asked = collect(page);
	await page.goto(`/read/${ep.ac3}?t=4`);
	await playingFrom(page);
	await press(page);
	expect((await state(page)).src).toMatch(/^blob:/);
	expect(listsAsked(asked, ep.ac3)).toEqual(['0 aac']);
	expect(fileAsked(asked, ep.ac3)).toEqual([]);
	await expect(player(page).locator('.cells .grow')).toContainText('JA');
	expect(tone(await heard(page))).toBe('JA');

	const at = await seekTo(page, 10);
	await landing(page);
	await pick(page, 'English');
	const there = await landed(page);
	expect(there - at).toBeGreaterThanOrEqual(-0.25);
	expect(there - at).toBeLessThan(1);
	expect(listsAsked(asked, ep.ac3)).toEqual(['0 aac', '1 copy']);
	expect(tone(await heard(page))).toBe('EN');

	await page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.pause());
	const back = (await state(page)).at;
	await landing(page);
	await pick(page, 'Japanese');
	const again = await landed(page);
	expect(again - back).toBeGreaterThanOrEqual(-0.25);
	expect(again - back).toBeLessThan(1);
	expect(listsAsked(asked, ep.ac3)).toEqual(['0 aac', '1 copy', '0 aac']);
	expect((await state(page)).src).toMatch(/^blob:/);
	expect(tone(await heard(page))).toBe('JA');
});

test('a 7.1 FLAC track, past what a plain copy carries, plays through its copy converted and downmixed', async ({
	page
}) => {
	test.setTimeout(120_000);
	const asked = collect(page);
	await page.goto(`/read/${ep.wide}`);
	await playingFrom(page);
	await press(page);
	expect((await state(page)).src).toMatch(/^blob:/);
	// No plain copy is listed past six channels: the converted one, never the file.
	expect(listsAsked(asked, ep.wide)).toEqual(['0 aac']);
	expect(fileAsked(asked, ep.wide)).toEqual([]);
	// 550 Hz: `tone` knows JA's and EN's alone.
	expect(Math.abs((await heard(page)) - 550)).toBeLessThan(15);
});

test('a file Firefox takes as it is plays from the file, and asks for no copy', async ({
	page
}) => {
	test.setTimeout(90_000);
	await choose(page, 'JA');
	const asked = collect(page);
	await page.goto(`/read/${ep.opus}`);
	await playingFrom(page);
	await press(page);
	expect((await state(page)).src).toBe(`${base}/api/anime/file/${ep.opus}`);
	// The player did ask what plays: the nothing below is its answer.
	expect(asked.some((u) => u.pathname === `/api/anime/episode/${ep.opus}/videos`)).toBe(true);
	expect(copiesAsked(asked, ep.opus)).toEqual([]);
	expect(converting(asked)).toEqual([]);
	await expect(player(page).locator('.cells .grow')).toContainText('JA');
	expect(tone(await heard(page))).toBe('JA');
});

test('an HEVC file, which Firefox takes and this Chromium does not, plays from the file with its picture', async ({
	page
}) => {
	test.setTimeout(90_000);
	const holds = await fileHolds(page, ep.hevc);
	expect(holds.video).toMatch(/^hvc1\./);
	const asked = collect(page);
	await page.goto(`/read/${ep.hevc}`);
	const takes = await page.evaluate(
		(t) => document.createElement('video').canPlayType(t),
		`${holds.type}; codecs="${holds.video}"`
	);
	expect(takes, `canPlayType of ${holds.video} in Matroska`).not.toBe('');
	await playingFrom(page);
	await press(page);
	expect((await state(page)).src).toBe(`${base}/api/anime/file/${ep.hevc}`);
	expect(copiesAsked(asked, ep.hevc)).toEqual([]);
	expect(converting(asked)).toEqual([]);
	await expect
		.poll(() =>
			page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.videoWidth)
		)
		.toBe(320);
	expect(Math.abs((await heard(page)) - 440)).toBeLessThan(15);
});
