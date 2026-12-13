// Large files' bytes, each in a file of its own in the browser's storage
// (doc/WEB-EDITION.md, "Files"): a downloaded chapter is tens of megabytes,
// and SQLite reads a whole value to give a part of it and keeps the space of
// one deleted. The row in web/fs-store.js holds the file's name here and its
// size; this holds the bytes.
//
// The folder is beside the SQLite pool's (`/tsundoku`), never inside it: the
// pool takes every file in its folder for one of its own.
//
// Two stores can disagree after a crash, so there is an order: the bytes are
// written whole before the row names them, and the row goes before they do.
// What a closed tab leaves is then bytes no row names, dropped at the next
// start (`tidy`).

/** The folder the bytes are in, at the top of the site's own storage. */
export const KEPT_FOLDER = 'tsundoku-kept';

/** A write the storage had no room for, as Node says it of a full disk. @param {unknown} [cause] */
export function noSpace(cause) {
	return Object.assign(new Error('ENOSPC: no space left on device, write'), {
		code: 'ENOSPC',
		errno: -28,
		syscall: 'write',
		cause
	});
}

/** @param {unknown} e */
const isQuota = (e) => /** @type {{ name?: string }} */ (e)?.name === 'QuotaExceededError';

/**
 * @typedef {{ write(bytes: Uint8Array): void, close(): Promise<number>, abandon(): Promise<void> }} KeptWriter
 */

/**
 * @param {() => Promise<any>} root the storage's top folder (`navigator.storage.getDirectory`)
 * @param {{ name?: () => string }} [options]
 */
export function createKept(root, { name = () => crypto.randomUUID() } = {}) {
	/** @type {Promise<any> | null} */
	let opened = null;
	const folder = () => {
		opened ??= root().then((top) => top.getDirectoryHandle(KEPT_FOLDER, { create: true }));
		// A refusal is not remembered: the next call asks again.
		opened.catch(() => (opened = null));
		return opened;
	};

	/** @param {string} file */
	async function remove(file) {
		try {
			await (await folder()).removeEntry(file);
		} catch (e) {
			// Gone already is gone; held by a reader, the next start's tidy takes it.
			if (/** @type {{ name?: string }} */ (e)?.name !== 'NotFoundError')
				console.warn(`tsundoku: a file's bytes stay until the next start: ${e}`);
		}
	}

	return {
		remove,

		/**
		 * A new file, written piece by piece. Nothing names it until `close`
		 * has answered with its size, so one abandoned is never half a file.
		 * @returns {Promise<{ file: string, writer: KeptWriter }>}
		 */
		async create() {
			const file = name();
			const handle = await (await folder()).getFileHandle(file, { create: true });
			const access = await handle.createSyncAccessHandle();
			let at = 0;
			let open = true;
			const letGo = () => {
				if (open) access.close();
				open = false;
			};
			return {
				file,
				writer: {
					write(bytes) {
						let n;
						try {
							n = access.write(bytes, { at });
						} catch (e) {
							throw isQuota(e) ? noSpace(e) : e;
						}
						// A short write is how some browsers say the quota is spent.
						if (n < bytes.byteLength) throw noSpace();
						at += n;
					},
					async close() {
						try {
							access.flush();
						} catch (e) {
							throw isQuota(e) ? noSpace(e) : e;
						} finally {
							letGo();
						}
						return at;
					},
					async abandon() {
						letGo();
						await remove(file);
					}
				}
			};
		},

		/**
		 * The bytes from `start` to before `end`, read as a slice.
		 * @param {string} file @param {number} start @param {number} end
		 * @returns {Promise<Uint8Array<ArrayBuffer>>}
		 */
		async read(file, start, end) {
			const handle = await (await folder()).getFileHandle(file);
			const blob = await handle.getFile();
			return new Uint8Array(await blob.slice(start, end).arrayBuffer());
		},

		/** Every file here, by name. @returns {Promise<Set<string>>} */
		async names() {
			/** @type {Set<string>} */
			const out = new Set();
			for await (const file of (await folder()).keys()) out.add(file);
			return out;
		}
	};
}

/** @typedef {ReturnType<typeof createKept>} Kept */
