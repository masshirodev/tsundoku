import Database from 'better-sqlite3';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { markerPath } from '../src/lib/cache/policy';
import { expect, test } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';

/**
 * PUBLIC SCORE on a library that has scores (doc/FILTERS.md): FILTER offers the
 * row with no filter on, on the tablet's panel and the desktop's, and
 * `?public=80` keeps a series AniList gives 84% and drops one at 72%, on ALL
 * and on CACHED, in a world of its own because the shared one has no score on
 * purpose.
 *
 * A score in the shared world would offer the row in every file's panel and
 * move the PUBLIC SCORE order the files beside this one walk, so this file
 * seeds its own database and serves it from a preview of its own. AniList's
 * score is read off the stored link row whatever the catalogue's setting is
 * (`publicScoreSql`), so no fake catalogue is needed: `TSUNDOKU_ANILIST` is
 * off and the config deletes the TMDB key, so nothing is asked of anyone. Its
 * cases write nothing to the database; CACHED's markers live in the case's
 * own browser context and go in a `finally`.
 */

// One worker for the file: one seed and one preview a run, where a parallel
// file could make two, and memory is this box's budget.
test.describe.configure({ mode: 'default' });

let work = '';
let preview: ChildProcess | null = null;
let BASE = '';
/** The two scored series: visible, in no Work, each with a real first entry. */
let high = { id: 0, entry: 0, title: '' };
let low = { id: 0, entry: 0, title: '' };

// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
test.use({ baseURL: async ({}, use) => use(BASE) });

test.beforeAll(async () => {
	// `startPreview` polls up to 60 s; the seed takes a few more (own-world.ts' budget).
	test.setTimeout(90_000);
	const port = await new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});
	BASE = `http://localhost:${port}`;
	// Under tmpdir(), which in a run is the run's own folder (doc/TESTING.md, "Temporary folders").
	work = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-world-public-score-'));
	mkdirSync(join(work, 'library'));
	const env = {
		...process.env,
		DATABASE_PATH: join(work, 'library.sqlite'),
		TSUNDOKU_HOME: join(work, 'home'),
		LIBRARY_ROOT: join(work, 'library')
	};
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(env.DATABASE_PATH);
	try {
		const [a, b] = db
			.prepare(
				`SELECT s.id AS id, s.title AS title,
					(SELECT e.id FROM entries e WHERE e.series_id = s.id ORDER BY e.position LIMIT 1) AS entry
				FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.hidden = 0 AND r.hidden = 0 AND s.in_library = 1
					AND NOT EXISTS (SELECT 1 FROM work_series ws WHERE ws.series_id = s.id)
					AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id)
				ORDER BY s.id LIMIT 2`
			)
			.all() as { id: number; entry: number; title: string }[];
		high = a;
		low = b;
		// `series_links` is keyed by the series: the seed's one link row is updated, never doubled.
		const score = db.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, linked_at, public_score)
			VALUES (?, ?, 'exact', 1, ?)
			ON CONFLICT(series_id) DO UPDATE SET public_score = excluded.public_score`
		);
		score.run(high.id, 990001, 84);
		score.run(low.id, 990002, 72);
	} finally {
		db.close();
	}
	await startPreview(
		() =>
			(preview = spawnPreview(port, {
				...env,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off'
			})),
		BASE,
		'the public-score world’s preview'
	);
});

test.afterAll(async () => {
	await stopPreview(preview);
	preview = null;
	if (work) rmSync(work, { recursive: true, force: true });
	work = '';
});

// filters-flow's helpers (tests/helpers/ is nobody's to extend).
const filterCell = (page: Page) =>
	page.locator('summary', { hasText: 'FILTER' }).filter({ visible: true });
const panel = (page: Page) =>
	page.getByRole('group', { name: 'Filters' }).filter({ visible: true });
const rowOf = (page: Page, label: string) =>
	panel(page).locator('.row', { has: page.locator('.label', { hasText: label }) });

/** The panel is a <details>: one click opens it, hydrated or not (FilterPanel.svelte). */
async function openFilters(page: Page) {
	await filterCell(page).click();
	await expect(panel(page)).toBeVisible();
}

const tiles = (page: Page) => page.locator('.grid .tile');
const tileOf = (page: Page, title: string) =>
	tiles(page).filter({ has: page.getByText(title, { exact: true }) });

/**
 * The offer: with no filter on, only `scored` (the load's `anyPublicScore`)
 * can draw the row, and ANY is its one choice lit.
 */
async function offered(page: Page) {
	await page.goto('/?shelf=all&sort=title');
	await openFilters(page);
	const row = rowOf(page, 'PUBLIC SCORE');
	await expect(row).toHaveCount(1);
	await expect(row.getByRole('link', { name: 'ANY' })).toHaveAttribute('aria-current', 'true');
	await expect(row.locator('[aria-current]')).toHaveCount(1);
}

test.describe('on the tablet (its FILTER on the tabs)', () => {
	test('the row is offered with no filter on, since a series the viewer can see has a score', async ({
		page
	}) => {
		await offered(page);
	});

	test('ALL: 80+ keeps the series at 84 and drops the one at 72; 70+ keeps both', async ({
		page
	}) => {
		await page.goto('/?shelf=all&sort=title&public=80');
		await expect(tileOf(page, high.title)).toBeVisible();
		await expect(tileOf(page, low.title)).toHaveCount(0);
		await expect(tiles(page)).toHaveCount(1);
		await expect(filterCell(page).locator('.badge')).toHaveText('1');
		await expect(page.getByText('· ANILIST 80%+ · TMDB 8+')).toBeVisible();

		await page.goto('/?shelf=all&sort=title&public=70');
		await expect(tileOf(page, high.title)).toBeVisible();
		await expect(tileOf(page, low.title)).toBeVisible();
		await expect(tiles(page)).toHaveCount(2);
	});

	test('CACHED: the device narrows its own shelf by the load’s scores, the 84 kept and the 72 gone', async ({
		page
	}) => {
		const markers = [markerPath(high.id, high.entry), markerPath(low.id, low.entry)];
		// Cache Storage is per origin: the world's page first, then the markers a
		// chapter's download leaves (src/lib/cache/policy.ts), which are all CACHED reads.
		await page.goto('/?shelf=all&sort=title');
		await page.evaluate(async (paths) => {
			const cache = await caches.open('tsundoku-entries');
			for (const path of paths) await cache.put(path, new Response('1'));
		}, markers);
		try {
			// The control: both, and only they, are on CACHED.
			await page.goto('/?shelf=cached&sort=title');
			await expect(tileOf(page, high.title)).toBeVisible();
			await expect(tileOf(page, low.title)).toBeVisible();
			await expect(tiles(page)).toHaveCount(2);

			await page.goto('/?shelf=cached&sort=title&public=80');
			// The page draws an empty shelf until the device has read its cache, so
			// "the 72 is gone" would pass before the read: see the 84 first, which only
			// the read draws, and only then that the 72 is not there.
			await expect(tileOf(page, high.title)).toBeVisible();
			await expect(tileOf(page, low.title)).toHaveCount(0);
			await expect(tiles(page)).toHaveCount(1);
			await expect(filterCell(page).locator('.badge')).toHaveText('1');
		} finally {
			await page.evaluate(async (paths) => {
				const cache = await caches.open('tsundoku-entries');
				for (const path of paths) await cache.delete(path);
			}, markers);
		}
	});
});

test.describe('on a desktop (its FILTER beside SELECT)', () => {
	// The desktop's panel shows only at a fine pointer and 1024 px or more.
	test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

	test('the row is offered with no filter on there too', async ({ page }) => {
		await offered(page);
	});
});
