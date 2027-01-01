/**
 * The web edition's folder of the reader's own, from the page
 * (doc/WEB-FOLDER.md). The server worker holds the folder (web/mount.js); the
 * page picks it, asks Chrome again on a later visit, and copies it in, each
 * through web/boot.js' relay (`window.__tsundokuFolder`), and keeps which
 * folder it is in IndexedDB (folder-idb.ts) and in the library (`/api/folder`).
 */
import { deserialize } from '$app/forms';
import { m } from '../paraglide/messages.js';
import { keepFolder, readKeptFolder, type FolderWay } from './folder-idb';
import type { FolderAnswer } from './folder-view';
import { editionHere } from './room';
import { takenOver } from './takeover';
import { nobodyAnswered, notDone, refusedIt } from './words';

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

/**
 * Why a write to `/api/folder` is not confirmed. `said` is a line drawn as it
 * is: nobody answered, or the relay answered for a server that went with its
 * tab (`nobodyAnswered`, takeover.ts), so the write may have been made and the
 * line says it is not known, never that the library refused. `error` is the
 * library's refusal, drawn as the worker's own errors are (`notOpenedLine`).
 */
export type NotConfirmed = { said: string } | { error: string };

/**
 * The library reads this folder from now on (OPEN A FOLDER, CHANGE, CHOOSE IT
 * AGAIN, a copy kept). Null when the library confirms it; otherwise why not,
 * which the caller says instead of scanning: a folder the library may not
 * read is not scanned, and one it did take shows on the next `/api/folder`.
 */
async function choose(name: string, way: FolderWay): Promise<NotConfirmed | null> {
	const r = await fetch('/api/folder', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ op: 'choose', name, way })
	}).catch(() => null);
	if (r?.ok) return null;
	if (!r || nobodyAnswered(editionHere(), r)) return { said: notDone(editionHere(), 'change') };
	return { error: `the library refused the folder (${r.status})` };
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

/**
 * What became of a pick: read, or why not (the picker closed is `cancelled`,
 * not an error). `error` is the worker's, or the library's refusal of the
 * folder; `said` is the line for a choice nobody confirmed (`NotConfirmed`).
 */
export type Opened =
	| { opened: true; name: string; files: number }
	| { opened: false; cancelled: boolean; error?: string; said?: string };

/**
 * The line a pick or a copy that did not open says on the screen that
 * pressed it: `said` as it is, an error inside THE FOLDER COULDN'T BE READ,
 * and nothing for a pick that was cancelled.
 */
export const notOpenedLine = (r: { error?: string; said?: string }): string =>
	r.said ?? (r.error ? m.folder_failed({ why: r.error.toUpperCase() }) : '');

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
	const not = await choose(handle.name, 'kept');
	if (not) return { opened: false, cancelled: false, ...not };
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
 *
 * That is all the fixed name guards. Every tree is this one name, so for a
 * library first opened as a tree, any tree passes CHOOSE AGAIN and is mounted
 * in its place, and its scan marks the first tree's chapters gone where a
 * source marks what is missing (doc/WEB-FOLDER.md, "The mount"). Whether to
 * keep the fixed name is the owner's call.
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
	const not = opts.expect ? null : await choose(name, 'pick');
	if (not) return { opened: false, cancelled: false, ...not };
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

/**
 * The copy, or what of it was copied, is the folder from now on: no pick on a
 * later visit. Kept once the library confirms it; otherwise why not, as a
 * pick says it. A worker that could not keep it says nothing, as before.
 */
export async function keepCopy(
	name: string,
	way: 'copy' | 'files'
): Promise<{ kept: true } | { kept: false; error?: string; said?: string }> {
	const a = await tell({ op: 'keep-copy', name, way });
	if (!a.ok) return { kept: false };
	const not = await choose(name, way);
	return not ? { kept: false, ...not } : { kept: true };
}

/** UNDO ALL: nothing of the copy is kept. */
export async function undoCopy(name: string): Promise<void> {
	await tell({ op: 'undo-copy', name });
}

/** REMOVE's answer: confirmed with the series it took out, or the line its sheet says. */
export type Removed = { removed: true; takenOut: number } | { removed: false; said: string };

/**
 * REMOVE (doc/WEB-FOLDER.md): the library stops reading the folder, keeping
 * its series or taking them out; a copy in this browser is deleted, the
 * files on the computer never touched. The worker forgets the folder whatever
 * the library answered: the reader asked for REMOVE, and the library's next
 * answer says what it still reads. An answer lost with the tab is not
 * confirmed (`nobodyAnswered`), never called refused.
 */
export async function removeFolder(name: string, takeOut: boolean): Promise<Removed> {
	const r = await fetch('/api/folder', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ op: 'remove', takeOut })
	}).catch(() => null);
	await tell({ op: 'forget', name });
	if (r?.ok)
		return { removed: true, takenOut: ((await r.json()) as { takenOut?: number }).takenOut ?? 0 };
	if (!r || nobodyAnswered(editionHere(), r))
		return { removed: false, said: notDone(editionHere(), 'change') };
	return { removed: false, said: refusedIt(editionHere()) };
}
