/**
 * OPDS's server half (src/lib/server/opds/; doc/OPDS.md): the servers kept,
 * their sign-in on every request and on nothing else, ADD and what it keeps,
 * reading page by page (PSE and a 2.0 manifest), keeping a book offline, a
 * book sent whole, SAME TITLE, and a cover asked with the sign-in. Against the
 * fake servers (tests/helpers/opds-server.ts), never a real one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	KAVITA_KEY,
	OPDS_PASSWORD,
	OPDS_USER,
	cbzBytes,
	LIBRARY,
	pageBytes,
	startOpdsServer,
	wholeBytes,
	type OpdsServer
} from './helpers/opds-server';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-opds-'));
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const { getDb } = await import('$lib/server/db');
const { parseAddress } = await import('$lib/opds/address');
const { checkServer } = await import('$lib/opds/check');
const servers = await import('$lib/server/opds/servers');
const client = await import('$lib/server/opds/client');
const library = await import('$lib/server/opds/library');
const read = await import('$lib/server/opds/read');
const keep = await import('$lib/server/opds/keep');
const online = await import('$lib/server/pages/online');
const { manifest, readPage } = await import('$lib/server/pages');
const { knownSecrets } = await import('$lib/server/secrets');

type Found = Extract<Awaited<ReturnType<typeof checkServer>>, { kind: 'found' }>;
const BASIC = { kind: 'basic' as const, user: OPDS_USER, password: OPDS_PASSWORD };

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

async function added(s: OpdsServer, signIn: Parameters<typeof checkServer>[2] = undefined) {
	const a = parseAddress(s.url);
	if (typeof a === 'string') throw new Error(a);
	const r = await checkServer(a, (u, i) => fetch(u, i), signIn);
	expect(r.kind).toBe('found');
	return servers.addServer(r as Found, '', signIn ?? { kind: 'none' });
}

async function until<T>(get: () => T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = get();
		if (ok(v) || Date.now() > end) return v;
		await new Promise((r) => setTimeout(r, 20));
	}
}

beforeEach(() => {
	const db = getDb();
	db.exec(`DELETE FROM opds_servers; DELETE FROM series; DELETE FROM tombstones;`);
	keep.forgetKeeps();
	read.forgetOpdsPages();
	for (const s of servers.listServers()) client.forgetServer(s.id);
	for (const id of [1, 2, 3, 4, 5, 6]) client.forgetServer(id);
});

describe('the servers kept', () => {
	it('keeps a server with its sign-in, shows a key by its last four, and lists every secret for the report', async () => {
		const k = await added(komga, BASIC);
		expect(k).toMatchObject({ name: 'Komga', version: '2.0', signIn: BASIC, pages: true });
		const v = await added(kavita);
		expect(servers.keyOf(v)).toBe(KAVITA_KEY);
		expect(servers.shownCatalog(v)).not.toContain(KAVITA_KEY);
		expect(servers.shownCatalog(v)).toContain(KAVITA_KEY.slice(-4));
		expect(servers.keptAddress(v, `${kavita.url}/x/latest`)).toContain('{key}');
		expect(servers.liveAddress(v, servers.keptAddress(v, `${kavita.url}/x/latest`))).toBe(
			`${kavita.url}/x/latest`
		);
		const secrets = knownSecrets();
		expect(secrets).toContain(OPDS_PASSWORD);
		expect(secrets).toContain(KAVITA_KEY);
	});

	it('finds the server a kept address belongs to by origin and the longest shared path', async () => {
		const k = await added(komga, BASIC);
		expect(servers.serverFor(`${komga.url}/opds/v2/series/s1`)?.id).toBe(k.id);
		expect(servers.serverFor('http://elsewhere.invalid/opds/v2/series/s1')).toBeNull();
	});

	it('changes the sign-in and the name, and forgets a removed server', async () => {
		const k = await added(komga, BASIC);
		servers.setSignIn(k.id, { kind: 'key', key: 'k' });
		servers.renameServer(k.id, '  Den  ');
		expect(servers.serverById(k.id)).toMatchObject({
			name: 'Den',
			signIn: { kind: 'key', key: 'k' }
		});
		servers.deleteServer(k.id);
		expect(servers.serverParam(String(k.id))).toBeNull();
		expect(servers.serverParam('nope')).toBeNull();
	});
});

describe('asking a server', () => {
	it('sends its sign-in, and nothing to another origin', async () => {
		const k = await added(komga, BASIC);
		komga.requests.length = 0;
		await client.feedOf(k, `${komga.url}/opds/v2/series`);
		expect(komga.requests.at(-1)?.headers.authorization).toMatch(/^Basic /);
		await expect(client.askServer(k, 'http://elsewhere.invalid/x')).rejects.toBeInstanceOf(
			client.NotThisServer
		);
	});

	it('says the sign-in was refused on a 401, and the server away when nothing answers', async () => {
		const k = await added(komga, BASIC);
		servers.setSignIn(k.id, { kind: 'basic', user: OPDS_USER, password: 'wrong' });
		await expect(
			client.askServer(servers.serverById(k.id)!, `${komga.url}/opds/v2/series`)
		).rejects.toBeInstanceOf(client.SignInRefused);
		komga.setDown(true);
		try {
			await expect(client.askServer(k, `${komga.url}/opds/v2/series`)).rejects.toBeInstanceOf(
				client.ServerAway
			);
			expect(servers.serverById(k.id)?.failedAt).not.toBeNull();
		} finally {
			komga.setDown(false);
		}
	});

	it('walks MORE through a feed’s next pages, and finds search by OpenSearch or a template', async () => {
		const v = await added(kavita);
		const one = await client.feedPages(v, `${kavita.url}/x/series`, 1);
		expect(one.feed.nav).toHaveLength(2);
		expect(one.more).toBe(true);
		const all = await client.feedPages(v, `${kavita.url}/x/series`, 2);
		expect(all.feed.nav.map((n) => n.title)).toEqual(LIBRARY.map((s) => s.title));
		expect(all.more).toBe(false);
		const root = await client.feedOf(v, v.catalog);
		const href = await client.searchHref(v, root, 'comet');
		expect(href).toContain('{key}');
		const hits = await client.feedOf(v, href!);
		expect(hits.nav.map((n) => n.title)).toEqual(['Paper Comet']);

		const c = await added(calibre, BASIC);
		const croot = await client.feedOf(c, c.catalog);
		const chref = await client.searchHref(c, croot, 'orchard');
		expect((await client.feedOf(c, chref!)).nav.map((n) => n.title)).toEqual(['Quiet Orchard']);
	});
});

describe('ADD and reading page by page', () => {
	it('adds a series with an entry per book, nothing downloaded, and reads its pages over PSE', async () => {
		const v = await added(kavita);
		const href = `${kavita.url}/x/series-s1`;
		const feed = await client.feedOf(v, href);
		const id = library.addSeries(v, href, feed);
		const row = getDb()
			.prepare(`SELECT title, source, origin_key, in_library FROM series WHERE id = ?`)
			.get(id) as { title: string; source: string; origin_key: string; in_library: number };
		expect(row).toMatchObject({ title: 'Lantern Harbor', source: 'opds', in_library: 1 });
		// The ADD's own moment, in the claim's column beside NEW's clock (`markAdded`).
		expect(
			getDb().prepare(`SELECT add_claim_at = arrived_at AS same FROM series WHERE id = ?`).get(id)
		).toEqual({ same: 1 });
		// The key is kept out of every address but the server's own row.
		expect(row.origin_key).not.toContain(KAVITA_KEY);
		expect(library.seriesOfFeed(v, href)).toEqual({ id, inLibrary: true });
		const books = library.entriesOfBooks(id, row.origin_key);
		expect([...books.keys()]).toEqual(['urn:fake:b11', 'urn:fake:b12', 'urn:fake:b13']);
		const first = books.get('urn:fake:b11')!;
		expect(first.available).toBe(false);

		expect(online.readsOnline(first.id)).toBe(true);
		const m = await online.onlineManifest(first.id);
		expect(m).toMatchObject({ version: `online-opds-${v.id}`, online: true });
		expect(m!.pages).toHaveLength(4);
		const p = await online.readOnlinePage(first.id, 2);
		// Kavita says image/jpeg; the bytes say PNG, and the bytes win.
		expect(p?.type).toBe('image/png');
		expect(Buffer.compare(p!.body, pageBytes('b11', 2))).toBe(0);
		expect(await read.opdsPage(first.id, 9)).toBeNull();

		// A CBR streamed by page is read the same way.
		expect(online.readsOnline(books.get('urn:fake:b13')!.id)).toBe(true);
	});

	it('reads a 2.0 book from its manifest, counting Komga’s pages from 1', async () => {
		const k = await added(komga, BASIC);
		const href = `${komga.url}/opds/v2/series/s2`;
		const id = library.addSeries(k, href, await client.feedOf(k, href));
		const key = library.seriesKey(k, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b21')!;
		const m = await read.opdsManifest(b.id);
		expect(m.pages).toHaveLength(3);
		const p = await read.opdsPage(b.id, 0);
		expect(Buffer.compare(p!.body, pageBytes('b21', 0))).toBe(0);
	});

	it('keeps READ before ADD a browsing record, and ADD after it promotes the same series', async () => {
		const v = await added(kavita);
		const href = `${kavita.url}/x/series-s2`;
		const feed = await client.feedOf(v, href);
		const id = library.addSeries(v, href, feed, { browsing: true });
		expect(library.seriesOfFeed(v, href)).toEqual({ id, inLibrary: false });
		expect(library.addSeries(v, href, feed)).toBe(id);
		expect(library.seriesOfFeed(v, href)).toEqual({ id, inLibrary: true });
		// The promotion is an ADD: its own moment, in the claim's column too (`keepOrPromote`).
		expect(
			getDb().prepare(`SELECT add_claim_at = arrived_at AS same FROM series WHERE id = ?`).get(id)
		).toEqual({ same: 1 });
	});

	it('adds a deleted series back on ADD, and lifts its tombstones (doc/DELETING.md)', async () => {
		const { deleteSeries } = await import('$lib/server/delete');
		const v = await added(kavita);
		const href = `${kavita.url}/x/series-s2`;
		const feed = await client.feedOf(v, href);
		const first = library.addSeries(v, href, feed);
		await deleteSeries([first], true);
		const key = library.seriesKey(v, href);
		const buried = () => !!getDb().prepare(`SELECT 1 FROM tombstones WHERE key = ?`).get(key);
		expect(buried()).toBe(true);
		// READ before ADD writes the record past them, and leaves them.
		const record = library.addSeries(v, href, feed, { browsing: true });
		expect(library.seriesOfFeed(v, href)).toEqual({ id: record, inLibrary: false });
		expect(buried()).toBe(true);
		expect(library.addSeries(v, href, feed)).toBe(record);
		expect(library.seriesOfFeed(v, href)).toEqual({ id: record, inLibrary: true });
		expect(buried()).toBe(false);
	});

	it('makes a book whose series the feed doesn’t name a series of its own', async () => {
		const v = await added(kavita);
		const href = `${kavita.url}/x/latest`;
		const feed = await client.feedOf(v, href);
		const id = library.addSeries(v, href, feed, { alone: 'urn:fake:b22' });
		expect(library.seriesOfFeed(v, href, 'urn:fake:b22')).toEqual({ id, inLibrary: true });
		expect(library.feedOfKey(library.seriesKey(v, href, 'urn:fake:b22'))).toEqual({
			feed: servers.keptAddress(v, href),
			book: 'urn:fake:b22'
		});
	});

	it('says SAME TITLE when another source holds a series by that title, and stays quiet for itself', async () => {
		const v = await added(kavita);
		const k = await added(komga, BASIC);
		const vh = `${kavita.url}/x/series-s3`;
		const kh = `${komga.url}/opds/v2/series/s3`;
		library.addSeries(v, vh, await client.feedOf(v, vh));
		const key = library.seriesKey(k, kh);
		expect(library.sameTitleElsewhere(key, 'Quiet Orchard', false)).toEqual({ from: 'Kavita' });
		expect(library.sameTitleElsewhere(library.seriesKey(v, vh), 'Quiet Orchard', false)).toBeNull();
	});

	it('stops reading online once no server holding the series is added', async () => {
		const v = await added(kavita);
		const href = `${kavita.url}/x/series-s1`;
		const id = library.addSeries(v, href, await client.feedOf(v, href));
		const e = [...library.entriesOfBooks(id, library.seriesKey(v, href)).values()][0];
		servers.deleteServer(v.id);
		expect(online.readsOnline(e.id)).toBe(false);
		expect(library.serverOfSeries(id)).toBeNull();
		// Added again, with the same key, the series is read again.
		const again = await added(kavita);
		expect(library.serverOfSeries(id)?.id).toBe(again.id);
	});
});

describe('keeping a book', () => {
	it('keeps a streamed book offline as a CBZ, after which it is read from the file', async () => {
		const v = await added(kavita);
		const href = `${kavita.url}/x/series-s1`;
		const id = library.addSeries(v, href, await client.feedOf(v, href));
		const key = library.seriesKey(v, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b13')!;
		expect(keep.keepBook(b.id)?.state).toBe('running');
		const done = await until(
			() => keep.keepState(b.id),
			(s) => s?.state !== 'running'
		);
		expect(done).toMatchObject({ state: 'done' });
		const e = getDb().prepare(`SELECT available, file FROM entries WHERE id = ?`).get(b.id) as {
			available: number;
			file: string;
		};
		expect(e).toEqual({ available: 1, file: `${b.id}.cbz` });
		const path = join(library.seriesFolder(key), e.file);
		expect(existsSync(path)).toBe(true);
		expect(existsSync(`${path}.partial`)).toBe(false);
		expect(online.readsOnline(b.id)).toBe(false);
		expect(keep.keptOffline()).toMatchObject({ books: 1 });
		expect(keep.forgetKept([b.id])).toBe(1);
		expect(existsSync(path)).toBe(false);
		expect(online.readsOnline(b.id)).toBe(true);
	});

	it('downloads a book sent whole in pieces, and the file is the server’s byte for byte', async () => {
		keep.forgetKeeps(1000);
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s3`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b33')!;
		// Calibre-Web streams nothing: the book is read from its file only.
		expect(online.readsOnline(b.id)).toBe(false);
		calibre.requests.length = 0;
		keep.keepBook(b.id);
		const done = await until(
			() => keep.keepState(b.id),
			(s) => s?.state !== 'running'
		);
		expect(done?.state).toBe('done');
		const want = cbzBytes(LIBRARY[2].books[2]);
		expect(done?.total).toBe(want.length);
		const got = readFileSync(join(library.seriesFolder(key), `${b.id}.cbz`));
		expect(Buffer.compare(got, want)).toBe(0);
		const ranges = calibre.requests.filter((r) => r.headers.range).length;
		expect(ranges).toBe(Math.ceil(want.length / 1000));
		expect(calibre.requests.every((r) => r.headers.authorization)).toBe(true);
	});

	it('downloads a CBR sent whole in pieces, keeps it under its own name, and reads its pages from it', async () => {
		keep.forgetKeeps(1000);
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s3`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b32')!;
		calibre.requests.length = 0;
		expect(keep.keepBook(b.id)?.state).toBe('running');
		const done = await until(
			() => keep.keepState(b.id),
			(s) => s?.state !== 'running'
		);
		expect(done?.state).toBe('done');
		const want = wholeBytes(LIBRARY[2].books[1], 'cbr');
		expect(done?.total).toBe(want.length);
		const e = getDb().prepare(`SELECT available, file FROM entries WHERE id = ?`).get(b.id) as {
			available: number;
			file: string;
		};
		// The server's file, under its own format's name.
		expect(e).toEqual({ available: 1, file: `${b.id}.cbr` });
		const path = join(library.seriesFolder(key), e.file);
		expect(Buffer.compare(readFileSync(path), want)).toBe(0);
		expect(existsSync(`${path}.partial`)).toBe(false);
		const ranges = calibre.requests.filter((r) => r.headers.range).length;
		expect(ranges).toBe(Math.ceil(want.length / 1000));
		expect(calibre.requests.every((r) => r.headers.authorization)).toBe(true);
		// Read as any comic is: told by its bytes, unpacked once, each page its own picture.
		expect((await manifest(b.id, false))?.pages).toHaveLength(3);
		for (const i of [0, 1, 2]) {
			const p = (await readPage(b.id, i, false))!;
			const out: Buffer[] = [];
			for await (const chunk of p.body as AsyncIterable<Buffer>) out.push(chunk);
			expect(p.type).toBe('image/png');
			expect(Buffer.compare(Buffer.concat(out), pageBytes('b32', i))).toBe(0);
		}
	});

	it('downloads a PDF sent whole under its own name, and a computer reads its pages of one JPEG each', async () => {
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s2`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b22')!;
		expect(keep.keepBook(b.id)?.state).toBe('running');
		const done = await until(
			() => keep.keepState(b.id),
			(s) => s?.state !== 'running'
		);
		expect(done?.state).toBe('done');
		const e = getDb().prepare(`SELECT file FROM entries WHERE id = ?`).get(b.id) as {
			file: string;
		};
		expect(e.file).toBe(`${b.id}.pdf`);
		const want = wholeBytes(LIBRARY[1].books[1], 'pdf');
		const path = join(library.seriesFolder(key), e.file);
		expect(Buffer.compare(readFileSync(path), want)).toBe(0);
		// tide-charts.pdf's own three pages, not the book's two: Calibre-Web streams nothing.
		expect((await manifest(b.id, false))?.pages).toHaveLength(3);
		expect((await readPage(b.id, 0, false))?.type).toBe('image/jpeg');
	});

	it('names the books not read here yet for the library’s series page: an EPUB sent whole', async () => {
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s3`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const books = library.entriesOfBooks(id, key);
		const [one, two, three, four] = [
			'urn:fake:b31',
			'urn:fake:b32',
			'urn:fake:b33',
			'urn:fake:b34'
		].map((u) => books.get(u)!.id);
		// Calibre-Web sends every book whole: the CBZs and the CBR download
		// first, and the EPUB (Vol. 4, as the server lists it) reads nowhere.
		expect(library.libraryOpds(id)).toMatchObject({
			files: [one, two, three],
			notYet: [four],
			keepable: 3,
			kept: 0
		});
		// A stored book whose file turns into an EPUB leaves the files: Vol. 1
		// is given one, the way the room case above rewrites its size.
		getDb()
			.prepare(
				`UPDATE opds_books SET files = json_array(json_object('href', ?, 'type', 'application/epub+zip', 'format', 'epub', 'size', 12)) WHERE entry_id = ?`
			)
			.run(`${calibre.url}/opds/x/b31.epub`, one);
		expect(library.libraryOpds(id)).toMatchObject({
			files: [two, three],
			notYet: [one, four],
			keepable: 2
		});
		// A kept book is read from its file, whatever the server sends.
		getDb().prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(four);
		expect(library.libraryOpds(id)).toMatchObject({ notYet: [one], kept: 1 });
	});

	it('refuses a book bigger than the room left, and keeps nothing of a failed one', async () => {
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s3`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b31')!;
		getDb()
			.prepare(
				`UPDATE opds_books SET files = json_set(files, '$[0].size', 1e18) WHERE entry_id = ?`
			)
			.run(b.id);
		keep.keepBook(b.id);
		expect(
			(
				await until(
					() => keep.keepState(b.id),
					(s) => s?.state !== 'running'
				)
			)?.state
		).toBe('too-big');

		const other = library.entriesOfBooks(id, key).get('urn:fake:b34')!;
		// An EPUB sent whole is NOT READ YET: nothing to download.
		keep.keepBook(other.id);
		const failed = await until(
			() => keep.keepState(other.id),
			(s) => s?.state !== 'running'
		);
		expect(failed?.state).toBe('failed');
		// No file of it at all, under any name.
		const dir = library.seriesFolder(key);
		const names = existsSync(dir) ? readdirSync(dir) : [];
		expect(names.filter((n) => n.startsWith(`${other.id}.`))).toEqual([]);
	});

	it('stops on CANCEL and keeps nothing', async () => {
		keep.forgetKeeps(100);
		const c = await added(calibre, BASIC);
		const href = `${calibre.url}/opds/x/series-s3`;
		const id = library.addSeries(c, href, await client.feedOf(c, href));
		const key = library.seriesKey(c, href);
		const b = library.entriesOfBooks(id, key).get('urn:fake:b31')!;
		keep.keepBook(b.id);
		keep.cancelKeep(b.id);
		const s = await until(
			() => keep.keepState(b.id),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('cancelled');
		expect(existsSync(join(library.seriesFolder(key), `${b.id}.cbz`))).toBe(false);
		expect(existsSync(join(library.seriesFolder(key), `${b.id}.cbz.partial`))).toBe(false);
	});
});

describe('covers', () => {
	it('asks a server’s cover with its sign-in', async () => {
		const { refreshCovers } = await import('$lib/server/covers');
		const k = await added(komga, BASIC);
		const href = `${komga.url}/opds/v2/series/s1`;
		const id = library.addSeries(k, href, await client.feedOf(k, href));
		komga.requests.length = 0;
		await refreshCovers({ ids: [id], remote: true });
		const asked = komga.requests.filter((r) => r.url.includes('/pages/'));
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.every((r) => r.headers.authorization)).toBe(true);
	});
});
