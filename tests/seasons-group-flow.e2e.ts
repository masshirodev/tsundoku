import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { revealOn } from './helpers/reveal';

/**
 * GROUP AS ONE SHOW end to end (doc/WORKS.md, "Per-season sources"):
 * the AS row's ONE SHOW default on an anime selection, the NAME without its
 * trailing "Season 2", SEASONS' numbering, MERGE, the band and its UNDO, and
 * that an ordinary anime with seasons never offers UNGROUP.
 *
 * Every case here merges series, which deletes all but the first, so it runs
 * on the works-flow arrangement (`tests/works-flow.e2e.ts`): a seeded database
 * of its own and a preview of the same build on a free port no other spec
 * sees. It runs once, in the `tablet-portrait` project, because its subject is
 * a flow, not a frame.
 */
test.describe.configure({ mode: 'serial', timeout: 60_000 });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const dbPath = join(tmpdir(), `tsundoku-e2e-seasons-group-${process.pid}.sqlite`);
const wipe = () => {
	for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
};
let server: ChildProcess | null = null;

const SEASONS = ['Lantern Keeper', 'Lantern Keeper Season 2', 'Lantern Keeper Season 3'];
/** The longest real line: a three-digit episode count and every one on disk. */
const LONG = ['Long Runner', 'Long Runner Season 2'];
/** One series that already holds two seasons of its own: never a season set. */
const ORDINARY = 'Two Seasons, One Series';
/**
 * Two anime of one season with the same title, from the same source, and a
 * newcomer that could be the second season of either: MIGHT BE SEASON 2 has
 * two shows to offer, one after the other.
 */
const TWIN = 'Ember Gate';
const TWIN_NEW = 'Ember Gate Season 2';
/** An anime of one season and its newcomer: ADD AS SEASON 2 makes the show. */
const SOLO = ['Quill Harbor', 'Quill Harbor Season 2'];
/**
 * Three seasons in a Work with a member outside them: after their merge the
 * Work holds the show and the outsider, and a season taken out goes back to it.
 */
const WORKED = ['Beacon Row', 'Beacon Row Season 2', 'Beacon Row Season 3'];
const OUTSIDER = 'Beacon Row Shorts';
const WORK = 'Beacon Row, Everything';

test.use({ baseURL: base });

test.beforeAll(async () => {
	test.setTimeout(120_000);
	wipe();
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	seedAnime();
	server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off',
			LIBRARY_ROOT: join(tmpdir(), `tsundoku-e2e-seasons-group-empty-${process.pid}`),
			TSUNDOKU_HOME: join(tmpdir(), `tsundoku-e2e-seasons-group-home-${process.pid}`)
		},
		stdio: 'ignore'
	});
	let up = false;
	for (let i = 0; i < 120 && !up; i++) {
		try {
			up = (await fetch(`${base}/`, { redirect: 'manual' })).status > 0;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	if (!up) throw new Error('the seasons flow preview never answered');
});

test.afterAll(() => {
	server?.kill();
	server = null;
	wipe();
});

/** The seed holds no anime, so the three seasons and the ordinary show are SQL. */
function seedAnime() {
	const db = new Database(dbPath);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	const now = Date.UTC(2026, 10, 9);
	// The source a row names (`engine_sources.name`, the SOURCE row's own write).
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle,
			installed_at, updated_at)
		VALUES ('e2e.aniyomi', 'Aniyomi', 'anime', 1, '1.0', 'aniyomi', 'e2e', ?, ?)`
	).run(now, now);
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url)
		VALUES ('7', 'e2e.aniyomi', 'KICKASSANIME', 'en', 'https://example.test')`
	).run();
	const show = (title: string, key: string, folder: string) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue)
					VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, ?, ?, ?, 1, 200)`
				)
				.run(root, title, key, `https://example.test/${key}`, now, now).lastInsertRowid
		);
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, folder);
		return id;
	};
	const season = (title: string, key: string, folder: string, number: number) => {
		const id = show(title, key, folder);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, ?, 2)`
		).run(id, now, 2022 + number);
		for (const n of [1, 2])
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at)
				VALUES (?, ?, ?, ?, ?, 0, '', ?, 1440, ?, ?, ?, '', ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`${title} ${n}`,
				now,
				// One episode on disk (HERE) and one watched (WATCHED): the board's line.
				n === 1 ? 1 : 0,
				number,
				n,
				`https://example.test/${key}/${n}`,
				n === 1 ? now : null
			);
		return id;
	};
	season(SEASONS[0], 'aniyomi:7:/lantern', 'Anime/Lantern', 1);
	season(SEASONS[1], 'aniyomi:7:/lantern-s2', 'Anime/Lantern S2', 2);
	season(SEASONS[2], 'aniyomi:7:/lantern-s3', 'Anime/Lantern S3', 3);
	season(TWIN, 'aniyomi:7:/ember-a', 'Anime/Ember A', 1);
	season(TWIN, 'aniyomi:7:/ember-b', 'Anime/Ember B', 1);
	season(TWIN_NEW, 'aniyomi:7:/ember-s2', 'Anime/Ember S2', 2);
	season(SOLO[0], 'aniyomi:7:/quill', 'Anime/Quill', 1);
	season(SOLO[1], 'aniyomi:7:/quill-s2', 'Anime/Quill S2', 2);
	const worked = [
		season(WORKED[0], 'aniyomi:7:/beacon', 'Anime/Beacon', 1),
		season(WORKED[1], 'aniyomi:7:/beacon-s2', 'Anime/Beacon S2', 2),
		season(WORKED[2], 'aniyomi:7:/beacon-s3', 'Anime/Beacon S3', 3),
		season(OUTSIDER, 'aniyomi:7:/beacon-shorts', 'Anime/Beacon Shorts', 1)
	];
	const work = Number(
		db
			.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES (?, ?, 'hand')`)
			.run(WORK, now).lastInsertRowid
	);
	worked.forEach((id, i) =>
		db
			.prepare(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)`)
			.run(work, id, i + 1)
	);
	// The longest line a row draws at 360 px: 120 episodes, 120 watched, 120 HERE.
	LONG.forEach((title, i) => {
		const id = show(title, `aniyomi:7:/long-${i + 1}`, `Anime/Long ${i + 1}`);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, 2026, 120)`
		).run(id, now);
		for (let n = 1; n <= (i === 0 ? 120 : 1); n++)
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at)
				VALUES (?, ?, ?, ?, ?, 0, '', 1, 1440, ?, ?, ?, '', ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`${title} ${n}`,
				now,
				i + 1,
				n,
				`https://example.test/long/${i}/${n}`,
				now
			);
	});
	const ordinary = show(ORDINARY, 'aniyomi:7:/two-seasons', 'Anime/Two Seasons');
	for (const [n, s] of [
		[1, 1],
		[2, 1],
		[3, 2],
		[4, 2]
	])
		db.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
				available, duration_s, season, episode_number, source_url, origin_source)
			VALUES (?, ?, ?, ?, ?, 0, '', 0, 1440, ?, ?, ?, '')`
		).run(
			ordinary,
			n,
			`Ep. ${n}`,
			`Ordinary ${n}`,
			now,
			s,
			n,
			`https://example.test/ordinary/${n}`
		);
	db.close();
}

const groupSheet = (page: Page) => page.getByRole('dialog', { name: 'Group into a series' });

/** A series tile by its exact title. */
const tileByTitle = (page: Page, title: string) =>
	page.locator('.grid .tile').filter({
		has: page.locator('.title', {
			hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
		})
	});

/** Selects these titles on the anime shelf, in this order, and opens GROUP. */
async function openGroup(page: Page, titles: string[]) {
	await page.goto('/?shelf=k:anime&sort=title');
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const title of titles) await tileByTitle(page, title).locator('.open').click();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = groupSheet(page);
	await expect(sheet).toBeVisible();
	return sheet;
}

test('GROUP on an anime selection opens on ONE SHOW and merges the seasons', async ({ page }) => {
	const sheet = await openGroup(page, SEASONS);
	// The AS row: ONE SHOW is the default for every anime selection, beside A WORK.
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await expect(sheet.getByRole('radio', { name: /^A WORK/ })).toHaveAttribute(
		'aria-checked',
		'false'
	);
	// The name is the shortest title, and the label says what it is without.
	await expect(sheet.getByRole('textbox', { name: 'Show name' })).toHaveValue('Lantern Keeper');
	await expect(sheet.locator('.sl.name-label')).toContainText('WITHOUT “SEASON 2”');
	// SEASONS' order is the numbering, from 1.
	await expect(sheet.locator('.sl.order-label')).toContainText('SEASONS · 3');
	await expect(sheet.locator('.sl.order-label')).toContainText('THE ORDER IS THE NUMBERING');
	const rows = sheet.locator('.rows.grows .row');
	await expect(rows).toHaveCount(3);
	await expect(rows.nth(0).locator('.num')).toHaveText('S1');
	await expect(rows.nth(1).locator('.num')).toHaveText('S2');
	await expect(rows.nth(2).locator('.num')).toHaveText('S3');
	await expect(rows.nth(0).locator('.a')).toHaveText('Lantern Keeper');
	await expect(rows.nth(1).locator('.a')).toHaveText('Lantern Keeper Season 2');
	// The row's meta line: the source, the episodes, the year, WATCHED in ink
	// and what is on disk. Each fact is the one its own writer keeps (season-facts.ts).
	await expect(rows.nth(0).locator('.b')).toHaveText(
		'KICKASSANIME · 2 EP. · 2023 · 1 WATCHED · 1 HERE'
	);
	await expect(rows.nth(0).locator('.b .ink')).toHaveText('1 WATCHED');
	await expect(rows.nth(1).locator('.b')).toHaveText(
		'KICKASSANIME · 2 EP. · 2024 · 1 WATCHED · 1 HERE'
	);
	// A show has no target yet: the ADD TO A SHOW cell is drawn, and disabled.
	await expect(sheet.getByRole('radio', { name: /ADD TO A SHOW · 0/ })).toBeDisabled();
	const merge = sheet.getByRole('button', { name: /MERGE · 3 SEASONS INTO ONE SERIES/ });
	await expect(merge).toBeVisible();
	await merge.click();

	// The show's own screen, with the band whose UNDO is UNGROUP.
	await page.waitForURL(/\/series\/\d+\?created=3&merge=1/);
	await expect(
		page.locator('.band', { hasText: 'MERGED · 3 SEASONS INTO ONE SERIES' })
	).toBeVisible();
	await expect(page.locator('.band')).toContainText('ONE TILE, ONE CONTINUE');
	// It is a merged show, so FILE offers UNGROUP.
	await expect(page.getByRole('button', { name: 'UNGROUP', exact: true })).toBeVisible();
});

test('an absorbed season’s id is no series while merged, with reveal on as off', async ({
	page
}) => {
	const db = new Database(dbPath, { readonly: true });
	const held = (
		db.prepare(`SELECT id FROM season_reservations WHERE kind = 'series' ORDER BY id`).all() as {
			id: number;
		}[]
	).map((r) => r.id);
	const before = db.prepare(`SELECT * FROM series WHERE id = ?`).get(held[0]);
	db.close();
	expect(held).toHaveLength(2);
	await revealOn(page.context(), base);
	for (const id of held) {
		const res = await page.goto(`/series/${id}`);
		expect(res?.status()).toBe(404);
	}
	// A form posted to it is refused the same way, and writes nothing.
	const hide = await page.request.post(`/series/${held[0]}?/hide`, {
		form: { on: '1' },
		headers: { accept: 'text/html', origin: base },
		maxRedirects: 0
	});
	expect(hide.status()).toBe(404);
	const after = new Database(dbPath, { readonly: true });
	expect(after.prepare(`SELECT * FROM series WHERE id = ?`).get(held[0])).toEqual(before);
	after.close();
});

test('UNDO puts the three seasons back under their own tiles', async ({ page }) => {
	const db = new Database(dbPath, { readonly: true });
	const showId = (db.prepare(`SELECT series_id AS id FROM season_merges`).get() as { id: number })
		.id;
	db.close();
	// The redirect's own URL, reached by a reload: the band is the press's answer
	// and it rides in the URL, not in a form that is gone.
	await page.goto(`/series/${showId}?created=3&merge=1`);
	const band = page.locator('.band', { hasText: 'MERGED · 3 SEASONS INTO ONE SERIES' });
	await expect(band).toBeVisible();
	await band.getByRole('button', { name: 'UNDO' }).click();
	await page.waitForURL(/\/\?sort=added$/);
	// Every series is back, its own title and its own tile.
	for (const title of SEASONS) await expect(tileByTitle(page, title)).toHaveCount(1);
	// And the show's screen is gone: no merged show is left to UNGROUP.
	const after = new Database(dbPath, { readonly: true });
	expect((after.prepare(`SELECT COUNT(*) AS n FROM season_merges`).get() as { n: number }).n).toBe(
		0
	);
	// The three seasons, the ordinary show, the long pair the 360 px case uses,
	// and MIGHT BE SEASON 2's two worlds (the twins and their newcomer, the solo pair), and the
	// three seasons in a Work with their outsider.
	expect(
		(after.prepare(`SELECT COUNT(*) AS n FROM series WHERE kind = 'anime'`).get() as { n: number })
			.n
	).toBe(3 + 1 + LONG.length + 3 + SOLO.length + WORKED.length + 1);
	const first = (
		after.prepare(`SELECT id FROM series WHERE title = ?`).get(SEASONS[0]) as { id: number }
	).id;
	const before = after
		.prepare(`SELECT series_id, COUNT(*) AS n FROM entries GROUP BY series_id ORDER BY series_id`)
		.all();
	after.close();

	// The band's form says it is undoing a merge. A second press, or a
	// tab left on the band's URL, reaches the action after the journal is gone;
	// the first season's series still exists, so it must be a no-op redirect,
	// never the books' take-out that would break the anime into doujin singles.
	for (let i = 0; i < 2; i++) {
		const again = await page.request.post(`/series/${first}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
		expect(again.status()).toBe(303);
	}
	// And a POST that does not say it is a show is refused: this is no book.
	const refused = await page.request.post(`/series/${first}?/ungroup`, {
		form: { other: '1' },
		headers: { accept: 'text/html', origin: base },
		maxRedirects: 0
	});
	expect(refused.status()).toBe(400);

	// The stale band's URL after an undo draws no band at all, including the
	// books' `SERIES CREATED` band, whose UNDO the server refuses, and
	// the series keeps every episode it had.
	await page.goto(`/series/${first}?created=3&merge=1`);
	await expect(page.locator('.band')).toHaveCount(0);
	await expect(page.getByText('SERIES CREATED')).toHaveCount(0);
	const unchanged = new Database(dbPath, { readonly: true });
	expect(
		unchanged
			.prepare(`SELECT series_id, COUNT(*) AS n FROM entries GROUP BY series_id ORDER BY series_id`)
			.all()
	).toEqual(before);
	expect(unchanged.prepare(`SELECT kind FROM series WHERE id = ?`).get(first)).toEqual({
		kind: 'anime'
	});
	unchanged.close();
});

test('an ordinary anime with seasons never offers UNGROUP', async ({ page }) => {
	await page.goto('/?shelf=k:anime&sort=title');
	await tileByTitle(page, ORDINARY).click();
	await page.waitForURL(/\/series\/\d+/);
	await expect(page.getByRole('button', { name: 'UNGROUP', exact: true })).toHaveCount(0);
});

test('the server refuses a show from a selection that is not all anime', async ({ page }) => {
	await page.goto('/');
	const db = new Database(dbPath, { readonly: true });
	const manga = (
		db.prepare(`SELECT id FROM series WHERE kind = 'manga' ORDER BY id LIMIT 1`).get() as {
			id: number;
		}
	).id;
	const anime = (
		db.prepare(`SELECT id FROM series WHERE title = ?`).get(SEASONS[0]) as {
			id: number;
		}
	).id;
	db.close();
	const answer = await page.evaluate(
		async ({ animeId, mangaId }) => {
			const form = new FormData();
			form.set('answer', 'show');
			form.set('name', 'Not A Show');
			form.append('series', String(animeId));
			form.append('series', String(mangaId));
			const res = await fetch('/?/group', {
				method: 'POST',
				body: form,
				headers: { 'x-sveltekit-action': 'true' }
			});
			return { status: res.status, body: (await res.json()) as unknown };
		},
		{ animeId: anime, mangaId: manga }
	);
	// A SvelteKit action answers 200 even when it fails (doc/WORKS.md, W6's
	// DOWNLOAD FIRST 10): the answer's own `type` is what says the show was refused.
	expect(answer.status).toBe(200);
	const body = answer.body as { type: string; data: unknown };
	expect(body.type).toBe('failure');
	expect(JSON.stringify(body.data)).toContain('ONLY ANIME');
});

test('ONE SHOW is offered only for what can be merged', async ({ page }) => {
	const db = new Database(dbPath);
	const now = Date.UTC(2026, 10, 9);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	const add = (title: string) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue)
					VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, '', ?, ?, 1, 200)`
				)
				.run(root, title, `aniyomi:7:/${title.toLowerCase()}`, now, now).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
				available, duration_s, season, episode_number, source_url, origin_source)
			VALUES (?, 1, 'Ep. 1', ?, ?, 0, '', 0, 1440, 1, 1, ?, '')`
		).run(id, title, now, `https://example.test/${title}`);
		return id;
	};
	const alpha = add('Alpha');
	const beta = add('Beta');
	const gamma = add('Gamma');
	const delta = add('Delta');
	const work = (name: string, ids: number[]) => {
		const id = Number(
			db
				.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES (?, ?, 'hand')`)
				.run(name, now).lastInsertRowid
		);
		ids.forEach((seriesId, i) =>
			db
				.prepare(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)`)
				.run(id, seriesId, i + 1)
		);
	};
	work('Run One', [alpha, beta]);
	work('Run Two', [gamma, delta]);
	db.close();
	// Reveal so a hidden tile can be ticked, as the library's own selection does.
	await revealOn(page.context(), base);

	const tick = async (title: string) => {
		const hit = page
			.locator('.hits .hit:not(.work)')
			.filter({ has: page.locator('.title', { hasText: new RegExp(`^${title}$`) }) });
		await expect(hit).toHaveCount(1);
		await hit.click();
	};
	const open = async (first: string, second: string) => {
		await page.goto(`/search?q=${encodeURIComponent(first)}`);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await tick(first);
		await page.getByRole('searchbox', { name: 'Search' }).fill(second);
		await tick(second);
		await page.getByRole('button', { name: 'GROUP', exact: true }).click();
		const sheet = page.getByRole('dialog', { name: 'Group into a series' });
		await expect(sheet).toBeVisible();
		return sheet;
	};

	// Two seasons of one Work: ONE SHOW is the default.
	let sheet = await open('Alpha', 'Beta');
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();

	// Two Works: a show is one series, so it cannot join both. No ONE SHOW.
	sheet = await open('Alpha', 'Gamma');
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveCount(0);
	await expect(sheet.getByRole('radio', { name: /^A WORK/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();

	// Mixed hidden and visible: `alike` would refuse the merge, so the answer is
	// withheld rather than offered and refused after MERGE.
	const hide = new Database(dbPath);
	hide.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(beta);
	hide.close();
	sheet = await open('Alpha', 'Beta');
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveCount(0);
	await expect(sheet.getByRole('radio', { name: /^A WORK/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
});

/**
 * A show already merged cannot be merged again (`mergeSeasons` refuses "is
 * already part of a merged show"), so a selection holding one is not offered
 * ONE SHOW: the show facts every page reads carry `merged`, written here by
 * the real MERGE. Before, the sheet offered it and the server refused after
 * MERGE was pressed.
 */
const SIGMAS = ['Sigma One', 'Sigma Two', 'Sigma Three'];
test('a selection holding a merged show is not offered ONE SHOW', async ({ page }) => {
	const db = new Database(dbPath);
	// Older than every other anime here: the later cases page the anime shelf
	// by date added and expect their own seasons to be the newest.
	const now = Date.UTC(2020, 0, 1);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	const idOf = (title: string) =>
		(db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number } | undefined)
			?.id;
	if (idOf(SIGMAS[0]) === undefined)
		SIGMAS.forEach((title, i) => {
			const at = now + i * 1000;
			const id = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
							source_url, added_at, indexed_at, in_library, hue)
						VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, ?, ?, ?, 1, 200)`
					)
					.run(
						root,
						title,
						`aniyomi:7:/sigma-${i + 1}`,
						`https://example.test/sigma-${i + 1}`,
						at,
						at
					).lastInsertRowid
			);
			db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, title);
			db.prepare(
				`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
				VALUES (?, 1, 1, 'list', ?, 2027, 1)`
			).run(id, at);
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source)
				VALUES (?, 1, 'Ep. 1', ?, ?, 0, '', 0, 1440, 1, 1, ?, '')`
			).run(id, `${title} 1`, at, `https://example.test/sigma-${i + 1}/1`);
		});
	const show = idOf(SIGMAS[0])!;
	const merged = () =>
		db.prepare(`SELECT 1 FROM series_season_facts WHERE series_id = ?`).get(show) !== undefined;

	// Before any merge, the first and the third make a show: ONE SHOW is offered.
	if (!merged()) {
		let sheet = await openGroup(page, [SIGMAS[0], SIGMAS[2]]);
		await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		await sheet.getByRole('button', { name: 'CANCEL' }).click();
		// The real writer: the first two merged into one show, named after the first.
		sheet = await openGroup(page, [SIGMAS[0], SIGMAS[1]]);
		await sheet.getByRole('textbox', { name: 'Show name' }).fill(SIGMAS[0]);
		await sheet.getByRole('button', { name: /MERGE · 2 SEASONS INTO ONE SERIES/ }).click();
		await page.waitForURL(/\/series\/\d+\?created=2&merge=1/);
	}
	expect(merged()).toBe(true);
	db.close();

	// What every later page and the by-id read ask says so too.
	const asked = await page.request.post('/series/facts', { data: { ids: [show] } });
	expect(((await asked.json()) as Record<string, { merged: boolean }>)[String(show)].merged).toBe(
		true
	);

	// The library: the merged show and another season. A WORK, not ONE SHOW.
	let sheet = await openGroup(page, [SIGMAS[0], SIGMAS[2]]);
	await expect(sheet.locator('.rows.grows .row')).toHaveCount(2);
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveCount(0);
	await expect(sheet.getByRole('radio', { name: /^A WORK/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();

	// The search's load answers the same.
	await page.goto(`/search?q=${encodeURIComponent('Sigma')}`);
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const title of [SIGMAS[0], SIGMAS[2]]) {
		const hit = page
			.locator('.hits .hit:not(.work)')
			.filter({ has: page.locator('.title', { hasText: new RegExp(`^${title}$`) }) });
		await expect(hit).toHaveCount(1);
		await hit.click();
	}
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	sheet = groupSheet(page);
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveCount(0);
	await expect(sheet.getByRole('radio', { name: /^A WORK/ })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

/**
 * A season the load's first page did not draw: `groupFacts` answers
 * only the tiles the load sent, and GROUP's sheet can hold a season from a page
 * after it. The page reads those rows' facts through `/series/facts` (the same
 * ask a by-id selection makes), so both rows draw `<SOURCE> · … · HERE` rather
 * than the library's `ANIME · … WATCHED` line.
 */
test('a season selected past the first page draws the same show line', async ({ page }) => {
	const db = new Database(dbPath);
	const now = Date.UTC(2026, 10, 9);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	// Three series of their own, newest last: with the grid's page at 2 the first
	// page is the two newest, and the third is drawn only by the page after it.
	const add = (title: string, key: string, addedAt: number) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue)
					VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, ?, ?, ?, 1, 200)`
				)
				.run(root, title, key, `https://example.test/${key}`, addedAt, addedAt).lastInsertRowid
		);
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, title);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, 2027, 2)`
		).run(id, addedAt);
		for (const n of [1, 2])
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at)
				VALUES (?, ?, ?, ?, ?, 0, '', ?, 1440, 1, ?, ?, '', ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`${title} ${n}`,
				addedAt,
				n === 1 ? 1 : 0,
				n,
				`https://example.test/${key}/${n}`,
				n === 1 ? addedAt : null
			);
		return id;
	};
	// Seeded once per run: a repeat of this case (the world is shared) finds them
	// already there, and must not add a second set of the same titles.
	if (!db.prepare(`SELECT 1 FROM series WHERE title = 'Zeta One'`).get()) {
		add('Zeta One', 'aniyomi:7:/zeta-1', now + 1000);
		add('Zeta Two', 'aniyomi:7:/zeta-2', now + 2000);
		add('Zeta Three', 'aniyomi:7:/zeta-3', now + 3000);
	}
	db.close();
	// Only the end-to-end tests set the grid's page size (library/paging.ts).
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	await page.goto('/?shelf=k:anime&sort=added');
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	// One on the load's own first page.
	await tileByTitle(page, 'Zeta Three').locator('.open').click();
	// The rest of the grid, asked for as its end comes near: scroll to the end
	// until the oldest is drawn, and let the page read its show facts (the same
	// POST a by-id selection makes) before the sheet takes its rows.
	const past = tileByTitle(page, 'Zeta One');
	await page.evaluate(() => scrollTo({ top: document.body.scrollHeight }));
	await expect(past).toHaveCount(1);
	await past.locator('.open').click();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = groupSheet(page);
	await expect(sheet).toBeVisible();
	const rowOf = (title: string) =>
		sheet
			.locator('.rows.grows .row')
			.filter({ has: page.locator('.a', { hasText: new RegExp(`^${title}$`) }) });
	// The first page's row and the page after it draw the same line.
	await expect(rowOf('Zeta Three').locator('.b')).toHaveText(
		'KICKASSANIME · 2 EP. · 2027 · 1 WATCHED · 1 HERE'
	);
	await expect(rowOf('Zeta One').locator('.b')).toHaveText(
		'KICKASSANIME · 2 EP. · 2027 · 1 WATCHED · 1 HERE'
	);
	await expect(rowOf('Zeta One').locator('.b .ink')).toHaveText('1 WATCHED');
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

/**
 * The longest real line, at the phone's 360 px: a source name the
 * length of KICKASSANIME, a three-digit episode count, and every episode
 * watched and on disk. The board truncates (`.t .b`'s `nowrap` + ellipsis) and
 * so does the sheet: the check reads a Range's rects, which a wrap would show
 * as more than one.
 */
test.describe('the row’s meta line at 360 px', () => {
	test.use({ viewport: { width: 360, height: 800 } });

	test('the longest real line stays one line, cut with the board’s ellipsis', async ({ page }) => {
		const sheet = await openGroup(page, LONG);
		const row = sheet.locator('.rows.grows .row').first();
		const line = row.locator('.b');
		await expect(line).toHaveText('KICKASSANIME · 120 EP. · 2026 · 120 WATCHED · 120 HERE');
		const measured = await line.evaluate((el) => {
			const range = document.createRange();
			range.selectNodeContents(el);
			// One rect per fragment (a dot, a word, WATCHED's ink span), so the lines
			// are the distinct tops: a wrap is a second top, not a second rect.
			const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
			const width = range.getBoundingClientRect().width;
			const cs = getComputedStyle(el);
			return { lines, width, box: el.clientWidth, whiteSpace: cs.whiteSpace };
		});
		expect(measured.lines, 'one line, not a wrap').toBe(1);
		expect(measured.whiteSpace).toBe('nowrap');
		expect(measured.width, 'the longest line does not fit at 360 px').toBeGreaterThan(measured.box);
		await expect(row.locator('.a')).toHaveCSS('text-overflow', 'ellipsis');
		const height = await row.evaluate((el) => Math.round(el.getBoundingClientRect().height));
		expect(height, 'the row does not grow').toBe(64);
	});
});

/**
 * GROUP opened before a page's show facts have answered: the sheet
 * takes its rows once, on open (`GroupSheet`'s reset), so a row whose
 * `/series/facts` ask is still out would keep the library's `ANIME · … WATCHED`
 * line for the whole sheet. The page's `fill` waits for those asks, bounded, and
 * an ask that answers after the list changed is dropped rather than drawn.
 */
const TAUS = ['Tau One', 'Tau Two', 'Tau Three'];

/** Three seasons of their own, newest last, so the grid's first page of 2 holds the newest. */
function seedTaus() {
	const db = new Database(dbPath);
	const now = Date.UTC(2026, 10, 10);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	if (db.prepare(`SELECT 1 FROM series WHERE title = ?`).get(TAUS[0])) {
		db.close();
		return;
	}
	TAUS.forEach((title, i) => {
		const at = now + (i + 1) * 1000;
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue)
					VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, ?, ?, ?, 1, 200)`
				)
				.run(root, title, `aniyomi:7:/tau-${i + 1}`, `https://example.test/tau-${i + 1}`, at, at)
				.lastInsertRowid
		);
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(id, title);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, 2027, 2)`
		).run(id, at);
		for (const n of [1, 2])
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at)
				VALUES (?, ?, ?, ?, ?, 0, '', ?, 1440, 1, ?, ?, '', ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`${title} ${n}`,
				at,
				n === 1 ? 1 : 0,
				n,
				`https://example.test/tau-${i + 1}/${n}`,
				n === 1 ? at : null
			);
	});
	db.close();
}

/**
 * Hold the page's `/series/facts` asks, make them fail, or leave them hanging,
 * so a row's show line is late (or never comes) exactly when the sheet opens.
 * A wrapped `fetch` in the page, not a Playwright route: a pending route holds
 * `page.goto` itself, and what the app must see is only a fetch that has not
 * answered. `asked` counts the asks the page has really made; `release` lets
 * them all through, as a slow answer would.
 */
async function factsUnderControl(page: Page, answer: 'hold' | 'fail' | 'never') {
	await page.addInitScript((mode) => {
		const w = window as unknown as { __facts: { asked: number; release: () => void } };
		const waiting: Array<() => void> = [];
		w.__facts = {
			asked: 0,
			release: () => {
				for (const go of waiting.splice(0)) go();
			}
		};
		const real = window.fetch.bind(window);
		window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/series/facts')) return real(input, init);
			w.__facts.asked += 1;
			if (mode === 'fail') return Promise.resolve(new Response('no', { status: 500 }));
			if (mode === 'never') return new Promise<Response>(() => {});
			return new Promise<Response>((resolve, reject) => {
				waiting.push(() => void real(input, init).then(resolve, reject));
			});
		};
	}, answer);
	return {
		asked: () =>
			page.evaluate(() => (window as unknown as { __facts: { asked: number } }).__facts.asked),
		release: () =>
			page.evaluate(() =>
				(window as unknown as { __facts: { release: () => void } }).__facts.release()
			)
	};
}

/** The grid's second page ticked: the newest from the tree, the oldest from the page after it. */
async function tickPastTheFirstPage(page: Page) {
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await tileByTitle(page, TAUS[2]).locator('.open').click();
	const past = tileByTitle(page, TAUS[0]);
	await page.evaluate(() => scrollTo({ top: document.body.scrollHeight }));
	await expect(past).toHaveCount(1);
	await past.locator('.open').click();
}

const rowIn = (page: Page, sheet: ReturnType<typeof groupSheet>, title: string) =>
	sheet
		.locator('.rows.grows .row')
		.filter({ has: page.locator('.a', { hasText: new RegExp(`^${title}$`) }) });

test('GROUP waits for a page’s show facts, however late they answer', async ({ page }) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const facts = await factsUnderControl(page, 'hold');
	await page.goto('/?shelf=k:anime&sort=added');
	// The page's ask for the pages after the first is out, and held.
	await expect.poll(() => facts.asked(), 'the page asked for the show line').toBeGreaterThan(0);
	await tickPastTheFirstPage(page);
	await expect.poll(() => facts.asked()).toBeGreaterThan(0);
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	// The sheet's rows are taken once, on open: it waits for the line rather
	// than drawing the library's and never updating it.
	await expect(groupSheet(page)).toHaveCount(0);
	await facts.release();
	const sheet = groupSheet(page);
	await expect(sheet).toBeVisible();
	for (const title of [TAUS[0], TAUS[2]])
		await expect(rowIn(page, sheet, title).locator('.b')).toHaveText(
			'KICKASSANIME · 2 EP. · 2027 · 1 WATCHED · 1 HERE'
		);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

test('a show-facts ask that answers after the list changed is not drawn', async ({ page }) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const facts = await factsUnderControl(page, 'hold');
	{
		await page.goto('/?shelf=k:anime&sort=added');
		await expect.poll(() => facts.asked()).toBeGreaterThan(0);
		await tickPastTheFirstPage(page);
		await expect.poll(() => facts.asked()).toBeGreaterThan(0);
		// Another kind is another list: the page bumps its generation, so an
		// answer for the old one is not drawn on the new one's selection. (The
		// SORT cell is the library bar's, which SELECT's bar covers.)
		await page.locator('.kinds .kc', { hasText: 'Manga' }).click();
		await expect(page).toHaveURL(/kind=manga/);
		await page.evaluate(() => scrollTo({ top: 0 }));
		await facts.release();
		await expect(page.getByRole('button', { name: 'GROUP', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'GROUP', exact: true }).click();
		const sheet = groupSheet(page);
		await expect(sheet).toBeVisible();
		// The selection outlives the sort, and its row keeps the line it was
		// drawn with: the late answer belongs to the list that is gone.
		await expect(rowIn(page, sheet, TAUS[0]).locator('.b')).toHaveText('ANIME · 2 EP · 1 WATCHED');
		await sheet.getByRole('button', { name: 'CANCEL' }).click();
	}
});

test('a show-facts ask that fails: GROUP still opens, with the line the row has', async ({
	page
}) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	await factsUnderControl(page, 'fail');
	{
		await page.goto('/?shelf=k:anime&sort=added');
		await tickPastTheFirstPage(page);
		await page.getByRole('button', { name: 'GROUP', exact: true }).click();
		const sheet = groupSheet(page);
		await expect(sheet).toBeVisible();
		await expect(rowIn(page, sheet, TAUS[0]).locator('.b')).toHaveText('ANIME · 2 EP · 1 WATCHED');
		await expect(rowIn(page, sheet, TAUS[2]).locator('.b')).toHaveText(
			'KICKASSANIME · 2 EP. · 2027 · 1 WATCHED · 1 HERE'
		);
		await sheet.getByRole('button', { name: 'CANCEL' }).click();
	}
});

test('a show-facts ask that never answers: GROUP opens anyway, after its wait', async ({
	page
}) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	await factsUnderControl(page, 'never');
	{
		await page.goto('/?shelf=k:anime&sort=added');
		await tickPastTheFirstPage(page);
		await page.getByRole('button', { name: 'GROUP', exact: true }).click();
		const sheet = groupSheet(page);
		// The wait is bounded (3 s): a read that never answers must not hold the
		// sheet shut, the rule DELETE's own held read follows.
		await expect(sheet).toBeVisible({ timeout: 10_000 });
		await expect(rowIn(page, sheet, TAUS[0]).locator('.b')).toHaveText('ANIME · 2 EP · 1 WATCHED');
		await sheet.getByRole('button', { name: 'CANCEL' }).click();
	}
});

/**
 * A refill (a write's re-read of the pages after the first) bumps the page's
 * generation, which drops any show-facts answer still out for the rows it
 * drew. When the re-read itself fails, the page keeps those rows as drawn, so
 * it must ask their show facts again: otherwise a kept season draws the
 * library's line in GROUP's rows until the next refill.
 */
test('a refill whose re-read fails asks the kept rows’ show facts again', async ({ page }) => {
	seedTaus();
	const db = new Database(dbPath, { readonly: true });
	const kept = (db.prepare(`SELECT id FROM series WHERE title = ?`).get(TAUS[0]) as { id: number })
		.id;
	db.close();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	await page.goto('/?shelf=k:anime&sort=added');
	const past = tileByTitle(page, TAUS[0]);
	await page.evaluate(() => scrollTo({ top: document.body.scrollHeight }));
	await expect(past).toHaveCount(1);
	// The page after the first is drawn, and its own show-facts ask has answered.
	await expect
		.poll(() =>
			page.evaluate(() => performance.getEntriesByName(location.origin + '/series/facts').length)
		)
		.toBeGreaterThan(0);
	await page.evaluate(() => scrollTo({ top: 0 }));
	// From here, every read of a page after the first fails: the refill's too.
	let refills = 0;
	const isPage = (u: URL) =>
		u.pathname === '/api/library' && Number(u.searchParams.get('offset')) > 0;
	await page.route(isPage, (route) => {
		refills++;
		return route.fulfill({ status: 500, json: { error: 'down' } });
	});
	const asked: string[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && new URL(r.url()).pathname === '/series/facts')
			asked.push(r.postData() ?? '');
	});
	// A write re-reads the list: FAV on the first page's tile.
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await tileByTitle(page, TAUS[2]).locator('.open').click();
	await page.getByRole('toolbar').getByRole('button', { name: 'FAV', exact: true }).click();
	await expect.poll(() => refills, 'the refill asked, and failed').toBeGreaterThan(0);
	// The row it kept is still drawn, and its show facts are asked for again.
	await expect(past).toHaveCount(1);
	await expect
		.poll(() => asked.some((body) => (JSON.parse(body) as { ids: number[] }).ids.includes(kept)))
		.toBe(true);
	await page.unroute(isPage);
	await page.getByRole('button', { name: 'Stop selecting' }).click();
});

/**
 * The page's `/series/facts` asks, answered at the ask and delivered only when
 * told. `factsUnderControl` above defers the fetch itself, so a held
 * answer it releases is the world at release time; this one sends the request
 * at the ask, so a held answer is the world then and can be stale. `log` names
 * each ask and delivery, in order, so a case can prove which landed first.
 */
async function factsHeld(page: Page) {
	await page.addInitScript(() => {
		type Held = { n: number; deliver: () => void };
		const w = window as unknown as {
			__facts: { log: string[]; held: Held[]; release: () => void };
		};
		let n = 0;
		const held: Held[] = [];
		const log: string[] = [];
		w.__facts = {
			log,
			held,
			release: () => {
				for (const h of held.splice(0)) {
					log.push(`deliver ${h.n}`);
					h.deliver();
				}
			}
		};
		const real = window.fetch.bind(window);
		window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/series/facts')) return real(input, init);
			const id = ++n;
			log.push(`ask ${id} ${typeof init?.body === 'string' ? init.body : ''}`);
			const answered = real(input, init);
			return new Promise<Response>((resolve, reject) => {
				held.push({ n: id, deliver: () => void answered.then(resolve, reject) });
			});
		};
	});
	return {
		log: () =>
			page.evaluate(() => (window as unknown as { __facts: { log: string[] } }).__facts.log),
		asked: () =>
			page.evaluate(
				() =>
					(window as unknown as { __facts: { log: string[] } }).__facts.log.filter((l) =>
						l.startsWith('ask')
					).length
			),
		release: () =>
			page.evaluate(() =>
				(window as unknown as { __facts: { release: () => void } }).__facts.release()
			)
	};
}

/**
 * The show facts a page asked for before the list changed are dropped, not
 * drawn on the new list. This is the `generation` guard's only
 * observable decision: the answer is not wrong about the series, but it was
 * asked for a list that is gone, so a value it names (HERE) can be older than
 * the world it would be drawn beside. That the row then keeps the library's
 * line is the guard working, not a want.
 *
 * The order the guard *cannot* decide is a stale answer arriving after a fresh
 * one: `noteShowFacts` chains every ask on `showFactsOut`, so a later ask is
 * not even sent until the earlier answer is delivered (measured: the log is
 * `ask 1` while A is held, then `deliver 1`, then `ask 2`). And the obvious
 * count to compare, WATCHED, is the card's `readCount`, not a
 * `/series/facts` value: the facts carry SOURCE, YEAR and HERE. So a stale
 * answer can only be shown as a stale HERE.
 */
test('a show-facts answer asked for the old list is dropped after the filter changes', async ({
	page
}) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const facts = await factsHeld(page);
	await page.goto('/?shelf=k:anime&sort=added');
	// A: the page's first ask, for the second page (Tau One and Two Seasons).
	await expect.poll(() => facts.asked(), 'the page asked for the show line').toBeGreaterThan(0);
	await tickPastTheFirstPage(page);
	// The world A describes changes: Tau One's second episode is on disk now, so
	// a fresh ask would say 2 HERE.
	const db = new Database(dbPath);
	const tau = db.prepare(`SELECT id FROM series WHERE title = ?`).get(TAUS[0]) as { id: number };
	db.prepare(`UPDATE entries SET available = 1 WHERE series_id = ? AND position = 2`).run(tau.id);
	db.close();
	// The list changes, and comes back, and the selection survives it. A later
	// ask (B) is sent only behind A -- the chain, not this case's own order --
	// and is left unanswered, so A is the only answer the map could take.
	await page.locator('.kinds .kc', { hasText: 'Manga' }).click();
	await expect(page).toHaveURL(/kind=manga/);
	await page.locator('.kinds .kc', { hasText: 'Anime' }).click();
	await expect(page).toHaveURL(/kind=anime/);
	// A answers now, with the old world.
	await facts.release();
	await expect
		.poll(() => facts.asked(), 'a later ask is sent only after A is delivered')
		.toBeGreaterThan(1);
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = groupSheet(page);
	await expect(sheet).toBeVisible({ timeout: 10_000 });
	// Dropped: the row keeps the library's line, never A's stale 1 HERE.
	await expect(rowIn(page, sheet, TAUS[0]).locator('.b')).toHaveText('ANIME · 2 EP · 1 WATCHED');
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

/**
 * The page's `/series/facts` asks, where the **first** one is stalled on the
 * wire and every later one is not. `signal`'s
 * abort rejects the held promise, the way a real stalled request bounded by its
 * own caller ends, so only a caller that bounds its read can settle the chain.
 * `bodies` keeps each ask's body, so a case can prove which series a later ask
 * was for.
 */
async function factsFirstHangs(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as { __facts: { asked: number; bodies: string[] } };
		w.__facts = { asked: 0, bodies: [] };
		let first = true;
		const real = window.fetch.bind(window);
		window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/series/facts')) return real(input, init);
			w.__facts.asked += 1;
			w.__facts.bodies.push(typeof init?.body === 'string' ? init.body : '');
			if (!first) return real(input, init);
			first = false;
			return new Promise<Response>((_resolve, reject) => {
				const stop = () => reject(new DOMException('aborted', 'AbortError'));
				if (init?.signal?.aborted) {
					stop();
					return;
				}
				init?.signal?.addEventListener('abort', stop);
			});
		};
	});
	return {
		asked: () =>
			page.evaluate(() => (window as unknown as { __facts: { asked: number } }).__facts.asked),
		bodies: () =>
			page.evaluate(() => (window as unknown as { __facts: { bodies: string[] } }).__facts.bodies)
	};
}

/**
 * A `/series/facts` ask that never answers must not wedge the chain of asks
 * behind it. The page's asks are one chain, so a first ask that never
 * settles would queue every later one behind it for the life of the page: a
 * page loaded afterwards would never get its show line, and every sheet would
 * wait out its 3 s on a chain that would not move.
 */
test('a show-facts ask that never answers does not hold the one behind it', async ({ page }) => {
	seedTaus();
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const facts = await factsFirstHangs(page);
	await page.goto('/?shelf=k:anime&sort=added');

	// 1. A season past the first page, and its ask: the first one, stalled.
	// GROUP opens -- after its wait, since nothing has answered.
	await tickPastTheFirstPage(page);
	await expect.poll(() => facts.asked(), 'the first ask is out').toBe(1);
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	let sheet = groupSheet(page);
	await expect(sheet).toBeVisible({ timeout: 10_000 });
	await sheet.getByRole('button', { name: 'CANCEL' }).click();

	// 2. The list changes and comes back, so its second page is asked for again.
	await page.locator('.kinds .kc', { hasText: 'Manga' }).click();
	await expect(page).toHaveURL(/kind=manga/);
	await page.locator('.kinds .kc', { hasText: 'Anime' }).click();
	await expect(page).toHaveURL(/kind=anime/);
	await page.evaluate(() => scrollTo({ top: document.body.scrollHeight }));

	// 3. A later ask is sent, past the stalled one, and it names Tau One: the
	// row it is for draws the show line rather than the library's.
	const db = new Database(dbPath, { readonly: true });
	const tau = db.prepare(`SELECT id FROM series WHERE title = ?`).get(TAUS[0]) as { id: number };
	db.close();
	await expect
		.poll(() => facts.asked(), {
			message: 'a later ask is sent past a hung one',
			timeout: 10_000
		})
		.toBeGreaterThan(1);
	await expect
		.poll(async () => (await facts.bodies()).some((b) => b.includes(String(tau.id))), {
			message: 'a later ask is for Tau One'
		})
		.toBe(true);

	// 4. A second sheet opens at once: the stalled ask settled on its own bound,
	// the ask behind it answered, and nothing a sheet needs is out.
	const again = Date.now();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	sheet = groupSheet(page);
	await expect(sheet).toBeVisible({ timeout: 10_000 });
	const waited = Date.now() - again;
	await expect(rowIn(page, sheet, TAUS[0]).locator('.b')).toHaveText(/^KICKASSANIME · .* HERE$/);
	expect(waited, 'a second sheet does not wait again').toBeLessThan(2500);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

/**
 * The other half of the same fix: a selection nothing a `/series/facts`
 * read could describe -- a manga is not a show (`kindFacts`' medium) -- must not
 * wait on the chain at all. Every ask here hangs, and the sheet still opens at
 * once instead of on the 3 s bound.
 */
test('a sheet on a selection no show line could describe does not wait for one', async ({
	page
}) => {
	await page.context().addCookies([{ name: 'tsundoku_grid_page', value: '2', url: base }]);
	const facts = await factsUnderControl(page, 'never');
	await page.goto('/');
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	await page.locator('.kinds .kc', { hasText: 'Manga' }).click();
	await expect(page).toHaveURL(/kind=manga/);
	await page.locator('.grid .tile .open').first().click();
	// The page after the first is asked for, and its ask hangs: the chain is out.
	await page.evaluate(() => scrollTo({ top: document.body.scrollHeight }));
	await expect.poll(() => facts.asked(), 'an ask is out').toBeGreaterThan(0);
	const at = Date.now();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = groupSheet(page);
	await expect(sheet).toBeVisible({ timeout: 10_000 });
	const waited = Date.now() - at;
	expect(waited, 'a sheet with no show rows opens at once').toBeLessThan(2500);
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
});

/**
 * ADD TO A SHOW (doc/WORKS.md, "Adding a season to a show"): with a merged
 * show in the library, ONE SHOW's INTO offers it, the pick folds to it with
 * CHANGE, the show's seasons keep their numbers above the newcomers, and the
 * foot names the show. The append lands on the show with a band whose UNDO
 * takes out only what came in. It leaves the world as it found it: its merge
 * is undone, and the fourth season it adds by SQL is deleted. The show an
 * earlier case leaves merged stays, and is offered beside this one.
 */
test('ADD TO A SHOW appends the next seasons last, and its UNDO takes out only those', async ({
	page
}) => {
	const merging = await openGroup(page, SEASONS.slice(0, 2));
	await merging.getByRole('button', { name: /MERGE · 2 SEASONS INTO ONE SERIES/ }).click();
	await page.waitForURL(/\/series\/\d+\?created=2&merge=1/);
	const showId = Number(new URL(page.url()).pathname.split('/').pop());

	const fourth = 'Lantern Keeper Season 4';
	const write = new Database(dbPath);
	const root = (
		write.prepare(`SELECT root_id AS id FROM series WHERE id = ?`).get(showId) as {
			id: number;
		}
	).id;
	const now = Date.UTC(2026, 10, 10);
	const fourthId = Number(
		write
			.prepare(
				`INSERT INTO series (root_id, title, kind, status, source, path, origin_key, source_url,
					added_at, indexed_at, in_library, hue)
				VALUES (?, ?, 'anime', 'ongoing', 'Kakkoi', '', 'aniyomi:7:/lantern-s4',
					'https://example.test/lantern-s4', ?, ?, 1, 200)`
			)
			.run(root, fourth, now, now).lastInsertRowid
	);
	write
		.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
				available, duration_s, season, episode_number, source_url, origin_source)
			VALUES (?, 1, 'Ep. 1', ?, ?, 0, '', 0, 1440, 4, 1, 'https://example.test/lantern-s4/1', '')`
		)
		.run(fourthId, `${fourth} 1`, now);
	write.close();

	try {
		const sheet = await openGroup(page, [SEASONS[2], fourth]);
		await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		// N counts the merged shows this selection could join. An earlier case
		// leaves its own show merged, so in this file's run there is more than
		// the one made here; this show, the closest title, comes first.
		const read = new Database(dbPath, { readonly: true });
		const thirdId = (
			read.prepare(`SELECT id FROM series WHERE title = ?`).get(SEASONS[2]) as { id: number }
		).id;
		read.close();
		const joinable = (await (
			await page.request.post(`/series/${thirdId}/shows`, { data: { ids: [fourthId] } })
		).json()) as { id: number }[];
		expect(joinable[0].id).toBe(showId);
		const add = sheet.getByRole('radio', {
			name: new RegExp(`ADD TO A SHOW · ${joinable.length}`)
		});
		await expect(add).toBeEnabled();
		await add.click();
		// The pick folds to the picked show, with CHANGE to open the list again.
		const picked = sheet.locator('.ex.picked');
		await expect(picked.locator('.ex-title')).toHaveText('Lantern Keeper');
		await expect(picked).toContainText('2 SEASONS');
		await picked.getByRole('button', { name: 'CHANGE' }).click();
		await expect(sheet.getByRole('radio', { name: /Lantern Keeper/ })).toHaveCount(1);
		await sheet.locator('.ex', { hasText: 'Lantern Keeper' }).click();
		await expect(sheet.locator('.ex.picked')).toBeVisible();

		// The show's seasons keep their numbers, with no ↑ ↓; the newcomers go last.
		await expect(sheet.locator('.sl.order-label')).toContainText('SEASONS · 4');
		await expect(sheet.locator('.sl.order-label')).toContainText('THE NEW ONES GO LAST');
		const rows = sheet.locator('.rows.grows .row');
		await expect(rows).toHaveCount(4);
		await expect(rows.locator('.num')).toHaveText(['S1', 'S2', 'S3', 'S4']);
		await expect(rows.nth(0).locator('.b')).toHaveText('IN THE SHOW');
		await expect(rows.nth(0).getByRole('button', { name: /^Move / })).toHaveCount(0);
		await expect(rows.nth(2).locator('.a')).toHaveText(SEASONS[2]);
		await expect(rows.nth(3).locator('.a')).toHaveText(fourth);
		await expect(sheet.locator('.keeps')).toContainText('SEASONS 3 – 4');
		await expect(sheet.locator('.keeps')).toContainText('ITS RATING AND FAV STAY');
		// The foot names the show in full.
		const go = sheet.getByRole('button', { name: /ADD · 2 SEASONS TO LANTERN KEEPER/ });
		await go.click();

		await page.waitForURL(new RegExp(`/series/${showId}\\?created=2&append=\\d+`));
		const band = page.locator('.band', { hasText: 'ADDED · 2 SEASONS · S3, S4' });
		await expect(band).toBeVisible();
		const merged = new Database(dbPath, { readonly: true });
		expect(
			merged
				.prepare(
					`SELECT season, source_title FROM series_season_facts WHERE series_id = ? ORDER BY season`
				)
				.all(showId)
		).toEqual([
			{ season: 1, source_title: SEASONS[0] },
			{ season: 2, source_title: SEASONS[1] },
			{ season: 3, source_title: SEASONS[2] },
			{ season: 4, source_title: fourth }
		]);
		merged.close();

		await band.getByRole('button', { name: 'UNDO' }).click();
		await page.waitForURL(new RegExp(`/series/${showId}$`));
		await expect(page.locator('.band', { hasText: 'ADDED ·' })).toHaveCount(0);
		const undone = new Database(dbPath, { readonly: true });
		// The show is the merge's two seasons again; the two came back as series.
		expect(
			undone
				.prepare(`SELECT season FROM series_season_facts WHERE series_id = ? ORDER BY season`)
				.all(showId)
		).toEqual([{ season: 1 }, { season: 2 }]);
		expect(
			undone
				.prepare(
					`SELECT title FROM series WHERE title IN (?, ?) AND reserve_at IS NULL ORDER BY title`
				)
				.all(SEASONS[2], fourth)
		).toEqual([{ title: SEASONS[2] }, { title: fourth }]);
		undone.close();
		// The band's URL after the undo draws no band, and a second UNDO is refused.
		const again = await page.request.post(`/series/${showId}?/undoAppend`, {
			form: { at: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
		expect(again.status()).toBe(400);
	} finally {
		await page.request.post(`/series/${showId}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
		const clean = new Database(dbPath);
		clean.prepare(`DELETE FROM series WHERE id = ?`).run(fourthId);
		clean.close();
	}
	const after = new Database(dbPath, { readonly: true });
	expect(
		after.prepare(`SELECT 1 FROM season_merges WHERE series_id = ?`).get(showId)
	).toBeUndefined();
	after.close();
});

/**
 * SEASONS · EDIT's ✕ and UNGROUP (doc/WORKS.md, "SEASONS · EDIT"): a season
 * taken out is a series of its own again, the band's UNDO puts it back under
 * the number it had, and the sheet's UNGROUP ends the show, landing on what
 * was S1. It ends where it began: the three seasons as three series.
 */
test('SEASONS · EDIT takes one season out, UNDO puts it back as S2, and UNGROUP splits all', async ({
	page
}) => {
	// An ordinary anime with seasons of its own is no merged show: no SEASONS · EDIT.
	const db0 = new Database(dbPath, { readonly: true });
	const ordinary = (
		db0.prepare(`SELECT id FROM series WHERE title = ?`).get(ORDINARY) as { id: number }
	).id;
	db0.close();
	await page.goto(`/series/${ordinary}`);
	await expect(page.getByRole('button', { name: 'SEASONS · EDIT' })).toHaveCount(0);

	const merging = await openGroup(page, SEASONS);
	await merging.getByRole('button', { name: /MERGE · 3 SEASONS INTO ONE SERIES/ }).click();
	await page.waitForURL(/\/series\/\d+\?created=3&merge=1/);
	const showId = Number(new URL(page.url()).pathname.split('/').pop());
	const seasonsOfShow = () => {
		const db = new Database(dbPath, { readonly: true });
		const rows = db
			.prepare(
				`SELECT source_title AS t FROM series_season_facts WHERE series_id = ? ORDER BY season`
			)
			.all(showId) as { t: string }[];
		db.close();
		return rows.map((r) => r.t);
	};
	try {
		await page.goto(`/series/${showId}`);
		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		const sheet = page.getByRole('dialog', { name: 'Edit seasons' });
		await expect(sheet).toBeVisible();
		const rows = sheet.locator('.rows .row');
		await expect(rows.locator('.num')).toHaveText(['S1', 'S2', 'S3']);
		await expect(rows.locator('.a')).toHaveText(SEASONS);
		await expect(rows.nth(0).locator('.b')).toHaveText('2 EP. · 1 WATCHED');
		await sheet.getByRole('button', { name: `Take ${SEASONS[1]} out` }).click();

		await page.waitForURL(new RegExp(`/series/${showId}\\?out=\\d+&from=2`));
		const band = page.locator('.band', { hasText: 'S2 TAKEN OUT' });
		await expect(band).toBeVisible();
		expect(seasonsOfShow()).toEqual([SEASONS[0], SEASONS[2]]);
		// A series of its own again, in the library.
		const db = new Database(dbPath, { readonly: true });
		expect(
			db.prepare(`SELECT in_library, reserve_at FROM series WHERE title = ?`).get(SEASONS[1])
		).toEqual({ in_library: 1, reserve_at: null });
		db.close();

		await band.getByRole('button', { name: 'UNDO' }).click();
		await page.waitForURL(new RegExp(`/series/${showId}$`));
		expect(seasonsOfShow()).toEqual(SEASONS);
		await expect(page.locator('.band', { hasText: 'TAKEN OUT' })).toHaveCount(0);

		// Two seasons are one show or none: the sheet offers ✕ from three only.
		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		await expect(sheet.getByRole('button', { name: /^Take .* out$/ })).toHaveCount(3);
		await sheet.getByRole('button', { name: /UNGROUP · 3 SERIES/ }).click();
		// The sheet's UNGROUP lands on what was S1, with its band (FILE's lands on the library).
		await page.waitForURL(new RegExp(`/series/${showId}\\?ungrouped=`));
		await expect(page.locator('.band', { hasText: 'UNGROUPED · 3 SERIES' })).toBeVisible();
		await page.goto('/?sort=added');
		for (const title of SEASONS) await expect(tileByTitle(page, title)).toHaveCount(1);
	} finally {
		await page.request.post(`/series/${showId}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
	}
	const after = new Database(dbPath, { readonly: true });
	expect(
		after.prepare(`SELECT 1 FROM season_merges WHERE series_id = ?`).get(showId)
	).toBeUndefined();
	after.close();
});

test('✕ on a season of a show in a Work, then UNDO: S3 again, and UNGROUP gives the Work back whole', async ({
	page
}) => {
	const read = <T>(sql: string, ...args: unknown[]) => {
		const db = new Database(dbPath, { readonly: true });
		try {
			return db.prepare(sql).all(...args) as T[];
		} finally {
			db.close();
		}
	};
	const workId = read<{ id: number }>(`SELECT id FROM works WHERE name = ?`, WORK)[0].id;
	// The library draws the Work as one tile, so its seasons are merged through
	// GROUP's own action, as the sheet posts it.
	const ids = WORKED.map(
		(title) => read<{ id: number }>(`SELECT id FROM series WHERE title = ?`, title)[0].id
	);
	await page.goto('/?shelf=k:anime&sort=title');
	const merged = await page.evaluate(async (seriesIds) => {
		const form = new FormData();
		form.set('answer', 'show');
		form.set('name', 'Beacon Row');
		for (const id of seriesIds) form.append('series', String(id));
		const res = await fetch('/?/group', {
			method: 'POST',
			body: form,
			headers: { 'x-sveltekit-action': 'true' }
		});
		return (await res.json()) as { type: string; location?: string };
	}, ids);
	expect(merged.type).toBe('redirect');
	const showId = Number(new URL(merged.location!, base).pathname.split('/').pop());
	expect(showId).toBe(ids[0]);
	const members = () =>
		read<{ title: string }>(
			`SELECT s.title FROM work_series ws JOIN series s ON s.id = ws.series_id
			WHERE ws.work_id = ? ORDER BY ws.position`,
			workId
		).map((r) => r.title);
	const seasonsOfShow = () =>
		read<{ t: string }>(
			`SELECT source_title AS t FROM series_season_facts WHERE series_id = ? ORDER BY season`,
			showId
		).map((r) => r.t);
	try {
		// The merge leaves the Work the show and its outside member.
		expect(members()).toEqual([WORKED[0], OUTSIDER]);
		await page.goto(`/series/${showId}`);
		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		const sheet = page.getByRole('dialog', { name: 'Edit seasons' });
		await sheet.getByRole('button', { name: `Take ${WORKED[2]} out` }).click();
		await page.waitForURL(new RegExp(`/series/${showId}\\?out=\\d+&from=3`));
		const band = page.locator('.band', { hasText: 'S3 TAKEN OUT' });
		await expect(band).toBeVisible();
		// The season taken out is the Work's again, as it was before the merge.
		expect(members()).toContain(WORKED[2]);

		// The band's UNDO puts it back as S3, out of the Work again.
		await band.getByRole('button', { name: 'UNDO' }).click();
		await page.waitForURL(new RegExp(`/series/${showId}$`));
		await expect(page.locator('.band', { hasText: 'TAKEN OUT' })).toHaveCount(0);
		expect(seasonsOfShow()).toEqual(WORKED);
		expect(members()).toEqual([WORKED[0], OUTSIDER]);

		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		await expect(sheet.locator('.rows .row .num')).toHaveText(['S1', 'S2', 'S3']);
		await sheet.getByRole('button', { name: /UNGROUP · 3 SERIES/ }).click();
		await page.waitForURL(new RegExp(`/series/${showId}\\?ungrouped=`));
		// The Work whole again: every season and the outsider, each where it was.
		await page.goto(`/work/${workId}`);
		const parts = page.locator('.run .part');
		await expect(parts).toHaveCount(4);
		for (const [i, title] of [...WORKED, OUTSIDER].entries())
			await expect(parts.nth(i)).toContainText(title);
	} finally {
		await page.request.post(`/series/${showId}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
	}
});

/**
 * MIGHT BE SEASON N OF <SHOW> (doc/WORKS.md, "A season added later"): a
 * newcomer from a merged show's source, titled as its next season, is offered
 * under ADDED TO THE LIBRARY. ADD AS SEASON N is ADD TO A SHOW with the
 * newcomer ticked and last; NOT THIS never asks again, and its UNDO does.
 */
test.describe('MIGHT BE SEASON N OF <SHOW>', () => {
	let showId = 0;
	let newcomerId = 0;

	test.beforeEach(async ({ page }) => {
		const merging = await openGroup(page, SEASONS.slice(0, 2));
		await merging.getByRole('button', { name: /MERGE · 2 SEASONS INTO ONE SERIES/ }).click();
		await page.waitForURL(/\/series\/\d+\?created=2&merge=1/);
		showId = Number(new URL(page.url()).pathname.split('/').pop());
		const db = new Database(dbPath, { readonly: true });
		newcomerId = (
			db.prepare(`SELECT id FROM series WHERE title = ?`).get(SEASONS[2]) as { id: number }
		).id;
		db.close();
	});

	test.afterEach(async ({ page }) => {
		await page.request.post(`/series/${showId}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
		const db = new Database(dbPath);
		db.prepare(`DELETE FROM tmdb_offers_declined WHERE offer LIKE 'show:%'`).run();
		db.close();
	});

	/** The panel is drawn twice, one of them hidden by the layout: the shown one. */
	const offerBand = (page: Page) => page.locator('section.season-offer:visible');

	test('the offer sits under ADDED TO THE LIBRARY, and ADD AS SEASON 3 adds it last', async ({
		page
	}) => {
		// `added` is ADD's own mark (a source's `<id>~<path>`): the band shows.
		await page.goto(`/series/${newcomerId}?added=7~e2e-lantern-s3`);
		const added = page.locator('.band', { hasText: 'ADDED TO THE LIBRARY' });
		await expect(added).toBeVisible();
		const offer = offerBand(page);
		await expect(offer).toContainText('MIGHT BE SEASON 3 OF LANTERN KEEPER');
		await expect(offer.locator('.offer-why')).toHaveText(
			'SAME SOURCE · THE SAME TITLE WITH “SEASON 3” · THAT SHOW HAS 2 SEASONS, 4 EPISODES'
		);
		const above = (await added.boundingBox())!;
		const below = (await offer.boundingBox())!;
		expect(below.y).toBeGreaterThan(above.y);

		await offer.getByRole('button', { name: 'ADD AS SEASON 3' }).click();
		const sheet = groupSheet(page);
		await expect(sheet).toBeVisible();
		await expect(sheet).toContainText('ADD AS A SEASON · FROM MIGHT BE SEASON 3');
		await expect(sheet.locator('.ex.picked .ex-title')).toHaveText('Lantern Keeper');
		await expect(sheet.locator('.sl.order-label')).toContainText('THE NEWCOMER GOES LAST');
		const rows = sheet.locator('.rows.grows .row');
		await expect(rows.locator('.num')).toHaveText(['S1', 'S2', 'S3']);
		// The newcomer is the board's `.gr.new`, ticked, and last.
		const fresh = sheet.locator('.row.gr.new');
		await expect(fresh).toHaveCount(1);
		await expect(rows.last()).toHaveClass(/\bnew\b/);
		await expect(fresh.locator('.a')).toHaveText(SEASONS[2]);
		await expect(fresh.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
		await expect(sheet.locator('.keeps')).toContainText('THE SEASON FOLLOW FOLLOWS');
		await sheet.getByRole('button', { name: /ADD · SEASON 3 TO LANTERN KEEPER/ }).click();

		await page.waitForURL(new RegExp(`/series/${showId}\\?created=1&append=\\d+`));
		await expect(page.locator('.band', { hasText: 'ADDED · 1 SEASON · S3' })).toBeVisible();
		const db = new Database(dbPath, { readonly: true });
		// S3 is last, and FOLLOW asks the last season's source entry: the newcomer's.
		expect(
			db
				.prepare(
					`SELECT season, source_title, origin_key FROM series_season_facts
					WHERE series_id = ? ORDER BY season DESC LIMIT 1`
				)
				.get(showId)
		).toEqual({ season: 3, source_title: SEASONS[2], origin_key: 'aniyomi:7:/lantern-s3' });
		db.close();
	});

	test('NOT THIS never asks again, and its UNDO asks once more', async ({ page }) => {
		await page.goto(`/series/${newcomerId}`);
		const offer = offerBand(page);
		await expect(offer).toBeVisible();
		await offer.getByRole('button', { name: 'NOT THIS' }).click();
		const band = page.locator('.band:visible', { hasText: 'NOT THIS · WON’T ASK AGAIN' });
		await expect(band).toBeVisible();
		await expect(offer).toHaveCount(0);
		const declined = () => {
			const db = new Database(dbPath, { readonly: true });
			const rows = db
				.prepare(`SELECT offer FROM tmdb_offers_declined WHERE series_id = ?`)
				.all(newcomerId);
			db.close();
			return rows;
		};
		expect(declined()).toEqual([{ offer: 'show:aniyomi:7:/lantern' }]);

		// UNDO asks again, in place.
		await band.getByRole('button', { name: 'UNDO' }).click();
		await expect(offer).toBeVisible();
		await expect(band).toHaveCount(0);
		expect(declined()).toEqual([]);

		// And NOT THIS is for good: a fresh visit draws no offer.
		await offer.getByRole('button', { name: 'NOT THIS' }).click();
		await expect(band).toBeVisible();
		await page.goto(`/series/${newcomerId}`);
		// The page is drawn on the server: what loaded is what it offers.
		await expect(page.getByRole('button', { name: 'SEASONS · EDIT' })).toHaveCount(0);
		await expect(offerBand(page)).toHaveCount(0);
		expect(declined()).toEqual([{ offer: 'show:aniyomi:7:/lantern' }]);
	});
});

test.describe('MIGHT BE SEASON 2 of an anime on its own', () => {
	const idsOf = (title: string) => {
		const db = new Database(dbPath, { readonly: true });
		const ids = (
			db.prepare(`SELECT id FROM series WHERE title = ? ORDER BY id`).all(title) as {
				id: number;
			}[]
		).map((r) => r.id);
		db.close();
		return ids;
	};
	const declined = (id: number) => {
		const db = new Database(dbPath, { readonly: true });
		const rows = db
			.prepare(`SELECT offer FROM tmdb_offers_declined WHERE series_id = ? ORDER BY offer`)
			.all(id);
		db.close();
		return rows;
	};
	const offerBand = (page: Page) => page.locator('section.season-offer:visible');

	test.afterEach(() => {
		const db = new Database(dbPath);
		db.prepare(`DELETE FROM tmdb_offers_declined WHERE offer LIKE 'show:%'`).run();
		db.close();
	});

	test('NOT THIS with a second show to offer: its band and UNDO stay, beside the next offer', async ({
		page
	}) => {
		const [newcomer] = idsOf(TWIN_NEW);
		expect(idsOf(TWIN)).toHaveLength(2);
		await page.goto(`/series/${newcomer}`);
		const offer = offerBand(page);
		await expect(offer).toContainText('MIGHT BE SEASON 2 OF EMBER GATE');
		await offer.getByRole('button', { name: 'NOT THIS' }).click();
		// The first show (made first) is declined, and the other is offered now.
		await expect.poll(() => declined(newcomer)).toEqual([{ offer: 'show:aniyomi:7:/ember-a' }]);
		const band = page.locator('.band:visible', { hasText: 'NOT THIS · WON’T ASK AGAIN' });
		await expect(band).toBeVisible();
		await expect(offer).toContainText('MIGHT BE SEASON 2 OF EMBER GATE');
		// The band speaks of the answer just given, so it comes first.
		expect((await band.boundingBox())!.y).toBeLessThan((await offer.boundingBox())!.y);

		// Its UNDO is reachable, and takes back that NOT THIS alone.
		await band.getByRole('button', { name: 'UNDO' }).click();
		await expect(band).toHaveCount(0);
		await expect.poll(() => declined(newcomer)).toEqual([]);
		await expect(offer).toContainText('MIGHT BE SEASON 2 OF EMBER GATE');

		// NOT THIS twice: both shows declined, no offer left, the band still there.
		await offer.getByRole('button', { name: 'NOT THIS' }).click();
		await expect(band).toBeVisible();
		await expect.poll(() => declined(newcomer)).toHaveLength(1);
		await offer.getByRole('button', { name: 'NOT THIS' }).click();
		await expect
			.poll(() => declined(newcomer))
			.toEqual([{ offer: 'show:aniyomi:7:/ember-a' }, { offer: 'show:aniyomi:7:/ember-b' }]);
		await expect(offer).toHaveCount(0);
		await expect(band).toBeVisible();
	});

	test('ADD AS SEASON 2 opens ONE SHOW · NEW SERIES with both, and makes a show of two', async ({
		page
	}) => {
		const [first] = idsOf(SOLO[0]);
		const [newcomer] = idsOf(SOLO[1]);
		await page.goto(`/series/${newcomer}`);
		const offer = offerBand(page);
		await expect(offer).toContainText('MIGHT BE SEASON 2 OF QUILL HARBOR');
		await expect(offer.locator('.offer-why')).toHaveText(
			'SAME SOURCE · THE SAME TITLE WITH “SEASON 2” · THAT SERIES HAS 1 SEASON, 2 EPISODES'
		);
		await offer.getByRole('button', { name: 'ADD AS SEASON 2' }).click();
		const sheet = groupSheet(page);
		await expect(sheet).toBeVisible();
		await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		await expect(sheet.getByRole('radio', { name: 'NEW SERIES' })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		const rows = sheet.locator('.rows.grows .row');
		await expect(rows.locator('.num')).toHaveText(['S1', 'S2']);
		await expect(rows.locator('.a')).toHaveText(SOLO);
		await expect(rows.last()).toHaveClass(/\bnew\b/);

		// The sheet posts the library's GROUP, from the series screen.
		const posted = page.waitForRequest(
			(r) =>
				r.method() === 'POST' && new URL(r.url()).pathname === '/' && r.url().includes('/group')
		);
		await sheet.getByRole('button', { name: /MERGE · 2 SEASONS INTO ONE SERIES/ }).click();
		await posted;
		await page.waitForURL(new RegExp(`/series/${first}\\?created=2&merge=1`));
		await expect(page.locator('.names .count').first()).toContainText('2 SEASONS');
		const db = new Database(dbPath, { readonly: true });
		expect(
			db
				.prepare(
					`SELECT season, source_title AS title FROM series_season_facts WHERE series_id = ? ORDER BY season`
				)
				.all(first)
		).toEqual([
			{ season: 1, title: SOLO[0] },
			{ season: 2, title: SOLO[1] }
		]);
		db.close();

		await page.request.post(`/series/${first}?/ungroup`, {
			form: { show: '1' },
			headers: { accept: 'text/html', origin: base },
			maxRedirects: 0
		});
		expect(idsOf(SOLO[1])).toEqual([newcomer]);
	});
});
