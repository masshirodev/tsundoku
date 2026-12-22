import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const library = mkdtempSync(join(tmpdir(), 'tsundoku-shell-lib-'));

const { getDb } = await import('$lib/server/db');
const queue = await import('$lib/server/engine/queue');
const lane = await import('$lib/server/engine/lane');
const { ensureRoot } = await import('$lib/server/import/write');

const db = getDb();

/** The statement `recover` prepares each time it runs, whatever it finds. */
const RECOVER_SQL = `SET state = 'queued', done_pages = 0 WHERE entry_id = ? AND state = 'downloading'`;
/** The statement every pass asks first, through `nextUp`. */
const PASS_SQL = 'FROM download_queue q JOIN series s ON s.id = q.series_id';

/**
 * The library's database, counting what the lane asks of it, and refusing a
 * pass's first question while `refusing`: the database a full disk leaves.
 */
function counted() {
	const n = { recovers: 0, passes: 0, refusing: false };
	const proxy = new Proxy(db, {
		get(target, key) {
			if (key !== 'prepare') {
				const v = Reflect.get(target, key);
				return typeof v === 'function' ? v.bind(target) : v;
			}
			return (sql: string) => {
				if (sql.includes(RECOVER_SQL)) n.recovers++;
				else if (sql.includes(PASS_SQL) && !sql.includes('UPDATE')) {
					// recover reads the rows too, before it prepares its write.
					if (new Error().stack?.includes('recover')) return target.prepare(sql);
					n.passes++;
					if (n.refusing) throw Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' });
				}
				return target.prepare(sql);
			};
		}
	}) as Database.Database;
	return { n, proxy };
}

let warn: ReturnType<typeof vi.spyOn>;
const stops: (() => Promise<void>)[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	vi.useRealTimers();
	warn.mockRestore();
});

describe('one shell for every lane', () => {
	it('puts back what a stopped process left downloading, before the first pass', async () => {
		const order: string[] = [];
		const l = lane.startLane({
			name: 'a lane',
			recover: () => order.push('recover'),
			pass: async () => void order.push('pass')
		});
		stops.push(l.stop);
		expect(order).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		expect(order).toEqual(['recover', 'pass']);
		await vi.advanceTimersByTimeAsync(lane.EVERY_MS);
		// Once at the start: a pass that settled its rows leaves nothing to put back.
		expect(order).toEqual(['recover', 'pass', 'pass']);
	});

	const kinds = [
		[
			'chapters',
			async (d: Database.Database) =>
				(await import('$lib/server/engine/worker')).startWorker(library, () => {}, d),
			1000
		],
		[
			'novels',
			async (d: Database.Database) =>
				(await import('$lib/server/novels/downloader')).startNovelWorker(library, () => {}, d),
			1000
		],
		[
			'episodes',
			async (d: Database.Database) =>
				(await import('$lib/server/anime/download')).startAnimeWorker(library, () => {}, d),
			1500
		]
	] as const;

	it.each(kinds)(
		'%s: a pass that throws waits longer, and the next puts back what it left',
		async (_, start, first) => {
			const { n, proxy } = counted();
			const l = await start(proxy);
			stops.push(l.stop);
			await vi.advanceTimersByTimeAsync(first);
			expect(n).toMatchObject({ recovers: 1, passes: 1 });
			// A pass that settled its rows: the next one puts nothing back.
			n.refusing = true;
			await vi.advanceTimersByTimeAsync(lane.EVERY_MS);
			expect(n).toMatchObject({ recovers: 1, passes: 2 });
			expect(warn).toHaveBeenCalledTimes(1);
			// Not asked again every three seconds: the database won't have mended.
			await vi.advanceTimersByTimeAsync(lane.EVERY_MS * 3);
			expect(n).toMatchObject({ recovers: 1, passes: 2 });
			n.refusing = false;
			await vi.advanceTimersByTimeAsync(lane.AFTER_THROW_MS - lane.EVERY_MS * 3);
			expect(n).toMatchObject({ recovers: 2, passes: 3 });
			// Settled again: no more recovers, and the usual pace.
			await vi.advanceTimersByTimeAsync(lane.EVERY_MS);
			expect(n).toMatchObject({ recovers: 2, passes: 4 });
		}
	);

	it('a second start, as a dev reload makes, stops the first: one timer runs', async () => {
		let passes = 0;
		const spec = { name: 'reloaded', recover: () => {}, pass: async () => void passes++ };
		stops.push(lane.startLane(spec).stop);
		await vi.advanceTimersByTimeAsync(1000);
		expect(passes).toBe(1);
		// A fresh module, as the dev server loads one: its own state, the process's guard.
		vi.resetModules();
		const fresh = await import('$lib/server/engine/lane');
		expect(fresh).not.toBe(lane);
		stops.push(fresh.startLane(spec).stop);
		passes = 0;
		await vi.advanceTimersByTimeAsync(1000 + fresh.EVERY_MS * 3);
		expect(passes).toBe(4);
	});

	it('a second start waits for the first one’s pass before it puts anything back', async () => {
		const order: string[] = [];
		let finish = () => {};
		const slow = new Promise<void>((r) => (finish = r));
		stops.push(
			lane.startLane({
				name: 'slow',
				recover: () => order.push('old recover'),
				pass: async () => {
					order.push('old pass');
					await slow;
					order.push('old pass ends');
				}
			}).stop
		);
		await vi.advanceTimersByTimeAsync(1000);
		stops.push(
			lane.startLane({
				name: 'slow',
				recover: () => order.push('new recover'),
				pass: async () => void order.push('new pass')
			}).stop
		);
		await vi.advanceTimersByTimeAsync(5000);
		const before = [...order];
		finish();
		expect(before).toEqual(['old recover', 'old pass']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(order).toEqual(['old recover', 'old pass', 'old pass ends', 'new recover', 'new pass']);
	});

	it.each(['sveltekit:shutdown', 'SIGTERM'])('%s stops it', async (signal) => {
		let passes = 0;
		lane.startLane({ name: 'stopped', recover: () => {}, pass: async () => void passes++ });
		await vi.advanceTimersByTimeAsync(1000);
		expect(passes).toBe(1);
		process.emit(signal as NodeJS.Signals);
		await vi.advanceTimersByTimeAsync(lane.EVERY_MS * 5);
		expect(passes).toBe(1);
		expect(lane.laneOf('stopped')).toBeNull();
	});

	it('wake runs the next pass now, and once more after one under way', async () => {
		let passes = 0;
		const l = lane.startLane({ name: 'woken', recover: () => {}, pass: async () => void passes++ });
		stops.push(l.stop);
		await vi.advanceTimersByTimeAsync(1000);
		expect(passes).toBe(1);
		l.wake();
		await vi.advanceTimersByTimeAsync(0);
		expect(passes).toBe(2);

		// Woken during a pass: the next starts as it ends, not a tick later.
		let finish = () => {};
		let held = 0;
		const h = lane.startLane({
			name: 'woken while busy',
			recover: () => {},
			pass: () => {
				held++;
				return held === 1 ? new Promise<void>((r) => (finish = r)) : Promise.resolve();
			}
		});
		stops.push(h.stop);
		await vi.advanceTimersByTimeAsync(1000);
		expect(held).toBe(1);
		h.wake();
		finish();
		await vi.advanceTimersByTimeAsync(0);
		expect(held).toBe(2);
	});

	it('wake before the first tick brings the first pass forward', async () => {
		let passes = 0;
		const l = lane.startLane({
			name: 'woken early',
			recover: () => {},
			pass: async () => void passes++
		});
		stops.push(l.stop);
		l.wake();
		await vi.advanceTimersByTimeAsync(0);
		expect(passes).toBe(1);
	});
});

describe('what a failed try does to its row', () => {
	let made = 0;
	/** A chapter in the queue, of a series of a Mihon source. */
	function queued(): number {
		const root = ensureRoot(db, 'Mihon', join(library, 'Mihon'), false);
		const series = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, 'A Shell Series', 'manga', 1, ?)`
			)
			.run(root, `mihon:7302:/shell-${++made}`).lastInsertRowid as number;
		const id = db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, available, source_url) VALUES (?, 1, 'Ch. 1', 1, 0, '/shell/1')`
			)
			.run(series).lastInsertRowid as number;
		expect(queue.enqueue([id], 1, db)).toBe(1);
		return id;
	}
	const row = (id: number) => queue.queueRows(db).find((r) => r.entryId === id);

	it('an engine that is not answering spends no try, and waits DOWN_WAIT_MS', () => {
		const id = queued();
		lane.settleTry({ entryId: id }, 'down', 'no engine', 'down', 1000, db);
		expect(row(id)).toMatchObject({
			state: 'queued',
			tries: 0,
			failure: 'down',
			nextAt: 1000 + queue.DOWN_WAIT_MS
		});
	});

	it('no room spends no try, and is asked again when there is room', () => {
		const id = queued();
		lane.settleTry({ entryId: id }, 'source', 'full', 'full', 1000, db);
		expect(row(id)).toMatchObject({ state: 'queued', tries: 0, failure: 'full', nextAt: 0 });
	});

	it('anything else is a try, with its backoff', () => {
		const id = queued();
		lane.settleTry({ entryId: id }, 'source', 'the site said no', null, 1000, db);
		expect(row(id)).toMatchObject({
			state: 'queued',
			tries: 1,
			failure: 'source',
			nextAt: 1000 + queue.backoffMs(1, 'source')
		});
	});
});

describe('a download’s page in a tab has a time limit', () => {
	it('a page that never comes is the source’s try after PAGE_WAIT_MS, and one that comes is kept', async () => {
		vi.useRealTimers();
		const { createServer } = await import('node:http');
		const held: import('node:http').ServerResponse[] = [];
		const server = createServer((req, res) => {
			if (req.url === '/image/slow') held.push(res);
			else res.writeHead(200, { 'content-type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8]));
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const port = (server.address() as import('node:net').AddressInfo).port;
		const real = process.env.ENGINE_URL;
		process.env.ENGINE_URL = `http://127.0.0.1:${port}`;
		try {
			const { fetchPage, PAGE_WAIT_MS } = await import('$lib/server/engine/worker');
			// Longer than the port's own wait for an engine that is starting (web/engine-port.js).
			expect(PAGE_WAIT_MS).toBeGreaterThan(120_000);
			const page = await fetchPage(`http://127.0.0.1:${port}/image/quick`, true, 200);
			expect([...page]).toEqual([0xff, 0xd8]);
			const late = await fetchPage(`http://127.0.0.1:${port}/image/slow`, true, 200).catch(
				(e: unknown) => e
			);
			expect(held).toHaveLength(1);
			expect(late).toMatchObject({ failure: 'source' });
			expect((late as Error).message).toMatch(/didn’t come/);
		} finally {
			for (const r of held) r.destroy();
			process.env.ENGINE_URL = real;
			await new Promise((r) => server.close(r));
		}
	});
});

describe('one reading of the room', () => {
	it('a computer’s lanes read the disk, with the reserve a tab keeps', async () => {
		const { reserveOf, roomLeft } = await import('$lib/web/room');
		const disk = lane.diskRoom(library);
		expect(disk).not.toBeNull();
		expect(disk!.free).toBeGreaterThan(0);
		expect(disk!.used).toBeGreaterThan(0);
		expect(await lane.roomFor(library)).toEqual(lane.diskRoom(library));
		// A disk keeps back what a browser's share does: never the last 256 MB.
		expect(roomLeft(disk!)).toBe(Math.max(0, Math.round(disk!.free - reserveOf(disk!))));
		expect(reserveOf(disk!)).toBeGreaterThan(0);
	});

	it('a folder the disk can’t say anything of is no reading', async () => {
		const { writeFileSync } = await import('node:fs');
		const file = join(library, 'a-file');
		writeFileSync(file, '');
		expect(lane.diskRoom(join(file, 'under-a-file'))).toBeNull();
	});

	it('an I/O error means no room in a tab only; a computer’s is the disk failing', async () => {
		const { isFull } = await import('$lib/web/room');
		const backup = await import('$lib/server/import/backup');
		for (const code of ['ENOSPC', 'SQLITE_FULL']) {
			expect(isFull({ code })).toBe(true);
			expect(backup.isFull({ code })).toBe(true);
		}
		expect(backup.isFull({ name: 'QuotaExceededError' })).toBe(true);
		for (const code of ['SQLITE_IOERR', 'SQLITE_IOERR_WRITE']) {
			// The tab's lanes: the browser's pool has no other word for a full share.
			expect(isFull({ code })).toBe(true);
			// The backup's upload on a computer (vitest is the self-hosted build).
			expect(backup.isFull({ code })).toBe(false);
		}
		expect(backup.isFull({ code: 'EACCES' })).toBe(false);
	});
});
