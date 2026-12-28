import { getDb } from './db.ts';
import { RELINKED, SeasonUndoRefused } from './season-links.ts';
import { takesFiles } from './delete.ts';
import { HIDDEN_SQL } from './visibility.ts';
import {
	applyPending,
	goingCopies,
	isCarrying,
	openQueue,
	reviewQueue,
	settleWaiting,
	type Carried,
	type Decided,
	type Pair
} from './dupes.ts';
import {
	batchRefusal,
	leftOver,
	manyRows,
	type BatchRow,
	type ManyRow
} from '../library/dupes-many.ts';
import type { Copy } from '../library/dupes.ts';

/**
 * Duplicates, many at once (doc/DUPLICATE-BOOKS.md, "Many at once"): the list's
 * rows, a batch recorded with one UNDO, and its files moved as a job.
 *
 * A batch is ordinary KEEP decisions that share a number (`dupe_decisions.batch`),
 * so all that KEEP hands over, and all that can refuse it, is the review's own.
 */

/** A copy as the list draws it: what its cover and pages are asked for with, and what going frees. */
export type ManyCopy = Copy & {
	art: { id: number; bytes: number; pageCount: number; coverPage: number | null };
	/** Bytes that go with it; 0 for a file that stays where it is. */
	frees: number;
};

export type ManyList = {
	rows: ManyRow<ManyCopy>[];
	/** The pairs the list can't hold. */
	left: ReturnType<typeof leftOver>;
};

/** How many rows the list has: which door REVIEW → opens. */
export const manyCount = (pairs: Pair[]): number => manyRows(pairs).length;

export function manyList(reveal: boolean): ManyList {
	const pairs = openQueue(reveal);
	const rows = manyRows(pairs);
	const ids = rows.flatMap((r) => r.copies.map((c) => c.entryId));
	const withFiles = ids.length ? takesFiles(ids) : new Set<number>();
	const info = getDb().prepare(`SELECT bytes, page_count, cover_page FROM entries WHERE id = ?`);
	return {
		rows: rows.map((r) => ({
			...r,
			copies: r.copies.map((c) => {
				const e = info.get(c.entryId) as {
					bytes: number;
					page_count: number;
					cover_page: number | null;
				};
				return {
					...c,
					art: { id: c.entryId, bytes: e.bytes, pageCount: e.page_count, coverPage: e.cover_page },
					frees: withFiles.has(c.entryId) ? e.bytes : 0
				};
			})
		})),
		left: leftOver(pairs, rows)
	};
}

// ---- settling ---------------------------------------------------------------------------

/** A row that could not be recorded, by the copy it kept. */
export type RowRefused = { stay: number; reason: string };
export type Settled = Decided & { batch: number | null; rowsRefused: RowRefused[] };

/**
 * Record a batch: the rows the reader ticked, each with the copy that stays, and
 * never more than they saw. What was decided before is carried out first. A row the
 * library no longer has as it was is left out and answered; the others are recorded
 * together or not at all.
 */
export async function settleMany(
	rows: BatchRow[],
	reveal: boolean,
	now = Date.now()
): Promise<Settled> {
	const before = await settleWaiting();
	const db = getDb();
	const rowsRefused: RowRefused[] = [];
	const batch = db
		.transaction((): number | null => {
			// Read again after what waited: it may have taken a copy, or a series.
			const pairs = reviewQueue(reveal);
			const taken = goingCopies();
			const good: BatchRow[] = [];
			for (const r of rows) {
				const reason = batchRefusal(r, pairs, taken);
				if (reason) {
					rowsRefused.push({ stay: r.stay, reason });
					continue;
				}
				good.push(r);
				for (const id of [r.stay, ...r.goes]) taken.add(id);
			}
			if (!good.length) return null;
			// Past every number in use, the move's too: UNDO goes by it.
			const n =
				Math.max(
					db.prepare(`SELECT COALESCE(MAX(batch), 0) FROM dupe_decisions`).pluck().get() as number,
					...[...(move?.items.values() ?? [])].map((i) => i.batch ?? 0)
				) + 1;
			const put = db.prepare(
				`INSERT OR REPLACE INTO dupe_decisions (pair, decision, keep, moves, at, batch)
				VALUES (?, 'keep', ?, 0, ?, ?)`
			);
			for (const r of good)
				for (const go of r.goes)
					put.run([r.stay, go].sort((x, y) => x - y).join(','), r.stay, now, n);
			return n;
		})
		.immediate();
	return { ...before, batch, rowsRefused };
}

/**
 * What waits for its UNDO: a batch, or a decision of the one-pair review, and
 * its claim, the moment it was decided (`at`, one for every row of a batch),
 * which the UNDO posts back.
 */
export type WaitingNow = {
	batch: number | null;
	pair: string | null;
	at: number;
	books: number;
	copies: number;
};

/** The decisions that wait and haven't begun, as the band says them; null for none the viewer may see. */
export function waitingNow(reveal: boolean): WaitingNow | null {
	if (move && !move.finishedAt) return null;
	const rows = getDb()
		.prepare(
			`SELECT pair, decision, keep, batch, at FROM dupe_decisions WHERE applied_at IS NULL ORDER BY at, pair`
		)
		.all() as {
		pair: string;
		decision: string;
		keep: number | null;
		batch: number | null;
		at: number;
	}[];
	// One that failed waits to be tried again, and is no longer there to take back.
	const fresh = rows.filter((r) => move?.items.get(r.pair)?.state !== 'failed');
	const last = fresh.at(-1);
	if (!last) return null;
	const mine = fresh.filter((r) => r.batch === last.batch);
	if (!reveal && mine.some((r) => hiddenPair(r.pair))) return null;
	return {
		batch: last.batch,
		pair: last.batch === null ? last.pair : null,
		at: last.at,
		books: new Set(mine.map((r) => r.keep ?? r.pair)).size,
		copies: mine.filter((r) => r.decision === 'keep').length
	};
}

/**
 * One UNDO for all of a batch: all its decisions forgotten, or none once its files have begun to move.
 *
 * Only the batch `at` names (doc/UNDO.md): the moment `settleMany` wrote into
 * every row of it, which SETTLE's answer and the waiting band give the page.
 * A number is reused (the highest in use plus one), so after another tab's
 * UNDO a SETTLE again is the same number: that batch is refused
 * (`SeasonUndoRefused`, `RELINKED`) and waits. No batch is partial: its rows
 * go together, or wait together. Carried out, or nothing there (UNDO twice),
 * is nothing to take back (false); so is a claim of no moment, refused when a
 * batch waits under the number.
 */
export function undoBatch(batch: number, at: number | null): boolean {
	const begun = [...(move?.items.values() ?? [])];
	if (begun.some((i) => i.batch === batch && i.state !== 'refused')) return false;
	const db = getDb();
	return db.transaction((): boolean => {
		const gone =
			at !== null &&
			db
				.prepare(`DELETE FROM dupe_decisions WHERE batch = ? AND at = ? AND applied_at IS NULL`)
				.run(batch, at).changes > 0;
		if (gone) return true;
		const other = db
			.prepare(`SELECT 1 FROM dupe_decisions WHERE batch = ? AND at IS NOT ?`)
			.get(batch, at);
		if (other) throw new SeasonUndoRefused(RELINKED);
		return false;
	})();
}

// ---- the move ---------------------------------------------------------------------------

type Item = {
	pair: string;
	batch: number | null;
	/** The copy that stays, for the count of books, and its title, for a row that failed. */
	keep: number | null;
	title: string;
	hidden: boolean;
	/** A copy goes (KEEP), and the bytes its files take with it. */
	goes: boolean;
	bytes: number;
	state: 'waiting' | 'done' | 'refused' | 'failed';
	reason: string | null;
};
type Move = { items: Map<string, Item>; finishedAt: number | null; seen: boolean };

/** The move now, or the last one, until its end has been seen. Lost with the process: what waits is still recorded. */
let move: Move | null = null;

const hiddenPair = (pair: string): boolean => {
	const ids = pair.split(',').map(Number);
	const hidden = getDb()
		.prepare(
			`SELECT COUNT(*) FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE e.id IN (?, ?) AND ${HIDDEN_SQL}`
		)
		.pluck()
		.get(...ids) as number;
	return hidden > 0;
};

function itemsOf(): Item[] {
	const db = getDb();
	const rows = db
		.prepare(`SELECT pair, decision, keep, batch FROM dupe_decisions WHERE applied_at IS NULL`)
		.all() as { pair: string; decision: string; keep: number | null; batch: number | null }[];
	if (!rows.length) return [];
	const about = db.prepare(
		`SELECT s.title AS series, e.title, e.bytes,
			(SELECT COUNT(*) FROM entries x WHERE x.series_id = s.id AND x.shadowed = 0) AS books
		FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
	);
	const loserOf = (r: { pair: string; keep: number | null }) =>
		r.pair
			.split(',')
			.map(Number)
			.find((id) => id !== r.keep)!;
	const withFiles = takesFiles(rows.filter((r) => r.decision === 'keep').map(loserOf));
	return rows.map((r) => {
		const goes = r.decision === 'keep' && r.keep !== null;
		type About = { series: string; title: string; bytes: number; books: number } | undefined;
		const stays = about.get(r.keep ?? Number(r.pair.split(',')[0])) as About;
		const loser = goes ? (about.get(loserOf(r)) as About) : undefined;
		return {
			pair: r.pair,
			batch: r.batch,
			keep: r.keep,
			title: stays ? (stays.books > 1 && stays.title ? stays.title : stays.series) : '',
			hidden: hiddenPair(r.pair),
			goes,
			bytes: goes && loser && withFiles.has(loserOf(r)) ? loser.bytes : 0,
			state: 'waiting',
			reason: null
		};
	});
}

/** What failed in the last move, and waits to be tried again. */
export const movesFailed = (): Set<string> =>
	new Set([...(move?.items.values() ?? [])].filter((i) => i.state === 'failed').map((i) => i.pair));

/**
 * Start moving what waits, when it is many: a batch, or anything while a batch is
 * still moving. True when it is taken care of here, and nobody has to wait.
 */
export function moveInBackground(again = true): boolean {
	const running = !!move && !move.finishedAt;
	const leave = again ? new Set<string>() : movesFailed();
	// One being carried out by a screen that waits for it is that screen's to tell of.
	const items = itemsOf().filter(
		(i) => !leave.has(i.pair) && (move?.items.has(i.pair) || !isCarrying(i.pair))
	);
	if (!running && !items.some((i) => i.batch !== null)) return false;
	const news = items.filter((i) => move?.items.get(i.pair)?.state !== 'waiting');
	if (!news.length) return true;
	// Tried again, the ones that failed take their place in the same result: "2 are
	// still waiting" is of the batch they came from. Anything else begins a new one.
	const sameOnes = news.every((i) => move?.items.get(i.pair)?.state === 'failed');
	if (!move || (!running && !sameOnes)) move = { items: new Map(), finishedAt: null, seen: false };
	const mine = move;
	mine.finishedAt = null;
	for (const i of news) mine.items.set(i.pair, i);
	const end = () => {
		if ([...mine.items.values()].every((i) => i.state !== 'waiting')) mine.finishedAt = Date.now();
	};
	const each = (pair: string, how: Carried) => {
		const i = mine.items.get(pair);
		if (!i) return;
		i.state = 'applied' in how ? 'done' : 'refused' in how ? 'refused' : 'failed';
		i.reason = 'refused' in how ? how.refused : 'failed' in how ? how.failed : null;
	};
	void applyPending(Date.now(), each, leave)
		.catch((e: unknown) => {
			console.error('tsundoku: moving the settled duplicates failed:', e);
			for (const i of news)
				if (i.state === 'waiting') {
					i.state = 'failed';
					i.reason = e instanceof Error ? e.message : String(e);
				}
		})
		.finally(end);
	return true;
}

export type MoveNow = {
	running: boolean;
	/** Copies, and the bytes their files take. */
	total: number;
	done: number;
	gone: number;
	bytes: number;
	bytesDone: number;
	/** Books settled whole. */
	books: number;
	refused: { pair: string; title: string; reason: string }[];
	failed: { pair: string; title: string; reason: string }[];
};

/** The move as the bands say it, less what is hidden while reveal is off; null for none, or one whose end was seen. */
export function moveNow(reveal: boolean): MoveNow | null {
	if (!move || (move.finishedAt && move.seen)) return null;
	const items = [...move.items.values()].filter((i) => reveal || !i.hidden);
	const copies = items.filter((i) => i.goes);
	if (!copies.length) return null;
	const is = (state: Item['state']) => (i: Item) => i.state === state;
	const sum = (list: Item[]) => list.reduce((n, i) => n + i.bytes, 0);
	const said = (list: Item[]) =>
		list.map((i) => ({ pair: i.pair, title: i.title, reason: i.reason ?? '' }));
	const unsettled = new Set(items.filter((i) => i.state !== 'done').map((i) => i.keep));
	return {
		running: !move.finishedAt,
		total: copies.length,
		done: copies.filter((i) => i.state !== 'waiting').length,
		gone: copies.filter(is('done')).length,
		bytes: sum(copies),
		bytesDone: sum(copies.filter(is('done'))),
		books: new Set(copies.map((i) => i.keep).filter((k) => !unsettled.has(k))).size,
		refused: said(items.filter(is('refused'))),
		failed: said(items.filter(is('failed')))
	};
}

/** The end was seen: it is said once. What still waits stays waiting. */
export function moveSeen(): void {
	if (move?.finishedAt) move.seen = true;
}
