/**
 * SAVE THIS LIBRARY on the server (doc/LIBRARY-FILE.md, "Following a save",
 * "What is remembered", "The rows"): how far a save is, what stops it, what is
 * kept of the last one, how big a file is said to be; and the rule the screen is
 * built on: with reveal off, nothing a page is given changes with whether the
 * library has hidden series at all.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cookies } from '@sveltejs/kit';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'library-save-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
process.env.DATABASE_PATH = ':memory:';
process.env.TSUNDOKU_TOKEN = 'made-up-token-1111';
process.env.HIGHLIGHTS_DIR = dir;
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
// SETTINGS' load asks GitHub for a friend's updates: never from a test.
vi.mock('$lib/server/updates', () => ({ checkIfStale: () => {}, updateView: () => null }));

const { closeDb, getDb } = await import('$lib/server/db');
const { setRevealed } = await import('$lib/server/prefs');
const { getSetting, setSetting } = await import('$lib/server/settings');
const { setLibraryValue, isLibraryValue } = await import('$lib/server/settings-page');
const { IDS, sampleLibrary, pictureBytes } = await import('$lib/server/library-file/sample');
const { follow, forgetSaves, progressOf, stop, taken, TooMany } =
	await import('$lib/server/library-file/saves');
const { keepSaved, lastSaved } = await import('$lib/server/library-file/record');
const { nightlyCopy, saverOf, saveRow } = await import('$lib/server/library-file/view');
const { saveLibrary, whatGoesIn } = await import('$lib/server/library-file/write');
const { highlightsArea } = await import('$lib/server/data-dirs');
const { fileBytes, madeShare, rounded, textBytes } = await import('$lib/library-file/estimate');
const { appVersion, isTsundokuApp } = await import('$lib/settings/catalog');
const route = await import('../src/routes/api/library-file/+server');
const one = await import('../src/routes/api/library-file/[id]/+server');
const screen = await import('../src/routes/settings/save/+page.server');
const settings = await import('../src/routes/settings/+page.server');

type Json = Record<string, unknown>;
const ROUTE = 'http://localhost/api/library-file';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/153.0';
const TV = 'Mozilla/5.0 TsundokuTV/1.0';
const APP = 'Mozilla/5.0 TsundokuApp/2026.12.01';
const id = (n: number) => n.toString(16).padStart(32, '0');

/** A browser's cookies, as the handlers read and set them. */
function browser(reveal = false) {
	const jar = new Map<string, string>([['tsundoku_session', 'made-up-session']]);
	const cookies = {
		get: (k: string) => jar.get(k),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		set: (k: string, v: string) => void jar.set(k, v),
		delete: (k: string) => void jar.delete(k)
	} as unknown as Cookies;
	setRevealed(cookies, reveal, false);
	return cookies;
}
const request = (method: string, body?: Json, agent = UA) =>
	new Request(ROUTE, {
		method,
		headers: { 'user-agent': agent },
		body: body && JSON.stringify(body)
	});
const asked = async (answer: () => unknown) => {
	try {
		const r = await answer();
		return r instanceof Response ? { status: r.status, r } : { status: 200, r: r as never };
	} catch (e) {
		return { status: (e as { status: number }).status, r: null };
	}
};
const save = (body: Json, cookies = browser(), agent = UA) =>
	asked(() => route.POST({ request: request('POST', body, agent), cookies } as never));
const progress = async (n: string, cookies = browser(), got = 0, agent = UA) => {
	const a = await asked(() =>
		one.GET({
			request: request('GET', undefined, agent),
			params: { id: n },
			cookies,
			url: new URL(`${ROUTE}/${n}?got=${got}`)
		} as never)
	);
	return { status: a.status, said: a.r ? ((await a.r.json()) as Json) : null };
};
const done = (n: string, body: Json, agent = UA) =>
	asked(() => one.POST({ request: request('POST', body, agent), params: { id: n } } as never));
const cancel = (n: string, agent = UA) =>
	asked(() =>
		one.DELETE({ request: request('DELETE', undefined, agent), params: { id: n } } as never)
	);

const screenOf = (cookies: Cookies, agent = UA) =>
	screen.load({ cookies, request: request('GET', undefined, agent) } as never) as unknown as Json;
/** The SAVE row and the copy's: all of SETTINGS' load that is this module's. */
async function rowOf(cookies: Cookies, agent = UA, via: 'local' | 'lan' = 'local') {
	const all = (await settings.load({
		cookies,
		url: new URL('http://localhost/settings'),
		locals: { via, authed: true },
		isDataRequest: true,
		request: request('GET', undefined, agent)
	} as never)) as Json;
	return { save: all.save, nightly: all.nightly } as { save: Json; nightly: Json | null };
}

/** The shared sample; its hidden half also has a picture, downloads and reads of its own. */
function library(hidden: boolean) {
	closeDb();
	const db = getDb();
	sampleLibrary(db, { hidden, area: dir });
	const gone = db.prepare(`SELECT id FROM series WHERE hidden = 1`).pluck().all() as number[];
	const shown = `(SELECT id FROM series WHERE title = 'Harbour of Glass')`;
	db.prepare(`UPDATE entries SET bytes = 5000000, available = 1 WHERE series_id = ${shown}`).run();
	if (!hidden) return db;
	expect(gone.length).toBeGreaterThan(3);
	mkdirSync(join(dir, 'pages'), { recursive: true });
	writeFileSync(join(dir, 'pages/secret.webp'), pictureBytes(5, 9_000));
	db.prepare(
		`INSERT INTO highlights (series_id, kind, series_kind, series_title, made_at, number, hidden, copy_path, copy_bytes)
		VALUES (?, 'page', 'manga', 'x', 1, 7, 1, 'pages/secret.webp', 9000)`
	).run(gone[0]);
	for (const s of gone)
		db.prepare(
			`UPDATE entries SET bytes = 70000000, available = 1, read_at = 5 WHERE series_id = ?`
		).run(s);
	return db;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 11, 22, 4) });
	forgetSaves();
});
afterEach(() => vi.useRealTimers());

/** Everything a page is given across a whole save, with this much shown. */
async function everyAnswer(hidden: boolean, reveal: boolean, savedWith = false) {
	library(hidden);
	if (savedWith) {
		// An earlier file, saved with reveal on and everything in.
		const first = await save({ follow: id(9), hidden: true }, browser(true));
		const bytes = (await first.r!.arrayBuffer()).byteLength;
		await done(id(9), { name: 'earlier.tsundoku', bytes });
	}
	const cookies = browser(reveal);
	const before = { screen: screenOf(cookies), row: await rowOf(cookies) };
	const answer = await save({ follow: id(1), hidden: true }, cookies);
	const headers = [...answer.r!.headers];
	const reader = answer.r!.body!.getReader();
	const told: unknown[] = [];
	let bytes = 0;
	for (;;) {
		const next = await reader.read();
		if (next.done) break;
		bytes += next.value.length;
		told.push(await progress(id(1), cookies, bytes));
	}
	told.push(await progress(id(1), cookies, bytes));
	const ended = (await done(id(1), { name: 'a.tsundoku', bytes })).status;
	return {
		before,
		status: answer.status,
		headers,
		told,
		ended,
		after: { screen: screenOf(cookies), row: await rowOf(cookies) }
	};
}

describe('reveal off: the same answers whether the library has hidden series or not', () => {
	it('the screen, the row, every progress answer, the saved answer', async () => {
		const without = await everyAnswer(false, false);
		expect(without.told.at(-1)).toMatchObject({ said: { state: 'made' } });
		expect(await everyAnswer(true, false)).toEqual(without);
	});

	it('after a file saved with them in it, too', async () => {
		const without = await everyAnswer(false, false, true);
		expect(without.before.row.save).toMatchObject({ last: { name: 'earlier.tsundoku' } });
		expect(await everyAnswer(true, false, true)).toEqual(without);
	});

	it('and with reveal on each of them differs, so the comparison can fail', async () => {
		const without = await everyAnswer(false, true, true);
		const withThem = await everyAnswer(true, true, true);
		expect(withThem.before.screen).not.toEqual(without.before.screen);
		expect(withThem.before.row).not.toEqual(without.before.row);
		expect(withThem.told).not.toEqual(without.told);
		const all = withThem.before.screen.all as Json;
		const shown = withThem.before.screen.shown as Json;
		for (const n of ['series', 'chaptersRead', 'shelves', 'highlights', 'readings'])
			expect(all[n] as number, n).toBeGreaterThan(shown[n] as number);
		expect((all.pictures as Json).bytes as number).toBeGreaterThan(
			(shown.pictures as Json).bytes as number
		);
		expect(withThem.before.screen.kept as number).toBeGreaterThan(
			without.before.screen.kept as number
		);
		expect(without.before.screen.all).toBeNull();
	});

	it('a save with them in it answers nothing to a request that may not see them', async () => {
		library(true);
		const answer = await save({ follow: id(2), hidden: true }, browser(true));
		await answer.r!.arrayBuffer();
		expect((await progress(id(2), browser(true))).status).toBe(200);
		// The same as an id nobody has, for every one of them.
		const cookies = browser(false);
		expect(await progress(id(2), cookies)).toEqual(await progress(id(3), cookies));
		expect((await cancel(id(2))).status).toBe((await cancel(id(3))).status);
		const body = { name: 'a.tsundoku', bytes: 1 };
		expect((await done(id(2), body)).status).toBe((await done(id(3), body)).status);
	});
});

describe('what is remembered of the last file', () => {
	const whole = async (body: Json, reveal: boolean) => {
		const a = await save({ ...body, follow: id(4) }, browser(reveal));
		const bytes = (await a.r!.arrayBuffer()).byteLength;
		await done(id(4), { name: 'tsundoku-zen-2026-12-11.tsundoku', bytes });
		return bytes;
	};
	it('hidden ones in it: the count that shows, and how many more with reveal on alone', async () => {
		const db = library(true);
		const { hidden } = whatGoesIn(db, 'all');
		const shown = whatGoesIn(db, 'shown').series;
		await whole({ hidden: true }, true);
		const off = lastSaved(false);
		expect(off).toEqual({
			at: Date.now(),
			name: 'tsundoku-zen-2026-12-11.tsundoku',
			series: shown
		});
		expect(lastSaved(true)).toEqual({ ...off, hidden: { in: hidden } });
	});
	it('left out: by choice, or because reveal was off while there were some', async () => {
		for (const reveal of [true, false]) {
			library(true);
			// With reveal off the body's word on it is not heard, whatever it is.
			await whole({ hidden: !reveal }, reveal);
			expect(lastSaved(true)).toMatchObject({ hidden: { out: true } });
			expect(lastSaved(false)).not.toHaveProperty('hidden');
		}
	});
	it('none to leave out: nothing to say, with reveal on either', async () => {
		library(false);
		await whole({ hidden: true }, true);
		expect(lastSaved(true)).not.toHaveProperty('hidden');
	});
	it('is written once the page has the whole file, and not before, nor for part of it', async () => {
		library(false);
		const a = await save({ follow: id(5) });
		expect((await done(id(5), { name: 'x', bytes: 0 })).status).toBe(204);
		expect(lastSaved(true)).toBeNull();
		const bytes = (await a.r!.arrayBuffer()).byteLength;
		await done(id(5), { name: 'x', bytes: bytes - 1 });
		expect(lastSaved(true)).toBeNull();
		await done(id(5), { name: 'x', bytes });
		expect(lastSaved(true)).toMatchObject({ name: 'x' });
		// Said again, it changes nothing.
		await done(id(5), { name: 'y', bytes });
		expect(lastSaved(true)).toMatchObject({ name: 'x' });
	});
	it('a name is one line with no folders, whatever the page says', () => {
		library(false);
		const made = { shown: 1, hidden: 0, leftOut: false, bytes: 1 };
		keepSaved(made, '/sdcard/../a\u0000b\n‮c.tsundoku', 1);
		expect(lastSaved(false)!.name).toBe('abc.tsundoku');
		keepSaved(made, 'x'.repeat(5_000), 1);
		expect(lastSaved(false)!.name).toHaveLength(255);
	});
	it('no page can set it, and a broken one is none', () => {
		library(false);
		expect(isLibraryValue('library_file_saved')).toBe(false);
		expect(() => setLibraryValue('library_file_saved' as never, '{}')).toThrow();
		expect(getSetting('library_file_saved')).toBe('');
		setSetting('library_file_saved', '{');
		expect(lastSaved(true)).toBeNull();
	});
});

describe('following a save', () => {
	const opts = () => ({
		mode: 'shown' as const,
		pictures: true,
		area: highlightsArea(),
		by: { app: '1', install: 'x', edition: 'self' as const, savedAt: 1 }
	});
	it('counts up to what the file holds, and the bytes are the file’s', async () => {
		const db = library(false);
		const holds = whatGoesIn(db, 'shown');
		const file = follow(id(1), { all: false, leftOut: false, of: holds.series }, (watch) =>
			saveLibrary(db, { ...opts(), watch })
		);
		expect(progressOf(id(1), false)).toMatchObject({ state: 'making', series: 0, bytes: 0 });
		const bytes = (await new Response(file).arrayBuffer()).byteLength;
		expect(progressOf(id(1), false)).toEqual({
			state: 'made',
			series: holds.series,
			of: holds.series,
			pictureBytes: 3_000 + 5_000 + 700 + 1_100,
			missing: 0,
			bytes
		});
	});
	it('a picture that is gone is counted as missing', async () => {
		const db = library(false);
		rmSync(join(dir, 'clips/3.mkv'));
		const file = follow(id(1), { all: false, leftOut: false, of: 1 }, (watch) =>
			saveLibrary(db, { ...opts(), watch })
		);
		await new Response(file).arrayBuffer();
		expect(progressOf(id(1), false)).toMatchObject({ missing: 1 });
	});

	/** A file of pieces that never ends, which says how many were made. */
	function endless() {
		const made = { pieces: 0, stopped: false };
		const make = () =>
			new ReadableStream<Uint8Array>(
				{
					pull(c) {
						// Far past what any case lets be made.
						if (++made.pieces > 10_000) throw new Error('nothing held it back');
						c.enqueue(new Uint8Array(1_000));
					},
					cancel: () => void (made.stopped = true)
				},
				{ highWaterMark: 0 }
			);
		return { made, make };
	}
	const settled = () => new Promise((r) => setTimeout(r, 20));

	it('CANCEL ends the stream and the work behind it, and says so', async () => {
		const { made, make } = endless();
		const reader = follow(id(1), { all: false, leftOut: false, of: 1 }, make).getReader();
		await reader.read();
		const cancelled = reader.read().then(() => reader.read());
		await cancelled;
		stop(id(1));
		await expect(reader.read()).rejects.toThrow(/stopped/);
		await settled();
		const n = made.pieces;
		await settled();
		expect(made).toEqual({ pieces: n, stopped: true });
		expect(progressOf(id(1), false)).toMatchObject({ state: 'stopped' });
		expect(taken(id(1), n * 1_000)).toBeNull();
	});
	it('a page that stops reading stops it', async () => {
		const { made, make } = endless();
		const reader = follow(id(1), { all: false, leftOut: false, of: 1 }, make).getReader();
		await reader.read();
		await reader.cancel();
		expect(made.stopped).toBe(true);
		expect(progressOf(id(1), false)).toMatchObject({ state: 'stopped' });
	});
	it('held to what the page has, it makes no more until the page says it has it', async () => {
		const { made, make } = endless();
		const stream = follow(id(1), { all: false, leftOut: false, of: 1, ahead: 3_000 }, make);
		// Whoever passes it on takes it as fast as it comes, as the tab's worker does.
		const reader = stream.getReader();
		void (async () => {
			for (;;) if ((await reader.read()).done) return;
		})().catch(() => {});
		await settled();
		expect(made.pieces).toBe(3);
		progressOf(id(1), false, 2_000);
		await settled();
		expect(made.pieces).toBe(5);
		// An older answer arriving late doesn't take any back, and asking alone gives none.
		progressOf(id(1), false, 0);
		await settled();
		expect(made.pieces).toBe(5);
		stop(id(1));
		await settled();
		expect(made).toEqual({ pieces: 5, stopped: true });
	});
	it('a file that fails is a failed one', async () => {
		const file = follow(
			id(1),
			{ all: false, leftOut: false, of: 1 },
			() => new ReadableStream({ pull: (c) => c.error(new Error('no')) })
		);
		await expect(new Response(file).arrayBuffer()).rejects.toThrow();
		expect(progressOf(id(1), false)).toMatchObject({ state: 'failed' });
	});
	it('eight at once and no more; one nobody asks after gives way, and one made is kept a day', async () => {
		const start = (n: number) =>
			follow(id(n), { all: false, leftOut: false, of: 1 }, endless().make);
		for (let n = 1; n <= 8; n++) start(n);
		expect(() => start(9)).toThrow(TooMany);
		expect(() => start(1)).toThrow(TooMany);
		vi.setSystemTime(Date.now() + 5 * 60_000);
		for (let n = 2; n <= 8; n++) progressOf(id(n), false);
		expect(() => start(9)).toThrow(TooMany);
		vi.setSystemTime(Date.now() + 1);
		for (let n = 2; n <= 8; n++) progressOf(id(n), false);
		start(9);
		expect(progressOf(id(1), false)).toBeNull();
		expect(progressOf(id(2), false)).not.toBeNull();

		forgetSaves();
		const whole = follow(
			id(1),
			{ all: false, leftOut: false, of: 1 },
			() => new Response('abc').body!
		);
		await new Response(whole).arrayBuffer();
		vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
		start(2);
		expect(progressOf(id(1), false)).not.toBeNull();
		vi.setSystemTime(Date.now() + 1);
		start(3);
		expect(progressOf(id(1), false)).toBeNull();
	});
	it('refuses what is no id, and the TV on every door', async () => {
		library(false);
		for (const bad of ['', 'x', id(1).toUpperCase() + 'G', 7])
			expect((await save({ follow: bad })).status, String(bad)).toBe(400);
		expect((await progress('../x')).status).toBe(404);
		expect((await done(id(1), { name: 1 } as never)).status).toBe(400);
		expect((await save({}, browser(), TV)).status).toBe(403);
		expect((await progress(id(1), browser(), 0, TV)).status).toBe(403);
		expect((await cancel(id(1), TV)).status).toBe(403);
		expect((await done(id(1), { name: 'a', bytes: 1 }, TV)).status).toBe(403);
	});
	it('a phone’s model names nothing on a computer', async () => {
		library(false);
		const a = await save({ model: 'Pixel 8' });
		expect(a.r!.headers.get('content-disposition')).not.toContain('pixel');
	});
});

describe('who may save', () => {
	it('not a TV, nor a computer’s page inside an app without the save door, which has no way out', async () => {
		expect(saverOf('self', UA)).toBe('here');
		expect(saverOf('self', TV)).toBe('tv');
		expect(saverOf('self', APP)).toBe('app');
		expect(saverOf('web', UA)).toBe('here');
		expect(saverOf('local', APP)).toBe('here');
		library(true);
		for (const agent of [TV, APP]) {
			const { save: row } = await rowOf(browser(), agent);
			expect(row).toMatchObject({ last: null, about: null });
			expect(screenOf(browser(), agent).by).toBe(saverOf('self', agent));
		}
	});
	it('a computer’s page inside an app with the door saves through it, and only that app', async () => {
		// What the app sends once its door is in (SaveDoor.AGENT_WORD), after its own token.
		const DOOR = `${APP} TsundokuSave/1`;
		expect(saverOf('self', DOOR)).toBe('door');
		// The word alone is not the app, and LOCAL is THIS PHONE's own page either way.
		expect(saverOf('self', `${UA} TsundokuSave/1`)).toBe('here');
		expect(saverOf('local', DOOR)).toBe('here');
		// A TV is a TV whatever else it says; a word that only looks like it is not the door.
		expect(saverOf('self', `${TV} TsundokuSave/1`)).toBe('tv');
		expect(saverOf('self', `${APP} NotTsundokuSave/1`)).toBe('app');
		expect(saverOf('self', `${APP} TsundokuSave/`)).toBe('app');
		// The app's version still reads as it did with the word after it (catalog.ts).
		expect(appVersion(DOOR)).toBe('2026.12.01');
		expect(isTsundokuApp(DOOR)).toBe(true);
		library(true);
		const { save: row } = await rowOf(browser(), DOOR);
		expect(row).toMatchObject({ by: 'door', last: null });
		expect(row.about).not.toBeNull();
		expect(screenOf(browser(), DOOR).by).toBe('door');
	});
});

describe('NIGHTLY COPY', () => {
	const folder = join(dir, 'copies');
	const copies = (...names: string[]) => {
		rmSync(folder, { recursive: true, force: true });
		mkdirSync(folder, { recursive: true });
		for (const n of names) writeFileSync(join(folder, n), '');
	};
	beforeEach(() => {
		process.env.BACKUP_DIR = folder;
		process.env.DATABASE_PATH = join(dir, 'library.sqlite');
	});
	afterEach(() => {
		delete process.env.BACKUP_DIR;
		process.env.DATABASE_PATH = ':memory:';
	});
	it('every night only while the copies say so', async () => {
		copies(
			'library-20261211-040000.sqlite',
			'library-20261210-040000.sqlite',
			'library-20261130-040000.sqlite',
			'library-pre-v91-20261211-120000.sqlite',
			'other-20261211-230000.sqlite',
			'library-20261341-040000.sqlite'
		);
		const at = new Date(2026, 11, 11, 4).getTime();
		expect(await nightlyCopy('self', true)).toMatchObject({ at, nightly: true, dir: folder });
		// One taken by hand is a copy, and no habit; nor is last month's.
		copies('library-20261211-040000.sqlite');
		expect(await nightlyCopy('self', true)).toMatchObject({ at, nightly: false });
		copies('library-20261111-040000.sqlite', 'library-20261110-040000.sqlite');
		expect(await nightlyCopy('self', true)).toMatchObject({ nightly: false });
	});
	it('names its folder to nobody but the computer', async () => {
		copies('library-20261211-040000.sqlite');
		expect(await nightlyCopy('self', false)).toMatchObject({ dir: null });
	});
	it('no row with no copy, no folder, or in another edition', async () => {
		copies();
		expect(await nightlyCopy('self', true)).toBeNull();
		rmSync(folder, { recursive: true });
		expect(await nightlyCopy('self', true)).toBeNull();
		copies('library-20261211-040000.sqlite');
		expect(await nightlyCopy('web', true)).toBeNull();
		expect(await nightlyCopy('local', true)).toBeNull();
	});
	it('is in SETTINGS’ load, its folder not over Wi-Fi nor on a TV', async () => {
		process.env.DATABASE_PATH = ':memory:';
		library(false);
		process.env.DATABASE_PATH = join(dir, 'library.sqlite');
		copies('library-20261211-040000.sqlite');
		expect((await rowOf(browser())).nightly).toMatchObject({ dir: folder });
		expect((await rowOf(browser(), UA, 'lan')).nightly).toMatchObject({ dir: null });
		expect((await rowOf(browser(), TV)).nightly).toMatchObject({ dir: null });
	});
});

describe('how big a file is said to be', () => {
	/** Invented words of no pattern: a text of them deflates about as much as a real one. */
	const words = (seed: number, n: number) => {
		let x = (seed + 1) * 2_654_435_761;
		return Array.from({ length: n }, () => {
			x = (Math.imul(x ^ (x >>> 15), 1_103_515_245) + 12_345) >>> 0;
			return (x % 60_000).toString(36);
		}).join(' ');
	};
	const made = (series: number, entries: number, readings: number) => {
		closeDb();
		const db = getDb();
		const root = db.prepare(`INSERT INTO roots (name, path) VALUES ('r', '/r')`).run()
			.lastInsertRowid as number;
		db.transaction(() => {
			const s = db.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, path, description, origin_key, cover_url, rating)
				VALUES (?, ?, 'manga', ?, ?, ?, ?, ?, ?)`
			);
			const e = db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
			);
			const r = db.prepare(
				`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms, day) VALUES (?, ?, ?, ?, ?, ?, ?)`
			);
			const rows: [number, number][] = [];
			const ids = Array.from({ length: series }, (_, i) =>
				Number(
					s.run(
						root,
						words(i, 3),
						1.7e12 + i * 86_413,
						`/r/${i}`,
						words(i + 9, 60),
						`mihon:${660_101 + (i % 9)}:/${words(i, 2)}`,
						`https://comics.example/${words(i, 3)}.webp`,
						i % 11
					).lastInsertRowid
				)
			);
			for (let i = 0; i < entries; i++) {
				const n = Math.floor(i / series) + 1;
				const of = ids[i % series];
				rows.push([
					of,
					Number(
						e.run(
							of,
							n,
							`Ch. ${n}`,
							words(i, 1),
							1.7e12 + i * 997,
							`/${words(i, 2)}`,
							i % 2 ? 1.7e12 + i * 7_001 : null
						).lastInsertRowid
					)
				]);
			}
			for (let i = 0; i < readings; i++) {
				const [sid, eid] = rows[i % rows.length];
				const kind = ['open', 'page', 'finish'][i % 3];
				r.run(1.7e12 + i * 61_007, sid, eid, kind, i % 37, (i * 7_919) % 90_000, '2026-03-02');
			}
		})();
		return db;
	};
	it('within a half of a file really written, small and large', { timeout: 60_000 }, async () => {
		for (const [s, e, r] of [
			[20, 200, 100],
			[212, 4_000, 9_000],
			[1_000, 9_000, 30_000]
		]) {
			const db = made(s, e, r);
			const file = saveLibrary(db, {
				mode: 'shown',
				pictures: false,
				area: highlightsArea(),
				by: { app: '1', install: 'x', edition: 'self', savedAt: 1 }
			});
			const bytes = (await new Response(file).arrayBuffer()).byteLength;
			const guess = textBytes(whatGoesIn(db, 'shown'));
			expect(guess / bytes, `${s} series: ${guess} for ${bytes}`).toBeGreaterThan(0.67);
			expect(guess / bytes, `${s} series: ${guess} for ${bytes}`).toBeLessThan(1.5);
		}
	});
	it('the pictures are added as they are, and two figures are said', () => {
		const h = { series: 1, entries: 0, readings: 0, highlights: 0, pictures: { bytes: 3.4e8 } };
		expect(fileBytes(h, true) - fileBytes(h, false)).toBe(3.4e8);
		expect([0, 7, 94, 344_123_456, 182_400, 996].map(rounded)).toEqual([
			0, 7, 94, 340_000_000, 180_000, 1_000
		]);
	});
	it('the bar goes by weight, and never says done by itself', () => {
		const about = { text: 100, pictures: 900 };
		expect(madeShare(about, { series: 5, of: 10, pictureBytes: 0 })).toBeCloseTo(0.05);
		expect(madeShare(about, { series: 10, of: 10, pictureBytes: 450 })).toBeCloseTo(0.55);
		expect(madeShare(about, { series: 99, of: 10, pictureBytes: 9_000 })).toBe(0.99);
		expect(madeShare({ text: 0, pictures: 0 }, { series: 0, of: 0, pictureBytes: 0 })).toBe(0);
	});
	it('SETTINGS says both sizes before there is a file', async () => {
		library(false);
		const { about } = saveRow(false, 'here');
		expect(about!.all).toBeGreaterThan(about!.text);
		expect(IDS.series).toBeGreaterThan(0);
	});
});
