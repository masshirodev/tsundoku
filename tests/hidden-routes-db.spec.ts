/**
 * Hidden means hidden (doc/PRIVACY.md) on two doors that load an OPDS book or
 * series by id: the download page of a book sent whole (`/read/<entry>/download`,
 * its load, CANCEL and TRY AGAIN) and the series page's KEEP OFFLINE actions
 * (`?/opdsKeep`, `?/opdsKeepCancel`, `?/opdsKeepOne`). With reveal off a hidden
 * series is the same 404 as a missing one, before anything is answered or
 * started; with reveal on each works. Against the fake OPDS server, as
 * tests/opds-library-db.spec.ts does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { OPDS_PASSWORD, OPDS_USER, startOpdsServer, type OpdsServer } from './helpers/opds-server';

process.env.DATABASE_PATH = ':memory:';
const work = mkdtempSync(join(tmpdir(), 'tsundoku-hidden-routes-'));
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
const { revealValue, REVEAL_COOKIE } = await import('$lib/server/prefs');
const { SESSION_COOKIE } = await import('$lib/server/session');
const download = await import('../src/routes/read/[entry]/download/+page.server');
const screen = await import('../src/routes/series/[id]/+page.server');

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
	return { id, books: library.entriesOfBooks(id, library.seriesKey(s, href)) };
}

const hide = (id: number) => getDb().prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
const rootOf = (id: number) =>
	getDb().prepare(`SELECT root_id FROM series WHERE id = ?`).pluck().get(id) as number;

beforeEach(() => {
	const db = getDb();
	db.exec(`DELETE FROM series; DELETE FROM tombstones; UPDATE roots SET hidden = 0;`);
	keep.forgetKeeps();
});

describe('the download page of a book sent whole', () => {
	it('is the same 404 as a missing book for a hidden series with reveal off, kept or not', async () => {
		const { id, books } = await opdsSeries('series-s3');
		const unkept = books.get('urn:fake:b31')!.id;
		const kept = books.get('urn:fake:b33')!.id;
		getDb().prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(kept);
		// Visible, the unkept book's page names its series and the kept one goes to the reader.
		const shown = await load(unkept, false);
		expect(shown.value).toMatchObject({ entry: unkept, seriesId: id });
		expect((shown.value as { title: string }).title).toBeTruthy();
		expect(await load(kept, false)).toEqual({ status: 303 });

		hide(id);
		const missing = await load(999_999, false);
		expect(missing).toEqual({ status: 404 });
		expect(await load(unkept, false)).toEqual(missing);
		// Not 303: a redirect for a kept book would tell hidden ids from missing ones.
		expect(await load(kept, false)).toEqual(missing);

		expect((await load(unkept, true)).value).toMatchObject({ entry: unkept, seriesId: id });
		expect(await load(kept, true)).toEqual({ status: 303 });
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
