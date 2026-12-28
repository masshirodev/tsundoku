import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { lostAnswer } from '../src/lib/web/takeover';
import { expect, test } from './fixtures';

/**
 * The edit page's KIND group end to end (doc/KINDS.md, "What may become what"):
 * a comic made another with the page's SAVE and put back by its UNDO, why a kind
 * can't be one, and the plan of a kind that moves files, which keeps what is
 * typed on the page. It writes, so it runs once (a `-flow`, tablet-portrait), on
 * a seeded database, a library folder and a preview of its own, with no source to
 * ask. What each change writes is tests/series-kind-db.spec.ts'.
 */
const work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-kind-'));
const dbPath = join(work, 'kind.sqlite');
const library = join(work, 'library');
let preview: ChildProcess | null = null;
let BASE = '';

function db<T>(use: (d: Database.Database) => T): T {
	const d = new Database(dbPath);
	d.pragma('busy_timeout = 5000');
	try {
		return use(d);
	} finally {
		d.close();
	}
}
type Row = Record<string, string | number | null>;
const row = (id: number) =>
	db((d) => d.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as Row);

let made = 0;
/** A series of this kind; `files` are its entries' own, written under `folder` in the library. */
function series(
	title: string,
	kind: string,
	entries = 1,
	over: Row = {},
	files?: { folder: string; names: string[] }
): number {
	const n = ++made;
	return db((d) => {
		const path = files ? join(library, files.folder) : '';
		d.prepare(`INSERT OR IGNORE INTO roots (name, path) VALUES ('Made Up', '/made-up')`).run();
		const all: Row = {
			root_id: (d.prepare(`SELECT id FROM roots ORDER BY id DESC LIMIT 1`).get() as { id: number })
				.id,
			title,
			kind,
			source: 'A Source',
			status: 'ongoing',
			hue: 40,
			added_at: Date.UTC(2026, 10, 4),
			indexed_at: Date.UTC(2026, 10, 4),
			path,
			...over
		};
		const names = Object.keys(all);
		const id = Number(
			d
				.prepare(`INSERT INTO series (${names.join(', ')}) VALUES (${names.map((c) => `@${c}`)})`)
				.run(all).lastInsertRowid
		);
		for (let i = 1; i <= entries; i++)
			d.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, source_url, read_at, file, available) VALUES (?, ?, ?, 0, ?, ?, ?, ?)`
			).run(
				id,
				i,
				`Ch. ${i}`,
				`/${n}/${i}`,
				i === 1 ? 5 : null,
				files?.names[i - 1] ?? '',
				files ? 1 : 0
			);
		if (files) {
			d.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, files.folder);
			for (const name of files.names) {
				mkdirSync(dirname(join(path, name)), { recursive: true });
				writeFileSync(join(path, name), 'video');
				writeFileSync(join(path, name.replace(/\.mkv$/, '.nfo')), '<movie></movie>');
			}
		}
		return id;
	});
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	const env = { ...process.env, DATABASE_PATH: dbPath, LIBRARY_ROOT: library };
	mkdirSync(library, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const port = await new Promise<number>((ok) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => ok(port));
		});
	});
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...env,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			BACKUP_DIR: join(work, 'backups'),
			TSUNDOKU_ANILIST: 'off',
			TMDB_API_KEY: '',
			TMDB_API_RC_TOKEN: ''
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(BASE, { redirect: 'manual' })).status) return;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	throw new Error('the kind preview never answered');
});
test.afterAll(() => {
	preview?.kill();
	rmSync(work, { recursive: true, force: true });
});

const group = (page: Page) => page.locator('#edit-kind');
const cell = (page: Page, kind: string) => group(page).locator(`[data-kind="${kind}"]`);
const why = (page: Page) => group(page).locator('[data-kind-why]');
const save = (page: Page) => page.getByRole('button', { name: /^SAVE( \d)?$/ });
const title = (page: Page) => page.getByLabel('TITLE', { exact: true });
const plan = (page: Page) => page.getByRole('dialog', { name: /^Kind:/ });
async function edit(page: Page, id: number) {
	await page.goto(`${BASE}/series/${id}/edit`);
	await expect(group(page).locator('button.now')).toBeEnabled();
}

for (const [width, height, theme] of [
	[412, 892, 'dark'],
	[1440, 900, 'light']
] as const)
	test(`a manga becomes a manhwa with SAVE, and UNDO puts it back, at ${width} px`, async ({
		page,
		context
	}) => {
		await page.setViewportSize({ width, height });
		await context.addCookies([{ name: 'tsundoku_theme', value: theme, url: BASE }]);
		const id = series(`Read Down ${width}`, 'manga', 12);
		await edit(page, id);
		await expect(group(page).locator('button')).toHaveCount(7);
		await expect(cell(page, 'manga')).toContainText('NOW');
		await expect(cell(page, 'manhwa')).toContainText('TOP TO BOTTOM');
		await cell(page, 'manhwa').click();
		await expect(why(page)).toContainText('MANGA → MANHWA · NOTHING MOVES');
		await expect(why(page)).toContainText('ITS DIRECTION BECOMES TOP TO BOTTOM WITH IT');
		await expect(group(page).getByText('EDITED')).toBeVisible();
		// Pressed again it is no change, and so nothing to save.
		await cell(page, 'manhwa').click();
		await expect(save(page)).toBeDisabled();
		await cell(page, 'manhwa').click();
		await save(page).click();
		await expect(page).toHaveURL(`${BASE}/series/${id}`);
		const band = page.locator('.band', { hasText: 'EDITED · MANGA → MANHWA' });
		await expect(band).toContainText('DIRECTION TOP TO BOTTOM · WAS RIGHT TO LEFT');
		expect(row(id)).toMatchObject({ kind: 'manhwa', source_kind: 'manga', direction: null });
		await band.getByRole('button', { name: 'UNDO' }).click();
		await expect(page.locator('.band', { hasText: 'PUT BACK · MANGA' })).toBeVisible();
		expect(row(id)).toMatchObject({ kind: 'manga', kind_set_at: null, source_kind: null });
	});

test('SET HERE, with the way back to the one it came with', async ({ page }) => {
	const id = series('Came As Manga', 'manhwa', 3, { kind_set_at: 5, source_kind: 'manga' });
	await edit(page, id);
	await expect(group(page).getByText('SET HERE')).toBeVisible();
	await expect(group(page).getByText('IT CAME AS MANGA')).toBeVisible();
	await group(page).getByRole('button', { name: 'USE THE SOURCE’S' }).click();
	await expect(cell(page, 'manga')).toHaveAttribute('aria-pressed', 'true');
	await save(page).click();
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	expect(row(id)).toMatchObject({ kind: 'manga', kind_set_at: null });
});

test('a novel is no manga, and says why when it is pressed or focused', async ({ page }) => {
	const id = series('All Text', 'novel', 4);
	await edit(page, id);
	for (const kind of ['manga', 'manhwa', 'doujin', 'anime', 'movie', 'show']) {
		await expect(cell(page, kind)).toHaveAttribute('aria-disabled', 'true');
		await expect(cell(page, kind)).toContainText('ITS FILES ARE TEXT');
	}
	await expect(why(page)).toBeHidden();
	// Dimmed, and still pressed: `aria-disabled` is not `disabled`.
	await cell(page, 'manga').click({ force: true });
	await expect(why(page)).toContainText('MANGA · NOT FROM A NOVEL');
	await expect(why(page)).toContainText(
		'A novel is text and a manga is pages, so these files can’t be read as one.'
	);
	await page.keyboard.press('Tab');
	await expect(why(page)).toContainText('MANHWA · NOT FROM A NOVEL');
	await expect(save(page)).toBeDisabled();
	expect(row(id).kind).toBe('novel');
});

test('a doujin: said before SAVE for one chapter, refused for more, and for one that grew since', async ({
	page
}) => {
	await edit(page, series('Twelve Parts', 'manga', 12));
	await expect(cell(page, 'doujin')).toContainText('12 CHAPTERS, NOT ONE');
	await cell(page, 'doujin').click({ force: true });
	await expect(why(page)).toContainText('each chapter would become a book of its own');
	await expect(save(page)).toBeDisabled();

	const id = series('One Part', 'manga', 1);
	await edit(page, id);
	await cell(page, 'doujin').click();
	await expect(why(page)).toContainText('ITS CHAPTER BECOMES A BOOK');
	await expect(why(page)).toContainText('IT CAN’T BE MOVED TO ANOTHER SOURCE ANY MORE');
	db((d) =>
		d
			.prepare(
				`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 2, 'Ch. 2', 0)`
			)
			.run(id)
	);
	await save(page).click();
	await expect(group(page).getByText('ITS CHAPTERS CHANGED SINCE')).toBeVisible();
	await expect(cell(page, 'doujin')).toContainText('2 CHAPTERS, NOT ONE');
	await expect(save(page)).toBeDisabled();
	expect(row(id).kind).toBe('manga');
});

test('changed on another device since the page opened: both kinds, and the choice', async ({
	page
}) => {
	const id = series('Two Devices', 'manga', 2);
	await edit(page, id);
	await title(page).fill('Two Devices Here');
	await cell(page, 'manhwa').click();
	db((d) => d.prepare(`UPDATE series SET kind = 'doujin', kind_set_at = 9 WHERE id = ?`).run(id));
	await save(page).click();
	const box = page.locator('[data-conflict="kind"]');
	await expect(box).toContainText('DOUJIN');
	await expect(box).toContainText('MANHWA');
	await box.getByRole('button', { name: 'KEEP THE OTHER' }).click();
	await expect(cell(page, 'doujin')).toContainText('NOW');
	await save(page).click();
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	expect(row(id)).toMatchObject({ kind: 'doujin', title: 'Two Devices Here' });
});

test('an anime to a show and back: every file, with a title still being typed', async ({
	page
}) => {
	const names = [1, 2, 3, 4].map((n) => `Season 01/Glass Harbour S01E0${n}.mkv`);
	const id = series(
		'Glass Harbour',
		'anime',
		4,
		{ origin_key: 'aniyomi:9:/glass' },
		{
			folder: 'Anime/Glass Harbour',
			names
		}
	);
	db((d) =>
		d
			.prepare(
				`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, title, linked_at) VALUES (?, 0, 1, 7, 'review', 'E', 1)`
			)
			.run(id)
	);
	const at = (top: string) => names.map((n) => existsSync(join(library, top, 'Glass Harbour', n)));
	const links = () =>
		db((d) =>
			d.prepare(`SELECT COUNT(*) FROM series_season_links WHERE series_id = ?`).pluck().get(id)
		);
	// From the series screen, so back is a step inside the app.
	await page.goto(`${BASE}/series/${id}`);
	await page.getByRole('link', { name: /^Edit its title/ }).click();
	await expect(cell(page, 'movie')).toContainText('4 EPISODES, NOT ONE');
	await expect(why(page)).toContainText('PICKING ONE SHOWS WHERE EACH FILE GOES');
	await title(page).fill('Glass Harbour, Typed');
	await cell(page, 'show').click();
	await expect(plan(page)).toContainText('02 — THE FILES MOVE');
	await expect(plan(page)).toContainText('LOSES ITS ANILIST LINK');
	await expect(plan(page)).toContainText('NOTHING MORE IS SENT TO THEM');
	await expect(plan(page)).toContainText('2 MORE FILES MOVE THE SAME WAY');
	await expect(plan(page).getByText('FROM', { exact: true })).toHaveCount(2);
	// Back closes the plan, and neither leaves the page nor asks.
	await page.goBack();
	await expect(plan(page)).toBeHidden();
	await expect(title(page)).toHaveValue('Glass Harbour, Typed');
	await cell(page, 'show').click();

	// A file began to come while the plan was read: nothing moves, and it says so.
	db((d) =>
		d
			.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, done_pages, pages, queued_at)
				SELECT id, series_id, 1, 'downloading', 1, 2, 0 FROM entries WHERE series_id = ? AND position = 4`
			)
			.run(id)
	);
	const move = plan(page).getByRole('button', { name: /MAKE IT A SHOW/ });
	await move.click();
	await expect(page.locator('.band', { hasText: 'THE KIND DIDN’T CHANGE' })).toContainText(
		'DOWNLOADING · 50%'
	);
	await cell(page, 'show').click();
	await expect(plan(page)).toContainText('A FILE IS DOWNLOADING · 50%.');
	await expect(move).toBeDisabled();
	expect([at('Anime'), at('Shows')]).toEqual([Array(4).fill(true), Array(4).fill(false)]);
	db((d) => d.prepare(`DELETE FROM download_queue`).run());
	await edit(page, id);
	await title(page).fill('Glass Harbour, Typed');
	await cell(page, 'show').click();
	await move.click();

	const band = page.locator('.band', { hasText: 'NOW A SHOW · 4 FILES MOVED' });
	await expect(band).toContainText('TO SHOWS/GLASS HARBOUR/');
	await expect(cell(page, 'show')).toContainText('NOW');
	await expect(group(page).getByText('IT CAME AS ANIME')).toBeVisible();
	await expect(title(page)).toHaveValue('Glass Harbour, Typed');
	expect([at('Anime'), at('Shows')]).toEqual([Array(4).fill(false), Array(4).fill(true)]);
	expect(links()).toBe(0);
	await band.getByRole('button', { name: 'UNDO' }).click();
	await expect(cell(page, 'anime')).toContainText('NOW');
	expect([at('Anime'), at('Shows')]).toEqual([Array(4).fill(true), Array(4).fill(false)]);
	expect(links()).toBe(1);
	await expect(title(page)).toHaveValue('Glass Harbour, Typed');
	await save(page).click();
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	expect(row(id)).toMatchObject({ kind: 'anime', title: 'Glass Harbour, Typed' });
});

test('a show grouped from seasons says to UNGROUP first', async ({ page }) => {
	const id = series('Two Parts As One', 'anime', 2);
	db((d) =>
		d.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (?, 1, ?)`).run(
			id,
			JSON.stringify({
				target: id,
				order: [id, 99999],
				entries: [],
				snapshots: {},
				works: [],
				workMembers: []
			})
		)
	);
	await edit(page, id);
	await expect(cell(page, 'show')).toContainText('2 SEASONS GROUPED');
	await cell(page, 'show').click({ force: true });
	await expect(why(page)).toContainText('with UNGROUP on the series screen');
	await expect(plan(page)).toHaveCount(0);
});

test('a film to a show lost with the tab: the band says it is not known, never that the kind didn’t change', async ({
	page
}) => {
	const id = series(
		'The Quiet Pier',
		'movie',
		1,
		{},
		{ folder: 'Movies/The Quiet Pier', names: ['The Quiet Pier.mkv'] }
	);
	const from = join(library, 'Movies/The Quiet Pier/The Quiet Pier.mkv');
	// The relay's answer to a form action lost with the tab that ran the server
	// (takeover.ts). Self-hosted, the service worker leaves a POST alone, so
	// page.route sees it, and the move never reaches the server.
	const lost = lostAnswer(
		new Request('https://t.test/?/switchKind', {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' }
		})
	);
	const body = await lost.text();
	await page.route(
		(u) => u.search === '?/switchKind',
		(r) => r.fulfill({ status: lost.status, contentType: 'application/json', body }),
		{ times: 1 }
	);
	await edit(page, id);
	await cell(page, 'show').click();
	await plan(page)
		.getByRole('button', { name: /MAKE IT A SHOW/ })
		.click();
	// Either branch's band, so a red names the words drawn.
	const band = page.locator('.band').filter({ hasText: /NOTHING CHANGED|THE KIND DIDN’T CHANGE/ });
	await expect(band).toBeVisible();
	await expect(band.locator('.title')).toHaveText('NOTHING CHANGED');
	await expect(band.locator('.detail')).toHaveText('THE WORKSTATION DID NOT ANSWER');
	await expect(page.getByText('THE KIND DIDN’T CHANGE')).toHaveCount(0);
	await expect(band.getByRole('button', { name: 'UNDO' })).toHaveCount(0);
	await expect(cell(page, 'movie')).toContainText('NOW');
	expect(existsSync(from)).toBe(true);
	expect(row(id)).toMatchObject({ kind: 'movie' });
});

test('a film to a show: the plan first, what is typed stays, and UNDO moves the file back', async ({
	page
}) => {
	const id = series(
		'The Long Ferry',
		'movie',
		1,
		{},
		{
			folder: 'Movies/The Long Ferry',
			names: ['The Long Ferry.mkv']
		}
	);
	await edit(page, id);
	await title(page).fill('Ferry, Typed');
	await cell(page, 'show').click();
	await expect(plan(page)).toContainText('MAKE IT A SHOW');
	await expect(plan(page)).toContainText('Shows/The Long Ferry/Season 01/');
	const from = join(library, 'Movies/The Long Ferry/The Long Ferry.mkv');
	const to = join(library, 'Shows/The Long Ferry/Season 01/The Long Ferry S01E01.mkv');
	// Back, and CANCEL, close the plan alone.
	await plan(page).getByRole('button', { name: 'CANCEL' }).click();
	await expect(plan(page)).toBeHidden();
	expect(existsSync(from)).toBe(true);
	await cell(page, 'show').click();
	await plan(page)
		.getByRole('button', { name: /MAKE IT A SHOW/ })
		.click();
	const band = page.locator('.band', { hasText: 'NOW A SHOW · 1 FILE MOVED' });
	await expect(band).toBeVisible();
	await expect(cell(page, 'show')).toContainText('NOW');
	await expect(title(page)).toHaveValue('Ferry, Typed');
	await expect(save(page)).toBeEnabled();
	expect([existsSync(from), existsSync(to)]).toEqual([false, true]);
	expect(row(id)).toMatchObject({ kind: 'show', source_kind: 'movie', title: 'The Long Ferry' });
	await band.getByRole('button', { name: 'UNDO' }).click();
	await expect(cell(page, 'movie')).toContainText('NOW');
	expect([existsSync(from), existsSync(to)]).toEqual([true, false]);
	expect(row(id)).toMatchObject({ kind: 'movie', kind_set_at: null });
	await expect(title(page)).toHaveValue('Ferry, Typed');
	await save(page).click();
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	expect(row(id).title).toBe('Ferry, Typed');
});
