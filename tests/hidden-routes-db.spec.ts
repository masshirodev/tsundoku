/**
 * Hidden means hidden (doc/PRIVACY.md) on two doors that load an OPDS book or
 * series by id: the download page of a book sent whole (`/read/<entry>/download`,
 * its load, CANCEL and TRY AGAIN) and the series page's KEEP OFFLINE actions
 * (`?/opdsKeep`, `?/opdsKeepCancel`, `?/opdsKeepOne`). With reveal off a hidden
 * series is the same 404 as a missing one, before anything is answered or
 * started; with reveal on each works. The download page asks the guard and
 * one row, never the whole series page, since its load reruns every half
 * second while a book downloads (`seriesPage` is watched for that, and the
 * statements one load prepares are counted). Against the fake OPDS server, as
 * tests/opds-library-db.spec.ts does.
 *
 * Then the route guards (src/lib/server/seen.ts) through the routes' own
 * handlers, one per kind of id: the server's series page (its CANCEL and READ
 * take an entry id from the form), a series by id, a Work by id, and the
 * phone's keep plan, which asks with reveal off whatever the cookie says
 * (`keepPlan` is stubbed there, since it refuses a hidden series by itself:
 * only the guard then decides), and an episode's track copy (its playlist,
 * its let-go and its pieces), which asks the guard before the episode's row
 * (`episodeRow` is watched there, since the row refuses a hidden series by
 * itself: a 404 alone cannot tell which one refused).
 * tests/visibility-guard.spec.ts holds the shape (every `[id]` route calls a
 * guard); these hold what the guard does.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { OPDS_PASSWORD, OPDS_USER, startOpdsServer, type OpdsServer } from './helpers/opds-server';

// The real series page, watched: the download page must not ask it on its poll.
vi.mock('$lib/server/series', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/server/series')>();
	return { ...real, seriesPage: vi.fn(real.seriesPage) };
});

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-hidden-routes-'));
process.env.LIBRARY_ROOT = join(work, 'library');
process.env.COVER_DIR = join(work, 'covers');
afterAll(() => rmSync(work, { recursive: true, force: true }));
// The phone's keep plan, so a case can stand in for it: only the guard then decides.
vi.mock('$lib/server/keep', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/server/keep')>();
	return { ...real, keepPlan: vi.fn(real.keepPlan) };
});
// The episode's own row, watched: a track copy's route must refuse a hidden
// series at the guard, before it asks the row (which refuses it too).
vi.mock('$lib/server/anime/streams', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/server/anime/streams')>();
	return { ...real, episodeRow: vi.fn(real.episodeRow) };
});

const { getDb } = await import('$lib/server/db');
const { parseAddress } = await import('$lib/opds/address');
const { checkServer } = await import('$lib/opds/check');
const servers = await import('$lib/server/opds/servers');
const client = await import('$lib/server/opds/client');
const library = await import('$lib/server/opds/library');
const keep = await import('$lib/server/opds/keep');
const { revealValue, REVEAL_COOKIE } = await import('$lib/server/prefs');
const { SESSION_COOKIE } = await import('$lib/server/session');
const { seriesPage } = await import('$lib/server/series');
const download = await import('../src/routes/read/[entry]/download/+page.server');
const screen = await import('../src/routes/series/[id]/+page.server');
const queueScreen = await import('../src/routes/downloads/+page.server');
const queue = await import('$lib/server/engine/queue');
const onServer = await import('../src/routes/browse/server/[id]/series/+page.server');
const seriesApi = await import('../src/routes/api/series/[id]/+server');
const keepApi = await import('../src/routes/api/keep/series/[id]/+server');
const { keepPlan } = await import('$lib/server/keep');
const workScreen = await import('../src/routes/work/[id]/+page.server');
const addable = await import('../src/routes/work/[id]/addable/+server');
const works = await import('$lib/server/works');
const manage = await import('$lib/server/engine/manage');
const plugins = await import('$lib/server/novels/plugins');
const { episodeRow } = await import('$lib/server/anime/streams');
const { repackCopies } = await import('$lib/server/anime/repack');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const copyRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/+server');
const pieceRoute = await import('../src/routes/api/anime/file/[entry]/audio/[n]/[piece]/+server');

type Found = Extract<Awaited<ReturnType<typeof checkServer>>, { kind: 'found' }>;
const BASIC = { kind: 'basic' as const, user: OPDS_USER, password: OPDS_PASSWORD };

let calibre: OpdsServer;
beforeAll(async () => {
	calibre = await startOpdsServer({ flavour: 'calibre' });
});
afterAll(() => calibre.close());

const SESSION = 'hidden-routes-session';
/** A request's cookies with reveal off, or on for this session. */
const cookies = (reveal: boolean) => {
	const values = new Map<string, string>([[SESSION_COOKIE, SESSION]]);
	if (reveal) values.set(REVEAL_COOKIE, revealValue(SESSION));
	return { get: (n: string) => values.get(n) };
};

/** What a SvelteKit `error(404)` or `redirect(303)` threw, or what came back. */
async function outcome(run: () => unknown): Promise<{ status?: number; value?: unknown }> {
	try {
		return { value: await run() };
	} catch (e) {
		const s = (e as { status?: number }).status;
		if (typeof s !== 'number') throw e;
		return { status: s };
	}
}

type Fn = (e: unknown) => unknown;
const load = (entry: number, reveal: boolean) =>
	outcome(() =>
		(download.load as unknown as Fn)({ params: { entry: String(entry) }, cookies: cookies(reveal) })
	);
const pageAction = (name: 'cancel' | 'again', entry: number, reveal: boolean) =>
	outcome(() =>
		(download.actions[name] as unknown as Fn)({
			params: { entry: String(entry) },
			cookies: cookies(reveal)
		})
	);
const seriesAction = (
	name: 'opdsKeep' | 'opdsKeepCancel' | 'opdsKeepOne',
	id: number,
	reveal: boolean,
	entry?: number
) =>
	outcome(() => {
		const body = new FormData();
		if (entry !== undefined) body.append('entry', String(entry));
		return (screen.actions[name] as unknown as Fn)({
			request: new Request(`http://localhost/series/${id}?/${name}`, { method: 'POST', body }),
			params: { id: String(id) },
			url: new URL(`http://localhost/series/${id}`),
			cookies: cookies(reveal)
		});
	});

async function until<T>(get: () => T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = get();
		if (ok(v) || Date.now() > end) return v;
		await new Promise((r) => setTimeout(r, 20));
	}
}

/** One of the fake server's series added to the library, and its books by urn. */
async function opdsSeries(path: string) {
	const a = parseAddress(calibre.url);
	if (typeof a === 'string') throw new Error(a);
	const found = (await checkServer(a, (u, i) => fetch(u, i), BASIC)) as Found;
	const s = servers.listServers()[0] ?? servers.addServer(found, '', BASIC);
	const href = `${calibre.url}/opds/x/${path}`;
	const id = library.addSeries(s, href, await client.feedOf(s, href));
	return { id, server: s.id, href, books: library.entriesOfBooks(id, library.seriesKey(s, href)) };
}

const hide = (id: number) => getDb().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
/** The page's two strings as the database holds them: the series' title and the entry's label. */
const named = (entry: number) =>
	getDb()
		.prepare(
			`SELECT s.title, e.label FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(entry) as { title: string; label: string };
const rootOf = (id: number) =>
	getDb().prepare(`SELECT root_id FROM series WHERE id = ?`).pluck().get(id) as number;

beforeEach(() => {
	const db = getDb();
	db.exec(
		`DELETE FROM works; DELETE FROM series; DELETE FROM tombstones; UPDATE roots SET hidden = 0;`
	);
	keep.forgetKeeps();
});

describe('the download page of a book sent whole', () => {
	it('is the same 404 as a missing book for a hidden series with reveal off, kept or not', async () => {
		const { id, books } = await opdsSeries('series-s3');
		const unkept = books.get('urn:fake:b31')!.id;
		const kept = books.get('urn:fake:b33')!.id;
		getDb().prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(kept);
		// Visible, the unkept book's page names its series and the kept one goes to the reader.
		const { title, label } = named(unkept);
		expect(title).toBeTruthy();
		expect(label).toBeTruthy();
		const shown = await load(unkept, false);
		expect(shown.value).toMatchObject({ entry: unkept, seriesId: id, title, label });
		expect(await load(kept, false)).toEqual({ status: 303 });

		hide(id);
		const missing = await load(999_999, false);
		expect(missing).toEqual({ status: 404 });
		expect(await load(unkept, false)).toEqual(missing);
		// Not 303: a redirect for a kept book would tell hidden ids from missing ones.
		expect(await load(kept, false)).toEqual(missing);

		expect((await load(unkept, true)).value).toMatchObject({
			entry: unkept,
			seriesId: id,
			title,
			label
		});
		expect(await load(kept, true)).toEqual({ status: 303 });
	});

	it('asks the guard and one row on each poll, CANCEL and TRY AGAIN, never the series page', async () => {
		keep.forgetKeeps(100);
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		const asked = vi.mocked(seriesPage);
		asked.mockClear();
		expect((await load(b, false)).value).toMatchObject({ entry: b, seriesId: id });
		expect((await pageAction('again', b, false)).value).toEqual({ again: true });
		// The statements one poll prepares while the book downloads. The load is
		// synchronous, so the keep lane running beside it prepares nothing in
		// between. It prepares 7: the guard, the book's server record and the
		// servers (each twice, once more in `keepState`), the one row and the
		// queue's state. The series page asked as well made 19, and a direct
		// `seriesDetail` read 11; a first load and a rerun prepare the same.
		const spy = vi.spyOn(getDb(), 'prepare');
		try {
			(download.load as unknown as Fn)({ params: { entry: String(b) }, cookies: cookies(false) });
			expect(spy.mock.calls.length).toBeLessThanOrEqual(10);
		} finally {
			spy.mockRestore();
		}
		expect((await pageAction('cancel', b, false)).value).toEqual({ cancelled: true });
		const s = await until(
			() => keep.keepState(b),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('cancelled');
		expect(asked).not.toHaveBeenCalled();
	});

	it('starts nothing on TRY AGAIN and cancels nothing on CANCEL for a hidden series with reveal off', async () => {
		keep.forgetKeeps(100);
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		expect(await pageAction('again', b, false)).toEqual({ status: 404 });
		expect(keep.keepState(b)).toBeNull();

		keep.keepBook(b);
		expect(await pageAction('cancel', b, false)).toEqual({ status: 404 });
		const s = await until(
			() => keep.keepState(b),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('done');
	});

	it('runs TRY AGAIN and CANCEL for a hidden series with reveal on', async () => {
		keep.forgetKeeps(100);
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		expect((await pageAction('again', b, true)).value).toEqual({ again: true });
		expect(keep.keepState(b)?.state).toBe('running');
		expect((await pageAction('cancel', b, true)).value).toEqual({ cancelled: true });
		const s = await until(
			() => keep.keepState(b),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('cancelled');
	});

	it('shows a series made public out of a hidden root with reveal off', async () => {
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		getDb().prepare(`UPDATE roots SET hidden = 1 WHERE id = ?`).run(rootOf(id));
		expect(await load(b, false)).toEqual({ status: 404 });
		getDb().prepare(`UPDATE series SET public = 1 WHERE id = ?`).run(id);
		expect((await load(b, false)).value).toMatchObject({ entry: b, seriesId: id });
		expect((await pageAction('again', b, false)).value).toEqual({ again: true });
	});
});

describe('KEEP OFFLINE on the series page', () => {
	it('is the same 404 as a missing series for a hidden one with reveal off, and starts nothing', async () => {
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		const missing = await seriesAction('opdsKeep', 999_999, false);
		expect(missing).toEqual({ status: 404 });
		expect(await seriesAction('opdsKeep', id, false)).toEqual(missing);
		expect(keep.seriesKeepState(id)).toBeNull();
		expect(await seriesAction('opdsKeepOne', id, false, b)).toEqual(missing);
		expect(keep.keepState(b)).toBeNull();
	});

	it('cancels nothing of a hidden series with reveal off', async () => {
		keep.forgetKeeps(100);
		const { id } = await opdsSeries('series-s3');
		hide(id);
		expect((await seriesAction('opdsKeep', id, true)).value).toEqual({ opdsKeeping: true });
		expect(keep.seriesKeepState(id)).not.toBeNull();
		expect(await seriesAction('opdsKeepCancel', id, false)).toEqual({ status: 404 });
		const book = keep.seriesKeepState(id)?.book;
		expect(book?.state).not.toBe('cancelled');
		expect((await seriesAction('opdsKeepCancel', id, true)).value).toEqual({
			opdsCancelled: true
		});
		await until(
			() => keep.seriesKeepState(id),
			(x) => x === null
		);
	});

	it('keeps one book of a hidden series with reveal on', async () => {
		keep.forgetKeeps(100);
		const { id, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		expect((await seriesAction('opdsKeepOne', id, true, b)).value).toEqual({ opdsKeepingOne: b });
		expect(keep.keepState(b)).not.toBeNull();
	});

	it('refuses a book of another series on a visible series page', async () => {
		const shown = await opdsSeries('series-s3');
		const other = await opdsSeries('series-s1');
		const theirs = [...other.books.values()][0].id;
		expect(await seriesAction('opdsKeepOne', shown.id, true, theirs)).toEqual({ status: 404 });
		expect(keep.keepState(theirs)).toBeNull();
		// Its own book goes.
		const own = shown.books.get('urn:fake:b31')!.id;
		expect((await seriesAction('opdsKeepOne', shown.id, false, own)).value).toEqual({
			opdsKeepingOne: own
		});
		// A hidden series' book through a visible series' page is refused too.
		hide(other.id);
		expect(await seriesAction('opdsKeepOne', shown.id, false, theirs)).toEqual({ status: 404 });
		expect(keep.keepState(theirs)).toBeNull();
	});
});

/** A form action of the server's series page, with `fields` in its form. */
const serverAction = (
	name: 'cancel' | 'read',
	server: number,
	fields: Record<string, string>,
	reveal: boolean
) =>
	outcome(() => {
		const body = new FormData();
		for (const [k, v] of Object.entries(fields)) body.append(k, v);
		return (onServer.actions[name] as unknown as Fn)({
			request: new Request(`http://localhost/browse/server/${server}/series?/${name}`, {
				method: 'POST',
				body
			}),
			params: { id: String(server) },
			url: new URL(`http://localhost/browse/server/${server}/series`),
			cookies: cookies(reveal)
		});
	});

/** A `+server.ts` handler's answer: its status, thrown or returned. */
const answer = async (run: () => unknown): Promise<number> => {
	const o = await outcome(run);
	return o.status ?? (o.value as Response).status;
};

describe("a server's series page with ids from its form", () => {
	it('cancels nothing of a hidden series with reveal off: the same 404 as a missing book', async () => {
		keep.forgetKeeps(100);
		const { id, server, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		keep.keepBook(b);
		hide(id);
		const missing = await serverAction('cancel', server, { entry: '999999' }, false);
		expect(missing).toEqual({ status: 404 });
		expect(await serverAction('cancel', server, { entry: String(b) }, false)).toEqual(missing);
		const s = await until(
			() => keep.keepState(b),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('done');
	});

	it("cancels a hidden series' download with reveal on", async () => {
		keep.forgetKeeps(100);
		const { id, server, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		keep.keepBook(b);
		expect((await serverAction('cancel', server, { entry: String(b) }, true)).value).toEqual({
			cancelled: b
		});
		const s = await until(
			() => keep.keepState(b),
			(x) => x?.state !== 'running'
		);
		expect(s?.state).toBe('cancelled');
	});

	it("starts no download of a hidden library series' book with reveal off, and says no such book", async () => {
		keep.forgetKeeps(100);
		const { id, server, href, books } = await opdsSeries('series-s3');
		const b = books.get('urn:fake:b31')!.id;
		hide(id);
		const read = { feed: href, read: 'urn:fake:b31' };
		const off = await serverAction('read', server, read, false);
		expect(off.status).toBeUndefined();
		expect(off.value).toMatchObject({ status: 404 });
		const none = await serverAction('read', server, { ...read, read: 'urn:fake:nothing' }, false);
		expect(off).toEqual(none);
		expect(keep.keepState(b)).toBeNull();
		// With reveal on, READ starts the download and opens its page.
		expect(await serverAction('read', server, read, true)).toEqual({ status: 303 });
		expect(keep.keepState(b)).not.toBeNull();
	});
});

/** The downloads screen's load, its kept books as the viewer may see them. */
const keptShown = async (reveal: boolean, open?: number) => {
	const url = new URL('http://localhost/downloads');
	if (open !== undefined) url.searchParams.set('open', String(open));
	const o = await outcome(() =>
		(queueScreen.load as unknown as Fn)({ url, cookies: cookies(reveal) })
	);
	return (
		o.value as {
			kept: {
				books: number;
				groups: {
					series: { id: number; title: string; hidden: boolean };
					count: number;
					books: { entryId: number }[];
				}[];
			};
		}
	).kept;
};
const keepCancel = (series: number, reveal: boolean) =>
	outcome(() => {
		const body = new FormData();
		body.append('series', String(series));
		return (queueScreen.actions.keepCancel as unknown as Fn)({
			request: new Request('http://localhost/downloads?/keepCancel', { method: 'POST', body }),
			url: new URL('http://localhost/downloads'),
			cookies: cookies(reveal)
		});
	});
const queuedOf = (series: number) =>
	getDb()
		.prepare(`SELECT entry_id FROM download_queue WHERE series_id = ? ORDER BY position`)
		.pluck()
		.all(series) as number[];

describe("the downloads screen's books kept offline", () => {
	// /downloads is there only with an engine to ask (`configured()`); the books need none.
	const env = { url: process.env.ENGINE_URL, token: process.env.ENGINE_TOKEN };
	beforeEach(() => {
		process.env.ENGINE_URL = 'http://127.0.0.1:9';
		process.env.ENGINE_TOKEN = 'hidden-routes';
	});
	afterEach(() => {
		if (env.url === undefined) delete process.env.ENGINE_URL;
		else process.env.ENGINE_URL = env.url;
		if (env.token === undefined) delete process.env.ENGINE_TOKEN;
		else process.env.ENGINE_TOKEN = env.token;
	});
	/** Two series of the server's with their books in the queue, one of them hidden; no lane runs. */
	async function twoKept() {
		const shown = await opdsSeries('series-s3');
		const hidden = await opdsSeries('series-s1');
		const ids = (x: typeof shown) => [...x.books.values()].map((b) => b.id);
		queue.putLast(
			[...ids(hidden), ...ids(shown)].map((id) => ({
				id,
				seriesId: ids(hidden).includes(id) ? hidden.id : shown.id
			}))
		);
		hide(hidden.id);
		return { shown, hidden };
	}

	it('neither lists, names nor counts a hidden series’ books with reveal off, nor opens them by ?open=', async () => {
		const { shown, hidden } = await twoKept();
		const off = await keptShown(false, hidden.id);
		expect(off.groups.map((g) => g.series.id)).toEqual([shown.id]);
		expect(off.books).toBe(shown.books.size);
		expect(JSON.stringify(off)).not.toContain(named([...hidden.books.values()][0].id).title);
		const on = await keptShown(true, hidden.id);
		expect(on.groups.map((g) => [g.series.id, g.series.hidden])).toEqual([
			[hidden.id, true],
			[shown.id, false]
		]);
		expect(on.books).toBe(shown.books.size + hidden.books.size);
		// Opened by ?open=, its books are listed, and only its.
		expect(on.groups[0].books.length).toBeGreaterThan(0);
		expect(on.groups[1].books).toEqual([]);
	});

	it('refuses CANCEL N on a hidden series with reveal off, keeping its rows, as for one not in the queue', async () => {
		const { shown, hidden } = await twoKept();
		const before = queuedOf(hidden.id);
		expect(before.length).toBe(hidden.books.size);
		const missing = await keepCancel(999_999, false);
		expect(missing.value).toMatchObject({ status: 404 });
		expect(await keepCancel(hidden.id, false)).toEqual(missing);
		expect(queuedOf(hidden.id)).toEqual(before);
		// The visible one's goes.
		expect((await keepCancel(shown.id, false)).value).toEqual({ ok: true });
		expect(queuedOf(shown.id)).toEqual([]);
	});

	it('cancels a hidden series’ books with reveal on', async () => {
		const { hidden } = await twoKept();
		expect((await keepCancel(hidden.id, true)).value).toEqual({ ok: true });
		expect(queuedOf(hidden.id)).toEqual([]);
		expect((await keptShown(true)).groups.map((g) => g.series.id)).not.toContain(hidden.id);
	});
});

describe('the route guards', () => {
	it("answer a merge's placeholder as a missing series, with reveal on as off, before the library is asked", async () => {
		const { id } = await opdsSeries('series-s3');
		const get = (reveal: boolean) =>
			answer(() =>
				(seriesApi.GET as unknown as Fn)({ params: { id: String(id) }, cookies: cookies(reveal) })
			);
		expect(await get(false)).toBe(200);
		// `seriesDetail` alone finds a placeholder: the guard runs first and refuses it.
		getDb().prepare(`UPDATE series SET reserve_at = 1 WHERE id = ?`).run(id);
		expect(await get(true)).toBe(404);
		expect(await get(false)).toBe(404);
	});

	it("refuse a hidden series' keep plan with reveal on, before the plan is asked: it is never kept", async () => {
		const { id } = await opdsSeries('series-s3');
		const ask = (reveal: boolean) =>
			outcome(() =>
				(keepApi.GET as unknown as Fn)({ params: { id: String(id) }, cookies: cookies(reveal) })
			);
		hide(id);
		// The real plan refuses a hidden series by itself (`keepPlan` reads it
		// with VISIBLE_SQL), so this alone cannot tell what the guard did.
		expect(await ask(true)).toEqual({ status: 404 });

		// A plan for any series it is asked about: from here only the guard decides.
		const planned = vi.mocked(keepPlan);
		type KeepPlan = NonNullable<Awaited<ReturnType<typeof keepPlan>>>;
		const standIn = (seriesId: number): KeepPlan => ({
			id: seriesId,
			title: 'Stand-in',
			kind: 'manga',
			unit: 'chapter',
			items: [
				{ id: 1, entries: [1], label: 'One', version: 'v1', bytes: 10, read: false, files: [] }
			]
		});
		planned.mockImplementation(async (seriesId) => standIn(seriesId));
		try {
			// Visible, the stand-in's plan is what the route answers.
			getDb().prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(id);
			const shown = await ask(false);
			expect((shown.value as Response).status).toBe(200);
			expect(await (shown.value as Response).json()).toEqual(standIn(id));
			// Hidden with reveal on: the guard, asked with reveal off, refuses it
			// before the plan is asked.
			hide(id);
			planned.mockClear();
			expect(await ask(true)).toEqual({ status: 404 });
			expect(planned).not.toHaveBeenCalled();
		} finally {
			const real = await vi.importActual<typeof import('$lib/server/keep')>('$lib/server/keep');
			planned.mockImplementation(real.keepPlan);
		}
	});

	it("refuse a hidden series' track copy with reveal off at the guard, before the episode's row is asked", async () => {
		const db = getDb();
		const root = ensureNamedRoot(db, 'Anime', join(work, 'library', 'Anime'), false);
		const seriesId = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, path)
					VALUES (?, 'A Hidden Show', 'anime', 0, 'aniyomi:7000:/show/a-hidden-show', 1, 'Made Up Source', ?)`
				)
				.run(root, join(work, 'library', 'Anime', 'A Hidden Show')).lastInsertRowid
		);
		// Downloaded, as far as the row says: its file was never written.
		const entry = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available, file)
					VALUES (?, 1, 'Ep. 1', '', 0, '/ep/a-hidden-show/1', 1, 1, 1, 'one.mkv')`
				)
				.run(seriesId).lastInsertRowid
		);
		const holder = 'a'.repeat(32);
		const event = (reveal: boolean, method: 'GET' | 'DELETE', piece?: string) => {
			const query = method === 'DELETE' ? `?holder=${holder}` : '';
			const url = new URL(`http://localhost/api/anime/file/${entry}/audio/1${query}`);
			return {
				params: { entry: String(entry), n: '1', ...(piece === undefined ? {} : { piece }) },
				cookies: cookies(reveal),
				url,
				request: new Request(url, { method })
			};
		};
		const playlist = (reveal: boolean) =>
			outcome(() => (copyRoute.GET as unknown as Fn)(event(reveal, 'GET')));
		const letGo = (reveal: boolean) =>
			outcome(() => (copyRoute.DELETE as unknown as Fn)(event(reveal, 'DELETE')));
		// A name the piece's pattern takes: one it refuses is a 404 before the row
		// is asked, and would tell nothing.
		const piece = (reveal: boolean) =>
			outcome(() => (pieceRoute.GET as unknown as Fn)(event(reveal, 'GET', '0-0.0.m4s')));
		const asked = vi.mocked(episodeRow);

		for (const [name, ask] of [
			['the playlist', playlist],
			['the let-go', letGo],
			['a piece', piece]
		] as const) {
			asked.mockClear();
			expect(await ask(false), name).toEqual({ status: 404 });
			expect(asked, name).not.toHaveBeenCalled();
			expect(repackCopies(), name).toEqual([]);
		}

		// Reveal on: the guard lets each through to the row. The let-go of a copy
		// nobody holds changes nothing; the playlist and the piece are a 404 at
		// the missing file, after the guard and the row, not the guard's.
		asked.mockClear();
		expect(((await letGo(true)).value as Response).status).toBe(204);
		expect(await playlist(true)).toEqual({ status: 404 });
		expect(await piece(true)).toEqual({ status: 404 });
		expect(asked.mock.calls).toEqual([
			[entry, true],
			[entry, true],
			[entry, true]
		]);
		expect(repackCopies()).toEqual([]);
	});

	it('answer a Work hidden whole as a missing one with reveal off, on its reads and its writes', async () => {
		const a = await opdsSeries('series-s3');
		const b = await opdsSeries('series-s1');
		const facts = works.createWork({ seriesIds: [a.id, b.id], name: 'Two' });
		const workId = facts.work.id;
		const made = facts.work.createdAt;
		const pick = (reveal: boolean, id = workId) =>
			answer(() =>
				(addable.GET as unknown as Fn)({
					params: { id: String(id) },
					url: new URL(`http://localhost/work/${id}/addable`),
					cookies: cookies(reveal)
				})
			);
		const rate = (reveal: boolean) =>
			outcome(() => {
				const body = new FormData();
				body.append('rating', '8');
				body.append('made', String(made));
				return (workScreen.actions.rate as unknown as Fn)({
					request: new Request(`http://localhost/work/${workId}?/rate`, { method: 'POST', body }),
					params: { id: String(workId) },
					cookies: cookies(reveal)
				});
			});
		const rating = () =>
			getDb().prepare(`SELECT rating FROM series WHERE id = ?`).pluck().get(a.id) as number | null;
		expect(await pick(false)).toBe(200);

		hide(a.id);
		hide(b.id);
		expect(await pick(false)).toBe(404);
		expect(await pick(false, 999_999)).toBe(404);
		expect(await pick(true)).toBe(200);
		// A write with the right moment, posted by hand with reveal off: refused as
		// an ended Work is, and nothing is written.
		const refused = await rate(false);
		expect(refused.value).toMatchObject({ status: 400, data: { stale: true } });
		expect(rating() ?? 0).toBe(0);
		expect((await rate(true)).value).toEqual({ ok: true });
		expect(rating()).toBe(8);
	});

	it('show a Work with one part hidden to reveal off', async () => {
		const a = await opdsSeries('series-s3');
		const b = await opdsSeries('series-s1');
		const workId = works.createWork({ seriesIds: [a.id, b.id], name: 'Two' }).work.id;
		hide(a.id);
		const page = await outcome(() =>
			(workScreen.load as unknown as Fn)({
				params: { id: String(workId) },
				cookies: cookies(false)
			})
		);
		expect(page.value).toMatchObject({ parts: [{ seriesId: b.id }] });
	});
});

describe('what reveal hides, asked in SQL', () => {
	/** A Mihon series from source `src`, one chapter queued, hidden or not. */
	function sourceSeries(key: string, url: string, hidden: boolean): number {
		const db = getDb();
		const root = db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).pluck().get() as number;
		const id = db
			.prepare(
				`INSERT INTO series (root_id, title, kind, hidden, origin_key, path, added_at)
				VALUES (?, ?, 'manga', ?, ?, '', 0) RETURNING id`
			)
			.pluck()
			.get(root, url, hidden ? 1 : 0, key) as number;
		const entry = db
			.prepare(
				`INSERT INTO entries (series_id, position, label, source_url, added_at)
				VALUES (?, 1, 'Ch. 1', ?, 0) RETURNING id`
			)
			.pluck()
			.get(id, `${url}/1`) as number;
		db.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, queued_at) VALUES (?, ?, 1, 0)`
		).run(entry, id);
		return id;
	}

	it("counts an extension's series and queued chapters for REMOVE only as reveal shows them", async () => {
		const db = getDb();
		db.exec(
			`DELETE FROM download_queue; DELETE FROM engine_sources; DELETE FROM engine_extensions;`
		);
		db.prepare(
			`INSERT OR IGNORE INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://r/', 'Repo', 'f', 0)`
		).run();
		db.prepare(
			`INSERT INTO engine_extensions (pkg, repo_id, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('x.pkg', 1, 'Ext', 'manga', 1, '1.0', '1.4', ?, 0, 0, '')`
		).run('x'.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('901', 'x.pkg', 'Ext', 'en', '')`
		).run();
		sourceSeries('mihon:901:/seen', '/seen', false);
		sourceSeries('mihon:901:/hidden', '/hidden', true);
		expect(manage.removal('x.pkg', false)).toMatchObject({ series: 1, queued: 1 });
		expect(manage.removal('x.pkg', true)).toMatchObject({ series: 2, queued: 2 });
	});

	it("counts a novel plugin's series for REMOVE only as reveal shows them", () => {
		const db = getDb();
		db.exec(`DELETE FROM novel_plugins;`);
		db.prepare(
			`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
			VALUES ('plug', 'Plug', 'https://p/', 'en', '1.0.0', ?, 0, 0, '')`
		).run('p'.repeat(64));
		sourceSeries('lnreader:plug:/seen', '/seen', false);
		sourceSeries('lnreader:plug:/hidden', '/hidden', true);
		expect(plugins.pluginRemoval('plug', false)).toMatchObject({ series: 1 });
		expect(plugins.pluginRemoval('plug', true)).toMatchObject({ series: 2 });
	});
});
