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
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A cover's site is asked only when it's on the internet (net-guard.ts): the
// test's sites are, and one host stands for a site aimed at the workstation.
vi.mock('node:dns/promises', () => ({
	lookup: async (host: string) => [
		{ address: host === 'inside.example' ? '192.168.1.20' : '93.184.215.14', family: 4 }
	]
}));

// Which edition is asking: a cover's fetch that throws means something else
// in a tab with no fetcher (covers.ts, `refusedByTab`).
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' | 'local' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

const work = mkdtempSync(join(tmpdir(), 'tsundoku-covers-'));
// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.COVER_DIR = join(work, 'covers');

const { getDb } = await import('$lib/server/db');
const {
	automaticCover,
	coverComing,
	coverOptions,
	fetchNewCover,
	linkTakesCover,
	readBookCover,
	readCover,
	readPageThumb,
	refreshCovers,
	refreshSeriesCover,
	stopNewCoverTries
} = await import('$lib/server/covers');
const { samplePage } = await import('$lib/server/pages/sample');
const { zip } = await import('./helpers/zip-writer');

const png = samplePage(40, 1);
const db = getDb();
db.exec(
	`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Mihon', '${work}', 0), (2, 'Hentoid', '${work}/h', 1)`
);

/** A series with one entry; returns its id. */
function series(o: {
	title: string;
	root?: number;
	path?: string;
	file?: string;
	coverFile?: string | null;
	coverUrl?: string;
	available?: boolean;
	kind?: string;
}): number {
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, path, cover_url) VALUES (?, ?, ?, 0, ?, ?)`
			)
			.run(o.root ?? 1, o.title, o.kind ?? 'manga', o.path ?? '', o.coverUrl ?? '').lastInsertRowid
	);
	db.prepare(
		`INSERT INTO entries (series_id, position, label, added_at, file, available, cover_file) VALUES (?, 1, 'Ch. 1', 0, ?, ?, ?)`
	).run(id, o.file ?? '', o.available === false ? 0 : 1, o.coverFile ?? null);
	return id;
}
const row = (id: number) =>
	db.prepare(`SELECT cover_key, cover_at, cover_failed_at FROM series WHERE id = ?`).get(id) as {
		cover_key: string;
		cover_at: number | null;
		cover_failed_at: number | null;
	};

// A local book with its own cover.jpg beside the chapter folder.
mkdirSync(join(work, 'Local Book', 'chapter_1'), { recursive: true });
writeFileSync(join(work, 'Local Book', 'cover.jpg'), png);
writeFileSync(join(work, 'Local Book', 'chapter_1', '001.png'), png);
const local = series({
	title: 'Local Book',
	path: work,
	file: 'Local Book/chapter_1',
	coverFile: '../cover.jpg'
});
// A downloaded chapter, and the site's cover URL too.
mkdirSync(join(work, 'Downloaded'), { recursive: true });
writeFileSync(join(work, 'Downloaded', 'Chapter 1.cbz'), zip([{ name: '001.png', data: png }]));
const downloaded = series({
	title: 'Downloaded',
	path: join(work, 'Downloaded'),
	file: 'Chapter 1.cbz',
	coverUrl: 'https://site.example/covers/downloaded.jpg'
});
// Read online only: nothing on disk, just the URL.
const online = series({
	title: 'Online',
	available: false,
	coverUrl: 'https://site.example/covers/online.jpg#image-request'
});
const bare = series({ title: 'Nothing', available: false });

afterEach(() => {
	// A new series whose site refused is asked again for an hour: not into the next case.
	stopNewCoverTries();
	vi.unstubAllGlobals();
	on.edition = 'self';
});

describe('covers', () => {
	it('come from the files first, and never ask a site without leave', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		const counts = await refreshCovers({ remote: false, now: 1000 });
		expect(fetch).not.toHaveBeenCalled();
		expect(row(local).cover_key).toMatch(/^file:.*cover\.jpg$/);
		// Without the site, a downloaded chapter's first page stands in.
		expect(row(downloaded).cover_key).toMatch(/^page:/);
		expect(row(online).cover_at).toBeNull();
		expect(row(bare).cover_at).toBeNull();
		expect(counts.made).toBe(2);
		expect(existsSync(join(work, 'covers', `${local}.webp`))).toBe(true);
	});

	it('prefer the site’s cover to a first page, and change nothing on a second run', async () => {
		const fetch = vi.fn(async () => new Response(new Uint8Array(png), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		await refreshCovers({ remote: true, now: 2000 });
		expect(row(downloaded).cover_key).toBe('url:https://site.example/covers/downloaded.jpg');
		expect(row(online).cover_key).toBe('url:https://site.example/covers/online.jpg');
		// It asked as a browser on the site's own pages would.
		const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
		expect((init.headers as Record<string, string>).referer).toBe('https://site.example/');
		fetch.mockClear();
		const again = await refreshCovers({ remote: true, now: 3000 });
		expect(fetch).not.toHaveBeenCalled();
		expect(again.made).toBe(0);
	});

	// Seen live: ADD, then UNDO before the cover arrived, left
	// a cover under an id the next new series would be given.
	it('write nothing for a series removed while its cover was fetched', async () => {
		const gone = series({
			title: 'Undone',
			available: false,
			coverUrl: 'https://site.example/covers/undone.jpg'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				db.prepare(`DELETE FROM series WHERE id = ?`).run(gone);
				return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
			})
		);
		await refreshCovers({ ids: [gone], remote: true, now: 4000 });
		expect(existsSync(join(work, 'covers', `${gone}.webp`))).toBe(false);
	});

	it('of a series just added are waited for a moment, and said to be on their way', async () => {
		const url = 'https://site.example/covers/new.jpg';
		const [quick, slow, refused] = ['Quick', 'Slow', 'Refused'].map((title) =>
			series({ title, available: false, coverUrl: `${url}?${title}` })
		);
		let answer = () => {};
		const gate = new Promise<void>((go) => (answer = go));
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: string | URL) => {
				if (String(u).includes('Slow')) await gate;
				if (String(u).includes('Refused')) return new Response('', { status: 403 });
				return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
			})
		);
		// Nothing was added: nobody waits.
		expect(await coverComing()).toBe(false);
		for (const id of [quick, slow, refused]) fetchNewCover(id);
		// The screen ADD leads to is asked for at once, and has the cover.
		expect(await coverComing(quick)).toBe(false);
		expect(row(quick).cover_at).not.toBeNull();
		// A slow site: the screen isn't held, and looks again.
		expect(await coverComing(slow, 20)).toBe(true);
		expect(await coverComing(undefined, 20)).toBe(true);
		// Refused ends too, with none.
		expect(await coverComing(refused)).toBe(false);
		expect(row(refused).cover_at).toBeNull();
		answer();
		expect(await coverComing(slow)).toBe(false);
		expect(row(slow).cover_at).not.toBeNull();
		expect(await coverComing()).toBe(false);
	});

	it('remember a refusing site for a week, and keep a page meanwhile', async () => {
		db.prepare(`UPDATE series SET cover_url = 'https://site.example/gone.jpg' WHERE id = ?`).run(
			downloaded
		);
		const fetch = vi.fn(async () => new Response('no', { status: 403 }));
		vi.stubGlobal('fetch', fetch);
		await refreshCovers({ ids: [downloaded], remote: true, now: 10_000 });
		expect(row(downloaded).cover_failed_at).toBe(10_000);
		expect(row(downloaded).cover_key).toMatch(/^page:/);
		fetch.mockClear();
		await refreshCovers({ ids: [downloaded], remote: true, now: 20_000 });
		expect(fetch).not.toHaveBeenCalled();
		await refreshCovers({ ids: [downloaded], remote: true, now: 10_000 + 8 * 24 * 3600_000 });
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('never ask an address on the workstation’s own network', async () => {
		const inside = series({
			title: 'Inside',
			available: false,
			coverUrl: 'http://inside.example/cover.jpg'
		});
		const fetch = vi.fn(async () => new Response(new Uint8Array(png), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		await refreshCovers({ ids: [inside], remote: true, now: 30_000 });
		expect(fetch).not.toHaveBeenCalled();
		expect(row(inside).cover_key).not.toMatch(/^url:/);
	});

	it('come from a catalogue link when the site refuses, before a first page (doc/LINKS.md)', async () => {
		const dead = series({
			title: 'Dead URL',
			available: false,
			coverUrl: 'https://gone.example/cover.jpg'
		});
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, cover_url, linked_at, resolved_at)
			VALUES (?, 85143, 122663, 'mihon', 'https://s4.anilist.co/cover/85143.jpg', 0, 0)`
		).run(dead);
		const fetch = vi.fn(async (url: string) =>
			url.includes('anilist')
				? new Response(new Uint8Array(png), { status: 200 })
				: new Response('gone', { status: 404 })
		);
		vi.stubGlobal('fetch', fetch);
		await refreshCovers({ ids: [dead], remote: true, now: 30_000 });
		expect(row(dead)).toMatchObject({ cover_key: 'link:anilist:85143', cover_failed_at: 30_000 });
		expect(automaticCover(dead)).toBe('link');
		// Local only: kept as it is, and nothing asked.
		fetch.mockClear();
		expect((await refreshCovers({ ids: [dead], remote: false, now: 40_000 })).kept).toBe(1);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('come from a link exactly where LINKS says they will (linkTakesCover)', async () => {
		const ago = Date.now() - 3600_000;
		const thumb = (id: number) => {
			mkdirSync(join(work, 'covers'), { recursive: true });
			writeFileSync(join(work, 'covers', `${id}.webp`), 'drawn');
		};
		const set = (id: number, o: Record<string, string | number | null>) =>
			db
				.prepare(
					`UPDATE series SET ${Object.keys(o)
						.map((k) => `${k} = ?`)
						.join(', ')} WHERE id = ?`
				)
				.run(...Object.values(o), id);
		const site = (name: string) => `https://site.example/covers/${name}.jpg`;
		const states: { name: string; link: boolean; make: () => Promise<number> | number }[] = [
			{
				name: 'a first page drawn in its place',
				link: true,
				make: async () => {
					mkdirSync(join(work, 'Paged'), { recursive: true });
					writeFileSync(join(work, 'Paged', 'Ch 1.cbz'), zip([{ name: '001.png', data: png }]));
					const id = series({ title: 'Paged', path: join(work, 'Paged'), file: 'Ch 1.cbz' });
					await refreshCovers({ ids: [id], remote: false });
					expect(row(id).cover_key).toMatch(/^page:/);
					return id;
				}
			},
			// Kept with no key over a file made under another (what a take-out leaves).
			{
				name: 'a picture kept with no key, its site inside its week',
				link: true,
				make: () => {
					const id = series({ title: 'Kept', available: false, coverUrl: site('kept') });
					set(id, {
						cover_key: '',
						cover_file_key: `url:${site('other')}`,
						cover_at: 1,
						cover_failed_at: ago
					});
					thumb(id);
					return id;
				}
			},
			{
				name: 'a picture kept with no key, its site due again and refusing',
				link: true,
				make: () => {
					const id = series({ title: 'Due', available: false, coverUrl: site('due') });
					set(id, { cover_key: '', cover_file_key: `url:${site('other')}`, cover_at: 1 });
					thumb(id);
					return id;
				}
			},
			// Drawn and stamped by nobody (migration 106's video rows): held for its site.
			{
				name: 'a picture nobody stamped, its site due again and refusing',
				link: false,
				make: () => {
					const id = series({ title: 'Held', available: false, coverUrl: site('held') });
					set(id, { cover_key: '', cover_at: 1 });
					thumb(id);
					return id;
				}
			},
			{
				name: 'a picture nobody stamped, its site inside its week',
				link: false,
				make: () => {
					const id = series({ title: 'Held Week', available: false, coverUrl: site('held2') });
					set(id, { cover_key: '', cover_at: 1, cover_failed_at: ago });
					thumb(id);
					return id;
				}
			},
			{
				name: 'nothing drawn',
				link: true,
				make: () => series({ title: 'Undrawn', available: false })
			},
			{
				name: 'the site’s picture under its address',
				link: false,
				make: () => {
					const id = series({ title: 'Worn', available: false, coverUrl: site('worn') });
					set(id, {
						cover_key: `url:${site('worn')}`,
						cover_file_key: `url:${site('worn')}`,
						cover_at: 1
					});
					thumb(id);
					return id;
				}
			},
			{
				name: 'the files’ own cover',
				link: false,
				make: async () => {
					mkdirSync(join(work, 'Owned', 'c1'), { recursive: true });
					writeFileSync(join(work, 'Owned', 'cover.jpg'), png);
					const id = series({
						title: 'Owned',
						path: work,
						file: 'Owned/c1',
						coverFile: '../cover.jpg'
					});
					await refreshCovers({ ids: [id], remote: false });
					return id;
				}
			},
			{
				name: 'a page chosen',
				link: false,
				make: async () => {
					mkdirSync(join(work, 'Chosen'), { recursive: true });
					writeFileSync(join(work, 'Chosen', 'Ch 1.cbz'), zip([{ name: '001.png', data: png }]));
					const id = series({ title: 'Chosen', path: join(work, 'Chosen'), file: 'Ch 1.cbz' });
					const e = (
						db.prepare(`SELECT id FROM entries WHERE series_id = ?`).get(id) as { id: number }
					).id;
					set(id, { cover_entry: e, cover_page: 0 });
					return id;
				}
			}
		];
		// The site refuses, as one whose cover never came most often does; the link answers.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url.includes('anilist')
					? new Response(new Uint8Array(png), { status: 200 })
					: new Response('gone', { status: 404 })
			)
		);
		let anilist = 990_100;
		for (const state of states) {
			const id = await state.make();
			const said = linkTakesCover(id);
			anilist += 1;
			db.prepare(
				`INSERT INTO series_links (series_id, anilist_id, via, cover_url, linked_at, resolved_at)
				VALUES (?, ?, 'review', ?, 0, 0)`
			).run(id, anilist, `https://s4.anilist.co/cover/${anilist}.jpg`);
			await refreshCovers({ ids: [id], remote: true });
			expect({ state: state.name, said }).toEqual({ state: state.name, said: state.link });
			expect({ state: state.name, link: row(id).cover_key.startsWith('link:') }).toEqual({
				state: state.name,
				link: said
			});
		}
	});

	it('say NOW beside a source only while the file is that source’s picture (coverOptions)', () => {
		const url = 'https://site.example/covers/now.jpg';
		const id = series({ title: 'Worn now', available: false, coverUrl: url });
		mkdirSync(join(work, 'covers'), { recursive: true });
		writeFileSync(join(work, 'covers', `${id}.webp`), 'drawn');
		const now = () => coverOptions(id, null, '').find((o) => o.key === 'source')?.now;
		db.prepare(
			`UPDATE series SET cover_key = ?, cover_file_key = ?, cover_at = 1 WHERE id = ?`
		).run(`url:${url}`, `url:${url}`, id);
		expect(now()).toBe(true);
		// The key reached the row without its file: the file is another's picture.
		db.prepare(`UPDATE series SET cover_file_key = 'page:1:x' WHERE id = ?`).run(id);
		expect(now()).toBe(false);
	});

	it('are hidden with their series', async () => {
		const hidden = series({
			title: 'Hidden',
			root: 2,
			path: work,
			file: 'Local Book/chapter_1',
			coverFile: '../cover.jpg'
		});
		await refreshCovers({ ids: [hidden], remote: false, now: 5000 });
		expect(await readCover(hidden, false)).toBeNull();
		expect((await readCover(hidden, true))?.at).toBe(5000);
		expect(await readCover(local, false)).not.toBeNull();
	});
});

describe('a picture nobody stamped, with a site to ask (migration 106’s anime, films and shows)', () => {
	const WEEK = 7 * 24 * 3600_000;
	const drawn = (id: number) => readFileSync(join(work, 'covers', `${id}.webp`), 'utf8');
	/** A linked anime as migration 106 leaves one: its picture drawn, no key, no stamp. */
	const unstamped = (title: string, coverUrl: string) => {
		const id = series({ title, kind: 'anime', available: false, coverUrl });
		db.prepare(
			`UPDATE series SET cover_key = '', cover_file_key = NULL, cover_at = 1 WHERE id = ?`
		).run(id);
		mkdirSync(join(work, 'covers'), { recursive: true });
		writeFileSync(join(work, 'covers', `${id}.webp`), 'the picture drawn');
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, cover_url, linked_at, resolved_at)
			VALUES (?, ?, 'review', ?, 0, 0)`
		).run(id, 990_500 + id, `https://s4.anilist.co/cover/${990_500 + id}.jpg`);
		return id;
	};
	const stamp = (id: number) =>
		(
			db.prepare(`SELECT cover_file_key AS stamp FROM series WHERE id = ?`).get(id) as {
				stamp: string | null;
			}
		).stamp;
	/** The site answers as `site` says; the link always would. */
	const sites = (site: () => Response | Promise<Response>) => {
		const fetch = vi.fn(async (url: string) =>
			url.includes('anilist') ? new Response(new Uint8Array(png), { status: 200 }) : site()
		);
		vi.stubGlobal('fetch', fetch);
		return fetch;
	};
	const linkAsked = (fetch: ReturnType<typeof vi.fn>) =>
		fetch.mock.calls.some((c) => String(c[0]).includes('anilist'));

	it('stays drawn when its site doesn’t answer, and the link’s cover never takes its place', async () => {
		const id = unstamped('Held Gone', 'https://gone.example/held.jpg');
		const fetch = sites(() => new Response('gone', { status: 404 }));
		await refreshCovers({ ids: [id], remote: true, now: 100_000 });
		expect(row(id)).toMatchObject({ cover_key: '', cover_at: 1, cover_failed_at: 100_000 });
		expect(stamp(id)).toBeNull();
		expect(drawn(id)).toBe('the picture drawn');
		expect(linkAsked(fetch)).toBe(false);
		// Inside its week the site isn't asked, and the link still isn't.
		fetch.mockClear();
		await refreshCovers({ ids: [id], remote: true, now: 200_000 });
		expect(fetch).not.toHaveBeenCalled();
		expect(drawn(id)).toBe('the picture drawn');
		// A later pass asks again, and a site that answers then replaces it.
		sites(() => new Response(new Uint8Array(png), { status: 200 }));
		await refreshCovers({ ids: [id], remote: true, now: 100_000 + WEEK });
		expect(row(id).cover_key).toBe('url:https://gone.example/held.jpg');
		expect(stamp(id)).toBe('url:https://gone.example/held.jpg');
		expect(drawn(id)).not.toBe('the picture drawn');
	});

	it('stays drawn when the ask throws (the engine not running)', async () => {
		const id = unstamped('Held Engine', 'http://engine.example/image/abc');
		const fetch = sites(() => {
			throw new TypeError('fetch failed');
		});
		await refreshCovers({ ids: [id], remote: true, now: 300_000 });
		expect(row(id).cover_key).toBe('');
		expect(drawn(id)).toBe('the picture drawn');
		expect(linkAsked(fetch)).toBe(false);
	});

	it('is replaced by its site’s picture when the site answers', async () => {
		const id = unstamped('Held Answered', 'https://site.example/covers/answered.jpg');
		const fetch = sites(() => new Response(new Uint8Array(png), { status: 200 }));
		await refreshCovers({ ids: [id], remote: true, now: 400_000 });
		expect(row(id).cover_key).toBe('url:https://site.example/covers/answered.jpg');
		expect(stamp(id)).toBe('url:https://site.example/covers/answered.jpg');
		expect(drawn(id)).not.toBe('the picture drawn');
		expect(linkAsked(fetch)).toBe(false);
	});

	it('holds a row put back with a key and no stamp the same way', async () => {
		const id = unstamped('Held Keyed', 'https://gone.example/keyed.jpg');
		db.prepare(
			`UPDATE series SET cover_key = 'url:https://gone.example/keyed.jpg' WHERE id = ?`
		).run(id);
		const fetch = sites(() => new Response('gone', { status: 404 }));
		await refreshCovers({ ids: [id], remote: true, now: 500_000 });
		expect(drawn(id)).toBe('the picture drawn');
		expect(linkAsked(fetch)).toBe(false);
	});

	it('with its file gone, holds nothing: the link’s cover stands in for a site that fails', async () => {
		const id = unstamped('Held Fileless', 'https://gone.example/fileless.jpg');
		rmSync(join(work, 'covers', `${id}.webp`));
		const fetch = sites(() => new Response('gone', { status: 404 }));
		await refreshCovers({ ids: [id], remote: true, now: 550_000 });
		expect(row(id).cover_key).toBe(`link:anilist:${990_500 + id}`);
		expect(linkAsked(fetch)).toBe(true);
	});

	it('with no site to ask, is made from its link: nothing else ever could', async () => {
		const id = unstamped('Held Siteless', '');
		const fetch = sites(() => new Response('', { status: 404 }));
		await refreshCovers({ ids: [id], remote: true, now: 600_000 });
		expect(row(id).cover_key).toBe(`link:anilist:${990_500 + id}`);
		expect(linkAsked(fetch)).toBe(true);
	});

	it('says COVER STAYS on LINKS, as the pass keeps it (linkTakesCover)', () => {
		const id = unstamped('Held Line', 'https://site.example/covers/line.jpg');
		expect(linkTakesCover(id)).toBe(false);
		// Made by a pass under its key, it is fresh, and still stays.
		db.prepare(`UPDATE series SET cover_key = ?, cover_file_key = ? WHERE id = ?`).run(
			'url:https://site.example/covers/line.jpg',
			'url:https://site.example/covers/line.jpg',
			id
		);
		expect(linkTakesCover(id)).toBe(false);
		// Its site's address changed since: no longer held, no longer fresh, the link's.
		db.prepare(
			`UPDATE series SET cover_url = 'https://site.example/covers/moved.jpg' WHERE id = ?`
		).run(id);
		expect(linkTakesCover(id)).toBe(true);
	});
});

describe('a cover the tab could not ask for', () => {
	const siteOnly = (title: string) =>
		series({ title, available: false, coverUrl: `https://site.example/covers/${title}.jpg` });
	const refused = () =>
		vi.fn(async () => {
			throw new TypeError('NetworkError when attempting to fetch resource.');
		});

	it('in a tab, a fetch that throws costs the site nothing: the next pass asks again', async () => {
		on.edition = 'web';
		const id = siteOnly('tab-refused');
		const fetch = refused();
		vi.stubGlobal('fetch', fetch);
		await refreshCovers({ ids: [id], remote: true, now: 50_000 });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(row(id).cover_failed_at).toBeNull();
		// The fetcher installed (or the network back): asked, and made.
		const answered = vi.fn(async () => new Response(new Uint8Array(png), { status: 200 }));
		vi.stubGlobal('fetch', answered);
		await refreshCovers({ ids: [id], remote: true, now: 60_000 });
		expect(answered).toHaveBeenCalledTimes(1);
		expect(row(id).cover_key).toBe('url:https://site.example/covers/tab-refused.jpg');
	});

	it('in a tab, a site that answers 403 or times out is still left for a week', async () => {
		on.edition = 'web';
		const status = siteOnly('tab-403');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('no', { status: 403 }))
		);
		await refreshCovers({ ids: [status], remote: true, now: 70_000 });
		expect(row(status).cover_failed_at).toBe(70_000);
		const slow = siteOnly('tab-timeout');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new DOMException('The operation timed out.', 'TimeoutError');
			})
		);
		await refreshCovers({ ids: [slow], remote: true, now: 80_000 });
		expect(row(slow).cover_failed_at).toBe(80_000);
	});

	it('on THIS PHONE and on a server, a fetch that throws is the site’s, as before', async () => {
		for (const edition of ['local', 'self'] as const) {
			on.edition = edition;
			const id = siteOnly(`thrown-${edition}`);
			const fetch = refused();
			vi.stubGlobal('fetch', fetch);
			await refreshCovers({ ids: [id], remote: true, now: 90_000 });
			expect(row(id).cover_failed_at).toBe(90_000);
			await refreshCovers({ ids: [id], remote: true, now: 100_000 });
			expect(fetch).toHaveBeenCalledTimes(1);
		}
	});

	describe('on a server of the reader’s own', () => {
		// serverFor asks the catalog's origin: a cover there is asked with askServer, its sign-in on.
		const SERVER = 'https://shelf.example';
		db.prepare(
			`INSERT INTO opds_servers (name, catalog, version, sign_in, added_at) VALUES ('Shelf', ?, '1.2', 'none', 0)`
		).run(`${SERVER}/opds/catalog`);
		const served = (title: string) =>
			series({
				title,
				available: false,
				coverUrl: `${SERVER}/opds/cover/${title}?apikey=s3cret`
			});
		let logged: string[];
		beforeEach(() => {
			logged = [];
			vi.spyOn(console, 'log').mockImplementation(
				(line: unknown) => void logged.push(String(line))
			);
		});
		afterEach(() => vi.mocked(console.log).mockRestore());

		it('in a tab, a fetch that throws costs the server nothing: the next pass asks again', async () => {
			on.edition = 'web';
			const id = served('tab-thrown');
			const fetch = refused();
			vi.stubGlobal('fetch', fetch);
			await refreshCovers({ ids: [id], remote: true, now: 110_000 });
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(row(id).cover_failed_at).toBeNull();
			// One line, with the host alone: the path carries the server's key.
			expect(logged).toEqual([`covers: series ${id}: shelf.example failed: ServerAway`]);
			const answered = vi.fn(async () => new Response(new Uint8Array(png), { status: 200 }));
			vi.stubGlobal('fetch', answered);
			await refreshCovers({ ids: [id], remote: true, now: 120_000 });
			expect(answered).toHaveBeenCalledTimes(1);
			expect(row(id).cover_key).toBe(`url:${SERVER}/opds/cover/tab-thrown?apikey=s3cret`);
			expect(row(id).cover_failed_at).toBeNull();
		});

		it.each([401, 403, 500])(
			'in a tab, a server that answers %i is left for a week',
			async (status) => {
				on.edition = 'web';
				const id = served(`tab-${status}`);
				const fetch = vi.fn(async () => new Response('no', { status }));
				vi.stubGlobal('fetch', fetch);
				await refreshCovers({ ids: [id], remote: true, now: 130_000 });
				expect(fetch).toHaveBeenCalledTimes(1);
				expect(row(id).cover_failed_at).toBe(130_000);
				expect(logged).toEqual([
					`covers: series ${id}: shelf.example ${status === 500 ? 'answered 500' : 'failed: SignInRefused'}`
				]);
				await refreshCovers({ ids: [id], remote: true, now: 140_000 });
				expect(fetch).toHaveBeenCalledTimes(1);
			}
		);

		it('in a tab, a server that does not answer in 15 s is left for a week', async () => {
			on.edition = 'web';
			const id = served('tab-silent');
			const fetch = vi.fn(() => new Promise<Response>(() => {}));
			vi.stubGlobal('fetch', fetch);
			vi.useFakeTimers();
			try {
				const pass = refreshCovers({ ids: [id], remote: true, now: 150_000 });
				await vi.advanceTimersByTimeAsync(15_000);
				await pass;
			} finally {
				vi.useRealTimers();
			}
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(row(id).cover_failed_at).toBe(150_000);
			expect(logged).toEqual([
				`covers: series ${id}: shelf.example failed: ServerAway (no answer in 15 s)`
			]);
		});

		it('in a tab, a picture too big is the server’s, as a site’s is', async () => {
			on.edition = 'web';
			const id = served('tab-big');
			vi.stubGlobal(
				'fetch',
				vi.fn(
					async () =>
						new Response(new Uint8Array(png), {
							status: 200,
							headers: { 'content-length': String(21 * 1024 * 1024) }
						})
				)
			);
			await refreshCovers({ ids: [id], remote: true, now: 160_000 });
			expect(row(id).cover_failed_at).toBe(160_000);
		});

		it('on THIS PHONE and on a server, a fetch that throws is the server’s, as before', async () => {
			for (const edition of ['local', 'self'] as const) {
				on.edition = edition;
				const id = served(`thrown-${edition}`);
				const fetch = refused();
				vi.stubGlobal('fetch', fetch);
				await refreshCovers({ ids: [id], remote: true, now: 170_000 });
				expect(row(id).cover_failed_at).toBe(170_000);
				await refreshCovers({ ids: [id], remote: true, now: 180_000 });
				expect(fetch).toHaveBeenCalledTimes(1);
			}
		});
	});
});

describe('a first page is only a pages kind’s cover', () => {
	// covers.ts's pageSource asks the kind's medium. The same
	// downloaded CBZ that gives a manga its first-page cover gives a novel or
	// an anime none: a text's cover is its EPUB's, a video has no pages.
	it('gives a novel whose first entry is not an EPUB no page cover', async () => {
		const novel = series({
			title: 'Paged Novel',
			kind: 'novel',
			path: join(work, 'Downloaded'),
			file: 'Chapter 1.cbz'
		});
		expect(automaticCover(novel)).toBe('none');
		await refreshSeriesCover(novel);
		expect(row(novel).cover_key).not.toMatch(/^page:/);
		expect(existsSync(join(work, 'covers', `${novel}.webp`))).toBe(false);
	});

	it('gives an anime no page cover', async () => {
		const anime = series({
			title: 'Paged Anime',
			kind: 'anime',
			path: join(work, 'Downloaded'),
			file: 'Chapter 1.cbz'
		});
		expect(automaticCover(anime)).toBe('none');
		await refreshSeriesCover(anime);
		expect(row(anime).cover_key).not.toMatch(/^page:/);
		expect(existsSync(join(work, 'covers', `${anime}.webp`))).toBe(false);
	});
});

describe('book covers', () => {
	const entryOf = (seriesId: number) =>
		(db.prepare(`SELECT id FROM entries WHERE series_id = ?`).get(seriesId) as { id: number }).id;
	const made = (entryId: number) =>
		readdirSync(join(work, 'covers', 'books')).filter((f) => f.startsWith(`${entryId}-`));

	it('come from the first page, as a thumbnail kept on the library disk', async () => {
		const e = entryOf(downloaded);
		const c = await readBookCover(e, false);
		expect(c?.version).toBe('first');
		expect(c!.body.subarray(8, 12).toString()).toBe('WEBP');
		expect(made(e)).toHaveLength(1);
	});

	it('follow the page the user chose, replacing the one made before', async () => {
		const e = entryOf(downloaded);
		const before = made(e);
		db.prepare(`UPDATE entries SET cover_page = 0 WHERE id = ?`).run(e);
		expect((await readBookCover(e, false))?.version).toBe('p0');
		expect(made(e)).toHaveLength(1);
		expect(made(e)).not.toEqual(before);
	});

	it('use the cover file a folder carries', async () => {
		const e = entryOf(local);
		expect((await readBookCover(e, false))?.body.length).toBeGreaterThan(0);
	});

	it('are nothing for a book not on disk, and hidden with their series', async () => {
		expect(await readBookCover(entryOf(bare), false)).toBeNull();
		mkdirSync(join(work, 'h', 'Hidden Book'), { recursive: true });
		writeFileSync(
			join(work, 'h', 'Hidden Book', 'Chapter 1.cbz'),
			zip([{ name: '001.png', data: png }])
		);
		const hidden = series({
			title: 'Hidden Book',
			root: 2,
			path: join(work, 'h', 'Hidden Book'),
			file: 'Chapter 1.cbz'
		});
		expect(await readBookCover(entryOf(hidden), false)).toBeNull();
		expect(await readBookCover(entryOf(hidden), true)).not.toBeNull();
	});
});

describe('page thumbnails', () => {
	const entryOf = (seriesId: number) =>
		(db.prepare(`SELECT id FROM entries WHERE series_id = ?`).get(seriesId) as { id: number }).id;

	it('are small WebPs of the page, made once and kept', async () => {
		const e = entryOf(downloaded);
		const t = await readPageThumb(e, 0, false);
		expect(t!.subarray(8, 12).toString()).toBe('WEBP');
		const kept = readdirSync(join(work, 'covers', 'pages', String(e)));
		expect(kept).toHaveLength(1);
		expect(await readPageThumb(e, 0, false)).toEqual(t);
		expect(readdirSync(join(work, 'covers', 'pages', String(e)))).toEqual(kept);
	});

	it("are nothing for a page that isn't there", async () => {
		expect(await readPageThumb(entryOf(downloaded), 99, false)).toBeNull();
		expect(await readPageThumb(entryOf(bare), 0, false)).toBeNull();
	});
});

describe('covers the user chose, and a series of books’ first book', () => {
	const key = (id: number) => row(id).cover_key;
	const entryOf = (seriesId: number) =>
		(db.prepare(`SELECT id FROM entries WHERE series_id = ?`).get(seriesId) as { id: number }).id;

	it('a chosen page wins over every other source, and automatic comes back', async () => {
		const e = entryOf(downloaded);
		db.prepare(`UPDATE series SET cover_entry = ?, cover_page = 0 WHERE id = ?`).run(e, downloaded);
		await refreshSeriesCover(downloaded);
		expect(key(downloaded)).toBe(`chosen:${e}:0`);
		db.prepare(`UPDATE series SET cover_entry = NULL, cover_page = NULL WHERE id = ?`).run(
			downloaded
		);
		await refreshSeriesCover(downloaded);
		expect(key(downloaded)).not.toMatch(/^chosen:/);
	});

	it('a series of books wears its first book’s cover, following the page chosen for it and the order', async () => {
		mkdirSync(join(work, 'Books'), { recursive: true });
		const two = zip([
			{ name: '001.png', data: png },
			{ name: '002.png', data: samplePage(200, 2) }
		]);
		writeFileSync(join(work, 'Books', 'A.cbz'), two);
		writeFileSync(join(work, 'Books', 'B.cbz'), two);
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, path) VALUES (1, 'Books', 'doujin', 0, ?)`
				)
				.run(join(work, 'Books')).lastInsertRowid
		);
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, available) VALUES (?, ?, ?, 0, ?, 1)`
		);
		const a = Number(put.run(id, 1, 'Book 1', 'A.cbz').lastInsertRowid);
		const b = Number(put.run(id, 2, 'Book 2', 'B.cbz').lastInsertRowid);
		expect(automaticCover(id)).toBe('book');
		await refreshSeriesCover(id);
		expect(key(id)).toBe(`book:${a}:p0`);
		db.prepare(`UPDATE entries SET cover_page = 1 WHERE id = ?`).run(a);
		await refreshSeriesCover(id);
		expect(key(id)).toBe(`book:${a}:p1`);
		// Reordered: the new first book's cover.
		db.prepare(
			`UPDATE entries SET position = CASE id WHEN ? THEN 2 ELSE 1 END WHERE series_id = ?`
		).run(a, id);
		await refreshSeriesCover(id);
		expect(key(id)).toBe(`book:${b}:p0`);
	});
});

// Last in the file: its whole-library pass stamps every site's failure with
// the fake clock's time, which the cases above, on their own `now`, would
// read as a week not yet over.
describe('a new series whose cover fails at ADD', () => {
	const MIN = 60_000;
	const site = (title: string) =>
		series({ title, available: false, coverUrl: `https://ladder.example/covers/${title}.jpg` });
	/** How often a fetch asked for one series' cover. */
	const asks = (fetch: ReturnType<typeof vi.fn>, title: string) =>
		fetch.mock.calls.filter((c) => String(c[0]).includes(`/${title}.jpg`)).length;
	/** Its next try is waiting: the ladder's timer is the only one a finished try leaves. */
	const waiting = () => vi.getTimerCount() === 1;
	/** Real turns of the event loop until `done` holds: the fake timers stop only the clock. */
	const until = async (done: () => boolean) => {
		const end = performance.now() + 10_000;
		while (!done()) {
			if (performance.now() > end) throw new Error('it never happened');
			await new Promise((turn) => setImmediate(turn));
		}
	};
	/** A few real turns, for a "nothing more happens" to have had its chance. */
	const turns = async (n = 50) => {
		for (let i = 0; i < n; i++) await new Promise((turn) => setImmediate(turn));
	};
	const busy = () => new Response('busy', { status: 503 });
	const picture = () =>
		new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	});
	afterEach(() => {
		stopNewCoverTries();
		vi.useRealTimers();
	});

	for (const edition of ['self', 'web'] as const) {
		it(`is asked again a minute later, and made, without the screen waiting (${edition})`, async () => {
			on.edition = edition;
			const title = `again-${edition}`;
			const id = site(title);
			let answers = false;
			const fetch = vi.fn(async () => {
				if (answers) return picture();
				// A tab's own refusal throws; a server's site answers.
				if (edition === 'web')
					throw new TypeError('NetworkError when attempting to fetch resource.');
				return busy();
			});
			vi.stubGlobal('fetch', fetch);
			fetchNewCover(id);
			await until(() => asks(fetch, title) === 1 && waiting());
			// A tab's refusal costs the site nothing; a server's costs its week, for now.
			expect(row(id).cover_failed_at === null).toBe(edition === 'web');
			// The first pass is over: the screen doesn't wait for the tries.
			expect(await coverComing(id)).toBe(false);
			expect(await coverComing()).toBe(false);
			answers = true;
			await vi.advanceTimersByTimeAsync(MIN - 1);
			expect(asks(fetch, title)).toBe(1);
			await vi.advanceTimersByTimeAsync(1);
			await until(() => row(id).cover_at !== null);
			expect(asks(fetch, title)).toBe(2);
			expect(row(id).cover_key).toBe(`url:https://ladder.example/covers/${title}.jpg`);
			expect(row(id).cover_failed_at).toBeNull();
			// Made: nothing more is asked.
			await turns();
			expect(vi.getTimerCount()).toBe(0);
			await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
			expect(asks(fetch, title)).toBe(2);
		});
	}

	it('asks a site that keeps failing four times in about 71 minutes, then leaves it for its week', async () => {
		const id = site('refusing');
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'refusing') === 1 && waiting());
		let last = 0;
		for (const [wait, n] of [
			[MIN, 2],
			[10 * MIN, 3],
			[60 * MIN, 4]
		]) {
			await vi.advanceTimersByTimeAsync(wait - 1);
			expect(asks(fetch, 'refusing')).toBe(n - 1);
			await vi.advanceTimersByTimeAsync(1);
			last = Date.now();
			await until(() => asks(fetch, 'refusing') === n && row(id).cover_failed_at === last);
			if (n < 4) await until(waiting);
		}
		await turns();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
		await refreshCovers({ ids: [id], remote: true });
		expect(asks(fetch, 'refusing')).toBe(4);
		// The week starts at the last try.
		expect(row(id).cover_failed_at).toBe(last);
	});

	it('keeps the week for every pass but its own: START SCAN five minutes in asks nothing', async () => {
		const id = site('scanned');
		const other = site('scanned-other');
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'scanned') === 1 && waiting());
		await vi.advanceTimersByTimeAsync(MIN);
		await until(() => asks(fetch, 'scanned') === 2 && waiting());
		await vi.advanceTimersByTimeAsync(4 * MIN);
		await refreshCovers();
		// The pass asked a site it had never asked, and not the one inside its week.
		expect(asks(fetch, 'scanned-other')).toBe(1);
		expect(asks(fetch, 'scanned')).toBe(2);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(other);
	});

	it('asks nothing more once the series is gone (UNDO)', async () => {
		const id = site('undone-later');
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'undone-later') === 1 && waiting());
		db.prepare(`DELETE FROM series WHERE id = ?`).run(id);
		await vi.advanceTimersByTimeAsync(MIN);
		await turns();
		expect(asks(fetch, 'undone-later')).toBe(1);
		// The try ran and scheduled no other.
		expect(vi.getTimerCount()).toBe(0);
	});

	it('stops once a cover is chosen meanwhile', async () => {
		mkdirSync(join(work, 'Chosen Later'), { recursive: true });
		const id = series({
			title: 'chosen-later',
			path: join(work, 'Chosen Later'),
			file: 'Chapter 1.cbz',
			available: false,
			coverUrl: 'https://ladder.example/covers/chosen-later.jpg'
		});
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'chosen-later') === 1 && waiting());
		// The chapter downloaded, and its first page chosen.
		writeFileSync(
			join(work, 'Chosen Later', 'Chapter 1.cbz'),
			zip([{ name: '001.png', data: png }])
		);
		const entry = (
			db.prepare(`SELECT id FROM entries WHERE series_id = ?`).get(id) as { id: number }
		).id;
		db.prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(entry);
		db.prepare(`UPDATE series SET cover_entry = ?, cover_page = 0 WHERE id = ?`).run(entry, id);
		await refreshSeriesCover(id);
		expect(row(id).cover_key).toBe(`chosen:${entry}:0`);
		await vi.advanceTimersByTimeAsync(MIN);
		await turns();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
		expect(asks(fetch, 'chosen-later')).toBe(1);
		expect(row(id).cover_key).toBe(`chosen:${entry}:0`);
	});

	it('goes on over a first page a try makes, until the site’s own cover comes', async () => {
		mkdirSync(join(work, 'Downloaded Later'), { recursive: true });
		const id = series({
			title: 'downloaded-later',
			path: join(work, 'Downloaded Later'),
			file: 'Chapter 1.cbz',
			available: false,
			coverUrl: 'https://ladder.example/covers/downloaded-later.jpg'
		});
		let answers = false;
		const fetch = vi.fn(async () => (answers ? picture() : busy()));
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'downloaded-later') === 1 && waiting());
		// Chapter 1 downloaded before the first try: a download makes no cover.
		writeFileSync(
			join(work, 'Downloaded Later', 'Chapter 1.cbz'),
			zip([{ name: '001.png', data: png }])
		);
		db.prepare(`UPDATE entries SET available = 1 WHERE series_id = ?`).run(id);
		await vi.advanceTimersByTimeAsync(MIN);
		await until(() => asks(fetch, 'downloaded-later') === 2 && row(id).cover_key !== '');
		// The site failed again, and its try made the first page as the stand-in.
		expect(row(id).cover_key).toMatch(/^page:/);
		await until(waiting);
		answers = true;
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await until(() => row(id).cover_key.startsWith('url:'));
		expect(asks(fetch, 'downloaded-later')).toBe(3);
		expect(row(id).cover_key).toBe('url:https://ladder.example/covers/downloaded-later.jpg');
		expect(row(id).cover_failed_at).toBeNull();
		await turns();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
		expect(asks(fetch, 'downloaded-later')).toBe(3);
	});

	it('goes on over a link’s cover a try makes, until the site’s own cover comes', async () => {
		const id = site('linked-later');
		// A catalogue link with a cover (doc/LINKS.md): made-up ids and host.
		const link = 'https://catalogue.example/covers/9100001.jpg';
		db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, mal_id, via, cover_url, linked_at, resolved_at)
			VALUES (?, 9100001, 9200001, 'mihon', ?, 0, 0)`
		).run(id, link);
		let answers = false;
		const fetch = vi.fn(async (url: string) => (url === link || answers ? picture() : busy()));
		vi.stubGlobal('fetch', fetch);
		const linkAsks = () => fetch.mock.calls.filter((c) => String(c[0]) === link).length;
		fetchNewCover(id);
		await until(() => asks(fetch, 'linked-later') === 1 && waiting());
		// ADD's own try: the site failed, and the link's cover is made as the stand-in.
		expect(row(id).cover_key).toBe('link:anilist:9100001');
		expect(row(id).cover_failed_at).not.toBeNull();
		expect(linkAsks()).toBe(1);
		await vi.advanceTimersByTimeAsync(MIN - 1);
		expect(asks(fetch, 'linked-later')).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		await until(() => asks(fetch, 'linked-later') === 2 && waiting());
		// The site failed again; the link's cover is fresh, so the try kept it.
		expect(row(id).cover_key).toMatch(/^link:/);
		expect(linkAsks()).toBe(1);
		answers = true;
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await until(() => row(id).cover_key.startsWith('url:'));
		expect(asks(fetch, 'linked-later')).toBe(3);
		expect(row(id).cover_key).toBe('url:https://ladder.example/covers/linked-later.jpg');
		expect(row(id).cover_failed_at).toBeNull();
		await turns();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
		expect(asks(fetch, 'linked-later')).toBe(3);
		expect(linkAsks()).toBe(1);
	});

	it('runs one ladder for a series added twice', async () => {
		const id = site('twice');
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		fetchNewCover(id);
		await until(() => asks(fetch, 'twice') === 2 && waiting());
		await vi.advanceTimersByTimeAsync(MIN);
		await until(() => asks(fetch, 'twice') === 3 && waiting());
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await until(() => asks(fetch, 'twice') === 4 && waiting());
		await vi.advanceTimersByTimeAsync(60 * MIN);
		await until(() => asks(fetch, 'twice') === 5);
		await turns();
		await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
		expect(asks(fetch, 'twice')).toBe(5);
	});

	it('starts again from the first rung when the series is added again while a try waits', async () => {
		const id = site('readded');
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		fetchNewCover(id);
		await until(() => asks(fetch, 'readded') === 1 && waiting());
		await vi.advanceTimersByTimeAsync(MIN);
		await until(() => asks(fetch, 'readded') === 2 && waiting());
		// Five minutes into the ten-minute wait, ADD again.
		await vi.advanceTimersByTimeAsync(5 * MIN);
		fetchNewCover(id);
		// ADD's own pass keeps the week, as every pass does; its tries don't.
		expect(await coverComing(id, 10 * MIN)).toBe(false);
		expect(asks(fetch, 'readded')).toBe(2);
		await until(waiting);
		// The old wait is gone, not left to run out beside the new one.
		expect(vi.getTimerCount()).toBe(1);
		await vi.advanceTimersByTimeAsync(MIN);
		await until(() => asks(fetch, 'readded') === 3 && waiting());
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await until(() => asks(fetch, 'readded') === 4 && waiting());
		await vi.advanceTimersByTimeAsync(60 * MIN);
		await until(() => asks(fetch, 'readded') === 5);
		await turns();
		await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
		expect(asks(fetch, 'readded')).toBe(5);
	});
});

describe('how long a cover is waited for', () => {
	const engine = { url: process.env.ENGINE_URL, token: process.env.ENGINE_TOKEN };
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		process.env.ENGINE_URL = 'http://127.0.0.1:4567';
		process.env.ENGINE_TOKEN = 'engine-token';
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		for (const [name, value] of [
			['ENGINE_URL', engine.url],
			['ENGINE_TOKEN', engine.token]
		] as const)
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
	});

	it('gives the engine’s proxy the minute its route gives, and a site 15 s', async () => {
		const poster = series({
			title: 'poster',
			available: false,
			coverUrl: 'http://127.0.0.1:4567/image/secret-token-1'
		});
		const plain = series({
			title: 'plain-slow',
			available: false,
			coverUrl: 'https://ladder.example/covers/plain-slow.jpg'
		});
		// Answers after 20 s, as a poster behind a cold solve does, unless the asker gives up first.
		const fetch = vi.fn(
			(_url: string | URL, init?: RequestInit) =>
				new Promise<Response>((answer, fail) => {
					const t = setTimeout(
						() => answer(new Response(new Uint8Array(png), { status: 200 })),
						20_000
					);
					init?.signal?.addEventListener('abort', () => {
						clearTimeout(t);
						fail(init.signal?.reason);
					});
				})
		);
		vi.stubGlobal('fetch', fetch);
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		const pass = refreshCovers({ ids: [poster, plain], remote: true });
		await vi.advanceTimersByTimeAsync(20_000);
		const counts = await pass;
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(counts).toMatchObject({ made: 1, failed: 1 });
		expect(row(poster).cover_key).toBe('url:http://127.0.0.1:4567/image/secret-token-1');
		expect(row(poster).cover_failed_at).toBeNull();
		expect(row(plain).cover_at).toBeNull();
		expect(row(plain).cover_failed_at).not.toBeNull();
		expect(said).toHaveBeenCalledWith(
			`covers: series ${plain}: ladder.example failed: TimeoutError`
		);
	});

	it('says what a site answered, naming the engine by its host and never its token', async () => {
		const forgotten = series({
			title: 'forgotten',
			available: false,
			coverUrl: 'http://127.0.0.1:4567/image/secret-token-2'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('Image not found', { status: 404 }))
		);
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		await refreshCovers({ ids: [forgotten], remote: true });
		expect(said).toHaveBeenCalledWith(`covers: series ${forgotten}: 127.0.0.1:4567 answered 404`);
		expect(said.mock.calls.flat().join(' ')).not.toContain('secret-token');
	});

	const ENGINE = 'http://127.0.0.1:4567';
	const urlOf = (id: number) =>
		(db.prepare(`SELECT cover_url FROM series WHERE id = ?`).get(id) as { cover_url: string })
			.cover_url;
	/**
	 * The engine after a restart: it holds no token, so every address it handed
	 * out before answers 404 "Image not found". Asking a source's details
	 * registers the poster's token again, and the engine makes that token from
	 * the source, the title and the poster's address (`registerPoster`,
	 * tsundoku-engine's MihonImageProxy.kt), so it is the token handed out
	 * before unless the poster changed: `hands`. `registers: false` is an engine
	 * that forgets it again before it is read. `details` answers a details call
	 * in its place, given the body sent, or leaves it to the engine with
	 * undefined. What each was asked, in order.
	 */
	function engineAfterRestart(
		o: {
			hands: string;
			registers?: boolean;
			details?: (body: Record<string, unknown>) => Response | undefined;
		} = { hands: '' }
	) {
		const asked: { url: string; body: Record<string, unknown> | null }[] = [];
		const live = new Set<string>();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: string | URL, init?: RequestInit) => {
				const url = String(u);
				const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
				asked.push({ url, body });
				if (url === `${ENGINE}/dalvik`) {
					const own = o.details?.(body ?? {});
					if (own) return own;
					if (o.registers !== false) live.add(o.hands);
					// The engine names its own loopback port; the library keeps ENGINE_URL's.
					return Response.json({
						url: '/anime/x',
						title: 'x',
						thumbnail_url: `http://127.0.0.1:8080/image/${o.hands}`
					});
				}
				const token = /\/image\/([^/?#]+)$/.exec(url)?.[1];
				if (url.startsWith(ENGINE) && token && live.has(token))
					return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
				return new Response('Image not found', { status: 404 });
			})
		);
		return asked;
	}
	const facts = (id: number) => ({ ...row(id), cover_url: urlOf(id) });

	describe('an anime whose engine cover died with the engine', () => {
		// An Aniyomi source an installed extension has, so its source can be asked.
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('made.up.anime', 'Made Up Anime', 'anime', 1, '1.0', '16', ?, 0, 0, '')`
		).run('made.up.anime'.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url)
			VALUES ('7300', 'made.up.anime', 'Made Up Anime', 'en', 'https://anime.example')`
		).run();
		/** An anime added when the engine handed out `token`; its key names its source. */
		const anime = (
			title: string,
			token: string,
			key: string | null = `aniyomi:7300:/anime/${title}`
		) => {
			const id = series({
				title,
				kind: 'anime',
				available: false,
				coverUrl: `${ENGINE}/image/${token}`
			});
			db.prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(key, id);
			return id;
		};

		it('asks its source again, which hands the same address back alive, and makes it on the same pass', async () => {
			const id = anime('rerun', 'token-1');
			const asked = engineAfterRestart({ hands: 'token-1' });
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			const counts = await refreshCovers({ ids: [id], remote: true, now: 5_000 });
			expect(counts).toMatchObject({ made: 1, failed: 0 });
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/token-1`,
				cover_key: `url:${ENGINE}/image/token-1`,
				cover_failed_at: null
			});
			expect(facts(id).cover_at).not.toBeNull();
			// The dead address, the source's details by the key's own url, the address again.
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/token-1`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/token-1`
			]);
			expect(asked[1].body).toMatchObject({
				method: 'getDetailsAnime',
				sourceId: '7300',
				animeData: { url: '/anime/rerun' }
			});
			const log = said.mock.calls.flat().join('\n');
			expect(log).toContain(`covers: series ${id}: 127.0.0.1:4567 answered 404`);
			expect(log).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source gave it again`
			);
			expect(log).not.toContain('token-1');
			// Made: the next pass asks nothing.
			asked.length = 0;
			expect(await refreshCovers({ ids: [id], remote: true, now: 6_000 })).toMatchObject({
				kept: 1
			});
			expect(asked).toEqual([]);
		});

		it('a poster the source changed meanwhile: the new address is written over the dead one', async () => {
			const id = anime('changed', 'token-old');
			const asked = engineAfterRestart({ hands: 'token-new' });
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: 5_500 })).toMatchObject({
				made: 1
			});
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/token-new`,
				cover_key: `url:${ENGINE}/image/token-new`,
				cover_failed_at: null
			});
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/token-old`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/token-new`
			]);
			const log = said.mock.calls.flat().join('\n');
			expect(log).toContain('forgot its picture; its source gave a new one');
			expect(log).not.toContain('token-');
		});

		it('asks once: an address that answers 404 again is a failure, never a loop', async () => {
			const id = anime('twice', 'token-2');
			const asked = engineAfterRestart({ hands: 'token-3', registers: false });
			vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: 7_000 })).toMatchObject({
				failed: 1
			});
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/token-2`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/token-3`
			]);
			// The source's latest address is kept, the old one being dead for certain; the week is set.
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/token-3`,
				cover_at: null,
				cover_failed_at: 7_000
			});
		});

		it('keeps the old address, and costs the week, when its source can’t be asked', async () => {
			const id = anime('gone', 'token-4');
			const asked = engineAfterRestart({
				hands: 'token-4',
				details: () => Response.json({ message: 'no such anime' }, { status: 500 })
			});
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: 8_000 })).toMatchObject({
				failed: 1
			});
			expect(asked.map((a) => a.url)).toEqual([`${ENGINE}/image/token-4`, `${ENGINE}/dalvik`]);
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/token-4`,
				cover_at: null,
				cover_failed_at: 8_000
			});
			expect(said.mock.calls.flat()).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source failed: EngineError`
			);
		});

		it('asks nothing again for a site’s own /image/ path, nor for a series whose key no family reads', async () => {
			const site = series({
				title: 'site-image',
				kind: 'anime',
				available: false,
				coverUrl: 'https://kaa.example/image/poster/x.jpg'
			});
			db.prepare(`UPDATE series SET origin_key = 'aniyomi:7300:/anime/site' WHERE id = ?`).run(
				site
			);
			// A Hentoid key: no family's parser reads it, so no source to ask.
			const keyless = anime('no-family', 'token-5', 'hentoid:4242');
			const asked = engineAfterRestart({ hands: 'token-5' });
			vi.spyOn(console, 'log').mockImplementation(() => undefined);
			await refreshCovers({ ids: [site, keyless], remote: true, now: 9_000 });
			expect(asked.map((a) => a.url).sort()).toEqual(
				['https://kaa.example/image/poster/x.jpg', `${ENGINE}/image/token-5`].sort()
			);
			expect(urlOf(keyless)).toBe(`${ENGINE}/image/token-5`);
		});
	});

	describe('a manga whose engine cover died with the engine', () => {
		const MIN = 60_000;
		// A Mihon source of its own: never 7300, an Aniyomi source, whose details
		// `callSource` asks as an anime's.
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('made.up.manga', 'Made Up Manga', 'manga', 1, '1.0', '16', ?, 0, 0, '')`
		).run('made.up.manga'.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url)
			VALUES ('7400', 'made.up.manga', 'Made Up Manga', 'en', 'https://manga.example')`
		).run();
		/**
		 * A manga ADD made from BROWSE when the engine handed out `token`: its key
		 * has lost the memo, and `engine_series` keeps the url the source answered,
		 * memo and all, stamped a minute ago as ADD stamps it (within the six hours
		 * `resolveSeries` asks nothing in). `engine: null` is a series with no such
		 * row; `source` is the row's source.
		 */
		const manga = (
			title: string,
			token: string,
			o: { key?: string | null; engine?: string | null; source?: string } = {}
		) => {
			const id = series({ title, available: false, coverUrl: `${ENGINE}/image/${token}` });
			const key = o.key === undefined ? `mihon:7400:/manga/${title}` : o.key;
			db.prepare(`UPDATE series SET origin_key = ? WHERE id = ?`).run(key, id);
			const engine = o.engine === undefined ? `/manga/${title}|mangayomi-memo|eyJ9` : o.engine;
			if (engine !== null)
				db.prepare(
					`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, ?, ?, ?)`
				).run(id, o.source ?? '7400', engine, title, Date.now() - MIN);
			return id;
		};
		const engineRow = (id: number) =>
			db.prepare(`SELECT * FROM engine_series WHERE series_id = ?`).get(id);
		/** The urls asked for one series' pictures, and every details call, in order. */
		const askedOf = (asked: { url: string }[], ...tokens: string[]) =>
			asked
				.map((a) => a.url)
				.filter((u) => u === `${ENGINE}/dalvik` || tokens.some((t) => u.endsWith(`/image/${t}`)));

		it('asks its source by the url ADD kept, memo and all, with no title, and makes the same address on the same pass', async () => {
			const at = Date.now();
			const id = manga('manga-rerun', 'mtoken-1');
			const before = engineRow(id);
			const asked = engineAfterRestart({ hands: 'mtoken-1' });
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			const counts = await refreshCovers({ ids: [id], remote: true, now: at });
			expect(counts).toMatchObject({ made: 1, failed: 0 });
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/mtoken-1`,
				cover_key: `url:${ENGINE}/image/mtoken-1`,
				cover_failed_at: null
			});
			expect(facts(id).cover_at).not.toBeNull();
			// The dead address, the source's details, the address again.
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/mtoken-1`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-1`
			]);
			expect(asked[1].body).toMatchObject({ method: 'getDetailsManga', sourceId: '7400' });
			// Exactly what ADD sent: a title would give a source that answers none a new token.
			expect(asked[1].body?.mangaData).toEqual({ url: '/manga/manga-rerun|mangayomi-memo|eyJ9' });
			const log = said.mock.calls.flat().join('\n');
			expect(log).toContain(`covers: series ${id}: 127.0.0.1:4567 answered 404`);
			expect(log).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source gave it again`
			);
			expect(log).not.toContain('mtoken-1');
			expect(log).not.toContain('mangayomi-memo');
			// A details ask, not a refresh: one details call by the url ADD kept (above), and the
			// source's row as it was, its stamp included, which a refresh writes afresh.
			expect(engineRow(id)).toEqual(before);
			// Made: the next pass asks nothing.
			asked.length = 0;
			expect(await refreshCovers({ ids: [id], remote: true, now: at + MIN })).toMatchObject({
				kept: 1
			});
			expect(asked).toEqual([]);
		});

		it('a poster the source changed meanwhile: the new address is written over the dead one', async () => {
			const id = manga('manga-changed', 'mtoken-old');
			const asked = engineAfterRestart({ hands: 'mtoken-new' });
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: Date.now() })).toMatchObject({
				made: 1
			});
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/mtoken-new`,
				cover_key: `url:${ENGINE}/image/mtoken-new`,
				cover_failed_at: null
			});
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/mtoken-old`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-new`
			]);
			const log = said.mock.calls.flat().join('\n');
			expect(log).toContain('forgot its picture; its source gave a new one');
			expect(log).not.toContain('mtoken-');
		});

		it('two passes at once, the second asking after the first wrote the new address: both draw it, and nothing is stamped failed', async () => {
			const at = Date.now();
			const id = manga('manga-two-passes', 'mtoken-dead');
			const asked = engineAfterRestart({ hands: 'mtoken-alive' });
			// The second details answer waits until the other pass has ended, its
			// address written and its cover made: the order the card's two passes meet
			// in, made certain rather than likely. The held pass can't end before it is
			// answered, so the first to end is always the other one. Waiting only for
			// the other pass to ask for the new address is too early: its thumbnail
			// would still be in the making when the stamp lands, and its own end
			// clears it.
			const engine = globalThis.fetch;
			const order: { firstEnded?: Promise<unknown> } = {};
			let details = 0;
			vi.stubGlobal(
				'fetch',
				vi.fn(async (u: string | URL, init?: RequestInit) => {
					if (String(u) === `${ENGINE}/dalvik` && ++details === 2) await order.firstEnded;
					return engine(u, init);
				})
			);
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			const passes = [
				refreshCovers({ ids: [id], remote: true, now: at }),
				refreshCovers({ ids: [id], remote: true, now: at })
			];
			order.firstEnded = Promise.race(passes);
			const counts = await Promise.all(passes);
			// The second pass's ask moved nothing: the first had written the new address.
			expect(facts(id).cover_failed_at).toBeNull();
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/mtoken-alive`,
				cover_key: `url:${ENGINE}/image/mtoken-alive`
			});
			expect(db.prepare(`SELECT cover_file_key FROM series WHERE id = ?`).get(id)).toEqual({
				cover_file_key: `url:${ENGINE}/image/mtoken-alive`
			});
			expect(counts).toEqual([
				{ made: 1, kept: 0, none: 0, failed: 0 },
				{ made: 1, kept: 0, none: 0, failed: 0 }
			]);
			expect(facts(id).cover_at).not.toBeNull();
			expect(existsSync(join(work, 'covers', `${id}.webp`))).toBe(true);
			// Each pass meets the 404 and asks the source; each draws the new address.
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/mtoken-dead`,
				`${ENGINE}/image/mtoken-dead`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-alive`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-alive`
			]);
			const log = said.mock.calls.flat();
			expect(log).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source gave a new one`
			);
			expect(log).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; it holds a new one already`
			);
			// Drawn: the next pass asks nothing.
			asked.length = 0;
			expect(await refreshCovers({ ids: [id], remote: true, now: at + MIN })).toMatchObject({
				kept: 1
			});
			expect(asked).toEqual([]);
		});

		it('asks once: a new address that answers 404 too is a failure, kept, and the week starts', async () => {
			const at = Date.now();
			const id = manga('manga-twice', 'mtoken-2');
			const asked = engineAfterRestart({ hands: 'mtoken-3', registers: false });
			vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: at })).toMatchObject({
				failed: 1
			});
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/mtoken-2`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-3`
			]);
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/mtoken-3`,
				cover_at: null,
				cover_failed_at: at
			});
		});

		it('keeps the old address, and costs the week, when its source can’t be asked', async () => {
			const at = Date.now();
			const id = manga('manga-gone', 'mtoken-4');
			// A key whose source no installed extension has: nothing reaches the engine.
			const orphan = manga('manga-orphan', 'mtoken-5', { key: 'mihon:7499:/manga/manga-orphan' });
			const asked = engineAfterRestart({
				hands: 'mtoken-4',
				details: () => Response.json({ message: 'no such manga' }, { status: 500 })
			});
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id, orphan], remote: true, now: at })).toMatchObject({
				failed: 2
			});
			expect(askedOf(asked, 'mtoken-4')).toEqual([`${ENGINE}/image/mtoken-4`, `${ENGINE}/dalvik`]);
			expect(asked.filter((a) => a.url === `${ENGINE}/dalvik`)).toHaveLength(1);
			expect(asked.filter((a) => a.url.endsWith('/image/mtoken-5'))).toHaveLength(1);
			for (const [one, token] of [
				[id, 'mtoken-4'],
				[orphan, 'mtoken-5']
			] as const)
				expect(facts(one)).toMatchObject({
					cover_url: `${ENGINE}/image/${token}`,
					cover_at: null,
					cover_failed_at: at
				});
			const log = said.mock.calls.flat().join('\n');
			// Both are the engine's own refusals, named so: its 500, and the extension no one installed.
			expect(log).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source failed: EngineError`
			);
			expect(log).toContain(
				`covers: series ${orphan}: 127.0.0.1:4567 forgot its picture; its source failed: EngineError`
			);
		});

		it('names a failure that is not the engine’s by its own name: an answer that is not JSON', async () => {
			const at = Date.now();
			const id = manga('manga-garbled', 'mtoken-10');
			const asked = engineAfterRestart({
				hands: 'mtoken-10',
				details: () => new Response('not json', { status: 200 })
			});
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: at })).toMatchObject({
				failed: 1
			});
			expect(asked.map((a) => a.url)).toEqual([`${ENGINE}/image/mtoken-10`, `${ENGINE}/dalvik`]);
			expect(facts(id)).toMatchObject({
				cover_url: `${ENGINE}/image/mtoken-10`,
				cover_at: null,
				cover_failed_at: at
			});
			expect(said.mock.calls.flat().join('\n')).toContain(
				`covers: series ${id}: 127.0.0.1:4567 forgot its picture; its source failed: SyntaxError`
			);
		});

		it('asks nothing again for a site’s own /image/ path, nor for a series whose key no family reads', async () => {
			const site = series({
				title: 'manga-site-image',
				available: false,
				coverUrl: 'https://manga.example/image/poster/x.jpg'
			});
			db.prepare(
				`UPDATE series SET origin_key = 'mihon:7400:/manga/manga-site-image' WHERE id = ?`
			).run(site);
			// A folder's key reads as no family's, though it starts as a Mihon one does.
			const folder = manga('manga-folder', 'mtoken-6', { key: 'mihon-dir:Mihon/Folder' });
			const asked = engineAfterRestart({ hands: 'mtoken-6' });
			const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
			await refreshCovers({ ids: [site, folder], remote: true, now: Date.now() });
			expect(asked.map((a) => a.url).sort()).toEqual(
				['https://manga.example/image/poster/x.jpg', `${ENGINE}/image/mtoken-6`].sort()
			);
			expect(urlOf(folder)).toBe(`${ENGINE}/image/mtoken-6`);
			expect(said.mock.calls.flat().join('\n')).not.toContain('forgot its picture');
		});

		it('only the memo in the url ADD kept makes the source answer: the key’s url alone does not', async () => {
			const id = manga('manga-memo', 'mtoken-7');
			const asked = engineAfterRestart({
				hands: 'mtoken-7',
				// After a restart the engine's own memo cache is empty: only the url carries one.
				details: (body) =>
					String((body.mangaData as { url?: string } | undefined)?.url).includes('|mangayomi-memo|')
						? undefined
						: Response.json({ message: 'no memo' }, { status: 500 })
			});
			vi.spyOn(console, 'log').mockImplementation(() => undefined);
			expect(await refreshCovers({ ids: [id], remote: true, now: Date.now() })).toMatchObject({
				made: 1
			});
			expect(asked).toHaveLength(3);
			expect(facts(id).cover_key).toBe(`url:${ENGINE}/image/mtoken-7`);
		});

		it('with no url kept, or one another source kept, asks by its key’s own url', async () => {
			const none = manga('manga-unkept', 'mtoken-8', { engine: null });
			// A row left by another source names a url that source knew, not this one.
			const other = manga('manga-other', 'mtoken-9', {
				engine: '/elsewhere|mangayomi-memo|eyJ9',
				source: '7300'
			});
			const asked = engineAfterRestart({ hands: 'mtoken-8' });
			vi.spyOn(console, 'log').mockImplementation(() => undefined);
			await refreshCovers({ ids: [none], remote: true, now: Date.now() });
			expect(asked.map((a) => a.url)).toEqual([
				`${ENGINE}/image/mtoken-8`,
				`${ENGINE}/dalvik`,
				`${ENGINE}/image/mtoken-8`
			]);
			expect(asked[1].body).toMatchObject({ method: 'getDetailsManga', sourceId: '7400' });
			expect(asked[1].body?.mangaData).toEqual({ url: '/manga/manga-unkept' });
			expect(facts(none).cover_key).toBe(`url:${ENGINE}/image/mtoken-8`);
			const again = engineAfterRestart({ hands: 'mtoken-9' });
			await refreshCovers({ ids: [other], remote: true, now: Date.now() });
			expect(again[1].body).toMatchObject({ method: 'getDetailsManga', sourceId: '7400' });
			expect(again[1].body?.mangaData).toEqual({ url: '/manga/manga-other' });
			expect(facts(other).cover_key).toBe(`url:${ENGINE}/image/mtoken-9`);
		});
	});
});
