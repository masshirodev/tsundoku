import type Database from 'better-sqlite3';
import { readdirSync, rmSync } from 'node:fs';
import { join } from './fspath.ts';
import { coverDir } from './covers.ts';
import { picturePath } from './anime/pictures.ts';
import { spritePath } from './anime/sprites.ts';
import { removeHighlightRows, unlinkCopies } from './highlights.ts';
import { dropPartials, episodePartials, type EpisodePartial } from './partials.ts';
import { bury, scopesOf } from './tombstones.ts';
import { readFacts } from './series-edit.ts';
import { readChoice } from './series-covers.ts';
import { forgetSourceUse } from './library-sources.ts';
import { isChosen, type CoverChoice } from '../library/cover-pick.ts';
import type { SeriesFacts } from '../library/series-edit.ts';

/**
 * Taking a series out of the library (doc/DELETING.md, "One way out"). Every
 * path that takes a series out of the library goes through `removeSeries`: a
 * DELETE, a REMOVE's take-out, a scan's empty series, a fold, GROUP, a merge.
 * Each path keeps the side effects it always had, now asked for by name; what
 * they share is written once here, and the cover file goes with the row
 * wherever the id does not come back. The placeholders a merge holds its
 * absorbed ids with are no library rows, and go two other ways:
 * `releaseReservation` (books.ts), whose callers put the id back with its own
 * row at once, and the `season_reservations_cleared` trigger (db.ts), which
 * takes them when the journal goes. Their files go with the show that held
 * them (`removeSeries` lists its held ids).
 *
 * Also here: what the reader made of a series (`Remembered`, `remember`), and
 * whether the reader has touched one at all (`touchedSql`). Both read the same
 * facts, so a field added to one is a field the other has to answer for.
 */

/**
 * What a take-out keeps of a series (doc/WEB-FOLDER.md, "REMOVE"): what the
 * reader made of it, never what the folder says. The owner named read state,
 * ratings and shelves; with them go the rest of the reader's own marks on
 * the series (favourite, hidden and public, its kind and direction, and its
 * title, other names, synopsis and status where they were set here), each
 * entry's read state, rating and favourite (by the entry's key), and the
 * reading log, so HISTORY and the counts come back too. Tags, links and
 * highlights are not kept: a RESCAN finds the tags again, a link is asked
 * again, and a highlight's copy is a file of its own.
 */
export type Remembered = {
	series: {
		title: string;
		kind: string;
		direction: string | null;
		rating: number;
		favourite: number;
		hidden: number;
		/** The one-book-out-of-a-hidden-root mark; missing in a take-out from before it was kept, which reads as 0, the column's default. */
		public?: number;
	};
	/** Whose each fact was; missing in a take-out from before that was kept. */
	facts?: SeriesFacts;
	/** What was chosen as its cover, a page's entry told by its key; missing as `facts` is. */
	cover?: CoverChoice & { key: string | null };
	shelves: string[];
	entries: {
		key: string;
		read_at: number | null;
		last_position: number | null;
		last_opened_at: number | null;
		rating: number;
		favourite: number;
		/** What was chosen for the book, or for the volume it begins; only where something was. */
		cover?: CoverChoice;
	}[];
	events: {
		key: string | null;
		at: number;
		kind: string;
		page: number | null;
		duration_ms: number;
	}[];
};

/** The key an entry is found by again: its source URL, else its file. */
export const entryKeySql = `CASE WHEN e.source_url != '' THEN e.source_url ELSE 'file:' || e.file END`;

/** Whether the choice is in this entry's own row. */
const holdsCover = (db: Database.Database, entry: number): boolean =>
	!!db
		.prepare(
			`SELECT 1 FROM entries WHERE id = ? AND (cover_picture != '' OR cover_page IS NOT NULL)`
		)
		.get(entry);

export function remember(db: Database.Database, id: number): Remembered {
	const series = db
		.prepare(
			`SELECT title, kind, direction, rating, favourite, hidden, public FROM series WHERE id = ?`
		)
		.get(id) as Remembered['series'];
	const shelves = (
		db
			.prepare(
				`SELECT c.name FROM collection_series cs JOIN collections c ON c.id = cs.collection_id
				WHERE cs.series_id = ? ORDER BY c.name`
			)
			.all(id) as { name: string }[]
	).map((r) => r.name);
	const entries = db
		.prepare(
			`SELECT e.id, ${entryKeySql} AS key, read_at, last_position, last_opened_at, rating, favourite
			FROM entries e WHERE e.series_id = ?`
		)
		.all(id) as (Remembered['entries'][number] & { id: number })[];
	const events = db
		.prepare(
			`SELECT CASE WHEN e.id IS NULL THEN NULL ELSE ${entryKeySql} END AS key,
				r.at, r.kind, r.page, r.duration_ms
			FROM reading_events r LEFT JOIN entries e ON e.id = r.entry_id WHERE r.series_id = ? ORDER BY r.id`
		)
		.all(id) as Remembered['events'];
	const cover = readChoice(id, null, db);
	return {
		series,
		facts: readFacts(id, db) ?? undefined,
		cover: cover
			? { ...cover, key: entries.find((e) => e.id === cover.entry)?.key ?? null }
			: undefined,
		shelves,
		entries: entries.map(({ id: entry, ...e }) => {
			const own = readChoice(id, entry, db);
			// A volume's is read by its file: on the entry that holds it, once.
			return own && isChosen(own) && holdsCover(db, entry) ? { ...e, cover: own } : e;
		}),
		events
	};
}

/**
 * Whether the reader has touched the series `s` names: SQL true when any of
 * these holds, one line per fact, so DELETING.md can list them as they are.
 * The list's facts (`Remembered`) are here, read where they can be told
 * from what a source wrote: a kind, a cover and a fact count only once set
 * here (`*_set_at`), and a direction not at all, since an import writes one
 * at create and nothing says whose it was. To them are added the reader's
 * answers a take-out does not keep, because a link is asked again: a Work,
 * a link and a link decision. Tags are not here, as they are not in the list.
 */
export const TOUCHED: readonly (readonly [string, (s: string) => string])[] = [
	['rating', (s) => `COALESCE(${s}.rating, 0) != 0`],
	['favourite', (s) => `${s}.favourite != 0`],
	['hidden', (s) => `${s}.hidden != 0`],
	['public', (s) => `${s}.public != 0`],
	['kind', (s) => `${s}.kind_set_at IS NOT NULL`],
	['cover', (s) => `${s}.cover_set_at IS NOT NULL`],
	[
		'facts',
		(s) =>
			`(${s}.title_set_at IS NOT NULL OR ${s}.names_set_at IS NOT NULL
			OR ${s}.description_set_at IS NOT NULL OR ${s}.status_set_at IS NOT NULL)`
	],
	['shelves', (s) => `EXISTS (SELECT 1 FROM collection_series c WHERE c.series_id = ${s}.id)`],
	[
		'entries',
		(s) =>
			`EXISTS (SELECT 1 FROM entries e WHERE e.series_id = ${s}.id AND (e.read_at IS NOT NULL
			OR e.last_opened_at IS NOT NULL OR e.rating != 0 OR e.favourite != 0))`
	],
	['events', (s) => `EXISTS (SELECT 1 FROM reading_events r WHERE r.series_id = ${s}.id)`],
	['work', (s) => `EXISTS (SELECT 1 FROM work_series w WHERE w.series_id = ${s}.id)`],
	[
		'links',
		(s) =>
			`(EXISTS (SELECT 1 FROM series_links l WHERE l.series_id = ${s}.id)
			OR EXISTS (SELECT 1 FROM series_season_links l WHERE l.series_id = ${s}.id)
			OR EXISTS (SELECT 1 FROM season_link_decisions d WHERE d.series_id = ${s}.id)
			OR EXISTS (SELECT 1 FROM series_tmdb_links l WHERE l.series_id = ${s}.id)
			OR EXISTS (SELECT 1 FROM tmdb_link_searches d WHERE d.series_id = ${s}.id
				AND d.decision IS NOT NULL))`
	]
];

export const touchedSql = (s: string): string =>
	`(${TOUCHED.map(([, sql]) => sql(s)).join('\n\tOR ')})`;

/** What a delete leaves for after its commit: the files of the rows that went. */
export type Leftovers = {
	/** Series whose cover file goes (`covers/<id>.webp`), and the ids a merged show held for UNGROUP. */
	series: number[];
	/** Entries whose episode picture, sprite and page and book covers go. */
	entries: number[];
	/** The copies of the highlights removed with it (DELETE THEM TOO). */
	copies: string[];
	/** How many highlight rows went with it, for the caller's count; their copies are `copies`. */
	highlights: number;
	/**
	 * The `.partial` a stopped process may have left of each episode that was
	 * waiting in the queue (`waitingPartials`), with its entry, so one goes
	 * only while no row has that id, as the cover-folder files do.
	 */
	partials: EpisodePartial[];
};

export const noLeftovers = (): Leftovers => ({
	series: [],
	entries: [],
	copies: [],
	highlights: 0,
	partials: []
});

export function addLeftovers(into: Leftovers, more: Leftovers): Leftovers {
	into.series.push(...more.series);
	into.entries.push(...more.entries);
	into.copies.push(...more.copies);
	into.highlights += more.highlights;
	into.partials.push(...more.partials);
	return into;
}

/**
 * The `.partial`s of series [seriesId]'s episodes waiting in the queue (of
 * [entryId] alone, when given), read before their rows go. The start-up sweep
 * looks for one only beside a queued episode, so once the row is gone none
 * would look again (doc/DOWNLOADS.md, "What a stopped process left"). A
 * `downloading` row's is its lane's, which may be writing it. No lane of this
 * process is writing the rest. At a computer's launcher handover the old
 * process may still be (partials.ts), its row put back to `queued` by the new
 * process's `recover`; the file goes all the same, since the episode is no
 * longer wanted. MOVE and MOVE BACK read it too, for a queued episode with no
 * partner (move.ts).
 */
export function waitingPartials(
	db: Database.Database,
	seriesId: number,
	entryId: number | null = null
): EpisodePartial[] {
	const waiting = (
		db
			.prepare(
				`SELECT q.entry_id AS id FROM download_queue q JOIN entries e ON e.id = q.entry_id
				WHERE e.series_id = ? AND q.state != 'downloading' AND (? IS NULL OR e.id = ?)`
			)
			.all(seriesId, entryId, entryId) as { id: number }[]
	).map((r) => r.id);
	return episodePartials(waiting, db);
}

export type RemoveOptions = {
	/**
	 * Keep it gone (delete.ts, tombstones.ts): its key, its books' keys and its
	 * seasons' keys buried under `title`, and `urls` (its chapters', less any
	 * another series still holds) at every source it is found by.
	 */
	bury?: { now: number; title: string; urls: string[] };
	/**
	 * REMOVE's take-out: what the reader made of it kept by its key
	 * (`remembered_series`), with `also` beside it in the JSON. A series with
	 * no key is not remembered, as there is nothing to find it by again.
	 */
	remember?: { now: number; also?: Record<string, unknown> };
	/** DELETE THEM TOO: the highlights to remove with it, already chosen by what the viewer sees. */
	highlights?: number[];
	/**
	 * Whether its files go after the commit. False only where the same id
	 * comes back on UNDO (a merge's UNGROUP), so the cover is there when it does.
	 */
	files?: boolean;
};

/**
 * The scopes a series' chapters are buried at (`scopesOf`): its own key's
 * source, and every source it is also found by, its seasons' keys and the
 * keys a MOVE left, so a scan of any of them still passes a deleted chapter
 * by. Read before the series row goes, which takes those rows with it.
 */
export function seriesScopes(
	db: Database.Database,
	seriesId: number,
	originKey: string | null,
	...more: (string | null)[]
): string[] {
	const others = db
		.prepare(
			`SELECT origin_key AS k FROM series_season_facts WHERE series_id = ?
			UNION ALL SELECT origin_key FROM series_former_keys WHERE series_id = ?`
		)
		.all(seriesId, seriesId) as { k: string | null }[];
	return scopesOf(originKey, [...others.map((r) => r.k), ...more]);
}

/**
 * Takes series `id` out: its row, and with it (the schema's cascades) its
 * chapters, log, shelves, links and the rest. Runs inside the caller's
 * transaction and never asks reveal: the caller has, with the lookup its
 * path uses. Touches no file: what is left to remove is returned, for
 * `dropLeftovers` once the caller's transaction has committed, so a rollback
 * keeps both the row and its files. Forgets the minute's count of each
 * source's series, so every way out shows in BROWSE at once.
 */
export function removeSeries(
	db: Database.Database,
	id: number,
	opts: RemoveOptions = {}
): Leftovers {
	const out = noLeftovers();
	const row = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(id) as
		{ origin_key: string | null } | undefined;
	if (!row) return out;
	if (opts.remember && row.origin_key)
		db.prepare(
			`INSERT OR REPLACE INTO remembered_series (origin_key, remembered_at, state) VALUES (?, ?, ?)`
		).run(
			row.origin_key,
			opts.remember.now,
			JSON.stringify({ ...remember(db, id), ...opts.remember.also })
		);
	if (opts.bury) {
		const { now, title, urls } = opts.bury;
		// A grouped book's own key, and a merged show's seasons' keys: buried
		// at their source as their own series' delete would, so no scan of a
		// season brings it back. Read here, before the delete cascades them away.
		const ownKeys = (
			db
				.prepare(
					`SELECT eo.origin_key AS k FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
					WHERE e.series_id = ?
					UNION SELECT origin_key FROM series_season_facts
					WHERE series_id = ? AND origin_key IS NOT NULL`
				)
				.all(id, id) as { k: string }[]
		).map((r) => r.k);
		bury(db, [row.origin_key ?? '', ...ownKeys], title, now);
		// Its chapters at its own source, and at every source it is found by:
		// the same paths at a mirror are another series' (tombstones.ts).
		for (const scope of seriesScopes(db, id, row.origin_key)) bury(db, urls, title, now, scope);
	}
	const entries = (
		db.prepare(`SELECT id FROM entries WHERE series_id = ?`).all(id) as { id: number }[]
	).map((e) => e.id);
	const partials = opts.files !== false ? waitingPartials(db, id) : [];
	// A merged show holds its absorbed seasons' ids for UNGROUP, each by a
	// placeholder row whose cover file is kept for that (books.ts,
	// `reserveReservations`). This DELETE cascades the show's journal and its
	// reservations, and the reservations' trigger takes the placeholders in
	// the same statement, so their covers go with the show's, read here
	// before the cascade empties the list. A series is held by one show
	// alone: a merged show is refused as anyone's season. A Work's
	// reservation names no file under the cover folder (its picture is a
	// `cover_picture`, which `sweepPictures` takes).
	const held =
		opts.files !== false
			? (db
					.prepare(`SELECT id FROM season_reservations WHERE merge = ? AND kind = 'series'`)
					.pluck()
					.all(id) as number[])
			: [];
	db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
	// A source holds one series fewer (`sourceUse`, kept a minute). Inside the
	// caller's transaction, as `setHidden`'s forget: the database is
	// synchronous, and a rollback costs one fresh count.
	forgetSourceUse();
	if (opts.highlights?.length) {
		const { gone, files } = removeHighlightRows(opts.highlights, db);
		out.highlights = gone;
		out.copies = files;
	}
	if (opts.files !== false) {
		out.series.push(id, ...held);
		out.entries.push(...entries);
		out.partials.push(...partials);
	}
	return out;
}

/**
 * The files a series' or a chapter's id names, all under the cover folder.
 * Volume covers are kept by their file, not an id, and have their sweep
 * (covers.ts); a season's cover and a kept picture are named in rows, and
 * their sweeps take them once no row names them (doc/DELETING.md).
 */
function entryFiles(entryId: number): string[] {
	const sprite = spritePath(entryId);
	return [
		picturePath(entryId),
		sprite,
		// The sprite's sidecar (anime/sprites.ts), beside the sheet.
		sprite.replace(/\.jpg$/, '.json'),
		join(coverDir(), 'pages', String(entryId))
	];
}

/**
 * Removes what `removeSeries` left, after the commit. A file goes only while
 * no row has its id: a rolled-back delete keeps its row, and so its files;
 * an id taken again since keeps what its new row made. Errors are ignored,
 * as a file already gone is the point.
 */
export function dropLeftovers(db: Database.Database, left: Leftovers): void {
	unlinkCopies(left.copies);
	const seriesThere = db.prepare(`SELECT 1 FROM series WHERE id = ?`).pluck();
	const entryThere = db.prepare(`SELECT 1 FROM entries WHERE id = ?`).pluck();
	const gone = (path: string) => {
		try {
			rmSync(path, { recursive: true, force: true });
		} catch {
			// Not ours to fail a delete over: a sweep finds it later.
		}
	};
	for (const id of left.series) if (!seriesThere.get(id)) gone(join(coverDir(), `${id}.webp`));
	dropPartials(left.partials.filter((p) => !entryThere.get(p.entry)));
	const entries = left.entries.filter((id) => !entryThere.get(id));
	if (entries.length === 0) return;
	for (const id of entries) for (const f of entryFiles(id)) gone(f);
	// A book's cover is kept as `<entry>-<key>.webp` (covers.ts), one per what it was made from.
	const books = join(coverDir(), 'books');
	let names: string[];
	try {
		names = readdirSync(books);
	} catch {
		return;
	}
	const prefixes = entries.map((id) => `${id}-`);
	for (const n of names) if (prefixes.some((p) => n.startsWith(p))) gone(join(books, n));
}

/**
 * For a path inside a transaction it does not own (a fold inside the
 * writer's): dropped once the current synchronous run, and with it the
 * transaction, has ended. `dropLeftovers` asks the rows itself, so a
 * rollback still keeps the files.
 */
export function dropLeftoversLater(db: Database.Database, left: Leftovers): void {
	if (left.series.length + left.entries.length + left.copies.length + left.partials.length === 0)
		return;
	setImmediate(() => {
		try {
			dropLeftovers(db, left);
		} catch {
			// The connection closed in between (a test's, a shutdown): a sweep finds the files.
		}
	});
}
