import { categoryEffect, leftOutEffect } from './mihon-plan.ts';
import { planNovel } from './novel-plan.ts';
import type { PlannedSeries, PlannedTag } from './plan.ts';
import type { BackupRead } from './backup-preview.ts';
import { novelKeyOf, parseNovelKey } from '../library/downloads.ts';
import type { Rating } from '../library/types.ts';

/**
 * LNReader's backup (doc/IMPORT-LNREADER.md): a zip of JSON. This half is
 * pure: the server lists the zip and hands over the members' text
 * (`readBackupFile`, server/import/backup.ts).
 *
 * Where each name comes from. **None was seen**: no LNReader backup or source
 * was at hand, and nothing was fetched. The shape is the planning read's
 * recollection of LNReader, close to what tsundoku already reads from
 * LNReader's own plugins (`LnNovel`, `LnChapter` in novel-plan.ts):
 * - the zip holds `Version.json`, `Category.json`, `Setting.json` and
 *   `NovelAndChapters/<novel id>.json`;
 * - a category is `{ id, name, sort, novelIds }`, naming its novels by
 *   LNReader's own `id`;
 * - a novel is LNReader's novel row (`id`, `path`, `pluginId`, `name`,
 *   `cover`, `summary`, `author`, `artist`, `status`, `genres` as one
 *   comma-separated string, `inLibrary`, `isLocal`) carrying its `chapters`
 *   (`path`, `name`, `releaseTime`, `readTime`, `unread`, `chapterNumber`,
 *   `position`, `bookmark`, `progress`).
 * So everything is read leniently: a field of another type is absent, and a
 * novel that doesn't read is refused by its name while the rest come in.
 */

export type LnBackupChapter = {
	path: string;
	name: string;
	releaseTime: string | null;
	/** When it was last opened, as LNReader wrote it; null when never. */
	readTime: string | null;
	read: boolean;
	chapterNumber: number | null;
	/** Its place in the source's own list, oldest first (assumed); null when absent. */
	position: number | null;
};

export type LnBackupNovel = {
	/** LNReader's own id: what a category names it by. */
	id: number | null;
	path: string;
	pluginId: string;
	name: string;
	cover: string | null;
	summary: string | null;
	author: string | null;
	artist: string | null;
	status: string | null;
	genres: string | null;
	inLibrary: boolean;
	isLocal: boolean;
	chapters: LnBackupChapter[];
};

export type LnBackupCategory = {
	id: number | null;
	name: string;
	sort: number;
	novelIds: number[];
};

export type LnBackup = { novels: LnBackupNovel[]; categories: LnBackupCategory[] };

/** What a member of the zip is, by its base name alone, without regard to case or folder. */
export type LnMember = 'version' | 'category' | 'setting' | 'novel';

/**
 * A member's part in the backup, or null for one it doesn't read. A novel is a
 * `<number>.json` anywhere in the zip (LNReader names each by its id, under
 * `NovelAndChapters/`); the folder is not asked, since nothing says every
 * version keeps it.
 */
export function lnMemberOf(name: string): LnMember | null {
	const base = (name.split(/[\\/]/).pop() ?? '').toLowerCase();
	if (base === 'version.json') return 'version';
	if (base === 'category.json') return 'category';
	if (base === 'setting.json') return 'setting';
	return /^\d+\.json$/.test(base) ? 'novel' : null;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null =>
	typeof v === 'number' && Number.isFinite(v)
		? v
		: typeof v === 'string' && /^-?\d+$/.test(v)
			? Number(v)
			: null;
/** SQLite's booleans are 0 and 1; JSON's are true and false. */
const truth = (v: unknown, fallback: boolean): boolean =>
	v === true || v === 1 ? true : v === false || v === 0 ? false : fallback;

/** A member's text as JSON: a BOM is no part of it. Throws when it isn't JSON. */
const parse = (text: string): unknown => JSON.parse(text.replace(/^\uFEFF/, ''));

/** Thrown for a novel that is JSON but not a novel: refused by its name. */
class NotANovel extends Error {}

function readChapter(c: unknown): LnBackupChapter | null {
	if (!c || typeof c !== 'object') return null;
	const o = c as Record<string, unknown>;
	const path = str(o.path);
	if (!path) return null;
	return {
		path,
		name: str(o.name) ?? '',
		releaseTime: str(o.releaseTime),
		readTime: str(o.readTime),
		// `unread` is LNReader's word: read is its absence, never a guess from `progress`.
		read: !truth(o.unread, true),
		chapterNumber:
			typeof o.chapterNumber === 'number' && Number.isFinite(o.chapterNumber)
				? o.chapterNumber
				: null,
		position: int(o.position)
	};
}

function readNovel(v: unknown): LnBackupNovel {
	if (!v || typeof v !== 'object' || Array.isArray(v)) throw new NotANovel();
	const o = v as Record<string, unknown>;
	const path = str(o.path);
	const pluginId = str(o.pluginId);
	if (!path || !pluginId) throw new NotANovel();
	if (o.chapters !== undefined && !Array.isArray(o.chapters)) throw new NotANovel();
	const genres = Array.isArray(o.genres)
		? o.genres.filter((g): g is string => typeof g === 'string').join(',')
		: str(o.genres);
	return {
		id: int(o.id),
		path,
		pluginId,
		name: str(o.name) ?? '',
		cover: str(o.cover),
		summary: str(o.summary),
		author: str(o.author),
		artist: str(o.artist),
		status: str(o.status),
		genres,
		// A backup is of the library: a novel that doesn't say is in it.
		inLibrary: truth(o.inLibrary, true),
		isLocal: truth(o.isLocal, false),
		chapters: ((o.chapters as unknown[] | undefined) ?? [])
			.map(readChapter)
			.filter((c): c is LnBackupChapter => c !== null)
	};
}

function readCategories(text: string | undefined): LnBackupCategory[] {
	if (text === undefined) return [];
	let list: unknown;
	try {
		list = parse(text);
	} catch {
		// Categories that don't read are left out; the novels still come in.
		return [];
	}
	if (!Array.isArray(list)) return [];
	const out: LnBackupCategory[] = [];
	list.forEach((c, i) => {
		if (!c || typeof c !== 'object') return;
		const o = c as Record<string, unknown>;
		const name = str(o.name);
		if (!name) return;
		out.push({
			id: int(o.id),
			name,
			sort: int(o.sort) ?? i,
			novelIds: Array.isArray(o.novelIds)
				? o.novelIds.map(int).filter((n): n is number => n !== null)
				: []
		});
	});
	return out.sort((a, b) => a.sort - b.sort);
}

/**
 * The backup from its members' text. A novel that isn't JSON, or has no
 * `path` or `pluginId`, is refused by its name ('' when it has none) and the
 * rest come in.
 */
export function readLnBackup(members: { name: string; text: string }[]): {
	backup: LnBackup;
	damaged: string[];
} {
	const novels: LnBackupNovel[] = [];
	const damaged: string[] = [];
	for (const m of members) {
		if (lnMemberOf(m.name) !== 'novel') continue;
		let v: unknown;
		try {
			v = parse(m.text);
		} catch {
			damaged.push('');
			continue;
		}
		try {
			novels.push(readNovel(v));
		} catch (e) {
			if (!(e instanceof NotANovel)) throw e;
			damaged.push(
				v && typeof v === 'object' ? (str((v as Record<string, unknown>).name) ?? '') : ''
			);
		}
	}
	const category = members.find((m) => lnMemberOf(m.name) === 'category');
	return { backup: { novels, categories: readCategories(category?.text) }, damaged };
}

/**
 * LNReader's built-in category, the one every novel with no other sits in
 * (the planning read's recollection): its first row, id 1, which the app
 * names Default, or in the reader's own language. Read as a shelf it would
 * shelve the whole library, so it is no shelf, no chip and no tag. Told by its
 * id first, since the app may have named it in another language, and by the
 * English name for a backup whose ids moved.
 */
export const isDefaultCategory = (c: LnBackupCategory): boolean =>
	c.id === 1 || c.name.trim().toLowerCase() === 'default';

/** A novel's local folder, whose files stayed on the phone: LNReader's `isLocal`, or its local plugin. */
export const isLocalNovel = (n: LnBackupNovel): boolean => n.isLocal || n.pluginId === 'local';

/** A novel the importer reads as a library series: in LNReader's library, from a plugin. */
const isLibraryNovel = (n: LnBackupNovel): boolean => n.inLibrary && !isLocalNovel(n);

/** Whether a key can carry the novel's plugin id: one no family reads is never written. */
const keyable = (n: LnBackupNovel): boolean =>
	parseNovelKey(novelKeyOf(n.pluginId, n.path)) !== null;

/**
 * A file's library novels, split by whether a key can carry them: `keyed`
 * is what IMPORT plans, `unkeyed` what it leaves out by title. The one split
 * both the plan (`lnreaderRead`) and the count that refuses a file
 * (`lnreaderLibrary`) read, so a file is never read for a library IMPORT
 * would write nothing of.
 */
function librarySplit(backup: LnBackup): { keyed: LnBackupNovel[]; unkeyed: LnBackupNovel[] } {
	const library = backup.novels.filter(isLibraryNovel);
	return { keyed: library.filter(keyable), unkeyed: library.filter((n) => !keyable(n)) };
}

/** A novel's categories by name, LNReader's default one left out. */
export function lnCategoryNames(n: LnBackupNovel, backup: LnBackup): string[] {
	if (n.id === null) return [];
	return backup.categories
		.filter((c) => !isDefaultCategory(c) && c.novelIds.includes(n.id!))
		.map((c) => c.name);
}

/**
 * When a chapter was opened, from LNReader's `readTime`. SQLite writes
 * `YYYY-MM-DD HH:MM:SS`, which only some browsers parse; read as the ISO form
 * it is with a `T`, in the reader's own time (assumed: nothing says which).
 */
export function lnTimeOf(t: string | null): number {
	if (!t) return 0;
	const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t) ? t.replace(' ', 'T') : t;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : 0;
}

/**
 * LNReader's "no cover" picture (@libs/defaultCover), which its plugins store
 * for a novel whose site gives none. The one copy of its pattern: `lnCoverOf`
 * below reads it, and so does `DEFAULT_COVER` in `src/lib/server/novels/source.ts`
 * (BROWSE's ADD and the cover route), which imports it from this pure module.
 */
export const LN_DEFAULT_COVER = /lnreader-plugins\/.*coverNotAvailable\./;

/**
 * A novel's cover as ADD keeps one (`publicCover`, `novels/source.ts`): an
 * http(s) address that isn't LNReader's blank, else none, so the writer keeps
 * whatever cover the series already has. A cover the reader set in LNReader is
 * a path on the phone, which no one here can fetch. Whether the address is
 * public is the covers pass's to check (`publicFetch`), not a pure module's.
 */
const lnCoverOf = (url: string | null): string | null =>
	url && /^https?:\/\//.test(url) && !LN_DEFAULT_COVER.test(url) ? url : null;

/**
 * One novel as a series: planned by `planNovel`, the planner ADD uses, so its
 * key is `lnreader:<plugin>:<path>` and a novel added from BROWSE is the same
 * series. Every chapter NOT DOWNLOADED. The backup's read state is laid on
 * after, by chapter path: what was read, and when a chapter was opened. No
 * place is kept: a chapter not downloaded has no book to hold one in, and
 * LNReader's `progress` is a share of a page tsundoku doesn't have.
 */
export function planLnNovel(
	n: LnBackupNovel,
	backup: LnBackup,
	pluginName: string,
	now: number,
	leaveOut: ReadonlySet<string> = new Set()
): PlannedSeries {
	// planNovel wants the source's order, oldest first: LNReader's `position`
	// when every chapter has one, else the order the file lists them in.
	const listed = n.chapters.every((c) => c.position !== null)
		? n.chapters.slice().sort((a, b) => a.position! - b.position!)
		: n.chapters;
	const plan = planNovel(
		{
			name: n.name,
			path: n.path,
			cover: lnCoverOf(n.cover),
			author: n.author,
			artist: n.artist,
			status: n.status,
			genres: n.genres,
			summary: n.summary,
			chapters: listed.map((c) => ({
				name: c.name,
				path: c.path,
				releaseTime: c.releaseTime,
				chapterNumber: c.chapterNumber
			}))
		},
		{ plugin: n.pluginId, name: pluginName },
		now
	);
	const byPath = new Map(n.chapters.map((c) => [c.path, c]));
	const entries = plan.entries.map((entry) => {
		const c = byPath.get(entry.sourceUrl);
		if (!c) return entry;
		const opened = lnTimeOf(c.readTime);
		const readAt = c.read ? opened || now : null;
		return { ...entry, readAt, lastOpenedAt: opened || readAt };
	});
	const names = lnCategoryNames(n, backup);
	// Mihon's convention, applied to every app's categories alike
	// (doc/IMPORT-LNREADER.md, "Categories"): a rating name rates, a "+" hides.
	const effects = names.map((c) => (leaveOut.has(c) ? leftOutEffect(c) : categoryEffect(c)));
	const tags: PlannedTag[] = [...plan.tags];
	for (const c of names) {
		const v = c.trim();
		if (
			v &&
			!tags.some((t) => t.namespace === 'lnreader' && t.value.toLowerCase() === v.toLowerCase())
		)
			tags.push({ namespace: 'lnreader', value: v });
	}
	return {
		...plan,
		rating: effects.reduce<Rating>((r, e) => (e.rating > r ? e.rating : r), 0),
		hidden: effects.some((e) => e.adult),
		shelves: [...new Set(effects.map((e) => e.shelf).filter((s): s is string => s !== null))],
		tags,
		entries
	};
}

/**
 * An LNReader backup read for the preview and IMPORT. `pluginNames`: a
 * plugin's name by its id, as the library knows it (the server's
 * `pluginNamesOf`); a plugin it doesn't know is named by its id.
 */
export function lnreaderRead(
	backup: LnBackup,
	damaged: string[] = [],
	pluginNames: ReadonlyMap<string, string> = new Map(),
	now = Date.now(),
	leaveOut: ReadonlySet<string> = new Set()
): BackupRead {
	const nameOf = (plugin: string) => pluginNames.get(plugin) || plugin;
	const { keyed, unkeyed } = librarySplit(backup);
	const series = keyed.map((n) => planLnNovel(n, backup, nameOf(n.pluginId), now, leaveOut));
	const categoriesOf = new Map<string, string[]>();
	series.forEach((s, i) => categoriesOf.set(s.originKey, lnCategoryNames(keyed[i], backup)));
	const categories: BackupRead['categories'] = [];
	for (const c of backup.categories) {
		if (isDefaultCategory(c)) continue;
		const n = keyed.filter((x) => x.id !== null && c.novelIds.includes(x.id)).length;
		const had = categories.find((x) => x.name === c.name);
		if (had) had.series += n;
		else categories.push({ name: c.name, series: n });
	}
	const plugins = [
		...new Set(backup.novels.filter((n) => !isLocalNovel(n) && keyable(n)).map((n) => n.pluginId))
	];
	return {
		app: 'lnreader',
		series,
		categoriesOf,
		categories,
		sourceNames: new Map(plugins.map((p) => [`ln:${p}`, nameOf(p)])),
		sourcesNamed: plugins.map((p) => ({ id: `ln:${p}`, name: nameOf(p) })),
		browsed: backup.novels.filter((n) => !n.inLibrary && !isLocalNovel(n)).length,
		local: backup.novels.filter(isLocalNovel).length,
		damaged,
		unkeyed: unkeyed.map((n) => n.name)
	};
}

/**
 * The novels an LNReader file's library holds that IMPORT would write: local
 * and browsed ones not counted, nor one no key can carry, which is named in
 * `unkeyed` (the preview's LEFT OUT says the same).
 */
export function lnreaderLibrary(backup: LnBackup): {
	library: number;
	browsed: number;
	unkeyed: string[];
} {
	const { keyed, unkeyed } = librarySplit(backup);
	return {
		library: keyed.length,
		browsed: backup.novels.filter((n) => !n.inLibrary && !isLocalNovel(n)).length,
		unkeyed: unkeyed.map((n) => n.name)
	};
}
