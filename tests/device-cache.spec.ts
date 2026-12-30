import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The device cache's own writes and drops (src/lib/cache/device.ts;
 * doc/OFFLINE.md, "Novels are kept whole", "How an entry is cached", "Anime's
 * episodes are a bucket of their own"), against a stand-in for the browser's
 * Cache Storage and a `fetch` that answers as the workstation does.
 */

/** Cache Storage as the browser keeps it: by URL, the body read whole when put. */
class FakeCache {
	readonly urls = new Map<string, Response>();
	async keys() {
		return [...this.urls.keys()].map((u) => new Request(u));
	}
	async put(url: string, res: Response) {
		const body = await res.arrayBuffer();
		this.urls.set(
			new URL(url, 'http://localhost').href,
			new Response(body, { status: res.status, headers: res.headers })
		);
	}
	async delete(req: Request | string) {
		return this.urls.delete(
			typeof req === 'string' ? new URL(req, 'http://localhost').href : req.url
		);
	}
	async match(req: Request | string) {
		return this.urls
			.get(typeof req === 'string' ? new URL(req, 'http://localhost').href : req.url)
			?.clone();
	}
	/** Path and query of everything kept, sorted. */
	held() {
		return [...this.urls.keys()].map((u) => new URL(u).pathname + new URL(u).search).sort();
	}
}

const store = new Map<string, FakeCache>();
vi.stubGlobal('caches', {
	has: async (n: string) => store.has(n),
	open: async (n: string) => {
		if (!store.has(n)) store.set(n, new FakeCache());
		return store.get(n)!;
	},
	delete: async (n: string) => store.delete(n)
});

vi.mock('$lib/offline.svelte', () => ({
	CACHE_NAME: 'tsundoku-entries',
	offline: { online: true, refresh: async () => {} }
}));

const device = await import('$lib/cache/device');

const entries = () => store.get('tsundoku-entries') ?? new FakeCache();
const episodes = () => store.get('tsundoku-episodes') ?? new FakeCache();

type Answer = Response | (() => Response);
/** The workstation: an answer per path (and query), and a record of what was asked. */
let answers: Map<string, Answer>;
let asked: { url: string; range: string | null }[];
beforeEach(() => {
	store.clear();
	answers = new Map();
	asked = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const range = new Headers(init?.headers).get('range');
			asked.push({ url, range });
			const a = answers.get(range ? `${url} ${range}` : url) ?? answers.get(url);
			if (!a) return new Response('not found', { status: 404 });
			return typeof a === 'function' ? a() : a.clone();
		})
	);
});

const page = (html = '<!doctype html><p>reader</p>') =>
	new Response(html, { headers: { 'content-type': 'text/html' } });
const data = (body: unknown) =>
	new Response(`${JSON.stringify(body)}\n`, { headers: { 'content-type': 'application/json' } });
const READER_DATA = { type: 'data', nodes: [null, { type: 'data', data: [] }] };
/** A reader's `__data.json`, as SvelteKit answers every one: `private, no-store`, reveal or not. */
const readerData = (body: unknown = READER_DATA) =>
	new Response(`${JSON.stringify(body)}\n`, {
		headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' }
	});
/** A `fetch` that followed a redirect: another page's 200, `redirected` set. */
const redirected = () => {
	const res = page('<!doctype html><p>sign in</p>');
	Object.defineProperty(res, 'redirected', { value: true });
	return res;
};
/** The reader's own page and data for [id], as a signed-in workstation answers them. */
function reader(id: number) {
	answers.set(`/read/${id}`, page());
	answers.set(`/read/${id}/__data.json`, readerData());
}

const bookUrl = (series: number, v: string, f?: string) =>
	`/api/series/${series}/epub?v=${v}${f ? `&f=${encodeURIComponent(f)}` : ''}`;
const bytes = (n: number) => new Uint8Array(n).fill(7);

async function keepBook(series: number, entryIds: number[], v: string, f?: string, size = 100) {
	for (const id of entryIds) reader(id);
	await device.cacheBook(
		{
			seriesId: series,
			entryIds,
			openEntryId: entryIds[0],
			url: bookUrl(series, v, f),
			bytes: bytes(size),
			version: v
		},
		{}
	);
}

describe('a novel, kept as books', () => {
	it('lets a book go whole when one of its entries goes, and leaves the other file’s book', async () => {
		await keepBook(1, [11, 12], 'a', 'one.epub', 100);
		await keepBook(1, [13, 14], 'a', 'two.epub', 200);
		expect(entries().held()).toContain('/api/series/1/epub?v=a&f=one.epub');
		await device.dropEntry(12);
		const held = entries().held();
		expect(held.filter((p) => p.startsWith('/api/series/1/epub'))).toEqual([
			'/api/series/1/epub?v=a&f=two.epub'
		]);
		expect(held.filter((p) => p.startsWith('/__cache/'))).toEqual([
			'/__cache/series/1/entries/13',
			'/__cache/series/1/entries/14'
		]);
		expect(held).not.toContain('/read/11');
		// The open entry's reader, its data included, for the book that stays.
		expect(held).toContain('/read/13');
		expect(held).toContain('/read/13/__data.json');
	});

	it('REMOVE CACHE frees the EPUB, not only the markers', async () => {
		await keepBook(2, [21, 22, 23], 'a');
		expect(entries().held()).toContain('/api/series/2/epub?v=a');
		await device.dropMany([23]);
		expect(entries().held()).toEqual([]);
	});

	it('a new version replaces the older copy and the markers that named it', async () => {
		await keepBook(3, [31, 32, 33], 'old');
		// The same entries, a new version of the file.
		await keepBook(3, [31, 32, 33], 'mid');
		expect(
			entries()
				.held()
				.filter((p) => p.startsWith('/api/series/3/epub'))
		).toEqual(['/api/series/3/epub?v=mid']);
		// Then one entry fewer.
		await keepBook(3, [31, 32], 'new');
		const held = entries().held();
		expect(held.filter((p) => p.startsWith('/api/series/3/epub'))).toEqual([
			'/api/series/3/epub?v=new'
		]);
		expect(held.filter((p) => p.startsWith('/__cache/'))).toEqual([
			'/__cache/series/3/entries/31',
			'/__cache/series/3/entries/32'
		]);
		const kept = await device.listCached();
		expect(kept.map((m) => [m.entryId, m.book, m.bytes])).toEqual([
			[31, '/api/series/3/epub?v=new', 100],
			[32, '/api/series/3/epub?v=new', 0]
		]);
		// Another file of the same series is not an older version of this one.
		await keepBook(3, [34], 'new', 'other.epub');
		expect(entries().held()).toContain('/api/series/3/epub?v=new');
	});

	it('a marker kept before markers named their book takes every EPUB of its series with it', async () => {
		const legacy = (entryId: number, bytes: number) =>
			entries().put(
				`/__cache/series/4/entries/${entryId}`,
				data({ seriesId: 4, entryId, at: 1, bytes, version: 'a', pages: 0 })
			);
		await caches.open('tsundoku-entries');
		await entries().put(bookUrl(4, 'a', 'one.epub'), new Response(bytes(50)));
		await entries().put(bookUrl(4, 'a', 'two.epub'), new Response(bytes(50)));
		await legacy(41, 50);
		await legacy(42, 0);
		await legacy(43, 50);
		// A chapter of the same series, kept as pages, is not a book's.
		await entries().put(
			'/__cache/series/4/entries/44',
			data({ seriesId: 4, entryId: 44, at: 1, bytes: 9, version: 'p', pages: 3 })
		);
		const kept = await device.listCached();
		expect(kept.map((m) => m.book)).toEqual(['series 4', 'series 4', 'series 4', undefined]);
		await device.dropEntry(42);
		expect(entries().held()).toEqual(['/__cache/series/4/entries/44']);
	});

	it('keeps no reader copy that redirected, said redirect, or was rendered while reveal is on', async () => {
		answers.set('/read/51', redirected);
		answers.set('/read/51/__data.json', data({ type: 'redirect', location: '/' }));
		await device.cacheBook(
			{
				seriesId: 5,
				entryIds: [51],
				openEntryId: 51,
				url: bookUrl(5, 'a'),
				bytes: bytes(10),
				version: 'a'
			},
			{}
		);
		let held = entries().held();
		expect(held).not.toContain('/read/51');
		expect(held).not.toContain('/read/51/__data.json');
		// The book itself is the reader's own bytes, and is kept.
		expect(held).toContain('/api/series/5/epub?v=a');
		answers.set('/read/52', new Response('x', { headers: { 'cache-control': 'no-store' } }));
		answers.set(
			'/read/52/__data.json',
			new Response(JSON.stringify(READER_DATA), { headers: { 'cache-control': 'no-store' } })
		);
		await device.cacheBook(
			{
				seriesId: 5,
				entryIds: [52],
				openEntryId: 52,
				url: bookUrl(5, 'b', 'x.epub'),
				bytes: bytes(10),
				version: 'b'
			},
			{}
		);
		held = entries().held();
		expect(held).not.toContain('/read/52');
		expect(held).not.toContain('/read/52/__data.json');
	});
});

describe('a chapter with no pages, beside its series’ books', () => {
	// A folder with no picture, a CBZ with none, a source listing no page: the
	// workstation's manifest is then `pages: []`, and the chapter is kept all
	// the same, as a 0-byte marker with `pages: 0`, the shape of a marker kept
	// before markers named their book.
	const S = 9;
	const manifest = (id: number) => `/api/entries/${id}/pages`;
	const marker = (id: number) => `/__cache/series/${S}/entries/${id}`;
	const epubs = () =>
		entries()
			.held()
			.filter((p) => p.startsWith(`/api/series/${S}/epub`));
	/** The workstation's chapter [id], with no page. */
	function empty(id: number) {
		answers.set(manifest(id), data({ version: 'v1', pages: [] }));
		reader(id);
	}
	/** Two books of the series, each with its entries' markers. */
	async function twoBooks() {
		await keepBook(S, [91, 92], 'a', 'one.epub', 100);
		await keepBook(S, [93], 'a', 'two.epub', 200);
		expect(epubs()).toHaveLength(2);
	}
	/** A marker as a device kept it before markers said they were a chapter's, and its manifest beside it. */
	async function keptBefore(id: number) {
		const cache = await caches.open('tsundoku-entries');
		await cache.put(manifest(id), data({ version: 'v1', pages: [] }));
		await cache.put(`/read/${id}`, page());
		await cache.put(
			marker(id),
			data({ seriesId: S, entryId: id, at: 1, bytes: 0, version: 'v1', pages: 0 })
		);
	}
	const bookOf = async (id: number) =>
		(await device.listCached()).find((m) => m.entryId === id)?.book;

	it('is let go alone: its series’ EPUBs and book markers stay', async () => {
		await twoBooks();
		empty(94);
		expect(await device.cacheEntry(S, 94)).toBe(true);
		expect(entries().held()).toEqual(
			expect.arrayContaining([marker(94), manifest(94), '/read/94', '/read/94/__data.json'])
		);
		expect(await bookOf(94)).toBeUndefined();
		await device.dropEntry(94);
		const held = entries().held();
		expect(epubs()).toHaveLength(2);
		expect(held.filter((p) => p.startsWith('/__cache/'))).toEqual([
			marker(91),
			marker(92),
			marker(93)
		]);
		for (const p of [marker(94), manifest(94), '/read/94', '/read/94/__data.json'])
			expect(held).not.toContain(p);
	});

	it('REMOVE CACHE lets it go alone too', async () => {
		await twoBooks();
		empty(94);
		expect(await device.cacheEntry(S, 94)).toBe(true);
		await device.dropMany([94]);
		expect(epubs()).toHaveLength(2);
		expect(entries().held()).not.toContain(marker(94));
		expect(entries().held()).toContain(marker(91));
	});

	it('a marker a device kept before markers said so is told by the manifest kept beside it', async () => {
		await twoBooks();
		await keptBefore(95);
		expect(await bookOf(95)).toBeUndefined();
		await device.dropEntry(95);
		expect(epubs()).toHaveLength(2);
		const held = entries().held();
		for (const p of [marker(95), manifest(95), '/read/95']) expect(held).not.toContain(p);
		expect(held).toContain(marker(93));
	});

	it('an old book’s marker, with no manifest, still takes every EPUB of its series, and leaves the chapter', async () => {
		await caches.open('tsundoku-entries');
		await entries().put(bookUrl(S, 'a', 'one.epub'), new Response(bytes(50)));
		await entries().put(bookUrl(S, 'a', 'two.epub'), new Response(bytes(50)));
		for (const id of [96, 97])
			await entries().put(
				marker(id),
				data({ seriesId: S, entryId: id, at: 1, bytes: 50, version: 'a', pages: 0 })
			);
		await keptBefore(95);
		expect(await bookOf(96)).toBe(`series ${S}`);
		await device.dropEntry(96);
		expect(entries().held()).toEqual([manifest(95), '/read/95', marker(95)].sort());
	});

	it('one kept as a chapter is a chapter’s even when its manifest is gone', async () => {
		await twoBooks();
		empty(94);
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		// Another pass lets it go just before its marker is put: the marker
		// then stands with no manifest beside it.
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			if (String(url) === marker(94)) await device.dropEntry(94);
			return put(url, res);
		});
		expect(await device.cacheEntry(S, 94)).toBe(true);
		vi.restoreAllMocks();
		expect(entries().held()).toContain(marker(94));
		expect(entries().held()).not.toContain(manifest(94));
		expect(await bookOf(94)).toBeUndefined();
		await device.dropEntry(94);
		expect(epubs()).toHaveLength(2);
		expect(entries().held()).toContain(marker(91));
	});

	it('a marker whose body is not an object is a chapter’s, never a throw', async () => {
		await twoBooks();
		// What some specs put by hand as a marker: nothing in the app writes these.
		for (const [id, body] of [
			[81, '1'],
			[82, '{}'],
			[83, 'null']
		] as const)
			await entries().put(marker(id), new Response(body));
		const kept = await device.listCached();
		expect(kept.filter((m) => m?.book === undefined)).toHaveLength(3);
		await device.dropEntry(91);
		expect(epubs()).toEqual([bookUrl(S, 'a', 'two.epub')]);
		expect(entries().held()).toContain(marker(83));
	});
});

describe('a drop of many entries', () => {
	/** A chapter [id] of [series] kept as `cacheEntry` keeps one: its pages, manifest, copies and marker. */
	async function keptChapter(series: number, id: number, at = 0, size = 4) {
		const cache = await caches.open('tsundoku-entries');
		await cache.put(`/api/entries/${id}/pages/0?v=v1`, new Response(bytes(4)));
		await cache.put(`/api/entries/${id}/pages`, data({ version: 'v1', pages: [{}] }));
		await cache.put(`/read/${id}`, page());
		await cache.put(
			`/__cache/series/${series}/entries/${id}`,
			data({
				seriesId: series,
				entryId: id,
				at,
				bytes: size,
				version: 'v1',
				pages: 1,
				chapter: true
			})
		);
	}
	/** Who reads the entries bucket: its keys, and each marker matched, by path. */
	function reads(cache: Cache) {
		const keys = vi.spyOn(cache, 'keys');
		const match = vi.spyOn(cache, 'match');
		return {
			keys: () => keys.mock.calls.length,
			markers: () => {
				const count = new Map<string, number>();
				for (const [req] of match.mock.calls) {
					const path = new URL(
						typeof req === 'string' ? req : (req as Request).url,
						'http://localhost'
					).pathname;
					if (path.startsWith('/__cache/series/')) count.set(path, (count.get(path) ?? 0) + 1);
				}
				return count;
			}
		};
	}

	it('leaves exactly what letting each go in turn leaves', async () => {
		/** A chapter, a book of two entries, an old book's marker in another series, and an entry in no batch. */
		async function bucket() {
			store.clear();
			await keptChapter(1, 101);
			await keepBook(2, [201, 202], 'a');
			await caches.open('tsundoku-entries');
			await entries().put(bookUrl(3, 'a', 'one.epub'), new Response(bytes(50)));
			await entries().put(
				'/__cache/series/3/entries/301',
				data({ seriesId: 3, entryId: 301, at: 1, bytes: 50, version: 'a', pages: 0 })
			);
			await keptChapter(1, 102);
		}
		// The second entry of the book is taken by the first; 999 was never kept.
		const batch = [101, 201, 202, 301, 999];
		await bucket();
		for (const id of batch) await device.dropEntry(id);
		const oneByOne = entries().held();
		await bucket();
		await device.dropMany(batch);
		expect(entries().held()).toEqual(oneByOne);
		expect(oneByOne).toEqual([
			'/__cache/series/1/entries/102',
			'/api/entries/102/pages',
			'/api/entries/102/pages/0?v=v1',
			'/read/102'
		]);
	});

	it('REMOVE CACHE reads the bucket’s keys once, and each marker once', async () => {
		const N = 6;
		for (let id = 1; id <= N; id++) await keptChapter(1, 110 + id);
		const read = reads(await caches.open('tsundoku-entries'));
		await device.dropMany([111, 112, 113]);
		expect(read.keys()).toBe(1);
		const markers = read.markers();
		expect(markers.size).toBe(N);
		expect([...markers.values()].every((n) => n === 1)).toBe(true);
		expect(
			entries()
				.held()
				.filter((p) => p.startsWith('/__cache/'))
		).toEqual([
			'/__cache/series/1/entries/114',
			'/__cache/series/1/entries/115',
			'/__cache/series/1/entries/116'
		]);
	});

	it('the reader’s keep pass reads the bucket twice, before and after it keeps, and lets go what the budget says', async () => {
		const { BUDGET_BYTES } = await import('$lib/cache/policy');
		const refs = [121, 122, 123, 124, 125].map((id, position) => ({
			id,
			position,
			readAt: null,
			available: true
		}));
		// Two chapters of this series behind the one opened, kept from before.
		await keptChapter(1, 121);
		await keptChapter(1, 122);
		// Another series' chapters, a few bytes under the budget all together: only
		// the chapters this pass keeps put the bucket over it.
		const third = Math.floor(BUDGET_BYTES / 3);
		await keptChapter(2, 201, 1, third);
		await keptChapter(2, 202, 2, third);
		await keptChapter(2, 203, 3, BUDGET_BYTES - 2 * third - 10);
		for (const id of [123, 124, 125]) {
			answers.set(`/api/entries/${id}/pages`, data({ version: 'v1', pages: [{}, {}] }));
			for (const n of [0, 1])
				answers.set(`/api/entries/${id}/pages/${n}?v=v1`, new Response(bytes(4)));
			reader(id);
		}
		const read = reads(await caches.open('tsundoku-entries'));
		await device.keepAhead(1, refs, 123, {});
		expect(
			entries()
				.held()
				.filter((p) => p.startsWith('/__cache/'))
		).toEqual([
			'/__cache/series/1/entries/123',
			'/__cache/series/1/entries/124',
			'/__cache/series/1/entries/125',
			'/__cache/series/2/entries/202',
			'/__cache/series/2/entries/203'
		]);
		expect(read.keys()).toBe(2);
		// Another series' markers are read by the two reads alone (a chapter's
		// keep reads its own marker, never another's).
		const markers = read.markers();
		for (const id of [201, 202, 203])
			expect(markers.get(`/__cache/series/2/entries/${id}`)).toBe(2);
	});
});

describe('an episode kept on the device', () => {
	const SRC = '/api/anime/file/61';
	const ASKED = `${SRC}?fresh=1`;
	/** The workstation's file, its version, and whether it says its length. */
	function workstation(body: Uint8Array, etag: string, length = true) {
		answers.set(
			'/api/anime/episode/61/videos',
			data({
				servers: [
					{
						name: 'DOWNLOADED',
						qualities: [{ src: SRC, subtitles: [{ src: `${SRC}/subtitle/0` }] }]
					}
				]
			})
		);
		answers.set(`${SRC}/subtitle/0`, new Response('WEBVTT'));
		reader(61);
		answers.set(ASKED, () => {
			// A stream, as the file route sends it: no length unless it says one.
			const stream = new ReadableStream<Uint8Array>({
				start(c) {
					c.enqueue(body.slice(0, 3));
					c.enqueue(body.slice(3));
					c.close();
				}
			});
			const headers: Record<string, string> = { etag, 'content-type': 'video/x-matroska' };
			if (length) headers['content-length'] = String(body.length);
			return new Response(stream, { headers });
		});
		answers.set(
			`${ASKED} bytes=0-0`,
			() =>
				new Response(body.slice(0, 1), {
					status: 206,
					headers: { etag, 'content-range': `bytes 0-0/${body.length}` }
				})
		);
	}
	const marker = async () =>
		(await (await episodes().match('/__cache/episodes/6/61'))!.json()) as {
			bytes: number;
			version?: string;
		};
	const fileAsks = () => asked.filter((a) => a.url === ASKED && a.range === null).length;

	it('is weighed by what was stored when the answer says no length', async () => {
		workstation(bytes(1234), '"a"', false);
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(await marker()).toMatchObject({ bytes: 1234, version: '"a"' });
		expect((await (await episodes().match(SRC))!.arrayBuffer()).byteLength).toBe(1234);
	});

	it('is fetched again when the workstation’s file changed, and not when it is the same', async () => {
		workstation(bytes(10), '"a"');
		await device.cacheEpisode(6, 61);
		expect(fileAsks()).toBe(1);
		// The same file: one byte asked, nothing fetched again.
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(fileAsks()).toBe(1);
		expect(asked.filter((a) => a.range === 'bytes=0-0')).toHaveLength(1);
		// Downloaded again on the workstation, the same size.
		workstation(bytes(10).fill(9), '"b"');
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(fileAsks()).toBe(2);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"b"' });
		expect(new Uint8Array(await (await episodes().match(SRC))!.arrayBuffer())[0]).toBe(9);
	});

	it('a marker kept before episodes had a version is kept again once', async () => {
		workstation(bytes(10), '"a"');
		await caches.open('tsundoku-episodes');
		await episodes().put(
			'/__cache/episodes/6/61',
			data({ seriesId: 6, entryId: 61, at: 1, bytes: 0, subtitles: 0 })
		);
		await device.cacheEpisode(6, 61);
		expect(fileAsks()).toBe(1);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"a"' });
	});

	/** A marker as a device kept it before episodes had a version: [bytes] was the answer's length. */
	async function keptBeforeVersions(bytes: number) {
		await caches.open('tsundoku-episodes');
		await episodes().put(
			'/__cache/episodes/6/61',
			data({ seriesId: 6, entryId: 61, at: 1, bytes, subtitles: 0 })
		);
	}
	const probes = () => asked.filter((a) => a.url === ASKED && a.range === 'bytes=0-0').length;

	/** An episode kept whole before episodes had a version: its file, its answer, its page and its marker. */
	async function keptWholeBeforeVersions() {
		const cache = await caches.open('tsundoku-episodes');
		await cache.put(SRC, new Response(bytes(10)));
		await cache.put(
			'/api/anime/episode/61/videos',
			data({ servers: [{ name: 'DOWNLOADED', qualities: [{ src: SRC, subtitles: [] }] }] })
		);
		await cache.put('/read/61', page());
		await keptBeforeVersions(10);
	}

	it('a marker kept before episodes had a version, at the size the workstation’s file still has, is kept as it is', async () => {
		workstation(bytes(10), '"a"');
		await keptWholeBeforeVersions();
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(probes()).toBe(1);
		expect(fileAsks()).toBe(0);
		// The probe's version is written on it, and nothing else of it changes:
		// nothing was fetched, so it keeps its place in the budget's queue.
		expect(await marker()).toEqual({
			seriesId: 6,
			entryId: 61,
			at: 1,
			bytes: 10,
			subtitles: 0,
			version: '"a"'
		});
	});

	it('a marker kept before episodes had a version, at another size, is fetched again', async () => {
		workstation(bytes(10), '"a"');
		await keptBeforeVersions(9);
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(fileAsks()).toBe(1);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"a"' });
	});

	it('a marker kept before episodes had a version, kept as it is, is fetched again once its file changes', async () => {
		workstation(bytes(10), '"a"');
		await keptWholeBeforeVersions();
		await device.cacheEpisode(6, 61);
		expect(fileAsks()).toBe(0);
		// Downloaded again on the workstation, the same size.
		workstation(bytes(10).fill(9), '"b"');
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(fileAsks()).toBe(1);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"b"' });
	});

	it('a marker kept before episodes had a version, let go by REMOVE CACHE while its probe is out, stays let go', async () => {
		workstation(bytes(10), '"a"');
		await keptWholeBeforeVersions();
		// REMOVE CACHE (the series screen, or another tab) lands while the
		// one-byte probe is asked.
		const answer = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === ASKED && new Headers(init?.headers).get('range') === 'bytes=0-0' && !dropped) {
					dropped = true;
					await device.dropMany([61]);
				}
				return answer(url, init);
			})
		);
		await device.cacheEpisode(6, 61);
		expect(dropped).toBe(true);
		expect(fileAsks()).toBe(0);
		// The drop stands: no marker put back alone, with no file to play.
		expect(episodes().held()).toEqual([]);
		expect((await device.listCachedEpisodes()).map((m) => m.entryId)).not.toContain(61);
		// The next pass keeps it whole.
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(fileAsks()).toBe(1);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"a"' });
		expect(episodes().held()).toContain(SRC);
	});

	it('a marker kept before episodes had a version, kept again by another pass while its probe is out, keeps that pass’s marker', async () => {
		workstation(bytes(10), '"a"');
		await keptWholeBeforeVersions();
		// Another tab's pass keeps the episode whole, with a version of its
		// own, while this one's probe is asked.
		const theirs = { seriesId: 6, entryId: 61, at: 5, bytes: 10, subtitles: 0, version: '"z"' };
		const answer = fetch;
		let kept = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === ASKED && new Headers(init?.headers).get('range') === 'bytes=0-0' && !kept) {
					kept = true;
					await episodes().put('/__cache/episodes/6/61', data(theirs));
				}
				return answer(url, init);
			})
		);
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(kept).toBe(true);
		expect(fileAsks()).toBe(0);
		expect(await marker()).toEqual(theirs);
	});

	it('a marker kept before episodes had a version, whose file is not kept, is fetched again whole rather than given a version', async () => {
		workstation(bytes(10), '"a"');
		await keptBeforeVersions(10);
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		expect(probes()).toBe(1);
		expect(fileAsks()).toBe(1);
		expect(await marker()).toMatchObject({ bytes: 10, version: '"a"' });
		expect(episodes().held()).toContain(SRC);
	});

	it('keeps no player page that redirected or said redirect', async () => {
		workstation(bytes(10), '"a"');
		answers.set('/read/61', redirected);
		answers.set('/read/61/__data.json', data({ type: 'redirect', location: '/' }));
		expect(await device.cacheEpisode(6, 61)).toBe(true);
		const held = episodes().held();
		expect(held).toContain(SRC);
		expect(held).not.toContain('/read/61');
		expect(held).not.toContain('/read/61/__data.json');
	});

	it('goes whole: file, subtitles, its answer, its page and its marker', async () => {
		workstation(bytes(10), '"a"');
		await device.cacheEpisode(6, 61);
		expect(episodes().held()).toEqual(
			[
				'/__cache/episodes/6/61',
				SRC,
				`${SRC}/subtitle/0`,
				'/api/anime/episode/61/videos',
				'/read/61',
				'/read/61/__data.json'
			].sort()
		);
		await device.dropMany([61]);
		expect(episodes().held()).toEqual([]);
	});
});

describe('nothing is kept for a hidden series, while reveal is on, or incognito', () => {
	const REFUSED = [{ hidden: true }, { reveal: true }, { incognito: true }];
	const ENTRY_REFS = [
		{ id: 71, position: 0, readAt: null, available: true },
		{ id: 72, position: 1, readAt: null, available: true }
	];
	/** A chapter the workstation would hand over whole, and an episode downloaded on it. */
	function workstation() {
		for (const id of [71, 72]) {
			answers.set(`/api/entries/${id}/pages`, data({ version: 'v1', pages: [{}] }));
			answers.set(`/api/entries/${id}/pages/0?v=v1`, new Response(bytes(4)));
			reader(id);
		}
		answers.set(
			'/api/anime/episode/72/videos',
			data({
				servers: [{ name: 'DOWNLOADED', qualities: [{ src: '/api/anime/file/72', subtitles: [] }] }]
			})
		);
		answers.set(
			'/api/anime/file/72?fresh=1',
			() => new Response(bytes(8), { headers: { etag: '"e"' } })
		);
	}
	const keeps = {
		'the reader’s keep pass (entries)': (f: object) => device.keepAhead(7, ENTRY_REFS, 71, f),
		'a book (entries)': (f: object) =>
			device.cacheBook(
				{
					seriesId: 7,
					entryIds: [71],
					openEntryId: 71,
					url: bookUrl(7, 'a'),
					bytes: bytes(9),
					version: 'a'
				},
				f
			),
		'↓ CACHE of chapters (entries)': (f: object) => device.cacheMany(7, [71, 72], false, f),
		'↓ CACHE of episodes (episodes)': (f: object) => device.cacheMany(7, [72], true, f),
		'the player’s keep pass (episodes)': (f: object) =>
			device.keepEpisodesAhead(7, ENTRY_REFS, 71, f)
	};

	for (const [name, keep] of Object.entries(keeps)) {
		it(`${name}: asks nothing and puts nothing`, async () => {
			workstation();
			for (const facts of REFUSED) await keep(facts);
			expect(asked).toEqual([]);
			expect([...store.keys()]).toEqual([]);
			// The same keep with nothing to refuse does fill its bucket.
			await keep({ hidden: false, reveal: false, incognito: false });
			expect(asked.length).toBeGreaterThan(0);
			expect([...store.values()].some((c) => c.held().length > 0)).toBe(true);
		});
	}
});

describe('each bucket’s own “already kept”', () => {
	it('an entry: its marker at the manifest’s version, or naming this very book', async () => {
		const { kept } = await import('$lib/cache/buckets/entries');
		const chapter = { seriesId: 1, entryId: 2, at: 0, bytes: 0, version: 'v1', pages: 3 };
		expect(kept(null, { version: 'v1' })).toBe(false);
		expect(kept(chapter, { version: 'v1' })).toBe(true);
		expect(kept(chapter, { version: 'v2' })).toBe(false);
		const ofBook = { ...chapter, pages: 0, book: '/api/series/1/epub?v=a' };
		expect(kept(ofBook, { book: '/api/series/1/epub?v=a' })).toBe(true);
		expect(kept(ofBook, { book: '/api/series/1/epub?v=b' })).toBe(false);
		// A marker from before markers named their book is written again.
		expect(kept(chapter, { book: '/api/series/1/epub?v=a' })).toBe(false);
	});

	it('an episode: its marker, and the workstation’s file the same one', async () => {
		const { kept } = await import('$lib/cache/buckets/episodes');
		const m = { seriesId: 1, entryId: 2, at: 0, bytes: 0, subtitles: 0, version: '"a"' };
		expect(kept(null, '"a"')).toBe(false);
		expect(kept(m, '"a"')).toBe(true);
		expect(kept(m, '"b"')).toBe(false);
		// Nobody answered the probe: what is kept stays.
		expect(kept(m, null)).toBe(true);
		// Kept before episodes had a version: not kept by `kept` alone.
		expect(kept({ ...m, version: undefined }, '"a"')).toBe(false);
	});

	it('an episode kept before episodes had a version: the probe’s version, when its size is the size kept', async () => {
		const { adoptable } = await import('$lib/cache/buckets/episodes');
		const old = { seriesId: 1, entryId: 2, at: 0, bytes: 10, subtitles: 0 };
		expect(adoptable(old, { version: '"a"', size: 10 })).toBe('"a"');
		expect(adoptable(old, { version: '"a"', size: 9 })).toBeNull();
		// The probe said no size, or no version.
		expect(adoptable(old, { version: '"a"', size: null })).toBeNull();
		expect(adoptable(old, { version: null, size: 10 })).toBeNull();
		// A marker with a version is `kept`'s alone.
		expect(adoptable({ ...old, version: '"z"' }, { version: '"a"', size: 10 })).toBeNull();
		// Kept with no size (an answer with no length, through a proxy): never
		// taken for an empty file, whatever a probe says.
		expect(adoptable({ ...old, bytes: 0 }, { version: '"a"', size: 0 })).toBeNull();
	});

	it('a screen: a copy under its path, whatever its query, never creating the bucket', async () => {
		const { kept, SCREENS } = await import('$lib/cache/buckets/screens');
		expect(await kept('/series/1')).toBe(false);
		expect(store.has(SCREENS)).toBe(false);
		const screens = new FakeCache();
		store.set(SCREENS, screens);
		await screens.put('/series/1', page());
		const match = screens.match.bind(screens);
		// Cache Storage's `ignoreSearch`, which the stand-in leaves out.
		screens.match = async (req: Request | string, o?: { ignoreSearch?: boolean }) =>
			match(o?.ignoreSearch ? new URL(String(req), 'http://localhost').pathname : req);
		expect(await kept('/series/1?tab=2')).toBe(true);
		expect(await kept('/series/2')).toBe(false);
	});
});

describe('what the service worker may keep of a screen', () => {
	it('an ok answer of this origin, never one marked no-store', async () => {
		const { storable } = await import('$lib/cache/buckets/screens');
		const basic = (init: ResponseInit = {}) => {
			const res = new Response('<!doctype html>', init);
			Object.defineProperty(res, 'type', { value: 'basic' });
			return res;
		};
		expect(storable(basic())).toBe(true);
		expect(storable(basic({ status: 500 }))).toBe(false);
		expect(storable(basic({ headers: { 'cache-control': 'private, no-store' } }))).toBe(false);
		// Not of this origin (a constructed answer is `default`, a fetched one `cors` or `opaque`).
		expect(storable(new Response('x'))).toBe(false);
	});
});

describe('a reader copy kept before migration 83', () => {
	/** The reader's data, devalue's way: `ocr` an object of indexes into the node's `data`. */
	const shaped = (ocr: 'old' | 'new') =>
		JSON.stringify({
			type: 'data',
			nodes: [
				null,
				{
					type: 'data',
					data:
						ocr === 'old'
							? [{ ocr: 1 }, { japanese: 2, done: 3, total: 4 }, true, 1, 2]
							: [{ ocr: 1 }, { pack: 2, done: 3, total: 4 }, 'ja', 1, 2]
				}
			]
		}) + '\n';
	const shapedPage = (ocr: 'old' | 'new') =>
		page(
			`<!doctype html><script>data:{ocr:{${ocr === 'old' ? 'japanese:true' : 'pack:"ja"'},done:1,total:2}}</script>`
		);
	/** A chapter kept with its reader copy in either shape, its pages and marker beside it. */
	async function keptChapter(id: number, ocr: 'old' | 'new') {
		const cache = await caches.open('tsundoku-entries');
		await cache.put(`/read/${id}`, shapedPage(ocr));
		await cache.put(
			`/read/${id}/__data.json`,
			new Response(shaped(ocr), { headers: { 'content-type': 'application/json' } })
		);
		await cache.put(`/api/entries/${id}/pages/0?v=a`, new Response(bytes(4)));
		await cache.put(`/__cache/series/1/entries/${id}`, new Response('{}'));
	}
	/** The workstation answering today's shape for [id]. */
	function today(id: number) {
		answers.set(`/read/${id}`, () => shapedPage('new'));
		answers.set(
			`/read/${id}/__data.json`,
			() =>
				new Response(shaped('new'), {
					headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' }
				})
		);
	}
	const text = async (url: string) => (await (await entries().match(url))?.text()) ?? null;

	it('tells the old shape from today’s, in the data and in the page', async () => {
		const { oldReader } = await import('$lib/cache/buckets/entries');
		expect(oldReader({ data: shaped('old'), page: null })).toBe(true);
		expect(oldReader({ data: null, page: await shapedPage('old').text() })).toBe(true);
		expect(oldReader({ data: shaped('new'), page: await shapedPage('new').text() })).toBe(false);
		// A chapter with no OCR at all says neither.
		expect(oldReader({ data: JSON.stringify(READER_DATA), page: null })).toBe(false);
		expect(oldReader({ data: 'not json', page: null })).toBe(false);
	});

	it('asks for the old copies only, and brings them to today’s shape', async () => {
		await keptChapter(81, 'old');
		await keptChapter(82, 'new');
		today(81);
		today(82);
		expect(await device.refreshOldReaders()).toBe(true);
		expect(asked.map((a) => a.url).sort()).toEqual(['/read/81', '/read/81/__data.json']);
		expect(await text('/read/81/__data.json')).toContain('"pack"');
		expect(await text('/read/81')).toContain('pack:"ja"');
	});

	it('lets go of one the workstation will not give again: its reader copy only', async () => {
		await keptChapter(83, 'old');
		// The chapter deleted since: the page is the load's 404, its data a load error.
		answers.set('/read/83', new Response('gone', { status: 404 }));
		answers.set(
			'/read/83/__data.json',
			data({ type: 'data', nodes: [null, { type: 'error', error: { message: 'Not Found' } }] })
		);
		expect(await device.refreshOldReaders()).toBe(true);
		const held = entries().held();
		expect(held).not.toContain('/read/83');
		expect(held).not.toContain('/read/83/__data.json');
		expect(held).toContain('/api/entries/83/pages/0?v=a');
		expect(held).toContain('/__cache/series/1/entries/83');
	});

	it('stops, keeping what it has, when the workstation does not answer, fails, or reveal is on', async () => {
		await keptChapter(84, 'old');
		// Not answered: `fetch` finds no answer for these, so make it throw.
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new TypeError('offline')))
		);
		expect(await device.refreshOldReaders()).toBe(false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('down', { status: 502 }))
		);
		expect(await device.refreshOldReaders()).toBe(false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('x', { headers: { 'cache-control': 'no-store' } }))
		);
		expect(await device.refreshOldReaders()).toBe(false);
		expect(await text('/read/84/__data.json')).toContain('"japanese"');
		expect(await text('/read/84')).toContain('japanese:true');
	});

	it('asks a few at a time', async () => {
		for (let id = 90; id < 97; id++) {
			await keptChapter(id, 'old');
			today(id);
		}
		let now = 0;
		let most = 0;
		const answer = fetch;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				most = Math.max(most, ++now);
				await new Promise((r) => setTimeout(r, 5));
				now--;
				return answer(url, init);
			})
		);
		expect(await device.refreshOldReaders()).toBe(true);
		expect(most).toBeGreaterThan(1);
		expect(most).toBeLessThanOrEqual(3);
	});

	it('asks nothing when no copy is old, or nothing is kept', async () => {
		expect(await device.refreshOldReaders()).toBe(true);
		await keptChapter(85, 'new');
		expect(await device.refreshOldReaders()).toBe(true);
		expect(asked).toEqual([]);
	});
});

describe('a chapter’s keep pass', () => {
	const SERIES = 1;
	const marker = (id: number) => `/__cache/series/${SERIES}/entries/${id}`;
	/** The workstation's chapter [id] at [version]: a manifest of two pages, both answered. */
	function chapter(id: number, version: string) {
		answers.set(`/api/entries/${id}/pages`, data({ version, pages: [{}, {}] }));
		for (const n of [0, 1])
			answers.set(`/api/entries/${id}/pages/${n}?v=${version}`, new Response(bytes(4)));
		reader(id);
	}
	/** A chapter kept at [version], with a reader copy that says so. */
	async function keptAt(id: number, version: string) {
		const cache = await caches.open('tsundoku-entries');
		await cache.put(`/api/entries/${id}/pages/0?v=${version}`, new Response(bytes(4)));
		await cache.put(`/read/${id}`, page('<!doctype html><p>kept</p>'));
		await cache.put(`/read/${id}/__data.json`, data({ type: 'data', kept: true }));
		await cache.put(
			marker(id),
			data({ seriesId: SERIES, entryId: id, at: 0, bytes: 4, version, pages: 2 })
		);
	}
	const text = async (url: string) => (await (await entries().match(url))?.text()) ?? null;
	const markerVersion = async (id: number) =>
		((await (await entries().match(marker(id)))?.json()) as { version: string } | undefined)
			?.version;
	const askedFor = (id: number) =>
		asked.map((a) => a.url).filter((u) => u.startsWith(`/read/${id}`));

	it('a first keep cut off at a page leaves no reader copy and no marker', async () => {
		chapter(101, 'v1');
		// The second page never comes: the stand-in answers 404, as a missing page does.
		answers.delete('/api/entries/101/pages/1?v=v1');
		expect(await device.cacheEntry(SERIES, 101)).toBe(false);
		const held = entries().held();
		// The service worker serves a kept reader page offline: one with no marker
		// would open a reader whose pages fail.
		expect(held).not.toContain('/read/101');
		expect(held).not.toContain('/read/101/__data.json');
		expect(held).not.toContain(marker(101));
		// The pass did reach the pages: the one before the cut is what it leaves.
		expect(held).toContain('/api/entries/101/pages/0?v=v1');
		// The manifest is put after the last page, so a cut before it leaves none.
		expect(held).not.toContain('/api/entries/101/pages');
	});

	it('a first keep that finishes puts its reader copies after its pages and manifest, then the marker', async () => {
		chapter(102, 'v1');
		const cache = await caches.open('tsundoku-entries');
		const put = vi.spyOn(cache, 'put');
		expect(await device.cacheEntry(SERIES, 102)).toBe(true);
		expect(put.mock.calls.map(([url]) => String(url))).toEqual([
			'/api/entries/102/pages/0?v=v1',
			'/api/entries/102/pages/1?v=v1',
			'/api/entries/102/pages',
			'/read/102',
			'/read/102/__data.json',
			marker(102)
		]);
		// Asked once each, after the last page.
		const urls = asked.map((a) => a.url);
		expect(askedFor(102)).toEqual(['/read/102', '/read/102/__data.json']);
		expect(urls.indexOf('/read/102')).toBeGreaterThan(
			urls.indexOf('/api/entries/102/pages/1?v=v1')
		);
		expect(await markerVersion(102)).toBe('v1');
	});

	it('a kept chapter at the manifest’s version has its reader copies replaced, and no page asked', async () => {
		await keptAt(103, 'v1');
		chapter(103, 'v1');
		expect(await device.cacheEntry(SERIES, 103)).toBe(true);
		expect(askedFor(103)).toEqual(['/read/103', '/read/103/__data.json']);
		expect(asked.some((a) => a.url.startsWith('/api/entries/103/pages/'))).toBe(false);
		expect(await text('/read/103')).toBe('<!doctype html><p>reader</p>');
		expect(JSON.parse((await text('/read/103/__data.json'))!)).toEqual(READER_DATA);
		expect(await markerVersion(103)).toBe('v1');
	});

	it('a kept chapter at an older version has its reader copies replaced even when its pass is cut', async () => {
		await keptAt(104, 'v0');
		chapter(104, 'v1');
		answers.delete('/api/entries/104/pages/1?v=v1');
		expect(await device.cacheEntry(SERIES, 104)).toBe(false);
		expect(await text('/read/104')).toBe('<!doctype html><p>reader</p>');
		expect(JSON.parse((await text('/read/104/__data.json'))!)).toEqual(READER_DATA);
		// Still kept at the version it had: the pages of v1 never all came.
		expect(await markerVersion(104)).toBe('v0');
	});

	it('a kept chapter at an older version that finishes asks for its reader copies once', async () => {
		await keptAt(105, 'v0');
		chapter(105, 'v1');
		expect(await device.cacheEntry(SERIES, 105)).toBe(true);
		expect(askedFor(105)).toEqual(['/read/105', '/read/105/__data.json']);
		expect(await markerVersion(105)).toBe('v1');
	});

	it('a kept chapter let go by another pass while its copies are asked for is kept again whole, never as copies alone', async () => {
		await keptAt(106, 'v1');
		chapter(106, 'v1');
		// Another keep pass drops it (outside its keep set) while this one's
		// refresh waits for the reader page.
		const workstation = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/106' && !dropped) {
					dropped = true;
					await device.dropEntry(106);
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 106)).toBe(true);
		expect(dropped).toBe(true);
		const held = entries().held();
		expect(held).toContain(marker(106));
		expect(await markerVersion(106)).toBe('v1');
		expect(held).toEqual(
			expect.arrayContaining([
				'/api/entries/106/pages/0?v=v1',
				'/api/entries/106/pages/1?v=v1',
				'/api/entries/106/pages',
				'/read/106',
				'/read/106/__data.json'
			])
		);
	});

	it('a kept chapter let go by REMOVE CACHE while its copies are asked for is kept again whole, never as copies alone', async () => {
		await keptAt(118, 'v1');
		chapter(118, 'v1');
		// A drop of many, over one read of the bucket, lands mid-refresh.
		const workstation = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/118' && !dropped) {
					dropped = true;
					await device.dropMany([118]);
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 118)).toBe(true);
		expect(dropped).toBe(true);
		const held = entries().held();
		expect(held).toContain(marker(118));
		expect(await markerVersion(118)).toBe('v1');
		expect(held).toEqual(
			expect.arrayContaining([
				'/api/entries/118/pages/0?v=v1',
				'/api/entries/118/pages/1?v=v1',
				'/api/entries/118/pages',
				'/read/118',
				'/read/118/__data.json'
			])
		);
	});

	it('a kept chapter let go by another pass while its copies are asked for, then cut at a page, leaves no reader copy', async () => {
		await keptAt(108, 'v1');
		chapter(108, 'v1');
		answers.delete('/api/entries/108/pages/1?v=v1');
		const workstation = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/108' && !dropped) {
					dropped = true;
					await device.dropEntry(108);
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 108)).toBe(false);
		expect(dropped).toBe(true);
		const held = entries().held();
		expect(held).not.toContain('/read/108');
		expect(held).not.toContain('/read/108/__data.json');
		expect(held).not.toContain(marker(108));
	});

	it('a first keep whose marker cannot be put leaves no reader copy', async () => {
		chapter(107, 'v1');
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		// Storage full at the last put: the browser throws, it answers nothing.
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			if (String(url) === marker(107)) throw new DOMException('full', 'QuotaExceededError');
			return put(url, res);
		});
		expect(await device.cacheEntry(SERIES, 107)).toBe(false);
		// The copies were put, just before the marker that never came.
		expect(askedFor(107)).toEqual(['/read/107', '/read/107/__data.json']);
		const held = entries().held();
		expect(held).not.toContain('/read/107');
		expect(held).not.toContain('/read/107/__data.json');
		expect(held).not.toContain(marker(107));
	});

	/** A kept chapter's reader copies as `keptAt` puts them, untouched. */
	async function copiesAsKept(id: number) {
		expect(await text(`/read/${id}`)).toBe('<!doctype html><p>kept</p>');
		expect(JSON.parse((await text(`/read/${id}/__data.json`))!)).toEqual({
			type: 'data',
			kept: true
		});
	}
	/** A body whose headers came and whose bytes break off, as a dropped link's does. */
	const broken = () =>
		new Response(
			new ReadableStream({
				start(c) {
					c.enqueue(new TextEncoder().encode('{"blocks":['));
					c.error(new TypeError('network error'));
				}
			}),
			{ headers: { 'content-type': 'application/json' } }
		);

	it('a kept chapter whose pass fails at its OCR text, before its marker is read, keeps its reader copies', async () => {
		await keptAt(109, 'v1');
		chapter(109, 'v1');
		answers.set('/api/entries/109/text', broken);
		expect(await device.cacheEntry(SERIES, 109)).toBe(false);
		// The pass did reach the text, and broke there: never the reader copies.
		expect(asked.map((a) => a.url)).toContain('/api/entries/109/text');
		expect(askedFor(109)).toEqual([]);
		await copiesAsKept(109);
		expect(await markerVersion(109)).toBe('v1');
	});

	it('a kept chapter whose OCR text cannot be put, before its marker is read, keeps its reader copies', async () => {
		await keptAt(110, 'v1');
		chapter(110, 'v1');
		answers.set('/api/entries/110/text', () => data({ blocks: [] }));
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		const full = vi
			.spyOn(cache, 'put')
			.mockImplementation(async (url: RequestInfo | URL, res: Response) => {
				if (String(url) === '/api/entries/110/text')
					throw new DOMException('full', 'QuotaExceededError');
				return put(url, res);
			});
		expect(await device.cacheEntry(SERIES, 110)).toBe(false);
		expect(full.mock.calls.map(([url]) => String(url))).toContain('/api/entries/110/text');
		await copiesAsKept(110);
		expect(await markerVersion(110)).toBe('v1');
	});

	it('a kept chapter whose manifest is a 200 that is not JSON keeps its reader copies', async () => {
		await keptAt(111, 'v1');
		chapter(111, 'v1');
		answers.set('/api/entries/111/pages', page('<!doctype html><p>a portal page</p>'));
		expect(await device.cacheEntry(SERIES, 111)).toBe(false);
		expect(asked.map((a) => a.url)).toContain('/api/entries/111/pages');
		await copiesAsKept(111);
		expect(await markerVersion(111)).toBe('v1');
	});

	it('a kept chapter whose marker cannot be put again keeps the copies its pass refreshed', async () => {
		// Kept at an older version, so the pass goes on to the pages and a new marker.
		await keptAt(112, 'v0');
		chapter(112, 'v1');
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			if (String(url) === marker(112)) throw new DOMException('full', 'QuotaExceededError');
			return put(url, res);
		});
		expect(await device.cacheEntry(SERIES, 112)).toBe(false);
		// Its marker is still there, so the copies are a kept chapter's, refreshed.
		expect(await markerVersion(112)).toBe('v0');
		expect(await text('/read/112')).toBe('<!doctype html><p>reader</p>');
		expect(JSON.parse((await text('/read/112/__data.json'))!)).toEqual(READER_DATA);
	});

	it('a kept chapter let go by another pass while its copies are asked for, then unable to put its marker, leaves no reader copy', async () => {
		await keptAt(113, 'v1');
		chapter(113, 'v1');
		const workstation = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/113' && !dropped) {
					dropped = true;
					await device.dropEntry(113);
				}
				return workstation(url, init);
			})
		);
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			if (String(url) === marker(113)) throw new DOMException('full', 'QuotaExceededError');
			return put(url, res);
		});
		expect(await device.cacheEntry(SERIES, 113)).toBe(false);
		expect(dropped).toBe(true);
		// Kept again as a first keep, so its copies came again after the pages.
		expect(askedFor(113)).toEqual([
			'/read/113',
			'/read/113/__data.json',
			'/read/113',
			'/read/113/__data.json'
		]);
		const held = entries().held();
		expect(held).not.toContain('/read/113');
		expect(held).not.toContain('/read/113/__data.json');
		expect(held).not.toContain(marker(113));
	});

	/**
	 * The workstation gone from the first ask for [from] on: every ask after
	 * it throws, as `fetch` does offline. [before] runs on each ask first.
	 */
	function cutFrom(from: string, before?: (url: string) => Promise<void>) {
		const workstation = fetch;
		let gone = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				await before?.(url);
				if (url === from) gone = true;
				if (gone) throw new TypeError('Failed to fetch');
				return workstation(url, init);
			})
		);
	}

	it('a first keep cut off at its reader page is not marked, and leaves no reader copy', async () => {
		chapter(114, 'v1');
		cutFrom('/read/114');
		expect(await device.cacheEntry(SERIES, 114)).toBe(false);
		const held = entries().held();
		expect(held).not.toContain(marker(114));
		expect(held).not.toContain('/read/114');
		expect(held).not.toContain('/read/114/__data.json');
		expect((await device.listCached()).map((m) => m.entryId)).not.toContain(114);
		// The pass did reach the pages and the manifest, and the cut came after them.
		expect(held).toEqual(
			expect.arrayContaining([
				'/api/entries/114/pages/0?v=v1',
				'/api/entries/114/pages/1?v=v1',
				'/api/entries/114/pages'
			])
		);
	});

	it('a first keep cut off at its reader data is not marked, and the page copy it put goes', async () => {
		chapter(115, 'v1');
		cutFrom('/read/115/__data.json');
		const put = vi.spyOn(await caches.open('tsundoku-entries'), 'put');
		expect(await device.cacheEntry(SERIES, 115)).toBe(false);
		// The page copy was put, just before the cut.
		expect(put.mock.calls.map(([url]) => String(url))).toContain('/read/115');
		const held = entries().held();
		expect(held).not.toContain(marker(115));
		expect(held).not.toContain('/read/115');
		expect(held).not.toContain('/read/115/__data.json');
		expect((await device.listCached()).map((m) => m.entryId)).not.toContain(115);
	});

	it('a kept chapter let go by another pass while its copies are asked for, then cut off at its reader asks, is not marked', async () => {
		await keptAt(116, 'v1');
		chapter(116, 'v1');
		let reads = 0;
		const workstation = fetch;
		// The first ask for its reader page: another pass drops it. The second,
		// after the pages: the workstation is gone.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/116' && ++reads === 1) await device.dropEntry(116);
				if (reads >= 2) throw new TypeError('Failed to fetch');
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 116)).toBe(false);
		expect(reads).toBe(2);
		const held = entries().held();
		expect(held).not.toContain(marker(116));
		expect(held).not.toContain('/read/116');
		expect(held).not.toContain('/read/116/__data.json');
		expect((await device.listCached()).map((m) => m.entryId)).not.toContain(116);
	});

	it('a kept chapter whose refresh is cut off at its reader page stays kept, its copies as they were', async () => {
		await keptAt(117, 'v1');
		chapter(117, 'v1');
		cutFrom('/read/117');
		expect(await device.cacheEntry(SERIES, 117)).toBe(true);
		expect(await markerVersion(117)).toBe('v1');
		await copiesAsKept(117);
	});

	/** [id] was not kept by its pass: no marker, no reader copy, not listed. */
	async function notKept(id: number) {
		const held = entries().held();
		expect(held).not.toContain(marker(id));
		expect(held).not.toContain(`/read/${id}`);
		expect(held).not.toContain(`/read/${id}/__data.json`);
		expect((await device.listCached()).map((m) => m.entryId)).not.toContain(id);
	}
	/** A page rendered while reveal is on: the hook marks it `no-store`. */
	const revealedPage = () =>
		new Response('<!doctype html><p>reader</p>', {
			headers: { 'content-type': 'text/html', 'cache-control': 'no-store' }
		});
	/** Nothing of [id] the pass put is left: no page, manifest or OCR text. */
	const nothingOf = (id: number) =>
		expect(
			entries()
				.held()
				.filter((k) => k.startsWith(`/api/entries/${id}/`))
		).toEqual([]);
	/** A reader's `__data.json` whose load failed: a 200 whose node says so. */
	const loadError = () =>
		readerData({ type: 'data', nodes: [null, { type: 'error', error: { message: 'Not Found' } }] });

	it('a first keep whose reader page answers a 5xx is not marked, and keeps no reader copy', async () => {
		chapter(119, 'v1');
		answers.set('/read/119', new Response('down', { status: 503 }));
		expect(await device.cacheEntry(SERIES, 119)).toBe(false);
		await notKept(119);
		// Its data was asked and was fine: the 5xx alone holds the marker back.
		expect(askedFor(119)).toEqual(['/read/119', '/read/119/__data.json']);
	});

	it('a first keep that meets reveal turned on at its reader page is not marked, and keeps no reader copy', async () => {
		chapter(120, 'v1');
		answers.set('/api/entries/120/text', data({ blocks: [] }));
		answers.set('/read/120', revealedPage());
		expect(await device.cacheEntry(SERIES, 120)).toBe(false);
		await notKept(120);
		// The pass did reach its pages: reveal came on after they were asked. They
		// stay for a later pass with reveal off, which finishes them.
		expect(entries().held()).toEqual(
			expect.arrayContaining([
				'/api/entries/120/pages/0?v=v1',
				'/api/entries/120/pages/1?v=v1',
				'/api/entries/120/pages',
				'/api/entries/120/text'
			])
		);
		expect(askedFor(120)).toEqual(['/read/120']);
	});

	it('a first keep whose reader page and data redirect elsewhere is not marked, and keeps nothing of the chapter', async () => {
		chapter(121, 'v1');
		answers.set('/api/entries/121/text', data({ blocks: [] }));
		// The page followed to another page's 200; its data, a redirect SvelteKit does not follow.
		answers.set('/read/121', redirected);
		answers.set('/read/121/__data.json', readerData({ type: 'redirect', location: '/read/9' }));
		const put = vi.spyOn(await caches.open('tsundoku-entries'), 'put');
		expect(await device.cacheEntry(SERIES, 121)).toBe(false);
		await notKept(121);
		// A refusal that may never change (a folded book's own entry redirects to
		// its opening edition on every pass): no marker would ever count what it
		// put, so none of it stays.
		expect(put.mock.calls.map(([url]) => String(url))).toEqual(
			expect.arrayContaining([
				'/api/entries/121/text',
				'/api/entries/121/pages/0?v=v1',
				'/api/entries/121/pages'
			])
		);
		nothingOf(121);
	});

	it('a first keep whose reader data is a load error is not marked, and the page copy it put goes', async () => {
		chapter(122, 'v1');
		answers.set('/read/122/__data.json', loadError());
		const put = vi.spyOn(await caches.open('tsundoku-entries'), 'put');
		expect(await device.cacheEntry(SERIES, 122)).toBe(false);
		expect(put.mock.calls.map(([url]) => String(url))).toContain('/read/122');
		await notKept(122);
	});

	it('a first keep whose reader page is the load’s 404 is not marked, and the data copy and the pages it put go', async () => {
		chapter(123, 'v1');
		answers.set('/api/entries/123/text', data({ blocks: [] }));
		answers.set('/read/123', new Response('not found', { status: 404 }));
		const put = vi.spyOn(await caches.open('tsundoku-entries'), 'put');
		expect(await device.cacheEntry(SERIES, 123)).toBe(false);
		expect(put.mock.calls.map(([url]) => String(url))).toEqual(
			expect.arrayContaining(['/read/123/__data.json', '/api/entries/123/pages/1?v=v1'])
		);
		await notKept(123);
		nothingOf(123);
	});

	it('a kept chapter whose refresh meets reveal, or a refused copy, stays kept, its copies as they were', async () => {
		await keptAt(124, 'v1');
		chapter(124, 'v1');
		answers.set('/read/124', revealedPage());
		expect(await device.cacheEntry(SERIES, 124)).toBe(true);
		expect(await markerVersion(124)).toBe('v1');
		await copiesAsKept(124);

		await keptAt(125, 'v1');
		chapter(125, 'v1');
		answers.set('/read/125', redirected);
		answers.set('/read/125/__data.json', loadError());
		expect(await device.cacheEntry(SERIES, 125)).toBe(true);
		expect(await markerVersion(125)).toBe('v1');
		await copiesAsKept(125);
	});

	it('a kept chapter let go by another pass while its copies are asked for, then refused its reader data, is not marked', async () => {
		await keptAt(126, 'v1');
		chapter(126, 'v1');
		let reads = 0;
		const workstation = fetch;
		// The first ask for its reader page: another pass drops it. Then, kept as
		// a first keep, its data is refused.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/126' && ++reads === 1) await device.dropEntry(126);
				if (url === '/read/126/__data.json' && reads >= 2) return loadError();
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 126)).toBe(false);
		expect(reads).toBe(2);
		await notKept(126);
	});

	/**
	 * Every case here runs on Node's own Web Locks (`navigator.locks`) unless it
	 * puts another `navigator` in its place: [nav] for this case, the real one
	 * put back as it ends. Never `vi.unstubAllGlobals()`: it would take away
	 * the file's `caches` too.
	 */
	function navigatorFor(nav: object, finished: (f: () => void) => void) {
		const real = globalThis.navigator;
		vi.stubGlobal('navigator', nav);
		finished(() => void vi.stubGlobal('navigator', real));
	}
	/** A browser with no Web Locks: each pass has only its own tab's guard. */
	const noLock = (finished: (f: () => void) => void) => navigatorFor({}, finished);
	/**
	 * Web Locks as the browser gives them with `ifAvailable`: one holder per
	 * name, and `null` for a second ask while it is held. Each ask recorded.
	 */
	function fakeLocks() {
		const held = new Set<string>();
		const asks: { name: string; ifAvailable: boolean }[] = [];
		return {
			asks,
			locks: {
				async request<T>(name: string, o: { ifAvailable: boolean }, f: (l: unknown) => T) {
					asks.push({ name, ifAvailable: o.ifAvailable });
					if (held.has(name)) return await f(null);
					held.add(name);
					try {
						return await f({ name });
					} finally {
						held.delete(name);
					}
				}
			}
		};
	}
	/** The same module loaded again, as another tab of the app has it: its own `inFlight`. */
	async function otherTab() {
		vi.resetModules();
		const other = (await import('$lib/cache/device')) as typeof device;
		expect(other).not.toBe(device);
		return other;
	}

	it('a first keep refused at its reader asks while another tab with no lock keeps the chapter whole leaves that tab’s marker and copies', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(127, 'v1');
		const workstation = fetch;
		let other = false;
		// With no lock each tab runs its own passes: the other one finishes this
		// chapter while this pass asks for its reader page, which then answers a
		// redirect.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/127' && !other) {
					other = true;
					await keptAt(127, 'v1');
					return redirected();
				}
				if (url === '/read/127/__data.json')
					return readerData({ type: 'redirect', location: '/read/9' });
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 127)).toBe(false);
		expect(other).toBe(true);
		expect(await markerVersion(127)).toBe('v1');
		await copiesAsKept(127);
		// The pages its marker stands for stay too, and what this pass put of them.
		expect(entries().held()).toEqual(
			expect.arrayContaining([
				'/api/entries/127/pages/0?v=v1',
				'/api/entries/127/pages/1?v=v1',
				'/api/entries/127/pages'
			])
		);
	});

	it('a first keep refused at its reader asks, marked by another tab with no lock while its pages go, leaves the chapter not kept', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(129, 'v1');
		answers.set('/read/129', redirected);
		answers.set('/read/129/__data.json', readerData({ type: 'redirect', location: '/read/9' }));
		const cache = await caches.open('tsundoku-entries');
		const del = cache.delete.bind(cache);
		let other = false;
		// The other tab's pass marks the chapter just as this one lets its manifest go.
		vi.spyOn(cache, 'delete').mockImplementation(async (url: RequestInfo | URL) => {
			if (String(url) === '/api/entries/129/pages' && !other) {
				other = true;
				await keptAt(129, 'v1');
			}
			return del(url);
		});
		expect(await device.cacheEntry(SERIES, 129)).toBe(false);
		expect(other).toBe(true);
		// Its marker would name pages and a manifest gone for good (a kept chapter's
		// pages are never asked again): it goes, with its copies, and the next pass
		// keeps the chapter whole.
		await notKept(129);
		nothingOf(129);
	});

	it('a kept chapter let go while its refresh asks, whose data then cannot be put, keeps no reader copy and no marker', async () => {
		// The drop lands at the page's ask, the page is put after it, and the
		// throw at the data's put comes before the marker is read again. A drop
		// takes no lock, so this runs the same where the browser has one: the
		// pass's catch reads the marker again, finds none, and takes off the copy.
		await keptAt(128, 'v1');
		chapter(128, 'v1');
		const workstation = fetch;
		let dropped = false;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/128' && !dropped) {
					dropped = true;
					await device.dropEntry(128);
				}
				return workstation(url, init);
			})
		);
		const cache = await caches.open('tsundoku-entries');
		const put = cache.put.bind(cache);
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			if (String(url) === '/read/128/__data.json')
				throw new DOMException('full', 'QuotaExceededError');
			return put(url, res);
		});
		expect(await device.cacheEntry(SERIES, 128)).toBe(false);
		expect(dropped).toBe(true);
		const held = entries().held();
		expect(held).not.toContain(marker(128));
		expect((await device.listCached()).map((m) => m.entryId)).not.toContain(128);
		expect(held).not.toContain('/read/128');
		expect(held).not.toContain('/read/128/__data.json');
	});

	/** A storage-full throw from the bucket's `put`, for [when] it says so. */
	function fullWhen(cache: Cache, when: (url: string) => boolean) {
		const put = cache.put.bind(cache);
		return vi
			.spyOn(cache, 'put')
			.mockImplementation(async (url: RequestInfo | URL, res: Response) => {
				if (when(String(url))) throw new DOMException('full', 'QuotaExceededError');
				return put(url, res);
			});
	}
	const manifestAsks = (id: number) =>
		asked.filter((a) => a.url === `/api/entries/${id}/pages`).length;

	it('a first keep where the browser has a lock is the one pass of that chapter: another tab’s answers false and asks nothing until it ends', async ({
		onTestFinished
	}) => {
		const { locks, asks } = fakeLocks();
		navigatorFor({ locks }, onTestFinished);
		chapter(130, 'v1');
		const b = await otherTab();
		const workstation = fetch;
		let started = false;
		let during: boolean | undefined;
		let manifestsDuring = 0;
		// The other tab opens the same chapter while this pass asks for its reader
		// page, which then answers the workstation's own failure.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/130' && !started) {
					started = true;
					during = await b.cacheEntry(SERIES, 130);
					manifestsDuring = manifestAsks(130);
					return new Response('bad gateway', { status: 502 });
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 130)).toBe(false);
		expect(started).toBe(true);
		expect(during).toBe(false);
		// Only this pass's own manifest ask: the other tab's pass never began.
		expect(manifestsDuring).toBe(1);
		await notKept(130);
		// Once this pass has ended, the other tab's keeps the chapter whole.
		expect(await b.cacheEntry(SERIES, 130)).toBe(true);
		const held = entries().held();
		expect(held).toEqual(
			expect.arrayContaining([marker(130), '/read/130', '/read/130/__data.json'])
		);
		expect(asks).toEqual([
			{ name: 'tsundoku-keep-130', ifAvailable: true },
			{ name: 'tsundoku-keep-130', ifAvailable: true },
			{ name: 'tsundoku-keep-130', ifAvailable: true }
		]);
	});

	it('a first keep where the browser has a lock holds it through its catch: another tab’s pass begun there answers false', async ({
		onTestFinished
	}) => {
		const { locks } = fakeLocks();
		navigatorFor({ locks }, onTestFinished);
		chapter(131, 'v1');
		const b = await otherTab();
		const cache = await caches.open('tsundoku-entries');
		let markers = 0;
		// Storage full at this pass's marker only.
		fullWhen(cache, (url) => url === marker(131) && ++markers === 1);
		const del = cache.delete.bind(cache);
		let started = false;
		let during: boolean | undefined;
		// The catch takes the copies off: the other tab opens the chapter just then.
		vi.spyOn(cache, 'delete').mockImplementation(async (url: RequestInfo | URL) => {
			if (String(url) === '/read/131' && !started) {
				started = true;
				during = await b.cacheEntry(SERIES, 131);
			}
			return del(url);
		});
		expect(await device.cacheEntry(SERIES, 131)).toBe(false);
		expect(during).toBe(false);
		await notKept(131);
		expect(await b.cacheEntry(SERIES, 131)).toBe(true);
		expect(entries().held()).toEqual(
			expect.arrayContaining([marker(131), '/read/131', '/read/131/__data.json'])
		);
	});

	it('a first keep with no lock whose reader page answers a 5xx after another tab kept the chapter whole leaves that tab’s marker and copies', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(132, 'v1');
		const b = await otherTab();
		const workstation = fetch;
		let started = false;
		let other: boolean | undefined;
		// The other tab's whole pass runs inside this one's reader page ask, which
		// then answers the workstation's own failure.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/132' && !started) {
					started = true;
					other = await b.cacheEntry(SERIES, 132);
					return new Response('bad gateway', { status: 502 });
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 132)).toBe(false);
		expect(other).toBe(true);
		const held = entries().held();
		expect(held).toEqual(
			expect.arrayContaining([marker(132), '/read/132', '/read/132/__data.json'])
		);
		expect((await device.listCached()).map((m) => m.entryId)).toContain(132);
	});

	it('a first keep with no lock whose marker cannot be put after another tab kept the chapter whole leaves that tab’s marker and copies', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(133, 'v1');
		const b = await otherTab();
		const workstation = fetch;
		let started = false;
		let other: boolean | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/read/133' && !started) {
					started = true;
					other = await b.cacheEntry(SERIES, 133);
				}
				return workstation(url, init);
			})
		);
		// Storage full at this pass's marker, which comes after the other tab's.
		fullWhen(await caches.open('tsundoku-entries'), (url) => url === marker(133) && !!other);
		expect(await device.cacheEntry(SERIES, 133)).toBe(false);
		expect(other).toBe(true);
		const held = entries().held();
		expect(held).toEqual(
			expect.arrayContaining([marker(133), '/read/133', '/read/133/__data.json'])
		);
		expect((await device.listCached()).map((m) => m.entryId)).toContain(133);
	});

	it('a second keep of a chapter in the same tab with no lock answers false and asks nothing while the first is out', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(134, 'v1');
		const workstation = fetch;
		let started = false;
		let during: boolean | undefined;
		let manifestsDuring = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				// Set before the second call, which asks through this same stand-in.
				if (url === '/read/134' && !started) {
					started = true;
					during = await device.cacheEntry(SERIES, 134);
					manifestsDuring = manifestAsks(134);
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 134)).toBe(true);
		expect(during).toBe(false);
		expect(manifestsDuring).toBe(1);
		expect(await markerVersion(134)).toBe('v1');
	});

	it('a first keep with no lock that fails before it asks for its reader copies leaves another tab’s copies, put just before that tab’s marker', async ({
		onTestFinished
	}) => {
		noLock(onTestFinished);
		chapter(135, 'v1');
		const b = await otherTab();
		const cache = await caches.open('tsundoku-entries');
		let atMarker = () => {};
		const reached = new Promise<void>((r) => (atMarker = r));
		let release = () => {};
		const released = new Promise<void>((r) => (release = r));
		let waiting = false;
		const put = cache.put.bind(cache);
		vi.spyOn(cache, 'put').mockImplementation(async (url: RequestInfo | URL, res: Response) => {
			// The other tab stops between its copies and its marker until this pass
			// has ended; this pass's second page then meets storage full.
			if (String(url) === marker(135) && !waiting) {
				waiting = true;
				atMarker();
				await released;
			} else if (String(url) === '/api/entries/135/pages/1?v=v1' && waiting)
				throw new DOMException('full', 'QuotaExceededError');
			return put(url, res);
		});
		const other = b.cacheEntry(SERIES, 135);
		await reached;
		expect(await device.cacheEntry(SERIES, 135)).toBe(false);
		// This pass never asked for its reader copies: the ones held are the other tab's.
		expect(askedFor(135)).toEqual(['/read/135', '/read/135/__data.json']);
		release();
		expect(await other).toBe(true);
		const held = entries().held();
		expect(held).toEqual(
			expect.arrayContaining([marker(135), '/read/135', '/read/135/__data.json'])
		);
	});

	it('a kept chapter at an older version let go while its new pages are asked for is not marked again over no reader copy', async () => {
		await keptAt(136, 'v0');
		chapter(136, 'v1');
		const workstation = fetch;
		let dropped = false;
		// Another pass drops it after its refresh and its marker read, at its first page.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/api/entries/136/pages/0?v=v1' && !dropped) {
					dropped = true;
					await device.dropEntry(136);
				}
				return workstation(url, init);
			})
		);
		expect(await device.cacheEntry(SERIES, 136)).toBe(false);
		expect(dropped).toBe(true);
		await notKept(136);
		// Its new pages stay unmarked, as a cut's do, for the next pass.
		expect(entries().held()).toEqual(
			expect.arrayContaining(['/api/entries/136/pages/0?v=v1', '/api/entries/136/pages/1?v=v1'])
		);
	});

	it('a keep whose lock is refused (a document no longer active) answers false, asks nothing, and leaves the chapter free for the next pass', async ({
		onTestFinished
	}) => {
		const refused = {
			request: async () => {
				throw new DOMException('not active', 'InvalidStateError');
			}
		};
		navigatorFor({ locks: refused }, onTestFinished);
		chapter(137, 'v1');
		// Never a throw: `keepAhead` awaits it without a catch.
		expect(await device.cacheEntry(SERIES, 137)).toBe(false);
		expect(asked).toEqual([]);
		vi.stubGlobal('navigator', { locks: fakeLocks().locks });
		expect(await device.cacheEntry(SERIES, 137)).toBe(true);
		expect(await markerVersion(137)).toBe('v1');
	});
});
