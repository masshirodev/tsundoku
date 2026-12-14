import type Database from 'better-sqlite3';
import { getDb } from './db.ts';
import {
	carry,
	follow,
	leaveSource,
	nameHere,
	putBack,
	save,
	TOLD,
	unmarked,
	type OldName,
	type PutBack,
	type Saved,
	type SeriesEdit,
	type SeriesFacts,
	type SeriesUndo,
	type Words
} from '../library/series-edit.ts';
import { AUTOMATIC, isChosen, type CoverOf, type CoverUndo } from '../library/cover-pick.ts';
import {
	broughtFrom,
	holdPictures,
	mayUse,
	readChoice,
	seriesOwner,
	singleBook,
	writeChoice,
	type Owner
} from './series-covers.ts';

/**
 * A series' title, other names, synopsis and status in the database, with
 * whose each one is (doc/SERIES.md, "How a fact is kept"). Every write of them
 * after a series is made goes through here, and the rules are
 * `library/series-edit.ts`'s.
 */

/** The columns a series' facts are kept in, the shown values first. */
export const FACT_COLUMNS = [
	'title',
	'alt_titles',
	'description',
	'status',
	'title_set_at',
	'names_set_at',
	'description_set_at',
	'status_set_at',
	'source_title',
	'source_description',
	'source_status',
	'seen_title',
	'seen_description',
	'seen_status',
	'names_old',
	'names_removed'
] as const;

type FactRow = Record<(typeof FACT_COLUMNS)[number], string | number | null>;

const list = (raw: unknown): unknown[] => {
	try {
		const v: unknown = JSON.parse(String(raw ?? '[]'));
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
};
/** A column of names: anything that is not a list of strings is no names. */
export const namesIn = (raw: unknown): string[] =>
	list(raw).filter((x): x is string => typeof x === 'string');

const isOld = (x: unknown): x is OldName =>
	typeof x === 'object' &&
	x !== null &&
	typeof (x as OldName).name === 'string' &&
	typeof (x as OldName).at === 'number';

export function factsOfRow(row: Record<string, unknown>): SeriesFacts {
	const told = (at: string) =>
		Object.fromEntries(TOLD.map((f) => [f, row[`${at}_${f}`] ?? null])) as SeriesFacts['source'];
	const when = (f: string) => (row[`${f}_set_at`] ?? null) as number | null;
	const names = namesIn(row.alt_titles);
	return {
		title: String(row.title ?? ''),
		names,
		description: String(row.description ?? ''),
		status: String(row.status ?? ''),
		set: {
			title: when('title'),
			names: when('names'),
			description: when('description'),
			status: when('status')
		},
		source: told('source'),
		seen: told('seen'),
		old: list(row.names_old)
			.filter(isOld)
			.filter((o) => names.includes(o.name)),
		removed: namesIn(row.names_removed)
	};
}

export function rowOfFacts(k: SeriesFacts): FactRow {
	return {
		title: k.title,
		alt_titles: JSON.stringify(k.names),
		description: k.description,
		status: k.status,
		title_set_at: k.set.title,
		names_set_at: k.set.names,
		description_set_at: k.set.description,
		status_set_at: k.set.status,
		source_title: k.source.title,
		source_description: k.source.description,
		source_status: k.source.status,
		seen_title: k.seen.title,
		seen_description: k.seen.description,
		seen_status: k.seen.status,
		names_old: JSON.stringify(k.old),
		names_removed: JSON.stringify(k.removed)
	};
}

/** The marks of a row stored before they were kept (a merge's journal): its renames', as migration 92 reads them. */
export function marksOfOldRow(row: Record<string, unknown>): Partial<FactRow> {
	if ('title_set_at' in row) return {};
	const k = unmarked(String(row.title ?? ''), namesIn(row.alt_titles));
	const marks: Partial<FactRow> = rowOfFacts({
		...k,
		description: '',
		status: ''
	});
	for (const c of ['title', 'alt_titles', 'description', 'status'] as const) delete marks[c];
	return marks;
}

export function readFacts(seriesId: number, db: Database.Database = getDb()): SeriesFacts | null {
	const row = db
		.prepare(`SELECT ${FACT_COLUMNS.join(', ')} FROM series WHERE id = ?`)
		.get(seriesId) as FactRow | undefined;
	return row ? factsOfRow(row) : null;
}

export function writeFacts(seriesId: number, k: SeriesFacts, db: Database.Database = getDb()) {
	db.prepare(
		`UPDATE series SET ${FACT_COLUMNS.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`
	).run({ ...rowOfFacts(k), id: seriesId });
}

/** The facts as `rule` makes them, written when they differ. In the caller's transaction, or in its own. */
function change(
	seriesId: number,
	rule: (k: SeriesFacts) => SeriesFacts,
	db: Database.Database
): boolean {
	const was = readFacts(seriesId, db);
	if (!was) return false;
	const now = rule(was);
	if (JSON.stringify(now) === JSON.stringify(was)) return false;
	writeFacts(seriesId, now, db);
	return true;
}

// ---- who writes them -----------------------------------------------------------------

/** Whether it was made by GROUP AS ONE SHOW. A season that only moved has a row with no title. */
const isShow = (seriesId: number, db: Database.Database): boolean =>
	(
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM series_season_facts WHERE series_id = ? AND source_title != ''`
			)
			.get(seriesId) as { n: number }
	).n > 1;

/**
 * What a source answered about a series (doc/SERIES.md, "Who speaks for the
 * source"): a manga source's details, a plugin's novel, an anime's, or a backup
 * of another app. `key` is the one that was asked. Only the key the series
 * itself holds now speaks for it: not a season's, not a grouped book's, and not
 * one the series left, whatever was asked before it moved. A show's is its first
 * season's, which never names the show.
 */
export function sourceSays(
	seriesId: number,
	key: string,
	words: Words,
	now: number,
	db: Database.Database = getDb()
): boolean {
	const own = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(seriesId) as
		{ origin_key: string | null } | undefined;
	if (!own || own.origin_key === null || own.origin_key !== key) return false;
	return change(seriesId, (k) => follow(k, words, now, { show: isShow(seriesId, db) }), db);
}

/**
 * A backup's words. A backup in the library's folder is read again at every
 * RESCAN, and what it says is as old as it is: its words count only when they
 * are not the ones a backup said last, or each RESCAN would take back what the
 * source has said since. One that also holds the series by a key it left says
 * nothing by that one, and what it said last stays what the series' own key said.
 */
export function backupSays(
	seriesId: number,
	key: string,
	words: Words,
	now: number,
	db: Database.Database = getDb()
): void {
	const said = JSON.stringify(TOLD.map((f) => words[f] ?? ''));
	const row = db
		.prepare(`SELECT origin_key, backup_said FROM series WHERE id = ?`)
		.get(seriesId) as { origin_key: string | null; backup_said: string | null } | undefined;
	if (!row || row.origin_key !== key || row.backup_said === said) return;
	db.prepare(`UPDATE series SET backup_said = ? WHERE id = ?`).run(said, seriesId);
	sourceSays(seriesId, key, words, now, db);
}

/** The series has another source (MOVE, MOVE BACK): see `leaveSource`. A backup of the new one is heard afresh. */
export function movedSource(
	seriesId: number,
	now: number,
	db: Database.Database = getDb(),
	keepTitle = true
): void {
	change(seriesId, (k) => leaveSource(k, now, keepTitle), db);
	db.prepare(`UPDATE series SET backup_said = NULL WHERE id = ?`).run(seriesId);
}

/** A title the reader gave a show as they grouped it. */
export const namedHere = (
	seriesId: number,
	title: string,
	now: number,
	db: Database.Database = getDb()
) => change(seriesId, (k) => nameHere(k, title, now), db);

/** What the reader set on a series about to go, onto the one it is folded into. */
export function carryFacts(db: Database.Database, from: number, into: number): void {
	const theirs = readFacts(from, db);
	if (theirs) change(into, (k) => carry(theirs, k), db);
}

// ---- the page's save and its UNDO ------------------------------------------------------

/**
 * Writes a save's covers, or an UNDO's. A single's one book wears what its
 * series does, so a choice goes to both, and each UNDO carries what the book had.
 */
function writeCovers(seriesId: number, covers: CoverUndo[], db: Database.Database): void {
	const book = singleBook(seriesId, db);
	for (const u of covers) {
		writeChoice(seriesId, u.of, u.now, db);
		if (u.of !== null || book === null) continue;
		const had = readChoice(seriesId, book, db)!;
		u.book = { entry: book, was: had };
		// Its own pages alone are a book's to wear.
		const fits = u.now.picture !== '' || !isChosen(u.now) || u.now.entry === book;
		writeChoice(seriesId, book, fits ? u.now : { ...AUTOMATIC, at: u.now.at }, db);
	}
}

function unwriteCovers(seriesId: number, covers: CoverUndo[], db: Database.Database): void {
	for (const u of covers) {
		writeChoice(seriesId, u.of, u.was, db);
		const book = u.book && readChoice(seriesId, u.book.entry, db);
		if (u.book && book && book.at === u.now.at) writeChoice(seriesId, u.book.entry, u.book.was, db);
	}
}

/**
 * One SAVE, all or nothing. Null when there is no such series for this viewer.
 * The thumbnails are the caller's to make once this has answered: the choice is
 * kept whatever becomes of them.
 */
export function saveSeries(
	seriesId: number,
	edit: SeriesEdit,
	reveal: boolean,
	now = Date.now(),
	db: Database.Database = getDb()
): Saved | null {
	let owner: Owner | null = null;
	const saved = db
		.transaction((): Saved | null => {
			owner = seriesOwner(seriesId, reveal, db);
			const was = owner ? readFacts(seriesId, db) : null;
			if (!owner || !was) return null;
			// What a picture was is the server's word, from when it was brought or last saved.
			const cover = edit.cover?.map((c) => ({
				...c,
				to: { ...c.to, from: c.to.picture === '' ? '' : fromOf(owner!, c.of, c.to.picture, db) }
			}));
			// A picture is taken by its name, which opens no other series' and no file but a kept one.
			const unfit = (edit.cover ?? []).some(
				({ to }) =>
					(to.picture !== '' && !mayUse(owner!, to.picture, db)) ||
					(to.entry !== null && !hasPage(seriesId, to.entry, to.page!, db))
			);
			if (unfit) return { kind: 'refused', refusals: [{ fact: 'cover', why: 'picture' }] };
			const saved = save(was, cover ? { ...edit, cover } : edit, seriesId, now, (of) =>
				readChoice(seriesId, of, db)
			);
			if (saved.kind === 'saved') {
				writeFacts(seriesId, saved.facts, db);
				writeCovers(seriesId, saved.undo.cover ?? [], db);
			}
			return saved;
		})
		.immediate();
	if (owner && saved?.kind === 'saved') holdPictures(owner, saved.undo.cover ?? []);
	return saved;
}

const fromOf = (o: Owner, of: CoverOf, picture: string, db: Database.Database): string => {
	const now = readChoice(o.id, of, db);
	return broughtFrom(o, picture) ?? (now?.picture === picture ? now.from : '');
};

/**
 * Whether this is a page of one of the series' own entries. A chapter read
 * online has no count until it is here, and is believed.
 */
const hasPage = (seriesId: number, entry: number, page: number, db: Database.Database): boolean => {
	const e = db
		.prepare(
			`SELECT page_count AS n, available AS here FROM entries WHERE id = ? AND series_id = ? AND shadowed = 0`
		)
		.get(entry, seriesId) as { n: number; here: number } | undefined;
	return !!e && (page < e.n || (e.n === 0 && e.here === 0));
};

/** UNDO of one save. The facts are a claim the caller has read (posted-facts.ts); null as `saveSeries`. */
export function undoSave(
	undo: SeriesUndo,
	reveal: boolean,
	db: Database.Database = getDb()
): PutBack | null {
	const id = undo.seriesId;
	let owner: Owner | null = null;
	const out = db
		.transaction((): PutBack | null => {
			owner = seriesOwner(id, reveal, db);
			const was = owner ? readFacts(id, db) : null;
			if (!owner || !was) return null;
			const out = putBack(
				was,
				undo,
				(of) => readChoice(id, of, db),
				(picture) => mayUse(owner!, picture, db)
			);
			if (!out.already) {
				writeFacts(id, out.facts, db);
				unwriteCovers(id, out.covers, db);
			}
			return out;
		})
		.immediate();
	if (owner && out) holdPictures(owner, out.covers);
	return out;
}
