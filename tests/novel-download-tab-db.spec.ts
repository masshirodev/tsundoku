/**
 * The novel downloader where the server has no disk of its own, a tab and THIS
 * PHONE (src/lib/server/novels/downloader.ts, `NovelWaits`; doc/DOWNLOADS.md,
 * "In a tab"): no network and no room are waits that spend no try, a refused
 * write leaves nothing half made, and the mark DOWNLOADS' band reads is not
 * taken off and put on by the two workers in turn. With no network wait, a
 * computer's, a source out of reach counts its tries. The fake host is a
 * novel plugin's, as in tests/novel-download-db.spec.ts; titles are invented.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Room } from '$lib/web/room';
import type { Edition } from '$lib/library/start';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-novel-tab-'));
const library = join(work, 'library');
process.env.NOVEL_STORE = join(work, 'store');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const on = vi.hoisted(() => ({
	edition: 'web' as Edition,
	/** The error code a book's write is refused with, once half of it is down. */
	refuse: '',
	/** What the disk says of itself, in bytes, where a case stands it in; else the real one's. */
	disk: null as { used: number; free: number } | null
}));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
vi.mock('node:fs', async (real) => {
	const fs = await real<typeof import('node:fs')>();
	const writeFileSync = (...a: Parameters<typeof fs.writeFileSync>) => {
		if (!on.refuse || !String(a[0]).endsWith('.partial')) return fs.writeFileSync(...a);
		fs.writeFileSync(a[0], 'half a book');
		throw Object.assign(new Error('no room'), { code: on.refuse });
	};
	const statfsSync = ((...a: Parameters<typeof fs.statfsSync>) => {
		if (!on.disk) return fs.statfsSync(...a);
		const bsize = 4096;
		return {
			...fs.statfsSync(...a),
			bsize,
			bavail: Math.floor(on.disk.free / bsize),
			blocks: Math.floor((on.disk.used + on.disk.free) / bsize)
		};
	}) as typeof fs.statfsSync;
	return {
		...fs,
		writeFileSync,
		statfsSync,
		default: { ...fs, writeFileSync, statfsSync }
	};
});

const MB = 1024 * 1024;
let online = true;
let room: Room | null;
let asked: string[] = [];
/** Chapters the source lists after its four, as FOLLOW finds them. */
let extra: { name: string; path: string }[] = [];
/** Run as a chapter is asked for: the network going, the reader pressing. */
let during: (path: string) => void = () => {};
const PLATE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const fakeHost = {
	chapter: async (_file: string, path: string) => {
		asked.push(path);
		during(path);
		if (!online) throw new Error('fetch failed');
		if (path.endsWith('/broken')) throw new Error('www.good.example answered 503');
		return {
			html: `<p>Text of ${path}.</p>${path.endsWith('/1') ? '<img src="/plate.png">' : ''}`,
			url: `https://good.example${path}`
		};
	},
	call: async (_file: string, method: string, args: unknown[]) => {
		if (method !== 'parseNovel') return null;
		return {
			name: `Paper Comet ${args[0]}`,
			path: args[0],
			author: 'Mio Sakuraba',
			genres: 'Fantasy',
			status: 'Ongoing',
			summary: 'Made up.',
			chapters: [
				...['1', '2', '3', 'broken'].map((n, i) => ({
					name: `Chapter ${i + 1}`,
					path: `${args[0]}/${n}`
				})),
				...extra
			]
		};
	}
};
vi.mock('$lib/server/novels/plugins', async (original) => ({
	...(await original<typeof import('$lib/server/novels/plugins')>()),
	novelHost: () => fakeHost
}));
vi.stubGlobal(
	'fetch',
	vi.fn(async () => new Response('no', { status: 404 }))
);

const { getDb } = await import('$lib/server/db');
const queue = await import('$lib/server/engine/queue');
const worker = await import('$lib/server/engine/worker');
const source = await import('$lib/server/novels/source');
const { attachWritten } = await import('$lib/server/import/index');
const { readEpub } = await import('$lib/server/import/epub');
const { runNovelOnce, bookFile } = await import('$lib/server/novels/downloader');
const { checkNovel, novelCheckedAt } = await import('$lib/server/novels/follow');

const db = getDb();
for (const id of ['good', 'fine'])
	db.prepare(
		`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
		VALUES (?, ?, 'https://good.example/', 'en', '1.0.0', 'h1', 0, 0, '')`
	).run(id, `${id} novels`);

let now = 1_000_000;
let written: string[] = [];
let plate: () => Buffer | null = () => PLATE;
const waits = { online: () => online };
const computer = {
	db,
	library,
	now: () => now,
	fetchImage: async () => plate(),
	pause: async () => {},
	arrived: (f: string) => void written.push(f)
};
const tab = { ...computer, room: async () => room, waits };

/** Each case its own novel, so its own book and its own rows. */
let made = 0;
async function novel(plugin = 'good') {
	const path = `/n${++made}`;
	const id = await source.addNovel(
		`ln:${plugin}~${Buffer.from(path).toString('base64url')}`,
		(now += 1000)
	);
	const entry = (n: string | number) =>
		(
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? AND source_url = ?`)
				.get(id, `${path}/${n}`) as { id: number }
		).id;
	return { id, path, entry, book: () => join(library, bookFile(db, id, `${plugin} novels`)) };
}
const row = (id: number) => queue.queueRows(db).find((r) => r.entryId === id);
const marked = () =>
	queue
		.queueRows(db)
		.filter((r) => r.failure === 'full')
		.map((r) => r.entryId);

beforeEach(async () => {
	on.edition = 'web';
	on.refuse = '';
	on.disk = null;
	online = true;
	extra = [];
	during = () => {};
	plate = () => PLATE;
	written = [];
	db.exec(`DELETE FROM download_queue`);
	// A refusal of the case before is over once the browser has more than it had then.
	room = { used: 0, free: 1e15 + made * 10 * MB };
	const n = await novel();
	queue.enqueue([n.entry(2)], now, db);
	expect(await runNovelOnce(tab)).toBe(1);
	room = { used: 0, free: 10_000 * MB };
	asked = [];
	written = [];
});

describe('with no network', () => {
	it('starts nothing over four passes, spends no try, and goes on once it is back', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		online = false;
		for (let i = 0; i < 4; i++) {
			expect(await runNovelOnce(tab)).toBe(0);
			now += 60 * 60_000;
		}
		expect(asked).toEqual([]);
		expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		online = true;
		expect(await runNovelOnce(tab)).toBe(1);
		expect(queue.queueRows(db)).toEqual([]);
	});

	it('going while a chapter is asked for puts it back for 30 s, and asks for no other', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1), n.entry(2), n.entry(3)], now, db);
		during = (path) => {
			if (path.endsWith('/2')) online = false;
		};
		// What came before it went is kept.
		expect(await runNovelOnce(tab)).toBe(1);
		expect(asked).toEqual([`${n.path}/1`, `${n.path}/2`]);
		expect(row(n.entry(2))).toMatchObject({
			state: 'queued',
			tries: 0,
			failure: 'down',
			nextAt: now + 30_000
		});
		expect(row(n.entry(3))).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		during = () => {};
		online = true;
		now += 30_000;
		expect(await runNovelOnce(tab)).toBe(2);
	});

	it('going before a chapter’s picture came puts the chapter back, not into the book without it', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		plate = () => {
			online = false;
			return null;
		};
		expect(await runNovelOnce(tab)).toBe(0);
		expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
		plate = () => PLATE;
		online = true;
		now += 30_000;
		expect(await runNovelOnce(tab)).toBe(1);
		expect(
			[...(await readEpub(n.book())).sizes.keys()].filter((f) => f.includes('/Images/'))
		).toHaveLength(1);
	});

	it('is not what a source’s own error is: with the network on, that counts a try', async () => {
		const n = await novel();
		queue.enqueue([n.entry('broken')], now, db);
		for (let i = 0; i < 3; i++) {
			await runNovelOnce(tab);
			now += 60 * 60_000;
		}
		expect(row(n.entry('broken'))).toMatchObject({ state: 'failed', tries: 3, failure: 'source' });
	});
});

describe('with no room', () => {
	it('fetches nothing, waits as full with no try spent, and goes on when there is room', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1), n.entry(2)], now, db);
		room = { used: 1000 * MB, free: 0 };
		for (let i = 0; i < 4; i++) expect(await runNovelOnce(tab)).toBe(0);
		expect(asked).toEqual([]);
		expect(existsSync(n.book())).toBe(false);
		expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		expect(queue.waitsForRoom(db)).toBe(true);
		room = { used: 500 * MB, free: 500 * MB };
		expect(await runNovelOnce(tab)).toBe(2);
		expect(queue.waitsForRoom(db)).toBe(false);
	});

	it('asks room for a batch of text, not of manga, past the reserve', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1), n.entry(2)], now, db);
		// A tenth of 100 MB is kept back: 2 MB are left, less a byte, then whole.
		room = { used: 88 * MB + 1, free: 12 * MB - 1 };
		expect(await runNovelOnce(tab)).toBe(0);
		room = { used: 88 * MB, free: 12 * MB };
		expect(await runNovelOnce(tab)).toBe(2);
	});

	it.each([
		['attached', true],
		['written and not attached yet', false]
	])('counts the whole book again, %s, beside what the batch adds', async (_, attach) => {
		const n = await novel();
		// A picture makes the book weigh 6 MB: one chapter of it, so the next is guessed as much.
		plate = () => Buffer.concat([PLATE, Buffer.alloc(6 * MB, 7)]);
		queue.enqueue([n.entry(1)], now, db);
		expect(await runNovelOnce(tab)).toBe(1);
		if (attach) expect(await attachWritten(library, written, now)).toEqual([]);
		const size = statSync(n.book()).size;
		expect(size).toBeGreaterThan(6 * MB);
		queue.enqueue([n.entry(2)], now, db);
		const total = 1000 * MB;
		const free = total / 10 + 2 * size;
		room = { used: total - free + 1, free: free - 1 };
		expect(await runNovelOnce(tab)).toBe(0);
		expect(marked()).toEqual([n.entry(2)]);
		room = { used: total - free, free };
		expect(await runNovelOnce(tab)).toBe(1);
	});

	it('a browser that won’t say its room is not a full one', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		room = null;
		expect(await runNovelOnce(tab)).toBe(1);
	});

	it('holds back the novel that doesn’t fit, not another plugin’s that does', async () => {
		const big = await novel();
		plate = () => Buffer.concat([PLATE, Buffer.alloc(20 * MB, 7)]);
		queue.enqueue([big.entry(1)], now, db);
		expect(await runNovelOnce(tab)).toBe(1);
		const small = await novel('fine');
		queue.enqueue([big.entry(2), small.entry(2)], now, db);
		asked = [];
		room = { used: 890 * MB, free: 110 * MB };
		expect(await runNovelOnce(tab)).toBe(1);
		expect(asked).toEqual([`${small.path}/2`]);
		// Something went, so the queue doesn't stand still: no mark until nothing does.
		expect(row(big.entry(2))).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		await runNovelOnce(tab);
		expect(marked()).toEqual([big.entry(2)]);
	});

	it('a chapter taken out of the queue while the room is asked for is left alone', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		const leaving = {
			...tab,
			room: async () => {
				queue.dequeue([n.entry(1)], db);
				return room;
			}
		};
		expect(await runNovelOnce(leaving)).toBe(0);
		expect(asked).toEqual([]);
	});
});

describe('a refused write', () => {
	it.each(['ENOSPC', 'SQLITE_IOERR', 'SQLITE_IOERR_WRITE', 'SQLITE_FULL'])(
		'with %s: the whole batch waits, no try spent, no half book, and not asked again until more is free',
		async (code) => {
			const n = await novel();
			queue.enqueue([n.entry(1), n.entry(2)], now, db);
			on.refuse = code;
			expect(await runNovelOnce(tab)).toBe(0);
			for (const c of [1, 2])
				expect(row(n.entry(c))).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			expect(existsSync(`${n.book()}.partial`)).toBe(false);
			expect(existsSync(n.book())).toBe(false);
			// Asked for nothing while the browser says what it said, or will not say.
			on.refuse = '';
			asked = [];
			const said = room!;
			for (const r of [said, said, null]) {
				room = r;
				expect(await runNovelOnce(tab)).toBe(0);
			}
			expect(asked).toEqual([]);
			expect(marked()).toHaveLength(2);
			room = { used: 0, free: said.free + 2 * MB };
			expect(await runNovelOnce(tab)).toBe(2);
			expect(marked()).toEqual([]);
		}
	);

	it('is forgotten once a file here is removed, though the browser’s number has not moved', async () => {
		const old = await novel();
		queue.enqueue([old.entry(2)], now, db);
		expect(await runNovelOnce(tab)).toBe(1);
		expect(await attachWritten(library, written, now)).toEqual([]);
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		on.refuse = 'SQLITE_FULL';
		expect(await runNovelOnce(tab)).toBe(0);
		on.refuse = '';
		expect(await runNovelOnce(tab)).toBe(0);
		db.prepare(`UPDATE entries SET available = 0, file = '' WHERE id = ?`).run(old.entry(2));
		expect(await runNovelOnce(tab)).toBe(1);
	});

	it('for another reason than room is a failure, as anywhere', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		on.refuse = 'EACCES';
		expect(await runNovelOnce(tab)).toBe(0);
		expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 1, failure: 'disk' });
	});
});

describe('FOLLOW rewriting a book whose places moved', () => {
	it.each(['web', 'local'] as const)(
		'in %s: a rewrite refused for room leaves no half book beside the book, which stays as it was',
		async (edition) => {
			on.edition = edition;
			const n = await novel();
			queue.enqueue([n.entry(1)], now, db);
			expect(await runNovelOnce(tab)).toBe(1);
			expect(await attachWritten(library, written, now)).toEqual([]);
			// Unnumbered, after Chapter 4: new, so nothing moves and the book is not rewritten.
			extra = [{ name: 'Interlude', path: `${n.path}/inter` }];
			expect(await checkNovel(n.id, (now += 1000), db)).toEqual({ added: 1, queued: 0 });
			const was = readFileSync(n.book());
			// A side story before it: the two share the gap, and the interlude moves.
			extra = [{ name: 'Aside', path: `${n.path}/aside` }, ...extra];
			on.refuse = 'SQLITE_FULL';
			await expect(checkNovel(n.id, (now += 1000), db)).rejects.toThrow(
				'The book couldn’t be written'
			);
			expect(existsSync(`${n.book()}.partial`)).toBe(false);
			expect(readFileSync(n.book()).equals(was)).toBe(true);
			// The rows took the new place before the write was refused.
			expect(
				(
					db.prepare(`SELECT position FROM entries WHERE id = ?`).get(n.entry('inter')) as {
						position: number;
					}
				).position
			).toBeCloseTo(4.002);
		}
	);
});

describe('FOLLOW rewriting a book that does not hold its rows’ places', () => {
	/** Each chapter the book's manifest names, by its path at the source, at the place it gives. */
	const places = async (book: string) =>
		Object.fromEntries(
			(((await readEpub(book)).novel?.chapters ?? []) as { path: string; position: number }[]).map(
				(c) => [c.path, c.position]
			)
		);
	const at = (id: number) =>
		(db.prepare(`SELECT position FROM entries WHERE id = ?`).get(id) as { position: number })
			.position;

	it.each(['web', 'local'] as const)(
		'in %s: a rewrite refused for room is made at the next check, though nothing moved since',
		async (edition) => {
			on.edition = edition;
			const n = await novel();
			queue.enqueue([n.entry(1)], now, db);
			expect(await runNovelOnce(tab)).toBe(1);
			expect(await attachWritten(library, written.splice(0), now)).toEqual([]);
			// Unnumbered, after Chapter 4, and downloaded: the book names it at its place.
			extra = [{ name: 'Interlude', path: `${n.path}/inter` }];
			expect(await checkNovel(n.id, (now += 1000), db)).toEqual({ added: 1, queued: 0 });
			queue.enqueue([n.entry('inter')], now, db);
			expect(await runNovelOnce(tab)).toBe(1);
			expect(await attachWritten(library, written.splice(0), now)).toEqual([]);
			const first = at(n.entry('inter'));
			expect((await places(n.book()))[`${n.path}/inter`]).toBe(first);
			// A side story before it: the interlude moves, and the book's rewrite is refused.
			extra = [{ name: 'Aside', path: `${n.path}/aside` }, ...extra];
			on.refuse = 'SQLITE_FULL';
			const refused = (now += 1000);
			await expect(checkNovel(n.id, refused, db)).rejects.toThrow('The book couldn’t be written');
			expect(at(n.entry('inter'))).toBeCloseTo(4.002);
			expect((await places(n.book()))[`${n.path}/inter`]).toBe(first);
			// The plugin was asked: the check is recorded, refused rewrite or not.
			expect(novelCheckedAt(n.id, db)).toBe(refused);
			// Room again. The next check finds nothing moved, and the book still says the old place.
			on.refuse = '';
			const next = (now += 6 * 60 * 60 * 1000);
			expect(await checkNovel(n.id, next, db)).toEqual({ added: 0, queued: 0 });
			expect(novelCheckedAt(n.id, db)).toBe(next);
			const book = await places(n.book());
			expect(book[`${n.path}/inter`]).toBe(at(n.entry('inter')));
			expect(book[`${n.path}/aside`]).toBe(at(n.entry('aside')));
			// What the book held, it still holds.
			const docs = (await readEpub(n.book()))
				.novel!.chapters.filter((c) => c.href)
				.map((c) => c.path);
			expect(docs.sort()).toEqual([`${n.path}/1`, `${n.path}/inter`].sort());
		}
	);

	it.each(['web', 'local'] as const)(
		'in %s: a rewrite refused again keeps no check from queueing, or REFRESH from adding, what it found',
		async (edition) => {
			on.edition = edition;
			const n = await novel();
			db.prepare('UPDATE series SET followed_at = ? WHERE id = ?').run(now, n.id);
			const rowsOf = (id: number) => queue.queueRows(db).filter((r) => r.entryId === id);
			queue.enqueue([n.entry(1)], now, db);
			expect(await runNovelOnce(tab)).toBe(1);
			expect(await attachWritten(library, written.splice(0), now)).toEqual([]);
			// Followed, the interlude is queued by its check and downloaded: the book names it.
			extra = [{ name: 'Interlude', path: `${n.path}/inter` }];
			expect(await checkNovel(n.id, (now += 1000), db)).toEqual({ added: 1, queued: 1 });
			expect(await runNovelOnce(tab)).toBe(1);
			expect(await attachWritten(library, written.splice(0), now)).toEqual([]);
			expect((await places(n.book()))[`${n.path}/inter`]).toBe(at(n.entry('inter')));
			// The side story moves the interlude, and the rewrite is refused: still said, but
			// only after the side story is queued.
			extra = [{ name: 'Aside', path: `${n.path}/aside` }, ...extra];
			on.refuse = 'SQLITE_FULL';
			await expect(checkNovel(n.id, (now += 1000), db)).rejects.toThrow(
				'The book couldn’t be written'
			);
			expect(rowsOf(n.entry('aside'))).toHaveLength(1);
			// Six hours later, room still short: the rewrite is tried again and refused again, and
			// the chapter the source lists now is queued all the same.
			extra = [...extra, { name: 'Epilogue', path: `${n.path}/epi` }];
			expect(await checkNovel(n.id, (now += 6 * 60 * 60 * 1000), db)).toEqual({
				added: 1,
				queued: 1
			});
			expect(rowsOf(n.entry('epi'))).toHaveLength(1);
			// Nothing moved this time, and the book is still out of step: its rewrite was refused.
			expect((await places(n.book()))[`${n.path}/inter`]).not.toBe(at(n.entry('inter')));
			expect(existsSync(`${n.book()}.partial`)).toBe(false);
			// REFRESH asks the same, queueing nothing: it reports what it added.
			extra = [...extra, { name: 'Coda', path: `${n.path}/coda` }];
			expect(await checkNovel(n.id, (now += 1000), db, { queue: false })).toEqual({
				added: 1,
				queued: 0
			});
			expect(rowsOf(n.entry('coda'))).toHaveLength(0);
			// Room again: the book is written, and the chapter is queued once.
			on.refuse = '';
			expect(await checkNovel(n.id, (now += 6 * 60 * 60 * 1000), db)).toEqual({
				added: 0,
				queued: 0
			});
			expect((await places(n.book()))[`${n.path}/inter`]).toBe(at(n.entry('inter')));
			expect(rowsOf(n.entry('epi'))).toHaveLength(1);
		}
	);

	it('a check that finds the book holding its rows’ places leaves it byte for byte', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		expect(await runNovelOnce(tab)).toBe(1);
		expect(await attachWritten(library, written.splice(0), now)).toEqual([]);
		const was = readFileSync(n.book());
		expect(await checkNovel(n.id, (now += 1000), db)).toEqual({ added: 0, queued: 0 });
		expect(readFileSync(n.book()).equals(was)).toBe(true);
		// A new chapter the book does not name yet is no difference: it is named at its own write.
		extra = [{ name: 'Interlude', path: `${n.path}/inter` }];
		expect(await checkNovel(n.id, (now += 1000), db)).toEqual({ added: 1, queued: 0 });
		expect(readFileSync(n.book()).equals(was)).toBe(true);
		expect(await places(n.book())).not.toHaveProperty(`${n.path}/inter`);
		// The check did ask the plugin each time.
		expect(novelCheckedAt(n.id, db)).toBe(now);
	});
});

describe('a database too full even to say a chapter waits', () => {
	it('gives the chapter back at the next pass, rather than leave it DOWNLOADING', async () => {
		const n = await novel();
		queue.enqueue([n.entry(2)], Date.now(), db);
		on.refuse = 'SQLITE_FULL';
		let refusing = true;
		const full = new Proxy(db, {
			get(target, key) {
				if (key !== 'prepare') {
					const v = Reflect.get(target, key);
					return typeof v === 'function' ? v.bind(target) : v;
				}
				return (sql: string) => {
					if (refusing && sql.includes(`SET state = 'queued', failure = ?`))
						throw Object.assign(new Error('full'), { code: 'SQLITE_FULL' });
					return target.prepare(sql);
				};
			}
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.useFakeTimers();
		try {
			vi.resetModules();
			const fresh = await import('$lib/server/novels/downloader');
			fresh.startNovelWorker(library, () => {}, full);
			await vi.advanceTimersByTimeAsync(1500);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(row(n.entry(2))).toMatchObject({ state: 'downloading' });
			refusing = false;
			// A pass that threw is followed by a longer wait (engine/lane.ts): not yet.
			await vi.advanceTimersByTimeAsync(3000);
			expect(row(n.entry(2))).toMatchObject({ state: 'downloading' });
			await vi.advanceTimersByTimeAsync(30_000);
			expect(row(n.entry(2))).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			expect(asked).toHaveLength(1);
		} finally {
			vi.useRealTimers();
			warn.mockRestore();
		}
	});
});

describe('beside the engine’s worker, NO ROOM LEFT does not come and go', () => {
	let strips = 0;
	/** A manga's chapter in the queue, of a source nothing here can ask. */
	function manga(): number {
		const k = ++strips;
		const root = (db.prepare(`SELECT MIN(id) AS id FROM roots`).get() as { id: number }).id;
		const series = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, ?, 'manga', 1, ?)`
			)
			.run(root, `A Strip ${k}`, `mihon:7301:/strip-${k}`).lastInsertRowid as number;
		const id = db
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, available, source_url) VALUES (?, 1, 'Ch. 1', 1, 0, ?)`
			)
			.run(series, `/strip-${k}/1`).lastInsertRowid as number;
		expect(queue.enqueue([id], now, db)).toBe(1);
		return id;
	}
	const mangaPass = () =>
		worker.runOnce({ db, library, now: () => now, room: async () => room, waits } as Parameters<
			typeof worker.runOnce
		>[0]);

	it('both waiting: each leaves the other’s mark, pass after pass', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		const m = manga();
		room = { used: 1000 * MB, free: 0 };
		await mangaPass();
		await runNovelOnce(tab);
		const seen: number[][] = [];
		for (let i = 0; i < 4; i++) {
			await mangaPass();
			seen.push(marked());
			await runNovelOnce(tab);
			seen.push(marked());
		}
		expect(new Set(seen.map(String))).toEqual(new Set([String([n.entry(1), m])]));
	});

	it('a novel that goes takes the mark off novels only', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		const m = manga();
		queue.waitFor(n.entry(1), 'full', 0, db);
		queue.waitFor(m, 'full', 0, db);
		expect(await runNovelOnce(tab)).toBe(1);
		expect(marked()).toEqual([m]);
	});

	it('a manga going: the novel waits without the mark, and takes it once the manga is done', async () => {
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		const m = manga();
		room = { used: 1000 * MB, free: 0 };
		db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`).run(m);
		for (let i = 0; i < 3; i++) {
			// What the engine's worker does as it starts each chapter.
			queue.roomCame(db);
			expect(await runNovelOnce(tab)).toBe(0);
			expect(marked()).toEqual([]);
		}
		expect(asked).toEqual([]);
		db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(m);
		await runNovelOnce(tab);
		expect(marked()).toEqual([n.entry(1)]);
	});
});

describe('on a computer, with no network to wait for', () => {
	it('a source out of reach counts its tries; a write refused for room waits, and one the disk failed counts', async () => {
		on.edition = 'self';
		const n = await novel();
		queue.enqueue([n.entry(1)], now, db);
		online = false;
		for (let i = 0; i < 3; i++) {
			await runNovelOnce(computer);
			now += 60 * 60_000;
		}
		expect(row(n.entry(1))).toMatchObject({ state: 'failed', tries: 3, failure: 'source' });
		online = true;
		queue.retry([n.entry(1)], db);
		// No room is no fault of the chapter's here either (tests/novel-download-db.spec.ts).
		on.refuse = 'ENOSPC';
		await runNovelOnce(computer);
		expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		// An I/O error on a computer is the disk failing, not a full one.
		worker.roomMayHaveCome();
		on.refuse = 'SQLITE_IOERR';
		for (let i = 0; i < 3; i++) {
			await runNovelOnce(computer);
			now += 60 * 60_000;
		}
		expect(row(n.entry(1))).toMatchObject({ state: 'failed', tries: 3, failure: 'disk' });
	});

	it('the app’s own worker reads the disk’s room, and holds a batch on a full one', async () => {
		on.edition = 'self';
		const n = await novel();
		queue.enqueue([n.entry(1)], Date.now(), db);
		on.disk = { used: 999 * MB, free: MB };
		vi.useFakeTimers();
		let lane: ReturnType<typeof import('$lib/server/novels/downloader').startNovelWorker> | null =
			null;
		try {
			vi.resetModules();
			const fresh = await import('$lib/server/novels/downloader');
			lane = fresh.startNovelWorker(library, () => {}, db);
			await vi.advanceTimersByTimeAsync(1500);
			expect(asked).toEqual([]);
			expect(row(n.entry(1))).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		} finally {
			await lane?.stop();
			vi.useRealTimers();
		}
	});

	it.each([
		['web', 0],
		['local', 0],
		['self', 1]
	] as const)(
		'the app’s own worker on %s, offline, asks a source %i times',
		async (which, asks) => {
			on.edition = which;
			const n = await novel();
			queue.enqueue([n.entry(1)], Date.now(), db);
			online = false;
			vi.stubGlobal('navigator', { onLine: false });
			vi.useFakeTimers();
			const started = vi.spyOn(globalThis, 'setTimeout');
			try {
				vi.resetModules();
				const fresh = await import('$lib/server/novels/downloader');
				fresh.startNovelWorker(library, () => {}, db);
				await vi.advanceTimersByTimeAsync(1500);
				expect(started).toHaveBeenCalled();
				expect(asked).toHaveLength(asks);
			} finally {
				vi.useRealTimers();
				vi.unstubAllGlobals();
			}
		}
	);
});
