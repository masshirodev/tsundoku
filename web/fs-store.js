// A file system on a SQLite table, for the web edition's `node:fs` stand-in
// (web/fs.js, doc/WEB-EDITION.md, "Files"). The server code writes files as it
// does on a computer (an installed extension's APK, a backup), and mostly with
// the `*Sync` calls, so this has to be synchronous: in the server worker the
// table lives in a second database on the same `opfs-sahpool` VFS as the
// library, which is synchronous in a dedicated worker.
//
// Files and directories are rows. Node's semantics and error codes are kept
// call by call (`tests/web/fs.spec.ts` compares each with Node's own fs), so
// server code that handles ENOENT or EEXIST keeps working unchanged.
//
// `createFs(db)` takes any database with better-sqlite3's shape: the web
// edition's stand-in in the browser, better-sqlite3 itself in the spec.
//
// A row's `data` is read only by a call that gives a file's bytes. The listing
// calls (exists, stat, readdir) ask its length: SQLite reads a value whole to
// hand it over, and a folder of chapters is hundreds of megabytes.
//
// A file opened to be written (`open(path, 'w')`, a downloaded chapter) keeps
// its bytes in a file of its own (web/kept-files.js) and its row names it.
// Those can be read asynchronously only, as a picked folder's are.
import { Buffer } from 'buffer';
import { noSpace } from './kept-files.js';
import * as path from './node-path.js';

/**
 * A file or a folder, without its bytes: `kept` names the file that holds
 * them (web/kept-files.js), null when the table does.
 * @typedef {{ path: string, dir: number, size: number, kept: string | null, mtime: number }} Row
 */

const MESSAGES = {
	ENOENT: 'no such file or directory',
	EEXIST: 'file already exists',
	ENOTDIR: 'not a directory',
	EISDIR: 'illegal operation on a directory',
	ENOTEMPTY: 'directory not empty'
};
const ERRNO = { ENOENT: -2, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, ENOTEMPTY: -39 };

/**
 * An error as Node's fs throws it.
 * @param {keyof typeof MESSAGES} code
 * @param {string} syscall
 * @param {string} p
 * @param {string} [dest]
 */
function fsError(code, syscall, p, dest) {
	const e = /** @type {NodeJS.ErrnoException & { dest?: string }} */ (
		new Error(`${code}: ${MESSAGES[code]}, ${syscall} '${p}'${dest ? ` -> '${dest}'` : ''}`)
	);
	Object.assign(e, { errno: ERRNO[code], code, syscall, path: p });
	if (dest) e.dest = dest;
	return e;
}

/** @param {unknown} p */
function toPath(p) {
	if (p instanceof URL) return decodeURIComponent(p.pathname);
	if (p instanceof Uint8Array) return Buffer.from(p).toString('utf8');
	return String(p);
}

/** Absolute and normal, with no trailing slash but the root's. @param {unknown} p */
const norm = (p) => path.resolve('/', toPath(p));

/** @param {unknown} data @param {string | null | undefined} encoding */
function toBytes(data, encoding) {
	if (typeof data === 'string')
		return new Uint8Array(Buffer.from(data, /** @type {BufferEncoding} */ (encoding ?? 'utf8')));
	if (ArrayBuffer.isView(data))
		return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
	throw new TypeError(
		'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView'
	);
}

/** @param {unknown} opts @returns {string | null} */
function encodingOf(opts) {
	if (typeof opts === 'string') return opts;
	const o = /** @type {{ encoding?: string | null } | null | undefined} */ (opts);
	return o?.encoding ?? null;
}

/** @param {Row} row */
function stats(row) {
	const dir = row.dir === 1;
	const mtime = new Date(row.mtime);
	return {
		size: dir ? 4096 : row.size,
		mode: dir ? 0o40755 : 0o100644,
		mtimeMs: row.mtime,
		ctimeMs: row.mtime,
		atimeMs: row.mtime,
		birthtimeMs: row.mtime,
		mtime,
		ctime: mtime,
		atime: mtime,
		birthtime: mtime,
		isFile: () => !dir,
		isDirectory: () => dir,
		isSymbolicLink: () => false
	};
}

/**
 * @param {() => any} getDb a database with better-sqlite3's shape, asked for on first use
 * @param {{ now?: () => number, kept?: import('./kept-files.js').Kept }} [options] `kept` holds
 *   the bytes of a file opened to be written; without it nothing can be
 */
export function createFs(getDb, { now = Date.now, kept } = {}) {
	/** @type {any} */
	let db = null;
	/** @type {Record<string, any>} */
	let q = {};

	function store() {
		if (db) return q;
		db = getDb();
		db.exec(
			'CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, dir INTEGER NOT NULL, data BLOB, mtime REAL NOT NULL)'
		);
		// A table made before files had bytes of their own elsewhere.
		const columns = db.prepare('PRAGMA table_info(files)').all();
		if (!columns.some((/** @type {{ name: string }} */ c) => c.name === 'kept'))
			db.exec('ALTER TABLE files ADD COLUMN kept TEXT; ALTER TABLE files ADD COLUMN size INTEGER');
		const facts = 'path, dir, COALESCE(size, length(data), 0) AS size, kept, mtime';
		q = {
			get: db.prepare(`SELECT ${facts} FROM files WHERE path = ?`),
			data: db.prepare('SELECT data FROM files WHERE path = ?').pluck(),
			put: db.prepare('INSERT OR REPLACE INTO files (path, dir, data, mtime) VALUES (?, ?, ?, ?)'),
			putKept: db.prepare(
				'INSERT OR REPLACE INTO files (path, dir, data, mtime, kept, size) VALUES (?, 0, NULL, ?, ?, ?)'
			),
			move: db.prepare('UPDATE files SET path = ? WHERE path = ?'),
			allKept: db.prepare('SELECT path, kept FROM files WHERE kept IS NOT NULL'),
			del: db.prepare('DELETE FROM files WHERE path = ?'),
			// Everything under a directory: "p/" up to "p0" ('0' is the code after '/').
			under: db.prepare(`SELECT ${facts} FROM files WHERE path >= ? AND path < ? ORDER BY path`),
			delUnder: db.prepare('DELETE FROM files WHERE path >= ? AND path < ?'),
			// A range of a file's bytes. SQLite reads the whole value to give it,
			// so this suits what the table holds: an extension, a backup.
			part: db.prepare(
				'SELECT dir, substr(data, ?, ?) AS part, length(data) AS size, mtime FROM files WHERE path = ?'
			)
		};
		return q;
	}

	/** @param {string} p @returns {Row | null} */
	function entry(p) {
		if (p === '/') return { path: '/', dir: 1, size: 0, kept: null, mtime: 0 };
		return store().get.get(p) ?? null;
	}

	/** The range of paths under a directory. @param {string} p */
	const range = (p) => (p === '/' ? ['/', '0'] : [`${p}/`, `${p}0`]);

	/** @param {string} p @returns {Row[]} */
	const under = (p) => store().under.all(...range(p));

	/** @param {string} p @param {string} syscall */
	function parentDir(p, syscall) {
		const parent = entry(path.dirname(p));
		if (!parent) throw fsError('ENOENT', syscall, p);
		if (parent.dir !== 1) throw fsError('ENOTDIR', syscall, p);
	}

	/** @param {string} p @param {number} dir @param {Uint8Array | null} data */
	const put = (p, dir, data) => {
		const was = entry(p)?.kept;
		store().put.run(p, dir, data, now());
		if (was) void kept?.remove(was);
	};

	/** The table's own bytes of a file. @param {Row} row @param {string} syscall @returns {Uint8Array} */
	function dataOf(row, syscall) {
		if (row.kept)
			throw Object.assign(
				new Error(`node:fs.${syscall}Sync of a kept file is not in the web edition: ${row.path}`),
				{ code: 'ENOTSUP', syscall, path: row.path }
			);
		return store().data.get(row.path) ?? new Uint8Array(0);
	}

	/**
	 * The files under a path whose bytes are elsewhere, itself included: read
	 * before their rows go, so the bytes can follow.
	 * @param {string} p @returns {string[]}
	 */
	const keptAt = (p) => [entry(p), ...under(p)].flatMap((r) => (r?.kept ? [r.kept] : []));

	/** The bytes of files whose rows just went. @param {string[]} files */
	const dropBytes = (files) => Promise.all(files.map((f) => kept?.remove(f)));

	const fs = {
		/** @param {unknown} p */
		existsSync(p) {
			try {
				return entry(norm(p)) !== null;
			} catch {
				return false;
			}
		},

		/** @param {unknown} p @param {{ recursive?: boolean } | number} [opts] */
		mkdirSync(p, opts) {
			const target = norm(p);
			const recursive = typeof opts === 'object' && opts?.recursive === true;
			if (!recursive) {
				if (entry(target)) throw fsError('EEXIST', 'mkdir', target);
				parentDir(target, 'mkdir');
				put(target, 1, null);
				return undefined;
			}
			/** @type {string | undefined} */
			let first;
			let at = '';
			for (const part of target.split('/').filter(Boolean)) {
				at += `/${part}`;
				const e = entry(at);
				if (e && e.dir !== 1) throw fsError('ENOTDIR', 'mkdir', target);
				if (!e) {
					put(at, 1, null);
					first ??= at;
				}
			}
			return first;
		},

		/** @param {unknown} p @param {unknown} data @param {unknown} [opts] */
		writeFileSync(p, data, opts) {
			const target = norm(p);
			const flag =
				typeof opts === 'object' && opts ? /** @type {{ flag?: string }} */ (opts).flag : undefined;
			if (flag?.startsWith('a')) return fs.appendFileSync(p, data, opts);
			const e = entry(target);
			if (e?.dir === 1) throw fsError('EISDIR', 'open', target);
			parentDir(target, 'open');
			put(target, 0, toBytes(data, encodingOf(opts)));
		},

		/** @param {unknown} p @param {unknown} data @param {unknown} [opts] */
		appendFileSync(p, data, opts) {
			const target = norm(p);
			const e = entry(target);
			if (e?.dir === 1) throw fsError('EISDIR', 'open', target);
			if (!e) parentDir(target, 'open');
			const before = e ? dataOf(e, 'appendFile') : new Uint8Array(0);
			const more = toBytes(data, encodingOf(opts));
			const both = new Uint8Array(before.length + more.length);
			both.set(before);
			both.set(more, before.length);
			put(target, 0, both);
		},

		/** @param {unknown} p @param {unknown} [opts] */
		readFileSync(p, opts) {
			const target = norm(p);
			const e = entry(target);
			if (!e) throw fsError('ENOENT', 'open', target);
			if (e.dir === 1) throw fsError('EISDIR', 'read', target);
			const buf = Buffer.from(dataOf(e, 'readFile'));
			const enc = encodingOf(opts);
			return enc ? buf.toString(/** @type {BufferEncoding} */ (enc)) : buf;
		},

		/** @param {unknown} from @param {unknown} to */
		renameSync(from, to) {
			const a = norm(from);
			const b = norm(to);
			const src = entry(a);
			if (!src) throw fsError('ENOENT', 'rename', a, b);
			if (a === b) return;
			const parent = entry(path.dirname(b));
			if (!parent) throw fsError('ENOENT', 'rename', a, b);
			if (parent.dir !== 1) throw fsError('ENOTDIR', 'rename', a, b);
			const dest = entry(b);
			store();
			db.transaction(() => {
				if (src.dir !== 1) {
					if (dest?.dir === 1) throw fsError('EISDIR', 'rename', a, b);
					if (dest) q.del.run(b);
					q.move.run(b, a);
					return;
				}
				if (dest && dest.dir !== 1) throw fsError('ENOTDIR', 'rename', a, b);
				if (dest && under(b).length > 0) throw fsError('ENOTEMPTY', 'rename', a, b);
				if (b.startsWith(`${a}/`))
					throw Object.assign(new Error(`EINVAL: invalid argument, rename '${a}' -> '${b}'`), {
						code: 'EINVAL',
						errno: -22,
						syscall: 'rename',
						path: a,
						dest: b
					});
				if (dest) q.del.run(b);
				for (const r of [src, ...under(a)]) q.move.run(b + r.path.slice(a.length), r.path);
			})();
			// Only once the rename stands: a file replaced takes its bytes with it.
			if (src.dir !== 1 && dest?.kept) void kept?.remove(dest.kept);
		},

		/** @param {unknown} p @param {{ recursive?: boolean, force?: boolean }} [opts] */
		rmSync(p, opts = {}) {
			const target = norm(p);
			const e = entry(target);
			if (!e) {
				if (opts.force) return;
				throw fsError('ENOENT', 'lstat', target);
			}
			if (e.dir === 1) {
				if (!opts.recursive)
					throw Object.assign(
						new Error(`Path is a directory: rm returned EISDIR (is a directory) ${target}`),
						{
							code: 'ERR_FS_EISDIR',
							errno: 21,
							syscall: 'rm',
							path: target
						}
					);
				const bytes = keptAt(target);
				db.transaction(() => {
					q.delUnder.run(...range(target));
					if (target !== '/') q.del.run(target);
				})();
				return void dropBytes(bytes);
			}
			store().del.run(target);
			if (e.kept) void dropBytes([e.kept]);
		},

		/** @param {unknown} p */
		rmdirSync(p) {
			const target = norm(p);
			const e = entry(target);
			if (!e) throw fsError('ENOENT', 'rmdir', target);
			if (e.dir !== 1) throw fsError('ENOTDIR', 'rmdir', target);
			if (under(target).length > 0) throw fsError('ENOTEMPTY', 'rmdir', target);
			store().del.run(target);
		},

		/** @param {unknown} p */
		unlinkSync(p) {
			const target = norm(p);
			const e = entry(target);
			if (!e) throw fsError('ENOENT', 'unlink', target);
			if (e.dir === 1) throw fsError('EISDIR', 'unlink', target);
			store().del.run(target);
			if (e.kept) void dropBytes([e.kept]);
		},

		/** @param {unknown} p @param {{ withFileTypes?: boolean } | string} [opts] */
		readdirSync(p, opts) {
			const target = norm(p);
			const e = entry(target);
			if (!e) throw fsError('ENOENT', 'scandir', target);
			if (e.dir !== 1) throw fsError('ENOTDIR', 'scandir', target);
			const children = under(target).filter((r) => path.dirname(r.path) === target);
			if (typeof opts === 'object' && opts?.withFileTypes)
				return children.map((r) => ({
					name: path.basename(r.path),
					parentPath: target,
					path: target,
					isFile: () => r.dir !== 1,
					isDirectory: () => r.dir === 1,
					isSymbolicLink: () => false
				}));
			return children.map((r) => path.basename(r.path));
		},

		/** @param {unknown} p @param {{ throwIfNoEntry?: boolean }} [opts] */
		statSync(p, opts) {
			const target = norm(p);
			const e = entry(target);
			if (!e) {
				if (opts?.throwIfNoEntry === false) return undefined;
				throw fsError('ENOENT', 'stat', target);
			}
			return stats(e);
		},

		/** @param {unknown} from @param {unknown} to */
		copyFileSync(from, to) {
			const a = norm(from);
			const b = norm(to);
			const src = entry(a);
			if (!src) throw fsError('ENOENT', 'copyfile', a, b);
			if (src.dir === 1) throw fsError('EISDIR', 'copyfile', a, b);
			if (entry(b)?.dir === 1) throw fsError('EISDIR', 'copyfile', a, b);
			parentDir(b, 'copyfile');
			put(b, 0, dataOf(src, 'copyFile'));
		},

		/**
		 * `length` bytes from `position` of a file, or fewer at its end.
		 * @param {string} target @param {number} position @param {number} length @param {string} syscall
		 * @returns {Uint8Array<ArrayBuffer>}
		 */
		readRange(target, position, length, syscall) {
			if (target === '/') throw fsError('EISDIR', syscall, target);
			const row = store().part.get(position + 1, length, target);
			if (!row) throw fsError('ENOENT', syscall, target);
			if (row.dir === 1) throw fsError('EISDIR', syscall, target);
			return row.part ? new Uint8Array(row.part) : new Uint8Array(0);
		},

		/**
		 * Up to `length` bytes from `position`, wherever the file's bytes are.
		 * @param {string} target @param {number} position @param {number} length @param {string} syscall
		 * @returns {Promise<Uint8Array<ArrayBuffer>>}
		 */
		async readAt(target, position, length, syscall) {
			const row = entry(target);
			if (!row?.kept) return fs.readRange(target, position, length, syscall);
			const end = Math.min(row.size, position + length);
			return end <= position
				? new Uint8Array(0)
				: /** @type {NonNullable<typeof kept>} */ (kept).read(row.kept, position, end);
		},

		/**
		 * A web ReadableStream of a file, in pieces read as they
		 * are pulled: `Readable.toWeb` (web/stream.js) hands it on. A missing
		 * file errors the stream, as Node's emits an error.
		 * @param {unknown} p @param {{ start?: number, end?: number, highWaterMark?: number }} [opts]
		 */
		createReadStream(p, opts = {}) {
			const target = norm(p);
			const chunk = opts.highWaterMark ?? 64 * 1024;
			let at = opts.start ?? 0;
			const end = opts.end ?? Infinity;
			return new ReadableStream({
				async pull(controller) {
					const want = Math.min(chunk, end - at + 1);
					const bytes = want > 0 ? await fs.readAt(target, at, want, 'read') : new Uint8Array(0);
					if (bytes.length === 0) {
						controller.close();
						return;
					}
					at += bytes.length;
					controller.enqueue(bytes);
				}
			});
		},

		/**
		 * The space left. A browser says how much a site may store only
		 * asynchronously (navigator.storage.estimate), and its quota is large
		 * (Chrome: usage plus 10 GiB), so a check for room always passes here;
		 * a write past the quota fails at the write.
		 */
		statfsSync() {
			const blocks = 2 ** 31;
			return { type: 0, bsize: 4096, blocks, bfree: blocks, bavail: blocks, files: 0, ffree: 0 };
		}
	};

	/** @param {unknown} from @param {unknown} to @param {{ recursive?: boolean }} [opts] */
	function cpSync(from, to, opts = {}) {
		const a = norm(from);
		const b = norm(to);
		const src = entry(a);
		if (!src) throw fsError('ENOENT', 'lstat', a);
		if (src.dir !== 1) return fs.copyFileSync(a, b);
		if (!opts.recursive)
			throw Object.assign(new Error(`Recursive option is required to copy a directory: ${a}`), {
				code: 'ERR_FS_EISDIR'
			});
		fs.mkdirSync(b, { recursive: true });
		for (const r of under(a)) {
			const there = b + r.path.slice(a.length);
			if (r.dir === 1) fs.mkdirSync(there, { recursive: true });
			else put(there, 0, dataOf(r, 'cp'));
		}
	}

	/**
	 * Whether the files' table refused a row for want of room. SQLite's pool in
	 * a browser (sqlite-wasm's `opfs-sahpool`) says a write the browser refused
	 * as an I/O error, or as a full database, by its number alone: the error
	 * the statement throws has a `resultCode` and no `code`, so nothing that
	 * asks a code (src/lib/web/room.ts' `isFull`) would know it. Measured in
	 * Chromium with its quota made small: `SQLITE_IOERR` (10) as a page's row
	 * was written.
	 * @param {unknown} e
	 */
	const refusedForRoom = (e) => {
		const { resultCode, code } = /** @type {{ resultCode?: unknown, code?: unknown }} */ (e ?? {});
		const primary = typeof resultCode === 'number' ? resultCode & 0xff : null;
		return primary === 10 || primary === 13 || /^SQLITE_(IOERR|FULL)/.test(String(code ?? ''));
	};

	/**
	 * A file opened to be written. It is there once it is closed, whole: Node
	 * shows it from the open on, and its callers write beside a file's place
	 * and rename, so none looks before.
	 * @param {string} target
	 */
	async function writing(target) {
		if (entry(target)?.dir === 1) throw fsError('EISDIR', 'open', target);
		parentDir(target, 'open');
		const bytes = /** @type {NonNullable<typeof kept>} */ (kept);
		const { file, writer } = await bytes.create();
		let failed = false;
		let closed = false;
		return {
			/** @param {Uint8Array} data */
			async write(data) {
				try {
					writer.write(data);
				} catch (e) {
					failed = true;
					throw e;
				}
				return { bytesWritten: data.byteLength, buffer: data };
			},
			async close() {
				if (closed) return;
				closed = true;
				if (failed) return writer.abandon();
				try {
					const size = await writer.close();
					const was = entry(target)?.kept;
					parentDir(target, 'open');
					store().putKept.run(target, now(), file, size);
					if (was) await bytes.remove(was);
				} catch (e) {
					await writer.abandon();
					// Said as Node says a full disk, as the bytes' own refusal is.
					throw refusedForRoom(e) ? noSpace(e) : e;
				}
			}
		};
	}

	/**
	 * Makes the rows and the bytes agree after a visit that ended midway: drops
	 * the bytes no row names, and the rows whose bytes are gone. Before
	 * anything is written this visit.
	 * @returns {Promise<{ bytes: number, rows: number }>} how many of each went
	 */
	async function tidy() {
		if (!kept) return { bytes: 0, rows: 0 };
		const there = await kept.names();
		const rows = /** @type {{ path: string, kept: string }[]} */ (store().allKept.all());
		const named = new Set(rows.map((r) => r.kept));
		const lost = rows.filter((r) => !there.has(r.kept));
		for (const r of lost) q.del.run(r.path);
		const loose = [...there].filter((f) => !named.has(f));
		await dropBytes(loose);
		return { bytes: loose.length, rows: lost.length };
	}

	/** @template {(...args: any[]) => any} F @param {F} fn @returns {(...args: Parameters<F>) => Promise<ReturnType<F>>} */
	const later =
		(fn) =>
		async (...args) =>
			fn(...args);

	const promises = {
		stat: later(fs.statSync),
		lstat: later(fs.statSync),
		/** @param {unknown} p @param {unknown} [opts] */
		readFile: async (p, opts) => {
			const target = norm(p);
			const e = entry(target);
			if (!e?.kept) return fs.readFileSync(p, opts);
			const buf = Buffer.from(await fs.readAt(target, 0, e.size, 'read'));
			const enc = encodingOf(opts);
			return enc ? buf.toString(/** @type {BufferEncoding} */ (enc)) : buf;
		},
		readdir: later(fs.readdirSync),
		mkdir: later(fs.mkdirSync),
		writeFile: later(fs.writeFileSync),
		appendFile: later(fs.appendFileSync),
		/**
		 * As `rmSync`, and answers once the bytes have gone too.
		 * @param {unknown} p @param {{ recursive?: boolean, force?: boolean }} [opts]
		 */
		rm: async (p, opts) => {
			const bytes = keptAt(norm(p));
			fs.rmSync(p, opts);
			await dropBytes(bytes);
		},
		rmdir: later(fs.rmdirSync),
		rename: later(fs.renameSync),
		unlink: async (/** @type {unknown} */ p) => {
			const bytes = entry(norm(p))?.kept;
			fs.unlinkSync(p);
			if (bytes) await dropBytes([bytes]);
		},
		copyFile: later(fs.copyFileSync),
		cp: later(cpSync),
		/**
		 * A file opened for reading: the FileHandle calls src/lib/server/zip.ts,
		 * the page reader and the covers make (`read` at a position, `stat`,
		 * `close`); or, with `w`, a new file written from its start to its end
		 * (`write`, then `close`), whose bytes are kept outside the table.
		 * @param {unknown} p @param {string | number} [flags]
		 */
		open: async (p, flags = 'r') => {
			const target = norm(p);
			if (flags === 'w' && kept) return /** @type {any} */ (await writing(target));
			if (flags !== 'r')
				throw new Error(
					`node:fs/promises.open with flags ${String(flags)} is not in the web edition`
				);
			const e = entry(target);
			if (!e) throw fsError('ENOENT', 'open', target);
			let cursor = 0;
			let closed = false;
			const live = () => {
				if (closed)
					throw Object.assign(new Error('file closed'), { code: 'EBADF', syscall: 'read' });
			};
			return {
				/**
				 * @param {Uint8Array<ArrayBuffer>} buffer @param {number} [offset] @param {number} [length] @param {number | null} [position]
				 */
				async read(buffer, offset = 0, length = buffer.byteLength - offset, position = null) {
					live();
					const from = typeof position === 'number' && position >= 0 ? position : cursor;
					const bytes = await fs.readAt(target, from, length, 'read');
					buffer.set(bytes, offset);
					if (!(typeof position === 'number' && position >= 0)) cursor += bytes.length;
					return { bytesRead: bytes.length, buffer };
				},
				async stat() {
					live();
					const now = entry(target);
					if (!now) throw fsError('ENOENT', 'fstat', target);
					return stats(now);
				},
				async close() {
					closed = true;
				}
			};
		},
		/** @param {unknown} p */
		access: async (p) => {
			if (!fs.existsSync(p)) throw fsError('ENOENT', 'access', norm(p));
		}
	};

	return { ...fs, lstatSync: fs.statSync, cpSync, promises, tidy };
}
