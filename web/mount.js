// The folder the reader picked, as a read-only folder in the web edition's
// `node:fs` (doc/WEB-FOLDER.md, "The mount"). The server code reads files
// synchronously in places (`existsSync`, `readdirSync` while a scan lists its
// sources) and a picked folder can only be read asynchronously, so the mount
// walks its backing once, keeps the tree in memory (names, kinds, sizes,
// times), and answers the listing calls from it at once; only the bytes go
// to the backing, a File's `slice()`.
//
// A backing is one of:
// - a FileSystemDirectoryHandle: a folder Chrome or Edge keeps, or the copy
//   in this browser's own storage (COPY IN, and a phone's files);
// - the Files of `<input webkitdirectory>` or `<input type=file multiple>`,
//   read this visit only (Firefox and Safari, READ FROM THE FOLDER).
//
// Nothing writes to the folder (the owner's decision 3): every write under the
// mount throws EROFS. A mount whose backing is not there this visit (not
// allowed yet, moved, not chosen again) is not an empty folder: every read
// throws, saying so, and a scan refuses before it starts (src/lib/web/picked.ts).
import { Buffer } from 'buffer';
import * as path from './node-path.js';

/** Where picked folders appear: `/folders/<the folder's name>`. */
export const MOUNT_ROOT = '/folders';

/**
 * @typedef {{ dir: true, mtime: number, children: Map<string, Node> }} DirNode
 * @typedef {{ dir: false, size: number, mtime: number, file?: () => Promise<File>, read?: (start: number, end: number) => Promise<Uint8Array> }} FileNode
 * @typedef {DirNode | FileNode} Node
 * @typedef {{ kind: 'handle', handle: FileSystemDirectoryHandle } | { kind: 'files', files: File[] }} Backing
 */

/** @param {string} code @param {string} syscall @param {string} p @param {string} [message] */
export function fsError(code, syscall, p, message) {
	const words = {
		ENOENT: 'no such file or directory',
		ENOTDIR: 'not a directory',
		EISDIR: 'illegal operation on a directory',
		EROFS: 'read-only file system'
	};
	return Object.assign(
		new Error(
			`${code}: ${message ?? words[/** @type {keyof typeof words} */ (code)] ?? code}, ${syscall} '${p}'`
		),
		{ code, syscall, path: p }
	);
}

/** @returns {DirNode} */
export const emptyDir = () => ({ dir: true, mtime: 0, children: new Map() });

/**
 * Walks a directory handle into a tree. Hidden names are kept: Hentoid's
 * folder is `.Hentoid`.
 * @param {FileSystemDirectoryHandle} handle
 * @returns {Promise<DirNode>}
 */
async function walkHandle(handle) {
	const node = emptyDir();
	for await (const [name, child] of handle.entries()) {
		if (child.kind === 'directory') node.children.set(name, await walkHandle(child));
		else {
			const file = /** @type {FileSystemFileHandle} */ (child);
			const f = await file.getFile();
			node.children.set(name, {
				dir: false,
				size: f.size,
				mtime: f.lastModified,
				// A File from getFile() stops reading once the file on disk
				// changes; the handle gives a fresh one each time.
				file: () => file.getFile()
			});
		}
	}
	return node;
}

/**
 * The tree of a list of Files: `webkitRelativePath` is `<folder>/<path>`, the
 * folder's own name first; loose files (picked one by one) sit at the top.
 * @param {File[]} files
 * @returns {DirNode}
 */
function treeOfFiles(files) {
	const root = emptyDir();
	for (const f of files) {
		const parts = relOf(f).split('/');
		let at = root;
		for (const dir of parts.slice(0, -1)) {
			let next = at.children.get(dir);
			if (!next || !next.dir) {
				next = emptyDir();
				at.children.set(dir, next);
			}
			at = next;
		}
		at.children.set(parts[parts.length - 1], {
			dir: false,
			size: f.size,
			mtime: f.lastModified,
			file: async () => f
		});
	}
	return root;
}

/**
 * A picked File's path inside its folder: `webkitRelativePath` without the
 * folder's own name, or the file's name for one picked alone.
 * @param {File} f
 */
export function relOf(f) {
	const parts = (f.webkitRelativePath || f.name).split('/').filter(Boolean);
	if (f.webkitRelativePath) parts.shift();
	return parts.join('/');
}

/** @param {Node} n */
function stats(n) {
	const mtime = new Date(n.mtime);
	return {
		size: n.dir ? 4096 : n.size,
		mode: n.dir ? 0o40555 : 0o100444,
		mtimeMs: n.mtime,
		ctimeMs: n.mtime,
		atimeMs: n.mtime,
		birthtimeMs: n.mtime,
		mtime,
		ctime: mtime,
		atime: mtime,
		birthtime: mtime,
		isFile: () => !n.dir,
		isDirectory: () => n.dir,
		isSymbolicLink: () => false
	};
}

/**
 * The bytes of a file the backing gives, from `start` to before `end`.
 * A file changed on disk since it was walked cannot be read until the next
 * walk (RESCAN): said as such, so the page that asked shows its RETRY.
 * @param {FileNode} n @param {number} start @param {number} end @param {string} p
 */
async function bytesOf(n, start, end, p) {
	// A cloud file reads its own bytes, and says its own failures (web/cloud-mount.js).
	if (n.read) return n.read(start, end);
	try {
		const f = await /** @type {() => Promise<File>} */ (n.file)();
		return new Uint8Array(await f.slice(start, end).arrayBuffer());
	} catch (e) {
		const name = /** @type {{ name?: string }} */ (e)?.name;
		if (name === 'NotFoundError') throw fsError('ENOENT', 'read', p);
		throw fsError(
			'EIO',
			'read',
			p,
			name === 'NotReadableError'
				? 'the file changed on this computer since the folder was read; RESCAN reads it again'
				: String(/** @type {Error} */ (e)?.message ?? e)
		);
	}
}

/**
 * Why a walk failed, in the words the screens read (web/folder-worker.js'
 * `findFolder` gives the same): `moved` when the folder is not where it was,
 * `refused` or `ask` when the browser took its permission back, else
 * `unreadable`.
 * @param {unknown} e @param {Backing} backing
 * @returns {Promise<string>}
 */
export async function whyWalkFailed(e, backing) {
	const name = /** @type {{ name?: string }} */ (e)?.name;
	if (name === 'NotFoundError') return 'moved';
	if (name === 'NotAllowedError' || name === 'SecurityError') {
		const handle = /** @type {any} */ (backing.kind === 'handle' ? backing.handle : null);
		const permission =
			typeof handle?.queryPermission === 'function'
				? await handle.queryPermission({ mode: 'read' }).catch(() => 'prompt')
				: 'prompt';
		return permission === 'denied' ? 'refused' : 'ask';
	}
	return 'unreadable';
}

/**
 * A read-only `node:fs` over a tree of nodes (doc/WEB-FOLDER.md, "The mount"):
 * the listing calls answer from the tree at once, the bytes come from each
 * file node, and every write throws EROFS. The folder's mount and the cloud's
 * (web/cloud-mount.js) both answer through it.
 * @param {(p: unknown) => boolean} owns whether a path is this mount's
 * @param {(p: string, syscall: string) => Node} at the node at a path, or a throw saying why not
 */
export function mountFs(owns, at) {
	/** @param {string} syscall @returns {(p: unknown) => never} */
	const readOnly = (syscall) => (p) => {
		throw fsError('EROFS', syscall, path.resolve('/', String(p)));
	};

	return {
		owns,
		/** @param {unknown} p */
		existsSync(p) {
			try {
				at(String(p), 'access');
				return true;
			} catch {
				return false;
			}
		},
		/** @param {unknown} p @param {{ withFileTypes?: boolean } | string} [opts] */
		readdirSync(p, opts) {
			const s = path.resolve('/', String(p));
			const n = at(s, 'scandir');
			if (!n.dir) throw fsError('ENOTDIR', 'scandir', s);
			const names = [...n.children.keys()].sort();
			if (typeof opts === 'object' && opts?.withFileTypes)
				return names.map((child) => {
					const c = /** @type {Node} */ (n.children.get(child));
					return {
						name: child,
						parentPath: s,
						path: s,
						isFile: () => !c.dir,
						isDirectory: () => c.dir,
						isSymbolicLink: () => false
					};
				});
			return names;
		},
		/** @param {unknown} p @param {{ throwIfNoEntry?: boolean }} [opts] */
		statSync(p, opts) {
			try {
				return stats(at(String(p), 'stat'));
			} catch (e) {
				if (opts?.throwIfNoEntry === false && /** @type {{code?: string}} */ (e).code === 'ENOENT')
					return undefined;
				throw e;
			}
		},
		/** @param {unknown} p */
		readFileSync(p) {
			// The bytes of a picked file arrive only asynchronously.
			throw Object.assign(
				new Error(
					`node:fs.readFileSync of a picked folder's file is not in the web edition: ${String(p)}`
				),
				{ code: 'ENOTSUP' }
			);
		},
		/** @param {unknown} p @param {unknown} [opts] */
		async readFile(p, opts) {
			const s = path.resolve('/', String(p));
			const n = at(s, 'open');
			if (n.dir) throw fsError('EISDIR', 'read', s);
			const buf = Buffer.from(await bytesOf(n, 0, n.size, s));
			const enc =
				typeof opts === 'string'
					? opts
					: /** @type {{ encoding?: string } | undefined} */ (opts)?.encoding;
			return enc ? buf.toString(/** @type {BufferEncoding} */ (enc)) : buf;
		},
		/** @param {unknown} p @param {string | number} [flags] */
		async open(p, flags = 'r') {
			const s = path.resolve('/', String(p));
			if (flags !== 'r') throw fsError('EROFS', 'open', s);
			const n = at(s, 'open');
			let cursor = 0;
			return {
				/**
				 * @param {Uint8Array} buffer @param {number} [offset] @param {number} [length] @param {number | null} [position]
				 */
				async read(buffer, offset = 0, length = buffer.byteLength - offset, position = null) {
					if (n.dir) throw fsError('EISDIR', 'read', s);
					const given = typeof position === 'number' && position >= 0;
					const from = given ? position : cursor;
					const bytes = await bytesOf(n, from, Math.min(n.size, from + length), s);
					buffer.set(bytes, offset);
					if (!given) cursor += bytes.length;
					return { bytesRead: bytes.length, buffer };
				},
				async stat() {
					return stats(n);
				},
				async close() {}
			};
		},
		/** @param {unknown} p @param {{ start?: number, end?: number, highWaterMark?: number }} [opts] */
		createReadStream(p, opts = {}) {
			const s = path.resolve('/', String(p));
			const chunk = opts.highWaterMark ?? 256 * 1024;
			let pos = opts.start ?? 0;
			return new ReadableStream({
				async pull(controller) {
					const n = at(s, 'open');
					if (n.dir) throw fsError('EISDIR', 'read', s);
					const end = Math.min(n.size, (opts.end ?? Infinity) + 1, pos + chunk);
					if (pos >= end) {
						controller.close();
						return;
					}
					const bytes = await bytesOf(n, pos, end, s);
					pos += bytes.length;
					controller.enqueue(bytes);
				}
			});
		},
		mkdirSync: readOnly('mkdir'),
		writeFileSync: readOnly('open'),
		appendFileSync: readOnly('open'),
		renameSync: readOnly('rename'),
		rmSync: readOnly('rm'),
		rmdirSync: readOnly('rmdir'),
		unlinkSync: readOnly('unlink'),
		copyFileSync: readOnly('copyfile'),
		cpSync: readOnly('cp')
	};
}

/** One folder at a time: the library's own (doc/WEB-FOLDER.md, "One folder"). */
export function createMounts() {
	/** @type {string | null} the folder's name, once one was picked */
	let name = null;
	/** @type {DirNode | null} its tree, when this visit can read it */
	let tree = null;
	/** @type {Backing | null} */
	let backing = null;
	/** @type {string | null} why the folder cannot be read now */
	let why = null;

	const owns = (/** @type {unknown} */ p) => {
		const s = path.resolve('/', String(p));
		return s === MOUNT_ROOT || s.startsWith(`${MOUNT_ROOT}/`);
	};

	/**
	 * The node at a path under the mount. The mount root lists the folder by
	 * name, backed or not; anything inside a folder that cannot be read now
	 * throws, saying why.
	 * @param {string} p @param {string} syscall
	 * @returns {Node}
	 */
	function at(p, syscall) {
		const s = path.resolve('/', p);
		if (s === MOUNT_ROOT) {
			const root = emptyDir();
			if (name) root.children.set(name, tree ?? emptyDir());
			return root;
		}
		const parts = s.slice(MOUNT_ROOT.length + 1).split('/');
		if (parts[0] !== name) throw fsError('ENOENT', syscall, s);
		if (!tree)
			throw fsError(
				'EACCES',
				syscall,
				s,
				`the folder ${name} cannot be read in this visit (${why ?? 'not chosen yet'})`
			);
		/** @type {Node} */
		let node = tree;
		for (const part of parts.slice(1)) {
			if (!node.dir) throw fsError('ENOTDIR', syscall, s);
			const next = node.children.get(part);
			if (!next) throw fsError('ENOENT', syscall, s);
			node = next;
		}
		return node;
	}

	const fs = mountFs(owns, at);

	const self = {
		fs,
		/**
		 * The folder's backing for this visit: walked once, now, and every read
		 * answers from it. A name other than the one before replaces it.
		 * @param {string} folder @param {Backing} given
		 * @returns {Promise<{ files: number, bytes: number }>}
		 */
		async give(folder, given) {
			const walked =
				given.kind === 'handle' ? await walkHandle(given.handle) : treeOfFiles(given.files);
			name = folder;
			backing = given;
			tree = walked;
			why = null;
			return count(walked);
		},
		/** Walks the backing again (RESCAN): a file changed since the last walk is read anew. */
		async rewalk() {
			if (!backing || !name)
				throw fsError('EACCES', 'scandir', `${MOUNT_ROOT}/${name ?? ''}`, 'no folder to read');
			const was = backing;
			const folder = name;
			try {
				tree = was.kind === 'handle' ? await walkHandle(was.handle) : treeOfFiles(was.files);
			} catch (e) {
				// The folder moved, was renamed or lost its permission since it was
				// read: not an empty folder, a folder this visit cannot read. The
				// screens say so, and the next scan refuses.
				self.withhold(folder, await whyWalkFailed(e, was));
				throw e;
			}
			return count(tree);
		},
		/**
		 * The folder is known by name, but cannot be read this visit: `reason`
		 * says why (not allowed, moved, not chosen again).
		 * @param {string | null} folder @param {string} reason
		 */
		withhold(folder, reason) {
			name = folder;
			tree = null;
			backing = null;
			why = reason;
		},
		/** No folder at all (REMOVE). */
		forget() {
			name = null;
			tree = null;
			backing = null;
			why = null;
		},
		/** The Files this visit read the folder from, to copy in (Firefox's COPY IN); null for a handle. */
		filesToCopy() {
			if (backing?.kind !== 'files') return null;
			return backing.files.map((file) => ({ rel: relOf(file), file }));
		},
		/** What the screens ask: which folder, whether it can be read, and why not. */
		state() {
			return {
				name,
				root: name ? `${MOUNT_ROOT}/${name}` : null,
				readable: tree !== null,
				backing: backing?.kind ?? null,
				why
			};
		}
	};
	return self;
}

/** @param {DirNode} n @returns {{ files: number, bytes: number }} */
function count(n) {
	let files = 0;
	let bytes = 0;
	for (const c of n.children.values()) {
		if (c.dir) {
			const inner = count(c);
			files += inner.files;
			bytes += inner.bytes;
		} else {
			files += 1;
			bytes += c.size;
		}
	}
	return { files, bytes };
}

/** The server worker's one set of mounts, shared by web/fs.js and web/worker.js. */
export const mounts = createMounts();
