import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNet, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { startPreview } from './highlights-preview';

/**
 * Catalogue links from a remote (doc/LINKS.md): LINK N SEASONS pressed with OK,
 * where the pad stands once that button has gone, and UNDO reached with the
 * arrows, also under the band a failed UNDO draws above it. In `tv` because
 * `links-flow.e2e.ts`, which owns the decisions themselves, runs on a tablet with
 * a pointer. Keys only: nothing here is clicked. It writes, so it plays in a
 * world of its own: a seeded database, a stand-in AniList that knows one show,
 * and a preview of the same build, each server on a port the OS hands out.
 */
test.describe.configure({ mode: 'serial' });

const SERIES = 'Remote Split Show';
/** One show as AniList lists it: season 2 in two entries, each the sequel of the one before. */
const MEDIA = [
	{ id: 9701, title: 'Chain Split Show', episodes: 12, year: 2020 },
	{ id: 9702, title: 'Chain Split Show 2nd Season', episodes: 12, year: 2021 },
	{ id: 9703, title: 'Chain Split Show 2nd Season Part 2', episodes: 11, year: 2022 },
	{ id: 9704, title: 'Chain Split Show 3rd Season', episodes: 12, year: 2023 }
].map((e) => ({
	id: e.id,
	idMal: e.id + 10,
	format: 'TV',
	countryOfOrigin: 'JP',
	status: 'FINISHED',
	chapters: null,
	volumes: null,
	episodes: e.episodes,
	season: null,
	seasonYear: e.year,
	synonyms: [],
	title: { romaji: e.title, english: e.title, native: null },
	startDate: { year: e.year },
	coverImage: { extraLarge: null, large: null }
}));

/** AniList's answer to what the app asks here: a pasted id, and an entry's relations. */
function catalogue(query: string, variables: Record<string, unknown>) {
	const out: Record<string, unknown> = {};
	const ids = (variables.ids as number[]) ?? [];
	if (/media\(id_in:/.test(query)) out.Page = { media: MEDIA.filter((e) => ids.includes(e.id)) };
	if (/media\(idMal_in:/.test(query))
		out.Page = { media: MEDIA.filter((e) => ids.includes(e.idMal)) };
	for (const [, alias] of query.matchAll(/s(\d+):\s*Page\(/g)) out[`s${alias}`] = { media: [] };
	for (const [, alias, i] of query.matchAll(/m(\d+):\s*Media\(id:\s*\$i(\d+)\)/g)) {
		const at = MEDIA.findIndex((e) => e.id === Number(variables[`i${i}`]));
		if (at < 0) continue;
		const edge = (type: string, node: (typeof MEDIA)[number] | undefined) =>
			node ? [{ relationType: type, node }] : [];
		out[`m${alias}`] = {
			...MEDIA[at],
			relations: { edges: [...edge('PREQUEL', MEDIA[at - 1]), ...edge('SEQUEL', MEDIA[at + 1])] }
		};
	}
	return out;
}

let work = '';
let dbPath = '';
let base = '';
let seriesId = 0;
let preview: ChildProcess | null = null;
let anilist: Server | null = null;

const freePort = () =>
	new Promise<number>((ok, no) => {
		const probe = createNet();
		probe.once('error', no);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => ok(port));
		});
	});

function seed(): number {
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	try {
		const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.UTC(2026, 10, 2, 12);
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library, cover_key)
					VALUES (?, ?, 'anime', 'aniyomi', 210, ?, ?, 'aniyomi:1:/remote-split', 1, '')`
				)
				.run(root, SERIES, now, now).lastInsertRowid
		);
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, season, episode_number, added_at, file, bytes, page_count, available, source_url)
			VALUES (?, ?, ?, ?, ?, ?, '', 0, 0, 0, ?)`
		);
		let position = 0;
		[12, 23, 12].forEach((count, i) => {
			for (let e = 1; e <= count; e++)
				put.run(id, ++position, `Episode ${e}`, i + 1, e, now, `/split/${i + 1}/${e}`);
		});
		return id;
	} finally {
		db.close();
	}
}

/** The entries the series' seasons are linked to, in order. */
function linked(): number[] {
	const db = new Database(dbPath, { readonly: true });
	try {
		return (
			db
				.prepare(
					`SELECT anilist_id AS id FROM series_season_links WHERE series_id = ? ORDER BY season, part`
				)
				.all(seriesId) as { id: number }[]
		).map((r) => r.id);
	} finally {
		db.close();
	}
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-tvlinks-'));
	dbPath = join(work, 'library.sqlite');
	seriesId = seed();
	anilist = createServer((req, res) => {
		let body = '';
		req.on('data', (b: Buffer) => (body += b.toString()));
		req.on('end', () => {
			const { query, variables } = JSON.parse(body || '{}') as {
				query?: string;
				variables?: Record<string, unknown>;
			};
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ data: catalogue(query ?? '', variables ?? {}) }));
		});
	});
	const fake = await new Promise<number>((ok) =>
		anilist!.listen(0, '127.0.0.1', () => ok((anilist!.address() as AddressInfo).port))
	);
	const port = await freePort();
	base = `http://localhost:${port}`;
	preview = await startPreview(
		() =>
			spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
				env: {
					...process.env,
					DATABASE_PATH: dbPath,
					TSUNDOKU_TOKEN: E2E_TOKEN,
					TSUNDOKU_ANILIST_URL: `http://127.0.0.1:${fake}`,
					LIBRARY_ROOT: join(work, 'library'),
					COVER_DIR: join(work, 'covers'),
					TSUNDOKU_HOME: join(work, 'home'),
					BACKUP_DIR: join(work, 'backups')
				},
				stdio: 'ignore'
			}),
		base,
		'the TV links preview'
	);
});

test.afterAll(() => {
	preview?.kill();
	anilist?.close();
	if (work) rmSync(work, { recursive: true, force: true });
});

/** The words of what the pad is on; '' when it is on nothing. */
const focused = (page: Page) =>
	page.evaluate(() =>
		document.activeElement && document.activeElement !== document.body
			? (document.activeElement.textContent ?? '').replace(/\s+/g, ' ').trim()
			: ''
	);

const NO_ANSWER = 'THE WORKSTATION DID NOT ANSWER · NOTHING CHANGED';

/** Presses `key` until the pad is on `words`, and says each stop on the way. */
async function walkTo(page: Page, key: string, words: string | RegExp, most = 12) {
	const stops: string[] = [];
	for (let i = 0; i < most; i++) {
		await page.keyboard.press(key);
		const on = await focused(page);
		stops.push(on);
		if (typeof words === 'string' ? on === words : words.test(on)) return stops;
	}
	throw new Error(`${key} never reached ${words}: ${JSON.stringify(stops)}`);
}

test('LINK N SEASONS by OK leaves the pad a way to UNDO, also after an UNDO that failed', async ({
	page
}) => {
	test.setTimeout(90_000);
	await page.goto(`${base}/links?series=${seriesId}&season=1`);
	expect(
		await page.evaluate(() => matchMedia('(pointer: none) and (min-width: 900px)').matches)
	).toBe(true);

	// Season 1 linked by its address, as a TV's keyboard types it.
	await page.getByRole('button', { name: 'PASTE A LINK' }).first().focus();
	await page.keyboard.press('Enter');
	const field = page.getByLabel('AniList or MAL link');
	await expect(field).toBeVisible();
	// The pad stays on PASTE A LINK; the field it opened is above it or below.
	for (const key of ['ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
		if (await field.evaluate((n) => n === document.activeElement)) break;
		await page.keyboard.press(key);
	}
	await expect(field).toBeFocused();
	await page.keyboard.type('https://anilist.co/anime/9701');
	const link = page.getByRole('button', { name: /^LINK [A-Z] TO SEASON 1$/ });
	// AniList is asked at its own pace, after the search the page opened with.
	await expect(link).toBeVisible({ timeout: 30_000 });
	await link.focus();
	await page.keyboard.press('Enter');

	// The relations walk is three paced requests: seconds, not one.
	const go = page.getByRole('button', { name: 'LINK 2 SEASONS' });
	await expect(go).toBeVisible({ timeout: 30_000 });
	expect(linked()).toEqual([9701]);
	// LINK 2 SEASONS is below the seasons it would link, beside NOT NOW.
	await walkTo(page, 'ArrowDown', /^(LINK 2 SEASONS|NOT NOW)$/, 20);
	if ((await focused(page)) === 'NOT NOW') await page.keyboard.press('ArrowRight');
	await expect(go).toBeFocused();
	await page.keyboard.press('Enter');

	const band = page.locator('.band[role="status"]');
	await expect(band.locator('.line').first()).toHaveText(
		`LINKED 2 SEASONS · ${SERIES.toUpperCase()}`
	);
	expect(linked()).toEqual([9701, 9702, 9703, 9704]);
	await expect(go).toHaveCount(0);

	// The button went with the offer, and the pad was on it: it stands on nothing,
	// and the next arrow takes the screen's first stop. UNDO is at the band's far
	// end, over PASTE A LINK and not over SEARCH AGAIN.
	expect(await focused(page)).toBe('');
	const undo = band.getByRole('button', { name: 'UNDO' });
	const toUndo = async () => {
		await page.keyboard.press('ArrowDown');
		expect(await focused(page)).toBe('SEARCH AGAIN');
		await page.keyboard.press('ArrowRight');
		expect(await focused(page)).toBe('PASTE A LINK');
		await page.keyboard.press('ArrowUp');
		await expect(undo).toBeFocused();
	};
	await page.keyboard.press('ArrowDown');
	expect(await focused(page)).toBe('← SERIES');
	await toUndo();

	// UNDO cannot get through: a band above says so, the pad stays on UNDO, and
	// from anywhere else it comes back the same way under the taller head.
	await page.route('**/api/links', (route) => route.abort());
	await page.keyboard.press('Enter');
	const failed = page.locator('.band[role="alert"]');
	await expect(failed.locator('.line')).toHaveText(NO_ANSWER);
	expect((await failed.boundingBox())!.y).toBeLessThan((await band.boundingBox())!.y);
	await expect(undo).toBeFocused();
	expect(linked()).toEqual([9701, 9702, 9703, 9704]);
	await page.keyboard.press('ArrowUp');
	expect(await focused(page)).toBe('← SERIES');
	await toUndo();

	await page.unroute('**/api/links');
	await page.keyboard.press('Enter');
	await expect.poll(linked).toEqual([9701]);
	await expect(failed).toHaveCount(0);
	await expect(undo).toHaveCount(0);
	// UNDO went as it was pressed; the pad has the screen again on its next arrow.
	await page.keyboard.press('ArrowDown');
	expect(await focused(page)).toBe('← SERIES');
});
