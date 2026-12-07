/**
 * Dropbox and OneDrive, browsed in tsundoku's look (doc/WEB-CLOUD.md,
 * "Dropbox and OneDrive"; owner's answer 2): what a listing is, the files a
 * reader's choice becomes under `/cloud/<service>`, and what RESCAN finds.
 * The same for both services: each says how it lists a folder (browseOf),
 * and the rest is here. Pure but for the `fetch` each call is handed.
 *
 * A chosen folder is read whole, folders inside it too, and listed again at
 * each RESCAN, so new volumes come in by themselves. Its files sit under the
 * folder's name as it was chosen: a folder renamed in the service later keeps
 * its series where they were.
 */
import { bytesOf, listed, safeName, uniquePaths, type CloudFile } from './files.ts';
import { CloudError, type Fetch } from './http.ts';
import type { ChosenFile, ChosenFolder, CloudKept } from './kept.ts';
import type { GoneFile, Relisted } from './client.ts';

/** One thing in a folder, as either service lists it. */
export type BrowseEntry = {
	/** The service's id, which survives a rename and a move. */
	id: string;
	name: string;
	folder: boolean;
	/** Where it is in the service, as the reader sees it: `/Comics/Manga`. */
	path: string;
	size: number;
	mtime: number;
};

/** How a service lists, the one thing Dropbox and OneDrive differ in here. */
export type Browse = {
	/** A folder's own entry (its name and path now), or null when it isn't there. */
	stat(f: Fetch, token: string, id: string): Promise<BrowseEntry | null>;
	/** A folder's entries: its own (`deep` false) or everything under it. `id` null is the top. */
	list(f: Fetch, token: string, id: string | null, deep: boolean): Promise<BrowseEntry[]>;
};

/** A folder's entries in the order the screen draws: folders first, then by name. */
export const ordered = (all: BrowseEntry[]): BrowseEntry[] =>
	[...all].sort((a, b) =>
		a.folder !== b.folder
			? a.folder
				? -1
				: 1
			: a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' })
	);

/** Whether a listing shows the entry at all: folders, and files read or named NOT READ YET. */
export const shown = (e: BrowseEntry): boolean => e.folder || listed(e.name);

/** The part of `path` under `folder`, or null when it isn't under it. */
export function under(folder: string, path: string): string | null {
	const f = folder.toLowerCase();
	const p = path.toLowerCase();
	if (!p.startsWith(`${f}/`)) return null;
	return path.slice(folder.length + 1);
}

/** What a chosen folder holds, as its row says once listed: files, folders, bytes. */
export type FolderCount = { files: number; folders: number; bytes: number };

/** A folder's whole listing, counted the way the row and the foot say it. */
export function countOf(deep: BrowseEntry[]): FolderCount {
	const files = deep.filter((e) => !e.folder && listed(e.name));
	return {
		files: files.length,
		folders: deep.filter((e) => e.folder).length,
		bytes: bytesOf(files)
	};
}

/** A chosen folder's files, under its name as chosen. */
export function filesOfFolder(
	folder: ChosenFolder,
	root: string,
	deep: BrowseEntry[]
): CloudFile[] {
	const top = safeName(folder.name);
	const out: CloudFile[] = [];
	for (const e of deep) {
		if (e.folder || !listed(e.name)) continue;
		const rel = under(root, e.path);
		if (rel === null) continue;
		out.push({
			id: e.id,
			path: [top, ...rel.split('/').map(safeName)].join('/'),
			size: e.size,
			mtime: e.mtime
		});
	}
	return out;
}

/** A file chosen on its own: a loose file at the top of the mount. */
export const fileOfChosen = (c: ChosenFile): CloudFile => ({
	id: c.id,
	path: safeName(c.name),
	size: c.size,
	mtime: c.mtime
});

/** The files in the order the mount lists them, two of one path told apart. */
const sorted = (files: CloudFile[]): CloudFile[] =>
	uniquePaths(
		[...new Map(files.map((f) => [f.id, f])).values()].sort((a, b) =>
			a.path.localeCompare(b.path, 'en', { numeric: true })
		)
	);

/**
 * RESCAN for a browsed service: each chosen folder listed whole again, each
 * file chosen on its own asked for. A chosen folder that isn't there now is
 * `missing`, and its files stay listed as they were, so its chapters stay
 * (the folder's ISN'T WHERE IT WAS); any other file that went is `gone`.
 */
export async function relistBrowsed(
	b: Browse,
	f: Fetch,
	token: string,
	kept: CloudKept
): Promise<Relisted> {
	const files: CloudFile[] = [];
	const missing: ChosenFolder[] = [];
	const keptBy = (prefix: string) => kept.files.filter((x) => x.path.startsWith(`${prefix}/`));
	for (const folder of kept.folders) {
		const now = await b.stat(f, token, folder.id);
		if (!now || !now.folder) {
			missing.push(folder);
			files.push(...keptBy(safeName(folder.name)));
			continue;
		}
		files.push(...filesOfFolder(folder, now.path, await b.list(f, token, folder.id, true)));
	}
	for (const c of kept.chosen) {
		const now = await b.stat(f, token, c.id);
		if (now && !now.folder) files.push(fileOfChosen({ ...c, size: now.size, mtime: now.mtime }));
	}
	const all = sorted(files);
	const ids = new Set(all.map((x) => x.id));
	const gone: GoneFile[] = kept.files
		.filter((x) => !ids.has(x.id))
		.map((x) => ({ id: x.id, path: x.path }));
	return { files: all, gone, missing };
}

/** A `stat` that says a missing item as null, the one failure a listing expects. */
export async function orNull<T>(p: Promise<T>): Promise<T | null> {
	try {
		return await p;
	} catch (e) {
		if (e instanceof CloudError && e.kind === 'gone') return null;
		throw e;
	}
}
