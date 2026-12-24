import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	chmodSync,
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isHttpError } from '@sveltejs/kit';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-anime-repack-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
// The copies' pieces go under the data folder's own `repack/`.
process.env.TSUNDOKU_HOME = join(work, 'home');
const REPACK = join(work, 'home', 'repack');

/** The edition each case runs as: a computer's, but for the cases in a tab. */
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

/**
 * A downloaded episode's audio tracks (doc/ANIME.md, "A downloaded copy
 * always wins"): listed with the file's answer, and each track but the
 * first played from a copy the workstation makes when asked (repack.ts),
 * with the real ffmpeg on files a download's own arguments made (`muxArgs`,
 * its inputs served over loopback as a download's are). Every child is
 * judged by its pid, never a pattern: the owner's install runs its own.
 */
const { muxArgs } = await import('$lib/library/anime-files');
const { getDb } = await import('$lib/server/db');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const streams = await import('$lib/server/anime/streams');
const repack = await import('$lib/server/anime/repack');
const playlistRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/+server');
const pieceRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/[piece]/+server');

const parts = join(work, 'parts');
const show = join(library, 'Anime', 'Made Up Show');
const secretShow = join(library, 'Anime', 'A Hidden Show');
const tools = join(work, 'tools');

const ffmpeg = (...args: string[]) =>
	execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);

/** A tone of [hz], [channels] wide, as Opus in WebM. */
const tone = (name: string, hz: number, channels = 1) =>
	ffmpeg(
		...['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=30`],
		...['-ac', String(channels), '-c:a', 'libopus', join(parts, name)]
	);
/** 30 s of VP9 at 12 fps, a key frame every 2 s, or only where [keys] says. */
const picture = (name: string, keys?: string) =>
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=30'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k'],
		...(keys ? ['-g', '1000', '-keyint_min', '1', '-force_key_frames', keys] : ['-g', '24']),
		join(parts, name)
	);

let site: Server;
let SITE = '';
/** An MKV as a download writes it: muxArgs' own arguments, its inputs over loopback. */
async function mux(out: string, video: string, audio: { file: string; lang: string }[]) {
	const args = muxArgs({
		video: `${SITE}/${video}`,
		videoKind: 'file',
		audio: audio.map((a) => ({ url: `${SITE}/${a.file}`, lang: a.lang })),
		subtitles: [],
		header: 'X-Made-Up: 1',
		out,
		title: 'Made up',
		hlsReader: []
	});
	await new Promise<void>((ok, no) => {
		const p = spawn('ffmpeg', args, { stdio: 'ignore' });
		p.once('error', no);
		p.once('close', (code) => (code === 0 ? ok() : no(new Error(`mux of ${out}: ${code}`))));
	});
}

const db = getDb();
const root = ensureNamedRoot(db, 'Anime', join(library, 'Anime'), false);
const series = (title: string, path: string, hidden: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, path) VALUES (?, ?, 'anime', 0, ?, ?, 'AnimePahe', ?)`
			)
			.run(root, title, `aniyomi:7000:/show/${title.length}`, hidden, path).lastInsertRowid
	);
const shown = series('Made Up Show', show, 0);
const secret = series('A Hidden Show', secretShow, 1);
let made = 0;
const episode = (s: number, file: string) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available, file) VALUES (?, ?, ?, '', 0, ?, 1, ?, 1, ?)`
			)
			.run(s, ++made, `Ep. ${made}`, `/ep/${s}/${made}`, made, file).lastInsertRowid
	);
const two = episode(shown, 'two.mkv');
const one = episode(shown, 'one.mkv');
const none = episode(shown, 'none.mkv');
const uneven = episode(shown, 'uneven.mkv');
const three = episode(shown, 'three.mkv');
const hidden = episode(secret, 'two.mkv');

/** Waits on ffmpeg's own pace: `-re` reads the file as fast as it plays. */
const SLOW = join(tools, 'slow-ffmpeg');
/** Writes one piece, then fails as a full disk makes ffmpeg fail. */
const FULL = join(tools, 'full-ffmpeg');

beforeAll(async () => {
	mkdirSync(parts, { recursive: true });
	mkdirSync(show, { recursive: true });
	mkdirSync(secretShow, { recursive: true });
	mkdirSync(tools, { recursive: true });
	picture('video.webm');
	// Key frames that fall unevenly: ffmpeg cuts at 7.25, 8, 13, 20 and 26.
	picture('uneven.webm', '0,1.5,3,7.25,8,13,13.5,20,26');
	tone('ja.webm', 440);
	tone('en.webm', 660);
	tone('es.webm', 880);
	tone('es-stereo.webm', 990, 2);
	site = createServer((req, res) => {
		const p = join(parts, (req.url ?? '/').slice(1));
		if (!/^\/[a-z-]+\.webm$/.test(req.url ?? '') || !existsSync(p)) return res.writeHead(404).end();
		res.writeHead(200, { 'content-type': 'video/webm', 'content-length': statSync(p).size });
		createReadStream(p).pipe(res);
	});
	await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
	SITE = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
	const ja = { file: 'ja.webm', lang: 'Japanese' };
	const en = { file: 'en.webm', lang: 'English' };
	await mux(join(show, 'two.mkv'), 'video.webm', [ja, en]);
	await mux(join(show, 'one.mkv'), 'video.webm', [ja]);
	await mux(join(show, 'none.mkv'), 'video.webm', []);
	await mux(join(show, 'uneven.mkv'), 'uneven.webm', [ja, en]);
	// Two Spanish tracks, told apart by their place alone (the second is stereo).
	await mux(join(show, 'three.mkv'), 'video.webm', [
		ja,
		{ file: 'es.webm', lang: 'Spanish' },
		{ file: 'es-stereo.webm', lang: 'Spanish' }
	]);
	await mux(join(secretShow, 'two.mkv'), 'video.webm', [ja, en]);
	writeFileSync(SLOW, `#!/bin/sh\nexec ffmpeg -re "$@"\n`);
	writeFileSync(
		FULL,
		`#!/bin/sh\nfor a; do last="$a"; done\necho piece > "$(dirname "$last")/0.m4s"\necho 'No space left on device' >&2\nexit 1\n`
	);
	chmodSync(SLOW, 0o755);
	chmodSync(FULL, 0o755);
}, 120_000);

afterEach(async () => {
	on.edition = 'self';
	delete process.env.FFMPEG;
	await repack.stopRepacks();
	// Every case leaves no ffmpeg of its own and no piece behind.
	expect(repack.repackCopies()).toEqual([]);
	expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
});

afterAll(async () => {
	await repack.stopRepacks();
	site.closeAllConnections();
	await new Promise((ok) => site.close(ok));
	rmSync(work, { recursive: true, force: true });
});

/** A route's own handler, as the server calls it, with reveal off; a thrown 404 as its answer. */
async function ask(
	entry: number,
	n: string,
	piece?: string,
	signal?: AbortSignal
): Promise<Response> {
	const event = {
		params: { entry: String(entry), n, ...(piece === undefined ? {} : { piece }) },
		cookies: { get: () => undefined },
		request: new Request(`http://tsundoku.test/api/anime/file/${entry}/audio/${n}`, { signal })
	};
	try {
		return piece === undefined
			? await playlistRoute.GET(event as unknown as Parameters<typeof playlistRoute.GET>[0])
			: await pieceRoute.GET(event as unknown as Parameters<typeof pieceRoute.GET>[0]);
	} catch (e) {
		if (isHttpError(e)) return new Response(null, { status: e.status });
		throw e;
	}
}

/** The piece names a playlist lists, its init first. */
function piecesOf(playlist: string): string[] {
	const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)![1];
	const rest = playlist.split('\n').filter((l) => l.endsWith('.m4s'));
	return [init, ...rest].map((u) => u.split('/').pop()!);
}
const lengthsOf = (playlist: string) =>
	[...playlist.matchAll(/#EXTINF:([\d.]+),/g)].map((m) => Number(m[1]));

/** Gone, by its pid: `kill(pid, 0)` throws ESRCH once nothing has that pid. */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}
const pidOf = (entry: number, track: number) =>
	repack.repackCopies().find((c) => c.entry === entry && c.track === track)?.pid ?? null;
const copyOf = (entry: number, track: number) =>
	repack.repackCopies().find((c) => c.entry === entry && c.track === track);
const done = (entry: number, track: number) =>
	expect.poll(() => copyOf(entry, track)?.state, { timeout: 20_000 }).toBe('done');

/** What ffprobe reads of a copy: its init and one piece, as hls.js would join them. */
async function probeCopy(entry: number, track: number, playlist: string, piece = 1) {
	const names = piecesOf(playlist);
	const init = Buffer.from(await (await ask(entry, String(track), names[0])).arrayBuffer());
	const part = Buffer.from(await (await ask(entry, String(track), names[piece + 1])).arrayBuffer());
	const out = join(work, `probe-${entry}-${track}.mp4`);
	writeFileSync(out, Buffer.concat([init, part]));
	try {
		return JSON.parse(
			execFileSync('ffprobe', [
				...['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,channels'],
				...['-show_entries', 'stream_tags=language', '-of', 'json', out]
			]).toString()
		).streams as {
			codec_type: string;
			codec_name: string;
			channels?: number;
			tags?: { language?: string };
		}[];
	} finally {
		rmSync(out, { force: true });
	}
}

describe('a downloaded file’s answer', () => {
	it('lists a two-track file’s tracks by their tags, the first the file and the other its copy', async () => {
		const s = (await streams.episodeStreams(two, false))!;
		expect(s.servers).toHaveLength(1);
		const q = s.servers[0].qualities[0];
		// The file keeps its address and its kind: a device keeps it by them.
		expect(q).toMatchObject({ kind: 'file', src: `/api/anime/file/${two}`, fileTrack: 0 });
		expect(q.audio).toEqual([
			{ lang: 'JA', src: `/api/anime/file/${two}` },
			{ lang: 'EN', src: `/api/anime/file/${two}/audio/1` }
		]);
		// Listing starts nothing.
		expect(repack.repackCopies()).toEqual([]);
	});

	it('names two tracks of one language by their place: ES and ES-2', async () => {
		const q = (await streams.episodeStreams(three, false))!.servers[0].qualities[0];
		expect(q.audio.map((t) => [t.lang, t.src])).toEqual([
			['JA', `/api/anime/file/${three}`],
			['ES', `/api/anime/file/${three}/audio/1`],
			['ES-2', `/api/anime/file/${three}/audio/2`]
		]);
	});

	it('answers a one-track file and a file with no audio as it always did', async () => {
		for (const id of [one, none]) {
			const q = (await streams.episodeStreams(id, false))!.servers[0].qualities[0];
			expect(q.audio).toEqual([]);
			expect('fileTrack' in q).toBe(false);
			expect(q).toMatchObject({ kind: 'file', src: `/api/anime/file/${id}` });
		}
	});

	it('lists no tracks in a tab, and the copy’s routes answer 404 there with nothing started', async () => {
		on.edition = 'web';
		const q = (await streams.episodeStreams(two, false))!.servers[0].qualities[0];
		expect(q.audio).toEqual([]);
		expect('fileTrack' in q).toBe(false);
		on.edition = 'self';
		const playlist = await (await ask(two, '1')).text();
		const init = piecesOf(playlist)[0];
		await repack.stopRepacks();
		on.edition = 'web';
		expect((await ask(two, '1')).status).toBe(404);
		expect((await ask(two, '1', init)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});
});

describe('a track’s copy', () => {
	it('holds the picture and that one track alone', async () => {
		const playlist = await (await ask(two, '1')).text();
		expect(playlist).toMatch(/^#EXTM3U\n/);
		expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
		expect(playlist).toContain('#EXT-X-ENDLIST');
		const got = await probeCopy(two, 1, playlist);
		expect(got.map((s) => [s.codec_type, s.codec_name, s.tags?.language])).toEqual([
			['video', 'vp9', 'und'],
			['audio', 'opus', 'eng']
		]);
	});

	it('takes a track by its place, never its language: the second Spanish is the stereo one', async () => {
		const playlist = await (await ask(three, '2')).text();
		const got = await probeCopy(three, 2, playlist);
		expect(got.map((s) => [s.codec_type, s.channels ?? null, s.tags?.language])).toEqual([
			['video', null, 'und'],
			['audio', 2, 'spa']
		]);
		const first = await probeCopy(three, 1, await (await ask(three, '1')).text());
		expect(first[1].channels).toBe(1);
	});

	it('lists the pieces ffmpeg cuts, on key frames that fall unevenly', async () => {
		const ours = await (await ask(uneven, '1')).text();
		await done(uneven, 1);
		const theirs = readFileSync(join(copyOf(uneven, 1)!.dir, 'ffmpeg.m3u8'), 'utf8');
		const a = lengthsOf(ours);
		const b = lengthsOf(theirs);
		// At 7.25, 8, 13, 20 and 26 s: six pieces, the first 7.25 s long.
		expect(a.slice(0, -1)).toEqual([7.25, 0.75, 5, 7, 6]);
		expect(a).toHaveLength(b.length);
		expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
		// ffmpeg ends its last piece a few milliseconds short of the picture (measured).
		expect(Math.abs(a.at(-1)! - b.at(-1)!)).toBeLessThan(0.05);
		// Every piece it names is one ffmpeg wrote.
		const written = readdirSync(copyOf(uneven, 1)!.dir).filter((n) => n.endsWith('.m4s'));
		expect(written).toHaveLength(a.length);
	});

	it('lists the same pieces on key frames every 2 s', async () => {
		const ours = await (await ask(two, '1')).text();
		await done(two, 1);
		const theirs = readFileSync(join(copyOf(two, 1)!.dir, 'ffmpeg.m3u8'), 'utf8');
		expect(lengthsOf(ours).slice(0, -1)).toEqual(lengthsOf(theirs).slice(0, -1));
		expect(lengthsOf(ours)).toHaveLength(8);
	});
});

describe('asking for a copy', () => {
	it('waits for a piece not yet written, then answers it whole', async () => {
		process.env.FFMPEG = SLOW;
		const playlist = await (await ask(two, '1')).text();
		const [init, first] = piecesOf(playlist);
		const t0 = Date.now();
		const [a, b] = await Promise.all([ask(two, '1', init), ask(two, '1', first)]);
		// `-re` reaches the first cut 4 s in: both asks waited for it.
		expect(Date.now() - t0).toBeGreaterThan(2000);
		expect([a.status, b.status]).toEqual([200, 200]);
		const initBytes = Buffer.from(await a.arrayBuffer());
		expect(initBytes.length).toBeGreaterThan(100);
		expect(initBytes.subarray(4, 8).toString()).toBe('ftyp');
		expect((await b.arrayBuffer()).byteLength).toBeGreaterThan(1000);
	}, 30_000);

	it('answers 503 for a piece ffmpeg is far from, and hls.js asks again', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const t0 = Date.now();
		const late = await ask(two, '1', names.at(-1)!);
		expect(late.status).toBe(503);
		expect(Date.now() - t0).toBeGreaterThanOrEqual(repack.PIECE_WAIT_MS - 100);
	}, 30_000);

	it('stops waiting when the player gives up on the piece', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const gaveUp = new AbortController();
		const t0 = Date.now();
		const pending = ask(two, '1', names.at(-1)!, gaveUp.signal);
		setTimeout(() => gaveUp.abort(), 300);
		await pending;
		expect(Date.now() - t0).toBeLessThan(3000);
	}, 30_000);

	it('starts one ffmpeg for two first asks at once', async () => {
		process.env.FFMPEG = SLOW;
		const [a, b] = await Promise.all([ask(two, '1'), ask(two, '1')]);
		expect([a.status, b.status]).toEqual([200, 200]);
		expect(await a.text()).toBe(await b.text());
		const all = repack.repackCopies();
		expect(all).toHaveLength(1);
		expect(alive(all[0].pid!)).toBe(true);
		expect(readdirSync(REPACK)).toHaveLength(1);
	}, 30_000);
});

describe('the copy’s child and its pieces', () => {
	it('keeps one child writing toward a seek past what is written', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		// Piece 2 starts 8 s in and is whole at 12 s: a first ask outlasts the
		// wait, and hls.js asks again, as it does after a 503.
		const first = await ask(two, '1', names[3]);
		expect(first.status).toBe(503);
		expect(pidOf(two, 1)).toBe(pid);
		const again = await ask(two, '1', names[3]);
		expect(again.status).toBe(200);
		// The same child all along: it writes the pieces the seek needs on its way.
		expect(pidOf(two, 1)).toBe(pid);
		expect(alive(pid)).toBe(true);
		expect(repack.repackCopies()).toHaveLength(1);
	}, 40_000);

	it('keeps the first track’s copy when another track is asked for: two tabs, two tracks', async () => {
		process.env.FFMPEG = SLOW;
		await ask(three, '1');
		await ask(three, '2');
		const a = pidOf(three, 1)!;
		const b = pidOf(three, 2)!;
		expect(a).not.toBe(b);
		expect(alive(a)).toBe(true);
		expect(alive(b)).toBe(true);
	}, 30_000);

	it('stops a copy nobody asked of in a while, and its pieces go', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1');
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		expect(existsSync(dir)).toBe(true);
		// Asked a moment ago: nothing goes.
		await repack.sweepRepacks(Date.now() + 1000);
		expect(alive(pid)).toBe(true);
		await repack.sweepRepacks(Date.now() + repack.IDLE_MS + 1000);
		expect(alive(pid)).toBe(false);
		expect(existsSync(dir)).toBe(false);
		expect(repack.repackCopies()).toEqual([]);
	}, 30_000);

	it('starts the copy again for a piece asked after a long pause swept it, and answers', async () => {
		const names = piecesOf(await (await ask(two, '1')).text());
		await done(two, 1);
		await repack.sweepRepacks(Date.now() + repack.IDLE_MS + 1000);
		expect(repack.repackCopies()).toEqual([]);
		const res = await ask(two, '1', names[4]);
		expect(res.status).toBe(200);
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
		expect(repack.repackCopies()).toHaveLength(1);
	}, 30_000);

	it('stops the copy of a file downloaded again, and serves nothing of the old one for the new', async () => {
		process.env.FFMPEG = SLOW;
		const file = join(show, 'two.mkv');
		const { atime, mtime } = statSync(file);
		const old = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		try {
			// The same size downloaded again: only its time tells it apart.
			utimesSync(file, atime, new Date(mtime.getTime() + 60_000));
			expect((await ask(two, '1', old[1])).status).toBe(404);
			const fresh = piecesOf(await (await ask(two, '1')).text());
			expect(fresh[1]).not.toBe(old[1]);
			await expect.poll(() => alive(pid)).toBe(false);
			await expect.poll(() => existsSync(dir)).toBe(false);
			expect(repack.repackCopies()).toHaveLength(1);
			expect(pidOf(two, 1)).not.toBe(pid);
		} finally {
			utimesSync(file, atime, mtime);
		}
	}, 30_000);

	it('stops the copy of a file downloaded again even when nothing asks, at the next sweep', async () => {
		process.env.FFMPEG = SLOW;
		const file = join(show, 'two.mkv');
		const { atime, mtime } = statSync(file);
		await ask(two, '1');
		const pid = pidOf(two, 1)!;
		try {
			utimesSync(file, atime, new Date(mtime.getTime() + 60_000));
			await repack.sweepRepacks();
			expect(alive(pid)).toBe(false);
			expect(repack.repackCopies()).toEqual([]);
		} finally {
			utimesSync(file, atime, mtime);
		}
	}, 30_000);

	it('stops the copy of a file deleted mid-copy, and answers 404', async () => {
		process.env.FFMPEG = SLOW;
		const names = piecesOf(await (await ask(two, '1')).text());
		const pid = pidOf(two, 1)!;
		const dir = copyOf(two, 1)!.dir;
		db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(two);
		try {
			expect((await ask(two, '1', names[1])).status).toBe(404);
			expect(alive(pid)).toBe(false);
			expect(existsSync(dir)).toBe(false);
			expect((await ask(two, '1')).status).toBe(404);
			expect(repack.repackCopies()).toEqual([]);
		} finally {
			db.prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(two);
		}
	}, 30_000);

	it('ends every child and removes every piece when the server stops', async () => {
		process.env.FFMPEG = SLOW;
		await ask(two, '1');
		await ask(three, '2');
		const pids = repack.repackCopies().map((c) => c.pid!);
		expect(pids).toHaveLength(2);
		expect(pids.every(alive)).toBe(true);
		process.emit('sveltekit:shutdown' as never);
		await expect.poll(() => pids.filter(alive)).toEqual([]);
		await expect.poll(() => readdirSync(REPACK)).toEqual([]);
	}, 30_000);

	it('sweeps the pieces a crash left at the first copy after a start, never before', async () => {
		await repack.stopRepacks();
		const left = join(REPACK, '9-old-1-1');
		mkdirSync(left, { recursive: true });
		writeFileSync(join(left, '0.m4s'), 'left by a crash');
		// Importing and listing touch nothing.
		await streams.episodeStreams(two, false);
		expect(existsSync(left)).toBe(true);
		await ask(two, '1');
		expect(existsSync(left)).toBe(false);
		expect(readdirSync(REPACK)).toHaveLength(1);
	}, 30_000);

	it('fails as a whole on a full disk: its pieces go, and asks answer 502', async () => {
		process.env.FFMPEG = FULL;
		const names = piecesOf(await (await ask(two, '1')).text());
		await expect.poll(() => copyOf(two, 1)?.state).toBe('failed');
		expect(existsSync(copyOf(two, 1)!.dir)).toBe(false);
		expect((await ask(two, '1', names[0])).status).toBe(502);
		expect((await ask(two, '1', names[1])).status).toBe(502);
		// A failed copy is not started again while the player still asks.
		expect(repack.repackCopies()).toHaveLength(1);
	}, 30_000);

	it('keeps at most three copies, the least recently asked going first', async () => {
		process.env.FFMPEG = SLOW;
		await ask(three, '1');
		await new Promise((ok) => setTimeout(ok, 5));
		await ask(three, '2');
		await new Promise((ok) => setTimeout(ok, 5));
		await ask(two, '1');
		await new Promise((ok) => setTimeout(ok, 5));
		// Asked again: the first is now the most recent.
		await ask(three, '1');
		const oldest = pidOf(three, 2)!;
		await ask(uneven, '1');
		await expect.poll(() => alive(oldest)).toBe(false);
		expect(
			repack
				.repackCopies()
				.map((c) => `${c.entry}:${c.track}`)
				.sort()
		).toEqual([`${three}:1`, `${two}:1`, `${uneven}:1`].sort());
		await expect.poll(() => readdirSync(REPACK)).toHaveLength(3);
	}, 30_000);
});

describe('the copy’s routes', () => {
	it('answer 404 for a hidden series’ episode with reveal off, playlist and piece alike, with nothing started', async () => {
		// The hidden file's own pieces, by its own version: a name the guard alone refuses.
		const version = repack.fileVersion(join(secretShow, 'two.mkv'))!;
		expect(version).not.toBe(repack.fileVersion(join(show, 'two.mkv')));
		expect((await ask(hidden, '1')).status).toBe(404);
		expect((await ask(hidden, '1', `${version}.init.mp4`)).status).toBe(404);
		expect((await ask(hidden, '1', `${version}.0.m4s`)).status).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
	});

	it('answer 404 for a bad track or piece, with nothing started', async () => {
		const version = repack.fileVersion(join(show, 'two.mkv'))!;
		for (const n of ['2', '-1', 'x', '01', '1.0', '32', ' 1'])
			expect((await ask(two, n)).status, n).toBe(404);
		// A one-track file has no track 1.
		expect((await ask(one, '1')).status).toBe(404);
		for (const piece of [
			'../two.mkv',
			'0.m4s',
			'init.mp4',
			`${version}.8.m4s`,
			`${version}.-1.m4s`,
			`${version}.01.m4s`,
			`${version}.0.ts`,
			`${version}/../0.m4s`,
			`0-0.0.m4s`
		])
			expect((await ask(two, '1', piece)).status, piece).toBe(404);
		expect(repack.repackCopies()).toEqual([]);
		expect(existsSync(REPACK) ? readdirSync(REPACK) : []).toEqual([]);
	});
});

describe('the pure parts', () => {
	it('cuts where ffmpeg does, from the file’s first time, never twice at one place', () => {
		const at = (pts: number, key = false) => ({ pts, dur: 1 / 12, key });
		const packets = [0, 1.5, 3, 7.25, 8, 13, 13.5, 20, 26].map((t) => at(t, true));
		expect(repack.cutsOf(packets)).toEqual({ starts: [0, 7.25, 8, 13, 20, 26], end: 26.083 });
		// A file that starts at 10 s cuts at the same places, counted from 10.
		expect(
			repack.cutsOf(
				packets.map((p) => ({ ...p, pts: p.pts + 10 })),
				10
			)!.starts
		).toEqual([0, 7.25, 8, 13, 20, 26]);
		// One key frame: one piece, the whole file.
		expect(repack.cutsOf([at(0, true), at(5), at(9)])).toEqual({ starts: [0], end: 9.083 });
		expect(repack.cutsOf([])).toBeNull();
	});

	it('names a piece by the file’s version and nothing else', () => {
		expect(repack.pieceName('ab-cd.init.mp4')).toEqual({ version: 'ab-cd', index: 'init' });
		expect(repack.pieceName('ab-cd.12.m4s')).toEqual({ version: 'ab-cd', index: 12 });
		for (const bad of ['ab-cd.012.m4s', 'abcd.1.m4s', 'ab-cd.1.mp4', 'AB-cd.1.m4s', 'ab-cd.1.m4s/'])
			expect(repack.pieceName(bad), bad).toBeNull();
	});
});
