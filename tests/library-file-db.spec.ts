/**
 * A library written to a file and read into an empty database is the same
 * library (doc/LIBRARY-FILE.md): the records compared, then the database's own
 * rows for every column that is in. And every table and column of the climbed
 * database is named as in or out, so a new one can't be forgotten.
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

process.env.DATABASE_PATH = ':memory:';

const { climb, getDb } = await import('$lib/server/db');
const { highlightsArea } = await import('$lib/server/data-dirs');
const { seedSample } = await import('$lib/server/fixtures');
const { workDismissalKey } = await import('$lib/server/works');
const { fillLibrary } = await import('$lib/server/library-file/fill');
const { rootsUnder } = await import('$lib/server/library-file/roots');
const { fileName, installName } = await import('$lib/server/library-file/name');
const { pictureBytes, sampleLibrary, T0 } = await import('$lib/server/library-file/sample');
const { saveLibrary } = await import('$lib/server/library-file/write');
const { adoptPicture } = await import('$lib/server/series-covers');
const { subtitleSidecar } = await import('$lib/library/anime-files');
const { fromBlob } = await import('$lib/library-file/container');
const { openLibraryFile } = await import('$lib/library-file/read');
const { RECORDS } = await import('$lib/library-file/records');
const { LibraryFileRefused } = await import('$lib/library-file/refusal');
const { LAST_CHOICE, SETTINGS_IN, SETTINGS_OUT, SOURCE_SWITCHES } =
	await import('$lib/library-file/settings');
const { TABLES } = await import('$lib/library-file/tables');
import type { PictureSink } from '$lib/server/library-file/fill';
import type { Table } from '$lib/library-file/tables';

type Db = Database.Database;
type Values = Record<string, unknown>;
type File = Uint8Array<ArrayBuffer>;

const dir = mkdtempSync(join(tmpdir(), 'library-file-db-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const area = highlightsArea({ HIGHLIGHTS_DIR: dir });
const covers = (process.env.COVER_PICTURES_DIR = join(dir, 'cover-pictures'));
const by = { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 } as const;

const empty = (): Db => {
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	return db;
};
async function save(
	db: Db,
	opts: { mode?: 'shown' | 'all'; password?: string; pictures?: boolean; from?: typeof area } = {}
): Promise<File> {
	const stream = saveLibrary(db, {
		mode: opts.mode ?? 'all',
		pictures: opts.pictures ?? true,
		password: opts.password,
		rounds: 1_000,
		area: opts.from ?? area,
		by
	});
	return new Uint8Array(await new Response(stream).arrayBuffer());
}
const opened = (file: File, password?: string) =>
	openLibraryFile(fromBlob(new Blob([file])), { password });

/** A sink that keeps the pictures in memory, and counts every call. */
function sink() {
	const kept = new Map<string, Uint8Array>();
	const calls = { begun: 0, aborted: 0 };
	const to: PictureSink = ({ highlight, what, type, lang, k }) => {
		calls.begun++;
		const parts: Uint8Array[] = [];
		return {
			write: (b) => void parts.push(b.slice()),
			end() {
				// As the open names them (`sinkInto`): a subtitle beside its clip's copy.
				const name =
					what === 'subtitle'
						? subtitleSidecar(`clips/${highlight}.mkv`, lang!, k)
						: `${what === 'still' ? 'stills' : type === 'mkv' ? 'clips' : 'pages'}/${highlight}.${type}`;
				kept.set(name, new Uint8Array(Buffer.concat(parts)));
				return name;
			},
			abort: () => void calls.aborted++
		};
	};
	return { kept, calls, to };
}
async function fill(file: File, into = empty(), pictures = sink()) {
	const library = await opened(file);
	await library.checked();
	const done = await fillLibrary(into, library, {
		rootFor: rootsUnder('/library'),
		pictures: pictures.to
	});
	return { db: into, pictures, ...done };
}
async function recordsOf(file: File) {
	const out: { t: string; v: Values }[] = [];
	await (await opened(file)).checked((i) => void ('t' in i && out.push({ t: i.t, v: i.v })));
	return out;
}
async function refused(run: () => Promise<unknown>): Promise<string> {
	try {
		await run();
	} catch (e) {
		if (e instanceof LibraryFileRefused) return e.refusal.reason;
		throw e;
	}
	return 'nothing';
}
/** What isn't written into a database, because it isn't here: the answer names it instead. */
const ELSEWHERE = ['extension', 'plugin', 'server', 'tracker', 'cloud'];

/** A table's rows for the columns that are in, its ids left out. */
const rows = (db: Db, table: string, cols: string[], order = cols) =>
	db.prepare(`SELECT ${cols.join(', ')} FROM ${table} ORDER BY ${order.join(', ')}`).all();

let source: Db;
beforeEach(() => {
	source = empty();
	sampleLibrary(source, { hidden: true, area: dir, covers });
	// The sample sets no kind here, and changes none.
	source
		.prepare(
			`UPDATE series SET kind_set_at = ?, source_kind = 'manhwa', link_asks = 1 WHERE id = (SELECT MIN(id) FROM series WHERE kind = 'manga')`
		)
		.run(T0 + 15);
});

describe('a chosen cover in the file', () => {
	const choices = (db: Db) =>
		db
			.prepare(
				`SELECT title, cover_picture AS p, cover_cut AS cut, cover_from AS f, cover_set_at AS at FROM series WHERE cover_picture != '' OR cover_from != '' ORDER BY title`
			)
			.all() as { title: string; p: string }[];
	it('is kept under the name of its bytes, whatever the file could say', async () => {
		rmSync(covers, { recursive: true });
		sampleLibrary((source = empty()), { hidden: true, area: dir, covers });
		const file = await save(source);
		const was = choices(source);
		expect(was).toHaveLength(2);
		rmSync(covers, { recursive: true });
		const { db } = await fill(file);
		expect(choices(db)).toEqual(was);
		expect(readdirSync(covers).sort()).toEqual([...new Set(namesIn(source))].sort());
	});
	it('is dropped, and its series automatic, when its bytes are no picture', async () => {
		const name = namesIn(source)[0];
		const file = await save(source);
		const { db } = await (async () => {
			const library = await opened(file);
			await library.checked();
			const into = empty();
			let n = 0;
			await fillLibrary(into, library, {
				rootFor: rootsUnder('/library'),
				pictures: sink().to,
				covers: async (bytes) => {
					// As a file made by hand would have it: an SVG under a picture's type.
					n++;
					return adoptPicture(n === 1 ? Buffer.from('<svg xmlns="x"/>') : bytes);
				}
			});
			return { db: into };
		})();
		expect(name).toMatch(/webp$/);
		expect(namesIn(db)).toHaveLength(namesIn(source).length - 1);
		const marks = db
			.prepare(`SELECT COUNT(*) AS n FROM series WHERE cover_picture = '' AND cover_from != ''`)
			.get();
		expect(marks).toEqual({ n: 0 });
	});
	it('leaves one gone from the disk out, and says nothing of it', async () => {
		rmSync(covers, { recursive: true });
		const records = await recordsOf(await save(source));
		for (const { v } of records.filter((r) => ['series', 'entry'].includes(r.t)))
			expect([v.coverPicture, v.coverFrom]).toEqual([false, '']);
	});
	it('stays out of a file without pictures though no highlight has one, its series automatic', async () => {
		source.exec(`DELETE FROM highlights`);
		const file = await save(source, { pictures: false });
		const { db } = await fill(file);
		expect(namesIn(db)).toEqual([]);
		expect(choices(db)).toEqual([]);
		// Left out on purpose: none is called missing.
		expect((await (await opened(file)).checked()).counts).toMatchObject({
			pictures: 0,
			missingPictures: 0
		});
		expect(namesIn((await fill(await save(source))).db)).toHaveLength(5);
	});
});
const namesIn = (db: Db) =>
	db
		.prepare(
			`SELECT cover_picture FROM series WHERE cover_picture != '' UNION ALL SELECT cover_picture FROM entries WHERE cover_picture != '' UNION ALL SELECT cover_picture FROM works WHERE cover_picture != ''`
		)
		.pluck()
		.all() as string[];

describe('the round trip', () => {
	it('gives the same records back, written again from what was read', async () => {
		const file = await save(source);
		const { db, pictures, left } = await fill(file);
		// The second library's pictures, where its rows say they are.
		const there = mkdtempSync(join(dir, 'b-'));
		const second = highlightsArea({ HIGHLIGHTS_DIR: there });
		for (const [name, bytes] of pictures.kept) {
			execFileSync('mkdir', ['-p', join(there, name, '..')]);
			writeFileSync(join(there, name), bytes);
		}
		const was = await recordsOf(file);
		const is = await recordsOf(await save(db, { from: second }));
		const here = (r: typeof was) => r.filter((x) => ![...ELSEWHERE, 'source', 'end'].includes(x.t));
		expect(here(is)).toEqual(here(was));
		expect(here(was).length).toBeGreaterThan(60);
		// Every kind of record was there to compare.
		expect([...new Set(was.map((r) => r.t))].sort()).toEqual(Object.keys(RECORDS).sort());

		// What isn't written comes back as it was in the file.
		const said = (t: string) => was.filter((r) => r.t === t).map((r) => r.v);
		expect(left).toEqual({
			extensions: said('extension'),
			plugins: said('plugin'),
			sources: said('source'),
			servers: said('server'),
			trackers: said('tracker'),
			clouds: said('cloud')
		});
		// A source's switches are kept though its extension isn't here yet: only its name is gone.
		const switches = (r: typeof was) =>
			r
				.filter((x) => x.t === 'source')
				.map(({ v }) => ({
					id: v.id,
					on: SOURCE_SWITCHES.flatMap((w) => (v[w.as] ? [[w.as, v[w.as]]] : []))
				}))
				.filter((x) => x.on.length > 0);
		expect(switches(is)).toEqual(switches(was));
		expect(switches(is).length).toBeGreaterThan(3);
	});

	it('fills every column that is in with what it held', async () => {
		const { db } = await fill(await save(source));
		let compared = 0;
		const untold: string[] = [];
		for (const [table, t] of Object.entries(TABLES) as [string, Table][]) {
			if (!('cols' in t)) continue;
			const cols = Object.keys(t.cols);
			if (cols.length === 0) continue;
			if (
				[
					'engine_extensions',
					'engine_sources',
					'novel_plugins',
					'opds_servers',
					'tracker_accounts',
					'cloud_source'
				].includes(table)
			)
				continue;
			// What the writer leaves out on purpose, or writes otherwise.
			const rest: Record<string, string> = {
				series: `WHERE reserve_at IS NULL AND (in_library = 1 OR EXISTS (SELECT 1 FROM reading_events re WHERE re.series_id = series.id))`,
				highlights: `WHERE deleted_at IS NULL`,
				// A favourite's tag and the series' own; a tag of nothing is nobody's.
				tags: ''
			};
			const read = (from: Db) =>
				(
					from
						.prepare(`SELECT ${cols.join(', ')} FROM ${table} ${rest[table] ?? ''}`)
						.all() as Values[]
				)
					.map((r) => JSON.stringify(r))
					.sort();
			let want = read(source);
			if (table === 'opds_books')
				want = want.map((r) => r.replace(/Qzvneverkavitakey01/g, '{key}'));
			if (table === 'engine_repos')
				want = want.map((r) => r.replace(/someone:[^@]*@/, '').replace(/token=\w+/, 'token={key}'));
			expect(read(db), table).toEqual(want.sort());
			expect(want.length, `${table} has a row in the sample`).toBeGreaterThan(0);
			compared += want.length;
			// A column at its default on every row would pass though both halves forgot it.
			for (const c of cols)
				if (
					!want.some(
						(r) => ![null, '', 0, '[]', '{}'].includes((JSON.parse(r) as Values)[c] as null)
					)
				)
					untold.push(`${table}.${c}`);
		}
		expect(untold, 'columns the sample never sets').toEqual([]);
		expect(compared).toBeGreaterThan(90);
	});

	it('puts back what points at what', async () => {
		const { db } = await fill(await save(source));
		const of = (d: Db, sql: string) => d.prepare(sql).all();
		for (const sql of [
			`SELECT s.title, e.label, e.position FROM series s JOIN entries e ON e.id = s.cover_entry`,
			`SELECT e.position, o.position AS of FROM entries e JOIN entries o ON o.id = e.edition_of`,
			`SELECT s.title, c.name FROM collection_series cs JOIN series s ON s.id = cs.series_id JOIN collections c ON c.id = cs.collection_id ORDER BY 1, 2`,
			`SELECT name FROM collections ORDER BY position`,
			`SELECT position FROM collections ORDER BY position`,
			`SELECT w.name, s.title, ws.position FROM work_series ws JOIN works w ON w.id = ws.work_id JOIN series s ON s.id = ws.series_id ORDER BY 1, 3`,
			`SELECT s.title, t.namespace, t.value FROM series_tags st JOIN series s ON s.id = st.series_id JOIN tags t ON t.id = st.tag_id ORDER BY 1, 2, 3`,
			`SELECT e.label, t.value FROM entry_tags et JOIN entries e ON e.id = et.entry_id JOIN tags t ON t.id = et.tag_id ORDER BY 1, 2`,
			`SELECT re.at, s.title, e.position FROM reading_events re JOIN series s ON s.id = re.series_id LEFT JOIN entries e ON e.id = re.entry_id ORDER BY 1`,
			`SELECT h.made_at, h.hidden, s.title, e.position, h.state, h.copy_path != '' AS copy, h.still_path != '' AS still, h.copy_bytes
				FROM highlights h LEFT JOIN series s ON s.id = h.series_id LEFT JOIN entries e ON e.id = h.entry_id WHERE h.deleted_at IS NULL ORDER BY 1`,
			`SELECT s.title, (s.hidden = 1 OR (r.hidden = 1 AND s.public = 0)) AS hidden FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.title != 'Never Opened' ORDER BY 1`
		]) {
			const want = of(source, sql);
			expect(want.length, sql).toBeGreaterThan(0);
			expect(of(db, sql), sql).toEqual(want);
		}
		// The answers about several series name the new ones.
		const id = (t: string) =>
			db.prepare(`SELECT id FROM series WHERE title = ?`).pluck().get(t) as number;
		const groups = db
			.prepare(`SELECT series_ids FROM suggestion_dismissals`)
			.pluck()
			.all() as string[];
		expect(groups).toContain(`${id('Tea for Two Foxes')},${id('Tea for Two Foxes [Digital]')}`);
		expect(db.prepare(`SELECT series_ids FROM work_dismissals`).pluck().all()).toContain(
			workDismissalKey({ createdAt: T0 + 77 }, id('The Open Window'))
		);
		const book = (t: string) =>
			db
				.prepare(`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ?`)
				.pluck()
				.get(t);
		expect(db.prepare(`SELECT pair, keep FROM dupe_decisions ORDER BY pair`).all()[0]).toEqual({
			pair: `${book('Tea for Two Foxes')},${book('Tea for Two Foxes [Digital]')}`,
			keep: null
		});
		// Nothing is on this disk, and no root or shelf tells of another.
		expect(
			of(db, `SELECT DISTINCT available, file != '' AS named FROM entries ORDER BY 2`)
		).toEqual([
			{ available: 0, named: 0 },
			{ available: 0, named: 1 }
		]);
		expect(of(db, `SELECT DISTINCT path FROM series`)).toEqual([{ path: '' }]);
		expect(of(db, `SELECT name, hidden FROM roots ORDER BY name`)).toEqual(
			['Anime', 'Library', 'Library', 'Mihon', 'Movies', 'OPDS'].map((name) => ({
				name,
				hidden: 0
			}))
		);
		expect(db.pragma('foreign_key_check')).toEqual([]);
		expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
	});

	it('writes the pictures’ bytes as they were, named by the new highlight', async () => {
		const { db, pictures } = await fill(await save(source));
		const copies = db
			.prepare(`SELECT copy_path, still_path, note, kind FROM highlights WHERE copy_path != ''`)
			.all() as Values[];
		expect(copies).toHaveLength(3);
		const got = (p: unknown) => Buffer.from(pictures.kept.get(String(p))!);
		const at = (f: (h: Values) => boolean) => copies.find(f)!;
		expect(got(at((h) => h.note === 'The pier, before.').copy_path)).toEqual(
			Buffer.from(pictureBytes(1, 3_000))
		);
		const clip = at((h) => h.kind === 'clip');
		expect(got(clip.copy_path)).toEqual(Buffer.from(pictureBytes(3, 5_000)));
		expect(got(clip.still_path)).toEqual(Buffer.from(pictureBytes(4, 700)));
	});

	it('keeps a tab’s PNG still of a clip byte for byte, typed as its name says', async () => {
		// A tab keeps a still its browser can't encode as WebP as `stills/<id>.png`.
		const png = Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			Buffer.from(pictureBytes(8, 900))
		]);
		writeFileSync(join(dir, 'stills/3.png'), png);
		source.prepare(`UPDATE highlights SET still_path = 'stills/3.png' WHERE kind = 'clip'`).run();
		try {
			const file = await save(source);
			const stills = (await recordsOf(file)).filter(
				(r) => r.t === 'picture' && r.v.what === 'still'
			);
			expect(stills.map((r) => r.v.type)).toEqual(['png']);
			const { db, pictures } = await fill(file);
			const clip = db
				.prepare(`SELECT id, still_path FROM highlights WHERE kind = 'clip'`)
				.get() as Values;
			expect(clip.still_path).toBe(`stills/${clip.id}.png`);
			expect(Buffer.from(pictures.kept.get(clip.still_path as string)!)).toEqual(png);
		} finally {
			rmSync(join(dir, 'stills/3.png'), { force: true });
		}
	});

	it('fills a file of format 2, its clip’s still, copy and subtitle where they were', async () => {
		const { seal } = await import('$lib/library-file/container');
		const { pack } = await import('$lib/library-file/pieces');
		const { noCounts } = await import('$lib/library-file/records');
		const copy = Buffer.from('a clip');
		const still = Buffer.from('a still');
		const vtt = Buffer.from('WEBVTT\n');
		const records = [
			{ t: 'library', format: 2, ...by },
			{ t: 'series', title: 'Harbour of Glass', kind: 'anime' },
			{ t: 'highlight', kind: 'clip', seriesKind: 'anime', madeAt: T0 },
			{ t: 'picture', what: 'copy', type: 'mkv' },
			copy,
			{ t: 'picture-end', bytes: copy.length, whole: true },
			{ t: 'picture', what: 'still', type: 'webp' },
			still,
			{ t: 'picture-end', bytes: still.length, whole: true },
			{ t: 'picture', what: 'subtitle', type: 'vtt', lang: 'en' },
			vtt,
			{ t: 'picture-end', bytes: vtt.length, whole: true },
			{
				t: 'end',
				...noCounts(),
				series: 1,
				highlights: 1,
				pictures: 3,
				pictureBytes: copy.length + still.length + vtt.length
			}
		];
		async function* items() {
			for (const r of records)
				yield r instanceof Uint8Array ? { bytes: r } : { line: JSON.stringify(r) };
		}
		const parts: Uint8Array[] = [];
		for await (const p of seal(pack(items()), null)) parts.push(p.slice());
		const file = new Uint8Array(Buffer.concat(parts));
		expect((await (await opened(file)).checked()).manifest.format).toBe(2);
		const { db, pictures, counts } = await fill(file);
		expect(counts).toMatchObject({ highlights: 1, pictures: 3, missingPictures: 0 });
		const clip = db
			.prepare(`SELECT id, copy_path, still_path FROM highlights WHERE kind = 'clip'`)
			.get() as Values;
		expect(clip).toEqual({
			id: clip.id,
			copy_path: `clips/${clip.id}.mkv`,
			still_path: `stills/${clip.id}.webp`
		});
		expect(Object.fromEntries([...pictures.kept].map(([k, v]) => [k, Buffer.from(v)]))).toEqual({
			[`clips/${clip.id}.mkv`]: copy,
			[`stills/${clip.id}.webp`]: still,
			[`clips/${clip.id}.en.vtt`]: vtt
		});
	});

	it('leaves the pictures out when asked, and counts one that isn’t there', async () => {
		const bare = await fill(await save(source, { pictures: false }));
		expect(bare.pictures.calls.begun).toBe(0);
		expect(bare.counts).toMatchObject({ pictures: 0, missingPictures: 0 });
		expect(bare.db.prepare(`SELECT COUNT(*) FROM highlights`).pluck().get()).toBe(7);

		rmSync(join(dir, 'pages/1.webp'));
		source
			.prepare(
				`UPDATE highlights SET copy_path = '../outside.webp' WHERE copy_path = 'pages/9.webp'`
			)
			.run();
		writeFileSync(join(dir, '../outside.webp'), 'not a copy');
		const { db, counts } = await fill(await save(source));
		rmSync(join(dir, '../outside.webp'));
		expect(counts).toMatchObject({ pictures: 7, missingPictures: 2 });
		expect(
			db
				.prepare(`SELECT copy_path, copy_bytes FROM highlights WHERE note = 'The pier, before.'`)
				.get()
		).toEqual({ copy_path: '', copy_bytes: 0 });
	});

	it('says a picture changed while it was read, and the reader drops it', async () => {
		const big = new Uint8Array(5 * 1024 * 1024).fill(5);
		writeFileSync(join(dir, 'pages/1.webp'), big);
		const reader = saveLibrary(source, { mode: 'shown', pictures: true, area, by }).getReader();
		const parts: Uint8Array[] = [];
		for (let n = 0; ; n++) {
			const { done, value } = await reader.read();
			if (done) break;
			parts.push(value.slice());
			// In the middle of it.
			if (n === 2) writeFileSync(join(dir, 'pages/1.webp'), big.subarray(0, 4_000_000));
		}
		const { counts, pictures } = await fill(new Uint8Array(Buffer.concat(parts)));
		expect(counts).toMatchObject({ pictures: 6, missingPictures: 1 });
		expect(pictures.calls).toEqual({ begun: 4, aborted: 1 });
		expect([...pictures.kept.values()].map((b) => b.length).sort()).toEqual([1_100, 5_000, 700]);
	});

	describe('a tab’s clip’s subtitles', () => {
		// The sample's clip is `clips/3.mkv`; a tab keeps them beside it, by number then language.
		const SIDECARS: Record<string, string> = {
			'clips/3.en.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nOne\n',
			'clips/3.ja.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nIchi\n',
			'clips/3.en.2.vtt': 'WEBVTT\n\n00:00.000 --> 00:02.000\nOne, signs\n'
		};
		beforeEach(() => {
			for (const [rel, text] of Object.entries(SIDECARS)) writeFileSync(join(dir, rel), text);
		});
		afterEach(() => {
			for (const rel of Object.keys(SIDECARS)) rmSync(join(dir, rel), { force: true });
		});
		const subtitles = async (file: File) =>
			(await recordsOf(file))
				.filter((r) => r.t === 'picture' && r.v.what === 'subtitle')
				.map((r) => ({ type: r.v.type, lang: r.v.lang, k: r.v.k }));

		it('go after its copy and its still, and come back byte for byte beside its new copy', async () => {
			const file = await save(source);
			expect(await subtitles(file)).toEqual([
				{ type: 'vtt', lang: 'en', k: 1 },
				{ type: 'vtt', lang: 'ja', k: 1 },
				{ type: 'vtt', lang: 'en', k: 2 }
			]);
			const { db, pictures, counts } = await fill(file);
			const copy = db
				.prepare(`SELECT copy_path FROM highlights WHERE kind = 'clip'`)
				.pluck()
				.get() as string;
			const stem = copy.replace(/\.mkv$/, '');
			const vtt = [...pictures.kept.keys()].filter((k) => k.endsWith('.vtt')).sort();
			expect(vtt).toEqual([`${stem}.en.2.vtt`, `${stem}.en.vtt`, `${stem}.ja.vtt`]);
			for (const [was, text] of Object.entries(SIDECARS))
				expect(Buffer.from(pictures.kept.get(was.replace('clips/3', stem))!).toString(), was).toBe(
					text
				);
			// Each is a picture of the file's count.
			expect(counts).toMatchObject({ pictures: 12, missingPictures: 0 });
		});

		it('stay out of a file without pictures', async () => {
			const file = await save(source, { pictures: false });
			expect(await subtitles(file)).toEqual([]);
			expect((await fill(file)).pictures.calls.begun).toBe(0);
		});

		it('go out with a copy gone from the disk, which alone is counted missing', async () => {
			rmSync(join(dir, 'clips/3.mkv'));
			const file = await save(source);
			expect(await subtitles(file)).toEqual([]);
			const { pictures, counts } = await fill(file);
			expect([...pictures.kept.keys()].filter((k) => k.endsWith('.vtt'))).toEqual([]);
			expect(counts).toMatchObject({ pictures: 8, missingPictures: 1 });
		});

		it('after a copy the file says didn’t come whole are not given to the sink', async () => {
			const { seal } = await import('$lib/library-file/container');
			const { pack } = await import('$lib/library-file/pieces');
			const { FORMAT, noCounts } = await import('$lib/library-file/records');
			const copy = Buffer.from('a clip');
			const vtt = Buffer.from('WEBVTT\n');
			const records = [
				{ t: 'library', format: FORMAT, ...by },
				{ t: 'series', title: 'Harbour of Glass', kind: 'anime' },
				{ t: 'highlight', kind: 'clip', seriesKind: 'anime', madeAt: T0 },
				{ t: 'picture', what: 'copy', type: 'mkv' },
				copy,
				{ t: 'picture-end', bytes: copy.length, whole: false },
				{ t: 'picture', what: 'subtitle', type: 'vtt', lang: 'en' },
				vtt,
				{ t: 'picture-end', bytes: vtt.length, whole: true },
				{
					t: 'end',
					...noCounts(),
					series: 1,
					highlights: 1,
					pictures: 1,
					missingPictures: 1,
					pictureBytes: vtt.length
				}
			];
			async function* items() {
				for (const r of records)
					yield r instanceof Uint8Array ? { bytes: r } : { line: JSON.stringify(r) };
			}
			const parts: Uint8Array[] = [];
			for await (const p of seal(pack(items()), null)) parts.push(p.slice());
			const { pictures } = await fill(new Uint8Array(Buffer.concat(parts)));
			expect(pictures.calls).toEqual({ begun: 1, aborted: 1 });
			expect([...pictures.kept.keys()]).toEqual([]);
		});

		it('of a copy that changed while it was read are passed over with it', async () => {
			// Bytes that don't pack small, so the file grows as the copy is read.
			const big = randomBytes(5 * 1024 * 1024);
			writeFileSync(join(dir, 'clips/3.mkv'), big);
			const reader = saveLibrary(source, { mode: 'all', pictures: true, area, by }).getReader();
			const parts: Uint8Array[] = [];
			let cut = false;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				parts.push(value.slice());
				// In the middle of the clip's copy, the only large one.
				if (!cut && parts.reduce((a, p) => a + p.length, 0) > 1024 * 1024) {
					writeFileSync(join(dir, 'clips/3.mkv'), big.subarray(0, 4_000_000));
					cut = true;
				}
			}
			const file = new Uint8Array(Buffer.concat(parts));
			expect(await subtitles(file)).toEqual([]);
			const { pictures, counts } = await fill(file);
			expect([...pictures.kept.keys()].filter((k) => /\.(mkv|vtt)$/.test(k))).toEqual([]);
			expect(counts).toMatchObject({ missingPictures: 1 });
		});

		/** [names] beside the copy for [run] alone: `dir` is every case's, and a stray one is the next case's count. */
		async function besides<T>(names: Record<string, string>, run: () => Promise<T>): Promise<T> {
			for (const [rel, text] of Object.entries(names)) writeFileSync(join(dir, rel), text);
			try {
				return await run();
			} finally {
				for (const rel of Object.keys(names)) rmSync(join(dir, rel), { force: true });
			}
		}
		const stemOf = (db: Db) =>
			(
				db.prepare(`SELECT copy_path FROM highlights WHERE kind = 'clip'`).pluck().get() as string
			).replace(/\.mkv$/, '');
		const LANE = [
			{ type: 'vtt', lang: 'en', k: 1 },
			{ type: 'vtt', lang: 'ja', k: 1 },
			{ type: 'vtt', lang: 'en', k: 2 }
		];

		it('two of one name in two cases go as one, the other counted missing, and the file opens', async () => {
			await besides({ 'clips/3.EN.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nONE\n' }, async () => {
				// A disk that folds case would hold one file here, and the case would hold nothing.
				expect(readdirSync(join(dir, 'clips'))).toEqual(
					expect.arrayContaining(['3.EN.vtt', '3.en.vtt'])
				);
				const file = await save(source);
				expect(await subtitles(file)).toEqual(LANE);
				const { db, pictures, counts } = await fill(file);
				expect(Buffer.from(pictures.kept.get(`${stemOf(db)}.en.vtt`)!).toString()).toBe(
					SIDECARS['clips/3.en.vtt']
				);
				expect(counts).toMatchObject({ pictures: 12, missingPictures: 1 });
			});
		});

		it('another name the reader would make into one going, or a number under 1, is counted missing, and the lane’s own name is kept', async () => {
			// ` en` is made `en`, `01` is 1, and 0 is mended to 1: each is `3.en.vtt` where it opens,
			// and `3.fr.0.vtt` would open as a first `fr` it never was.
			const OTHERS = {
				'clips/3. en.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nSpaced\n',
				'clips/3.en.0.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nNought\n',
				'clips/3.en.01.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nPadded\n',
				'clips/3.fr.0.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nZero\n'
			};
			await besides(OTHERS, async () => {
				expect(readdirSync(join(dir, 'clips'))).toEqual(
					expect.arrayContaining([
						'3. en.vtt',
						'3.en.0.vtt',
						'3.en.01.vtt',
						'3.fr.0.vtt',
						'3.en.vtt'
					])
				);
				const file = await save(source);
				expect(await subtitles(file)).toEqual(LANE);
				const { db, pictures, counts } = await fill(file);
				// The lane's own `3.en.vtt`, though ` en` comes before it in the lane's order.
				expect(Buffer.from(pictures.kept.get(`${stemOf(db)}.en.vtt`)!).toString()).toBe(
					SIDECARS['clips/3.en.vtt']
				);
				expect(counts).toMatchObject({ pictures: 12, missingPictures: 4 });
			});
		});

		it('of many clips list their folder once a save', async () => {
			const clip = source.prepare(`SELECT * FROM highlights WHERE kind = 'clip'`).get() as Values;
			const first = (source.prepare(`SELECT MAX(id) FROM highlights`).pluck().get() as number) + 1;
			const names: Record<string, string> = {};
			for (let id = first; id < first + 20; id++) {
				const row = {
					...clip,
					id,
					copy_path: `clips/${id}.mkv`,
					still_path: '',
					made_at: (clip.made_at as number) + id
				};
				const cols = Object.keys(row);
				source
					.prepare(
						`INSERT INTO highlights (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
					)
					.run(...Object.values(row));
				names[`clips/${id}.mkv`] = `a clip, ${id}`;
				// A few of them with subtitles of their own.
				if (id % 5 === 0)
					names[`clips/${id}.en.vtt`] = `WEBVTT\n\n00:00.000 --> 00:01.000\n${id}\n`;
			}
			const given = Object.keys(names).filter((n) => n.endsWith('.vtt')).length;
			expect(given).toBeGreaterThan(2);
			await besides(names, async () => {
				const real = fs.readdirSync;
				const listed = new Map<string, number>();
				fs.readdirSync = ((path: fs.PathLike, ...rest: unknown[]) => {
					listed.set(String(path), (listed.get(String(path)) ?? 0) + 1);
					return (real as (...a: unknown[]) => unknown)(path, ...rest);
				}) as typeof fs.readdirSync;
				// write.ts reads it by name: only this reaches a named import of a builtin.
				syncBuiltinESMExports();
				let file: File;
				try {
					file = await save(source);
				} finally {
					fs.readdirSync = real;
					syncBuiltinESMExports();
				}
				expect(listed.get(join(dir, 'clips'))).toBe(1);
				expect([...listed].filter(([, n]) => n > 1)).toEqual([]);
				// Every clip's sidecars went, each listed from that one reading.
				expect(await subtitles(file)).toHaveLength(3 + given);
			});
		});
	});

	it('holds for the seeded library, grouped, folded and read by the app’s own writers', async () => {
		const seeded = getDb();
		seedSample(seeded, T0);
		const file = await save(seeded);
		const { db } = await fill(file);
		const was = await recordsOf(file);
		expect(await recordsOf(await save(db))).toEqual(was);
		const titles = (d: Db) => rows(d, 'series', ['title', 'kind', 'rating', 'favourite']);
		expect(titles(db)).toEqual(titles(seeded));
		expect(was.filter((r) => r.t === 'event').length).toBeGreaterThan(20);
		// Shown alone, through the same trip.
		const shown = await recordsOf(await save(db, { mode: 'shown' }));
		expect(shown).toEqual(await recordsOf(await save(seeded, { mode: 'shown' })));
		expect(shown.filter((r) => r.t === 'series').length).toBeLessThan(titles(db).length);
	});

	it('locks and opens with the password', async () => {
		const file = await save(source, { password: 'a quiet word' });
		expect(await refused(() => opened(file))).toBe('locked');
		const library = await opened(file, 'a quiet word');
		const db = empty();
		await library.checked();
		await fillLibrary(db, library, { rootFor: rootsUnder('/library') });
		expect(await recordsOf(await save(db, { pictures: false }))).toEqual(
			await recordsOf(await save((await fill(await save(source))).db, { pictures: false }))
		);
		expect(() =>
			saveLibrary(source, { mode: 'all', pictures: false, password: '', area, by })
		).toThrow();
	});

	it('keeps the day a reading was on, whatever zone opens it', async () => {
		source.prepare(`UPDATE reading_events SET day = '1999-12-31'`).run();
		const { db } = await fill(await save(source));
		expect(db.prepare(`SELECT DISTINCT day FROM reading_events`).pluck().all()).toEqual([
			'1999-12-31'
		]);
	});

	it('never gives a highlight an id that was given before', async () => {
		const into = empty();
		into
			.prepare(
				`INSERT INTO highlights (id, kind, series_title, series_kind, made_at) VALUES (500, 'quote', '', 'manga', 0)`
			)
			.run();
		into.prepare(`DELETE FROM highlights`).run();
		const { db, pictures } = await fill(await save(source), into);
		expect(db.prepare(`SELECT MIN(id) FROM highlights`).pluck().get()).toBe(501);
		expect([...pictures.kept.keys()].every((k) => Number(/\d+/.exec(k)![0]) > 500)).toBe(true);
	});

	it('refuses a database with a library in it', async () => {
		const library = await opened(await save(source));
		await expect(fillLibrary(source, library, { rootFor: rootsUnder('/library') })).rejects.toThrow(
			/has a library in it/
		);
	});
});

describe('a library with something odd in it', () => {
	it('is saved, and what was saved opens', async () => {
		const odd = [
			`UPDATE series SET alt_titles = 'not json', hue = -4, added_at = 1.5 WHERE title = 'Harbour of Glass'`,
			`UPDATE series SET source_url = 'javascript:alert(1)', cover_url = 'data:image/png,x' WHERE title = 'Salt Road'`,
			`UPDATE series SET description = replace(hex(zeroblob(60000)), '00', 'ab') WHERE title = 'Salt Road'`,
			`UPDATE series SET origin_key = 'folder:../../etc' WHERE title = 'The Open Window'`,
			// Two that differ only in a sign-in are one once it's gone.
			`UPDATE series SET origin_key = 'opds:https://a:b@nas.example/s' WHERE title = 'Served Cold'`,
			`UPDATE series SET origin_key = 'opds:https://nas.example/s' WHERE title = 'Cloud Atlas of Nowhere'`,
			`UPDATE entries SET file = '/home/somebody/x.cbz', label = char(0) || 'x', edition_rows = '[1,2]' WHERE title = 'Ice'`,
			`UPDATE entries SET edition_of = id WHERE title = 'Thaw'`,
			`INSERT INTO series_former_keys (series_id, origin_key, left_at) SELECT id, 'folder:../' || n, 0 FROM series, (SELECT 1 AS n UNION SELECT 2) WHERE title = 'Salt Road'`,
			`INSERT INTO entry_former_urls (entry_id, former_url, left_at) SELECT id, 'javascript:' || n, 0 FROM entries, (SELECT 1 AS n UNION SELECT 2) WHERE title = 'Ice'`,
			`INSERT INTO engine_repos (base, name, fingerprint, added_at) VALUES ('https://x:1@repo.example/one?token=2', 'Twin', '', 9)`,
			`INSERT INTO settings (key, value) VALUES ('source.pinned:a b', '1'), ('mode_novel', 'sideways'), ('anime_sub_look', '{')`,
			`UPDATE settings SET value = 'not json' WHERE key = 'anime_last'`,
			`UPDATE highlights SET tracks = 'x', series_kind = 'opera' WHERE kind = 'clip'`
		];
		for (const sql of odd) expect(source.prepare(sql).run().changes, sql).toBeGreaterThan(0);
		const { db } = await fill(await save(source));
		const one = (sql: string) => db.prepare(sql).pluck().get();
		expect(one(`SELECT alt_titles FROM series WHERE title = 'Harbour of Glass'`)).toBe('[]');
		expect(one(`SELECT source_url || cover_url FROM series WHERE title = 'Salt Road'`)).toBe('');
		expect(one(`SELECT LENGTH(description) FROM series WHERE title = 'Salt Road'`)).toBe(100_000);
		expect(
			one(
				`SELECT COUNT(*) FROM series WHERE title IN ('The Open Window', 'Cloud Atlas of Nowhere') AND origin_key IS NULL`
			)
		).toBe(2);
		expect(one(`SELECT file FROM entries WHERE title = 'Ice'`)).toBe('');
		// Two repositories that differed only in a token are one.
		expect(
			one(`SELECT COUNT(*) FROM engine_repos WHERE base LIKE 'https://repo.example/one%'`)
		).toBe(1);
	});
});

describe('a file that isn’t whole', () => {
	it.each([null, 'a quiet word'])(
		'writes nothing, cut, changed or out of order (password %s)',
		async (password) => {
			writeFileSync(join(dir, 'pages/1.webp'), pictureBytes(1, 2_500_000));
			const file = await save(source, { password: password ?? undefined });
			const db = empty();
			const pictures = sink();
			const tries = async (f: File, word: string | null = password) => {
				const library = await openLibraryFile(fromBlob(new Blob([f])), { password: word });
				await library.checked();
				await fillLibrary(db, library, { rootFor: rootsUnder('/library'), pictures: pictures.to });
			};
			const block = 1024 * 1024 + 16;
			const header = password === null ? 18 : 62;
			const blocks = Math.ceil((file.length - header - 8) / block);
			expect(blocks).toBeGreaterThan(2);
			const bad: File[] = [];
			for (let i = 0; i <= blocks; i++)
				bad.push(file.slice(0, Math.min(file.length - 1, header + i * block)));
			for (let i = 1; i < 12; i++) bad.push(file.slice(0, Math.floor((file.length * i) / 12)));
			for (let i = 1; i < 12; i++) {
				const f = file.slice();
				f[Math.floor((file.length * i) / 12)] ^= 1;
				bad.push(f);
			}
			const part = (i: number) => file.subarray(header + i * block, header + (i + 1) * block);
			const tail = file.subarray(header + (blocks - 1) * block);
			const of = (...p: Uint8Array[]) =>
				new Uint8Array(Buffer.concat([file.subarray(0, header), ...p]));
			bad.push(of(part(1), part(0), tail), of(part(0), part(0), part(1), tail), of(part(0), tail));
			for (const f of bad)
				expect(['damaged', 'cut-short']).toContain(await refused(() => tries(f)));
			if (password !== null) {
				expect(await refused(() => tries(file, 'another'))).toBe('wrong-password');
				expect(await refused(() => tries(file, ''))).toBe('wrong-password');
				expect(await refused(() => tries(file, null))).toBe('locked');
			}
			expect(db.prepare(`SELECT COUNT(*) FROM series`).pluck().get()).toBe(0);
			expect(
				db.prepare(`SELECT COUNT(*) FROM settings WHERE key = 'mode_manga'`).pluck().get()
			).toBe(0);
			expect(pictures.calls.begun).toBe(0);
			// The uncut one does write, or none of this says anything.
			await tries(file);
			expect(db.prepare(`SELECT COUNT(*) FROM series`).pluck().get()).toBeGreaterThan(8);
			expect(pictures.calls).toEqual({ begun: 4, aborted: 0 });
		}
	);

	it('that changes between the two passes is refused by the second, its picture let go', async () => {
		writeFileSync(join(dir, 'pages/1.webp'), pictureBytes(1, 3_500_000));
		const file = await save(source);
		const library = await openLibraryFile({
			size: file.length,
			read: async (at, length) => file.slice(at, at + length)
		});
		await library.checked();
		file[18 + 2 * (1024 * 1024 + 16) + 5] ^= 1;
		const pictures = sink();
		expect(
			await refused(() =>
				fillLibrary(empty(), library, { rootFor: rootsUnder('/library'), pictures: pictures.to })
			)
		).toBe('damaged');
		expect(pictures.calls).toEqual({ begun: 1, aborted: 1 });
	});
});

describe('what is in and what is out', () => {
	const db = empty();
	const tables = db
		.prepare(
			`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
		)
		.pluck()
		.all() as string[];
	const HOW =
		'is not in src/lib/library-file/tables.ts: say whether it goes in a library file, and how, or why it stays out (doc/LIBRARY-FILE.md, "How a new column gets in")';

	it('names every table and every column of the database', () => {
		expect(tables.length).toBeGreaterThan(80);
		const missing: string[] = [];
		for (const table of tables) {
			const t = (TABLES as Record<string, Table>)[table];
			if (!t) {
				missing.push(table);
				continue;
			}
			if ('out' in t && typeof t.out === 'string') continue;
			const has = t as Exclude<Table, { out: string }>;
			const listed = [
				...Object.keys(has.cols),
				...Object.keys(has.by ?? {}),
				...Object.keys(has.out ?? {})
			];
			expect(new Set(listed).size, `${table} names a column twice`).toBe(listed.length);
			const real = (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
			missing.push(...real.filter((c) => !listed.includes(c)).map((c) => `${table}.${c}`));
			expect(
				listed.filter((c) => !real.includes(c)),
				`${table}: a column that is gone`
			).toEqual([]);
		}
		expect(missing.map((m) => `${m} ${HOW}`)).toEqual([]);
		expect(Object.keys(TABLES).filter((t) => !tables.includes(t))).toEqual([]);
	});

	it('names every key of `settings` the code writes', () => {
		const text = readFileSync('src/lib/server/settings.ts', 'utf8');
		const defaults = /const DEFAULTS = \{([\s\S]*?)\n\} as const/.exec(text)![1];
		const keys = [...defaults.matchAll(/^\t(\w+):/gm)].map((m) => m[1]);
		expect(keys.length).toBeGreaterThan(15);
		const named = [...SETTINGS_IN, LAST_CHOICE, ...Object.keys(SETTINGS_OUT)];
		expect(
			keys
				.filter((k) => !named.includes(k))
				.map((k) => `${k} is in neither list of src/lib/library-file/settings.ts`)
		).toEqual([]);
		const prefixes = [
			...readFileSync('src/lib/server/engine/source-flags.ts', 'utf8').matchAll(
				/'(source\.[a-z-]+:)'/g
			),
			...readFileSync('src/lib/server/engine/source-kind.ts', 'utf8').matchAll(
				/'(source\.[a-z-]+:)'/g
			)
		].map((m) => m[1]);
		expect(new Set(prefixes)).toEqual(new Set(SOURCE_SWITCHES.map((s) => s.prefix)));
	});
});

describe('the file’s name', () => {
	it('is the install’s and the day, in safe characters', () => {
		const at = new Date(2026, 0, 9, 23, 59);
		expect(fileName('zen', at)).toBe('tsundoku-zen-2026-01-09.tsundoku');
		expect(fileName('Café "PC"/../\r\nx', at)).toBe('tsundoku-cafe-pc-x-2026-01-09.tsundoku');
		expect(fileName('積ん読', at)).toBe('tsundoku-library-2026-01-09.tsundoku');
	});

	it('names a browser by itself, not by the ones it says it is', () => {
		const chrome =
			'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153.0.0.0 Safari/537.36';
		expect(installName('web', 'Mozilla/5.0 (X11; rv:155.0) Gecko/20100101 Firefox/155.0')).toBe(
			'web-firefox'
		);
		expect(installName('web', chrome)).toBe('web-chrome');
		expect(installName('web', `${chrome} Edg/153.0.0.0`)).toBe('web-edge');
		expect(installName('web', '')).toBe('web-browser');
		expect(installName('local', chrome)).toBe('phone');
		expect(installName('self', chrome)).toBe(hostname());
	});
});

it('loads under Node’s own type stripping, with no word of the app’s', () => {
	const files = ['read.ts', 'container.ts'].map((f) => `src/lib/library-file/${f}`);
	const server = ['write.ts', 'fill.ts', 'name.ts', 'roots.ts', 'rule.ts', 'sample.ts'].map(
		(f) => `src/lib/server/library-file/${f}`
	);
	const run = (list: string[]) =>
		execFileSync(
			process.execPath,
			[
				'--experimental-strip-types',
				'--input-type=module',
				'-e',
				list.map((m) => `await import('./${m}');`).join('\n')
			],
			{ env: { ...process.env, DATABASE_PATH: ':memory:', NODE_NO_WARNINGS: '1' }, stdio: 'pipe' }
		);
	expect(() => run([...files, ...server])).not.toThrow();
	for (const folder of ['src/lib/library-file', 'src/lib/server/library-file'])
		for (const f of readdirSync(folder)) {
			const from = [...readFileSync(join(folder, f), 'utf8').matchAll(/from '([^']+)'/g)];
			for (const [, what] of from)
				expect(what, f).toMatch(/^(\..*\.ts|node:[a-z/]+|better-sqlite3)$/);
		}
});
