/**
 * The one `.partial` sweep at start-up (src/lib/server/partials.ts;
 * doc/DOWNLOADS.md, "What a stopped process left"): one file per writer's
 * folder and name shape, a fresh one of another running process kept, a stale
 * one taken, nothing outside the writers' folders, and the phone's order (its
 * downloads folder only once the app has answered, in `settleDownloaded`).
 * Then each path that takes a waiting episode out of the queue, which takes
 * its `.partial` itself: DEQUEUE, a series' removal, DELETE of one episode,
 * MOVE and MOVE BACK.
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
const queue = await import('$lib/server/engine/queue');
const rs = await import('$lib/server/remove-series');
const { deleteBook } = await import('$lib/server/delete');
const move = await import('$lib/server/move');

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

/**
 * An episode whose queue row goes before the next start (DEQUEUE, a series'
 * removal, DELETE of the episode, MOVE's and MOVE BACK's with no partner)
 * takes its `.partial` itself: the sweep looks only beside a queued episode,
 * and on a computer leaves a fresh one with no pid for a start that would no
 * longer look there. The names are written out here, not built with the
 * writer's helpers, so a wrong name cannot pass.
 */
describe('an episode taken out of the queue', () => {
	/** A video series and its folder (and a season's), as the episode lane records them. */
	function videoSeries(kind: string, folder: string, season?: string): number {
		const db = getDb();
		const root = ensureRoot(db, 'Video', join(lib, folder.split('/')[0]), false);
		const id = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, ?, ?, 1, ?)`
			)
			.run(root, folder, kind, `aniyomi:1:/${folder}`).lastInsertRowid as number;
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, folder);
		if (season)
			db.prepare(
				`INSERT INTO series_season_facts (series_id, season, folder) VALUES (?, 2, ?)`
			).run(id, season);
		return id;
	}
	/** Episode [n] of season 2 in the queue, in [state]; answers its entry. */
	function queued(
		seriesId: number,
		n: number,
		state: 'queued' | 'downloading' | 'failed' = 'queued',
		title = `Part ${n}`
	): number {
		const db = getDb();
		const entry = db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, season, episode_number, title, source_url)
				VALUES (?, ?, ?, 1, 2, ?, ?, ?)`
			)
			.run(seriesId, n, `E${n}`, n, title, `/e${n}`).lastInsertRowid as number;
		db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
			VALUES (?, ?, ?, ?, 1)`
		).run(entry, seriesId, n, state);
		return entry;
	}
	/** Written just now, with no pid: what a computer's sweep leaves for the next start. */
	const fresh = (path: string) => put(path, 0);
	const show = (...p: string[]) => join(lib, 'Anime', 'A Made Up Show', ...p);

	it('DEQUEUE takes the episode’s `.partial` at once, in its season’s folder too, and no other episode’s', () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show', 'Anime/A Made Up Show S2');
		const one = queued(s, 1);
		const two = queued(s, 2);
		const three = queued(s, 3, 'downloading');
		const four = queued(s, 4, 'failed');
		const ones = [
			fresh(show('Season 02', 'A Made Up Show S02E01 Part 1.mkv.partial')),
			// A keep with no ffmpeg (a tab, THIS PHONE) writes the body first.
			fresh(show('Season 02', 'A Made Up Show S02E01 Part 1.mkv.body.partial')),
			fresh(
				join(
					lib,
					'Anime',
					'A Made Up Show S2',
					'Season 02',
					'A Made Up Show S2 S02E01 Part 1.mkv.partial'
				)
			)
		];
		const twos = fresh(show('Season 02', 'A Made Up Show S02E02 Part 2.mkv.partial'));
		const threes = fresh(show('Season 02', 'A Made Up Show S02E03 Part 3.mkv.partial'));
		const fours = fresh(show('Season 02', 'A Made Up Show S02E04 Part 4.mkv.partial'));
		// The sweep on a computer leaves them all: fresh, and no pid.
		expect(sweep()).toEqual([]);

		queue.dequeue([one, three, four]);
		expect(ones.map(existsSync)).toEqual([false, false, false]);
		expect(existsSync(fours)).toBe(false);
		// Still queued: the next start looks beside it.
		expect(existsSync(twos)).toBe(true);
		// DEQUEUE leaves a downloading row, and so its file, to its lane.
		expect(existsSync(threes)).toBe(true);
		const left = getDb()
			.prepare(`SELECT entry_id FROM download_queue ORDER BY entry_id`)
			.pluck()
			.all();
		expect(left).toEqual([two, three]);
		// The whole files beside them were never a `.partial`.
		const whole = fresh(show('Season 02', 'A Made Up Show S02E02 Part 2.mkv'));
		queue.dequeue([two]);
		expect(existsSync(twos)).toBe(false);
		expect(existsSync(whole)).toBe(true);
	});

	it('DEQUEUE takes a film’s `.partial` by the film’s name', () => {
		const s = videoSeries('movie', 'Movies/A Made Up Film (2001)');
		const film = queued(s, 1, 'queued', '');
		const part = fresh(
			join(lib, 'Movies', 'A Made Up Film (2001)', 'A Made Up Film (2001).mkv.partial')
		);
		queue.dequeue([film]);
		expect(existsSync(part)).toBe(false);
	});

	it('a series’ removal takes its waiting episodes’ `.partial`s once dropped, after the commit', () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show');
		queued(s, 1);
		queued(s, 2, 'downloading');
		const one = fresh(show('Season 02', 'A Made Up Show S02E01 Part 1.mkv.partial'));
		const two = fresh(show('Season 02', 'A Made Up Show S02E02 Part 2.mkv.partial'));
		const db = getDb();
		const left = db.transaction(() => rs.removeSeries(db, s))();
		// Nothing on disk until the caller drops it, after its commit.
		expect(existsSync(one)).toBe(true);
		rs.dropLeftovers(db, left);
		expect(existsSync(one)).toBe(false);
		// The lane's, which may be writing it.
		expect(existsSync(two)).toBe(true);
	});

	it('a series’ removal that rolls back keeps its rows and its episodes’ `.partial`s', () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show');
		queued(s, 1);
		const one = fresh(show('Season 02', 'A Made Up Show S02E01 Part 1.mkv.partial'));
		const db = getDb();
		let left = rs.noLeftovers();
		expect(() =>
			db.transaction(() => {
				left = rs.removeSeries(db, s);
				throw new Error('a later step failed');
			})()
		).toThrow('a later step failed');
		// Even dropped by mistake, a `.partial` whose entry still has its row stays.
		rs.dropLeftovers(db, left);
		expect(existsSync(one)).toBe(true);
	});

	it('DELETE of one waiting episode takes its `.partial`, and leaves the next one’s', async () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show');
		const one = queued(s, 1);
		queued(s, 2);
		const ones = fresh(show('Season 02', 'A Made Up Show S02E01 Part 1.mkv.partial'));
		const twos = fresh(show('Season 02', 'A Made Up Show S02E02 Part 2.mkv.partial'));
		const r = await deleteBook(s, one, true, NOW);
		expect(r.seriesGone).toBe(false);
		expect(existsSync(ones)).toBe(false);
		expect(existsSync(twos)).toBe(true);
	});

	/** MOVE's target, another source's show. */
	const target = (key = 'aniyomi:9:/new') => ({
		key,
		source: 'Elsewhere',
		sourceId: '9',
		url: key
	});
	/** A source's list of episodes [numbers] of [season], each titled as `queued` titles ours. */
	const list = (numbers: number[], season: number | null = 2, at = '/new') =>
		numbers.map((n, order) => ({
			number: n,
			season,
			title: `Part ${n}`,
			url: `${at}/ep-${n}`,
			name: `Ep. ${n}`,
			uploaded: 1,
			order
		}));
	const rows = () =>
		getDb().prepare(`SELECT entry_id FROM download_queue ORDER BY entry_id`).pluck().all();

	it('MOVE takes an unpartnered queued episode’s .partial', () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show');
		const one = queued(s, 1);
		const two = queued(s, 2);
		queued(s, 3, 'downloading');
		const [ones, twos, threes] = [1, 2, 3].map((n) =>
			fresh(show('Season 02', `A Made Up Show S02E0${n} Part ${n}.mkv.partial`))
		);
		// A MOVE refused keeps every file: refused at its first check, or rolled back after its queue's drop.
		const db = getDb();
		const other = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key)
				SELECT root_id, 'Another Show', 'anime', 1, 'aniyomi:9:/taken' FROM series WHERE id = ?`
			)
			.run(s).lastInsertRowid;
		expect(() => move.applyMove(s, target('aniyomi:9:/taken'), list([1]))).toThrow(
			'That entry is already another series in the library'
		);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(other);
		db.exec(
			`CREATE TEMP TRIGGER fail_move BEFORE UPDATE OF origin_key ON series
			BEGIN SELECT RAISE(ABORT, 'a later step failed'); END`
		);
		try {
			expect(() => move.applyMove(s, target(), list([1]))).toThrow('a later step failed');
		} finally {
			db.exec(`DROP TRIGGER fail_move`);
		}
		expect(rows()).toContain(two);
		expect([ones, twos, threes].map(existsSync)).toEqual([true, true, true]);

		const r = move.applyMove(s, target(), list([1]));
		expect(r).toMatchObject({ matched: 1, kept: 2 });
		// Matched, it is still queued: the next start looks beside it.
		expect(existsSync(ones)).toBe(true);
		expect(rows()).toContain(one);
		// Kept with no partner, it leaves the queue and takes its file.
		expect(rows()).not.toContain(two);
		expect(existsSync(twos)).toBe(false);
		// A downloading one's file is its lane's, which renames it whole or removes it.
		expect(existsSync(threes)).toBe(true);
	});

	it('MOVE names a kept film part’s .partial by the position it was begun at', () => {
		const s = videoSeries('movie', 'Movies/A Made Up Film (2001)');
		const db = getDb();
		const part = (position: number) => {
			const entry = db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, title, source_url)
					VALUES (?, ?, ?, 1, '', ?)`
				)
				.run(s, position, `Part ${position}`, `/p${position}`).lastInsertRowid as number;
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
				VALUES (?, ?, ?, 'queued', 1)`
			).run(entry, s, position);
			return entry;
		};
		part(1);
		// No part 2 (deleted): the move numbers the parts afresh, and part 3 becomes the second.
		const third = part(3);
		const film = (name: string) => join(lib, 'Movies', 'A Made Up Film (2001)', name);
		const firsts = fresh(film('A Made Up Film (2001).mkv.partial'));
		const thirds = fresh(film('A Made Up Film (2001) - part3.mkv.partial'));
		const seconds = fresh(film('A Made Up Film (2001) - part2.mkv.partial'));
		move.applyMove(s, target(), list([1], null));
		expect(getDb().prepare(`SELECT position FROM entries WHERE id = ?`).pluck().get(third)).toBe(2);
		expect(existsSync(thirds)).toBe(false);
		expect(existsSync(firsts)).toBe(true);
		// The name part 3 has after the move is no file of it.
		expect(existsSync(seconds)).toBe(true);
	});

	it('MOVE BACK takes the .partial of a queued episode it removes', () => {
		const s = videoSeries('anime', 'Anime/A Made Up Show');
		const db = getDb();
		const two = queued(s, 2);
		for (const n of [1, 4]) queued(s, n);
		db.prepare(`DELETE FROM download_queue`).run();
		// The new source lists episode 3, which this series lacks: the move adds it.
		expect(move.applyMove(s, target(), list([1, 2, 3, 4]))).toMatchObject({ added: 1 });
		const three = db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND episode_number = 3`)
			.pluck()
			.get(s) as number;
		for (const e of [two, three])
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at)
				VALUES (?, ?, 1, 'queued', 1)`
			).run(e, s);
		const twos = fresh(show('Season 02', 'A Made Up Show S02E02 Part 2.mkv.partial'));
		const threes = fresh(show('Season 02', 'A Made Up Show S02E03 Part 3.mkv.partial'));
		// The old source never had episode 3: it goes, with its row and its file.
		move.applyMoveBack(s, list([1, 2, 4], 2, '/old'));
		expect(db.prepare(`SELECT id FROM entries WHERE id = ?`).get(three)).toBeUndefined();
		expect(existsSync(threes)).toBe(false);
		expect(rows()).toEqual([two]);
		expect(existsSync(twos)).toBe(true);
	});
});
