import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

/** The edition the lanes run as: a computer's, but where a case says a tab. */
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' | 'local' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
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
			// Answered, not destroyed: a page refused at the port marks the engine down.
			for (const r of held) r.writeHead(200).end();
			process.env.ENGINE_URL = real;
			await new Promise((r) => server.close(r));
		}
	});

	/**
	 * The engine's down mark is set by a call of engine/client.ts' refused at the
	 * port (`unreachable`), or by a page refused there (`markEngineDown`, from
	 * `pageAt`), and cleared by the next call that answers: driven here through
	 * `load`, against an address nothing listens on, then against an engine that
	 * answers. The held pages are answered at the end, never destroyed, so no
	 * mark outlives the case.
	 */
	async function heldPage(
		run: (o: {
			/** Asks for a page that never comes, with the reading its chapter's try took, if given. */
			ask: (waitMs: number, downMark?: number) => Promise<unknown>;
			/** The client's count of down marks, as `downloadChapter` reads it at a try's start. */
			downMark: () => number;
			markDown: () => Promise<void>;
			answer: () => Promise<void>;
		}) => Promise<void>
	) {
		vi.useRealTimers();
		const { createServer } = await import('node:http');
		const held: import('node:http').ServerResponse[] = [];
		const server = createServer((req, res) => {
			if (req.url === '/image/slow') held.push(res);
			else res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const port = (server.address() as import('node:net').AddressInfo).port;
		const engine = `http://127.0.0.1:${port}`;
		const real = process.env.ENGINE_URL;
		const { fetchPage } = await import('$lib/server/engine/worker');
		const client = await import('$lib/server/engine/client');
		const post = async (at: string) => {
			process.env.ENGINE_URL = at;
			await client.load(new Uint8Array([1]), 1000).catch(() => {});
			process.env.ENGINE_URL = engine;
		};
		process.env.ENGINE_URL = engine;
		try {
			await post(engine);
			expect(client.engineDownSince()).toBeNull();
			await run({
				ask: (waitMs, downMark) =>
					fetchPage(`${engine}/image/slow`, true, waitMs, downMark).catch((e: unknown) => e),
				downMark: () => client.engineDownMark(),
				markDown: async () => {
					await post('http://127.0.0.1:1');
					expect(client.engineDownSince()).not.toBeNull();
				},
				answer: async () => {
					await post(engine);
					expect(client.engineDownSince()).toBeNull();
				}
			});
		} finally {
			await post(engine);
			for (const r of held) r.writeHead(200).end();
			process.env.ENGINE_URL = real;
			await new Promise((r) => server.close(r));
		}
	}

	it('a page that never comes while the engine was marked down since the ask is a wait, not a try', async () => {
		await heldPage(async ({ ask, markDown }) => {
			const late = ask(400);
			await markDown();
			const e = await late;
			expect(e).toMatchObject({ failure: 'down' });
			// `runOnce` settles a `down` as a wait with no try spent ('an engine that
			// is not answering spends no try', above; downloads-editions-db's tab).
			expect((e as Error).message).toMatch(/stopped answering/);
		});
	});

	it('a mark set and cleared again inside the wait still makes it a wait', async () => {
		await heldPage(async ({ ask, markDown, answer }) => {
			// The mark stands for a good part of the wait before an answer clears it;
			// the case below clears it at once.
			const late = ask(1600);
			await markDown();
			await new Promise((r) => setTimeout(r, 450));
			await answer();
			expect(await late).toMatchObject({ failure: 'down' });
		});
	});

	it('a mark set and cleared at once inside the wait is seen, however briefly it stood', async () => {
		await heldPage(async ({ ask, markDown, answer }) => {
			// Nothing between the refusal and the answer: the mark stands for the
			// few milliseconds of one call to the engine.
			const late = ask(2000);
			await markDown();
			await answer();
			expect(await late).toMatchObject({ failure: 'down' });
		});
	});

	it('a page asked again while the mark its try met still stands is a wait: the try’s reading, not the ask’s', async () => {
		await heldPage(async ({ ask, downMark, markDown }) => {
			// The reading `downloadChapter` took when the try began, before the
			// first attempt's wait met the mark; the second attempt asks with it.
			const reading = downMark();
			await markDown();
			const e = await ask(300, reading);
			expect(e).toMatchObject({ failure: 'down' });
			expect((e as Error).message).toMatch(/stopped answering/);
		});
	});

	it('a mark left from before the ask is not this page’s: the source’s try', async () => {
		await heldPage(async ({ ask, markDown }) => {
			// Nothing has answered since, so it still stands, for as long as no call is made.
			await markDown();
			const e = await ask(300);
			expect(e).toMatchObject({ failure: 'source' });
			expect((e as Error).message).toMatch(/didn’t come/);
		});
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

describe('one room rule for every lane', () => {
	const MB = 1024 * 1024;
	let made = 0;
	/** A row in the queue, of a series of [key]'s family. */
	function queued(key: string): number {
		const root = ensureRoot(db, 'Mihon', join(library, 'Mihon'), false);
		const n = ++made;
		const series = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, 'A Room Series', 'manga', 1, ?)`
			)
			.run(root, `${key}${n}`).lastInsertRowid as number;
		const id = db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, available, source_url) VALUES (?, 1, 'Ch. 1', 1, 0, ?)`
			)
			.run(series, `/room/${n}`).lastInsertRowid as number;
		expect(queue.enqueue([id], 1, db)).toBe(1);
		return id;
	}
	const row = (id: number) => queue.queueRows(db).find((r) => r.entryId === id);
	/** A file here: what a REMOVE takes away. */
	function aFile(): number {
		const root = ensureRoot(db, 'Mihon', join(library, 'Mihon'), false);
		const series = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, 'A Kept Series', 'manga', 1, NULL)`
			)
			.run(root).lastInsertRowid as number;
		return db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, available, file) VALUES (?, 1, 'Ch. 1', 1, 1, 'c1.cbz')`
			)
			.run(series).lastInsertRowid as number;
	}
	let room: { used: number; free: number } | null;
	const read = async () => room;

	beforeEach(() => {
		vi.useRealTimers();
		on.edition = 'self';
		lane.roomMayHaveCome();
		db.exec(`DELETE FROM download_queue`);
		room = { used: 0, free: 1000 * MB };
	});

	it('lets a write go that fits past the reserve, and holds one that does not', async () => {
		// A tenth of a gigabyte is kept back.
		expect((await lane.askRoom('a', read, db))(900 * MB)).toBe(true);
		expect((await lane.askRoom('a', read, db))(900 * MB + 1)).toBe(false);
	});

	it('a reader that won’t say, or none, is no full device', async () => {
		room = null;
		expect((await lane.askRoom('a', read, db))(10_000 * MB)).toBe(true);
		expect((await lane.askRoom('a', undefined, db))(10_000 * MB)).toBe(true);
	});

	it('after a refused write, holds the lane on the same number, or none, until more than a megabyte more is free', async () => {
		await lane.refuseRoom('a', read, db);
		for (const r of [room, { used: 0, free: 1001 * MB }, null]) {
			room = r;
			expect((await lane.askRoom('a', read, db))(0)).toBe(false);
		}
		room = { used: 0, free: 1001 * MB + 1 };
		expect((await lane.askRoom('a', read, db))(0)).toBe(true);
		// Forgotten once let go: the same number is no refusal any more.
		room = { used: 0, free: 1000 * MB };
		expect((await lane.askRoom('a', read, db))(0)).toBe(true);
	});

	it('after a refused write, a file removed lets the lane go though the number has not moved', async () => {
		const kept = aFile();
		await lane.refuseRoom('a', read, db);
		expect((await lane.askRoom('a', read, db))(0)).toBe(false);
		// One attached since is no removal; the next removal is.
		const more = aFile();
		expect((await lane.askRoom('a', read, db))(0)).toBe(false);
		db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(kept);
		expect((await lane.askRoom('a', read, db))(0)).toBe(true);
		db.prepare(`DELETE FROM entries WHERE id IN (?, ?)`).run(kept, more);
	});

	it('a refusal is its own lane’s; REMOVE and DELETE forget every lane’s', async () => {
		await lane.refuseRoom('a', read, db);
		await lane.refuseRoom('b', read, db);
		expect((await lane.askRoom('c', read, db))(0)).toBe(true);
		expect((await lane.askRoom('a', read, db))(0)).toBe(false);
		lane.roomMayHaveCome();
		expect((await lane.askRoom('a', read, db))(0)).toBe(true);
		expect((await lane.askRoom('b', read, db))(0)).toBe(true);
	});

	it('holds a whole lane on one mark, and lets only its own kind’s rows go', async () => {
		const first = queued('mihon:7303:/room-');
		const second = queued('mihon:7303:/room-');
		const episode = queued('aniyomi:7000:/room-');
		queue.waitFor(episode, 'full', 0, db);
		queue.waitFor(second, 'full', 0, db);
		const ask = (need: number, next = row(first)!) =>
			lane.laneHasRoom({ lane: 'a', kind: 'manga', read, next, need, db });
		expect(await ask(2000 * MB)).toBe(false);
		// The mark moves to the head of the lane: one for the lane, not one per row.
		expect([row(first)?.failure, row(second)?.failure]).toEqual(['full', '']);
		expect(row(first)).toMatchObject({ state: 'queued', tries: 0 });
		expect(await ask(10 * MB)).toBe(true);
		expect([row(first)?.failure, row(second)?.failure]).toEqual(['', '']);
		// An episode that asked more than a chapter waits on.
		expect(row(episode)?.failure).toBe('full');
		expect(queue.waitsForRoom(db)).toBe(true);
		queue.roomCame(db);
		expect(queue.waitsForRoom(db)).toBe(false);
	});

	it('a full storage is said by ENOSPC and SQLITE_FULL everywhere, by an I/O error only where SQLite is the browser’s', () => {
		const said = (code: string) => [
			lane.foundNoRoom({ code }),
			lane.foundNoRoom(new Error('wrapped', { cause: { code } }))
		];
		for (const e of ['self', 'web', 'local'] as const) {
			on.edition = e;
			expect([said('ENOSPC'), said('SQLITE_FULL')]).toEqual([
				[true, true],
				[true, true]
			]);
			expect(said('SQLITE_IOERR_WRITE')).toEqual(e === 'self' ? [false, false] : [true, true]);
			expect(said('EACCES')).toEqual([false, false]);
		}
	});
});
