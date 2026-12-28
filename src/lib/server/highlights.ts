import type Database from 'better-sqlite3';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { getDb } from './db.ts';
import { highlightsArea } from './data-dirs.ts';
import { isUnder } from './paths.ts';
import { dirname, join } from './fspath.ts';
import { sidecarsOf } from '../library/anime-files.ts';
import { langCode } from '../library/streams.ts';
import { COLOURS, isLost, type Colour, type Highlight } from '../library/highlights.ts';

/**
 * Highlights' store (doc/HIGHLIGHTS.md). The record is migration 72's table, and
 * its life (a delete marks ORPHAN, a re-add re-resolves, a key follows its
 * series, hidden follows the series while it exists) is the migration's triggers,
 * so every path that deletes or re-adds reaches it without calling anything here.
 * This is what the screens read and the few writes the user makes: the note, the
 * colour, DELETE and its UNDO.
 *
 * Hidden means hidden, by the stored flag: it is copied from the
 * series when a highlight is made and kept after the series is gone, so a
 * deleted hidden series' highlights stay hidden. Every list, count, disk
 * line and export here filters on it in SQL, never in the page.
 *
 * Nothing here makes a highlight: the image reader keeps a page
 * (`./highlights/pages.ts`) and the text reader's HIGHLIGHT a quote
 * (`./highlights/quotes.ts`); the player's MARK IN and KEEP are not built.
 */

type Row = {
	id: number;
	kind: Highlight['kind'];
	series_id: number | null;
	entry_id: number | null;
	number: number | null;
	season: number | null;
	block: number | null;
	block_offset: number | null;
	end_block: number | null;
	end_offset: number | null;
	page: number | null;
	page_end: number | null;
	clip_in: number | null;
	clip_out: number | null;
	series_title: string;
	live_title: string | null;
	series_kind: string;
	entry_label: string;
	entry_title: string;
	volume: string;
	quote: string;
	paragraph: string;
	context: string;
	colour: Colour | null;
	note: string;
	made_at: number;
	hidden: number;
	copy_path: string;
	still_path: string;
	copy_bytes: number;
	copy_width: number | null;
	copy_height: number | null;
	quality: string;
	tracks: string;
	track: string | null;
	state: Highlight['state'];
	orphaned_at: number | null;
};

const COLUMNS = `h.id, h.kind, h.series_id, h.entry_id, h.number, h.season, h.block, h.block_offset,
	h.end_block, h.end_offset, h.page, h.page_end, h.clip_in, h.clip_out, h.series_title,
	s.title AS live_title, h.series_kind, h.entry_label, h.entry_title, h.volume, h.quote, h.paragraph,
	h.context, h.colour, h.note, h.made_at, h.hidden, h.copy_path, h.still_path, h.copy_bytes,
	h.copy_width, h.copy_height, h.quality, h.tracks, h.track, h.state, h.orphaned_at`;

/** The live series' name while it is there (a rename shows), the snapshot's once it's gone. */
const FROM = `FROM highlights h LEFT JOIN series s ON s.id = h.series_id`;

/** Not the user's own deleted ones, and not a hidden series' unless revealed. */
const shown = (reveal: boolean) =>
	reveal ? `h.deleted_at IS NULL` : `h.deleted_at IS NULL AND h.hidden = 0`;

function tracksOf(json: string): string[] {
	try {
		const v = JSON.parse(json) as unknown;
		return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
	} catch {
		return [];
	}
}

export function toHighlight(r: Row): Highlight {
	return {
		id: r.id,
		kind: r.kind,
		seriesId: r.series_id,
		entryId: r.entry_id,
		number: r.number,
		season: r.season,
		block: r.block,
		offset: r.block_offset,
		endBlock: r.end_block,
		endOffset: r.end_offset,
		page: r.page,
		pageEnd: r.page_end,
		clipIn: r.clip_in,
		clipOut: r.clip_out,
		seriesTitle: r.live_title ?? r.series_title,
		seriesKind: r.series_kind,
		entryLabel: r.entry_label,
		entryTitle: r.entry_title,
		volume: r.volume,
		quote: r.quote,
		paragraph: r.paragraph,
		context: r.context,
		colour: r.colour,
		note: r.note,
		madeAt: r.made_at,
		hidden: r.hidden === 1,
		copyPath: r.copy_path,
		stillPath: r.still_path,
		copyBytes: r.copy_bytes,
		width: r.copy_width,
		height: r.copy_height,
		quality: r.quality,
		tracks: tracksOf(r.tracks),
		track: r.track,
		state: r.state,
		orphanedAt: r.orphaned_at
	};
}

/** Every highlight the viewer may see, newest first. */
export function listHighlights(reveal: boolean, db: Database.Database = getDb()): Highlight[] {
	purgeDeleted(Date.now(), db);
	return (
		db
			.prepare(
				`SELECT ${COLUMNS} ${FROM} WHERE ${shown(reveal)} ORDER BY h.made_at DESC, h.id DESC`
			)
			.all() as Row[]
	).map(toHighlight);
}

/** A series' highlights, for its row and `/highlights?series=` (in reading order there). */
export function seriesHighlights(
	seriesId: number,
	reveal: boolean,
	db: Database.Database = getDb()
): Highlight[] {
	return (
		db
			.prepare(`SELECT ${COLUMNS} ${FROM} WHERE h.series_id = ? AND ${shown(reveal)}`)
			.all(seriesId) as Row[]
	).map(toHighlight);
}

export function getHighlight(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): Highlight | null {
	const r = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE h.id = ? AND ${shown(reveal)}`).get(id) as
		Row | undefined;
	return r ? toHighlight(r) : null;
}

/** The sidebar's and MORE's count: absent at zero, a hidden series' not counted. */
export function highlightCount(reveal: boolean, db: Database.Database = getDb()): number {
	return (
		db.prepare(`SELECT COUNT(*) AS n FROM highlights h WHERE ${shown(reveal)}`).get() as {
			n: number;
		}
	).n;
}

/** The disk line: what pages and clips keep on the server, of what shows. */
export function diskUse(
	reveal: boolean,
	db: Database.Database = getDb()
): { pages: number; clips: number } {
	const rows = db
		.prepare(
			`SELECT h.kind, COALESCE(SUM(h.copy_bytes), 0) AS bytes FROM highlights h
			WHERE ${shown(reveal)} GROUP BY h.kind`
		)
		.all() as { kind: Highlight['kind']; bytes: number }[];
	const of = (k: Highlight['kind']) => rows.find((r) => r.kind === k)?.bytes ?? 0;
	return { pages: of('page'), clips: of('clip') };
}

export class HighlightError extends Error {}

function mustSee(id: number, reveal: boolean, db: Database.Database): void {
	if (!getHighlight(id, reveal, db)) throw new HighlightError('no such highlight');
}

/** The note: a few lines of plain text, the one thing besides the colour a highlight changes. */
export function setNote(
	id: number,
	note: string,
	reveal: boolean,
	db: Database.Database = getDb()
): void {
	mustSee(id, reveal, db);
	db.prepare(`UPDATE highlights SET note = ? WHERE id = ?`).run(note.trim().slice(0, 4000), id);
}

/** A quote's colour; a page and a clip have none. */
export function setColour(
	id: number,
	colour: string,
	reveal: boolean,
	db: Database.Database = getDb()
): void {
	if (!(COLOURS as readonly string[]).includes(colour)) throw new HighlightError('no such colour');
	mustSee(id, reveal, db);
	const changed = db
		.prepare(`UPDATE highlights SET colour = ? WHERE id = ? AND kind = 'quote'`)
		.run(colour, id).changes;
	if (changed === 0) throw new HighlightError('only a quote has a colour');
}

/** How long a deleted highlight waits for UNDO before its row and copy go. */
export const UNDO_MS = 10 * 60_000;

/** DELETE, at once, with the band's UNDO (Main 02): the row is set aside, not yet gone. */
export function deleteHighlight(
	id: number,
	reveal: boolean,
	now = Date.now(),
	db: Database.Database = getDb()
): void {
	mustSee(id, reveal, db);
	db.prepare(`UPDATE highlights SET deleted_at = ? WHERE id = ?`).run(now, id);
}

/**
 * UNDO of a DELETE: the row brought back, while it is still set aside. Given
 * [now], only inside its window, whose edge is `purgeDeleted`'s (a row
 * deleted exactly `UNDO_MS` ago still comes back): a tab that slept through
 * its band's end then hears that the highlight has gone, rather than bringing
 * back a row the next keep or listing would have purged. Without [now] the
 * window is not checked.
 */
export function undoDeleteHighlight(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb(),
	now?: number
): boolean {
	return (
		db
			.prepare(
				`UPDATE highlights SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL
				${reveal ? '' : 'AND hidden = 0'} ${now === undefined ? '' : 'AND deleted_at >= ?'}`
			)
			.run(...(now === undefined ? [id] : [id, now - UNDO_MS])).changes === 1
	);
}

/** A copy's file, inside the highlights folder only; '' when it has none. */
export function copyFile(relative: string, area = highlightsArea()): string {
	if (relative === '') return '';
	const abs = join(area.root, relative);
	return isUnder(abs, area.root) && abs !== area.root ? abs : '';
}

/**
 * A clip's copy's subtitle sidecars among [names], its folder's: a tab's clip
 * keeps its subtitles beside its copy, named from it (`subtitleSidecar`, the
 * clip lane's `writeRow`), so they are found by that name and nothing else,
 * in the order they were kept (`sidecarsOf`: by number, then by language).
 * Only a clip's MKV has any. [names] is the folder's listing, or a `Folder` of
 * it for a caller that asks of many copies with one listing.
 */
export function clipSidecars(
	copy: string,
	names: readonly string[] | Folder
): { name: string; lang: string; k: number }[] {
	if (!/\.mkv$/i.test(copy)) return [];
	const stem = (copy.split('/').pop() ?? copy).replace(/\.mkv$/i, '');
	const among = names instanceof Map ? (names.get(firstPart(stem)) ?? []) : names;
	// `<stem>.<lang>.vtt` is the first of its language, `<stem>.<lang>.<k>.vtt` the kth.
	return sidecarsOf(copy, [...among]).map((s) => ({
		...s,
		k: Number(s.name.slice(stem.length + s.lang.length + 2, -4) || 1)
	}));
}

/** A folder's names by what comes before their first dot: where a copy's sidecars are among them. */
export type Folder = ReadonlyMap<string, readonly string[]>;
const firstPart = (name: string) => name.split('.')[0];
export function folderOf(names: Iterable<string>): Folder {
	const out = new Map<string, string[]>();
	for (const name of names) {
		const key = firstPart(name);
		const list = out.get(key);
		if (list) list.push(name);
		else out.set(key, [name]);
	}
	return out;
}

/** The sidecars beside a clip's copy on disk, as files, in the order kept; none when its folder won't read. */
export function sidecarFiles(copy: string): { path: string; lang: string }[] {
	if (!copy) return [];
	let names: string[];
	try {
		names = readdirSync(dirname(copy));
	} catch {
		return [];
	}
	return clipSidecars(copy, names).map((s) => ({
		path: join(dirname(copy), s.name),
		lang: s.lang
	}));
}

/**
 * A subtitle's label as /highlights prints tracks: the language's code as the
 * player names it (`langCode`: `en` and `English` are EN), `EN-2` for a second.
 */
export function subtitleLabels(langs: readonly string[]): string[] {
	const seen = new Map<string, number>();
	return langs.map((lang) => {
		const code = langCode(lang);
		const k = (seen.get(code) ?? 0) + 1;
		seen.set(code, k);
		return k > 1 ? `${code}-${k}` : code;
	});
}

/**
 * The open clip's subtitles for `/highlights`' `<track>`s, read from its folder,
 * never from a column, so a clip made before they were listed and one a
 * library file brought in play theirs too. `lang` is the code a `<track>`'s
 * `srclang` takes. The default is the first of the language that showed at
 * KEEP (`track`, the sidecar's own language); a clip with none stored has none.
 */
export function clipSubtitles(
	h: Pick<Highlight, 'kind' | 'copyPath' | 'track'>
): { n: number; lang: string; label: string; default: boolean }[] {
	if (h.kind !== 'clip') return [];
	const files = sidecarFiles(copyFile(h.copyPath));
	const labels = subtitleLabels(files.map((f) => f.lang));
	const shown = h.track?.toLowerCase() ?? null;
	const at = shown === null ? -1 : files.findIndex((f) => f.lang.toLowerCase() === shown);
	return files.map((f, n) => ({
		n,
		lang: langCode(f.lang).toLowerCase(),
		label: labels[n],
		default: n === at
	}));
}

/**
 * The rows, gone, in the caller's transaction (or its own); their copies'
 * files (a clip's subtitle sidecars with it) are returned for `unlinkCopies`, which the caller runs only once that
 * transaction has committed. Unlinking inside it would lose the copy of a row
 * a later statement's failure rolls back (DELETE's and a book's delete).
 */
export function removeHighlightRows(
	ids: number[],
	db: Database.Database = getDb()
): { gone: number; files: string[] } {
	const out = { gone: 0, files: [] as string[] };
	if (ids.length === 0) return out;
	const area = highlightsArea();
	const get = db.prepare(`SELECT copy_path, still_path FROM highlights WHERE id = ?`);
	const del = db.prepare(`DELETE FROM highlights WHERE id = ?`);
	// A tab's clip keeps its subtitles beside its copy, named from it (`clipSidecars`):
	// each folder read once for every row.
	const folders = new Map<string, Folder>();
	const beside = (copy: string) => {
		const dir = dirname(copy);
		let names = folders.get(dir);
		if (!names) {
			try {
				names = folderOf(readdirSync(dir));
			} catch {
				names = folderOf([]);
			}
			folders.set(dir, names);
		}
		return clipSidecars(copy, names).map((s) => join(dir, s.name));
	};
	db.transaction(() => {
		for (const id of ids) {
			const r = get.get(id) as { copy_path: string; still_path: string } | undefined;
			if (!r) continue;
			for (const f of [r.copy_path, r.still_path]) {
				const abs = copyFile(f, area);
				if (abs) out.files.push(abs);
			}
			const copy = copyFile(r.copy_path, area);
			if (copy) out.files.push(...beside(copy));
			out.gone += del.run(id).changes;
		}
	}).immediate();
	return out;
}

/**
 * The copies of rows already gone. The rows go first: a copy left behind by a
 * failed unlink is litter, a row left pointing at a missing copy would be a
 * broken highlight.
 */
export function unlinkCopies(files: string[]): void {
	for (const f of files) if (existsSync(f)) rmSync(f, { force: true });
}

/** Rows and their copies, gone for good (DELETE THEM TOO, and the UNDO window's end). */
export function removeHighlights(ids: number[], db: Database.Database = getDb()): number {
	const { gone, files } = removeHighlightRows(ids, db);
	unlinkCopies(files);
	return gone;
}

/**
 * The deleted ones whose UNDO has passed. The pick and the delete are one
 * immediate transaction: a keep that revives a row clears its
 * `deleted_at`, and in another process it could otherwise land between the
 * two and have its live row and copy removed. The files go after the commit,
 * as `removeHighlightRows` asks.
 */
export function purgeDeleted(now = Date.now(), db: Database.Database = getDb()): number {
	const { gone, files } = db
		.transaction(() => {
			const ids = (
				db
					.prepare(`SELECT id FROM highlights WHERE deleted_at IS NOT NULL AND deleted_at < ?`)
					.all(now - UNDO_MS) as { id: number }[]
			).map((r) => r.id);
			return removeHighlightRows(ids, db);
		})
		.immediate();
	unlinkCopies(files);
	return gone;
}

/**
 * What DELETE's sheet says: how many highlights the series hold, and
 * in how many series. Only what the viewer can see is counted, as only a
 * series they can see can be deleted.
 */
export function heldBy(
	seriesIds: number[],
	reveal: boolean,
	db: Database.Database = getDb()
): { n: number; series: number; ids: number[] } {
	if (seriesIds.length === 0) return { n: 0, series: 0, ids: [] };
	const rows = db
		.prepare(
			`SELECT h.id, h.series_id FROM highlights h
			WHERE h.series_id IN (${seriesIds.map(() => '?').join(', ')}) AND ${shown(reveal)}`
		)
		.all(...seriesIds) as { id: number; series_id: number }[];
	return {
		n: rows.length,
		series: new Set(rows.map((r) => r.series_id)).size,
		ids: rows.map((r) => r.id)
	};
}

/** A book's or an entry's own, for its delete (`2 HIGHLIGHTS ARE KEPT`). */
export function heldByEntry(
	entryId: number,
	reveal: boolean,
	db: Database.Database = getDb()
): number[] {
	return (
		db
			.prepare(`SELECT h.id FROM highlights h WHERE h.entry_id = ? AND ${shown(reveal)}`)
			.all(entryId) as { id: number }[]
	).map((r) => r.id);
}

// ---- MOVE ---------------------------------------------------------------------------------

export type MoveHighlights = {
	follow: number;
	lose: number;
	/** The ones that don't simply follow, named under the summary. */
	named: { id: number; place: string; why: string }[];
};

/**
 * MOVE's line, from the same by-number map the move applies
 * (`buildMoveMap`, move.ts): a highlight on a matched entry follows it; one on
 * an entry the map keeps from the old source follows too (the entry stays,
 * with its file, so its way back still works) and is named; one on an entry
 * the move takes away (MOVE BACK's chapter with no file and no partner) loses
 * its way back, keeping its copy and note.
 */
export function moveHighlights(
	seriesId: number,
	plan: { matches: { entry: { id: number } }[]; kept: { id: number; label: string }[] },
	opts: { gone?: Set<number>; from: string; to: string },
	db: Database.Database = getDb()
): MoveHighlights {
	const rows = db
		.prepare(
			`SELECT h.id, h.entry_id, h.kind, h.page, h.clip_in, h.entry_label FROM highlights h
			WHERE h.series_id = ? AND h.deleted_at IS NULL AND h.entry_id IS NOT NULL`
		)
		.all(seriesId) as {
		id: number;
		entry_id: number;
		kind: Highlight['kind'];
		page: number | null;
		clip_in: number | null;
		entry_label: string;
	}[];
	const kept = new Map(plan.kept.map((e) => [e.id, e.label]));
	const out: MoveHighlights = { follow: 0, lose: 0, named: [] };
	for (const r of rows) {
		const label = (r.entry_label || kept.get(r.entry_id) || '').toUpperCase();
		const place = r.kind === 'page' && r.page !== null ? `${label} · P. ${r.page + 1}` : label;
		if (opts.gone?.has(r.entry_id)) {
			out.lose += 1;
			out.named.push({
				id: r.id,
				place,
				why: `NO ${label} ON ${opts.to.toUpperCase()} · ITS COPY STAYS`
			});
		} else {
			out.follow += 1;
			if (kept.has(r.entry_id))
				out.named.push({
					id: r.id,
					place,
					why: `NO ${label} ON ${opts.to.toUpperCase()} · KEPT FROM ${opts.from.toUpperCase()}`
				});
		}
	}
	return out;
}

/**
 * MOVE and MOVE BACK re-point by number (doc/HIGHLIGHTS.md, "A move"): an
 * entry the move adds back (MOVE BACK's chapters deleted while away, the old
 * source listing them again) takes the highlights its series lost by that
 * chapter's number and season. Called inside the move's own transaction with
 * the ids it inserted. A highlight on an entry the move keeps or matches
 * needs nothing: the entry is the same row, and its series' key follows by
 * migration 72's trigger.
 */
export function repointAdded(db: Database.Database, seriesId: number, added: number[]): number {
	let n = 0;
	const attach = db.prepare(
		`UPDATE highlights SET entry_id = ?, state = 'ok', rejoin = 0, orphaned_at = NULL
		WHERE series_id = ? AND entry_id IS NULL AND state = 'orphan_entry'
			AND number = (SELECT COALESCE(episode_number, position) FROM entries WHERE id = ?)
			AND season IS (SELECT season FROM entries WHERE id = ?)`
	);
	for (const id of added) n += attach.run(id, seriesId, id, id).changes;
	return n;
}

/** The highlights a move left on no entry: the count its band says. */
export const lostCount = (list: Highlight[]) => list.filter(isLost).length;
