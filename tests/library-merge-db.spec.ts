/**
 * OPEN A FILE into a library that has series, and REPLACE THIS LIBRARY
 * (doc/LIBRARY-FILE.md, "The merge"), through the upload, the run and the
 * database. The rules at their edges are library-merge.spec.ts'.
 */
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });
const home = mkdtempSync(join(tmpdir(), 'library-merge-db-'));
process.env.TSUNDOKU_HOME = home;
process.env.DATABASE_PATH = join(home, 'tsundoku.sqlite');

const { climb, closeDb, getDb } = await import('$lib/server/db');
const { highlightsArea } = await import('$lib/server/data-dirs');
const { seedSample } = await import('$lib/server/fixtures');
const { CHUNK_BYTES, importRow, receiveChunk } = await import('$lib/server/import/backup');
const { sweepClips } = await import('$lib/server/highlights/clips');
const { removeDatabase, undoPath } = await import('$lib/server/library-file/databases');
const { forgetAll } = await import('$lib/server/library-file/kept');
const { cutAt, startOpen, tidyOpens, undoOpen, UNDO_MS, unlock } =
	await import('$lib/server/library-file/open');
const told = await import('$lib/server/library-file/opened');
const { COVERS, sampleLibrary, T0 } = await import('$lib/server/library-file/sample');
const { hasPicture, putPicture, readChoice, writeChoice } =
	await import('$lib/server/series-covers');
const { AUTOMATIC } = await import('$lib/library/cover-pick');
const { infoOf, tablesOf } = await import('$lib/server/library-file/tables');
const { saveLibrary } = await import('$lib/server/library-file/write');
const { PUT_BACK } = await import('$lib/library-file/putback');
const { HIDDEN_SQL } = await import('$lib/server/visibility');
import type { How } from '$lib/server/library-file/swap';

type Db = Database.Database;
type Row = Record<string, unknown>;
afterAll(() => {
	closeDb();
	rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
	cutAt(null);
	forgetAll();
	closeDb();
	for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
	getDb();
});

const other = (fill: (db: Db) => void): Db => {
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	fill(db);
	return db;
};
async function saved(db: Db, mode: 'shown' | 'all' = 'all', area = highlightsArea()) {
	const stream = saveLibrary(db, {
		mode,
		pictures: true,
		area,
		by: { app: '2.1', install: 'made-up', edition: 'web', savedAt: T0 }
	});
	return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** The sample, changed by `change` before it is saved. */
async function sampleFile(
	change: (db: Db, there: string) => void = () => {},
	opts: { hidden?: boolean; mode?: 'shown' | 'all' } = {}
) {
	const there = mkdtempSync(join(tmpdir(), 'library-merge-there-'));
	try {
		const db = other((db) =>
			sampleLibrary(db, {
				hidden: opts.hidden ?? true,
				area: there,
				covers: (process.env.COVER_PICTURES_DIR = join(there, 'cover-pictures'))
			})
		);
		change(db, there);
		return await saved(db, opts.mode, highlightsArea({ HIGHLIGHTS_DIR: there }));
	} finally {
		delete process.env.COVER_PICTURES_DIR;
		rmSync(there, { recursive: true, force: true });
	}
}
async function taken(bytes: Uint8Array): Promise<number> {
	let token: string | null = null;
	for (let offset = 0; ; offset += CHUNK_BYTES) {
		const a = await receiveChunk(
			{ token, name: 'x.tsundoku', size: bytes.length, offset, origin: 'desktop' },
			bytes.subarray(offset, offset + CHUNK_BYTES)
		);
		if (a.state === 'read') return a.id;
		if (a.state === 'refused') throw new Error(a.reason);
		token = a.token;
	}
}
const ON: Partial<How> = { reveal: true };
const OFF: Partial<How> = { reveal: false };
async function opened(bytes: Uint8Array, how: Partial<How> = ON): Promise<number> {
	const id = await taken(bytes);
	expect(await startOpen(id, { how })).toEqual({ started: true });
	for (;;) {
		const row = importRow(id)!;
		if (row.state === 'done') break;
		if (row.state === 'failed') throw new Error(`failed: ${row.outcome.file?.failure}`);
		await new Promise((r) => setTimeout(r, 5));
	}
	await new Promise((r) => setTimeout(r, 5));
	return id;
}
async function preview(id: number, reveal: boolean) {
	const open = await unlock(id, null);
	if (!open.ok) throw new Error('not unlocked');
	return told.filePreview(importRow(id)!, open.holds, reveal);
}

function everything(db: Db, skip: string[] = []): Record<string, Row[]> {
	return Object.fromEntries(
		tablesOf(db)
			.filter((t) => !skip.includes(t))
			.map((t) => [
				t,
				db.prepare(`SELECT * FROM ${t} ORDER BY ${infoOf(db, t).names.join(', ')}`).all() as Row[]
			])
	);
}
/** What an open writes of itself. */
const OWN = ['imports', 'scan_jobs', 'import_series'];
const run = (sql: string, ...args: unknown[]) =>
	getDb()
		.prepare(sql)
		.run(...args);
const one = <T = Row>(sql: string, ...args: unknown[]) =>
	getDb()
		.prepare(sql)
		.get(...args) as T;
const filesUnder = (dir: string): string[] =>
	existsSync(dir)
		? readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((d) => d.isFile())
				.map((d) => join(d.parentPath, d.name).slice(dir.length + 1))
				.sort()
		: [];
const here = (area = highlightsArea().root) => {
	seedSample(getDb());
	sampleLibrary(getDb(), { hidden: true, area });
};
/**
 * A tab's clip's subtitles beside the sample's clip (`clips/3.mkv`) in [area], as its
 * lane keeps them: by the copy's name, which no row says. Each one's text, by its name.
 */
const withSidecars = (area: string, mark = ''): Record<string, string> =>
	Object.fromEntries(
		['en', 'ja', 'en.2'].map((tail) => {
			const rel = `clips/3.${tail}.vtt`;
			const text = `WEBVTT\n\n00:00.000 --> 00:01.000\n${tail}${mark}\n`;
			writeFileSync(join(area, rel), text);
			return [rel, text];
		})
	);
/** Each name's text in [area], or null where it isn't. */
const textsOf = (area: string, rels: string[]) =>
	Object.fromEntries(
		rels.map((r) => [r, existsSync(join(area, r)) ? readFileSync(join(area, r), 'utf8') : null])
	);

const key = 'mihon:660101:/one';
const series = (db: Db, more: Row = {}) => {
	const row: Row = {
		root_id: 1,
		title: 'A',
		kind: 'manga',
		added_at: 5,
		origin_key: key,
		...more
	};
	db.exec(`INSERT OR IGNORE INTO roots (id, name, path) VALUES (1, 'r', '/r')`);
	return Number(
		db
			.prepare(
				`INSERT INTO series (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row)
					.map(() => '?')
					.join(', ')})`
			)
			.run(...Object.values(row)).lastInsertRowid
	);
};
const entry = (db: Db, s: number, n: number, more: Row = {}) => {
	const row: Row = {
		series_id: s,
		position: n,
		label: `Ch. ${n}`,
		added_at: 5,
		source_url: `/c/${n}`,
		available: 0,
		...more
	};
	return Number(
		db
			.prepare(
				`INSERT INTO entries (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row)
					.map(() => '?')
					.join(', ')})`
			)
			.run(...Object.values(row)).lastInsertRowid
	);
};

/** Every row of every series hidden here, with all that hangs on it. */
const hiddenRows = () => {
	const ids = `(SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id WHERE ${HIDDEN_SQL})`;
	const out: Record<string, unknown> = {
		series: getDb().prepare(`SELECT * FROM series WHERE id IN ${ids} ORDER BY id`).all(),
		shelves: getDb()
			.prepare(
				`SELECT c.name, x.series_id FROM collection_series x JOIN collections c ON c.id = x.collection_id WHERE x.series_id IN ${ids} ORDER BY 1, 2`
			)
			.all(),
		works: getDb()
			.prepare(
				`SELECT w.name FROM works w WHERE NOT EXISTS (SELECT 1 FROM work_series x WHERE x.work_id = w.id AND x.series_id NOT IN ${ids}) ORDER BY 1`
			)
			.all(),
		orphans: getDb().prepare(`SELECT * FROM highlights WHERE hidden = 1 ORDER BY id`).all()
	};
	for (const t of tablesOf(getDb())) {
		const { names } = infoOf(getDb(), t);
		const by = names.includes('entry_id')
			? `entry_id IN (SELECT id FROM entries WHERE series_id IN ${ids})`
			: names.includes('series_id')
				? `series_id IN ${ids}`
				: null;
		if (by && !OWN.includes(t) && t !== 'work_series')
			out[t] = getDb()
				.prepare(`SELECT * FROM ${t} WHERE ${by} ORDER BY ${names.join(', ')}`)
				.all();
	}
	return out;
};

describe('the same file again', () => {
	it.each([ON, OFF, { ...ON, takeRatings: true, takeSettings: true }])(
		'changes no row the second time (%o)',
		async (how) => {
			here();
			const file = await sampleFile((db) => {
				db.exec(`UPDATE entries SET read_at = 1e13, last_opened_at = 1e13, last_position = 99 WHERE id % 2 = 0;
					UPDATE series SET rating = 7, favourite = 1 WHERE id % 2 = 1;
					INSERT INTO collections (name, position) VALUES ('Only there', 9);
					INSERT INTO collection_series (collection_id, series_id) SELECT (SELECT MAX(id) FROM collections), id FROM series WHERE in_library = 1`);
			});
			const before = everything(getDb(), OWN);
			await opened(file, how);
			const once = everything(getDb(), OWN);
			expect(once).not.toEqual(before);
			await opened(file, how);
			expect(everything(getDb(), OWN)).toEqual(once);
			expect(getDb().pragma('foreign_key_check')).toEqual([]);
		}
	);

	it('of the library it was saved from changes nothing at all', async () => {
		here();
		const before = everything(getDb(), OWN);
		await opened(await saved(getDb()));
		const after = everything(getDb(), OWN);
		for (const t of Object.keys(before)) expect(after[t], t).toEqual(before[t]);
	});

	it('read on there, saved and opened back, moves only that forward', async () => {
		here();
		const file = await saved(getDb());
		const there = other(() => {});
		const { fillLibrary } = await import('$lib/server/library-file/fill');
		const { openLibraryFile } = await import('$lib/library-file/read');
		const { fromBlob } = await import('$lib/library-file/container');
		const { rootsUnder } = await import('$lib/server/library-file/roots');
		await fillLibrary(there, await openLibraryFile(fromBlob(new Blob([file as BlobPart]))), {
			rootFor: rootsUnder('/there')
		});
		const e = there
			.prepare(
				`SELECT e.id, e.series_id AS s, e.source_url AS url FROM entries e JOIN series s ON s.id = e.series_id
				WHERE e.read_at IS NULL AND e.source_url != '' AND s.hidden = 0 AND s.in_library = 1 AND e.shadowed = 0 LIMIT 1`
			)
			.get() as { id: number; s: number; url: string };
		there
			.prepare(`UPDATE entries SET read_at = 2e12, last_opened_at = 2e12 WHERE id = ?`)
			.run(e.id);
		there
			.prepare(
				`INSERT INTO reading_events (at, series_id, entry_id, kind, day) VALUES (2e12, ?, ?, 'finish', '2033-05-18')`
			)
			.run(e.s, e.id);
		const reads = () =>
			one<{ n: number }>(`SELECT COUNT(*) AS n FROM entries WHERE read_at IS NOT NULL`).n;
		const log = () => one<{ n: number }>(`SELECT COUNT(*) AS n FROM reading_events`).n;
		const was = [reads(), log(), one<{ n: number }>(`SELECT COUNT(*) AS n FROM series`).n];
		const id = await opened(await saved(there));
		expect([reads(), log(), one<{ n: number }>(`SELECT COUNT(*) AS n FROM series`).n]).toEqual([
			was[0] + 1,
			was[1] + 1,
			was[2]
		]);
		expect(told.fileEntry(importRow(id)!, true)).toMatchObject({ fresh: 0, moved: 1 });
	});
});

describe('a show of the file’s with one season here', () => {
	type Season = 'a' | 'b';
	const NUMBER = { a: 1, b: 2 };
	const THEIRS = { a: 'b', b: 'a' } as const;
	/** One season as a series of its own, read nowhere. */
	const here = (has: Season, more: Row = {}) => {
		const id = series(getDb(), {
			title: `Here ${has}`,
			kind: 'anime',
			origin_key: `mihon:9:/${has}`,
			...more
		});
		entry(getDb(), id, 1, {
			source_url: `/${has}/1`,
			season: 1,
			episode_number: 1,
			label: 'Ep. 1'
		});
		return id;
	};
	/** Both seasons as one show, an episode read and one not in each, on a shelf and in a Work. */
	const show = (change: (db: Db, id: number) => void = () => {}) =>
		saved(
			other((db) => {
				const id = series(db, {
					title: 'The show',
					kind: 'anime',
					origin_key: 'mihon:9:/a',
					source_url: 'https://made.up/a',
					rating: 8
				});
				const film = series(db, { title: 'The film', kind: 'anime', origin_key: 'mihon:9:/film' });
				entry(db, film, 1, { source_url: '/film/1', season: 1, episode_number: 1 });
				db.exec(`INSERT INTO collections (id, name, position) VALUES (1, 'Theirs', 1);
					INSERT INTO collection_series (collection_id, series_id) VALUES (1, ${id});
					INSERT INTO works (id, name, created_at, order_mode) VALUES (1, 'The whole', 5, 'hand');
					INSERT INTO work_series (work_id, series_id, position) VALUES (1, ${id}, 1), (1, ${film}, 2);
					INSERT INTO series_former_keys (series_id, origin_key, left_at) VALUES (${id}, 'mihon:9:/left', 4);
					INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (900, ${id}, NULL, 'finish')`);
				for (const x of ['a', 'b'] as const) {
					const season = NUMBER[x];
					db.prepare(
						`INSERT INTO series_season_facts (series_id, season, origin_key, source_title) VALUES (?, ?, ?, ?)`
					).run(id, season, `mihon:9:/${x}`, `Season ${x}`);
					db.prepare(
						`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
						VALUES (?, ?, 1, 'list', 5, ?, 2)`
					).run(id, season, 2020 + season);
					for (const n of [1, 2]) {
						const e = entry(db, id, 2 * season + n, {
							source_url: `/${x}/${n}`,
							season,
							episode_number: n,
							label: `${x} ${n} there`,
							read_at: n === 1 ? 500 + season : null
						});
						if (n === 1)
							db.prepare(
								`INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (?, ?, ?, 'finish')`
							).run(500 + season, id, e);
					}
				}
				change(db, id);
			})
		);
	const episodes = (id: number) =>
		getDb()
			.prepare(
				`SELECT source_url AS at, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
			)
			.all(id);
	const of = (x: Season) => [
		{ at: `/${x}/1`, read: 500 + NUMBER[x] },
		{ at: `/${x}/2`, read: null }
	];
	const made = (x: Season) =>
		one<Row & { id: number }>(
			`SELECT s.* FROM series s WHERE s.title = ? AND s.origin_key = ?`,
			`Season ${x}`,
			`mihon:9:/${x}`
		);
	const cases = (['a', 'b'] as const).flatMap((has) => [ON, OFF].map((how) => ({ has, how })));

	it.each(cases)(
		'the other comes in as a series of its own, once, however often it is opened (has $has, $how)',
		async ({ has, how }) => {
			const id = here(has);
			const bytes = await show();
			const other = THEIRS[has];
			await opened(bytes, how);
			expect(episodes(id)).toEqual(of(has));
			const its = made(other);
			expect(episodes(its.id)).toEqual(of(other));
			// Each key on one series, and each season's link where the season is, at its number here.
			expect(
				getDb()
					.prepare(
						`SELECT series_id AS id, season, origin_key AS key FROM series_season_facts ORDER BY 1, 2`
					)
					.all()
			).toEqual([{ id: its.id, season: NUMBER[other], key: `mihon:9:/${other}` }]);
			expect(
				getDb()
					.prepare(`SELECT series_id AS id, season, year FROM series_season_links ORDER BY 1`)
					.all()
			).toEqual([
				{ id, season: 1, year: 2020 + NUMBER[has] },
				{ id: its.id, season: NUMBER[other], year: 2020 + NUMBER[other] }
			]);
			// The address and the key it left are the show's own season's.
			expect(its).toMatchObject({
				rating: 8,
				source_url: other === 'a' ? 'https://made.up/a' : ''
			});
			expect(getDb().prepare(`SELECT series_id AS id FROM series_former_keys`).all()).toEqual([
				{ id: other === 'a' ? its.id : id }
			]);
			expect(
				getDb()
					.prepare(
						`SELECT s.title FROM work_series x JOIN series s ON s.id = x.series_id ORDER BY x.position`
					)
					.all()
					.map((s) => (s as { title: string }).title)
					.sort()
			).toEqual([`Here ${has}`, `Season ${other}`, 'The film'].sort());
			// Each reading once, with its season; one of no episode is the show's own season's.
			const where = { [has]: id, [other]: its.id } as Record<Season, number>;
			expect(
				getDb().prepare(`SELECT at, series_id AS id FROM reading_events ORDER BY at`).all()
			).toEqual([
				{ at: 501, id: where.a },
				{ at: 502, id: where.b },
				{ at: 900, id: where.a }
			]);
			const once = everything(getDb(), OWN);
			for (let n = 0; n < 2; n++) {
				await opened(bytes, how);
				const again = everything(getDb(), OWN);
				for (const t of Object.keys(once)) expect(again[t], t).toEqual(once[t]);
			}
			expect(getDb().pragma('foreign_key_check')).toEqual([]);
		}
	);

	it.each(cases)(
		'the preview says the two, and the result the same (has $has, $how)',
		async ({ has, how }) => {
			here(has);
			const bytes = await show();
			const p = await preview(await taken(bytes), how.reveal!);
			const other = THEIRS[has];
			expect(p).toMatchObject({
				series: 3,
				kinds: [{ kind: 'anime', series: 3 }],
				chaptersRead: 2
			});
			expect(p.merge).toMatchObject({ fresh: 2, here: 1, moves: 1, stays: 0 });
			expect(
				p.rows
					.filter((r) => r.title !== 'The film')
					.map((r) => [r.title, r.what, r.read, r.chapters])
			).toEqual([
				['The show', 'moves', 1, 2],
				[`Season ${other}`, 'new', 1, 2]
			]);
			// What moves here is the season that is here.
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({ what: 'moves', file: `${has} 1 there`, after: 'Ep. 1' })
			);
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({ what: 'new', after: `${other} 1 there` })
			);
			const id = await opened(bytes, how);
			expect(told.fileEntry(importRow(id)!, how.reveal!)).toMatchObject({
				series: 3,
				fresh: 2,
				moved: 1
			});
		}
	);

	it.each(['a', 'b'] as const)(
		'hidden here (%s) and reveal off: the other is new, and nothing says why it is alone',
		async (has) => {
			const id = here(has, { hidden: 1, title: 'Secret' });
			series(getDb(), { title: 'Another', origin_key: 'mihon:9:/z' });
			const bytes = await show();
			const p = await preview(await taken(bytes), false);
			expect(p).toMatchObject({
				series: 2,
				chaptersRead: 1,
				merge: { fresh: 2, here: 0, moves: 0 }
			});
			expect(JSON.stringify(p)).not.toContain(`${has} 1 there`);
			expect(JSON.stringify(p)).not.toMatch(/secret/i);
			for (const how of [OFF, { ...OFF, replace: true }]) {
				const before = hiddenRows();
				const open = await opened(bytes, how);
				const its = made(THEIRS[has]);
				expect(episodes(its.id)).toEqual(of(THEIRS[has]));
				expect(told.fileEntry(importRow(open)!, false)).toMatchObject({ series: 2 });
				if (how === OFF) expect(episodes(id)).toEqual(of(has));
				// REPLACE leaves every row of the hidden one as it is.
				else for (const k of Object.keys(before)) expect(hiddenRows()[k], k).toEqual(before[k]);
			}
		}
	);

	it.each(['a', 'b'] as const)('UNDO puts back one season (%s) and no Work', async (has) => {
		here(has);
		const before = everything(getDb(), OWN);
		const id = await opened(await show());
		expect(await undoOpen(id)).toEqual({ undone: true });
		const after = everything(getDb(), OWN);
		for (const t of Object.keys(before)) expect(after[t], t).toEqual(before[t]);
	});

	it('a season the file has that a show here hasn’t is one too, and both here leave none', async () => {
		const id = here('a');
		run(
			`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 1, 'mihon:9:/a'), (?, 2, 'mihon:9:/b')`,
			id,
			id
		);
		entry(getDb(), id, 2, { source_url: '/b/1', season: 2, episode_number: 1 });
		const third = (db: Db, show: number) => {
			db.prepare(
				`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 3, 'mihon:9:/c')`
			).run(show);
			entry(db, show, 9, { source_url: '/c/1', season: 3, episode_number: 1, read_at: 900 });
		};
		expect((await preview(await taken(await show()), true)).merge).toMatchObject({ here: 1 });
		const bytes = await show(third);
		await opened(bytes);
		// With no name of its own there, the show's.
		const its = one<{ id: number }>(`SELECT id FROM series WHERE origin_key = 'mihon:9:/c'`);
		expect(one(`SELECT title FROM series WHERE id = ?`, its.id)).toEqual({ title: 'The show' });
		expect(episodes(its.id)).toEqual([{ at: '/c/1', read: 900 }]);
		const once = everything(getDb(), OWN);
		await opened(bytes);
		expect(everything(getDb(), OWN)).toEqual(once);
	});

	/** Where each episode of a series here is, by season. */
	const seasons = (id: number) =>
		getDb()
			.prepare(`SELECT source_url AS at, season FROM entries WHERE series_id = ? ORDER BY 1`)
			.all(id);
	/** Opened twice, the second time changing nothing. */
	const twice = async (bytes: Uint8Array, how: Partial<How>) => {
		await opened(bytes, how);
		const once = everything(getDb(), OWN);
		await opened(bytes, how);
		const again = everything(getDb(), OWN);
		for (const t of Object.keys(once)) expect(again[t], t).toEqual(once[t]);
	};

	it.each([ON, OFF])(
		'an episode added to a season that is a series of its own here takes its number here (%o)',
		async (how) => {
			// The file's season 2 is this series, whose one season is 1.
			const id = here('b');
			await twice(await show(), how);
			expect(seasons(id)).toEqual([
				{ at: '/b/1', season: 1 },
				{ at: '/b/2', season: 1 }
			]);
		}
	);

	it.each([ON, OFF])(
		'an episode and the link of a season that is another number of a show here go to that season (%o)',
		async (how) => {
			// Season 1 here is the file's season 2; season 2 here is another.
			const id = series(getDb(), { title: 'Here show', kind: 'anime', origin_key: 'mihon:9:/b' });
			run(
				`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 1, 'mihon:9:/b'), (?, 2, 'mihon:9:/z')`,
				id,
				id
			);
			for (const [x, season] of [
				['b', 1],
				['z', 2]
			] as const)
				entry(getDb(), id, season, {
					source_url: `/${x}/1`,
					season,
					episode_number: 1,
					label: 'Ep. 1'
				});
			await twice(await show(), how);
			expect(seasons(id)).toEqual([
				{ at: '/b/1', season: 1 },
				{ at: '/b/2', season: 1 },
				{ at: '/z/1', season: 2 }
			]);
			expect(
				getDb()
					.prepare(`SELECT season, year FROM series_season_links WHERE series_id = ? ORDER BY 1`)
					.all(id)
			).toEqual([{ season: 1, year: 2022 }]);
		}
	);

	/** Season 1 here is the file's b, season 2 here another key, read in its episode 1. */
	const hereShow = () => {
		const id = series(getDb(), { title: 'Here show', kind: 'anime', origin_key: 'mihon:9:/b' });
		run(
			`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 1, 'mihon:9:/b'), (?, 2, 'mihon:9:/z')`,
			id,
			id
		);
		entry(getDb(), id, 1, { source_url: '/b/1', season: 1, episode_number: 1, label: 'Ep. 1' });
		entry(getDb(), id, 2, {
			source_url: '/z/1',
			season: 2,
			episode_number: 1,
			label: 'z 1 here',
			read_at: 400
		});
		return id;
	};
	const rowsOf = (id: number) =>
		getDb()
			.prepare(
				`SELECT source_url AS at, season, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
			)
			.all(id);

	it.each([ON, OFF])(
		'what is read after is ordered by the season numbers here, where the write puts the file’s chapters (%o)',
		async (how) => {
			const id = hereShow();
			// The file's season a is 3, and its one read episode sits between b's two: a slice
			// of the seasons taken by position, not by chapter, would put b's 3 in season 3.
			const bytes = await show((db, show) => {
				db.prepare(
					`UPDATE series_season_facts SET season = 3 WHERE series_id = ? AND season = 1`
				).run(show);
				db.prepare(
					`UPDATE series_season_links SET season = 3 WHERE series_id = ? AND season = 1`
				).run(show);
				db.prepare(`UPDATE entries SET season = 3 WHERE series_id = ? AND season = 1`).run(show);
				db.prepare(`UPDATE entries SET read_at = NULL WHERE source_url = '/a/1'`).run();
				entry(db, show, 20, {
					source_url: '/a/3',
					season: 3,
					episode_number: 3,
					label: 'a 3 there',
					read_at: 600
				});
				entry(db, show, 21, {
					source_url: '/b/3',
					season: 2,
					episode_number: 3,
					label: 'b 3 there',
					read_at: 601
				});
			});
			const p = await preview(await taken(bytes), how.reveal!);
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({
					title: 'The show',
					what: 'moves',
					file: 'b 3 there',
					after: 'z 1 here'
				})
			);
			await opened(bytes, how);
			expect(rowsOf(id)).toEqual([
				{ at: '/b/1', season: 1, read: 502 },
				{ at: '/b/2', season: 1, read: null },
				{ at: '/b/3', season: 1, read: 601 },
				{ at: '/z/1', season: 2, read: 400 }
			]);
		}
	);

	it.each([ON, OFF])(
		'what is read after a show whose every season is here is ordered by the numbers here too (%o)',
		async (how) => {
			const id = hereShow();
			const bytes = await saved(
				other((db) => {
					const its = series(db, { title: 'Just b', kind: 'anime', origin_key: 'mihon:9:/b' });
					db.prepare(
						`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 2, 'mihon:9:/b')`
					).run(its);
					entry(db, its, 1, { source_url: '/b/1', season: 2, episode_number: 1, read_at: 500 });
					entry(db, its, 3, {
						source_url: '/b/3',
						season: 2,
						episode_number: 3,
						label: 'b 3 there',
						read_at: 501
					});
				})
			);
			const p = await preview(await taken(bytes), how.reveal!);
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({ what: 'moves', file: 'b 3 there', after: 'z 1 here' })
			);
			await opened(bytes, how);
			expect(rowsOf(id)).toEqual([
				{ at: '/b/1', season: 1, read: 500 },
				{ at: '/b/3', season: 1, read: 501 },
				{ at: '/z/1', season: 2, read: 400 }
			]);
		}
	);

	it.each([ON, OFF])(
		'a season that is a flat list here: an episode comes in with no season, and its link at season 0 (%o)',
		async (how) => {
			const id = here('b');
			run(`UPDATE entries SET season = NULL WHERE series_id = ?`, id);
			await twice(await show(), how);
			expect(seasons(id)).toEqual([
				{ at: '/b/1', season: null },
				{ at: '/b/2', season: null }
			]);
			// A flat list is season 0: an anime's own link is that season's.
			expect(
				getDb().prepare(`SELECT season, year FROM series_season_links WHERE series_id = ?`).all(id)
			).toEqual([{ season: 0, year: 2022 }]);
		}
	);

	it('a series here whose own episodes carry several seasons is no one season: the file’s number stays', async () => {
		const id = here('b');
		entry(getDb(), id, 9, { source_url: '/b/9', season: 3, episode_number: 9 });
		await twice(await show(), ON);
		expect(seasons(id)).toEqual([
			{ at: '/b/1', season: 1 },
			{ at: '/b/2', season: 2 },
			{ at: '/b/9', season: 3 }
		]);
	});

	it.each([ON, OFF])(
		'a key two seasons of the file’s show share is no one season: its episodes keep their numbers (%o)',
		async (how) => {
			const id = series(getDb(), { title: 'Here k', kind: 'anime', origin_key: 'mihon:9:/k' });
			for (const n of [1, 2])
				entry(getDb(), id, n, { source_url: `/k/1/${n}`, season: 1, episode_number: n });
			const bytes = await saved(
				other((db) => {
					const show = series(db, { title: 'Both k', kind: 'anime', origin_key: 'mihon:9:/k' });
					for (const season of [1, 2]) {
						db.prepare(
							`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, ?, 'mihon:9:/k')`
						).run(show, season);
						for (const n of [1, 2])
							entry(db, show, 2 * season + n, {
								source_url: `/k/${season}/${n}`,
								season,
								episode_number: n
							});
					}
				})
			);
			await twice(bytes, how);
			expect(seasons(id)).toEqual([
				{ at: '/k/1/1', season: 1 },
				{ at: '/k/1/2', season: 1 },
				{ at: '/k/2/1', season: 2 },
				{ at: '/k/2/2', season: 2 }
			]);
		}
	);

	it.each([ON, OFF])(
		'a key two seasons of the file’s show share, read in one of them, is no one season in the preview either (%o)',
		async (how) => {
			const id = series(getDb(), { title: 'Here k', kind: 'anime', origin_key: 'mihon:9:/k' });
			for (const n of [1, 2])
				entry(getDb(), id, n, { source_url: `/k/1/${n}`, season: 1, episode_number: n });
			const bytes = await saved(
				other((db) => {
					const show = series(db, { title: 'Both k', kind: 'anime', origin_key: 'mihon:9:/k' });
					for (const season of [1, 2]) {
						db.prepare(
							`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, ?, 'mihon:9:/k')`
						).run(show, season);
						for (const n of [1, 2])
							entry(db, show, 2 * season + n, {
								source_url: `/k/${season}/${n}`,
								season,
								episode_number: n,
								read_at: season === 2 && n === 1 ? 777 : null
							});
					}
				})
			);
			const p = await preview(await taken(bytes), how.reveal!);
			// Its season 2 comes in beside season 1 here: what is read after is the file's.
			expect(p.merge).toMatchObject({ moves: 1 });
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({ what: 'moves', file: 'Ch. 5', after: 'Ch. 5' })
			);
			const done = await opened(bytes, how);
			expect(told.fileEntry(importRow(done)!, how.reveal!)).toMatchObject({ moved: 1 });
			expect(
				getDb()
					.prepare(
						`SELECT source_url AS at, season, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
					)
					.all(id)
			).toEqual([
				{ at: '/k/1/1', season: 1, read: null },
				{ at: '/k/1/2', season: 1, read: null },
				{ at: '/k/2/1', season: 2, read: 777 },
				{ at: '/k/2/2', season: 2, read: null }
			]);
		}
	);

	it.each([ON, OFF])(
		'an own key whose read episodes carry one number and its others another is no one season in the preview either (%o)',
		async (how) => {
			const id = series(getDb(), { title: 'Here q', kind: 'anime', origin_key: 'mihon:9:/q' });
			// At a position of its own: two at one position are copies of one chapter.
			entry(getDb(), id, 5, {
				source_url: '/q/x',
				season: 3,
				episode_number: 1,
				label: 'Here x'
			});
			const bytes = await saved(
				other((db) => {
					const its = series(db, { title: 'Theirs q', kind: 'anime', origin_key: 'mihon:9:/q' });
					entry(db, its, 1, {
						source_url: '/q/a',
						season: 1,
						episode_number: 1,
						label: 'Theirs a',
						read_at: 777
					});
					// Nothing to say of its reading: in no mark the preview pairs, and still a number of q's.
					entry(db, its, 2, { source_url: '/q/b', season: 2, episode_number: 1 });
				})
			);
			const p = await preview(await taken(bytes), how.reveal!);
			expect(p.merge!.examples).toContainEqual(
				expect.objectContaining({ what: 'moves', file: 'Theirs a', after: 'Theirs a' })
			);
			await opened(bytes, how);
			expect(
				getDb()
					.prepare(
						`SELECT source_url AS at, season, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
					)
					.all(id)
			).toEqual([
				{ at: '/q/a', season: 1, read: 777 },
				{ at: '/q/b', season: 2, read: null },
				{ at: '/q/x', season: 3, read: null }
			]);
		}
	);

	it.each([ON, OFF])(
		'a key two seasons of a show here share is no one season: a reading pairs within its own number (%o)',
		async (how) => {
			const id = series(getDb(), { title: 'Here x', kind: 'anime', origin_key: 'mihon:9:/x' });
			run(
				`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 1, 'mihon:9:/k'), (?, 2, 'mihon:9:/k')`,
				id,
				id
			);
			for (const season of [1, 2])
				entry(getDb(), id, season, {
					source_url: `/k/${season}/1`,
					season,
					episode_number: 1
				});
			// No former address says which: only its number in its season does.
			const bytes = await saved(
				other((db) => {
					const its = series(db, { title: 'Just k', kind: 'anime', origin_key: 'mihon:9:/k' });
					entry(db, its, 1, {
						source_url: '/k/1/1-moved',
						season: 1,
						episode_number: 1,
						read_at: 777
					});
					entry(db, its, 2, { source_url: '/k/1/2', season: 1, episode_number: 2 });
				})
			);
			await twice(bytes, how);
			expect(
				getDb()
					.prepare(
						`SELECT source_url AS at, season, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
					)
					.all(id)
			).toEqual([
				{ at: '/k/1/1', season: 1, read: 777 },
				{ at: '/k/1/2', season: 1, read: null },
				{ at: '/k/2/1', season: 2, read: null }
			]);
		}
	);

	it.each([ON, OFF])(
		'an episode whose address changed pairs by its number in the season here (%o)',
		async (how) => {
			const id = here('b');
			// No former address says it is the one here: only its number in its season does.
			const bytes = await show((db) =>
				db.exec(`UPDATE entries SET source_url = '/b/1-moved' WHERE source_url = '/b/1'`)
			);
			await twice(bytes, how);
			expect(episodes(id)).toEqual([
				{ at: '/b/1', read: 502 },
				{ at: '/b/2', read: null }
			]);
		}
	);

	it('a season known here by a key it left is that one, and stays one', async () => {
		const id = here('b', { origin_key: 'mihon:9:/b' });
		run(
			`INSERT INTO series_former_keys (series_id, origin_key, left_at) VALUES (?, 'mihon:9:/a', 3)`,
			id
		);
		const bytes = await show();
		await opened(bytes);
		expect(getDb().prepare(`SELECT title FROM series ORDER BY title`).all()).toEqual([
			{ title: 'Here b' },
			{ title: 'The film' }
		]);
		const once = everything(getDb(), OWN);
		await opened(bytes);
		expect(everything(getDb(), OWN)).toEqual(once);
	});
});

describe('what this library already says', () => {
	it('stays: title, rating, tags, a link, the answer that there is none, a file on this disk', async () => {
		const id = series(getDb(), { title: 'Mine', rating: 8, status: '', path: '/r/a' });
		entry(getDb(), id, 1, { available: 1, file: '1.cbz', read_at: 10 });
		run(`INSERT INTO link_decisions (series_id, decision, at) VALUES (?, 'none', 1)`, id);
		run(`INSERT INTO tags (id, namespace, value) VALUES (1, 'genre', 'mine')`);
		run(`INSERT INTO series_tags (series_id, tag_id) VALUES (?, 1)`, id);
		const file = await saved(
			other((db) => {
				const s = series(db, { title: 'Theirs', rating: 6, status: 'Finished', favourite: 1 });
				entry(db, s, 1);
				entry(db, s, 2, { read_at: 20 });
				db.prepare(
					`INSERT INTO series_links (series_id, anilist_id, via, linked_at) VALUES (?, 5, 'exact', 1)`
				).run(s);
				db.exec(
					`INSERT INTO tags (id, namespace, value) VALUES (1, 'genre', 'theirs'); INSERT INTO series_tags VALUES (${s}, 1)`
				);
			})
		);
		await opened(file);
		expect(one(`SELECT title, rating, status, favourite, path FROM series`)).toEqual({
			title: 'Mine',
			rating: 8,
			status: 'Finished',
			favourite: 1,
			path: '/r/a'
		});
		expect(one(`SELECT COUNT(*) AS n FROM series_links`)).toEqual({ n: 0 });
		expect(one(`SELECT COUNT(*) AS n FROM series_tags`)).toEqual({ n: 1 });
		expect(
			getDb().prepare(`SELECT label, read_at, available, file FROM entries ORDER BY position`).all()
		).toEqual([
			{ label: 'Ch. 1', read_at: 10, available: 1, file: '1.cbz' },
			{ label: 'Ch. 2', read_at: 20, available: 0, file: '' }
		]);
	});

	it('is found after a MOVE on either side, and under a group', async () => {
		const moved = series(getDb(), { origin_key: 'mihon:2:/new' });
		run(
			`INSERT INTO series_former_keys (series_id, origin_key, left_at) VALUES (?, ?, 1)`,
			moved,
			key
		);
		entry(getDb(), moved, 1, { source_url: '/new/1' });
		const group = series(getDb(), { origin_key: null, kind: 'doujin', added_at: 6 });
		const book = entry(getDb(), group, 1, { source_url: '/b/1' });
		run(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, 'mihon:9:/b')`, book);
		const file = await saved(
			other((db) => {
				entry(db, series(db), 1, { read_at: 30 });
				entry(db, series(db, { origin_key: 'mihon:9:/b', kind: 'doujin', added_at: 7 }), 1, {
					source_url: '/b/1',
					read_at: 40
				});
			})
		);
		await opened(file);
		expect(getDb().prepare(`SELECT id FROM series ORDER BY id`).all()).toEqual([
			{ id: moved },
			{ id: group }
		]);
		expect(
			getDb().prepare(`SELECT series_id AS s, read_at AS at FROM entries ORDER BY id`).all()
		).toEqual([
			{ s: moved, at: 30 },
			{ s: group, at: 40 }
		]);
	});

	it('a group of the file’s whose books are single here: each one’s reading goes to it, and the rest comes in', async () => {
		const a = series(getDb(), { origin_key: 'mihon:9:/a', kind: 'doujin' });
		entry(getDb(), a, 1, { source_url: '/a/1' });
		const b = series(getDb(), { origin_key: 'mihon:9:/b', kind: 'doujin', rating: 0 });
		entry(getDb(), b, 1, { source_url: '/b/1' });
		const file = await saved(
			other((db) => {
				const g = series(db, { origin_key: null, kind: 'doujin', title: 'Group', rating: 9 });
				['a', 'b', 'c'].forEach((x, i) => {
					const e = entry(db, g, i + 1, { source_url: `/${x}/1`, read_at: 50 + i });
					db.prepare(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, ?)`).run(
						e,
						`mihon:9:/${x}`
					);
				});
			})
		);
		const id = await opened(file);
		const state = getDb()
			.prepare(
				`SELECT s.title, s.rating, e.read_at AS at FROM series s JOIN entries e ON e.series_id = s.id ORDER BY e.read_at`
			)
			.all();
		expect(state).toEqual([
			{ title: 'A', rating: 0, at: 50 },
			{ title: 'A', rating: 0, at: 51 },
			{ title: 'Group', rating: 9, at: 52 }
		]);
		const once = everything(getDb(), OWN);
		await opened(file);
		expect(everything(getDb(), OWN)).toEqual(once);
		expect(importRow(id)!.state).toBe('done');
	});

	it('only browsed on one side and added on the other is one series, in the library', async () => {
		const id = series(getDb(), { in_library: 0, browsed_at: 9 });
		entry(getDb(), id, 1, { read_at: 4 });
		const first = await opened(
			await saved(other((db) => void entry(db, series(db, { rating: 5 }), 1)))
		);
		expect(one(`SELECT in_library, rating FROM series`)).toEqual({ in_library: 1, rating: 5 });
		expect(one(`SELECT read_at FROM entries`)).toEqual({ read_at: 4 });
		expect(told.fileEntry(importRow(first)!, true)).toMatchObject({ series: 1, fresh: 1 });
	});

	it('its settings, unless asked; and a source it knows keeps its switches', async () => {
		run(`INSERT INTO settings (key, value) VALUES ('mode_manga', 'ltr'), ('source.pinned:7', '0')`);
		series(getDb());
		const file = await saved(
			other((db) => {
				series(db);
				db.exec(
					`INSERT INTO settings (key, value) VALUES ('mode_manga', 'vertical'), ('source.pinned:7', '1'), ('source.off-history:8', '1')`
				);
				db.exec(`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at) VALUES ('p', 'P', 'manga', 1, '1', '1', 'h', 1, 1);
					INSERT INTO engine_sources (id, pkg, name, lang) VALUES ('7', 'p', 'S', 'en'), ('8', 'p', 'T', 'en')`);
			})
		);
		const all = () =>
			getDb()
				.prepare(
					`SELECT key, value FROM settings WHERE key IN ('mode_manga') OR key LIKE 'source.%' ORDER BY key`
				)
				.all();
		expect((await preview(await taken(file), true)).merge?.settings).toBe(1);
		await opened(file);
		expect(all()).toEqual([
			{ key: 'mode_manga', value: 'ltr' },
			{ key: 'source.off-history:8', value: '1' },
			{ key: 'source.pinned:7', value: '0' }
		]);
		await opened(file, { ...ON, takeSettings: true });
		expect(all()[0]).toEqual({ key: 'mode_manga', value: 'vertical' });
	});
});

describe('a cover chosen on either side', () => {
	const salt = () => one<{ id: number }>(`SELECT id FROM series WHERE title = 'Salt Road'`).id;
	const first = () =>
		one<{ id: number }>(`SELECT MIN(id) AS id FROM entries WHERE series_id = ?`, salt()).id;
	const here = (of: number | null = null) => readChoice(salt(), of)!;
	const mine = () => ({ ...AUTOMATIC, picture: putPicture(COVERS.hidden), from: 'mine', at: 50 });

	it('comes whole where nothing was ever chosen here, for the series and for its volume', async () => {
		sampleLibrary(getDb(), { hidden: false });
		expect(here()).toEqual(AUTOMATIC);
		const id = await opened(await sampleFile());
		expect(here()).toEqual({
			...AUTOMATIC,
			picture: expect.any(String),
			cut: 0.75,
			from: 'web:pictures.example',
			at: T0 + 18
		});
		expect(here(first())).toMatchObject({ cut: 0.75, from: 'mine', at: T0 + 19 });
		for (const c of [here(), here(first())]) expect(hasPicture(c.picture)).toBe(true);
		// The same file again changes nothing.
		const before = everything(getDb(), OWN);
		await opened(await sampleFile());
		expect(everything(getDb(), OWN)).toEqual(before);
		void id;
	});

	it.each([
		['a picture', mine],
		['a page', () => ({ ...AUTOMATIC, entry: first(), page: 2, cut: 0.1, at: 50 })],
		['BACK TO AUTOMATIC', () => ({ ...AUTOMATIC, at: 50 })]
	])('stays this library’s: %s, in a merge and in REPLACE', async (_, choose) => {
		sampleLibrary(getDb(), { hidden: false });
		for (const how of [ON, { ...ON, replace: true }]) {
			writeChoice(salt(), null, choose());
			const was = here();
			await opened(await sampleFile(), how);
			expect(here()).toEqual(was);
		}
	});

	it('of a volume stays whichever of its entries holds it', async () => {
		sampleLibrary(getDb(), { hidden: false });
		const e = first();
		run(`UPDATE entries SET file = 'one.epub' WHERE id = ?`, e);
		run(
			`INSERT INTO entries (series_id, position, label, added_at, file, cover_picture, cover_set_at) VALUES (?, 2, 'Ch. 2', 0, 'one.epub', ?, 50)`,
			salt(),
			putPicture(COVERS.hidden)
		);
		await opened(await sampleFile());
		expect(one(`SELECT cover_picture FROM entries WHERE id = ?`, e)).toEqual({ cover_picture: '' });
	});

	it('goes back with UNDO, a series REPLACE took away finding its picture', async () => {
		sampleLibrary(getDb(), { hidden: false });
		const { id } = one<{ id: number }>(
			`INSERT INTO series (root_id, title, kind, added_at, in_library) SELECT root_id, 'Only here', 'manga', 1, 1 FROM series LIMIT 1 RETURNING id`
		);
		const was = mine();
		writeChoice(id, null, was);
		const open = await opened(await sampleFile(), { ...ON, replace: true });
		expect(readChoice(id, null)).toBeNull();
		expect((await undoOpen(open)).undone).toBe(true);
		expect(readChoice(id, null)).toEqual(was);
		expect(hasPicture(was.picture)).toBe(true);
		expect(here()).toEqual(AUTOMATIC);
	});
});

describe('a title, a synopsis and a status set on either side', () => {
	const KEY = 'mihon:660101:/harbour';
	const facts = async (db: Db = getDb()) => {
		const { readFacts } = await import('$lib/server/series-edit');
		const { id } = db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(KEY) as {
			id: number;
		};
		return { id, k: readFacts(id, db)! };
	};

	it('stay this library’s, marks and all, an emptied synopsis with them', async () => {
		const file = await sampleFile();
		const { id } = await (async () => {
			sampleLibrary(getDb(), { hidden: false });
			return facts();
		})();
		run(
			`UPDATE series SET title = 'Here', title_set_at = 5, description = '', description_set_at = 6, status = '',
				status_set_at = 7, names_set_at = 8, alt_titles = '["Only Here"]', names_old = '[]', names_removed = '[]' WHERE id = ?`,
			id
		);
		const before = (await facts()).k;
		await opened(file);
		expect((await facts()).k).toEqual(before);
	});

	it('come with a synopsis and a status this library lacks, whose they are with them', async () => {
		const file = await sampleFile();
		sampleLibrary(getDb(), { hidden: false });
		const { id } = await facts();
		run(
			`UPDATE series SET title = 'Here', description = '', status = '', description_set_at = NULL, status_set_at = NULL,
				source_description = NULL, source_status = NULL, seen_description = NULL, seen_status = NULL WHERE id = ?`,
			id
		);
		await opened(file);
		const { k } = await facts();
		expect(k).toMatchObject({
			title: 'Here',
			description: 'A town whose sea froze over.\nTwo lines.',
			status: 'Ongoing',
			set: { description: T0 + 12, status: T0 + 13 },
			source: { description: 'A frozen sea.', status: 'completed' }
		});
	});
});

describe('the preview and the write', () => {
	it.each([true, false])('say the same numbers (reveal %s)', async (reveal) => {
		here();
		const file = await sampleFile((db) => {
			db.exec(`UPDATE entries SET read_at = 1e13, last_opened_at = 1e13 WHERE id % 2 = 0;
				DELETE FROM series WHERE id % 4 = 1;
				INSERT INTO series (root_id, title, kind, added_at, origin_key) SELECT MIN(id), 'New one', 'manga', 3, 'mihon:5:/new' FROM roots`);
		});
		const id = await taken(file);
		const p = await preview(id, reveal);
		expect(p.merge).not.toBeNull();
		expect(p.merge!.fresh + p.merge!.here).toBe(p.series);
		expect(p.merge!.fresh).toBeGreaterThan(0);
		expect(p.merge!.moves).toBeGreaterThan(0);
		const done = told.fileEntry(importRow(await opened(file, { reveal }))!, reveal);
		expect(done).toMatchObject({ series: p.series, fresh: p.merge!.fresh, moved: p.merge!.moves });
	});
});

describe('UNDO', () => {
	it.each([ON, OFF, { ...ON, replace: true }, { ...OFF, replace: true }])(
		'gives back every row, and every picture (%o)',
		async (how) => {
			here();
			sweepClips();
			const pictures = () =>
				Object.fromEntries(
					filesUnder(highlightsArea().root).map((f) => [
						f,
						readFileSync(join(highlightsArea().root, f)).length
					])
				);
			const before = everything(getDb());
			const had = pictures();
			expect(Object.keys(had).length).toBeGreaterThan(1);
			const id = await opened(
				await sampleFile((db) => {
					db.exec(
						`DELETE FROM highlights WHERE id % 2 = 0; UPDATE entries SET read_at = 1e13; UPDATE series SET origin_key = origin_key || '-other' WHERE id % 2 = 0 AND origin_key IS NOT NULL`
					);
				}),
				how
			);
			expect(everything(getDb(), OWN).series).not.toEqual(before.series);
			// A clip no row names is swept while the open stands.
			sweepClips();
			expect(await undoOpen(id)).toEqual({ undone: true });
			const after = everything(getDb());
			for (const [table, way] of Object.entries(PUT_BACK))
				if (way !== 'stay' && way !== 'sends') expect(after[table], table).toEqual(before[table]);
			expect(pictures()).toEqual(had);
			expect(getDb().pragma('foreign_key_check')).toEqual([]);
		}
	);
});

describe('REPLACE THIS LIBRARY', () => {
	/** The library as a file holds it: what it is, by everything but this disk's. */
	const asFile = async (mode: 'shown' | 'all') => {
		const there = other(() => {});
		const { fillLibrary } = await import('$lib/server/library-file/fill');
		const { openLibraryFile } = await import('$lib/library-file/read');
		const { fromBlob } = await import('$lib/library-file/container');
		const { rootsUnder } = await import('$lib/server/library-file/roots');
		const bytes = await saved(getDb(), mode);
		await fillLibrary(there, await openLibraryFile(fromBlob(new Blob([bytes as BlobPart]))), {
			rootFor: rootsUnder('/x')
		});
		const all = (sql: string) =>
			there
				.prepare(sql)
				.all()
				.map((r) => JSON.stringify(r))
				.sort();
		return {
			series: all(
				`SELECT title, kind, origin_key, rating, favourite, hidden, in_library FROM series`
			),
			reading: all(
				`SELECT s.title, e.label, e.read_at, e.last_position, e.unread_at, e.rating, e.favourite FROM entries e JOIN series s ON s.id = e.series_id
				WHERE e.read_at IS NOT NULL OR e.last_position IS NOT NULL OR e.unread_at IS NOT NULL OR e.rating != 0`
			),
			log: all(
				`SELECT s.title, x.at, x.kind FROM reading_events x JOIN series s ON s.id = x.series_id`
			),
			shelves: all(
				`SELECT c.name, s.title FROM collections c LEFT JOIN collection_series x ON x.collection_id = c.id LEFT JOIN series s ON s.id = x.series_id`
			),
			works: all(
				`SELECT w.name, s.title, x.position FROM work_series x JOIN works w ON w.id = x.work_id JOIN series s ON s.id = x.series_id`
			),
			people: all(`SELECT namespace, value FROM person_favourites`),
			highlights: all(`SELECT kind, note, quote, made_at, copy_bytes FROM highlights`)
		};
	};
	const change = (db: Db) =>
		db.exec(`UPDATE entries SET read_at = NULL, last_position = NULL WHERE id % 3 = 0;
			UPDATE series SET rating = 4 WHERE id % 2 = 0; DELETE FROM reading_events WHERE id % 2 = 0;
			DELETE FROM person_favourites WHERE rowid = 1; UPDATE highlights SET note = 'there' WHERE id % 2 = 1`);

	it('with reveal on, this library is then the file’s', async () => {
		here();
		const file = await sampleFile(change);
		const p = await preview(await taken(file), true);
		const series = one<{ n: number }>(
			`SELECT COUNT(*) AS n FROM series WHERE in_library = 1 AND reserve_at IS NULL`
		).n;
		expect(p.merge!.replace.series).toBe(series);
		expect(p.merge!.replace.removed).toBeGreaterThan(0);
		const kept = getDb()
			.prepare(`SELECT id, available, file FROM entries WHERE series_id >= 770001 ORDER BY id`)
			.all();
		await opened(file, { ...ON, replace: true });
		const now = await asFile('all');
		closeDb();
		for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
		await opened(file);
		const want = await asFile('all');
		expect(want.reading.length).toBeGreaterThan(0);
		expect(now).toEqual(want);
		expect(kept.length).toBeGreaterThan(0);
	});

	it('sets a tab’s clip’s subtitles aside with its copy: a sweep leaves them, and UNDO brings them back', async () => {
		here();
		const root = highlightsArea().root;
		const subs = withSidecars(root);
		const rels = Object.keys(subs);
		// A sweep keeps what a row's copy is beside.
		sweepClips();
		expect(textsOf(root, rels)).toEqual(subs);
		const clips = () => filesUnder(join(root, 'clips'));
		const before = clips();
		// The file's own clip has its own, which come in with it.
		const file = await sampleFile((db, there) => {
			// Made a moment later: another clip than ours.
			db.exec(
				`DELETE FROM highlights WHERE kind != 'clip'; UPDATE highlights SET made_at = made_at + 1`
			);
			withSidecars(there, ' there');
		});
		const id = await opened(file, { ...ON, replace: true });
		expect(textsOf(root, rels)).toEqual(Object.fromEntries(rels.map((r) => [r, null])));
		expect(textsOf(join(root, `.undo-${id}`), rels)).toEqual(subs);
		const theirs = clips().filter((f) => f.endsWith('.vtt'));
		expect(theirs).toHaveLength(3);
		expect(theirs.every((f) => !before.includes(f))).toBe(true);
		// The lane's sweep, while the REPLACE stands.
		sweepClips();
		expect(clips().filter((f) => f.endsWith('.vtt'))).toEqual(theirs);
		expect(await undoOpen(id)).toEqual({ undone: true });
		// Ours back under their names, and nothing of the file's left.
		expect(textsOf(root, rels)).toEqual(subs);
		expect(clips()).toEqual(before);
		expect(filesUnder(root).filter((f) => f.startsWith('.undo-'))).toEqual([]);
	});

	it('keeps the row and the files of a series both have, and buries none of the rest', async () => {
		here();
		const file = await sampleFile(change);
		const shown = `SELECT e.id, e.available, e.file FROM entries e JOIN series s ON s.id = e.series_id WHERE s.id >= 770001 AND s.in_library = 1 ORDER BY e.id`;
		run(
			`UPDATE entries SET available = 1, file = 'kept.cbz' WHERE id = (SELECT MIN(id) FROM entries WHERE id >= 880001)`
		);
		const before = getDb().prepare(shown).all();
		const buried = one(`SELECT COUNT(*) AS n FROM tombstones`);
		await opened(file, { ...ON, replace: true });
		expect(getDb().prepare(shown).all()).toEqual(before);
		expect(
			one(`SELECT COUNT(*) AS n FROM tombstones WHERE deleted_at > 1e12 AND title != ''`)
		).toBeDefined();
		expect(one<{ n: number }>(`SELECT COUNT(*) AS n FROM tombstones`).n).toBeLessThanOrEqual(
			(buried as { n: number }).n
		);
	});

	it('with reveal off, every hidden series stays exactly as it is, with all that hangs on it', async () => {
		here();
		const before = hiddenRows();
		expect((before.series as Row[]).length).toBeGreaterThan(2);
		// The file has some of them, shown and read further; with reveal off none of it is theirs.
		const file = await sampleFile((db) => {
			change(db);
			db.exec(
				`UPDATE series SET hidden = 0; UPDATE roots SET hidden = 0; UPDATE entries SET read_at = 1e13, last_position = 500`
			);
		});
		const p = await preview(await taken(file), false);
		await opened(file, { ...OFF, replace: true });
		const after = hiddenRows();
		for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
		// And what was shown went, as many as the sheet said.
		expect(
			one<{ n: number }>(
				`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id WHERE s.in_library = 1 AND NOT ${HIDDEN_SQL}`
			).n
		).toBe(p.series);
	});
});

describe('hidden, four ways', () => {
	const key = (n: number) => `mihon:77:/h/${n}`;
	/** Series 1 shown in both, 2 shown there and hidden here, 3 the other way, 4 hidden in both. */
	const make = (db: Db, hidden: number[], read: boolean) => {
		db.exec(`INSERT INTO roots (id, name, path) VALUES (900, 'h', '/h')`);
		for (const n of [1, 2, 3, 4]) {
			const s = db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, rating) VALUES (900, ?, 'manga', 5, ?, ?, ?)`
				)
				.run(`Way ${n}`, key(n), hidden.includes(n) ? 1 : 0, read ? 6 : 8).lastInsertRowid;
			for (const c of [1, 2])
				db.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, source_url, read_at) VALUES (?, ?, ?, 5, ?, ?)`
				).run(s, c, `Ch. ${c}`, `/h/${n}/${c}`, read || c === 1 ? 10 : null);
		}
	};
	const state = () =>
		getDb()
			.prepare(
				`SELECT s.title, s.hidden, s.rating, SUM(e.read_at IS NOT NULL) AS read FROM series s JOIN entries e ON e.series_id = s.id GROUP BY s.id ORDER BY s.title`
			)
			.all();

	it('counts only what shows on both sides, and still takes the further reading', async () => {
		make(getDb(), [2, 4], false);
		const file = await saved(other((db) => make(db, [3, 4], true)));
		const id = await taken(file);
		const off = await preview(id, false);
		expect(off).toMatchObject({
			series: 1,
			merge: { fresh: 0, here: 1, moves: 1, ratings: { differ: 1 }, replace: { series: 2 } }
		});
		expect(JSON.stringify(off)).not.toMatch(/Way [234]/);
		expect((await preview(id, true)).merge).toMatchObject({
			here: 4,
			moves: 4,
			ratings: { differ: 4 }
		});

		const done = await opened(file, { ...OFF, takeRatings: true });
		expect(state()).toEqual([
			{ title: 'Way 1', hidden: 0, rating: 6, read: 2 },
			// Takes the reading, stays hidden, and keeps the rating nobody was asked about.
			{ title: 'Way 2', hidden: 1, rating: 8, read: 2 },
			{ title: 'Way 3', hidden: 0, rating: 8, read: 2 },
			{ title: 'Way 4', hidden: 1, rating: 8, read: 2 }
		]);
		expect(told.fileEntry(importRow(done)!, false)).toMatchObject({
			series: 1,
			moved: 1,
			fresh: 0
		});
		expect(told.fileEntry(importRow(done)!, true)).toMatchObject({ series: 4, moved: 4 });
	});

	it('a shelf of the file that only hidden series are on here is a new one to who can’t see them', async () => {
		const shelve = (db: Db, n: number) => {
			const c = db
				.prepare(`INSERT INTO collections (name, position) VALUES ('Kept Apart', 1)`)
				.run().lastInsertRowid;
			db.prepare(
				`INSERT INTO collection_series (collection_id, series_id) SELECT ?, id FROM series WHERE title = ?`
			).run(c, `Way ${n}`);
		};
		make(getDb(), [2, 4], false);
		shelve(getDb(), 2);
		const id = await taken(
			await saved(
				other((db) => {
					make(db, [3, 4], true);
					shelve(db, 1);
				})
			)
		);
		expect((await preview(id, false)).merge!.shelves).toEqual({ names: ['Kept Apart'], series: 1 });
		expect((await preview(id, true)).merge!.shelves).toEqual({ names: [], series: 0 });
	});

	it('a shelf of the file that only a series hidden here is on is one the open made only with reveal on', async () => {
		make(getDb(), [2, 4], false);
		const file = await saved(
			other((db) => {
				make(db, [3, 4], true);
				const c = db
					.prepare(`INSERT INTO collections (name, position) VALUES ('Second Way Only', 1)`)
					.run().lastInsertRowid;
				db.prepare(
					`INSERT INTO collection_series (collection_id, series_id) SELECT ?, id FROM series WHERE title = 'Way 2'`
				).run(c);
			})
		);
		expect((await preview(await taken(file), false)).shelves).toEqual([]);
		expect((await preview(await taken(file), true)).shelves).toEqual(['Second Way Only']);
		const id = await opened(file, OFF);
		expect(one(`SELECT COUNT(*) AS n FROM collections WHERE name = 'Second Way Only'`)).toEqual({
			n: 1
		});
		expect(told.undoSheet(id, false)).toMatchObject({ shelves: 0 });
		expect(told.undoSheet(id, true)).toMatchObject({ shelves: 1 });
	});

	it('a highlight hidden by itself is counted only with reveal on', async () => {
		const marks = async (hide: boolean, reveal: boolean) => {
			const file = await sampleFile(
				(db) => {
					if (hide)
						db.exec(`UPDATE highlights SET hidden = 1 WHERE id = (SELECT MIN(h.id) FROM highlights h
							JOIN series s ON s.id = h.series_id WHERE h.deleted_at IS NULL AND s.in_library = 1)`);
				},
				{ hidden: false }
			);
			return (await preview(await taken(file), reveal)).highlights.n;
		};
		const all = await marks(false, false);
		expect(await marks(true, true)).toBe(all);
		expect(await marks(true, false)).toBe(all - 1);
	});

	it('what the copy for UNDO weighs is said only with reveal on', async () => {
		here();
		const row = importRow(await opened(await sampleFile()))!;
		expect(told.fileProgress(row, true).copy).toBeGreaterThan(0);
		expect(told.fileProgress(row, false).copy).toBeNull();
	});

	it('with reveal off, a library with hidden series is answered as the one without them', async () => {
		const file = await sampleFile((db) =>
			db.exec(`UPDATE entries SET read_at = 1e13 WHERE id % 2 = 0`)
		);
		const answers = async (hidden: boolean) => {
			closeDb();
			forgetAll();
			for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
			sampleLibrary(getDb(), { hidden, area: highlightsArea().root });
			// More than the hidden half of the file's own: series no file names.
			if (hidden)
				run(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden) SELECT MIN(id), 'Qzv only here', 'manga', 1, 'mihon:3:/only', 1 FROM roots`
				);
			const id = await taken(file);
			const before = await preview(id, false);
			await opened(file, OFF);
			const row = importRow(one<{ id: number }>(`SELECT MAX(id) AS id FROM imports`).id)!;
			return JSON.parse(
				JSON.stringify(
					{ before, result: told.fileResult(row, false), sheet: told.undoSheet(row.id, false) },
					(k, v: unknown) =>
						['at', 'until', 'took', 'free', 'id', 'jobId'].includes(k) && typeof v === 'number'
							? 0
							: v
				)
			);
		};
		const with_ = await answers(true);
		expect(with_.before.merge).not.toBeNull();
		expect(with_).toEqual(await answers(false));
		expect(JSON.stringify(with_)).not.toMatch(/qzv/i);
	});
});

describe('a series here with a part hidden', () => {
	type Part = 'a' | 'b';
	/**
	 * Two series here, one of them hidden, each read in its first chapter. `book`:
	 * two one-offs the file holds as one group; `season`: two that it holds as one show.
	 */
	const make = (
		as: 'book' | 'season',
		hide: Part,
		theirs: { label?: string; readAt?: number | null; more?: number; rating?: number } = {}
	) => {
		const db = getDb();
		const ids = {} as Record<Part, number>;
		for (const x of ['a', 'b'] as const) {
			const secret = x === hide;
			const id = series(db, {
				title: secret ? 'Secret series' : 'Open series',
				kind: as === 'book' ? 'doujin' : 'anime',
				origin_key: `mihon:9:/${x}`,
				hidden: secret ? 1 : 0,
				rating: secret ? (theirs.rating ?? 7) : 5
			});
			ids[x] = id;
			const read = secret && theirs.readAt !== undefined ? theirs.readAt : 77;
			const e = entry(db, id, 1, {
				source_url: `/${x}/1`,
				season: as === 'season' ? 1 : null,
				label: secret ? (theirs.label ?? 'Secret book') : 'Open book',
				read_at: read,
				last_position: read === null ? null : 9
			});
			for (let n = 0; n < (secret ? (theirs.more ?? 0) : 0); n++)
				entry(db, id, 10 + n, { source_url: `/${x}/${10 + n}`, label: `Secret ${n}`, read_at: 78 });
			db.prepare(
				`INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (77, ?, ?, 'finish')`
			).run(id, e);
			db.prepare(`INSERT INTO collections (name, position) VALUES (?, ?)`).run(`Shelf ${x}`, id);
			db.prepare(
				`INSERT INTO collection_series (collection_id, series_id) SELECT MAX(id), ? FROM collections`
			).run(id);
			db.prepare(
				`INSERT INTO highlights (kind, series_id, entry_id, number, series_title, series_kind, quote, note, hidden, made_at)
				VALUES ('quote', ?, ?, 1, 't', 'manga', ?, 'here', ?, 60)`
			).run(id, e, `of ${x}`, secret ? 1 : 0);
			// Deleted here once, at its own source.
			db.prepare(`INSERT INTO tombstones (key, scope, title, deleted_at) VALUES (?, ?, ?, 5)`).run(
				`/${x}/2`,
				'mihon:9',
				secret ? 'gone for good' : 'gone'
			);
		}
		return ids;
	};
	/** The file's: both parts in one, and by default its first chapters unread, its second ones read. */
	const file = (as: 'book' | 'season', parts: string[] = ['a', 'b'], first: number | null = null) =>
		saved(
			other((db) => {
				const id = series(db, {
					title: 'Both',
					kind: as === 'book' ? 'doujin' : 'anime',
					origin_key: as === 'book' ? null : 'mihon:9:/a',
					rating: 9,
					favourite: 1
				});
				db.prepare(`INSERT INTO collections (name, position) VALUES ('Theirs', 1)`).run();
				db.prepare(`INSERT INTO collection_series SELECT id, ? FROM collections`).run(id);
				db.prepare(`INSERT INTO tags (namespace, value) VALUES ('tag', 'theirs')`).run();
				db.prepare(`INSERT INTO series_tags (series_id, tag_id) SELECT ?, id FROM tags`).run(id);
				parts.forEach((x, i) => {
					if (as === 'season')
						db.prepare(
							`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, ?, ?)`
						).run(id, i + 1, `mihon:9:/${x}`);
					for (const n of [1, 2]) {
						const e = entry(db, id, 2 * i + n, {
							source_url: `/${x}/${n}`,
							label: `${x} ${n} there`,
							season: as === 'season' ? i + 1 : null,
							read_at: n === 1 ? first : 500 + i
						});
						if (as === 'book')
							db.prepare(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, ?)`).run(
								e,
								`mihon:9:/${x}`
							);
						db.prepare(
							`INSERT INTO reading_events (at, series_id, entry_id, kind) VALUES (?, ?, ?, 'finish')`
						).run(500 + i, id, e);
						db.prepare(
							`INSERT INTO highlights (kind, series_id, entry_id, number, series_title, series_kind, quote, note, made_at)
							VALUES ('quote', ?, ?, ?, 't', 'manga', ?, 'there', 61)`
						).run(id, e, n, `of ${x} ${n} there`);
					}
				});
			})
		);
	const cases = (['book', 'season'] as const).flatMap((as) =>
		(['a', 'b'] as const).map((hide) => ({ as, hide, open: hide === 'a' ? 'b' : 'a' }) as const)
	);
	const reading = (id: number) =>
		getDb()
			.prepare(
				`SELECT source_url AS at, read_at AS read FROM entries WHERE series_id = ? ORDER BY 1`
			)
			.all(id);
	const quotes = () =>
		(
			getDb().prepare(`SELECT quote FROM highlights ORDER BY quote`).all() as { quote: string }[]
		).map((q) => q.quote);
	const OF = { a: 500, b: 501 };

	it.each(cases)(
		'REPLACE with reveal off: the hidden $as ($hide) keeps every row, and the shown one has the file’s',
		async ({ as, hide, open }) => {
			const ids = make(as, hide);
			const before = hiddenRows();
			expect(before.entries).toHaveLength(1);
			expect(before.highlights).toHaveLength(1);
			const bytes = await file(as);
			const p = await preview(await taken(bytes), false);
			expect(p.merge).toMatchObject({
				fresh: 0,
				here: 1,
				// One shown here; it stays, and its reading goes back to the file's.
				replace: { series: 1, removed: 0, back: 1 }
			});
			const id = await opened(bytes, { ...OFF, replace: true });
			const after = hiddenRows();
			for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
			expect(reading(ids[open])).toEqual([
				{ at: `/${open}/1`, read: null },
				{ at: `/${open}/2`, read: OF[open] }
			]);
			// Nothing of the hidden one's came in anywhere else either.
			expect(one(`SELECT COUNT(*) AS n FROM series`)).toEqual({ n: 2 });
			expect(quotes()).toEqual([`of ${hide}`, `of ${open} 1 there`, `of ${open} 2 there`].sort());
			expect(one(`SELECT COUNT(*) AS n FROM reading_events WHERE at = ?`, OF[hide])).toEqual({
				n: 0
			});
			// Nor may the next check of its source bring back what was deleted from it.
			expect(getDb().prepare(`SELECT key FROM tombstones`).all()).toContainEqual({
				key: `/${hide}/2`
			});
			expect(getDb().pragma('foreign_key_check')).toEqual([]);

			expect(await undoOpen(id)).toEqual({ undone: true });
			expect(reading(ids[open])).toEqual([{ at: `/${open}/1`, read: 77 }]);
			for (const k of Object.keys(before)) expect(hiddenRows()[k], k).toEqual(before[k]);
		}
	);

	it.each(cases)(
		'a merge with reveal off moves the hidden $as ($hide) without a word',
		async ({ as, hide, open }) => {
			const ids = make(as, hide);
			const bytes = await file(as, ['a', 'b'], 400);
			const p = await preview(await taken(bytes), false);
			expect(p.merge).toMatchObject({ fresh: 0, here: 1, moves: 1, stays: 0 });
			const id = await opened(bytes, { ...OFF, takeRatings: true });
			for (const x of ['a', 'b'] as const)
				expect(reading(ids[x])).toEqual([
					{ at: `/${x}/1`, read: 77 },
					{ at: `/${x}/2`, read: OF[x] }
				]);
			// A rating, FAV or shelf is the shown one's alone, and a group's is nobody's.
			expect(
				getDb()
					.prepare(
						`SELECT s.id, s.rating, s.favourite, GROUP_CONCAT(c.name) AS shelves FROM series s
						JOIN collection_series x ON x.series_id = s.id JOIN collections c ON c.id = x.collection_id
						GROUP BY s.id ORDER BY s.id`
					)
					.all()
			).toEqual(
				(['a', 'b'] as const).map((x) =>
					x === hide || as === 'book'
						? { id: ids[x], rating: x === hide ? 7 : 5, favourite: 0, shelves: `Shelf ${x}` }
						: { id: ids[x], rating: 9, favourite: 1, shelves: `Shelf ${x},Theirs` }
				)
			);
			expect(told.fileEntry(importRow(id)!, false)).toMatchObject({
				series: 1,
				fresh: 0,
				moved: 1
			});
			expect(open).not.toBe(hide);
		}
	);

	/** Everything a page is given, from the preview to UNDO's sheet. */
	const answers = async (bytes: Uint8Array, how: Partial<How>) => {
		const { importLog } = await import('$lib/server/import/log');
		const before = await preview(await taken(bytes), false);
		const id = await opened(bytes, how);
		const row = importRow(id)!;
		return JSON.stringify(
			{
				before,
				result: told.fileResult(row, false),
				log: importLog(false),
				sheet: told.undoSheet(id, false)
			},
			(k, v: unknown) =>
				['at', 'until', 'took', 'free'].includes(k) && typeof v === 'number' ? 0 : v
		);
	};
	const clean = () => {
		closeDb();
		forgetAll();
		for (const n of readdirSync(home)) rmSync(join(home, n), { recursive: true, force: true });
	};

	it.each(cases.flatMap((c) => [OFF, { ...OFF, replace: true }].map((how) => ({ ...c, how }))))(
		'no answer tells of the hidden $as ($hide) or how far it was read ($how)',
		async ({ as, hide, how }) => {
			const bytes = await file(as, ['a', 'b'], 400);
			make(as, hide);
			const read = await answers(bytes, how);
			expect(read).not.toMatch(/secret/i);
			// What the file says of it would be the same words, so it isn't said either.
			expect(read).not.toContain(`${hide} 2 there`);
			expect(read).toContain(`${hide === 'a' ? 'b' : 'a'} 2 there`);
			for (const theirs of [
				{ readAt: null, rating: 0 },
				{ label: 'Secret, another', readAt: 9_000, more: 4, rating: 9 }
			]) {
				clean();
				make(as, hide, theirs);
				expect(await answers(bytes, how)).toBe(read);
			}
		}
	);

	it.each(cases)(
		'no count of the preview has a chapter of the hidden $as ($hide), read or not',
		async ({ as, hide, open }) => {
			const bytes = await file(as, ['a', 'b'], null);
			make(as, hide);
			const counts = (p: Awaited<ReturnType<typeof preview>>) => ({
				rows: p.rows.map((r) => [r.read, r.chapters]),
				withReading: p.withReading,
				chaptersRead: p.chaptersRead,
				readings: p.merge!.replace.readings.file,
				highlights: p.highlights.n
			});
			const whole = await preview(await taken(bytes), true);
			expect(counts(whole)).toEqual({
				rows: [[2, 4]],
				withReading: 1,
				chaptersRead: 2,
				readings: 4,
				highlights: 4
			});
			const p = await preview(await taken(bytes), false);
			expect(counts(p)).toEqual({
				rows: [[1, 2]],
				withReading: 1,
				chaptersRead: 1,
				readings: 2,
				highlights: 2
			});
			// With the shown one unread in the file, the hidden one's reading isn't the group's.
			const unread = await saved(
				other((db) => {
					const id = series(db, {
						title: 'Both',
						kind: as === 'book' ? 'doujin' : 'anime',
						origin_key: as === 'book' ? null : 'mihon:9:/a'
					});
					(['a', 'b'] as const).forEach((x, i) => {
						if (as === 'season')
							db.prepare(
								`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, ?, ?)`
							).run(id, i + 1, `mihon:9:/${x}`);
						const e = entry(db, id, i + 1, {
							source_url: `/${x}/1`,
							season: as === 'season' ? i + 1 : null,
							read_at: x === open ? null : 500
						});
						if (as === 'book')
							db.prepare(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, ?)`).run(
								e,
								`mihon:9:/${x}`
							);
					});
				})
			);
			expect(counts(await preview(await taken(unread), false))).toMatchObject({
				rows: [[0, 1]],
				withReading: 0,
				chaptersRead: 0
			});
		}
	);

	it('a group whose books are all hidden here: only a book this library hasn’t comes in, and is new', async () => {
		for (const how of [OFF, { ...OFF, replace: true }]) {
			clean();
			make('book', 'a');
			run(`UPDATE series SET hidden = 1`);
			series(getDb(), { title: 'Another', origin_key: 'mihon:9:/z' });
			const before = hiddenRows();
			const none = await preview(await taken(await file('book')), false);
			expect(none).toMatchObject({ series: 0, merge: { fresh: 0, here: 0 } });
			const bytes = await file('book', ['a', 'b', 'c']);
			const p = await preview(await taken(bytes), false);
			expect(p).toMatchObject({
				series: 1,
				merge: { fresh: 1, here: 0, examples: [{ what: 'new', after: 'c 2 there' }] }
			});
			const id = await opened(bytes, how);
			expect(told.fileEntry(importRow(id)!, false)).toMatchObject({ series: 1, fresh: 1 });
			const both = one<{ id: number }>(`SELECT id FROM series WHERE title = 'Both'`).id;
			expect(reading(both).map((r) => (r as { at: string }).at)).toEqual(['/c/1', '/c/2']);
			if (how.replace)
				for (const k of Object.keys(before)) expect(hiddenRows()[k], k).toEqual(before[k]);
		}
	});

	it('a group whose books are all hidden here is nothing to REPLACE, and its import names none of them', async () => {
		make('book', 'a');
		run(`UPDATE series SET hidden = 1`);
		series(getDb(), { title: 'Another', origin_key: 'mihon:9:/z' });
		const before = hiddenRows();
		const id = await opened(await file('book'), { ...OFF, replace: true });
		for (const k of Object.keys(before)) expect(hiddenRows()[k], k).toEqual(before[k]);
		expect(getDb().prepare(`SELECT title FROM series WHERE hidden = 0`).all()).toEqual([]);
		expect(getDb().prepare(`SELECT * FROM import_series WHERE import_id = ?`).all(id)).toEqual([]);
	});

	it.each([ON, OFF])('every book of a group that shows here stays in REPLACE (%o)', async (how) => {
		const ids = make('book', 'a');
		run(`UPDATE series SET hidden = 0`);
		const bytes = await file('book');
		const p = await preview(await taken(bytes), how.reveal!);
		expect(p.merge!.replace).toMatchObject({ series: 2, removed: 0, back: 2 });
		await opened(bytes, { ...how, replace: true });
		for (const x of ['a', 'b'] as const)
			expect(reading(ids[x])).toEqual([
				{ at: `/${x}/1`, read: null },
				{ at: `/${x}/2`, read: OF[x] }
			]);
	});

	it('one shown here that holds the same book as one hidden is the one it is', async () => {
		const id = series(getDb(), { title: 'Open group', origin_key: null, kind: 'doujin' });
		const e = entry(getDb(), id, 1, { source_url: '/a/1', read_at: 77 });
		run(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, 'mihon:9:/a')`, e);
		const secret = series(getDb(), { title: 'Secret', origin_key: 'mihon:9:/a', hidden: 1 });
		entry(getDb(), secret, 1, { source_url: '/a/1', read_at: 78 });
		const before = hiddenRows();
		const bytes = await saved(
			other((db) => entry(db, series(db, { origin_key: 'mihon:9:/a' }), 1, { source_url: '/a/1' }))
		);
		const p = await preview(await taken(bytes), false);
		expect(p.merge).toMatchObject({ here: 1, replace: { series: 1, removed: 0, back: 1 } });
		await opened(bytes, { ...OFF, replace: true });
		expect(reading(id)).toEqual([{ at: '/a/1', read: null }]);
		for (const k of Object.keys(before)) expect(hiddenRows()[k], k).toEqual(before[k]);
	});

	/**
	 * What only the part hidden here is from, as the file names it: a source not
	 * installed here, whose package came from a repository of its own.
	 */
	const EIGHT = 'Eightfold Shelfmark';
	const REPO = 'Eightfold Repository';
	const install = (db: Db, id: string, name: string, repo: number | null = null) => {
		db.prepare(
			`INSERT INTO engine_extensions (pkg, repo_id, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES (?, ?, ?, 'manga', 1, '1', '1', 'h', 1, 1)`
		).run(`made.up.${id}`, repo, name);
		db.prepare(`INSERT INTO engine_sources (id, pkg, name, lang) VALUES (?, ?, ?, 'en')`).run(
			id,
			`made.up.${id}`,
			name
		);
	};
	/** The hidden part is from source 8, which only the file has; the shown one from 9, installed here. */
	const keyOf = (x: Part, hide: Part) => `mihon:${x === hide ? 8 : 9}:/${x}`;

	/**
	 * The file holds both parts as one group or show, the [eight] one from source 8;
	 * here holds each as a series of its own, the [eight] one hidden unless [shown].
	 */
	const eightfold = async (as: 'book' | 'season', eight: Part, shown = false) => {
		const hide = eight;
		const bytes = await saved(
			other((db) => {
				db.prepare(
					`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://repo.made.up/eight', ?, 'f', 1)`
				).run(REPO);
				install(db, '8', EIGHT, 1);
				install(db, '9', 'Ninefold');
				// As a group is made: its books' one source name, and none for two.
				const id = series(db, {
					title: 'Both',
					kind: as === 'book' ? 'doujin' : 'anime',
					origin_key: as === 'book' ? null : keyOf('a', hide),
					source: as === 'book' ? '' : hide === 'a' ? EIGHT : 'Ninefold'
				});
				(['a', 'b'] as const).forEach((x, i) => {
					if (as === 'season')
						db.prepare(
							`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, ?, ?)`
						).run(id, i + 1, keyOf(x, hide));
					const e = entry(db, id, i + 1, {
						source_url: `/${x}/1`,
						season: as === 'season' ? i + 1 : null
					});
					if (as === 'book')
						db.prepare(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, ?)`).run(
							e,
							keyOf(x, hide)
						);
				});
			})
		);
		install(getDb(), '9', 'Ninefold');
		for (const x of ['a', 'b'] as const) {
			const secret = x === hide && !shown;
			const id = series(getDb(), {
				title: secret ? 'Secret series' : 'Open series',
				kind: as === 'book' ? 'doujin' : 'anime',
				origin_key: keyOf(x, hide),
				hidden: secret ? 1 : 0
			});
			entry(getDb(), id, 1, { source_url: `/${x}/1`, season: as === 'season' ? 1 : null });
		}
		return bytes;
	};
	const sourcesOf = (p: Awaited<ReturnType<typeof preview>>) => ({
		needs: p.needs.map((n) => [n.id, n.name]),
		from: p.from.sources,
		standing: p.rows.map((r) => r.standing),
		repositories: p.repositories
	});
	/** LEFT TO DO's repositories row, as a viewer is told it after the open. */
	const repositoriesLeft = (id: number, reveal: boolean) =>
		told.fileResult(importRow(id)!, reveal).entry.left.find((r) => r.what === 'repositories');
	const WORLDS = [
		{ as: 'book', hide: 'b' },
		{ as: 'book', hide: 'a' },
		{ as: 'season', hide: 'b' },
		// The show's own season: its key, its source's name and its place are the hidden part's.
		{ as: 'season', hide: 'a' }
	] as const;

	it.each(WORLDS)(
		'with reveal off, the hidden $as ($hide) names no source the file needs or comes from',
		async ({ as, hide }) => {
			const bytes = await eightfold(as, hide);
			const p = await preview(await taken(bytes), false);
			expect(sourcesOf(p)).toEqual({ needs: [], from: 1, standing: ['now'], repositories: [] });
			expect(JSON.stringify(p)).not.toContain(EIGHT);
			expect(JSON.stringify(p)).not.toContain(REPO);
			// A show is named by its own season's source, and that is the hidden part's here.
			expect(p.rows[0].source).toBe(as === 'book' ? '' : 'Ninefold');

			expect(sourcesOf(await preview(await taken(bytes), true))).toEqual({
				needs: [['8', EIGHT]],
				from: 2,
				standing: ['extension'],
				repositories: [REPO]
			});

			// After the open the library is asked, where the hidden part's chapters are its own.
			const id = await opened(bytes, OFF);
			const result = told.fileResult(importRow(id)!, false);
			expect(JSON.stringify(result)).not.toContain(EIGHT);
			expect(result.entry.left.find((r) => r.what === 'extensions')).toMatchObject({ done: true });
			expect(result.standing).toMatchObject({ now: 1, extension: 0 });
			// What only the hidden part came from is named nowhere, the repository included,
			// though the open added it: with nothing left to name, the row is not drawn.
			expect(JSON.stringify(result)).not.toContain(REPO);
			expect(repositoriesLeft(id, false)).toBeUndefined();
			expect(repositoriesLeft(id, true)).toEqual({
				what: 'repositories',
				done: true,
				names: [REPO]
			});
		}
	);

	it.each(WORLDS)(
		'opened with reveal on, the hidden $as ($hide)’s repository is still named to no viewer with reveal off',
		async ({ as, hide }) => {
			const id = await opened(await eightfold(as, hide), ON);
			expect(JSON.stringify(told.fileResult(importRow(id)!, false))).not.toContain(REPO);
			expect(repositoriesLeft(id, false)).toBeUndefined();
			expect(repositoriesLeft(id, true)).toMatchObject({ names: [REPO] });
		}
	);

	it.each(WORLDS)(
		'with nothing hidden, the $as ($hide) from source 8 names its repository before and after the open',
		async ({ as, hide }) => {
			const bytes = await eightfold(as, hide, true);
			expect(sourcesOf(await preview(await taken(bytes), false))).toMatchObject({
				needs: [['8', EIGHT]],
				repositories: [REPO]
			});
			// Here the open's series is the one it went to; the one the other part is here
			// is no series the open wrote, and its repository is still the file's to name.
			const id = await opened(bytes, OFF);
			expect(repositoriesLeft(id, false)).toEqual({
				what: 'repositories',
				done: true,
				names: [REPO]
			});
		}
	);

	it('with reveal off, what only series hidden here as a whole come from is named nowhere', async () => {
		const FEED = 'https://far.made.up/feed';
		const FAR = 'Faraway Stacks';
		const keys = ['mihon:8:/x', `opds:${FEED}#one`, 'mihon:9:/y'];
		const bytes = await saved(
			other((db) => {
				db.prepare(
					`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://repo.made.up/eight', ?, 'f', 1)`
				).run(REPO);
				install(db, '8', EIGHT, 1);
				install(db, '9', 'Ninefold');
				db.prepare(
					`INSERT INTO opds_servers (name, catalog, version, added_at) VALUES (?, ?, '1.2', 1)`
				).run(FAR, FEED);
				keys.forEach((k, i) =>
					entry(db, series(db, { title: `Theirs ${i}`, origin_key: k }), 1, {
						source_url: `/${i}/1`
					})
				);
			})
		);
		// Here the first two are series of their own, hidden; the third shows.
		install(getDb(), '9', 'Ninefold');
		keys.forEach((k, i) =>
			entry(
				getDb(),
				series(getDb(), { title: `Mine ${i}`, origin_key: k, hidden: i < 2 ? 1 : 0 }),
				1,
				{ source_url: `/${i}/1` }
			)
		);
		const lists = (p: Awaited<ReturnType<typeof preview>>) => ({
			needs: p.needs.map((n) => n.name),
			repositories: p.repositories,
			signIns: p.signIns.filter((s) => s.what === 'server').map((s) => s.name)
		});

		const p = await preview(await taken(bytes), false);
		expect(p.series).toBe(1);
		expect(lists(p)).toEqual({ needs: [], repositories: [], signIns: [] });
		for (const word of [EIGHT, REPO, FAR, 'far.made.up'])
			expect(JSON.stringify(p), word).not.toContain(word);
		expect(lists(await preview(await taken(bytes), true))).toEqual({
			needs: [EIGHT],
			repositories: [REPO],
			signIns: [FAR]
		});

		const id = await opened(bytes, OFF);
		const off = JSON.stringify(told.fileResult(importRow(id)!, false));
		for (const word of [REPO, FAR]) expect(off, word).not.toContain(word);
		const on = told.fileResult(importRow(id)!, true).entry.left;
		expect(on.find((r) => r.what === 'repositories')).toMatchObject({ names: [REPO] });
		expect(on.find((r) => r.what === 'server')).toMatchObject({ name: FAR });
	});

	it('with reveal off, a hidden book’s server is named nowhere', async () => {
		const FEED = 'https://far.made.up/feed';
		const FAR = 'Faraway Stacks';
		const book = `opds:${FEED}#one`;
		const bytes = await saved(
			other((db) => {
				db.prepare(
					`INSERT INTO opds_servers (name, catalog, version, added_at) VALUES (?, ?, '1.2', 1)`
				).run(FAR, FEED);
				const id = series(db, { title: 'Both', kind: 'doujin', origin_key: null });
				// The hidden book first: a group is told by the first of its books that names a place.
				[book, 'mihon:9:/a'].forEach((k, i) => {
					const e = entry(db, id, i + 1, { source_url: `/${i}/1` });
					db.prepare(`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, ?)`).run(e, k);
				});
			})
		);
		install(getDb(), '9', 'Ninefold');
		entry(getDb(), series(getDb(), { title: 'Open series', origin_key: 'mihon:9:/a' }), 1, {
			source_url: '/1/1'
		});
		entry(getDb(), series(getDb(), { title: 'Secret', origin_key: book, hidden: 1 }), 1, {
			source_url: '/0/1'
		});
		const places = (p: Awaited<ReturnType<typeof preview>>) => ({
			elsewhere: p.elsewhere.map((e) => [e.at, e.name]),
			servers: p.from.servers,
			signIns: p.signIns.filter((s) => s.what === 'server').map((s) => s.name),
			standing: p.rows.map((r) => r.standing)
		});

		const p = await preview(await taken(bytes), false);
		expect(places(p)).toEqual({ elsewhere: [], servers: 0, signIns: [], standing: ['now'] });
		expect(JSON.stringify(p)).not.toContain(FAR);
		expect(JSON.stringify(p)).not.toContain('far.made.up');

		expect(places(await preview(await taken(bytes), true))).toEqual({
			elsewhere: [['server', FAR]],
			servers: 1,
			signIns: [FAR],
			standing: ['files']
		});
	});
});

describe('a process killed with highlights’ pictures set aside', () => {
	/** Another process on the same data folder, which kills itself at a step. */
	const killedAt = (step: string, work: string) => {
		closeDb();
		const died = spawnSync(
			process.execPath,
			[
				'--experimental-strip-types',
				'--input-type=module',
				'-e',
				`const { cutAt, startOpen, undoOpen, unlock } = await import('./src/lib/server/library-file/open.ts');
				cutAt((at) => { if (at === ${JSON.stringify(step)}) { console.log('at ' + at); process.kill(process.pid, 'SIGKILL'); } });
				${work}
				await new Promise((r) => setTimeout(r, 20_000));`
			],
			{ encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } }
		);
		expect(died.signal, died.stderr).toBe('SIGKILL');
		expect(died.stdout).toContain(`at ${step}`);
	};
	const root = () => highlightsArea().root;
	/**
	 * Every picture a row names, with its bytes: null for one that isn't there. A
	 * clip's copy's subtitles with it, which `ready` put beside the sample's clip.
	 */
	const named = () =>
		Object.fromEntries(
			(
				getDb()
					.prepare(
						`SELECT copy_path AS p FROM highlights WHERE copy_path != '' UNION SELECT still_path FROM highlights WHERE still_path != ''`
					)
					.all() as { p: string }[]
			)
				.flatMap(({ p }) =>
					p === 'clips/3.mkv' ? [p, ...['en', 'ja', 'en.2'].map((t) => `clips/3.${t}.vtt`)] : [p]
				)
				.map((p) => [
					p,
					existsSync(join(root(), p)) ? readFileSync(join(root(), p)).toString('base64') : null
				])
		);
	const aside = () => filesUnder(root()).filter((f) => f.startsWith('.undo-'));
	const replace = (id: number) =>
		`await unlock(${id}, null); await startOpen(${id}, { how: { reveal: true, replace: true } });`;
	/** A library with a page's picture and a clip's, and a file that has neither. */
	const ready = async () => {
		here();
		withSidecars(root());
		sweepClips();
		const had = named();
		expect(Object.keys(had).map((p) => p.split('/')[0])).toEqual(
			expect.arrayContaining(['clips', 'pages', 'stills'])
		);
		expect(Object.keys(had)).toContain('clips/3.en.2.vtt');
		expect(Object.values(had)).not.toContain(null);
		return { had, file: await sampleFile((db) => db.exec(`DELETE FROM highlights`)) };
	};

	it('REPLACE cut off before its commit: every picture is back', async () => {
		const { had, file } = await ready();
		const before = everything(getDb(), OWN);
		const id = await taken(file);
		killedAt('committing', replace(id));
		// They had really been moved.
		expect(aside().length).toBeGreaterThan(2);
		expect(Object.values(named())).toContain(null);
		tidyOpens();
		expect(importRow(id)!.state).toBe('failed');
		expect(everything(getDb(), OWN)).toEqual(before);
		expect(named()).toEqual(had);
		expect(aside()).toEqual([]);
	});

	it.each([true, false])(
		'UNDO cut off after its commit: every picture is back (its copy still there: %s)',
		async (copy) => {
			const { had, file } = await ready();
			const id = await opened(file, { ...ON, replace: true });
			expect(named()).toEqual({});
			killedAt('undone', `await undoOpen(${id});`);
			expect(importRow(id)!.outcome.file?.undone).toBeGreaterThan(0);
			expect(Object.values(named())).toContain(null);
			expect(existsSync(undoPath(id))).toBe(true);
			if (!copy) removeDatabase(undoPath(id));
			tidyOpens();
			expect(named()).toEqual(had);
			expect(aside()).toEqual([]);
		}
	);

	it('the next open gives them back before it copies the library, so its UNDO has them', async () => {
		const { had, file } = await ready();
		killedAt('committing', replace(await taken(file)));
		const id = await opened(file, { ...ON, replace: true });
		expect(await undoOpen(id)).toEqual({ undone: true });
		expect(named()).toEqual(had);
	});

	it('one that stands loses them after its week', async () => {
		const { file } = await ready();
		const id = await opened(file, { ...ON, replace: true });
		expect(aside().length).toBeGreaterThan(2);
		tidyOpens(importRow(id)!.finishedAt! + UNDO_MS);
		expect(filesUnder(root())).toEqual([]);
	});
});
