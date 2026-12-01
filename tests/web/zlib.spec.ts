/**
 * The web edition's `node:zlib` and `node:stream` (web/zlib.js, web/stream.js):
 * `inflateRaw` on the browser's DecompressionStream, held to the same
 * `maxOutputLength` as Node's, and a CBZ's deflated member read through it by
 * src/lib/server/zip.ts exactly as the server worker reads one.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { inflateRaw, inflateRawBounded } from '../../web/zlib.js';
import { Readable } from '../../web/stream.js';
import { zip } from '../helpers/zip-writer';

// zip.ts imports node:zlib; here it gets the web edition's, as the server
// worker's bundle does (web/node-stubs.js).
vi.mock('node:zlib', async (real) => ({
	...(await real<typeof import('node:zlib')>()),
	...(await import('../../web/zlib.js')),
	inflateRawSync: () => {
		throw new Error('node:zlib.inflateRawSync is not in the web edition');
	}
}));

describe('inflateRaw in the web edition', () => {
	it('inflates what Node deflated', async () => {
		const text = 'a page of a chapter '.repeat(200);
		const out = await inflateRawBounded(deflateRawSync(Buffer.from(text)));
		expect(Buffer.from(out).toString()).toBe(text);
	});

	it('stops at maxOutputLength with Node’s code, before inflating the rest', async () => {
		const bomb = deflateRawSync(Buffer.alloc(10 * 1024 * 1024));
		await expect(inflateRawBounded(bomb, { maxOutputLength: 100 })).rejects.toMatchObject({
			code: 'ERR_BUFFER_TOO_LARGE'
		});
		// Exactly the bound is still whole.
		const exact = await inflateRawBounded(deflateRawSync(Buffer.alloc(100, 7)), {
			maxOutputLength: 100
		});
		expect(exact.length).toBe(100);
	});

	it('answers through a callback, as Node’s inflateRaw does', async () => {
		const out = await new Promise<Buffer>((resolve, reject) =>
			inflateRaw(deflateRawSync(Buffer.from('hi')), {}, (e, b) => (e ? reject(e) : resolve(b!)))
		);
		expect(out.toString()).toBe('hi');
		const err = await new Promise<Error | null>((resolve) =>
			inflateRaw(Buffer.from([0xff, 0xff, 0xff]), (e) => resolve(e))
		);
		expect(err).toBeInstanceOf(Error);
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
