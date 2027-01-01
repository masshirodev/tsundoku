/**
 * A library file's outside and its records, without a database
 * (doc/LIBRARY-FILE.md): sealing, locking, the limits, and every refusal.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	fromBlob,
	fromHandle,
	openContainer,
	seal,
	type Lock
} from '../src/lib/library-file/container.ts';
import { AS_IS, isInside, key, path, ref, web } from '../src/lib/library-file/fields.ts';
import { BLOCK_BYTES, LIMITS, type Limits } from '../src/lib/library-file/limits.ts';
import { pack, SLICE_BYTES, unpack, type Item } from '../src/lib/library-file/pieces.ts';
import { openLibraryFile, type ReadOptions } from '../src/lib/library-file/read.ts';
import { depthOf, FORMAT, noCounts, STEPS, type Counts } from '../src/lib/library-file/records.ts';
import { LibraryFileRefused, type Refusal } from '../src/lib/library-file/refusal.ts';
import {
	lastChoice,
	SETTINGS_IN,
	SETTINGS_OUT,
	settingFits
} from '../src/lib/library-file/settings.ts';
import { LIBRARY_KEYS, VALUES, sections } from '../src/lib/settings/catalog.ts';

const ROUNDS = 1_000;
const lock = (password: string): Lock => ({ password, rounds: ROUNDS });
const blob = (bytes: Uint8Array) => fromBlob(new Blob([bytes as Uint8Array<ArrayBuffer>]));

async function* each<T>(list: Iterable<T>) {
	yield* list;
}
async function all(from: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	for await (const p of from) parts.push(p.slice());
	return new Uint8Array(Buffer.concat(parts));
}
/** Bytes that don't repeat, so a block is never another's twin. */
function noise(length: number, seed = 7): Uint8Array {
	const out = new Uint8Array(length);
	for (let i = 0, x = seed; i < length; i++) {
		x = (Math.imul(x, 1103515245) + 12345) >>> 0;
		out[i] = x >>> 16;
	}
	return out;
}
async function refusal(run: () => Promise<unknown>): Promise<Refusal> {
	try {
		await run();
	} catch (e) {
		if (e instanceof LibraryFileRefused) return e.refusal;
		throw e;
	}
	throw new Error('it was not refused');
}
const inside = async (file: Uint8Array, password: string | null = null) =>
	all((await openContainer(blob(file), password)).blocks());

const manifest = {
	t: 'library',
	format: 1,
	app: '2.1',
	install: 'made-up',
	edition: 'self',
	savedAt: 5
};
const end = (counts: Partial<Counts> = {}) => ({ t: 'end', ...noCounts(), ...counts });
const lines = (...records: unknown[]): Item[] =>
	records.map((r) => (r instanceof Uint8Array ? { bytes: r } : { line: JSON.stringify(r) }));
const fileOf = (items: Item[], how: Lock | null = null, limits?: Limits) =>
	all(seal(pack(each(items), limits), how));
const opened = async (items: Item[], opts: ReadOptions = {}) =>
	(await openLibraryFile(blob(await fileOf(items, null, opts.limits)), opts)).checked();
const series = { t: 'series', title: 'Harbour of Glass', kind: 'manga' };
const entry = { t: 'entry', position: 1, label: 'Ch. 1' };

describe('the container', () => {
	for (const [name, how, password] of [
		['open', null, null],
		['locked', lock('a made-up password'), 'a made-up password']
	] as const)
		describe(name, () => {
			it.each([0, 1, BLOCK_BYTES - 1, BLOCK_BYTES, BLOCK_BYTES + 1, BLOCK_BYTES * 2])(
				'gives back %i bytes as they were',
				async (length) => {
					const bytes = noise(length);
					// In pieces of no round size, as the writer's come.
					const parts = Array.from({ length: Math.ceil(length / 99_991) }, (_, i) =>
						bytes.subarray(i * 99_991, (i + 1) * 99_991)
					);
					const back = await inside(await all(seal(each(parts), how)), password);
					expect(Buffer.compare(back, bytes)).toBe(0);
				}
			);

			it('refuses a file cut anywhere, and names a cut', async () => {
				const file = await all(seal(each([noise(BLOCK_BYTES * 2 + 5000)]), how));
				expect((await inside(file, password)).length).toBe(BLOCK_BYTES * 2 + 5000);
				const header = file.length - (BLOCK_BYTES * 2 + 5000) - 3 * 16 - 8;
				const edges = [0, 1, 2].map((n) => header + n * (BLOCK_BYTES + 16));
				const cuts = [
					1,
					7,
					8,
					9,
					header - 1,
					...edges.flatMap((e) => [e, e + 1, e - 1]),
					file.length - 8,
					file.length - 1,
					...Array.from({ length: 12 }, (_, i) => Math.floor((file.length * (i + 1)) / 13))
				];
				for (const at of new Set(cuts))
					expect(
						await refusal(() => inside(file.subarray(0, at), password)),
						`cut at ${at}`
					).toEqual({ reason: 'cut-short', got: at });
			});

			it('refuses one changed byte in every part', async () => {
				const file = await all(seal(each([noise(BLOCK_BYTES + 300)]), how));
				const header = file.length - (BLOCK_BYTES + 300) - 2 * 16 - 8;
				const places = [
					...Array.from({ length: header }, (_, i) => i),
					header,
					header + 5000,
					header + BLOCK_BYTES - 1,
					header + BLOCK_BYTES,
					header + BLOCK_BYTES + 15,
					header + BLOCK_BYTES + 16,
					file.length - 8 - 16,
					file.length - 9,
					file.length - 1
				];
				for (const at of places) {
					const bad = file.slice();
					bad[at] ^= 1;
					const r = await refusal(() => inside(bad, password));
					expect(r.reason, `byte ${at}`).not.toBe('wrong-password');
					if (at >= 10 && at < file.length - 8) expect(r.reason, `byte ${at}`).toBe('damaged');
				}
			});

			it('refuses blocks swapped, repeated, dropped or added, and a file after its end', async () => {
				const file = await all(seal(each([noise(BLOCK_BYTES * 3)]), how));
				const size = BLOCK_BYTES + 16;
				const header = file.length - 3 * size - 8;
				const head = file.subarray(0, header);
				const [a, b, c] = [0, 1, 2].map((i) =>
					file.subarray(header + i * size, header + (i + 1) * size)
				);
				const tail = file.subarray(file.length - 8);
				const put = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
				expect(Buffer.compare(put(head, a, b, c, tail), file)).toBe(0);
				// The same place of another file, sealed the same way: whole in itself.
				const other = await all(seal(each([noise(BLOCK_BYTES * 3, 8)]), how));
				const theirs = other.subarray(header + size, header + 2 * size);
				for (const bad of [
					put(head, a, theirs, c, tail),
					put(head, b, a, c, tail),
					put(head, a, c, b, tail),
					put(head, a, b, b, c, tail),
					put(head, a, c, tail),
					put(head, b, c, tail),
					// Cut on a block's edge and the end put back: without a marked last
					// block this one reads as whole.
					put(head, a, b, tail),
					put(head, a, b, c, c, tail),
					put(file, file)
				])
					expect((await refusal(() => inside(bad, password))).reason).toBe('damaged');
				expect((await refusal(() => inside(put(file, noise(9)), password))).reason).toBe(
					'cut-short'
				);
			});
		});

	it('says what is no library file, and what is from a newer container', async () => {
		expect(await refusal(() => inside(new Uint8Array(0)))).toEqual({
			reason: 'not-a-library-file'
		});
		expect(await refusal(() => inside(Buffer.from('some notes, not a library')))).toEqual({
			reason: 'not-a-library-file'
		});
		const file = await all(seal(each([noise(10)]), null));
		file[8] = 2;
		expect(await refusal(() => inside(file))).toEqual({ reason: 'newer', format: 2, app: null });
	});

	it('reads from a file’s handle as from a Blob', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'library-file-'));
		const name = join(dir, 'a.tsundoku');
		const bytes = noise(BLOCK_BYTES + 77);
		writeFileSync(name, await all(seal(each([bytes]), null)));
		const handle = await open(name);
		try {
			const source = fromHandle(handle, (await handle.stat()).size);
			const back = await all((await openContainer(source)).blocks());
			expect(Buffer.compare(back, bytes)).toBe(0);
			// A file that shrank since its size was read.
			expect(
				(await refusal(() => openContainer({ ...source, size: source.size + 50 }))).reason
			).toBe('cut-short');
		} finally {
			await handle.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('a password', () => {
	it('says only that the file is locked, and its size', async () => {
		const file = await fileOf(lines(manifest, end()), lock('kept quiet'));
		expect(await refusal(() => inside(file))).toEqual({ reason: 'locked', bytes: file.length });
		const text = Buffer.from(file).toString('latin1');
		expect(text).not.toContain('made-up');
		// Two files of one library share nothing: the salt and the nonce are random.
		const again = await fileOf(lines(manifest, end()), lock('kept quiet'));
		expect(again.length).toBe(file.length);
		expect(Buffer.compare(again.subarray(14), file.subarray(14))).not.toBe(0);
	});

	it('shows the same shape whatever is inside: a file of pictures and one of text of one size', async () => {
		const pictures = await all(seal(each([noise(3_000_000)]), lock('x')));
		const text = await all(seal(each([new Uint8Array(3_000_000)]), lock('x')));
		expect(pictures.length).toBe(text.length);
	});

	it('refuses a wrong one and an empty one, apart from damage', async () => {
		const file = await fileOf(lines(manifest, end()), lock('right'));
		for (const wrong of ['wrong', 'Right', 'right ', ''])
			expect(await refusal(() => inside(file, wrong))).toEqual({ reason: 'wrong-password' });
		await expect(inside(file, 'right')).resolves.toBeInstanceOf(Uint8Array);
		// A changed salt would fail the same way as a wrong password; the header's digest tells them apart.
		const bad = file.slice();
		bad[20] ^= 1;
		expect(await refusal(() => inside(bad, 'right'))).toEqual({
			reason: 'damaged',
			what: 'header'
		});
	});

	it('opens however the keyboard composed it', async () => {
		const file = await fileOf(lines(manifest, end()), lock('caf\u00e9'));
		await expect(inside(file, 'cafe\u0301')).resolves.toBeInstanceOf(Uint8Array);
	});

	it('takes the rounds the file names only inside the range', async () => {
		const at = (rounds: number, limits: Limits) =>
			all(seal(each([noise(3)]), { password: 'p', rounds })).then((f) =>
				openContainer(blob(f), 'p', limits)
			);
		const limits = { ...LIMITS, roundsMin: 1_000, roundsMax: 1_500 };
		await at(1_000, limits);
		await at(1_500, limits);
		expect((await refusal(() => at(999, limits))).reason).toBe('damaged');
		expect(await refusal(() => at(1_501, limits))).toEqual({
			reason: 'too-large',
			what: 'rounds',
			limit: 1_500
		});
		expect(LIMITS.roundsMax).toBeGreaterThan(600_000);
	});
});

describe('the inside', () => {
	it('gives back lines and pictures, a line across pieces included', async () => {
		const limits = { ...LIMITS, pieceBytes: 64 };
		const items: Item[] = [
			{ line: 'é'.repeat(100) },
			{ line: '' },
			{ bytes: noise(200) },
			{ bytes: new Uint8Array(0) },
			{ line: '終' }
		];
		const back: Item[] = [];
		for await (const i of unpack(pack(each(items), limits), limits)) back.push(i);
		const text = back.flatMap((i) => ('line' in i ? [i.line] : []));
		expect(text).toEqual(['é'.repeat(100), '', '終']);
		const bytes = Buffer.concat(back.flatMap((i) => ('bytes' in i ? [i.bytes] : [])));
		expect(Buffer.compare(bytes, noise(200))).toBe(0);
		expect(back.every((i) => 'line' in i || i.bytes.length <= 64)).toBe(true);
	});

	/** One piece as the file holds it, its text deflated by this spec. */
	const piece = async (kind: number, bytes: Uint8Array, length = bytes.length) => {
		const head = new Uint8Array(5);
		head[0] = kind;
		new DataView(head.buffer).setUint32(1, length);
		return new Uint8Array(Buffer.concat([head, bytes]));
	};
	const deflate = (text: Uint8Array) =>
		new Response(
			new Blob([text as Uint8Array<ArrayBuffer>])
				.stream()
				.pipeThrough(new CompressionStream('deflate-raw'))
		)
			.arrayBuffer()
			.then((b) => new Uint8Array(b));
	const drain = async (bytes: Uint8Array, limits = LIMITS) => {
		let n = 0;
		for await (const i of unpack(each([bytes]), limits)) n += 'line' in i ? i.line.length : 0;
		return n;
	};

	it('stops a piece that unpacks past its size, and takes one exactly at it', async () => {
		const text = (n: number) => {
			const t = new Uint8Array(n).fill(97);
			t[n - 1] = 10;
			return t;
		};
		expect(await drain(await piece(1, await deflate(text(BLOCK_BYTES))))).toBe(BLOCK_BYTES - 1);
		const bomb = await piece(1, await deflate(text(BLOCK_BYTES + 1)));
		expect(await refusal(() => drain(bomb))).toEqual({
			reason: 'too-large',
			what: 'piece',
			limit: BLOCK_BYTES
		});
		expect(
			(await refusal(async () => drain(await piece(1, await deflate(new Uint8Array(50_000_000))))))
				.reason
		).toBe('too-large');
	});

	it('refuses a piece that goes wrong in a later slice of it, and takes the same one whole', async () => {
		/** A deflate block of bytes as they are; one that isn't the last unless said. */
		const stored = (bytes: Uint8Array, last = false) =>
			Buffer.concat([
				Uint8Array.of(
					last ? 1 : 0,
					bytes.length & 255,
					bytes.length >> 8,
					~bytes.length & 255,
					(~bytes.length >> 8) & 255
				),
				bytes
			]);
		const text = (n: number) => Buffer.alloc(n, 'a line of it\n').fill('\n', n - 1);
		// The first part ends exactly on a slice's edge, so what follows is another chunk.
		const first = stored(text(2 * SLICE_BYTES - 5));
		const alone = stored(text(2 * SLICE_BYTES - 5), true);
		const rest = stored(text(SLICE_BYTES), true);
		expect(await drain(await piece(1, Buffer.concat([first, rest])))).toBeGreaterThan(40_000);
		await drain(await piece(1, alone));
		for (const [what, bytes] of [
			['cut on a slice’s edge', first],
			['cut inside a slice', Buffer.concat([first, rest.subarray(0, 900)])],
			['a block of no kind', Buffer.concat([first, Uint8Array.of(7), noise(SLICE_BYTES * 2)])],
			[
				'bytes after its end, in a slice of their own',
				Buffer.concat([alone, noise(SLICE_BYTES * 2)])
			]
		] as const)
			expect((await refusal(async () => drain(await piece(1, bytes)))).reason, what).toBe(
				'damaged'
			);
	});

	it('refuses what no writer makes', async () => {
		const line = await deflate(Buffer.from('{}\n'));
		for (const [what, bytes] of [
			['an unknown kind', await piece(3, line)],
			['a length past the end', await piece(1, line, line.length + 1)],
			['a head cut', (await piece(1, line)).subarray(0, 3)],
			['bytes after the deflated ones', await piece(1, Buffer.concat([line, noise(4)]))],
			['deflate cut short', await piece(1, line.subarray(0, line.length - 2))],
			['a line with no end', await piece(1, await deflate(Buffer.from('{}')))],
			['text that isn’t UTF-8', await piece(1, await deflate(Uint8Array.of(0xff, 10)))],
			[
				'a picture inside a line',
				Buffer.concat([await piece(1, await deflate(Buffer.from('{'))), await piece(2, noise(3))])
			]
		] as const)
			expect((await refusal(() => drain(bytes))).reason, what).toBe('damaged');
		expect((await refusal(async () => drain(await piece(2, noise(1), 0xffffffff)))).reason).toBe(
			'too-large'
		);
	});

	it('bounds a line and all the text, exactly', async () => {
		const text = async (s: string) => piece(1, await deflate(Buffer.from(s)));
		const limits = { ...LIMITS, line: 5 };
		expect(await drain(await text('12345\n'), limits)).toBe(5);
		expect((await refusal(async () => drain(await text('123456\n'), limits))).reason).toBe(
			'too-large'
		);
		expect((await refusal(async () => drain(await text('123456'), limits))).reason).toBe(
			'too-large'
		);
		expect(await drain(await text('12345\n'), { ...LIMITS, textBytes: 6 })).toBe(5);
		expect(
			await refusal(async () => drain(await text('12345\n'), { ...LIMITS, textBytes: 5 }))
		).toEqual({ reason: 'too-large', what: 'text', limit: 5 });
	});
});

describe('the records', () => {
	it('reads a small library, and passes over a field it doesn’t know', async () => {
		const { manifest: m, counts } = await opened(
			lines(
				manifest,
				{ ...series, later: { deep: [1] } },
				entry,
				{ t: 'event', kind: 'open', entry: 1 },
				end({ series: 1, entries: 1, events: 1 })
			)
		);
		expect(m).toEqual({ format: 1, app: '2.1', install: 'made-up', edition: 'self', savedAt: 5 });
		expect(counts).toMatchObject({ series: 1, entries: 1, events: 1 });
	});

	it('refuses a newer format with the version that wrote it, before anything else of it', async () => {
		expect(
			await refusal(() =>
				opened(
					lines(
						{ t: 'library', format: FORMAT + 1, app: '2.4', edition: 'a word of 2.4’s' },
						{ t: 'unheard of' }
					)
				)
			)
		).toEqual({ reason: 'newer', format: FORMAT + 1, app: '2.4' });
	});

	it('carries an older format forward, one step a number', async () => {
		const items = lines(
			{ ...manifest, format: 1 },
			{ t: 'serie', name: 'Harbour of Glass', kind: 'manga' },
			end({ series: 1 })
		);
		const titles: unknown[] = [];
		const file = await openLibraryFile(blob(await fileOf(items)), {
			format: 3,
			steps: {
				1: (r) => [r.t === 'serie' ? { ...r, t: 'series' } : r],
				2: (r) => [r.t === 'series' ? { ...r, title: r.name } : r]
			}
		});
		const { manifest: m } = await file.checked((c) => {
			if ('t' in c && c.t === 'series') titles.push(c.v.title);
		});
		expect(titles).toEqual(['Harbour of Glass']);
		expect(m.format).toBe(1);
	});

	const picture = { t: 'picture', what: 'copy', type: 'webp' };
	const cover = { t: 'picture', what: 'cover', type: 'webp' };
	const page = { t: 'highlight', kind: 'page', seriesKind: 'manga' };
	it('refuses what no library can say', async () => {
		const two = [series, { ...series, title: 'Salt Road' }];
		const cases: [string, Item[]][] = [
			['no start', lines(series, end({ series: 1 }))],
			['two starts', lines(manifest, manifest, end())],
			['no end', lines(manifest, series)],
			['something after the end', lines(manifest, end(), end())],
			['a count that is wrong', lines(manifest, series, end({ series: 2 }))],
			['a record of no known type', lines(manifest, { t: 'constructor' }, end())],
			['no type', lines(manifest, {}, end())],
			['a list', lines(manifest, [], end())],
			['not JSON', [...lines(manifest), { line: '{' }, ...lines(end())]],
			['an unknown kind', lines(manifest, { ...series, kind: 'opera' }, end({ series: 1 }))],
			['no kind', lines(manifest, { t: 'series' }, end({ series: 1 }))],
			[
				'a kind of the prototype’s',
				[
					...lines(manifest),
					{ line: '{"t":"series","__proto__":{"kind":"manga"}}' },
					...lines(end({ series: 1 }))
				]
			],
			['a number for a title', lines(manifest, { ...series, title: 3 }, end({ series: 1 }))],
			['a rating past ten', lines(manifest, { ...series, rating: 11 }, end({ series: 1 }))],
			['no rating at all', lines(manifest, { ...series, rating: null }, end({ series: 1 }))],
			['an entry of no series', lines(manifest, entry, end({ entries: 1 }))],
			[
				'an edition of no entry',
				lines(manifest, series, { ...entry, editionOf: 2 }, end({ series: 1, entries: 1 }))
			],
			[
				'an edition of itself',
				lines(manifest, series, { ...entry, editionOf: 1 }, end({ series: 1, entries: 1 }))
			],
			['a cover of no entry', lines(manifest, { ...series, coverEntry: 1 }, end({ series: 1 }))],
			[
				'a reading of no entry',
				lines(
					manifest,
					series,
					{ t: 'event', kind: 'open', entry: 1 },
					end({ series: 1, events: 1 })
				)
			],
			[
				'a reading of no kind',
				lines(manifest, series, { t: 'event', kind: 'slept' }, end({ series: 1, events: 1 }))
			],
			[
				'a key twice',
				lines(manifest, ...two.map((s) => ({ ...s, originKey: 'mihon:1:/a' })), end({ series: 2 }))
			],
			[
				'a shelf that isn’t there',
				lines(manifest, { ...series, shelves: ['Quay'] }, end({ series: 1 }))
			],
			[
				'a shelf twice',
				lines(
					manifest,
					{ t: 'shelf', name: 'Quay' },
					{ t: 'shelf', name: 'QUAY' },
					end({ shelves: 2 })
				)
			],
			[
				'a Work of one',
				lines(
					manifest,
					...two,
					{ t: 'work', name: 'W', orderMode: 'hand', series: [1] },
					end({ series: 2, works: 1 })
				)
			],
			[
				'a Work of one twice',
				lines(
					manifest,
					...two,
					{ t: 'work', name: 'W', orderMode: 'hand', series: [1, 1] },
					end({ series: 2, works: 1 })
				)
			],
			[
				'a Work of no series',
				lines(
					manifest,
					...two,
					{ t: 'work', name: 'W', orderMode: 'hand', series: [1, 3] },
					end({ series: 2, works: 1 })
				)
			],
			[
				'a series after what follows them',
				lines(manifest, { t: 'shelf', name: 'Quay' }, series, end({ series: 1, shelves: 1 }))
			],
			[
				'a colour on a page',
				lines(manifest, series, { ...page, colour: 'blue' }, end({ series: 1, highlights: 1 }))
			],
			[
				'a picture of no highlight',
				lines(
					manifest,
					series,
					picture,
					{ t: 'picture-end', whole: true },
					end({ series: 1, pictures: 1 })
				)
			],
			[
				'a clip’s copy on a page',
				lines(
					manifest,
					series,
					page,
					{ ...picture, type: 'mkv' },
					{ t: 'picture-end', whole: true },
					end({ series: 1, highlights: 1, pictures: 1 })
				)
			],
			[
				'a picture of another size',
				lines(
					manifest,
					series,
					page,
					picture,
					noise(4),
					{ t: 'picture-end', bytes: 5, whole: true },
					end({ series: 1, highlights: 1, pictures: 1, pictureBytes: 5 })
				)
			],
			[
				'a cover of a series that says it has none',
				lines(
					manifest,
					series,
					cover,
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, pictures: 1, pictureBytes: 4 })
				)
			],
			[
				'a cover after something else of its series',
				lines(
					manifest,
					{ ...series, coverPicture: true },
					entry,
					cover,
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, entries: 1, pictures: 1, pictureBytes: 4 })
				)
			],
			[
				'two covers of one series, of two types',
				lines(
					manifest,
					{ ...series, coverPicture: true },
					cover,
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					{ ...cover, type: 'png' },
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, pictures: 2, pictureBytes: 8 })
				)
			],
			...(['webp', 'png'] as const).map((type): [string, Item[]] => [
				`two stills of one clip, of two types, ${type} first`,
				lines(
					manifest,
					series,
					{ t: 'highlight', kind: 'clip', seriesKind: 'anime' },
					{ t: 'picture', what: 'still', type },
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					{ t: 'picture', what: 'still', type: type === 'png' ? 'webp' : 'png' },
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, highlights: 1, pictures: 2, pictureBytes: 8 })
				)
			]),
			[
				'a highlight’s copy on a series',
				lines(
					manifest,
					{ ...series, coverPicture: true },
					picture,
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, pictures: 1, pictureBytes: 4 })
				)
			],
			['a cut past its side', lines(manifest, { ...series, coverCut: 1.5 }, end({ series: 1 }))],
			[
				'a picture with no end',
				lines(manifest, series, page, picture, noise(4), end({ series: 1, highlights: 1 }))
			],
			['bytes of no picture', lines(manifest, series, noise(4), end({ series: 1 }))],
			[
				'a settled book that isn’t there',
				lines(
					manifest,
					series,
					entry,
					{ t: 'settled', decision: 'both', a: [1, 1], b: [1, 2] },
					end({ series: 1, entries: 1 })
				)
			],
			[
				'an extension of no repository',
				lines(
					manifest,
					{ t: 'extension', pkg: 'a.b', kind: 'manga', repo: 1 },
					end({ extensions: 1 })
				)
			],
			[
				'two seasons of one number',
				lines(manifest, { ...series, seasons: [{ season: 1 }, { season: 1 }] }, end({ series: 1 }))
			],
			[
				'a path out of its folder',
				lines(manifest, series, { ...entry, file: '../x.cbz' }, end({ series: 1, entries: 1 }))
			],
			[
				'an address a browser runs',
				lines(manifest, { ...series, coverUrl: 'java\nscript:alert(1)' }, end({ series: 1 }))
			]
		];
		for (const [what, items] of cases)
			expect((await refusal(() => opened(items))).reason, what).toBe('damaged');
		// The same shapes, said rightly, are taken: the cases above fail for their own reason.
		await opened(
			lines(
				manifest,
				{
					...two[0],
					originKey: 'mihon:1:/a',
					shelves: ['quay'],
					coverEntry: 1,
					seasons: [{ season: 1 }, { season: 2 }],
					rating: 10
				},
				entry,
				{ ...entry, file: 'Vol 1/x.cbz', editionOf: 1, coverPicture: true, coverCut: 0.5 },
				{ ...cover, type: 'png' },
				noise(3),
				{ t: 'picture-end', bytes: 3, whole: true },
				{ t: 'event', kind: 'open', entry: 2 },
				page,
				picture,
				noise(4),
				{ t: 'picture-end', bytes: 4, whole: true },
				{ ...two[1], originKey: 'mihon:1:/b' },
				{ t: 'shelf', name: 'Quay' },
				{ t: 'work', name: 'W', orderMode: 'hand', series: [2, 1] },
				{ t: 'settled', decision: 'both', a: [1, 1], b: [1, 2] },
				{ t: 'repository', base: 'https://repo.example/x' },
				{ t: 'extension', pkg: 'a.b', kind: 'manga', repo: 1 },
				end({
					series: 2,
					entries: 2,
					events: 1,
					highlights: 1,
					pictures: 2,
					pictureBytes: 7,
					shelves: 1,
					works: 1,
					repositories: 1,
					extensions: 1
				})
			)
		);
	});

	it('bounds how many there are, how deep one goes, and a picture, exactly', async () => {
		const at = (limits: Partial<Limits>, items: Item[]) =>
			opened(items, { limits: { ...LIMITS, ...limits } });
		const twice = <T>(x: T) => [x, x];
		const cases: [string, Partial<Limits>, Partial<Limits>, Item[]][] = [
			[
				'series',
				{ series: 2 },
				{ series: 1 },
				lines(manifest, ...twice(series), end({ series: 2 }))
			],
			[
				'entries',
				{ entries: 2 },
				{ entries: 1 },
				lines(manifest, series, ...twice(entry), end({ series: 1, entries: 2 }))
			],
			[
				'events',
				{ events: 2 },
				{ events: 1 },
				lines(
					manifest,
					series,
					...twice({ t: 'event', kind: 'open' }),
					end({ series: 1, events: 2 })
				)
			],
			[
				'highlights',
				{ highlights: 2 },
				{ highlights: 1 },
				lines(manifest, series, ...twice(page), end({ series: 1, highlights: 2 }))
			],
			// The end is one of the rest.
			[
				'records',
				{ others: 2 },
				{ others: 1 },
				lines(manifest, { t: 'shelf', name: 'Quay' }, end({ shelves: 1 }))
			],
			[
				'depth',
				{ depth: 3 },
				{ depth: 2 },
				lines(manifest, { ...series, tags: [{ value: 'a' }] }, end({ series: 1 }))
			],
			[
				'picture',
				{ pictureBytes: 4 },
				{ pictureBytes: 3 },
				lines(
					manifest,
					series,
					page,
					picture,
					noise(4),
					{ t: 'picture-end', bytes: 4, whole: true },
					end({ series: 1, highlights: 1, pictures: 1, pictureBytes: 4 })
				)
			]
		];
		for (const [what, on, past, items] of cases) {
			await expect(at(on, items), what).resolves.toBeDefined();
			expect(await refusal(() => at(past, items))).toMatchObject({ reason: 'too-large', what });
		}
		expect(depthOf('{"a":"[[[\\"{{","b":[1]}')).toBe(2);
		// Far above a real library: 7,000 series, 51,000 entries, hundreds of thousands of readings.
		expect([LIMITS.series, LIMITS.entries, LIMITS.events]).toEqual([
			200_000, 5_000_000, 20_000_000
		]);
	});

	it('keeps a string inside its length, on it and one past it', async () => {
		const titled = (n: number) =>
			lines(manifest, { ...series, title: 'a'.repeat(n) }, end({ series: 1 }));
		await opened(titled(2_000));
		expect((await refusal(() => opened(titled(2_001)))).reason).toBe('damaged');
	});

	const clip = { t: 'highlight', kind: 'clip', seriesKind: 'anime' };
	const copy = { t: 'picture', what: 'copy', type: 'mkv' };
	const still = { t: 'picture', what: 'still', type: 'webp' };
	const bytes = (n: number) => [noise(n), { t: 'picture-end', bytes: n, whole: true }];
	/** A clip with its copy, then [after] each with three bytes. */
	const clipWith = (after: object[], start: object = manifest, before: object[] = [copy]) =>
		lines(
			start,
			series,
			clip,
			...before.flatMap((p) => [p, ...bytes(4)]),
			...after.flatMap((p) => [p, ...bytes(3)]),
			end({
				series: 1,
				highlights: 1,
				pictures: before.length + after.length,
				pictureBytes: 4 * before.length + 3 * after.length
			})
		);

	describe('a clip’s subtitles', () => {
		const sub = (lang: unknown, k?: unknown) => ({
			t: 'picture',
			what: 'subtitle',
			type: 'vtt',
			lang,
			...(k === undefined ? {} : { k })
		});

		it('come after its copy, two of one language told apart by their number', async () => {
			const { counts } = await opened(clipWith([sub('en'), sub('ja'), sub('en', 2), still]));
			expect(counts).toMatchObject({ highlights: 1, pictures: 5, pictureBytes: 4 + 12 });
			// Its still before them, as the writer puts it.
			await opened(clipWith([sub('en')], manifest, [copy, still]));
		});

		it('are refused twice, of a page, of nothing, before their copy, or past their bounds', async () => {
			const page = { t: 'highlight', kind: 'page', seriesKind: 'manga' };
			const cases: [string, Item[]][] = [
				['the same one twice', clipWith([sub('en'), sub('en')])],
				['the same one, its number said', clipWith([sub('en'), sub('en', 1)])],
				['the same name in another case', clipWith([sub('en'), sub('EN')])],
				[
					'of a page',
					lines(
						manifest,
						series,
						page,
						sub('en'),
						...bytes(3),
						end({ series: 1, highlights: 1, pictures: 1, pictureBytes: 3 })
					)
				],
				[
					'of nothing',
					lines(
						manifest,
						series,
						sub('en'),
						...bytes(3),
						end({ series: 1, pictures: 1, pictureBytes: 3 })
					)
				],
				['before its copy', clipWith([sub('en')], manifest, [])],
				['of another type', clipWith([{ ...sub('en'), type: 'webp' }])],
				['a language past its length', clipWith([sub('a'.repeat(36))])],
				['a language that isn’t text', clipWith([sub(7)])],
				['a number of none', clipWith([sub('en', 0)])],
				['a number past its bound', clipWith([sub('en', 100)])],
				['a number that isn’t whole', clipWith([sub('en', 1.5)])]
			];
			for (const [what, items] of cases)
				expect((await refusal(() => opened(items))).reason, what).toBe('damaged');
			// On the bounds, they pass.
			await opened(clipWith([sub('a'.repeat(35)), sub('en', 99)]));
		});

		it('take a hostile language, as the name the reader will make of it', async () => {
			// Each makes a name inside the folder: `_x`, `und`, `enus` (subtitleSidecar).
			await opened(clipWith([sub('../x'), sub(''), sub('en.us')]));
			for (const [a, b] of [
				['../x', '_x'],
				['', 'und'],
				['en.us', 'enus'],
				['..', '(untitled)']
			])
				expect(
					(await refusal(() => opened(clipWith([sub(a), sub(b)])))).reason,
					`${a} and ${b}`
				).toBe('damaged');
		});

		it('are refused, as from a newer app, by a reader of the format before them', async () => {
			const file = clipWith([sub('en')], { ...manifest, format: 2 });
			expect((await opened(file)).manifest.format).toBe(2);
			expect(await refusal(() => opened(file, { format: 1, steps: {} }))).toEqual({
				reason: 'newer',
				format: 2,
				app: '2.1'
			});
		});
	});

	describe('a clip’s still', () => {
		const png = { ...still, type: 'png' };

		it('of PNG comes after its copy, as a WebP one does, and is one picture', async () => {
			const { counts } = await opened(clipWith([png], { ...manifest, format: FORMAT }));
			expect(counts).toMatchObject({ highlights: 1, pictures: 2, pictureBytes: 4 + 3 });
			await opened(clipWith([png]));
		});

		it('of PNG is refused, as from a newer app, by a reader of the format before it', async () => {
			const file = clipWith([png], { ...manifest, format: FORMAT });
			expect(await refusal(() => opened(file, { format: 2, steps: { 1: STEPS[1] } }))).toEqual({
				reason: 'newer',
				format: 3,
				app: '2.1'
			});
		});
	});
});

describe('paths and addresses', () => {
	it('keeps a path inside its folder, by every computer’s forms', () => {
		for (const bad of ['/etc/x', '\\x', 'C:/x', 'c:x', 'a/../../x', '..', 'a\\..\\x', '//nas/x']) {
			expect(isInside(bad), bad).toBe(false);
			expect(path.mend(bad, AS_IS)).toBe('');
			expect(() => path.read(bad)).toThrow(LibraryFileRefused);
		}
		expect(() => path.read('a\0b')).toThrow(LibraryFileRefused);
		for (const good of ['', 'Vol 1/Ch 2.cbz', 'a..b/c', '...', 'xy: z.cbz'])
			expect(path.read(good)).toBe(good);
	});

	it('takes the keys the app writes, and checks the ones that name a place', () => {
		for (const good of [
			'mihon:123:/title/a',
			'lnreader:some-plugin:novel/1',
			'aniyomi:9:/show',
			'opds:https://nas.example/api/opds/{key}/series/1#b',
			'hentoid:site:/g/1/',
			'hentoid-dir:Some Book [1]',
			'mihon-dir:Source (EN)/Some Title',
			'folder:Comics/A/B',
			'folder:Comics//Loose',
			'folder:cloud:drive/A',
			'epub:Library/Books/a.epub'
		])
			expect(key.read(good)).toBe(good);
		for (const bad of [
			'folder:../x',
			'epub:/etc/passwd',
			'mihon-dir:C:/x',
			'folder:a/../../b',
			'',
			'javascript:alert(1)'
		]) {
			expect(() => key.read(bad), bad).toThrow(LibraryFileRefused);
			expect(key.mend(bad, AS_IS)).toBeNull();
		}
	});

	it('links only to the web, and takes a sign-in out of an address it saves', () => {
		for (const bad of [
			'javascript:alert(1)',
			' JavaScript:alert(1)',
			'java\tscript:x',
			'data:text/html,x',
			'file:///etc/x'
		])
			for (const field of [web, ref]) {
				expect(() => field.read(bad), bad).toThrow(LibraryFileRefused);
				expect(field.mend(bad, AS_IS)).toBe('');
			}
		expect(() => web.read('novel:12')).toThrow(LibraryFileRefused);
		expect(ref.read('novel:12')).toBe('novel:12');
		expect(web.mend('https://someone:secret@nas.example/a?b=c@d', AS_IS)).toBe(
			'https://nas.example/a?b=c@d'
		);
		expect(key.mend('opds:http://u:p@ss@nas.example/x', AS_IS)).toBe('opds:http://nas.example/x');
	});
});

describe('settings', () => {
	it('names every ALL DEVICES setting, and takes every value its row offers', () => {
		expect(LIBRARY_KEYS.filter((k) => !SETTINGS_IN.includes(k))).toEqual([]);
		for (const k of SETTINGS_IN) expect(Object.hasOwn(SETTINGS_OUT, k)).toBe(false);
		let asked = 0;
		for (const s of sections())
			for (const r of s.rows)
				if (r.control.type === 'seg')
					for (const g of r.control.groups) {
						const def = VALUES[g.value as keyof typeof VALUES];
						if (def?.where !== 'library') continue;
						for (const o of g.opts) {
							asked++;
							expect(settingFits(def.key, String(o.value)), `${def.key}=${String(o.value)}`).toBe(
								true
							);
						}
					}
		expect(asked).toBeGreaterThan(20);
	});

	it('passes over what no row would take', () => {
		for (const [k, v] of [
			['mode_manga', 'sideways'],
			['anime_sub_look', '{"size":"huge"}'],
			['anime_sub_look', 'not json'],
			['browse_languages', 'en,<b>'],
			['tmdb_key', 'x'],
			['reveal_key', 'x'],
			['__proto__', 'x']
		])
			expect(settingFits(k, v), k).toBe(false);
		expect(
			lastChoice({ audio: { v: 'JA', at: 3, seriesId: 99 }, subs: { v: null, at: 4 }, other: 1 })
		).toEqual({ audio: { v: 'JA', at: 3 }, subs: { v: null, at: 4 } });
		expect(lastChoice({ audio: { v: null, at: 3 }, subs: 'x' })).toEqual({});
	});
});
