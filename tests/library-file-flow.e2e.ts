/**
 * SAVE THIS LIBRARY's route on the built self-hosted app (doc/LIBRARY-FILE.md,
 * "The route"): the file it answers with reveal off and on, open and locked,
 * read back in the test into a database of its own. Every case asks the route
 * itself; the screen is library-save-flow's. It only reads the shared library, and runs once,
 * in tablet-portrait: nothing here is drawn.
 */
import Database from 'better-sqlite3';
import { climb } from '../src/lib/server/db.ts';
import { HIDDEN_TITLES, SAMPLE_ROWS } from '../src/lib/server/fixtures.ts';
import { fillLibrary } from '../src/lib/server/library-file/fill.ts';
import { rootsUnder } from '../src/lib/server/library-file/roots.ts';
import { fromBlob } from '../src/lib/library-file/container.ts';
import { openLibraryFile } from '../src/lib/library-file/read.ts';
import { LibraryFileRefused } from '../src/lib/library-file/refusal.ts';
import { revealOn } from './helpers/reveal';
import { expect, test } from './fixtures';
import type { APIRequestContext } from '@playwright/test';

const ROUTE = '/api/library-file';

async function save(request: APIRequestContext, choices: object, headers = {}) {
	const res = await request.post(ROUTE, { data: choices, headers });
	return { res, file: new Blob([new Uint8Array(await res.body())]) };
}

/** The file in an empty database, through both passes. */
async function opened(file: Blob, password?: string) {
	const library = await openLibraryFile(fromBlob(file), { password });
	const { manifest, counts } = await library.checked();
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	await fillLibrary(db, library, { rootFor: rootsUnder('/library') });
	const titles = db.prepare(`SELECT title FROM series`).pluck().all() as string[];
	return { manifest, counts, db, titles };
}

/**
 * The seed's sample titles the shared library shows now, read from its own
 * database. Other flows on it delete, group and hide some of them (each flow
 * file owns its series), in whatever order the run puts them beside this one.
 */
function shown(): string[] {
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
	try {
		const titles = new Set(
			db.prepare(`SELECT title FROM series WHERE hidden = 0`).pluck().all() as string[]
		);
		return SAMPLE_ROWS.map((row) => row.title).filter((title) => titles.has(title));
	} finally {
		db.close();
	}
}

test('reveal off: the library as the screen shows it, under the install’s name and the day', async ({
	request
}) => {
	const before = shown();
	const { res, file } = await save(request, { hidden: true });
	const after = new Set(shown());
	expect(res.status()).toBe(200);
	const headers = res.headers();
	expect(headers['content-disposition']).toMatch(
		/^attachment; filename="tsundoku-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.tsundoku"$/
	);
	expect(headers['cache-control']).toBe('no-store');
	const { manifest, counts, db, titles } = await opened(file);
	expect(manifest).toMatchObject({ format: 2, edition: 'self' });
	expect(Math.abs(Date.now() - manifest.savedAt)).toBeLessThan(120_000);
	// Every sample title shown both before and after the save is in the file; one
	// another flow took away or put back around it may be either way. Most of the
	// seed stays put, so a read that found none would hold nothing.
	const stayed = before.filter((title) => after.has(title));
	expect(stayed.length).toBeGreaterThan(SAMPLE_ROWS.length / 2);
	for (const title of stayed) expect(titles).toContain(title);
	for (const hidden of HIDDEN_TITLES) expect(titles).not.toContain(hidden);
	expect(counts.hidden).toBe(0);
	// With everything asked for, the answer is the one it gives without asking.
	const plain = await save(request, {});
	expect(Object.keys(plain.res.headers()).sort()).toEqual(Object.keys(headers).sort());
	expect((await opened(plain.file)).titles).toEqual(titles);
	expect(db.prepare(`SELECT COUNT(*) FROM reading_events`).pluck().get() as number).toBeGreaterThan(
		0
	);
});

test('reveal on: hidden series go in marked hidden, or are left out when asked', async ({
	context
}) => {
	await revealOn(context);
	const { counts, db, titles } = await opened((await save(context.request, { hidden: true })).file);
	// HIDDEN_TITLES names books too, which are entries; these are series of their own.
	const series = HIDDEN_TITLES.filter((t) => titles.includes(t));
	expect(series.length).toBeGreaterThan(2);
	expect(counts.hidden).toBeGreaterThanOrEqual(series.length);
	for (const t of series)
		expect(db.prepare(`SELECT hidden FROM series WHERE title = ?`).pluck().get(t), t).toBe(1);
	const without = await opened((await save(context.request, { hidden: false })).file);
	for (const t of HIDDEN_TITLES) expect(without.titles).not.toContain(t);
	expect(without.titles.length).toBe(titles.length - counts.hidden);
});

test('a password locks it: only the right one opens it, and it is in no address', async ({
	request
}) => {
	const { res, file } = await save(request, { password: 'a quiet word' });
	expect(res.url()).not.toContain('quiet');
	const refused = async (password?: string) => {
		try {
			await openLibraryFile(fromBlob(file), { password });
		} catch (e) {
			if (e instanceof LibraryFileRefused) return e.refusal;
			throw e;
		}
	};
	expect(await refused()).toEqual({ reason: 'locked', bytes: file.size });
	expect(await refused('a loud word')).toEqual({ reason: 'wrong-password' });
	expect((await opened(file, 'a quiet word')).titles).toContain(SAMPLE_ROWS[0].title);
});

test('refuses what is no choice, an empty password, a TV, and anyone not signed in', async ({
	request,
	playwright,
	baseURL
}) => {
	for (const bad of [{ password: '' }, { password: 3 }, { password: 'x'.repeat(1_001) }, []])
		expect((await request.post(ROUTE, { data: bad })).status(), JSON.stringify(bad)).toBe(400);
	expect((await request.get(ROUTE)).status()).toBe(405);
	const tv = await save(request, {}, { 'user-agent': 'Mozilla/5.0 TsundokuTV/1.0' });
	expect(tv.res.status()).toBe(403);
	const stranger = await playwright.request.newContext({
		baseURL,
		storageState: { cookies: [], origins: [] }
	});
	const res = await stranger.post(ROUTE, { data: {}, maxRedirects: 0 });
	expect(res.status()).not.toBe(200);
	expect(res.headers()['content-disposition']).toBeUndefined();
	await stranger.dispose();
});
