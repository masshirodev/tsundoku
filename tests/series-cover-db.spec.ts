import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

// The test's sites are on the internet; one host stands for the reader's own network.
vi.mock('node:dns/promises', () => ({
	lookup: async (host: string) => [
		{ address: host === 'inside.example' ? '192.168.1.20' : '93.184.215.14', family: 4 }
	]
}));

const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tsundoku-series-cover-'));
// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.COVER_DIR = join(work, 'covers');
process.env.COVER_PICTURES_DIR = join(work, 'cover-pictures');
process.env.IMPORT_DIR = join(work, 'imports');
process.env.LIBRARY_ROOT = join(work, 'library');
const AREA = process.env.COVER_PICTURES_DIR;

/**
 * A chosen cover through every path that meets its series again (doc/COVERS.md,
 * "Chosen"): what stands, what is refused, what brings it back, and who takes a
 * kept picture away. Through the app's own routes and writers; the sites are
 * stand-ins behind `fetch`, whose answers are real pictures and real refusals.
 */
const { getDb } = await import('$lib/server/db');
const covers = await import('$lib/server/covers');
const kept = await import('$lib/server/series-covers');
const { saveSeries, undoSave, readFacts } = await import('$lib/server/series-edit');
const books = await import('$lib/server/books');
const { foldSeries } = await import('$lib/server/import/fold');
const { remember, restoreRemembered } = await import('$lib/server/import/picked');
const { POST: menuPost } = await import('../src/routes/api/covers/+server');
const pick = await import('../src/routes/api/series/[id]/cover/pick/+server');
const picture = await import('../src/routes/api/series/[id]/cover/picture/[name]/+server');
const has = await import('../src/routes/api/series/[id]/cover/has/[key]/+server');
const { editUndo } = await import('../src/routes/series/[id]/posted-facts');
const { AUTOMATIC, coverSign, cutBox } = await import('$lib/library/cover-pick');
const { zip } = await import('./helpers/zip-writer');
type CoverChoice = import('$lib/library/cover-pick').CoverChoice;

const db = getDb();
db.prepare(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', ?, 0)`).run(work);
/** A picture of one colour, or of three bands across its longer side. */
const bands = async (w: number, h: number, colours: string[]) => {
	const across = w >= h;
	const n = colours.length;
	return sharp({ create: { width: w, height: h, channels: 3, background: '#000' } })
		.composite(
			colours.map((background, i) => ({
				input: {
					create: {
						width: across ? Math.ceil(w / n) : w,
						height: across ? h : Math.ceil(h / n),
						channels: 3 as const,
						background
					}
				},
				left: across ? Math.floor((w * i) / n) : 0,
				top: across ? 0 : Math.floor((h * i) / n)
			}))
		)
		.png()
		.toBuffer();
};
const RED = '#e02020';
const GREEN = '#20c040';
const BLUE = '#2040e0';
const WIDE = await bands(1200, 400, [RED, GREEN, BLUE]);
const TALL = await bands(300, 2400, [GREEN, BLUE, RED]);
const plain = (c: string) => bands(200, 290, [c]);
const page = await plain(BLUE);

const hue = async (bytes: Buffer) => {
	const { data } = await sharp(bytes).resize(1, 1, { fit: 'fill' }).raw().toBuffer({
		resolveWithObject: true
	});
	const [r, g, b] = data;
	return r > g && r > b ? 'red' : g > b ? 'green' : 'blue';
};
const tile = async (id: number) => {
	const t = await covers.readCover(id, true);
	return t ? hue(t.body) : null;
};

let made = 0;
/** A series with a zip of three pages for each entry, on the disk. */
function series(kind = 'manga', n = 1, over: Record<string, unknown> = {}) {
	const dir = join(work, `s${++made}`);
	mkdirSync(dir, { recursive: true });
	const all: Record<string, unknown> = {
		root_id: 1,
		title: `Made ${made}`,
		kind,
		added_at: made,
		path: dir,
		...over
	};
	const names = Object.keys(all);
	const id = Number(
		db
			.prepare(`INSERT INTO series (${names.join(', ')}) VALUES (${names.map((c) => `@${c}`)})`)
			.run(all).lastInsertRowid
	);
	const entries = Array.from({ length: n }, (_, i) => {
		const file = `${i + 1}.cbz`;
		writeFileSync(join(dir, file), zip([1, 2, 3].map((p) => ({ name: `00${p}.png`, data: page }))));
		return Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, file, available, page_count, source_url)
					VALUES (?, ?, ?, ?, 0, ?, 1, 3, ?)`
				)
				.run(id, i + 1, `Ch. ${i + 1}`, `Part ${i + 1}`, file, `/s${made}/${i + 1}`).lastInsertRowid
		);
	});
	return { id, dir, entries };
}
const row = (id: number) =>
	db.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as Record<string, string | number | null>;
const choice = (id: number, of: number | null = null) => kept.readChoice(id, of, db)!;

const cookies = { get: () => undefined } as never;
const answer = async (r: Promise<Response>) => (await (await r).json()) as Record<string, never>;
const call = (
	handler: (e: never) => unknown,
	params: Record<string, string | number>,
	q: Record<string, string | number> = {},
	body?: BodyInit
) =>
	handler({
		params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
		cookies,
		url: new URL(
			`http://x/?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, `${v}`]))}`
		),
		request: new Request('http://x/', { method: body === undefined ? 'GET' : 'POST', body })
	} as never) as Promise<Response>;
/** Sends a file as the page does, in pieces. */
async function upload(id: number, bytes: Uint8Array, size = bytes.length) {
	let token = '';
	let last: Record<string, never> = {};
	for (let offset = 0; offset < bytes.length; offset += kept.PIECE_BYTES) {
		last = await answer(
			call(
				pick.POST as never,
				{ id },
				{ way: 'picture', token, size, offset },
				bytes.slice(offset, offset + kept.PIECE_BYTES) as BodyInit
			)
		);
		if (last.state !== 'more') return last;
		token = last.token;
	}
	return last;
}
async function bring(id: number, bytes: Uint8Array): Promise<string> {
	const a = await upload(id, bytes);
	expect(a.state).toBe('kept');
	return (a.picture as { name: string }).name;
}
const picked = (name: string, cut: number | null = null): CoverChoice => ({
	...AUTOMATIC,
	picture: name,
	cut
});
/** SAVE of a cover, as the edit page's action does it. */
async function choose(id: number, to: CoverChoice, of: number | null = null) {
	const saved = saveSeries(id, { cover: [{ of, was: coverSign(choice(id, of)), to }] }, false);
	if (saved?.kind !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`);
	await covers.coversChanged(id, saved.undo.cover ?? []);
	return saved.undo;
}
const refusal = async (p: Promise<unknown>) =>
	p.then(
		() => 'none',
		(e: { status?: number }) => e.status
	);

/** The stand-in sites, by address: bytes, a status, or a function that makes an answer. */
let sites: Record<string, () => Response | Promise<Response>> = {};
let asked: string[] = [];
beforeEach(() => {
	sites = {};
	asked = [];
	vi.stubGlobal('fetch', async (url: string | URL) => {
		asked.push(String(url));
		const site = sites[String(url)];
		if (!site) throw new TypeError('fetch failed');
		return site();
	});
});
afterEach(() => vi.unstubAllGlobals());
const sends =
	(bytes: Uint8Array, type = 'image/png') =>
	() =>
		new Response(new Uint8Array(bytes), { headers: { 'content-type': type } });

describe('a picture is kept', () => {
	it('made again: upright, WebP, its long side bounded, with nothing of the camera in it', async () => {
		const s = series();
		const photo = await sharp(await bands(3000, 1500, [RED, BLUE]))
			.withExif({ IFD0: { Copyright: 'GPS-SECRET' } })
			.withMetadata({ orientation: 6 })
			.jpeg()
			.toBuffer();
		const a = (await upload(s.id, photo)) as never as {
			picture: import('$lib/server/series-covers').Kept;
		};
		expect(a.picture).toMatchObject({
			width: 1200,
			height: 2400,
			came: { type: 'jpeg', width: 1500, height: 3000, bytes: photo.length }
		});
		const file = readFileSync(join(AREA, a.picture.name));
		expect(file.includes('GPS-SECRET')).toBe(false);
		expect(await sharp(file).metadata()).toMatchObject({ format: 'webp', width: 1200 });
		// Red was at the left of what is stored: turned, it is at the top.
		expect(
			await hue(await sharp(file).extract({ left: 0, top: 0, width: 1200, height: 800 }).toBuffer())
		).toBe('red');
	});
	it('once for the same content, whoever brought it', async () => {
		const [a, b] = [series(), series()];
		expect(await bring(a.id, WIDE)).toBe(await bring(b.id, WIDE));
	});
	it('in pieces, and an upload left half way is gone', async () => {
		const s = series();
		const noise = await sharp(
			Buffer.from(Array.from({ length: 900_000 }, (_, i) => (i * i) % 253)),
			{
				raw: { width: 600, height: 500, channels: 3 }
			}
		)
			.png({ compressionLevel: 0 })
			.toBuffer();
		expect(noise.length).toBeGreaterThan(3 * kept.PIECE_BYTES);
		expect(await upload(s.id, noise)).toMatchObject({ state: 'kept' });
		const owner = kept.seriesOwner(s.id, false)!;
		const half = noise.subarray(0, 1000);
		const at = 1_000_000;
		await kept.receivePiece(owner, { token: null, size: noise.length, offset: 0 }, half, at);
		expect(kept.uploadsHeld()).toBe(1);
		await kept.receivePiece(
			owner,
			{ token: null, size: 5, offset: 0 },
			half.subarray(0, 4),
			at + 10 * 60_000
		);
		expect(kept.uploadsHeld()).toBe(1);
	});
	it('never past 20 MB, as it is said or as it comes, nor out of its order, nor for another series', async () => {
		const s = series();
		const owner = kept.seriesOwner(s.id, false)!;
		const MAX = 20 * 1024 * 1024;
		const piece = new Uint8Array(10);
		const send = (o: typeof owner, token: string | null, size: number, offset: number, b = piece) =>
			kept.receivePiece(o, { token, size, offset }, b);
		expect(await send(owner, null, MAX + 1, 0)).toEqual({ state: 'refused', why: 'big' });
		expect(await send(owner, null, MAX, 0)).toMatchObject({ state: 'more' });
		const open = async () => ((await send(owner, null, 15, 0)) as { token: string }).token;
		// More than it said.
		expect(await send(owner, await open(), 15, 10)).toMatchObject({ why: 'interrupted' });
		expect(await send(owner, await open(), 15, 0)).toMatchObject({ why: 'interrupted' });
		expect(await send(owner, null, 15, 5)).toMatchObject({ why: 'interrupted' });
		const other = kept.seriesOwner(series().id, false)!;
		expect(await send(other, await open(), 15, 10, piece.subarray(5))).toMatchObject({
			why: 'interrupted'
		});
		expect(await send(owner, null, MAX, 0, new Uint8Array(kept.PIECE_BYTES + 1))).toMatchObject({
			why: 'interrupted'
		});
	});
	it('refuses what is not one of the five, however it is named or sent', async () => {
		const s = series();
		const before = existsSync(AREA) ? readdirSync(AREA).length : 0;
		const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
		const huge = Buffer.from(await plain(RED));
		huge.writeUInt32BE(60_000, 16);
		huge.writeUInt32BE(60_000, 20);
		for (const [bytes, why] of [
			[svg, 'not'],
			[Buffer.from('%PDF-1.7 and more'), 'not'],
			[Buffer.from('<!doctype html><title>x</title>'), 'page'],
			[(await plain(RED)).subarray(0, 300), 'broken'],
			[huge, 'pixels']
		] as [Buffer, string][]) {
			expect(await upload(s.id, bytes), why).toEqual({ state: 'refused', why });
			// By an address, sent as image/png: told by its bytes all the same.
			sites['https://pics.example/a.png'] = sends(bytes);
			expect(await address(s.id, 'https://pics.example/a.png')).toMatchObject({ why });
		}
		expect(readdirSync(AREA)).toHaveLength(before);
	});
	it('one inside a library file is held to the same, and only what this app keeps is taken as it is', async () => {
		const own = await sharp(await plain(RED))
			.webp()
			.toBuffer();
		const huge = Buffer.from(await plain(RED));
		huge.writeUInt32BE(60_000, 16);
		huge.writeUInt32BE(60_000, 20);
		const before = readdirSync(AREA).length;
		for (const [what, bytes] of Object.entries({
			svg: Buffer.from(
				'<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>'
			),
			// Made by no version of this app, and it could say where a photo was taken.
			jpeg: await sharp(await plain(RED))
				.jpeg()
				.toBuffer(),
			short: own.subarray(0, own.length - 20),
			huge
		}))
			expect(await kept.adoptPicture(bytes), what).toBeNull();
		expect(readdirSync(AREA)).toHaveLength(before);
		const name = await kept.adoptPicture(own);
		expect(readFileSync(join(AREA, name!)).equals(own)).toBe(true);
	});
	it('and a head that lies of its size is stopped by the decoder’s own bound', async () => {
		// The head says 8 × 8 twice over; the frame that is drawn is another matter for sharp.
		const s = series();
		const small = await plain(RED);
		const lie = Buffer.from(small);
		lie.writeUInt32BE(8, 16);
		lie.writeUInt32BE(8, 20);
		expect(await upload(s.id, lie)).toEqual({ state: 'refused', why: 'broken' });
	});
});

const address = (id: number, a: string) =>
	answer(call(pick.POST as never, { id }, { way: 'address' }, JSON.stringify({ address: a })));

describe('an address', () => {
	it('is asked for with its own origin as the referrer, and only its host is kept', async () => {
		const s = series();
		let sent: RequestInit | undefined;
		vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
			sent = init;
			return sends(WIDE)();
		});
		const a = await address(s.id, 'https://pics.example/a.png?key=SECRET');
		expect(a).toMatchObject({ state: 'kept', host: 'pics.example' });
		expect(new Headers(sent!.headers).get('referer')).toBe('https://pics.example/');
		await choose(s.id, picked((a.picture as { name: string }).name));
		expect(choice(s.id).from).toBe('web:pics.example');
		expect(JSON.stringify(row(s.id))).not.toContain('SECRET');
	});
	it('never reaches the reader’s own network, by name, by number or by a redirect', async () => {
		const s = series();
		const to = (location: string) => () =>
			new Response(null, { status: 302, headers: { location } });
		sites['https://pics.example/hop'] = to('https://pics.example/hop2');
		sites['https://pics.example/hop2'] = to('http://127.0.0.1:8080/x');
		sites['https://pics.example/named'] = to('http://inside.example/x');
		for (const a of [
			'http://127.0.0.1/a.png',
			'http://[::1]/a.png',
			'http://inside.example/a.png',
			'https://pics.example/hop',
			'https://pics.example/named'
		])
			expect(await address(s.id, a), a).toMatchObject({ state: 'refused', why: 'local' });
		expect(asked.some((u) => u.includes('127.0.0.1') || u.includes('inside'))).toBe(false);
		for (const a of ['ftp://x/y', 'file:///etc/passwd', 'pics.example/a.png', ''])
			expect(await address(s.id, a), a).toMatchObject({ why: 'address' });
	});
	it('says a refusal, silence, and a body in chunks that runs past the limit', async () => {
		const s = series();
		sites['https://pics.example/403'] = () => new Response('no', { status: 403 });
		expect(await address(s.id, 'https://pics.example/403')).toMatchObject({
			why: 'status',
			status: 403
		});
		expect(await address(s.id, 'https://pics.example/nothing')).toMatchObject({ why: 'silent' });
		let cancelled = false;
		let sent = 0;
		sites['https://pics.example/long'] = () =>
			new Response(
				new ReadableStream({
					pull: (c) => {
						sent += 1024 * 1024;
						c.enqueue(new Uint8Array(1024 * 1024));
					},
					cancel: () => void (cancelled = true)
				})
			);
		expect(await address(s.id, 'https://pics.example/long')).toMatchObject({ why: 'big' });
		expect(cancelled).toBe(true);
		expect(sent).toBeLessThan(24 * 1024 * 1024);
		const owner = kept.seriesOwner(s.id, false)!;
		vi.stubGlobal(
			'fetch',
			(_: string, init: RequestInit) =>
				new Promise((_, no) =>
					init.signal!.addEventListener('abort', () => no(init.signal!.reason))
				)
		);
		expect(await kept.fetchPicture(owner, 'https://pics.example/slow', 30)).toMatchObject({
			why: 'silent'
		});
	});
});

describe('whose a picture is', () => {
	it('is shown and saved only for the series it was brought for, or that names it', async () => {
		const [mine, other] = [series(), series()];
		const name = await bring(mine.id, WIDE);
		const get = (id: number, n: string) => call(picture.GET as never, { id, name: n });
		expect((await get(mine.id, name)).headers.get('content-type')).toBe('image/webp');
		expect(await refusal(get(other.id, name))).toBe(404);
		const edit = (to: CoverChoice) => ({ cover: [{ of: null, was: coverSign(AUTOMATIC), to }] });
		expect(saveSeries(other.id, { ...edit(picked(name)) }, false)).toEqual({
			kind: 'refused',
			refusals: [{ fact: 'cover', why: 'picture' }]
		});
		for (const n of ['../../library.sqlite', `${'0'.repeat(40)}.webp`])
			expect(saveSeries(mine.id, edit(picked(n)), false), n).toMatchObject({ kind: 'refused' });
		expect(await refusal(get(mine.id, '../x'))).toBe(404);
		// Once named, it needs nothing else.
		await choose(mine.id, picked(name));
		rmSync(join(AREA, '.brought'), { recursive: true, force: true });
		expect((await get(mine.id, name)).status).toBe(200);
	});
	it('is a 404 with reveal off once its series is hidden, with every other ask', async () => {
		const s = series('manga', 1, { cover_url: 'https://pics.example/c.png' });
		const name = await bring(s.id, WIDE);
		await choose(s.id, picked(name));
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(s.id);
		const { id } = s;
		for (const p of [
			() => call(picture.GET as never, { id, name }),
			() => call(has.GET as never, { id, key: 'source' }),
			() => call(pick.GET as never, { id }, { way: 'has' }),
			() => call(pick.GET as never, { id }, { way: 'page' }),
			() => call(pick.POST as never, { id }, { way: 'address' }, '{"address":"https://x.example"}'),
			() => call(pick.POST as never, { id }, { way: 'picture', size: 3, offset: 0 }, 'abc')
		])
			expect(await refusal(Promise.resolve().then(p))).toBe(404);
		expect(await covers.readCover(id, false)).toBeNull();
		expect(saveSeries(id, { cover: [] }, false)).toBeNull();
		expect(asked).toEqual([]);
	});
	it('and a page is one of the series’ own, that it has', async () => {
		const [a, b] = [series(), series()];
		const edit = (entry: number, p: number) =>
			saveSeries(
				a.id,
				{ cover: [{ of: null, was: coverSign(AUTOMATIC), to: { ...AUTOMATIC, entry, page: p } }] },
				false
			)?.kind;
		expect(edit(b.entries[0], 0)).toBe('refused');
		expect(edit(a.entries[0], 3)).toBe('refused');
		expect(edit(a.entries[0], 2)).toBe('saved');
	});
});

describe('the tile', () => {
	it('is the piece the page drew: the same box, moved or not', async () => {
		const s = series();
		const name = await bring(s.id, WIDE);
		const file = readFileSync(join(AREA, name));
		for (const cut of [null, 0, 0.5, 1]) {
			await choose(s.id, { ...picked(name, cut), from: 'mine' });
			const { width, height } = await sharp(file).metadata();
			const drawn = await sharp(file)
				.extract(cutBox(width!, height!, cut))
				.resize(40, 58, { fit: 'fill' })
				.raw()
				.toBuffer();
			const served = await sharp((await covers.readCover(s.id, false))!.body)
				.resize(40, 58, { fit: 'fill' })
				.removeAlpha()
				.raw()
				.toBuffer();
			const off = drawn.reduce((n, v, i) => n + Math.abs(v - served[i]), 0) / drawn.length;
			expect(off, `cut ${cut}`).toBeLessThan(6);
		}
		expect(await tile(s.id)).toBe('blue');
		const tall = await bring(s.id, TALL);
		await choose(s.id, picked(tall));
		expect(await tile(s.id)).toBe('green');
		await choose(s.id, picked(tall, 1));
		expect(await tile(s.id)).toBe('red');
	});
	it('has a new address when only the cut moved', async () => {
		const s = series();
		const name = await bring(s.id, WIDE);
		await choose(s.id, picked(name, 0));
		const before = row(s.id).cover_at;
		await choose(s.id, picked(name, 1));
		expect(row(s.id).cover_at).toBeGreaterThan(before as number);
		expect(row(s.id).cover_key).toBe(`picture:${name}:c1`);
	});
});

/** The two shapes a choice has, each made through the app's own doors. */
const shapes: [string, (s: ReturnType<typeof series>) => Promise<CoverChoice>][] = [
	['a kept picture', async (s) => picked(await bring(s.id, await plain(RED)), 0.5)],
	['a page', async (s) => ({ ...AUTOMATIC, entry: s.entries[0], page: 1, cut: 0.5 })]
];

describe.each(shapes)('what stands: %s', (_, of) => {
	const setUp = async () => {
		const s = series('manga', 2, { cover_url: 'https://pics.example/site.png' });
		sites['https://pics.example/site.png'] = sends(await plain(GREEN));
		const to = await of(s);
		await choose(s.id, to);
		return { ...s, to, was: choice(s.id), key: row(s.id).cover_key, at: row(s.id).cover_at };
	};
	it('every cover pass, with its site, another address and a new link', async () => {
		const s = await setUp();
		await covers.refreshCovers();
		db.prepare(`UPDATE series SET cover_url = 'https://pics.example/other.png' WHERE id = ?`).run(
			s.id
		);
		sites['https://pics.example/other.png'] = sends(await plain(GREEN));
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, title, cover_url, linked_at) VALUES (?, 5, 'review', 'x', 'https://pics.example/link.png', 1)`
		).run(s.id);
		await covers.refreshCovers({ ids: [s.id], remote: true });
		expect(choice(s.id)).toEqual(s.was);
		expect(row(s.id)).toMatchObject({ cover_key: s.key, cover_at: s.at });
		expect(asked).toEqual([]);
	});
	it('what it is made from being gone: the tile stays as it is', async () => {
		const s = await setUp();
		renameSync(s.dir, `${s.dir}-away`);
		renameSync(AREA, `${AREA}-away`);
		// Moved besides, so its thumbnail is not simply fresh.
		db.prepare(`UPDATE series SET cover_cut = 0.1 WHERE id = ?`).run(s.id);
		const before = await tile(s.id);
		expect(await covers.refreshCovers({ ids: [s.id], remote: true })).toMatchObject({ kept: 1 });
		expect(row(s.id)).toMatchObject({ cover_key: s.key, cover_at: s.at });
		expect(await tile(s.id)).toBe(before);
		expect(asked).toEqual([]);
		// Back, it is made as it was chosen.
		renameSync(`${s.dir}-away`, s.dir);
		renameSync(`${AREA}-away`, AREA);
		await covers.refreshCovers({ ids: [s.id], remote: true });
		expect(row(s.id).cover_key).toMatch(/:c0\.1$/);
	});
	it('a choice made while a pass waits for its site', async () => {
		const s = series('manga', 2, { cover_url: 'https://pics.example/slow.png' });
		let answerIt = () => {};
		const waiting = new Promise<void>((ok) => (answerIt = ok));
		sites['https://pics.example/slow.png'] = async () => {
			await waiting;
			return sends(await plain(GREEN))();
		};
		const pass = covers.refreshCovers({ ids: [s.id], remote: true });
		await vi.waitFor(() => expect(asked).toHaveLength(1));
		await choose(s.id, await of(s));
		const chosen = row(s.id);
		answerIt();
		await pass;
		expect(row(s.id)).toMatchObject({ cover_key: chosen.cover_key, cover_at: chosen.cover_at });
		expect(await tile(s.id)).not.toBe('green');
		expect(readdirSync(process.env.COVER_DIR!).filter((f) => f.includes('partial'))).toEqual([]);
	});
	it('a choice made while a pass is still on its way to the series', async () => {
		// Three at once: the fourth waits its turn with a row read before the choice.
		const many = Array.from({ length: 4 }, (_, i) =>
			series('manga', 1, { cover_url: `https://pics.example/q${made}-${i}.png` })
		);
		let go = () => {};
		const held = new Promise<void>((ok) => (go = ok));
		const green = await plain(GREEN);
		for (const s of many)
			sites[String(row(s.id).cover_url)] = async () => {
				await held;
				return sends(green)();
			};
		const pass = covers.refreshCovers({ ids: many.map((s) => s.id), remote: true });
		await vi.waitFor(() => expect(asked).toHaveLength(3));
		const last = many[3];
		await choose(last.id, await of(last));
		go();
		await pass;
		expect(await tile(last.id)).not.toBe('green');
		expect(row(last.id).cover_key).toMatch(/^(picture|chosen):/);
	});
	it('a fold: the later choice wins, whichever side it was on', async () => {
		for (const later of [true, false]) {
			const from = series('manga', 2);
			const into = series('manga', 2);
			const theirs = await of(from);
			await choose(from.id, theirs);
			if (!later) await choose(into.id, picked(await bring(into.id, await plain(GREEN))));
			const own = choice(into.id);
			foldSeries(db, from.id, into.id);
			const now = choice(into.id);
			if (!later) expect(now).toEqual(own);
			else if (theirs.picture) expect(now).toMatchObject({ picture: theirs.picture, cut: 0.5 });
			// The chapter of the same number is the one that stays, and its page is chosen.
			else expect(now).toMatchObject({ entry: into.entries[0], page: 1, cut: 0.5 });
		}
	});
	it('a folder taken out and brought back, its entries given other ids', async () => {
		const s = await setUp();
		const key = `folder:Mine/${s.id}`;
		db.prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(key, s.id);
		const state = JSON.stringify(remember(db, s.id));
		db.prepare(
			`INSERT INTO remembered_series (origin_key, remembered_at, state) VALUES (?, 1, ?)`
		).run(key, state);
		// A picture is still named, so no sweep takes it while its series is away.
		const { namedPictures } = await import('$lib/server/backup');
		const back = series('manga', 0, { path: s.dir });
		const ids = [1, 2].map((n) =>
			Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, added_at, file, available, page_count, source_url)
						SELECT ?, position, label, 0, file, 1, 3, source_url FROM entries WHERE id = ?`
					)
					.run(back.id, s.entries[n - 1]).lastInsertRowid
			)
		);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(s.id);
		if (s.to.picture) expect(namedPictures(db).has(s.to.picture)).toBe(true);
		db.prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(key, back.id);
		expect(restoreRemembered(db, key)).toBe(true);
		expect(choice(back.id)).toEqual({ ...s.was, entry: s.was.entry === null ? null : ids[0] });
	});
});

describe('BACK TO AUTOMATIC', () => {
	it('gives what it names: the site’s cover, asked for behind the answer', async () => {
		const s = series('manga', 1, { cover_url: 'https://pics.example/auto.png' });
		await choose(s.id, picked(await bring(s.id, await plain(RED))));
		expect(covers.automaticCover(s.id)).toBe('url');
		sites['https://pics.example/auto.png'] = sends(await plain(GREEN));
		await choose(s.id, AUTOMATIC);
		await vi.waitFor(async () => expect(await tile(s.id)).toBe('green'));
		expect(choice(s.id)).toMatchObject({ picture: '', entry: null, from: '' });
		expect(choice(s.id).at).toBeGreaterThan(0);
	});
});

describe('UNDO', () => {
	it('puts back the picture, its cut and what it was; pressed twice it is already so', async () => {
		const s = series();
		await choose(s.id, picked(await bring(s.id, await plain(RED)), 0.25));
		const first = choice(s.id);
		const undo = await choose(s.id, { ...AUTOMATIC, entry: s.entries[0], page: 0 });
		const claim = editUndo(JSON.parse(JSON.stringify(undo)), s.id)!;
		expect(undoSave(claim, false)).toMatchObject({ back: ['cover'], not: [], lost: false });
		expect(choice(s.id)).toEqual(first);
		expect(undoSave(claim, false)).toMatchObject({ already: true, back: [] });
	});
	it('leaves a choice made since, from the page or from the reader’s menu', async () => {
		const s = series();
		const undo = await choose(s.id, picked(await bring(s.id, await plain(RED))));
		await answer(
			call(
				menuPost as never,
				{},
				{},
				JSON.stringify({ entryId: s.entries[0], series: { entry: s.entries[0], page: 2 } })
			)
		);
		const later = choice(s.id);
		// Its own moment, past the save's: a fold reads which of two choices is the later.
		expect(later.at).toBeGreaterThan(undo.at);
		expect(undoSave(undo, false)).toMatchObject({ back: [], not: ['cover'] });
		expect(choice(s.id)).toEqual(later);
	});
	it('says the picture is gone, and puts the rest back', async () => {
		const s = series();
		const name = await bring(s.id, await plain(RED));
		await choose(s.id, picked(name));
		const saved = saveSeries(
			s.id,
			{
				title: { was: { value: readFacts(s.id)!.title, set: null }, to: 'Another' },
				cover: [{ of: null, was: coverSign(choice(s.id)), to: AUTOMATIC }]
			},
			false
		);
		if (saved?.kind !== 'saved') throw new Error('not saved');
		rmSync(join(AREA, name));
		expect(undoSave(saved.undo, false)).toMatchObject({ back: ['title'], lost: true });
		expect(choice(s.id).picture).toBe('');
	});
	it('reads what is posted as a claim', async () => {
		const [s, other] = [series(), series()];
		const theirs = await bring(other.id, await plain(GREEN));
		const undo = await choose(s.id, picked(await bring(s.id, await plain(RED))));
		const forged = (cover: unknown) =>
			editUndo({ ...JSON.parse(JSON.stringify(undo)), cover }, s.id);
		for (const bad of [
			[],
			'x',
			[{ of: 'a', was: AUTOMATIC, now: AUTOMATIC }],
			[{ of: null, was: { picture: '../x' }, now: AUTOMATIC }],
			[{ of: null, was: AUTOMATIC }],
			[undo.cover![0], undo.cover![0]]
		])
			expect(forged(bad), JSON.stringify(bad)).toBeNull();
		// Whole, but with another series' picture in it: it is not put back.
		const taken = forged([{ ...undo.cover![0], was: picked(theirs) }])!;
		expect(undoSave(taken, false)).toMatchObject({ back: [], lost: true });
		expect(choice(s.id).picture).not.toBe(theirs);
	});
	it('the menu’s own, over a picture of yours, brings the picture back', async () => {
		const s = series();
		await choose(s.id, picked(await bring(s.id, await plain(RED)), 0.75));
		const was = choice(s.id);
		const entryId = s.entries[0];
		const post = (body: object) =>
			answer(call(menuPost as never, {}, {}, JSON.stringify({ entryId, ...body })));
		const a = await post({ series: { entry: entryId, page: 1 } });
		expect(await tile(s.id)).toBe('blue');
		expect(a.was).toEqual({ series: was });
		await post(a.was);
		expect(choice(s.id)).toMatchObject({ picture: was.picture, cut: 0.75, from: 'mine' });
		expect(await tile(s.id)).toBe('red');
		const bad = { series: { ...was, picture: await bring(series().id, await plain(GREEN)) } };
		expect(await refusal(post(bad))).toBe(400);
	});
});

describe('books and volumes', () => {
	it('a single is one tile: both are set, and both go back', async () => {
		const s = series('doujin');
		const [book] = s.entries;
		const undo = await choose(s.id, picked(await bring(s.id, await plain(RED)), 0.5));
		expect(choice(s.id, book)).toEqual(choice(s.id));
		expect(await hue((await covers.readBookCover(book, false))!.body)).toBe('red');
		undoSave(undo, false);
		expect(choice(s.id, book)).toEqual(AUTOMATIC);
		expect(choice(s.id)).toEqual(AUTOMATIC);
	});
	it('a book’s own changes its tile, and the series’ only while the series wears it', async () => {
		const s = series('doujin', 3);
		const [first, second] = s.entries;
		await covers.refreshSeriesCover(s.id);
		const before = row(s.id);
		await choose(s.id, picked(await bring(s.id, await plain(RED))), second);
		expect(row(s.id)).toMatchObject({ cover_key: before.cover_key, cover_at: before.cover_at });
		expect(await hue((await covers.readBookCover(second, false))!.body)).toBe('red');
		await choose(s.id, picked(await bring(s.id, await plain(GREEN))), first);
		expect(await tile(s.id)).toBe('green');
		expect(choice(s.id)).toEqual(AUTOMATIC);
	});
	it('GROUP, a take-out, a move and a fold of editions keep each book’s own', async () => {
		const singles = [series('doujin'), series('doujin'), series('doujin')];
		const names: string[] = [];
		for (const [i, c] of [RED, GREEN, BLUE].entries()) {
			names.push(await bring(singles[i].id, await plain(c)));
			// Chosen for the series alone, as a fold or a library file can leave it.
			kept.writeChoice(singles[i].id, null, { ...picked(names[i], 0.5), at: i + 1 }, db);
		}
		const ids = singles.map((s) => s.entries[0]);
		const { seriesId } = books.groupIntoSeries({
			seriesIds: singles.slice(0, 2).map((s) => s.id),
			name: 'Grouped'
		});
		expect(ids.slice(0, 2).map((e) => choice(seriesId, e).picture)).toEqual(names.slice(0, 2));
		const [out] = books.takeOut(seriesId, [ids[1]]);
		expect(choice(out).picture).toBe(names[1]);
		// One left is one tile again.
		expect(choice(seriesId).picture).toBe(names[0]);
		books.groupIntoSeries({ seriesIds: [singles[2].id], into: seriesId });
		books.moveBook(out, ids[1], seriesId);
		expect(ids.map((e) => choice(seriesId, e).picture)).toEqual(names);
	});
	it('volumes: a chosen cover stands through GROUP, and an absorbed novel’s becomes its volume’s', async () => {
		const novel = () => {
			const s = series('novel', 0);
			const e = ['Ch. 1', 'Ch. 2'].map((label, i) =>
				Number(
					db
						.prepare(
							`INSERT INTO entries (series_id, position, label, added_at, file, available, source_url, locator)
							VALUES (?, ?, ?, 0, 'book.epub', 1, ?, ?)`
						)
						.run(s.id, i + 1, label, `epub:x${s.id}!${i}`, String(i)).lastInsertRowid
				)
			);
			return { ...s, entries: e };
		};
		const [a, b, c] = [novel(), novel(), novel()];
		const red = await bring(a.id, await plain(RED));
		const green = await bring(b.id, await plain(GREEN));
		await choose(a.id, picked(red));
		const { seriesId } = books.groupIntoSeries({ seriesIds: [a.id, b.id], name: 'A novel' });
		// What the first had was its tile's, which is its volume's now: worn by the series too.
		expect(choice(seriesId)).toEqual(AUTOMATIC);
		expect(choice(seriesId, a.entries[1]).picture).toBe(red);
		kept.bringFor(kept.seriesOwner(seriesId, false)!, green, 'mine');
		await choose(seriesId, picked(green));
		await covers.refreshSeriesCover(seriesId);
		const before = row(seriesId);
		await choose(c.id, picked(await bring(c.id, await plain(BLUE))));
		books.groupIntoSeries({ seriesIds: [c.id], into: seriesId });
		expect(row(seriesId)).toMatchObject({
			cover_picture: green,
			cover_key: before.cover_key,
			cover_at: before.cover_at
		});
		// A volume's choice is found by any of its entries, and held once.
		expect(kept.coverParts(seriesId).map((p) => p.n)).toEqual([1, 2, 3]);
		expect(kept.coverHolder(a.entries[1])).toBe(kept.coverHolder(a.entries[0]));
		expect(Object.keys(kept.ownChoices(seriesId))).toHaveLength(2);
		const [out] = books.takeOutVolumes(seriesId, ['s' + a.dir.split('/s').at(-1) + '/book.epub']);
		expect(choice(out).picture).toBe(red);
		expect(Object.keys(kept.ownChoices(out))).toEqual([]);
	});
});

describe('a show of seasons', () => {
	const season = () => series('anime', 0, { cover_url: '' });
	it('keeps its picture through a merge, gives each back at UNGROUP, and its name with it when season 1 leaves', async () => {
		const [a, b, c] = [season(), season(), season()];
		// Pictures no other case has: these are told by who names them.
		const own = await bring(a.id, await bands(250, 290, [RED]));
		const theirs = await bring(b.id, await bands(260, 290, [GREEN]));
		await choose(a.id, picked(own));
		await choose(b.id, picked(theirs));
		const show = books.mergeSeasons({ seriesIds: [a.id, b.id, c.id] });
		const id = (show as unknown as { seriesId: number }).seriesId ?? a.id;
		expect(choice(id).picture).toBe(own);
		// The absorbed row's placeholder names nothing; its journal does.
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM series WHERE cover_picture = ?`).get(theirs)
		).toEqual({
			n: 0
		});
		const { namedPictures } = await import('$lib/server/backup');
		expect(namedPictures(db).has(theirs)).toBe(true);
		const shows = await bring(id, await bands(270, 290, [BLUE]));
		await choose(id, picked(shows));
		expect(await tile(id)).toBe('blue');
		books.takeOutSeason(id, 1);
		const next = db
			.prepare(`SELECT id FROM series WHERE cover_picture = ? AND reserve_at IS NULL`)
			.all(shows) as { id: number }[];
		expect(next).toEqual([{ id: b.id }]);
		expect(choice(a.id).picture).toBe(own);
		// The show's file stays under the first season's id, made from the show's
		// choice: a pass makes the first season's own again, and the show's under
		// the next season's id.
		await covers.refreshCovers({ ids: [a.id, b.id], remote: false });
		expect(await tile(a.id)).toBe('red');
		expect(await tile(b.id)).toBe('blue');
		books.ungroupSeasons(b.id);
		expect(choice(b.id).picture).toBe(theirs);
		await covers.refreshCovers({ ids: [b.id], remote: false });
		expect(await tile(b.id)).toBe('green');
	});
});

describe('who takes a kept picture away', () => {
	const WEEK = kept.UNNAMED_MS;
	const age = (name: string, by: number) => {
		for (const f of [
			join(AREA, '.unnamed', name),
			...readdirSync(join(AREA, '.brought'))
				.filter((n) => n.endsWith(name))
				.map((n) => join(AREA, '.brought', n))
		])
			if (existsSync(f)) utimesSync(f, new Date(Date.now() - by), new Date(Date.now() - by));
	};
	it('the sweep alone, and only one nothing has named for a week', async () => {
		const s = series();
		const name = await bring(s.id, await bands(210, 290, [RED, BLUE]));
		await choose(s.id, picked(name));
		await choose(s.id, AUTOMATIC);
		expect(kept.hasPicture(name)).toBe(true);
		expect(kept.sweepPictures()).not.toContain(name);
		// Six days on, it is still there for its UNDO.
		age(name, WEEK - 60_000);
		expect(kept.sweepPictures()).not.toContain(name);
		age(name, WEEK + 60_000);
		expect(kept.sweepPictures()).toContain(name);
		expect(kept.hasPicture(name)).toBe(false);
	});
	it('waits the week for one no UNDO could want too: its series was deleted', async () => {
		const s = series();
		const name = await bring(s.id, await bands(215, 290, [GREEN, BLUE]));
		await choose(s.id, picked(name));
		rmSync(join(AREA, '.brought'), { recursive: true });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(s.id);
		kept.sweepPictures();
		expect(kept.sweepPictures()).not.toContain(name);
		mkdirSync(join(AREA, '.brought'));
		age(name, WEEK + 60_000);
		expect(kept.sweepPictures()).toContain(name);
	});
	it('counts the week from when it was last replaced, not from when it was brought', async () => {
		const s = series();
		const name = await bring(s.id, await bands(220, 290, [RED, GREEN]));
		kept.sweepPictures();
		age(name, WEEK + 60_000);
		// Chosen and replaced since, with no sweep between.
		await choose(s.id, picked(name));
		const undo = await choose(s.id, AUTOMATIC);
		expect(kept.sweepPictures()).not.toContain(name);
		expect(undoSave(undo, false)).toMatchObject({ back: ['cover'] });
	});
	it('leaves what any row names, and everything while a library file can be undone', async () => {
		const s = series('doujin', 2);
		const [a, b] = [
			await bring(s.id, await bands(230, 290, [RED])),
			await bring(s.id, await bands(240, 290, [RED]))
		];
		await choose(s.id, picked(a), s.entries[1]);
		kept.sweepPictures();
		age(a, 9 * WEEK);
		age(b, 9 * WEEK);
		mkdirSync(process.env.IMPORT_DIR!, { recursive: true });
		const undo = join(process.env.IMPORT_DIR!, 'undo-1.sqlite');
		writeFileSync(undo, '');
		expect(kept.sweepPictures()).toEqual([]);
		rmSync(undo);
		kept.sweepPictures();
		expect([kept.hasPicture(a), kept.hasPicture(b)]).toEqual([true, false]);
	});
});

describe('one it has', () => {
	const options = async (id: number, of?: number) =>
		(
			(await answer(
				call(pick.GET as never, { id }, { way: 'has', ...(of ? { of } : {}) })
			)) as never as { options: { key: string; from: string; now: boolean }[] }
		).options;
	it('lists what the series really has, asking no site until a cell does', async () => {
		const s = series('manga', 2, { cover_url: 'https://pics.example/has.png' });
		await covers.refreshSeriesCover(s.id);
		expect((await options(s.id)).map((o) => [o.key, o.now])).toEqual([
			['source', false],
			['first', true]
		]);
		expect(asked).toEqual([]);
		sites['https://pics.example/has.png'] = sends(WIDE);
		const cell = await call(has.GET as never, { id: s.id, key: 'source' });
		expect(await hue(Buffer.from(await cell.arrayBuffer()))).toBe('green');
		sites['https://pics.example/has.png'] = sends(Buffer.from('<svg xmlns="x"/>'), 'image/svg+xml');
		expect(await refusal(call(has.GET as never, { id: s.id, key: 'source' }))).toBe(404);
		expect(await refusal(call(has.GET as never, { id: s.id, key: 'epub-1' }))).toBe(404);
	});
	it('keeps the one picked, so a site that moves its cover takes nothing', async () => {
		const s = series('manga', 1, { cover_url: 'https://pics.example/move.png' });
		sites['https://pics.example/move.png'] = sends(await plain(GREEN));
		const a = await answer(
			call(pick.POST as never, { id: s.id }, { way: 'has' }, JSON.stringify({ key: 'source' }))
		);
		await choose(s.id, picked((a.picture as { name: string }).name));
		expect(choice(s.id).from).toBe('source');
		sites = {};
		rmSync(process.env.COVER_DIR!, { recursive: true });
		await covers.refreshCovers({ ids: [s.id], remote: true });
		expect(await tile(s.id)).toBe('green');
	});
	it('gives a series of books each book’s, and a book its own alone', async () => {
		const s = series('doujin', 2);
		expect((await options(s.id)).map((o) => o.from)).toEqual(['first:BOOK 1', 'first:BOOK 2']);
		expect((await options(s.id, s.entries[1])).map((o) => o.from)).toEqual(['first:BOOK 2']);
	});
});

describe('a page', () => {
	it('lists the chapters by name and one chapter’s pages, no edition’s among them', async () => {
		const s = series('manga', 3);
		db.prepare(`UPDATE entries SET shadowed = 1 WHERE id = ?`).run(s.entries[1]);
		const got = (await answer(
			call(pick.GET as never, { id: s.id }, { way: 'page', entry: s.entries[2] })
		)) as Record<string, unknown>;
		expect(got).toMatchObject({ entry: s.entries[2], pages: 3 });
		expect((got.chapters as { id: number }[]).map((c) => c.id)).toEqual([
			s.entries[0],
			s.entries[2]
		]);
	});
});
