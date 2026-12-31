import type { ComicInfo } from './comicinfo.ts';
import { chapterNumberOf } from './chapter-number.ts';
import { nameVolume, placesOf, volumeLabel, volumesOf } from './comic-places.ts';
import { chapterTitle, formatNumber, kindOf, people } from './mihon-plan.ts';
import type { PlannedEntry, PlannedSeries, PlannedTag } from './plan.ts';

/**
 * A plain folder of comics (doc/IMPORT-FORMATS.md, "A plain folder of
 * comics"): what the web edition reads from a folder the reader picked, for
 * whatever in it no other importer claims (doc/WEB-FOLDER.md). A folder per
 * series, and inside it one chapter or volume per CBZ or per folder of
 * images. Pure: the disk is read by src/lib/server/import/folder.ts, which
 * hands each series' listing here and the plan to the one writer.
 */

/** One chapter or volume as the disk gave it: an archive (a CBZ, a 7z, …), or a folder of images. */
export type FolderChapter = {
	/** Its name inside the series folder. */
	file: string;
	bytes: number;
	pages: number;
	/** The CBZ's ComicInfo.xml, or the image folder's, when it has one. */
	info: ComicInfo | null;
};

export type FolderSeries = {
	/** The picked folder's own name: part of every key, so two folders never share one. */
	folder: string;
	/**
	 * The series' path inside the picked folder ("Series A", "Comics/Series A"),
	 * or '' for the loose files at its top, which group by `title` instead.
	 */
	rel: string;
	/** What the series is called: its folder's name, or a loose group's title. */
	title: string;
	/** Absolute path of the folder its chapters' `file` names are relative to. */
	path: string;
	chapters: FolderChapter[];
};

/**
 * Why a file the scan met was not read (the owner's decision 2: a file is
 * listed as NOT READ, never skipped silently).
 *
 * - `cbr`, `pdf`, `cb7`: its format wasn't read yet. Every one of them reads
 *   now and no scan says it, but a list stored by an earlier scan keeps it
 *   until the next RESCAN (doc/WEB-FOLDER.md, "NOT READ").
 * - `broken`: an archive that ends early or doesn't open; `damaged`: a PDF
 *   that doesn't open whole, which is no archive.
 * - `locked`: an archive locked with a password; `large`: one past the
 *   limits of pages, bytes or time (src/lib/server/archive/cache.ts).
 * - `unreadable`: an archive whose bytes couldn't be read just now (moved,
 *   changed since the walk, a cloud range refused, a decoder that didn't
 *   start), which says nothing of the archive: the next RESCAN tries again.
 * - `full`: an archive whose pages the browser's storage had no room to keep
 *   (a share full, or a private window's small one): it reads once there is room.
 * - `backup`: Mihon's backup, which IMPORT A BACKUP reads, not a scan.
 * - `outside`: a comic in a format read elsewhere, under `Mihon/` outside its
 *   downloads, where no importer of a folder looks.
 */
export type NotReadWhy =
	| 'cbr'
	| 'pdf'
	| 'cb7'
	| 'broken'
	| 'damaged'
	| 'locked'
	| 'large'
	| 'unreadable'
	| 'full'
	| 'backup'
	| 'outside';

export type NotRead = { path: string; why: NotReadWhy };

/** A file the importers do not read yet, by its extension; null for one they do or never will (a picture, a text file). */
export function notReadByName(name: string): NotReadWhy | null {
	if (/\.(tachibk|proto\.gz)$/i.test(name)) return 'backup';
	return null;
}

/**
 * What a chapter file is: a CBZ or a ZIP of pages, a CBR or a RAR, a 7z
 * (`.cb7`, `.7z`), a tar (`.cbt`) or a PDF. Its bytes decide how it is read
 * (src/lib/server/archive/).
 */
export const isArchive = (name: string): boolean =>
	/\.(cbz|zip|cbr|rar|cb7|7z|cbt|pdf)$/i.test(name);

/**
 * A comic under `Mihon/` outside its downloads, which no importer of a folder
 * reads: named, as its format was everywhere before it read, so reading it
 * elsewhere doesn't make it vanish here. A CBZ there never was named.
 */
export const outsideWhy = (name: string): NotReadWhy | null =>
	/\.(cbr|rar|cb7|7z|cbt|pdf)$/i.test(name) ? 'outside' : null;

const natural = (a: string, b: string) =>
	a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/**
 * A series' key: the picked folder's name and the series' path inside it, so
 * a RESCAN and a pick of the same folder again (on another visit, or after
 * REMOVE) find the same series. Nothing the browser makes up per visit is in
 * it. Loose files at the top are keyed by their group's title.
 */
export function folderSeriesKey(folder: string, rel: string, title: string): string {
	return rel === '' ? `folder:${folder}//${title}` : `folder:${folder}/${rel}`;
}

/** A chapter's own key, stable across rescans: the series' key and the file's name. */
const entryKey = (seriesKey: string, file: string) => `${seriesKey}#${file}`;

/** The name a file is listed by, without its extension. */
const bare = (file: string) => file.replace(/\.(cbz|zip|epub|cbr|rar|pdf|cb7|7z|cbt)$/i, '');

/** A name without its series' title, as `chapterNumberOf` reads it (chapter-number.ts, `cleanName`). */
const untitled = (title: string, name: string) =>
	name.toLowerCase().split(title.toLowerCase()).join('');

/**
 * Plans one series of a plain folder. Chapters in a natural sort of their
 * names (never a raw string sort: "Ch 10" after "Ch 9"); each number from
 * ComicInfo.xml, else from the name (chapter-number.ts), and a chapter
 * with neither slots in after the one before it.
 *
 * A file that names a volume beside a chapter is numbered, labelled and
 * placed by the rule loose comics use (comic-places.ts): `v01 c001` and
 * `v02 c001` are `Vol. 1 Ch. 1` and `Vol. 2 Ch. 1`, and a series whose
 * numbers collide is walked by volume rather than sharing a place. The number
 * stays Mihon's reading, and a file with no volume beside its chapter keeps
 * its `Ch. N`.
 */
export function planFolderSeries(s: FolderSeries, now: number): PlannedSeries {
	const info = s.chapters.find((c) => c.info)?.info ?? null;
	const title = s.rel === '' ? s.title : info?.series || s.title;
	const key = folderSeriesKey(s.folder, s.rel, s.title);
	const genres = info?.genres ?? [];
	const rows = s.chapters
		.slice()
		.sort((a, b) => natural(a.file, b.file))
		.map((c, order) => {
			const name = c.info?.title || bare(c.file);
			const number = chapterNumberOf(
				title,
				bare(c.file),
				c.info && Number.isFinite(c.info.number) ? c.info.number : undefined
			);
			// Whether the name gives a chapter of its own: Mihon's reading without
			// ComicInfo's Number, which takes the volume out first, so a volume alone
			// (`Vol 3`, whose ComicInfo says 3) is no chapter. Both read the name without
			// the series' title, as `chapterNumberOf` does, or a title's own `V2` would
			// put every file in volume 2.
			const volumes = volumesOf(
				nameVolume(untitled(title, bare(c.file))),
				c.info,
				chapterNumberOf(title, bare(c.file)) >= 0
			);
			return {
				number,
				volume: volumes.walk,
				order,
				entry: {
					label:
						number >= 0
							? volumes.label !== null
								? volumeLabel(volumes.label, number)
								: `Ch. ${formatNumber(number)}`
							: name,
					title: chapterTitle(name),
					sourceUrl: entryKey(key, c.file),
					scanlator: c.info?.translator ?? '',
					available: true,
					file: c.file,
					bytes: c.bytes,
					pageCount: c.pages,
					addedAt: now,
					readAt: null,
					lastPosition: null,
					lastOpenedAt: null,
					history: null
				} satisfies Omit<PlannedEntry, 'position'>
			};
		});
	const pos = placesOf(rows);
	return {
		originKey: key,
		source: 'folder',
		title,
		// A value, not a kind check: what ComicInfo's genres say, else the default.
		kind: kindOf(genres, 0),
		rating: 0,
		favourite: false,
		hidden: false,
		shelves: [],
		tags: tagsOf(info),
		description: info?.summary ?? '',
		status: '',
		direction: null,
		addedAt: now,
		sourceUrl: '',
		path: s.path,
		entries: rows.map((r, i) => ({ ...r.entry, position: pos[i] }))
	};
}

function tagsOf(info: ComicInfo | null): PlannedTag[] {
	if (!info) return [];
	const out: PlannedTag[] = [];
	const seen = new Set<string>();
	const add = (namespace: string, value: string) => {
		const v = value.trim();
		const k = `${namespace}:${v.toLowerCase()}`;
		if (v === '' || seen.has(k)) return;
		seen.add(k);
		out.push({ namespace, value: v });
	};
	for (const g of info.genres) add('genre', g.toLowerCase());
	for (const a of people(info.writer)) add('author', a);
	for (const a of people(info.penciller)) add('artist', a);
	return out;
}

/**
 * The series a loose file's name says it belongs to: the name without its
 * extension, its volume and its chapter number, and what separates them
 * ("Night Ferry v02 c011.cbz" and "Night Ferry - Ch. 12.cbz" are both
 * "Night Ferry"). '' when nothing is left (a file called "012.cbz").
 */
export function seriesOfName(file: string): string {
	return bare(file)
		.replace(/[_.]/g, ' ')
		.replace(/[([][^)\]]*[)\]]/g, ' ')
		.replace(/\b(vol(ume)?|v|ch(apter)?|c|ep(isode)?|#)\s*\d+(\.\d+)?\b/gi, ' ')
		.replace(/\b\d+(\.\d+)?\b/g, ' ')
		.replace(/\s*[-–—:]+\s*$/g, '')
		.replace(/^\s*[-–—:]+\s*/g, '')
		.replace(/\s+/g, ' ')
		.replace(/\s*[-–—:]+\s*$/g, '')
		.trim();
}

/**
 * Loose files (picked one by one on a phone, or lying at a folder's top) grouped
 * into series: by ComicInfo.xml's `Series` when the file has one, else by
 * what the file's name says (`seriesOfName`), else each its own series under
 * its own name. Names are compared without case.
 */
export function groupLoose(
	chapters: FolderChapter[]
): { title: string; chapters: FolderChapter[] }[] {
	const groups = new Map<string, { title: string; chapters: FolderChapter[] }>();
	for (const c of chapters) {
		const title = c.info?.series.trim() || seriesOfName(c.file) || bare(c.file);
		const k = title.toLowerCase();
		const g = groups.get(k) ?? { title, chapters: [] };
		g.chapters.push(c);
		groups.set(k, g);
	}
	return [...groups.values()].sort((a, b) => natural(a.title, b.title));
}
