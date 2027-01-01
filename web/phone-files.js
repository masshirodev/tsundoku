// THIS PHONE's own downloads, as LOCAL's server sees them (doc/OFFLINE.md,
// "Downloaded on this phone"): the app fetches a chapter and keeps it as a real
// file, so it goes on with LOCAL closed, and the server reads that file through
// a mount, as it reads a picked folder (web/mount.js), at the very folder its
// own downloader writes to on a computer. The importer, the page reader and
// REMOVE FILE don't know the difference.
//
// The tree is in memory: one list from the app at the start, then again as
// chapters land. Until the first list has come the folder can't be read, and
// says so. It is never empty for want of an answer: a server that took it for
// empty would mark every chapter gone.
import { makeLine } from '../src/lib/in-line.ts';
import { fromBase64 } from './engine-frame.js';
import { emptyDir, fsError, mountFs } from './mount.js';
import * as path from './node-path.js';

/** Where the server's downloader keeps its chapters, under `TSUNDOKU_HOME` (web/process.js). */
export const PHONE_ROOT = '/tsundoku/library/devices/tsundoku/Mihon/downloads';

/** How long the app has to answer. Its calls are the disk's, not a site's. */
const ANSWER_MS = 30_000;

/** @typedef {(op: string, ...args: string[]) => Promise<string>} Call */

/**
 * The server worker's calls to the app, which hears LOCAL's page alone
 * (web/app-bridge.js): posted to the tab (web/boot.js) and answered by number.
 * An `ERR …` answer, or none in time, is a throw.
 * @param {(message: object) => void} post
 * @param {{ waitMs?: number }} [options]
 */
export function appCalls(post, { waitMs = ANSWER_MS } = {}) {
	/** @type {Map<number, (answer: string) => void>} */
	const waiting = new Map();
	let next = 1;
	return {
		/** @type {Call} */
		call(op, ...args) {
			const id = next++;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					waiting.delete(id);
					reject(new Error(`the app did not answer ${op}`));
				}, waitMs);
				waiting.set(id, (answer) => {
					clearTimeout(timer);
					if (answer.startsWith('ERR')) reject(new Error(`the app refused ${op}: ${answer}`));
					else resolve(answer);
				});
				post({ type: 'tsundoku-app', id, op, args });
			});
		},
		/** @param {{ id: number, answer: unknown }} data */
		answered(data) {
			const settle = waiting.get(data.id);
			waiting.delete(data.id);
			settle?.(String(data.answer ?? 'ERR nothing'));
		}
	};
}

/** @param {Call} call */
export function phoneFiles(call) {
	/** @type {import('./mount.js').DirNode | null} */
	let tree = null;
	/** How many chapters this side has removed: a list asked for before one is old. */
	let removed = 0;
	/** The lists' turn: this mount's own, so one mount's list never waits on another's. */
	const line = makeLine();

	const owns = (/** @type {unknown} */ p) => {
		const s = path.resolve('/', String(p));
		return s === PHONE_ROOT || s.startsWith(`${PHONE_ROOT}/`);
	};
	/** A path as the app names it: under its own folder. @param {string} p */
	const named = (p) => path.resolve('/', p).slice(PHONE_ROOT.length + 1);

	/** @param {string} p @param {string} syscall @returns {import('./mount.js').Node} */
	function at(p, syscall) {
		const s = path.resolve('/', p);
		if (!tree)
			throw fsError('EACCES', syscall, s, 'the app has not said what it keeps on this phone');
		/** @type {import('./mount.js').Node} */
		let node = tree;
		for (const part of named(s).split('/').filter(Boolean)) {
			if (!node.dir) throw fsError('ENOTDIR', syscall, s);
			const child = node.children.get(part);
			if (!child) throw fsError('ENOENT', syscall, s);
			node = child;
		}
		return node;
	}

	/** @param {{ path: string, size: number, at: number }[]} files */
	function grow(files) {
		const root = emptyDir();
		for (const f of files) {
			const parts = f.path.split('/');
			let dir = root;
			for (const name of parts.slice(0, -1)) {
				let child = dir.children.get(name);
				if (!child?.dir) dir.children.set(name, (child = emptyDir()));
				dir = child;
			}
			dir.children.set(/** @type {string} */ (parts.at(-1)), {
				dir: false,
				size: f.size,
				mtime: f.at,
				read: async (start, end) => {
					if (end <= start) return new Uint8Array(0);
					try {
						return fromBase64(await call('file-read', f.path, String(start), String(end)));
					} catch (e) {
						throw fsError('EIO', 'read', `${PHONE_ROOT}/${f.path}`, String(e));
					}
				}
			});
		}
		return root;
	}

	/**
	 * Takes a chapter off the phone. Gone already is gone; the app not doing it
	 * is a throw, and the chapter stays.
	 * @param {unknown} p @param {{ force?: boolean }} [opts]
	 */
	async function rm(p, opts = {}) {
		const s = path.resolve('/', String(p));
		let node;
		try {
			node = at(s, 'rm');
		} catch (e) {
			if (opts.force && /** @type {{ code?: string }} */ (e).code === 'ENOENT') return;
			throw e;
		}
		// Only a chapter is ever removed, never a folder of them.
		if (node.dir) throw fsError('EISDIR', 'rm', s);
		await call('file-remove', named(s));
		removed++;
		const parts = named(s).split('/');
		const folder = /** @type {import('./mount.js').DirNode} */ (at(path.dirname(s), 'rm'));
		folder.children.delete(/** @type {string} */ (parts.at(-1)));
	}

	return {
		fs: mountFs(owns, at),
		owns,
		rm,
		/**
		 * Asks the app what it keeps. Its first answer opens the folder; a refusal
		 * leaves it as it was. One list at a time, so they can't land out of order,
		 * and one asked for before a chapter was removed is asked again, since it
		 * would bring that chapter back. The turn is src/lib/in-line.ts' line,
		 * under one key, so a refused list frees the next; the asking again is
		 * this run's own loop.
		 * @returns {Promise<void>}
		 */
		refresh() {
			return line.run('files', async () => {
				for (;;) {
					const before = removed;
					const files = JSON.parse(await call('files'));
					if (!Array.isArray(files)) throw new Error('the app’s list is not one');
					if (before !== removed) continue;
					tree = grow(files);
					return;
				}
			});
		}
	};
}
