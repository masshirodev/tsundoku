import { getDb } from '../db.ts';
import { VISIBLE_SQL } from '../visibility.ts';
import type { TextBlock } from '../../ocr/blocks.ts';
import type { PageBlocks } from './queue.ts';

/**
 * A chapter's text as OCR read it, the same for every pack (doc/LANGUAGES.md,
 * "OCR"): `page_text` keeps each page's blocks, and NOT TEXT takes a block a
 * runner got wrong out of its page and keeps it aside (`not_text`) so it can
 * be restored (doc/JAPANESE.md, "NOT TEXT").
 */

const sameBox = (a: TextBlock, b: TextBlock) => a.box.every((n, i) => n === b.box[i]);

/** Store a chapter's pages as a runner read them, and mark it read. */
export function storeChapter(entryId: number, pages: PageBlocks[], now = Date.now()): number {
	const db = getDb();
	return db
		.transaction((): number => {
			const notText = new Map<number, TextBlock[]>();
			for (const r of db
				.prepare(`SELECT page, block FROM not_text WHERE entry_id = ?`)
				.all(entryId) as { page: number; block: string }[])
				notText.set(r.page, [...(notText.get(r.page) ?? []), JSON.parse(r.block) as TextBlock]);
			db.prepare(`DELETE FROM page_text WHERE entry_id = ?`).run(entryId);
			const put = db.prepare(`INSERT INTO page_text (entry_id, page, blocks) VALUES (?, ?, ?)`);
			let blocks = 0;
			for (const p of pages) {
				// Read again, a block marked NOT TEXT stays out.
				const b = p.blocks.filter((x) => !(notText.get(p.page) ?? []).some((d) => sameBox(d, x)));
				put.run(entryId, p.page, JSON.stringify(b));
				blocks += b.length;
			}
			db.prepare(`UPDATE entries SET ocr_at = ?, ocr_failed_at = NULL WHERE id = ?`).run(
				now,
				entryId
			);
			return blocks;
		})
		.immediate();
}

/** A chapter's text blocks by page (null for a page not read), or null if it can't be seen. */
export function pageText(entryId: number, reveal: boolean): (TextBlock[] | null)[] | null {
	const db = getDb();
	const e = db
		.prepare(
			`SELECT e.page_count FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE e.id = ? AND (? OR ${VISIBLE_SQL})`
		)
		.get(entryId, reveal ? 1 : 0) as { page_count: number } | undefined;
	if (!e) return null;
	const rows = db.prepare(`SELECT page, blocks FROM page_text WHERE entry_id = ?`).all(entryId) as {
		page: number;
		blocks: string;
	}[];
	const out: (TextBlock[] | null)[] = Array.from({ length: e.page_count }, () => null);
	for (const r of rows) if (r.page < out.length) out[r.page] = JSON.parse(r.blocks) as TextBlock[];
	return out;
}

/**
 * NOT TEXT: a block OCR got wrong is taken out of its page, and kept aside
 * (`not_text`) so it can be restored. Returns the block, so UNDO can put it
 * back where it was.
 */
export function dropBlock(
	entryId: number,
	page: number,
	index: number,
	now = Date.now()
): TextBlock | null {
	const db = getDb();
	return db
		.transaction((): TextBlock | null => {
			const row = db
				.prepare(`SELECT blocks FROM page_text WHERE entry_id = ? AND page = ?`)
				.get(entryId, page) as { blocks: string } | undefined;
			if (!row) return null;
			const blocks = JSON.parse(row.blocks) as TextBlock[];
			const [dropped] = blocks.splice(index, 1);
			if (!dropped) return null;
			db.prepare(`UPDATE page_text SET blocks = ? WHERE entry_id = ? AND page = ?`).run(
				JSON.stringify(blocks),
				entryId,
				page
			);
			db.prepare(
				`INSERT INTO not_text (entry_id, page, idx, block, at) VALUES (?, ?, ?, ?, ?)`
			).run(entryId, page, index, JSON.stringify(dropped), now);
			return dropped;
		})
		.immediate();
}

/** Put a block back at its place on its page, and off the NOT TEXT list. */
function putBack(entryId: number, page: number, index: number, block: TextBlock): boolean {
	const db = getDb();
	const row = db
		.prepare(`SELECT blocks FROM page_text WHERE entry_id = ? AND page = ?`)
		.get(entryId, page) as { blocks: string } | undefined;
	if (!row) return false;
	const blocks = JSON.parse(row.blocks) as TextBlock[];
	if (!blocks.some((b) => sameBox(b, block)))
		blocks.splice(Math.min(Math.max(0, index), blocks.length), 0, block);
	db.prepare(`UPDATE page_text SET blocks = ? WHERE entry_id = ? AND page = ?`).run(
		JSON.stringify(blocks),
		entryId,
		page
	);
	for (const r of db
		.prepare(`SELECT id, block FROM not_text WHERE entry_id = ? AND page = ?`)
		.all(entryId, page) as { id: number; block: string }[])
		if (sameBox(JSON.parse(r.block) as TextBlock, block))
			db.prepare(`DELETE FROM not_text WHERE id = ?`).run(r.id);
	return true;
}

/** UNDO after NOT TEXT: the block back at its place. */
export function restoreBlock(
	entryId: number,
	page: number,
	index: number,
	block: TextBlock
): boolean {
	const db = getDb();
	return db.transaction(() => putBack(entryId, page, index, block)).immediate();
}

/** How many of a series' blocks are marked NOT TEXT: the series screen's RESTORE. */
export function notTextCount(seriesId: number): number {
	return (
		getDb()
			.prepare(
				`SELECT COUNT(*) AS n FROM not_text t JOIN entries e ON e.id = t.entry_id WHERE e.series_id = ?`
			)
			.get(seriesId) as { n: number }
	).n;
}

/** RESTORE: every block of a series marked NOT TEXT, back where it was. */
export function restoreNotText(seriesId: number): number {
	const db = getDb();
	return db
		.transaction((): number => {
			const rows = db
				.prepare(
					`SELECT t.entry_id, t.page, t.idx, t.block FROM not_text t JOIN entries e ON e.id = t.entry_id
					WHERE e.series_id = ? ORDER BY t.entry_id, t.page, t.idx`
				)
				.all(seriesId) as { entry_id: number; page: number; idx: number; block: string }[];
			let n = 0;
			for (const r of rows)
				if (putBack(r.entry_id, r.page, r.idx, JSON.parse(r.block) as TextBlock)) n += 1;
			// A page read again since has no place for it: nothing to keep it for.
			db.prepare(
				`DELETE FROM not_text WHERE entry_id IN (SELECT id FROM entries WHERE series_id = ?)`
			).run(seriesId);
			return n;
		})
		.immediate();
}
