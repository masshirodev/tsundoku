import sharp from 'sharp';
import type Database from 'better-sqlite3';
import type { ReadStream } from 'node:fs';
import { getDb } from './db.ts';
import { RELINKED, SeasonUndoRefused } from './season-links.ts';
import { fillLanguages } from './gallery-language.ts';
import { VISIBLE_SQL } from './visibility.ts';
import { manifest, readPage } from './pages/index.ts';
import { EngineError } from './engine/client.ts';
import { readPageThumb, refreshCovers } from './covers.ts';
import { makeLine } from '../in-line.ts';
// Deleting and grouping are loaded only to carry a decision out: finding runs
// from a plain node script (scripts/dupes.ts), and they bring the app's
// Vite-only imports with them.
const deleting = () => import('./delete.ts');
const grouping = () => import('./books.ts');
import { sharedStart } from '../library/books.ts';
import { kindsGrouped } from '../library/kinds.ts';
import { serviceOfPath } from '../web/cloud/services.ts';
import { SAMPLE_PREFIX } from './pages/sample.ts';
import { baseToEdition, langCode, partOfBigger } from '../library/editions.ts';
import {
	candidatePairs,
	confidence,
	kindOf,
	matchPages,
	OWN_COVER_BITS,
	pairKey,
	sameBook,
	pick,
	type Confidence,
	type Copy,
	type PageRow,
	type PairKind,
	type Pick
} from '../library/dupes.ts';

/**
 * Duplicate books on the workstation (doc/DUPLICATE-BOOKS.md).
 *
 * - **Finding:** books whose cover hashes are close, Hentoid's or our own of the
 *   first page, become candidate pairs; each book in one gets its pages hashed
 *   here, and the pair's pages are lined up. `findDuplicates` does it after
 *   an import, and `yarn run dupes` by hand.
 * - **Deciding:** the review settles a pair at a time. A decision waits until
 *   the next one (or leaving the review), so UNDO only has to forget it;
 *   applying it is what deletes, groups or carries over. A decision the
 *   library's state can't carry out is dropped, so the pair comes back to the
 *   review undecided rather than being retried on every load; one that fails
 *   for any other reason stays waiting and is answered under `failed`, so a
 *   bug can never take the library's load down.
 */

type Row = {
	id: number;
	series_id: number;
	etitle: string;
	stitle: string;
	page_count: number;
	added_at: number;
	read_at: number | null;
	last_position: number | null;
	erating: number;
	efav: number;
	srating: number;
	sfav: number;
	hidden: number;
	books: number;
	position: number;
	work: string | null;
};

const TAG = (ns: string) => `COALESCE(
	(SELECT t.value FROM entry_tags et JOIN tags t ON t.id = et.tag_id
		WHERE et.entry_id = e.id AND t.namespace = '${ns}' AND t.value NOT IN ('translated', 'rewrite') LIMIT 1),
	(SELECT t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
		WHERE st.series_id = s.id AND t.namespace = '${ns}' AND t.value NOT IN ('translated', 'rewrite') LIMIT 1),
	'')`;

/** Everything the review shows of one book, from the database. `size` comes from the pair. */
function copyOf(entryId: number, size: [number, number] = [0, 0]): Copy | null {
	const db = getDb();
	const r = db
		.prepare(
			`SELECT e.id, e.series_id, e.title AS etitle, s.title AS stitle, e.page_count, e.added_at,
				e.read_at, e.last_position, e.rating AS erating, e.favourite AS efav,
				s.rating AS srating, s.favourite AS sfav, NOT ${VISIBLE_SQL} AS hidden, e.position,
				(SELECT COUNT(*) FROM entries x WHERE x.series_id = s.id AND x.shadowed = 0) AS books,
				(SELECT w.name FROM work_series ws JOIN works w ON w.id = ws.work_id WHERE ws.series_id = s.id) AS work,
				COALESCE(e.language, ${TAG('language')}) AS language, ${TAG('source')} AS site
			FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE e.id = ?`
		)
		.get(entryId) as (Row & { language: string; site: string }) | undefined;
	if (!r) return null;
	const single = r.books <= 1;
	const shelves = (
		db
			.prepare(
				`SELECT c.name FROM collection_series cs JOIN collections c ON c.id = cs.collection_id
				WHERE cs.series_id = ? ORDER BY c.position, c.name`
			)
			.all(r.series_id) as { name: string }[]
	).map((x) => x.name);
	return {
		entryId: r.id,
		seriesId: r.series_id,
		title: single ? r.stitle : r.etitle || r.stitle,
		site: r.site,
		language: r.language.toLowerCase(),
		pages: r.page_count,
		width: size[0],
		height: size[1],
		addedAt: r.added_at,
		rating: single ? r.srating : r.erating,
		favourite: !!(single ? r.sfav : r.efav),
		read: r.read_at !== null ? 'read' : r.last_position !== null ? r.last_position + 1 : null,
		shelves,
		series: single ? null : { id: r.series_id, title: r.stitle, position: r.position },
		work: r.work,
		hidden: !!r.hidden
	};
}

// ---- finding ----------------------------------------------------------------------------

async function bytesOf(body: Buffer | ReadStream): Promise<Buffer> {
	if (Buffer.isBuffer(body)) return body;
	const chunks: Buffer[] = [];
	for await (const c of body) chunks.push(c as Buffer);
	return Buffer.concat(chunks);
}

/**
 * A 64-bit difference hash of an image: its 9×8 grey thumbnail, a bit per
 * pair of neighbours (left brighter than right). Scans of one page, resized
 * or re-encoded, land a few bits apart.
 */
export async function imageHash(image: Buffer): Promise<string | null> {
	try {
		const px = await sharp(image, { failOn: 'none' })
			.grayscale()
			.resize(9, 8, { fit: 'fill' })
			.raw()
			.toBuffer();
		let hi = 0;
		let lo = 0;
		for (let y = 0; y < 8; y++)
			for (let x = 0; x < 8; x++) {
				const bit = px[y * 9 + x] > px[y * 9 + x + 1] ? 1 : 0;
				const i = y * 8 + x;
				if (i < 32) hi = (hi | (bit << (31 - i))) >>> 0;
				else lo = (lo | (bit << (63 - i))) >>> 0;
			}
		return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
	} catch {
		return null;
	}
}

/**
 * One page's hash, or null for a page that wouldn't read or draw: never a
 * failed scan. An engine that isn't answering does fail, or a book read online
 * would wait on it again for each of its pages.
 */
async function pageHash(entryId: number, index: number): Promise<string | null> {
	try {
		const page = await readPage(entryId, index, true);
		return page ? await imageHash(await bytesOf(page.body)) : null;
	} catch (e) {
		if (e instanceof EngineError) throw e;
		return null;
	}
}

/**
 * A book's pages' hashes, hashing the ones not stored yet. '' for a page that
 * wouldn't read, which is not stored, so it is tried again the next time: its
 * file may be back, or its folder allowed, by then. A '' stored before (the web
 * edition kept one for every page while its sharp could not hash) counts as not
 * stored.
 */
async function pageHashes(entryId: number): Promise<string[]> {
	const db = getDb();
	const m = await manifest(entryId, true);
	const count = m?.pages.length ?? 0;
	const have = new Map(
		(
			db.prepare(`SELECT page, hash FROM page_hashes WHERE entry_id = ?`).all(entryId) as {
				page: number;
				hash: string;
			}[]
		).map((r) => [r.page, r.hash])
	);
	const put = db.prepare(
		`INSERT OR REPLACE INTO page_hashes (entry_id, page, hash) VALUES (?, ?, ?)`
	);
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		let h = have.get(i) ?? '';
		if (!h) {
			h = (await pageHash(entryId, i)) ?? '';
			if (h) put.run(entryId, i, h);
		}
		out.push(h);
	}
	return out;
}

/** Where the pass before stopped, so one that can't reach every book goes on from there. */
let coverFrom = 0;
/** The covers one pass hashes: about a minute of it. `yarn run dupes` says how many are left. */
const COVERS_PER_PASS = 1000;
const BOOK_KINDS = kindsGrouped('books')
	.map((k) => `'${k}'`)
	.join(', ');
/** The books compared: each shown as itself, with its file here. */
const COMPARED = `s.kind IN (${BOOK_KINDS}) AND e.shadowed = 0 AND e.available = 1`;

/**
 * Our own hash of every book's cover, its first page, kept where a pair's pages are
 * (`page_hashes`, page 0): Hentoid's books too, whose own hash is another algorithm's,
 * so that like is compared with like. One at a time, up to `limit`, giving way to
 * whatever else asks between two books, and going on at the next pass after the last
 * one tried. Never a book read online or kept in cloud storage, whose page would be a
 * download, nor the seed's, whose pages are drawn. Returns how many are left.
 */
async function hashCovers(limit: number): Promise<number> {
	const db = getDb();
	const due = (
		db
			.prepare(
				`SELECT e.id, s.path FROM entries e JOIN series s ON s.id = e.series_id
				WHERE ${COMPARED} AND s.path != '' AND NOT EXISTS (
					SELECT 1 FROM page_hashes h WHERE h.entry_id = e.id AND h.page = 0 AND h.hash != '')
				ORDER BY e.id <= ?, e.id`
			)
			.all(coverFrom) as { id: number; path: string }[]
	).filter((r) => serviceOfPath(r.path) === null && !r.path.startsWith(SAMPLE_PREFIX));
	const put = db.prepare(
		`INSERT OR REPLACE INTO page_hashes (entry_id, page, hash)
		SELECT id, 0, ? FROM entries WHERE id = ?`
	);
	let left = due.length;
	for (const { id } of due.slice(0, limit)) {
		const h = await pageHash(id, 0);
		// Deleted while it was read: nothing to keep it for.
		if (h) left -= put.run(h, id).changes;
		coverFrom = id;
		await new Promise((resolve) => setImmediate(resolve));
	}
	return left;
}

/** A typical page's size: the median of the manifest's. */
async function pageSize(entryId: number): Promise<[number, number]> {
	const m = await manifest(entryId, true);
	const pages = (m?.pages ?? []).filter((p) => p.w > 0 && p.h > 0);
	if (!pages.length) return [0, 0];
	const mid = [...pages].sort((x, y) => x.w * x.h - y.w * y.h)[Math.floor(pages.length / 2)];
	return [mid.w, mid.h];
}

type Stored = { rows: PageRow[]; sizes: Record<number, [number, number]> };

/**
 * Find the pairs (doc/DUPLICATE-BOOKS.md, "Finding"): covers alike by Hentoid's
 * hash, where both books have one, or by our own (`hashCovers`), then each new pair's
 * pages. Pairs no longer close, or settled, go. Logs counts only. `covers` is how many
 * are hashed at most.
 */
export async function findDuplicates(
	o: { now?: number; log?: (line: string) => void; covers?: number } = {}
): Promise<{ pairs: number; hashed: number }> {
	const db = getDb();
	const log = o.log ?? (() => {});
	// Before the pairs: two languages are a fold, and a book that says none reads as a copy.
	const filled = fillLanguages(o.now);
	if (filled) log(`dupes: ${filled} books given their gallery's language`);
	const left = await hashCovers(o.covers ?? COVERS_PER_PASS);
	if (left) log(`dupes: ${left} covers not hashed yet`);
	const hashesOf = (hash: string, join = '') =>
		(
			db
				.prepare(
					`SELECT e.id AS entryId, e.series_id AS seriesId, ${hash} AS hash
					FROM entries e JOIN series s ON s.id = e.series_id ${join}
					WHERE ${COMPARED} AND ${hash} IS NOT NULL`
				)
				.all() as { entryId: number; seriesId: number; hash: string }[]
		).map((b) => ({ ...b, hash: b.hash.toLowerCase() }));
	const hentoid = hashesOf('e.cover_phash');
	const own = hashesOf('h.hash', 'JOIN page_hashes h ON h.entry_id = e.id AND h.page = 0');
	const settled = new Set(
		(db.prepare(`SELECT pair FROM dupe_decisions`).all() as { pair: string }[]).map((r) => r.pair)
	);
	const found = candidatePairs(hentoid, settled);
	// Found both ways is one pair, once.
	const met = new Set(found.map((p) => pairKey(p.a, p.b)));
	found.push(
		...candidatePairs(own, settled, OWN_COVER_BITS).filter((p) => !met.has(pairKey(p.a, p.b)))
	);
	const books = new Set([...hentoid, ...own].map((b) => b.entryId)).size;
	log(`dupes: ${found.length} pairs from ${books} books`);
	const known = new Set(
		(db.prepare(`SELECT a, b FROM dupe_pairs`).all() as { a: number; b: number }[]).map((r) =>
			pairKey(r.a, r.b)
		)
	);
	const keep = new Set(found.map((p) => pairKey(p.a, p.b)));
	// A pair the reader asked for (FOLD AS LANGUAGES, bits -1) stays until it's settled.
	for (const r of db.prepare(`SELECT a, b FROM dupe_pairs WHERE bits >= 0`).all() as {
		a: number;
		b: number;
	}[])
		if (!keep.has(pairKey(r.a, r.b)))
			db.prepare(`DELETE FROM dupe_pairs WHERE a = ? AND b = ?`).run(r.a, r.b);
	let hashed = 0;
	const put = db.prepare(
		`INSERT OR REPLACE INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, ?, ?, ?)`
	);
	for (const p of found) {
		// Pages already hashed are read back, not hashed again: lining them up
		// again is cheap, and follows any change in how pages are matched.
		const fresh = !known.has(pairKey(p.a, p.b));
		const [ha, hb] = [await pageHashes(p.a), await pageHashes(p.b)];

		if (fresh) hashed += 2;
		const rows = matchPages(ha, hb);
		// The review shows every page of both: made now, not while the reader
		// waits -- for pairs it will show, not covers merely alike.
		if (sameBook(rows, ha.length, hb.length))
			for (const [id, n] of [
				[p.a, ha.length],
				[p.b, hb.length]
			] as const)
				for (let i = 0; i < n; i++) await readPageThumb(id, i, true);
		const stored: Stored = {
			rows,
			sizes: { [p.a]: await pageSize(p.a), [p.b]: await pageSize(p.b) }
		};
		put.run(
			p.a,
			p.b,
			p.bits,
			JSON.stringify(stored),
			fresh
				? (o.now ?? Date.now())
				: (
						db.prepare(`SELECT found_at FROM dupe_pairs WHERE a = ? AND b = ?`).get(p.a, p.b) as {
							found_at: number;
						}
					).found_at
		);
	}
	log(`dupes: ${hashed} books' pages hashed`);
	return { pairs: found.length, hashed };
}

/**
 * FOLD AS LANGUAGES, from the library's selection (doc/EDITIONS.md): books
 * the covers didn't pair, offered to the review as if they had. Their pages
 * are hashed and lined up with the first's; a pair already settled is asked
 * again, since the reader asked. Stored with bits -1: first in the review, and
 * kept by the next import's pass, which drops pairs the covers no longer make.
 * Returns the first pair's key, or null when
 * the pages don't match (they aren't one book).
 */
export async function offerFold(entryIds: number[], now = Date.now()): Promise<string | null> {
	const db = getDb();
	const [first, ...rest] = entryIds;
	let key: string | null = null;
	for (const other of rest) {
		const [a, b] = first < other ? [first, other] : [other, first];
		const [ha, hb] = [await pageHashes(a), await pageHashes(b)];
		const rows = matchPages(ha, hb);
		if (!sameBook(rows, ha.length, hb.length)) continue;
		for (const [id, n] of [
			[a, ha.length],
			[b, hb.length]
		] as const)
			for (let i = 0; i < n; i++) await readPageThumb(id, i, true);
		const stored: Stored = { rows, sizes: { [a]: await pageSize(a), [b]: await pageSize(b) } };
		db.prepare(
			`INSERT OR REPLACE INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, -1, ?, ?)`
		).run(a, b, JSON.stringify(stored), now);
		db.prepare(`DELETE FROM dupe_decisions WHERE pair = ?`).run(pairKey(a, b));
		key ??= pairKey(a, b);
	}
	return key;
}

// ---- the review -------------------------------------------------------------------------

export type Pair = {
	key: string;
	kind: PairKind;
	conf: Confidence;
	a: Copy;
	b: Copy;
	rows: PageRow[];
	/** The pick, for a duplicate; null for a fold, where nothing goes. */
	pick: Pick | null;
	bits: number;
	/**
	 * A fold where one side is a folded book already: its languages' codes
	 * ("EN · JA"), and the offer is ADD AS A THIRD LANGUAGE (Pair Review 3b).
	 */
	folded: { side: 'a' | 'b'; codes: string[] } | null;
	/** A fold that's part of a bigger book (3c): no FOLD, only KEEP APART or SKIP. */
	part: boolean;
};

/** A book's editions' languages, when it's folded: ["EN", "JA"]. */
function foldedCodes(entryId: number): string[] | null {
	const rows = getDb()
		.prepare(
			`SELECT language FROM entries WHERE (id = ? OR edition_of = ?) AND language IS NOT NULL ORDER BY edition_of IS NOT NULL, id`
		)
		.all(entryId, entryId) as { language: string }[];
	return rows.length > 1 ? rows.map((r) => langCode(r.language)) : null;
}

/**
 * The pairs to review, closest first: none decided, both books still there
 * and apart, and -- hidden means hidden -- none with a hidden book while
 * reveal is off.
 */
export function reviewQueue(reveal: boolean): Pair[] {
	const db = getDb();
	const rows = db
		.prepare(
			`SELECT p.a, p.b, p.bits, p.rows FROM dupe_pairs p
			JOIN entries ea ON ea.id = p.a JOIN entries eb ON eb.id = p.b
			WHERE ea.series_id != eb.series_id
				AND NOT EXISTS (SELECT 1 FROM dupe_decisions d WHERE d.pair = p.a || ',' || p.b)
			ORDER BY p.bits, p.a, p.b`
		)
		.all() as { a: number; b: number; bits: number; rows: string }[];
	const out: Pair[] = [];
	for (const r of rows) {
		const stored = JSON.parse(r.rows) as Stored;
		const a = copyOf(r.a, stored.sizes[r.a]);
		const b = copyOf(r.b, stored.sizes[r.b]);
		if (!a || !b) continue;
		if (!reveal && (a.hidden || b.hidden)) continue;
		if (!sameBook(stored.rows, a.pages, b.pages)) continue;
		const kind = kindOf(a, b);
		const fa = foldedCodes(r.a);
		const fb = foldedCodes(r.b);
		out.push({
			key: pairKey(r.a, r.b),
			kind,
			conf: confidence(a, b),
			a,
			b,
			rows: stored.rows,
			pick: kind === 'dup' ? pick(a, b, stored.rows) : null,
			bits: r.bits,
			folded: fa ? { side: 'a', codes: fa } : fb ? { side: 'b', codes: fb } : null,
			part: kind === 'fold' && partOfBigger(stored.rows, a.pages, b.pages)
		});
	}
	return out;
}

/** The pairs to review with a book of this series in them: the series screen's band is the first. */
export function twinsOf(seriesId: number, reveal: boolean): Pair[] {
	return reviewQueue(reveal).filter((p) => p.a.seriesId === seriesId || p.b.seriesId === seriesId);
}

/** Another copy of a book DELETE asks about, which may take its place. */
export type OtherCopy = {
	key: string;
	title: string;
	/** Surely the same book: the offer comes switched on. */
	likely: boolean;
	/** Both are in a series, so the review asks which one the kept copy ends in. */
	review: boolean;
	/** The book is all its series holds: deleting the series is deleting it. */
	alone: boolean;
};

const holdsOne = (seriesId: number): boolean =>
	getDb().prepare(`SELECT COUNT(*) FROM entries WHERE series_id = ?`).pluck().get(seriesId) === 1;

/** By book, the closest other copy of each book in these pairs. An edition in another language is none. */
export function otherCopies(seriesId: number, pairs: Pair[]): Record<number, OtherCopy> {
	const out: Record<number, OtherCopy> = {};
	const alone = holdsOne(seriesId);
	for (const p of pairs) {
		if (p.kind !== 'dup') continue;
		const [mine, other] = p.a.seriesId === seriesId ? [p.a, p.b] : [p.b, p.a];
		out[mine.entryId] ??= {
			key: p.key,
			title: other.title,
			likely: p.conf === 'likely',
			review: !!(p.a.series && p.b.series),
			alone
		};
	}
	return out;
}

export type Decision = 'keep' | 'both' | 'group' | 'fold' | 'apart';

/**
 * A decision this state can't carry out: the fold's refusals
 * (`EditionError`), the grouping's (`GroupingError`, which KEEP's move into a
 * series of books raises too) and the delete's (`DeleteError`). Anything else
 * is a bug, not a refusal: `applyPending` leaves the decision waiting and
 * answers it under `failed`, so it is neither mistaken for a state the reader
 * can fix nor allowed to take a caller down.
 */
export class DupeRefused extends Error {}

/**
 * A decision refused, as `applyPending` answers it: the pair, what was
 * decided and the library's own reason, in the same words the API answers with.
 * The decision is gone, so the pair is back in the review undecided.
 */
export type Refusal = { pair: string; decision: Decision; reason: string };

/**
 * A decision that failed for a reason that is not a refusal: a bug, or
 * the disk, rather than the library's state. It is neither dropped nor marked
 * applied -- it stays waiting, so nothing is lost -- and it is answered so a
 * reader can say so and log it, but it never takes a caller down with it.
 */
export type PendingFailed = { pair: string; decision: Decision; error: string };

/** What one `applyPending` carried out, refused, and could not carry out. */
export type PendingApplied = { applied: number; refused: Refusal[]; failed: PendingFailed[] };

/** What carrying out the decisions waiting did, as `decide` answers it. */
export type Decided = { refused: Refusal[]; failed: PendingFailed[] };

/**
 * Settle a pair. What was decided before is carried out first -- and answered
 * with it if the state refused it, or if it could not carry it out at all;
 * this one waits, so UNDO can still take it back.
 */
export async function decide(
	key: string,
	decision: Decision,
	keep: number | null,
	reveal: boolean,
	now = Date.now(),
	/** KEEP between two series of books: the kept copy goes to the other's. */
	moves = false
): Promise<Decided> {
	const pair = reviewQueue(reveal).find((p) => p.key === key);
	if (!pair) throw new Error('no such pair');
	if (decision === 'keep' && keep !== pair.a.entryId && keep !== pair.b.entryId)
		throw new Error('keep which?');
	const { refused, failed } = await settleWaiting();
	getDb()
		.prepare(
			`INSERT OR REPLACE INTO dupe_decisions (pair, decision, keep, moves, at) VALUES (?, ?, ?, ?, ?)`
		)
		.run(
			key,
			decision,
			decision === 'keep' ? keep : null,
			decision === 'keep' && moves && pair.a.series && pair.b.series ? 1 : 0,
			now
		);
	return { refused, failed };
}

/**
 * DELETE with the other copy taking its place: KEEP of that copy, carried out
 * now, since the confirmation was the asking. Refused or failed, it leaves no
 * decision behind: the reader is told, and no later load deletes by itself.
 */
export async function deleteForCopy(
	key: string,
	seriesId: number,
	entryId: number | null,
	reveal: boolean
): Promise<void> {
	const pair = twinsOf(seriesId, reveal).find((p) => p.key === key);
	const mine = pair && (pair.a.seriesId === seriesId ? pair.a : pair.b);
	if (!pair || !mine || pair.kind !== 'dup' || (entryId ?? mine.entryId) !== mine.entryId)
		throw new DupeRefused('no such copy');
	// DELETE of a whole series is a copy's only when the copy is all it holds.
	if (entryId === null && !holdsOne(seriesId))
		throw new DupeRefused('the series holds other books');
	if (pair.a.series && pair.b.series) throw new DupeRefused('both are in a series');
	// The decision's own moment, so the UNDO after a failed apply takes back
	// this one and nothing decided since.
	const now = Date.now();
	await decide(key, 'keep', mine === pair.a ? pair.b.entryId : pair.a.entryId, reveal, now);
	const { refused, failed } = await applyPending();
	const no = refused.find((r) => r.pair === key);
	if (no) throw new DupeRefused(no.reason);
	const stuck = failed.find((f) => f.pair === key);
	if (!stuck) return;
	undoDecision(key, now);
	throw new Error(stuck.error);
}

/**
 * UNDO: the last decision forgotten, if it hasn't been carried out, nor is being:
 * one whose files have begun to move can't be taken back.
 *
 * Only the decision `at` names (doc/UNDO.md): the moment `decide` wrote, which
 * the decision's answer gave the page. A pair is decided again only once its
 * decision is gone (another tab's UNDO, a refusal that dropped it), and the
 * next decision writes the same key with a new `at`: that one is refused
 * (`SeasonUndoRefused`, `RELINKED`) and stays. A decision of its own carried
 * out, or nothing there (UNDO twice), is nothing to take back (false). A null
 * `at` (a post that names no decision: none, or not a whole number) names none
 * of them, so it is refused whenever a decision of the pair is on record.
 * `at` is required: no caller takes whatever waits, as UNDO did before claims.
 */
export function undoDecision(key: string, at: number | null): boolean {
	const db = getDb();
	return db.transaction((): boolean => {
		const row = db.prepare(`SELECT at, applied_at FROM dupe_decisions WHERE pair = ?`).get(key) as
			{ at: number; applied_at: number | null } | undefined;
		if (!row) return false;
		if (row.at !== at) throw new SeasonUndoRefused(RELINKED);
		if (carrying.has(key) || row.applied_at !== null) return false;
		return (
			db
				.prepare(`DELETE FROM dupe_decisions WHERE pair = ? AND at = ? AND applied_at IS NULL`)
				.run(key, row.at).changes > 0
		);
	})();
}

/** The series two books are in now: before a decision, and after it, when they've moved. */
function seriesOfEntries(ids: number[]): number[] {
	return (
		getDb()
			.prepare(`SELECT DISTINCT series_id FROM entries WHERE id IN (${ids.map(Number).join(',')})`)
			.all() as { series_id: number }[]
	).map((r) => r.series_id);
}

/**
 * Carry out the decisions waiting: on the next decision, or leaving the review.
 * The covers of every series a decision carried out touched are remade after,
 * off the request, from the files: GROUP makes a series of books, which wears
 * its first book's cover; FOLD and KEEP change what a series holds.
 *
 * A decision this state refuses is dropped, not left waiting: the pair
 * goes back to the review undecided, in the queue the next load draws, and the
 * answer says which pair and why. Left waiting, the reader would see neither
 * the pair nor a reason, could not undo it once the screen's session ended,
 * and every library load would try it again -- and queue a cover refresh
 * each time, because `touched` is filled before the try. A
 * library that no longer holds the books has the pair back and can settle it
 * again.
 *
 * Only a `DupeRefused` is a refusal. Anything else is a bug or the disk, not a
 * state the reader can fix: it is not dropped and not marked applied, it stays
 * waiting (so nothing is lost and the next load tries it again), and it is
 * logged and answered under `failed`. It is caught here, per decision, so one
 * decision that cannot be carried out neither aborts the ones behind it nor
 * takes the caller down -- the library's own load calls this on every load.
 */
export function applyPending(
	now = Date.now(),
	/** Told of each decision as it is done with. */
	each: (pair: string, how: Carried) => void = () => {},
	/** Decisions to leave waiting this time. */
	leave: ReadonlySet<string> = new Set()
): Promise<PendingApplied> {
	const waiting = (
		getDb()
			.prepare(`SELECT pair, decision, keep, moves FROM dupe_decisions WHERE applied_at IS NULL`)
			.all() as Waiting[]
	).filter((d) => !carrying.has(d.pair) && !leave.has(d.pair));
	for (const d of waiting) carrying.add(d.pair);
	const done = line.run('carry-out', () => carryOut(waiting, now, each));
	return done;
}

type Waiting = { pair: string; decision: Decision; keep: number | null; moves: number };
/** What became of one decision. */
export type Carried = { applied: true } | { refused: string } | { failed: string };

/** The decisions being carried out, or next in line to be. */
const carrying = new Set<string>();
export const isCarrying = (pair: string): boolean => carrying.has(pair);
/** One carrying-out at a time: two at once would move one book's files twice. */
const line = makeLine();

/** The copies that decisions not carried out yet send away. */
export function goingCopies(): Set<number> {
	const rows = getDb()
		.prepare(
			`SELECT pair, keep FROM dupe_decisions
			WHERE applied_at IS NULL AND decision = 'keep' AND keep IS NOT NULL`
		)
		.all() as { pair: string; keep: number }[];
	return new Set(
		rows.flatMap((r) =>
			r.pair
				.split(',')
				.map(Number)
				.filter((id) => id !== r.keep)
		)
	);
}

/** The review's queue without the pairs a waiting decision is about to end. */
export function openQueue(reveal: boolean): Pair[] {
	const going = goingCopies();
	return reviewQueue(reveal).filter((p) => !going.has(p.a.entryId) && !going.has(p.b.entryId));
}

/**
 * Carry out what waits before going on. A decision or two is awaited; many settled
 * together are a job that goes on by itself (dupes-many.ts), since nobody can wait
 * for a hundred books' files.
 *
 * `again` tries what failed in that job once more. A screen that only loads does
 * not: it is read again when the job ends, and would start it again for good.
 */
export async function settleWaiting(again = true): Promise<Decided> {
	const { moveInBackground, movesFailed } = await import('./dupes-many.ts');
	if (moveInBackground(again)) return { refused: [], failed: [] };
	const leave = again ? undefined : movesFailed();
	const { refused, failed } = await applyPending(Date.now(), undefined, leave);
	return { refused, failed };
}

async function carryOut(
	waiting: Waiting[],
	now: number,
	each: (pair: string, how: Carried) => void
): Promise<PendingApplied> {
	const db = getDb();
	let applied = 0;
	const refused: Refusal[] = [];
	const failed: PendingFailed[] = [];
	const touched = new Set<number>();
	for (const d of waiting) {
		const [a, b] = d.pair.split(',').map(Number);
		const over = (how: Carried) => {
			carrying.delete(d.pair);
			each(d.pair, how);
		};
		try {
			if (d.decision === 'keep' && d.keep)
				await keepOne(d.keep, d.keep === a ? b : a, now, d.moves === 1);
			if (d.decision === 'group') await group(a, b, now);
			if (d.decision === 'fold') await fold(a, b);
		} catch (e) {
			if (e instanceof DupeRefused) {
				db.prepare(`DELETE FROM dupe_decisions WHERE pair = ?`).run(d.pair);
				refused.push({ pair: d.pair, decision: d.decision, reason: e.message });
				over({ refused: e.message });
			} else {
				console.error(
					'tsundoku: the duplicates review could not carry a decision out:',
					d.pair,
					d.decision,
					e
				);
				const why = e instanceof Error ? e.message : String(e);
				failed.push({ pair: d.pair, decision: d.decision, error: why });
				over({ failed: why });
			}
			continue;
		}
		db.prepare(`UPDATE dupe_decisions SET applied_at = ? WHERE pair = ?`).run(now, d.pair);
		// Only a decision carried out touches a series: a refused one asked for
		// no cover, and a pair added before the try queued one for nothing.
		for (const id of seriesOfEntries([a, b])) touched.add(id);
		applied += 1;
		over({ applied: true });
	}
	// A series deleted since (KEEP's loser, a grouped singleton) has no row: nothing to make.
	if (touched.size)
		void refreshCovers({ ids: [...touched], remote: false }).catch((e: unknown) => {
			console.error('tsundoku: covers after the duplicates review failed:', e);
		});
	return { applied, refused, failed };
}

/** Where a page of the copy that goes is in the kept one (0-based), by the pair's lined-up pages. */
function pageIn(keepId: number, loseId: number): (page: number) => number {
	const stored = getDb()
		.prepare(`SELECT rows FROM dupe_pairs WHERE a = ? AND b = ?`)
		.get(Math.min(keepId, loseId), Math.max(keepId, loseId)) as { rows: string } | undefined;
	if (!stored) return (page) => page;
	const { rows } = JSON.parse(stored.rows) as Stored;
	const lined = loseId < keepId ? rows : rows.map((r) => ({ a: r.b, b: r.a }));
	return (page) => baseToEdition(lined, page).page;
}

/**
 * A series about to leave hands its place in a Work to the one that stands for
 * it now. One already in a Work stays there: a series is in one at most. The
 * books rule holds here too: a Work is all hidden or all visible.
 */
function handWork(db: Database.Database, from: number, to: number): void {
	const inWork = db.prepare(`SELECT 1 FROM work_series WHERE series_id = ?`);
	if (from === to || !inWork.get(from) || inWork.get(to)) return;
	const visible = db
		.prepare(`SELECT ${VISIBLE_SQL} FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ?`)
		.pluck();
	if (visible.get(from) !== visible.get(to))
		throw new DupeRefused("hidden and visible series can't share a Work");
	db.prepare(`UPDATE work_series SET series_id = ? WHERE series_id = ?`).run(to, from);
}

/**
 * The records that name the copy that goes, named to the kept one before the
 * delete would take them: its reading history, its highlights, its tags and
 * people, and a series cover chosen from it. A record keeps the page it was
 * made at. The language and the site stay behind: they say what a file is, not
 * what the book is.
 */
function handRecords(
	db: Database.Database,
	keepId: number,
	lose: Copy,
	page: (page: number) => number
): void {
	const seriesId = db
		.prepare(`SELECT series_id FROM entries WHERE id = ?`)
		.pluck()
		.get(keepId) as number;
	for (const table of ['reading_events', 'highlights']) {
		db.prepare(`UPDATE ${table} SET entry_id = ?, series_id = ? WHERE entry_id = ?`).run(
			keepId,
			seriesId,
			lose.entryId
		);
		// A single's series goes with it, and what names only the series would too.
		if (!lose.series && lose.seriesId !== seriesId)
			db.prepare(`UPDATE ${table} SET series_id = ? WHERE series_id = ? AND entry_id IS NULL`).run(
				seriesId,
				lose.seriesId
			);
	}
	// The keys a highlight finds its way back by are its entry's.
	db.prepare(
		`UPDATE highlights SET (number, season) =
			(SELECT COALESCE(episode_number, position), season FROM entries WHERE id = ?)
		WHERE entry_id = ?`
	).run(keepId, keepId);

	const theirs = lose.series
		? `SELECT tag_id FROM entry_tags WHERE entry_id = ${lose.entryId}`
		: `SELECT tag_id FROM series_tags WHERE series_id = ${lose.seriesId}`;
	const tags = `SELECT ?, t.id FROM tags t
		WHERE t.id IN (${theirs}) AND t.namespace NOT IN ('language', 'source')`;
	db.prepare(`INSERT OR IGNORE INTO series_tags (series_id, tag_id) ${tags}`).run(seriesId);
	if (copyOf(keepId)?.series)
		db.prepare(`INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) ${tags}`).run(keepId);

	const cover = db.prepare(`UPDATE series SET cover_entry = ?, cover_page = ? WHERE id = ?`);
	for (const s of db
		.prepare(`SELECT id, cover_page AS page FROM series WHERE cover_entry = ? AND id = ?`)
		.all(lose.entryId, seriesId) as { id: number; page: number | null }[])
		cover.run(keepId, s.page === null ? null : page(s.page), s.id);
}

/**
 * KEEP: the kept copy takes over what the other had more of (rating, FAV,
 * progress, shelves), its place in a series of books or a Work, and the
 * records that name it (`handRecords`), then the other goes to the trash as
 * any delete does (doc/DELETING.md).
 *
 * What it takes over is one transaction: a KEEP refused halfway (a
 * book of another library folder, a series of books that isn't one any more)
 * leaves nothing of itself behind, not a shelf row for a copy that stayed
 * where it was. The delete that follows cannot be inside it -- its file move
 * to the trash is awaited before its own rows go, and better-sqlite3 cannot
 * hold a transaction across an `await`. So the carry-over is committed
 * before the delete runs, and a delete that *refused* would leave it written;
 * `deleteBook`'s own two refusals (a series that isn't there, a book not in
 * it) are asked when it is called, with no `await` between them and the
 * committed carry-over, so they cannot arise from the state the carry-over
 * leaves. What can fail there is the file move, which is not a refusal: the
 * carry-over stays, the decision waits, and `applyPending` answers it under
 * `failed`.
 */
async function keepOne(keepId: number, loseId: number, now: number, moves: boolean): Promise<void> {
	const db = getDb();
	// The modules a decision needs, loaded before the transaction: an `await`
	// inside it would end it. They bring the app's Vite-only imports, which is
	// why they are loaded here and not at the module's top.
	const { moveBook, reorderBooks, GroupingError } = await grouping();
	const { deleteBook, deleteSeries, DeleteError } = await deleting();
	const keep = copyOf(keepId);
	const lose = copyOf(loseId);
	if (!keep || !lose) return;
	const page = pageIn(keepId, loseId);
	const rating = Math.max(keep.rating, lose.rating);
	const favourite = keep.favourite || lose.favourite;
	const k = db
		.prepare(`SELECT read_at, last_position, last_opened_at FROM entries WHERE id = ?`)
		.get(keepId) as {
		read_at: number | null;
		last_position: number | null;
		last_opened_at: number | null;
	};
	const l = db
		.prepare(`SELECT read_at, last_position, last_opened_at FROM entries WHERE id = ?`)
		.get(loseId) as typeof k;
	const reached = l.last_position === null ? null : page(l.last_position);
	let loser: { series_id: number; n: number } | undefined;
	try {
		loser = db
			.transaction((): { series_id: number; n: number } | undefined => {
				// Shelves first: the lost copy's series may be about to go.
				const into = lose.series && (!keep.series || moves) ? lose.series.id : null;
				const shelvesTo = into ?? keep.seriesId;
				db.prepare(
					`INSERT OR IGNORE INTO collection_series (collection_id, series_id)
					SELECT collection_id, ? FROM collection_series WHERE series_id IN (?, ?)`
				).run(shelvesTo, keep.seriesId, lose.seriesId);
				// Before the move, which deletes the kept single's own series.
				if (!keep.series) handWork(db, keep.seriesId, shelvesTo);
				if (!lose.series) handWork(db, lose.seriesId, shelvesTo);
				// Its place in a series of books: the kept single moves in where the other was.
				let inSeries = !!keep.series;
				if (into !== null) {
					const order = (
						db
							.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position, id`)
							.all(into) as { id: number }[]
					).map((r) => (r.id === loseId ? keepId : r.id));
					moveBook(keep.seriesId, keepId, into);
					reorderBooks(into, [...order, loseId]);
					inSeries = true;
				}
				const seriesId = (
					db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(keepId) as {
						series_id: number;
					}
				).series_id;
				if (inSeries)
					db.prepare(`UPDATE entries SET rating = ?, favourite = ? WHERE id = ?`).run(
						rating,
						favourite ? 1 : 0,
						keepId
					);
				else
					db.prepare(`UPDATE series SET rating = ?, favourite = ? WHERE id = ?`).run(
						rating,
						favourite ? 1 : 0,
						seriesId
					);
				handRecords(db, keepId, lose, page);
				// Progress: read beats unread; otherwise the further page. The place
				// inside the page goes with the page it was in (doc/READING-LOG.md):
				// the lost copy's is another copy's page, so it is not carried either.
				if (k.read_at === null && l.read_at !== null)
					db.prepare(
						`UPDATE entries SET read_at = ?, last_position = NULL, last_offset = NULL WHERE id = ?`
					).run(l.read_at, keepId);
				else if (k.read_at === null && reached !== null && reached > (k.last_position ?? -1))
					db.prepare(`UPDATE entries SET last_position = ?, last_offset = NULL WHERE id = ?`).run(
						reached,
						keepId
					);
				if ((l.last_opened_at ?? 0) > (k.last_opened_at ?? 0))
					db.prepare(`UPDATE entries SET last_opened_at = ? WHERE id = ?`).run(
						l.last_opened_at,
						keepId
					);
				return db
					.prepare(
						`SELECT e.series_id, (SELECT COUNT(*) FROM entries x WHERE x.series_id = e.series_id) AS n
						FROM entries e WHERE e.id = ?`
					)
					.get(loseId) as { series_id: number; n: number } | undefined;
			})
			.immediate();
	} catch (e) {
		if (e instanceof GroupingError) throw new DupeRefused(e.message);
		throw e;
	}
	// Then the other copy goes, as any delete does.
	if (!loser) return;
	try {
		if (loser.n <= 1) await deleteSeries([loser.series_id], true, now);
		else await deleteBook(loser.series_id, loseId, true, now);
	} catch (e) {
		if (e instanceof DeleteError) throw new DupeRefused(e.message);
		throw e;
	}
}

/**
 * FOLD INTO ONE BOOK (doc/EDITIONS.md): the two, or a folded book and a new
 * language, become one book. The folded side, if there is one, is the base;
 * otherwise A. Its pages are lined up with the other's as the pair was.
 */
async function fold(a: number, b: number): Promise<void> {
	const db = getDb();
	const stored = db.prepare(`SELECT rows FROM dupe_pairs WHERE a = ? AND b = ?`).get(a, b) as
		{ rows: string } | undefined;
	if (!stored) return;
	const rows = (JSON.parse(stored.rows) as Stored).rows;
	const baseIsB = foldedCodes(b) !== null && foldedCodes(a) === null;
	const [base, other] = baseIsB ? [b, a] : [a, b];
	const lined = baseIsB ? rows.map((r) => ({ a: r.b, b: r.a })) : rows;
	const seriesOf = (id: number) =>
		(db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(id) as { series_id: number })
			.series_id;
	const { foldEditions, EditionError } = await grouping();
	const book = seriesOf(base);
	try {
		foldEditions(book, [seriesOf(other)], () => lined);
	} catch (e) {
		if (e instanceof EditionError) throw new DupeRefused(e.message);
		throw e;
	}
	// Its tile wears the opening edition's cover (doc/EDITIONS.md); off the decision.
	void import('./covers.ts').then((c) => c.refreshSeriesCover(book)).catch(() => undefined);
}

/**
 * GROUP AS A SERIES: the two become a series of books, A first, through the
 * grouping that exists (doc/BOOKS.md). A book already in a series brings the
 * other in.
 */
async function group(a: number, b: number, now: number): Promise<void> {
	const { groupIntoSeries, GroupingError } = await grouping();
	const ca = copyOf(a);
	const cb = copyOf(b);
	if (!ca || !cb) return;
	if (ca.series && cb.series) return;
	try {
		if (ca.series) groupIntoSeries({ seriesIds: [cb.seriesId], into: ca.series.id, now });
		else if (cb.series) groupIntoSeries({ seriesIds: [ca.seriesId], into: cb.series.id, now });
		else
			groupIntoSeries({
				seriesIds: [ca.seriesId, cb.seriesId],
				name: sharedStart([ca.title, cb.title]) || ca.title,
				now
			});
	} catch (e) {
		if (e instanceof GroupingError) throw new DupeRefused(e.message);
		throw e;
	}
}
