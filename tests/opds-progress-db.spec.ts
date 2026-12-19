/**
 * Reading progress sent back to the server a book came from
 * (src/lib/server/opds/progress.ts; doc/OPDS.md, "Progress sent back"),
 * through the reader's one progress call (src/routes/api/reading/+server.ts):
 * Komga's read-progress PATCH and Kavita's progress POST behind its token,
 * what each carries, pages held and the last one sent, a finished book sent
 * as completed, and nothing for Calibre-Web, incognito or a book of no server.
 *
 * The servers are the fakes (tests/helpers/opds-server.ts), which speak none
 * of these API calls: what is sent is read where it leaves, at `fetch`, and
 * Kavita's two answers are given there. Invented titles only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	KAVITA_KEY,
	OPDS_PASSWORD,
	OPDS_USER,
	startOpdsServer,
	type OpdsServer
} from './helpers/opds-server';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-opds-progress-'));
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const { samplePage } = await import('$lib/server/pages/sample');
const { getDb } = await import('$lib/server/db');
const client = await import('$lib/server/opds/client');
const library = await import('$lib/server/opds/library');
const add = await import('$lib/server/opds/add');
const progress = await import('$lib/server/opds/progress');
const { opdsPage } = await import('$lib/server/opds/read');
const keep = await import('$lib/server/opds/keep');
const { INCOGNITO_COOKIE } = await import('$lib/server/prefs');
const { POST } = await import('../src/routes/api/reading/+server');

let komga: OpdsServer;
let kavita: OpdsServer;
let calibre: OpdsServer;
beforeAll(async () => {
	[komga, kavita, calibre] = await Promise.all([
		startOpdsServer({ flavour: 'komga' }),
		startOpdsServer({ flavour: 'kavita' }),
		startOpdsServer({ flavour: 'calibre' })
	]);
});
afterAll(async () => {
	await Promise.all([komga.close(), kavita.close(), calibre.close()]);
});

/** Every request that left, with its method and body; Kavita's API answered here. */
type Sent = { method: string; url: string; headers: Record<string, string>; body: unknown };
let sent: Sent[] = [];
/** The token Kavita takes now; it sells this one, and answers 401 to any other. */
let goodToken = 'jwt-made-up';
/** Kavita sells only tokens it will not take, as with a key it has withdrawn. */
let sellsBad = false;
/** What the next write to a server waits for before it answers. */
let hold: Promise<void> | null = null;
const realFetch = globalThis.fetch;
beforeEach(async () => {
	// A send still on its way from the last case would land in this one's reset.
	await progress.progressSettled();
	getDb().exec(`DELETE FROM opds_servers; DELETE FROM series; DELETE FROM roots;`);
	add.forgetHeld();
	progress.forgetProgress();
	for (const id of [1, 2, 3, 4, 5, 6]) client.forgetServer(id);
	sent = [];
	goodToken = 'jwt-made-up';
	sellsBad = false;
	hold = null;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		const headers = Object.fromEntries(new Headers(init?.headers).entries());
		const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
		const method = init?.method ?? 'GET';
		if (/\/api\/(v1\/books|Plugin|Reader)\//.test(new URL(url).pathname))
			sent.push({ method, url, headers, body });
		if (url.includes('/api/Plugin/authenticate'))
			return Response.json({ username: 'reader', token: sellsBad ? 'jwt-bad' : goodToken });
		if (url.includes('/api/Reader/progress'))
			return new Response(null, {
				status: headers.authorization === `Bearer ${goodToken}` ? 200 : 401
			});
		if (hold && method === 'PATCH') {
			const until = hold;
			hold = null;
			await until;
		}
		return realFetch(input, init);
	});
});
afterEach(() => vi.restoreAllMocks());

const asked = (address: string, way = '', user = '', secret = '') => ({
	address,
	way,
	user,
	secret
});

/** A server added and one series of it in the library: its first book's entry. */
async function aBook(
	server: OpdsServer,
	address: string,
	feedPath: string,
	signIn: [string, string, string] = ['', '', '']
): Promise<{ entry: number; series: number; serverId: number }> {
	const c = await add.check(asked(address, ...signIn));
	if ('refused' in c) throw new Error(c.refused);
	const s = add.addHeld(c.ticket!, '')!;
	const href = `${server.url}${feedPath}`;
	const series = library.addSeries(s, href, await client.feedOf(s, href));
	const entry = getDb()
		.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
		.get(series) as { id: number };
	return { entry: entry.id, series, serverId: s.id };
}

const komgaBook = () =>
	aBook(komga, new URL(komga.url).host, '/opds/v1.2/x/series-s1', [
		'basic',
		OPDS_USER,
		OPDS_PASSWORD
	]);

/** The reading route, as the reader calls it. */
async function read(
	series: number,
	entry: number,
	kind: 'open' | 'page' | 'finish' | 'close',
	page?: number,
	incognito = false,
	at?: number
) {
	const cookies = {
		get: (name: string) => (incognito && name === INCOGNITO_COOKIE ? '1' : undefined)
	};
	const request = new Request('http://tsundoku.test/api/reading', {
		method: 'POST',
		body: JSON.stringify({ seriesId: series, entryId: entry, kind, page, at })
	});
	const res = await POST({ request, cookies } as unknown as Parameters<typeof POST>[0]);
	return (await res.json()) as { saved: boolean };
}

describe('Komga', () => {
	it('is sent the last page turned, from 1, with the sign-in, once per few seconds', async () => {
		const { entry, series } = await komgaBook();
		await read(series, entry, 'open', 0);
		for (const p of [1, 2, 3]) await read(series, entry, 'page', p);
		// Nothing yet: held for a few seconds, and only the last goes.
		expect(sent).toEqual([]);
		await progress.progressSettled();
		expect(sent).toHaveLength(1);
		const [patch] = sent;
		expect(patch.method).toBe('PATCH');
		expect(new URL(patch.url).pathname).toBe('/api/v1/books/b11/read-progress');
		expect(patch.body).toEqual({ page: 4, completed: false });
		expect(patch.headers.authorization).toBe(
			`Basic ${Buffer.from(`${OPDS_USER}:${OPDS_PASSWORD}`).toString('base64')}`
		);
		expect(patch.headers['content-type']).toBe('application/json');
	});

	it('is sent a finished book as completed, in place of the page held', async () => {
		const { entry, series } = await komgaBook();
		await read(series, entry, 'page', 2);
		await read(series, entry, 'finish', 3);
		await progress.progressSettled();
		expect(sent.map((s) => s.body)).toEqual([{ completed: true }]);
	});

	it('is sent the page held when the book is closed, without waiting', async () => {
		const { entry, series } = await komgaBook();
		progress.progressTimings.pageEveryMs = 60_000;
		try {
			await read(series, entry, 'page', 1);
			await read(series, entry, 'close');
			await vi.waitFor(() => expect(sent).toHaveLength(1));
			expect(sent[0].body).toEqual({ page: 2, completed: false });
		} finally {
			progress.progressTimings.pageEveryMs = 5_000;
		}
	});

	it('a page still on its way is let land before the finish is sent', async () => {
		const { entry, series } = await komgaBook();
		let land!: () => void;
		hold = new Promise((r) => (land = r));
		await read(series, entry, 'page', 2);
		await read(series, entry, 'close');
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		await read(series, entry, 'finish', 3);
		await new Promise((r) => setTimeout(r, 50));
		expect(sent.map((s) => s.body)).toEqual([{ page: 3, completed: false }]);
		land();
		await progress.progressSettled();
		expect(sent.map((s) => s.body)).toEqual([{ page: 3, completed: false }, { completed: true }]);
	});

	it('a finished book paged through again stays finished, until it is marked unread', async () => {
		const { entry, series } = await komgaBook();
		await read(series, entry, 'finish', 3);
		await read(series, entry, 'page', 1);
		await progress.progressSettled();
		expect(sent.map((s) => s.body)).toEqual([{ completed: true }]);
		getDb().prepare(`UPDATE entries SET read_at = NULL WHERE id = ?`).run(entry);
		await read(series, entry, 'page', 1);
		await progress.progressSettled();
		expect(sent.at(-1)!.body).toEqual({ page: 2, completed: false });
		expect(sent).toHaveLength(2);
	});

	it('a page read offline before the last one read moves nothing back', async () => {
		const { entry, series } = await komgaBook();
		await read(series, entry, 'page', 3);
		await read(series, entry, 'page', 1, false, Date.now() - 3600_000);
		await progress.progressSettled();
		expect(sent.map((s) => s.body)).toEqual([{ page: 4, completed: false }]);
	});

	it('away, is asked once for each event and fails no reading', async () => {
		const { entry, series } = await komgaBook();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		komga.setDown(true);
		try {
			expect(await read(series, entry, 'finish', 3)).toEqual({ saved: true });
			await progress.progressSettled();
		} finally {
			komga.setDown(false);
		}
		expect(sent).toHaveLength(1);
		expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
			'[opds] progress for Komga not sent: ServerAway'
		]);
	});

	it('answering what it will not take is said once and fails no reading', async () => {
		const { entry, series } = await komgaBook();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		// The fake has no such route: it answers 404, as an old Komga would.
		expect(await read(series, entry, 'page', 1)).toEqual({ saved: true });
		await progress.progressSettled();
		await read(series, entry, 'page', 2);
		await progress.progressSettled();
		expect(sent).toHaveLength(2);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toContain('answered 404');
	});
});

describe('Kavita', () => {
	/** Its books' page stream as Kavita writes one: the book's ids in the query, the key in the path. */
	async function kavitaBook() {
		const b = await aBook(kavita, kavita.url, '/x/series-s1');
		const base = new URL(kavita.url).origin;
		getDb()
			.prepare(`UPDATE opds_books SET stream = 'pse', pages_href = ? WHERE entry_id = ?`)
			.run(
				`${base}/api/opds/{key}/image?libraryId=1&seriesId=2&volumeId=3&chapterId=4&pageNumber={pageNumber}`,
				b.entry
			);
		return b;
	}

	it('buys a token with the key once, then is sent the page from 0 with its ids', async () => {
		const { entry, series } = await kavitaBook();
		await read(series, entry, 'page', 2);
		await progress.progressSettled();
		await read(series, entry, 'page', 3);
		await progress.progressSettled();
		const [auth, ...posts] = sent;
		expect(auth.method).toBe('POST');
		const at = new URL(auth.url);
		expect(at.pathname).toBe('/api/Plugin/authenticate');
		expect(at.searchParams.get('apiKey')).toBe(KAVITA_KEY);
		expect(at.searchParams.get('pluginName')).toBe('tsundoku');
		expect(posts).toHaveLength(2);
		for (const p of posts) {
			expect(p.method).toBe('POST');
			expect(new URL(p.url).pathname).toBe('/api/Reader/progress');
			expect(p.headers.authorization).toBe('Bearer jwt-made-up');
		}
		expect(posts.map((p) => p.body)).toEqual([
			{ libraryId: 1, seriesId: 2, volumeId: 3, chapterId: 4, pageNum: 2 },
			{ libraryId: 1, seriesId: 2, volumeId: 3, chapterId: 4, pageNum: 3 }
		]);
	});

	it('a token that ran out is bought again once, and the page still goes', async () => {
		const { entry, series } = await kavitaBook();
		await read(series, entry, 'page', 1);
		await progress.progressSettled();
		goodToken = 'jwt-the-next';
		await read(series, entry, 'page', 2);
		await progress.progressSettled();
		expect(sent.map((s) => new URL(s.url).pathname.split('/').at(-1))).toEqual([
			'authenticate',
			'progress',
			'progress',
			'authenticate',
			'progress'
		]);
		expect(sent.at(-1)!.headers.authorization).toBe('Bearer jwt-the-next');
		expect(sent.at(-1)!.body).toMatchObject({ pageNum: 2 });
	});

	it('refusing the token it sold is not asked in a loop, and the key is never logged', async () => {
		const { entry, series } = await kavitaBook();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		sellsBad = true;
		await read(series, entry, 'page', 1);
		await progress.progressSettled();
		expect(sent).toHaveLength(2);
		expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
			expect.stringContaining('not sent: SignInRefused')
		]);
		expect(JSON.stringify(warn.mock.calls)).not.toContain(KAVITA_KEY);
	});

	it('a finished chapter is sent at its last page', async () => {
		const { entry, series } = await kavitaBook();
		await read(series, entry, 'finish', 1);
		await progress.progressSettled();
		const pages = getDb()
			.prepare(`SELECT page_count FROM opds_books WHERE entry_id = ?`)
			.get(entry) as { page_count: number };
		expect(sent.at(-1)!.body).toMatchObject({ pageNum: Math.max(pages.page_count, 2) });
	});

	it('is told with every page asked, read or kept offline, that asking is not reading', async () => {
		const { entry } = await kavitaBook();
		const asked: URL[] = [];
		const through = vi.mocked(globalThis.fetch).getMockImplementation()!;
		vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
			const url = new URL(String(input));
			if (!url.pathname.endsWith('/image')) return through(input, init);
			asked.push(url);
			return new Response(new Uint8Array(samplePage(10, 1)));
		});
		expect((await opdsPage(entry, 1))?.type).toBe('image/png');
		expect(asked.map((u) => u.searchParams.get('pageNumber'))).toEqual(['1']);
		keep.keepBook(entry);
		await vi.waitFor(() => expect(keep.keepState(entry)?.state).not.toBe('running'), {
			timeout: 20_000
		});
		expect(asked.length).toBeGreaterThan(2);
		expect(asked.map((u) => u.searchParams.get('saveProgress'))).toEqual(asked.map(() => 'false'));
		expect(asked[0].pathname).toBe(`/api/opds/${KAVITA_KEY}/image`);
	});

	it('a stream without the ids sends nothing', async () => {
		const { entry, series } = await aBook(kavita, kavita.url, '/x/series-s1');
		await read(series, entry, 'finish', 1);
		await progress.progressSettled();
		expect(sent).toEqual([]);
	});
});

describe('what is sent nothing', () => {
	it('Calibre-Web, which has no API for it', async () => {
		const { entry, series } = await aBook(calibre, new URL(calibre.url).host, '/opds/x/series-s1', [
			'basic',
			OPDS_USER,
			OPDS_PASSWORD
		]);
		await read(series, entry, 'page', 1);
		await read(series, entry, 'finish', 1);
		await progress.progressSettled();
		expect(sent).toEqual([]);
	});

	it('a book read incognito: nothing recorded, nothing sent', async () => {
		const { entry, series } = await komgaBook();
		expect(await read(series, entry, 'page', 1, true)).toEqual({ saved: false });
		expect(await read(series, entry, 'finish', 2, true)).toEqual({ saved: false });
		await progress.progressSettled();
		expect(sent).toEqual([]);
	});

	it('a book of no server', async () => {
		const root = getDb()
			.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Shelf', '/made-up', 0)`)
			.run().lastInsertRowid as number;
		const id = getDb()
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at) VALUES (?, 'Kite Ledger', 'manga', 1)`
			)
			.run(root).lastInsertRowid as number;
		const entry = getDb()
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 0, 'Ch. 1', 1)`
			)
			.run(id).lastInsertRowid as number;
		await read(id, entry, 'page', 1);
		await read(id, entry, 'finish', 1);
		await progress.progressSettled();
		expect(sent).toEqual([]);
	});
});
