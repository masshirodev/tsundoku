import { beforeAll, describe, expect, it } from 'vitest';
import { volumeMeta, volumeSub, type GroupedCard } from '$lib/library/grouped';
import { sheetMeta } from '$lib/library/labels';
import { isVolumeSeries, volumePlace, volumesIn } from '$lib/library/series';
import { planNovel, planNovelBook } from '$lib/import/novel-plan';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const lib = await import('$lib/server/library');
const books = await import('$lib/server/books');
const works = await import('$lib/server/works');
const { seriesPage } = await import('$lib/server/series');
const { writeSeries } = await import('$lib/server/import/write');
const { seasonFacts } = await import('$lib/server/season-facts');
import type { PlannedSeries } from '$lib/import/plan';

/**
 * The SQL half of the grouped tile: the one aggregate that gives every
 * grouped tile its volume count, its first volumes' entries and where the
 * reader is, the search that finds a series by a volume's title, and
 * CONTINUE's place inside a volume. The pure rule is
 * `tests/grouped-tile-domain.spec.ts`'s.
 */

const db = () => getDb();
const idOf = (title: string) =>
	(db().prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number }).id;
const entriesOf = (seriesId: number) =>
	db()
		.prepare(`SELECT id, file, position FROM entries WHERE series_id = ? ORDER BY position, id`)
		.all(seriesId) as { id: number; file: string; position: number }[];
const cardOf = (id: number, reveal = true) =>
	lib.tilesOf([id], reveal).find((c) => c.id === id) as GroupedCard | undefined;

const ONE = 'Villainess Level 99';
const TWO = 'Tensei Shitara Ken Deshita';
let grouped = 0;
let firsts: number[] = [];
let clock = 2_000_000_000_000;
const open = (entryId: number) =>
	db()
		.prepare(`UPDATE entries SET read_at = NULL, last_opened_at = ? WHERE id = ?`)
		.run((clock += 1000), entryId);

/**
 * What the series screen says of the same series, by its own rule
 * (`volumesIn`, `isVolumeSeries`, `volumePlace` over `seriesPage`'s entries),
 * against what the card and CONTINUE say. Every fact the tile draws is held
 * to it: the count, the spot each volume asks a cover of, and where the
 * reader is.
 */
function screenAgrees(id: number) {
	const page = seriesPage(id, true)!;
	const card = cardOf(id)!;
	const runs = volumesIn(page.entries);
	if (!isVolumeSeries(page)) {
		expect(card.volumes, 'the screen sees no volumes, and the tile none').toBeUndefined();
		return { page, card, runs };
	}
	expect(card.volumes?.count, 'the count is the screen’s').toBe(runs.length);
	// A cover may be asked of an available EPUB only (`readVolumeCover`).
	const spot = (run: (typeof runs)[number] | undefined) =>
		run?.find((e) => e.available && /\.epub$/i.test(e.file))?.id ?? null;
	expect(
		card.volumes!.spots.map((s) => s.entry),
		'each spot is its volume’s first readable entry'
	).toEqual([0, 1, 2, 3].map((i) => spot(runs[i])));
	const opened = page.entries
		.filter((e) => e.lastOpenedAt !== null)
		.sort((a, b) => b.lastOpenedAt! - a.lastOpenedAt! || a.number - b.number || a.id - b.id)[0];
	const place = opened ? volumePlace(page, opened) : null;
	expect(card.volumes!.at, 'the TV’s place is the screen’s').toEqual(
		place ? { volume: place.volume, chapter: place.chapter } : null
	);
	const row = lib.continueReading(true, 100).items.find((i) => i.id === id);
	if (row) expect(row.volume, 'CONTINUE’s place is the screen’s').toEqual(place);
	return { page, card, runs, place, row };
}

beforeAll(() => {
	seedSample(db(), Date.UTC(2026, 8, 22));
	// The app's own writer (doc/BOOKS.md, "Volumes of a novel"), not rows laid
	// by hand: the tile reads what GROUP really wrote.
	const made = books.groupIntoSeries({ seriesIds: [idOf(ONE), idOf(TWO)], name: 'Two Isekai' });
	grouped = made.seriesId;
	firsts = made.volumes ?? [];
});

describe('a series grouped from volumes', () => {
	it('carries its count and the first volumes’ entries', () => {
		const card = lib.listTiles({ reveal: false }).find((c) => c.id === grouped) as GroupedCard;
		expect(card).toBeTruthy();
		expect(card.volumes).toMatchObject({ count: 2 });
		// Each volume's first entry of the group, as GROUP returned them.
		expect(firsts).toHaveLength(2);
		expect(card.volumes!.spots.slice(0, 2).map((s) => s.entry)).toEqual(firsts);
		// Never more than four spots, whatever the group holds.
		expect(card.volumes!.spots).toHaveLength(4);
		expect(card.volumes!.spots.slice(2).every((s) => s.entry === null)).toBe(true);
		screenAgrees(grouped);
	});

	it('is the same card by id as on the grid, so SELECT reads a group with its volumes', () => {
		const grid = lib.listTiles({ reveal: false }).find((c) => c.id === grouped);
		expect(lib.tilesOf([grouped], false)).toEqual([grid]);
	});

	it('a one-file novel is no group, and neither is a manga with many chapters', () => {
		const plain = lib.listTiles({ reveal: false }).filter((c) => c.id !== grouped && !c.tile);
		const novel = plain.find((c) => c.title === 'Mushoku Tensei') as GroupedCard;
		expect(novel.volumes).toBeUndefined();
		expect('volumes' in novel, 'a plain card gains no key').toBe(false);
		const manga = plain.find((c) => c.title === 'Chainsaw Man') as GroupedCard;
		expect('volumes' in manga).toBe(false);
	});

	it('a volume whose file is gone is a striped spot, not a missing volume', () => {
		const file = entriesOf(grouped)[0].file;
		db()
			.prepare(`UPDATE entries SET available = 0 WHERE series_id = ? AND file = ?`)
			.run(grouped, file);
		try {
			const card = cardOf(grouped, false)!;
			expect(card.volumes!.spots[0].entry, 'the first volume has no readable entry').toBeNull();
			expect(card.volumes!.count, 'it is still a volume').toBe(2);
			screenAgrees(grouped);
		} finally {
			db()
				.prepare(`UPDATE entries SET available = 1 WHERE series_id = ? AND file = ?`)
				.run(grouped, file);
		}
	});

	it('counts no set-aside entry, and counts another file as the series screen does', () => {
		const now = Date.UTC(2026, 8, 22);
		const add = db().prepare(
			`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
				page_count, file, bytes, locator, volume, shadowed, matter, available)
			 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, ?, ?, ?, '', 1)`
		);
		const shadowed = Number(
			add.run(grouped, 900, 'Set aside', now, 'set-aside.epub', 'OEBPS/ch1.xhtml', 'Set aside', 1)
				.lastInsertRowid
		);
		try {
			const card = cardOf(grouped)!;
			expect(card.volumes!.count, 'a set-aside entry is no volume').toBe(2);
			expect(card.volumes!.spots.map((s) => s.entry)).not.toContain(shadowed);
			screenAgrees(grouped);
		} finally {
			db().prepare(`DELETE FROM entries WHERE id = ?`).run(shadowed);
		}
		// A visible file of another format is a run of its own on the series
		// screen, so it is a volume on the tile too -- one with no cover to ask.
		const pdf = Number(
			add.run(grouped, 901, 'A PDF', now, 'notes.pdf', 'OEBPS/ch1.xhtml', 'A PDF', 0)
				.lastInsertRowid
		);
		try {
			const { card } = screenAgrees(grouped);
			expect(card.volumes!.count).toBe(3);
			expect(card.volumes!.spots[2].entry, 'the PDF’s spot asks no cover').toBeNull();
		} finally {
			db().prepare(`DELETE FROM entries WHERE id = ?`).run(pdf);
		}
	});

	it('carries a volume’s chosen cover, the version its URL asks with', () => {
		const first = entriesOf(grouped)[0];
		db()
			.prepare(`UPDATE entries SET cover_picture = ?, cover_cut = 0.25 WHERE id = ?`)
			.run('abcdef0123456789.webp', first.id);
		try {
			const card = cardOf(grouped)!;
			expect(card.volumes!.spots[0].chosen).toEqual({
				page: null,
				picture: 'abcdef0123456789.webp',
				cut: 0.25
			});
			expect(card.volumes!.spots[1].chosen, 'the other volume chose nothing').toBeNull();
		} finally {
			db()
				.prepare(`UPDATE entries SET cover_picture = '', cover_cut = NULL WHERE id = ?`)
				.run(first.id);
		}
	});

	it('a hidden group is not listed and carries no volumes while reveal is off', () => {
		lib.setHidden([grouped], true);
		try {
			expect(lib.listTiles({ reveal: false }).some((c) => c.id === grouped)).toBe(false);
			expect(lib.tilesOf([grouped], false)).toEqual([]);
			expect(
				(lib.listTiles({ reveal: true }).find((c) => c.id === grouped) as GroupedCard).volumes!
					.count
			).toBe(2);
		} finally {
			lib.setHidden([grouped], false);
		}
	});

	it('reads the volumes inside the one card statement a shelf runs', () => {
		const conn = db();
		const prepare = conn.prepare.bind(conn);
		const statements = (reveal: boolean) => {
			const asked: string[] = [];
			conn.prepare = ((sql: string) => {
				asked.push(sql);
				return prepare(sql);
			}) as typeof conn.prepare;
			try {
				lib.listTiles({ reveal });
			} finally {
				conn.prepare = prepare;
			}
			return asked;
		};
		const withGroup = statements(false);
		const card = withGroup.filter((sql) => /\bvrows\b/.test(sql));
		expect(card, 'one card statement').toHaveLength(1);
		// A merged show's seasons are counted in the same statement.
		expect(withGroup.filter((sql) => /\bssum\b/.test(sql))).toEqual(card);
		// The same statements whether a grouped series is on the shelf or not:
		// the volume facts are no read per tile.
		lib.setHidden([grouped], true);
		try {
			// The page's ids are bound into the card statement's IN list, so the
			// statements are compared by count, not text.
			expect(statements(false)).toHaveLength(withGroup.length);
		} finally {
			lib.setHidden([grouped], false);
		}
	});
});

describe('the volume pass reads only the novels that name a volume', () => {
	// The series screen's rule has no runs until some entry names its volume
	// (`volumesIn`), so a web novel with no volume titles can never be grouped,
	// however many files it has. Its entries must not reach the windows at
	// all: a 1,500-chapter novel sorted four times over for a fact it cannot
	// have is what this pins. Not timed (time is flaky): the shelf's own card
	// statement is cut before its last SELECT and asked which series' entries
	// reached `vrows`.
	it('an untitled novel of many files never reaches the windows; a grouped one does', () => {
		const now = Date.UTC(2026, 9, 3);
		const rootId = (
			db().prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }
		).id;
		const untitled = Number(
			db()
				.prepare(
					`INSERT INTO series (root_id, title, kind, rating, favourite, hidden, public, hue,
						added_at, indexed_at, source, path, direction, description)
					 VALUES (?, 'Untitled Web Novel', 'novel', 0, 0, 0, 1, 10, ?, ?, 'epub', '/web', NULL, '')`
				)
				.run(rootId, now, now).lastInsertRowid
		);
		const add = db().prepare(
			`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
				page_count, file, bytes, locator, volume, shadowed, matter, available)
			 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, '', '', 0, '', 1)`
		);
		// Every chapter its own file: runs of one file each, were runs counted.
		// As long as a real web novel, and the statistics say so, so the planner
		// sees the library the pass is for.
		db().transaction(() => {
			for (let n = 1; n <= 2000; n++) add.run(untitled, n, `Ch. ${n}`, now, `web-${n}.epub`);
		})();
		db().exec('ANALYZE');
		try {
			const conn = db();
			const prepare = conn.prepare.bind(conn);
			let card: { sql: string; args: unknown[] } | null = null;
			conn.prepare = ((sql: string) => {
				const stmt = prepare(sql);
				if (!/\bvrows\b/.test(sql)) return stmt;
				const all = stmt.all.bind(stmt);
				stmt.all = ((...args: unknown[]) => {
					card = { sql, args };
					return all(...args);
				}) as typeof stmt.all;
				return stmt;
			}) as typeof conn.prepare;
			let tiles: GroupedCard[];
			try {
				tiles = lib.listTiles({ reveal: false });
			} finally {
				conn.prepare = prepare;
			}
			expect(tiles.some((c) => c.id === untitled)).toBe(true);
			expect('volumes' in tiles.find((c) => c.id === untitled)!).toBe(false);
			const { sql, args } = card!;
			const cut = sql.lastIndexOf('SELECT s.id, s.title');
			expect(cut, 'the card statement ends in its card SELECT').toBeGreaterThan(0);
			const walked = (
				db()
					.prepare(`${sql.slice(0, cut)} SELECT DISTINCT series_id AS id FROM vrows`)
					.all(...args) as { id: number }[]
			).map((r) => r.id);
			expect(walked, 'the grouped novel is walked').toContain(grouped);
			expect(walked, 'the untitled novel is not').not.toContain(untitled);
			// The page drives: neither step walks every series or every entry.
			const plan = (
				db()
					.prepare(`EXPLAIN QUERY PLAN ${sql.slice(0, cut)} SELECT series_id FROM vrows`)
					.all(...args) as { detail: string }[]
			).map((r) => r.detail);
			expect(
				plan.filter((d) => /^SCAN (e|vs|t)\b/.test(d)),
				plan.join('\n')
			).toEqual([]);
		} finally {
			db().prepare(`DELETE FROM entries WHERE series_id = ?`).run(untitled);
			db().prepare(`DELETE FROM series WHERE id = ?`).run(untitled);
		}
	});
});

describe('finding a series by a volume’s title', () => {
	it('finds the series it belongs to, once, and says which volume', () => {
		const found = lib.search(ONE, false);
		const hit = found.titles.filter((t) => t.id === grouped);
		expect(hit, 'one hit for the series, not one per volume').toHaveLength(1);
		expect(hit[0].why).toBe(`VOLUME ${ONE}`);
		// Nothing else in the seed is named that.
		expect(found.titleTotal).toBe(1);
	});

	it('keeps the one-hit shape when several volumes of one series match', () => {
		const before = db()
			.prepare(`SELECT id, volume FROM entries WHERE series_id = ?`)
			.all(grouped) as { id: number; volume: string }[];
		db()
			.prepare(`UPDATE entries SET volume = ? WHERE series_id = ?`)
			.run('Isekai Omnibus', grouped);
		try {
			const found = lib.search('Isekai Omnibus', false);
			expect(found.titles.filter((t) => t.id === grouped)).toHaveLength(1);
			expect(found.titleTotal).toBe(1);
		} finally {
			const put = db().prepare(`UPDATE entries SET volume = ? WHERE id = ?`);
			for (const e of before) put.run(e.volume, e.id);
		}
	});

	it('escapes the query as the neighbouring LIKEs do', () => {
		const before = db()
			.prepare(`SELECT id, volume FROM entries WHERE series_id = ?`)
			.all(grouped) as { id: number; volume: string }[];
		db().prepare(`UPDATE entries SET volume = ? WHERE series_id = ?`).run('100% Pure', grouped);
		const other = idOf('Chainsaw Man');
		try {
			expect(lib.search('100%', false).titles.map((t) => t.id)).toContain(grouped);
			// Another series holds a volume too, with no `%` in it. A bare `%`
			// that were not escaped would match every volume, both included.
			db()
				.prepare(`UPDATE entries SET volume = ? WHERE series_id = ?`)
				.run('Ordinary Volume', other);
			const all = lib.search('%', false);
			expect(all.titles.map((t) => t.id)).toEqual([grouped]);
			expect(all.titles[0].why).toBe('VOLUME 100% Pure');
			expect(all.titleTotal).toBe(1);
		} finally {
			const put = db().prepare(`UPDATE entries SET volume = ? WHERE id = ?`);
			for (const e of before) put.run(e.volume, e.id);
			db().prepare(`UPDATE entries SET volume = '' WHERE series_id = ?`).run(other);
		}
	});

	it('a set-aside entry’s volume title finds nothing', () => {
		const other = idOf('Chainsaw Man');
		db()
			.prepare(`UPDATE entries SET volume = ?, shadowed = 1 WHERE series_id = ?`)
			.run('Hidden Volume Name', other);
		try {
			expect(lib.search('Hidden Volume Name', false).titles).toEqual([]);
			expect(lib.search('Hidden Volume Name', true).titles).toEqual([]);
		} finally {
			db().prepare(`UPDATE entries SET volume = '', shadowed = 0 WHERE series_id = ?`).run(other);
		}
	});

	it('finds the volume’s series while reveal is on and nothing while it is off', () => {
		lib.setHidden([grouped], true);
		try {
			expect(lib.search(ONE, false).titles).toEqual([]);
			expect(lib.search(ONE, true).titles.map((t) => t.id)).toContain(grouped);
		} finally {
			lib.setHidden([grouped], false);
		}
	});
});

describe('where the reader is, as the series screen counts it', () => {
	const chaptersIn = (file: string) =>
		db()
			.prepare(
				`SELECT id FROM entries WHERE series_id = ? AND file = ? AND shadowed = 0 AND matter = ''
				 ORDER BY position, id`
			)
			.all(grouped, file) as { id: number }[];

	it('a chapter in the middle of the second volume', () => {
		const all = entriesOf(grouped);
		const file = all.find((e) => e.file !== all[0].file)!.file;
		const chapters = chaptersIn(file);
		const middle = chapters[Math.floor(chapters.length / 2)];
		open(middle.id);
		const { row, card, place } = screenAgrees(grouped);
		const n = chapters.findIndex((c) => c.id === middle.id) + 1;
		expect(place).toEqual({ volume: 2, chapter: n, of: chapters.length });
		expect(row, 'the group is a CONTINUE row').toBeTruthy();
		expect(volumeSub('novel', row!.volume!)).toBe(
			`NOVEL · VOL. 2 · CH. ${n} OF ${chapters.length}`
		);
		expect(volumeMeta(card)).toBe(`NOVEL · 2 VOLUMES · VOL. 2 · CH. ${n}`);
		// A plain series' row carries no volume of its own.
		const plain = lib.continueReading(true, 100).items.find((i) => i.id !== grouped);
		expect(plain, 'another row').toBeTruthy();
		expect('volume' in plain!, 'a plain row gains no key').toBe(false);
	});

	it('an opened front-matter entry names only its volume', () => {
		// An EPUB's cover page is written `front` by the importer, and the series
		// screen lists it as openable: there is no chapter to count.
		const first = entriesOf(grouped)[0];
		db().prepare(`UPDATE entries SET matter = 'front' WHERE id = ?`).run(first.id);
		try {
			open(first.id);
			const { row, card, place } = screenAgrees(grouped);
			expect(place).toMatchObject({ volume: 1, chapter: null });
			expect(volumeSub('novel', row!.volume!)).toBe('NOVEL · VOL. 1');
			expect(volumeMeta(card)).toBe('NOVEL · 2 VOLUMES · VOL. 1');
		} finally {
			db().prepare(`UPDATE entries SET matter = '' WHERE id = ?`).run(first.id);
		}
	});

	it('back matter after the last chapter names only its volume too', () => {
		// The series screen counts neither front nor back matter (`volumePlace`).
		const all = entriesOf(grouped);
		const lastOfFirst = all.filter((e) => e.file === all[0].file).at(-1)!;
		db().prepare(`UPDATE entries SET matter = 'back' WHERE id = ?`).run(lastOfFirst.id);
		try {
			open(lastOfFirst.id);
			const { row, place } = screenAgrees(grouped);
			expect(place).toMatchObject({ volume: 1, chapter: null });
			expect(volumeSub('novel', row!.volume!)).toBe('NOVEL · VOL. 1');
		} finally {
			db().prepare(`UPDATE entries SET matter = '' WHERE id = ?`).run(lastOfFirst.id);
		}
	});

	it('a volume of another file before the open one moves its number, as on the screen', () => {
		const all = entriesOf(grouped);
		const file = all.find((e) => e.file !== all[0].file)!.file;
		const chapters = chaptersIn(file);
		open(chapters[0].id);
		const pdf = Number(
			db()
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, read_at, last_opened_at,
						page_count, file, bytes, locator, volume, shadowed, matter, available)
					 VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, 0, ?, ?, 0, '', 1)`
				)
				.run(grouped, 0, 'A PDF', Date.UTC(2026, 8, 22), 'notes.pdf', '', 'A PDF').lastInsertRowid
		);
		try {
			const { place, card } = screenAgrees(grouped);
			expect(place).toMatchObject({ volume: 3, chapter: 1 });
			expect(card.volumes!.count).toBe(3);
		} finally {
			db().prepare(`DELETE FROM entries WHERE id = ?`).run(pdf);
		}
	});
});

describe('an online novel grouped from volumes, some not downloaded', () => {
	// Two novels as ADD writes them (`planNovel`, every chapter NOT
	// DOWNLOADED), grouped by GROUP, and the first volume's book written back
	// as the import writes it (`planNovelBook`): the writers' own rows.
	const chapters = (vol: number, n: number) =>
		Array.from({ length: n }, (_, i) => ({
			name: `Chapter ${i + 1}`,
			path: `/novel/vol-${vol}/c/${i + 1}`
		}));
	let online = 0;

	beforeAll(() => {
		const now = Date.UTC(2026, 9, 1);
		const rootId = (
			db().prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }
		).id;
		const ids = [1, 2, 3].map((vol) => {
			const plan = planNovel(
				{ name: `Online Volume ${vol}`, path: `/novel/vol-${vol}`, chapters: chapters(vol, 3) },
				{ plugin: 'good', name: 'Good Novels' },
				now
			);
			writeSeries(plan, { rootId, jobId: null, now });
			return idOf(`Online Volume ${vol}`);
		});
		online = books.groupIntoSeries({ seriesIds: ids, name: 'Online Volumes' }).seriesId;
		const path = (
			db().prepare(`SELECT path FROM series WHERE id = ?`).get(online) as { path: string }
		).path;
		writeSeries(
			planNovelBook(
				{
					dir: path,
					file: 'Online Volume 1.epub',
					addedAt: now,
					sizes: new Map([
						['c1.xhtml', 10],
						['c2.xhtml', 10]
					])
				},
				{
					format: 'tsundoku-novel',
					version: 1,
					plugin: 'good',
					path: '/novel/vol-1',
					source: 'Good Novels',
					title: 'Online Volume 1',
					lang: 'en',
					description: '',
					status: '',
					coverUrl: '',
					tags: [],
					chapters: chapters(1, 3).map((c, i) => ({
						position: i + 1,
						label: `Ch. ${i + 1}`,
						title: '',
						path: c.path,
						href: i < 2 ? `c${i + 1}.xhtml` : null,
						addedAt: now
					}))
				}
			),
			{ rootId, jobId: null, now }
		);
	});

	it('is told as the series screen tells it, downloaded or not', () => {
		const { page, card, runs } = screenAgrees(online);
		expect(page.entries).toHaveLength(9);
		// The first volume's third chapter isn't in its book, and nothing of the
		// other two is here: none of the seven has a file, or a folder for one.
		const notDownloaded = page.entries.filter((e) => !e.available);
		expect(notDownloaded.map((e) => e.file)).toEqual(Array(7).fill(''));
		expect(runs.map((r) => r.map((e) => e.volume))).toEqual(
			[1, 2, 3].map((vol) => Array(3).fill(`Online Volume ${vol}`))
		);
		expect(card.volumes!.count).toBe(3);
		// Only the downloaded volume has a cover to ask; the others are stripes.
		expect(card.volumes!.spots.map((s) => s.entry)).toEqual([runs[0][0].id, null, null, null]);
	});

	it('a not-downloaded chapter opened is placed as the series screen places it', () => {
		const last = db()
			.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position DESC, id DESC LIMIT 1`)
			.get(online) as { id: number };
		open(last.id);
		const { place, row } = screenAgrees(online);
		expect(place).toEqual({ volume: 3, chapter: 3, of: 3 });
		expect(volumeSub('novel', row!.volume!)).toBe('NOVEL · VOL. 3 · CH. 3 OF 3');
	});

	it('a group made when GROUP wrote them the folder’s name reads the same', () => {
		const was = db().prepare(`SELECT id, file FROM entries WHERE series_id = ?`).all(online) as {
			id: number;
			file: string;
		}[];
		const set = db().prepare(`UPDATE entries SET file = ? WHERE id = ?`);
		try {
			for (const e of was) if (e.file === '') set.run('../../shelf', e.id);
			const { runs, card } = screenAgrees(online);
			expect(runs.map((r) => r.length)).toEqual([3, 3, 3]);
			expect(card.volumes!.count).toBe(3);
		} finally {
			for (const e of was) set.run(e.file, e.id);
		}
	});

	it('tells two books of one title by their files, whatever format they are in', () => {
		const ids = seriesPage(online, true)!.entries.map((e) => e.id);
		const same = db().transaction(() => {
			const set = db().prepare(
				`UPDATE entries SET volume = 'Same', available = 1, file = ?, last_opened_at = ? WHERE id = ?`
			);
			ids.slice(3).forEach((id, i) => set.run(i < 3 ? 'two.bin' : 'three.bin', 9e12 + i, id));
			const { runs, place, row } = screenAgrees(online);
			expect(runs.map((r) => r.length)).toEqual([3, 3, 3]);
			expect(place).toEqual({ volume: 3, chapter: 3, of: 3 });
			expect(row!.volume).toEqual(place);
			throw new Error('undo');
		});
		expect(same).toThrow(/^undo$/);
	});

	it('taken apart, gives each volume back its own chapters, and its book to the one that has it', () => {
		const back = db().transaction(() => {
			const of = (id: number) =>
				db()
					.prepare(
						`SELECT s.title, s.path, s.origin_key AS key, json_group_array(e.file) AS files,
							json_group_array(e.source_url) AS urls, MAX(e.volume) AS volume
						FROM series s JOIN (SELECT * FROM entries ORDER BY position) e ON e.series_id = s.id
						WHERE s.id = ?`
					)
					.get(id) as Record<string, string>;
			const before = of(online);
			const urls = (vol: number) => chapters(vol, 3).map((c) => c.path);
			// One volume, by its first entry, as UNDO of ADD TO EXISTING names it: it alone.
			const second = seriesPage(online, true)!.entries[3].id;
			const [two] = books.takeOutVolumes(online, [second]);
			expect(seriesPage(online, true)!.entries.map((e) => e.volume)).toEqual([
				...Array(3).fill('Online Volume 1'),
				...Array(3).fill('Online Volume 3')
			]);
			// The rest as a group made when GROUP wrote them the folder's name.
			db()
				.prepare(`UPDATE entries SET file = '../../shelf' WHERE series_id = ? AND file = ''`)
				.run(online);
			const [one, three] = books.takeOutVolumes(online);
			const made = [one, two, three].map(of);
			expect(made.map((m) => m.title)).toEqual([1, 2, 3].map((v) => `Online Volume ${v}`));
			expect(made.map((m) => JSON.parse(m.urls))).toEqual([1, 2, 3].map(urls));
			expect(made.map((m) => JSON.parse(m.files))).toEqual([
				['Online Volume 1.epub', 'Online Volume 1.epub', ''],
				['', '', ''],
				['', '', '']
			]);
			expect(made.map((m) => m.path)).toEqual([before.path, '', '']);
			expect(made.map((m) => m.volume)).toEqual(['', '', '']);
			expect(new Set(made.map((m) => m.key)).size).toBe(3);
			expect(made.every((m) => m.key?.startsWith('lnreader:'))).toBe(true);
			// And grouped again, the three it was.
			const again = books.groupIntoSeries({ seriesIds: [one, two, three], name: 'Again' });
			expect(again.volumes).toHaveLength(3);
			expect(screenAgrees(again.seriesId).runs.map((r) => r.length)).toEqual([3, 3, 3]);
			throw new Error('undo');
		});
		expect(back).toThrow(/^undo$/);
	});
});

describe('two online novels a source names alike, grouped, nothing downloaded', () => {
	// GROUP names each book's entries by its series' title, so two novels the
	// source calls the same are two runs of one title with no file between
	// them: only the key GROUP keeps for each (`entry_origins`, or the series'
	// own for ADD TO EXISTING's target) tells them apart. The writers' own rows.
	const NAME = 'Lantern Ferry Chronicle';
	const pathOf = (n: string) => `/novel/alike-${n}`;
	const write = (n: string) => {
		const now = Date.UTC(2026, 9, 2);
		const rootId = (
			db().prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }
		).id;
		const plan = planNovel(
			{
				name: NAME,
				path: pathOf(n),
				chapters: [1, 2, 3].map((i) => ({ name: `Chapter ${i}`, path: `${pathOf(n)}/c/${i}` }))
			},
			{ plugin: 'good', name: 'Good Novels' },
			now
		);
		writeSeries(plan, { rootId, jobId: null, now });
		return plan.originKey!;
	};
	// Every series here has one title, so it is found by its key.
	const byKey = (key: string) =>
		(
			db().prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as
				{ id: number } | undefined
		)?.id;
	const chaptersOf = (seriesId: number) =>
		(
			db()
				.prepare(`SELECT source_url FROM entries WHERE series_id = ? ORDER BY position`)
				.all(seriesId) as { source_url: string }[]
		).map((r) => r.source_url);
	const urls = (n: string) => [1, 2, 3].map((i) => `${pathOf(n)}/c/${i}`);
	const inTransaction = (fn: () => void) => {
		const run = db().transaction(() => {
			fn();
			throw new Error('undo');
		});
		expect(run).toThrow(/^undo$/);
	};

	it('are two volumes on the screen, on the tile, in CONTINUE and at UNGROUP', () => {
		inTransaction(() => {
			const [a, b] = [write('a'), write('b')];
			const { seriesId } = books.groupIntoSeries({
				seriesIds: [byKey(a)!, byKey(b)!],
				name: 'Alike Pair'
			});
			const { runs, card } = screenAgrees(seriesId);
			expect(runs.map((r) => r.map((e) => e.volume))).toEqual([
				Array(3).fill(NAME),
				Array(3).fill(NAME)
			]);
			expect(runs.map((r) => r.length)).toEqual([3, 3]);
			expect(card.volumes!.count).toBe(2);
			const last = seriesPage(seriesId, true)!.entries.at(-1)!;
			open(last.id);
			const { place, row } = screenAgrees(seriesId);
			expect(place).toEqual({ volume: 2, chapter: 3, of: 3 });
			expect(row!.volume).toEqual(place);
			// UNGROUP makes two novels, each reading online by its own key again.
			const made = books.takeOutVolumes(seriesId);
			expect(made).toEqual([byKey(a), byKey(b)]);
			expect(chaptersOf(byKey(a)!)).toEqual(urls('a'));
			expect(chaptersOf(byKey(b)!)).toEqual(urls('b'));
		});
	});

	it('the first downloaded and the next not are two as well', () => {
		inTransaction(() => {
			const [a, b] = [write('a'), write('b')];
			const { seriesId } = books.groupIntoSeries({
				seriesIds: [byKey(a)!, byKey(b)!],
				name: 'Alike Pair'
			});
			// The first novel's chapters as a download leaves them: a file each.
			db()
				.prepare(
					`UPDATE entries SET available = 1, file = 'first.epub'
					WHERE series_id = ? AND position <= 3`
				)
				.run(seriesId);
			const { runs, card } = screenAgrees(seriesId);
			expect(runs.map((r) => r.length)).toEqual([3, 3]);
			expect(card.volumes!.count).toBe(2);
			const made = books.takeOutVolumes(seriesId);
			expect(made).toHaveLength(2);
			expect(chaptersOf(byKey(b)!)).toEqual(urls('b'));
		});
	});

	it('added to an existing novel of the same name, taken out by its first entry, leaves alone', () => {
		inTransaction(() => {
			const [a, b] = [write('a'), write('b')];
			// ADD TO EXISTING: the target keeps its own key, and writes no row for its own chapters.
			books.groupIntoSeries({ seriesIds: [byKey(b)!], into: byKey(a)! });
			const target = byKey(a)!;
			const { runs, card } = screenAgrees(target);
			expect(runs.map((r) => r.length)).toEqual([3, 3]);
			expect(card.volumes!.count).toBe(2);
			// UNDO of ADD TO EXISTING names the added volume by its first entry (`undoAdd`).
			const first = seriesPage(target, true)!.entries[3].id;
			const [out] = books.takeOutVolumes(target, [first]);
			expect(out).toBe(byKey(b));
			expect(chaptersOf(out)).toEqual(urls('b'));
			expect(chaptersOf(target)).toEqual(urls('a'));
		});
	});
});

describe('a Work whose face part is grouped from volumes', () => {
	it('keeps the summed sheetMeta line, not one part’s volumes', () => {
		// The part the Work wears is a grouped novel; the Work itself is not one.
		const other = idOf('Mushoku Tensei');
		const made = works.createWork({
			seriesIds: [grouped, other],
			name: 'Grouped Work',
			order: 'hand'
		});
		const card = lib.listTiles({ reveal: false }).find((c) => c.tile?.id === made.work.id) as
			GroupedCard | undefined;
		expect(card, 'the Work is one tile').toBeTruthy();
		expect((card!.tile!.face as GroupedCard).volumes, 'its face part is grouped').toBeTruthy();
		expect('volumes' in card!, 'but the Work carries no volumes of its own').toBe(false);
		// What a grouped tile's line would have said, for contrast.
		expect(volumeMeta(card!.tile!.face as GroupedCard)).toContain('VOLUMES');
		// The Work's line is the base's summed one, over every part.
		const summed = sheetMeta(card!).replace(/ · \+\d+ NEW$/, '');
		expect(summed).toBe(`NOVEL · ${card!.entryCount} VOL · ${card!.readCount} READ`);
		// By id, as GROUP's selection reads it: the same card.
		expect(lib.tilesOf([grouped], false)).toEqual([card]);
	});
});

describe('a show merged from seasons', () => {
	// Anime series as the import writes them (`writeSeries`), merged by the
	// app's own writer (`mergeSeasons`): the season rows the card counts are
	// the ones a merge really leaves.
	const now = Date.UTC(2026, 9, 2);
	let made = 0;
	const show = (title: string, seasons = [1]): number => {
		const rootId = (
			db().prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }
		).id;
		const slug = title.toLowerCase().replace(/\W+/g, '-');
		const plan: PlannedSeries = {
			originKey: `aniyomi:7:/${slug}`,
			source: 'Aniyomi',
			title,
			kind: 'anime',
			rating: 0,
			favourite: false,
			hidden: false,
			shelves: [],
			tags: [],
			description: '',
			status: '',
			direction: null,
			addedAt: now + made++,
			sourceUrl: '',
			path: `/lib/Anime/${slug}`,
			entries: seasons.flatMap((season) =>
				[1, 2].map((number) => ({
					position: season * 100 + number,
					label: `Ep. ${number}`,
					title: '',
					sourceUrl: `/watch/${slug}/${season}/${number}`,
					scanlator: '',
					available: true,
					file: `S${season}E${number}.mkv`,
					bytes: 0,
					pageCount: 0,
					addedAt: now,
					readAt: null,
					lastPosition: null,
					lastOpenedAt: null,
					history: null,
					episode: { season, number, note: '', durationS: null, thumbUrl: '' }
				}))
			)
		};
		writeSeries(plan, { rootId, jobId: null, now });
		return idOf(title);
	};
	/** The card's count against the app's own "merged" test (`seasonFacts`). */
	const counted = (id: number, reveal = true) => {
		const card = cardOf(id, reveal);
		if (card?.seasons) expect(card.seasons.count).toBe(seasonFacts(id).length);
		return card;
	};

	it('carries SEASONS · 2 for two merged series and 3 for three', () => {
		const two = books.mergeSeasons({
			seriesIds: [show('Lantern Keeper'), show('Lantern Keeper Second')],
			now
		}).seriesId;
		const three = books.mergeSeasons({
			seriesIds: [show('Salt Road'), show('Salt Road Second'), show('Salt Road Third')],
			now
		}).seriesId;
		expect(counted(two)!.seasons).toMatchObject({ count: 2 });
		expect(counted(three)!.seasons).toMatchObject({ count: 3 });
		// On the grid as by id: SELECT reads the same card.
		const grid = lib.listTiles({ reveal: false }).find((c) => c.id === three) as GroupedCard;
		expect(grid.seasons).toMatchObject({ count: 3 });
		expect(grid.volumes, 'a show is no group of volumes').toBeUndefined();
		// The focus line keeps the show's own sheetMeta, as before the merge.
		expect(sheetMeta(grid)).not.toMatch(/SEASONS/);
		// CONTINUE keeps a show's own line: no volume place on its row.
		const episode = db()
			.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position, id LIMIT 1`)
			.get(two) as { id: number };
		open(episode.id);
		const row = lib.continueReading(true, 100).items.find((i) => i.id === two);
		expect(row, 'the show is on CONTINUE').toBeTruthy();
		expect('volume' in row!).toBe(false);
	});

	it('loses the group when a season taken out leaves one', () => {
		const ids = [show('Paper Comet'), show('Paper Comet Second'), show('Paper Comet Third')];
		const merged = books.mergeSeasons({ seriesIds: ids, now }).seriesId;
		expect(counted(merged)!.seasons).toMatchObject({ count: 3 });
		books.takeOutSeason(merged, 3, now);
		expect(counted(merged)!.seasons, 'three less one is still a show').toMatchObject({ count: 2 });
		// Two seasons: taking either out puts both back as series of their own.
		books.takeOutSeason(merged, 2, now);
		for (const id of ids) {
			const card = cardOf(id);
			expect(card, `${id} is back on the shelf`).toBeTruthy();
			expect('seasons' in card!, 'a series again, no key').toBe(false);
		}
	});

	it('UNGROUP leaves no group on any of its series', () => {
		const ids = [show('Moss Engine'), show('Moss Engine Second')];
		const merged = books.mergeSeasons({ seriesIds: ids, now }).seriesId;
		expect(counted(merged)!.seasons).toMatchObject({ count: 2 });
		books.ungroupSeasons(merged, now);
		for (const id of ids) expect('seasons' in cardOf(id)!).toBe(false);
	});

	it('an anime with two seasons from one source is no merged show', () => {
		const id = show('Quiet Harbour', [1, 2]);
		expect(seasonFacts(id)).toEqual([]);
		const card = cardOf(id)!;
		expect(card.entryCount).toBe(4);
		expect('seasons' in card, 'a plain card gains no key').toBe(false);
	});

	it('a hidden merged show is not listed while reveal is off', () => {
		const merged = books.mergeSeasons({
			seriesIds: [show('Glass Orchard'), show('Glass Orchard Second')],
			now
		}).seriesId;
		lib.setHidden([merged], true);
		try {
			expect(lib.listTiles({ reveal: false }).some((c) => c.id === merged)).toBe(false);
			expect(lib.tilesOf([merged], false)).toEqual([]);
			expect(counted(merged, true)!.seasons).toMatchObject({ count: 2 });
		} finally {
			lib.setHidden([merged], false);
		}
	});
});
