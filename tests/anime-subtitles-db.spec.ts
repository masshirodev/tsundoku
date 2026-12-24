import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isHttpError } from '@sveltejs/kit';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-anime-subtitles-'));
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
process.env.TSUNDOKU_HOME = join(work, 'home');

/** The edition each case runs as: a computer's, but for the cases in a tab. */
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

/**
 * A reader's own subtitle files beside a downloaded episode (doc/ANIME.md,
 * "A reader's subtitle files"): listed after the file's own tracks by the
 * language their names give, and answered as WebVTT by the subtitle route,
 * read by the real ffmpeg, a Windows-1252 file included. A tab lists what it
 * always did (its own sidecars), and `sidecarsOf` reads what it always read.
 */
const { readerSubtitles, sidecarsOf } = await import('$lib/library/anime-files');
const { getDb } = await import('$lib/server/db');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const streams = await import('$lib/server/anime/streams');
const subtitleRoute = await import('../src/routes/api/anime/file/[entry]/subtitle/[n]/+server');

const show = join(library, 'Anime', 'Beside Show');
const secretShow = join(library, 'Anime', 'A Hidden Beside Show');

const ffmpeg = (...args: string[]) =>
	execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);

const db = getDb();
const root = ensureNamedRoot(db, 'Anime', join(library, 'Anime'), false);
const series = (title: string, path: string, hidden: number) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, path) VALUES (?, ?, 'anime', 0, ?, ?, 'AnimePahe', ?)`
			)
			.run(root, title, `aniyomi:7100:/show/${title.length}`, hidden, path).lastInsertRowid
	);
const shown = series('Beside Show', show, 0);
const secret = series('A Hidden Beside Show', secretShow, 1);
let made = 0;
const episode = (s: number, file: string) =>
	Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available, file) VALUES (?, ?, ?, '', 0, ?, 1, ?, 1, ?)`
			)
			.run(s, ++made, `Ep. ${made}`, `/ep/${s}/${made}`, made, file).lastInsertRowid
	);
/** One English track of its own, and the reader's files beside it. */
const ep = episode(shown, 'Ep 01.mkv');
/** No track of its own: the reader's files are all it has. */
const bare = episode(shown, 'Ep 02.mkv');
const hidden = episode(secret, 'Ep 01.mkv');

const srt = (lines: string[]) =>
	lines
		.map((l, i) => `${i + 1}\r\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\r\n${l}\r\n`)
		.join('\r\n');
const ASS = `[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Only the signs
`;

beforeAll(() => {
	mkdirSync(show, { recursive: true });
	mkdirSync(secretShow, { recursive: true });
	const own = join(work, 'own.srt');
	writeFileSync(own, srt(['Its own English line']));
	for (const [dir, name] of [
		[show, 'Ep 01.mkv'],
		[secretShow, 'Ep 01.mkv']
	])
		ffmpeg(
			...['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=12:duration=4', '-i', own],
			...['-map', '0:v', '-map', '1:s', '-c:v', 'libvpx-vp9', '-deadline', 'realtime'],
			...['-c:s', 'srt', '-metadata:s:s:0', 'language=eng', join(dir, name)]
		);
	ffmpeg(
		...['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=12:duration=4'],
		...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', join(show, 'Ep 02.mkv')]
	);
	const beside: [string, string | Buffer][] = [
		['Ep 01.en.forced.ASS', ASS],
		['Ep 01.forced.srt', srt(['Forced, no language'])],
		// Windows-1252, as an older SRT often is: é, è, ï and curly quotes.
		[
			'Ep 01.fr.srt',
			Buffer.from(
				'1\r\n00:00:01,000 --> 00:00:01,900\r\nCaf\xe9 cr\xe8me, na\xefve \x93cit\xe9\x94\r\n',
				'latin1'
			)
		],
		['Ep 01.ja.srt', srt(['日本語の行'])],
		['Ep 01.pt-BR.vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:01.900\nUma linha\n'],
		['Ep 01.srt', srt(['No language at all'])],
		// Not this episode's, or not a subtitle.
		['Ep 010.en.srt', srt(['Another episode'])],
		['Ep 01.en.srt.bak', srt(['A backup'])],
		['Ep 01.en.forced.extra.srt', srt(['Too many parts'])],
		['Ep 01.en.txt', 'not a subtitle'],
		['Ep 02.de.srt', srt(['Zweite Folge'])],
		['Ep 02.it.srt', 'not a subtitle at all\n']
	];
	for (const [name, body] of beside) writeFileSync(join(show, name), body);
	writeFileSync(join(secretShow, 'Ep 01.en.srt'), srt(['Hidden']));
}, 60_000);

afterEach(() => {
	on.edition = 'self';
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The subtitle route's own handler, as the server calls it, with reveal off; a thrown 404 as its answer. */
async function ask(entry: number, n: number): Promise<Response> {
	const url = new URL(`http://tsundoku.test/api/anime/file/${entry}/subtitle/${n}`);
	const event = {
		params: { entry: String(entry), n: String(n) },
		cookies: { get: () => undefined },
		url,
		request: new Request(url)
	};
	try {
		return await subtitleRoute.GET(event as unknown as Parameters<typeof subtitleRoute.GET>[0]);
	} catch (e) {
		if (isHttpError(e)) return new Response(null, { status: e.status });
		throw e;
	}
}
const subtitlesOf = async (entry: number) =>
	(await streams.episodeStreams(entry, false))!.servers[0].qualities[0].subtitles;

describe('a reader’s own subtitle files beside an episode', () => {
	it('are listed after the file’s own tracks, by the language their names give', async () => {
		const subs = await subtitlesOf(ep);
		expect(subs.map((t) => t.lang)).toEqual(['EN', 'EN-2', 'UND', 'FR', 'JA', 'PT-BR', 'UND-2']);
		expect(subs.map((t) => t.src)).toEqual(
			[0, 1, 2, 3, 4, 5, 6].map((n) => `/api/anime/file/${ep}/subtitle/${n}`)
		);
		// With none of its own, the reader's are all it has, from 0.
		expect((await subtitlesOf(bare)).map((t) => t.lang)).toEqual(['DE', 'IT']);
	});

	it('are read as WebVTT, a Windows-1252 one included, each by its place after the file’s own', async () => {
		const text = async (entry: number, n: number) => {
			const r = await ask(entry, n);
			expect(r.status, `${entry}/${n}`).toBe(200);
			expect(r.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
			const body = await r.text();
			expect(body.startsWith('WEBVTT')).toBe(true);
			return body;
		};
		expect(await text(ep, 0)).toContain('Its own English line');
		expect(await text(ep, 1)).toContain('Only the signs');
		expect(await text(ep, 2)).toContain('Forced, no language');
		expect(await text(ep, 3)).toContain('Café crème, naïve “cité”');
		expect(await text(ep, 4)).toContain('日本語の行');
		expect(await text(ep, 5)).toContain('Uma linha');
		expect(await text(ep, 6)).toContain('No language at all');
		expect(await text(bare, 0)).toContain('Zweite Folge');
		// Past the last, and a file beside it that is no subtitle: nothing.
		expect((await ask(ep, 7)).status).toBe(404);
		expect((await ask(bare, 1)).status).toBe(404);
		expect((await ask(ep, 32)).status).toBe(404);
	});

	it('lists nothing new in a tab, which keeps its own sidecars, and reads them as before', async () => {
		on.edition = 'web';
		const subs = await subtitlesOf(ep);
		// The tab's branch is sidecarsOf's: its own `<stem>.<lang>.vtt` alone.
		expect(subs.map((t) => t.lang)).toEqual(['pt-BR']);
		const r = await ask(ep, 0);
		expect(r.status).toBe(200);
		expect(await r.text()).toContain('Uma linha');
		expect((await ask(ep, 1)).status).toBe(404);
	});

	it('answer 404 for a hidden series’ episode with reveal off, its own track and the reader’s alike', async () => {
		expect((await ask(hidden, 0)).status).toBe(404);
		expect((await ask(hidden, 1)).status).toBe(404);
	});
});

describe('the pure parts', () => {
	it('finds a reader’s files by name, its flags apart, and nothing of another episode’s', () => {
		const names = [
			'Ep 01.mkv',
			'Ep 01.srt',
			'Ep 01.en.srt',
			'Ep 01.EN.SRT',
			'Ep 01.en.sdh.srt',
			'Ep 01.Forced.ass',
			'Ep 01.ja.ssa',
			'Ep 01.pt-BR.vtt',
			'Ep 01.en.forced.ASS',
			'Ep 01.en.Netflix.srt',
			'Ep 01.nfo',
			'Ep 01-thumb.jpg',
			'Ep 01.en.srt.bak',
			'Ep 01.a.b.c.srt',
			'Ep 01.e n.srt',
			'Ep 010.en.srt',
			// One character past the stem, then a name that would pass as `en.srt`.
			'Ep 01-en.srt',
			'Ep 0.en.srt',
			'Other.en.srt'
		];
		expect(readerSubtitles('/lib/Show/Ep 01.mkv', names)).toEqual([
			{ name: 'Ep 01.EN.SRT', lang: 'EN', flag: null },
			{ name: 'Ep 01.Forced.ass', lang: '', flag: 'Forced' },
			{ name: 'Ep 01.en.Netflix.srt', lang: 'en', flag: 'Netflix' },
			{ name: 'Ep 01.en.forced.ASS', lang: 'en', flag: 'forced' },
			{ name: 'Ep 01.en.sdh.srt', lang: 'en', flag: 'sdh' },
			{ name: 'Ep 01.en.srt', lang: 'en', flag: null },
			{ name: 'Ep 01.ja.ssa', lang: 'ja', flag: null },
			{ name: 'Ep 01.pt-BR.vtt', lang: 'pt-BR', flag: null },
			{ name: 'Ep 01.srt', lang: '', flag: null }
		]);
		// Whatever the episode's extension: its stem is its name without it.
		expect(readerSubtitles('Film (2001).mp4', ['Film (2001).en.srt', 'Film (2001).mp4'])).toEqual([
			{ name: 'Film (2001).en.srt', lang: 'en', flag: null }
		]);
		expect(readerSubtitles('Ep 01.mkv', [])).toEqual([]);
	});

	it('leaves out a fractional episode’s files beside the whole one, whose stem starts its name', () => {
		// A titleless 7 and 7.5, as `episodePath` names them.
		const folder = [
			'Show S01E07.mkv',
			'Show S01E07.5.mkv',
			'Show S01E07.en.srt',
			'Show S01E07.5.en.srt',
			'Show S01E07.5.srt'
		];
		expect(readerSubtitles('Season 01/Show S01E07.mkv', folder)).toEqual([
			{ name: 'Show S01E07.en.srt', lang: 'en', flag: null }
		]);
		expect(readerSubtitles('Season 01/Show S01E07.5.mkv', folder)).toEqual([
			{ name: 'Show S01E07.5.en.srt', lang: 'en', flag: null },
			{ name: 'Show S01E07.5.srt', lang: '', flag: null }
		]);
		// 7.5 not kept yet: its files are still not 7's (a number is never a language).
		expect(
			readerSubtitles('Show S01E07.mkv', [
				'Show S01E07.mkv',
				'Show S01E07.5.en.srt',
				'Show S01E07.5.srt'
			])
		).toEqual([]);
		// Another video named past the stem by a word, not a number: its files are its own.
		expect(
			readerSubtitles('Show S01E07.mkv', [
				'Show S01E07.mkv',
				'Show S01E07.v2.mkv',
				'Show S01E07.v2.en.srt',
				'Show S01E07.ja.srt'
			])
		).toEqual([{ name: 'Show S01E07.ja.srt', lang: 'ja', flag: null }]);
	});

	it('leaves sidecarsOf reading exactly what it read: a tab’s own `<stem>.<lang>[.<k>].vtt`', () => {
		const names = [
			'Ep 01.en.vtt',
			'Ep 01.en.2.vtt',
			'Ep 01.ja.vtt',
			'Ep 01.srt',
			'Ep 01.en.srt',
			'Ep 01.en.forced.vtt',
			'Ep 01.vtt',
			'Ep 010.en.vtt'
		];
		expect(sidecarsOf('Ep 01.mkv', names)).toEqual([
			{ name: 'Ep 01.en.vtt', lang: 'en' },
			{ name: 'Ep 01.ja.vtt', lang: 'ja' },
			{ name: 'Ep 01.en.2.vtt', lang: 'en' }
		]);
	});
});
