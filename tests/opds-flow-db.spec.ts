/**
 * OPDS's screens' server half (src/lib/server/opds/add.ts, views.ts,
 * remove.ts; doc/OPDS.md): CHECK and ADD THE SERVER by ticket, the sign-in
 * asked only on a 401, a key never shown whole; a server's page and a series
 * as BROWSE draws them, hidden kept out; REMOVE keeping or taking out its
 * series, and adding it again bringing them back; KEEP OFFLINE on a series;
 * GET STARTED's 01 ticked by a server. Against the fake servers
 * (tests/helpers/opds-server.ts), never a real one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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
const work = mkdtempSync(join(tmpdir(), 'tsundoku-opds-flow-'));
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const { getDb } = await import('$lib/server/db');
const servers = await import('$lib/server/opds/servers');
const client = await import('$lib/server/opds/client');
const library = await import('$lib/server/opds/library');
const keep = await import('$lib/server/opds/keep');
const read = await import('$lib/server/opds/read');
const add = await import('$lib/server/opds/add');
const views = await import('$lib/server/opds/views');
const remove = await import('$lib/server/opds/remove');
const { startFacts } = await import('$lib/server/start');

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

beforeEach(() => {
	getDb().exec(
		`DELETE FROM opds_servers; DELETE FROM series; DELETE FROM tombstones; DELETE FROM remembered_series;`
	);
	keep.forgetKeeps();
	read.forgetOpdsPages();
	add.forgetHeld();
	for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) client.forgetServer(id);
});

const host = (s: OpdsServer) => new URL(s.url).host;
const asked = (address: string, way = '', user = '', secret = '') => ({
	address,
	way,
	user,
	secret
});

async function until<T>(get: () => T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = get();
		if (ok(v) || Date.now() > end) return v;
		await new Promise((r) => setTimeout(r, 20));
	}
}

async function addKomga() {
	const c = await add.check(asked(host(komga), 'basic', OPDS_USER, OPDS_PASSWORD));
	if ('refused' in c) throw new Error(c.refused);
	expect(c.result.kind).toBe('found');
	return add.addHeld(c.ticket!, '')!;
}

describe('CHECK and ADD THE SERVER', () => {
	it('says where an address is, and refuses what is no address', () => {
		const w = add.whereIs(host(komga));
		expect(w).toMatchObject({ ownNetwork: true, key: false });
		expect('refused' in add.whereIs('')).toBe(true);
	});

	it('asks for a sign-in only once the server answers 401, and refuses a wrong one', async () => {
		const first = await add.check(asked(host(komga)));
		if ('refused' in first) throw new Error(first.refused);
		expect(first.result.kind).toBe('sign-in');
		expect(first.ticket).toBeNull();
		const wrong = await add.check(asked(host(komga), 'basic', OPDS_USER, 'wrong'));
		if ('refused' in wrong) throw new Error(wrong.refused);
		expect(wrong.result.kind).not.toBe('found');
		expect(wrong.ticket).toBeNull();
	});

	it('holds what it found under a ticket, used once, and never shows the password', async () => {
		const c = await add.check(asked(host(komga), 'basic', OPDS_USER, OPDS_PASSWORD));
		if ('refused' in c) throw new Error(c.refused);
		expect(JSON.stringify(c)).not.toContain(OPDS_PASSWORD);
		expect(c.signIn).toMatchObject({ kind: 'basic' });
		const s = add.addHeld(c.ticket!, 'Home shelf');
		expect(s?.name).toBe('Home shelf');
		expect(add.addHeld(c.ticket!, 'again')).toBeNull();
		expect(add.addHeld('no-such-ticket', 'x')).toBeNull();
	});

	it('shows a key in the address by its last four, everywhere the page sees it', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		expect(c.where.key).toBe(true);
		expect(JSON.stringify(c)).not.toContain(KAVITA_KEY);
		const s = add.addHeld(c.ticket!, '')!;
		const row = views.serverRows(false).find((r) => r.id === s.id)!;
		expect(row.keyEnds).toBe(KAVITA_KEY.slice(-4));
		expect(JSON.stringify(row)).not.toContain(KAVITA_KEY);
	});

	it('changes the sign-in only once the server takes it', async () => {
		const s = await addKomga();
		const bad = await add.recheck(s.id, { way: 'basic', user: OPDS_USER, secret: 'wrong' });
		expect(bad.ok).toBe(false);
		expect(servers.serverById(s.id)!.signIn).toMatchObject({ password: OPDS_PASSWORD });
		const good = await add.recheck(s.id, { way: 'basic', user: OPDS_USER, secret: OPDS_PASSWORD });
		expect(good).toEqual({ ok: true });
		expect((await add.recheck(999, {})).ok).toBe(false);
	});
});

describe('a server’s page', () => {
	it('draws HOME from the root, a tab as tiles or rows, and a search', async () => {
		const s = await addKomga();
		const home = await views.serverPage(
			s,
			{ tab: null, feed: null, q: null, pages: 1, fromRow: false },
			false
		);
		expect(home.mode).toBe('home');
		expect(home.search).toBe(true);
		expect(home.sections.length).toBeGreaterThan(0);
		const tiles = home.sections.flatMap((x) => x.tiles);
		expect(tiles.some((t) => t.title.startsWith('Lantern Harbor'))).toBe(true);
		// Every address leaving for the page is a kept one, never with a sign-in.
		expect(JSON.stringify(home)).not.toContain(OPDS_PASSWORD);
		const found = await views.serverPage(
			s,
			{ tab: null, feed: null, q: 'orchard', pages: 1, fromRow: false },
			false
		);
		expect(found.mode).toBe('search');
		expect(JSON.stringify(found)).toContain('Quiet Orchard');
	});

	it('goes to the series page from a row whose feed holds only books', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const p = await views.serverPage(
			s,
			{ tab: null, feed: `${kavita.url}/x/series-s1`, q: null, pages: 1, fromRow: true },
			false
		);
		expect(p.seriesFeed).not.toBeNull();
		expect(p.seriesFeed).not.toContain(KAVITA_KEY);
	});

	it('says why a server waits: away, or its sign-in refused', () => {
		expect(views.troubleOf(new client.ServerAway('gone')).kind).toBe('away');
		expect(views.troubleOf(new client.SignInRefused()).kind).toBe('sign-in');
		expect(views.troubleOf(new Error('x')).kind).toBe('away');
		expect(views.troubleOf('x').message).toBe('x');
	});

	it('draws a series with how each book reads, and IN LIBRARY once added, hidden kept out', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const href = `${kavita.url}/x/series-s1`;
		const before = await views.seriesView(s, { feed: href, book: null }, false);
		expect(before.title).toBe('Lantern Harbor');
		expect(before.inLibrary).toBeNull();
		expect(before.books.map((b) => b.how.way)).toEqual(['pages', 'pages', 'pages']);
		const id = library.addSeries(s, href, await client.feedOf(s, href));
		const after = await views.seriesView(s, { feed: href, book: null }, false);
		expect(after.inLibrary).toEqual({ id, inLibrary: true });
		expect(after.books[0].entry?.available).toBe(false);
		expect(views.serverRows(false).find((r) => r.id === s.id)!.seriesHere).toBe(1);
		getDb().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
		const hidden = await views.seriesView(s, { feed: href, book: null }, false);
		expect(hidden.inLibrary).toBeNull();
		expect(views.serverRows(false).find((r) => r.id === s.id)!.seriesHere).toBe(0);
		expect(views.serverRows(true).find((r) => r.id === s.id)!.seriesHere).toBe(1);
	});
});

describe('REMOVE, and adding again', () => {
	it('keeps its series by default, and takes them out when asked, remembered', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const href = `${kavita.url}/x/series-s1`;
		library.addSeries(s, href, await client.feedOf(s, href));
		expect(remove.seriesOfServer(s.id)).toHaveLength(1);
		expect(remove.removeServer(999, true)).toBe(0);

		const again = await add.check(asked(kavita.url));
		if ('refused' in again) throw new Error(again.refused);
		expect(remove.removeServer(s.id, false)).toBe(0);
		expect(getDb().prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 1 });

		const t = add.addHeld(again.ticket!, '')!;
		expect(remove.removeServer(t.id, true)).toBe(1);
		expect(getDb().prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 0 });
		expect(
			getDb()
				.prepare(`SELECT COUNT(*) AS n FROM remembered_series WHERE origin_key LIKE 'opds:%'`)
				.get()
		).toEqual({ n: 1 });

		const third = await add.check(asked(kavita.url));
		if ('refused' in third) throw new Error(third.refused);
		const u = add.addHeld(third.ticket!, '')!;
		expect(await remove.bringBack(u)).toBe(1);
		const back = getDb().prepare(`SELECT title, in_library FROM series`).all();
		expect(back).toEqual([{ title: 'Lantern Harbor', in_library: 1 }]);
	});

	it('brings a browsing record back as a record, never into the library', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const href = `${kavita.url}/x/series-s1`;
		library.addSeries(s, href, await client.feedOf(s, href), { browsing: true });
		expect(remove.removeServer(s.id, true)).toBe(1);
		const again = await add.check(asked(kavita.url));
		if ('refused' in again) throw new Error(again.refused);
		const t = add.addHeld(again.ticket!, '')!;
		expect(await remove.bringBack(t)).toBe(1);
		expect(getDb().prepare(`SELECT in_library FROM series`).all()).toEqual([{ in_library: 0 }]);
	});
});

describe('KEEP OFFLINE on a series in the library', () => {
	it('keeps every book the server serves, one after another', async () => {
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const href = `${kavita.url}/x/series-s1`;
		const id = library.addSeries(s, href, await client.feedOf(s, href));
		expect(library.libraryOpds(id)).toMatchObject({
			server: s.name,
			keepable: 3,
			kept: 0,
			files: []
		});
		keep.keepSeries(id);
		expect(keep.seriesKeepState(id)).toMatchObject({ of: 3 });
		await until(
			() => keep.seriesKeepState(id),
			(v) => v === null,
			15_000
		);
		expect(library.libraryOpds(id)).toMatchObject({ keepable: 0, kept: 3 });
		const folder = library.seriesFolder(
			getDb().prepare(`SELECT origin_key FROM series WHERE id = ?`).pluck().get(id) as string
		);
		expect(existsSync(folder)).toBe(true);
		// Nothing left to keep: nothing starts.
		keep.keepSeries(id);
		expect(keep.seriesKeepState(id)).toBeNull();
	});

	it('lists a book sent whole as one its row downloads first, and stops on CANCEL', async () => {
		const c = await add.check(asked(`${host(calibre)}/opds`, 'basic', OPDS_USER, OPDS_PASSWORD));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		const href = `${calibre.url}/opds/x/series-s3`;
		const feed = await client.feedOf(s, href);
		const id = library.addSeries(s, href, feed);
		const o = library.libraryOpds(id)!;
		// Vol. 1 to 3 are sent whole and download first, Vol. 2 a CBR among
		// them; Vol. 4, an EPUB, is listed and never downloaded.
		expect(o.keepable).toBe(3);
		expect(o.files).toHaveLength(3);
		keep.keepSeries(id);
		keep.cancelSeriesKeep(id);
		await until(
			() => keep.seriesKeepState(id),
			(v) => v === null,
			15_000
		);
		expect(library.libraryOpds(id)!.kept).toBeLessThan(3);
		keep.cancelSeriesKeep(id);
		expect(library.libraryOpds(123456)).toBeNull();
	});
});

describe('GET STARTED', () => {
	it('ticks 01 on a server added, and a server’s series is the library’s, not a find', async () => {
		expect(startFacts(false).servers).toBe(0);
		const c = await add.check(asked(kavita.url));
		if ('refused' in c) throw new Error(c.refused);
		const s = add.addHeld(c.ticket!, '')!;
		expect(startFacts(false).servers).toBe(1);
		const href = `${kavita.url}/x/series-s1`;
		library.addSeries(s, href, await client.feedOf(s, href));
		const f = startFacts(false);
		expect(f.added).toBe(0);
		expect(f.series).toBe(1);
	});
});
