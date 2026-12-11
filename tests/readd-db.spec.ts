import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';
const home = mkdtempSync(join(tmpdir(), 'tsundoku-readd-'));
process.env.COVER_DIR = join(home, 'covers');
process.env.LIBRARY_ROOT = join(home, 'library');
process.env.TRASH_DIR = join(home, 'trash');

const { getDb } = await import('$lib/server/db');
const downloads = await import('$lib/server/engine/backend');
const { sourceMangaId } = downloads;
const { deleteSeries } = await import('$lib/server/delete');
const { writeSeries, ensureRoot } = await import('$lib/server/import/write');
const { createWork, workOfSeries } = await import('$lib/server/works');

// ADD after DELETE (doc/DELETING.md, "Adding it back"): an ADD the reader
// presses lifts the tombstones of that series and its chapters, and only
// those; a scan, a restore and an online read still honour them.

const A = '2131019126180322627';
// A second source serving the same paths: two mirrors of one site.
const B = '7000000000000000001';
const C = '7000000000000000002';
let server: Server;

beforeAll(async () => {
	server = createServer((req, res) => {
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			if (req.url?.startsWith('/image/'))
				return res
					.writeHead(200, { 'content-type': 'image/jpeg' })
					.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
			const b = JSON.parse(raw) as { method: string; mangaData?: { url: string } };
			const json = (v: unknown) =>
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			const url = (b.mangaData?.url ?? '').split('|')[0];
			const slug = url.split('/').filter(Boolean).pop() ?? '';
			if (b.method === 'getDetailsManga')
				return json({
					url,
					title: `Invented ${slug}`,
					author: 'A',
					status: 1,
					thumbnail_url: null
				});
			if (b.method === 'getChapterList')
				return json(
					[3, 2, 1].map((n) => ({
						url: `/chapters/${slug}-${n}`,
						name: `Chapter ${n}`,
						scanlator: null,
						chapter_number: -1
					}))
				);
			res.writeHead(404).end('{}');
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
	rmSync(home, { recursive: true, force: true });
});

const db = getDb();
db.prepare(
	`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
	VALUES ('x.mirrors', 'Mirrors', 'manga', 1, '1.6.25', '1.6', ?, 0, 0)`
).run('b'.repeat(64));
for (const [id, name] of [
	[A, 'Mirror One'],
	[B, 'Mirror Two'],
	[C, 'Mirror Three']
])
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'x.mirrors', ?, 'en', 'https://example.invalid')`
	).run(id, name);

const NOW = 1_800_000_000_000;
const idAt = (source: string, slug: string) =>
	sourceMangaId(source, `/series/${slug}|mangayomi-memo|eyJ9`);
const keyAt = (source: string, slug: string) => `mihon:${source}:/series/${slug}`;
const buried = (key: string) => !!db.prepare(`SELECT 1 FROM tombstones WHERE key = ?`).get(key);
const seriesAt = (key: string) =>
	db.prepare(`SELECT id, in_library, rating, title FROM series WHERE origin_key = ?`).get(key) as
		{ id: number; in_library: number; rating: number; title: string } | undefined;
const chaptersOf = (id: number) =>
	db
		.prepare(
			`SELECT source_url, available, read_at FROM entries WHERE series_id = ? ORDER BY source_url`
		)
		.all(id) as { source_url: string; available: number; read_at: number | null }[];

/** What a scan or a backup restore writes for the series: the importer's own plan, tombstones honoured. */
async function rescan(source: string, slug: string) {
	const { planMihon } = await import('$lib/import/mihon-plan');
	const root = ensureRoot(db, 'Mihon', join(home, 'library', 'Mihon'), false);
	const plan = planMihon(
		{
			manga: [
				{
					source,
					url: `/series/${slug}`,
					title: `Invented ${slug}`,
					artist: '',
					author: '',
					description: '',
					genres: [],
					status: 1,
					thumbnailUrl: '',
					dateAdded: null,
					viewer: 0,
					chapters: [1, 2, 3].map((n) => ({
						url: `/chapters/${slug}-${n}`,
						name: `Chapter ${n}`,
						scanlator: '',
						read: true,
						bookmark: false,
						lastPageRead: 0,
						dateFetch: NOW,
						dateUpload: NOW,
						number: n,
						sourceOrder: 3 - n
					})),
					categories: [],
					favorite: true,
					history: [],
					trackers: []
				}
			],
			categories: [],
			sources: new Map([[source, 'Mirror']])
		},
		[],
		NOW
	).series[0];
	return writeSeries(plan, { rootId: root, jobId: null, now: NOW });
}

describe('ADD after DELETE', () => {
	it('brings the series back, fresh, and lifts only its own tombstones', async () => {
		const first = await downloads.addToLibrary(idAt(A, 'walk'), NOW);
		db.prepare(`UPDATE series SET rating = 8 WHERE id = ?`).run(first);
		db.prepare(`UPDATE entries SET read_at = ? WHERE series_id = ?`).run(NOW, first);
		// Another series deleted before: its tombstones are none of this ADD's business.
		const other = await downloads.addToLibrary(idAt(A, 'other'), NOW);
		await deleteSeries([other], false, NOW);
		await deleteSeries([first], false, NOW);
		expect(buried(keyAt(A, 'walk'))).toBe(true);
		expect(buried('/chapters/walk-1')).toBe(true);

		const again = await downloads.addToLibrary(idAt(A, 'walk'), NOW + 1);
		const back = seriesAt(keyAt(A, 'walk'))!;
		// A delete remembers no read marks or rating: it comes back as a first ADD does.
		expect(back).toMatchObject({ id: again, in_library: 1, rating: 0 });
		expect(chaptersOf(again)).toEqual(
			[1, 2, 3].map((n) => ({ source_url: `/chapters/walk-${n}`, available: 0, read_at: null }))
		);
		expect(buried(keyAt(A, 'walk'))).toBe(false);
		expect(['/chapters/walk-1', '/chapters/walk-2', '/chapters/walk-3'].some(buried)).toBe(false);
		expect(buried(keyAt(A, 'other'))).toBe(true);
		expect(buried('/chapters/other-1')).toBe(true);
	});

	it('leaves scans and restores honouring a delete: only ADD lifts', async () => {
		const id = await downloads.addToLibrary(idAt(A, 'scanned'), NOW);
		await deleteSeries([id], false, NOW);
		expect(await rescan(A, 'scanned')).toMatchObject({ created: false });
		expect(seriesAt(keyAt(A, 'scanned'))).toBeUndefined();
		expect(buried(keyAt(A, 'scanned'))).toBe(true);
	});

	it('adds the same paths from another source after a delete at the first, which stays gone', async () => {
		const id = await downloads.addToLibrary(idAt(A, 'mirrored'), NOW);
		await deleteSeries([id], false, NOW);
		// The same chapter URLs as the deleted series': the mirror's ADD is not
		// refused as "already in another series", since no series holds them.
		const there = await downloads.addToLibrary(idAt(B, 'mirrored'), NOW + 1);
		expect(seriesAt(keyAt(B, 'mirrored'))!.id).toBe(there);
		expect(chaptersOf(there)).toHaveLength(3);
		// The mirror's ADD lifts its own source's tombstones, never the first's:
		// its chapters stay gone at the first source.
		expect(
			db.prepare(`SELECT scope FROM tombstones WHERE key = ?`).all('/chapters/mirrored-1')
		).toEqual([{ scope: `mihon:${A}` }]);
		// The first source's series is still deleted: a scan of it passes by.
		expect(buried(keyAt(A, 'mirrored'))).toBe(true);
		expect(await rescan(A, 'mirrored')).toMatchObject({ created: false });
		expect(seriesAt(keyAt(A, 'mirrored'))).toBeUndefined();
	});

	it('adds the same title from three sources as three series, each its own', async () => {
		// The same paths at each, so the chapters' URLs are the same too.
		const ids = [];
		for (const source of [A, B, C])
			ids.push(await downloads.addToLibrary(idAt(source, 'thrice'), NOW));
		expect(new Set(ids).size).toBe(3);
		for (const [i, source] of [A, B, C].entries()) {
			expect(seriesAt(keyAt(source, 'thrice'))).toMatchObject({ id: ids[i], in_library: 1 });
			expect(chaptersOf(ids[i])).toHaveLength(3);
		}
		// Added again from any of them: that one, not a fourth.
		expect(await downloads.addToLibrary(idAt(B, 'thrice'), NOW)).toBe(ids[1]);
		// Deleting one and adding it back touches neither of the others.
		await deleteSeries([ids[0]], false, NOW);
		const back = await downloads.addToLibrary(idAt(A, 'thrice'), NOW + 1);
		expect(chaptersOf(back)).toHaveLength(3);
		expect(chaptersOf(ids[1])).toHaveLength(3);
		expect(chaptersOf(ids[2])).toHaveLength(3);
	});

	it('lifts no other source’s series: a deleted mirror stays deleted', async () => {
		const a = await downloads.addToLibrary(idAt(A, 'kept-gone'), NOW);
		const b = await downloads.addToLibrary(idAt(B, 'kept-gone'), NOW);
		await deleteSeries([a, b], false, NOW);
		await downloads.addToLibrary(idAt(C, 'kept-gone'), NOW + 1);
		expect(buried(keyAt(A, 'kept-gone'))).toBe(true);
		expect(buried(keyAt(B, 'kept-gone'))).toBe(true);
		expect(await rescan(B, 'kept-gone')).toMatchObject({ created: false });
		expect(seriesAt(keyAt(B, 'kept-gone'))).toBeUndefined();
	});

	it('adds a series at a source another series moved away from as its own', async () => {
		// MOVE from A to B (doc/MOVE.md): the series is B's, and A's key is a former one.
		const moved = await downloads.addToLibrary(idAt(B, 'moved'), NOW);
		db.prepare(
			`INSERT INTO series_former_keys (series_id, origin_key, left_at) VALUES (?, ?, ?)`
		).run(moved, keyAt(A, 'moved'), NOW);
		// A scan of A's backup entry still finds the moved series.
		expect(await rescan(A, 'moved')).toMatchObject({ created: false });
		expect(seriesAt(keyAt(A, 'moved'))).toBeUndefined();
		// ADD at A is the reader asking for A's: a second series.
		const there = await downloads.addToLibrary(idAt(A, 'moved'), NOW + 1);
		expect(there).not.toBe(moved);
		expect(seriesAt(keyAt(A, 'moved'))!.id).toBe(there);
		expect(seriesAt(keyAt(B, 'moved'))!.id).toBe(moved);
	});

	it('reads online after a delete without lifting, and ADD on that record lifts', async () => {
		const id = await downloads.addToLibrary(idAt(A, 'browsed'), NOW);
		await deleteSeries([id], false, NOW);
		const record = await downloads.addToLibrary(idAt(A, 'browsed'), NOW + 1, true);
		expect(seriesAt(keyAt(A, 'browsed'))).toMatchObject({ id: record, in_library: 0 });
		expect(chaptersOf(record)).toHaveLength(3);
		// Not ADD: the tombstones stay, and a scan still passes the series by.
		expect(buried(keyAt(A, 'browsed'))).toBe(true);
		expect(buried('/chapters/browsed-1')).toBe(true);
		expect(await rescan(A, 'browsed')).toMatchObject({ created: false });
		expect(seriesAt(keyAt(A, 'browsed'))!.in_library).toBe(0);

		expect(await downloads.addToLibrary(idAt(A, 'browsed'), NOW + 2)).toBe(record);
		expect(seriesAt(keyAt(A, 'browsed'))!.in_library).toBe(1);
		expect(buried(keyAt(A, 'browsed'))).toBe(false);
		expect(buried('/chapters/browsed-1')).toBe(false);
	});

	it('ADD on a record read online lifts its own source’s chapters, not a deleted mirror’s', async () => {
		const a = await downloads.addToLibrary(idAt(A, 'lift-here'), NOW);
		const b = await downloads.addToLibrary(idAt(B, 'lift-here'), NOW);
		await deleteSeries([a, b], false, NOW);
		const scopes = () =>
			db
				.prepare(`SELECT scope FROM tombstones WHERE key = ? ORDER BY scope`)
				.all('/chapters/lift-here-1');
		expect(scopes()).toEqual([{ scope: `mihon:${A}` }, { scope: `mihon:${B}` }]);
		const record = await downloads.addToLibrary(idAt(A, 'lift-here'), NOW + 1, true);
		expect(await downloads.addToLibrary(idAt(A, 'lift-here'), NOW + 2)).toBe(record);
		expect(scopes()).toEqual([{ scope: `mihon:${B}` }]);
		expect(buried(keyAt(B, 'lift-here'))).toBe(true);
		expect(await rescan(B, 'lift-here')).toMatchObject({ created: false });
	});

	it('brings back a part of a Work on its own: the Work keeps the others', async () => {
		const parts = [];
		for (const slug of ['part-one', 'part-two', 'part-three'])
			parts.push(await downloads.addToLibrary(idAt(A, slug), NOW));
		const workId = createWork({ seriesIds: parts, name: 'Invented Work', now: NOW }).work.id;
		await deleteSeries([parts[1]], false, NOW);
		const back = await downloads.addToLibrary(idAt(A, 'part-two'), NOW + 1);
		expect(seriesAt(keyAt(A, 'part-two'))!.id).toBe(back);
		expect(workOfSeries(back)).toBeNull();
		expect(workOfSeries(parts[0])?.id).toBe(workId);
		expect(workOfSeries(parts[2])?.id).toBe(workId);
	});

	it('adds again after UNDO of the ADD that brought it back', async () => {
		const id = await downloads.addToLibrary(idAt(A, 'undone'), NOW);
		await deleteSeries([id], false, NOW);
		const back = await downloads.addToLibrary(idAt(A, 'undone'), NOW + 1);
		expect(downloads.undoAdd(back)).toBe(true);
		const again = await downloads.addToLibrary(idAt(A, 'undone'), NOW + 2);
		expect(seriesAt(keyAt(A, 'undone'))!.id).toBe(again);
	});

	it('rejoins the highlights the delete kept', async () => {
		const id = await downloads.addToLibrary(idAt(A, 'marked'), NOW);
		const entry = db
			.prepare(
				`SELECT id, position, label FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`
			)
			.get(id) as { id: number; position: number; label: string };
		const hl = Number(
			db
				.prepare(
					`INSERT INTO highlights (kind, series_id, entry_id, origin_key, number, page, quote,
						series_title, series_kind, entry_label, note, made_at, hidden, copy_path, copy_bytes)
					VALUES ('page', ?, ?, ?, ?, 0, '', 'Invented marked', 'manga', ?, '', ?, 0, '', 0)`
				)
				.run(id, entry.id, keyAt(A, 'marked'), entry.position, entry.label, NOW).lastInsertRowid
		);
		await deleteSeries([id], false, NOW);
		const state = () =>
			db.prepare(`SELECT state, series_id FROM highlights WHERE id = ?`).get(hl) as {
				state: string;
				series_id: number | null;
			};
		expect(state()).toEqual({ state: 'orphan_series', series_id: null });
		const back = await downloads.addToLibrary(idAt(A, 'marked'), NOW + 1);
		expect(state().series_id).toBe(back);
	});
});
