/**
 * The hidden rule of a library file (doc/LIBRARY-FILE.md, "The hidden rule"):
 * written with reveal off, it holds no hidden series and nothing that exists
 * only because of one, and is the file the same library would write if it had
 * never had them. And what is in no file at all: every secret this install
 * knows.
 */
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.DATABASE_PATH = ':memory:';
process.env.TSUNDOKU_TOKEN = 'plant-tsundoku-token-1111';
process.env.ENGINE_TOKEN = 'plant-engine-token-2222';
process.env.TMDB_API_KEY = 'plant-tmdb-v3-key-7777';

const { climb, closeDb, getDb } = await import('$lib/server/db');
const { highlightsArea } = await import('$lib/server/data-dirs');
const { browseSources } = await import('$lib/server/engine/browse');
const { installedView, pluginsShown } = await import('$lib/server/engine/manage');
const { forgetSourceUse } = await import('$lib/server/library-sources');
const { pluginView } = await import('$lib/server/novels/plugins');
const { favouritePeople } = await import('$lib/server/people');
const { knownSecrets, rememberSecret } = await import('$lib/server/secrets');
const { goesIn } = await import('$lib/server/library-file/rule');
const { saveLibrary, libraryItems, whatGoesIn } = await import('$lib/server/library-file/write');
const { fillLibrary } = await import('$lib/server/library-file/fill');
const { rootsUnder } = await import('$lib/server/library-file/roots');
const { IDS, NEVER, PLANTED, sampleLibrary, T0 } = await import('$lib/server/library-file/sample');
const { fromBlob, openContainer } = await import('$lib/library-file/container');
const { holdsCollector, viewOf } = await import('$lib/library-file/holds');
const { openLibraryFile } = await import('$lib/library-file/read');
const { unpack } = await import('$lib/library-file/pieces');

type Db = ReturnType<typeof getDb>;
type Mode = 'shown' | 'all';
type Values = Record<string, unknown>;

const dir = mkdtempSync(join(tmpdir(), 'library-file-hidden-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const area = highlightsArea({ HIGHLIGHTS_DIR: dir });
const covers = (process.env.COVER_PICTURES_DIR = join(dir, 'cover-pictures'));
const by = { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 } as const;
const options = (mode: Mode) => ({ mode, pictures: true, area, by });

async function save(db: Db, mode: Mode): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await new Response(saveLibrary(db, options(mode))).arrayBuffer());
}
/** Everything in the file as one text, joined across its blocks and pieces, and the file itself. */
async function everything(file: Uint8Array<ArrayBuffer>): Promise<string> {
	const container = await openContainer(fromBlob(new Blob([file])));
	let text = '';
	for await (const i of unpack(container.blocks()))
		text += 'line' in i ? `${i.line}\n` : Buffer.from(i.bytes).toString('latin1');
	return `${text}\n${Buffer.from(file).toString('latin1')}`;
}
async function records(file: Uint8Array<ArrayBuffer>) {
	const out: { t: string; v: Values }[] = [];
	const { counts } = await (
		await openLibraryFile(fromBlob(new Blob([file])))
	).checked((i) => void ('t' in i && out.push({ t: i.t, v: i.v })));
	const of = (t: string) => out.filter((r) => r.t === t).map((r) => r.v);
	return { all: out, of, counts };
}
const fresh = (hidden: boolean): Db => {
	closeDb();
	forgetSourceUse();
	const db = getDb();
	sampleLibrary(db, { hidden, area: dir, covers });
	return db;
};

let db: Db;
beforeEach(() => {
	db = fresh(true);
});

describe('with reveal off', () => {
	it('holds none of what was planted, where the file with everything in holds all of it', async () => {
		const [shown, all] = [
			await everything(await save(db, 'shown')),
			await everything(await save(db, 'all'))
		];
		for (const [what, text] of Object.entries(PLANTED)) {
			// The proof that the search can find it.
			expect(all, `${what} in the file with everything in`).toContain(text);
			expect(shown, `${what} with reveal off`).not.toContain(text);
		}
		expect(shown.toLowerCase()).not.toContain('qzv');
		expect(shown).not.toContain('"hidden"');
		expect(shown).toContain('Harbour of Glass');
	});

	it('is the file the same library writes when it never had them, byte for byte', async () => {
		const had = await save(db, 'shown');
		const items = [];
		for await (const i of libraryItems(db, options('shown'))) if ('line' in i) items.push(i.line);
		const never = fresh(false);
		const wants = [];
		for await (const i of libraryItems(never, options('shown')))
			if ('line' in i) wants.push(i.line);
		// The lines first: a difference between them is one a person can read.
		expect(items).toEqual(wants);
		const clean = await save(never, 'shown');
		expect(Buffer.compare(had, clean)).toBe(0);
		expect((await records(had)).counts).toMatchObject({ series: 9, hidden: 0, browsed: 1 });
	});

	it('a Work’s cover taken from a hidden part is in no file saved with reveal off', async () => {
		const work = db.prepare(`SELECT id FROM works WHERE name = 'The Sea Books'`).pluck().get();
		const inside = db
			.prepare(
				`SELECT ws.series_id FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = ? AND s.title LIKE 'Qzv%'`
			)
			.pluck()
			.get(work);
		expect(inside).toBeDefined();
		const before = await save(db, 'shown');
		const covered = (file: Awaited<ReturnType<typeof records>>) =>
			file.of('work').find((w) => w.name === 'The Sea Books');
		expect(covered(await records(before))).toMatchObject({ coverPicture: true });
		db.prepare(`UPDATE works SET cover_part = ?, cover_from = 'part:Qzvplant' WHERE id = ?`).run(
			inside,
			work
		);
		const shown = await save(db, 'shown');
		expect(await everything(shown)).not.toContain('Qzvplant');
		expect(covered(await records(shown))).toMatchObject({
			coverPicture: false,
			coverPart: null,
			coverSetAt: null
		});
		expect(whatGoesIn(db, 'shown').pictures.covers).toBe(2);
		const all = covered(await records(await save(db, 'all')));
		expect(all).toMatchObject({ coverPicture: true, coverPart: expect.any(Number) });
	});

	it('and one that came in a file is hidden again: in its preview, and in the library it fills', async () => {
		const work = `SELECT id FROM works WHERE name = 'The Sea Books'`;
		const size = async (part: boolean) => {
			db.prepare(
				`UPDATE works SET cover_part = ${part ? `(SELECT s.id FROM work_series ws JOIN series s ON s.id = ws.series_id WHERE ws.work_id = works.id AND s.title LIKE 'Qzv%')` : 'NULL'} WHERE id = (${work})`
			).run();
			const file = await openLibraryFile(fromBlob(new Blob([await save(db, 'all')])));
			const seen = holdsCollector();
			const holds = seen.done(await file.checked(seen.each));
			return { file, shown: viewOf(holds, false).covers, all: viewOf(holds, true).covers };
		};
		const own = await size(false);
		const part = await size(true);
		expect(part.all).toBe(own.all);
		expect(part.shown).toBeLessThan(own.shown);

		const there = new Database(':memory:');
		there.pragma('foreign_keys = ON');
		climb(there);
		await fillLibrary(there, part.file, {
			rootFor: rootsUnder('/made-up'),
			pictures: () => ({ write: () => {}, end: () => '', abort: () => {} })
		});
		expect(
			there
				.prepare(
					`SELECT s.hidden, s.title LIKE 'Qzv%' AS planted FROM works w JOIN series s ON s.id = w.cover_part WHERE w.name = 'The Sea Books' AND w.cover_picture != ''`
				)
				.all()
		).toEqual([{ hidden: 1, planted: 1 }]);
		there.close();
	});

	it('counts what it wrote, as the screen before it says', async () => {
		for (const mode of ['shown', 'all'] as const) {
			const { counts } = await records(await save(db, mode));
			const holds = whatGoesIn(db, mode);
			expect(holds).toMatchObject({
				series: counts.series,
				hidden: counts.hidden,
				readings: counts.events,
				shelves: counts.shelves,
				highlights: counts.highlights
			});
			expect(holds.pictures.pages + 2 * holds.pictures.clips + holds.pictures.covers).toBe(
				counts.pictures
			);
			// A hidden series' two, one of them the shown one's as well.
			expect(holds.pictures.covers).toBe(mode === 'all' ? 5 : 3);
		}
		expect(whatGoesIn(db, 'shown').hidden).toBe(0);
		expect(whatGoesIn(db, 'all').hidden).toBeGreaterThan(0);
	});

	it('lists the sources, extensions, plugins and people the screens list', async () => {
		const { of } = await records(await save(db, 'shown'));
		const names = (t: string, k: string) =>
			of(t)
				.map((v) => String(v[k]))
				.sort();
		const sources = browseSources(false).map((s) => s.id);
		expect(names('source', 'id')).toEqual(
			expect.arrayContaining(sources.filter((id) => !id.startsWith('ln:')))
		);
		expect(names('source', 'id').filter((id) => !sources.includes(id))).toEqual([]);
		const view = installedView(false);
		expect(names('extension', 'pkg')).toEqual(
			[...view.needsHand, ...view.updates, ...view.current].map((e) => e.pkg).sort()
		);
		const plugins = pluginsShown(pluginView(false), false);
		expect(names('plugin', 'id')).toEqual(
			[...plugins.needsHand, ...plugins.updates, ...plugins.current].map((p) => p.id).sort()
		);
		expect(names('person', 'value')).toEqual(
			favouritePeople(false)
				.map((p) => p.value)
				.sort()
		);
		expect(names('plugin-repository', 'name')).toEqual(['Plugins']);
		expect(names('repository', 'name')).toEqual(['Repository One', 'Repository Two']);
	});

	it('asks a source’s series as the app does, for every share of them hidden', () => {
		const rule = goesIn('shown');
		const all = db
			.prepare(
				`SELECT id FROM series WHERE origin_key LIKE 'mihon:%' OR origin_key LIKE 'lnreader:%' OR origin_key LIKE 'aniyomi:%'`
			)
			.pluck()
			.all() as number[];
		const root = db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).pluck().get();
		for (let i = 0; i < 4; i++)
			db.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, 'x', 'manga', 0, ?)`
			).run(root, `mihon:660101:/${i}`);
		const ids = [
			...all,
			...(db.prepare(`SELECT id FROM series WHERE title = 'x'`).pluck().all() as number[])
		];
		// Counted at a season's source and at a grouped book's too, as well as the series' own.
		const [a, b] = ids;
		db.prepare(
			`INSERT INTO series_season_facts (series_id, season, origin_key) VALUES (?, 7, 'mihon:660104:/season')`
		).run(a);
		const book = db.prepare(`SELECT id FROM entries WHERE series_id = ? LIMIT 1`).pluck();
		db.prepare(
			`INSERT INTO entry_origins (entry_id, origin_key) VALUES (?, 'mihon:660102:/book')`
		).run(book.get(b));
		db.prepare(`DELETE FROM settings WHERE key = 'source.hidden:660104'`).run();
		let hiddenSeen = 0;
		for (let n = 0; n <= ids.length; n++) {
			db.prepare(
				`UPDATE series SET hidden = id IN (SELECT value FROM json_each(?)) WHERE id IN (SELECT value FROM json_each(?))`
			).run(JSON.stringify(ids.slice(0, n)), JSON.stringify(ids));
			forgetSourceUse();
			const listed = new Set(browseSources(false).map((s) => s.id));
			const named = rule.sources(db);
			for (const s of browseSources(true)) {
				expect(named(s.id, true), `${s.id} with ${n} hidden`).toBe(listed.has(s.id));
				if (!listed.has(s.id)) hiddenSeen++;
			}
		}
		expect(hiddenSeen).toBeGreaterThan(3);
	});

	it('counts a series hidden a moment before the save, whatever answer is kept', async () => {
		// EXTENSIONS was just open: the app's own answer is kept for a minute.
		expect(browseSources(false).some((s) => s.id === '660101')).toBe(true);
		db.prepare(`UPDATE series SET hidden = 1 WHERE title = 'Harbour of Glass'`).run();
		const { of } = await records(await save(db, 'shown'));
		expect(of('source').map((s) => s.id)).not.toContain('660101');
		expect(of('extension').map((s) => s.pkg)).not.toContain('made.up.comics');
		// The Work had two parts that showed; one of them can't be a Work.
		expect(of('work')).toEqual([]);
		expect(of('shelf').map((s) => s.name)).toEqual(['Nothing yet']);
		expect(of('person').map((s) => s.value)).toEqual(['fox press']);
	});

	it('keeps a Work’s parts numbered without the gap', async () => {
		const { of } = await records(await save(db, 'shown'));
		const titles = of('series').map((s) => s.title);
		const [work] = of('work');
		expect((work.series as number[]).map((n) => titles[n - 1])).toEqual([
			'Salt Road',
			'Harbour of Glass'
		]);
	});

	it('leaves a browsing record out when HISTORY lists none of it', async () => {
		const browsed = async (mode: Mode) =>
			(await records(await save(db, mode)))
				.of('series')
				.filter((s) => s.browsed)
				.map((s) => s.title);
		expect(await browsed('shown')).toEqual(['Passing By']);
		const id = db.prepare(`SELECT id FROM series WHERE title = 'Passing By'`).pluck().get();
		// Its source kept off HISTORY.
		db.prepare(`UPDATE series SET origin_key = 'mihon:660188:/p' WHERE id = ?`).run(id);
		db.prepare(`INSERT INTO settings (key, value) VALUES ('source.off-history:660188', '1')`).run();
		expect(await browsed('shown')).toEqual([]);
		expect(await browsed('all')).toContain('Passing By');
		db.prepare(`DELETE FROM settings WHERE key = 'source.off-history:660188'`).run();
		expect(await browsed('shown')).toEqual(['Passing By']);
		// Its one row in HISTORY removed.
		db.prepare(`INSERT INTO history_removed (series_id, day) VALUES (?, '2026-03-02')`).run(id);
		expect(await browsed('shown')).toEqual([]);
		expect(await browsed('all')).toContain('Passing By');
	});
});

describe('while other requests run', () => {
	/** Takes the save item by item, and does `then` right after the line that matches. */
	async function during(mode: Mode, at: RegExp, then: () => void) {
		const lines: string[] = [];
		let done = false;
		for await (const i of libraryItems(db, options(mode))) {
			if (!('line' in i)) continue;
			lines.push(i.line);
			if (!done && at.test(i.line)) {
				done = true;
				then();
			}
		}
		expect(done).toBe(true);
		return lines;
	}

	it('a series hidden before its turn is out, with all that stood for it', async () => {
		const lines = await during('shown', /Harbour of Glass/, () => {
			db.prepare(
				`UPDATE series SET hidden = 1 WHERE title IN ('Salt Road', 'Lamps Over Water')`
			).run();
		});
		const text = lines.join('\n');
		for (const gone of [
			'Salt Road',
			'Lamps',
			'made.up.video',
			'The Sea Books',
			'anime_last',
			'"JA"'
		])
			expect(text, gone).not.toContain(gone);
		expect(text).toContain('Served Cold');
	});

	it('one deleted or added again meanwhile leaves a file that still opens', async () => {
		const key = 'mihon:660101:/harbour';
		const saved = saveLibrary(db, options('shown')).getReader();
		const parts: Uint8Array[] = [];
		for (let n = 0; ; n++) {
			const { done, value } = await saved.read();
			if (done) break;
			parts.push(value.slice());
			if (n > 0) continue;
			// The header is out, and nothing has been read yet.
			db.prepare(`DELETE FROM series WHERE title = 'Served Cold'`).run();
		}
		const { of } = await records(new Uint8Array(Buffer.concat(parts)));
		expect(of('series').map((s) => s.title)).not.toContain('Served Cold');

		const lines = await during('shown', /"t":"orphan"|"title":"Salt Road"/, () => {
			db.prepare(`DELETE FROM series WHERE origin_key = ?`).run(key);
			const root = db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).pluck().get();
			db.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, 'Harbour again', 'manga', 0, ?)`
			).run(root, key);
			db.prepare(`DELETE FROM collections WHERE name = 'Late trains'`).run();
		});
		const text = lines.join('\n');
		// Once, as it was when it was written; its highlights once too, though their series left.
		expect(text.split(`"originKey":"${key}"`).length - 1).toBe(1 + 2);
		expect(text.match(/The pier, before/g)).toHaveLength(1);
		expect(text).not.toContain('Harbour again');
		// The shelf it names is still in the file.
		expect(lines.filter((l) => l.startsWith('{"t":"shelf"')).join()).toContain('Late trains');
	});

	it('lets them in once the reads have run for a while', async () => {
		// A clock that says each series took longer than the reads may run.
		let at = 0;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => (at += 1_000));
		// The other request takes one turn of the event loop each time it gets one.
		// Not a timer: a 0 ms timer is due only once a real millisecond has gone by,
		// and the sixteen series here are read in less than three of them, so a
		// timer counted the machine's speed, not the turns (it failed the gate at
		// 2 when the run was quick). Without the reads letting go, this counts 0:
		// the generator alone never leaves the microtasks.
		let turns = 0;
		let other: NodeJS.Immediate | undefined;
		const turn = () => {
			turns++;
			other = setImmediate(turn);
		};
		other = setImmediate(turn);
		try {
			for await (const i of libraryItems(db, { ...options('shown'), pictures: false })) void i;
		} finally {
			clearImmediate(other);
			clock.mockRestore();
		}
		expect(turns).toBeGreaterThan(2);
	});

	it('a highlight whose series left after it was written is in once', async () => {
		const lines = await during('shown', /"title":"Salt Road"/, () => {
			db.prepare(`DELETE FROM series WHERE title = 'Harbour of Glass'`).run();
		});
		expect(
			db.prepare(`SELECT series_id FROM highlights WHERE note LIKE 'The pier%'`).get()
		).toEqual({
			series_id: null
		});
		expect(lines.filter((l) => l.includes('The pier, before'))).toHaveLength(1);
		// One whose series left before its turn is an orphan of the file too.
		const later = await during('shown', /"t":"series"/, () => {
			db.prepare(`DELETE FROM series WHERE title = 'Lamps Over Water'`).run();
		});
		expect(later.filter((l) => l.includes('"kind":"clip"'))[0]).toMatch(/^{"t":"orphan"/);
	});

	it('an abandoned save stops, and lets its picture go', async () => {
		// Several blocks of it, so the save stands in the middle of the picture.
		writeFileSync(join(dir, 'pages/1.webp'), new Uint8Array(5 * 1024 * 1024));
		const held = () =>
			readdirSync('/proc/self/fd').filter((fd) => {
				try {
					return readlinkSync(`/proc/self/fd/${fd}`).startsWith(dir);
				} catch {
					return false;
				}
			}).length;
		const reader = saveLibrary(db, options('shown')).getReader();
		// The header, and two blocks.
		for (let i = 0; i < 3; i++) await reader.read();
		expect(held()).toBe(1);
		await reader.cancel();
		expect(held()).toBe(0);
		expect(await reader.read()).toEqual({ done: true, value: undefined });
	});
});

describe('in no file, whoever is asking', () => {
	it('holds no secret this install knows, no way in and no folder of this machine', async () => {
		rememberSecret('plant-loopback-header-eeee');
		const secrets = knownSecrets();
		for (const s of [
			NEVER.tmdbKey,
			NEVER.ranobeToken,
			NEVER.kumikoToken,
			NEVER.trackerToken,
			NEVER.trackerRefresh,
			NEVER.serverPassword,
			NEVER.serverKey,
			'plant-tsundoku-token-1111'
		])
			expect(secrets).toContain(s);
		const all = await everything(await save(db, 'all'));
		for (const s of [...secrets, ...Object.values(NEVER)]) expect(all, s).not.toContain(s);
		expect(all.toLowerCase()).not.toContain('qzvnever');
		// What stands in its place is what the app keeps.
		expect(all).toContain('https://nas.example/api/opds/{key}');
		expect(all).toContain('https://repo.example/one?token={key}');
		expect(all).toContain('made-up-reader');
	});

	it('holds no database id', async () => {
		const text = (await everything(await save(db, 'all'))).split('\n{"t":"end"')[0];
		const ids = (table: string) => db.prepare(`SELECT id FROM ${table}`).pluck().all() as number[];
		const used = [...ids('series'), ...ids('entries'), ...ids('highlights')];
		expect(Math.min(...used)).toBe(IDS.series);
		for (const id of used) expect(text, String(id)).not.toContain(String(id));
	});

	it('asks about hidden in one place', () => {
		const folder = 'src/lib/server/library-file';
		// These write no file: they say what a viewer sees of the library one was opened
		// into, or what is hidden there, by the app's one rule.
		const elsewhere = ['rule.ts', 'sample.ts', 'opened.ts', 'facts.ts', 'swap.ts'];
		for (const f of readdirSync(folder).filter((f) => !elsewhere.includes(f)))
			expect(readFileSync(join(folder, f), 'utf8'), f).not.toMatch(
				/visibility|_SQL|hidden = [01]|isRevealed/
			);
	});
});
