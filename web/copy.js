// COPY IN (doc/WEB-FOLDER.md, "Copying in"): files copied into this
// browser's own storage (OPFS), in the server worker, file by file. A file
// is either whole or absent ("nothing of them kept half-way"): each is written
// through a sync access handle in pieces, never a whole file in memory, and
// a file the browser refuses part-way (its share is full) is removed before
// the copy stops. The worker's sync access handle is the one way every OPFS
// browser shares (Safari's older OPFS has no createWritable).

/** A piece read and written at a time. */
const PIECE = 1024 * 1024;

/**
 * @typedef {{ rel: string, file: File }} ToCopy
 * @typedef {{
 *   name: string,
 *   total: number, done: number,
 *   bytesTotal: number, bytesDone: number,
 *   left: { rel: string, size: number }[],
 *   notCopied: { rel: string, size: number }[],
 *   full: boolean, finished: boolean, error: string | null
 * }} CopyState
 */

/** @param {unknown} e */
const isFull = (e) => /** @type {{ name?: string }} */ (e)?.name === 'QuotaExceededError';

/**
 * The directory at `rel`'s parent under `root`, made as needed.
 * @param {FileSystemDirectoryHandle} root @param {string[]} parts
 */
async function dirFor(root, parts) {
	let at = root;
	for (const p of parts) at = await at.getDirectoryHandle(p, { create: true });
	return at;
}

/**
 * Copies `files` into `into`, reporting through `state` as it goes.
 * @param {FileSystemDirectoryHandle} into
 * @param {ToCopy[]} files
 * @param {CopyState} state
 */
export async function copyFiles(into, files, state) {
	state.total += files.length;
	state.bytesTotal += files.reduce((n, f) => n + f.file.size, 0);
	state.left.push(...files.map((f) => ({ rel: f.rel, size: f.file.size })));
	for (const [i, { rel, file }] of files.entries()) {
		const parts = rel.split('/').filter(Boolean);
		const dir = await dirFor(into, parts.slice(0, -1));
		const name = parts[parts.length - 1];
		const fh = await dir.getFileHandle(name, { create: true });
		// @ts-expect-error createSyncAccessHandle is in every OPFS browser's worker, not in TypeScript's DOM types
		const access = await fh.createSyncAccessHandle();
		let wrote = 0;
		try {
			access.truncate(0);
			for (let at = 0; at < file.size; at += PIECE) {
				const piece = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
				access.write(piece, { at });
				wrote += piece.length;
				state.bytesDone += piece.length;
			}
			access.flush();
			access.close();
		} catch (e) {
			access.close();
			// Never half a file: what was written of it goes.
			await dir.removeEntry(name).catch(() => {});
			state.bytesDone -= wrote;
			if (!isFull(e)) {
				state.error = String(/** @type {Error} */ (e)?.message ?? e);
				throw e;
			}
			state.full = true;
			state.notCopied = files.slice(i).map((f) => ({ rel: f.rel, size: f.file.size }));
			state.left = [];
			return state;
		}
		state.done += 1;
		state.left = state.left.filter((l) => l.rel !== rel);
	}
	return state;
}

/** @param {string} name @returns {CopyState} */
export const freshCopy = (name) => ({
	name,
	total: 0,
	done: 0,
	bytesTotal: 0,
	bytesDone: 0,
	left: [],
	notCopied: [],
	full: false,
	finished: false,
	error: null
});
