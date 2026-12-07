import { stat } from 'node:fs/promises';
import { join } from './fspath.ts';
import { getDb } from './db.ts';
import { HIDDEN_SQL, VISIBLE_SQL } from './visibility.ts';
import { kindFacts, type Kind } from '../library/kinds.ts';
import { SAMPLE_PREFIX } from './pages/sample.ts';
import { manifest } from './pages/index.ts';
import { epubVersions } from './epub.ts';
import { ONLINE_FILE } from './novels/online.ts';

/**
 * What the phone app copies when a series' chapters are kept on the phone
 * (doc/OFFLINE.md, "Kept on the phone"). The app asks for a series' plan
 * with the WebView's cookies, copies every file of each item it was asked
 * to keep, and keeps the plan's version beside them, so a file changed on
 * the computer is copied again rather than read stale.
 *
 * An item is the unit kept, asked of the kind's medium, never its name:
 * pages are kept by chapter (or by book, where GROUP binds the kind into
 * books), video by episode, and text by the whole book, since a novel's EPUB
 * is what the reader opens (doc/TEXT-READER.md).
 *
 * Only downloaded entries have an item: a chapter read online is never kept
 * (doc/READING-ONLINE.md), and one with no file has nothing to copy.
 *
 * **Reveal is ignored**, as the device cache's sweep ignores it
 * (device-cache.ts): a hidden series is never kept on a device, whatever the
 * mode of the page that asks, so its plan is the same 404 as a series that
 * does not exist.
 */

export type KeepFile = {
	/** Where the app fetches it, on the computer's origin. */
	url: string;
	/** The name it is kept under in the item's folder: no slash, ever. */
	as: string;
};

export type KeepItem = {
	/** The item's id: the entry's, or for a whole book its first entry's. */
	id: number;
	/** The entries the item holds: one, or every chapter of a book. */
	entries: number[];
	label: string;
	/** Changes when a file does; the app copies again when it moves. */
	version: string;
	/** The bytes the copy will take; -1 where the computer cannot say without reading every file. */
	bytes: number;
	read: boolean;
	files: KeepFile[];
};

export type KeepUnit = 'chapter' | 'book' | 'episode';

export type KeepPlan = {
	id: number;
	title: string;
	kind: Kind;
	unit: KeepUnit;
	items: KeepItem[];
};

type SeriesRow = { id: number; title: string; kind: Kind; path: string };

type EntryRow = {
	id: number;
	label: string;
	file: string;
	bytes: number;
	page_count: number;
	read_at: number | null;
};

/** The unit a kind keeps by: its medium, and for pages whether GROUP makes books of it. */
export function unitOf(kind: Kind): KeepUnit {
	const f = kindFacts(kind);
	if (f.medium === 'video') return 'episode';
	if (f.medium === 'text') return 'book';
	return f.grouping === 'books' ? 'book' : 'chapter';
}

function seriesRow(seriesId: number): SeriesRow | null {
	return (
		(getDb()
			.prepare(
				`SELECT s.id, s.title, s.kind, s.path FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.id = ? AND ${VISIBLE_SQL}`
			)
			.get(seriesId) as SeriesRow | undefined) ?? null
	);
}

/** The downloaded entries, in reading order; the seed library's are generated, so they have no file. */
function entryRows(s: SeriesRow): EntryRow[] {
	return getDb()
		.prepare(
			`SELECT id, label, file, bytes, page_count, read_at FROM entries
			WHERE series_id = ? AND available = 1 AND (file != '' OR ?)
			ORDER BY position, id`
		)
		.all(s.id, s.path.startsWith(SAMPLE_PREFIX) ? 1 : 0) as EntryRow[];
}

async function sizeOf(path: string): Promise<number> {
	try {
		return (await stat(path)).size;
	} catch {
		return -1;
	}
}

/** A chapter: its manifest, then every page at the manifest's version. */
async function chapterItem(e: EntryRow): Promise<KeepItem | null> {
	const m = await manifest(e.id, false).catch(() => null);
	if (!m || m.online) return null;
	const v = encodeURIComponent(m.version);
	return {
		id: e.id,
		entries: [e.id],
		label: e.label,
		version: m.version,
		bytes: e.bytes > 0 ? e.bytes : -1,
		read: e.read_at !== null,
		files: [
			{ url: `/api/entries/${e.id}/pages`, as: 'manifest.json' },
			...m.pages.map((_, n) => ({ url: `/api/entries/${e.id}/pages/${n}?v=${v}`, as: `p${n}` }))
		]
	};
}

/** An episode: the downloaded file, as the player is served it. */
async function episodeItem(s: SeriesRow, e: EntryRow): Promise<KeepItem | null> {
	if (s.path.startsWith(SAMPLE_PREFIX) || !s.path) return null;
	const path = join(s.path, e.file);
	let size: number;
	let version: string;
	try {
		const st = await stat(path);
		if (!st.isFile()) return null;
		size = st.size;
		version = `${st.size}-${Math.round(st.mtimeMs)}`;
	} catch {
		return null;
	}
	return {
		id: e.id,
		entries: [e.id],
		label: e.label,
		version,
		bytes: size,
		read: e.read_at !== null,
		files: [{ url: `/api/anime/file/${e.id}`, as: 'episode' }]
	};
}

/**
 * A novel, whole: every volume's EPUB, one file each, as the reader downloads
 * it. One item for the book, holding every chapter, so the phone keeps the
 * book or nothing of it.
 */
async function bookItem(s: SeriesRow, rows: EntryRow[]): Promise<KeepItem | null> {
	const kept = rows.filter((e) => !ONLINE_FILE.test(e.file));
	if (!kept.length) return null;
	const versions = await epubVersions(s.id, false);
	const files = Object.keys(versions).filter((f) => !ONLINE_FILE.test(f) && versions[f]);
	if (!files.length) return null;
	let bytes = 0;
	for (const f of files) {
		const size = s.path.startsWith(SAMPLE_PREFIX) ? -1 : await sizeOf(join(s.path, f));
		bytes = bytes < 0 || size < 0 ? -1 : bytes + size;
	}
	const one = files.length === 1;
	return {
		id: kept[0].id,
		entries: kept.map((e) => e.id),
		label: s.title,
		version: files.map((f) => versions[f]).join('|'),
		bytes,
		read: kept.every((e) => e.read_at !== null),
		files: files.map((f, i) => ({
			url: `/api/series/${s.id}/epub?v=${encodeURIComponent(versions[f]!)}${one ? '' : `&f=${encodeURIComponent(f)}`}`,
			as: `book${i}.epub`
		}))
	};
}

/** The series' plan, or null: hidden (whatever the reveal), gone, or nothing downloaded to keep. */
export async function keepPlan(seriesId: number): Promise<KeepPlan | null> {
	if (!Number.isInteger(seriesId) || seriesId <= 0) return null;
	const s = seriesRow(seriesId);
	if (!s) return null;
	const rows = entryRows(s);
	const unit = unitOf(s.kind);
	const medium = kindFacts(s.kind).medium;
	const items: KeepItem[] = [];
	if (medium === 'text') {
		const book = await bookItem(s, rows);
		if (book) items.push(book);
	} else {
		for (const e of rows) {
			const item = medium === 'video' ? await episodeItem(s, e) : await chapterItem(e);
			if (item) items.push(item);
		}
	}
	if (!items.length) return null;
	return { id: s.id, title: s.title, kind: s.kind, unit, items };
}

/**
 * Of the series a phone keeps, those it must let go: hidden directly or by
 * their root. A series deleted on the computer is not named, unlike the
 * cache's sweep: what was kept is meant to outlast exactly that, and stays
 * on the phone until it is removed there.
 */
export function hiddenKept(ids: number[]): number[] {
	if (!ids.length) return [];
	return getDb()
		.prepare(
			`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id IN (SELECT value FROM json_each(?)) AND ${HIDDEN_SQL}
			ORDER BY s.id`
		)
		.pluck()
		.all(JSON.stringify(ids)) as number[];
}
