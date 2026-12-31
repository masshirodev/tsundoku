/**
 * The web edition's stand-ins (doc/WEB-EDITION.md): what replaces a Node
 * piece in the browser build must answer as that piece does. Each part is
 * checked against the real thing where Node has it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cutBox } from '$lib/library/cover-pick';
import BetterSqlite from 'better-sqlite3';
// web/ is plain JavaScript with JSDoc types, checked by svelte-check through
// these imports.
import nodePath from 'node:path';
import { randomBytes } from 'node:crypto';
import realSharp from 'sharp';
import * as nodeNet from 'node:net';
import * as webNet from '../web/net.js';
import webSharp, {
	asStored,
	greyPixels,
	pixelStats,
	plan,
	resizeOf,
	trimBox
} from '../web/sharp.js';

type Resize = import('sharp').ResizeOptions & { fit?: 'cover' | 'inside'; position?: 'top' };
import WebSqlite, { load, ready } from '../web/sqlite.js';
import * as webPath from '../web/node-path.js';
import { nodeStubs } from '../web/node-stubs.js';
import { holdTheStart } from '../web/adapter.js';
import { AsyncLocalStorage } from '../web/async-hooks.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- both databases are driven the same untyped way */
type Db = any;

/** The same statements on both, so every answer can be compared. */
function exercise(db: Db) {
	const out: Record<string, unknown> = {};
	db.exec(
		'CREATE TABLE series (id INTEGER PRIMARY KEY, title TEXT NOT NULL, rating INTEGER NOT NULL DEFAULT 0)'
	);
	const insert = db.prepare('INSERT INTO series (title, rating) VALUES (?, ?)');
	out.first = insert.run('Invented One', 4);
	out.second = insert.run(['Invented Two', 0]);
	out.named = db
		.prepare('INSERT INTO series (title, rating) VALUES (@title, @rating)')
		.run({ title: 'Invented Three', rating: 10 });
	out.get = db.prepare('SELECT id, title FROM series WHERE rating = ?').get(10);
	out.missing = db.prepare('SELECT id FROM series WHERE id = ?').get(99);
	out.all = db.prepare('SELECT title FROM series ORDER BY id').all();
	out.pluck = db.prepare('SELECT title FROM series ORDER BY id').pluck().all();
	out.raw = db.prepare('SELECT id, rating FROM series ORDER BY id').raw().all();
	out.changes = db.prepare('UPDATE series SET rating = rating + 1').run().changes;
	out.version = db.pragma('user_version', { simple: true });
	out.pragmaRows = db.pragma('table_info(series)').map((r: { name: string }) => r.name);

	const add = db.transaction((title: string) => insert.run(title, 1));
	add('Invented Four');
	const fails = db.transaction(() => {
		insert.run('Rolled Back', 1);
		throw new Error('boom');
	});
	expect(() => fails()).toThrow('boom');
	// A transaction inside one is a savepoint: the inner rolls back alone.
	const outer = db.transaction(() => {
		insert.run('Outer Kept', 1);
		try {
			fails();
		} catch {
			// the inner one's failure is the point
		}
	});
	outer();
	out.afterTx = db.prepare('SELECT title FROM series ORDER BY id').pluck().all();
	out.inTx = db.inTransaction;
	expect(() => db.prepare('SELEKT nope')).toThrow();
	expect(() => db.prepare('SELECT ?').get(true)).toThrow();
	return out;
}

describe('the SQLite stand-in', () => {
	it('answers every call tsundoku makes as better-sqlite3 does', async () => {
		await load();
		const real = exercise(new BetterSqlite(':memory:'));
		const web = exercise(new WebSqlite(':memory:'));
		expect(web).toEqual(real);
		expect(web.afterTx).toEqual([
			'Invented One',
			'Invented Two',
			'Invented Three',
			'Invented Four',
			'Outer Kept'
		]);
	});

	it('refuses a file database before the OPFS pool is ready', async () => {
		await load();
		expect(() => new WebSqlite('/tsundoku.sqlite')).toThrow('ready() has not finished');
	});
});

describe('node:path in the browser', () => {
	const cases = [
		['join', ['a', 'b/../c', './d']],
		['join', ['/x/', '', 'y']],
		['join', ['']],
		['normalize', ['/a//b/../c/./']],
		['normalize', ['../a/..']],
		['dirname', ['/a/b/c.txt']],
		['dirname', ['c.txt']],
		['dirname', ['/']],
		['basename', ['/a/b/c.txt', '.txt']],
		['basename', ['/a/b/']],
		['extname', ['archive.tar.gz']],
		['extname', ['.hidden']],
		['relative', ['/a/b/c', '/a/d']],
		['resolve', ['/a', 'b', '../c']],
		['isAbsolute', ['/a']],
		['parse', ['/home/u/file.cbz']]
	] as const;
	for (const [fn, args] of cases) {
		it(`${fn}(${args.map((a) => JSON.stringify(a)).join(', ')})`, () => {
			expect((webPath as any)[fn](...args)).toEqual((nodePath.posix as any)[fn](...args));
		});
	}
});

describe('the Buffer the server worker gets', () => {
	// web/process.js sets the `buffer` package as the global Buffer. Version 5
	// lacked the BigInt reads an APK's signing block needs (readBigUInt64LE),
	// and installing failed in the browser only; package.json pins 6.
	it('has the reads the server code uses', async () => {
		// 'buffer/' is the package; a bare 'buffer' in Node is Node's own.
		const { Buffer: WebBuffer } = await import('buffer/');
		const b = WebBuffer.from([1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0]);
		expect(b.readBigUInt64LE(0)).toBe(1n);
		expect(b.readUInt32LE(8)).toBe(2);
		expect(typeof WebBuffer.prototype.readBigInt64LE).toBe('function');
	});

	// The package lacks base64url, which the server code uses for ids and
	// tokens; web/buffer.js adds it. Every answer is checked against Node's.
	it('speaks base64url as Node does', async () => {
		const { Buffer: WebBuffer } = await import('../web/buffer.js');
		expect(WebBuffer.isEncoding('base64url')).toBe(true);
		for (let n = 0; n < 40; n++) {
			const raw = randomBytes(n);
			const want = raw.toString('base64url');
			const web = WebBuffer.from(raw);
			expect(web.toString('base64url')).toBe(want);
			expect(web.toString('base64url', 1, n)).toBe(raw.toString('base64url', 1, n));
			expect([...WebBuffer.from(want, 'base64url')]).toEqual([...raw]);
			expect(WebBuffer.byteLength(want, 'base64url')).toBe(Buffer.byteLength(want, 'base64url'));
		}
		const out = WebBuffer.alloc(4);
		out.write('-_8', 'base64url');
		expect([...out]).toEqual([...Buffer.from('-_8', 'base64url'), 0, 0]);
		// Every other encoding is the package's own.
		expect(WebBuffer.from('héllo').toString()).toBe('héllo');
		expect(WebBuffer.from('aGk=', 'base64').toString('hex')).toBe('6869');
	});
});

describe('the node:net stand-in', () => {
	// web/net.js: the pure calls only, net-guard.ts's isIP among them.
	const cases = [
		'1.2.3.4',
		'255.255.255.255',
		'256.1.1.1',
		'01.2.3.4',
		'1.2.3',
		'1.2.3.4.5',
		'0.0.0.0',
		'::',
		'::1',
		'1::',
		'1::2',
		'fe80::1%eth0',
		'fe80::1%',
		'::ffff:1.2.3.4',
		'::ffff:1.2.3.256',
		'1:2:3:4:5:6:7:8',
		'1:2:3:4:5:6:7:8:9',
		'1:2:3:4:5:6:7::',
		'::2:3:4:5:6:7:8',
		'1:2:3:4:5:6::7:8',
		':1:2:3:4:5:6:7',
		' 1.2.3.4',
		'localhost',
		'example.org',
		'[::1]',
		'12345::',
		'g::1',
		'1:::2',
		'1::2::3',
		'1:2:3:4:5:6:1.2.3.4',
		'1:2:3:4:5:6:7:1.2.3.4',
		'::1.2.3.4',
		'1.2.3.4::',
		':',
		'',
		'2001:DB8::A',
		'1:2:3:4:5:6:7:',
		'::%eth0',
		'abcd::12345'
	];
	it.each(cases)('answers %j as Node does', (c) => {
		expect(webNet.isIP(c)).toBe(nodeNet.isIP(c));
		expect(webNet.isIPv4(c)).toBe(nodeNet.isIPv4(c));
		expect(webNet.isIPv6(c)).toBe(nodeNet.isIPv6(c));
	});
});

describe('the sharp stand-in', () => {
	// web/sharp.js draws thumbnails with OffscreenCanvas, which Node lacks; its
	// geometry is a pure function, held to the size real sharp gives.
	const cases: [number, number, Resize][] = [
		[1200, 1800, { width: 400, withoutEnlargement: true }],
		[300, 450, { width: 400, withoutEnlargement: true }],
		[800, 12000, { width: 400, height: 580, fit: 'cover', position: 'top' }],
		[1920, 1080, { width: 400, height: 225, fit: 'cover' }],
		[1000, 1000, { width: 320, height: 180, fit: 'cover' }],
		[333, 777, { width: 320, withoutEnlargement: true }],
		[640, 480, { height: 120 }]
	];
	it.each(cases)('cuts %ix%i as sharp does for %o', async (w, h, r) => {
		const real = await realSharp({
			create: { width: w, height: h, channels: 3, background: '#808080' }
		})
			.resize(r)
			.webp()
			.toBuffer({ resolveWithObject: true });
		const p = plan(w, h, r);
		expect([p.dw, p.dh]).toEqual([real.info.width, real.info.height]);
		expect(p.sx + p.sw).toBeLessThanOrEqual(w);
		expect(p.sy + p.sh).toBeLessThanOrEqual(h);
		// The source piece has the output's aspect, to a pixel's rounding.
		expect(Math.abs(p.sw / p.sh - p.dw / p.dh)).toBeLessThan(0.01 + 1 / Math.min(p.sw, p.sh));
		if (r.position === 'top') expect(p.sy).toBe(0);
	});

	// A cover cut to its tile: the piece `cutBox` says, then that piece to 400 × 580.
	it.each([
		[1200, 400, null],
		[1200, 400, 0.2],
		[300, 2400, 1],
		[401, 999, 0.333],
		[400, 580, 0.5]
	])('takes a piece of %ix%i first (cut %s), the same one sharp does', async (w, h, cut) => {
		const box = cutBox(w, h, cut);
		const raw = Buffer.alloc(w * h * 3);
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				raw[(y * w + x) * 3] = (x * 255) / w;
				raw[(y * w + x) * 3 + 1] = (y * 255) / h;
			}
		const picture = realSharp(raw, { raw: { width: w, height: h, channels: 3 } });
		const size = { width: 400, height: 580, fit: 'fill' } as const;
		const { data, info } = await picture
			.clone()
			.extract(box)
			.resize(size)
			.raw()
			.toBuffer({ resolveWithObject: true });
		const p = plan(w, h, size, box);
		expect([p.dw, p.dh]).toEqual([info.width, info.height]);
		expect([p.sx, p.sy, p.sw, p.sh]).toEqual([box.left, box.top, box.width, box.height]);
		// Each corner of what sharp made is the colour at that corner of the piece.
		const at = (x: number, y: number) => [
			...data.subarray((y * 400 + x) * 3, (y * 400 + x) * 3 + 2)
		];
		const near = (got: number[], x: number, y: number) => {
			expect(Math.abs(got[0] - (x * 255) / w)).toBeLessThan(6);
			expect(Math.abs(got[1] - (y * 255) / h)).toBeLessThan(6);
		};
		near(at(0, 0), p.sx, p.sy);
		near(at(399, 579), p.sx + p.sw - 1, p.sy + p.sh - 1);
	});
	it('refuses a piece past the picture, as sharp does', () => {
		for (const box of [
			{ left: 90, top: 0, width: 20, height: 10 },
			{ left: -1, top: 0, width: 5, height: 5 },
			{ left: 0, top: 0, width: 0, height: 5 },
			{ left: 0.5, top: 0, width: 5, height: 5 }
		])
			expect(() => plan(100, 100, undefined, box), JSON.stringify(box)).toThrow(/extract/);
	});

	it.each([
		[[80, 80, { fit: 'cover' }]],
		[[400]],
		[[null, 120]],
		[[undefined, 120]],
		[[{ width: 400, height: 225, fit: 'cover' }]],
		[[320, 180]]
	] as [Parameters<typeof resizeOf>][])('takes resize(…%j) as sharp does', async (how) => {
		const real = await realSharp({
			create: { width: 640, height: 480, channels: 3, background: '#808080' }
		})
			.resize(...(how as Parameters<import('sharp').Sharp['resize']>))
			.toBuffer({ resolveWithObject: true })
			.catch(() => null);
		expect(real).not.toBeNull();
		const p = plan(640, 480, resizeOf(...how));
		expect([p.dw, p.dh]).toEqual([real!.info.width, real!.info.height]);
	});

	// A page's copy fitted to WebP's limit (highlights/pages.ts, `fitWebp`), and
	// the same rule in a box small enough to try any shape in.
	it.each([
		[20000, 1000, 16383],
		[1000, 20000, 16383],
		[1000, 333, 300],
		[333, 1000, 300],
		[1001, 667, 300],
		[401, 401, 300],
		[100, 50, 300]
	])('fits %ix%i inside a %i square as sharp does', async (w, h, side) => {
		const r = { width: side, height: side, fit: 'inside' } as const;
		const real = await realSharp({
			create: { width: w, height: h, channels: 3, background: '#808080' }
		})
			.resize(r)
			.raw()
			.toBuffer({ resolveWithObject: true });
		const p = plan(w, h, r);
		expect([p.dw, p.dh]).toEqual([real.info.width, real.info.height]);
		expect([p.sx, p.sy, p.sw, p.sh]).toEqual([0, 0, w, h]);
	});

	it('says which call is not in the web edition, and takes png, composite and trim', () => {
		for (const call of ['jpeg', 'toFile'])
			expect(() => (webSharp(new Uint8Array()) as any)[call](), call).toThrow(
				new RegExp(`sharp\\.${call} .*not in the web edition`)
			);
		const chain = webSharp(new Uint8Array());
		expect(chain.png()).toBe(chain);
		expect(chain.composite([])).toBe(chain);
		expect(chain.trim({ threshold: 24 })).toBe(chain);
	});
});

describe('a plain border without sharp', () => {
	/** A picture of one colour with blocks of another, as PNG, by real sharp. */
	async function framed(
		w: number,
		h: number,
		bg: { r: number; g: number; b: number },
		blocks: { x: number; y: number; w: number; h: number; c: { r: number; g: number; b: number } }[]
	) {
		const layers = await Promise.all(
			blocks.map(async (b) => ({
				input: await realSharp({
					create: { width: b.w, height: b.h, channels: 3, background: b.c }
				})
					.png()
					.toBuffer(),
				left: b.x,
				top: b.y
			}))
		);
		return realSharp({ create: { width: w, height: h, channels: 3, background: bg } })
			.composite(layers)
			.png()
			.toBuffer();
	}
	const white = { r: 255, g: 255, b: 255 };
	const black = { r: 0, g: 0, b: 0 };
	const cases: [string, Parameters<typeof framed>][] = [
		['a white-framed page', [100, 80, white, [{ x: 10, y: 7, w: 60, h: 50, c: black }]]],
		[
			'a black-framed page',
			[100, 80, black, [{ x: 3, y: 20, w: 90, h: 30, c: { r: 200, g: 180, b: 20 } }]]
		],
		[
			'a page with no border',
			[
				100,
				80,
				{ r: 20, g: 20, b: 20 },
				[{ x: 0, y: 0, w: 100, h: 80, c: { r: 200, g: 10, b: 10 } }]
			]
		],
		['one colour all over', [100, 80, { r: 240, g: 240, b: 240 }, []]],
		[
			'a grey just inside the threshold',
			[100, 80, white, [{ x: 10, y: 10, w: 50, h: 50, c: { r: 231, g: 231, b: 231 } }]]
		],
		[
			'one channel just past it',
			[100, 80, white, [{ x: 10, y: 10, w: 50, h: 50, c: { r: 230, g: 255, b: 255 } }]]
		],
		['a line one pixel thin', [100, 80, white, [{ x: 40, y: 10, w: 1, h: 50, c: black }]]],
		['a line two pixels thin', [100, 80, white, [{ x: 40, y: 10, w: 2, h: 50, c: black }]]],
		['a speck in a corner', [100, 80, white, [{ x: 98, y: 78, w: 2, h: 2, c: black }]]],
		['a short line on an edge', [100, 80, white, [{ x: 99, y: 30, w: 1, h: 5, c: black }]]],
		[
			'two blocks apart',
			[
				100,
				80,
				white,
				[
					{ x: 10, y: 10, w: 5, h: 5, c: black },
					{ x: 80, y: 60, w: 5, h: 5, c: black }
				]
			]
		]
	];
	it.each(cases)('finds %s as sharp’s trim does', async (_, args) => {
		const image = await framed(...args);
		const real = await realSharp(image)
			.trim({ threshold: 24 })
			.toBuffer({ resolveWithObject: true });
		const { data, width, height } = await rgba(image);
		expect(trimBox(data, width, height, 24)).toEqual({
			left: Math.abs(real.info.trimOffsetLeft ?? 0),
			top: Math.abs(real.info.trimOffsetTop ?? 0),
			width: real.info.width,
			height: real.info.height
		});
	});
});

/**
 * Pages drawn for these cases: panels, curves, half-transparent shapes and a
 * screentone, different for each seed, at sizes pages really have. A flat
 * picture has no hash (`usable`), so it would prove nothing.
 */
async function drawnPage(seed: number, w: number, h: number): Promise<Buffer> {
	let state = seed * 2_654_435_761;
	const r = () => {
		state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e37_79b9) >>> 0;
		return state / 2 ** 32;
	};
	const ink = () => `rgb(${[0, 0, 0].map(() => Math.floor(r() * 256)).join()})`;
	const shapes = Array.from({ length: 40 }, (_, i) => {
		const [x, y] = [r() * w, r() * h];
		if (i % 3 === 0)
			return `<rect x="${x}" y="${y}" width="${r() * w * 0.5}" height="${r() * h * 0.3}" fill="${ink()}"/>`;
		if (i % 3 === 1)
			return `<circle cx="${x}" cy="${y}" r="${r() * w * 0.25}" fill="${ink()}" fill-opacity="${0.4 + r() * 0.6}"/>`;
		return `<path d="M${x} ${y} L${r() * w} ${r() * h} L${r() * w} ${r() * h}" stroke="${ink()}" stroke-width="${2 + r() * 20}" fill="none"/>`;
	}).join('');
	return realSharp(
		Buffer.from(
			`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><pattern id="t" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.4" fill="#222"/></pattern></defs><rect width="${w}" height="${h}" fill="#f4f1ea"/>${shapes}<rect x="${w * 0.1}" y="${h * 0.5}" width="${w * 0.6}" height="${h * 0.2}" fill="url(#t)"/></svg>`
		)
	)
		.flatten()
		.png()
		.toBuffer();
}

/** A picture's pixels, RGBA, decoded by real sharp: what a canvas hands back. */
async function rgba(image: Buffer) {
	const { data, info } = await realSharp(image)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** The chain dupes.ts asks, on real sharp. */
const realGrey = (image: Buffer) =>
	realSharp(image, { failOn: 'none' }).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();

/** The bits of a page's hash (`imageHash`): each pixel brighter than its right neighbour. */
const hashBits = (px: Uint8Array) =>
	Array.from({ length: 64 }, (_, i) => {
		const at = Math.floor(i / 8) * 9 + (i % 8);
		return px[at] > px[at + 1];
	});

describe('grey pixels without sharp', () => {
	/** How far the stand-in is from sharp: the furthest grey level, and the bits of the hash that differ. */
	async function apart(image: Buffer) {
		const { data, width, height } = await rgba(image);
		const ours = greyPixels(data, width, height, 9, 8);
		const real = await realGrey(image);
		expect(ours.length).toBe(real.length);
		const [a, b] = [hashBits(ours), hashBits(real)];
		return {
			levels: Math.max(...ours.map((v, i) => Math.abs(v - real[i]))),
			bits: a.filter((bit, i) => bit !== b[i]).length
		};
	}

	it('weighs colours as sharp does: by their light, transparency dropped', async () => {
		for (const background of [
			{ r: 255, g: 0, b: 0, alpha: 1 },
			{ r: 0, g: 255, b: 0, alpha: 1 },
			{ r: 0, g: 0, b: 255, alpha: 1 },
			{ r: 128, g: 128, b: 128, alpha: 1 },
			{ r: 255, g: 0, b: 0, alpha: 0.5 }
		]) {
			const image = await realSharp({ create: { width: 90, height: 80, channels: 4, background } })
				.png()
				.toBuffer();
			expect((await apart(image)).levels, JSON.stringify(background)).toBeLessThanOrEqual(2);
		}
	});

	// A page matches within PAGE_BITS, 12 bits; a different page is 23 and up.
	// From the same pixels, the stand-in is within 3 levels and 3 bits of sharp.
	// A JPEG or a WebP sharp does not shrink from the same pixels: it has the
	// decoder make a smaller picture first, so those are further, and still
	// inside the threshold with room for a browser's own decoder.
	const SIZES = [
		[1200, 1700],
		[1115, 1600],
		[640, 960],
		[2000, 3000],
		[800, 9000]
	] as const;
	it.each(SIZES)(
		'a %i x %i page hashes as sharp hashes it',
		async (w, h) => {
			for (const seed of [1, 2]) {
				const png = await drawnPage(seed * w, w, h);
				const exact = await apart(png);
				expect(exact.levels).toBeLessThanOrEqual(3);
				expect(exact.bits).toBeLessThanOrEqual(3);
				for (const lossy of [
					await realSharp(png).jpeg({ quality: 85 }).toBuffer(),
					await realSharp(png).webp({ quality: 80 }).toBuffer()
				])
					expect((await apart(lossy)).bits).toBeLessThanOrEqual(9);
			}
		},
		60_000
	);

	it('a picture part see-through is weighed by what shows, and black where nothing does', async () => {
		const svg = (under: string) =>
			realSharp(
				Buffer.from(
					`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="800">${under}<circle cx="300" cy="300" r="280" fill="#c33" fill-opacity="0.6"/><rect x="400" y="350" width="450" height="400" fill="#28f"/></svg>`
				)
			)
				.png()
				.toBuffer();
		const covered = await svg('<rect width="900" height="800" fill="#ddd" fill-opacity="0.5"/>');
		expect((await apart(covered)).levels).toBeLessThanOrEqual(11);
		const { data, width, height } = await rgba(await svg(''));
		expect(greyPixels(data, width, height, 9, 8)[0]).toBe(0);
		expect((await realGrey(await svg('')))[0]).toBe(0);
	});
});

describe('picture statistics without sharp', () => {
	it.each([
		['a drawn page', () => drawnPage(5, 640, 360)],
		[
			'a black card',
			() =>
				realSharp({ create: { width: 320, height: 180, channels: 3, background: '#000' } })
					.png()
					.toBuffer()
		]
	])('says the mean and deviation sharp says of %s', async (_, make) => {
		const image = await make();
		const real = (await realSharp(image).stats()).channels;
		const ours = pixelStats((await rgba(image)).data).channels;
		expect(ours.length).toBe(real.length);
		ours.forEach((c, i) => {
			expect(c.mean).toBeCloseTo(real[i].mean, 3);
			expect(c.stdev).toBeCloseTo(real[i].stdev, 3);
		});
	});

	it('counts the transparency only where there is some', () => {
		expect(pixelStats(new Uint8Array([9, 9, 9, 255, 9, 9, 9, 255])).channels).toHaveLength(3);
		expect(pixelStats(new Uint8Array([9, 9, 9, 255, 9, 9, 9, 0])).channels).toHaveLength(4);
	});
});

describe('the sharp stand-in’s chains, on a browser stood in for', () => {
	/**
	 * createImageBitmap and OffscreenCanvas as the worker has them, on real sharp.
	 * It turns a picture by its orientation whatever it is asked, as Chromium and
	 * Firefox do ('none' included).
	 */
	function browser() {
		const sizes: string[] = [];
		const open = { bitmaps: 0 };
		vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
			const bytes = Buffer.from(await blob.arrayBuffer());
			const picture = await rgba(await realSharp(bytes).rotate().png().toBuffer());
			sizes.push(`${picture.width}x${picture.height}`);
			open.bitmaps++;
			return { ...picture, close: () => open.bitmaps-- };
		});
		vi.stubGlobal(
			'OffscreenCanvas',
			class {
				getContext() {
					let drawn: Awaited<ReturnType<typeof rgba>>;
					return {
						drawImage: (bitmap: typeof drawn) => (drawn = bitmap),
						getImageData: () => {
							if (drawn.width === 13) throw new Error('no memory');
							return { data: drawn.data };
						}
					};
				}
				convertToBlob = async () => new Blob(['webp']);
			}
		);
		return { sizes, open };
	}
	afterEach(() => vi.unstubAllGlobals());

	it.each([
		['a PNG', (s: import('sharp').Sharp) => s.png()],
		[
			'a PNG said to be on its side',
			(s: import('sharp').Sharp) => s.png().withMetadata({ orientation: 6 })
		],
		[
			'a JPEG said to be on its side',
			(s: import('sharp').Sharp) => s.jpeg().withMetadata({ orientation: 8 })
		]
	])(
		'answers dupes.ts’ chain for %s: 72 grey bytes of the picture as it is stored',
		async (_, as) => {
			const { sizes, open } = browser();
			const image = await as(realSharp(await drawnPage(3, 640, 960))).toBuffer();
			const px = await webSharp(image).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
			expect(px.length).toBe(72);
			const real = hashBits(await realGrey(image));
			expect(hashBits(px).filter((bit, i) => bit !== real[i]).length).toBeLessThanOrEqual(9);
			// No rotate() in the chain, so no turn.
			expect(sizes).toEqual(['640x960']);
			expect(open.bitmaps).toBe(0);
		}
	);

	it('turns a thumbnail upright when its chain asks it to, and only then', async () => {
		const { sizes, open } = browser();
		const image = await realSharp(await drawnPage(3, 64, 96))
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer();
		await webSharp(image).rotate().resize({ width: 32 }).webp().toBuffer();
		await webSharp(image).resize(80, 80, { fit: 'cover' }).webp().toBuffer();
		expect(sizes).toEqual(['96x64', '64x96']);
		expect(open.bitmaps).toBe(0);
	});

	it('takes only the orientation’s part out of a file, and leaves one it cannot read whole', async () => {
		const plain = realSharp(await drawnPage(3, 64, 96));
		for (const image of [
			await plain.clone().jpeg().withMetadata({ orientation: 6 }).toBuffer(),
			await plain.clone().png().withMetadata({ orientation: 6 }).toBuffer()
		]) {
			expect((await realSharp(image).metadata()).orientation).toBe(6);
			const bare = Buffer.from(asStored(image));
			expect(bare.length).toBeLessThan(image.length);
			expect((await realSharp(bare).metadata()).orientation).toBeUndefined();
			expect((await rgba(bare)).data).toEqual((await rgba(image)).data);
			// Cut anywhere, it neither throws nor runs on.
			for (const cut of [0, 1, 3, 9, 21, 40])
				expect(asStored(image.subarray(0, cut)).length).toBeLessThanOrEqual(cut);
		}
		const webp = await plain.clone().webp().toBuffer();
		expect(asStored(webp)).toBe(webp);
	});

	it('answers pictures.ts’ stats, and lets go of a picture it could not read', async () => {
		const { open } = browser();
		const image = await drawnPage(4, 320, 180);
		const { channels } = await webSharp(image).stats();
		expect(channels[0].mean).toBeCloseTo((await realSharp(image).stats()).channels[0].mean, 3);
		await expect(webSharp(await drawnPage(4, 13, 20)).stats()).rejects.toThrow('no memory');
		expect(open.bitmaps).toBe(0);
	});

	it('refuses raw pixels of any other kind, naming them', async () => {
		browser();
		const image = await drawnPage(4, 32, 18);
		await expect(webSharp(image).raw().toBuffer()).rejects.toThrow(/not in the web edition/);
		await expect(webSharp(image).grayscale().webp().toBuffer()).rejects.toThrow(
			/not in the web edition/
		);
		await expect(webSharp(image).grayscale().resize(9, 8).raw().toBuffer()).rejects.toThrow(
			/not in the web edition/
		);
	});
});

describe('a page’s copy and its border, on a canvas stood in for', () => {
	type Pixels = { width: number; height: number; data: Uint8ClampedArray };
	/**
	 * An OffscreenCanvas that really holds pixels, drawn nearest-neighbour, and
	 * encodes through real sharp: as a browser, past 16383 px it hands back
	 * PNG for a WebP. createImageBitmap decodes through real sharp, upright.
	 * With a `cap`, a canvas of more pixels than that is refused where
	 * Chromium refuses one past its limit, at `convertToBlob`, with an
	 * IndexSizeError (doc/WEB-EDITION.md: it drew 16384 x 16384 and refused
	 * 20000 x 20000), scaled down so the pixels stay few.
	 */
	function canvasBrowser({ cap = Infinity }: { cap?: number } = {}) {
		const encoded: string[] = [];
		/** Every canvas made, as `w x h`. */
		const made: string[] = [];
		class Canvas implements Pixels {
			data: Uint8ClampedArray;
			constructor(
				public width: number,
				public height: number
			) {
				this.data = new Uint8ClampedArray(width * height * 4);
				made.push(`${width}x${height}`);
			}
			getContext() {
				// The pixels this canvas holds, for the context to draw into.
				const { data: own, width, height } = this;
				return {
					fillStyle: '',
					imageSmoothingQuality: 'low',
					fillRect(x: number, y: number, w: number, h: number) {
						const [r, g, b, a] = (/rgba?\(([^)]*)\)/.exec(this.fillStyle)?.[1] ?? '0,0,0,1')
							.split(',')
							.map(Number);
						for (let j = y; j < y + h; j++)
							for (let i = x; i < x + w; i++)
								own.set([r, g, b, Math.round((a ?? 1) * 255)], (j * width + i) * 4);
					},
					drawImage(src: Pixels, ...n: number[]) {
						const [sx, sy, sw, sh, dx, dy, dw, dh] =
							n.length === 2 ? [0, 0, src.width, src.height, n[0], n[1], src.width, src.height] : n;
						for (let j = 0; j < dh; j++)
							for (let i = 0; i < dw; i++) {
								const x = dx + i;
								const y = dy + j;
								if (x < 0 || y < 0 || x >= width || y >= height) continue;
								const from =
									((sy + Math.floor((j * sh) / dh)) * src.width + sx + Math.floor((i * sw) / dw)) *
									4;
								own.set(src.data.subarray(from, from + 4), (y * width + x) * 4);
							}
					},
					getImageData: (x: number, y: number, w: number, h: number) => {
						const data = new Uint8ClampedArray(w * h * 4);
						for (let j = 0; j < h; j++)
							data.set(
								own.subarray(((y + j) * width + x) * 4, ((y + j) * width + x + w) * 4),
								j * w * 4
							);
						return { data };
					}
				};
			}
			async convertToBlob({ type }: { type: string }) {
				if (this.width * this.height > cap)
					throw new DOMException('The canvas is too large.', 'IndexSizeError');
				const webp = type === 'image/webp' && Math.max(this.width, this.height) <= 16383;
				const raw = realSharp(Buffer.from(this.data), {
					raw: { width: this.width, height: this.height, channels: 4 }
				});
				const bytes = await (webp ? raw.webp() : raw.png()).toBuffer();
				encoded.push(`${type}->${webp ? 'webp' : 'png'}`);
				return new Blob([new Uint8Array(bytes)], { type: webp ? 'image/webp' : 'image/png' });
			}
		}
		vi.stubGlobal('OffscreenCanvas', Canvas);
		vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
			const bytes = Buffer.from(await blob.arrayBuffer());
			const { data, info } = await realSharp(bytes)
				.rotate()
				.ensureAlpha()
				.raw()
				.toBuffer({ resolveWithObject: true });
			return {
				width: info.width,
				height: info.height,
				data: new Uint8ClampedArray(data),
				close: () => {}
			};
		});
		return { encoded, made };
	}
	afterEach(() => vi.unstubAllGlobals());

	it('answers pages.ts’ chains: one page upright, then a spread composited and fitted', async () => {
		const { encoded } = canvasBrowser();
		const page = await realSharp(await drawnPage(5, 60, 90))
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer();
		const up = await webSharp(page).rotate().png().toBuffer({ resolveWithObject: true });
		expect(up.info).toMatchObject({ format: 'png', width: 90, height: 60 });
		expect((await realSharp(up.data).metadata()).format).toBe('png');
		const other = await webSharp(await drawnPage(6, 45, 30))
			.rotate()
			.png()
			.toBuffer({ resolveWithObject: true });
		const scaled = await webSharp(other.data)
			.resize({ height: 60 })
			.png()
			.toBuffer({ resolveWithObject: true });
		expect(scaled.info).toMatchObject({ width: 90, height: 60 });
		const flat = await webSharp({
			create: { width: 180, height: 60, channels: 3, background: { r: 0, g: 0, b: 0 } }
		})
			.composite([
				{ input: scaled.data, left: 0, top: 0 },
				{ input: up.data, left: 90, top: 0 }
			])
			.png()
			.toBuffer();
		// Each half is its page: a pixel of each, where it was drawn.
		const both = await rgba(flat);
		const left = await rgba(scaled.data);
		const right = await rgba(up.data);
		expect([...both.data.subarray((30 * 180 + 10) * 4, (30 * 180 + 10) * 4 + 3)]).toEqual([
			...left.data.subarray((30 * 90 + 10) * 4, (30 * 90 + 10) * 4 + 3)
		]);
		expect([...both.data.subarray((30 * 180 + 100) * 4, (30 * 180 + 100) * 4 + 3)]).toEqual([
			...right.data.subarray((30 * 90 + 10) * 4, (30 * 90 + 10) * 4 + 3)
		]);
		const copy = await webSharp(flat).webp({ quality: 90 }).toBuffer({ resolveWithObject: true });
		expect(copy.info).toMatchObject({ format: 'webp', width: 180, height: 60 });
		expect((await realSharp(copy.data).metadata()).format).toBe('webp');
		expect(encoded.at(-1)).toBe('image/webp->webp');
	});

	/** pages.ts itself, on the stand-in: its chains as they are, not as a case re-types them. */
	async function pageCopyInATab() {
		vi.doMock('sharp', () => ({ default: webSharp }));
		vi.resetModules();
		return (await import('$lib/server/highlights/pages')).pageCopy;
	}
	const page = (width: number, height: number, background: string) =>
		realSharp({ create: { width, height, channels: 3, background } })
			.png()
			.toBuffer();
	/** The colour at (x, y) of a copy, as real sharp reads it. */
	async function colourAt(webp: Buffer, x: number, y: number) {
		const { data, info } = await realSharp(webp)
			.removeAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		const at = (y * info.width + x) * 3;
		return [...data.subarray(at, at + 3)];
	}
	const red = (c: number[]) => c[0] > 150 && c[2] < 100;
	const blue = (c: number[]) => c[2] > 150 && c[0] < 100;

	describe('a spread wider than WebP allows, past the canvas the browser draws', () => {
		afterEach(() => {
			vi.doUnmock('sharp');
			vi.resetModules();
		});
		// 18000 x 20 drawn whole is past it; each page, and the spread fitted to 16383 x 18, are not.
		const CAP = 16384 * 20;

		it('is fitted page by page before it is composited, so it is kept', async () => {
			const { made, encoded } = canvasBrowser({ cap: CAP });
			const pageCopy = await pageCopyInATab();
			const copy = await pageCopy(
				[await page(9000, 20, '#dc1414'), await page(9000, 20, '#1414dc')],
				false
			);
			expect([copy.width, copy.height]).toEqual([16383, Math.round((20 * 16383) / 18000)]);
			expect((await realSharp(copy.webp).metadata()).format).toBe('webp');
			expect(encoded.at(-1)).toBe('image/webp->webp');
			// No canvas larger than the copy, and each page drawn at its share.
			expect(Math.max(...made.map((m) => m.split('x').reduce((a, b) => a * Number(b), 1)))).toBe(
				16383 * 18
			);
			expect(made).toEqual(expect.arrayContaining(['8192x18', '8191x18', '16383x18']));
			// L→R: the first page on the left, up to where it ends.
			expect(red(await colourAt(copy.webp, 8190, 9))).toBe(true);
			expect(blue(await colourAt(copy.webp, 8193, 9))).toBe(true);
		});

		it('R→L, with the shorter page scaled to the taller, each where the reader draws it', async () => {
			const { made } = canvasBrowser({ cap: CAP });
			const pageCopy = await pageCopyInATab();
			const copy = await pageCopy(
				[await page(9000, 20, '#dc1414'), await page(4500, 10, '#1414dc')],
				true
			);
			expect([copy.width, copy.height]).toEqual([16383, 18]);
			expect(made).not.toContain('18000x20');
			// R→L: the later page, the shorter one, on the left, as tall as the first.
			expect(blue(await colourAt(copy.webp, 10, 1))).toBe(true);
			expect(blue(await colourAt(copy.webp, 8190, 16))).toBe(true);
			expect(red(await colourAt(copy.webp, 8193, 1))).toBe(true);
			expect(red(await colourAt(copy.webp, 16380, 16))).toBe(true);
		});

		it('a spread that fits is drawn as before, whole and at its size', async () => {
			const { made } = canvasBrowser({ cap: CAP });
			const pageCopy = await pageCopyInATab();
			const copy = await pageCopy(
				[await page(400, 20, '#dc1414'), await page(200, 10, '#1414dc')],
				false
			);
			expect([copy.width, copy.height]).toEqual([800, 20]);
			expect(made).toEqual(expect.arrayContaining(['400x20', '200x10', '400x20', '800x20']));
			expect(red(await colourAt(copy.webp, 390, 10))).toBe(true);
			expect(blue(await colourAt(copy.webp, 410, 10))).toBe(true);
		});
	});

	describe('one page longer than WebP allows, past the canvas the browser draws', () => {
		afterEach(() => {
			vi.doUnmock('sharp');
			vi.resetModules();
		});
		/** A page of [width] x [height], its top half [top] and its bottom half [bottom]. */
		const twoTone = (width: number, height: number, top: string, bottom: string) =>
			realSharp({ create: { width, height, channels: 3, background: top } })
				.composite([
					{
						input: { create: { width, height: height / 2, channels: 3, background: bottom } },
						left: 0,
						top: height / 2
					}
				])
				.png()
				.toBuffer();
		// 20 x 20000 drawn whole is past it; the copy, fitted to 16 x 16383, is not.
		const CAP = 16384 * 20;

		it('is drawn straight at its fitted size, so it is kept', async () => {
			const { made, encoded } = canvasBrowser({ cap: CAP });
			const pageCopy = await pageCopyInATab();
			const copy = await pageCopy([await twoTone(20, 20000, '#dc1414', '#1414dc')], false);
			expect([copy.width, copy.height]).toEqual([Math.round((20 * 16383) / 20000), 16383]);
			expect((await realSharp(copy.webp).metadata()).format).toBe('webp');
			expect(encoded).toEqual(['image/webp->webp']);
			// No canvas larger than the copy: the page is never drawn whole.
			expect(made).toEqual(['16x16383']);
			expect(red(await colourAt(copy.webp, 8, 100))).toBe(true);
			expect(blue(await colourAt(copy.webp, 8, 16283))).toBe(true);
		});

		it('stored on its side, is fitted by its upright size, on the stand-in as on real sharp', async () => {
			// Stored 20000 x 20, its left half red; EXIF's orientation 6 turns it upright.
			const stored = await realSharp({
				create: { width: 20000, height: 20, channels: 3, background: '#dc1414' }
			})
				.composite([
					{
						input: { create: { width: 10000, height: 20, channels: 3, background: '#1414dc' } },
						left: 10000,
						top: 0
					}
				])
				.jpeg()
				.withMetadata({ orientation: 6 })
				.toBuffer();
			// Where real sharp's own turn puts each half: the upright page's top and bottom.
			const up = await realSharp(stored).rotate().png().toBuffer();
			expect(await realSharp(up).metadata()).toMatchObject({ width: 20, height: 20000 });
			const [top, bottom] = [await colourAt(up, 10, 100), await colourAt(up, 10, 19900)];
			expect([red(top), blue(top), red(bottom), blue(bottom)].filter(Boolean)).toHaveLength(2);
			expect(red(top)).not.toBe(red(bottom));
			const { made } = canvasBrowser({ cap: CAP });
			const inATab = await (await pageCopyInATab())([stored], false);
			expect(made).toEqual(['16x16383']);
			vi.doUnmock('sharp');
			vi.resetModules();
			const onAComputer = await (
				await import('$lib/server/highlights/pages')
			).pageCopy([stored], false);
			for (const copy of [inATab, onAComputer]) {
				expect([copy.width, copy.height]).toEqual([16, 16383]);
				expect(red(await colourAt(copy.webp, 8, 100))).toBe(red(top));
				expect(red(await colourAt(copy.webp, 8, 16283))).toBe(red(bottom));
			}
		});

		it('within WebP’s limit, is drawn upright at its size as before, then made WebP', async () => {
			const { made, encoded } = canvasBrowser({ cap: CAP });
			const pageCopy = await pageCopyInATab();
			const sideways = await realSharp(await drawnPage(5, 60, 90))
				.jpeg()
				.withMetadata({ orientation: 6 })
				.toBuffer();
			const copy = await pageCopy([sideways], false);
			expect([copy.width, copy.height]).toEqual([90, 60]);
			expect(made).toEqual(['90x60', '90x60']);
			expect(encoded).toEqual(['image/png->png', 'image/webp->webp']);
		});
	});

	it('says PNG when the browser handed back PNG for a WebP too large for it', async () => {
		canvasBrowser();
		const wide = await webSharp({
			create: { width: 16384, height: 2, channels: 3, background: { r: 9, g: 9, b: 9 } }
		})
			.webp({ quality: 90 })
			.toBuffer({ resolveWithObject: true });
		expect(wide.info).toMatchObject({ format: 'png', width: 16384, height: 2 });
		const fitted = await webSharp({
			create: { width: 16384, height: 2, channels: 3, background: { r: 9, g: 9, b: 9 } }
		})
			.resize({ width: 16383, height: 16383, fit: 'inside' })
			.webp({ quality: 90 })
			.toBuffer({ resolveWithObject: true });
		expect(fitted.info).toMatchObject({ format: 'webp', width: 16383, height: 2 });
	});

	it('answers crops.ts’ measure: the small copy, then its trim with sharp’s signs', async () => {
		canvasBrowser();
		const page = await realSharp({
			create: { width: 600, height: 900, channels: 3, background: '#ffffff' }
		})
			.composite([
				{
					input: await drawnPage(7, 480, 700),
					left: 60,
					top: 100
				}
			])
			.png()
			.toBuffer();
		const ask = (s: typeof webSharp | typeof realSharp) =>
			(s as typeof realSharp)(page, { failOn: 'none', animated: false })
				.rotate()
				.resize({ width: 300, withoutEnlargement: true })
				.png()
				.toBuffer({ resolveWithObject: true });
		const small = await ask(webSharp);
		expect(small.info).toMatchObject({ width: 300, height: 450, format: 'png' });
		const t = (await webSharp(small.data)
			.trim({ threshold: 24 })
			.toBuffer({ resolveWithObject: true })) as {
			info: { width: number; height: number; trimOffsetLeft: number; trimOffsetTop: number };
		};
		const real = await realSharp((await ask(realSharp)).data)
			.trim({ threshold: 24 })
			.toBuffer({ resolveWithObject: true });
		// The small copies are drawn by different hands: a pixel either way.
		expect(t.info.trimOffsetLeft).toBeLessThan(0);
		expect(t.info.trimOffsetTop).toBeLessThan(0);
		expect(Math.abs(t.info.trimOffsetLeft - real.info.trimOffsetLeft!)).toBeLessThanOrEqual(1);
		expect(Math.abs(t.info.trimOffsetTop - real.info.trimOffsetTop!)).toBeLessThanOrEqual(1);
		expect(Math.abs(t.info.width - real.info.width)).toBeLessThanOrEqual(2);
		expect(Math.abs(t.info.height - real.info.height)).toBeLessThanOrEqual(2);
	});
});

describe('the Node built-in stand-ins', () => {
	const plugin = nodeStubs();

	it('takes over every built-in, with or without node:, and nothing else', () => {
		expect(plugin.resolveId('node:fs')).toBe('\0node-stub:fs');
		expect(plugin.resolveId('child_process')).toBe('\0node-stub:child_process');
		expect(plugin.resolveId('node:sqlite')).toBe('\0node-stub:sqlite');
		expect(plugin.resolveId('node:path')).toMatch(/web\/node-path\.js$/);
		expect(plugin.resolveId('cheerio')).toBeNull();
	});

	it('loads without throwing, and throws only when called', async () => {
		const code = (await plugin.load('\0node-stub:child_process')) as string;
		const mod = await import(`data:text/javascript,${encodeURIComponent(code)}`);
		expect(() => mod.spawn('ffmpeg')).toThrow('node:child_process.spawn is not in the web edition');
		expect(() => mod.default.someFutureCall()).toThrow('node:child_process.someFutureCall');
		expect(await plugin.load('cheerio')).toBeNull();
	});

	it('takes fs’s implemented calls from web/fs.js, and stubs the rest of it', async () => {
		const fs = (await plugin.load('\0node-stub:fs')) as string;
		expect(fs).toMatch(/import \* as impl from ".*web\/fs\.js";/);
		for (const call of ['readFileSync', 'writeFileSync', 'renameSync', 'promises'])
			expect(fs).toContain(`export const ${call} = impl.${call};`);
		// A page of a CBZ or an image folder is read by a stream and a FileHandle.
		expect(fs).toContain('export const createReadStream = impl.createReadStream;');
		expect(fs).toContain('export const createWriteStream = missing("createWriteStream");');
		const promises = (await plugin.load('\0node-stub:fs/promises')) as string;
		expect(promises).toMatch(/web\/fs-promises\.js/);
		expect(promises).toContain('export const readFile = impl.readFile;');
		expect(promises).toContain('export const open = impl.open;');
		expect(promises).toContain('export const opendir = missing("opendir");');
	});

	it('takes zlib’s inflateRaw and gunzip and stream’s Readable from web/, and stubs the rest', async () => {
		const zlib = (await plugin.load('\0node-stub:zlib')) as string;
		expect(zlib).toMatch(/import \* as impl from ".*web\/zlib\.js";/);
		expect(zlib).toContain('export const inflateRaw = impl.inflateRaw;');
		// A Mihon backup is gzip, read asynchronously: a browser has no other way.
		expect(zlib).toContain('export const gunzip = impl.gunzip;');
		expect(zlib).toContain('export const gunzipSync = missing("gunzipSync");');
		expect(zlib).toContain('export const inflateRawSync = missing("inflateRawSync");');
		const stream = (await plugin.load('\0node-stub:stream')) as string;
		expect(stream).toContain('export const Readable = impl.Readable;');
		expect(stream).toContain('export const PassThrough = missing("PassThrough");');
	});
});

describe('the shell held for boot.js', () => {
	const shell = `<html><head></head><body><div><script>
				{
					const element = document.currentScript.parentElement;
					Promise.all([import("/a.js"), import("/b.js")]).then(([kit, app]) => { kit.start(app, element); });
				}
			</script></div></body></html>`;

	it('turns the start into a function that keeps its script element', () => {
		const html = holdTheStart(shell);
		expect(html).toContain('window.__tsundokuStart = ((__script) => () =>');
		expect(html).toContain('__script.parentElement');
		expect(html).not.toContain('document.currentScript.parentElement');
		expect(html).toContain('<script type="module" src="/boot.js"></script></head>');
	});

	it('refuses a shell it does not recognise, rather than ship one that never starts', () => {
		expect(() => holdTheStart('<html><head></head></html>')).toThrow('no kit.start script');
	});
});

describe('AsyncLocalStorage in the browser', () => {
	it('holds the store run() was given', () => {
		const als = new AsyncLocalStorage();
		expect(als.run({ locale: 'ja' }, () => als.getStore())).toEqual({ locale: 'ja' });
	});
});

// Last in the file: a ready() that succeeds keeps its pool for the module's life.
describe('opening the OPFS pool', () => {
	const refused = () =>
		Object.assign(new Error('Access Handles cannot be created'), {
			name: 'NoModificationAllowedError'
		});

	it('gives up once its wait is over, with the browser’s own error', async () => {
		const calls: unknown[] = [];
		const install = async (o: object) => {
			calls.push(o);
			throw refused();
		};
		await expect(ready({ install, waitMs: 120 })).rejects.toThrow('Access Handles');
		expect(calls.length).toBeGreaterThan(1);
	});

	it('tries again while the tab it took over lets go, telling SQLite to forget the failure', async () => {
		const flags: unknown[] = [];
		const pool = { name: 'pool' };
		const install = async (o: { forceReinitIfPreviouslyFailed?: boolean }) => {
			flags.push(o.forceReinitIfPreviouslyFailed);
			if (flags.length < 3) throw refused();
			return pool;
		};
		expect(await ready({ install })).toBe(pool);
		expect(flags).toEqual([false, true, true]);
		// Opened once: a second call is the same pool, without installing again.
		expect(await ready({ install })).toBe(pool);
		expect(flags).toHaveLength(3);
	});
});
