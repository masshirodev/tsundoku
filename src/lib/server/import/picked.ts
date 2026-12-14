import type Database from 'better-sqlite3';
import { isUnder } from '../paths.ts';
import { VISIBLE_SQL } from '../visibility.ts';
import type { NotRead } from '../../import/folder-plan.ts';
import { comeBack, nameHere, type SeriesFacts } from '../../library/series-edit.ts';
import { readFacts, writeFacts } from '../series-edit.ts';
import { chosenAt, isChosen, type CoverChoice } from '../../library/cover-pick.ts';
import { readChoice, writeChoice } from '../series-covers.ts';

/**
 * The web edition's folder of the reader's own, as the library keeps it
 * (doc/WEB-FOLDER.md, "What the library keeps"): the one row of
 * `picked_folder` the screens read, and REMOVE's two answers. The handle
 * itself is the browser's, kept in IndexedDB (src/lib/web/folder-idb.ts).
 */

/** How this browser reads the folder: kept (Chrome, Edge), picked each visit, or copied in. */
export type PickedWay = 'kept' | 'pick' | 'copy' | 'files';

export type PickedRecord = {
	name: string;
	root: string;
	way: PickedWay;
	addedAt: number;
	readAt: number | null;
	/**
	 * The series in the folder the viewer may see: counted when the record is
	 * read, with the library's rule (hidden means hidden), never stored.
	 */
	series: number;
	files: number;
	bytes: number;
	/** Without paths under a hidden series' folder while reveal is off: a path carries its title. */
	notRead: NotRead[];
};

type Row = {
	name: string;
	root: string;
	way: PickedWay;
	added_at: number;
	read_at: number | null;
	files: number;
	bytes: number;
	not_read: string;
};

/** A series whose path is the folder or under it, in SQL (`@root`). */
const UNDER_SQL = `(s.path = @root OR substr(s.path, 1, length(@root) + 1) = @root || '/')`;

/**
 * The folder as the screens read it, for a viewer with reveal on or off.
 * The series count and NOT READ follow reveal: a hidden series (its own
 * flag, or its root's, as a Hentoid gallery's) is neither counted nor named.
 */
export function pickedRecord(db: Database.Database, reveal: boolean): PickedRecord | null {
	const r = db.prepare(`SELECT * FROM picked_folder WHERE id = 1`).get() as Row | undefined;
	if (!r) return null;
	let notRead: NotRead[] = [];
	try {
		notRead = JSON.parse(r.not_read) as NotRead[];
	} catch {
		// A list that no longer parses is an empty one; the next scan writes it again.
	}
	const where = reveal ? '1' : VISIBLE_SQL;
	const series = (
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.path != '' AND ${UNDER_SQL} AND ${where}`
			)
			.get({ root: r.root }) as { n: number }
	).n;
	if (!reveal) {
		const hidden = (
			db
				.prepare(
					`SELECT s.path FROM series s JOIN roots r ON r.id = s.root_id
					WHERE s.path != '' AND ${UNDER_SQL} AND NOT ${VISIBLE_SQL}`
				)
				.all({ root: r.root }) as { path: string }[]
		).map((h) => h.path.slice(r.root.length + 1));
		notRead = notRead.filter(
			(n) => !hidden.some((h) => h === '' || n.path === h || n.path.startsWith(`${h}/`))
		);
	}
	return {
		name: r.name,
		root: r.root,
		way: r.way,
		addedAt: r.added_at,
		readAt: r.read_at,
		series,
		files: r.files,
		bytes: r.bytes,
		notRead
	};
}

/**
 * The folder the library reads from now on. Another folder (CHANGE) replaces
 * the row; the old folder's series stay, as REMOVE's default keeps them. The
 * same folder chosen again keeps its counts and when it was read.
 */
export function choosePicked(
	db: Database.Database,
	f: { name: string; root: string; way: PickedWay },
	now: number
): void {
	const was = pickedRecord(db, true);
	if (was && was.root === f.root) {
		db.prepare(`UPDATE picked_folder SET way = ? WHERE id = 1`).run(f.way);
		return;
	}
	db.prepare(
		`INSERT OR REPLACE INTO picked_folder (id, name, root, way, added_at) VALUES (1, ?, ?, ?, ?)`
	).run(f.name, f.root, f.way, now);
}

/** A scan of the folder finished: when, what it read, and what it named as not read. */
export function recordPickedScan(
	db: Database.Database,
	r: { files: number; bytes: number; notRead: NotRead[] },
	now: number
): void {
	// The series count is not kept: it is counted as each screen reads it, with reveal.
	db.prepare(
		`UPDATE picked_folder SET read_at = ?, files = ?, bytes = ?, not_read = ? WHERE id = 1`
	).run(now, r.files, r.bytes, JSON.stringify(r.notRead));
}

/** The series whose files are in the folder. */
export function seriesUnder(db: Database.Database, root: string): number[] {
	return (
		db.prepare(`SELECT id, path FROM series WHERE path != ''`).all() as {
			id: number;
			path: string;
		}[]
	)
		.filter((s) => isUnder(s.path, root))
		.map((s) => s.id);
}

/**
 * What a take-out keeps of a series (doc/WEB-FOLDER.md, "REMOVE"): what the
 * reader made of it, never what the folder says. The owner named read state,
 * ratings and shelves; with them go the rest of the reader's own marks on
 * the series (favourite, hidden, its kind and direction, and its title, other
 * names, synopsis and status where they were set here),
 * each entry's read state, rating and favourite (by the entry's key), and
 * the reading log, so HISTORY and the counts come back too. Tags, links and
 * highlights are not kept: a RESCAN finds the tags again, a link is asked
 * again, and a highlight's copy is a file of its own.
 */
type Remembered = {
	series: {
		title: string;
		kind: string;
		direction: string | null;
		rating: number;
		favourite: number;
		hidden: number;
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
const entryKeySql = `CASE WHEN e.source_url != '' THEN e.source_url ELSE 'file:' || e.file END`;

/** Whether the choice is in this entry's own row. */
const holdsCover = (db: Database.Database, entry: number): boolean =>
	!!db
		.prepare(
			`SELECT 1 FROM entries WHERE id = ? AND (cover_picture != '' OR cover_page IS NOT NULL)`
		)
		.get(entry);

export function remember(db: Database.Database, id: number): Remembered {
	const series = db
		.prepare(`SELECT title, kind, direction, rating, favourite, hidden FROM series WHERE id = ?`)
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
 * REMOVE (doc/WEB-FOLDER.md): the library stops reading the folder. With
 * `takeOut`, its series leave the library and what the reader made of each is
 * remembered by its key (`remembered_series`); otherwise they stay, their
 * chapters unopenable until a folder holding them is chosen. Nothing on the
 * reader's computer is touched either way. Returns the series taken out.
 */
export function removePicked(
	db: Database.Database,
	opts: { takeOut: boolean },
	now: number
): number[] {
	// Every series in the folder, hidden or not: REMOVE takes the folder whole.
	const record = pickedRecord(db, true);
	if (!record) return [];
	return db
		.transaction((): number[] => {
			const ids = opts.takeOut ? takeOutUnder(db, record.root, now) : [];
			db.prepare(`DELETE FROM picked_folder WHERE id = 1`).run();
			return ids;
		})
		.immediate();
}

/**
 * Takes every series under `root` out of the library, remembering what the
 * reader made of each by its key (`remembered_series`), so bringing the same
 * files back restores it. REMOVE's "take its series out", for the folder and
 * for a cloud service (import/cloud.ts) alike. Runs inside the caller's
 * transaction. Returns the series taken out.
 */
export function takeOutUnder(db: Database.Database, root: string, now: number): number[] {
	const ids = seriesUnder(db, root);
	const key = db.prepare(`SELECT origin_key FROM series WHERE id = ?`);
	const keep = db.prepare(
		`INSERT OR REPLACE INTO remembered_series (origin_key, remembered_at, state) VALUES (?, ?, ?)`
	);
	for (const id of ids) {
		const k = (key.get(id) as { origin_key: string | null }).origin_key;
		if (k) keep.run(k, now, JSON.stringify(remember(db, id)));
		db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
	}
	return ids;
}

/**
 * A series the scan has just created: when a take-out remembered its key, it
 * comes back as it was, and the memory is spent. Called from the picked
 * folder's sources (`written`, import/folder.ts) inside the scan.
 */
export function restoreRemembered(db: Database.Database, originKey: string): boolean {
	const row = db
		.prepare(`SELECT state FROM remembered_series WHERE origin_key = ?`)
		.get(originKey) as { state: string } | undefined;
	if (!row) return false;
	const s = db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(originKey) as
		{ id: number } | undefined;
	if (!s) return false;
	const was = JSON.parse(row.state) as Remembered;
	db.transaction(() => {
		db.prepare(
			`UPDATE series SET kind = ?, direction = ?, rating = ?, favourite = ?, hidden = ? WHERE id = ?`
		).run(
			was.series.kind,
			was.series.direction,
			was.series.rating,
			was.series.favourite,
			was.series.hidden,
			s.id
		);
		// What the folder says is read afresh; what was set here stands over it.
		const now = readFacts(s.id, db)!;
		const then = was.facts;
		writeFacts(
			s.id,
			then ? comeBack(then, now) : nameHere(now, was.series.title, 0, { oldName: true }),
			db
		);
		for (const name of was.shelves) {
			db.prepare(
				`INSERT OR IGNORE INTO collections (name, position)
				VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM collections))`
			).run(name);
			db.prepare(
				`INSERT OR IGNORE INTO collection_series (collection_id, series_id)
				SELECT id, ? FROM collections WHERE name = ?`
			).run(s.id, name);
		}
		const entryOf = db.prepare(
			`SELECT e.id FROM entries e WHERE e.series_id = ? AND ${entryKeySql} = ?`
		);
		for (const e of was.entries) {
			const now = entryOf.get(s.id, e.key) as { id: number } | undefined;
			if (!now) continue;
			db.prepare(
				`UPDATE entries SET read_at = ?, last_position = ?, last_opened_at = ?, rating = ?, favourite = ? WHERE id = ?`
			).run(e.read_at, e.last_position, e.last_opened_at, e.rating, e.favourite, now.id);
			if (e.cover) {
				const { entry, ...own } = e.cover;
				writeChoice(s.id, now.id, { ...own, entry: entry === null ? null : now.id }, db);
			}
		}
		if (was.cover && chosenAt(was.cover) >= 0) {
			const { key, ...chosen } = was.cover;
			const at = key === null ? undefined : (entryOf.get(s.id, key) as { id: number } | undefined);
			// A page of a chapter that isn't in the folder any more is none.
			if (chosen.entry === null || at)
				writeChoice(s.id, null, { ...chosen, entry: chosen.entry === null ? null : at!.id }, db);
		}
		const log = db.prepare(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms) VALUES (?, ?, ?, ?, ?, ?)`
		);
		for (const ev of was.events) {
			const entry = ev.key ? (entryOf.get(s.id, ev.key) as { id: number } | undefined) : undefined;
			log.run(ev.at, s.id, entry?.id ?? null, ev.kind, ev.page, ev.duration_ms);
		}
		db.prepare(`DELETE FROM remembered_series WHERE origin_key = ?`).run(originKey);
	})();
	return true;
}
