/**
 * A server's book kept offline waits in the download queue (opds/keep.ts;
 * doc/OPDS.md, "Kept offline"; doc/DOWNLOADS.md, "The queue and the worker"):
 * one book of a server at a time, the queue's tries and backoff, TOO BIG final
 * at once and short of the reserve, CANCEL leaving nothing, a restart resuming,
 * and no chapter worker ever taking one. Against the fake Calibre-Web
 * (tests/helpers/opds-server.ts), never a real server. The passes are run by
 * hand (`runKeepOnce`) unless a case is about the lane itself.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	OPDS_PASSWORD,
	OPDS_USER,
	cbzBytes,
	LIBRARY,
	startOpdsServer,
	type OpdsServer
} from './helpers/opds-server';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-opds-keep-'));
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const { getDb } = await import('$lib/server/db');
const { parseAddress } = await import('$lib/opds/address');
const { checkServer } = await import('$lib/opds/check');
const servers = await import('$lib/server/opds/servers');
const client = await import('$lib/server/opds/client');
const library = await import('$lib/server/opds/library');
const keep = await import('$lib/server/opds/keep');
const queue = await import('$lib/server/engine/queue');
const lane = await import('$lib/server/engine/lane');
const backend = await import('$lib/server/engine/backend');
const { reserveOf } = await import('$lib/web/room');
const { keptView } = await import('$lib/library/downloads');

type Found = Extract<Awaited<ReturnType<typeof checkServer>>, { kind: 'found' }>;
const BASIC = { kind: 'basic' as const, user: OPDS_USER, password: OPDS_PASSWORD };
const S3 = LIBRARY[2];

let one: OpdsServer;
let two: OpdsServer;
beforeAll(async () => {
	[one, two] = await Promise.all([
		startOpdsServer({ flavour: 'calibre' }),
		startOpdsServer({ flavour: 'calibre' })
	]);
});
afterAll(async () => {
	await Promise.all([one.close(), two.close()]);
});

/** The fake server's series s3 added from [s]: its key and its books' entries. */
async function seriesOn(s: OpdsServer) {
	const a = parseAddress(s.url);
	if (typeof a === 'string') throw new Error(a);
	const r = await checkServer(a, (u, i) => fetch(u, i), BASIC);
	expect(r.kind).toBe('found');
	const server = servers.addServer(r as Found, '', BASIC);
	const href = `${s.url}/opds/x/series-s3`;
	const id = library.addSeries(server, href, await client.feedOf(server, href));
	const key = library.seriesKey(server, href);
	const books = library.entriesOfBooks(id, key);
	// b31 and b33 are CBZs sent whole, and b32 a CBR sent whole: all three
	// download. b34 (an EPUB) reads nowhere.
	return {
		id,
		key,
		b31: books.get('urn:fake:b31')!.id,
		b32: books.get('urn:fake:b32')!.id,
		b33: books.get('urn:fake:b33')!.id,
		b34: books.get('urn:fake:b34')!.id
	};
}

const rowOf = (entryId: number) =>
	getDb()
		.prepare(
			`SELECT state, tries, failure, next_at AS nextAt FROM download_queue WHERE entry_id = ?`
		)
		.get(entryId) as { state: string; tries: number; failure: string; nextAt: number } | undefined;

const put = (seriesId: number, ...ids: number[]) =>
	queue.putLast(
		ids.map((id) => ({ id, seriesId })),
		Date.now(),
		getDb()
	);

/** A kept book's file: the server's own format's extension, or a CBZ. */
const fileOf = (key: string, entryId: number, ext = 'cbz') =>
	join(library.seriesFolder(key), `${entryId}.${ext}`);

async function until<T>(get: () => T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = get();
		if (ok(v) || Date.now() > end) return v;
		await new Promise((r) => setTimeout(r, 20));
	}
}

beforeEach(() => {
	getDb().exec(`DELETE FROM opds_servers; DELETE FROM series; DELETE FROM tombstones;`);
	keep.forgetKeeps();
	// Every case adds the same series again, whose ids come back: no file of another case may answer for it.
	rmSync(process.env.LIBRARY_ROOT!, { recursive: true, force: true });
	for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) client.forgetServer(id);
	one.setDown(false);
	two.setDown(false);
});
afterEach(async () => {
	await lane.laneOf('opds keep')?.stop();
	queue.setPaused(false);
});

describe('the queue holds a server’s books', () => {
	it('downloads one book of a server at a time, and two servers side by side', async () => {
		const a = await seriesOn(one);
		const b = await seriesOn(two);
		put(a.id, a.b31, a.b33);
		put(b.id, b.b31);
		// One lane a server, by its origin: a's second book waits for its first.
		expect(queue.nextUp(3, Date.now(), getDb(), 'opds').map((r) => r.entryId)).toEqual([
			a.b31,
			b.b31
		]);

		expect(await keep.runKeepOnce(getDb())).toBe(2);
		expect(rowOf(a.b31)).toBeUndefined();
		expect(rowOf(b.b31)).toBeUndefined();
		expect(rowOf(a.b33)).toMatchObject({ state: 'queued', tries: 0 });
		expect(keep.keepState(a.b33)?.state).toBe('running');

		expect(await keep.runKeepOnce(getDb())).toBe(1);
		expect(await keep.runKeepOnce(getDb())).toBe(0);
		expect(Buffer.compare(readFileSync(fileOf(a.key, a.b33)), cbzBytes(S3.books[2]))).toBe(0);
		expect(keep.keepState(a.b31)).toMatchObject({ state: 'done' });
		expect(keep.keptOffline()).toMatchObject({ books: 3 });
	});

	it('tries a failing book MAX_TRIES times, each after the queue’s backoff, then says FAILED', async () => {
		const a = await seriesOn(one);
		put(a.id, a.b31);
		one.setDown(true);
		let at = Date.now();
		for (let n = 1; n < queue.MAX_TRIES; n++) {
			expect(await keep.runKeepOnce(getDb(), at)).toBe(1);
			const r = rowOf(a.b31)!;
			expect(r).toMatchObject({ state: 'queued', tries: n, failure: 'source' });
			// Not before its backoff.
			const wait = r.nextAt - Date.now();
			expect(wait).toBeGreaterThan(queue.backoffMs(n, 'source') - 2000);
			expect(wait).toBeLessThanOrEqual(queue.backoffMs(n, 'source'));
			expect(await keep.runKeepOnce(getDb(), r.nextAt - 1000)).toBe(0);
			at = r.nextAt;
		}
		expect(await keep.runKeepOnce(getDb(), at)).toBe(1);
		expect(rowOf(a.b31)).toMatchObject({ state: 'failed', tries: queue.MAX_TRIES });
		expect(keep.keepState(a.b31)?.state).toBe('failed');
		expect(existsSync(`${fileOf(a.key, a.b31)}.partial`)).toBe(false);

		// TRY AGAIN: its tries afresh.
		one.setDown(false);
		keep.keepBook(a.b31);
		expect(
			(
				await until(
					() => keep.keepState(a.b31),
					(s) => s?.state !== 'running'
				)
			)?.state
		).toBe('done');
	});

	it('refuses a book past the room at once and for good, short of the reserve', async () => {
		const a = await seriesOn(one);
		const room = lane.diskRoom(library.seriesFolder(a.key))!;
		// Less than the disk's free space, but into the reserve every lane keeps.
		const size = Math.round(room.free - reserveOf(room) / 2);
		getDb()
			.prepare(`UPDATE opds_books SET files = json_set(files, '$[0].size', ?) WHERE entry_id = ?`)
			.run(size, a.b31);
		put(a.id, a.b31);
		one.requests.length = 0;
		expect(await keep.runKeepOnce(getDb())).toBe(1);
		expect(rowOf(a.b31)).toMatchObject({ state: 'failed', tries: 1, failure: 'too-big' });
		const s = keep.keepState(a.b31)!;
		expect(s.state).toBe('too-big');
		expect(s.free).toBeGreaterThan(0);
		expect(s.free).toBeLessThan(size);
		// Refused before anything was asked or written.
		expect(one.requests.filter((r) => r.url.includes('/books/'))).toEqual([]);
		expect(existsSync(`${fileOf(a.key, a.b31)}.partial`)).toBe(false);
	});

	it('leaves no row and no file on CANCEL mid-book', async () => {
		keep.forgetKeeps(100);
		const a = await seriesOn(one);
		put(a.id, a.b31);
		const pass = keep.runKeepOnce(getDb());
		await until(
			() => keep.keepState(a.b31)?.got ?? 0,
			(got) => got > 0
		);
		expect(keep.keepState(a.b31)).toMatchObject({ state: 'running' });
		keep.cancelKeep(a.b31);
		await pass;
		expect(rowOf(a.b31)).toBeUndefined();
		expect(keep.keepState(a.b31)?.state).toBe('cancelled');
		expect(existsSync(fileOf(a.key, a.b31))).toBe(false);
		expect(existsSync(`${fileOf(a.key, a.b31)}.partial`)).toBe(false);
	});

	it('leaves no row and no half-written CBR on CANCEL of a book queued but not running', async () => {
		const a = await seriesOn(one);
		put(a.id, a.b32);
		// What a restart leaves of a CBR sent whole: half its file, under its own name.
		mkdirSync(library.seriesFolder(a.key), { recursive: true });
		writeFileSync(`${fileOf(a.key, a.b32, 'cbr')}.partial`, 'half');
		keep.cancelKeep(a.b32);
		expect(rowOf(a.b32)).toBeUndefined();
		expect(keep.keepState(a.b32)?.state).toBe('cancelled');
		expect(existsSync(`${fileOf(a.key, a.b32, 'cbr')}.partial`)).toBe(false);
	});

	it('resumes after a restart: the book left downloading goes back to the queue and finishes', async () => {
		const a = await seriesOn(one);
		put(a.id, a.b31);
		// What a process stopped mid-book leaves: the row downloading, half a file.
		getDb()
			.prepare(
				`UPDATE download_queue SET state = 'downloading', done_pages = 10, pages = 99 WHERE entry_id = ?`
			)
			.run(a.b31);
		mkdirSync(library.seriesFolder(a.key), { recursive: true });
		writeFileSync(`${fileOf(a.key, a.b31)}.partial`, 'half');

		keep.startKeepLane(getDb());
		const s = await until(
			() => keep.keepState(a.b31),
			(x) => x?.state === 'done'
		);
		expect(s?.state).toBe('done');
		expect(rowOf(a.b31)).toBeUndefined();
		expect(Buffer.compare(readFileSync(fileOf(a.key, a.b31)), cbzBytes(S3.books[0]))).toBe(0);
		expect(existsSync(`${fileOf(a.key, a.b31)}.partial`)).toBe(false);
	});

	it('starts the lane on KEEP when nothing runs it', async () => {
		const a = await seriesOn(one);
		expect(lane.laneOf('opds keep')).toBeNull();
		expect(keep.keepBook(a.b31)?.state).toBe('running');
		expect(lane.laneOf('opds keep')).not.toBeNull();
		expect(
			(
				await until(
					() => keep.keepState(a.b31),
					(s) => s?.state === 'done'
				)
			)?.state
		).toBe('done');
	});

	it('goes on while the chapters’ queue is PAUSED', async () => {
		const a = await seriesOn(one);
		queue.setPaused(true);
		put(a.id, a.b31);
		expect(await keep.runKeepOnce(getDb())).toBe(1);
		expect(keep.keepState(a.b31)?.state).toBe('done');
	});
});

describe('the chapters’ lanes never take a book', () => {
	it('sends a server’s book to the OPDS lane, and leaves it off every screen of the chapters’ queue', async () => {
		const a = await seriesOn(one);
		expect(queue.queueKindOf(a.key)).toBe('opds');
		expect(queue.queueKindOf(library.bookKey(a.key, 'urn:fake:b31'))).toBe('opds');
		put(a.id, a.b31);
		expect(queue.queueRows(getDb())).toEqual([]);
		expect(queue.nextUp(3, Date.now(), getDb())).toEqual([]);
		for (const kind of ['manga', 'novel', 'anime'] as const)
			expect(queue.queueOf(kind, getDb())).toEqual([]);
		expect(backend.engineQueue().items).toEqual([]);
		expect(queue.queueRows(getDb(), 'opds').map((r) => r.entryId)).toEqual([a.b31]);
		// The chapters' recovery leaves a book downloading where it is.
		getDb().prepare(`UPDATE download_queue SET state = 'downloading'`).run();
		expect(queue.recover(getDb(), 'manga')).toBe(0);
		expect(rowOf(a.b31)?.state).toBe('downloading');
	});
});

describe('the downloads screen’s books', () => {
	/** What the screen lists for a viewer with reveal off: each book's entry and state, by series. */
	const listed = () =>
		keptView(keep.keptQueue(false)).map((g) => ({
			series: g.series.id,
			keeping: g.keeping,
			books: g.books.map((b) => [b.entryId, b.state])
		}));

	it('lists two servers’ series side by side, each book in the queue’s order, with KEEPING BOOK n OF m', async () => {
		const a = await seriesOn(one);
		const b = await seriesOn(two);
		put(a.id, a.b31, a.b33);
		put(b.id, b.b31);
		expect(listed()).toEqual([
			{
				series: a.id,
				keeping: { at: 0, of: 2 },
				books: [
					[a.b31, 'queued'],
					[a.b33, 'queued']
				]
			},
			{ series: b.id, keeping: { at: 0, of: 1 }, books: [[b.b31, 'queued']] }
		]);
		// A series' place is its first book's: b's book put before a's second.
		getDb().exec(`DELETE FROM download_queue`);
		put(a.id, a.b31);
		put(b.id, b.b31);
		put(a.id, a.b33);
		expect(listed().map((g) => [g.series, g.books.map(([id]) => id)])).toEqual([
			[a.id, [a.b31, a.b33]],
			[b.id, [b.b31]]
		]);
		// One kept: the next is book 2 of 2.
		expect(await keep.runKeepOnce(getDb())).toBe(2);
		expect(listed()).toEqual([
			{ series: a.id, keeping: { at: 1, of: 2 }, books: [[a.b33, 'queued']] }
		]);
		// Named as the series page names them: its title, and each book's number and name.
		const [only] = keep.keptQueue(false);
		expect(only).toMatchObject({
			label: '3',
			name: 'Quiet Orchard Vol. 3',
			series: { title: 'Quiet Orchard', hidden: false, opens: true }
		});
	});

	it('says how much of the book downloading has come, while its server holds the rest', async () => {
		const held = await startOpdsServer({ flavour: 'calibre', hold: true });
		try {
			const a = await seriesOn(held);
			put(a.id, a.b31, a.b33);
			const pass = keep.runKeepOnce(getDb());
			await until(
				() => held.held(),
				(n) => n > 0
			);
			const [first, second] = keep.keptQueue(false);
			expect(first).toMatchObject({ entryId: a.b31, state: 'downloading', got: 0 });
			// The file's size, as the feed gave it, is what it sets out to fetch.
			expect(first.total).toBe(cbzBytes(S3.books[0]).length);
			expect(second).toMatchObject({ entryId: a.b33, state: 'queued' });
			expect(keptView([first, second])[0].active).toBe(true);
			held.release();
			await pass;
			expect(keep.keptQueue(false).map((b) => [b.entryId, b.state])).toEqual([[a.b33, 'queued']]);
		} finally {
			held.release();
			await held.close();
		}
	});

	it('lists a book that failed its tries and one TOO BIG, each kept in the queue as FAILED', async () => {
		const a = await seriesOn(one);
		const room = lane.diskRoom(library.seriesFolder(a.key))!;
		getDb()
			.prepare(`UPDATE opds_books SET files = json_set(files, '$[0].size', ?) WHERE entry_id = ?`)
			.run(Math.round(room.free), a.b33);
		put(a.id, a.b31, a.b33);
		one.setDown(true);
		let at = Date.now();
		for (let n = 1; n <= queue.MAX_TRIES; n++) {
			await keep.runKeepOnce(getDb(), at);
			at = Math.max(rowOf(a.b31)?.nextAt ?? 0, rowOf(a.b33)?.nextAt ?? 0, at);
		}
		expect(rowOf(a.b31)).toMatchObject({ state: 'failed', tries: queue.MAX_TRIES });
		// Its server's next book, once the first has failed: past the room, at once.
		expect(await keep.runKeepOnce(getDb(), at)).toBe(1);
		expect(rowOf(a.b33)).toMatchObject({ state: 'failed', failure: 'too-big' });
		const [g] = keptView(keep.keptQueue(false));
		expect(g.books.map((b) => [b.entryId, b.state, b.tries])).toEqual([
			[a.b31, 'failed', queue.MAX_TRIES],
			[a.b33, 'too-big', 1]
		]);
		// None waits: no KEEPING BOOK n OF m, and the two failed.
		expect(g.keeping).toBeNull();
		expect(g.failed).toBe(2);
		expect(g.active).toBe(false);
	});

	it('CANCEL N on a series leaves none of its books in the queue, and the other series’ where they were', async () => {
		const a = await seriesOn(one);
		const b = await seriesOn(two);
		put(a.id, a.b31, a.b33);
		put(b.id, b.b31);
		keep.cancelSeriesKeep(a.id);
		expect(listed().map((g) => g.series)).toEqual([b.id]);
		expect(rowOf(a.b31)).toBeUndefined();
		expect(rowOf(a.b33)).toBeUndefined();
		expect(rowOf(b.b31)).toMatchObject({ state: 'queued' });
	});
});

describe('KEEP OFFLINE on a series', () => {
	it('counts its books from the queue and the library alone, so the count holds across a restart', async () => {
		const a = await seriesOn(one);
		keep.keepSeries(a.id);
		// Stopped before its first tick: the passes are this case's, and its memory is never read.
		await lane.laneOf('opds keep')?.stop();
		expect(keep.seriesKeepState(a.id)).toMatchObject({ at: 0, of: 3 });
		await keep.runKeepOnce(getDb());
		const mid = keep.seriesKeepState(a.id);
		expect(mid).toMatchObject({ at: 1, of: 3 });
		expect(mid?.book?.entryId).toBe(a.b32);
		await keep.runKeepOnce(getDb());
		expect(keep.seriesKeepState(a.id)).toMatchObject({ at: 2, of: 3 });
		await keep.runKeepOnce(getDb());
		expect(keep.seriesKeepState(a.id)).toBeNull();
		expect(keep.keptOffline()).toMatchObject({ books: 3 });
	});

	it('counts a book kept again after REMOVE BOOKS KEPT OFFLINE in KEEPING BOOK n OF m', async () => {
		const a = await seriesOn(one);
		keep.keepSeries(a.id);
		await lane.laneOf('opds keep')?.stop();
		await keep.runKeepOnce(getDb());
		await keep.runKeepOnce(getDb());
		await keep.runKeepOnce(getDb());
		expect(keep.seriesKeepState(a.id)).toBeNull();
		// That first keep was an hour ago, so its arrivals cannot tie with this
		// keep's queued_at by landing in the same millisecond.
		getDb()
			.prepare(`UPDATE entries SET arrived_at = arrived_at - 3600000 WHERE id IN (?, ?, ?)`)
			.run(a.b31, a.b32, a.b33);
		expect(keep.forgetKept([a.b31, a.b32, a.b33])).toBe(3);

		keep.keepSeries(a.id);
		await lane.laneOf('opds keep')?.stop();
		expect(keep.seriesKeepState(a.id)).toMatchObject({ at: 0, of: 3 });
		await keep.runKeepOnce(getDb());
		const mid = keep.seriesKeepState(a.id);
		expect(mid).toMatchObject({ at: 1, of: 3 });
		expect(mid?.book?.entryId).toBe(a.b32);
		await keep.runKeepOnce(getDb());
		expect(keep.seriesKeepState(a.id)).toMatchObject({ at: 2, of: 3 });
		await keep.runKeepOnce(getDb());
		expect(keep.seriesKeepState(a.id)).toBeNull();
		expect(keep.keptOffline()).toMatchObject({ books: 3 });
	});
});
