import type { ReadStream } from 'node:fs';
import { getDb } from '../db.ts';
import { edition } from '../edition.ts';
import { manifest, readPage } from './index.ts';
import { insetOf, NO_INSET, type Inset } from '../../reader/crop.ts';

/**
 * Each page's plain border (doc/READER.md, "Crop borders"), found on the
 * workstation the first time a chapter is asked for, and kept in
 * `page_crops`: the tablet never decodes a page to measure it.
 *
 * A page is measured on a small copy (300px wide), trimming the colour of its
 * corner -- white paper or a black frame -- with some tolerance for scans.
 */

const SAMPLE_WIDTH = 300;
const THRESHOLD = 24;
const AT_ONCE = 4;

async function bytesOf(body: Buffer | ReadStream): Promise<Buffer> {
	if (Buffer.isBuffer(body)) return body;
	const chunks: Buffer[] = [];
	for await (const c of body) chunks.push(c as Buffer);
	return Buffer.concat(chunks);
}

/**
 * The page's inset, or null when it could not be measured: sharp refusing the
 * chain (an edition whose sharp lacked `png` or `trim` did) or a picture it
 * cannot read. A measure that ran is kept, "nothing to trim" included; one
 * that could not run answers no border for now and keeps nothing, so the next
 * ask measures again.
 */
/** sharp, asked for once: the four measures at once share the one import. */
const loadSharp = () => import('sharp');
let sharpLoaded: ReturnType<typeof loadSharp> | undefined;
const sharpOf = async () => (await (sharpLoaded ??= loadSharp())).default;

async function measure(image: Buffer): Promise<Inset | null> {
	process.env.VIPS_WARNING ??= '0';
	const sharp = await sharpOf();
	try {
		const small = await sharp(image, { failOn: 'none', animated: false })
			.rotate()
			.resize({ width: SAMPLE_WIDTH, withoutEnlargement: true })
			.png()
			.toBuffer({ resolveWithObject: true });
		const { width, height } = small.info;
		// sharp 0.34 keeps a picture of one colour whole, so it is measured as
		// having no border rather than throwing.
		const t = await sharp(small.data)
			.trim({ threshold: THRESHOLD })
			.toBuffer({ resolveWithObject: true });
		return insetOf({
			width,
			height,
			x: -(t.info.trimOffsetLeft ?? 0),
			y: -(t.info.trimOffsetTop ?? 0),
			w: t.info.width,
			h: t.info.height
		});
	} catch {
		return null;
	}
}

/**
 * Where the server is in a tab or on THIS PHONE, every border measured before
 * their sharp could measure one was kept as none. Those are forgotten once,
 * remembered under a key of this file's own: the settings table is key and
 * value, a key outside `DEFAULTS` travels in no library file
 * (library-file/settings.ts, `settingFits`), and neither does `page_crops`.
 * A computer's server always could measure, so it keeps its rows.
 */
export const CROPS_CLEARED_KEY = 'page_crops_cleared';
let clearedHere = false;
function forgetUnmeasured(db: ReturnType<typeof getDb>) {
	if (clearedHere || edition() === 'self') return;
	db.transaction(() => {
		const done = db.prepare(`SELECT 1 FROM settings WHERE key = ?`).get(CROPS_CLEARED_KEY);
		if (done) return;
		db.prepare(`DELETE FROM page_crops`).run();
		db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run(
			CROPS_CLEARED_KEY,
			String(Date.now())
		);
	})();
	clearedHere = true;
}

/** Tests only: the next `cropsFor` reads the key again, as a new server would. */
export function forgetClearedHere() {
	clearedHere = false;
}

/** Every page's inset, measuring those not measured yet. Null: no such (visible) chapter. */
export async function cropsFor(entryId: number, reveal: boolean): Promise<Inset[] | null> {
	const m = await manifest(entryId, reveal);
	if (!m) return null;
	const db = getDb();
	forgetUnmeasured(db);
	const known = new Map(
		(
			db
				.prepare(`SELECT page, top, right, bottom, left FROM page_crops WHERE entry_id = ?`)
				.all(entryId) as {
				page: number;
				top: number;
				right: number;
				bottom: number;
				left: number;
			}[]
		).map((r) => [r.page, [r.top, r.right, r.bottom, r.left] as Inset])
	);
	const missing = m.pages.map((_, i) => i).filter((i) => !known.has(i));
	const save = db.prepare(
		`INSERT OR REPLACE INTO page_crops (entry_id, page, top, right, bottom, left) VALUES (?, ?, ?, ?, ?, ?)`
	);
	let next = 0;
	const worker = async () => {
		while (next < missing.length) {
			const i = missing[next++];
			const page = await readPage(entryId, i, reveal).catch(() => null);
			const inset = page ? await measure(await bytesOf(page.body)).catch(() => null) : null;
			if (!inset) continue;
			save.run(entryId, i, ...inset);
			known.set(i, inset);
		}
	};
	await Promise.all(Array.from({ length: AT_ONCE }, worker));
	return m.pages.map((_, i) => known.get(i) ?? NO_INSET);
}
