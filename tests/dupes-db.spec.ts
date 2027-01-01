import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Finding a pair makes every page's thumbnail with sharp: a run starts from an
// empty covers folder (tests/vitest.global-setup.ts), not the live one, so it
// does the work. Whichever case first calls findDuplicates pays for all of it
// ('finds the pair again from the hashes' in file order, another under -t), so
// the room is the file's, not one case's. That first call took 1.9 to 2.2 s in
// whole runs at two and four workers and 3.1 s at six, past half the default
// 5 s, and one loaded gate ran even this 30 s out (doc/TESTING.md, "Unit
// flakes under load").
vi.setConfig({ testTimeout: 30_000 });

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.TRASH_DIR = mkdtempSync(join(tmpdir(), 'tsundoku-dupes-trash-'));

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const dupes = await import('$lib/server/dupes');
const { writeSeries } = await import('$lib/server/import/write');
const { pairKey } = await import('$lib/library/dupes');
// Reveal is a value only the server makes (prefs.ts), never a bare '1'.
const { revealValue } = await import('$lib/server/prefs');
const seriesScreen = await import('../src/routes/series/[id]/+page.server');

const db = getDb();
seedSample(db, Date.UTC(2026, 8, 24));
const ONE = 'Rakugaki Collection Vol. 3';
const TWO = 'Rakugaki Collection Vol. 3 [Digital]';
const seriesOf = (t: string) =>
	(db.prepare(`SELECT id FROM series WHERE title = ?`).get(t) as { id: number } | undefined)?.id;
const entryOf = (t: string) =>
	(
		db
			.prepare(`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?`)
			.get(t) as { id: number }
	).id;
const key = () => pairKey(entryOf(ONE), entryOf(TWO));

describe('finding duplicate books', () => {
	it('keeps a hidden pair hidden while reveal is off, and offers it with reveal on', () => {
		expect(dupes.reviewQueue(false)).toEqual([]);
		const [p] = dupes.reviewQueue(true);
		expect(p.kind).toBe('dup');
		expect(p.conf).toBe('likely');
		expect([p.a.title, p.b.title].sort()).toEqual([ONE, TWO]);
		// Same pages; [Digital]'s are larger, so it's the pick.
		expect(p.pick).toMatchObject({ rule: 2 });
		expect(p[p.pick!.keep].title).toBe(TWO);
	});

	it('finds the pair again from the hashes, and never a blank cover', async () => {
		db.prepare(`DELETE FROM dupe_pairs`).run();
		const r = await dupes.findDuplicates({ now: Date.UTC(2026, 8, 24) });
		expect(r.pairs).toBeGreaterThanOrEqual(1);
		expect(dupes.reviewQueue(true).map((p) => p.key)).toContain(key());
	});

	it('hashes again a page stored as one that would not read, and finds the pair', async () => {
		const ids = [entryOf(ONE), entryOf(TWO)];
		const stored = () =>
			db
				.prepare(
					`SELECT entry_id, page, hash FROM page_hashes WHERE entry_id IN (?, ?) ORDER BY 1, 2`
				)
				.all(...ids) as { hash: string }[];
		const before = stored();
		expect(before.length).toBeGreaterThan(0);
		// What a web library that tried FOLD AS LANGUAGES holds, from when its
		// sharp could not hash.
		db.prepare(`UPDATE page_hashes SET hash = '' WHERE entry_id IN (?, ?)`).run(...ids);
		db.prepare(`DELETE FROM dupe_pairs`).run();
		await dupes.findDuplicates({ now: Date.UTC(2026, 8, 24) });
		expect(dupes.reviewQueue(true).map((p) => p.key)).toContain(key());
		expect(stored().length).toBe(before.length);
		expect(stored().every((r) => /^[0-9a-f]{16}$/.test(r.hash))).toBe(true);
	});
});

describe('deciding', () => {
	beforeEach(() => db.prepare(`DELETE FROM dupe_decisions`).run());

	it('waits with a decision, so UNDO only forgets it', async () => {
		const at = Date.UTC(2026, 8, 25);
		await dupes.decide(key(), 'keep', entryOf(TWO), true, at);
		expect(dupes.reviewQueue(true).map((p) => p.key)).not.toContain(key());
		expect(dupes.undoDecision(key(), at)).toBe(true);
		expect(dupes.reviewQueue(true).map((p) => p.key)).toContain(key());
		expect(seriesOf(ONE)).toBeDefined();
	});

	it('UNDO takes back only the decision its answer named: decided again since, it is refused and the newer one waits', async () => {
		const { RELINKED, SeasonUndoRefused } = await import('$lib/server/season-links');
		const T1 = Date.UTC(2026, 8, 25);
		const T2 = T1 + 1;
		const at = () =>
			(db.prepare(`SELECT at FROM dupe_decisions WHERE pair = ?`).get(key()) as { at: number })?.at;
		await dupes.decide(key(), 'keep', entryOf(TWO), true, T1);
		// Another tab's UNDO, then a decision of the same pair: the same key, a new moment.
		expect(dupes.undoDecision(key(), T1)).toBe(true);
		await dupes.decide(key(), 'both', null, true, T2);
		// The first tab's band still names the first.
		expect(() => dupes.undoDecision(key(), T1)).toThrow(SeasonUndoRefused);
		expect(() => dupes.undoDecision(key(), T1)).toThrow(RELINKED);
		expect(at()).toBe(T2);
		expect(dupes.reviewQueue(true).map((p) => p.key)).not.toContain(key());
		// Its own band takes it back, and a second press finds nothing.
		expect(dupes.undoDecision(key(), T2)).toBe(true);
		expect(dupes.undoDecision(key(), T2)).toBe(false);
		expect(at()).toBeUndefined();
	});

	it('through /api/dupes: an UNDO that names no decision (no `at`, or not a whole number) is refused and the decision waits; its own `at` takes it back', async () => {
		const { RELINKED } = await import('$lib/server/season-links');
		const { POST } = await import('../src/routes/api/dupes/+server');
		const api = async (body: object) => {
			try {
				const r = await POST({
					request: new Request('http://x/api/dupes', {
						method: 'POST',
						body: JSON.stringify(body)
					}),
					cookies: { get: (n: string) => (n === 'tsundoku_reveal' ? revealValue('1') : '1') }
				} as never);
				return { status: r.status, body: (await r.json()) as Record<string, unknown> };
			} catch (e) {
				const x = e as { status: number; body: { message: string } };
				if (typeof x?.status !== 'number') throw e;
				return { status: x.status, body: { message: x.body.message } };
			}
		};
		const waiting = () =>
			db.prepare(`SELECT decision, at FROM dupe_decisions WHERE pair = ?`).get(key()) as
				{ decision: string; at: number } | undefined;
		// Decided through the route, so `at` is the route's own moment.
		const decided = await api({ pair: key(), decision: 'keep', keep: entryOf(TWO) });
		expect(decided.status).toBe(200);
		const at = decided.body.at as number;
		expect(Number.isSafeInteger(at)).toBe(true);
		expect(waiting()).toEqual({ decision: 'keep', at });
		for (const none of [{ undo: key() }, { undo: key(), at: 'x' }, { undo: key(), at: at + 0.5 }])
			expect(await api(none)).toEqual({ status: 409, body: { message: RELINKED } });
		expect(waiting()).toEqual({ decision: 'keep', at });
		expect(dupes.reviewQueue(true).map((p) => p.key)).not.toContain(key());
		expect(await api({ undo: key(), at })).toEqual({ status: 200, body: { undone: true } });
		expect(waiting()).toBeUndefined();
		expect(dupes.reviewQueue(true).map((p) => p.key)).toContain(key());
		// Nothing of the pair on record: nothing to take back, a 200 that says so.
		expect(await api({ undo: key() })).toEqual({ status: 200, body: { undone: false } });
	});

	it('KEEP BOTH is remembered: found again, the pair stays settled', async () => {
		await dupes.decide(key(), 'both', null, true);
		await dupes.applyPending();
		await dupes.findDuplicates();
		expect(dupes.reviewQueue(true).map((p) => p.key)).not.toContain(key());
		db.prepare(`DELETE FROM dupe_decisions`).run();
		await dupes.findDuplicates();
	});

	// KEEP BOTH on the series screen carries out the decisions waiting from
	// before first, as every decision does, and must not drop what `decide`
	// answered of them. A 409 would be false -- this KEEP BOTH is
	// recorded -- so the answer is a success that names the refusal.
	it('the series screen’s KEEP BOTH is recorded and says an earlier decision was refused', async () => {
		// Two series of several entries each: a FOLD of one entry of each is
		// refused (only a single book folds).
		const many = db
			.prepare(
				`SELECT series_id AS id, MIN(id) AS entry FROM entries
				 WHERE series_id NOT IN (?, ?)
				 GROUP BY series_id HAVING COUNT(*) > 1 ORDER BY series_id LIMIT 2`
			)
			.all(seriesOf(ONE), seriesOf(TWO)) as { id: number; entry: number }[];
		expect(many).toHaveLength(2);
		const [ea, eb] = [many[0].entry, many[1].entry].sort((x, y) => x - y);
		const earlier = `${ea},${eb}`;
		db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, 1)`).run(
			ea,
			eb,
			JSON.stringify({ rows: [{ a: 1, b: 1 }], sizes: { [ea]: [0, 0], [eb]: [0, 0] } })
		);
		db.prepare(
			`INSERT INTO dupe_decisions (pair, decision, keep, at) VALUES (?, 'fold', NULL, 1)`
		).run(earlier);
		try {
			const body = new FormData();
			body.append('pair', key());
			const answer = (await (
				seriesScreen.actions.keepBoth as unknown as (e: unknown) => Promise<unknown>
			)({
				request: new Request('http://localhost/', { method: 'POST', body }),
				params: { id: String(seriesOf(ONE)) },
				url: new URL(`http://localhost/series/${seriesOf(ONE)}`),
				cookies: { get: (n: string) => (n === 'tsundoku_reveal' ? revealValue('1') : '1') }
			})) as { ok?: boolean; refused?: { pair: string; decision: string }[]; failed?: [] };
			expect(answer).toMatchObject({ ok: true, failed: [] });
			expect(answer.refused?.map((r) => [r.pair, r.decision])).toEqual([[earlier, 'fold']]);
			// The KEEP BOTH itself is recorded, and the refused FOLD is dropped.
			expect(
				db.prepare(`SELECT decision FROM dupe_decisions WHERE pair = ?`).pluck().get(key())
			).toBe('both');
			expect(
				db.prepare(`SELECT 1 FROM dupe_decisions WHERE pair = ?`).get(earlier)
			).toBeUndefined();
			// A second KEEP BOTH is a settled pair: the 409 it always was.
			const again = new FormData();
			again.append('pair', key());
			const second = (await (
				seriesScreen.actions.keepBoth as unknown as (e: unknown) => Promise<unknown>
			)({
				request: new Request('http://localhost/', { method: 'POST', body: again }),
				params: { id: String(seriesOf(ONE)) },
				url: new URL(`http://localhost/series/${seriesOf(ONE)}`),
				cookies: { get: (n: string) => (n === 'tsundoku_reveal' ? revealValue('1') : '1') }
			})) as { status?: number };
			expect(second.status).toBe(409);
		} finally {
			db.prepare(`DELETE FROM dupe_pairs WHERE a = ? AND b = ?`).run(ea, eb);
		}
	});

	it('KEEP carries over what the other had, then trashes it', async () => {
		const shelf = Number(
			db.prepare(`INSERT INTO collections (name) VALUES ('Weekend') RETURNING id`).pluck().get()
		);
		db.prepare(`INSERT INTO collection_series (collection_id, series_id) VALUES (?, ?)`).run(
			shelf,
			seriesOf(TWO)
		);
		const keep = entryOf(ONE);
		await dupes.decide(key(), 'keep', keep, true);
		expect(await dupes.applyPending()).toEqual({ applied: 1, refused: [], failed: [] });
		expect(seriesOf(TWO)).toBeUndefined();
		const s = db
			.prepare(`SELECT rating, favourite FROM series WHERE id = ?`)
			.get(seriesOf(ONE)) as { rating: number; favourite: number };
		expect(s).toEqual({ rating: 8, favourite: 1 });
		const e = db.prepare(`SELECT read_at FROM entries WHERE id = ?`).get(keep) as {
			read_at: number | null;
		};
		expect(e.read_at).not.toBeNull();
		expect(
			db
				.prepare(`SELECT 1 FROM collection_series WHERE collection_id = ? AND series_id = ?`)
				.get(shelf, seriesOf(ONE))
		).toBeTruthy();
		// Burying it (tombstones) is the delete's own, tested in delete-db.spec.ts: the
		// seed's books have no source to bury.
	});
});

/**
 * Our own hash of a book's first page, which pairs books Hentoid never hashed
 * (doc/DUPLICATE-BOOKS.md, "Finding"). Made-up pages, drawn here.
 */
describe('books with no hash of Hentoid’s', () => {
	const dir = mkdtempSync(join(tmpdir(), 'tsundoku-dupes-books-'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));
	const root = Number(
		db.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Books', ?, 0)`).run(dir)
			.lastInsertRowid
	);
	/** A drawn page, its own for each seed. */
	const page = (seed: number, width: number) => {
		const at = (n: number) => (seed * 37 + n * 53) % 100;
		return sharp(
			Buffer.from(
				`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140" width="${width}" height="${width * 1.4}">
				<rect width="100" height="140" fill="hsl(${at(1) * 3} 40% 70%)"/>
				${[1, 2, 3, 4, 5, 6].map((n) => `<circle cx="${at(n)}" cy="${at(n + 7) * 1.4}" r="${10 + (at(n + 3) % 20)}" fill="hsl(0 0% ${at(n * 5)}%)"/>`).join('')}
				</svg>`
			)
		)
			.jpeg({ quality: width > 400 ? 90 : 60 })
			.toBuffer();
	};
	/** A book of the pages of these seeds, at this width; its first page's hash as asked. */
	const book = async (
		title: string,
		seeds: number[],
		width: number,
		o: { path?: string; hidden?: number; phash?: string; kind?: string } = {}
	) => {
		const path = join(dir, title);
		mkdirSync(path, { recursive: true });
		for (const [i, seed] of seeds.entries())
			writeFileSync(join(path, `${i + 1}.jpg`), await page(seed, width));
		const series = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, path, added_at, hidden, public) VALUES (?, ?, ?, ?, 1, ?, 1)`
				)
				.run(root, title, o.kind ?? 'doujin', o.path ?? path, o.hidden ?? 0).lastInsertRowid
		);
		return Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, page_count, available, cover_phash)
					VALUES (?, 1, 'One', 1, ?, 1, ?)`
				)
				.run(series, seeds.length, o.phash ?? null).lastInsertRowid
		);
	};
	const cover = (id: number) =>
		db.prepare(`SELECT hash FROM page_hashes WHERE entry_id = ? AND page = 0`).pluck().get(id) as
			string | undefined;
	const titles = (reveal = false) =>
		dupes
			.reviewQueue(reveal)
			.filter((p) => p.a.hidden === p.b.hidden)
			.map((p) => [p.a.title, p.b.title].sort().join(' + '));
	beforeEach(() => {
		db.prepare(`DELETE FROM series WHERE root_id = ?`).run(root);
		db.prepare(`DELETE FROM dupe_pairs`).run();
		db.prepare(`DELETE FROM dupe_decisions`).run();
	});

	it('one is paired with Hentoid’s copy and with another like it, and each pair once', async () => {
		const a = await book('Paper Comet', [1, 2, 3, 4], 700, { phash: '5a3c96e1c3a50f70' });
		const b = await book('Paper Comet [local]', [1, 2, 3, 4], 320);
		const c = await book('Paper Comet (again)', [1, 2, 3, 4], 500, { phash: '5a3c96e1c3a50f71' });
		await dupes.findDuplicates();
		expect(titles().sort()).toEqual([
			'Paper Comet (again) + Paper Comet [local]',
			'Paper Comet + Paper Comet (again)',
			'Paper Comet + Paper Comet [local]'
		]);
		// Our hash is never put where Hentoid's goes.
		expect(
			db
				.prepare(`SELECT cover_phash FROM entries WHERE id IN (?, ?, ?) ORDER BY id`)
				.pluck()
				.all(a, b, c)
		).toEqual(['5a3c96e1c3a50f70', null, '5a3c96e1c3a50f71']);
		// Found both ways: Hentoid's distance is the one kept.
		expect(db.prepare(`SELECT bits FROM dupe_pairs WHERE a = ? AND b = ?`).pluck().get(a, c)).toBe(
			1
		);
	});

	it('covers alike over different pages are never offered as one book', async () => {
		const a = await book('Template One', [5, 11, 12, 13, 14], 600);
		const b = await book('Template Two', [5, 21, 22, 23, 24], 400);
		const r = await dupes.findDuplicates();
		expect(
			db.prepare(`SELECT COUNT(*) FROM dupe_pairs WHERE a = ? AND b = ?`).pluck().get(a, b)
		).toBe(1);
		expect(r.pairs).toBeGreaterThanOrEqual(1);
		expect(titles()).toEqual([]);
	});

	it('a pair already answered doesn’t come back because this finds it too', async () => {
		const a = await book('Answered', [1, 2, 3], 700);
		const b = await book('Answered [local]', [1, 2, 3], 320);
		db.prepare(
			`INSERT INTO dupe_decisions (pair, decision, at, applied_at) VALUES (?, 'both', 1, 1)`
		).run(pairKey(a, b));
		await dupes.findDuplicates();
		expect(db.prepare(`SELECT COUNT(*) FROM dupe_pairs WHERE a = ?`).pluck().get(a)).toBe(0);
		expect(titles()).toEqual([]);
	});

	it('a hidden copy is hashed, and its pair is said with reveal on alone', async () => {
		await book('Veiled', [1, 2, 3], 700, { hidden: 1 });
		await book('Veiled [local]', [1, 2, 3], 320);
		await dupes.findDuplicates();
		expect(dupes.reviewQueue(false)).toEqual([]);
		expect(dupes.reviewQueue(true).map((p) => [p.a.title, p.b.title].sort().join(' + '))).toContain(
			'Veiled + Veiled [local]'
		);
	});

	it('a pass hashes so many, says what is left, and the next goes on past one that won’t draw', async () => {
		const ids = [
			await book('B1', [31], 320),
			await book('B2', [32], 320),
			await book('B3', [33], 320),
			await book('B4', [34], 320)
		];
		writeFileSync(join(dir, 'B2', '1.jpg'), 'not a picture');
		const done = () => ids.map((id) => cover(id) !== undefined);
		const said: string[] = [];
		const pass = () => dupes.findDuplicates({ covers: 2, log: (l) => said.push(l) });
		await pass();
		// Two tried, from wherever the pass before stopped, and B2 may be one of them.
		const first = done().filter(Boolean).length;
		expect([1, 2]).toContain(first);
		expect(said).toContain(`dupes: ${4 - first} covers not hashed yet`);
		await pass();
		// The other two: not B2 again, which would take a turn from the rest at every pass.
		expect(done()).toEqual([true, false, true, true]);
		writeFileSync(join(dir, 'B2', '1.jpg'), await page(32, 320));
		said.length = 0;
		await pass();
		expect(done()).toEqual([true, true, true, true]);
		expect(said.filter((l) => l.includes('not hashed yet'))).toEqual([]);
	});

	it('hashes no book of cloud storage, no file that isn’t here, and nothing but books', async () => {
		const here = await book('Here', [41], 320);
		const cloud = await book('Cloud', [41], 320, { path: '/cloud/drive/Cloud' });
		const gone = await book('Gone', [41], 320);
		const manga = await book('Chapters', [41], 320, { kind: 'manga' });
		db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(gone);
		const said: string[] = [];
		await dupes.findDuplicates({ log: (l) => said.push(l) });
		expect([here, cloud, gone, manga].map((id) => cover(id) !== undefined)).toEqual([
			true,
			false,
			false,
			false
		]);
		// Nor counted as still to do: they never will be.
		expect(said.filter((l) => l.includes('not hashed yet'))).toEqual([]);
	});

	it('a file written over loses its pages’ hashes, and one imported as it was keeps them', async () => {
		const write = (file: string, bytes: number) =>
			writeSeries(
				{
					originKey: 'hentoid:made-up:/g/1/',
					source: 'hentoid',
					title: 'Rewritten',
					kind: 'doujin',
					rating: 0,
					favourite: false,
					hidden: false,
					shelves: [],
					tags: [],
					description: '',
					status: '',
					direction: null,
					addedAt: 1,
					sourceUrl: '',
					path: dir,
					entries: [
						{
							position: 1,
							label: 'One',
							title: '',
							sourceUrl: '/g/1/',
							available: true,
							file,
							bytes,
							pageCount: 2,
							addedAt: 1,
							readAt: null,
							lastPosition: null,
							lastOpenedAt: null,
							history: null
						}
					]
				},
				{ rootId: root, jobId: null, now: 1 },
				db
			);
		write('a', 100);
		const id = entryOf('Rewritten');
		const keep = () =>
			db
				.prepare(`INSERT OR REPLACE INTO page_hashes (entry_id, page, hash) VALUES (?, 0, ?)`)
				.run(id, '5a3c96e1c3a50f70');
		keep();
		write('a', 100);
		expect(cover(id)).toBe('5a3c96e1c3a50f70');
		write('a', 120);
		expect(cover(id)).toBeUndefined();
		keep();
		write('b', 120);
		expect(cover(id)).toBeUndefined();
	});
});
