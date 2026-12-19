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

	/**
	 * Removals under way, by name. The browser refuses to remove a file
	 * another removal of it holds (NoModificationAllowedError), and a file can
	 * be let go twice at once: `rm` drops the bytes `rmSync` has just begun to
	 * drop. So a second ask joins the first, and answers when the bytes are gone.
	 * @type {Map<string, Promise<void>>}
	 */
	const removing = new Map();
	/**
	 * Files the browser would not remove because something still held them (a
	 * writer not yet let go): asked again at the next `create` and whenever a
	 * writer lets go, not only at the next start's tidy.
	 * @type {Set<string>}
	 */
	const refused = new Set();

	/** @param {string} file @returns {Promise<void>} */
	function remove(file) {
		let going = removing.get(file);
		if (!going) {
			going = drop(file).finally(() => removing.delete(file));
			removing.set(file, going);
		}
		return going;
	}

	/** @param {string} file */
	async function drop(file) {
		try {
			await (await folder()).removeEntry(file);
			refused.delete(file);
		} catch (e) {
			const why = /** @type {{ name?: string }} */ (e)?.name;
			// Gone already is gone.
			if (why === 'NotFoundError') return void refused.delete(file);
			if (refused.has(file)) return;
			if (why === 'NoModificationAllowedError') refused.add(file);
			console.warn(`tsundoku: a file's bytes stay for now, asked again later: ${e}`);
		}
	}

	/** The files refused before, asked again: something may have let them go since. */
	const again = () => {
		for (const file of refused) void remove(file);
	};

	return {
		remove,

		/**
		 * A new file, written piece by piece. Nothing names it until `close`
		 * has answered with its size, so one abandoned is never half a file.
		 * @returns {Promise<{ file: string, writer: KeptWriter }>}
		 */
		async create() {
			again();
			const file = name();
			const handle = await (await folder()).getFileHandle(file, { create: true });
			const access = await handle.createSyncAccessHandle();
			let at = 0;
			let open = true;
			const letGo = () => {
				if (open) access.close();
				open = false;
				again();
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
