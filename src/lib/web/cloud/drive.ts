/**
 * Google Drive (doc/WEB-CLOUD.md, "Google Drive"): only what the reader picks
 * in Google's own picker, under the `drive.file` scope (owner's answer 1).
 * What the picker hands back becomes the reader's picks; the picks become
 * the files under `/cloud/drive`; Drive v3 reads them. Pure but for the
 * `fetch` each call is handed.
 *
 * Under `drive.file` a folder picked on its own grants nothing inside it:
 * the reader selects a folder's files (Drive-Pick). A file's own folder is
 * named only when the app may see it (the reader picked it too, or Drive
 * answers for it); a file whose folder can't be named is a loose file, and
 * the plain folder's importer groups loose files into series by their
 * ComicInfo.xml or their names, as a phone's files are.
 */
import { listed, safeName, uniquePaths, type CloudFile } from './files.ts';
import { notReadByName, type NotReadWhy } from '../../import/folder-plan.ts';
import { call, range, rangedBytes, CloudError, type Fetch } from './http.ts';

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** One thing picked in Google's picker: a file, or a folder picked on its own. */
export type DrivePick = {
	id: string;
	name: string;
	folder: boolean;
	size: number;
	mtime: number;
	/** The folder it is in, as the picker says; null at the top of My Drive or unknown. */
	parentId: string | null;
};

/** The picker's own document, as its callback gives it (`google.picker.Response.DOCUMENTS`). */
export type PickerDoc = {
	id: string;
	name?: string;
	mimeType?: string;
	sizeBytes?: number | string;
	lastEditedUtc?: number;
	parentId?: string;
	type?: string;
};

/** What the picker's callback says: picked, or closed with nothing. */
export type PickerAnswer = { action: string; docs?: PickerDoc[] };

/** The picks a picker answer carries; none when it was cancelled. */
export function picksOf(a: PickerAnswer): DrivePick[] {
	if (a.action !== 'picked') return [];
	return (a.docs ?? []).map((d) => ({
		id: d.id,
		name: d.name ?? d.id,
		folder: d.mimeType === FOLDER_MIME || d.type === 'folder',
		size: Number(d.sizeBytes ?? 0) || 0,
		mtime: Number(d.lastEditedUtc ?? 0) || 0,
		parentId: d.parentId && d.parentId !== '' ? d.parentId : null
	}));
}

/** ADD MORE: each pick adds, nothing is replaced (Drive-Pick); the same file picked twice is one. */
export function addPicks(was: DrivePick[], more: DrivePick[]): DrivePick[] {
	const out = new Map(was.map((p) => [p.id, p]));
	for (const p of more) out.set(p.id, p);
	return [...out.values()];
}

/** Folder names the app may see: picked folders, and those Drive named when asked. */
export type FolderNames = Record<string, string>;

/** The folders whose names are still to be asked of Drive: a picked file's parent that wasn't picked. */
export function unnamedParents(picks: DrivePick[], names: FolderNames): string[] {
	const known = new Set([...picks.filter((p) => p.folder).map((p) => p.id), ...Object.keys(names)]);
	const out = new Set<string>();
	for (const p of picks) if (!p.folder && p.parentId && !known.has(p.parentId)) out.add(p.parentId);
	return [...out];
}

const nameOf = (id: string | null, picks: DrivePick[], names: FolderNames): string | null =>
	id === null ? null : (picks.find((p) => p.folder && p.id === id)?.name ?? names[id] ?? null);

/** The files under `/cloud/drive`: each in its folder's name when known, loose otherwise. */
export function driveFiles(picks: DrivePick[], names: FolderNames): CloudFile[] {
	const files = picks
		.filter((p) => !p.folder && listed(p.name))
		.map((p) => {
			const folder = nameOf(p.parentId, picks, names);
			const file = safeName(p.name);
			return {
				id: p.id,
				path: folder ? `${safeName(folder)}/${file}` : file,
				size: p.size,
				mtime: p.mtime
			};
		})
		.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
	return uniquePaths(files);
}

/** One group Drive-Back lists: a folder's picked files, or the loose ones (`folder: null`). */
export type PickGroup = {
	folder: string | null;
	files: number;
	bytes: number;
	/** Its files by what they are, as a line names them: `CBZ` (a ZIP of pages is one), `CBR` (a RAR too), `7Z`, `CBT`, `PDF`, `EPUB`. */
	formats: Partial<Record<string, number>>;
	notRead: number;
};

/** What a file picked is called on the loose group's line: its format's word, never only CBZ. */
const formatWord = (name: string): string => {
	const ext = (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();
	return (
		({ zip: 'CBZ', rar: 'CBR', cb7: '7Z', '7z': '7Z' } as Record<string, string>)[ext] ??
		ext.toUpperCase()
	);
};

/** What came back from the picker, by folder (Drive-Back). */
export type PickSummary = {
	groups: PickGroup[];
	/** Folders picked without any of their files: nothing in them can be opened. */
	empty: { id: string; name: string }[];
	/** Files picked that the scan will list as NOT READ YET, by why. */
	notRead: Partial<Record<NotReadWhy, number>>;
	/** What the scan reads: the files, and their bytes. */
	files: number;
	bytes: number;
};

export function pickSummary(picks: DrivePick[], names: FolderNames): PickSummary {
	const groups = new Map<string | null, PickGroup>();
	const notRead: PickSummary['notRead'] = {};
	let files = 0;
	let bytes = 0;
	for (const p of picks) {
		if (p.folder || !listed(p.name)) continue;
		const why = notReadByName(p.name);
		if (why) {
			notRead[why] = (notRead[why] ?? 0) + 1;
			continue;
		}
		const folder = nameOf(p.parentId, picks, names);
		const g = groups.get(folder) ?? { folder, files: 0, bytes: 0, formats: {}, notRead: 0 };
		g.files += 1;
		g.bytes += p.size;
		const word = formatWord(p.name);
		g.formats[word] = (g.formats[word] ?? 0) + 1;
		groups.set(folder, g);
		files += 1;
		bytes += p.size;
	}
	const withFiles = new Set(picks.filter((p) => !p.folder).map((p) => p.parentId));
	const empty = picks
		.filter((p) => p.folder && !withFiles.has(p.id))
		.map((p) => ({ id: p.id, name: p.name }));
	// Named folders first, by name; the loose files last.
	const sorted = [...groups.values()].sort((a, b) =>
		a.folder === null ? 1 : b.folder === null ? -1 : a.folder.localeCompare(b.folder)
	);
	return { groups: sorted, empty, notRead, files, bytes };
}

/** Who signed in: Drive's `about`, which `drive.file` may read. */
export async function driveAccount(f: Fetch, token: string): Promise<string> {
	const r = await call(f, `${DRIVE_API}/about?fields=user(displayName,emailAddress)`, token);
	const a = (await r.json()) as { user?: { emailAddress?: string; displayName?: string } };
	return a.user?.emailAddress ?? a.user?.displayName ?? '';
}

/** A folder's name, when the app may see it; null when Drive won't say (not picked, `drive.file`). */
export async function driveFolderName(f: Fetch, token: string, id: string): Promise<string | null> {
	try {
		const r = await call(f, `${DRIVE_API}/files/${encodeURIComponent(id)}?fields=name`, token);
		return ((await r.json()) as { name?: string }).name ?? null;
	} catch (e) {
		if (e instanceof CloudError && (e.kind === 'gone' || e.kind === 'failed')) return null;
		throw e;
	}
}

/**
 * A picked file as Drive has it now, for RESCAN: its size and time, or
 * `gone` when it was deleted, trashed or is no longer shared with the app.
 */
export async function driveStat(
	f: Fetch,
	token: string,
	id: string
): Promise<{ size: number; mtime: number } | 'gone'> {
	try {
		const r = await call(
			f,
			`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=size,modifiedTime,trashed`,
			token
		);
		const a = (await r.json()) as { size?: string; modifiedTime?: string; trashed?: boolean };
		if (a.trashed) return 'gone';
		return { size: Number(a.size ?? 0), mtime: a.modifiedTime ? Date.parse(a.modifiedTime) : 0 };
	} catch (e) {
		if (e instanceof CloudError && e.kind === 'gone') return 'gone';
		throw e;
	}
}

/** A file's bytes from `start` to before `end`. */
export async function driveRead(
	f: Fetch,
	token: string,
	id: string,
	start: number,
	end: number
): Promise<Uint8Array> {
	const r = await call(f, `${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media`, token, {
		headers: { range: range(start, end) }
	});
	return rangedBytes(r, start, end);
}

/** A file's whole body as a stream, to keep it (opened, or copied in). */
export async function driveDownload(f: Fetch, token: string, id: string): Promise<Response> {
	return call(f, `${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media`, token);
}
