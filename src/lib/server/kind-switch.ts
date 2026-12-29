import { existsSync, mkdirSync, renameSync, rmSync, rmdirSync, readdirSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { dirname, join, posix } from './fspath.ts';
import { getDb } from './db.ts';
import { isUnder } from './paths.ts';
import { edition, hasDisk } from './edition.ts';
import { HIDDEN_SQL } from './visibility.ts';
import { mergeState } from './books.ts';
import { searchNow } from './catalogue.ts';
import { folderTaken } from './season-facts.ts';
import { RELINKED, SeasonUndoRefused, seriesSeasons } from './season-links.ts';
import { tmdbSearchNow } from './tmdb-links.ts';
import { catalogueMissing } from './catalogues.ts';
import { ensureNamedRoot } from './import/write.ts';
import { importRunning, libraryRoot } from './import/index.ts';
import { MOVING, settleMoves } from './import/anime.ts';
import { folderNameOf, freeFolder, rewriteVideoNfos } from './anime/download.ts';
import { spriteMoved } from './anime/sprites.ts';
import { catalogueName, catalogueOf, catalogueType } from '../library/catalogues.ts';
import { keyFamily } from '../library/downloads.ts';
import { tmdbQuery } from '../library/tmdb.ts';
import type { Edition } from '../library/start.ts';
import {
	KINDS,
	kindChange,
	sourceKindChoices,
	storageOf,
	type Kind,
	type KindChange,
	type SourceFamily
} from '../library/kinds.ts';
import { effectiveDirection, type Direction } from '../library/series.ts';
import { kindSet, type EntriesRefusal, type KindFact } from '../library/series-edit.ts';
import { kindDirection } from './series.ts';
import { kindRefusal, readFacts, writeFacts } from './series-edit.ts';
import { episodePath, filmFile } from '../library/anime-files.ts';
import { num } from '../i18n/format.ts';
// `say`, since `m` is a move's name in the plan's loops.
import { m as say } from '../paraglide/messages.js';

/**
 * The kind switch between the three video kinds (doc/FILMS-SHOWS.md, "Changing
 * a video's kind"). It **moves the files**, because the folder must match the
 * kind afterwards. MOVE's shape: the plan says every path before anything moves,
 * and UNDO puts every one back.
 *
 * - **An anime and a show are laid out alike**, so the series' folder moves
 *   whole, in one rename: `Anime/<Title>` becomes `Shows/<Title>` with every file
 *   in it under its own name.
 * - **A film is laid out flat**: `Movies/<Title (Year)>/<Title (Year)>.mkv`
 *   becomes `Shows/<Title>/Season 01/<Title> S01E01 ….mkv`, each with its NFO,
 *   and back.
 *
 * What changes besides: the series' kind and its root, and everything its
 * catalogue and its lists hold of it (`LINKED`), since another kind is another
 * entry there, and an anime's is in another catalogue. What stays: progress,
 * rating, shelves, names, the Work, the series itself under its own id, and
 * what is kept by its episodes (skip marks, pictures, seek previews).
 */

export type KindMove = { from: string; to: string };

export type KindSwitchPlan = {
	from: Kind;
	to: Kind;
	/** Why it cannot, said on the kind it refuses (`ONE ENTRY · THIS HAS 8`) in the reader's language; null when it can. */
	refused: string | null;
	/** The same, for a page that says it in its own words, with how many of them. */
	why: { why: 'episodes' | 'grouped' | 'folders'; n: number } | null;
	/** False where a file would move and this edition keeps none: not yet, on a phone's own library. */
	here: boolean;
	/**
	 * The file is still on its way (Kind 4.4): the pick is allowed, the move is
	 * not, and nothing queues it for later. `DOWNLOADING · 35%`, `QUEUED`, in
	 * the reader's language; null when nothing is under way.
	 */
	busy: string | null;
	/** What is renamed, absolute, from and to: the series' folder, or each file and its NFO. Empty when nothing is downloaded yet. */
	moves: KindMove[];
	/** The folder before and after, relative to the library. */
	folder: { from: string | null; to: string };
	/** Each file the sheet's FROM and TO rows show, relative to the library: its folder and its name. */
	files: { from: { dir: string; name: string }; to: { dir: string; name: string } }[];
	/** Each file's entry, and its path in the new folder. */
	episodes: { id: number; file: string }[];
	/** What else changes, in the sheet's words and the reader's language. */
	changes: string[];
	/** What stays, in the reader's language. */
	stays: string[];
};

type Row = {
	id: number;
	kind: Kind;
	title: string;
	hidden: number;
	path: string;
	origin_key: string | null;
};

const KIND_WORD: Partial<Record<Kind, string>> = {
	anime: 'AN ANIME',
	movie: 'A MOVIE',
	show: 'A SHOW'
};

/** The kinds whose change moves files (`kindChange`, kinds.ts), of those its source's family may serve. */
export const kindSwitchTargets = (kind: Kind, family: SourceFamily | null = null): Kind[] =>
	KINDS.filter(
		(k) =>
			kindChange(kind, k) === 'files' && (family === null || sourceKindChoices(family).includes(k))
	);

/** One cell of the edit page's KIND group: what this kind would take, or why it can't be. */
export type KindOffer = {
	kind: Kind;
	change: KindChange;
	refused: EntriesRefusal | KindSwitchPlan['why'];
	/** How it would be read: the series' own direction, else the kind's. */
	reads: Direction;
	/** Where the files would go, for one that moves them. */
	plan: KindSwitchPlan | null;
};

/** Every kind there is, for the edit page (doc/KINDS.md, "What may become what"). Asked of the registry. */
export function kindOffers(
	seriesId: number,
	db: Database.Database = getDb(),
	library = libraryRoot()
): KindOffer[] {
	const s = db.prepare(`SELECT kind, direction FROM series WHERE id = ?`).get(seriesId) as
		{ kind: Kind; direction: Direction | null } | undefined;
	if (!s) return [];
	return KINDS.map((kind) => {
		const change = kindChange(s.kind, kind);
		const plan = change === 'files' ? planKindSwitch(seriesId, kind, library, db) : null;
		return {
			kind,
			change,
			refused: plan ? plan.why : kindRefusal(seriesId, s.kind, kind, db),
			reads: effectiveDirection({ kind, direction: s.direction }, kindDirection(kind)),
			plan
		};
	});
}

function row(db: Database.Database, seriesId: number): Row | null {
	return (
		(db
			.prepare(`SELECT id, kind, title, hidden, path, origin_key FROM series WHERE id = ?`)
			.get(seriesId) as Row | undefined) ?? null
	);
}

/** The folder a series' files are in, relative to the library: where its path is, else the one its first download fixed. */
function folderOf(s: Row, library: string, db: Database.Database): string | null {
	if (s.path && isUnder(s.path, library)) return posix.relative(library, s.path);
	return (
		(
			db.prepare(`SELECT folder FROM anime_series WHERE series_id = ?`).get(s.id) as
				{ folder: string } | undefined
		)?.folder ?? null
	);
}

/** A place no series holds, and nothing on disk either: a folder of the reader's own is never moved into. */
function freePlace(db: Database.Database, library: string, top: string, name: string): string {
	let folder = freeFolder(db, top, name);
	for (let n = 2; existsSync(join(library, folder)); n++)
		folder = freeFolder(db, top, `${name} (${n})`);
	return folder;
}

const count = (db: Database.Database, sql: string, seriesId: number): number =>
	(db.prepare(sql).get({ id: seriesId }) as { n: number } | undefined)?.n ?? 0;

/**
 * Why the whole of it can't be moved as one: a show grouped from seasons keeps
 * each season's own kind, folder and link for its UNGROUP, which another kind
 * would make wrong, and a season with a folder of its own isn't in the series'.
 */
function apart(seriesId: number, db: Database.Database): KindSwitchPlan['why'] {
	const grouped = mergeState(seriesId)?.seasons ?? 0;
	if (grouped > 0) return { why: 'grouped', n: grouped };
	const n = count(
		db,
		`SELECT COUNT(*) AS n FROM series_season_facts WHERE series_id = @id AND folder IS NOT NULL`,
		seriesId
	);
	return n > 0 ? { why: 'folders', n } : null;
}

/** What a switch would do, before it does anything. */
export function planKindSwitch(
	seriesId: number,
	to: Kind,
	library = libraryRoot(),
	db: Database.Database = getDb(),
	on: Edition = edition(),
	/** The folder it had, for an UNDO: taken again while nothing else has it. */
	had: string | null = null
): KindSwitchPlan | null {
	const s = row(db, seriesId);
	if (!s || !kindSwitchTargets(s.kind, keyFamily(s.origin_key)).includes(to)) return null;
	const entries = db
		.prepare(
			`SELECT id, position, title, file, available, read_at FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position`
		)
		.all(seriesId) as {
		id: number;
		position: number;
		title: string;
		file: string;
		available: number;
		read_at: number | null;
	}[];
	const [was, st] = [storageOf(s.kind), storageOf(to)];
	const toFilm = st.layout === 'film';
	const why: KindSwitchPlan['why'] =
		toFilm && entries.length > 1 ? { why: 'episodes', n: entries.length } : apart(seriesId, db);
	const queued = underWay(seriesId, db);
	const busy = queued ? busyWord(queued) : null;
	const folder = folderOf(s, library, db);
	const whole = was.layout === st.layout;
	// A film that becomes a show keeps its folder's name (Kind 4.2: `Shows/The
	// Long Ferry (2024)/`): the source's own title is often a release's. A show
	// that becomes a film takes the film's rule, TMDB's title and year.
	const name =
		!toFilm && folder
			? posix.basename(folder)
			: folderNameOf(db, { id: s.id, kind: to, title: s.title });
	const top = s.hidden ? st.hidden : st.folder;
	const target = why
		? posix.join(top, name)
		: had && !folderTaken(had, db) && !existsSync(join(library, had))
			? had
			: freePlace(db, library, top, name);
	const base = posix.basename(target);
	const episodes: { id: number; from: KindMove; file: string }[] = [];
	if (folder)
		for (const e of entries) {
			if (!e.available || !e.file) continue;
			const file = whole
				? e.file
				: toFilm
					? filmFile(base, e.position)
					: episodePath({ series: base, season: null, number: e.position, title: e.title });
			episodes.push({
				id: e.id,
				from: { from: join(library, folder, e.file), to: join(library, target, file) },
				file
			});
		}
	const moves: KindMove[] = [];
	if (folder && whole) {
		// Whatever is in it goes with it, under its own name.
		if (episodes.length || existsSync(join(library, folder)))
			moves.push({ from: join(library, folder), to: join(library, target) });
	} else if (folder) {
		const nfo = (p: string) => p.replace(/\.mkv$/i, '.nfo');
		for (const { from: m } of episodes) moves.push(m, { from: nfo(m.from), to: nfo(m.to) });
		// The poster goes with the files: it is the series', whichever kind.
		if (moves.length)
			moves.push({
				from: join(library, folder, 'poster.jpg'),
				to: join(library, target, 'poster.jpg')
			});
	}
	const rel = (abs: string) => ({
		dir: `${posix.relative(library, dirname(abs))}/`,
		name: posix.basename(abs)
	});
	const watched = entries.filter((e) => e.read_at !== null).length;
	return {
		from: s.kind,
		to,
		refused: why ? REFUSED_WORD[why.why](why.n) : null,
		why,
		here: hasDisk(on) || episodes.length === 0,
		busy,
		files: episodes.map(({ from: m }) => ({ from: rel(m.from), to: rel(m.to) })),
		episodes: episodes.map(({ id, file }) => ({ id, file })),
		moves,
		folder: { from: folder, to: target },
		changes: changesOf(seriesId, s.kind, to, db),
		stays: [
			was.layout === 'film' || watched === 0
				? say.series_kind_stays_progress()
				: say.series_kind_stays_watched({ count: watched, n: num(watched) }),
			say.series_kind_stays_rating(),
			say.series_kind_stays_names(),
			say.series_kind_stays_shelves(),
			say.series_kind_stays_work(),
			say.series_move_the_source(),
			...(was.layout === 'film' ? [] : [say.series_kind_stays_marks()])
		]
	};
}

type Why = NonNullable<KindSwitchPlan['why']>['why'];

/**
 * Why it can't, in English: the text of the error a switch or its UNDO is
 * refused with, which stays English as every error's does (doc/I18N.md,
 * "Limits"). The sheet's words are `REFUSED_WORD`'s.
 */
const REFUSED: Record<Why, (n: number) => string> = {
	episodes: (n) => `ONE ENTRY · THIS HAS ${n}`,
	grouped: (n) => `${n} SEASONS GROUPED · UNGROUP FIRST`,
	folders: (n) => `${n === 1 ? 'A SEASON HAS A FOLDER' : `${n} SEASONS HAVE FOLDERS`} OF ITS OWN`
};

/** Why it can't, as the sheet says it on the kind it refuses, in the reader's language. */
const REFUSED_WORD: Record<Why, (n: number) => string> = {
	episodes: (n) => say.series_kind_refused_episodes({ n: num(n) }),
	grouped: (n) => say.series_kind_refused_grouped({ n: num(n) }),
	folders: (n) => say.series_kind_refused_folders({ count: n, n: num(n) })
};

type UnderWay = { downloading: boolean; percent: number };

/** The series' file still on its way, the one downloading first; null when none is. */
function underWay(seriesId: number, db: Database.Database): UnderWay | null {
	const q = db
		.prepare(
			`SELECT q.state, q.pages, q.done_pages FROM download_queue q JOIN entries e ON e.id = q.entry_id
			WHERE e.series_id = ? AND q.state != 'failed' ORDER BY q.state = 'downloading' DESC LIMIT 1`
		)
		.get(seriesId) as { state: string; pages: number; done_pages: number } | undefined;
	if (!q) return null;
	const downloading = q.state === 'downloading';
	return {
		downloading,
		percent: downloading && q.pages ? Math.round((q.done_pages / q.pages) * 100) : 0
	};
}

/** The plan's `busy`, inside the sheet's sentence: DOWNLOADS' own words, `DOWNLOADING · 35%`, QUEUED. */
const busyWord = (q: UnderWay): string =>
	q.downloading
		? say.downloads_status_downloading({ n: `${q.percent}%` })
		: say.downloads_status_queued();

/** The same in English, inside an error's text. */
const busyEnglish = (q: UnderWay): string =>
	q.downloading ? `downloading · ${q.percent}%` : 'queued';

/**
 * What else changes, in the sheet's words and the reader's language: the list
 * it becomes, the link it loses and the one it is asked for. A catalogue's
 * name is its own.
 */
function changesOf(seriesId: number, from: Kind, to: Kind, db: Database.Database): string[] {
	const out: string[] = [];
	if (storageOf(from).layout === 'film') out.push(say.series_kind_change_film_episode());
	else if (storageOf(to).layout === 'film') out.push(say.series_kind_change_episode_film());
	const tmdb = db
		.prepare(`SELECT collection_id AS collection FROM series_tmdb_links WHERE series_id = ?`)
		.get(seriesId) as { collection: number | null } | undefined;
	const links = count(
		db,
		`SELECT COUNT(*) AS n FROM (SELECT season FROM series_season_links WHERE series_id = @id AND (anilist_id IS NOT NULL OR mal_id IS NOT NULL) GROUP BY season
			UNION SELECT -1 FROM series_links WHERE series_id = @id AND (anilist_id IS NOT NULL OR mal_id IS NOT NULL)
				AND NOT EXISTS (SELECT 1 FROM series_season_links WHERE series_id = @id))`,
		seriesId
	);
	if (tmdb?.collection != null) out.push(say.series_kind_change_collection());
	if (catalogueOf(from) === catalogueOf(to)) {
		// TMDB "asks you before it links": the switch's search is the user's kind,
		// which never links by itself (the action that calls it).
		if (tmdb)
			out.push(
				catalogueType(to) === 'movie'
					? say.series_kind_change_tmdb_movie()
					: say.series_kind_change_tmdb_show()
			);
		return out;
	}
	if (links > 0)
		out.push(
			links > 1
				? say.series_kind_change_anilist_links({ n: num(links) })
				: say.series_kind_change_anilist_link(),
			// Its lists are the link's: with it gone there is nowhere to send, and nothing is taken back.
			say.series_kind_change_lists_keep()
		);
	if (count(db, `SELECT COUNT(*) AS n FROM ranobe_links WHERE series_id = @id`, seriesId))
		out.push(say.series_kind_change_ranobe_link());
	if (tmdb) out.push(say.series_kind_change_tmdb_link());
	const name = catalogueName(catalogueOf(to)).toUpperCase();
	out.push(
		catalogueMissing(to) === 'no-key'
			? say.series_kind_change_no_key({ name })
			: say.series_kind_change_asked({ name })
	);
	return out;
}

/**
 * What its catalogue, its lists and Ranobe hold of a series, by its id: all of it
 * is of an entry of the kind it was. Progress in HISTORY is the series' own.
 */
const LINKED = [
	'series_links',
	'link_searches',
	'link_candidates',
	'link_decisions',
	'series_season_links',
	'season_link_searches',
	'season_link_candidates',
	'season_link_decisions',
	'tracker_state',
	'tracker_sends',
	'season_tracker_state',
	'season_tracker_sends',
	'series_relations',
	'ranobe_links',
	'ranobe_searches',
	'ranobe_candidates',
	'ranobe_decisions',
	'ranobe_work_suggestions',
	'series_tmdb_links',
	'tmdb_link_searches',
	'tmdb_link_candidates',
	'tmdb_offers_declined'
] as const;

type Rows = Record<string, unknown>[];

function unlinkAll(seriesId: number, db: Database.Database): void {
	for (const t of LINKED) db.prepare(`DELETE FROM ${t} WHERE series_id = ?`).run(seriesId);
}

/**
 * The tables of `LINKED` a row in which, once the switch emptied them, is a
 * link or a decision made since, which a switch's UNDO must not delete. Left
 * out: the searches and candidates its new catalogue's first search writes
 * right after it (`askCatalogue`), and the pass's or a FIND's after that,
 * which link nothing and decide nothing. `tmdb_link_searches` also carries
 * TMDB's NONE OF THESE and UNLINK (`decision`), so its row counts once that
 * is set.
 */
const DECIDED_SINCE = LINKED.flatMap((t) =>
	(
		[
			'link_searches',
			'link_candidates',
			'season_link_searches',
			'season_link_candidates',
			'tmdb_link_candidates',
			'ranobe_searches',
			'ranobe_candidates'
		] as string[]
	).includes(t)
		? []
		: [
				t === 'tmdb_link_searches'
					? `SELECT 1 FROM ${t} WHERE series_id = ? AND decision IS NOT NULL`
					: `SELECT 1 FROM ${t} WHERE series_id = ?`
			]
);

/** What a switch replaced, for its UNDO: the rows as they were, and every file it moved. */
export type KindSwitchUndo = {
	seriesId: number;
	kind: Kind;
	/** The kind it became: an UNDO is of that one. */
	to: Kind;
	/**
	 * The switch's own moment, which its answer gives the page (`kindSwitched.at`)
	 * and its UNDO posts back: its claim (doc/UNDO.md).
	 */
	at: number;
	/** Whose it was (`kind_set_at`, `source_kind`). */
	whose: KindFact;
	/** Whether its catalogue asked before it linked already (`link_asks`). */
	asks: number;
	rootId: number;
	path: string;
	/** As `anime_series` had it; null where it had none. */
	folder: string | null;
	files: { id: number; file: string }[];
	moves: KindMove[];
	linked: Partial<Record<(typeof LINKED)[number], Rows>>;
};

const lastSwitch = new Map<number, KindSwitchUndo>();

/** The kind, whose it is, and the copy each highlight of the series keeps of it. */
function setKind(seriesId: number, kind: KindFact, db: Database.Database): void {
	writeFacts(seriesId, { ...readFacts(seriesId, db)!, kind }, db);
}

/**
 * The renames and the rows that say where the files are, both or neither: one
 * that fails, or a write that does, leaves every file where it was.
 */
function moveWith(
	moves: KindMove[],
	/** The folder they go into: taken away again, if they don't. */
	into: string,
	write: () => void,
	db: Database.Database
): KindMove[] {
	const wanted = moves.filter((m) => existsSync(m.from));
	for (const m of wanted) if (existsSync(m.to)) throw new Error(`${m.to} is already there`);
	db.prepare(
		`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
	).run(MOVING, JSON.stringify(wanted));
	try {
		for (const m of wanted) {
			mkdirSync(dirname(m.to), { recursive: true });
			renameSync(m.from, m.to);
		}
		db.transaction(() => {
			write();
			db.prepare(`DELETE FROM settings WHERE key = ?`).run(MOVING);
		})();
	} catch (e) {
		// Half a switch is worse than none: what moved goes back.
		settleMoves(db);
		prune(into);
		throw e;
	}
	return wanted;
}

/** A folder and those in it, as far as they are empty. */
function prune(dir: string): void {
	try {
		for (const n of readdirSync(dir, { withFileTypes: true }))
			if (n.isDirectory()) prune(join(dir, n.name));
		if (readdirSync(dir).length === 0) rmdirSync(dir);
	} catch {
		// Gone already, or not empty: left as it is.
	}
}

function holdsVideo(dir: string): boolean {
	try {
		return readdirSync(dir, { withFileTypes: true }).some((n) =>
			n.isDirectory() ? holdsVideo(join(dir, n.name)) : /\.mkv$/i.test(n.name)
		);
	} catch {
		return false;
	}
}

/** The folders a move emptied, and the files a kind no longer has (a film's tvshow.nfo). */
function tidy(folder: string | null, library: string, was: 'film' | 'seasons'): void {
	if (!folder) return;
	const dir = join(library, folder);
	// A show's tvshow.nfo is no film's: the new kind's files are written after. With an
	// episode still there it is how a scan finds it, and stays.
	if (was === 'seasons' && !holdsVideo(dir)) rmSync(join(dir, 'tvshow.nfo'), { force: true });
	prune(dir);
}

/** A scan plans from the files it listed and writes after: one under way would put the old place back. */
function whileNoScan(): void {
	if (importRunning()) throw new Error('the library is being read: try again when that ends');
}

/**
 * Switch the kind: the files move and the database says so, both or neither, then
 * the NFOs are written for the new kind. Answers the sheet's done line,
 * `NOW A SHOW · 1 FILE MOVED TO SHOWS/`. Asks no catalogue and tells no list:
 * the action that calls it searches (`askCatalogue`), and a search links nothing.
 */
export async function switchKind(
	seriesId: number,
	to: Kind,
	library = libraryRoot(),
	db: Database.Database = getDb(),
	now = Date.now(),
	on: Edition = edition()
): Promise<{ done: string; where: string; moved: number }> {
	whileNoScan();
	settleMoves(db);
	const plan = planKindSwitch(seriesId, to, library, db, on);
	if (!plan) throw new Error('not a kind this series can switch to');
	if (plan.why) throw new Error(REFUSED[plan.why.why](plan.why.n));
	const queued = plan.busy ? underWay(seriesId, db) : null;
	if (queued) throw new Error(`the file is ${busyEnglish(queued)}: it moves once it is here`);
	if (!plan.here) throw new Error('not yet in this library: no file moves here');
	const s = row(db, seriesId)!;
	const all = (sql: string) => db.prepare(sql).all(seriesId) as Rows;
	const undo: KindSwitchUndo = {
		seriesId,
		kind: s.kind,
		to,
		at: now,
		whose: readFacts(seriesId, db)!.kind!,
		...(db
			.prepare(`SELECT root_id AS rootId, link_asks AS asks FROM series WHERE id = ?`)
			.get(seriesId) as { rootId: number; asks: number }),
		path: s.path,
		folder:
			(
				db.prepare(`SELECT folder FROM anime_series WHERE series_id = ?`).get(seriesId) as
					{ folder: string } | undefined
			)?.folder ?? null,
		files: all(`SELECT id, file FROM entries WHERE series_id = ?`) as KindSwitchUndo['files'],
		moves: [],
		linked: Object.fromEntries(
			LINKED.map((t) => [t, all(`SELECT * FROM ${t} WHERE series_id = ?`)])
		)
	};
	const st = storageOf(to);
	undo.moves = moveWith(
		plan.moves,
		join(library, plan.folder.to),
		() => {
			const root = ensureNamedRoot(db, st.folder, join(library, st.folder), false);
			// From here on no pass links it by itself, whenever its catalogue answers.
			db.prepare(`UPDATE series SET root_id = ?, path = ?, link_asks = 1 WHERE id = ?`).run(
				root,
				s.path ? join(library, plan.folder.to) : s.path,
				seriesId
			);
			setKind(seriesId, kindSet(undo.whose, to, now), db);
			if (plan.folder.from) keepFolder(db, seriesId, plan.folder.to);
			for (const e of plan.episodes)
				db.prepare(`UPDATE entries SET file = ? WHERE id = ?`).run(e.file, e.id);
			unlinkAll(seriesId, db);
		},
		db
	);
	tidy(plan.folder.from, library, storageOf(s.kind).layout);
	await settled(
		seriesId,
		plan.episodes.map((e) => e.id),
		library,
		db
	);
	lastSwitch.set(seriesId, undo);
	const files = plan.files.length;
	// The band (Kind 4.5): `NOW A SHOW · 1 FILE MOVED`, and under it where to.
	const where = files ? plan.files[0].to.dir.replace(/\/$/, '') : plan.folder.to;
	return {
		done: `NOW ${KIND_WORD[to]}${files ? ` · ${files} FILE${files === 1 ? '' : 'S'} MOVED` : ''}`,
		where: `TO ${(files > 1 ? plan.folder.to : where).toUpperCase()}/`,
		moved: files
	};
}

const keepFolder = (db: Database.Database, seriesId: number, folder: string) =>
	db
		.prepare(
			`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)
			ON CONFLICT (series_id) DO UPDATE SET folder = excluded.folder`
		)
		.run(seriesId, folder);

/** What follows the files to their new place: each seek preview, and the NFOs, written as the kind it is now. */
async function settled(
	seriesId: number,
	episodes: number[],
	library: string,
	db: Database.Database
): Promise<void> {
	for (const id of episodes) await spriteMoved(id).catch(() => undefined);
	await rewriteVideoNfos(seriesId, library, db).catch(() => 0);
}

const insert = (db: Database.Database, table: string, r: Record<string, unknown>) => {
	const cols = Object.keys(r);
	db.prepare(
		`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
	).run(...cols.map((c) => r[c]));
};

/**
 * UNDO the last switch on this series: every file it has now into the kind it
 * was, then every row as it was. What the switch moved goes back to its own
 * place. A file that came since goes along: with its folder where that moves
 * whole, and otherwise as a change to that kind would take it (`planKindSwitch`),
 * since it never had a place there. Refused, with nothing moved, where such a
 * change would be.
 *
 * Only the switch `claim` names (its `now`, which its answer gave the page),
 * and only while the series is as it left it: the kind it wrote, whose it
 * wrote it (`kindSet`, which reads `set: null` for a kind back to the one it
 * came with, so the claim is the moment, not the fact's set time), and no link
 * or decision since in its new catalogue (`DECIDED_SINCE`). Anything else, a
 * switch back and forth in another tab among them, is refused
 * (`SeasonUndoRefused`, `RELINKED`) with nothing moved, and the link stands.
 * The checks and the move are one synchronous run: nothing awaits between
 * the journal's read and `moveWith`. No claim at all (a caller before
 * claims) runs every check but the first. No journal is nothing to take back
 * (false).
 */
export async function undoKindSwitch(
	seriesId: number,
	library = libraryRoot(),
	db: Database.Database = getDb(),
	claim?: number
): Promise<boolean> {
	const u = lastSwitch.get(seriesId);
	const s = row(db, seriesId);
	if (!u || !s) return false;
	if (claim !== undefined && claim !== u.at) throw new SeasonUndoRefused(RELINKED);
	// The kind fact is the `series.kind` column with whose it is: as the switch wrote it.
	const wrote = kindSet(u.whose, u.to, u.at);
	const is = readFacts(seriesId, db)?.kind;
	if (is?.is !== wrote.is || is.set !== wrote.set || is.source !== wrote.source)
		throw new SeasonUndoRefused(RELINKED);
	if (DECIDED_SINCE.some((sql) => db.prepare(sql).get(seriesId)))
		throw new SeasonUndoRefused(RELINKED);
	whileNoScan();
	settleMoves(db);
	const back = planKindSwitch(seriesId, u.kind, library, db, edition(), u.folder);
	if (!back) return false;
	const queued = back.busy ? underWay(seriesId, db) : null;
	if (queued) throw new Error(`a file is ${busyEnglish(queued)}: they move back once it is here`);
	if (back.why)
		throw new Error(
			back.why.why === 'episodes'
				? `it has ${back.why.n} episodes now`
				: REFUSED[back.why.why](back.why.n).toLowerCase()
		);
	const went = (file: string) => u.moves.some((m) => isUnder(file, m.to));
	const own = back.folder.from;
	// A file the switch didn't move has no place to go back to but the plan's.
	const planned = !back.files.every((f) => went(join(library, f.from.dir, f.from.name)));
	const to = planned ? back.folder.to : u.folder;
	moveWith(
		planned ? back.moves : u.moves.map((m) => ({ from: m.to, to: m.from })),
		join(library, to ?? back.folder.to),
		() => {
			db.prepare(`UPDATE series SET root_id = ?, path = ?, link_asks = ? WHERE id = ?`).run(
				u.rootId,
				planned ? join(library, back.folder.to) : u.path,
				u.asks,
				seriesId
			);
			setKind(seriesId, u.whose, db);
			if (to !== null) keepFolder(db, seriesId, to);
			else db.prepare(`DELETE FROM anime_series WHERE series_id = ?`).run(seriesId);
			const files = planned
				? back.episodes
				: storageOf(u.kind).layout === storageOf(u.to).layout
					? []
					: u.files;
			for (const f of files)
				db.prepare(`UPDATE entries SET file = ? WHERE id = ? AND file != ''`).run(f.file, f.id);
			unlinkAll(seriesId, db);
			for (const t of LINKED) for (const r of u.linked[t] ?? []) insert(db, t, r);
		},
		db
	);
	tidy(own, library, storageOf(u.to).layout);
	await settled(
		seriesId,
		back.episodes.map((e) => e.id),
		library,
		db
	);
	lastSwitch.delete(seriesId);
	return true;
}

/**
 * Its new catalogue asked once, by its title, as a reader's FIND asks: an anime
 * a season at a time, each by its own, since each is an entry of its own there.
 * What it finds waits for LINK. So does whatever a later pass finds, where the
 * catalogue couldn't be reached or a season came since: a switch marks the
 * series (`link_asks`), and nothing but the reader links one that is. A hidden
 * series is never looked up, and one whose catalogue has no key here has nothing
 * to ask.
 */
export async function askCatalogue(seriesId: number, db: Database.Database = getDb()) {
	const s = db
		.prepare(
			`SELECT s.kind, s.title, ${HIDDEN_SQL} AS hidden FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`
		)
		.get(seriesId) as { kind: Kind; title: string; hidden: number } | undefined;
	if (!s || s.hidden) return;
	if (catalogueOf(s.kind) === 'tmdb') {
		await tmdbSearchNow(seriesId, tmdbQuery(s.title).query);
		return;
	}
	const seasons = seriesSeasons(seriesId, db)?.seasons ?? [];
	if (seasons.length === 0) await searchNow(seriesId, s.title);
	for (const at of seasons)
		if (!at.link && !at.decision)
			await searchNow(seriesId, at.searchTitle, Date.now(), { season: at.season });
}
