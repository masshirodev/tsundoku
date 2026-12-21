import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PlannedSeries } from '$lib/import/plan';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';

const { getDb } = await import('$lib/server/db');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { forgetSourceUse } = await import('$lib/server/library-sources');
const { keepPreferences, setPreference } = await import('$lib/server/engine/extensions');
const browse = await import('$lib/server/engine/browse');
const { MAX_LISTS, MAX_TITLES, forgetTitle, keepList, keepTitle, keptList, keptTitle } =
	await import('$lib/server/engine/kept-answers');
const { sourceMangaId } = await import('$lib/server/engine/backend');
const { animeKeyOf, keyOf } = await import('$lib/library/downloads');

/**
 * What a source last answered, kept for the web edition's next visit
 * (doc/BROWSE.md, "While the engine starts"): written by an answer the route
 * asked to keep, drawn through the same rules as a fresh one.
 */

const SOURCE = '100';
let server: Server;
/** What the fake engine lists next, by method. */
let lists: Record<string, { url: string; title: string }[]> = {};
/** Holds the fake engine's next answers until it settles; `asked` says one is held. */
let hold: Promise<void> | null = null;
let asked = () => {};

const rows = () =>
	getDb().prepare(`SELECT source_id, what FROM kept_answers ORDER BY rowid`).all() as {
		source_id: string;
		what: string;
	}[];

function install(id = SOURCE, pkg = 'p') {
	getDb()
		.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, adult, handle, installed_at, updated_at)
			VALUES (?, ?, 'manga', 1, '1', '1.6', 0, 'h', 1, 1)`
		)
		.run(pkg, pkg);
	getDb()
		.prepare(`INSERT INTO engine_sources (id, pkg, name, lang) VALUES (?, ?, ?, 'en')`)
		.run(id, pkg, `Source ${id}`);
}

beforeAll(async () => {
	server = createServer((req, res) => {
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', async () => {
			asked();
			await hold;
			const { method, page } = JSON.parse(raw || '{}') as { method: string; page?: number };
			const mangas = (lists[method] ?? []).map((m) => ({
				...m,
				title: page && page > 1 ? `${m.title} p${page}` : m.title,
				thumbnail_url: 'http://127.0.0.1:8080/image/token'
			}));
			res
				.writeHead(200, { 'content-type': 'application/json' })
				.end(JSON.stringify({ mangas, hasNextPage: (page ?? 1) < 3 }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

beforeEach(() => {
	browse.forgetAll();
	getDb().exec(
		`DELETE FROM engine_extensions; DELETE FROM engine_preferences; DELETE FROM series;`
	);
	forgetSourceUse();
	install();
	lists = {
		getPopularManga: [
			{ url: '/a', title: 'Lantern Bay' },
			{ url: '/b', title: 'Paper Moths' }
		],
		getLatestManga: [{ url: '/c', title: 'Glass Orchard' }],
		getSearchManga: [{ url: '/d', title: 'Sought' }]
	};
});

const ask = (mode: 'popular' | 'latest' | 'filtered', o: { keep?: boolean; pages?: number } = {}) =>
	browse.shelf(SOURCE, mode, {
		pages: o.pages ?? 1,
		query: mode === 'filtered' ? 'sought' : '',
		reveal: false,
		keep: o.keep ?? true
	});
const titles = (mode: 'popular' | 'latest' | 'filtered', reveal = false) =>
	browse.keptShelf(SOURCE, mode, reveal)?.map((h) => h.title) ?? null;

describe('a source’s kept lists', () => {
	it('are page 1 of POPULAR and of LATEST, each its own, with no cover', async () => {
		expect(titles('popular')).toBeNull();
		await ask('popular', { pages: 3 });
		await ask('latest');
		expect(titles('popular')).toEqual(['Lantern Bay', 'Paper Moths']);
		expect(titles('latest')).toEqual(['Glass Orchard']);
		// The engine's image tokens die with it: none is kept, so none is asked for.
		expect(browse.keptShelf(SOURCE, 'popular', false)!.map((h) => h.cover)).toEqual(['', '']);
		expect(getDb().prepare(`SELECT answer FROM kept_answers`).all()).not.toEqual(
			expect.arrayContaining([{ answer: expect.stringContaining('image') }])
		);
	});

	it('never hold a search, and nothing the caller did not ask to keep', async () => {
		await ask('filtered');
		await ask('popular', { keep: false });
		expect(rows()).toEqual([]);
		expect(titles('filtered')).toBeNull();
	});

	it('are replaced by the next answer', async () => {
		await ask('popular');
		lists.getPopularManga = [{ url: '/e', title: 'Tin Harbour' }];
		browse.forgetAll();
		await ask('popular');
		expect(titles('popular')).toEqual(['Tin Harbour']);
		expect(rows()).toHaveLength(1);
	});

	it('leave out a series hidden since, and show it inside reveal', async () => {
		await ask('popular');
		const root = ensureRoot(getDb(), 'r', '/tmp/kept-root', false);
		const s: PlannedSeries = {
			originKey: `mihon:${SOURCE}:/b`,
			source: 'mihon',
			title: 'Paper Moths',
			kind: 'manga',
			rating: 0,
			favourite: false,
			hidden: true,
			shelves: [],
			tags: [],
			description: '',
			status: '',
			direction: null,
			addedAt: 1,
			sourceUrl: '/b',
			path: '',
			entries: []
		};
		writeSeries(s, { rootId: root, jobId: null, now: 1, markMissing: false }, getDb());
		forgetSourceUse();
		expect(titles('popular')).toEqual(['Lantern Bay']);
		expect(titles('popular', true)).toEqual(['Lantern Bay', 'Paper Moths']);
	});

	it('answer only for the settings they were asked with, and keep none of them in words', async () => {
		keepPreferences(SOURCE, [
			{ key: 'pass', editTextPreference: { title: 'P', summary: '', value: 'hunter2', text: '' } }
		] as never);
		await ask('popular');
		expect(titles('popular')).not.toBeNull();
		expect(JSON.stringify(getDb().prepare(`SELECT * FROM kept_answers`).all())).not.toContain(
			'hunter2'
		);
		setPreference(SOURCE, 'pass', 'other');
		expect(titles('popular')).toBeNull();
	});

	it('are not kept for settings saved while the source was answering', async () => {
		const pass = (value: string) => ({
			key: 'pass',
			editTextPreference: { title: 'P', summary: '', value, text: value }
		});
		keepPreferences(SOURCE, [pass('old')] as never);
		let answer = () => {};
		hold = new Promise((resolve) => (answer = resolve));
		const reached = new Promise<void>((resolve) => (asked = resolve));
		const keepOld = browse.titleKeeper(SOURCE, '100~abc');
		const call = ask('popular');
		await reached;
		// SETTINGS' own save: the value, then everything kept of the source goes.
		setPreference(SOURCE, 'pass', 'new');
		browse.forgetSource(SOURCE);
		answer();
		hold = null;
		expect((await call).hits).toHaveLength(2);
		keepOld('Lantern Bay');
		expect(titles('popular')).toBeNull();
		expect(browse.keptSeriesTitle(SOURCE, '100~abc')).toBeNull();
		// It was kept, under the settings it answers for.
		setPreference(SOURCE, 'pass', 'old');
		expect(titles('popular')).toEqual(['Lantern Bay', 'Paper Moths']);
		expect(browse.keptSeriesTitle(SOURCE, '100~abc')).toBe('Lantern Bay');
	});

	it('go when the source is forgotten, and with its extension', async () => {
		await ask('popular');
		browse.forgetSource(SOURCE);
		expect(rows()).toEqual([]);
		browse.forgetAll();
		await ask('popular');
		expect(rows()).toHaveLength(1);
		getDb().exec(`DELETE FROM engine_extensions WHERE pkg = 'p'`);
		expect(rows()).toEqual([]);
	});
});

describe('a previewed series’ kept title', () => {
	it('is its own source’s, and never a novel plugin’s', () => {
		browse.titleKeeper(SOURCE, '100~abc')('Lantern Bay');
		expect(browse.keptSeriesTitle(SOURCE, '100~abc')).toBe('Lantern Bay');
		expect(browse.keptSeriesTitle(SOURCE, '100~abd')).toBeNull();
		browse.titleKeeper('ln:x', 'ln:x~abc')('A Novel');
		expect(browse.keptSeriesTitle('ln:x', 'ln:x~abc')).toBeNull();
	});
});

describe('a forgotten series’ kept title', () => {
	it('goes by the series’ key, whatever memo its result’s URL carried, under any settings', () => {
		const memo = '/lantern|mangayomi-memo|eyJhIjoxfQ';
		const withMemo = sourceMangaId(SOURCE, memo);
		const plain = sourceMangaId(SOURCE, '/paper');
		keepTitle(SOURCE, withMemo, 'b', 'Lantern Bay');
		keepTitle(SOURCE, plain, 'a', 'Paper Moths');
		expect(keptTitle(SOURCE, withMemo, 'b')).toBe('Lantern Bay');
		// The key is the URL without its memo, as the series row holds it.
		expect(forgetTitle(keyOf(SOURCE, '/lantern'))).toBe(1);
		expect(keptTitle(SOURCE, withMemo, 'b')).toBeNull();
		expect(keptTitle(SOURCE, plain, 'a')).toBe('Paper Moths');
		// An anime series' key names the same source and URL its own way.
		expect(forgetTitle(animeKeyOf(SOURCE, '/paper'))).toBe(1);
		expect(keptTitle(SOURCE, plain, 'a')).toBeNull();
		// A key nothing was kept for, and lists, are left alone.
		keepTitle(SOURCE, plain, 'a', 'Paper Moths');
		expect(forgetTitle(keyOf(SOURCE, '/elsewhere'))).toBe(0);
		expect(forgetTitle(keyOf('999', '/paper'))).toBe(0);
		expect(keptTitle(SOURCE, plain, 'a')).toBe('Paper Moths');
	});
});

describe('the bounds', () => {
	it('keep the newest of each, and a title never pushes out a list', () => {
		for (let i = 0; i <= MAX_LISTS; i++) {
			install(`s${i}`, `p${i}`);
			keepList(`s${i}`, 'popular', '', [{ url: '/x', title: `T${i}` }]);
		}
		expect(rows()).toHaveLength(MAX_LISTS);
		expect(keptList('s0', 'popular', '')).toBeNull();
		expect(keptList('s1', 'popular', '')).not.toBeNull();
		for (let i = 0; i <= MAX_TITLES; i++) keepTitle(SOURCE, `${i}`, '', `T${i}`);
		expect(rows()).toHaveLength(MAX_LISTS + MAX_TITLES);
		expect(keptTitle(SOURCE, '0', '')).toBeNull();
		expect(keptTitle(SOURCE, `${MAX_TITLES}`, '')).toBe(`T${MAX_TITLES}`);
	});

	it('an answer kept again is the newest again', () => {
		for (let i = 0; i < MAX_LISTS; i++) {
			install(`s${i}`, `p${i}`);
			keepList(`s${i}`, 'popular', '', [{ url: '/x', title: 'T' }]);
		}
		const later = Date.now() + 2 * 60 * 60 * 1000;
		keepList('s0', 'popular', '', [{ url: '/x', title: 'T' }], later);
		install('new', 'new');
		keepList('new', 'popular', '', [{ url: '/x', title: 'T' }], later);
		expect(keptList('s0', 'popular', '')).not.toBeNull();
		expect(keptList('s1', 'popular', '')).toBeNull();
	});

	it('a source that is gone, or an answer too long, is passed over without a word', () => {
		expect(() => keepList('gone', 'popular', '', [{ url: '/x', title: 'T' }])).not.toThrow();
		keepList(SOURCE, 'popular', '', [{ url: '/x', title: 'T'.repeat(300_000) }]);
		expect(rows()).toEqual([]);
	});
});
