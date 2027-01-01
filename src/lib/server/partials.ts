import type Database from 'better-sqlite3';
import { lstatSync, readdirSync, rmSync, type Dirent } from 'node:fs';
import { getDb } from './db.ts';
import { dataPaths, coverPicturesArea } from './data-dirs.ts';
import { downloadsFolder } from './downloaded.ts';
import { edition, hasDisk } from './edition.ts';
import { TSUNDOKU_DEVICE } from './engine/device.ts';
import { queueOf } from './engine/queue.ts';
import { join, posix } from './fspath.ts';
import { libraryRoot } from './import/index.ts';
import type { Edition } from '../library/start.ts';
import { SOURCE_KINDS } from '../library/kinds.ts';
import { episodePath, filmFile } from '../library/anime-files.ts';

/**
 * The one sweep of what a stopped process was writing (doc/DOWNLOADS.md,
 * "What a stopped process left"): every writer writes beside its file as
 * `.partial` and renames it once whole, so a `.partial` at start-up is a write
 * that never ended, unless another process is still making it.
 *
 * **The rule.** In a tab and on THIS PHONE this server is the only writer of a
 * `.partial` (one tab leads and serves, `web/boot.js`' `lead`; the phone app's
 * copiers write `.part`), so every one goes. On a
 * computer a second process may share the data folder (a second server on it,
 * or the launcher's handover at an update, when the old process ends its
 * writes as the new one starts), which is why the cover and book writers tag
 * their names with their pid. There one goes when the pid its name carries is
 * not running, or when nothing has written to it for an hour: every writer
 * here writes as it goes (a page, a piece, ffmpeg's output), and none is
 * quiet for minutes, let alone an hour, while it lives. A fresh one with no
 * pid is left, for the next start.
 *
 * **The writers' folders, not the library.** A computer's library may be a
 * NAS of a hundred thousand files, and a tab's is in OPFS, where a walk costs;
 * each writer's folder is named below with its writer, so the next writer is
 * added here. Clips write `.part` and sweep their own (highlights/clips.ts'
 * `sweepClips`, which never takes one `holdPart` holds); a mirror inside a
 * backup overwrites its own `.partial` at its next run (backup.ts).
 */

/** How long a computer's `.partial` with no pid of a running process may lie still before it is taken. */
export const STALE_MS = 60 * 60 * 1000;

export type Place = {
	/** Who writes there, for the next reader of this list. */
	writer: string;
	dir: string;
	/** Into the folders under it too, where the writer makes some. */
	deep: boolean;
	/** The writer puts its pid in the name (`<name>.<pid>.partial`, `<name>.<pid>-<n>.partial`). */
	pid: boolean;
	/** The phone app's, and only looked at once the app has said what it keeps (`settleDownloaded`). */
	downloads?: true;
};

/** The chapters' folder in a tab and on THIS PHONE, and on a computer the device folder's. */
const downloadsPlace = (): Place => ({
	writer: 'engine/worker.ts: a chapter',
	dir: downloadsFolder(),
	deep: true,
	pid: false,
	downloads: true
});

/** Every writer's folder; [db] says where the queued episodes go, which only the library's rows know. */
export function places(db: Database.Database = getDb()): Place[] {
	const d = dataPaths();
	const library = libraryRoot();
	const device = join(library, 'devices', TSUNDOKU_DEVICE);
	const covers = d.covers;
	const place = (writer: string, dir: string, deep = false, pid = false): Place => ({
		writer,
		dir,
		deep,
		pid
	});
	// An episode's `.partial` lies only beside one the lane was downloading, which
	// the queue keeps across a stop (`recover`), so only those series' folders are
	// looked in, and never the rest of the library's anime. The folders are every
	// one `episodePlace` may answer for the series, read without its writes.
	const queued = [...new Set(queueOf(SOURCE_KINDS.aniyomi, db).map((r) => r.seriesId))];
	const folders = episodeFolders(db);
	const episodes = [...new Set(queued.flatMap(folders))].map((folder) =>
		place('anime/download.ts: an episode', join(library, folder), true)
	);
	return [
		downloadsPlace(),
		place('engine/worker.ts: the device backup', join(device, 'Mihon', 'autobackup')),
		place('novels/downloader.ts: a book', join(device, 'Library', 'Novels'), true),
		...episodes,
		place('opds/keep.ts: a server’s book', join(library, 'OPDS'), true),
		place('covers.ts: a series’ thumbnail', covers, false, true),
		place('covers.ts: a book’s cover', join(covers, 'books'), false, true),
		place('covers.ts: a Work’s cover', join(covers, 'works'), false, true),
		place('covers.ts: a volume’s cover', join(covers, 'volumes'), false, true),
		place('covers.ts: a page’s thumbnail', join(covers, 'pages'), true, true),
		place(
			'anime/pictures.ts, anime/sprites.ts: an episode’s picture and sprite',
			join(covers, 'episodes')
		),
		place('books.ts: a season’s cover', join(covers, 'seasons'), false, true),
		// Its `.partial` is a folder of pages, taken whole.
		place('archive/cache.ts: an unpacked comic', join(covers, 'comics'), false, true),
		place('series-covers.ts: a picture chosen as a cover', coverPicturesArea()),
		place('backup.ts: a snapshot', d.backups),
		place('engine/extensions.ts: an extension', d.engineStore),
		place('engine/extensions.ts: an extension’s icon', join(d.engineStore, 'icons')),
		place('novels/plugins.ts: a novel plugin', d.novelStore)
	];
}

/**
 * Every folder `episodePlace` (anime/download.ts) may answer for a series,
 * relative to the library: the series' own and each season's. Read without
 * `episodePlace`'s writes, which may claim a free folder for a season.
 */
function episodeFolders(db: Database.Database): (seriesId: number) => string[] {
	const folderOf = db.prepare(
		`SELECT folder FROM anime_series WHERE series_id = ? AND folder != ''
		UNION SELECT folder FROM series_season_facts
		WHERE series_id = ? AND COALESCE(folder, '') != ''`
	);
	return (id) => (folderOf.all(id, id) as { folder: string }[]).map((r) => r.folder);
}

export type EpisodePartial = { entry: number; path: string };

/**
 * Where the episode lane writes [entryIds]' `.partial`, if it ever did: for
 * each folder of its series, the name `downloadEpisode` gives it there, and
 * beside it the body a keep with no ffmpeg (a tab, THIS PHONE) writes first
 * (`<file>.body.partial`, media/keep.ts). Read only, so a dequeue, a
 * removal, or MOVE and MOVE BACK of a queued episode with no partner can take
 * the half-written file at once (doc/DOWNLOADS.md, "What a stopped process
 * left"), where the start-up sweep would no longer look once the queue row is
 * gone.
 *
 * Both of the writer's names are given, a film's and a season's episode's,
 * rather than asking the kind as the writer does: the kind may have changed
 * since the file was begun (KIND SWITCH), and the other name is one no other
 * entry's write takes in that folder, so a miss costs an unlink of nothing. A
 * chapter's, a novel's or a server's book has no such folder, and so none.
 */
export function episodePartials(
	entryIds: number[],
	db: Database.Database = getDb()
): EpisodePartial[] {
	if (entryIds.length === 0) return [];
	const library = libraryRoot();
	const folders = episodeFolders(db);
	const entryOf = db.prepare(
		`SELECT series_id AS seriesId, title, position, season, episode_number AS number
		FROM entries WHERE id = ?`
	);
	const out: EpisodePartial[] = [];
	for (const entry of entryIds) {
		const e = entryOf.get(entry) as
			| {
					seriesId: number;
					title: string;
					position: number;
					season: number | null;
					number: number | null;
			  }
			| undefined;
		if (!e) continue;
		for (const folder of folders(e.seriesId)) {
			const name = posix.basename(folder);
			const film = filmFile(name, e.position);
			const episode = episodePath({
				series: name,
				season: e.season,
				number: e.number ?? e.position,
				title: e.title
			});
			for (const rel of [film, episode])
				for (const end of ['.partial', '.body.partial'])
					out.push({ entry, path: join(library, folder, `${rel}${end}`) });
		}
	}
	return out;
}

/** Takes [found]'s files; one already gone, or never there, is the point. */
export function dropPartials(found: EpisodePartial[]): void {
	for (const { path } of found) {
		try {
			rmSync(path, { force: true });
		} catch {
			// Not ours to fail a dequeue or a delete over: at worst the file stays, as it did before.
		}
	}
}

/**
 * A name a writer gives what it hasn't finished. The sprite's ends in `.jpg`,
 * because ffmpeg picks its encoder by the extension (anime/sprites.ts).
 */
export const isPartial = (name: string): boolean =>
	name.endsWith('.partial') || name.endsWith('.partial.jpg');

const pidOf = (name: string): number | null => {
	const m = /\.(\d+)(?:-\d+)?\.partial$/.exec(name);
	return m ? Number(m[1]) : null;
};

/** Whether a process [pid] runs: one that is there but not ours to signal still runs. */
export function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

export type Sweep = {
	/** This process the only writer there is: every `.partial` goes. */
	alone: boolean;
	now: number;
	running: (pid: number) => boolean;
};

function gone(name: string, at: number, place: Place, s: Sweep): boolean {
	if (s.alone || s.now - at > STALE_MS) return true;
	const pid = place.pid ? pidOf(name) : null;
	// At start-up nothing of this process writes yet: its own pid is an older process's, reused.
	return pid !== null && (pid === process.pid || !s.running(pid));
}

/** Takes what [place] holds of the writes no process will end; answers the paths taken. */
export function sweepPlace(place: Place, s: Sweep): string[] {
	const taken: string[] = [];
	const walk = (dir: string) => {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return; // Not made yet, or not a folder.
		}
		// Only a `.partial` is stat'd: the folder's own listing says which are folders.
		for (const entry of entries) {
			const name = entry.name;
			const path = join(dir, name);
			// One file the process can't take (a read-only share, a file a container
			// left as root, EBUSY on a share) costs itself only: a start never fails on it.
			try {
				if (isPartial(name)) {
					const st = lstatSync(path, { throwIfNoEntry: false });
					if (st && gone(name, st.mtimeMs, place, s)) {
						rmSync(path, { recursive: true, force: true });
						taken.push(path);
					}
				} else if (place.deep && entry.isDirectory()) walk(path);
			} catch (e) {
				console.warn(
					`[downloads] left ${path}, half-written by ${place.writer}: ${(e as Error).message}`
				);
			}
		}
	};
	walk(place.dir);
	return taken;
}

/**
 * The sweep at start-up (`init` in hooks.server.ts): every writer's folder but
 * the downloads folder where it is the phone app's or a tab's, which
 * `settleDownloaded` sweeps once the app has answered. Answers the paths taken.
 */
export function sweepPartials(
	on: Edition = edition(),
	now = Date.now(),
	db: Database.Database = getDb(),
	running: (pid: number) => boolean = isRunning
): string[] {
	const alone = !hasDisk(on);
	return places(db)
		.filter((p) => !(alone && p.downloads))
		.flatMap((p) => sweepPlace(p, { alone, now, running }));
}

/** The downloads folder's own sweep, after the phone app has said what it keeps; this process alone writes there. */
export const sweepDownloads = (now = Date.now()): string[] =>
	sweepPlace(downloadsPlace(), { alone: true, now, running: isRunning });
