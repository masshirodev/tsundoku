import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'tsundoku-rar-'));
process.env.COVER_DIR = join(dir, 'covers');
const { comicCache, ComicError, countPages, isRar, LIMITS, NoTool, unpacked } =
	await import('$lib/server/rar');

/**
 * A CBR read through bsdtar (doc/IMPORT-FORMATS.md, "Loose comics"). The archives are written by hand here,
 * of made-up bytes: no tool on this machine makes a RAR, and no real comic is committed.
 */
const there = spawnSync('bsdtar', ['--version']).status === 0;
/** A number as RAR 5 writes it: seven bits a byte, the lowest first. */
const vint = (n: number): number[] =>
	n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...vint(Math.floor(n / 128))];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
/** A RAR 5 of stored members, by hand: nothing here can make one (doc/IMPORT-FORMATS.md, "Loose comics"). */
const rar = (members: [name: string, data: Uint8Array][]): Buffer => {
	const block = (type: number, body: number[], data?: Uint8Array) => {
		const head = [
			...vint(type),
			...vint(data ? 2 : 0),
			...(data ? vint(data.length) : []),
			...body
		];
		const sized = Buffer.from([...vint(head.length), ...head]);
		return Buffer.concat([Buffer.from(le32(crc32(sized))), sized, data ?? Buffer.alloc(0)]);
	};
	return Buffer.concat([
		Buffer.from('Rar!\x1a\x07\x01\x00', 'latin1'),
		block(1, vint(0)),
		...members.map(([name, data]) => {
			const n = Buffer.from(name);
			return block(
				2,
				[
					...vint(4),
					...vint(data.length),
					...vint(0o100644),
					...le32(crc32(data)),
					...vint(0),
					...vint(1),
					...vint(n.length),
					...n
				],
				data
			);
		}),
		block(5, vint(0))
	]);
};

const limits = { ...LIMITS };
let n = 0;
const file = (data: Uint8Array, name = `c${++n}.cbr`) => {
	const path = join(dir, name);
	writeFileSync(path, data);
	return path;
};
const bytes = (s: string) => Buffer.from(s);
/** A program standing in for bsdtar. */
const program = (body: string) => {
	const path = join(dir, `tool-${++n}`);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	process.env.BSDTAR = path;
};
const said = (p: Promise<unknown>) =>
	p.then(
		() => 'read',
		(e: unknown) => (e instanceof ComicError ? e.message.split(':')[0] : `not ours: ${String(e)}`)
	);
const DAMAGED = 'THIS CBR DOESN’T OPEN';

beforeEach(() => rmSync(comicCache(), { recursive: true, force: true }));
afterEach(() => {
	delete process.env.BSDTAR;
	Object.assign(LIMITS, limits);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('knows a RAR by how it starts, and nothing else', () => {
	expect(isRar(rar([]))).toBe(true);
	expect(isRar(Buffer.from('Rar!\x1a\x07\x00', 'latin1'))).toBe(true);
	expect(isRar(Buffer.from('PK\x03\x04aaaa', 'latin1'))).toBe(false);
	// A format of bsdtar's that names other files of the disk.
	expect(isRar(Buffer.from('#mtree\n'))).toBe(false);
	expect(isRar(Buffer.alloc(0))).toBe(false);
});

describe.skipIf(!there)('with bsdtar (skipped where the program is missing)', () => {
	it('counts the pages and unpacks them in natural order, pictures alone', async () => {
		const long = `${'a folder with a long name/'.repeat(12)}12.png`;
		const path = file(
			rar([
				['10.png', bytes('ten')],
				['2.JPG', bytes('two')],
				[long, bytes('long')],
				['é 日本.webp', bytes('named')],
				['__MACOSX/1.png', bytes('fork')],
				['notes.txt', bytes('text')]
			])
		);
		expect(await countPages(path)).toBe(4);
		const got = await unpacked(path);
		expect(got.files.map((f) => f.replace(/^\d+/, ''))).toEqual(['.jpg', '.png', '.png', '.webp']);
		expect(got.files.map((f) => readFileSync(join(got.dir, f), 'utf8'))).toEqual([
			'two',
			'ten',
			'long',
			'named'
		]);
	});

	it('orders by the whole name, however long', async () => {
		const deep = (chapter: string) => `${'a'.repeat(250)}/${chapter}/${'b'.repeat(200)}/1.png`;
		const path = file(
			rar([
				[deep('10'), bytes('ten')],
				[deep('2'), bytes('two')]
			])
		);
		const got = await unpacked(path);
		expect(got.files.map((f) => readFileSync(join(got.dir, f), 'utf8'))).toEqual(['two', 'ten']);
	});

	it('writes nothing outside its folder, and under no name of the archive’s', async () => {
		const path = file(
			rar([
				['../../../up.png', bytes('up')],
				[`${dir}/abs.png`, bytes('abs')],
				['ok.png', bytes('ok')]
			])
		);
		const got = await unpacked(path);
		expect(got.files).toEqual(['00001.png', '00002.png', '00003.png']);
		expect(readdirSync(comicCache())).toHaveLength(1);
		for (const p of [join(dir, 'up.png'), join(dir, '..', 'up.png'), join(dir, 'abs.png')])
			expect(existsSync(p)).toBe(false);
	});

	it('opens a file whose name looks like an option', async () => {
		const path = file(rar([['1.png', bytes('one')]]), '--use-compress-program=touch x.cbr');
		expect(await countPages(path)).toBe(1);
		expect((await unpacked(path)).files).toHaveLength(1);
	});

	it('unpacks once, and again when the file changed', async () => {
		const path = file(rar([['1.png', bytes('one')]]));
		const [a, b] = await Promise.all([unpacked(path), unpacked(path)]);
		expect(b).toBe(a);
		process.env.BSDTAR = join(dir, 'no such program');
		expect((await unpacked(path)).dir).toBe(a.dir);
		delete process.env.BSDTAR;
		writeFileSync(path, rar([['1.png', bytes('other')]]));
		const c = await unpacked(path);
		expect(c.dir).not.toBe(a.dir);
		expect(readFileSync(join(c.dir, c.files[0]), 'utf8')).toBe('other');
	});

	it('refuses one past its limits, and leaves nothing of it', async () => {
		const path = file(
			rar([
				['1.png', bytes('x'.repeat(600))],
				['2.png', bytes('y'.repeat(600))]
			])
		);
		LIMITS.pages = 1;
		expect(await said(unpacked(path))).toBe(DAMAGED);
		LIMITS.pages = limits.pages;
		LIMITS.bytes = 1000;
		expect(await said(unpacked(path))).toBe(DAMAGED);
		expect(readdirSync(comicCache())).toEqual([]);
		LIMITS.bytes = limits.bytes;
		expect((await unpacked(path)).files).toHaveLength(2);
	});

	it('keeps the ones opened last, under its limit', async () => {
		const made = [];
		for (const c of ['a', 'b', 'c']) {
			const u = await unpacked(file(rar([['1.png', bytes(c.repeat(100))]])));
			made.push(u.dir);
		}
		const left = join(comicCache(), 'dead.1.partial');
		mkdirSync(left);
		for (const [i, d] of [...made, left].entries()) utimesSync(d, 1000 + i, 1000 + i);
		// The first was opened again since: it stays, and the second goes.
		LIMITS.cache = 300;
		utimesSync(made[0], 5000, 5000);
		const last = await unpacked(file(rar([['1.png', bytes('d'.repeat(100))]])));
		expect([...made, left, last.dir].map((d) => existsSync(d))).toEqual([
			true,
			false,
			true,
			false,
			true
		]);
		// One larger than the limit by itself still opens.
		LIMITS.cache = 10;
		const large = await unpacked(file(rar([['1.png', bytes('e'.repeat(100))]])));
		expect(existsSync(large.dir)).toBe(true);
		expect(existsSync(last.dir)).toBe(false);
	});
});

describe('when it can’t be read', () => {
	const path = file(rar([['1.png', bytes('one')]]));
	it('says the program is missing', async () => {
		process.env.BSDTAR = join(dir, 'no such program');
		await expect(countPages(path)).rejects.toBeInstanceOf(NoTool);
		await expect(unpacked(path)).rejects.toBeInstanceOf(NoTool);
		expect(readdirSync(comicCache())).toEqual([]);
	});

	it('says the file doesn’t open when the program fails, stops halfway or never ends', async () => {
		program('exit 1');
		expect(await said(countPages(path))).toBe(DAMAGED);
		expect(await said(unpacked(path))).toBe(DAMAGED);
		// A tar cut in its first header, from a program that says all is well.
		program('printf 1.png');
		expect(await said(unpacked(path))).toBe(DAMAGED);
		LIMITS.ms = 200;
		program('exec sleep 20');
		const at = Date.now();
		expect(await said(countPages(path))).toBe(DAMAGED);
		expect(Date.now() - at).toBeLessThan(10_000);
		expect(readdirSync(comicCache())).toEqual([]);
	});
});
