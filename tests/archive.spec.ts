import {
	existsSync,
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

/** The web edition's fs has no `utimes`: its stand-in throws as it is called (web/node-stubs.js). */
const web = vi.hoisted(() => ({ noUtimes: false }));
vi.mock('node:fs/promises', async (real) => {
	const fs = await real<typeof import('node:fs/promises')>();
	return {
		...fs,
		utimes: (...a: Parameters<typeof fs.utimes>) => {
			if (web.noUtimes) throw new Error('node:fs/promises.utimes is not in the web edition');
			return fs.utimes(...a);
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
		expect(await said(comicPages(path, '7z'))).toBe('large');
		expect(left()).toEqual([]);
		rmSync(path);
	});

	it('says what isn’t an archive is damaged', async () => {
		expect(await said(comicPages(file(Buffer.from('7z\xbc\xaf no more'), 'x.cb7'), '7z'))).toBe(
			'broken'
		);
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
