import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Edition } from '$lib/library/start';
import { OPDS_PASSWORD, OPDS_USER, startOpdsServer, type OpdsServer } from './helpers/opds-server';
import type { Room } from '$lib/web/room';

/**
 * Downloading where the server is a browser tab (doc/DOWNLOADS.md, "Where each
 * edition downloads"): which families enter the queue, a chapter written as its
 * pages come, a backup that fails, a full device that waits, a chapter taken
 * back off, and what a visit that ended midway leaves. The files are real ones
 * here; the browser's own are tests/web/kept-files.spec.ts'.
 */

// Before anything imports db.ts or data-dirs.ts: both read these once.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';
const scratch = mkdtempSync(join(tmpdir(), 'tsundoku-downloads-editions-'));
const library = join(scratch, 'library');
mkdirSync(library);
process.env.LIBRARY_ROOT = library;
process.env.TRASH_DIR = join(scratch, 'trash');
process.env.ENGINE_STORE = join(scratch, 'store');
mkdirSync(join(scratch, 'store'));

const on = vi.hoisted(() => ({
	edition: 'web' as Edition,
	gzipFails: false,
	/** What the disk says of itself, in bytes, where a case stands it in; else the real one's. */
	disk: null as { used: number; free: number } | null
}));
vi.mock('node:fs', async (real) => {
	const fs = await real<typeof import('node:fs')>();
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
	return { ...fs, statfsSync, default: { ...fs, statfsSync } };
});
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
vi.mock('node:zlib', async (real) => {
	const z = await real<typeof import('node:zlib')>();
	return {
		...z,
		gzipSync: (...a: Parameters<typeof z.gzipSync>) => {
			if (on.gzipFails) throw new Error('no backup today');
			return z.gzipSync(...a);
		}
	};
});

const { getDb } = await import('$lib/server/db');
const { downloadsHere, hasDisk } = await import('$lib/server/edition');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { attachWritten } = await import('$lib/server/import/index');
const queue = await import('$lib/server/engine/queue');
const worker = await import('$lib/server/engine/worker');
const client = await import('$lib/server/engine/client');
const { followNew } = await import('$lib/server/engine/backend');
const { deleteSeries } = await import('$lib/server/delete');
const { downloadedHere, downloadsFolder, removeDownloaded, settled, settleDownloaded } =
	await import('$lib/server/downloaded');
const { zip } = await import('$lib/server/zip-write');
const { listZip, readMember } = await import('$lib/server/zip');
const { open } = await import('node:fs/promises');
const { roomLeft } = await import('$lib/web/room');
const { novelKeyOf } = await import('$lib/library/downloads');
const { REVEAL_COOKIE, revealValue } = await import('$lib/server/prefs');
/** A load's cookies, with reveal on or off. */
const cookiesFor = (reveal: boolean) => ({
	get: (k: string) => (reveal && k === REVEAL_COOKIE ? revealValue(undefined) : undefined)
});

const SOURCE = '7301';
const db = getDb();
const MB = 1024 * 1024;

/** A page: a JPEG by its first bytes, its own number after them. */
const page = (n: number, size = 2000) => {
	const b = Buffer.alloc(size, n);
	Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(b);
	return b;
};

let server: Server;
let pages = 3;
/** What the source lists, newest first. */
let chapters = [3, 2, 1];
/** What a page ask gets: an answer, or its connection reset before any header. */
let reply: (n: number) => Promise<{ status?: number; body: Buffer } | { reset: true }>;
let marks: (string | undefined)[] = [];
/** The APKs the engine was sent, base64. */
let sent: string[] = [];
/** Every call the engine was asked for, by method, and what it answers instead when it is broken. */
let asks: string[] = [];
let broken: string | null = null;
/** When set, a page list is answered only once `held` settles, and `asked` says it was asked. */
let listing: { held: Promise<void>; asked: () => void } | null = null;

beforeAll(async () => {
	server = createServer((req, res) => {
		const m = /^\/image\/p(\d+)/.exec(req.url ?? '');
		if (m) {
			marks.push(req.headers['x-tsundoku-download'] as string | undefined);
			void reply(Number(m[1])).then((r) =>
				'reset' in r ? res.destroy() : res.writeHead(r.status ?? 200).end(r.body)
			);
			return;
		}
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as { method?: string; mangaData?: { url?: string } };
			// Every series is called 'A Strip'; its chapters are under its own address.
			const manga = b.mangaData?.url || '/m/a';
			const json = (v: unknown) =>
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			asks.push(b.method ?? '');
			if (broken !== null) return void res.writeHead(500).end(broken);
			if (b.method === 'getDetailsManga') return json({ url: manga, title: 'A Strip' });
			if (b.method === 'getChapterList')
				return json(
					chapters.map((n) => ({
						url: `${manga}/${n}`,
						name: `Chapter ${n}`,
						scanlator: null,
						chapter_number: n
					}))
				);
			if (b.method === 'getPageList') {
				const list = () =>
					json(
						Array.from({ length: pages }, (_, i) => ({
							index: i,
							url: '',
							imageUrl: `http://127.0.0.1:8080/image/p${i + 1}`
						}))
					);
				if (!listing) return list();
				listing.asked();
				return void listing.held.then(list);
			}
			if (b.method === 'extensionInfo') {
				sent.push((b as { data?: string }).data ?? '');
				return json([]);
			}
			res.writeHead(404).end('{}');
		});
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	process.env.ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
		VALUES ('made.up', 'Made Up', 'manga', 1, '1.4.1', '1.4', ?, 0, 0)`
	).run('b'.repeat(64));
	writeFileSync(join(scratch, 'store', `${'b'.repeat(64)}.apk`), 'apk');
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'made.up', 'Made Up', 'en', 'https://made.up.invalid')`
	).run(SOURCE);
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
	rmSync(scratch, { recursive: true, force: true });
});

let seriesId = 0;
const idOf = (n: number, series = seriesId) =>
	(
		db.prepare(`SELECT id FROM entries WHERE series_id = ? AND position = ?`).get(series, n) as {
			id: number;
		}
	).id;
const entryOf = (n: number) =>
	db.prepare(`SELECT * FROM entries WHERE id = ?`).get(idOf(n)) as {
		available: number;
		file: string;
		bytes: number;
		read_at: number | null;
		arrived_at: number | null;
		last_position: number | null;
	};

function addSeries(key: string, title = 'A Strip', urls = [1, 2, 3].map((n) => `/m/a/${n}`)) {
	writeSeries(
		{
			originKey: key,
			source: 'mihon',
			title,
			kind: 'manhwa',
			rating: 0,
			favourite: false,
			hidden: false,
			shelves: [],
			tags: [],
			description: '',
			status: '',
			direction: null,
			addedAt: 1,
			sourceUrl: '/m/a',
			path: '',
			entries: urls.map((sourceUrl, i) => ({
				position: i + 1,
				label: `Ch. ${i + 1}`,
				title: '',
				sourceUrl,
				scanlator: '',
				available: false,
				file: '',
				bytes: 0,
				pageCount: 0,
				addedAt: 1,
				readAt: null,
				lastPosition: null,
				lastOpenedAt: null,
				history: null
			}))
		},
		{
			rootId: ensureRoot(db, 'Mihon', join(library, 'Mihon'), false),
			jobId: null,
			now: 1,
			markMissing: false
		},
		db
	);
	return (db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as { id: number }).id;
}

/**
 * A novel's chapter in the queue, from a series of its own: a case marks it as its lane
 * marks it when the browser is full (`queue.waitFor(id, 'full')`).
 */
function novelWaiting(): number {
	const key = novelKeyOf('made', '/n/comet');
	writeSeries(
		{
			originKey: key,
			source: 'lnreader',
			title: 'Paper Comet',
			kind: 'novel',
			rating: 0,
			favourite: false,
			hidden: false,
			shelves: [],
			tags: [],
			description: '',
			status: '',
			direction: null,
			addedAt: 1,
			sourceUrl: '/n/comet',
			path: '',
			entries: [
				{
					position: 1,
					label: 'Ch. 1',
					title: '',
					sourceUrl: '/n/comet/1',
					scanlator: '',
					available: false,
					file: '',
					bytes: 0,
					pageCount: 0,
					addedAt: 1,
					readAt: null,
					lastPosition: null,
					lastOpenedAt: null,
					history: null
				}
			]
		},
		{
			rootId: ensureRoot(db, 'LNReader', join(library, 'LNReader'), false),
			jobId: null,
			now: 1,
			markMissing: false
		},
		db
	);
	const id = (
		db
			.prepare(
				`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.origin_key = ?`
			)
			.get(key) as { id: number }
	).id;
	expect(queue.enqueue([id])).toBe(1);
	return id;
}

/** The tab's worker, with room to spare and a network, unless a case says otherwise. */
let room: Room | null;
let online: boolean;
let written: string[];
const tab = {
	db,
	library,
	now: () => 1_800_000_000_000,
	arrived: (f: string) => void written.push(f),
	pace: { lanes: 1, pages: 2 },
	room: async () => room,
	waits: { online: () => online }
};

beforeEach(() => {
	db.exec('DELETE FROM series; DELETE FROM tombstones; DELETE FROM download_queue;');
	rmSync(join(library, 'devices'), { recursive: true, force: true });
	rmSync(join(scratch, 'trash'), { recursive: true, force: true });
	on.edition = 'web';
	on.gzipFails = false;
	on.disk = null;
	room = { used: 0, free: 10_000 * MB };
	online = true;
	written = [];
	marks = [];
	sent = [];
	asks = [];
	broken = null;
	listing = null;
	pages = 3;
	chapters = [3, 2, 1];
	reply = async (n) => ({ body: page(n) });
	worker.roomMayHaveCome();
	worker.nameWritten(tab);
	queue.setPaused(false);
	seriesId = addSeries(`mihon:${SOURCE}:/m/a`);
});

/** Downloads chapter `n` as the app does: fetched, named, attached. */
async function have(...ns: number[]) {
	queue.enqueue(ns.map((n) => idOf(n)));
	for (const n of ns) {
		expect(await worker.runOnce(tab)).toBe(1);
		expect(await attachWritten(library, written.splice(0))).toEqual([]);
		expect(entryOf(n).available).toBe(1);
	}
}

describe('what each edition downloads', () => {
	it('is every family on a computer and in a tab, and manga and novels on the phone', () => {
		const families = ['mihon', 'lnreader', 'aniyomi'] as const;
		const of = (e: Edition) => families.filter((f) => downloadsHere(e, f));
		expect([of('self'), of('web'), of('local')]).toEqual([
			[...families],
			// Episodes in a tab with no ffmpeg (src/lib/server/media/keep.ts).
			[...families],
			['mihon', 'lnreader']
		]);
		expect([hasDisk('self'), hasDisk('web'), hasDisk('local')]).toEqual([true, false, false]);
	});

	it.each([
		['self', [1, 1, 1]],
		['web', [1, 1, 1]],
		['local', [1, 1, 0]]
	] as [Edition, number[]][])('%s: the queue takes no other, whoever asks', (edition, taken) => {
		on.edition = edition;
		const novel = addSeries('lnreader:made.up:/novel', 'A Novel', ['/novel/1']);
		const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
		expect([idOf(1), idOf(1, novel), idOf(1, anime)].map((id) => queue.enqueue([id]))).toEqual(
			taken
		);
	});

	it('FOLLOW queues a manga’s new chapter and an episode in a tab, and no episode on the phone', async () => {
		db.prepare(`UPDATE series SET followed_at = 5 WHERE id = ?`).run(seriesId);
		chapters = [4, 3, 2, 1];
		expect(await followNew(10)).toEqual({ series: 1, queued: 1 });
		// The step of a novel's or an anime's FOLLOW ends at the same queue.
		const novel = addSeries('lnreader:made.up:/novel', 'A Novel', ['/novel/1']);
		const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
		expect([queue.enqueue([idOf(1, novel)]), queue.enqueue([idOf(1, anime)])]).toEqual([1, 1]);
		// On the phone an episode is still a family not kept there.
		on.edition = 'local';
		const other = addSeries(`aniyomi:${SOURCE}:/other`, 'Another Anime', ['/other/1']);
		expect(queue.enqueue([idOf(1, other)])).toBe(0);
	});
});

describe('a chapter in a tab', () => {
	it('is written as its pages come, in order however they come, the same bytes as at once', async () => {
		pages = 12;
		// The later a page, the sooner it answers.
		reply = async (n) => {
			await new Promise((r) => setTimeout(r, (12 - n) * 4));
			return { body: page(n) };
		};
		await have(1);
		const path = join(downloadsFolder(), 'Made Up (EN)', 'A Strip', 'Ch. 1.cbz');
		const bytes = readFileSync(path);
		const fh = await open(path);
		const members = await listZip(fh, bytes.length);
		const whole = [];
		for (const m of members) whole.push({ name: m.name, data: await readMember(fh, m) });
		await fh.close();
		expect(whole.map((m) => m.name)).toEqual([
			...Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(3, '0')}.jpg`),
			'ComicInfo.xml'
		]);
		expect(whole[6].data.equals(page(7))).toBe(true);
		expect(zip(whole.map((m) => ({ ...m, deflate: m.name.endsWith('.xml') }))).equals(bytes)).toBe(
			true
		);
	});

	it('asks for its pages as a download; a computer asks as it always did', async () => {
		await have(1);
		expect(marks).toEqual(['1', '1', '1']);
		marks = [];
		on.edition = 'self';
		queue.enqueue([idOf(2)]);
		expect(await worker.runOnce({ db, library, now: tab.now })).toBe(1);
		expect(marks).toEqual([undefined, undefined, undefined]);
	});

	it('leaves nothing behind when a page fails, and that is a try', async () => {
		reply = async (n) => (n === 2 ? { status: 500, body: Buffer.from('no') } : { body: page(n) });
		queue.enqueue([idOf(1)]);
		expect(await worker.runOnce(tab)).toBe(0);
		expect(queue.queueRows()[0]).toMatchObject({ state: 'queued', tries: 1, failure: 'source' });
		expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);
	});

	it('waits without a try while there is no network, or no engine', async () => {
		queue.enqueue([idOf(1)]);
		online = false;
		expect(await worker.runOnce(tab)).toBe(0);
		expect(queue.queueRows()[0]).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		online = true;
		const url = process.env.ENGINE_URL;
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		try {
			expect(await worker.runOnce(tab)).toBe(0);
		} finally {
			process.env.ENGINE_URL = url;
		}
		const [r] = queue.queueRows();
		expect(r).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
		expect(r.nextAt).toBeGreaterThan(tab.now());
	});

	/**
	 * A page's wait in these cases (`pageWaitMs`, which only tests set): long
	 * enough that a mark set once its first ask is seen lands inside it under
	 * load, short enough that both attempts of a pass take a couple of seconds.
	 */
	const PAGE_WAIT = 1000;

	/**
	 * Holds every page ask until `release`, and says when each of the first
	 * three has come: the page that never comes, while a case marks the engine
	 * down between them. With `first: 'answer'` the first ask is held only
	 * until `answer` (a page of the try that comes), and `release` answers it
	 * too, so a cleanup leaves no ask hanging. With `first: 'reset'` the first
	 * ask's connection is reset before any header: a page refused at the port.
	 */
	function holdPages({ first }: { first?: 'answer' | 'reset' } = {}) {
		let answer!: () => void;
		const answered = new Promise<void>((ok) => (answer = ok));
		let letGo!: () => void;
		const released = new Promise<void>((ok) => (letGo = ok));
		const release = () => {
			answer();
			letGo();
		};
		const seen: (() => void)[] = [];
		const asked = [0, 1, 2].map((i) => new Promise<void>((ok) => (seen[i] = ok)));
		let n = 0;
		reply = async (p) => {
			const i = n++;
			seen[i]?.();
			if (i === 0 && first === 'reset') return { reset: true };
			await (i === 0 && first === 'answer' ? answered : released);
			return { body: page(p) };
		};
		return { asked, release, answer };
	}

	/**
	 * Marks the engine down as engine/client.ts does, by a call refused at an
	 * address nothing listens on, and points back at the stand-in at once: a page
	 * asked while ENGINE_URL named that address would be refused at the port
	 * instead of waiting, so no attempt may start in between.
	 */
	async function markDown() {
		const url = process.env.ENGINE_URL;
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		await client.load(new Uint8Array([1]), 1000).catch(() => {});
		process.env.ENGINE_URL = url;
		expect(client.engineDownSince()).not.toBeNull();
	}

	/**
	 * A call the stand-in answers, which clears the mark: else /downloads'
	 * NOT ANSWERING reading (`notAnsweringSince`) stays for the cases after.
	 * Asserts nothing, so a cleanup never hides the case's own failure.
	 */
	const clearMark = () => client.load(new Uint8Array([1]), 1000).catch(() => {});

	it('a page that never comes, asked again while the engine stays marked down, is still a wait: no try', async () => {
		pages = 1;
		const { asked, release } = holdPages();
		try {
			queue.enqueue([idOf(1)]);
			const pass = worker.runOnce({ ...tab, pageWaitMs: PAGE_WAIT });
			await asked[0];
			await markDown();
			expect(await pass).toBe(0);
			// Both attempts were asked, and both ran into the limit.
			expect(marks).toHaveLength(2);
			const [r] = queue.queueRows();
			expect(r).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
			expect(r.nextAt).toBeGreaterThan(tab.now());
			expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);
		} finally {
			release();
			await clearMark();
		}
	}, 20_000);

	it('the next try takes its own reading: a page that never comes behind an engine that answers is the source’s', async () => {
		pages = 1;
		const { asked, release } = holdPages();
		try {
			queue.enqueue([idOf(1)]);
			const pass = worker.runOnce({ ...tab, pageWaitMs: PAGE_WAIT });
			await asked[0];
			await markDown();
			expect(await pass).toBe(0);
			expect(queue.queueRows()[0]).toMatchObject({ tries: 0, failure: 'down' });
			// The mark still stands, and the page still never comes. The next try's
			// page list is answered, which clears the mark: what its pages meet is
			// the source's, and the outage the try before met is not this try's.
			expect(client.engineDownSince()).not.toBeNull();
			const later = { ...tab, now: () => tab.now() + queue.DOWN_WAIT_MS, pageWaitMs: PAGE_WAIT };
			expect(await worker.runOnce(later)).toBe(0);
			expect(marks).toHaveLength(4);
			expect(queue.queueRows()[0]).toMatchObject({ state: 'queued', tries: 1, failure: 'source' });
		} finally {
			release();
			await clearMark();
		}
	}, 20_000);

	it('an engine refused again during the second attempt, with nothing answered between, is the one outage: no try', async () => {
		pages = 1;
		const { asked, release } = holdPages();
		try {
			queue.enqueue([idOf(1)]);
			const pass = worker.runOnce({ ...tab, pageWaitMs: PAGE_WAIT });
			await asked[0];
			await markDown();
			const since = client.engineDownSince();
			const count = client.engineDownMark();
			await asked[1];
			// A refusal while marked is the same mark: neither its time nor its count moves.
			await markDown();
			expect(client.engineDownSince()).toBe(since);
			expect(client.engineDownMark()).toBe(count);
			expect(await pass).toBe(0);
			expect(marks).toHaveLength(2);
			expect(queue.queueRows()[0]).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
		} finally {
			release();
			await clearMark();
		}
	}, 20_000);

	it('a later page that never comes, after an earlier page of the try met a mark already gone, is still a wait: one reading a try', async () => {
		pages = 2;
		const { asked, release, answer } = holdPages({ first: 'answer' });
		try {
			queue.enqueue([idOf(1)]);
			// One page at a time: page 2 is asked only once page 1 has come, so no
			// attempt starts while `markDown` points ENGINE_URL elsewhere.
			const pass = worker.runOnce({ ...tab, pace: { lanes: 1, pages: 1 }, pageWaitMs: PAGE_WAIT });
			await asked[0];
			const before = client.engineDownMark();
			// Nothing else between the ask and the answer: page 1 has its own
			// PAGE_WAIT, and the `marks` count below is what says if it ran out.
			await markDown();
			await clearMark();
			// The mark came and went while page 1 was in flight.
			expect(client.engineDownSince()).toBeNull();
			expect(client.engineDownMark()).toBe(before + 1);
			answer();
			expect(await pass).toBe(0);
			// Page 1 once, then page 2's two attempts, both to the limit.
			expect(marks).toHaveLength(3);
			const [r] = queue.queueRows();
			expect(r).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
			expect(r.nextAt).toBeGreaterThan(tab.now());
			// The `.partial` page 1 went into is gone too.
			expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);
		} finally {
			release();
			await clearMark();
		}
	}, 20_000);

	it('a mark set while the try’s own page list is asked, and cleared by its answer, is the try’s: its pages’ wait is no try', async () => {
		pages = 1;
		const { asked, release } = holdPages();
		let listed!: () => void;
		const list = new Promise<void>((ok) => (listed = ok));
		let letList!: () => void;
		listing = { held: new Promise<void>((ok) => (letList = ok)), asked: listed };
		try {
			queue.enqueue([idOf(1)]);
			const pass = worker.runOnce({ ...tab, pageWaitMs: PAGE_WAIT });
			await list;
			const before = client.engineDownMark();
			// The list's call is in flight and nothing else starts until it answers.
			await markDown();
			letList();
			await asked[0];
			// The try's own list answered, which cleared the mark it met.
			expect(client.engineDownSince()).toBeNull();
			expect(client.engineDownMark()).toBe(before + 1);
			expect(await pass).toBe(0);
			expect(marks).toHaveLength(2);
			expect(queue.queueRows()[0]).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
		} finally {
			letList();
			release();
			await clearMark();
		}
	}, 20_000);

	it('a page refused at the engine’s port marks the engine down: a second attempt that never comes is a wait, no try', async () => {
		pages = 1;
		const { release } = holdPages({ first: 'reset' });
		try {
			queue.enqueue([idOf(1)]);
			const before = client.engineDownMark();
			// Nothing is done mid-pass, and ENGINE_URL never moves: the stand-in's
			// reset is the only refusal.
			expect(await worker.runOnce({ ...tab, pageWaitMs: PAGE_WAIT })).toBe(0);
			// The reset ask and the held one: the page was not asked again unbidden.
			expect(marks).toHaveLength(2);
			const [r] = queue.queueRows();
			expect(r).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
			expect(r.nextAt).toBeGreaterThan(tab.now());
			expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);
			// The client's own mark, as a refused call sets it, and what it shows.
			expect(client.engineDownMark()).toBe(before + 1);
			expect(client.engineDownSince()).not.toBeNull();
			const { notAnsweringSince, seriesDownloads } = await import('$lib/server/downloads');
			expect(notAnsweringSince()).not.toBeNull();
			expect(await seriesDownloads(seriesId, [{ id: idOf(1), available: false }])).toMatchObject({
				kind: 'down'
			});
			// The next call that answers clears it.
			await clearMark();
			expect(notAnsweringSince()).toBeNull();
		} finally {
			release();
			await clearMark();
		}
	}, 20_000);

	it('whose backup can’t be written is kept back, never attached as a series of its own', async () => {
		on.gzipFails = true;
		queue.enqueue([idOf(1)]);
		await expect(worker.runOnce(tab)).rejects.toThrow('no backup today');
		expect(written).toHaveLength(1);
		// Still owed, and said so each time, until it can be written.
		expect(() => worker.nameWritten(tab)).toThrow('no backup today');
		on.gzipFails = false;
		worker.nameWritten(tab);
		await attachWritten(library, written);
		expect(entryOf(1).available).toBe(1);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 1 });
	});
});

describe('a full device', () => {
	const row = (n: number) => queue.queueRows().find((r) => r.entryId === idOf(n));

	it('keeps back a tenth of a small quota and a quarter gigabyte of a large one', () => {
		expect(roomLeft({ used: 0, free: 1000 * MB })).toBe(900 * MB);
		expect(roomLeft({ used: 5000 * MB, free: 5000 * MB })).toBe(4744 * MB);
		expect(roomLeft({ used: 1000 * MB, free: 50 * MB })).toBe(0);
	});

	it('waits with no try spent, asks nothing of the source, and goes on when there is room', async () => {
		room = { used: 900 * MB, free: 100 * MB };
		queue.enqueue([idOf(1), idOf(2)]);
		for (let i = 0; i < 5; i++) expect(await worker.runOnce(tab)).toBe(0);
		expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		// The lane waits, not only this chapter: the next was not tried either.
		expect(row(2)).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		expect(queue.waitsForRoom()).toBe(true);
		expect(marks).toEqual([]);
		room = { used: 500 * MB, free: 500 * MB };
		expect(await worker.runOnce(tab)).toBe(1);
		expect(queue.waitsForRoom()).toBe(false);
	});

	it.each(['ENOSPC', 'SQLITE_IOERR', 'SQLITE_IOERR_WRITE', 'SQLITE_FULL'])(
		'a write refused with %s waits too, whatever the browser said, until more is free',
		async (code) => {
			let refuse = true;
			const refusing = {
				...tab,
				db: new Proxy(db, {
					get(target, key) {
						if (key !== 'prepare') return Reflect.get(target, key).bind?.(target);
						return (sql: string) => {
							if (refuse && sql.includes('done_pages + 1'))
								throw Object.assign(new Error('full'), { code });
							return target.prepare(sql);
						};
					}
				})
			};
			queue.enqueue([idOf(1)]);
			expect(await worker.runOnce(refusing)).toBe(0);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			refuse = false;
			// The browser still says there is room, as it did: not asked again for that.
			expect(await worker.runOnce(refusing)).toBe(0);
			room = { used: 0, free: 10_010 * MB };
			expect(await worker.runOnce(refusing)).toBe(1);
		}
	);

	it('a refusal is forgotten once a chapter is removed, though the browser’s number has not moved', async () => {
		await have(1);
		let refuse = true;
		const refusing = {
			...tab,
			db: new Proxy(db, {
				get(target, key) {
					if (key !== 'prepare') return Reflect.get(target, key).bind?.(target);
					return (sql: string) => {
						if (refuse && sql.includes('done_pages + 1'))
							throw Object.assign(new Error('full'), { code: 'ENOSPC' });
						return target.prepare(sql);
					};
				}
			})
		};
		queue.enqueue([idOf(2)]);
		await worker.runOnce(refusing);
		refuse = false;
		expect(await worker.runOnce(refusing)).toBe(0);
		expect(await removeDownloaded(seriesId, [idOf(1)])).toEqual([idOf(1)]);
		expect(await worker.runOnce(refusing)).toBe(1);
	});

	it('goes on once the only chapter is removed, guessing the next by what that one weighed', async () => {
		await have(1);
		db.prepare(`UPDATE entries SET bytes = ? WHERE id = ?`).run(8 * MB, idOf(1));
		queue.enqueue([idOf(2)]);
		// Room for half of one, past the tenth kept back.
		room = { used: 50 * MB, free: 10 * MB };
		expect(await worker.runOnce(tab)).toBe(0);
		await removeDownloaded(seriesId, [idOf(1)]);
		room = { used: 42 * MB, free: 18 * MB };
		expect(await worker.runOnce(tab)).toBe(1);
	});

	it('writes on the marked row the size the lane waits for, again when it changes, and takes it off with the mark', async () => {
		room = { used: 900 * MB, free: 100 * MB };
		queue.enqueue([idOf(1), idOf(2)]);
		expect(await worker.runOnce(tab)).toBe(0);
		// No chapter of the series here yet: the guess, 25 MB.
		expect(row(1)).toMatchObject({ state: 'queued', failure: 'full', error: String(25 * MB) });
		expect(row(2)).toMatchObject({ failure: '', error: '' });
		// One weighed since: the next pass waits for what that one weighed.
		db.prepare(`UPDATE entries SET bytes = ? WHERE id = ?`).run(8 * MB, idOf(3));
		expect(await worker.runOnce(tab)).toBe(0);
		expect(row(1)).toMatchObject({ failure: 'full', error: String(8 * MB) });
		// The room comes: the mark and its size go before the chapter is fetched.
		let letGo!: () => void;
		const held = new Promise<void>((ok) => (letGo = ok));
		reply = async (n) => (await held, { body: page(n) });
		room = { used: 500 * MB, free: 500 * MB };
		const pass = worker.runOnce(tab);
		await vi.waitFor(() => expect(row(1)?.state).toBe('downloading'));
		expect(row(1)).toMatchObject({ failure: '', error: '' });
		letGo();
		expect(await pass).toBe(1);
	});

	it('says no size while only a refused write holds the lane, the reading having room for it', async () => {
		let refuse = true;
		const refusing = {
			...tab,
			db: new Proxy(db, {
				get(target, key) {
					if (key !== 'prepare') return Reflect.get(target, key).bind?.(target);
					return (sql: string) => {
						if (refuse && sql.includes('done_pages + 1'))
							throw Object.assign(new Error('full'), { code: 'SQLITE_IOERR' });
						return target.prepare(sql);
					};
				}
			})
		};
		queue.enqueue([idOf(1)]);
		expect(await worker.runOnce(refusing)).toBe(0);
		refuse = false;
		// The browser still says 10 GB are free, as Chromium's estimate does: 25 MB
		// is not what the chapter waits for, the refusal is.
		expect(await worker.runOnce(refusing)).toBe(0);
		expect(row(1)).toMatchObject({ state: 'queued', failure: 'full', error: '' });
		// Read short of the chapter as well, it waits for that too, and says so.
		room = { used: 900 * MB, free: 100 * MB };
		expect(await worker.runOnce(refusing)).toBe(0);
		expect(row(1)).toMatchObject({ failure: 'full', error: String(25 * MB) });
	});

	it('PAUSE and CANCEL work over the wait', async () => {
		room = { used: 1000 * MB, free: 0 };
		queue.enqueue([idOf(1), idOf(2)]);
		await worker.runOnce(tab);
		queue.setPaused(true);
		room = { used: 0, free: 1000 * MB };
		expect(await worker.runOnce(tab)).toBe(0);
		queue.setPaused(false);
		queue.dequeue([idOf(1)]);
		expect(queue.waitsForRoom()).toBe(false);
		expect(await worker.runOnce(tab)).toBe(1);
		expect(queue.queueRows()).toEqual([]);
	});
});

describe('a full disk on a computer', () => {
	const row = (n: number) => queue.queueRows().find((r) => r.entryId === idOf(n));
	/** A computer's chapter worker: no waits, no tab's pace; the disk's room, as the case says it. */
	const computer = {
		db,
		library,
		now: () => 1_800_000_000_000,
		arrived: (f: string) => void written.push(f),
		room: async () => room
	};
	/** The computer's worker, its database refusing a page's write with [code] while `refuse` holds. */
	const refusing = (code: string, refuse: { on: boolean }) => ({
		...computer,
		db: new Proxy(db, {
			get(target, key) {
				if (key !== 'prepare') return Reflect.get(target, key).bind?.(target);
				return (sql: string) => {
					if (refuse.on && sql.includes('done_pages + 1'))
						throw Object.assign(new Error('full'), { code });
					return target.prepare(sql);
				};
			}
		})
	});
	beforeEach(() => {
		on.edition = 'self';
	});

	it('waits with no try spent, asks nothing of the source, and goes on when the disk has room', async () => {
		// Less than the reserve a disk keeps: nothing may start.
		room = { used: 900 * MB, free: 100 * MB };
		queue.enqueue([idOf(1), idOf(2)]);
		for (let i = 0; i < 3; i++) expect(await worker.runOnce(computer)).toBe(0);
		expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		expect(row(2)).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		expect(queue.waitsForRoom()).toBe(true);
		expect(asks).toEqual([]);
		room = { used: 500 * MB, free: 500 * MB };
		expect(await worker.runOnce(computer)).toBe(1);
		expect(queue.waitsForRoom()).toBe(false);
	});

	it.each(['ENOSPC', 'SQLITE_FULL'])(
		'a write refused with %s waits as full, no try spent, until the disk has more',
		async (code) => {
			const refuse = { on: true };
			const lane = refusing(code, refuse);
			queue.enqueue([idOf(1)]);
			expect(await worker.runOnce(lane)).toBe(0);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			refuse.on = false;
			// The disk still says what it said: not asked again for that.
			asks = [];
			expect(await worker.runOnce(lane)).toBe(0);
			expect(asks).toEqual([]);
			expect(row(1)).toMatchObject({ tries: 0, failure: 'full' });
			room = { used: 0, free: 10_010 * MB };
			expect(await worker.runOnce(lane)).toBe(1);
			expect(row(1)).toBeUndefined();
		}
	);

	it.each(['SQLITE_IOERR', 'SQLITE_IOERR_WRITE', 'EACCES'])(
		'a write refused with %s is the disk failing, not a full one: a try is spent',
		async (code) => {
			queue.enqueue([idOf(1)]);
			expect(await worker.runOnce(refusing(code, { on: true }))).toBe(0);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 1, failure: 'source' });
			expect(queue.waitsForRoom()).toBe(false);
		}
	);

	it('the app’s worker reads the disk’s own room, and holds the lane on a full one', async () => {
		on.disk = { used: 999 * MB, free: MB };
		queue.enqueue([idOf(1)]);
		vi.useFakeTimers();
		let lane: Awaited<ReturnType<typeof worker.startWorker>> | null = null;
		try {
			lane = worker.startWorker(library, () => {}, db);
			await vi.advanceTimersByTimeAsync(1500);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			expect(asks).toEqual([]);
		} finally {
			await lane?.stop();
			vi.useRealTimers();
		}
	});
});

describe('REMOVE', () => {
	const fileOf = (n: number) => join(downloadsFolder(), 'Made Up (EN)', 'A Strip', `Ch. ${n}.cbz`);

	it('erases the file and leaves the chapter as it was before, what was read of it kept', async () => {
		await have(1, 2);
		db.prepare(`UPDATE entries SET read_at = 50, last_position = 2 WHERE id = ?`).run(idOf(1));
		db.prepare(`INSERT INTO page_hashes (entry_id, page, hash) VALUES (?, 1, 'h')`).run(idOf(1));
		const arrived = entryOf(1).arrived_at;
		expect(downloadedHere(seriesId).sort()).toEqual([idOf(1), idOf(2)].sort());
		expect(await removeDownloaded(seriesId, [idOf(1)])).toEqual([idOf(1)]);
		expect(existsSync(fileOf(1))).toBe(false);
		expect(existsSync(fileOf(2))).toBe(true);
		expect(existsSync(join(scratch, 'trash'))).toBe(false);
		expect(entryOf(1)).toMatchObject({
			available: 0,
			file: '',
			read_at: 50,
			last_position: 2,
			arrived_at: arrived
		});
		expect(db.prepare(`SELECT COUNT(*) AS n FROM page_hashes`).get()).toEqual({ n: 1 });
		// Not IMPORTING: it can be asked for again, and reads online.
		const { seriesDownloads } = await import('$lib/server/downloads');
		const d = await seriesDownloads(seriesId, [{ id: idOf(1), available: false }]);
		expect(d).toMatchObject({ kind: 'ok', states: { [idOf(1)]: { kind: 'none' } } });
		const { readsOnline } = await import('$lib/server/pages/online');
		expect(readsOnline(idOf(1))).toBe(true);
	});

	it('pressed twice does nothing the second time, and takes only this series’ own downloads', async () => {
		await have(1);
		const theirs = join(scratch, 'picked');
		mkdirSync(theirs, { recursive: true });
		writeFileSync(join(theirs, 'x.cbz'), 'theirs');
		const other = addSeries('folder:picked', 'Theirs', ['']);
		db.prepare(`UPDATE series SET path = ? WHERE id = ?`).run(theirs, other);
		db.prepare(`UPDATE entries SET available = 1, file = 'x.cbz' WHERE series_id = ?`).run(other);
		expect(downloadedHere(other)).toEqual([]);
		expect(await removeDownloaded(other, [idOf(1, other), idOf(1)])).toEqual([]);
		expect(readFileSync(join(theirs, 'x.cbz'), 'utf8')).toBe('theirs');
		expect(await removeDownloaded(seriesId, [idOf(1)])).toEqual([idOf(1)]);
		expect(await removeDownloaded(seriesId, [idOf(1)])).toEqual([]);
	});

	it('a file two chapters read goes with the last of them', async () => {
		await have(1);
		const { path } = db.prepare(`SELECT path FROM series WHERE id = ?`).get(seriesId) as {
			path: string;
		};
		const twin = addSeries('mihon-dir:made.up/a', 'A Twin', ['/elsewhere']);
		db.prepare(`UPDATE series SET path = ? WHERE id = ?`).run(path, twin);
		db.prepare(`UPDATE entries SET available = 1, file = ? WHERE series_id = ?`).run(
			entryOf(1).file,
			twin
		);
		await removeDownloaded(seriesId, [idOf(1)]);
		expect(existsSync(fileOf(1))).toBe(true);
		await removeDownloaded(twin, [idOf(1, twin)]);
		expect(existsSync(fileOf(1))).toBe(false);
	});

	it('takes it out of the queue too, and FOLLOW does not fetch it back', async () => {
		await have(1);
		db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, queued_at) VALUES (?, ?, 1, 1)`
		).run(idOf(1), seriesId);
		await removeDownloaded(seriesId, [idOf(1)]);
		expect(queue.queueRows()).toEqual([]);
		db.prepare(`UPDATE series SET followed_at = 5 WHERE id = ?`).run(seriesId);
		expect(await followNew(tab.now() + 7 * 60 * 60 * 1000)).toEqual({ series: 1, queued: 0 });
	});

	it('can be downloaded again', async () => {
		await have(1);
		await removeDownloaded(seriesId, [idOf(1)]);
		await have(1);
		expect(existsSync(fileOf(1))).toBe(true);
	});
});

describe('DELETE of a series', () => {
	it('erases its files where nobody can open the trash, and moves them there on a computer', async () => {
		await have(1);
		await deleteSeries([seriesId], true);
		expect(existsSync(join(scratch, 'trash'))).toBe(false);
		expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);

		db.exec('DELETE FROM tombstones');
		seriesId = addSeries(`mihon:${SOURCE}:/m/a`);
		await have(1);
		on.edition = 'self';
		expect(await deleteSeries([seriesId], true)).toMatchObject({ files: 1 });
		expect(readdirSync(join(scratch, 'trash'))).toHaveLength(1);
	});
});

describe('after a visit that ended midway', () => {
	it('a chapter written and not attached is answered; what was half written goes', async () => {
		queue.enqueue([idOf(1)]);
		await worker.runOnce(tab);
		const folder = join(downloadsFolder(), 'Made Up (EN)', 'A Strip');
		writeFileSync(join(folder, 'Ch. 2.cbz.partial'), 'half');
		const left = await settleDownloaded();
		expect(left).toEqual([join(folder, 'Ch. 1.cbz')]);
		expect(readdirSync(folder)).toEqual(['Ch. 1.cbz']);
		// The queue row of a tab closed between the two steps: not fetched twice.
		db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, queued_at) VALUES (?, ?, 1, 1)`
		).run(idOf(1), seriesId);
		await attachWritten(library, left);
		settled();
		expect(entryOf(1).available).toBe(1);
		expect(queue.queueRows()).toEqual([]);
		expect(await settleDownloaded()).toEqual([]);
	});

	it('a chapter whose file is gone is NOT DOWNLOADED again, and one IMPORTING for ever too', async () => {
		await have(1, 2);
		rmSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip', 'Ch. 1.cbz'));
		db.prepare(`UPDATE engine_chapters SET downloaded_at = 9 WHERE entry_id = ?`).run(idOf(3));
		expect(await settleDownloaded()).toEqual([]);
		settled();
		expect([1, 2, 3].map((n) => entryOf(n).available)).toEqual([0, 1, 0]);
		expect(
			db
				.prepare(
					`SELECT COUNT(*) AS n FROM engine_chapters c JOIN entries e ON e.id = c.entry_id
					WHERE c.downloaded_at IS NOT NULL AND e.available = 0`
				)
				.get()
		).toEqual({ n: 0 });
	});
});

/** What chapter a downloaded file says it is: its ComicInfo's address at the source. */
async function webOf(path: string): Promise<string> {
	const bytes = readFileSync(path);
	const fh = await open(path);
	try {
		const info = (await listZip(fh, bytes.length)).find((m) => m.name === 'ComicInfo.xml')!;
		return /<Web>([^<]*)<\/Web>/.exec((await readMember(fh, info)).toString())![1];
	} finally {
		await fh.close();
	}
}

/** Where entry [id]'s file is, once attached; null while it has none. */
const fileOf = (id: number) => {
	const r = db
		.prepare(
			`SELECT s.path, e.file, e.available FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(id) as { path: string; file: string; available: number };
	return r.available ? join(r.path, r.file) : null;
};

/** The device backup's name for each series, by its key's address: what names its folder. */
const backupTitles = () =>
	Object.fromEntries(worker.deviceBackup(db).manga.map((m) => [`${m.source} ${m.url}`, m.title]));

describe('two series of one title', () => {
	const computer = { db, library, now: tab.now, arrived: tab.arrived };

	it.each([
		['in a tab', 'web', tab],
		['on a computer', 'self', computer]
	] as const)(
		'at one source each download to a folder of their own and read their own pages, %s',
		async (_, edition, deps) => {
			on.edition = edition;
			const other = addSeries(`mihon:${SOURCE}:/m/b`, 'A Strip', ['/m/b/1', '/m/b/2']);
			queue.enqueue([idOf(1), idOf(1, other)]);
			for (let i = 0; i < 2; i++) expect(await worker.runOnce(deps)).toBe(1);
			const folder = join(downloadsFolder(), 'Made Up (EN)');
			expect(written).toEqual([
				join(folder, 'A Strip', 'Ch. 1.cbz'),
				join(folder, 'A Strip (2)', 'Ch. 1.cbz')
			]);
			expect(await attachWritten(library, written.splice(0))).toEqual([]);
			expect([fileOf(idOf(1)), fileOf(idOf(1, other))]).toEqual([
				join(folder, 'A Strip', 'Ch. 1.cbz'),
				join(folder, 'A Strip (2)', 'Ch. 1.cbz')
			]);
			expect(await webOf(fileOf(idOf(1))!)).toBe('https://made.up.invalid/m/a/1');
			expect(await webOf(fileOf(idOf(1, other))!)).toBe('https://made.up.invalid/m/b/1');
			// The mark is the folder's, never the series' name here.
			expect(backupTitles()).toEqual({
				[`${SOURCE} /m/a`]: 'A Strip',
				[`${SOURCE} /m/b`]: 'A Strip (2)'
			});
			expect(
				db
					.prepare(`SELECT title FROM series ORDER BY id`)
					.all()
					.map((r) => (r as { title: string }).title)
			).toEqual(['A Strip', 'A Strip']);
			// And the next start finds each where it is.
			expect(await settleDownloaded()).toEqual([]);
			settled();
			expect([entryOf(1).available, fileOf(idOf(1, other))]).toEqual([
				1,
				join(folder, 'A Strip (2)', 'Ch. 1.cbz')
			]);
		}
	);

	it.each([
		['in a tab', 'web', tab],
		['on a computer', 'self', computer]
	] as const)(
		'from two sources, at one address, each keeps its own chapters through the next start, %s',
		async (_, edition, deps) => {
			on.edition = edition;
			const backend = await import('$lib/server/engine/backend');
			db.exec('DELETE FROM series');
			db.prepare(
				`INSERT OR IGNORE INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('7302', 'made.up', 'Made Up Check', 'en', 'https://made.up.invalid')`
			).run();
			const one = await backend.addToLibrary(backend.sourceMangaId(SOURCE, '/m/a'), tab.now());
			const two = await backend.addToLibrary(backend.sourceMangaId('7302', '/m/a'), tab.now());
			const ids = [idOf(1, one), idOf(1, two)];
			queue.enqueue(ids);
			// A computer takes both at once, a tab one by one.
			let done = 0;
			for (let i = 0; i < 4 && done < 2; i++) done += await worker.runOnce(deps);
			expect(done).toBe(2);
			// Nothing attached before the next start: it finds them.
			written = [];
			const left = await settleDownloaded();
			await attachWritten(library, left);
			settled();
			expect(ids.map(fileOf)).toEqual([
				join(downloadsFolder(), 'Made Up (EN)', 'A Strip', 'Ch. 1.cbz'),
				join(downloadsFolder(), 'Made Up Check (EN)', 'A Strip', 'Ch. 1.cbz')
			]);
		}
	);

	it('the one whose files are already in the folder keeps it, though the other came first', async () => {
		const other = addSeries(`mihon:${SOURCE}:/m/b`, 'A Strip', ['/m/b/1', '/m/b/2']);
		queue.enqueue([idOf(1, other)]);
		expect(await worker.runOnce(tab)).toBe(1);
		await attachWritten(library, written.splice(0));
		const folder = join(downloadsFolder(), 'Made Up (EN)');
		expect(fileOf(idOf(1, other))).toBe(join(folder, 'A Strip', 'Ch. 1.cbz'));
		queue.enqueue([idOf(2)]);
		expect(await worker.runOnce(tab)).toBe(1);
		expect(written).toEqual([join(folder, 'A Strip (2)', 'Ch. 2.cbz')]);
		await attachWritten(library, written.splice(0));
		expect([fileOf(idOf(2)), fileOf(idOf(1, other))]).toEqual([
			join(folder, 'A Strip (2)', 'Ch. 2.cbz'),
			join(folder, 'A Strip', 'Ch. 1.cbz')
		]);
		expect(await webOf(fileOf(idOf(1, other))!)).toBe('https://made.up.invalid/m/b/1');
	});

	it('told apart only by case, which a phone’s storage does not do, each has its own', async () => {
		const other = addSeries(`mihon:${SOURCE}:/m/b`, 'A STRIP', ['/m/b/1']);
		queue.enqueue([idOf(1), idOf(1, other)]);
		for (let i = 0; i < 2; i++) expect(await worker.runOnce(tab)).toBe(1);
		const folder = join(downloadsFolder(), 'Made Up (EN)');
		expect(written).toEqual([
			join(folder, 'A Strip', 'Ch. 1.cbz'),
			join(folder, 'A STRIP (2)', 'Ch. 1.cbz')
		]);
	});

	it('at two sources of one name, which Mihon gives one folder, each has its own', async () => {
		db.prepare(
			`INSERT OR IGNORE INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('7303', 'made.up', 'Made Up', 'en', 'https://made.up.invalid')`
		).run();
		const other = addSeries(`mihon:7303:/m/b`, 'A Strip', ['/m/b/1']);
		queue.enqueue([idOf(1), idOf(1, other)]);
		for (let i = 0; i < 2; i++) expect(await worker.runOnce(tab)).toBe(1);
		const folder = join(downloadsFolder(), 'Made Up (EN)');
		expect(written).toEqual([
			join(folder, 'A Strip', 'Ch. 1.cbz'),
			join(folder, 'A Strip (2)', 'Ch. 1.cbz')
		]);
		await attachWritten(library, written.splice(0));
		expect(await webOf(fileOf(idOf(1, other))!)).toBe('https://made.up.invalid/m/b/1');
	});
});

describe('on the phone, where the app downloads', () => {
	/**
	 * The app's queue as KeepQueue.kt answers it, files on this disk. It differs
	 * from the real one in that nothing copies by itself: a case says when a
	 * chapter lands, fails, or that the app is paused.
	 */
	function theApp() {
		type Item = {
			id: number;
			path: string;
			body: string;
			stamp: string;
			tries: number;
			reason: string | null;
		};
		const app = {
			items: [] as Item[],
			paused: false,
			waiting: null as string | null,
			/** The chapter the app is copying now, if any. */
			copying: null as number | null,
			said: [] as string[],
			refreshes: 0,
			/** Chapter `id` lands: a whole file, and out of the app's queue. */
			land(id: number) {
				const item = app.items.find((i) => i.id === id)!;
				const path = join(downloadsFolder(), item.path);
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(
					path,
					zip([
						{ name: '001.jpg', data: page(1) },
						{ name: 'ComicInfo.xml', data: infos.get(id)! }
					])
				);
				app.items = app.items.filter((i) => i !== item);
			},
			bridge: {
				async call(op: string, ...args: string[]) {
					app.said.push(`${op} ${op === 'queue' ? args[1] : args.join(' ')}`.trim());
					if (op === 'queue-control') {
						if (args[0] === 'pause' || args[0] === 'resume') app.paused = args[0] === 'pause';
						if (args[0] === 'ready') for (const i of app.items) i.reason = null;
						return '{}';
					}
					const { order, add } = JSON.parse(args[0]) as {
						order: number[];
						add: (Item & { info: string })[];
					};
					for (const a of add) {
						infos.set(a.id, a.info);
						const had = app.items.findIndex((i) => i.id === a.id);
						if (had >= 0) app.items[had] = { ...a, tries: 0, reason: null };
						else app.items.push({ ...a, tries: 0, reason: null });
					}
					app.items = order.flatMap((id) => app.items.find((i) => i.id === id) ?? []);
					return JSON.stringify({
						items: app.items.map((i) => ({
							id: i.id,
							s: i.id === app.copying ? 'copying' : i.tries > 3 ? 'failed' : 'waiting',
							tries: i.tries,
							nextAt: 0,
							reason: i.reason,
							done: 0,
							pages: 0,
							stamp: i.stamp
						})),
						paused: app.paused,
						waiting: app.waiting,
						limit: 4000,
						reserve: 100,
						free: 1000,
						kept: 3500,
						unknown: order.filter((id) => !app.items.some((i) => i.id === id))
					});
				},
				async refresh() {
					app.refreshes++;
				}
			}
		};
		const infos = new Map<number, string>();
		return app;
	}
	const round = (app: ReturnType<typeof theApp>) => worker.phoneRound(tab, app.bridge);
	const row = (n: number) => queue.queueRows().find((r) => r.entryId === idOf(n));
	beforeEach(() => void (on.edition = 'local'));

	it('hands a chapter over as the engine’s own call, with its file’s name, once', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2)]);
		expect(await round(app)).toEqual([]);
		expect(app.items.map((i) => i.path)).toEqual([
			'Made Up (EN)/A Strip/Ch. 1.cbz',
			'Made Up (EN)/A Strip/Ch. 2.cbz'
		]);
		expect(JSON.parse(Buffer.from(app.items[0].body, 'base64').toString())).toMatchObject({
			method: 'getPageList',
			sourceId: SOURCE,
			extensionId: 'b'.repeat(64),
			chapterData: { url: '/m/a/1' }
		});
		expect(marks).toEqual([]);
		expect(app.said).toEqual(['queue', 'queue 1']);
		await round(app);
		expect(app.said).toEqual(['queue', 'queue 1', 'queue']);
	});

	it('finds what finished with this library closed, and attaches it to its own chapter', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2)]);
		await round(app);
		app.land(idOf(1));
		const landed = await round(app);
		expect(landed).toEqual([join(downloadsFolder(), 'Made Up (EN)', 'A Strip', 'Ch. 1.cbz')]);
		expect(queue.queueRows().map((r) => r.entryId)).toEqual([idOf(2)]);
		worker.nameWritten(tab, true);
		expect(await attachWritten(library, landed)).toEqual([]);
		expect(entryOf(1).available).toBe(1);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM series`).get()).toEqual({ n: 1 });
		// Said twice, it changes nothing.
		expect(await round(app)).toEqual([]);
		expect(queue.queueRows()).toHaveLength(1);
	});

	it('two series of one title at one source are each handed a place of their own, and keep their own chapter', async () => {
		const app = theApp();
		const other = addSeries(`mihon:${SOURCE}:/m/b`, 'A Strip', ['/m/b/1']);
		const both = [idOf(1), idOf(1, other)];
		queue.enqueue(both);
		await round(app);
		expect(app.items.map((i) => i.path)).toEqual([
			'Made Up (EN)/A Strip/Ch. 1.cbz',
			'Made Up (EN)/A Strip (2)/Ch. 1.cbz'
		]);
		// The first lands alone: the other's place is not taken for it.
		app.land(idOf(1));
		const folder = join(downloadsFolder(), 'Made Up (EN)');
		expect(await round(app)).toEqual([join(folder, 'A Strip', 'Ch. 1.cbz')]);
		expect(queue.queueRows().map((r) => r.entryId)).toEqual([idOf(1, other)]);
		expect(app.items.map((i) => i.id)).toEqual([idOf(1, other)]);
		app.land(idOf(1, other));
		const landed = await round(app);
		expect(landed).toEqual([join(folder, 'A Strip (2)', 'Ch. 1.cbz')]);
		expect(queue.queueRows()).toEqual([]);
		worker.nameWritten(tab, true);
		await attachWritten(library, [join(folder, 'A Strip', 'Ch. 1.cbz'), ...landed]);
		expect(await webOf(fileOf(idOf(1))!)).toBe('https://made.up.invalid/m/a/1');
		expect(await webOf(fileOf(idOf(1, other))!)).toBe('https://made.up.invalid/m/b/1');
	});

	it('a file already at the first one’s place is not taken for the other’s', async () => {
		const app = theApp();
		const other = addSeries(`mihon:${SOURCE}:/m/b`, 'A Strip', ['/m/b/1']);
		// Both asked about before (a read online, a REFRESH), and nothing handed over yet.
		await worker.resolveSeries(seriesId, tab, true);
		await worker.resolveSeries(other, tab, true);
		const folder = join(downloadsFolder(), 'Made Up (EN)');
		mkdirSync(join(folder, 'A Strip'), { recursive: true });
		writeFileSync(join(folder, 'A Strip', 'Ch. 1.cbz'), zip([{ name: '001.jpg', data: page(1) }]));
		queue.enqueue([idOf(1), idOf(1, other)]);
		expect(await round(app)).toEqual([join(folder, 'A Strip', 'Ch. 1.cbz')]);
		expect(queue.queueRows().map((r) => r.entryId)).toEqual([idOf(1, other)]);
		expect(app.items.map((i) => i.path)).toEqual(['Made Up (EN)/A Strip (2)/Ch. 1.cbz']);
	});

	it('one title from two sources, at one address, keeps each one’s chapters through the next start', async () => {
		const backend = await import('$lib/server/engine/backend');
		db.exec('DELETE FROM series');
		db.prepare(
			`INSERT OR IGNORE INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('7302', 'made.up', 'Made Up Check', 'en', 'https://made.up.invalid')`
		).run();
		const app = theApp();
		// ADD, as the app does it: the importer's writer would take the second for the first.
		const one = await backend.addToLibrary(backend.sourceMangaId(SOURCE, '/m/a'), tab.now());
		const two = await backend.addToLibrary(backend.sourceMangaId('7302', '/m/a'), tab.now());
		expect(one).not.toBe(two);
		const ids = [idOf(1, one), idOf(2, one), idOf(1, two), idOf(2, two)];
		queue.enqueue(ids);
		await round(app);
		// All of them land with this library closed: the next start finds them.
		for (const id of ids) app.land(id);
		await round(app);
		const left = await settleDownloaded();
		worker.nameWritten(tab, true);
		await attachWritten(library, left);
		settled();
		const folder = (s: string) => join(downloadsFolder(), s, 'A Strip');
		expect(ids.map(fileOf)).toEqual([
			join(folder('Made Up (EN)'), 'Ch. 1.cbz'),
			join(folder('Made Up (EN)'), 'Ch. 2.cbz'),
			join(folder('Made Up Check (EN)'), 'Ch. 1.cbz'),
			join(folder('Made Up Check (EN)'), 'Ch. 2.cbz')
		]);
		expect(await settleDownloaded()).toEqual([]);
		expect(ids.map((id) => fileOf(id) !== null)).toEqual([true, true, true, true]);
	});

	it('an extension the app’s engine lost is sent once, for every chapter of it, and they go on', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2)]);
		await round(app);
		for (const i of app.items) i.reason = 'apk';
		await round(app);
		expect(sent.map((s) => Buffer.from(s, 'base64').toString())).toEqual(['apk']);
		expect(app.said.at(-1)).toBe('queue-control ready');
		expect(app.items.map((i) => i.reason)).toEqual([null, null]);
		await round(app);
		expect(sent).toHaveLength(1);
	});

	it('a chapter whose site wants a person to pass its check waits, with no try', async () => {
		const app = theApp();
		queue.enqueue([idOf(1)]);
		await round(app);
		app.items[0].reason = 'check';
		await round(app);
		expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'check' });
		app.items[0].reason = null;
		await round(app);
		expect(row(1)).toMatchObject({ state: 'queued', failure: '' });
	});

	it('says the app’s tries, its PAUSE and why it waits, never its own', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2)]);
		await round(app);
		Object.assign(app.items[0], { tries: 4, reason: 'error' });
		app.waiting = 'limit';
		app.paused = true;
		await round(app);
		expect(row(1)).toMatchObject({ state: 'failed', tries: 4, failure: 'source' });
		expect(row(2)).toMatchObject({ state: 'queued', tries: 0, failure: '' });
		expect(queue.isPaused()).toBe(true);
		expect(worker.phoneQueue()).toEqual({ waiting: 'limit', limit: 4000, kept: 3500, left: 500 });
		app.paused = false;
		await round(app);
		expect(queue.isPaused()).toBe(false);
	});

	it('what is cancelled here leaves the app, and the order here is the app’s', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2), idOf(3)]);
		await round(app);
		queue.dequeue([idOf(2)]);
		db.prepare(`UPDATE download_queue SET position = -1 WHERE entry_id = ?`).run(idOf(3));
		await round(app);
		expect(app.items.map((i) => i.id)).toEqual([idOf(3), idOf(1)]);
	});

	it('a chapter waiting when its extension is updated is handed over again, with the new one', async () => {
		const app = theApp();
		queue.enqueue([idOf(1), idOf(2)]);
		await round(app);
		app.items[0].tries = 4;
		const updated = 'd'.repeat(64);
		writeFileSync(join(scratch, 'store', `${updated}.apk`), 'newer');
		db.prepare(`UPDATE engine_extensions SET handle = ?`).run(updated);
		try {
			await round(app);
			for (const i of app.items)
				expect(JSON.parse(Buffer.from(i.body, 'base64').toString()).extensionId).toBe(updated);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 0 });
			app.said.length = 0;
			await round(app);
			expect(app.said).toEqual(['queue']);
		} finally {
			db.prepare(`UPDATE engine_extensions SET handle = ?`).run('b'.repeat(64));
		}
	});

	it('an app that lost its record is told again', async () => {
		const app = theApp();
		queue.enqueue([idOf(1)]);
		await round(app);
		app.items = [];
		await round(app);
		expect(app.items.map((i) => i.id)).toEqual([idOf(1)]);
	});

	describe('a chapter that can’t be handed over', () => {
		let now = tab.now();
		const roundAt = (app: ReturnType<typeof theApp>, after = 0) => {
			now += after;
			return worker.phoneRound({ ...tab, now: () => now }, app.bridge);
		};
		beforeEach(() => void (now = tab.now()));

		it('its source no longer lists: asked for once, FAILED, and again at RETRY alone', async () => {
			const app = theApp();
			chapters = [3, 2];
			queue.enqueue([idOf(1)]);
			await roundAt(app);
			const once = asks.length;
			expect(once).toBeGreaterThan(0);
			for (let i = 0; i < 7; i++) await roundAt(app, 60_000);
			expect(asks).toHaveLength(once);
			expect(row(1)).toMatchObject({ state: 'failed', tries: 1, failure: 'not-at-source' });
			queue.retry([idOf(1)]);
			await roundAt(app);
			expect(asks).toHaveLength(once * 2);
			await roundAt(app);
			expect(asks).toHaveLength(once * 2);
		});

		it('its engine answers with an error: three tries, each after its wait, then none', async () => {
			const app = theApp();
			broken = 'it broke';
			queue.enqueue([idOf(1)]);
			await roundAt(app);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 1, nextAt: now + 15_000 });
			let n = asks.length;
			await roundAt(app, 14_999);
			expect(asks).toHaveLength(n);
			expect(row(1)).toMatchObject({ tries: 1 });
			await roundAt(app, 1);
			expect(asks.length).toBeGreaterThan(n);
			expect(row(1)).toMatchObject({ state: 'queued', tries: 2, nextAt: now + 30_000 });
			n = asks.length;
			await roundAt(app, 29_999);
			expect(asks).toHaveLength(n);
			await roundAt(app, 1);
			expect(row(1)).toMatchObject({ state: 'failed', tries: 3 });
			n = asks.length;
			for (let i = 0; i < 3; i++) await roundAt(app, 3_600_000);
			expect(asks).toHaveLength(n);
			expect(row(1)).toMatchObject({ state: 'failed', tries: 3 });
		});

		it('there is no engine: no second ask for 30 s, and no try', async () => {
			const app = theApp();
			let met = 0;
			const gone = createServer((req) => {
				met++;
				req.socket.destroy();
			});
			await new Promise<void>((ok) => gone.listen(0, '127.0.0.1', ok));
			const was = process.env.ENGINE_URL;
			process.env.ENGINE_URL = `http://127.0.0.1:${(gone.address() as AddressInfo).port}`;
			try {
				queue.enqueue([idOf(1)]);
				await roundAt(app);
				const once = met;
				expect(once).toBeGreaterThan(0);
				expect(row(1)).toMatchObject({ state: 'queued', tries: 0, failure: 'down' });
				await roundAt(app, 29_999);
				expect(met).toBe(once);
				await roundAt(app, 1);
				expect(met).toBeGreaterThan(once);
			} finally {
				process.env.ENGINE_URL = was;
				await new Promise((ok) => gone.close(ok));
			}
			await roundAt(app, 30_000);
			expect(app.items.map((i) => i.id)).toEqual([idOf(1)]);
		});

		it('is FAILED, behind a long queue, and its file is there: found, and nothing asked', async () => {
			const app = theApp();
			const urls = Array.from({ length: 200 }, (_, i) => `/m/c/${i + 1}`);
			const many = addSeries(`mihon:${SOURCE}:/m/c`, 'A Long One', urls);
			queue.enqueue([idOf(1)]);
			await roundAt(app);
			queue.enqueue(urls.map((_, i) => idOf(i + 1, many)));
			db.prepare(`UPDATE download_queue SET next_at = ? WHERE series_id = ?`).run(now + 1, many);
			queue.toTheTop(many);
			app.land(idOf(1));
			queue.failed(idOf(1), 'not-at-source', '', now, db);
			const n = asks.length;
			const landed = await roundAt(app);
			expect(landed).toHaveLength(1);
			expect(asks).toHaveLength(n);
			worker.nameWritten(tab, true);
			expect(await attachWritten(library, landed)).toEqual([]);
			expect(entryOf(1).available).toBe(1);
		});

		it('the app refuses its name: handed over once, and again at RETRY alone', async () => {
			const app = theApp();
			const call = app.bridge.call;
			let offered = 0;
			app.bridge.call = async (op, ...args) => {
				if (op !== 'queue') return call(op, ...args);
				const said = JSON.parse(args[0]) as { order: number[]; add: unknown[] };
				offered += said.add.length;
				return call(op, JSON.stringify({ ...said, add: [] }), ...args.slice(1));
			};
			queue.enqueue([idOf(1)]);
			for (let i = 0; i < 4; i++) await roundAt(app, 60_000);
			expect(offered).toBe(1);
			expect(row(1)).toMatchObject({ state: 'failed', tries: 1 });
			queue.retry([idOf(1)]);
			await roundAt(app);
			expect(offered).toBe(2);
		});

		it('cancelled while the one before it was asked for: not handed over', async () => {
			const app = theApp();
			queue.enqueue([idOf(1), idOf(2)]);
			const call = app.bridge.call;
			app.bridge.call = async (op, ...args) => {
				const answer = await call(op, ...args);
				queue.dequeue([idOf(2)]);
				return answer;
			};
			await roundAt(app);
			expect(app.items.map((i) => i.id)).toEqual([idOf(1)]);
		});

		it('two hundred that FAILED keep none of the rest back', async () => {
			const app = theApp();
			const urls = Array.from({ length: 202 }, (_, i) => `/m/c/${i + 1}`);
			const many = addSeries(`mihon:${SOURCE}:/m/c`, 'A Long One', urls);
			const ids = urls.map((_, i) => idOf(i + 1, many));
			queue.enqueue([...ids, idOf(1)]);
			for (const id of ids) queue.failed(id, 'not-at-source', '', now, db);
			await roundAt(app);
			expect(app.items.map((i) => i.id)).toEqual([idOf(1)]);
		});

		it('was handed over before an update, and the source can’t say it now: not asked each round', async () => {
			const app = theApp();
			queue.enqueue([idOf(1)]);
			await roundAt(app);
			db.prepare(`DELETE FROM engine_chapters WHERE entry_id = ?`).run(idOf(1));
			chapters = [3, 2];
			const updated = 'e'.repeat(64);
			db.prepare(`UPDATE engine_extensions SET handle = ?`).run(updated);
			try {
				await roundAt(app);
				const once = asks.length;
				for (let i = 0; i < 4; i++) await roundAt(app, 3_000);
				expect(asks).toHaveLength(once);
				// The app goes on with the call it has.
				expect(row(1)).toMatchObject({ state: 'queued', tries: 0 });
				chapters = [3, 2, 1];
				await roundAt(app, 15_000);
				expect(asks.length).toBeGreaterThan(once);
				expect(JSON.parse(Buffer.from(app.items[0].body, 'base64').toString()).extensionId).toBe(
					updated
				);
			} finally {
				db.prepare(`UPDATE engine_extensions SET handle = ?`).run('b'.repeat(64));
			}
		});

		it('RETRY ends the wait of a chapter whose hand-over again failed, and of no other', async () => {
			const app = theApp();
			queue.enqueue([idOf(1), idOf(2)]);
			await roundAt(app);
			db.prepare(`DELETE FROM engine_chapters WHERE entry_id IN (?, ?)`).run(idOf(1), idOf(2));
			chapters = [3];
			const updated = 'f'.repeat(64);
			db.prepare(`UPDATE engine_extensions SET handle = ?`).run(updated);
			const asksWith = (i: number) =>
				JSON.parse(Buffer.from(app.items[i].body, 'base64').toString()).extensionId;
			try {
				await roundAt(app);
				// Listed again at once; the wait has not passed.
				db.prepare(
					`INSERT INTO engine_chapters (entry_id, engine_url, name) VALUES (?, '/m/a/1', 'Chapter 1'), (?, '/m/a/2', 'Chapter 2')`
				).run(idOf(1), idOf(2));
				await roundAt(app, 3_000);
				expect([asksWith(0), asksWith(1)]).toEqual(['b'.repeat(64), 'b'.repeat(64)]);
				await worker.tellPhone('retry', [idOf(1)]);
				await roundAt(app);
				expect([asksWith(0), asksWith(1)]).toEqual([updated, 'b'.repeat(64)]);
			} finally {
				db.prepare(`UPDATE engine_extensions SET handle = ?`).run('b'.repeat(64));
			}
		});

		it('its extension can’t be sent to the app’s engine: tried again after a wait', async () => {
			const app = theApp();
			queue.enqueue([idOf(1)]);
			await roundAt(app);
			app.items[0].reason = 'apk';
			broken = 'it broke';
			asks = [];
			for (let i = 0; i < 4; i++) await roundAt(app, 3_000);
			expect(asks).toEqual(['extensionInfo']);
			broken = null;
			await roundAt(app, 15_000);
			expect(app.items[0].reason).toBeNull();
		});
	});

	it('an app that does not answer leaves every row as it was', async () => {
		const app = theApp();
		queue.enqueue([idOf(1)]);
		app.bridge.call = async () => {
			throw new Error('the app did not answer queue');
		};
		await expect(round(app)).rejects.toThrow('did not answer');
		expect(row(1)).toMatchObject({ state: 'queued', tries: 0 });
	});

	it('a folder the app has not answered for marks no chapter gone', async () => {
		await have(1);
		const folder = downloadsFolder();
		rmSync(folder, { recursive: true });
		// Any refusal but "no such folder" stops it, as the mount's EACCES does (tests/web/phone-files.spec.ts).
		writeFileSync(folder, '');
		await expect(settleDownloaded()).rejects.toMatchObject({ code: 'ENOTDIR' });
		expect(entryOf(1).available).toBe(1);
	});

	describe('a novel waiting for room, which this server downloads', () => {
		// DOWNLOADS' load waits for the app's first answer (phoneAnswered, 3 s at most): heard once here.
		beforeAll(async () => {
			const stop = worker.startPhone(library, theApp().bridge, () => {});
			await worker.phoneAnswered(10_000);
			await stop();
		});
		const shown = async (reveal = false) => {
			const { load } = await import('../src/routes/downloads/+page.server');
			return (await (load as (e: unknown) => unknown)({
				cookies: cookiesFor(reveal),
				url: new URL('http://localhost/downloads')
			})) as {
				space: { used: number; left: number | null } | null;
				view: {
					queued: number;
					waits: { why: string; limit: number } | null;
					downloading: { chapterId: number } | null;
				};
			};
		};

		// The novel's mark outlives the moment it was put on: only a novel that fits takes it off.
		it('with the app copying a manga chapter: its progress, not NO ROOM LEFT', async () => {
			const app = theApp();
			queue.enqueue([idOf(1), idOf(2)]);
			await round(app);
			expect(worker.phoneQueue()?.waiting).toBeNull();
			queue.waitFor(novelWaiting(), 'full');
			app.copying = idOf(1);
			await round(app);
			expect(row(1)?.state).toBe('downloading');
			const { view } = await shown();
			expect(view.waits).toBeNull();
			expect(view.downloading?.chapterId).toBe(idOf(1));
		});

		it('with the app offline and manga in its queue: NO ROOM LEFT still', async () => {
			const app = theApp();
			queue.enqueue([idOf(1), idOf(2)]);
			await round(app);
			app.waiting = 'offline';
			for (const i of app.items) i.reason = 'offline';
			await round(app);
			expect([row(1), row(2)].map((r) => [r?.state, r?.failure])).toEqual([
				['queued', 'down'],
				['queued', 'down']
			]);
			queue.waitFor(novelWaiting(), 'full');
			expect((await shown()).view.waits).toEqual({ why: 'full', limit: 0 });
		});

		it.each([null, 'offline', 'paused'])(
			'with the app saying %s: NO ROOM LEFT, as a tab says it',
			async (said) => {
				const app = theApp();
				app.waiting = said;
				await round(app);
				expect(worker.phoneQueue()?.waiting).toBe(said);
				const id = novelWaiting();
				expect((await shown()).view.waits).toBeNull();
				queue.waitFor(id, 'full');
				const out = await shown();
				expect(out.view).toMatchObject({ queued: 1, waits: { why: 'full', limit: 0 } });
				// The line under it is still the app's numbers, not the browser's room the novel waits for.
				expect(out.space).toEqual({ used: 3500, left: 500 });
			}
		);

		it.each(['wifi', 'limit', 'full'])(
			'with the app saying %s: the app’s reason and its limit, over the novel’s',
			async (said) => {
				const app = theApp();
				app.waiting = said;
				await round(app);
				queue.waitFor(novelWaiting(), 'full');
				expect((await shown()).view.waits).toEqual({ why: said, limit: 4000 });
			}
		);

		it.each([null, 'offline'])(
			'with the app saying %s, a screen listening hears the mark come',
			async (said) => {
				const { listen } = await import('$lib/server/downloads-watch');
				const hears = async () => {
					const heard: string[] = [];
					const stop = listen(true, (m) => void heard.push(m.version));
					await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
					stop();
					return heard[0];
				};
				const app = theApp();
				app.waiting = said;
				await round(app);
				const id = novelWaiting();
				const before = await hears();
				queue.waitFor(id, 'full');
				expect(worker.phoneQueue()?.waiting).toBe(said);
				expect(await hears()).not.toBe(before);
			}
		);

		// What the band says moves with the app's manga the viewer sees. A hidden series' chapter
		// is no row a viewer without reveal is shown, so for them it moves nothing: NO ROOM LEFT
		// stays, and hides no progress line of theirs. With reveal it moves the band as any does.
		it('a screen listening hears the app’s manga take NO ROOM LEFT off, a hidden one’s only with reveal', async () => {
			const { listen } = await import('$lib/server/downloads-watch');
			const hears = async (reveal: boolean) => {
				const heard: string[] = [];
				const stop = listen(reveal, (m) => void heard.push(m.version));
				await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
				stop();
				return heard[0];
			};
			const both = async () => [await hears(false), await hears(true)];
			const band = async () => [(await shown(false)).view.waits, (await shown(true)).view.waits];
			const full = { why: 'full', limit: 0 };
			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(seriesId);
			const app = theApp();
			await round(app);
			queue.waitFor(novelWaiting(), 'full');
			expect(await band()).toEqual([full, full]);
			const standing = await both();
			queue.enqueue([idOf(1)]);
			await round(app);
			expect(await band()).toEqual([full, null]);
			const moving = await both();
			expect(moving[0]).toBe(standing[0]);
			expect(moving[1]).not.toBe(standing[1]);
			// Copying it changes nothing the band says: a chapter queued was already moving. Its
			// progress line is drawn only for the viewer who sees it.
			app.copying = idOf(1);
			await round(app);
			expect(row(1)?.state).toBe('downloading');
			expect(await band()).toEqual([full, null]);
			expect((await shown(false)).view.downloading).toBeNull();
			expect((await shown(true)).view.downloading?.chapterId).toBe(idOf(1));
			expect(await both()).toEqual(moving);
			// It lands: the app has nothing moving, and the novel still waits.
			app.land(idOf(1));
			await round(app);
			expect(row(1)).toBeUndefined();
			expect(await band()).toEqual([full, full]);
			const landed = await both();
			expect(landed[0]).toBe(standing[0]);
			expect(landed[1]).not.toBe(moving[1]);
		});
	});
});

describe('the queue screen’s rows', () => {
	const row = (n: number) => queue.queueRows().find((r) => r.entryId === idOf(n));
	const shown = async (open?: number, reveal = false) => {
		const { load } = await import('../src/routes/downloads/+page.server');
		const url = new URL('http://localhost/downloads');
		if (open !== undefined) url.searchParams.set('open', String(open));
		return (await (load as (e: unknown) => unknown)({
			cookies: cookiesFor(reveal),
			url
		})) as {
			view: {
				queued: number;
				waits: { why: string; limit: number } | null;
				downloading: { chapterId: number } | null;
				downloadingEpisode: { chapterId: number } | null;
				failures: {
					chapterId: number;
					why: string | null;
					tries: number;
					number: number;
					episodes: boolean;
				}[];
				groups: { mangaId: number; chapters: { number: number; room: unknown }[] }[];
			};
		};
	};

	it('an opened group says which row waits for room, and the size its lane wrote', async () => {
		room = { used: 900 * MB, free: 100 * MB };
		queue.enqueue([idOf(1), idOf(2)]);
		expect(await worker.runOnce(tab)).toBe(0);
		expect(row(1)?.failure).toBe('full');
		const { view } = await shown(seriesId);
		expect(view.groups.map((g) => g.chapters.map((c) => [c.number, c.room]))).toEqual([
			[
				[1, { need: 25 * MB }],
				[2, null]
			]
		]);
		// Closed, a group lists none of its rows.
		expect((await shown()).view.groups[0].chapters).toEqual([]);
	});

	// A computer's band says nothing of room (doc/DOWNLOADS.md, "A full device
	// waits"): the room rule holds each lane on its own, and a mark anywhere in the
	// queue is no sign the rest stands still.
	it('on a computer the band says nothing of room while a chapter downloads beside a marked episode', async () => {
		on.edition = 'self';
		const computer = { db, library, now: tab.now, arrived: tab.arrived, room: async () => room };
		const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
		queue.enqueue([idOf(1), idOf(2), idOf(1, anime)]);
		let letGo!: () => void;
		const held = new Promise<void>((ok) => (letGo = ok));
		reply = async (n) => (await held, { body: page(n) });
		const pass = worker.runOnce(computer);
		try {
			await vi.waitFor(() => expect(row(1)?.state).toBe('downloading'));
			// The episode lane holds for room, as a 1 GB guess on a disk short of it does.
			queue.waitFor(idOf(1, anime), 'full', 0, db);
			const { view } = await shown();
			expect(view.downloading?.chapterId).toBe(idOf(1));
			expect(view.waits).toBeNull();
		} finally {
			letGo();
			await pass;
		}
	});

	it('on a computer a hidden series’ mark says nothing to a viewer without reveal', async () => {
		on.edition = 'self';
		const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(anime);
		queue.enqueue([idOf(1), idOf(1, anime)]);
		queue.waitFor(idOf(1, anime), 'full', 0, db);
		const { view } = await shown();
		expect(view.waits).toBeNull();
	});

	// A tab's band says NO ROOM LEFT only while its queue stands still (doc/DOWNLOADS.md,
	// "DOWNLOADS says so"). A tab downloads in three lanes, chapters, novels and episodes, and a
	// lane waiting for room carries one mark, so a lane with a mark stands still whatever its
	// other rows say, and a lane without one moves.
	describe('in a tab, NO ROOM LEFT while a novel waits for room', () => {
		it('a manga chapter downloading beside it: its progress, not NO ROOM LEFT', async () => {
			queue.enqueue([idOf(1)]);
			let letGo!: () => void;
			const held = new Promise<void>((ok) => (letGo = ok));
			reply = async (n) => (await held, { body: page(n) });
			const pass = worker.runOnce(tab);
			try {
				await vi.waitFor(() => expect(row(1)?.state).toBe('downloading'));
				queue.waitFor(novelWaiting(), 'full', 0, db);
				const { view } = await shown();
				expect(view.downloading?.chapterId).toBe(idOf(1));
				expect(view.waits).toBeNull();
			} finally {
				letGo();
				await pass;
			}
		});

		it('the manga lane held for room too, a chapter behind its mark: NO ROOM LEFT', async () => {
			room = { used: 900 * MB, free: 100 * MB };
			queue.enqueue([idOf(1), idOf(2)]);
			expect(await worker.runOnce(tab)).toBe(0);
			// The lane's one mark is on its first chapter; the one behind it is held unmarked.
			expect([row(1)?.failure, row(2)?.failure]).toEqual(['full', '']);
			const { view } = await shown();
			expect(view.waits).toEqual({ why: 'full', limit: 0 });
			expect(view.downloading).toBeNull();
		});

		it('a manga chapter queued in a lane with room: no band', async () => {
			queue.waitFor(novelWaiting(), 'full', 0, db);
			expect((await shown()).view.waits).toEqual({ why: 'full', limit: 0 });
			queue.enqueue([idOf(1)]);
			expect((await shown()).view.waits).toBeNull();
		});

		it('an episode downloading beside it: its line, not NO ROOM LEFT', async () => {
			const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
			queue.enqueue([idOf(1, anime)]);
			// The episode lane needs ffmpeg or a tab's media to run: the row's state, which is all
			// the band reads, is written as the lane writes it when the episode starts.
			db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`).run(
				idOf(1, anime)
			);
			queue.waitFor(novelWaiting(), 'full', 0, db);
			const { view } = await shown();
			expect(view.downloadingEpisode?.chapterId).toBe(idOf(1, anime));
			expect(view.waits).toBeNull();
		});

		it('a manga chapter still downloading in a lane a refused write has just marked: its progress', async () => {
			queue.enqueue([idOf(1), idOf(2)]);
			let letGo!: () => void;
			const held = new Promise<void>((ok) => (letGo = ok));
			reply = async (n) => (await held, { body: page(n) });
			const pass = worker.runOnce(tab);
			try {
				await vi.waitFor(() => expect(row(1)?.state).toBe('downloading'));
				queue.waitFor(novelWaiting(), 'full', 0, db);
				// Another source's chapter of the same pass refused for room marks its own row
				// (engine/worker.ts, runOnce's catch) while this one is still being written.
				queue.waitFor(idOf(2), 'full', 0, db);
				const { view } = await shown();
				expect(view.downloading?.chapterId).toBe(idOf(1));
				expect(view.waits).toBeNull();
			} finally {
				letGo();
				await pass;
			}
		});

		// Hidden means hidden: whether the queue moves is asked of the rows the viewer sees. The
		// mark and the lanes it holds are the device's, whoever's row carries it.
		it.each(['itself', 'its root'])(
			'a manga chapter downloading of a series hidden by %s: NO ROOM LEFT without reveal, its progress with it',
			async (by) => {
				if (by === 'itself') db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(seriesId);
				else
					db.prepare(`UPDATE series SET root_id = ? WHERE id = ?`).run(
						ensureRoot(db, 'Hidden', join(library, 'Hidden'), true),
						seriesId
					);
				queue.enqueue([idOf(1)]);
				let letGo!: () => void;
				const held = new Promise<void>((ok) => (letGo = ok));
				reply = async (n) => (await held, { body: page(n) });
				const pass = worker.runOnce(tab);
				try {
					await vi.waitFor(() => expect(row(1)?.state).toBe('downloading'));
					queue.waitFor(novelWaiting(), 'full', 0, db);
					const off = (await shown(undefined, false)).view;
					expect([off.queued, off.waits, off.downloading]).toEqual([
						1,
						{ why: 'full', limit: 0 },
						null
					]);
					const on = (await shown(undefined, true)).view;
					expect([on.queued, on.waits, on.downloading?.chapterId]).toEqual([2, null, idOf(1)]);
				} finally {
					letGo();
					await pass;
				}
			}
		);

		it('a hidden chapter carrying the manga lane’s mark holds a visible one behind it: NO ROOM LEFT without reveal', async () => {
			const hidden = addSeries(`mihon:${SOURCE}:/m/b`, 'B Strip', ['/m/b/1']);
			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(hidden);
			room = { used: 900 * MB, free: 100 * MB };
			queue.enqueue([idOf(1, hidden), idOf(1)]);
			expect(await worker.runOnce(tab)).toBe(0);
			const failure = (id: number) => queue.queueRows().find((r) => r.entryId === id)?.failure;
			expect([failure(idOf(1, hidden)), failure(idOf(1))]).toEqual(['full', '']);
			const off = (await shown(undefined, false)).view;
			expect([off.queued, off.waits]).toEqual([1, { why: 'full', limit: 0 }]);
			expect((await shown(undefined, true)).view.waits).toEqual({ why: 'full', limit: 0 });
		});

		it('with no network, NO ROOM LEFT over a manga chapter nothing starts, as before', async () => {
			queue.waitFor(novelWaiting(), 'full', 0, db);
			queue.enqueue([idOf(1)]);
			// The tab's lanes start nothing while the browser says it is offline (tabWaits).
			vi.stubGlobal('navigator', { onLine: false });
			try {
				expect((await shown()).view.waits).toEqual({ why: 'full', limit: 0 });
			} finally {
				vi.unstubAllGlobals();
			}
			expect((await shown()).view.waits).toBeNull();
		});
	});

	describe('the series screen’s rows waiting for room', () => {
		/** What the series page's load hands its rows (`seriesDownloads`, as the page asks it). */
		const states = async (series: number, ids: number[], have: number[] = []) => {
			const { seriesDownloads } = await import('$lib/server/downloads');
			const d = await seriesDownloads(
				series,
				ids.map((id) => ({ id, available: have.includes(id) }))
			);
			if (d.kind !== 'ok') throw new Error(d.kind);
			return d.states;
		};

		it('a chapter its lane marked says what it waits for, and the row after it stays plain QUEUED', async () => {
			room = { used: 900 * MB, free: 100 * MB };
			queue.enqueue([idOf(1), idOf(2)]);
			expect(await worker.runOnce(tab)).toBe(0);
			expect(row(1)).toMatchObject({ failure: 'full', error: String(25 * MB) });
			const s = await states(seriesId, [idOf(1), idOf(2)]);
			expect(s[idOf(1)]).toEqual({ kind: 'queued', chapterId: idOf(1), room: { need: 25 * MB } });
			// No `room` at all on a row nothing marked: the shape every family gives.
			expect(s[idOf(2)]).toEqual({ kind: 'queued', chapterId: idOf(2) });
			// Room came: the mark goes, and the row is plain QUEUED again.
			queue.roomCame(db);
			expect((await states(seriesId, [idOf(1)]))[idOf(1)]).toEqual({
				kind: 'queued',
				chapterId: idOf(1)
			});
		});

		it('an episode its lane marked says its size, and one with none says NO ROOM alone', async () => {
			const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1', '/anime/2']);
			const [one, two] = [idOf(1, anime), idOf(2, anime)];
			queue.enqueue([one, two]);
			// What the episode lane leaves on its marked row: the mark, then the size it waits for.
			queue.waitFor(one, 'full', 0, db);
			queue.roomNeeded(one, 1_200_000_000, db);
			queue.waitFor(two, 'full', 0, db);
			const s = await states(anime, [one, two]);
			expect(s[one]).toEqual({ kind: 'queued', chapterId: one, room: { need: 1_200_000_000 } });
			expect(s[two]).toEqual({ kind: 'queued', chapterId: two, room: { need: null } });
		});

		it('a novel’s chapter its lane marked says NO ROOM, with no size', async () => {
			// Its plugin installed, so the novel downloader answers for the series.
			db.prepare(
				`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
				VALUES ('made', 'Made Novels', 'https://made.example/', 'en', '1.0.0', 'h1', 0, 0, '')`
			).run();
			try {
				const id = novelWaiting();
				queue.waitFor(id, 'full', 0, db);
				const series = (
					db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(id) as { series_id: number }
				).series_id;
				expect((await states(series, [id]))[id]).toEqual({
					kind: 'queued',
					chapterId: id,
					room: { need: null }
				});
			} finally {
				db.prepare(`DELETE FROM novel_plugins WHERE id = 'made'`).run();
			}
		});

		it('a marked row that is another state now, or another series’, adds nothing', async () => {
			const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
			queue.enqueue([idOf(1), idOf(1, anime)]);
			queue.waitFor(idOf(1, anime), 'full', 0, db);
			queue.roomNeeded(idOf(1, anime), 5 * MB, db);
			// The chapter series' answer names none of the episode's rows.
			const s = await states(seriesId, [idOf(1)]);
			expect(s).toEqual({ [idOf(1)]: { kind: 'queued', chapterId: idOf(1) } });
			// Its file came while its row still waits: the row is the plain one, with no room.
			expect((await states(anime, [idOf(1, anime)], [idOf(1, anime)]))[idOf(1, anime)]).toEqual({
				kind: 'have'
			});
			// A row taken by its lane is DOWNLOADING, whatever mark it had.
			db.prepare(`UPDATE download_queue SET state = 'downloading' WHERE entry_id = ?`).run(
				idOf(1, anime)
			);
			expect((await states(anime, [idOf(1, anime)]))[idOf(1, anime)]).toEqual({
				kind: 'downloading',
				chapterId: idOf(1, anime),
				page: 0,
				pages: 0,
				fraction: 0
			});
		});
	});

	it('FAILED says why a way of sending video a tab doesn’t keep yet, by the row’s failure', async () => {
		queue.enqueue([idOf(1), idOf(2)]);
		// What the episode lane's try settles as (anime/download.ts, settleTry → failed).
		queue.failed(
			idOf(1),
			'not-yet',
			'Not kept in a tab yet: an HLS of MPEG-TS segments isn’t kept in a tab yet'
		);
		// Any other failure says no reason: three tries of ffmpeg's own words.
		for (let i = 0; i < 3; i++) queue.failed(idOf(2), 'source', 'ffmpeg exited with code 1');
		const { view } = await shown();
		expect(view.failures.map((f) => [f.chapterId, f.why, f.tries])).toEqual([
			[idOf(1), 'AN HLS OF MPEG-TS SEGMENTS ISN’T KEPT IN A TAB YET', 1],
			[idOf(2), null, 3]
		]);
	});

	it('FAILED tells an episode from a chapter, so each is named by its own number', async () => {
		const anime = addSeries(`aniyomi:${SOURCE}:/anime`, 'An Anime', ['/anime/1']);
		queue.enqueue([idOf(1), idOf(1, anime)]);
		for (let i = 0; i < 3; i++) {
			queue.failed(idOf(1), 'source', 'no answer');
			queue.failed(idOf(1, anime), 'source', 'no answer');
		}
		const { view } = await shown();
		expect(view.failures.map((f) => [f.chapterId, f.number, f.episodes])).toEqual([
			[idOf(1), 1, false],
			[idOf(1, anime), 1, true]
		]);
	});
});

describe('a file that is no chapter’s here', () => {
	it('is erased at the start, not made a series of its own', async () => {
		queue.enqueue([idOf(1)]);
		await worker.runOnce(tab);
		await deleteSeries([seriesId], true);
		expect(await settleDownloaded()).toEqual([]);
		expect(readdirSync(join(downloadsFolder(), 'Made Up (EN)', 'A Strip'))).toEqual([]);
	});
});

describe('a screen listening to the queue', () => {
	it('hears of a chapter that was queued and landed while its stream was being opened again', async () => {
		const { listen } = await import('$lib/server/downloads-watch');
		const hears = async () => {
			const said: string[] = [];
			const stop = listen(
				true,
				(m) => void said.push(m.version),
				() => {}
			);
			await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
			stop();
			return said[0];
		};
		const before = await hears();
		await have(1);
		const after = await hears();
		expect(after).not.toBe(before);
		// And that everything waits, though nothing in the queue changed.
		queue.enqueue([idOf(2)]);
		const queued = await hears();
		room = { used: 1000 * MB, free: 0 };
		await worker.runOnce(tab);
		expect(await hears()).not.toBe(queued);
		queue.dequeue([idOf(2)]);
		// A hidden one changes nothing for a viewer who can't see it, and a computer's
		// version is as it always was.
		on.edition = 'self';
		expect(await hears()).toBe('run|0||');
	});

	it('moves when a row the viewer sees is marked for room, when its size changes, and when it is let go', async () => {
		const { listen } = await import('$lib/server/downloads-watch');
		const hears = async (reveal = true) => {
			const said: string[] = [];
			const stop = listen(
				reveal,
				(m) => void said.push(m.version),
				() => {}
			);
			await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
			stop();
			return said[0];
		};
		// A computer's version: nothing besides the queue moves it.
		on.edition = 'self';
		const computer = { db, library, now: tab.now, arrived: tab.arrived, room: async () => room };
		queue.enqueue([idOf(1), idOf(2)]);
		const queued = await hears();
		room = { used: 900 * MB, free: 100 * MB };
		expect(await worker.runOnce(computer)).toBe(0);
		const marked = await hears();
		expect(marked).not.toBe(queued);
		db.prepare(`UPDATE entries SET bytes = ? WHERE id = ?`).run(8 * MB, idOf(3));
		expect(await worker.runOnce(computer)).toBe(0);
		const resized = await hears();
		expect(resized).not.toBe(marked);
		// Let go, with nothing else of the queue changed: the size goes with the mark.
		queue.roomCame(db);
		expect(queue.queueRows().find((r) => r.entryId === idOf(1))).toMatchObject({
			failure: '',
			error: ''
		});
		expect(await hears()).toBe(queued);
		// A hidden series' mark moves nothing for a viewer who can't see it.
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(seriesId);
		const unseen = await hears(false);
		expect(await worker.runOnce(computer)).toBe(0);
		expect(queue.queueRows().find((r) => r.entryId === idOf(1))?.failure).toBe('full');
		expect(await hears(false)).toBe(unseen);
		expect(await hears(true)).not.toBe(queued);
	});

	it('in a tab, hears the network go and come back while a novel waits for room beside a manga chapter', async () => {
		const { listen } = await import('$lib/server/downloads-watch');
		const hears = async () => {
			const said: string[] = [];
			const stop = listen(true, (m) => void said.push(m.version));
			await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
			stop();
			return said[0];
		};
		queue.waitFor(novelWaiting(), 'full', 0, db);
		queue.enqueue([idOf(1)]);
		const moving = await hears();
		// Nothing in the queue changes: only whether NO ROOM LEFT is said.
		vi.stubGlobal('navigator', { onLine: false });
		try {
			expect(await hears()).not.toBe(moving);
		} finally {
			vi.unstubAllGlobals();
		}
		expect(await hears()).toBe(moving);
	});

	it('is let go after a while where the server is the browser’s own, to ask again; never on a computer', async () => {
		const { listen } = await import('$lib/server/downloads-watch');
		vi.useFakeTimers();
		try {
			const [web, self] = [vi.fn(), vi.fn()];
			listen(true, () => {}, web);
			on.edition = 'self';
			const stop = listen(true, () => {}, self);
			// Within 20 s, by the server itself: nothing tells it a screen closed, so a
			// closed screen's listener would stay for the tab's life. Firefox no longer
			// ends the stream at 30 s (doc/DOWNLOADS.md, "In a tab").
			await vi.advanceTimersByTimeAsync(20_000);
			expect(web).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(3_600_000);
			expect(web).toHaveBeenCalledTimes(1);
			expect(self).not.toHaveBeenCalled();
			stop();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('a screen listening to the queue, with a server’s books kept offline', () => {
	let calibre: OpdsServer;
	beforeAll(async () => {
		calibre = await startOpdsServer({ flavour: 'calibre' });
	});
	afterAll(() => calibre.close());
	const keep = () => import('$lib/server/opds/keep');

	/** A series of the fake Calibre-Web's, added as ADD adds it: its id and its books' entries by urn. */
	async function serverSeries(name: string) {
		const { parseAddress } = await import('$lib/opds/address');
		const { checkServer } = await import('$lib/opds/check');
		const servers = await import('$lib/server/opds/servers');
		const client = await import('$lib/server/opds/client');
		const opds = await import('$lib/server/opds/library');
		const address = parseAddress(calibre.url);
		if (typeof address === 'string') throw new Error(address);
		const basic = { kind: 'basic' as const, user: OPDS_USER, password: OPDS_PASSWORD };
		const found = await checkServer(address, (u, i) => fetch(u, i), basic);
		if (found.kind !== 'found') throw new Error(found.kind);
		const server = servers.listServers()[0] ?? servers.addServer(found, '', basic);
		const href = `${calibre.url}/opds/x/${name}`;
		const id = opds.addSeries(server, href, await client.feedOf(server, href));
		return { id, books: opds.entriesOfBooks(id, opds.seriesKey(server, href)) };
	}

	/** The fake Calibre-Web's series s3: its id and two books sent whole. */
	async function orchard() {
		const { id, books } = await serverSeries('series-s3');
		const [b31, b33] = ['urn:fake:b31', 'urn:fake:b33'].map((urn) => books.get(urn)!.id);
		return { id, b31, b33 };
	}

	it('lists the server’s books alone in their section, and a chapter queued beside them in its own', async () => {
		on.edition = 'self';
		const { id, b31 } = await orchard();
		queue.enqueue([idOf(1)]);
		queue.putLast([{ id: b31, seriesId: id }], Date.now(), db);
		try {
			expect((await keep()).keptQueue(true).map((b) => b.entryId)).toEqual([b31]);
			const { load } = await import('../src/routes/downloads/+page.server');
			const shown = (await (load as (e: unknown) => unknown)({
				cookies: { get: () => undefined },
				url: new URL('http://localhost/downloads')
			})) as {
				kept: { books: number; groups: { series: { id: number } }[] };
				view: { queued: number; groups: { mangaId: number }[] };
			};
			expect(shown.kept.books).toBe(1);
			expect(shown.kept.groups.map((g) => g.series.id)).toEqual([id]);
			// The chapters' queue counts no book, so PAUSE and its band never do.
			expect(shown.view.queued).toBe(1);
			expect(shown.view.groups.map((g) => g.mangaId)).toEqual([seriesId]);
		} finally {
			(await keep()).forgetKeeps();
		}
	});

	it('moves when a book is queued, lands or is cancelled, and a hidden series’ books move nothing for reveal off', async () => {
		on.edition = 'self';
		const { listen } = await import('$lib/server/downloads-watch');
		const hears = async (reveal = true) => {
			const said: string[] = [];
			const stop = listen(
				reveal,
				(m) => void said.push(m.version),
				() => {}
			);
			await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
			stop();
			return said[0];
		};
		const { id, b31, b33 } = await orchard();
		// Queued as KEEP OFFLINE queues them, the passes run here (the lane is never started).
		const putBooks = () =>
			queue.putLast(
				[b31, b33].map((e) => ({ id: e, seriesId: id })),
				Date.now(),
				db
			);
		try {
			const empty = await hears();
			// A queue with no book: the version as it always was.
			expect(empty).toBe('run|0||');
			putBooks();
			const queued = await hears();
			expect(queued).not.toBe(empty);
			expect(await (await keep()).runKeepOnce(db)).toBe(1);
			const landed = await hears();
			expect(landed).not.toBe(queued);
			(await keep()).cancelSeriesKeep(id);
			expect(await hears()).toBe(empty);

			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
			db.prepare(`UPDATE entries SET available = 0, file = '' WHERE id = ?`).run(b31);
			const unseen = await hears(false);
			putBooks();
			expect(await hears(false)).toBe(unseen);
			expect(await hears(true)).not.toBe(empty);
		} finally {
			(await keep()).forgetKeeps();
		}
	});

	it('tells a book’s page and a server’s series page whether TOO BIG names the disk: a computer’s, not a tab’s or THIS PHONE’s', async () => {
		const { id, b31 } = await orchard();
		const servers = await import('$lib/server/opds/servers');
		const server = servers.listServers()[0];
		const feed = `${calibre.url}/opds/x/series-s3`;
		// A book the keep lane found too big: failed for good, at once. Put as the
		// lane leaves it, never queued, so no lane takes it from the fake.
		db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
			VALUES (?, ?, 1, 'failed', 1, 'too-big', '', ?)`
		).run(b31, id, Date.now());
		const bookPage = async () => {
			const { load } = await import('../src/routes/read/[entry]/download/+page.server');
			return (await (load as (e: unknown) => unknown)({
				params: { entry: String(b31) },
				cookies: cookiesFor(false)
			})) as { disk: boolean; state: { state: string } | null };
		};
		const seriesPage = async (at = feed) => {
			const { load } = await import('../src/routes/browse/server/[id]/series/+page.server');
			return (await (load as (e: unknown) => unknown)({
				params: { id: String(server.id) },
				url: new URL(
					`http://localhost/browse/server/${server.id}/series?${new URLSearchParams({ feed: at })}`
				),
				cookies: cookiesFor(false)
			})) as {
				disk: boolean;
				series: {
					books: { entry: { id: number } | null; keep: { state: string } | null }[];
				} | null;
				trouble: unknown;
			};
		};
		try {
			for (const [edition, disk] of [
				['self', true],
				['web', false],
				['local', false]
			] as const) {
				on.edition = edition;
				const book = await bookPage();
				expect(book.state?.state, edition).toBe('too-big');
				expect(book.disk, edition).toBe(disk);
				const shown = await seriesPage();
				expect(shown.disk, edition).toBe(disk);
				expect(shown.series?.books.find((b) => b.entry?.id === b31)?.keep?.state, edition).toBe(
					'too-big'
				);
				// A feed the server cannot give: the page says why, and still knows whose room.
				const trouble = await seriesPage(`${calibre.url}/opds/x/series-none`);
				expect(trouble.series, edition).toBeNull();
				expect(trouble.trouble, edition).not.toBeNull();
				expect(trouble.disk, edition).toBe(disk);
			}
		} finally {
			(await keep()).forgetKeeps();
		}
	});

	// With no engine set up there is no chapters' queue, and a server's books need
	// none: /downloads is KEPT OFFLINE alone while the viewer sees one, and 404 once
	// they see none. Only the self-hosted app can be there: the tab and THIS PHONE
	// always set an engine (web/process.js).
	describe('with no engine set up', () => {
		type Screen = {
			down: unknown;
			view: unknown;
			kept: { books: number; groups: { series: { id: number } }[] };
		};
		/** The screen's load as [reveal] sees it: its answer, or the status it threw. */
		const screen = async (reveal = false) => {
			const { load } = await import('../src/routes/downloads/+page.server');
			try {
				return {
					value: (await (load as (e: unknown) => unknown)({
						cookies: cookiesFor(reveal),
						url: new URL('http://localhost/downloads')
					})) as Screen
				};
			} catch (e) {
				return { status: (e as { status?: number }).status };
			}
		};
		/** CANCEL N on a server's series, as the page's form posts it: its answer, or what it threw. */
		const cancel = async (series: number, reveal = false) => {
			const { actions } = await import('../src/routes/downloads/+page.server');
			const body = new FormData();
			body.set('series', String(series));
			try {
				return {
					value: await (actions.keepCancel as (e: unknown) => unknown)({
						request: new Request('http://localhost/downloads?/keepCancel', {
							method: 'POST',
							body
						}),
						cookies: cookiesFor(reveal)
					})
				};
			} catch (e) {
				const { status, location } = e as { status?: number; location?: string };
				return { status, location };
			}
		};
		/** Runs [run] with ENGINE_URL taken away, then puts back exactly what was there. */
		const noEngine = async (run: () => Promise<void>) => {
			const url = process.env.ENGINE_URL;
			on.edition = 'self';
			delete process.env.ENGINE_URL;
			try {
				const { configured } = await import('$lib/server/downloads');
				expect(configured()).toBe(false);
				await run();
			} finally {
				process.env.ENGINE_URL = url;
				(await keep()).forgetKeeps();
			}
		};

		it('answers 404 with no book kept, a chapter in the queue or not', () =>
			noEngine(async () => {
				expect(await screen()).toEqual({ status: 404 });
				// A chapter an engine queued before it went: nothing here asks for it.
				queue.enqueue([idOf(1)]);
				expect(await screen(true)).toEqual({ status: 404 });
			}));

		it('lists a kept book in KEPT OFFLINE alone, with no queue and nothing said of an engine', () =>
			noEngine(async () => {
				const { id, b31 } = await orchard();
				queue.putLast([{ id: b31, seriesId: id }], Date.now(), db);
				queue.enqueue([idOf(1)]);
				const { value } = await screen();
				expect(value).toMatchObject({ down: null, view: null, stuck: false, here: true });
				expect(value?.kept.books).toBe(1);
				expect(value?.kept.groups.map((g) => g.series.id)).toEqual([id]);
			}));

		it('counts only the books the viewer sees: a hidden series’ alone is a 404 with reveal off', () =>
			noEngine(async () => {
				const { id, b31 } = await orchard();
				queue.putLast([{ id: b31, seriesId: id }], Date.now(), db);
				db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
				expect(await screen(false)).toEqual({ status: 404 });
				const { value } = await screen(true);
				expect(value?.kept.groups.map((g) => g.series.id)).toEqual([id]);
			}));

		it('CANCEL N on the last book the viewer sees goes back to the library; with one left, the screen stays', () =>
			noEngine(async () => {
				const orchardSeries = await orchard();
				const harbor = await serverSeries('series-s1');
				const h11 = harbor.books.get('urn:fake:b11')!.id;
				queue.putLast(
					[
						{ id: orchardSeries.b31, seriesId: orchardSeries.id },
						{ id: h11, seriesId: harbor.id }
					],
					Date.now(),
					db
				);
				db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(harbor.id);
				// A series the viewer does not see is refused as one not in the queue, as with an engine.
				expect(await cancel(harbor.id, false)).toMatchObject({ value: { status: 404 } });
				// With reveal on the orchard's goes and the harbor's is still listed.
				expect(await cancel(orchardSeries.id, true)).toEqual({ value: { ok: true } });
				expect((await screen(true)).value?.kept.books).toBe(1);
				// Queued again: with reveal off the harbor's hidden book is none of the viewer's,
				// so cancelling the orchard's leaves them nothing to see.
				queue.putLast([{ id: orchardSeries.b31, seriesId: orchardSeries.id }], Date.now(), db);
				expect(await cancel(orchardSeries.id, false)).toEqual({ status: 303, location: '/' });
				expect(await screen(false)).toEqual({ status: 404 });
			}));

		it('with an engine, CANCEL N on the last book leaves the screen where it is: it still has its queue', async () => {
			on.edition = 'self';
			try {
				const { id, b31 } = await orchard();
				queue.putLast([{ id: b31, seriesId: id }], Date.now(), db);
				expect(await cancel(id)).toEqual({ value: { ok: true } });
				expect((await screen()).value).toMatchObject({ kept: { books: 0 }, view: { queued: 0 } });
			} finally {
				(await keep()).forgetKeeps();
			}
		});
	});
});
