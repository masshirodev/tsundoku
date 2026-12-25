import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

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
