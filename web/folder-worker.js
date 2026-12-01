// The picked folder, in the server worker (doc/WEB-FOLDER.md): how the mount
// (web/mount.js) gets its backing, and the page's word on it.
//
// When the worker starts (a first open, a reload, or a tab taking the lead),
// it finds the folder by itself, from the IndexedDB record the page wrote
// (src/lib/web/folder-idb.ts): a kept folder's handle is read only once
// Chrome says it may be (`queryPermission`); a copy is in this browser's own
// storage; a folder picked for one visit (Firefox, Safari) has to be chosen
// again. The page's messages (`tsundoku-folder`, relayed by web/boot.js) hand
// it a backing, copy files in, or forget the folder.
import { mounts } from './mount.js';
import { copyFiles, freshCopy } from './copy.js';
import {
	COPY_DIR,
	forgetKeptFolder,
	keepFolder,
	readKeptFolder
} from '../src/lib/web/folder-idb.ts';

/** @type {import('./copy.js').CopyState | null} the copy under way or last finished */
let copying = null;

/**
 * Why a kept folder's handle cannot be read: Chrome asks again on a later
 * visit (`prompt`), or the reader said no (`denied`); a folder that moved
 * or was renamed is NotFoundError.
 * @param {unknown} e
 */
const whyNot = (e) =>
	/** @type {{ name?: string }} */ (e)?.name === 'NotFoundError' ? 'moved' : 'unreadable';

/** This browser's copy of a folder by name, made when asked. @param {string} name @param {boolean} create */
async function copyDir(name, create) {
	const opfs = await navigator.storage.getDirectory();
	const all = await opfs.getDirectoryHandle(COPY_DIR, { create });
	return all.getDirectoryHandle(name, { create });
}

/**
 * Finds the folder the record names, and gives the mount its backing when
 * this visit may read it.
 */
export async function findFolder() {
	const kept = await readKeptFolder().catch(() => null);
	if (!kept) return mounts.forget();
	if (kept.way === 'copy' || kept.way === 'files') {
		try {
			await mounts.give(kept.name, { kind: 'handle', handle: await copyDir(kept.name, false) });
		} catch (e) {
			mounts.withhold(kept.name, whyNot(e));
		}
		return;
	}
	if (kept.way === 'pick' || !kept.handle) return mounts.withhold(kept.name, 'choose');
	const handle = kept.handle;
	// Firefox has no permissions on handles; Chrome and Edge do.
	const permission =
		typeof (/** @type {any} */ (handle).queryPermission) === 'function'
			? await /** @type {any} */ (handle).queryPermission({ mode: 'read' })
			: 'granted';
	if (permission !== 'granted')
		return mounts.withhold(kept.name, permission === 'denied' ? 'refused' : 'ask');
	mounts.withhold(kept.name, 'reading');
	try {
		await mounts.give(kept.name, { kind: 'handle', handle });
	} catch (e) {
		mounts.withhold(kept.name, whyNot(e));
	}
}

/**
 * One of the page's words on the folder, and its answer.
 * @param {any} data
 */
async function act(data) {
	switch (data.op) {
		case 'find':
			await findFolder();
			return {};
		case 'give': {
			const backing = data.handle
				? { kind: /** @type {const} */ ('handle'), handle: data.handle }
				: { kind: /** @type {const} */ ('files'), files: /** @type {File[]} */ (data.files ?? []) };
			return { counts: await mounts.give(data.name, backing) };
		}
		case 'refused':
			mounts.withhold(data.name, 'refused');
			return {};
		case 'copy': {
			// Files given (a phone's), or the Files this visit read the folder from.
			const files = data.files
				? /** @type {File[]} */ (data.files).map((file) => ({ rel: file.name, file }))
				: mounts.filesToCopy();
			if (!files) throw new Error('nothing to copy: the folder was not read from Files this visit');
			const state = (copying =
				data.add && copying?.name === data.name ? copying : freshCopy(data.name));
			state.finished = false;
			state.full = false;
			state.notCopied = [];
			void (async () => {
				try {
					await copyFiles(await copyDir(data.name, true), files, state);
				} catch (e) {
					state.error = String(/** @type {Error} */ (e)?.message ?? e);
				} finally {
					state.finished = true;
				}
			})();
			return {};
		}
		case 'keep-copy': {
			// The copy is the folder now: no pick on a later visit.
			await keepFolder({ name: data.name, way: data.way ?? 'copy' });
			await mounts.give(data.name, { kind: 'handle', handle: await copyDir(data.name, false) });
			return { counts: await mounts.rewalk() };
		}
		case 'undo-copy': {
			const opfs = await navigator.storage.getDirectory();
			const all = await opfs.getDirectoryHandle(COPY_DIR, { create: true });
			await all.removeEntry(data.name, { recursive: true }).catch(() => {});
			copying = null;
			return {};
		}
		case 'forget': {
			// REMOVE: the folder on the computer is not touched; a copy here goes.
			const opfs = await navigator.storage.getDirectory();
			const all = await opfs.getDirectoryHandle(COPY_DIR, { create: true });
			if (data.name) await all.removeEntry(data.name, { recursive: true }).catch(() => {});
			await forgetKeptFolder();
			mounts.forget();
			copying = null;
			return {};
		}
		default:
			throw new Error(`unknown folder message ${String(data.op)}`);
	}
}

/**
 * Answers a `tsundoku-folder` message with a `tsundoku-folder-done` carrying
 * the mount's state after it.
 * @param {any} data @param {(m: unknown) => void} reply
 */
export async function onFolderMessage(data, reply) {
	try {
		const out = await act(data);
		reply({ type: 'tsundoku-folder-done', id: data.id, ok: true, ...out, state: mounts.state() });
	} catch (e) {
		reply({
			type: 'tsundoku-folder-done',
			id: data.id,
			ok: false,
			error: String(/** @type {Error} */ (e)?.message ?? e),
			name: /** @type {{ name?: string }} */ (e)?.name ?? '',
			state: mounts.state()
		});
	}
}

/** What the server code asks of the folder (src/lib/server/import/folder.ts, `FolderBridge`). */
export const bridge = {
	state: () => mounts.state(),
	rewalk: () => mounts.rewalk(),
	copy: () => copying
};
