/**
 * The device cache policy (doc/OFFLINE.md), from Mihon's download-ahead and
 * delete-after-read: while a chapter is read, it and the next few available
 * ones are kept on the tablet; a chapter read to the end is let go; and the
 * whole cache stays under a budget, oldest first out.
 */

export type EntryRef = { id: number; position: number; readAt: number | null; available: boolean };

/** How many chapters past the current one are kept ready. */
export const AHEAD = 2;

/**
 * What to keep for one series while `currentId` is open: the current entry
 * unless it is read, and the next `ahead` available entries after it in
 * reading order, read or not -- rereading still wants them.
 */
export function keepFor(entries: EntryRef[], currentId: number, ahead = AHEAD): number[] {
	const ordered = [...entries].sort((a, b) => a.position - b.position);
	const at = ordered.findIndex((e) => e.id === currentId);
	if (at < 0) return [];
	const keep: number[] = [];
	if (ordered[at].readAt === null && ordered[at].available) keep.push(currentId);
	for (const e of ordered.slice(at + 1)) {
		if (keep.length >= ahead + 1) break;
		if (e.available) keep.push(e.id);
	}
	return keep;
}

export type Cached = {
	seriesId: number;
	entryId: number;
	at: number;
	bytes: number;
	/**
	 * A novel's book (doc/OFFLINE.md, "Novels are kept whole"): every entry of
	 * one EPUB has a marker naming it, and the first carries its bytes. Kept and
	 * let go as one.
	 */
	book?: string;
};

/** Hundreds of pages, not the whole library: the tablet has other things on it. */
export const BUDGET_BYTES = 2 * 1024 ** 3;

/**
 * Which cached entries to let go so the rest fits the budget: the ones
 * cached longest ago first, never one in `keep` (what is being read now).
 * A book's entries are one item, weighed by all of them and let go together:
 * one of its 0-byte markers alone frees nothing.
 */
export function evict(cached: Cached[], keep: number[], budget = BUDGET_BYTES): number[] {
	const items = new Map<string, { ids: number[]; bytes: number; at: number }>();
	for (const c of cached) {
		const key = c.book !== undefined ? `book ${c.book}` : `entry ${c.entryId}`;
		const item = items.get(key) ?? { ids: [], bytes: 0, at: c.at };
		item.ids.push(c.entryId);
		item.bytes += c.bytes;
		item.at = Math.min(item.at, c.at);
		items.set(key, item);
	}
	let total = cached.reduce((n, c) => n + c.bytes, 0);
	const out: number[] = [];
	for (const item of [...items.values()].sort((a, b) => a.at - b.at)) {
		if (total <= budget) break;
		if (item.ids.some((id) => keep.includes(id))) continue;
		out.push(...item.ids);
		total -= item.bytes;
	}
	return out;
}

/**
 * Where an entry's and a series' copies sit, in every bucket: the one list the
 * reader's drop, the player's drop, the budget's and the hide sweep's all read
 * (`idsInPath`). Each pattern's first group is the id.
 *
 * Matched from `/`: the app has no base path (`vite.config.ts` sets no
 * `paths.base`), so a kept URL's path is the route's own.
 */
const ENTRY_PATHS = [
	// A chapter's manifest, its page images and its OCR'd text.
	/^\/api\/entries\/(\d+)\//,
	// The reader's (or the player's) page and its data.
	/^\/read\/(\d+)(\/|$)/,
	// The answer naming an episode's file.
	/^\/api\/anime\/episode\/(\d+)\//,
	// An episode's file and its subtitles.
	/^\/api\/anime\/file\/(\d+)(\/|$)/
];
const SERIES_PATHS = [
	// A novel's EPUB, every version and file of it.
	/^\/api\/series\/(\d+)\/epub$/,
	// The service worker's last copies of a series' screens.
	/^\/series\/(\d+)(\/|$)/
];

/** The ids a cached URL belongs to, read off its path. */
export function idsInPath(path: string): { series?: number; entry?: number } {
	const m = parseMarker(path) ?? parseEpisodeMarker(path);
	if (m) return { series: m.seriesId, entry: m.entryId };
	for (const re of ENTRY_PATHS) {
		const hit = re.exec(path);
		if (hit) return { entry: Number(hit[1]) };
	}
	for (const re of SERIES_PATHS) {
		const hit = re.exec(path);
		if (hit) return { series: Number(hit[1]) };
	}
	return {};
}

/** A novel's EPUB, by its path alone (any version, any file of it). */
export const isBookPath = (path: string) => SERIES_PATHS[0].test(path);

/** The marker kept beside an entry's pages: what the offline screens count. */
export const markerPath = (seriesId: number, entryId: number) =>
	`/__cache/series/${seriesId}/entries/${entryId}`;

export function parseMarker(path: string): { seriesId: number; entryId: number } | null {
	const m = /^\/__cache\/series\/(\d+)\/entries\/(\d+)$/.exec(path);
	return m ? { seriesId: Number(m[1]), entryId: Number(m[2]) } : null;
}

// ---- episodes (doc/ANIME.md, "Offline"; Anime Calls 01, default 5) --------------------------------

/**
 * Episodes have a budget of their own beside the chapters': an episode is a
 * fifth to a third of the chapters' 2 GB, and anime must never push chapters
 * out.
 */
export const EPISODE_BUDGET_BYTES = 3 * 1024 ** 3;

/**
 * What to keep of a series while one of its episodes plays: the next one
 * downloaded on the workstation and not yet watched. Watched ones are let
 * go; the one playing streams or plays from the workstation as it is.
 */
export function keepEpisodes(entries: EntryRef[], currentId: number): number[] {
	const ordered = [...entries].sort((a, b) => a.position - b.position);
	const at = ordered.findIndex((e) => e.id === currentId);
	if (at < 0) return [];
	const next = ordered.slice(at + 1).find((e) => e.available && e.readAt === null);
	return next ? [next.id] : [];
}

export const episodeMarkerPath = (seriesId: number, entryId: number) =>
	`/__cache/episodes/${seriesId}/${entryId}`;

export function parseEpisodeMarker(path: string): { seriesId: number; entryId: number } | null {
	const m = /^\/__cache\/episodes\/(\d+)\/(\d+)$/.exec(path);
	return m ? { seriesId: Number(m[1]), entryId: Number(m[2]) } : null;
}

/**
 * A cached file's bytes [start, end] for a Range request, as the service
 * worker answers it offline; null for a range the file doesn't have.
 */
export function byteRange(
	header: string | null,
	size: number
): { start: number; end: number } | null {
	const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
	if (!m || (m[1] === '' && m[2] === '')) return null;
	const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
	const end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
	return start < size && start <= end ? { start, end } : null;
}
