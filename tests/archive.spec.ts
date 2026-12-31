import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	truncateSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The web edition's fs has no `utimes`: its stand-in throws as it is called
 * (web/node-stubs.js). And its `writeFile` puts a file's bytes in a table row
 * on the server worker's thread, so the cache must never call it: counted.
 * And every file handle opened and not yet closed, so none is left open, and
 * every one opened, so a case can tell a reader has come and gone. And the
 * most bytes one read through a handle was asked for. And each file read
 * whole with `readFile`, by path: a whole archive read so sits in memory
 * beside the decoder's own copy. And a failure the file's backing can give,
 * on the paths that start with `path`: its open, its handle's `stat`, the
 * `at`th read or write through a handle (from 1, counted across handles),
 * the close of the `at`th handle written (the tab's row is written there:
 * web/fs-store.js' `putKept`), or an `rm` that removes nothing, each thrown
 * as node:fs throws an I/O error, with `code`. And every `rename`, a
 * statement on the tab's table of files each.
 */
type Failing = {
	path: string;
	on: 'open' | 'stat' | 'read' | 'write' | 'close' | 'rm';
	at?: number;
	code?: string;
	seen?: number;
};
const web = vi.hoisted(() => ({
	noUtimes: false,
	writeFiles: 0,
	readFiles: new Map<string, number>(),
	handles: 0,
	opens: 0,
	mostRead: 0,
	renames: 0,
	failing: null as Failing | Failing[] | null
}));
const ioError = vi.hoisted(
	() => (f: Failing) =>
		Object.assign(new Error(`${f.code ?? 'EIO'}: i/o error, ${f.on} '${f.path}'`), {
			code: f.code ?? 'EIO'
		})
);
/** The failing set for `path` and `on`, if this is the time it fails. */
const failsNow = vi.hoisted(
	() =>
		(path: unknown, on: Failing['on'], counted = true): Failing | null => {
			const all = web.failing === null ? [] : [web.failing].flat();
			const f = all.find((f) => f.on === on && String(path).startsWith(f.path));
			if (!f) return null;
			if (!counted) return f;
			f.seen = (f.seen ?? 0) + 1;
			return f.seen === (f.at ?? 1) ? f : null;
		}
);
vi.mock('node:fs/promises', async (real) => {
	const fs = await real<typeof import('node:fs/promises')>();
	return {
		...fs,
		utimes: (...a: Parameters<typeof fs.utimes>) => {
			if (web.noUtimes) throw new Error('node:fs/promises.utimes is not in the web edition');
			return fs.utimes(...a);
		},
		writeFile: (...a: Parameters<typeof fs.writeFile>) => {
			web.writeFiles++;
			return fs.writeFile(...a);
		},
		rename: (...a: Parameters<typeof fs.rename>) => {
			web.renames++;
			return fs.rename(...a);
		},
		rm: (...a: Parameters<typeof fs.rm>) => {
			const f = failsNow(a[0], 'rm');
			return f ? Promise.reject(ioError(f)) : fs.rm(...a);
		},
		readFile: ((...a: Parameters<typeof fs.readFile>) => {
			const path = String(a[0]);
			web.readFiles.set(path, (web.readFiles.get(path) ?? 0) + 1);
			return fs.readFile(...a);
		}) as typeof fs.readFile,
		open: async (...a: Parameters<typeof fs.open>) => {
			const at = a[0];
			const opened = failsNow(at, 'open', false);
			if (opened) throw ioError(opened);
			const fh = await fs.open(...a);
			web.handles++;
			web.opens++;
			const read = fh.read.bind(fh) as (...r: unknown[]) => ReturnType<typeof fh.read>;
			fh.read = ((...r: unknown[]) => {
				// (buffer, offset, length, position), as every reader here calls it.
				if (typeof r[2] === 'number') web.mostRead = Math.max(web.mostRead, r[2]);
				const f = failsNow(at, 'read');
				return f ? Promise.reject(ioError(f)) : read(...r);
			}) as typeof fh.read;
			const write = fh.write.bind(fh) as (...w: unknown[]) => ReturnType<typeof fh.write>;
			fh.write = ((...w: unknown[]) => {
				const f = failsNow(at, 'write');
				return f ? Promise.reject(ioError(f)) : write(...w);
			}) as typeof fh.write;
			const stat = fh.stat.bind(fh) as (...r: unknown[]) => ReturnType<typeof fh.stat>;
			fh.stat = ((...r: unknown[]) => {
				const f = failsNow(at, 'stat', false);
				return f ? Promise.reject(ioError(f)) : stat(...r);
			}) as typeof fh.stat;
			const closing = a[1] === 'w' ? failsNow(at, 'close') : null;
			const close = fh.close.bind(fh);
			// Counted as closed once it is: what comes after the close in its
			// caller runs before a check that follows a turn of the event loop.
			fh.close = () =>
				close()
					.finally(() => web.handles--)
					.then(() => {
						if (closing) throw ioError(closing);
					});
			return fh;
		}
	};
});

const dir = mkdtempSync(join(tmpdir(), 'tsundoku-archive-'));
process.env.COVER_DIR = join(dir, 'covers');
const { formatOf, formatOfFile } = await import('$lib/server/archive/format');
const { comicCache, ComicError, infoPath, keptInfo, unpacked } =
	await import('$lib/server/archive/cache');

/**
 * What a comic's file is, and the cache every archive that isn't a ZIP is
 * unpacked to (doc/IMPORT-FORMATS.md, "Loose comics"). Made-up bytes only.
 */
const latin = (s: string) => Buffer.from(s, 'latin1');
let n = 0;
const file = (data: Uint8Array, name = `f${++n}.cbz`) => {
	const path = join(dir, name);
	writeFileSync(path, data);
	return path;
};

beforeEach(() => rmSync(comicCache(), { recursive: true, force: true }));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('what a file is, by its bytes', () => {
	it('tells each format by how it starts, whatever it is called', async () => {
		expect(formatOf(latin('PK\x03\x04rest'))).toBe('zip');
		// A ZIP with nothing in it is its end record alone.
		expect(formatOf(latin('PK\x05\x06' + '\0'.repeat(18)))).toBe('zip');
		expect(formatOf(latin('Rar!\x1a\x07\x00'))).toBe('rar');
		expect(formatOf(latin('Rar!\x1a\x07\x01\x00'))).toBe('rar');
		expect(formatOf(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]))).toBe('7z');
		expect(formatOf(latin('%PDF-1.7\n'))).toBe('pdf');
		// The name decides nothing: a 7z called CBZ, a PDF called CBR.
		const seven = file(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]), 'a 7z.cbz');
		const pdf = file(latin('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'), 'a pdf.cbr');
		const rar = file(latin('Rar!\x1a\x07\x01\x00'), 'a rar.cbz');
		const zip = file(latin('PK\x03\x04'), 'a zip.cbr');
		expect(await Promise.all([seven, pdf, rar, zip].map((p) => formatOfFile(p)))).toEqual([
			'7z',
			'pdf',
			'rar',
			'zip'
		]);
	});

	it('finds a PDF’s header anywhere in its first 1024 bytes, and no further', () => {
		expect(formatOf(latin(' '.repeat(1019) + '%PDF-'))).toBe('pdf');
		expect(formatOf(latin(' '.repeat(1020) + '%PDF-'))).toBeNull();
		// Only where a file starts: a ZIP's bytes later in it are not a ZIP.
		expect(formatOf(latin('xxPK\x03\x04'))).toBeNull();
		expect(formatOf(latin('x' + 'Rar!\x1a\x07\x00'))).toBeNull();
	});

	it('is none of them for anything else, or too little to tell', async () => {
		expect(formatOf(Buffer.from('#mtree\n'))).toBeNull();
		expect(formatOf(latin('Rar!\x1a'))).toBeNull();
		expect(formatOf(latin('%PDF'))).toBeNull();
		expect(formatOf(new Uint8Array(0))).toBeNull();
		expect(await formatOfFile(file(Buffer.from('some notes'), 'notes.cbz'))).toBeNull();
		expect(await formatOfFile(file(new Uint8Array(0), 'empty.cbz'))).toBeNull();
	});
});

describe('the cache', () => {
	/** An unpack that writes what it is given, as a decoder would. */
	const writes =
		(pages: [string, string][], info?: string) =>
		async (_path: string, into: string): Promise<string[]> => {
			pages.forEach(([, body], i) => writeFileSync(join(into, String(i)), body));
			if (info) writeFileSync(infoPath(into), info);
			return pages.map(([name]) => name);
		};

	it('puts pages in natural order under numbers, and keeps a ComicInfo.xml beside them', async () => {
		const path = file(Buffer.from('one'));
		const got = await unpacked(
			path,
			writes(
				[
					['10.PNG', 'ten'],
					['2.jpg', 'two'],
					['../../1.webp', 'one']
				],
				'<ComicInfo/>'
			)
		);
		expect(got.files).toEqual(['00001.webp', '00002.jpg', '00003.png']);
		expect(got.files.map((f) => readFileSync(join(got.dir, f), 'utf8'))).toEqual([
			'one',
			'two',
			'ten'
		]);
		expect(await keptInfo(got.dir)).toBe('<ComicInfo/>');
		// Read from the cache the second time, the ComicInfo.xml with it, never as a page.
		const again = await unpacked(path, () => Promise.reject(new Error('unpacked twice')));
		expect(again.files).toEqual(got.files);
		expect(await keptInfo(again.dir)).toBe('<ComicInfo/>');
	});

	it('reads one unpacked before from the cache where the fs has no utimes, as in a tab', async () => {
		const path = file(Buffer.from('three'));
		web.noUtimes = true;
		try {
			const got = await unpacked(path, writes([['1.png', 'one']]));
			const again = await unpacked(path, () => Promise.reject(new Error('unpacked twice')));
			expect(again).toEqual(got);
		} finally {
			web.noUtimes = false;
		}
	});

	it('leaves nothing of an unpack that failed, and says why as it was said', async () => {
		const path = file(Buffer.from('two'));
		const fails = async (_path: string, into: string) => {
			writeFileSync(join(into, '0'), 'half');
			throw new ComicError('IT DOESN’T OPEN', 'locked');
		};
		await expect(unpacked(path, fails)).rejects.toMatchObject({ why: 'locked' });
		expect(existsSync(comicCache()) ? readdirSync(comicCache()) : []).toEqual([]);
		expect(await keptInfo(join(comicCache(), 'nothing'))).toBeNull();
	});
});

describe('what the cache keeps', async () => {
	const { forget, LIMITS, cacheLimit } = await import('$lib/server/archive/cache');
	const { utimesSync } = await import('node:fs');
	const limits = { ...LIMITS };
	const { afterEach } = await import('vitest');
	afterEach(() => Object.assign(LIMITS, limits));
	const MB = 1024 * 1024;
	/** A comic unpacked `ago` seconds back: a folder of `bytes` in one page. */
	const held = (name: string, bytes: number, ago: number) => {
		const at = join(comicCache(), name);
		mkdirSync(at, { recursive: true });
		writeFileSync(join(at, '00001.png'), Buffer.alloc(bytes));
		const when = new Date(Date.now() - ago * 1000);
		utimesSync(at, when, when);
	};
	const kept = () => (existsSync(comicCache()) ? readdirSync(comicCache()).sort() : []);

	it('lets go of the comics opened longest ago past its limit, never the one just unpacked', async () => {
		LIMITS.cache = 25;
		held('a', 10, 40);
		held('b', 10, 30);
		held('c', 10, 20);
		held('d', 10, 10);
		await forget('a');
		// 40 bytes held: b goes (a is spared as the one just unpacked), then c; 20 are left.
		expect(kept()).toEqual(['a', 'd']);
	});

	it('in a tab, keeps at most half the room its share leaves past the library’s reserve', async () => {
		LIMITS.cache = 4 * 1024 * MB;
		for (const [i, n] of ['a', 'b', 'c', 'd'].entries()) held(n, MB, 40 - i * 10);
		// 4 MiB held and 2 MiB free, over a reserve of a tenth of 1 GiB: half of what
		// the cache and the free room come to past the reserve is under nothing, so
		// all but the one just unpacked go.
		const room = { used: 1024 * MB - 2 * MB, free: 2 * MB };
		await forget('d', async () => room);
		expect(kept()).toEqual(['d']);
	});

	it('in a tab with room to spare, keeps up to its own limit and no more', async () => {
		LIMITS.cache = 4 * MB;
		for (const [i, n] of ['a', 'b', 'c'].entries()) held(n, MB, 30 - i * 10);
		// A share of plenty: the limit is the cache's own, never past it.
		await forget('c', async () => ({ used: 0, free: 10 * 1024 * MB }));
		expect(kept()).toEqual(['a', 'b', 'c']);
		LIMITS.cache = 2 * MB;
		await forget('c', async () => ({ used: 0, free: 10 * 1024 * MB }));
		expect(kept()).toEqual(['b', 'c']);
	});

	it('sizes itself from the room, read when it is asked, never past its own limit', () => {
		LIMITS.cache = 4 * 1024 * MB;
		const GB = 1024 * MB;
		// No reading of the room (a computer, or a browser that gives none): its limit.
		expect(cacheLimit(0, null)).toBe(4 * GB);
		// A desktop's share: 10 GiB free, 256 MiB kept back; half of 9.75 GiB is past the limit.
		expect(cacheLimit(0, { used: 0, free: 10 * GB })).toBe(4 * GB);
		// A phone's: 1 GiB free and nothing held, a tenth kept back: half of 0.9 GiB.
		expect(cacheLimit(0, { used: 0, free: GB })).toBe((GB - GB / 10) / 2);
		// What it holds counts as room it could give back.
		expect(cacheLimit(GB / 2, { used: GB / 2, free: GB / 2 })).toBe((GB - GB / 10) / 2);
		// A share fuller than its reserve: nothing.
		expect(cacheLimit(0, { used: GB, free: 10 * MB })).toBe(0);
	});
});

describe('the decoder, in Node', async () => {
	const { comicContents, comicPages } = await import('$lib/server/archive/comic');
	const { LIMITS } = await import('$lib/server/archive/cache');
	const { wasmUnpack } = await import('$lib/server/archive/libarchive');
	const { rar4, rar5 } = await import('./fixtures/formats/rar');
	const fixtures = join(process.cwd(), 'tests/fixtures/formats');
	const limits = { ...LIMITS };
	const fixture = (name: string, as = name) => file(readFileSync(join(fixtures, name)), as);
	const said = (p: Promise<unknown>) =>
		p.then(
			() => 'read',
			(e: unknown) => (e instanceof ComicError ? e.why : `not ours: ${String(e)}`)
		);
	const left = () => (existsSync(comicCache()) ? readdirSync(comicCache()) : []);
	const { afterEach } = await import('vitest');
	afterEach(() => {
		Object.assign(LIMITS, limits);
		web.failing = null;
		vi.restoreAllMocks();
	});

	it('unpacks a 7z’s pictures in natural order, and reads its ComicInfo.xml', async () => {
		const path = fixture('paper-lantern.cb7');
		const got = await comicContents(path, '7z');
		expect(got.pages).toBe(3);
		expect(got.info).toContain('<Series>Paper Lantern</Series>');
		const pages = await comicPages(path, '7z');
		expect(pages.files).toEqual(['00001.png', '00002.jpg', '00003.png']);
		// 1, 2, 10: what each is, by its colour.
		const sharp = (await import('sharp')).default;
		const colour = async (f: string) =>
			[...(await sharp(join(pages.dir, f)).raw().toBuffer())].slice(0, 3);
		const [one, two, ten] = await Promise.all(pages.files.map(colour));
		expect(one[2]).toBeGreaterThan(one[0]);
		expect(two[1]).toBeGreaterThan(two[0]);
		expect(ten[0]).toBeGreaterThan(ten[2]);
	});

	it('reads each method a 7z is written with', async () => {
		for (const method of ['copy', 'deflate', 'bzip2', 'lzma2', 'ppmd'])
			expect([method, (await comicContents(fixture(`method-${method}.cb7`), '7z')).pages]).toEqual([
				method,
				1
			]);
	});

	it('reads a tar (.cbt), its long GNU names in order', async () => {
		const got = await comicContents(fixture('paper-lantern.cbt'), 'tar');
		expect(got).toMatchObject({ pages: 2 });
		expect(got.info).toContain('Paper Lantern');
	});

	it('writes the pages it unpacks through a file handle, never writeFile, which a tab would keep in a table row', async () => {
		web.writeFiles = 0;
		const got = await comicPages(fixture('paper-lantern.cb7'), '7z');
		expect(got.files).toHaveLength(3);
		expect(await keptInfo(got.dir)).toContain('Paper Lantern');
		expect(web.writeFiles).toBe(0);
	});

	it('reads an archive into its memory through a file handle, never whole by readFile, and closes it, read or refused', async () => {
		const read = fixture('paper-lantern.cb7', `h${++n}.cb7`);
		const cut = fixture('cut-short.cb7', `h${++n}.cb7`);
		const locked = file(rar5([['1.png', latin('1.png')]], { locked: true }), `h${++n}.cbr`);
		web.handles = 0;
		expect((await unpacked(read, wasmUnpack('7Z', true))).files).toHaveLength(3);
		expect(web.handles).toBe(0);
		expect(await said(unpacked(cut, wasmUnpack('7Z', true)))).toBe('broken');
		expect(web.handles).toBe(0);
		expect(await said(unpacked(locked, wasmUnpack('CBR', false)))).toBe('locked');
		expect(web.handles).toBe(0);
		// Read, and refused for what they hold, so read all the same: none whole.
		expect([read, cut, locked].map((p) => web.readFiles.get(p) ?? 0)).toEqual([0, 0, 0]);
	});

	it('writes nothing outside its folder, under no name of the archive’s, and no link', async () => {
		const got = await comicPages(fixture('hostile.cb7'), '7z');
		// ../../up.png, /tmp/abs.png and ok.png are pages under numbers; the link is not one.
		expect(got.files).toEqual(['00001.png', '00002.png', '00003.png']);
		expect(left()).toHaveLength(1);
		for (const p of [join(dir, '..', 'up.png'), join(dir, 'up.png'), '/tmp/abs.png'])
			expect(existsSync(p)).toBe(false);
	});

	it('says one cut short is damaged, and leaves nothing of it', async () => {
		expect(await said(comicPages(fixture('cut-short.cb7'), '7z'))).toBe('broken');
		expect(left()).toEqual([]);
	});

	it('refuses one past its pages or its bytes, counted as they are decoded', async () => {
		const path = fixture('paper-lantern.cb7');
		LIMITS.pages = 2;
		expect(await said(comicPages(path, '7z'))).toBe('large');
		LIMITS.pages = limits.pages;
		// Every member counts, pages or not: 149 + 132 + 286 + 132 + 10 + 15 bytes.
		LIMITS.bytes = 723;
		expect(await said(comicPages(path, '7z'))).toBe('large');
		expect(left()).toEqual([]);
		LIMITS.bytes = 724;
		expect((await comicPages(path, '7z')).files).toHaveLength(3);
	});

	it('stops mid-archive at its time limit, and leaves nothing of it', async () => {
		const path = fixture('paper-lantern.cb7');
		// The clock passes the limit once the first member is read: what was written goes.
		let calls = 0;
		const start = Date.now();
		vi.spyOn(Date, 'now').mockImplementation(() => start + (++calls > 3 ? 10 * 60_000 : 0));
		expect(await said(comicPages(path, '7z'))).toBe('large');
		expect(calls).toBeGreaterThan(3);
		expect(left()).toEqual([]);
	});

	it('refuses a file larger than the decoder’s memory before reading it', async () => {
		// Sparse: 2 GiB of nothing after a 7z's start, which costs no disk. Read,
		// it would be Node's own refusal of so large a file, not ours.
		const path = file(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]), 'huge.cb7');
		truncateSync(path, 2 * 1024 ** 3);
		web.handles = 0;
		expect(await said(comicPages(path, '7z'))).toBe('large');
		expect(left()).toEqual([]);
		expect(web.handles).toBe(0);
		rmSync(path);
	});

	it('says what isn’t an archive is damaged', async () => {
		expect(await said(comicPages(file(Buffer.from('7z\xbc\xaf no more'), 'x.cb7'), '7z'))).toBe(
			'broken'
		);
	});

	describe('a file its backing can’t read just now, which is not damage', () => {
		// A page of 5 MiB, so the file takes two of the decoder's 4 MiB reads.
		const big = () =>
			file(
				rar5([
					['1.png', Buffer.alloc(5 * 1024 ** 2, 7)],
					['2.png', latin('2.png')]
				]),
				`io${++n}.cbr`
			);
		const decode = (path: string) => unpacked(path, wasmUnpack('CBR', false));
		const unread = async (path: string) => {
			web.handles = 0;
			const why = await said(decode(path));
			return { why, left: left(), handles: web.handles };
		};
		const none = { why: 'unreadable', left: [], handles: 0 };

		it('says a read that fails part-way, as a file moved or changed since the walk, can’t be read just now', async () => {
			const path = big();
			web.failing = { path, on: 'read', at: 2 };
			expect(await unread(path)).toEqual(none);
			// The first read, too: before any of it is in the decoder's memory.
			web.failing = { path, on: 'read', at: 1 };
			expect(await unread(path)).toEqual(none);
			// The words are their own: not damage, not "still there".
			web.failing = { path, on: 'read', at: 1, code: 'ENOENT' };
			const e = await decode(path).catch((e: unknown) => e);
			expect(e).toBeInstanceOf(ComicError);
			expect((e as Error).message).not.toMatch(/DAMAGED|STILL THERE/);
			web.failing = null;
			expect((await decode(path)).files).toHaveLength(2);
		});

		it('says a file whose open or measure fails can’t be read just now', async () => {
			const path = big();
			web.failing = { path, on: 'open', code: 'ENOENT' };
			expect(await unread(path)).toEqual(none);
			web.failing = { path, on: 'stat' };
			expect(await unread(path)).toEqual(none);
		});

		it('says a decoder that doesn’t start can’t read it just now, and starts again for the next', async () => {
			const path = big();
			vi.spyOn(WebAssembly, 'instantiate').mockRejectedValueOnce(new Error('out of memory'));
			expect(await unread(path)).toEqual(none);
			expect((await decode(path)).files).toHaveLength(2);
		}, 10_000);

		it('still says a cut one is damaged and a locked one locked, the decode’s own refusals', async () => {
			expect(await said(decode(fixture('cut-short.cb7')))).toBe('broken');
			expect(await said(decode(file(rar5([['1.png', latin('1')]], { locked: true }))))).toBe(
				'locked'
			);
		});
	});

	describe('a page the storage refuses to keep, as a full share does', () => {
		const three = () =>
			file(
				rar5([
					['1.png', latin('1.png')],
					['2.png', latin('2.png')],
					['3.png', latin('3.png')]
				]),
				`full${++n}.cbr`
			);
		const decode = (path: string) => unpacked(path, wasmUnpack('CBR', false));
		const refused = async (path: string) => {
			web.handles = 0;
			const why = await said(decode(path));
			return { why, left: left(), handles: web.handles };
		};

		it('says the share is full when a page’s write is refused for room, and leaves nothing of it', async () => {
			const path = three();
			// The second page's bytes refused, as kept-files.js says a quota it met.
			web.failing = { path: comicCache(), on: 'write', at: 2, code: 'ENOSPC' };
			expect(await refused(path)).toEqual({ why: 'full', left: [], handles: 0 });
			// Or its row, written as its handle closes (web/fs-store.js' putKept).
			web.failing = { path: comicCache(), on: 'close', at: 1, code: 'ENOSPC' };
			expect(await refused(path)).toEqual({ why: 'full', left: [], handles: 0 });
			// The words are their own: not damage, and not "too large".
			web.failing = { path: comicCache(), on: 'write', at: 1, code: 'ENOSPC' };
			const e = await decode(path).catch((e: unknown) => e);
			expect((e as Error).message).not.toMatch(/DAMAGED|TOO LARGE/);
			web.failing = null;
			expect((await decode(path)).files).toHaveLength(3);
		});

		it('says a write that fails for another reason can’t be read just now, never damaged', async () => {
			web.failing = { path: comicCache(), on: 'write', at: 1, code: 'EIO' };
			expect((await refused(three())).why).toBe('unreadable');
		});

		it('says why as it was said when what it wrote can’t be removed either, as a full share may refuse', async () => {
			web.failing = [
				{ path: comicCache(), on: 'write', at: 2, code: 'ENOSPC' },
				// The second: the first clears the folder before the unpack.
				{ path: comicCache(), on: 'rm', at: 2, code: 'SQLITE_IOERR' }
			];
			expect(await said(decode(three()))).toBe('full');
		});

		it('tells a full share by the edition’s rule: an I/O error through SQLite is one in a tab, not on a computer', async () => {
			const { noRoom } = await import('$lib/server/archive/cache');
			const io = Object.assign(new Error('Unknown write() failure.'), { code: 'SQLITE_IOERR' });
			expect([noRoom(io, true), noRoom(io, false)]).toEqual([true, false]);
			const wrapped = new Error('the write failed', { cause: io });
			expect([noRoom(wrapped, true), noRoom(wrapped, false)]).toEqual([true, false]);
			for (const e of [
				Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }),
				new DOMException('full', 'QuotaExceededError'),
				Object.assign(new Error('full'), { code: 'SQLITE_FULL' })
			])
				expect([noRoom(e, true), noRoom(e, false)]).toEqual([true, true]);
			expect(noRoom(new Error('EIO'), true)).toBe(false);
			expect(noRoom(Object.assign(new Error('EIO'), { code: 'EIO' }), true)).toBe(false);
		});
	});

	describe('a RAR, as a tab reads it and a computer with no bsdtar', () => {
		const page = (name: string): [string, Buffer] => [name, Buffer.from(name)];
		/** The decoder alone, whatever this machine has: comic.ts picks it in a tab. */
		const decode = (bytes: Buffer) =>
			unpacked(file(bytes, `r${++n}.cbr`), wasmUnpack('CBR', false));
		const bytesOf = (got: { dir: string; files: string[] }) =>
			got.files.map((f) => readFileSync(join(got.dir, f), 'utf8'));

		it('reads a RAR 5 and a RAR 4, pages in natural order, and keeps no ComicInfo.xml', async () => {
			const members = [
				page('Wake/10.png'),
				page('Wake/2.png'),
				page('Wake/1.png'),
				['ComicInfo.xml', Buffer.from('<ComicInfo/>')] as [string, Buffer]
			];
			for (const write of [rar5, rar4]) {
				const got = await decode(write(members));
				expect(bytesOf(got)).toEqual(['Wake/1.png', 'Wake/2.png', 'Wake/10.png']);
				expect(await keptInfo(got.dir)).toBeNull();
			}
			// A name RAR 4 marks as Unicode, in UTF-8.
			expect(bytesOf(await decode(rar4([page('Väg 1.png')])))).toEqual(['Väg 1.png']);
		});

		it('renames no page already in reading order, and only the pages the order moves', async () => {
			web.renames = 0;
			const inOrder = ['1.png', '2.jpg', '3.PNG', '4.webp'].map(page);
			let got = await decode(rar5(inOrder));
			expect(got.files).toEqual(['00001.png', '00002.jpg', '00003.png', '00004.webp']);
			expect(bytesOf(got)).toEqual(['1.png', '2.jpg', '3.PNG', '4.webp']);
			// The folder alone, from its partial name to its own.
			expect(web.renames).toBe(1);

			web.renames = 0;
			got = await decode(rar5(['1.png', '2.png', '10.png', '3.png', '4.png'].map(page)));
			expect(got.files).toEqual(['00001.png', '00002.png', '00003.png', '00004.png', '00005.png']);
			expect(bytesOf(got)).toEqual(['1.png', '2.png', '3.png', '4.png', '10.png']);
			// 10, 3 and 4 move, each set aside first (3 would land on 10), and the folder.
			expect(web.renames).toBe(7);
			expect(readdirSync(got.dir).filter((f) => f.startsWith('moving-'))).toEqual([]);
		});

		it('says one with a password is locked, RAR 5 and RAR 4 alike, and leaves nothing', async () => {
			for (const write of [rar5, rar4])
				expect(await said(decode(write([page('1.png')], { locked: true })))).toBe('locked');
			expect(left()).toEqual([]);
		});

		it('says one cut short is damaged: in a member’s data, or in a RAR 4’s header', async () => {
			const members = [page('1.png'), page('2.png'), page('3.png')];
			const whole = rar4(members);
			// Where the second member's header starts: the first alone, without its end block.
			const second = rar4(members.slice(0, 1)).length - 7;
			for (const cut of [second - 3, second + 10])
				expect(await said(decode(whole.subarray(0, cut)))).toBe('broken');
			expect(await said(decode(rar5(members).subarray(0, 40)))).toBe('broken');
			expect(left()).toEqual([]);
		});
	});
});

describe('a PDF, by the picture rule', async () => {
	const { comicContents, pdfPageOf, pdfPages } = await import('$lib/server/archive/comic');
	const { LIMITS } = await import('$lib/server/archive/cache');
	const { drawSize, pdfFacts, pdfPage, servedSize, SIDE_MAX } =
		await import('$lib/server/archive/pdf');
	type Draw = import('$lib/server/archive/pdf').Draw;
	type Measure = import('$lib/server/archive/pdf').Measure;
	type Unpack = import('$lib/server/archive/cache').Unpack;
	const { writePdf } = await import('./fixtures/formats/pdf');
	const sharp = (await import('sharp')).default;
	const fixtures = join(process.cwd(), 'tests/fixtures/formats');
	const limits = { ...LIMITS };
	const fixture = (name: string) => file(readFileSync(join(fixtures, name)), `p${++n}.pdf`);
	const said = (p: Promise<unknown>) =>
		p.then(
			() => 'read',
			(e: unknown) => (e instanceof ComicError ? e.why : `not ours: ${String(e)}`)
		);
	const left = () => (existsSync(comicCache()) ? readdirSync(comicCache()) : []);
	const { afterEach } = await import('vitest');
	afterEach(() => Object.assign(LIMITS, limits));
	const jpeg = (background: string, channels: 3 | 4 = 3, width = 200, height = 300) => {
		const s = sharp({ create: { width, height, channels: 3, background } });
		return (channels === 4 ? s.toColourspace('cmyk') : s).jpeg().toBuffer();
	};
	const red = await jpeg('#a33');
	/** The same JPEG, its EXIF saying how a viewer is to turn it. */
	const oriented = (orientation: number) =>
		sharp({ create: { width: 200, height: 300, channels: 3, background: '#a33' } })
			.withMetadata({ orientation })
			.jpeg()
			.toBuffer();
	/**
	 * `red` with an `Exif` block just before its scan, too long to end in the
	 * first 64 KiB the rule reads: its size is told, its orientation is not.
	 */
	const longExif = (() => {
		let p = 2;
		while (!(red[p] === 0xff && red[p + 1] === 0xda)) p += 2 + red.readUInt16BE(p + 2);
		const body = Buffer.alloc(65533 - 2);
		body.write('Exif\0\0MM\0*', 'latin1');
		const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0xff, 0xfd]), body]);
		return Buffer.concat([red.subarray(0, p), app1, red.subarray(p)]);
	})();
	/**
	 * `red` with an `Exif` block before its scan whose TIFF holds its byte
	 * order (`II*\0` or `MM\0*`) and two bytes more, too short for the offset
	 * of its first directory.
	 */
	const shortExif = (order: string) => {
		let p = 2;
		while (!(red[p] === 0xff && red[p + 1] === 0xda)) p += 2 + red.readUInt16BE(p + 2);
		const body = Buffer.from(`Exif\0\0${order}\0\0`, 'latin1');
		const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, body.length + 2]), body]);
		return Buffer.concat([red.subarray(0, p), app1, red.subarray(p)]);
	};
	/** The rest of a JPEG picture's dictionary, as `writePdf` writes it for `jpeg`. */
	const rgb = '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode';
	const grey = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#888' } })
		.greyscale()
		.jpeg()
		.toBuffer();
	/** What the rule says of each page of a PDF of `pages`. */
	const whys = async (pages: Parameters<typeof writePdf>[0]) =>
		(await pdfFacts(file(writePdf(pages), `r${++n}.pdf`))).map((p) => p.why);

	/** Every page of the PDF at `path`, as the reader is served it. */
	const served = async (path: string) => {
		const facts = await pdfPages(path);
		return Promise.all(facts.map((_, i) => pdfPageOf(path, i, facts)));
	};

	it('takes each page that is one JPEG as its very bytes, in the PDF’s page order, copying nothing', async () => {
		const pages = [await jpeg('#3a3'), red, grey];
		const path = file(writePdf(pages.map((j) => ({ jpeg: j }))), 'Tide Charts 01.pdf');
		const got = await served(path);
		got.forEach((p, i) =>
			expect([p.type, Buffer.from(p.bytes).equals(pages[i])]).toEqual(['image/jpeg', true])
		);
		expect((await pdfPages(path)).map(servedSize)).toEqual([
			{ w: 200, h: 300 },
			{ w: 200, h: 300 },
			{ w: 200, h: 300 }
		]);
		expect(await comicContents(path, 'pdf')).toEqual({ pages: 3, info: null });
		expect(left()).toEqual([]);
	});

	it('reads its objects from object streams and a cross-reference stream as from a table', async () => {
		const plain = await served(fixture('tide-charts.pdf'));
		const packed = await served(fixture('tide-charts-objstm.pdf'));
		expect(packed).toHaveLength(3);
		packed.forEach((p, i) =>
			expect(Buffer.from(p.bytes).equals(Buffer.from(plain[i].bytes))).toBe(true)
		);
	});

	it('takes a page whose picture fills it, grey or RGB, compressed content or not, under a CropBox', async () => {
		expect(await whys([{ jpeg: red }, { jpeg: grey }])).toEqual([null, null]);
		expect(
			(await pdfFacts(file(writePdf([{ jpeg: red }], { compress: false }), `u${++n}.pdf`)))[0].why
		).toBeNull();
		// Saved by a writer whose page starts elsewhere than 0 0.
		expect(
			await whys([
				{ jpeg: red, box: [10, 20, 210, 320] },
				{
					jpeg: red,
					box: [0, 0, 400, 600],
					cropBox: [0, 0, 200, 300],
					content: 'q 200 0 0 300 0 0 cm /Im0 Do Q'
				}
			])
		).toEqual([null, null]);
	});

	it('refuses, one by one, every page whose picture is not exactly what the page shows', async () => {
		const cases: [string, Parameters<typeof writePdf>[0][number]][] = [
			[
				'anything else painted',
				{ jpeg: red, content: 'q 400 0 0 600 0 0 cm /Im0 Do Q 1 0 0 rg 0 0 9 9 re f' }
			],
			['only shapes', { content: '0 0 1 rg 0 0 400 600 re f' }],
			['a /Rotate', { jpeg: red, rotate: 90 }],
			['a picture smaller than the page', { jpeg: red, content: 'q 200 0 0 300 0 0 cm /Im0 Do Q' }],
			['a picture moved', { jpeg: red, content: 'q 400 0 0 600 30 0 cm /Im0 Do Q' }],
			['a picture flipped', { jpeg: red, content: 'q 400 0 0 -600 0 600 cm /Im0 Do Q' }],
			['a picture turned', { jpeg: red, content: 'q 0 600 -400 0 400 0 cm /Im0 Do Q' }],
			['a picture stretched', { jpeg: red, box: [0, 0, 400, 400] }],
			// Its corners land on the page's, its sides slanted.
			['a picture sheared', { jpeg: red, content: 'q 400 0 60 600 0 0 cm /Im0 Do Q' }],
			[
				'a JPEG saying another size than its own',
				{ box: [0, 0, 400, 600], picture: { bytes: red, dict: `/Width 400 /Height 600 ${rgb}` } }
			],
			[
				'a JPEG saying 4 bits a colour',
				{ picture: { bytes: red, dict: `/Width 200 /Height 300 ${rgb.replace('8', '4')}` } }
			],
			[
				'a form, not a picture',
				{
					picture: {
						bytes: red,
						dict: `/Subtype /Form /BBox [0 0 1 1] /Width 200 /Height 300 ${rgb}`
					}
				}
			],
			['an /SMask', { jpeg: red, image: '/SMask 1 0 R' }],
			['a /Mask', { jpeg: red, image: '/Mask [0 10 0 10 0 10]' }],
			['an image mask', { jpeg: red, image: '/ImageMask true' }],
			['a /Decode array', { jpeg: red, image: '/Decode [1 0 1 0 1 0]' }],
			['/DecodeParms', { jpeg: red, image: '/DecodeParms << /ColorTransform 0 >>' }],
			['an EXIF orientation that turns it', { jpeg: await oriented(6) }],
			['an EXIF block that runs past what is read', { jpeg: longExif }],
			['an EXIF block cut short, little-endian', { jpeg: shortExif('II*\0') }],
			['an EXIF block cut short, big-endian', { jpeg: shortExif('MM\0*') }],
			['a CMYK JPEG', { jpeg: await jpeg('#a33', 4) }],
			['a CMYK JPEG called RGB', { jpeg: await jpeg('#a33', 4), colorSpace: '/DeviceRGB' }],
			['colours by an index', { jpeg: red, colorSpace: '[/Indexed /DeviceRGB 0 <000000>]' }],
			['another filter before the JPEG', { jpeg: red, filter: '[/FlateDecode /DCTDecode]' }],
			['a JPEG 2000', { jpeg: red, filter: '/JPXDecode' }],
			[
				'two pictures',
				{ jpeg: red, content: 'q 400 0 0 600 0 0 cm /Im0 Do Q q 400 0 0 600 0 0 cm /Im0 Do Q' }
			],
			['a picture in an inline image', { content: 'BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI' }],
			[
				'an annotation that draws itself',
				{
					jpeg: red,
					annots: '[<< /Type /Annot /Subtype /Square /Rect [0 0 9 9] /AP << /N 1 0 R >> >>]'
				}
			]
		];
		for (const [name, page] of cases) {
			const [why] = await whys([page]);
			expect([name, why]).toEqual([name, expect.any(String)]);
		}
		// The same page with none of it is taken, and one whose EXIF says upright.
		expect(await whys([{ jpeg: red }, { jpeg: await oriented(1) }])).toEqual([null, null]);
		// Each of the last two by a why of its own, which no other check gives.
		expect(
			await whys([
				{ jpeg: red, image: '/DecodeParms << /ColorTransform 0 >>' },
				{ jpeg: await oriented(6) },
				{ jpeg: longExif },
				{ jpeg: shortExif('II*\0') },
				{ jpeg: shortExif('MM\0*') }
			])
		).toEqual([
			'JPEG decode parameters',
			'a JPEG its EXIF turns',
			'a JPEG whose orientation this can’t tell',
			'a JPEG whose orientation this can’t tell',
			'a JPEG whose orientation this can’t tell'
		]);
	});

	it('on a computer, which has no canvas, refuses the whole PDF when one page is to be drawn, writing nothing', async () => {
		const mixed = fixture('mixed.pdf');
		expect(await said(pdfPages(mixed))).toBe('pictures');
		expect(await said(comicContents(mixed, 'pdf'))).toBe('pictures');
		// And a page to draw, asked for all the same, is refused.
		expect(await said(pdfPage(mixed, 1, await pdfFacts(mixed), null))).toBe('pictures');
		expect(left()).toEqual([]);
	});

	it('on a computer, says a PDF encrypted with no password to open is encrypted, never locked, under every revision', async () => {
		web.handles = 0;
		const words = (p: Promise<unknown>) =>
			p.then(
				() => 'read',
				(e: unknown) => (e instanceof ComicError ? `${e.why}: ${e.message}` : String(e))
			);
		for (const r of ['', '-r2', '-r3', '-r4', '-r5']) {
			expect([r, await words(pdfPages(fixture(`owner-password${r}.pdf`)))]).toEqual([
				r,
				'encrypted: THIS PDF IS ENCRYPTED, AND A COMPUTER DOESN’T READ THAT YET. THE WEB EDITION AND THIS PHONE OPEN IT WHEN IT ASKS NO PASSWORD. THE FILE IS STILL THERE.'
			]);
			// The same file locked with a password (`reader`) is locked.
			expect([r, await said(pdfPages(fixture(`locked${r}.pdf`)))]).toEqual([r, 'locked']);
		}
		expect([web.handles, left()]).toEqual([0, []]);
	});

	it('in a tab, takes an encrypted PDF’s pages from pdf.js, every one drawn, and calls it locked only when pdf.js does', async () => {
		const { comicWords } = await import('$lib/server/archive/words');
		const asked: string[] = [];
		const sizes: Measure = async (path) => {
			asked.push(path);
			return [
				{ w: 200, h: 300 },
				{ w: 300, h: 200 }
			];
		};
		const open = fixture('owner-password.pdf');
		const facts = await pdfFacts(open, sizes);
		expect(facts.map((f) => [f.picture, f.why])).toEqual([
			[null, 'encrypted'],
			[null, 'encrypted']
		]);
		expect(facts.map(servedSize)).toEqual([
			{ w: 400, h: 600 },
			{ w: 600, h: 400 }
		]);
		const draw: Draw = async (_p, index) => ({
			bytes: Buffer.from(`page ${index}`),
			type: 'image/webp'
		});
		expect(Buffer.from((await pdfPage(open, 1, facts, draw)).bytes).toString()).toBe('page 1');
		// A PDF that isn't encrypted is never given to pdf.js to measure.
		await pdfFacts(fixture('mixed.pdf'), sizes);
		expect(asked).toEqual([open]);
		// pdf.js asked a password: locked; anything else it says: damaged.
		const locked: Measure = async () => {
			throw comicWords.locked('PDF');
		};
		expect(await said(pdfFacts(fixture('locked.pdf'), locked))).toBe('locked');
		const fails: Measure = async () => {
			throw new Error('pdf.js: bad XRef entry');
		};
		expect(await said(pdfFacts(open, fails))).toBe('broken');
		// And it is held to the limits: pages, and time.
		LIMITS.pages = 1;
		expect(await said(pdfFacts(open, sizes))).toBe('large');
		Object.assign(LIMITS, limits);
		LIMITS.ms = 20;
		let stopped = false;
		const forever: Measure = (_p, signal) =>
			new Promise(() => signal.addEventListener('abort', () => (stopped = true)));
		expect(await said(pdfFacts(open, forever))).toBe('large');
		expect(stopped).toBe(true);
	});
	/**
	 * pdf.js holds one document (pdf-draw.ts' `documentOf`), so whatever
	 * reaches it, a scan's measure or a reader's draw, takes cache.ts' turn,
	 * the one every unpack takes. Each stand-in below counts what runs at
	 * once, the measure, the draw and the unpack on one counter.
	 */
	const atOnce = () => {
		const count = { running: 0, most: 0 };
		const run = async <T>(body: () => Promise<T>): Promise<T> => {
			count.most = Math.max(count.most, ++count.running);
			try {
				return await body();
			} finally {
				count.running--;
			}
		};
		return { count, run };
	};
	/** Turns of the event loop until `ready`, never the clock's time. */
	const until = async (ready: () => boolean) => {
		for (let i = 0; i < 10_000 && !ready(); i++) await new Promise((r) => setImmediate(r));
		if (!ready()) throw new Error('never came');
	};
	/** What a stand-in waits on until the case opens it: in a `finally`, since the turn is the whole file's. */
	const gate = () => {
		let open = () => {};
		const shut = new Promise<void>((r) => (open = r));
		return { shut, open: () => open() };
	};
	const threePages = [
		{ w: 200, h: 300 },
		{ w: 200, h: 300 },
		{ w: 300, h: 200 }
	];
	/**
	 * A scan's facts open the file, read its trailer and close it before the
	 * measure: once `since` more files were opened and none is open, every
	 * scan started has come as far as its measure.
	 */
	const atMeasure = (since: number, scans: number) => () =>
		web.opens >= since + scans && web.handles === 0;

	it('in a tab, measures one encrypted PDF at a time, and two scans at once each read every page', async () => {
		const { count, run } = atOnce();
		const started: string[] = [];
		const opens = web.opens;
		const arrived = atMeasure(opens, 2);
		// Held until the other scan is at its measure too, or measuring.
		const measure: Measure = (path) =>
			run(async () => {
				started.push(path);
				await until(() => started.length === 2 || arrived());
				return threePages;
			});
		const a = fixture('owner-password.pdf');
		const b = fixture('owner-password-r4.pdf');
		const facts = await Promise.all([pdfFacts(a, measure), pdfFacts(b, measure)]);
		expect(facts.map((f) => f.map((p) => p.why))).toEqual([
			['encrypted', 'encrypted', 'encrypted'],
			['encrypted', 'encrypted', 'encrypted']
		]);
		expect([count.most, [...started].sort()]).toEqual([1, [a, b].sort()]);
		expect(web.handles).toBe(0);
	});

	it('in a tab, measures an encrypted PDF only once a page being drawn is done, and both read', async () => {
		const { count, run } = atOnce();
		const drawn = gate();
		let drawing = 0;
		let measured = 0;
		const draw: Draw = () =>
			run(async () => {
				drawing++;
				await drawn.shut;
				return { bytes: Buffer.from('p'), type: 'image/png' };
			});
		const measure: Measure = () =>
			run(async () => {
				measured++;
				return threePages;
			});
		// mixed.pdf's second page is one the rule refuses: drawn.
		const plain = fixture('mixed.pdf');
		const plainFacts = await pdfFacts(plain);
		let page: ReturnType<typeof pdfPage> | undefined;
		try {
			page = pdfPage(plain, 1, plainFacts, draw);
			await until(() => drawing === 1);
			const facts = pdfFacts(fixture('owner-password.pdf'), measure);
			await until(atMeasure(web.opens, 1));
			for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
			expect(measured).toBe(0);
			drawn.open();
			expect((await page).type).toBe('image/png');
			expect(await facts).toHaveLength(3);
		} finally {
			// Settled before the next case, red or green.
			drawn.open();
			await page?.catch(() => {});
		}
		expect([drawing, measured, count.most]).toEqual([1, 1, 1]);
	});

	it('in a tab, a measure waiting its turn behind a long unpack is not refused for the wait', async () => {
		const { count, run } = atOnce();
		const unpackedNow = gate();
		let unpacking = 0;
		let measured = 0;
		// An unpack has no clock of its own here, so the wait can pass a measure's time.
		const unpack: Unpack = () =>
			run(async () => {
				unpacking++;
				await unpackedNow.shut;
				return [];
			});
		// A measure takes a moment of the clock, inside its turn.
		const measure: Measure = () =>
			run(async () => {
				measured++;
				vi.advanceTimersByTime(1);
				return threePages;
			});
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		let comic: ReturnType<typeof unpacked> | undefined;
		try {
			LIMITS.ms = 1000;
			comic = unpacked(file(latin('made up'), `u${++n}.cb7`), unpack);
			await until(() => unpacking === 1);
			const facts = said(pdfFacts(fixture('owner-password-r4.pdf'), measure));
			await until(atMeasure(web.opens, 1));
			expect(measured).toBe(0);
			// The unpack ahead outlasts a measure's whole time.
			vi.advanceTimersByTime(LIMITS.ms + 1);
			unpackedNow.open();
			expect((await comic).files).toEqual([]);
			expect(await facts).toBe('read');
		} finally {
			unpackedNow.open();
			await comic?.catch(() => {});
			vi.useRealTimers();
		}
		expect([unpacking, measured, count.most]).toEqual([1, 1, 1]);
	});

	it('says one with a password is locked, and one cut short is damaged, before anything is written', async () => {
		expect(await said(pdfPages(fixture('locked.pdf')))).toBe('locked');
		expect(await said(pdfPages(fixture('cut-short.pdf')))).toBe('broken');
		// Only its header, as a file that never arrived is.
		expect(await said(pdfPages(file(latin('%PDF-1.4'), 'x.pdf')))).toBe('broken');
		expect(left()).toEqual([]);
	});

	/**
	 * A PDF of a cross-reference stream and one object stream holding the
	 * catalog and object 5, the object stream's `/Length` when `length` is
	 * `'5 0 R'`: an object stream that has to be read to know its own length.
	 */
	const selfStored = (length: 'own' | '5 0 R') => {
		const catalog = '<< /Type /Catalog /Pages 4 0 R >>';
		const objects = `${catalog} 0`;
		const head = `2 0 5 ${catalog.length + 1} `;
		const data = head + objects;
		const parts: string[] = ['%PDF-1.5\n'];
		const at: number[] = [];
		const add = (s: string) => {
			at.push(parts.join('').length);
			parts.push(s);
		};
		const len = length === 'own' ? String(data.length) : '5 0 R';
		add(
			`1 0 obj\n<< /Type /ObjStm /N 2 /First ${head.length} /Length ${len} >>\nstream\n${data}\nendstream\nendobj\n`
		);
		add('4 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n');
		const xrefAt = parts.join('').length;
		const entry = (type: number, a: number, b: number) =>
			String.fromCharCode(
				type,
				(a >>> 24) & 255,
				(a >>> 16) & 255,
				(a >>> 8) & 255,
				a & 255,
				b >> 8,
				b & 255
			);
		const rows =
			entry(0, 0, 65535) +
			entry(1, at[0], 0) +
			entry(2, 1, 0) +
			entry(1, xrefAt, 0) +
			entry(1, at[1], 0) +
			entry(2, 1, 1);
		parts.push(
			`3 0 obj\n<< /Type /XRef /Size 6 /W [1 4 2] /Root 2 0 R /Length ${rows.length} >>\nstream\n${rows}\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`
		);
		return latin(parts.join(''));
	};

	it('says an object stream that has to be read to know its own length is damaged, at once, writing nothing', async () => {
		web.handles = 0;
		// The same file with its length written out reads, as a PDF of no pages.
		expect(await pdfFacts(file(selfStored('own'), `s${++n}.pdf`))).toEqual([]);
		const started = Date.now();
		expect(await said(pdfPages(file(selfStored('5 0 R'), `s${++n}.pdf`)))).toBe('broken');
		expect(Date.now() - started).toBeLessThan(1000);
		expect([web.handles, left()]).toEqual([0, []]);
	});

	it('stops reading a PDF’s facts past the time limit, as too large, its file closed', async () => {
		web.handles = 0;
		const path = fixture('tide-charts-objstm.pdf');
		// A clock that has gone past the limit by the time the first object is read.
		const now = Date.now();
		let calls = 0;
		const clock = vi
			.spyOn(Date, 'now')
			.mockImplementation(() => now + (calls++ ? LIMITS.ms + 1 : 0));
		try {
			expect(await said(pdfFacts(path))).toBe('large');
		} finally {
			clock.mockRestore();
		}
		expect(web.handles).toBe(0);
		// With the clock as it is, the same file reads.
		expect(await pdfFacts(path)).toHaveLength(3);
		expect(web.handles).toBe(0);
	});
	it('reads at most 32 MiB to parse one object, and calls one that runs on past that damaged', async () => {
		// An object whose string never closes before the cross-reference, 40 MiB on.
		const head = latin('%PDF-1.7\n');
		const body = Buffer.concat([
			latin('1 0 obj\n<< /Type /Catalog /Pages ('),
			Buffer.alloc(40 * 1024 ** 2, 0x61)
		]);
		const xref = head.length + body.length;
		const tail = latin(
			'xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \n' +
				`trailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
		);
		const path = file(Buffer.concat([head, body, tail]), `w${++n}.pdf`);
		try {
			web.handles = 0;
			web.mostRead = 0;
			expect(await said(pdfFacts(path))).toBe('broken');
			expect(web.mostRead).toBeGreaterThan(16 * 1024 ** 2);
			expect(web.mostRead).toBeLessThanOrEqual(32 * 1024 ** 2);
			expect(web.handles).toBe(0);
		} finally {
			rmSync(path);
		}
	});

	it('in a tab, draws a page the rule refuses when it is first asked for, at its size, kept under the type the canvas gave', async () => {
		const asked: [number, { w: number; h: number }][] = [];
		const draw: Draw = async (_path, index, size) => {
			asked.push([index, size]);
			// A canvas that can't encode WebP hands back PNG.
			return {
				bytes: Buffer.from(`page ${index}`),
				type: index === 1 ? 'image/png' : 'image/webp'
			};
		};
		web.writeFiles = 0;
		const path = fixture('mixed.pdf');
		const facts = await pdfFacts(path);
		// The shapes' page at 200 × 300 points; the turned one as it is turned.
		expect(facts.map(servedSize)).toEqual([
			{ w: 40, h: 60 },
			{ w: 400, h: 600 },
			{ w: 600, h: 400 }
		]);
		expect((await pdfPage(path, 0, facts, draw)).type).toBe('image/jpeg');
		expect(asked).toEqual([]);
		expect(await pdfPage(path, 2, facts, draw)).toEqual({
			bytes: Buffer.from('page 2'),
			type: 'image/webp'
		});
		expect(asked).toEqual([[2, { w: 600, h: 400 }]]);
		const second = await pdfPage(path, 1, facts, draw);
		expect([second.type, Buffer.from(second.bytes).toString()]).toEqual(['image/png', 'page 1']);
		// Asked again, from the cache: nothing is drawn twice, and only what was drawn is kept.
		await pdfPage(path, 1, facts, draw);
		await pdfPage(path, 2, facts, draw);
		expect(asked).toEqual([
			[2, { w: 600, h: 400 }],
			[1, { w: 400, h: 600 }]
		]);
		const [dir] = left();
		expect(readdirSync(join(comicCache(), dir)).sort()).toEqual(['00002.png', '00003.webp']);
		// Written through a file handle, as an archive's pages are.
		expect(web.writeFiles).toBe(0);
	});

	it('draws one page at a time, the same page once, however many ask', async () => {
		let drawing = 0;
		let most = 0;
		let calls = 0;
		const draw: Draw = async () => {
			calls++;
			most = Math.max(most, ++drawing);
			await new Promise((r) => setTimeout(r, 5));
			drawing--;
			return { bytes: Buffer.from('p'), type: 'image/png' };
		};
		const path = fixture('mixed.pdf');
		const facts = await pdfFacts(path);
		await Promise.all([1, 2, 1, 2, 1].map((i) => pdfPage(path, i, facts, draw)));
		expect([calls, most]).toEqual([2, 1]);
	});

	it('holds to the limits: pages, the file’s bytes, and a page that draws too long', async () => {
		LIMITS.pages = 2;
		expect(await said(pdfFacts(fixture('tide-charts.pdf')))).toBe('large');
		Object.assign(LIMITS, limits);
		const size = readFileSync(join(fixtures, 'mixed.pdf')).length;
		LIMITS.bytes = size - 1;
		expect(await said(pdfFacts(fixture('mixed.pdf')))).toBe('large');
		Object.assign(LIMITS, limits);
		// A drawing that never ends is stopped, its turn given back, and nothing kept.
		LIMITS.ms = 20;
		let stopped = false;
		const forever: Draw = (_p, _i, _s, signal) =>
			new Promise(() => signal.addEventListener('abort', () => (stopped = true)));
		const path = fixture('mixed.pdf');
		const facts = await pdfFacts(path);
		expect(await said(pdfPage(path, 1, facts, forever))).toBe('large');
		expect(stopped).toBe(true);
		const ok: Draw = async () => ({ bytes: Buffer.from('p'), type: 'image/png' });
		expect((await pdfPage(path, 2, facts, ok)).type).toBe('image/png');
		expect(readdirSync(join(comicCache(), left()[0]))).toEqual(['00003.png']);
	});

	it('says a page pdf.js could not draw is damaged, and keeps nothing of it', async () => {
		const fails: Draw = async () => {
			throw new Error('pdf.js: bad XRef entry');
		};
		const path = fixture('mixed.pdf');
		expect(await said(pdfPage(path, 1, await pdfFacts(path), fails))).toBe('broken');
		expect(left()).toEqual([]);
	});

	it('says a drawn page the storage has no room to keep is refused as a full share, keeping nothing', async () => {
		const draw: Draw = async (_p, index) => ({
			bytes: Buffer.from(`page ${index}`),
			type: 'image/webp'
		});
		const path = fixture('mixed.pdf');
		const facts = await pdfFacts(path);
		web.failing = { path: comicCache(), on: 'write', code: 'ENOSPC' };
		try {
			const e = await pdfPage(path, 1, facts, draw).catch((e: unknown) => e);
			expect([e instanceof ComicError, (e as { why?: string }).why]).toEqual([true, 'full']);
			expect((e as Error).message).toContain('PDF');
		} finally {
			web.failing = null;
		}
		const dir = left()[0];
		expect(dir === undefined ? [] : readdirSync(join(comicCache(), dir))).toEqual([]);
		// Once there is room it is drawn and kept.
		expect(Buffer.from((await pdfPage(path, 1, facts, draw)).bytes).toString()).toBe('page 1');
	});

	it('draws a page at two pixels a point, its longer side at most 16384', () => {
		expect(drawSize(200, 300)).toEqual({ w: 400, h: 600 });
		expect(drawSize(10000, 5000)).toEqual({ w: SIDE_MAX, h: 8192 });
		expect(drawSize(300, 20000)).toEqual({ w: 246, h: SIDE_MAX });
	});
});

/**
 * Last in the file: the decoder is compiled once a process and kept, so only
 * a fresh module can meet a first compile, and `vi.resetModules` leaves every
 * later `import()` of the archive modules a fresh copy (a ComicError of
 * another class).
 */
describe('a decoder that doesn’t compile', () => {
	it('can’t read the file just now, and compiles again for the next', async () => {
		const { rar5 } = await import('./fixtures/formats/rar');
		const path = file(rar5([['1.png', latin('1.png')]]), `io${++n}.cbr`);
		const compile = vi
			.spyOn(WebAssembly, 'compile')
			.mockRejectedValueOnce(new Error('CompileError: refused'));
		try {
			vi.resetModules();
			const fresh = await import('$lib/server/archive/libarchive');
			const cache = await import('$lib/server/archive/cache');
			const run = () => cache.unpacked(path, fresh.wasmUnpack('CBR', false));
			const e = await run().catch((e: unknown) => e);
			expect([e instanceof cache.ComicError, (e as { why?: string }).why]).toEqual([
				true,
				'unreadable'
			]);
			expect((await run()).files).toHaveLength(1);
			expect(compile).toHaveBeenCalledTimes(2);
		} finally {
			compile.mockRestore();
		}
	});
});
