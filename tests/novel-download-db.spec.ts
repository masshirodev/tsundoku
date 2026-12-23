import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-novel-download-'));
const library = join(work, 'library');
process.env.NOVEL_STORE = join(work, 'store');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));

// The novel downloader (doc/NOVELS.md, "Downloading"), on a fake
// host whose answers are LNReader's shapes: chapters off the shared queue,
// into the novel's EPUB in tsundoku's device folder, which the scan imports
// onto the series ADD made.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let chapterCalls: string[] = [];
/** What the source lists past the five ADD saw: FOLLOW's tests add to it. */
let extra: { name: string; path: string }[] = [];
let novelFails = false;
const fakeHost = {
	info: async () => ({ id: 'good', name: 'Good Novels', site: 'https://good.example/' }),
	// The chapter and the page its request ended at. A Node fetch's
	// `Response.url` and page mode's last hop are both `url` here, as the host
	// hands them over: `/c/moved` ended on another path, the rest ended where
	// they were asked, and a chapter a plugin reads elsewhere answers null.
	chapter: async (_file: string, path: string) => {
		chapterCalls.push(path);
		if (path === '/c/broken') throw new Error('www.good.example answered 503');
		if (path === '/c/empty') return { html: '<div><script>shell()</script></div>', url: null };
		if (path === '/c/moved')
			return {
				html: '<p>Text of /c/moved.</p><img src="pic.png"><img src="/i/deep.png">',
				url: 'https://good.example/other/place/c-9.html'
			};
		// A redirect that keeps the path and changes the host, which is how
		// wuxiaworld.com's apex answers for www (measured).
		if (path === '/c/hostmoved')
			return {
				html: '<p>Text of /c/hostmoved.</p><img src="/i/plate.png">',
				url: 'https://www.good.example/c/hostmoved'
			};
		if (path === '/c/self')
			return { html: '<p>Text of /c/self.</p><img src="/i/plate.png">', url: null };
		return {
			html: `<p>Text of ${path}.</p>${path === '/c/1' ? '<img src="/i/plate.png"><script>x()</script>' : ''}`,
			url: new URL(path, 'https://good.example/').href
		};
	},
	call: async (_file: string, method: string, args: unknown[]) => {
		if (method === 'parseNovel') {
			if (novelFails) throw new Error('www.good.example answered 503');
			// A novel published in volumes, each its own novel at the source (as
			// a site that lists "Volume 2" apart does): chapters of its own.
			const vol = /^\/novel\/vol-(\d+)$/.exec(String(args[0]));
			if (vol)
				return {
					name: `Volume ${vol[1]}`,
					path: args[0],
					author: 'Guiltythree',
					genres: 'Fantasy',
					status: 'Ongoing',
					summary: 'A volume.',
					chapters: [1, 2].map((n) => ({ name: `Chapter ${n}`, path: `${args[0]}/c/${n}` }))
				};
			return {
				name: 'The Long One',
				path: args[0],
				author: 'Guiltythree',
				genres: 'Fantasy',
				status: 'Ongoing',
				summary: 'A long one.',
				chapters: [
					{ name: 'Chapter 1 - Start', path: '/c/1' },
					{ name: 'Chapter 2', path: '/c/2' },
					{ name: 'Chapter 3', path: '/c/3' },
					{ name: 'Chapter 4', path: '/c/broken' },
					{ name: 'Chapter 5', path: '/c/empty' },
					...extra
				]
			};
		}
		if (method === 'resolveUrl') return null;
		throw new Error(`no ${method}`);
	}
};
vi.mock('$lib/server/novels/plugins', async (original) => ({
	...(await original<typeof import('$lib/server/novels/plugins')>()),
	novelHost: () => fakeHost
}));
/** The error code a book's write is refused with, once half of it is down; none refuses. */
const disk = vi.hoisted(() => ({ refuse: '' }));
vi.mock('node:fs', async (real) => {
	const fs = await real<typeof import('node:fs')>();
	const writeFileSync = (...a: Parameters<typeof fs.writeFileSync>) => {
		if (!disk.refuse || !String(a[0]).endsWith('.partial')) return fs.writeFileSync(...a);
		fs.writeFileSync(a[0], 'half a book');
		throw Object.assign(new Error('no room'), { code: disk.refuse });
	};
	return { ...fs, writeFileSync, default: { ...fs, writeFileSync } };
});
vi.mock('node:dns/promises', () => ({
	lookup: async () => [{ address: '93.184.215.14', family: 4 }]
}));
vi.stubGlobal(
	'fetch',
	vi.fn(async () => new Response('no', { status: 404 }))
);

const { getDb } = await import('$lib/server/db');
const { attachWritten, runImport } = await import('$lib/server/import/index');
const { readEpub } = await import('$lib/server/import/epub');
const { entryDocs, planEntries } = await import('$lib/epub/epub');
const queue = await import('$lib/server/engine/queue');
const source = await import('$lib/server/novels/source');
const downloads = await import('$lib/server/downloads');
const { runNovelOnce } = await import('$lib/server/novels/downloader');
const { checkNovel, followNovels } = await import('$lib/server/novels/follow');
const { groupIntoSeries } = await import('$lib/server/books');

const db = getDb();
let now = 1_000_000;
const imagesAsked: string[] = [];
const deps = () => ({
	db,
	library,
	now: () => now,
	fetchImage: async (url: string) => {
		imagesAsked.push(url);
		return url.endsWith('/i/plate.png') ? PNG : null;
	},
	pause: async () => {}
});
const BOOK = join(library, 'devices/tsundoku/Library/Novels/Good Novels/The Long One.epub');

let seriesId = 0;
const entry = (path: string) =>
	db
		.prepare(
			`SELECT id, available, file, locator, position, label FROM entries WHERE series_id = ? AND source_url = ?`
		)
		.get(seriesId, path) as {
		id: number;
		available: number;
		file: string;
		locator: string;
		position: number;
		label: string;
	};
const states = async () => {
	const s = db.prepare(`SELECT id, available FROM entries WHERE series_id = ?`).all(seriesId) as {
		id: number;
		available: number;
	}[];
	const d = await downloads.seriesDownloads(
		seriesId,
		s.map((e) => ({ id: e.id, available: e.available === 1 }))
	);
	if (d.kind !== 'ok') throw new Error(d.kind);
	return d;
};

beforeAll(async () => {
	db.prepare(
		`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
		VALUES ('good', 'Good Novels', 'https://good.example/', 'en', '1.0.0', 'h1', 0, 0, '')`
	).run();
	seriesId = await source.addNovel(
		`ln:good~${Buffer.from('/novel/long').toString('base64url')}`,
		now
	);
});

describe('a chapter read online', () => {
	it('is a book of one chapter from its plugin, where a download would put it, and nothing is written', async () => {
		const online = await import('$lib/server/novels/online');
		const { readEpubFile, epubMember } = await import('$lib/server/epub');
		const { chapterHref } = await import('$lib/server/novels/downloader');
		const { Zip } = await import('$lib/epub/unzip');
		expect(online.novelReadsOnline(seriesId)).toBe(true);
		const two = entry('/c/2');
		expect(online.onlineChapters(seriesId).get(two.id)).toEqual({
			file: `online:${two.id}`,
			locator: chapterHref('/c/2')
		});
		const book = (await readEpubFile(seriesId, true, `online:${two.id}`))!;
		expect(book.version).toBe('online');
		const z = new Zip(new Uint8Array(book.body as Buffer));
		const doc = new TextDecoder().decode(await z.bytesOf(chapterHref('/c/2')));
		expect(doc).toContain('Text of /c/2.');
		// Member by member, as the reader asks.
		const m = (await epubMember(seriesId, true, chapterHref('/c/2'), `online:${two.id}`))!;
		expect(m.body.toString()).toContain('Text of /c/2.');
		expect(entry('/c/2')).toMatchObject({ available: 0, file: '' });
		expect(existsSync(library)).toBe(false);
		// Another series' entry, or a source that fails, opens nothing.
		expect(await readEpubFile(seriesId + 99, true, `online:${two.id}`)).toBeNull();
		online.forgetOnlineBooks();
		await expect(readEpubFile(seriesId, true, `online:${entry('/c/broken').id}`)).rejects.toThrow();
		chapterCalls = [];
	});
});

describe('downloading a novel', () => {
	it('queues its chapters in the one queue, which the engine’s worker leaves alone', async () => {
		const d = await states();
		expect(d.follow).toEqual({ on: false, checked: null });
		expect(d.states[entry('/c/1').id]).toEqual({ kind: 'none', chapterId: entry('/c/1').id });
		const r = await downloads.enqueue(seriesId, [entry('/c/1').id, entry('/c/2').id]);
		expect(r).toEqual({ queued: 2, missing: 0 });
		expect(queue.queueRows(db).map((q) => q.sourceId)).toEqual(['ln:good', 'ln:good']);
		expect(queue.nextUp(3, now, db, 'manga')).toEqual([]);
		expect(queue.nextUp(3, now, db, 'novel').map((q) => q.entryId)).toEqual([entry('/c/1').id]);
		expect((await states()).states[entry('/c/2').id].kind).toBe('queued');
	});

	it('writes them into the novel’s EPUB, a batch at once, IMPORTING until the scan', async () => {
		chapterCalls = [];
		expect(await runNovelOnce(deps())).toBe(2);
		expect(chapterCalls).toEqual(['/c/1', '/c/2']);
		expect(queue.queueRows(db)).toEqual([]);
		expect(existsSync(BOOK)).toBe(true);
		expect(existsSync(`${BOOK}.partial`)).toBe(false);
		expect((await states()).states[entry('/c/1').id]).toEqual({ kind: 'importing' });

		const book = await readEpub(BOOK);
		expect(book.novel?.plugin).toBe('good');
		expect(book.novel?.chapters.map((c) => [c.path, c.href !== null])).toEqual([
			['/c/1', true],
			['/c/2', true],
			['/c/3', false],
			['/c/broken', false],
			['/c/empty', false]
		]);
		expect(book.toc.map((t) => t.label)).toEqual(['Ch. 1: Start', 'Ch. 2']);
		// The chapter's picture is in the book, fetched by the server; the page's script isn't.
		expect(imagesAsked).toEqual(['https://good.example/i/plate.png']);
		const pic = [...book.sizes.keys()].find((n) => n.startsWith('OEBPS/Images/'));
		expect(pic).toMatch(/^OEBPS\/Images\/i-[0-9a-f]{16}\.png$/);
		const raw = readFileSync(BOOK);
		expect(raw.subarray(30, 38).toString()).toBe('mimetype');
	});

	it('attaches onto the series ADD made as it is written, entry by entry, no second series', async () => {
		const before = (db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		expect(await attachWritten(library, [BOOK], (now += 1000))).toEqual([]);
		expect((db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(before);
		const s = db.prepare(`SELECT path, origin_key FROM series WHERE id = ?`).get(seriesId) as {
			path: string;
			origin_key: string;
		};
		expect(s.path).toBe(join(library, 'devices/tsundoku/Library/Novels/Good Novels'));
		expect(entry('/c/1')).toMatchObject({
			available: 1,
			file: 'The Long One.epub',
			label: 'Ch. 1'
		});
		expect(entry('/c/1').locator).toMatch(/^OEBPS\/Text\/c-[0-9a-f]{16}\.xhtml$/);
		expect(entry('/c/3')).toMatchObject({ available: 0, file: '' });
		expect((await states()).states[entry('/c/1').id]).toEqual({ kind: 'have' });
		// The reader's view: each chapter is its own document.
		const book = await readEpub(BOOK);
		const locators = [entry('/c/1').locator, entry('/c/2').locator];
		expect(entryDocs(book.pkg!.spine, locators, 0).map((d) => d.href)).toEqual([locators[0]]);
		expect(planEntries(book.toc, book.pkg!.spine).map((e) => e.locator)).toEqual(locators);
	});

	// The scan stays the cross-check: it reads the same book and agrees.
	it('is left exactly as it was by the scan that follows', async () => {
		const before = snapshot(seriesId);
		await runImport(library, { now: (now += 1000) });
		expect(snapshot(seriesId)).toEqual(before);
	});

	it('rewrites the book with each new chapter, keeping what it held, and a failure counts a try', async () => {
		const positions = () =>
			(
				db
					.prepare(`SELECT source_url, position FROM entries WHERE series_id = ? ORDER BY position`)
					.all(seriesId) as { source_url: string; position: number }[]
			).map((r) => `${r.source_url}@${r.position}`);
		const was = positions();
		const first = (await readEpub(BOOK)).sizes.get(entry('/c/1').locator);
		// A rename in tsundoku doesn't move the book.
		db.prepare(`UPDATE series SET title = 'Renamed' WHERE id = ?`).run(seriesId);
		await downloads.enqueue(seriesId, [
			entry('/c/broken').id,
			entry('/c/3').id,
			entry('/c/empty').id
		]);
		chapterCalls = [];
		expect(await runNovelOnce(deps())).toBe(1);
		expect(chapterCalls).toEqual(['/c/broken', '/c/3', '/c/empty']);
		const left = queue.queueRows(db);
		expect(left.map((q) => [q.entryId, q.state, q.tries, q.failure])).toEqual([
			[entry('/c/broken').id, 'queued', 1, 'source'],
			[entry('/c/empty').id, 'queued', 1, 'source']
		]);
		expect(left[0].nextAt).toBeGreaterThan(now);
		expect(
			db.prepare(`SELECT error FROM download_queue WHERE entry_id = ?`).get(entry('/c/empty').id)
		).toEqual({
			error: 'The chapter came back empty'
		});
		const book = await readEpub(BOOK);
		expect(book.toc.map((t) => t.label)).toEqual(['Ch. 1: Start', 'Ch. 2', 'Ch. 3']);
		expect(book.sizes.get(entry('/c/1').locator)).toBe(first);
		expect(existsSync(BOOK.replace('The Long One', 'Renamed'))).toBe(false);

		await runImport(library, { now: (now += 1000) });
		expect(entry('/c/3')).toMatchObject({ available: 1, file: 'The Long One.epub' });
		expect(entry('/c/broken').available).toBe(0);
		expect(positions()).toEqual(was);
		const d = await states();
		expect(d.states[entry('/c/broken').id].kind).toBe('queued');
		// The user's rename stands: the book's title doesn't overwrite it.
		expect(
			(db.prepare(`SELECT title FROM series WHERE id = ?`).get(seriesId) as { title: string }).title
		).toBe('Renamed');
	});

	it('waits while the queue is paused, and gives a stuck chapter back to its own worker only', async () => {
		queue.setPaused(true);
		const mtime = statSync(BOOK).mtimeMs;
		now += 60 * 60 * 1000;
		expect(await runNovelOnce(deps())).toBe(0);
		expect(statSync(BOOK).mtimeMs).toBe(mtime);
		queue.setPaused(false);
		db.prepare(`UPDATE download_queue SET state = 'downloading'`).run();
		expect(queue.recover(db, 'manga')).toBe(0);
		expect(queue.recover(db, 'novel')).toBe(2);
	});
});

describe('following a novel', () => {
	const HOUR = 60 * 60 * 1000;
	const checked = () =>
		(
			db.prepare(`SELECT checked_at FROM novel_checks WHERE series_id = ?`).get(seriesId) as
				{ checked_at: number } | undefined
		)?.checked_at ?? null;

	it('asks the plugin at once, and every six hours after', async () => {
		db.exec(`DELETE FROM download_queue`);
		await downloads.setFollowed(seriesId, true);
		await expect.poll(checked).not.toBeNull();
		const first = checked()!;
		expect((await states()).follow).toEqual({ on: true, checked: first });
		// Not due yet: nothing asked.
		expect(await followNovels(first + HOUR, db)).toEqual({ series: 0, queued: 0 });
		expect((await followNovels(first + 7 * HOUR, db)).series).toBe(1);
		expect(checked()).toBe(first + 7 * HOUR);
	});

	it('makes entries of what’s new and queues them, oldest first', async () => {
		now = (checked() ?? now) + 7 * HOUR;
		extra = [
			{ name: 'Chapter 6', path: '/c/6' },
			{ name: 'Chapter 7', path: '/c/7' }
		];
		const before = (db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		expect(await followNovels(now, db)).toEqual({ series: 1, queued: 2 });
		expect((db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(before);
		expect(entry('/c/6')).toMatchObject({ available: 0, position: 6, label: 'Ch. 6' });
		expect(queue.queueRows(db).map((q) => q.entryId)).toEqual([entry('/c/6').id, entry('/c/7').id]);
		// Asked again: nothing new, nothing queued twice.
		expect(await checkNovel(seriesId, now + 1, db)).toEqual({ added: 0, queued: 0 });
		expect(queue.queueRows(db)).toHaveLength(2);
		expect(await runNovelOnce(deps())).toBe(2);
		await runImport(library, { now: (now += 1000) });
		expect(entry('/c/7').available).toBe(1);
	});

	it('moves a chapter the source pushed along, in the book too, so a rescan keeps it', async () => {
		extra.push({ name: 'Interlude', path: '/c/inter' });
		await checkNovel(seriesId, (now += 1000), db);
		// Unnumbered, after Ch. 7: Mihon's numbering, as ADD's (chapter-number.ts).
		expect(entry('/c/inter').position).toBe(7.5);
		// A side story before it: the two share the gap after Ch. 7, and the interlude moves.
		extra.splice(2, 0, { name: 'Aside', path: '/c/aside' });
		db.exec(`DELETE FROM download_queue`);
		await checkNovel(seriesId, (now += 1000), db);
		expect(entry('/c/aside').position).toBeCloseTo(7.001);
		expect(entry('/c/inter').position).toBeCloseTo(7.002);
		const book = await readEpub(BOOK);
		expect(book.novel?.chapters.find((c) => c.path === '/c/inter')?.position).toBeCloseTo(7.002);
		await runImport(library, { now: (now += 1000) });
		expect(entry('/c/inter').position).toBeCloseTo(7.002);
	});

	it('asks again next time when the plugin fails, and leaves an unfollowed novel alone', async () => {
		const was = checked();
		novelFails = true;
		expect(await followNovels(now + 7 * HOUR, db)).toEqual({ series: 1, queued: 0 });
		expect(checked()).toBe(was);
		novelFails = false;
		await downloads.setFollowed(seriesId, false);
		expect((await states()).follow.on).toBe(false);
		expect(await followNovels(now + 14 * HOUR, db)).toEqual({ series: 0, queued: 0 });
	});

	it('is refreshed without following: a new chapter becomes an entry, and nothing is queued', async () => {
		db.exec(`DELETE FROM download_queue`);
		extra.push({ name: 'Chapter 8', path: '/c/8' });
		const { refreshSeries } = await import('$lib/server/refresh');
		expect(await refreshSeries(seriesId, (now += 1000))).toEqual({ kind: 'novel', added: 1 });
		expect(entry('/c/8')).toMatchObject({ position: 8, label: 'Ch. 8', available: 0 });
		// A look, not a fetch: FOLLOW stays the only thing that queues.
		expect(queue.queueRows(db)).toEqual([]);
		const d = await states();
		expect(d.refreshable).toBe(true);
		expect(d.follow.on).toBe(false);
		expect(await refreshSeries(seriesId, (now += 1000))).toEqual({ kind: 'novel', added: 0 });
	});
});

/** A series and its entries as rows, for a scan to leave alone. */
function snapshot(id: number) {
	return {
		series: db.prepare(`SELECT * FROM series WHERE id = ?`).get(id),
		entries: db.prepare(`SELECT * FROM entries WHERE series_id = ? ORDER BY id`).all(id)
	};
}

describe('a chapter’s pictures resolve against the page it came from', () => {
	// A chapter URL that redirects is placed where the site served the page, not
	// where the plugin's path says. The host answers that page's address, the
	// same value a Node fetch's `Response.url` and page mode's last hop give it;
	// both are `url` here, because the downloader reads the one value.
	const one = async (name: string, path: string) => {
		db.exec(`DELETE FROM download_queue`);
		extra.push({ name, path });
		await checkNovel(seriesId, (now += 1000), db);
		const e = entry(path);
		expect(e).toMatchObject({ available: 0 });
		expect(await downloads.enqueue(seriesId, [e.id])).toEqual({ queued: 1, missing: 0 });
		imagesAsked.length = 0;
		expect(await runNovelOnce(deps())).toBe(1);
	};

	it('puts a relative picture on the page a redirected chapter ended at', async () => {
		await one('Chapter 9', '/c/moved');
		expect(imagesAsked).toEqual([
			'https://good.example/other/place/pic.png',
			'https://good.example/i/deep.png'
		]);
	});

	it('puts a root-relative picture on the host a redirected chapter moved to', async () => {
		await one('Chapter 11', '/c/hostmoved');
		// The path did not move; the host did, as an apex → www `301` does. A
		// root-relative picture is that host's page's, not the plugin's site's.
		expect(imagesAsked).toEqual(['https://www.good.example/i/plate.png']);
	});

	it('falls back to the plugin’s site when the plugin asked it for something else', async () => {
		await one('Chapter 10', '/c/self');
		// `url` is null — the plugin read its chapter elsewhere — so the
		// downloader resolves against the chapter's path on the plugin's site.
		// A chapter that ended where it
		// asked lands on the same base: the picture of `/c/1` in the book above
		// is `https://good.example/i/plate.png` either way.
		expect(imagesAsked).toEqual(['https://good.example/i/plate.png']);
	});
});

describe('a novel’s volumes grouped into one series', () => {
	const add = (n: number) =>
		source.addNovel(`ln:good~${Buffer.from(`/novel/vol-${n}`).toString('base64url')}`, now);
	const chapter = (path: string) =>
		db
			.prepare(`SELECT id, series_id, available, file FROM entries WHERE source_url = ?`)
			.get(path) as {
			id: number;
			series_id: number;
			available: number;
			file: string;
		};
	let group = 0;

	beforeAll(async () => {
		db.exec(`DELETE FROM download_queue`);
		const volumes = [await add(1), await add(2)];
		// GROUP: the series holds no key, each volume's chapters keep their own.
		group = groupIntoSeries({ seriesIds: volumes, name: 'The Volumes' }).seriesId;
		expect(db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(group)).toEqual({
			origin_key: null
		});
	});

	it('reads a grouped volume’s chapter online from its own source', async () => {
		const online = await import('$lib/server/novels/online');
		const { readEpubFile } = await import('$lib/server/epub');
		const { chapterHref } = await import('$lib/server/novels/downloader');
		const { Zip } = await import('$lib/epub/unzip');
		expect(online.novelReadsOnline(group)).toBe(true);
		const two = chapter('/novel/vol-2/c/1');
		expect(two.series_id).toBe(group);
		expect(online.onlineChapters(group).get(two.id)).toEqual({
			file: `online:${two.id}`,
			locator: chapterHref('/novel/vol-2/c/1')
		});
		chapterCalls = [];
		const book = (await readEpubFile(group, true, `online:${two.id}`))!;
		const z = new Zip(new Uint8Array(book.body as Buffer));
		const doc = new TextDecoder().decode(await z.bytesOf(chapterHref('/novel/vol-2/c/1')));
		expect(doc).toContain('Text of /novel/vol-2/c/1.');
		expect(chapterCalls).toEqual(['/novel/vol-2/c/1']);
	});

	it('downloads a queued chapter of a grouped volume into that volume’s own book, which attaches to the group', async () => {
		const d = await downloads.seriesDownloads(group, [
			{ id: chapter('/novel/vol-2/c/1').id, available: false }
		]);
		// The novel downloader's row, chapter by chapter, and no FOLLOW for a group.
		expect(d).toMatchObject({ kind: 'ok', follow: { askable: false } });
		const one = chapter('/novel/vol-2/c/1');
		expect(await downloads.enqueue(group, [one.id])).toEqual({ queued: 1, missing: 0 });
		expect(queue.queueRows(db).map((q) => q.sourceId)).toEqual(['ln:good']);
		chapterCalls = [];
		const written: string[] = [];
		expect(await runNovelOnce({ ...deps(), arrived: (f: string) => written.push(f) })).toBe(1);
		expect(chapterCalls).toEqual(['/novel/vol-2/c/1']);
		expect(queue.queueRows(db)).toEqual([]);
		const vol = join(library, 'devices/tsundoku/Library/Novels/Good Novels/Volume 2.epub');
		expect(written).toEqual([vol]);
		const book = await readEpub(vol);
		// The volume's own key and chapters: the import finds the group by it.
		expect([book.novel?.plugin, book.novel?.path]).toEqual(['good', '/novel/vol-2']);
		expect(book.novel?.chapters.map((c) => [c.path, c.href !== null])).toEqual([
			['/novel/vol-2/c/1', true],
			['/novel/vol-2/c/2', false]
		]);
		const before = (db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		expect(await attachWritten(library, written, (now += 1000))).toEqual([]);
		expect((db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(before);
		const after = chapter('/novel/vol-2/c/1');
		expect(after).toMatchObject({ series_id: group, available: 1 });
		const path = (db.prepare(`SELECT path FROM series WHERE id = ?`).get(group) as { path: string })
			.path;
		expect(join(path, after.file)).toBe(vol);
		// The other volume's next chapter goes to its own book, beside it.
		const other = chapter('/novel/vol-1/c/2');
		await downloads.enqueue(group, [other.id]);
		written.length = 0;
		expect(await runNovelOnce({ ...deps(), arrived: (f: string) => written.push(f) })).toBe(1);
		expect(written).toEqual([
			join(library, 'devices/tsundoku/Library/Novels/Good Novels/Volume 1.epub')
		]);
		// And a second chapter of volume 2 is written into the same book, keeping the first.
		await downloads.enqueue(group, [chapter('/novel/vol-2/c/2').id]);
		written.length = 0;
		expect(await runNovelOnce({ ...deps(), arrived: (f: string) => written.push(f) })).toBe(1);
		expect(written).toEqual([vol]);
		expect((await readEpub(vol)).novel?.chapters.map((c) => c.href !== null)).toEqual([true, true]);
	});

	it('is found by ADD on a grouped volume: the group, nothing added', async () => {
		const before = (db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n;
		expect(await add(2)).toBe(group);
		expect((db.prepare(`SELECT COUNT(*) AS n FROM series`).get() as { n: number }).n).toBe(before);
	});
});

describe('a full disk on a computer', () => {
	const MB = 1024 * 1024;
	/** What the disk says, as `diskRoom` would answer it. */
	let room: { used: number; free: number } | null = null;
	const computer = () => ({ ...deps(), room: async () => room });
	const add = (n: number) =>
		source.addNovel(`ln:good~${Buffer.from(`/novel/vol-${n}`).toString('base64url')}`, now);
	const chapter = (path: string) =>
		(db.prepare(`SELECT id FROM entries WHERE source_url = ?`).get(path) as { id: number }).id;
	const row = (path: string) => queue.queueRows(db).find((r) => r.entryId === chapter(path));
	const dir = join(library, 'devices/tsundoku/Library/Novels/Good Novels');

	beforeAll(async () => {
		db.exec(`DELETE FROM download_queue`);
		await add(7);
		await add(8);
	});
	// Each case's refusal is its own: what one left is forgotten, as a REMOVE would.
	beforeEach(async () => (await import('$lib/server/engine/lane')).roomMayHaveCome());

	it('holds a batch the disk has no room for: nothing fetched, no try spent, and it goes when there is', async () => {
		queue.enqueue([chapter('/novel/vol-7/c/1')], now, db);
		// Under the reserve a disk keeps.
		room = { used: 900 * MB, free: 100 * MB };
		chapterCalls = [];
		for (let i = 0; i < 3; i++) expect(await runNovelOnce(computer())).toBe(0);
		expect(chapterCalls).toEqual([]);
		expect(row('/novel/vol-7/c/1')).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
		expect(queue.waitsForRoom(db)).toBe(true);
		room = { used: 500 * MB, free: 500 * MB };
		expect(await runNovelOnce(computer())).toBe(1);
		expect(queue.waitsForRoom(db)).toBe(false);
	});

	it.each(['ENOSPC', 'SQLITE_FULL'])(
		'a book whose write is refused with %s waits whole, no try spent, no half book, until the disk has more',
		async (code) => {
			db.exec(`DELETE FROM download_queue`);
			queue.enqueue([chapter('/novel/vol-8/c/1'), chapter('/novel/vol-8/c/2')], now, db);
			room = { used: 0, free: 10_000 * MB };
			disk.refuse = code;
			try {
				expect(await runNovelOnce(computer())).toBe(0);
			} finally {
				disk.refuse = '';
			}
			for (const c of ['/novel/vol-8/c/1', '/novel/vol-8/c/2'])
				expect(row(c)).toMatchObject({ state: 'queued', tries: 0, failure: 'full' });
			expect(readdirSync(dir).filter((f) => f.endsWith('.partial'))).toEqual([]);
			// Not asked again while the disk says what it said.
			chapterCalls = [];
			expect(await runNovelOnce(computer())).toBe(0);
			expect(chapterCalls).toEqual([]);
			room = { used: 0, free: 10_002 * MB };
			expect(await runNovelOnce(computer())).toBe(2);
			expect(queue.queueRows(db)).toEqual([]);
			// Written again from the start by the next case.
			rmSync(join(dir, 'Volume 8.epub'), { force: true });
			db.prepare(`DELETE FROM novel_chapters WHERE entry_id IN (?, ?)`).run(
				chapter('/novel/vol-8/c/1'),
				chapter('/novel/vol-8/c/2')
			);
		}
	);

	it.each(['SQLITE_IOERR', 'EACCES'])(
		'a book whose write is refused with %s is the disk failing: each chapter spends its try',
		async (code) => {
			db.exec(`DELETE FROM download_queue`);
			queue.enqueue([chapter('/novel/vol-8/c/1')], now, db);
			room = { used: 0, free: 10_000 * MB };
			disk.refuse = code;
			try {
				expect(await runNovelOnce(computer())).toBe(0);
			} finally {
				disk.refuse = '';
			}
			expect(row('/novel/vol-8/c/1')).toMatchObject({ state: 'queued', tries: 1, failure: 'disk' });
			expect(queue.waitsForRoom(db)).toBe(false);
		}
	);
});
