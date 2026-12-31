/**
 * Large files' bytes outside the files' table (web/kept-files.js) and the rows
 * that name them (web/fs-store.js; doc/WEB-EDITION.md, "Files"): written whole
 * before they are named, read as slices, gone with their row, and put right
 * after a visit that ended midway.
 *
 * The storage is a stand-in for OPFS with the habits the code meets: names are
 * answered asynchronously, a file being written or removed is locked to anyone
 * else (NoModificationAllowedError, as Chromium answered a second removal of a
 * chapter's file while the first was under way), and a write past the quota
 * either throws QuotaExceededError or comes up short.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BetterSqlite from 'better-sqlite3';
import { createKept, KEPT_FOLDER } from '../../web/kept-files.js';
import { createFs } from '../../web/fs-store.js';

const named = (name: string) => Object.assign(new Error(name), { name });

/** A site's storage: one folder of files, and how much it may hold. */
function storage(quota = Infinity, shortWrites = false) {
	const files = new Map<string, { bytes: Uint8Array; open: boolean }>();
	/** Removals under way, each asked of the folder, and names to refuse once. */
	const going = new Set<string>();
	const removals: string[] = [];
	const refuse = new Set<string>();
	const used = () => [...files.values()].reduce((n, f) => n + f.bytes.length, 0);
	const folder = {
		async getFileHandle(name: string, opts: { create?: boolean } = {}) {
			if (!files.has(name)) {
				if (!opts.create) throw named('NotFoundError');
				files.set(name, { bytes: new Uint8Array(0), open: false });
			}
			const f = files.get(name)!;
			return {
				async createSyncAccessHandle() {
					if (f.open) throw named('NoModificationAllowedError');
					f.open = true;
					return {
						write(data: Uint8Array, { at }: { at: number }) {
							const room = quota - used();
							const n = Math.min(data.length, Math.max(0, room));
							if (n < data.length && !shortWrites) throw named('QuotaExceededError');
							const next = new Uint8Array(Math.max(f.bytes.length, at + n));
							next.set(f.bytes);
							next.set(data.subarray(0, n), at);
							f.bytes = next;
							return n;
						},
						flush() {},
						close: () => void (f.open = false)
					};
				},
				getFile: async () => new Blob([f.bytes as Uint8Array<ArrayBuffer>])
			};
		},
		async removeEntry(name: string) {
			removals.push(name);
			if (!files.has(name)) throw named('NotFoundError');
			// Held by a writer, by another removal under way, or refused once on purpose.
			if (files.get(name)!.open || going.has(name) || refuse.delete(name))
				throw named('NoModificationAllowedError');
			going.add(name);
			await new Promise((r) => setTimeout(r, 5));
			going.delete(name);
			files.delete(name);
		},
		async *keys() {
			yield* [...files.keys()];
		}
	};
	const asked: string[] = [];
	const root = async () => ({
		async getDirectoryHandle(name: string) {
			asked.push(name);
			return folder;
		}
	});
	return { root, files, used, asked, removals, refuse };
}

type Disk = ReturnType<typeof storage>;
let disk: Disk;
let db: BetterSqlite.Database;
const opened = (on: Disk = disk) => createFs(() => db, { kept: createKept(on.root), now: () => 7 });

beforeEach(() => {
	disk = storage();
	db = new BetterSqlite(':memory:');
});

const bytes = (n: number, of = 1) => new Uint8Array(n).fill(of);

async function write(fs: ReturnType<typeof opened>, path: string, ...parts: Uint8Array[]) {
	const fh = await fs.promises.open(path, 'w');
	try {
		for (const p of parts) await fh.write(p);
	} finally {
		await fh.close();
	}
}

describe('a file opened to be written', () => {
	it('keeps its bytes beside the pool’s folder, and only its name and size in the table', async () => {
		const fs = opened();
		fs.mkdirSync('/lib');
		await write(fs, '/lib/a.cbz', bytes(5, 1), bytes(3, 2));
		expect(disk.asked).toEqual([KEPT_FOLDER]);
		expect(KEPT_FOLDER).not.toBe('tsundoku');
		expect(db.prepare('SELECT path, data, size FROM files WHERE kept IS NOT NULL').all()).toEqual([
			{ path: '/lib/a.cbz', data: null, size: 8 }
		]);
		expect(fs.statSync('/lib/a.cbz')!.size).toBe(8);
		expect(fs.readdirSync('/lib')).toEqual(['a.cbz']);
		expect([...(await fs.promises.readFile('/lib/a.cbz'))]).toEqual([1, 1, 1, 1, 1, 2, 2, 2]);
	});

	it('is read a range at a time, at a position and from where the last read ended', async () => {
		const fs = opened();
		await write(
			fs,
			'/a',
			Uint8Array.from({ length: 10 }, (_, i) => i)
		);
		const fh = await fs.promises.open('/a');
		const into = new Uint8Array(4);
		expect(await fh.read(into, 0, 4, 8)).toMatchObject({ bytesRead: 2 });
		expect([...into.slice(0, 2)]).toEqual([8, 9]);
		await fh.read(into, 0, 4);
		await fh.read(into, 0, 4);
		expect([...into]).toEqual([4, 5, 6, 7]);
		await fh.close();
		const streamed = await new Response(
			fs.createReadStream('/a', { start: 2, end: 6, highWaterMark: 2 })
		).bytes();
		expect([...streamed]).toEqual([2, 3, 4, 5, 6]);
	});

	it('refuses a synchronous read by name, as a picked folder does', async () => {
		const fs = opened();
		await write(fs, '/a', bytes(2));
		for (const call of [
			() => fs.readFileSync('/a'),
			() => fs.copyFileSync('/a', '/b'),
			() => fs.appendFileSync('/a', 'x')
		])
			expect(call).toThrow(expect.objectContaining({ code: 'ENOTSUP' }));
	});

	it('is not there until it is closed, and refuses a folder that is not there', async () => {
		const fs = opened();
		const fh = await fs.promises.open('/a', 'w');
		expect(fs.existsSync('/a')).toBe(false);
		await fh.close();
		expect(fs.existsSync('/a')).toBe(true);
		await expect(fs.promises.open('/none/a', 'w')).rejects.toMatchObject({ code: 'ENOENT' });
		expect(disk.files.size).toBe(1);
	});

	it('renames by its row alone, and a file replaced takes its bytes along', async () => {
		const fs = opened();
		await write(fs, '/a.partial', bytes(3, 1));
		await write(fs, '/a', bytes(9, 9));
		const [first] = disk.files.keys();
		fs.renameSync('/a.partial', '/a');
		await vi.waitFor(() => expect([...disk.files.keys()]).toEqual([first]));
		expect(fs.readdirSync('/')).toEqual(['a']);
		expect((await fs.promises.readFile('/a')).length).toBe(3);
	});

	it('moves with a folder renamed above it', async () => {
		const fs = opened();
		fs.mkdirSync('/one/two', { recursive: true });
		await write(fs, '/one/two/a', bytes(4));
		fs.renameSync('/one', '/uno');
		expect((await fs.promises.readFile('/uno/two/a')).length).toBe(4);
		expect(fs.existsSync('/one/two/a')).toBe(false);
	});

	it('gives its space back when it goes, alone or with its folder, awaited or not', async () => {
		const fs = opened();
		fs.mkdirSync('/s');
		for (const n of ['a', 'b', 'c', 'd']) await write(fs, `/s/${n}`, bytes(100));
		expect(disk.used()).toBe(400);
		await fs.promises.rm('/s/a');
		expect(disk.used()).toBe(300);
		await fs.promises.unlink('/s/b');
		expect(disk.used()).toBe(200);
		fs.rmSync('/s/c');
		await vi.waitFor(() => expect(disk.used()).toBe(100));
		await fs.promises.rm('/s', { recursive: true });
		expect(disk.used()).toBe(0);
	});

	it('rm answers once its bytes are gone, asking the folder once though rmSync began it', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const fs = opened();
			await write(fs, '/a', bytes(100));
			const [file] = disk.files.keys();
			await fs.promises.rm('/a');
			expect(disk.used()).toBe(0);
			expect(disk.removals).toEqual([file]);
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it('bytes the browser would not remove are asked again at the next write, not only at the next start', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const fs = opened();
			await write(fs, '/a', bytes(100));
			const [file] = disk.files.keys();
			disk.refuse.add(file);
			await fs.promises.rm('/a');
			expect(disk.used()).toBe(100);
			expect(warn).toHaveBeenCalledTimes(1);
			// The next file written asks again, and it goes.
			await write(fs, '/b', bytes(10));
			await vi.waitFor(() => expect(disk.used()).toBe(10));
			expect(disk.removals.filter((f) => f === file)).toHaveLength(2);
			expect(fs.existsSync('/a')).toBe(false);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it('a small file written over it takes its place, and its bytes go', async () => {
		const fs = opened();
		await write(fs, '/a', bytes(50));
		fs.writeFileSync('/a', 'small');
		expect(fs.readFileSync('/a', 'utf8')).toBe('small');
		expect(fs.statSync('/a')!.size).toBe(5);
		await vi.waitFor(() => expect(disk.used()).toBe(0));
	});
});

describe('a full quota', () => {
	it.each([
		['throws', false],
		['comes up short', true]
	])('says ENOSPC when a write %s, and leaves neither a row nor bytes', async (_, short) => {
		disk = storage(100, short);
		const fs = opened();
		await write(fs, '/kept', bytes(60));
		await expect(write(fs, '/a', bytes(30), bytes(30))).rejects.toMatchObject({ code: 'ENOSPC' });
		expect(fs.existsSync('/a')).toBe(false);
		expect(disk.used()).toBe(60);
		// And the file there before is as it was.
		await expect(write(fs, '/kept', bytes(60))).rejects.toMatchObject({ code: 'ENOSPC' });
		expect((await fs.promises.readFile('/kept')).length).toBe(60);
	});
});

describe('a row the files’ table is refused', () => {
	/**
	 * As sqlite-wasm's pool says a write the browser refused: an I/O error by
	 * its number alone (`resultCode`, no `code`), or the plain full one.
	 */
	const sqliteSays = (resultCode: number) =>
		Object.assign(new Error(`sqlite3 result code ${resultCode}`), {
			name: 'SQLite3Error',
			resultCode
		});
	/** The table's writes of a kept file's row throw `e`, the rest as they are. */
	function refuseRows(e: Error) {
		const prepare = db.prepare.bind(db);
		vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
			const stmt = prepare(sql);
			if (!/INSERT OR REPLACE INTO files \(path, dir, data, mtime, kept, size\)/.test(sql))
				return stmt;
			return new Proxy(stmt, {
				get: (t, k) =>
					k === 'run'
						? () => {
								throw e;
							}
						: Reflect.get(t, k)
			});
		}) as typeof db.prepare);
	}

	it.each([
		['an I/O error', 10],
		['an I/O error of a write', 778],
		['a full one', 13]
	])(
		'says ENOSPC for %s, as a full disk is said, and leaves neither a row nor bytes',
		async (_, rc) => {
			const said = sqliteSays(rc);
			refuseRows(said);
			const fs = opened();
			await expect(write(fs, '/a', bytes(30))).rejects.toMatchObject({
				code: 'ENOSPC',
				cause: said
			});
			expect(fs.existsSync('/a')).toBe(false);
			expect(disk.used()).toBe(0);
		}
	);

	it('passes any other refusal on as it was', async () => {
		const said = sqliteSays(19);
		refuseRows(said);
		const fs = opened();
		await expect(write(fs, '/a', bytes(30))).rejects.toBe(said);
		expect(disk.used()).toBe(0);
	});
});

describe('after a visit that ended midway', () => {
	it('drops the bytes no row names, and a row whose bytes are gone', async () => {
		const before = opened();
		await write(before, '/whole', bytes(10));
		await write(before, '/lost', bytes(10));
		const lost = [...disk.files.keys()][1];
		// A tab closed while a chapter was being written: bytes, and no row.
		disk.files.set('half', { bytes: bytes(500), open: false });
		disk.files.delete(lost);
		expect(await opened().tidy()).toEqual({ bytes: 1, rows: 1 });
		expect(before.readdirSync('/')).toEqual(['whole']);
		expect(disk.used()).toBe(10);
		expect(await opened().tidy()).toEqual({ bytes: 0, rows: 0 });
	});

	it('opens a table made before files had bytes elsewhere, its files as they were', async () => {
		db.exec(
			`CREATE TABLE files (path TEXT PRIMARY KEY, dir INTEGER NOT NULL, data BLOB, mtime REAL NOT NULL);
			INSERT INTO files VALUES ('/old.apk', 0, x'010203', 1)`
		);
		const fs = opened();
		expect(fs.statSync('/old.apk')!.size).toBe(3);
		expect([...fs.readFileSync('/old.apk')]).toEqual([1, 2, 3]);
		await write(fs, '/new.cbz', bytes(4));
		expect(fs.readdirSync('/')).toEqual(['new.cbz', 'old.apk']);
		expect([...opened().readFileSync('/old.apk')]).toEqual([1, 2, 3]);
	});
});

describe('the listing calls', () => {
	it('never read a file’s bytes from the table', () => {
		const asked: string[] = [];
		const spied = {
			exec: (sql: string) => db.exec(sql),
			transaction: (fn: () => void) => db.transaction(fn),
			prepare: (sql: string) => {
				const s = db.prepare(sql);
				const noting = (call: 'get' | 'all' | 'run') =>
					((...a: never[]) => {
						asked.push(sql);
						return s[call](...a);
					}) as never;
				return {
					get: noting('get'),
					all: noting('all'),
					run: noting('run'),
					pluck: () => ({
						get: (...a: never[]) => {
							asked.push(sql);
							return s.pluck().get(...a);
						}
					})
				};
			}
		};
		const fs = createFs(() => spied);
		fs.mkdirSync('/d');
		fs.writeFileSync('/d/a', 'x');
		asked.length = 0;
		fs.existsSync('/d/a');
		fs.statSync('/d/a');
		fs.readdirSync('/d', { withFileTypes: true });
		fs.renameSync('/d', '/e');
		fs.rmSync('/e', { recursive: true });
		expect(asked.length).toBeGreaterThan(4);
		// `data` only ever inside length(), which SQLite answers without reading it.
		for (const sql of asked) expect(sql.replaceAll('length(data)', '')).not.toMatch(/\bdata\b/);
	});
});
