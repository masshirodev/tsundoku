/**
 * The web edition's cloud services as the library keeps them
 * (src/lib/server/import/cloud.ts; doc/WEB-CLOUD.md, "What the library
 * keeps"): one `cloud_source` row per service, what a scan records, NOT READ
 * and the gone files following reveal, TAKE THE N OUT, REMOVE keeping or
 * taking the series out (remembered by key), and a scan that refuses,
 * saying why, when a service can't be read now. The series are written
 * straight into an in-memory library under `/cloud/<service>`; the titles
 * are invented.
 */
import { describe, expect, it, vi } from 'vitest';

process.env.DATABASE_PATH = ':memory:';

// The mount under `/cloud/<service>` is the server worker's; here there is no
// such folder to walk, so the scan finds no series and records what it was told.
vi.mock('$lib/server/import/folder', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/import/folder')>()),
	pickedSources: () => []
}));

const { getDb } = await import('$lib/server/db');
const {
	chooseCloud,
	cloudBridge,
	cloudRecord,
	cloudRecords,
	keyFolder,
	recordCloudScan,
	removeCloud,
	serviceOfSeries,
	setCloudWay,
	startCloudScan,
	takeOutGone
} = await import('$lib/server/import/cloud');

const db = () => getDb();
const root = Number(
	db().prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Cloud', '/cloud', 0)`).run()
		.lastInsertRowid
);
let n = 0;

/** A series at `path` with one chapter per file. */
function series(path: string, files: string[], o: { hidden?: number } = {}): number {
	const id = Number(
		db()
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, path, hidden)
				VALUES (?, ?, 'manga', 0, ?, ?, ?)`
			)
			.run(root, `Series ${++n}`, `folder:${path}:${n}`, path, o.hidden ?? 0).lastInsertRowid
	);
	files.forEach((file, i) =>
		db()
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, file) VALUES (?, ?, ?, 0, ?)`
			)
			.run(id, i + 1, `Vol. ${i + 1}`, file)
	);
	return id;
}

const reset = () => {
	db().exec(`DELETE FROM series; DELETE FROM cloud_source; DELETE FROM remembered_series;`);
};

const choose = (service: 'drive' | 'dropbox' | 'onedrive' = 'drive') =>
	chooseCloud(
		db(),
		{
			service,
			account: 'reader@example.com',
			way: 'cloud',
			picked: { files: 3, folders: ['Series A'] }
		},
		100
	);

describe('a service’s record', () => {
	it('is kept once per service, chosen again in place', () => {
		reset();
		expect(cloudRecord(db(), 'drive', true)).toBeNull();
		choose();
		chooseCloud(
			db(),
			{
				service: 'drive',
				account: 'other@example.com',
				way: 'copy',
				picked: { files: 5, folders: [] }
			},
			200
		);
		const r = cloudRecord(db(), 'drive', true)!;
		expect(r).toMatchObject({
			service: 'drive',
			account: 'other@example.com',
			way: 'copy',
			picked: { files: 5, folders: [] },
			addedAt: 100,
			readAt: null,
			root: '/cloud/drive',
			series: 0,
			gone: [],
			missing: []
		});
		setCloudWay(db(), 'drive', 'cloud');
		expect(cloudRecord(db(), 'drive', true)!.way).toBe('cloud');
	});

	it('lists the services in the screens’ order', () => {
		reset();
		choose('onedrive');
		choose('drive');
		expect(cloudRecords(db(), true).map((r) => r.service)).toEqual(['drive', 'onedrive']);
	});

	it('refuses a service it doesn’t know', () => {
		expect(() =>
			db().prepare(`INSERT INTO cloud_source (service, added_at) VALUES ('box', 0)`).run()
		).toThrow(/CHECK/);
	});

	it('counts the series and follows reveal for what a path would name', () => {
		reset();
		choose();
		series('/cloud/drive/Series A', ['v01.cbz']);
		series('/cloud/drive/Hidden one', ['v01.cbz'], { hidden: 1 });
		series('/cloud/dropbox/Elsewhere', ['v01.cbz']);
		recordCloudScan(
			db(),
			'drive',
			{
				files: 2,
				bytes: 20,
				notRead: [
					{ path: 'Series A/old.cbr', why: 'cbr' },
					{ path: 'Hidden one/x.pdf', why: 'pdf' }
				],
				gone: [{ path: 'Hidden one/v02.cbz', why: 'gone' }],
				missing: ['/Comics']
			},
			500
		);
		const all = cloudRecord(db(), 'drive', true)!;
		expect(all).toMatchObject({
			series: 2,
			files: 2,
			bytes: 20,
			readAt: 500,
			missing: ['/Comics']
		});
		expect(all.notRead).toHaveLength(2);
		expect(all.gone).toHaveLength(1);
		const seen = cloudRecord(db(), 'drive', false)!;
		expect(seen.series).toBe(1);
		expect(seen.notRead).toEqual([{ path: 'Series A/old.cbr', why: 'cbr' }]);
		expect(seen.gone).toEqual([]);
	});

	it('reads a damaged column as empty', () => {
		reset();
		choose();
		db().prepare(`UPDATE cloud_source SET picked = 'x', gone = '{'`).run();
		const r = cloudRecord(db(), 'drive', true)!;
		expect(r.picked).toEqual({ files: 0, folders: [] });
		expect(r.gone).toEqual([]);
	});
});

describe('TAKE THE N OUT', () => {
	it('takes the gone files’ chapters out, and a series left with none', () => {
		reset();
		choose();
		const a = series('/cloud/drive/Series A', ['v01.cbz', 'v02.cbz']);
		const b = series('/cloud/drive', ['loose.cbz']);
		recordCloudScan(
			db(),
			'drive',
			{
				files: 1,
				bytes: 1,
				notRead: [],
				gone: [
					{ path: 'Series A/v02.cbz', why: 'gone' },
					{ path: 'loose.cbz', why: 'gone' }
				],
				missing: []
			},
			1
		);
		expect(takeOutGone(db(), 'drive', true, 1)).toBe(2);
		const left = db().prepare(`SELECT id FROM series ORDER BY id`).all() as { id: number }[];
		expect(left.map((s) => s.id)).toEqual([a]);
		expect(left.map((s) => s.id)).not.toContain(b);
		expect(cloudRecord(db(), 'drive', true)!.gone).toEqual([]);
		expect(takeOutGone(db(), 'drive', true, 1)).toBe(0);
		expect(takeOutGone(db(), 'dropbox', true, 1)).toBe(0);
	});

	/** A scan that found these paths gone from Google Drive. */
	const goneFound = (paths: string[]) =>
		recordCloudScan(
			db(),
			'drive',
			{
				files: 1,
				bytes: 1,
				notRead: [],
				gone: paths.map((path) => ({ path, why: 'gone' })),
				missing: []
			},
			1
		);
	const chapters = (id: number) =>
		db().prepare(`SELECT file FROM entries WHERE series_id = ? ORDER BY file`).pluck().all(id);
	const listed = () =>
		cloudRecord(db(), 'drive', true)!
			.gone.map((g) => g.path)
			.sort();

	it('takes out only what reveal off showed: a hidden series’ gone file stays, and stays listed', () => {
		reset();
		choose();
		const shown = series('/cloud/drive/Series A', ['v01.cbz', 'v02.cbz']);
		const hidden = series('/cloud/drive/Hidden one', ['v01.cbz', 'v02.cbz'], { hidden: 1 });
		goneFound(['Series A/v02.cbz', 'Hidden one/v02.cbz']);
		// The sheet with reveal off counts one.
		expect(cloudRecord(db(), 'drive', false)!.gone).toHaveLength(1);
		expect(takeOutGone(db(), 'drive', false, 2)).toBe(1);
		expect(chapters(shown)).toEqual(['v01.cbz']);
		expect(chapters(hidden)).toEqual(['v01.cbz', 'v02.cbz']);
		expect(listed()).toEqual(['Hidden one/v02.cbz']);
		// With reveal on, the rest goes, and the list is empty.
		expect(takeOutGone(db(), 'drive', true, 3)).toBe(1);
		expect(chapters(hidden)).toEqual(['v01.cbz']);
		expect(listed()).toEqual([]);
	});

	it('remembers a series it empties, so the same files picked again bring back what was set', async () => {
		const { restoreRemembered } = await import('$lib/server/import/picked');
		reset();
		choose();
		const emptied = series('/cloud/drive/Series A', ['v01.cbz']);
		const partly = series('/cloud/drive/Series B', ['v01.cbz', 'v02.cbz']);
		const key = db().prepare(`SELECT origin_key FROM series WHERE id = ?`).pluck();
		const [emptiedKey, partlyKey] = [key.get(emptied), key.get(partly)] as string[];
		db()
			.prepare(`UPDATE series SET rating = 4, favourite = 1 WHERE id IN (?, ?)`)
			.run(emptied, partly);
		db().prepare(`UPDATE entries SET read_at = 77 WHERE series_id = ?`).run(emptied);
		goneFound(['Series A/v01.cbz', 'Series B/v02.cbz']);
		expect(takeOutGone(db(), 'drive', false, 5)).toBe(2);
		const remembered = db()
			.prepare(`SELECT origin_key, remembered_at FROM remembered_series`)
			.all();
		// A series that keeps a chapter is not remembered: it is still here.
		expect(remembered).toEqual([{ origin_key: emptiedKey, remembered_at: 5 }]);
		expect(chapters(partly)).toEqual(['v01.cbz']);
		expect(key.get(partly)).toBe(partlyKey);

		// The scan finds the same files again: a new series under the same key.
		const back = series('/cloud/drive/Series A', ['v01.cbz']);
		db().prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(emptiedKey, back);
		expect(restoreRemembered(db(), emptiedKey)).toBe(true);
		expect(db().prepare(`SELECT rating, favourite FROM series WHERE id = ?`).get(back)).toEqual({
			rating: 4,
			favourite: 1
		});
		expect(
			db().prepare(`SELECT read_at FROM entries WHERE series_id = ?`).pluck().all(back)
		).toEqual([77]);
	});

	it('brings back no chapter the files did not bring back', async () => {
		const { restoreRemembered } = await import('$lib/server/import/picked');
		reset();
		choose();
		const emptied = series('/cloud/drive/Series A', ['v01.cbz', 'v02.cbz']);
		const k = db()
			.prepare(`SELECT origin_key FROM series WHERE id = ?`)
			.pluck()
			.get(emptied) as string;
		goneFound(['Series A/v01.cbz', 'Series A/v02.cbz']);
		expect(takeOutGone(db(), 'drive', true, 5)).toBe(2);
		// Only one file comes back.
		const back = series('/cloud/drive/Series A', ['v02.cbz']);
		db().prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(k, back);
		expect(restoreRemembered(db(), k)).toBe(true);
		expect(chapters(back)).toEqual(['v02.cbz']);
	});
});

describe('REMOVE', () => {
	it('keeps the series when asked, and forgets the service', () => {
		reset();
		choose();
		series('/cloud/drive/Series A', ['v01.cbz']);
		expect(removeCloud(db(), 'drive', { takeOut: false }, 9)).toEqual([]);
		expect(cloudRecord(db(), 'drive', true)).toBeNull();
		expect(db().prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 1 });
		expect(removeCloud(db(), 'drive', { takeOut: true }, 9)).toEqual([]);
	});

	it('takes its series out, remembered by key, and leaves other services’ alone', () => {
		reset();
		choose();
		const a = series('/cloud/drive/Series A', ['v01.cbz']);
		series('/cloud/dropbox/Series B', ['v01.cbz']);
		expect(removeCloud(db(), 'drive', { takeOut: true }, 9)).toEqual([a]);
		expect(db().prepare(`SELECT path FROM series`).all()).toEqual([
			{ path: '/cloud/dropbox/Series B' }
		]);
		expect(db().prepare(`SELECT COUNT(*) AS n FROM remembered_series`).get()).toEqual({ n: 1 });
	});
});

describe('a series’ service', () => {
	it('is the mount its path is under', () => {
		expect(serviceOfSeries('/cloud/drive/Series A')).toBe('drive');
		expect(serviceOfSeries('/cloud/onedrive')).toBe('onedrive');
		expect(serviceOfSeries('/folders/Comics/A')).toBeNull();
		expect(serviceOfSeries('')).toBeNull();
		expect(keyFolder('dropbox')).toBe('cloud:dropbox');
	});
});

describe('a scan that can’t start', () => {
	const bridge = (o: {
		signIn?: 'ok' | 'signin' | 'signedout' | 'none';
		relist?: () => Promise<never>;
	}) => ({
		state: () => ({ root: '', known: true, readable: true, why: null, files: 0, bytes: 0 }),
		signIn: async () => o.signIn ?? 'ok',
		relist:
			o.relist ??
			(async () => ({ files: [], gone: [], missing: [], counts: { files: 0, bytes: 0 } })),
		copy: () => null,
		keptIds: async () => [],
		fileAt: async () => null
	});

	it('has no bridge outside the web edition', () => {
		expect(cloudBridge()).toBeNull();
	});

	it('refuses a service nothing was picked from', async () => {
		reset();
		expect(await startCloudScan(['drive'], bridge({}))).toEqual({
			started: false,
			message: 'GOOGLE DRIVE · NOTHING PICKED YET'
		});
	});

	it('refuses a service that needs signing in again, before any file is listed', async () => {
		reset();
		choose('dropbox');
		let listed = false;
		const b = bridge({ signIn: 'signin' });
		b.relist = async () => {
			listed = true;
			throw new Error('not asked');
		};
		expect(await startCloudScan(['dropbox'], b)).toEqual({
			started: false,
			message: 'DROPBOX CAN’T BE READ NOW · SIGN IN AGAIN'
		});
		expect(listed).toBe(false);
	});

	it('says a listing refused as SIGN IN AGAIN, anything else as not answering', async () => {
		reset();
		choose('onedrive');
		const signin = bridge({
			relist: async () => {
				throw Object.assign(new Error('401'), { kind: 'signin' });
			}
		});
		expect(await startCloudScan(['onedrive'], signin)).toMatchObject({
			message: 'ONEDRIVE CAN’T BE READ NOW · SIGN IN AGAIN'
		});
		const down = bridge({
			relist: async () => {
				throw Object.assign(new Error('503'), { kind: 'down' });
			}
		});
		expect(await startCloudScan(['onedrive'], down)).toMatchObject({
			message: 'ONEDRIVE ISN’T ANSWERING · TRY AGAIN'
		});
	});

	it('starts once every service answers, and records the scan with the gone files kept', async () => {
		reset();
		choose('drive');
		recordCloudScan(
			db(),
			'drive',
			{ files: 1, bytes: 1, notRead: [], gone: [{ path: 'old.cbz', why: 'gone' }], missing: [] },
			1
		);
		const b = {
			...bridge({}),
			relist: async () => ({
				files: [],
				gone: [
					{ id: 'f9', path: 'old.cbz' },
					{ id: 'f8', path: 'Series A/v02.cbz' }
				],
				missing: [{ path: '/Comics' }],
				counts: { files: 0, bytes: 7 }
			})
		};
		const r = await startCloudScan(['drive'], b);
		expect(r).toMatchObject({ started: true });
		await expect.poll(() => cloudRecord(db(), 'drive', true)!.readAt).toBeGreaterThan(1);
		const after = cloudRecord(db(), 'drive', true)!;
		expect(after.gone.map((g) => g.path)).toEqual(['old.cbz', 'Series A/v02.cbz']);
		expect(after).toMatchObject({ bytes: 7, missing: ['/Comics'] });
	});
});
