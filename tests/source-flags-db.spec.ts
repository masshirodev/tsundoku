import { beforeEach, describe, expect, it } from 'vitest';
import type { PlannedEntry, PlannedSeries } from '$lib/import/plan';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';

const { getDb } = await import('$lib/server/db');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { forgetSourceUse, libraryIndex } = await import('$lib/server/library-sources');
const flags = await import('$lib/server/engine/source-flags');
const browse = await import('$lib/server/engine/browse');
const engine = await import('$lib/server/engine/backend');
const { RELINKED } = await import('$lib/server/season-links');
const { searchSources, addToLibrary, sourceMangaId, undoAdd } =
	await import('$lib/server/engine/backend');
const { installedView, novelsAvailable, pluginsShown } = await import('$lib/server/engine/manage');
const { pluginView } = await import('$lib/server/novels/plugins');
const { novelSearchSources } = await import('$lib/server/novels/source');
const { historyDays, historyTotals } = await import('$lib/server/history');
const { readingTotals, seriesReadingTime } = await import('$lib/server/reading-time');
const { recordReading } = await import('$lib/server/series');
const { sourceOfKey, keyOf, animeKeyOf, novelKeyOf } = await import('$lib/library/downloads');
const { NO_EXT_FILTERS } = await import('$lib/library/ext-filters');

/**
 * A source's own switches (doc/BROWSE.md, "A source's own switches"): where
 * they are kept, and every path each one closes. The library is written
 * through the importers' writer and read through the reading log's own entry
 * point (`recordReading`, what /api/reading calls), so each
 * state is reached the way the app reaches it.
 */

const db = getDb();
const NOW = Date.UTC(2026, 10, 3, 12);
const MANGA = '300';
const ANIME = '400';
const PLUGIN = 'good';
const NOVEL = `ln:${PLUGIN}`;

const mihonRoot = ensureRoot(db, 'Mihon', '/nowhere/Mihon', false);
const entry = (n: number, url: string): PlannedEntry => ({
	position: n,
	label: `Ch. ${n}`,
	title: '',
	sourceUrl: url,
	scanlator: '',
	available: true,
	file: `c${n}.cbz`,
	bytes: 0,
	pageCount: 10,
	addedAt: NOW,
	readAt: null,
	lastPosition: null,
	lastOpenedAt: null,
	history: null
});
const plan = (originKey: string, title: string, kind: PlannedSeries['kind']): PlannedSeries => ({
	originKey,
	source: originKey.slice(0, originKey.indexOf(':')) as PlannedSeries['source'],
	title,
	kind,
	rating: 0,
	favourite: false,
	hidden: false,
	shelves: [],
	tags: [],
	description: '',
	status: '',
	direction: null,
	addedAt: NOW,
	sourceUrl: '',
	path: '',
	entries: [entry(1, `${originKey}/c1`), entry(2, `${originKey}/c2`)]
});
const seriesOf = (key: string) =>
	(db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as { id: number }).id;
const write = (key: string, title: string, kind: PlannedSeries['kind']) => {
	writeSeries(plan(key, title, kind), { rootId: mihonRoot, jobId: null, now: NOW }, db);
	return seriesOf(key);
};

const mangaSeries = write(keyOf(MANGA, '/manga/a'), 'From The Manga Source', 'manga');
const animeSeries = write(animeKeyOf(ANIME, '/anime/b'), 'From The Anime Source', 'anime');
const novelSeries = write(novelKeyOf(PLUGIN, '/novel/c'), 'From The Plugin', 'novel');
const hentoidSeries = write('hentoid-dir:nhentai/A Book', 'From No Source', 'doujin');

for (const [pkg, name, kind, id] of [
	['en.manga', 'Manga Source', 'manga', MANGA],
	['en.anime', 'Anime Source', 'anime', ANIME]
]) {
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
		VALUES (?, ?, ?, 1, '1.0', '1.4', ?, 0, 0)`
	).run(pkg, name, kind, pkg.padEnd(64, 'x'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
	).run(id, pkg, name);
}
db.prepare(
	`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at)
	VALUES (?, 'Good Novels', 'https://good.example', 'en', '1.0.0', ?, 0, 0)`
).run(PLUGIN, 'h'.repeat(64));

/** One read of a series' first entry, through the reading log's entry point, on a day of its own. */
function read(seriesId: number, day: number) {
	const e = db
		.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
		.get(seriesId) as { id: number };
	const at = NOW - day * 86_400_000;
	recordReading({ seriesId, entryId: e.id, kind: 'open', page: 1, total: 10, now: at });
	recordReading({
		seriesId,
		entryId: e.id,
		kind: 'page',
		page: 5,
		total: 10,
		durationMs: 60_000 * (day + 1),
		now: at + 60_000
	});
}
read(mangaSeries, 1);
read(animeSeries, 2);
read(novelSeries, 3);
read(hentoidSeries, 4);

const ALL = [MANGA, ANIME, NOVEL] as const;
beforeEach(() => {
	for (const id of ALL) for (const f of flags.SOURCE_FLAGS) flags.setSourceFlag(id, f, false);
	forgetSourceUse();
});

describe('where the switches are kept', () => {
	it('is one settings row per switch on, and none for a switch off', () => {
		expect(flags.sourceFlags(MANGA)).toEqual({
			hidden: false,
			addedHidden: false,
			offHistory: false,
			neverTracked: false
		});
		flags.setSourceFlag(MANGA, 'offHistory', true);
		flags.setSourceFlag(NOVEL, 'hidden', true);
		flags.setSourceFlag(NOVEL, 'neverTracked', true);
		expect(flags.sourceFlags(MANGA)).toEqual({
			hidden: false,
			addedHidden: false,
			offHistory: true,
			neverTracked: false
		});
		expect(flags.sourceFlags(NOVEL).hidden).toBe(true);
		expect(flags.sourceFlags(NOVEL).neverTracked).toBe(true);
		expect(
			db.prepare(`SELECT key, value FROM settings WHERE key LIKE 'source.%' ORDER BY key`).all()
		).toEqual([
			{ key: 'source.hidden:ln:good', value: '1' },
			{ key: 'source.never-tracked:ln:good', value: '1' },
			{ key: 'source.off-history:300', value: '1' }
		]);
		// Turned on twice is one row; off leaves none behind.
		flags.setSourceFlag(MANGA, 'offHistory', true);
		flags.setSourceFlag(MANGA, 'offHistory', false);
		flags.setSourceFlag(NOVEL, 'hidden', false);
		flags.setSourceFlag(NOVEL, 'neverTracked', false);
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'source.%'`).get()
		).toEqual({ n: 0 });
	});

	it('lists the sources with a switch on, by BROWSE’s id', () => {
		flags.setSourceFlag(NOVEL, 'hidden', true);
		flags.setSourceFlag(ANIME, 'hidden', true);
		flags.setSourceFlag(MANGA, 'addedHidden', true);
		expect(flags.sourcesWith('hidden')).toEqual(new Set([NOVEL, ANIME]));
		expect(flags.sourcesWith('addedHidden')).toEqual(new Set([MANGA]));
		expect(flags.sourcesWith('offHistory')).toEqual(new Set());
	});

	it('knows its four switches and nothing else', () => {
		expect(flags.SOURCE_FLAGS).toEqual(['hidden', 'addedHidden', 'offHistory', 'neverTracked']);
		for (const f of flags.SOURCE_FLAGS) expect(flags.isSourceFlag(f)).toBe(true);
		for (const f of ['', 'Hidden', 'added-hidden', 'tracked'])
			expect(flags.isSourceFlag(f)).toBe(false);
	});
});

describe('a series’ source, in SQL', () => {
	it('is what sourceOfKey answers, for every key a writer stores and the edges', () => {
		const keys = [
			keyOf(MANGA, '/manga/a'),
			keyOf('2131019126180322627', '/series/x:y'),
			animeKeyOf(ANIME, '/anime/b'),
			novelKeyOf(PLUGIN, '/novel/c'),
			novelKeyOf('my.plugin-2', '/a:b:c'),
			'hentoid-dir:nhentai/A Book',
			'hentoid:NHENTAI:/g/1/',
			'mihon-dir:Asura Scans (EN)/A Series',
			'epub:a/b.epub',
			'mihon:abc:/x',
			'aniyomi::/x',
			'lnreader:bad plugin:/x',
			'ln:rr',
			'mihon:',
			'mihon:12:',
			'MIHON:12:/x',
			'aniyomi:7:/a\u0000b',
			'lnreader:p:',
			''
		];
		const sql = db.prepare(`SELECT ${flags.sourceIdSql('@k')} AS id`);
		for (const k of keys)
			expect((sql.get({ k }) as { id: string | null }).id, k).toBe(sourceOfKey(k));
		expect((sql.get({ k: null }) as { id: string | null }).id).toBeNull();
	});
});

describe('HIDDEN SOURCE', () => {
	const names = (reveal: boolean) => browse.browseSources(reveal).map((s) => s.id);

	it('lists the source in BROWSE only inside reveal, marked there, whatever its series are', () => {
		expect(names(false)).toEqual([ANIME, MANGA, NOVEL]);
		for (const id of ALL) {
			flags.setSourceFlag(id, 'hidden', true);
			expect(names(false), id).not.toContain(id);
			const inReveal = browse.browseSources(true).find((s) => s.id === id)!;
			expect([inReveal.hiddenSource, inReveal.mostlyHidden], id).toEqual([true, true]);
			// Its own page and its settings are found by this one question.
			expect(browse.browseSource(id, false), id).toBeNull();
			expect(browse.browseSource(id, true)?.id, id).toBe(id);
			flags.setSourceFlag(id, 'hidden', false);
		}
		// Its series were not hidden by it: they keep their own state.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series WHERE hidden = 1`).get()).toEqual({ n: 0 });
		// Off again, it is listed again, and nothing is left marked.
		expect(browse.browseSources(true).every((s) => !s.hiddenSource && !s.mostlyHidden)).toBe(true);
	});

	it('leaves BROWSE’s sections and RECENT without it outside reveal', () => {
		browse.noteBrowsed(MANGA, 1_000);
		flags.setSourceFlag(MANGA, 'hidden', true);
		const out = browse.browseList(false);
		expect([...out.manga, ...out.anime, ...out.novels].map((r) => r.id)).toEqual([ANIME, NOVEL]);
		expect(out.recent.map((r) => r.id)).toEqual([]);
		expect(browse.browseList(true).recent.map((r) => r.id)).toEqual([MANGA]);
	});

	it('lists its extension in EXTENSIONS only inside reveal', () => {
		const pkgs = (reveal: boolean) => {
			const v = installedView(reveal, NOW);
			return [...v.needsHand, ...v.updates, ...v.current].map((r) => r.pkg).sort();
		};
		expect(pkgs(false)).toContain('en.manga');
		flags.setSourceFlag(MANGA, 'hidden', true);
		expect(pkgs(false)).not.toContain('en.manga');
		expect(pkgs(true)).toContain('en.manga');
	});

	it('lists its LNReader plugin in EXTENSIONS, and updates it, only inside reveal', () => {
		// A repository listing a newer version, so the plugin waits in UPDATES.
		const repo = Number(
			db
				.prepare(`INSERT INTO novel_repos (url, name, added_at) VALUES (?, 'Novels', 0)`)
				.run('https://novels.example/plugins.min.json').lastInsertRowid
		);
		db.prepare(`INSERT INTO novel_listings (repo_id, plugin, listing) VALUES (?, ?, ?)`).run(
			repo,
			PLUGIN,
			JSON.stringify({
				id: PLUGIN,
				name: 'Good Novels',
				site: 'https://good.example',
				lang: 'en',
				version: '2.0.0',
				url: 'https://novels.example/good.js',
				iconUrl: null
			})
		);
		try {
			// What the route draws and counts (INSTALLED) and what UPDATE ALL reaches (`updates`).
			const installed = (reveal: boolean) => {
				const v = pluginsShown(pluginView(reveal, NOW), reveal);
				return [...v.needsHand, ...v.updates, ...v.current].map((r) => r.id);
			};
			const updating = (reveal: boolean) =>
				pluginsShown(pluginView(reveal, NOW), reveal).updates.map((r) => r.id);
			const available = (reveal: boolean, langs: string[] | null = null) =>
				novelsAvailable({
					languages: ['en'],
					reveal,
					filters: { ...NO_EXT_FILTERS, langs }
				});
			expect(installed(false)).toEqual([PLUGIN]);
			expect(updating(false)).toEqual([PLUGIN]);
			expect(available(false).rows.map((r) => r.id)).toEqual([PLUGIN]);
			expect(available(false).total).toBe(1);

			flags.setSourceFlag(NOVEL, 'hidden', true);
			expect(installed(false)).toEqual([]);
			expect(updating(false)).toEqual([]);
			expect(available(false).rows).toEqual([]);
			expect(available(false).total).toBe(0);
			// Not a match in another language either.
			expect(available(false, ['ja']).otherLanguages).toBe(0);
			expect(available(true, ['ja']).otherLanguages).toBe(1);

			expect(installed(true)).toEqual([PLUGIN]);
			expect(updating(true)).toEqual([PLUGIN]);
			expect(available(true).rows.map((r) => r.id)).toEqual([PLUGIN]);
			expect(available(true).total).toBe(1);
		} finally {
			db.prepare(`DELETE FROM novel_repos WHERE id = ?`).run(repo);
		}
	});

	it('counts a shown plugin’s series as reveal lets them be seen, as a Mihon package’s', () => {
		// Beside each family's one visible series, a second one hidden for its
		// own reasons: one of two is not "mostly hidden", so both stay shown.
		const extra = [
			write(keyOf(MANGA, '/manga/hidden'), 'Hidden From The Manga Source', 'manga'),
			write(novelKeyOf(PLUGIN, '/novel/hidden'), 'Hidden From The Plugin', 'novel')
		];
		db.prepare(`UPDATE series SET hidden = 1 WHERE id IN (?, ?)`).run(...extra);
		forgetSourceUse();
		try {
			const plugin = (reveal: boolean) => {
				const v = pluginsShown(pluginView(reveal, NOW), reveal);
				return [...v.needsHand, ...v.updates, ...v.current].find((r) => r.id === PLUGIN);
			};
			const pkg = (reveal: boolean) => {
				const v = installedView(reveal, NOW);
				return [...v.needsHand, ...v.updates, ...v.current].find((r) => r.pkg === 'en.manga');
			};
			const counts = (r: { series: number; hidden: number } | undefined) =>
				r && { series: r.series, hidden: r.hidden };
			expect(counts(plugin(false))).toEqual({ series: 1, hidden: 0 });
			expect(counts(plugin(true))).toEqual({ series: 2, hidden: 1 });
			// The oracle: EXTENSIONS' Mihon side, and BROWSE's own count of the plugin.
			for (const reveal of [false, true]) {
				expect(counts(plugin(reveal))).toEqual(counts(pkg(reveal)));
				expect(counts(plugin(reveal))).toEqual(
					counts(browse.browseSources(reveal).find((s) => s.id === NOVEL))
				);
			}

			// A HIDDEN SOURCE plugin keeps today's answer: listed, and counted, only in reveal.
			flags.setSourceFlag(NOVEL, 'hidden', true);
			flags.setSourceFlag(MANGA, 'hidden', true);
			expect(plugin(false)).toBeUndefined();
			expect(pkg(false)).toBeUndefined();
			expect(counts(plugin(true))).toEqual({ series: 2, hidden: 1 });
			expect(counts(plugin(true))).toEqual(counts(pkg(true)));
			flags.setSourceFlag(NOVEL, 'hidden', false);
			flags.setSourceFlag(MANGA, 'hidden', false);

			// Mostly hidden (both of its two): the same, without the switch.
			db.prepare(`UPDATE series SET hidden = 1 WHERE id IN (?, ?)`).run(mangaSeries, novelSeries);
			forgetSourceUse();
			expect(plugin(false)).toBeUndefined();
			expect(pkg(false)).toBeUndefined();
			expect(counts(plugin(true))).toEqual({ series: 2, hidden: 2 });
			expect(counts(plugin(true))).toEqual(counts(pkg(true)));
		} finally {
			db.prepare(`UPDATE series SET hidden = 0 WHERE id IN (?, ?)`).run(mangaSeries, novelSeries);
			db.prepare(`DELETE FROM series WHERE id IN (?, ?)`).run(...extra);
			forgetSourceUse();
		}
	});

	it('is searched only inside reveal, by the sources’ search and the plugins’', () => {
		const engine = (reveal: boolean) =>
			searchSources(reveal)
				.map((s) => s.id)
				.sort();
		const plugins = (reveal: boolean) => novelSearchSources(reveal).map((s) => s.id);
		expect(engine(false)).toEqual([MANGA, ANIME]);
		expect(plugins(false)).toEqual([NOVEL]);
		flags.setSourceFlag(MANGA, 'hidden', true);
		flags.setSourceFlag(NOVEL, 'hidden', true);
		expect(engine(false)).toEqual([ANIME]);
		expect(plugins(false)).toEqual([]);
		expect(engine(true)).toEqual([MANGA, ANIME]);
		expect(plugins(true)).toEqual([NOVEL]);
	});

	it('is never named as SAME TITLE’s other source outside reveal', () => {
		expect(libraryIndex(false).nameable(MANGA)).toBe(true);
		flags.setSourceFlag(MANGA, 'hidden', true);
		expect(libraryIndex(false).nameable(MANGA)).toBe(false);
		expect(libraryIndex(true).nameable(MANGA)).toBe(true);
		expect(libraryIndex(false).nameable(ANIME)).toBe(true);
	});
});

describe('OFF HISTORY', () => {
	const rows = (reveal: boolean) => historyDays(reveal).rows.map((r) => r.seriesId);

	it('leaves its series out of HISTORY, inside reveal too, and only its own', () => {
		expect(rows(false)).toEqual([mangaSeries, animeSeries, novelSeries, hentoidSeries]);
		for (const [id, series] of [
			[MANGA, mangaSeries],
			[ANIME, animeSeries],
			[NOVEL, novelSeries]
		] as const) {
			flags.setSourceFlag(id, 'offHistory', true);
			for (const reveal of [false, true]) {
				expect(rows(reveal), `${id} ${reveal}`).not.toContain(series);
				expect(rows(reveal), `${id} ${reveal}`).toHaveLength(3);
			}
			flags.setSourceFlag(id, 'offHistory', false);
		}
		expect(rows(true)).toEqual([mangaSeries, animeSeries, novelSeries, hentoidSeries]);
	});

	it('takes its time out of HISTORY’s total, and is the one summary’s total without it', () => {
		for (const reveal of [false, true])
			expect(historyTotals(reveal)).toEqual(readingTotals(reveal));
		const before = historyTotals(false);
		flags.setSourceFlag(ANIME, 'offHistory', true);
		const after = historyTotals(false);
		const anime = seriesReadingTime(animeSeries, false);
		expect(anime).toBe(3 * 60_000);
		expect(after.ms).toBe(before.ms - anime);
		expect(after.kinds.map((k) => k.kind)).toEqual(['doujin', 'manga', 'novel']);
		// SINCE is the first day of what is left, not the hidden read's.
		const left = historyDays(false).rows;
		expect(after.since).toBe(left.map((r) => r.day).sort()[0]);
	});

	it('still logs the read: progress and the series’ own time are what they were', () => {
		flags.setSourceFlag(MANGA, 'offHistory', true);
		const events = () =>
			(
				db
					.prepare(`SELECT COUNT(*) AS n FROM reading_events WHERE series_id = ?`)
					.get(mangaSeries) as { n: number }
			).n;
		const n = events();
		read(mangaSeries, 0);
		expect(events()).toBe(n + 2);
		expect(
			db
				.prepare(`SELECT last_position FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
				.get(mangaSeries)
		).toEqual({ last_position: 5 });
		expect(seriesReadingTime(mangaSeries, false)).toBe(2 * 60_000 + 60_000);
		expect(rows(true)).not.toContain(mangaSeries);
	});
});

describe('ADDED HIDDEN, and the ADD that hid it', () => {
	// ADD on a series the library already knows answers without the engine
	// (`addToLibrary`'s `keepOrPromote`), so each state is reached by the function
	// the preview's ADD AND DOWNLOAD calls.
	const at = (path: string) => ({ id: sourceMangaId(MANGA, path), key: keyOf(MANGA, path) });
	const hiddenOf = (id: number) =>
		(db.prepare(`SELECT hidden FROM series WHERE id = ?`).get(id) as { hidden: number }).hidden;
	const added: number[] = [];
	const writeAs = (path: string, title: string, o: { browsing?: boolean; hidden?: boolean }) => {
		const { key } = at(path);
		writeSeries(
			{ ...plan(key, title, 'manga'), hidden: o.hidden ?? false },
			{ rootId: mihonRoot, jobId: null, now: NOW, browsing: o.browsing ?? false },
			db
		);
		const id = seriesOf(key);
		added.push(id);
		return id;
	};
	const afterEachCase = () => {
		for (const id of added.splice(0)) db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
		forgetSourceUse();
	};

	it('says a browsing record ADD promoted and hid was hidden by this ADD', async () => {
		try {
			const record = writeAs('/manga/record', 'A Record Of The Manga Source', { browsing: true });
			flags.setSourceFlag(MANGA, 'addedHidden', true);
			const { id, key } = at('/manga/record');
			const r = await flags.addWatchingHidden(key, () => addToLibrary(id, NOW));
			expect(r).toEqual({ seriesId: record, hidByThisAdd: true });
			expect(hiddenOf(record)).toBe(1);
		} finally {
			afterEachCase();
		}
	});

	it('says a series already here and hidden for its own reasons was not', async () => {
		try {
			const own = writeAs('/manga/own', 'Hidden For Its Own Reasons', { hidden: true });
			flags.setSourceFlag(MANGA, 'addedHidden', true);
			const { id, key } = at('/manga/own');
			const r = await flags.addWatchingHidden(key, () => addToLibrary(id, NOW));
			// ADD answered with it (keepOrPromote) and left it as it was: not this ADD's.
			expect(r).toEqual({ seriesId: own, hidByThisAdd: false });
			expect(hiddenOf(own)).toBe(1);
			// The switch off, the same.
			flags.setSourceFlag(MANGA, 'addedHidden', false);
			expect(await flags.addWatchingHidden(key, () => addToLibrary(id, NOW))).toEqual({
				seriesId: own,
				hidByThisAdd: false
			});
		} finally {
			afterEachCase();
		}
	});

	it('says a visible series ADD answered with, and a record with the switch off, were not', async () => {
		try {
			flags.setSourceFlag(MANGA, 'addedHidden', true);
			const shown = at('/manga/a');
			expect(await flags.addWatchingHidden(shown.key, () => addToLibrary(shown.id, NOW))).toEqual({
				seriesId: mangaSeries,
				hidByThisAdd: false
			});
			expect(hiddenOf(mangaSeries)).toBe(0);

			flags.setSourceFlag(MANGA, 'addedHidden', false);
			const record = writeAs('/manga/record-off', 'A Record, Switch Off', { browsing: true });
			const { id, key } = at('/manga/record-off');
			expect(await flags.addWatchingHidden(key, () => addToLibrary(id, NOW))).toEqual({
				seriesId: record,
				hidByThisAdd: false
			});
			expect(hiddenOf(record)).toBe(0);
		} finally {
			afterEachCase();
		}
	});

	it('reads nothing without a key: inside reveal the question is not asked', async () => {
		try {
			const record = writeAs('/manga/record-reveal', 'A Record, Reveal On', { browsing: true });
			flags.setSourceFlag(MANGA, 'addedHidden', true);
			const { id } = at('/manga/record-reveal');
			expect(await flags.addWatchingHidden(null, () => addToLibrary(id, NOW))).toEqual({
				seriesId: record,
				hidByThisAdd: false
			});
			// It was still added hidden: reveal changes only what is asked.
			expect(hiddenOf(record)).toBe(1);
		} finally {
			afterEachCase();
		}
	});

	it('names the band’s series by its id and its key, and not after UNDO or under another key', async () => {
		try {
			const record = writeAs('/manga/band', 'The Band’s Series', { browsing: true });
			// As ADD writes one: every chapter NOT DOWNLOADED.
			db.prepare(`UPDATE entries SET available = 0 WHERE series_id = ?`).run(record);
			flags.setSourceFlag(MANGA, 'addedHidden', true);
			const { id, key } = at('/manga/band');
			await addToLibrary(id, NOW);
			expect(flags.addedHere(record, key)).toEqual({ entries: 2, touched: false, kind: 'manga' });
			// Another key with the same id: not the band's series.
			expect(flags.addedHere(record, keyOf(MANGA, '/manga/a'))).toBeNull();
			// Read: UNDO would be refused, and the band says so.
			db.prepare(
				`UPDATE entries SET read_at = ? WHERE id = (SELECT id FROM entries WHERE series_id = ? LIMIT 1)`
			).run(NOW, record);
			expect(flags.addedHere(record, key)?.touched).toBe(true);
			expect(undoAdd(record)).toBe(false);
			db.prepare(`UPDATE entries SET read_at = NULL WHERE series_id = ?`).run(record);
			// UNDO, then the same id given to a series added later: never the band's.
			expect(undoAdd(record)).toBe(true);
			added.splice(added.indexOf(record), 1);
			expect(flags.addedHere(record, key)).toBeNull();
			const later = writeAs('/manga/later', 'Added Later', {});
			expect(flags.addedHere(later, key)).toBeNull();
		} finally {
			afterEachCase();
		}
	});

	// The ADD itself can leave its source mostly hidden (more
	// than half its series hidden), and a mostly-hidden source's page is not
	// found outside reveal, so a band landed there would be a 404.
	describe('on a source with nothing else here, so the ADD leaves it mostly hidden', () => {
		const LONE = '310';
		const added = () => import('../src/routes/browse/added.server');
		const lone = (path: string) => ({ id: sourceMangaId(LONE, path), key: keyOf(LONE, path) });
		const record = (path: string, hidden = false) => {
			const { key } = lone(path);
			writeSeries(
				{ ...plan(key, `Lone ${path}`, 'manga'), hidden },
				{ rootId: mihonRoot, jobId: null, now: NOW, browsing: !hidden },
				db
			);
			db.prepare(`UPDATE entries SET available = 0 WHERE series_id = ?`).run(seriesOf(key));
			return seriesOf(key);
		};
		const cleanUp = () => {
			db.prepare(`DELETE FROM series WHERE origin_key LIKE ?`).run(`mihon:${LONE}:%`);
			flags.setSourceFlag(LONE, 'addedHidden', false);
			db.prepare(`DELETE FROM engine_sources WHERE id = ?`).run(LONE);
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'en.lone'`).run();
			forgetSourceUse();
		};
		const install = () => {
			db.prepare(
				`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
				VALUES ('en.lone', 'Lone Source', 'manga', 1, '1.0', '1.4', ?, 0, 0)`
			).run('en.lone'.padEnd(64, 'x'));
			db.prepare(
				`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'en.lone', 'Lone Source', 'en', 'https://lone.example')`
			).run(LONE);
			flags.setSourceFlag(LONE, 'addedHidden', true);
			forgetSourceUse();
		};
		/** One ADD outside reveal, as the preview's ADD action runs it, and where it lands. */
		const addOutsideReveal = async (path: string, queued?: string) => {
			const { id, key } = lone(path);
			const r = await flags.addWatchingHidden(key, () => addToLibrary(id, NOW));
			const { addedLanding } = await added();
			const params: Record<string, string> = { added: id };
			if (queued) params.queued = queued;
			return { r, id, key, to: addedLanding(r, id, `/browse/${LONE}?tab=latest`, false, params) };
		};

		describe('an accepted UNDO’s way back', () => {
			const ORIGIN = '/series/12?tab=tags';
			const event = (first: number, id: string, from: string, claim: string) =>
				({
					params: { source: LONE },
					request: new Request('http://x', {
						method: 'POST',
						body: new URLSearchParams({ series: String(first), preview: id, claim })
					}),
					cookies: { get: () => undefined },
					url: new URL(`http://x/browse/${LONE}?/undoAdd&from=${encodeURIComponent(from)}`)
				}) as never;
			const engineOn = async <T>(body: () => Promise<T>) => {
				const before = process.env.ENGINE_URL;
				process.env.ENGINE_URL = 'http://127.0.0.1:1';
				try {
					return await body();
				} finally {
					// Assigning `undefined` would leave the word "undefined" set.
					if (before === undefined) delete process.env.ENGINE_URL;
					else process.env.ENGINE_URL = before;
				}
			};
			/** The ADD's claim, as its landing carried it to the band. */
			const claimIn = (to: string) => new URL(to, 'http://x').searchParams.get('claim') ?? '';
			const undone = async (first: number, id: string, from: string, claim: string) => {
				const { actions } = await import('../src/routes/browse/[source]/+page.server');
				try {
					await actions.undoAdd(event(first, id, from, claim));
				} catch (e) {
					return e as { status: number; location: string };
				}
				throw new Error('UNDO answered without landing');
			};

			it('through the source’s page, whose own ← is the tag’s screen, the UNDO’s second press too', async () => {
				try {
					install();
					const first = record('/manga/from');
					const { id, to } = await addOutsideReveal('/manga/from');
					const claim = claimIn(to);
					const { sourceOrigin } = await import('$lib/library/origin');
					const { backOrigin } = await import('$lib/library/tag-search');
					await engineOn(async () => {
						const landed = await undone(first, id, ORIGIN, claim);
						expect(landed.status).toBe(303);
						const at = new URL(landed.location, 'http://x');
						expect(at.pathname).toBe(`/downloads/source/${id}`);
						// Each hop as the screen's own reader takes it: the preview's ←,
						// then the source page's.
						const preview = sourceOrigin(at.searchParams.get('from'));
						expect(preview.startsWith(`/browse/${LONE}?`)).toBe(true);
						expect(backOrigin(new URL(preview, 'http://x').searchParams.get('from'))).toBe(ORIGIN);
						// Pressed again, with the series gone: undoes nothing, lands the same.
						expect(await undone(first, id, ORIGIN, claim)).toMatchObject({
							status: 303,
							location: landed.location
						});
					});
				} finally {
					cleanUp();
				}
			});

			it('adds no way back for an origin `backOrigin` refuses, or none', async () => {
				try {
					install();
					const first = record('/manga/from');
					const { id, to } = await addOutsideReveal('/manga/from');
					const claim = claimIn(to);
					await engineOn(async () => {
						for (const from of ['//evil.example', `/browse/${LONE}`, 'https://evil.example/', ''])
							expect([from, (await undone(first, id, from, claim)).location]).toEqual([
								from,
								`/downloads/source/${id}`
							]);
					});
				} finally {
					cleanUp();
				}
			});

			it('is BROWSE, and no origin, when the source is not found', async () => {
				const { afterUndo } = await added();
				expect(afterUndo(sourceMangaId('999999', '/manga/x'), false, ORIGIN)).toBe('/browse');
			});
		});

		it('lands on the series inside reveal, its URL carrying the ADD’s claim for the band’s UNDO', async () => {
			try {
				install();
				const first = record('/manga/seen');
				const { id, key } = lone('/manga/seen');
				const r = await flags.addWatchingHidden(key, () => addToLibrary(id, NOW));
				const { addedLanding } = await added();
				const to = new URL(addedLanding(r, id, '', true, { added: id }), 'http://x');
				expect(to.pathname).toBe(`/series/${first}`);
				expect(Object.fromEntries(to.searchParams)).toEqual({
					added: id,
					claim: engine.addClaimOf(first)
				});
			} finally {
				cleanUp();
			}
		});

		it('lands on BROWSE with the band’s parameters, and the band is drawn and undone there', async () => {
			try {
				install();
				const first = record('/manga/first');
				// Found before the ADD: a browsing record is not a hidden series.
				expect(browse.browseSource(LONE, false)).not.toBeNull();
				const { r, id, key, to } = await addOutsideReveal('/manga/first', '2');
				expect(r).toEqual({ seriesId: first, hidByThisAdd: true });
				// The ADD made it 1 of 1 hidden: the source's page is not found any more.
				expect(browse.browseSource(LONE, false)).toBeNull();
				expect(browse.browseSource(LONE, true)?.mostlyHidden).toBe(true);
				// So ADD does not land there: BROWSE, with the band and nothing of the source's page.
				expect(to.startsWith(`/browse/${LONE}`)).toBe(false);
				const at = new URL(to, 'http://x');
				expect(at.pathname).toBe('/browse');
				// The ADD's claim rides with the band: its `added_at` and its own `arrived_at`.
				const claim = engine.addClaimOf(first)!;
				expect(claim).toMatch(/^\d+\.\d+$/);
				expect(Object.fromEntries(at.searchParams)).toEqual({
					added: 'hidden',
					series: String(first),
					preview: id,
					queued: '2',
					claim
				});
				// The band's series is still found by its id and key, and BROWSE draws it.
				expect(flags.addedHere(first, key)).toEqual({ entries: 2, touched: false, kind: 'manga' });
				const { addedBand, undoAdded } = await added();
				expect(await addedBand(at.searchParams, null, false)).toEqual({
					seriesId: first,
					preview: id,
					entries: 2,
					video: false,
					queued: '2',
					touched: false,
					claim,
					relinked: false,
					relinkedWords: null,
					sourceHidden: true,
					sourceName: null
				});
				// Inside reveal the source is here, so the band names it;
				// `sourceHidden` still says what outside reveal would be.
				expect(await addedBand(at.searchParams, null, true)).toMatchObject({
					sourceHidden: true,
					sourceName: 'Lone Source'
				});
				const form = (posted = claim) => {
					const f = new FormData();
					f.set('series', String(first));
					f.set('preview', id);
					f.set('claim', posted);
					return f;
				};
				// No claim, or another ADD's (taken out and ADDed again since): refused,
				// and the series stays.
				for (const posted of ['', `${claim}0`])
					expect(await undoAdded(form(posted), null, false)).toEqual({
						status: 409,
						message: RELINKED
					});
				expect(flags.addedHere(first, key)).not.toBeNull();
				// Read meanwhile: UNDO is refused, on BROWSE as on the source's page.
				db.prepare(
					`UPDATE entries SET read_at = ? WHERE id = (SELECT id FROM entries WHERE series_id = ? LIMIT 1)`
				).run(NOW, first);
				expect(await undoAdded(form(), null, false)).toEqual({
					status: 409,
					message: 'something of it is downloaded or read now'
				});
				// The source page's UNDO does not need the source found either (no 404 on a band it drew).
				expect(await undoAdded(form(), LONE, false)).toEqual({
					status: 409,
					message: 'something of it is downloaded or read now'
				});
				db.prepare(`UPDATE entries SET read_at = NULL WHERE series_id = ?`).run(first);
				// UNDO: out of the library; the source is found again, so the preview opens.
				expect(await undoAdded(form(), null, false)).toEqual({ to: `/downloads/source/${id}` });
				expect(flags.addedHere(first, key)).toBeNull();
				expect(browse.browseSource(LONE, false)).not.toBeNull();
				expect(await addedBand(at.searchParams, null, false)).toBeNull();
				// UNDO twice: nothing undone, the same landing.
				expect(await undoAdded(form(), null, false)).toEqual({ to: `/downloads/source/${id}` });
				// A band of another source is not this source page's to undo.
				expect(await undoAdded(form(), MANGA, false)).toEqual({ to: `/downloads/source/${id}` });
			} finally {
				cleanUp();
			}
		});

		it('a chapter landed since the band was drawn: UNDO, its landing and the reload all say downloaded, not ADDed again since', async () => {
			try {
				install();
				const first = record('/manga/landed');
				const { id, key, to } = await addOutsideReveal('/manga/landed');
				const at = new URL(to, 'http://x');
				const claim = at.searchParams.get('claim')!;
				expect(claim).toBe(engine.addClaimOf(first));
				// A download's attach, as import/write.ts writes it: the entry is
				// available and arrived now, and the series with it, the chapter unread.
				const landed = NOW + 60_000;
				const one = `(SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1)`;
				db.prepare(`UPDATE entries SET available = 1, file = 'c1.cbz' WHERE id = ${one}`).run(
					first
				);
				db.prepare(`UPDATE entries SET arrived_at = ? WHERE id = ${one}`).run(landed, first);
				db.prepare(
					`UPDATE series SET arrived_at = @now WHERE id = @series AND EXISTS (
						SELECT 1 FROM entries WHERE series_id = @series AND arrived_at = @now AND read_at IS NULL)`
				).run({ now: landed, series: first });
				// NEW's clock moved; the ADD's claim did not.
				expect(engine.addClaimOf(first)).toBe(claim);
				const { addedBand, undoAdded, refusedLanding, standingRefusal } = await added();
				const f = new FormData();
				f.set('series', String(first));
				f.set('preview', id);
				f.set('claim', claim);
				const r = await undoAdded(f, null, false);
				expect(r).toEqual({ status: 409, message: 'something of it is downloaded or read now' });
				expect(flags.addedHere(first, key)).toMatchObject({ touched: true });
				// The no-script landing keeps the touched code, and its reload stands on it.
				const back = new URL(refusedLanding(f, null, 'message' in r ? r.message : ''), 'http://x');
				expect(back.searchParams.get('refused')).toBe('409');
				const band = await addedBand(back.searchParams, null, false);
				// Touched, and its refusal is downloaded; the claim still names this ADD.
				expect(band).toMatchObject({ touched: true, relinked: false });
				expect(standingRefusal('409', band)).toBe('something of it is downloaded or read now');
				// A landing written before this order (`refused=relinked`) stands as downloaded too.
				expect(standingRefusal('relinked', band)).toBe('something of it is downloaded or read now');
			} finally {
				cleanUp();
			}
		});

		it('a chapter landed since the band was drawn, then removed: the band still offers UNDO, and UNDO with its claim takes the series out', async () => {
			try {
				install();
				const first = record('/manga/landed-removed');
				const { id, key, to } = await addOutsideReveal('/manga/landed-removed');
				const at = new URL(to, 'http://x');
				const claim = at.searchParams.get('claim')!;
				expect(claim).toBe(engine.addClaimOf(first));
				// A download's attach, as import/write.ts writes it (the series'
				// `arrived_at` moves to the landing, NEW's clock), the chapter unread.
				const landed = NOW + 60_000;
				const one = `(SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1)`;
				db.prepare(`UPDATE entries SET available = 1, file = 'c1.cbz' WHERE id = ${one}`).run(
					first
				);
				db.prepare(`UPDATE entries SET arrived_at = ? WHERE id = ${one}`).run(landed, first);
				db.prepare(
					`UPDATE series SET arrived_at = @now WHERE id = @series AND EXISTS (
						SELECT 1 FROM entries WHERE series_id = @series AND arrived_at = @now AND read_at IS NULL)`
				).run({ now: landed, series: first });
				// Then REMOVE DOWNLOADED, as `noFile` (downloaded.ts) writes it: the
				// file goes, and nothing moves the series' `arrived_at` back.
				db.prepare(`UPDATE entries SET available = 0, file = '' WHERE id = ${one}`).run(first);
				expect(engine.addClaimOf(first)).toBe(claim);
				const { addedBand, undoAdded, shelveAdded } = await added();
				// BROWSE's hidden band: neither refusal, so UNDO is offered.
				expect(await addedBand(at.searchParams, null, false)).toMatchObject({
					touched: false,
					relinked: false,
					relinkedWords: null
				});
				// Still the band's own ADD, and not touched: its chip shelves it.
				const shelf = (await import('$lib/server/library')).createCollection('Landed Removed');
				const c = new FormData();
				c.set('series', String(first));
				c.set('preview', id);
				c.set('collection', String(shelf));
				c.set('on', '1');
				c.set('claim', claim);
				expect(await shelveAdded(c, null)).toEqual({ collection: shelf, on: true });
				const f = new FormData();
				f.set('series', String(first));
				f.set('preview', id);
				f.set('claim', claim);
				expect(await undoAdded(f, null, false)).toEqual({ to: `/downloads/source/${id}` });
				expect(flags.addedHere(first, key)).toBeNull();
			} finally {
				cleanUp();
			}
		});

		describe('its shelf chips, asked as UNDO asks', () => {
			const createCollection = async (name: string) =>
				(await import('$lib/server/library')).createCollection(name);
			const shelvesOf = (series: number) =>
				db
					.prepare(
						`SELECT collection_id FROM collection_series WHERE series_id = ? ORDER BY collection_id`
					)
					.pluck()
					.all(series) as number[];
			const shelfCount = () =>
				(db.prepare(`SELECT COUNT(*) AS n FROM collections`).get() as { n: number }).n;
			const chip = (series: number, preview: string, collection: number, claim: string) => {
				const f = new FormData();
				f.set('series', String(series));
				f.set('preview', preview);
				f.set('collection', String(collection));
				f.set('on', '1');
				f.set('claim', claim);
				return f;
			};
			const named = (name: string, band: string) => {
				const f = new FormData();
				f.set('name', name);
				f.set('band', band);
				return f;
			};
			// BROWSE's + NEW SHELF, posted from the band's own page.
			const here = new URL('http://x/browse?/newShelf');

			it('a band whose ADD was taken out and ADDed again since: the chip and + NEW SHELF are refused, nothing is shelved or made, and the band says so before UNDO', async () => {
				try {
					install();
					const first = record('/manga/chip-again');
					const a = await addOutsideReveal('/manga/chip-again');
					const at = new URL(a.to, 'http://x');
					expect(at.pathname).toBe('/browse');
					const claim = at.searchParams.get('claim')!;
					// Another tab's UNDO, then its ADD from the same preview: the
					// same key, another ADD (its own `arrived_at`), nothing of it
					// downloaded or read.
					expect(engine.undoAdd(first, claim)).toBe(true);
					record('/manga/chip-again');
					const again = (await flags.addWatchingHidden(a.key, () => addToLibrary(a.id, NOW + 5)))
						.seriesId;
					expect(again).toBe(first);
					expect(engine.addClaimOf(again)).not.toBe(claim);
					const { addedBand, shelveAdded, newShelfAdded } = await added();
					const shelf = await createCollection('Chip Again');
					const before = shelfCount();
					expect(await shelveAdded(chip(again, a.id, shelf, claim), null)).toEqual({
						status: 409,
						message: RELINKED
					});
					// A post with no claim field at all is a claim of none.
					const none = chip(again, a.id, shelf, '');
					none.delete('claim');
					expect(await shelveAdded(none, null)).toEqual({ status: 409, message: RELINKED });
					expect(shelvesOf(again)).toEqual([]);
					expect(await newShelfAdded(named('Made Anyway', a.to), null, here, null)).toEqual({
						status: 409,
						message: RELINKED
					});
					expect(shelfCount()).toBe(before);
					expect(shelvesOf(again)).toEqual([]);
					// The band reads the same refusal, with the server's words.
					expect(await addedBand(at.searchParams, null, false)).toMatchObject({
						touched: false,
						relinked: true,
						relinkedWords: RELINKED
					});
					// The newer ADD's own band shelves it.
					const theirs = engine.addClaimOf(again)!;
					expect(await shelveAdded(chip(again, a.id, shelf, theirs), null)).toEqual({
						collection: shelf,
						on: true
					});
					expect(shelvesOf(again)).toEqual([shelf]);
				} finally {
					cleanUp();
				}
			});

			it('a band whose ADD was taken out and ADDed again since, and read since: the chip and + NEW SHELF are refused, and the band says the touched words first', async () => {
				try {
					install();
					const first = record('/manga/chip-again-read');
					const a = await addOutsideReveal('/manga/chip-again-read');
					const at = new URL(a.to, 'http://x');
					const claim = at.searchParams.get('claim')!;
					// Another tab's UNDO, then its ADD from the same preview, then a
					// chapter of the newer ADD read: touched, and another ADD than the
					// band's, whatever is read since.
					expect(engine.undoAdd(first, claim)).toBe(true);
					record('/manga/chip-again-read');
					const again = (await flags.addWatchingHidden(a.key, () => addToLibrary(a.id, NOW + 5)))
						.seriesId;
					expect(again).toBe(first);
					db.prepare(
						`UPDATE entries SET read_at = ? WHERE id = (SELECT id FROM entries WHERE series_id = ? LIMIT 1)`
					).run(NOW + 6, again);
					expect(engine.addClaimOf(again)).not.toBe(claim);
					const { addedBand, shelveAdded, newShelfAdded, undoAdded } = await added();
					const shelf = await createCollection('Chip Again Read');
					const before = shelfCount();
					expect(await shelveAdded(chip(again, a.id, shelf, claim), null)).toEqual({
						status: 409,
						message: RELINKED
					});
					expect(shelvesOf(again)).toEqual([]);
					expect(await newShelfAdded(named('Made Anyway', a.to), null, here, null)).toEqual({
						status: 409,
						message: RELINKED
					});
					expect(shelfCount()).toBe(before);
					expect(shelvesOf(again)).toEqual([]);
					// Both refusals stand; the band draws touched's words first, as
					// its UNDO answers them (touched is asked first there).
					expect(await addedBand(at.searchParams, null, false)).toMatchObject({
						touched: true,
						relinked: true,
						relinkedWords: RELINKED
					});
					const f = new FormData();
					f.set('series', String(again));
					f.set('preview', a.id);
					f.set('claim', claim);
					expect(await undoAdded(f, null, false)).toEqual({
						status: 409,
						message: 'something of it is downloaded or read now'
					});
					// The newer ADD's own band shelves it.
					const theirs = engine.addClaimOf(again)!;
					expect(await shelveAdded(chip(again, a.id, shelf, theirs), null)).toEqual({
						collection: shelf,
						on: true
					});
					expect(shelvesOf(again)).toEqual([shelf]);
				} finally {
					cleanUp();
				}
			});

			it('a band whose series was read since: still its own ADD, so the chip shelves it, and the band says read, not ADDed again since', async () => {
				try {
					install();
					const first = record('/manga/chip-read');
					const a = await addOutsideReveal('/manga/chip-read');
					const at = new URL(a.to, 'http://x');
					const claim = at.searchParams.get('claim')!;
					db.prepare(
						`UPDATE entries SET read_at = ? WHERE id = (SELECT id FROM entries WHERE series_id = ? LIMIT 1)`
					).run(NOW + 6, first);
					const { addedBand, shelveAdded } = await added();
					const shelf = await createCollection('Chip Read');
					expect(await shelveAdded(chip(first, a.id, shelf, claim), null)).toEqual({
						collection: shelf,
						on: true
					});
					expect(shelvesOf(first)).toEqual([shelf]);
					expect(await addedBand(at.searchParams, null, false)).toMatchObject({
						touched: true,
						relinked: false,
						relinkedWords: null
					});
				} finally {
					cleanUp();
				}
			});

			it('a band a chapter landed in since: the chip and + NEW SHELF still shelve it, and the band says downloaded, not ADDed again since', async () => {
				try {
					install();
					const first = record('/manga/chip-landed');
					const a = await addOutsideReveal('/manga/chip-landed');
					const at = new URL(a.to, 'http://x');
					const claim = at.searchParams.get('claim')!;
					// A download's attach, as import/write.ts writes it: NEW's clock
					// moves, and the ADD's claim stays.
					const landed = NOW + 60_000;
					const one = `(SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1)`;
					db.prepare(`UPDATE entries SET available = 1, file = 'c1.cbz' WHERE id = ${one}`).run(
						first
					);
					db.prepare(`UPDATE entries SET arrived_at = ? WHERE id = ${one}`).run(landed, first);
					db.prepare(
						`UPDATE series SET arrived_at = @now WHERE id = @series AND EXISTS (
							SELECT 1 FROM entries WHERE series_id = @series AND arrived_at = @now AND read_at IS NULL)`
					).run({ now: landed, series: first });
					expect(engine.addClaimOf(first)).toBe(claim);
					const { addedBand, shelveAdded, newShelfAdded } = await added();
					const shelf = await createCollection('Chip Landed');
					expect(await shelveAdded(chip(first, a.id, shelf, claim), null)).toEqual({
						collection: shelf,
						on: true
					});
					const made = await newShelfAdded(named('Landed New', a.to), null, here, null);
					expect(made).toMatchObject({ to: expect.stringMatching(/^\/browse\?/) });
					const madeId = 'collection' in made ? made.collection : 0;
					expect(shelvesOf(first)).toEqual([shelf, madeId].sort((x, y) => x - y));
					// Touched wins, as UNDO asks it first: no claim's words.
					expect(await addedBand(at.searchParams, null, false)).toMatchObject({
						touched: true,
						relinked: false,
						relinkedWords: null
					});
				} finally {
					cleanUp();
				}
			});
		});

		it('still lands on the source’s page while the source stays found, and UNDO lands on BROWSE once it is not', async () => {
			try {
				install();
				// Two shown series here: one more hidden is 1 of 3, and the source is still found.
				const shown = [
					write(keyOf(LONE, '/manga/s1'), 'Lone Shown 1', 'manga'),
					write(keyOf(LONE, '/manga/s2'), 'Lone Shown 2', 'manga')
				];
				const first = record('/manga/first');
				const a = await addOutsideReveal('/manga/first');
				expect(a.r.hidByThisAdd).toBe(true);
				expect(new URL(a.to, 'http://x').pathname).toBe(`/browse/${LONE}`);
				expect(new URL(a.to, 'http://x').searchParams.get('tab')).toBe('latest');
				const { addedBand, undoAdded } = await added();
				const band = await addedBand(new URL(a.to, 'http://x').searchParams, LONE, false);
				expect(band?.sourceHidden).toBe(false);
				// The source is found, so it is named outside reveal too.
				expect(band?.sourceName).toBe('Lone Source');
				// The second ADD makes it 2 of 4 hidden, and a third 3 of 5: mostly hidden now.
				const second = record('/manga/second');
				const b = await addOutsideReveal('/manga/second');
				expect(new URL(b.to, 'http://x').pathname).toBe(`/browse/${LONE}`);
				record('/manga/third');
				const c = await addOutsideReveal('/manga/third');
				expect(new URL(c.to, 'http://x').pathname).toBe('/browse');
				// The first band, drawn on the source's page before the third ADD hid
				// the source: its UNDO still runs from there (no 404), and leaves 2 of
				// 4 hidden, which is not mostly hidden, so the preview opens.
				const f = new FormData();
				f.set('series', String(first));
				f.set('preview', a.id);
				f.set('claim', new URL(a.to, 'http://x').searchParams.get('claim') ?? '');
				expect(await undoAdded(f, LONE, false)).toEqual({ to: `/downloads/source/${a.id}` });
				// Hide one shown series: 3 of 4 hidden, so the next UNDO lands on BROWSE.
				db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(shown[0]);
				forgetSourceUse();
				// A post with no claim field at all (a page from before claims, a
				// script) names no ADD, so it is refused like an empty claim, and
				// the series stays: the id and key alone would take back a newer
				// ADD of the same preview. The band's own form always posts it.
				const g = new FormData();
				g.set('series', String(second));
				g.set('preview', b.id);
				expect(browse.browseSource(LONE, false)).toBeNull();
				expect(await undoAdded(g, LONE, false)).toEqual({ status: 409, message: RELINKED });
				expect(flags.addedHere(second, b.key)).not.toBeNull();
				// Its band's own claim takes it out, and lands on BROWSE.
				g.set('claim', new URL(b.to, 'http://x').searchParams.get('claim') ?? '');
				expect(await undoAdded(g, LONE, false)).toEqual({ to: '/browse' });
				expect(flags.addedHere(second, b.key)).toBeNull();
			} finally {
				cleanUp();
			}
		});
	});
});

describe('CONCEAL ITS SERIES', () => {
	// The route's own module: what the settings page and BROWSE call.
	const conceal = () => import('../src/routes/browse/conceal.server');
	const works = () => import('$lib/server/works');
	const hidden = (id: number) =>
		(db.prepare(`SELECT hidden FROM series WHERE id = ?`).get(id) as { hidden: number } | undefined)
			?.hidden;
	const settingsRows = () =>
		(db.prepare(`SELECT COUNT(*) AS n FROM settings`).get() as { n: number }).n;
	const idsOf = (query: string) =>
		new URLSearchParams(query)
			.get('concealed')!
			.split(',')
			.map((p) => Number(p.split('.')[0]))
			.sort((a, b) => a - b);
	const form = (query: string) => {
		const f = new FormData();
		for (const [k, v] of new URLSearchParams(query)) f.set(k, v);
		return f;
	};

	it('hides every shown series from the source and its Works whole, says so, and UNDO shows only those', async () => {
		const { concealCount, conceal: press, concealBand, undoConceal } = await conceal();
		const { createWork, ungroup } = await works();
		const made: number[] = [];
		let workId: number | null = null;
		const settingsBefore = settingsRows();
		try {
			// From the source: two shown (one a Work's part) and one hidden for its own reasons.
			const part = write(keyOf(MANGA, '/manga/part'), 'A Part From The Manga Source', 'manga');
			const own = write(keyOf(MANGA, '/manga/own'), 'Hidden For Its Own Reasons', 'manga');
			// The Work's other part, from no source at all.
			const other = write('hentoid-dir:nhentai/The Other Part', 'The Other Part', 'doujin');
			made.push(part, own, other);
			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(own);
			workId = createWork({ seriesIds: [part, other], name: 'The Concealed Work', now: NOW }).work
				.id;
			// The source's last series, the newest id: the one an id could be given again.
			const last = write(keyOf(MANGA, '/manga/last'), 'The Last One Added', 'manga');
			made.push(last);
			forgetSourceUse();

			// What will change: three from it (the hidden one is not), one more for the Work.
			expect(concealCount(MANGA)).toEqual({ own: 3, others: 1, works: 1 });
			const done = press(MANGA);
			if (!done.ok) throw new Error(done.message);
			expect(idsOf(done.query)).toEqual([mangaSeries, part, other, last].sort((a, b) => a - b));
			for (const id of [mangaSeries, part, other, last, own]) expect(hidden(id)).toBe(1);
			// It is an action, not a switch: nothing kept, and the switches untouched.
			expect(settingsRows()).toBe(settingsBefore);
			expect(flags.sourceFlags(MANGA)).toEqual({
				hidden: false,
				addedHidden: false,
				offHistory: false,
				neverTracked: false
			});
			// The band, from its URL alone (what a reload reads).
			expect(concealBand(new URLSearchParams(done.query))).toMatchObject({
				hidden: 4,
				own: 3,
				others: 1,
				works: 1
			});
			// Nothing shown is left: the cell is disabled, and a press anyway refused.
			expect(concealCount(MANGA)).toEqual({ own: 0, others: 0, works: 0 });
			expect(press(MANGA)).toEqual({ ok: false, message: 'nothing from it is shown' });
			// The source is mostly hidden now: outside reveal it is not found.
			expect(browse.browseSource(MANGA, false)).toBeNull();
			expect(browse.browseSource(MANGA, true)).not.toBeNull();

			// Between the press and UNDO: the last one deleted, and the id given to
			// a series added since, hidden on its own. UNDO must not show it.
			db.prepare(`DELETE FROM series WHERE id = ?`).run(last);
			made.splice(made.indexOf(last), 1);
			const later = write(keyOf(MANGA, '/manga/later'), 'Added After The Press', 'manga');
			made.push(later);
			expect(later).toBe(last);
			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(later);

			expect(undoConceal(form(done.query))).toBeNull();
			for (const id of [mangaSeries, part, other]) expect(hidden(id)).toBe(0);
			// Hidden before the press, and added after it: both stay hidden.
			expect(hidden(own)).toBe(1);
			expect(hidden(later)).toBe(1);
			expect(browse.browseSource(MANGA, false)).not.toBeNull();
			// The band's URL after UNDO says nothing; UNDO twice changes nothing.
			expect(concealBand(new URLSearchParams(done.query))).toBeNull();
			expect(undoConceal(form(done.query))).toBeNull();
			for (const id of [mangaSeries, part, other]) expect(hidden(id)).toBe(0);
			expect(hidden(later)).toBe(1);
		} finally {
			if (workId !== null) ungroup(workId);
			for (const id of made) db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
			db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(mangaSeries);
			forgetSourceUse();
		}
	});

	it('counts only what is still hidden: a Work shown again meanwhile is left as it is', async () => {
		const { conceal: press, concealBand, undoConceal } = await conceal();
		const { createWork, ungroup, setHiddenWhole } = await works();
		const made: number[] = [];
		let workId: number | null = null;
		try {
			const part = write(keyOf(MANGA, '/manga/part2'), 'A Second Part From It', 'manga');
			const other = write('hentoid-dir:nhentai/Another Part', 'Another Part', 'doujin');
			made.push(part, other);
			workId = createWork({ seriesIds: [part, other], name: 'The Concealed Work', now: NOW }).work
				.id;
			forgetSourceUse();
			const done = press(MANGA);
			if (!done.ok) throw new Error(done.message);
			// Shown again from the library, by its other part: the Work comes back whole.
			setHiddenWhole([other], false);
			expect(hidden(part)).toBe(0);
			// The band counts what UNDO has left to show: the series in no Work.
			expect(concealBand(new URLSearchParams(done.query))).toMatchObject({
				hidden: 1,
				own: 1,
				others: 0,
				works: 0
			});
			expect(undoConceal(form(done.query))).toBeNull();
			for (const id of [mangaSeries, part, other]) expect(hidden(id)).toBe(0);
		} finally {
			if (workId !== null) ungroup(workId);
			for (const id of made) db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
			db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(mangaSeries);
			forgetSourceUse();
		}
	});

	// A count on a size past it (COMMON.md): 600 conceals, 601 is refused, and
	// the count is the source's own shown series plus the other parts of their
	// Works (`conceal.server.ts`), so the mix is 599 + 1 and then 600 + 1.
	// Six hundred series written one by one: past the default 5 s on a 4-core runner.
	it('conceals 600 and refuses 601, counting a Work’s other parts too', async () => {
		const { concealCount, conceal: press, concealBand, undoConceal } = await conceal();
		const { createWork, ungroup } = await works();
		const CAP = '320';
		const capKey = (i: number) => keyOf(CAP, `/manga/cap${i}`);
		const series = (key: string, title: string) => {
			writeSeries(plan(key, title, 'manga'), { rootId: mihonRoot, jobId: null, now: NOW }, db);
			return seriesOf(key);
		};
		let workId: number | null = null;
		let other: number | null = null;
		const made: number[] = [];
		try {
			db.prepare(
				`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
				VALUES ('en.cap', 'Cap Source', 'manga', 1, '1.0', '1.4', ?, 0, 0)`
			).run('en.cap'.padEnd(64, 'x'));
			db.prepare(
				`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'en.cap', 'Cap Source', 'en', 'https://cap.example')`
			).run(CAP);
			// 599 from it, the last of them a Work's part; and one part from no
			// source at all. Its own shown series are 599, its Work's part 1.
			for (let i = 0; i < 599; i++) made.push(series(capKey(i), `Cap Series ${i}`));
			const part = made[made.length - 1];
			other = series('hentoid-dir:nhentai/Cap Part', 'The Cap Work’s Other Part');
			workId = createWork({ seriesIds: [part, other], name: 'The Cap Work', now: NOW }).work.id;
			forgetSourceUse();
			expect(concealCount(CAP)).toEqual({ own: 599, others: 1, works: 1 });
			const done = press(CAP);
			if (!done.ok) throw new Error(done.message);
			// 600 hidden: 599 from the source and the Work's part with them.
			expect(concealBand(new URLSearchParams(done.query))).toMatchObject({
				hidden: 600,
				own: 599,
				others: 1,
				works: 1
			});
			expect(undoConceal(form(done.query))).toBeNull();
			// One more shown series, and the same press is refused rather than
			// putting an id past the cap into the band's URL.
			made.push(series(capKey(599), 'Cap Series 599'));
			forgetSourceUse();
			expect(concealCount(CAP)).toEqual({ own: 600, others: 1, works: 1 });
			expect(press(CAP)).toEqual({
				ok: false,
				message: 'more than 600 series: hide them from the library'
			});
			// Nothing was hidden by the refusal.
			expect(made.filter((id) => hidden(id) === 1)).toEqual([]);
		} finally {
			if (workId !== null) ungroup(workId);
			for (const id of made) db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
			if (other !== null) db.prepare(`DELETE FROM series WHERE id = ?`).run(other);
			db.prepare(`DELETE FROM engine_sources WHERE id = ?`).run(CAP);
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'en.cap'`).run();
			forgetSourceUse();
		}
	}, 30_000);
});

describe('BROWSE’s own band actions off the engine backend', () => {
	// `downloadsBackend()` is ENGINE_URL and ENGINE_TOKEN both set; this spec's
	// own environment has the token and no URL, and only a case that needs the
	// engine puts one there.
	const route = () => import('../src/routes/browse/+page.server');
	// A form post with nothing in it: what a stale band's UNDO sends when its
	// series is gone. Its body is a form one, or `formData()` is not the path taken.
	const post = () =>
		new Request('http://x/browse?/undoAdd', {
			method: 'POST',
			body: new URLSearchParams()
		});
	const cookies = { get: () => undefined };

	it('answer 404, as the load does, before they reach anything to undo', async () => {
		const { downloadsBackend } = await import('$lib/server/engine/run');
		expect(downloadsBackend()).toBe('none');
		const { actions } = await route();
		await expect(actions.undoConceal({ request: post() } as never)).rejects.toMatchObject({
			status: 404
		});
		await expect(actions.undoAdd({ request: post(), cookies } as never)).rejects.toMatchObject({
			status: 404
		});
	});

	it('run on the engine backend, and land as their own bands do', async () => {
		const before = process.env.ENGINE_URL;
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		try {
			const { actions } = await route();
			// An empty post undoes nothing and lands on BROWSE: a redirect, not a 404.
			await expect(actions.undoConceal({ request: post() } as never)).rejects.toMatchObject({
				status: 303,
				location: '/browse'
			});
			await expect(actions.undoAdd({ request: post(), cookies } as never)).rejects.toMatchObject({
				status: 303,
				location: '/browse'
			});
		} finally {
			process.env.ENGINE_URL = before;
		}
	});
});

describe('a refused UNDO’s landing and words', () => {
	// The band's own form, as AddedBand posts it: series and preview, nothing else.
	const form = (series: string, preview: string) => {
		const f = new FormData();
		f.set('series', series);
		f.set('preview', preview);
		return f;
	};
	// The least a band carries; only `touched` and `relinked` are asked by standingRefusal.
	const band = (touched: boolean, relinked = false) => ({
		seriesId: 1,
		preview: 'preview',
		entries: 1,
		video: false,
		queued: null,
		touched,
		claim: null,
		relinked,
		relinkedWords: relinked ? RELINKED : null,
		sourceHidden: false,
		sourceName: null
	});
	const landing = async (queued: string | null) => {
		const { refusedLanding } = await import('../src/routes/browse/added.server');
		const preview = sourceMangaId(MANGA, '/manga/a');
		const u = new URL(refusedLanding(form('7', preview), queued), 'http://x');
		return { u, preview };
	};

	it('builds BROWSE’s own URL, carrying the band and the code and never the words', async () => {
		const { u, preview } = await landing(null);
		expect(u.pathname).toBe('/browse');
		expect(Object.fromEntries(u.searchParams)).toEqual({
			added: 'hidden',
			series: '7',
			preview,
			refused: '409'
		});
	});

	it('falls back to an empty series and preview when the form carries none', async () => {
		const { refusedLanding } = await import('../src/routes/browse/added.server');
		const u = new URL(refusedLanding(new FormData(), null), 'http://x');
		expect(Object.fromEntries(u.searchParams)).toEqual({
			added: 'hidden',
			series: '',
			preview: '',
			refused: '409'
		});
		expect(u.searchParams.has('queued')).toBe(false);
	});

	it('keeps the ADD’s catalog when it is BROWSE’s own, and drops any other', async () => {
		const { refusedLanding } = await import('../src/routes/browse/added.server');
		const preview = sourceMangaId(MANGA, '/manga/a');
		for (const [catalog, kept] of [
			['/browse/7?q=a', '/browse/7?q=a'],
			['/downloads/search?q=b', null],
			['https://elsewhere.example/browse/7', null],
			['//elsewhere.example/browse/7', null],
			['', null]
		] as const) {
			const f = form('7', preview);
			f.set('catalog', catalog);
			const u = new URL(refusedLanding(f, null), 'http://x');
			expect(u.searchParams.get('catalog'), catalog).toBe(kept);
			// The rest of the band's URL is what it was without a catalog.
			expect(u.searchParams.get('refused')).toBe('409');
			expect(u.searchParams.get('preview')).toBe(preview);
		}
	});

	it('keeps a queued count the band accepts, and drops one it does not', async () => {
		for (const [queued, kept] of [
			['down', true],
			['3', true],
			['soon', false],
			['', false],
			[null, false]
		] as const) {
			const { u } = await landing(queued);
			expect(u.searchParams.get('queued'), String(queued)).toBe(kept ? queued : null);
		}
	});

	it('carries the claim, and gives a claim’s refusal its own code', async () => {
		const { refusedLanding } = await import('../src/routes/browse/added.server');
		const preview = sourceMangaId(MANGA, '/manga/a');
		const f = form('7', preview);
		f.set('claim', '5.6');
		expect(Object.fromEntries(new URL(refusedLanding(f, null), 'http://x').searchParams)).toEqual({
			added: 'hidden',
			series: '7',
			preview,
			refused: '409',
			claim: '5.6'
		});
		expect(new URL(refusedLanding(f, null, RELINKED), 'http://x').searchParams.get('refused')).toBe(
			'relinked'
		);
		// The touched refusal's words keep its own code.
		expect(
			new URL(
				refusedLanding(f, null, 'something of it is downloaded or read now'),
				'http://x'
			).searchParams.get('refused')
		).toBe('409');
	});

	it('turns every code it can meet into words, and nothing else', async () => {
		const { refusedWords, UNDO_REFUSED } = await import('../src/routes/browse/added.server');
		expect(refusedWords('409')).toBe(UNDO_REFUSED);
		expect(refusedWords('relinked')).toBe(RELINKED);
		// `undoAdd` is a local DELETE and never asks the engine, so an engine that
		// is down refuses no UNDO: a typed `refused=503` means nothing.
		for (const code of [null, '', '503', '410', '409 ', '0', 'UNDO'])
			expect(refusedWords(code), String(code)).toBeNull();
	});

	it('stands only while its cause does: a 409 needs the band touched', async () => {
		const { standingRefusal, UNDO_REFUSED } = await import('../src/routes/browse/added.server');
		expect(standingRefusal('409', band(true))).toBe(UNDO_REFUSED);
		expect(standingRefusal('409', band(false))).toBeNull();
		// A typed 503 hides no UNDO the server would take, touched or not.
		expect(standingRefusal('503', band(false))).toBeNull();
		expect(standingRefusal('503', band(true))).toBeNull();
		// No band drawn, or a code with no words: nothing to say.
		expect(standingRefusal('409', null)).toBeNull();
		expect(standingRefusal('410', band(true))).toBeNull();
		expect(standingRefusal(null, band(true))).toBeNull();
		// A claim's refusal stands while the band's claim names no ADD of it.
		expect(standingRefusal('relinked', band(false, true))).toBe(RELINKED);
		expect(standingRefusal('relinked', band(false, false))).toBeNull();
		// Touched is asked first, as UNDO asks it: a downloaded or read series
		// stands as that, whichever refusal the URL named.
		expect(standingRefusal('relinked', band(true, false))).toBe(UNDO_REFUSED);
		expect(standingRefusal('relinked', band(true, true))).toBe(UNDO_REFUSED);
		expect(standingRefusal('409', band(true, true))).toBe(UNDO_REFUSED);
	});
});

describe('PIN: the sources a search asks first (c1142)', () => {
	beforeEach(() => {
		getDb().prepare(`DELETE FROM settings WHERE key LIKE 'source.pinned:%'`).run();
	});

	it('pins and unpins in the settings table, one row per pinned source', () => {
		expect(flags.pinnedSources()).toEqual(new Set());
		flags.setPinned(['2001', 'ln:royal', '2001'], true);
		expect(flags.pinnedSources()).toEqual(new Set(['2001', 'ln:royal']));
		expect(
			getDb()
				.prepare(`SELECT key FROM settings WHERE key LIKE 'source.pinned:%' ORDER BY key`)
				.all()
		).toEqual([{ key: 'source.pinned:2001' }, { key: 'source.pinned:ln:royal' }]);
		flags.setPinned(['2001'], false);
		expect(flags.pinnedSources()).toEqual(new Set(['ln:royal']));
	});

	it('is none of a source’s own switches, so EXTENSIONS’ SELECT never offers it', () => {
		flags.setPinned(['2002'], true);
		expect(flags.SOURCE_FLAGS).not.toContain('pinned');
		expect(flags.sourceFlags('2002')).toEqual({
			hidden: false,
			addedHidden: false,
			offHistory: false,
			neverTracked: false
		});
	});
});
