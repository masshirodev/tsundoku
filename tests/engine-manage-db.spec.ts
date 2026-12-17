import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_EXT_FILTERS, type ExtFilters } from '../src/lib/library/ext-filters';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PlannedSeries } from '$lib/import/plan';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const store = mkdtempSync(join(tmpdir(), 'tsundoku-manage-store-'));
process.env.ENGINE_STORE = store;

const { getDb } = await import('$lib/server/db');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { forgetSourceUse } = await import('$lib/server/library-sources');
const { setSetting } = await import('$lib/server/settings');
const manage = await import('$lib/server/engine/manage');
const { SourceHeldError } = await import('$lib/server/engine/extensions');
const { groupIntoSeries } = await import('$lib/server/books');
const { enqueue } = await import('$lib/server/engine/queue');

// EXTENSIONS on the engine (doc/BROWSE.md).

afterAll(() => rmSync(store, { recursive: true, force: true }));

const db = getDb();
const now = 1_800_000_000_000;
const root = ensureRoot(db, 'Mihon', '/nowhere/Mihon', false);
const series = (
	sourceId: string,
	url: string,
	hidden = false,
	followed = false,
	kind: PlannedSeries['kind'] = 'manga'
): number => {
	const p: PlannedSeries = {
		originKey: `mihon:${sourceId}:${url}`,
		source: 'mihon',
		title: url,
		kind,
		rating: 0,
		favourite: false,
		hidden,
		shelves: [],
		tags: [],
		description: '',
		status: '',
		direction: null,
		addedAt: now,
		sourceUrl: url,
		path: '',
		entries: [
			{
				position: 1,
				label: 'Ch. 1',
				title: '',
				sourceUrl: `${url}/1`,
				scanlator: '',
				available: false,
				file: '',
				bytes: 0,
				pageCount: 0,
				addedAt: now,
				readAt: null,
				lastPosition: null,
				lastOpenedAt: null,
				history: null
			}
		]
	};
	writeSeries(p, { rootId: root, jobId: null, now, markMissing: false }, db);
	const id = (
		db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(p.originKey) as { id: number }
	).id;
	if (followed) db.prepare(`UPDATE series SET followed_at = ? WHERE id = ?`).run(now, id);
	return id;
};

const ext = (
	pkg: string,
	name: string,
	o: { failed?: string; previous?: string; until?: number; code?: number } = {}
) =>
	db
		.prepare(
			`INSERT INTO engine_extensions (pkg, repo_id, name, kind, version_code, version_name, lib, handle, previous_handle, previous_version, previous_until, installed_at, updated_at, failed)
			VALUES (?, 1, ?, 'manga', ?, '1.0', '1.4', ?, ?, ?, ?, 0, 0, ?)`
		)
		.run(
			pkg,
			name,
			o.code ?? 1,
			pkg.padEnd(64, '0'),
			o.previous ? 'p'.repeat(64) : null,
			o.previous ?? null,
			o.until ?? null,
			o.failed ?? ''
		);
const src = (id: string, pkg: string, name: string, lang = 'en') =>
	db
		.prepare(`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, ?, '')`)
		.run(id, pkg, name, lang);
const listing = (
	pkg: string,
	name: string,
	code: number,
	o: { adult?: boolean; langs?: string[]; repo?: number } = {}
) =>
	db.prepare(`INSERT INTO engine_listings (repo_id, pkg, listing) VALUES (?, ?, ?)`).run(
		o.repo ?? 1,
		pkg,
		JSON.stringify({
			pkg,
			name,
			kind: 'manga',
			versionCode: code,
			versionName: `${code}.0`,
			lib: '1.4',
			adult: o.adult ?? false,
			apkUrl: '',
			jarUrl: null,
			iconUrl: null,
			sources: (o.langs ?? ['en']).map((lang, i) => ({
				id: `${pkg}-${i}`,
				name,
				lang,
				baseUrl: ''
			}))
		})
	);

db.prepare(
	`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://r/', 'Repo', 'f', 0)`
).run();
// Up to date; an update waiting; one that failed to load; one gone from its repository;
// one whose every source is mostly hidden here; one updated today, with BACK TO.
ext('a.current', 'Current');
src('10', 'a.current', 'Current');
listing('a.current', 'Current', 1);
ext('b.update', 'Updatable');
src('20', 'b.update', 'Updatable');
listing('b.update', 'Updatable', 2);
ext('c.failed', 'Broken', { failed: 'protobuf' });
listing('c.failed', 'Broken', 1);
ext('d.gone', 'Gone');
src('40', 'd.gone', 'Gone');
ext('e.hidden', 'Hidden', { code: 1 });
src('50', 'e.hidden', 'Hidden');
listing('e.hidden', 'Hidden', 2, { adult: true });
ext('f.recent', 'Recent', { previous: '0.9', until: now + 1000 });
src('60', 'f.recent', 'Recent');
listing('f.recent', 'Recent', 1);
// Available, not installed: English, Japanese, French only, adult.
listing('g.en', 'English One', 1);
listing('h.ja', 'Japanese One', 1, { langs: ['ja'] });
listing('i.fr', 'French One', 1, { langs: ['fr'] });
listing('j.adult', 'Adult One', 1, { adult: true });
listing('k.multi', 'Many Languages', 1, { langs: ['en', 'fr', 'de'] });

const s20 = series('20', '/u1', false, true);
series('20', '/u2', true);
series('50', '/h1', true);
series('50', '/h2', true);
db.prepare(
	`INSERT INTO download_queue (entry_id, series_id, position, queued_at) SELECT id, series_id, 1, 0 FROM entries WHERE series_id = ?`
).run(s20);
forgetSourceUse();

describe('the installed list', () => {
	it('puts what needs a hand first, then updates, then the rest; BACK TO only within its week', () => {
		const v = manage.installedView(false, now);
		expect(v.needsHand.map((r) => [r.name, r.failed, r.obsolete])).toEqual([
			['Broken', 'protobuf', false],
			['Gone', '', true]
		]);
		expect(v.updates.map((r) => [r.name, r.update, r.series])).toEqual([['Updatable', '2.0', 1]]);
		expect(v.current.map((r) => [r.name, r.backTo])).toEqual([
			['Current', null],
			['Recent', '0.9']
		]);
		expect(
			manage.installedView(false, now + 2000).current.find((r) => r.name === 'Recent')!.backTo
		).toBeNull();
	});

	it('lists an extension whose every source is mostly hidden only inside reveal', () => {
		expect(manage.installedView(false, now).updates.map((r) => r.name)).not.toContain('Hidden');
		const inReveal = manage.installedView(true, now).updates.find((r) => r.name === 'Hidden')!;
		expect([inReveal.mostlyHidden, inReveal.series, inReveal.hidden]).toEqual([true, 2, 2]);
	});
});

describe('the available list (doc/BROWSE.md, "Filters")', () => {
	const f = (o: Partial<ExtFilters>): ExtFilters => ({ ...NO_EXT_FILTERS, ...o });
	const names = (v: { rows: { name: string }[] }) => v.rows.map((r) => r.name);

	it('opens in the user’s languages, says how many are in others, and LANGUAGE changes the visit', () => {
		setSetting('browse_languages', 'en,ja');
		const v = manage.availableView({ kind: 'manga', reveal: false });
		expect(names(v)).toEqual([
			'Adult One',
			'Broken',
			'Current',
			'English One',
			'Japanese One',
			'Many Languages',
			'Recent',
			'Updatable'
		]);
		expect(v.otherLanguages).toBe(1);
		expect(v.asked).toEqual(['en', 'ja']);
		expect(v.languages).toEqual(['de', 'en', 'fr', 'ja']);
		// A multi-language extension counts only the sources in those languages.
		expect(v.rows.find((r) => r.name === 'Many Languages')!.sourcesShown).toBe(1);
		const fr = manage.availableView({
			kind: 'manga',
			filters: f({ langs: ['fr'] }),
			reveal: false
		});
		expect(names(fr)).toEqual(['French One', 'Many Languages']);
		// None asked is every language.
		const every = manage.availableView({ kind: 'manga', filters: f({ langs: [] }), reveal: false });
		expect(names(every)).toContain('French One');
		expect(every.otherLanguages).toBe(0);
	});

	it('lists 18+ extensions for everyone, marked, and 18+ filters them; mostly hidden stays inside reveal', () => {
		const off = manage.availableView({ kind: 'manga', filters: f({ langs: [] }), reveal: false });
		expect(off.rows.find((r) => r.name === 'Adult One')!.adult).toBe(true);
		// Hidden's every source is mostly hidden: still out without reveal.
		expect(names(off)).not.toContain('Hidden');
		expect(off.counts.manga).toBe(off.rows.length);
		const only = manage.availableView({
			kind: 'manga',
			filters: f({ langs: [], adult: 'only' }),
			reveal: true
		});
		expect(names(only)).toEqual(['Adult One', 'Hidden']);
		const none = manage.availableView({
			kind: 'manga',
			filters: f({ adult: 'none' }),
			reveal: false
		});
		expect(names(none)).not.toContain('Adult One');
	});

	it('searches ignoring case and spacing, by its sources’ names too, and marks what’s installed', () => {
		const v = manage.availableView({ kind: 'manga', q: 'ONE', reveal: false });
		expect(v.rows.map((r) => [r.name, r.installed])).toEqual([
			['Adult One', false],
			['English One', false],
			['Japanese One', false]
		]);
		expect(names(manage.availableView({ kind: 'manga', q: 'englishone', reveal: false }))).toEqual([
			'English One'
		]);
		expect(names(manage.availableView({ kind: 'manga', q: 'many  lang', reveal: false }))).toEqual([
			'Many Languages'
		]);
	});

	it('INSTALLED, REPOSITORY and IN LIBRARY', () => {
		const inst = manage.availableView({
			kind: 'manga',
			filters: f({ installed: 'yes' }),
			reveal: false
		});
		expect(inst.rows.every((r) => r.installed)).toBe(true);
		expect(names(inst)).toContain('Updatable');
		const not = manage.availableView({
			kind: 'manga',
			filters: f({ installed: 'no' }),
			reveal: false
		});
		expect(not.rows.every((r) => !r.installed)).toBe(true);
		expect(
			names(manage.availableView({ kind: 'manga', filters: f({ repo: 'e2' }), reveal: false }))
		).toEqual([]);
		expect(
			manage.availableView({ kind: 'manga', filters: f({ repo: 'e1' }), reveal: false }).rows.length
		).toBeGreaterThan(0);
		// Updatable's source has a series the viewer can see.
		expect(
			names(manage.availableView({ kind: 'manga', filters: f({ library: true }), reveal: false }))
		).toEqual(['Updatable']);
	});
});

describe('the available list with two repositories', () => {
	const f = (o: Partial<ExtFilters>): ExtFilters => ({ ...NO_EXT_FILTERS, langs: [], ...o });
	const rows = (repo: string) =>
		manage
			.availableView({ kind: 'manga', filters: f({ repo }), reveal: false })
			.rows.map((r) => [r.name, r.repoId, r.versionCode]);

	it('REPOSITORY finds a package in any repository that lists it, and the row stays the first one’s', () => {
		db.prepare(
			`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (2, 'https://r2/', 'Repo Two', 'f', 0)`
		).run();
		try {
			listing('g.en', 'English One', 5, { repo: 2 });
			listing('z.two', 'Only Two', 1, { repo: 2 });
			expect(rows('e2')).toEqual([
				['English One', 1, 1],
				['Only Two', 2, 1]
			]);
			expect(rows('e1')).toContainEqual(['English One', 1, 1]);
			expect(rows('e1').map(([name]) => name)).not.toContain('Only Two');
			// Still one row a package, unfiltered.
			expect(rows('').filter(([name]) => name === 'English One')).toEqual([['English One', 1, 1]]);
		} finally {
			db.prepare(`DELETE FROM engine_repos WHERE id = 2`).run();
		}
	});
});

describe('removing an extension', () => {
	it('reaches a group’s books by their own keys: counted once per source, and only its own queued book taken out', () => {
		ext('m.grouped', 'Grouped Source');
		src('70', 'm.grouped', 'Grouped Source');
		// One-offs from two packages' sources, grouped by GROUP: the group has no key of its own.
		const [a, b, c] = [
			series('70', '/g/a', false, false, 'doujin'),
			series('10', '/g/b', false, false, 'doujin'),
			series('70', '/g/c', false, false, 'doujin')
		];
		const { seriesId, entryIds } = groupIntoSeries({ seriesIds: [a, b, c], name: 'Grouped' });
		try {
			expect(db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(seriesId)).toEqual({
				origin_key: null
			});
			// A's book from this package and B's from another, queued by the queue's own door.
			expect(enqueue([entryIds[0], entryIds[1]], now)).toBe(2);
			expect(manage.removal('m.grouped', false)).toMatchObject({
				series: 1,
				queued: 1,
				followed: 0
			});
			// The other package counts the same group once too, and its own book.
			expect(manage.removal('a.current', false)).toMatchObject({ queued: 1 });
			manage.removeExtension('m.grouped');
			const left = db.prepare(`SELECT entry_id FROM download_queue WHERE entry_id IN (?, ?)`);
			expect(left.all(entryIds[0], entryIds[1])).toEqual([{ entry_id: entryIds[1] }]);
		} finally {
			db.prepare(`DELETE FROM series WHERE id = ?`).run(seriesId);
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'm.grouped'`).run();
			db.prepare(`DELETE FROM engine_sources WHERE pkg = 'm.grouped'`).run();
			forgetSourceUse();
		}
	});

	it('says what stays and what stops, counting only what may be seen', () => {
		expect(manage.removal('b.update', false)).toEqual({
			name: 'Updatable',
			version: '1.0',
			sources: 1,
			series: 1,
			queued: 1,
			followed: 1
		});
		expect(manage.removal('b.update', true)!.series).toBe(2);
		expect(manage.removal('nope', false)).toBeNull();
	});

	it('takes its chapters out of the queue and leaves the series', () => {
		manage.removeExtension('b.update');
		expect(db.prepare(`SELECT COUNT(*) AS n FROM download_queue`).get()).toEqual({ n: 0 });
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE id = ?`).get(s20)).toEqual({ n: 1 });
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM engine_extensions WHERE pkg = 'b.update'`).get()
		).toEqual({ n: 0 });
	});
});

describe('TRY AGAIN', () => {
	it('refuses sources another installed extension has, naming it, and writes none of them', async () => {
		mkdirSync(store, { recursive: true });
		writeFileSync(join(store, `${'c.failed'.padEnd(64, '0')}.apk`), Buffer.from('apk'));
		db.prepare(
			`INSERT INTO kept_answers (source_id, what, is_list, settings, answer, kept_at) VALUES ('10', 'popular', 1, '', '[]', 1)`
		).run();
		const holders = db.prepare(`SELECT id, pkg FROM engine_sources WHERE id IN ('10', '71')`);
		const before = holders.all();
		let loaded = false;
		try {
			const e = await manage
				.loadAgain('c.failed', async () => {
					loaded = true;
					return {
						info: {
							name: 'Broken',
							versionName: '1.0',
							versionCode: 1,
							sources: [
								{ id: 71, name: 'Broken', lang: 'en' },
								{ id: 10, name: 'Broken', lang: 'en' }
							]
						}
					};
				})
				.catch((x) => x);
			expect(loaded).toBe(true);
			expect(e).toBeInstanceOf(SourceHeldError);
			const why = 'Current already has one of its sources: remove it first';
			expect(e.message).toBe(why);
			expect(before).toEqual([{ id: '10', pkg: 'a.current' }]);
			expect(holders.all()).toEqual(before);
			expect(
				db.prepare(`SELECT failed, name FROM engine_extensions WHERE pkg = 'c.failed'`).get()
			).toEqual({ failed: why, name: 'Broken' });
			expect(
				db.prepare(`SELECT COUNT(*) AS n FROM kept_answers WHERE source_id = '10'`).get()
			).toEqual({ n: 1 });
		} finally {
			db.prepare(`DELETE FROM kept_answers WHERE source_id = '10'`).run();
		}
	});

	it('loads the kept APK again, clearing the failure and naming its sources', async () => {
		mkdirSync(store, { recursive: true });
		writeFileSync(join(store, `${'c.failed'.padEnd(64, '0')}.apk`), Buffer.from('apk'));
		const ok = await manage.loadAgain('c.failed', async () => ({
			info: {
				name: 'Broken',
				versionName: '1.0',
				versionCode: 1,
				sources: [{ id: 70, name: 'Broken', lang: 'en' }]
			}
		}));
		expect(ok).toBe(true);
		expect(db.prepare(`SELECT failed FROM engine_extensions WHERE pkg = 'c.failed'`).get()).toEqual(
			{ failed: '' }
		);
		expect(db.prepare(`SELECT id FROM engine_sources WHERE pkg = 'c.failed'`).all()).toEqual([
			{ id: '70' }
		]);
	});

	it('keeps the new reason when it fails again, and is false without an APK', async () => {
		expect(
			await manage.loadAgain('c.failed', async () => {
				throw new Error('still protobuf');
			})
		).toBe(false);
		expect(db.prepare(`SELECT failed FROM engine_extensions WHERE pkg = 'c.failed'`).get()).toEqual(
			{
				failed: 'still protobuf'
			}
		);
		expect(
			await manage.loadAgain('a.current', async () => ({
				info: { name: '', versionName: '', versionCode: 0, sources: [] }
			}))
		).toBe(false);
	});
});

describe('TRY AGAIN, the action', () => {
	// loadAgain is stubbed, so only the action's answer to each outcome is under test.
	let answer: () => Promise<boolean>;
	let actions: typeof import('../src/routes/browse/extensions/+page.server').actions;
	// The page's own copy after resetModules: the file's SourceHeldError is another class.
	let Held: typeof SourceHeldError;
	const env = { url: process.env.ENGINE_URL, token: process.env.ENGINE_TOKEN };
	const pkg = 'eu.example.extension.b';

	beforeEach(async () => {
		vi.resetModules();
		vi.doMock('$lib/server/engine/manage', async (orig) => ({
			...(await orig<typeof import('$lib/server/engine/manage')>()),
			loadAgain: () => answer()
		}));
		({ actions } = await import('../src/routes/browse/extensions/+page.server'));
		({ SourceHeldError: Held } = await import('$lib/server/engine/extensions'));
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		process.env.ENGINE_TOKEN = 'engine-manage';
	});

	afterEach(() => {
		vi.doUnmock('$lib/server/engine/manage');
		vi.resetModules();
		for (const [k, v] of [
			['ENGINE_URL', env.url],
			['ENGINE_TOKEN', env.token]
		] as const)
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
	});

	const post = () => {
		const form = new FormData();
		form.set('pkg', pkg);
		return actions.retry({
			request: new Request('http://localhost/browse/extensions', { method: 'POST', body: form })
		} as never) as Promise<{ status: number; data: Record<string, unknown> }>;
	};

	it('answers sources another extension has with the band, naming it, and says so in the log', async () => {
		answer = async () => {
			throw new Held({ pkg: 'eu.example.extension.a', name: 'Example A' }, 'Example A', 1);
		};
		const logged: string[] = [];
		const error = console.error;
		console.error = (line: string) => void logged.push(line);
		try {
			const got = await post();
			expect(got).toMatchObject({
				status: 409,
				data: { pkg, message: 'Example A already has one of its sources: remove it first' }
			});
			expect(got.data.signers).toBeUndefined();
			expect(logged).toEqual([
				`tsundoku: extensions: WARN ${pkg} refused: Example A already has one of its sources: remove it first`
			]);
		} finally {
			console.error = error;
		}
	});

	it('says it still does not load when it does not', async () => {
		answer = async () => false;
		expect(await post()).toMatchObject({
			status: 502,
			data: { pkg, message: 'It still does not load' }
		});
	});

	it('lets any other failure through to the error page', async () => {
		answer = async () => {
			throw new Error('the engine fell over');
		};
		await expect(post()).rejects.toThrow('the engine fell over');
	});
});
