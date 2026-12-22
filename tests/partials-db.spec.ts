/**
 * The one `.partial` sweep at start-up (src/lib/server/partials.ts;
 * doc/DOWNLOADS.md, "What a stopped process left"): one file per writer's
 * folder and name shape, a fresh one of another running process kept, a stale
 * one taken, nothing outside the writers' folders, and the phone's order (its
 * downloads folder only once the app has answered, in `settleDownloaded`).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-partials-'));
// Every folder derived from the one data folder, as an install without overrides has it.
process.env.TSUNDOKU_HOME = work;
for (const v of [
	'LIBRARY_ROOT',
	'COVER_DIR',
	'BACKUP_DIR',
	'ENGINE_STORE',
	'NOVEL_STORE',
	'COVER_PICTURES_DIR'
])
	delete process.env[v];
afterAll(() => rmSync(work, { recursive: true, force: true }));

const { getDb } = await import('$lib/server/db');
const { ensureRoot } = await import('$lib/server/import/write');
const partials = await import('$lib/server/partials');
const { settleDownloaded } = await import('$lib/server/downloaded');

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const lib = join(work, 'library');
const covers = join(work, 'covers');
/** A pid no process has here: the fake `running` says so. */
const DEAD = 999_991;
/** Another process's, running. */
const LIVE = 999_992;
/** As `isRunning` answers: this process runs too. */
const running = (pid: number) => pid === LIVE || pid === process.pid;

/** A file (or, for the comic cache, a folder) at [path], last written [ago] ms back. */
function put(path: string, ago: number, folder = false): string {
	mkdirSync(folder ? path : dirname(path), { recursive: true });
	if (!folder) writeFileSync(path, 'half');
	const at = (NOW - ago) / 1000;
	utimesSync(path, at, at);
	return path;
}

beforeEach(() => {
	for (const d of readdirSync(work)) rmSync(join(work, d), { recursive: true, force: true });
	getDb().exec(
		`DELETE FROM download_queue; DELETE FROM entries; DELETE FROM anime_series;
		DELETE FROM series_season_facts; DELETE FROM series;`
	);
});

/** An episode's series folder, as the episode lane records it; answers the series. */
function animeFolder(folder: string, season?: string): number {
	const db = getDb();
	const root = ensureRoot(db, 'Anime', join(lib, 'Anime'), false);
	const id = db
		.prepare(
			`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, ?, 'anime', 1, ?)`
		)
		.run(root, folder, `aniyomi:1:/${folder}`).lastInsertRowid as number;
	db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, folder);
	if (season)
		db.prepare(`INSERT INTO series_season_facts (series_id, season, folder) VALUES (?, 2, ?)`).run(
			id,
			season
		);
	return id;
}

/** One episode of series [id] in the download queue, as the episode lane leaves it at a stop. */
function queueEpisode(id: number): void {
	const db = getDb();
	const entry = db
		.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, source_url)
			VALUES (?, 1, 'E1', 1, 2, '/e1')`
		)
		.run(id).lastInsertRowid as number;
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
		VALUES (?, ?, 1, 'downloading', 1)`
	).run(entry, id);
}

const sweep = (on: 'self' | 'web' | 'local' = 'self') =>
	partials.sweepPartials(on, NOW, getDb(), running);

describe('every writer’s folder and name', () => {
	it('takes a stale one of each writer on a computer, and leaves what is whole', () => {
		queueEpisode(animeFolder('Anime/A Made Up Show', 'Anime/A Made Up Show S2'));
		const dev = join(lib, 'devices', 'tsundoku');
		const stale = [
			join(dev, 'Mihon', 'downloads', 'Src (EN)', 'A Strip', 'Ch. 1.cbz.partial'),
			join(dev, 'Mihon', 'autobackup', 'tsundoku_2026-12-22.tachibk.partial'),
			join(dev, 'Library', 'Novels', 'Src', 'A Novel.epub.partial'),
			join(lib, 'Anime', 'A Made Up Show', 'Season 01', 'S01E01.mkv.partial'),
			join(lib, 'Anime', 'A Made Up Show S2', 'Season 02', 'S02E01.mkv.partial'),
			join(lib, 'OPDS', 'Some Server', 'A Book', '12.cbz.partial'),
			join(covers, `7.webp.${DEAD}-1.partial`),
			join(covers, 'books', `3.webp.${DEAD}-2.partial`),
			join(covers, 'works', `4-a-b.webp.${DEAD}-3.partial`),
			join(covers, 'volumes', `v-1.webp.${DEAD}-4.partial`),
			join(covers, 'pages', '12', `0-abc.webp.${DEAD}-5.partial`),
			join(covers, 'episodes', '12.webp.partial'),
			// ffmpeg picks its encoder by the extension.
			join(covers, 'episodes', '12.sprite.jpg.partial.jpg'),
			join(covers, 'seasons', `abc.webp.${DEAD}.partial`),
			join(work, 'cover-pictures', 'abc.webp.0123abcd.partial'),
			join(work, 'backups', 'library-20261222-040506.sqlite.partial'),
			join(work, 'engine', 'store', 'abc.apk.partial'),
			join(work, 'engine', 'store', 'icons', 'pkg.webp.partial'),
			join(work, 'engine', 'store', 'novels', 'abc.js.partial')
		].map((p) => put(p, 2 * HOUR));
		const comic = put(join(covers, 'comics', `k.${DEAD}.partial`), 2 * HOUR, true);
		writeFileSync(join(comic, '0'), 'page');
		const whole = [
			join(dev, 'Mihon', 'downloads', 'Src (EN)', 'A Strip', 'Ch. 1.cbz'),
			join(covers, '7.webp'),
			join(covers, 'episodes', '12.sprite.jpg')
		].map((p) => put(p, 2 * HOUR));

		expect(sweep().sort()).toEqual([...stale, comic].sort());
		expect([...stale, comic].filter(existsSync)).toEqual([]);
		expect(whole.every(existsSync)).toBe(true);
	});

	it('on a computer keeps a fresh one with no pid, or another running process’s, and takes a dead one’s or its own', () => {
		const fresh = [
			put(join(covers, 'episodes', '12.webp.partial'), 60_000),
			put(join(covers, `7.webp.${LIVE}-1.partial`), 60_000),
			put(join(lib, 'OPDS', 'S', '12.cbz.partial'), HOUR - 60_000)
		];
		const taken = [
			put(join(covers, `8.webp.${DEAD}-1.partial`), 60_000),
			// At start-up nothing of this process writes: its pid on a name is an older one's.
			put(join(covers, `9.webp.${process.pid}-1.partial`), 60_000),
			// Another's, but still for an hour: no writer here is quiet that long.
			put(join(covers, `10.webp.${LIVE}-1.partial`), HOUR + 60_000)
		];
		expect(sweep().sort()).toEqual([...taken].sort());
		expect(fresh.every(existsSync)).toBe(true);
	});

	it('reads no pid off a writer that puts none in its names', () => {
		// series-covers.ts tags with random hex, which may be all digits.
		const p = put(join(work, 'cover-pictures', `abc.webp.${DEAD}.partial`), 60_000);
		expect(sweep()).toEqual([]);
		expect(existsSync(p)).toBe(true);
	});

	it('looks nowhere but the writers’ folders, and never at a `.part`', () => {
		const left = [
			// The reader's own files in the library.
			put(join(lib, 'Manga', 'A Strip', 'Ch. 1.cbz.partial'), 2 * HOUR),
			// The phone app's copier, and a clip (highlights/clips.ts sweeps its own).
			put(join(lib, 'devices', 'tsundoku', 'Mihon', 'downloads', 'S', 'Ch. 2.cbz.part'), 2 * HOUR),
			put(join(work, 'highlights', 'clips', '1.mp4.part'), 2 * HOUR)
		];
		expect(sweep()).toEqual([]);
		expect(left.every(existsSync)).toBe(true);
	});

	it('looks for an episode’s only in a series with one queued, never in the rest of the anime', () => {
		queueEpisode(animeFolder('Anime/A Queued Show'));
		animeFolder('Anime/A Kept Show', 'Anime/A Kept Show S2');
		const taken = put(
			join(lib, 'Anime', 'A Queued Show', 'Season 01', 'S01E01.mkv.partial'),
			2 * HOUR
		);
		const left = [
			put(join(lib, 'Anime', 'A Kept Show', 'Season 01', 'S01E01.mkv.partial'), 2 * HOUR),
			put(join(lib, 'Anime', 'A Kept Show S2', 'Season 02', 'S02E01.mkv.partial'), 2 * HOUR)
		];
		expect(sweep()).toEqual([taken]);
		expect(left.every(existsSync)).toBe(true);
		// Not walked at all: no place holds the unqueued series' folders.
		const unqueued = [join(lib, 'Anime', 'A Kept Show'), join(lib, 'Anime', 'A Kept Show S2')];
		const into = partials
			.places(getDb())
			.filter((p) => unqueued.some((d) => d === p.dir || d.startsWith(`${p.dir}/`)));
		expect(into).toEqual([]);
	});

	it('takes every one in a tab, the server being the only writer, but its downloads folder', () => {
		const ours = [
			put(join(covers, 'episodes', '12.webp.partial'), 1000),
			put(join(lib, 'devices', 'tsundoku', 'Library', 'Novels', 'S', 'B.epub.partial'), 1000)
		];
		const downloads = put(
			join(lib, 'devices', 'tsundoku', 'Mihon', 'downloads', 'S', 'A', 'Ch. 1.cbz.partial'),
			1000
		);
		expect(sweep('web').sort()).toEqual(ours.sort());
		expect(existsSync(downloads)).toBe(true);
	});
});

describe('what it cannot take', () => {
	// Root ignores a folder's mode, so there the file would go and the case says nothing.
	it.skipIf(process.getuid?.() === 0)(
		'leaves a file it may not remove, says whose it is, and still takes the others',
		() => {
			const shut = join(covers, 'episodes');
			const left = put(join(shut, '12.webp.partial'), 2 * HOUR);
			const taken = [
				put(join(work, 'backups', 'library-20261222-040506.sqlite.partial'), 2 * HOUR),
				put(join(covers, 'seasons', `abc.webp.${DEAD}.partial`), 2 * HOUR)
			];
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			chmodSync(shut, 0o555);
			try {
				expect(sweep().sort()).toEqual(taken.sort());
				expect(existsSync(left)).toBe(true);
				expect(taken.filter(existsSync)).toEqual([]);
				expect(warn).toHaveBeenCalledWith(
					expect.stringMatching(/12\.webp\.partial.*anime\/pictures\.ts.*EACCES/)
				);
			} finally {
				chmodSync(shut, 0o755);
				warn.mockRestore();
			}
		}
	);
});

describe('a running process', () => {
	it('is this one, and not one that has ended', () => {
		expect(partials.isRunning(process.pid)).toBe(true);
		const ended = spawnSync(process.execPath, ['-e', '']).pid!;
		expect(partials.isRunning(ended)).toBe(false);
	});
});

describe('the phone’s order', () => {
	it('leaves the downloads folder to the settling, which runs once the app has answered', async () => {
		const downloads = put(
			join(lib, 'devices', 'tsundoku', 'Mihon', 'downloads', 'S', 'A', 'Ch. 1.cbz.partial'),
			1000
		);
		const cbz = put(join(dirname(downloads), 'Ch. 1.cbz.part'), 1000);
		expect(sweep('local')).toEqual([]);
		expect(existsSync(downloads)).toBe(true);
		// run.ts' `settle` calls it after the app's `refresh()`.
		await settleDownloaded(getDb());
		expect(existsSync(downloads)).toBe(false);
		// The app's own copy in the making is never this sweep's.
		expect(existsSync(cbz)).toBe(true);
	});
});
