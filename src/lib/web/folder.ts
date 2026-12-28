/**
 * The web edition's folder of the reader's own, from the page
 * (doc/WEB-FOLDER.md). The server worker holds the folder (web/mount.js); the
 * page picks it, asks Chrome again on a later visit, and copies it in, each
 * through web/boot.js' relay (`window.__tsundokuFolder`), and keeps which
 * folder it is in IndexedDB (folder-idb.ts) and in the library (`/api/folder`).
 */
import { deserialize } from '$app/forms';
import { keepFolder, readKeptFolder, type FolderWay } from './folder-idb';
import type { FolderAnswer } from './folder-view';
import { editionHere } from './room';
import { takenOver } from './takeover';
import { notDone } from './words';

/**
 * How this device opens a folder, by what the browser has, never by its
 * name: a folder Chrome or Edge keeps (`showDirectoryPicker`); a folder read
 * once a visit from `<input webkitdirectory>` on a computer (Firefox, and
 * Safari by this same rule); or files picked one by one and copied in on a
 * phone or tablet, told apart as the house tells device layout apart, by
 * CSS: a coarse pointer and no hover (doc/WEB-FOLDER.md, "Which way").
 */
export type WayHere = 'kept' | 'pick' | 'files';

export function wayHere(win: {
	showDirectoryPicker?: unknown;
	matchMedia(q: string): { matches: boolean };
}): WayHere {
	if (win.matchMedia('(pointer: coarse) and (hover: none)').matches) return 'files';
	if (typeof win.showDirectoryPicker === 'function') return 'kept';
	return 'pick';
}

type Answer = {
	ok: boolean;
	error?: string;
	name?: string;
	counts?: { files: number; bytes: number };
	state?: unknown;
};

/** A word to the server worker, through the tab that leads. */
function tell(message: Record<string, unknown>): Promise<Answer> {
	const relay = (window as { __tsundokuFolder?: (m: unknown) => Promise<Answer> }).__tsundokuFolder;
	if (!relay) return Promise.resolve({ ok: false, error: 'not in the web edition' });
	return relay(message);
}

async function choose(name: string, way: FolderWay): Promise<FolderAnswer> {
	const r = await fetch('/api/folder', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ op: 'choose', name, way })
	});
	if (!r.ok) throw new Error(`the library refused the folder (${r.status})`);
	return (await r.json()) as FolderAnswer;
}

/**
 * Starts the scan of the folder through the library's own `?/scan`, as
 * RESCAN does (doc/LIBRARY.md, "Every place that starts a scan"): it walks
 * the folder first and refuses, saying why, when this visit cannot read it.
 */
export async function scanFolder(): Promise<{ started: boolean; message?: string }> {
	const r = await fetch('/?/scan', {
		method: 'POST',
		body: new FormData(),
		headers: { 'x-sveltekit-action': 'true' }
	});
	const a = deserialize(await r.text());
	// Lost with the tab that ran the server (takeover.ts): the scan may have
	// started, so it is not said to have, nor called refused. The next read of
	// `/api/folder` shows one that did.
	if (a.type === 'failure' && takenOver(a.data))
		return { started: false, message: notDone(editionHere(), 'change') };
	if (a.type === 'failure') return { started: false, message: String(a.data?.scanMessage ?? '') };
	return { started: a.type === 'redirect' || a.type === 'success' };
}

/** What the library says of the folder now. */
export async function folderNow(entry?: number): Promise<FolderAnswer | null> {
	try {
		const r = await fetch(entry === undefined ? '/api/folder' : `/api/folder?entry=${entry}`);
		return r.ok ? ((await r.json()) as FolderAnswer) : null;
	} catch {
		return null;
	}
}

/** What became of a pick: read, or why not (the picker closed is `cancelled`, not an error). */
export type Opened =
	| { opened: true; name: string; files: number }
	| { opened: false; cancelled: boolean; error?: string };

const cancelled = (e: unknown) => (e as { name?: string })?.name === 'AbortError';

/**
 * Chrome and Edge: the picker, the folder kept for later visits, read now.
 * The press that calls this is the tap Chrome needs for its own question.
 */
export async function openKeptFolder(): Promise<Opened> {
	let handle: FileSystemDirectoryHandle;
	try {
		handle = await (
			window as unknown as {
				showDirectoryPicker(o: object): Promise<FileSystemDirectoryHandle>;
			}
		).showDirectoryPicker({ id: 'tsundoku-folder', mode: 'read' });
	} catch (e) {
		return { opened: false, cancelled: cancelled(e), error: cancelled(e) ? undefined : String(e) };
	}
	await keepFolder({ name: handle.name, way: 'kept', handle });
	const a = await tell({ op: 'give', name: handle.name, handle });
	if (!a.ok) return { opened: false, cancelled: false, error: a.error };
	await choose(handle.name, 'kept');
	return { opened: true, name: handle.name, files: a.counts?.files ?? 0 };
}

/**
 * The name of a folder whose Files carry no relative path: the phone app's
 * folder sheet (Android's tree, doc/ANDROID.md, "Choosing a file") hands each
 * file back from its own document Uri, which says nothing of the folder. The
 * name is the mount's path and what a later visit's CHOOSE AGAIN compares, so
 * it is fixed: a tree picked again on this device is this folder again, and
 * one first named by a real path is refused, naming both. Taking the expected
 * name instead would accept any folder as the library's.
 */
export const TREE_NAME = 'Folder';

/**
 * The name of a picked folder: the first part of its Files' relative path, or
 * `TREE_NAME` for Files with none (a File may lack the property altogether).
 * Empty only when nothing was picked.
 */
export const pickedName = (files: readonly File[]): string =>
	(files[0]?.webkitRelativePath ?? '').split('/')[0] || (files.length > 0 ? TREE_NAME : '');

/**
 * Firefox and Safari: the Files of `<input webkitdirectory>`, read this visit.
 * The folder's name is `pickedName`'s. With `expect`, a folder chosen again
 * must be the one the library reads (its name): another one is refused, saying
 * which was asked for.
 */
export async function openPickedFolder(
	files: File[],
	opts: { expect?: string } = {}
): Promise<Opened> {
	const name = pickedName(files);
	if (!name) return { opened: false, cancelled: true };
	if (opts.expect && opts.expect !== name)
		return { opened: false, cancelled: false, error: `not ${opts.expect}: ${name}` };
	const a = await tell({ op: 'give', name, files });
	if (!a.ok) return { opened: false, cancelled: false, error: a.error };
	const kept = await readKeptFolder().catch(() => null);
	// A folder already copied in stays copied in: this pick only read it.
	if (kept?.name !== name || kept.way === 'pick') await keepFolder({ name, way: 'pick' });
	if (!opts.expect) await choose(name, 'pick');
	return { opened: true, name, files: a.counts?.files ?? files.length };
}

/**
 * A later visit in Chrome or Edge: ask again with the reader's tap (ALLOW,
 * ASK AGAIN, RESCAN's confirm), then read the folder. `denied` is the
 * reader's no; `none` is no kept folder to ask about.
 */
export async function askAgain(): Promise<'granted' | 'denied' | 'prompt' | 'none' | 'moved'> {
	const kept = await readKeptFolder().catch(() => null);
	const handle = kept?.handle as
		| (FileSystemDirectoryHandle & {
				requestPermission?(o: object): Promise<PermissionState>;
		  })
		| undefined;
	if (!kept || !handle) return 'none';
	const answer = handle.requestPermission
		? await handle.requestPermission({ mode: 'read' })
		: 'granted';
	if (answer !== 'granted') {
		await tell({ op: 'refused', name: kept.name });
		return answer === 'denied' ? 'denied' : 'prompt';
	}
	const a = await tell({ op: 'give', name: kept.name, handle });
	if (!a.ok) {
		await tell({ op: 'find' });
		return a.name === 'NotFoundError' ? 'moved' : 'denied';
	}
	return 'granted';
}

/** How much this browser lets the site keep, and how much it keeps now (null where not measured). */
export async function share(): Promise<{ quota: number; usage: number } | null> {
	try {
		const e = await navigator.storage.estimate();
		return typeof e.quota === 'number' ? { quota: e.quota, usage: e.usage ?? 0 } : null;
	} catch {
		return null;
	}
}

/**
 * COPY IN: the files go into this browser's own storage, one by one; the
 * copy's progress is `/api/folder`'s `copy`. With `files`, a phone's files
 * (into `name`, added to what is there with `add`); without, the Files this
 * visit read the folder from.
 */
export async function copyIn(
	name: string,
	opts: { files?: File[]; add?: boolean } = {}
): Promise<{ ok: boolean; error?: string }> {
	return tell({ op: 'copy', name, files: opts.files, add: opts.add === true });
}

/** The copy, or what of it was copied, is the folder from now on: no pick on a later visit. */
export async function keepCopy(name: string, way: 'copy' | 'files'): Promise<boolean> {
	const a = await tell({ op: 'keep-copy', name, way });
	if (!a.ok) return false;
	await choose(name, way);
	return true;
}

/** UNDO ALL: nothing of the copy is kept. */
export async function undoCopy(name: string): Promise<void> {
	await tell({ op: 'undo-copy', name });
}

/**
 * REMOVE (doc/WEB-FOLDER.md): the library stops reading the folder, keeping
 * its series or taking them out; a copy in this browser is deleted, the
 * files on the computer never touched.
 */
export async function removeFolder(name: string, takeOut: boolean): Promise<number> {
	const r = await fetch('/api/folder', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ op: 'remove', takeOut })
	});
	await tell({ op: 'forget', name });
	return r.ok ? (((await r.json()) as { takenOut?: number }).takenOut ?? 0) : 0;
}
