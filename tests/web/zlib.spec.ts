/**
 * The web edition's `node:zlib` and `node:stream` (web/zlib.js, web/stream.js):
 * `inflateRaw` and `gunzip` on the browser's DecompressionStream, held to the
 * same `maxOutputLength` as Node's; a CBZ's deflated member and a Mihon backup
 * read through them by the server code, exactly as the server worker does. And
 * the calls that write a zip and the downloader's backup, `crc32`,
 * `deflateRawSync` and `gzipSync`, held to Node's.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type * as NodeZlib from 'node:zlib';
import * as ours from '../../web/zlib.js';
import { Readable } from '../../web/stream.js';
import { zip } from '../helpers/zip-writer';

// zip.ts imports node:zlib; here it gets the web edition's, as the server
// worker's bundle does (web/node-stubs.js).
vi.mock('node:zlib', async (real) => ({
	...(await real<typeof import('node:zlib')>()),
	...(await import('../../web/zlib.js')),
	inflateRawSync: () => {
		throw new Error('node:zlib.inflateRawSync is not in the web edition');
	},
	gunzipSync: () => {
		throw new Error('node:zlib.gunzipSync is not in the web edition');
	}
}));

// Node's own, past the mock above.
const { crc32, deflateRawSync, gzipSync, inflateRawSync } =
	await vi.importActual<typeof NodeZlib>('node:zlib');
const { gunzip, inflateRaw } = ours;

/** A call in Node's callback form, as a promise. */
const asked = (call: typeof gunzip, data: Uint8Array, options = {}) =>
	new Promise<Buffer>((resolve, reject) =>
		call(data, options, (e, out) => (e ? reject(e) : resolve(out!)))
	);

describe.each([
	['inflateRaw', inflateRaw, deflateRawSync],
	['gunzip', gunzip, gzipSync]
] as const)('%s in the web edition', (_, call, pack) => {
	it('reads what Node packed', async () => {
		const text = 'a page of a chapter '.repeat(200);
		expect((await asked(call, pack(Buffer.from(text)))).toString()).toBe(text);
	});

	it('stops at maxOutputLength with Node’s code, before inflating the rest', async () => {
		const bomb = pack(Buffer.alloc(10 * 1024 * 1024));
		await expect(asked(call, bomb, { maxOutputLength: 100 })).rejects.toMatchObject({
			code: 'ERR_BUFFER_TOO_LARGE'
		});
		// Exactly the bound is still whole; one byte past it is not.
		const exact = await asked(call, pack(Buffer.alloc(100, 7)), { maxOutputLength: 100 });
		expect(exact.length).toBe(100);
		await expect(
			asked(call, pack(Buffer.alloc(101, 7)), { maxOutputLength: 100 })
		).rejects.toMatchObject({ code: 'ERR_BUFFER_TOO_LARGE' });
	});

	it('refuses a file cut off, and bytes that are not one, with an Error', async () => {
		const whole = pack(Buffer.from('a page of a chapter '.repeat(200)));
		await expect(asked(call, whole.subarray(0, whole.length - 9))).rejects.toBeInstanceOf(Error);
		await expect(asked(call, Buffer.from([0xff, 0xff, 0xff]))).rejects.toBeInstanceOf(Error);
	});

	it('takes the callback in the options’ place, as Node’s does', async () => {
		const out = await new Promise((resolve) =>
			call(pack(Buffer.from('hi')), (_e, b) => resolve(b?.toString()))
		);
		expect(out).toBe('hi');
	});
});

describe('writing a zip in the web edition', () => {
	const noise = (n: number) =>
		Buffer.from(Uint8Array.from({ length: n }, (_, i) => (i * 7919) >> 3));
	const sizes = [0, 1, 65_534, 65_535, 65_536, 131_070, 131_071, 300_000];

	it.each(sizes)('crc32 and deflateRawSync of %i bytes are what Node reads', (n) => {
		const data = noise(n);
		expect(ours.crc32(data)).toBe(crc32(data));
		const packed = ours.deflateRawSync(data);
		expect(inflateRawSync(packed).equals(data)).toBe(true);
	});

	it('takes text and a running value, as Node’s do', () => {
		expect(ours.crc32('灯の湾')).toBe(crc32('灯の湾'));
		expect(ours.crc32('b', ours.crc32('a'))).toBe(crc32('ab'));
		expect(inflateRawSync(ours.deflateRawSync('灯の湾')).toString()).toBe('灯の湾');
	});

	it('zip() writes a book every other tool reads, deflated members included', async () => {
		const { zip: write } = await import('$lib/server/zip-write');
		const { listZip, readMember } = await import('$lib/server/zip');
		const data = noise(70_000);
		const file = join(mkdtempSync(join(process.cwd(), 'temp', 'web-zlib-')), 'a.epub');
		const bytes = write([
			{ name: 'mimetype', data: 'application/epub+zip' },
			{ name: 'a.bin', data, deflate: true }
		]);
		writeFileSync(file, bytes);
		const fh = await open(file, 'r');
		try {
			const members = await listZip(fh, bytes.length);
			expect((await readMember(fh, members[1])).equals(data)).toBe(true);
			expect(bytes.readUInt32LE(14)).toBe(crc32('application/epub+zip'));
		} finally {
			await fh.close();
			rmSync(join(file, '..'), { recursive: true, force: true });
		}
	});
});

describe('a Mihon backup read through the web edition’s zlib', () => {
	it('reads a whole one, and says the same of a bad one as the self-hosted app', async () => {
		const { readBackupFile } = await import('$lib/server/import/backup');
		const { backup } = await import('../helpers/mihon-fixture');
		const file = new Uint8Array(gzipSync(backup()));
		expect(await readBackupFile(file, 'a.tachibk')).toMatchObject({ ok: true, app: 'mihon' });
		expect(await readBackupFile(file.subarray(0, file.length - 40), 'cut.tachibk')).toEqual({
			ok: false,
			app: 'mihon',
			reason: 'CUT.TACHIBK · A .tachibk THAT ISN’T WHOLE (CUT OFF IN THE COPY) · NOTHING CHANGED'
		});
		const bomb = new Uint8Array(gzipSync(Buffer.alloc(3 * 1024 * 1024)));
		expect(await readBackupFile(bomb, 'bomb.tachibk', 1024 * 1024)).toEqual({
			ok: false,
			app: 'mihon',
			reason: 'BOMB.TACHIBK · IT UNPACKS TO MORE THAN THE 1 MB A BACKUP MAY HOLD · NOTHING CHANGED'
		});
	});
});

describe('gzipSync in the web edition', () => {
	it.each([0, 1, 0xffff, 0xffff + 1, 200_000])('%i bytes come back whole from Node', async (n) => {
		const data = Buffer.from(Uint8Array.from({ length: n }, (_, i) => (i * 31) & 0xff));
		const node = await vi.importActual<typeof NodeZlib>('node:zlib');
		const made = ours.gzipSync(data);
		expect(node.gunzipSync(made).equals(data)).toBe(true);
		const back = await new Promise<Buffer>((done, fail) =>
			ours.gunzip(made, {}, (e, out) => (e ? fail(e) : done(out!)))
		);
		expect(back.equals(data)).toBe(true);
	});

	it('is a backup the import reads, as the downloader writes it', async () => {
		const { readBackupFile } = await import('$lib/server/import/backup');
		const { backup } = await import('../helpers/mihon-fixture');
		const file = new Uint8Array(ours.gzipSync(backup()));
		expect(await readBackupFile(file, 'a.tachibk')).toMatchObject({ ok: true, app: 'mihon' });
	});
});

describe('a CBZ member read by zip.ts through the web edition’s zlib', () => {
	const dir = mkdtempSync(join(process.cwd(), 'temp', 'web-zlib-'));
	const at = (name: string, bytes: Buffer) => {
		const path = join(dir, name);
		writeFileSync(path, bytes);
		return path;
	};

	it('reads a deflated page, and stops a bomb at the size its directory claims', async () => {
		const { listZip, readMember } = await import('$lib/server/zip');
		const bytes = zip([
			{ name: '001.png', data: Buffer.alloc(5000, 3), deflate: true },
			{ name: 'bomb.bin', data: Buffer.alloc(10 * 1024 * 1024), deflate: true }
		]);
		// The bomb's directory entry says 100 bytes.
		const second = bytes.indexOf(
			Buffer.from([0x50, 0x4b, 0x01, 0x02]),
			bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 4
		);
		bytes.writeUInt32LE(100, second + 24);
		const fh = await open(at('a.cbz', bytes), 'r');
		try {
			const members = await listZip(fh, bytes.length);
			expect((await readMember(fh, members[0])).equals(Buffer.alloc(5000, 3))).toBe(true);
			await expect(readMember(fh, members[1])).rejects.toThrow(/inflates past the 100 bytes/);
		} finally {
			await fh.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('Readable.toWeb in the web edition', () => {
	it('hands a web stream back, and refuses anything else naming the call', () => {
		const s = new ReadableStream();
		expect(Readable.toWeb(s)).toBe(s);
		expect(() => Readable.toWeb({})).toThrow(/Readable\.toWeb/);
		expect(() => Readable.from([])).toThrow('node:stream.Readable.from is not in the web edition');
	});
});
