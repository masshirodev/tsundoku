import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttp, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { freePort, SCHEMA } from './helpers/tag-world';

/**
 * The focus mark on BROWSE's catalog tiles with the remote (doc/BROWSE.md,
 * doc/FOCUS.md, "The mark"), at 960×540 with no pointer. The
 * mark is read off the page: the focused tile's cover carries the ring, and
 * every side and corner of that ring is on the focused tile, with no
 * neighbour or bar drawn over it. It also walks the ways back a tag opens:
 * the catalog's ← and the preview's ← each land on the screen they name, never
 * on the tag search they share a path with, and the tile the reader left comes
 * back with a plain navigation. On a world of its own, because the catalog
 * needs a grid with neighbours on all sides and a LATEST tab, which the tag
 * world (one result, no LATEST) cannot give, and the browse world's engine is
 * steered by the `browse` project running beside this one.
 */

const SOURCE = { id: '500', name: 'Mark Source' };
/** A second source with filters, so its catalog draws FILTER beside the tabs. */
const FILTERED = { id: '501', name: 'Filter Source' };

type World = {
	base: string;
	/** A new server on the same port: what it kept of the source's answers is gone. */
	restartPreview: () => Promise<void>;
	stop: () => Promise<void>;
};
let world: World;

function seed(dbPath: string): void {
	rmSync(dbPath, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	try {
		// Each source its own extension: two in one would carry their language in their names.
		const extension = db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES (?, ?, 'manga', 1, '1', '1', ?, 0, 0, '')`
		);
		const source = db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://mark.example')`
		);
		for (const [pkg, s] of [
			['e2e.mark', SOURCE],
			['e2e.filter', FILTERED]
		] as const) {
			extension.run(pkg, s.name, pkg.padEnd(64, '0'));
			source.run(s.id, pkg, s.name);
		}
	} finally {
		db.close();
	}
}

/** A page of a list, as a source answers: enough tiles for a row below a row. */
/**
 * The page-list calls the fake source is asked for, so a way back can say it
 * asked for none of what was drawn. Reset before the return.
 */
let asks: string[] = [];

/** How long POPULAR's answer is held, for a source slower than the way back's wait. */
let holdPopularMs = 0;
/** Whether LATEST lists POPULAR's mangas (one `result-…` id on both lists). */
let latestAsPopular = false;
/**
 * Whether POPULAR's answer has moved on by a page: a new page 2 says there is
 * more, and page 3 holds what page 2 held (the same mangas, so the same ids).
 */
let popularMovedOn = false;

const page14 = (prefix: string, hasNextPage = false) => ({
	mangas: Array.from({ length: 14 }, (_, i) => ({
		url: `/manga/${prefix}-${i}`,
		title: `${prefix} ${i}`,
		status: 1,
		thumbnail_url: null
	})),
	hasNextPage
});

function startEngine(port: number): Promise<Server> {
	const server = createHttp((req, res) => {
		const json = (v: unknown) =>
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
		if (req.url === '/challenges') return json({ solving: {}, solved: {} });
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as {
				method: string;
				sourceId?: string;
				page?: number;
				mangaData?: { url: string };
			};
			const url = b.mangaData?.url ?? '';
			if (/^get(Popular|Latest|Search)Manga$/.test(b.method))
				asks.push(`${b.method}:${b.page ?? 1}`);
			switch (b.method) {
				case 'filterSchemaManga':
					return json(b.sourceId === FILTERED.id ? SCHEMA : []);
				case 'supportLatestManga':
					return json(true);
				case 'getPopularManga': {
					// Two pages, so a place deep in the list is a real one.
					const n = b.page ?? 1;
					const answer =
						n === 1
							? page14('Popular', true)
							: popularMovedOn && n === 2
								? page14('Popular new', true)
								: page14('Popular two');
					return void setTimeout(() => json(answer), holdPopularMs);
				}
				case 'getLatestManga':
					return json(latestAsPopular ? page14('Popular') : page14('Latest'));
				case 'getSearchManga':
					return json(page14('Found'));
				case 'getDetailsManga':
					return json({
						url,
						title: 'A Preview',
						description: 'One to come back from.',
						status: 1,
						// A tag to leave the preview by; the search for it is a plain `q=`.
						author: 'Ren Kisaragi'
					});
				case 'getChapterList':
					return json([{ url: `${url}/c1`, name: 'Chapter 1', chapter_number: 1 }]);
				default:
					res.writeHead(404).end('{}');
			}
		});
	});
	return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

async function startWorld(): Promise<World> {
	const work = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-tv-browse-focus-'));
	const dbPath = join(work, 'library.sqlite');
	seed(dbPath);
	const enginePort = await freePort();
	const engine = await startEngine(enginePort);
	const port = await freePort();
	const base = `http://localhost:${port}`;
	// Its own process group, so a restart stops vite and not only npx in front of it.
	const launch = (): ChildProcess =>
		spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				ENGINE_URL: `http://127.0.0.1:${enginePort}`,
				ENGINE_TOKEN: 'e2e-engine-token',
				TSUNDOKU_ANILIST: 'off',
				TSUNDOKU_HOME: join(work, 'home'),
				LIBRARY_ROOT: join(work, 'library'),
				COVER_DIR: join(work, 'covers'),
				ENGINE_STORE: join(work, 'store'),
				BACKUP_DIR: join(work, 'backups')
			},
			stdio: 'ignore',
			detached: true
		});
	const answers = async () => {
		try {
			return (await fetch(base, { redirect: 'manual' })).status > 0;
		} catch {
			return false;
		}
	};
	const waitUp = async () => {
		for (let i = 0; i < 120; i++) {
			if (await answers()) return;
			await new Promise((r) => setTimeout(r, 500));
		}
		throw new Error('the tv-browse-focus preview never answered');
	};
	const kill = async (child: ChildProcess) => {
		if (child.pid) process.kill(-child.pid, 'SIGTERM');
		for (let i = 0; i < 60 && (await answers()); i++) await new Promise((r) => setTimeout(r, 250));
	};
	let preview = launch();
	await waitUp();
	return {
		base,
		restartPreview: async () => {
			await kill(preview);
			preview = launch();
			await waitUp();
		},
		stop: async () => {
			await kill(preview);
			engine.closeAllConnections();
			await new Promise((ok) => engine.close(ok));
			rmSync(work, { recursive: true, force: true });
		}
	};
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
	world = await startWorld();
});
test.afterAll(async () => {
	await world?.stop();
});

const focusedTile = (page: Page) =>
	page.evaluate(() => !!document.activeElement?.closest('.grid a.tile'));

/** The page's address as the click left it, for asserting a destination rather than an href. */
const where = (page: Page) => {
	const u = new URL(page.url());
	return u.pathname + u.search;
};

/** Follow a link the way the remote does: focus it, then Enter. */
async function press(page: Page, link: Locator): Promise<void> {
	await link.focus();
	await page.keyboard.press('Enter');
}

/** Wait for the address a link's click lands on, never the address it names. */
async function expectWhere(page: Page, want: string): Promise<void> {
	await expect.poll(() => where(page)).toBe(want);
}

/** The preview's own ←, never a catalog's ←, and only the one naming `href`. */
const previewBack = (page: Page, href: string) =>
	page.locator('.preview header.bar a.back').and(page.locator(`a[href="${href}"]`));

/**
 * The catalog's ← a tag sent the reader to, naming `href`, once its screen is
 * up. A key comes first: the arrival may still be putting a tile back
 * (`restoreFocus`), and the reader's first key is what ends that, so focussing
 * the ← from script must end it too or the tile takes focus back mid-frame.
 */
async function catalogBack(page: Page, href: string) {
	await page.keyboard.press('ArrowUp');
	const link = page
		.getByRole('link', { name: 'Back to the preview' })
		.and(page.locator(`a[href="${href}"]`));
	await expect(link).toBeVisible();
	return link;
}

/** Down from wherever the pad is to the grid, then in to a tile with neighbours on every side. */
async function padToInnerTile(page: Page): Promise<void> {
	await expect(page.locator('.grid a.tile').first()).toBeVisible();
	for (let i = 0; i < 12 && !(await focusedTile(page)); i++) {
		await page.keyboard.press('ArrowDown');
	}
	expect(await focusedTile(page), 'the pad reached the grid').toBe(true);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	expect(await focusedTile(page), 'the pad stayed on a tile').toBe(true);
}

type Ring = {
	shadow: string;
	covered: string[];
	neighbours: { right: boolean; below: boolean };
};

/**
 * The ink band sits 3 to 7 px off the cover (`--focus-ring`). A point in the
 * middle of it, on each side and at each corner, has to hit the focused tile
 * itself: a neighbour's background or a bar over it would hit that instead.
 */
const readRing = (page: Page) =>
	page.evaluate((): Ring => {
		const tile = document.activeElement as HTMLElement;
		const cover = tile.querySelector('.cover') as HTMLElement;
		const c = cover.getBoundingClientRect();
		const t = tile.getBoundingClientRect();
		const off = 5;
		const points: Record<string, [number, number]> = {
			top: [c.left + c.width / 2, c.top - off],
			right: [c.right + off, c.top + c.height / 2],
			bottom: [c.left + c.width / 2, c.bottom + off],
			left: [c.left - off, c.top + c.height / 2],
			'top-left': [c.left - off, c.top - off],
			'top-right': [c.right + off, c.top - off],
			'bottom-right': [c.right + off, c.bottom + off],
			'bottom-left': [c.left - off, c.bottom + off]
		};
		const covered = Object.entries(points)
			.filter(([, [x, y]]) => {
				const hit = document.elementFromPoint(x, y);
				return !hit || !tile.contains(hit);
			})
			.map(([side]) => side);
		// By rects, not `elementFromPoint`: the row below is usually past a 540 px screen.
		const others = [...document.querySelectorAll('.grid a.tile')]
			.filter((el) => el !== tile)
			.map((el) => el.getBoundingClientRect());
		const across = (r: DOMRect) => r.left < t.right && r.right > t.left;
		const along = (r: DOMRect) => r.top < t.bottom && r.bottom > t.top;
		return {
			shadow: getComputedStyle(cover).boxShadow,
			covered,
			neighbours: {
				right: others.some((r) => along(r) && r.left >= t.right),
				below: others.some((r) => across(r) && r.top >= t.bottom)
			}
		};
	});

/** The mark, read the same way on whichever list is showing. */
async function expectMark(page: Page): Promise<void> {
	const ring = await readRing(page);
	// The token's own shape: 3 px of page, then 4 px of ink.
	expect(ring.shadow, 'the cover wears the focus ring').toMatch(/0px 0px 0px 3px.*0px 0px 0px 7px/);
	expect(ring.covered, 'no side of the ring is covered').toEqual([]);
	expect(ring.neighbours, 'a tile with neighbours, or this proves nothing').toEqual({
		right: true,
		below: true
	});
}

test('POPULAR: the focused tile wears the mark, whole, among its neighbours', async ({ page }) => {
	expect(
		await page.evaluate(() => matchMedia('(pointer: none)').matches),
		'the tv project has no pointer'
	).toBe(true);
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await padToInnerTile(page);
	await expectMark(page);
});

test('LATEST: the same mark', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?tab=latest`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Latest 0');
	await padToInnerTile(page);
	await expectMark(page);
});

test('a search: the same mark', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?q=found`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Found 0');
	await padToInnerTile(page);
	await expectMark(page);
});

test('back from a preview: the same tile holds the mark again', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await padToInnerTile(page);
	const left = await page.evaluate(
		() => (document.activeElement as HTMLElement).querySelector('.t')?.textContent
	);
	expect(left, 'a tile was focused before leaving').toMatch(/^Popular/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await page.goBack();
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
});

test('BACK from a preview, deep in the list: the same tile, and the same scroll', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?pages=2`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await expect.poll(() => page.locator('.grid a.tile').count()).toBe(28);
	// Down into the lower rows, so the place is not the top of the list.
	await padToInnerTile(page);
	for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
	const left = await focusedTitle(page);
	expect(left, 'a tile of the second page was focused before leaving').toMatch(/^Popular two /);
	const y = await page.evaluate(() => Math.round(scrollY));
	expect(y, 'the list is scrolled away from the top').toBeGreaterThan(0);

	asks = [];
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();
	// The remote's BACK (doc/FOCUS.md): a GoBack key through the layer, which
	// leaves the screen when there is nothing open for it to close.
	await page.evaluate(() =>
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
	);
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
	await expect
		.poll(() => page.evaluate(() => Math.round(scrollY)), { timeout: 10_000 })
		.toBeGreaterThanOrEqual(y - 2);
	expect(asks, 'the source was asked nothing it had drawn again').toEqual([]);
});

test('BACK from FILTER’s panel lands on FILTER, not on a tile an earlier preview was left from', async ({
	page
}) => {
	const goBack = () =>
		page.evaluate(() =>
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
		);
	const onFilter = () => page.evaluate(() => !!document.activeElement?.matches('a.filter'));
	await page.goto(`${world.base}/browse/${FILTERED.id}`);
	await expect(page.locator('a.filter')).toBeVisible();
	// A tile, its preview, and BACK: the catalog's URL now remembers that tile.
	await padToInnerTile(page);
	const left = await focusedTitle(page);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();
	await goBack();
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);

	// Up to FILTER, the tabs row's last cell, and OK: its panel is a URL of its own.
	for (let i = 0; i < 8 && !(await onFilter()); i++) {
		await page.keyboard.press((await focusedTile(page)) ? 'ArrowUp' : 'ArrowRight');
	}
	expect(await onFilter(), 'the pad is on FILTER').toBe(true);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/[?&]panel=1/);
	await expect(page.locator('.grid.dim')).toBeVisible();

	// BACK is a step back onto the list's own URL: the pad stays where it was left from.
	await goBack();
	await expect(page).not.toHaveURL(/[?&]panel=1/);
	await expect(page.locator('.grid.dim')).toHaveCount(0);
	await expect.poll(onFilter, 'FILTER, the one it was left from, takes the pad back').toBe(true);
	// And keeps it past the restore's frames: the tile never takes it.
	for (let i = 0; i < 20; i++) {
		const at = await page.evaluate(() =>
			(document.activeElement?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)
		);
		expect(await onFilter(), `on FILTER at frame ${i}, not ${at}`).toBe(true);
		await page.evaluate(() => new Promise(requestAnimationFrame));
	}
	expect(await focusedTile(page), 'no tile holds it').toBe(false);
});

test('an in-library tile: its series’ ← is a way back too, and the tile holds the pad', async ({
	page
}) => {
	const goBack = () =>
		page.evaluate(() =>
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
		);
	// On the second source, a tile no other case opens: ADD, the app's own
	// writer, makes it the library's, and the world (this file's own) keeps it.
	await page.goto(`${world.base}/browse/${FILTERED.id}`);
	await padToInnerTile(page);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	const left = await focusedTitle(page);
	expect(left).toMatch(/^Popular \d+$/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	const add = page.getByRole('button', { name: /ADD TO LIBRARY/ });
	await add.focus();
	await page.keyboard.press('Enter');
	await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/series\/\d+$/);
	await goBack();
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);

	// The tile is the library's now: OK opens the series, the catalog its from=.
	const tile = page.locator('.grid a.tile:focus');
	await expect(tile).toHaveAttribute('href', /^\/series\/\d+\?from=/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/series\/\d+\?from=/);
	// Its ←, the remote's way: one step back in history, so a popstate.
	const back = page.locator('[data-focus-id="series-back"]').first();
	await expect(back).toBeVisible();
	await back.focus();
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
});

test('a way back whose list answers past 3 s, the server keeping nothing, still holds the tile', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await padToInnerTile(page);
	const left = await focusedTitle(page);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();
	// The server keeps a list's answer for 15 minutes, so the way back asks the
	// source only once that has gone: a new server keeps nothing.
	await world.restartPreview();
	holdPopularMs = 4500;
	asks = [];
	try {
		const at = Date.now();
		await page.evaluate(() =>
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
		);
		await page.waitForURL(/\/browse\//);
		await expect(page.locator('.grid a.tile').first(), 'the slow answer drew').toContainText(
			'Popular 0',
			{ timeout: 15_000 }
		);
		await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
		expect(Date.now() - at, 'the tile came after the old 3 s wait').toBeGreaterThan(3000);
		expect(asks, 'the source was asked again, and slowly').toContain('getPopularManga:1');
	} finally {
		holdPopularMs = 0;
	}
	await expectMark(page);
});

test('a second BACK while a way back still waits for its tile ends that wait: the next screen keeps its own', async ({
	page
}) => {
	latestAsPopular = true;
	try {
		await page.goto(`${world.base}/browse/${SOURCE.id}`);
		await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
		const popular = where(page);
		// POPULAR is left from its LATEST tab: that is what its way back puts the pad on.
		await press(page, page.locator('[data-focus-id="catalog-latest"]'));
		await expect.poll(() => where(page)).not.toBe(popular);
		// LATEST lists POPULAR's own mangas here, so its tile's id stands on POPULAR too.
		await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
		const tile = page.locator('.grid a.tile').nth(5);
		const id = await tile.getAttribute('data-focus-id');
		expect(id).toMatch(/^result-/);
		await press(page, tile);
		await page.waitForURL(/\/downloads\/source\//);
		await expect(page.getByText('A Preview').first()).toBeVisible();

		// Back onto LATEST, whose list has moved on meanwhile (a new server keeps
		// nothing, and the source answers its newest): the tile is gone, so its
		// restore waits for it, up to the minute a slow list may take. The catalog
		// draws nothing before its list answers, so a held answer would not leave
		// it waiting; a tile that is not in the answer does.
		latestAsPopular = false;
		await world.restartPreview();
		await page.evaluate(() =>
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
		);
		await page.waitForURL(/tab=latest/);
		await expect(page.locator('.grid a.tile').first()).toContainText('Latest 0');
		await expect(page.locator(`[data-focus-id="${id}"]`)).toHaveCount(0);
		// Every time focus lands on that id from here on: the page's own document
		// outlives the client-side trip, so the count spans the next screen.
		await page.evaluate((id) => {
			const w = window as unknown as { onTile: number };
			w.onTile = 0;
			document.addEventListener('focusin', (e) => {
				if ((e.target as HTMLElement).closest?.(`[data-focus-id="${id}"]`)) w.onTile++;
			});
		}, id!);
		// The TV's BACK again, as MainActivity sends it: tsundokuBack(), no DOM key,
		// and history's own back once nothing on the screen takes it.
		await page.evaluate(() => {
			const back = (window as unknown as { tsundokuBack: () => boolean }).tsundokuBack;
			for (let i = 0; i < 3; i++) if (!back()) return history.back();
		});
		await expectWhere(page, popular);
		await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
		const on = () =>
			page.evaluate(
				() =>
					(document.activeElement as HTMLElement | null)
						?.closest('[data-focus-id]')
						?.getAttribute('data-focus-id') ?? null
			);
		await expect.poll(on).toBe('catalog-latest');
		// Past POPULAR's own hold (180 frames): still on the tab, never LATEST's tile.
		const seen = new Set<string | null>();
		for (const until = Date.now() + 6000; Date.now() < until;) {
			seen.add(await on());
			await page.waitForTimeout(150);
		}
		expect([...seen]).toEqual(['catalog-latest']);
		// Not once on LATEST's tile, which stands on POPULAR too: a restore left over
		// from LATEST, still waiting for it, took it every frame against POPULAR's own.
		expect(
			await page.evaluate(() => (window as unknown as { onTile: number }).onTile),
			'focus never went to the tile LATEST was left from'
		).toBe(0);
	} finally {
		latestAsPopular = false;
	}
});

test('a way back whose tile moved on to the next page holds it once the scroll-on brings that page', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?pages=2`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await expect.poll(() => page.locator('.grid a.tile').count()).toBe(28);
	await padToInnerTile(page);
	for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
	const left = await focusedTitle(page);
	expect(left, 'a tile of the second page was focused before leaving').toMatch(/^Popular two /);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();

	// Back onto a list that has moved on by a page (a new server keeps
	// nothing): page 2 now holds mangas never seen and says there is more, so
	// the tile left is on page 3, which only the scroll-on asks for, by a
	// `goto` with `replaceState` on the same screen. No key is pressed from
	// here on: a key ends the restore by itself.
	await world.restartPreview();
	popularMovedOn = true;
	asks = [];
	try {
		await page.evaluate(() =>
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
		);
		await page.waitForURL(/\/browse\//);
		await expect(page.locator('.grid a.tile').nth(14)).toContainText('Popular new 0');
		await expect.poll(() => asks, { timeout: 15_000 }).toContain('getPopularManga:3');
		await expect.poll(() => new URL(page.url()).searchParams.get('pages')).toBe('3');
		await expect(page.locator('.grid a.tile .t', { hasText: left! })).toHaveCount(1);
		await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
		await expectMark(page);
	} finally {
		// The server keeps what the source answered for fifteen minutes: a new one
		// forgets the moved-on pages, or the next cases' POPULAR runs on to page 3.
		popularMovedOn = false;
		await world.restartPreview();
	}
});

test('a push to another path ends a way back’s restore: the next catalog’s tab of the same id is left alone', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	const popular = where(page);
	// POPULAR left from its LATEST tab: its way back holds the pad on that tab.
	await press(page, page.locator('[data-focus-id="catalog-latest"]'));
	await expect.poll(() => where(page)).not.toBe(popular);
	await expect(page.locator('.grid a.tile').first()).toContainText('Latest 0');
	// Every time focus lands on a LATEST tab from here on: the document outlives
	// the client-side trips, so the count spans the next screen.
	await page.evaluate(() => {
		const w = window as unknown as { onLatest: string[] };
		w.onLatest = [];
		document.addEventListener('focusin', (e) => {
			if ((e.target as HTMLElement).closest?.('[data-focus-id="catalog-latest"]'))
				w.onLatest.push(location.pathname);
		});
	});
	await page.evaluate(() =>
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
	);
	await expectWhere(page, popular);
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { onLatest: string[] }).onLatest))
		.toEqual([`/browse/${SOURCE.id}`]);
	// Inside the restore's hold, the router takes the app to another source's
	// catalog with no key and no pointer (a script's click on a link): that
	// screen draws a LATEST tab of the same id.
	await page.evaluate((href) => {
		const a = Object.assign(document.createElement('a'), { href });
		document.body.append(a);
		a.click();
		a.remove();
	}, `/browse/${FILTERED.id}`);
	// Its short list asks on for its next page at once (`?pages=2`): the path is what counts.
	await expect.poll(() => new URL(page.url()).pathname).toBe(`/browse/${FILTERED.id}`);
	await expect(page.locator(`[data-focus-id="catalog-latest"]`)).toBeVisible();
	// Past the restore's own hold (180 frames): never once on that screen's tab.
	await page.waitForTimeout(4000);
	expect(
		await page.evaluate(() => (window as unknown as { onLatest: string[] }).onLatest),
		'focus went to a LATEST tab only on the screen the restore was for'
	).toEqual([`/browse/${SOURCE.id}`]);
});

test('ADD from a preview: BACK is one press, onto the catalog at its place', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await expect.poll(() => page.locator('.grid a.tile').count()).toBe(28);
	await padToInnerTile(page);
	for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
	const left = await focusedTitle(page);
	expect(left, 'a tile was focused before leaving').toMatch(/^Popular/);
	const y = await page.evaluate(() => Math.round(scrollY));
	expect(y, 'the list is scrolled away from the top').toBeGreaterThan(0);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();

	// + ADD TO LIBRARY, pressed the remote's way: the button focused, then OK.
	const add = page.getByRole('button', { name: /ADD TO LIBRARY/ });
	await add.focus();
	await page.keyboard.press('Enter');
	await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/series\/\d+$/);
	await expect(page.locator('.band', { hasText: 'ADDED TO THE LIBRARY' })).toBeVisible();
	// One press of BACK (the add replaced the preview's entry) lands on the
	// catalog, not on the preview again.
	await page.evaluate(() =>
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
	);
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
	await expect
		.poll(() => page.evaluate(() => Math.round(scrollY)), { timeout: 10_000 })
		.toBeGreaterThanOrEqual(y - 2);

	// The library back as it was: forward to the series, UNDO on its band.
	await page.goForward();
	await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/series\/\d+$/);
	const undo = page
		.locator('.band', { hasText: 'ADDED TO THE LIBRARY' })
		.getByRole('button', { name: 'UNDO' });
	await expect(undo).toBeVisible();
	await undo.click();
	await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/downloads\/source\//);
	await expect(add).toBeVisible();
});

test('back by the preview’s own ←: the same tile holds the mark again', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await padToInnerTile(page);
	const left = await page.evaluate(
		() => (document.activeElement as HTMLElement).querySelector('.t')?.textContent
	);
	expect(left, 'a tile was focused before leaving').toMatch(/^Popular/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await expect(page.getByText('A Preview').first()).toBeVisible();
	const onBack = () => page.evaluate(() => !!document.activeElement?.matches('a.back'));
	for (let i = 0; i < 12 && !(await onBack()); i++) await page.keyboard.press('ArrowUp');
	expect(await onBack(), 'the pad reached the preview’s ←').toBe(true);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/browse\//);
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
});

/** Down from an inner tile to the list's last row, far enough that a return to it scrolls. */
async function padToLowTile(page: Page): Promise<void> {
	await padToInnerTile(page);
	for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
	expect(await focusedTile(page), 'the pad is on a low tile').toBe(true);
}

/** The focused thing's title, before the screen is left by key. */
const focusedTitle = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement).querySelector('.t')?.textContent);

/** The preview's own ←, pressed the way the remote reaches it. */
async function backByPreview(page: Page): Promise<void> {
	await expect(page.getByText('A Preview').first()).toBeVisible();
	const onBack = () => page.evaluate(() => !!document.activeElement?.matches('a.back'));
	for (let i = 0; i < 12 && !(await onBack()); i++) await page.keyboard.press('ArrowUp');
	expect(await onBack(), 'the pad reached the preview’s ←').toBe(true);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/browse\//);
}

/** Two frames, so a restore that would put a tile back has had its moment. */
const twoFrames = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test('a forward arrival with a saved id: no tile is focused, and the list starts at the top', async ({
	page
}) => {
	await page.goto(`${world.base}/browse`);
	const row = page.getByRole('link', { name: new RegExp(SOURCE.name) }).first();
	await expect(row).toBeVisible();
	await press(page, row);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');

	// Down to the last row, so a tile put back would have to scroll the list.
	await padToLowTile(page);
	const left = await focusedTitle(page);
	expect(left, 'a low tile was focused before leaving').toMatch(/^Popular/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await backByPreview(page);
	// The leg that left this list puts the tile back, so an id was saved for it.
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	expect(await page.evaluate(() => scrollY), 'the saved tile pulled the list down').toBeGreaterThan(
		0
	);

	// The catalog’s ← names BROWSE and opens it; the same row, pressed again,
	// is a forward visit, which must start at the top with no tile held. The
	// key first ends the restore that put the tile back, or the tile takes
	// focus from the ← as it is focused from script.
	await page.keyboard.press('ArrowUp');
	const browseBack = page.getByRole('link', { name: 'Back to BROWSE' });
	await expect(browseBack).toBeVisible();
	await press(page, browseBack);
	await expectWhere(page, '/browse');
	await press(page, page.getByRole('link', { name: new RegExp(SOURCE.name) }).first());
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await twoFrames(page);
	expect(await focusedTile(page), 'a forward visit holds no tile').toBe(false);
	expect(await page.evaluate(() => scrollY), 'a forward visit starts at the top').toBe(0);
});

test('a reload with a saved id: no tile is focused, and only the page’s own scroll comes back', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await padToLowTile(page);
	const left = await focusedTitle(page);
	expect(left, 'a low tile was focused before leaving').toMatch(/^Popular/);
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/downloads\/source\//);
	await backByPreview(page);
	// The leg that left this list puts the tile back, so an id was saved for it.
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	expect(await page.evaluate(() => scrollY), 'the saved tile pulled the list down').toBeGreaterThan(
		0
	);

	await page.reload();
	await expect(page.locator('.grid a.tile').first()).toContainText('Popular 0');
	await twoFrames(page);
	// SvelteKit restores a reload's scroll itself (it puts `scrollRestoration`
	// back to `auto` on `beforeunload`, client.js), so the list is not at the
	// top here: what the fix changes is that no tile is put back. Measured with
	// no saved id too, so this place is the page's own: 500 -> 467.
	expect(await focusedTile(page), 'a reload holds no tile').toBe(false);
	expect(
		await page.evaluate(() => scrollY),
		'the reload’s place is the page’s own'
	).toBeGreaterThan(0);
});

test('a tag from a preview: each ← lands on the screen it names, and the list’s tile comes back', async ({
	page
}) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?tab=latest`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Latest 0');
	await padToInnerTile(page);
	const left = await page.evaluate(
		() => (document.activeElement as HTMLElement).querySelector('.t')?.textContent
	);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'A Preview' })).toBeVisible();
	const preview = where(page);
	expect(preview).toContain(`/downloads/source/${SOURCE.id}~`);
	await press(page, page.getByRole('link', { name: 'Ren Kisaragi', exact: true }));
	await expect.poll(() => where(page)).toContain(`/browse/${SOURCE.id}?`);
	expect(new URL(page.url()).searchParams.get('q')).toBe('Ren Kisaragi');
	expect(new URL(page.url()).searchParams.get('from')).toBe(preview);
	// The catalog's ← opens the preview it names, and the preview's ← opens the
	// list: neither matches the tag search by path, so the two cannot loop.
	await press(page, await catalogBack(page, preview));
	await expectWhere(page, preview);
	await press(page, previewBack(page, `/browse/${SOURCE.id}?tab=latest`));
	await expectWhere(page, `/browse/${SOURCE.id}?tab=latest`);
	// The list's own mark still comes back with it: a plain way back has no
	// popstate to restore it, so the catalog restores it on arrival.
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
});

test('two tag round trips: ← walks the tag, its preview, the first tag, its preview, the list', async ({
	page
}) => {
	const list = `/browse/${SOURCE.id}?tab=latest`;
	await page.goto(`${world.base}${list}`);
	await expect(page.locator('.grid a.tile').first()).toContainText('Latest 0');

	// X, from the list; tag A, from X.
	await padToInnerTile(page);
	const left = await page.evaluate(
		() => (document.activeElement as HTMLElement).querySelector('.t')?.textContent
	);
	expect(left, 'a tile was focused before leaving').toMatch(/^Latest \d+$/);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'A Preview' })).toBeVisible();
	const x = where(page);
	await press(page, page.getByRole('link', { name: 'Ren Kisaragi', exact: true }));
	await expect.poll(() => where(page)).toContain(`/browse/${SOURCE.id}?`);
	const a = where(page);
	expect(a).not.toBe(list);

	// Y, from A's grid; tag B, from Y. Different tiles, so a different preview.
	await padToInnerTile(page);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'A Preview' })).toBeVisible();
	const y = where(page);
	expect(y).not.toBe(x);
	await press(page, page.getByRole('link', { name: 'Ren Kisaragi', exact: true }));
	await expect.poll(() => where(page)).toContain(`/browse/${SOURCE.id}?`);
	const b = where(page);
	expect(b).not.toBe(a);

	// B -> Y -> A -> X -> the list, one ← at a time, with no loop.
	await press(page, await catalogBack(page, y));
	await expectWhere(page, y);
	await press(page, previewBack(page, a));
	await expectWhere(page, a);
	await press(page, await catalogBack(page, x));
	await expectWhere(page, x);
	await press(page, previewBack(page, list));
	await expectWhere(page, list);
	// And the tile the walk began from is marked again, three screens later.
	await expect(page.locator('.grid a.tile:focus .t')).toHaveText(left as string);
	await expectMark(page);
});

test('a tag search opened by address, with nothing behind it: ← opens the screen it names', async ({
	page
}) => {
	const from = `/downloads/source/${SOURCE.id}~${Buffer.from('/manga/Popular-2').toString('base64url')}?from=${encodeURIComponent(`/browse/${SOURCE.id}`)}`;
	await page.goto(
		`${world.base}/browse/${SOURCE.id}?q=Ren+Kisaragi&from=${encodeURIComponent(from)}`
	);
	await expect(page.locator('.grid a.tile').first()).toBeVisible();
	await press(page, await catalogBack(page, from));
	await expectWhere(page, from);
});

test('the same after a reload: ← still opens the screen it names', async ({ page }) => {
	const from = `/downloads/source/${SOURCE.id}~${Buffer.from('/manga/Popular-3').toString('base64url')}?from=${encodeURIComponent(`/browse/${SOURCE.id}`)}`;
	await page.goto(
		`${world.base}/browse/${SOURCE.id}?q=Ren+Kisaragi&from=${encodeURIComponent(from)}`
	);
	await page.reload();
	await expect(page.locator('.grid a.tile').first()).toBeVisible();
	await press(page, await catalogBack(page, from));
	await expectWhere(page, from);
});

test('under FILTER’s scrim: the mark is drawn over it', async ({ page }) => {
	await page.goto(`${world.base}/browse/${SOURCE.id}?panel=1`);
	await expect(page.locator('.grid.dim a.tile').first()).toBeVisible();
	await page.locator('.grid a.tile').first().focus();
	// A real key, so the browser counts the focus as `:focus-visible`.
	await page.keyboard.press('ArrowRight');
	expect(await focusedTile(page), 'the pad is on a tile').toBe(true);
	await expectMark(page);
});

test('PIN on BROWSE: a row is two stops, → reaches PIN, OK toggles it (c1142)', async ({
	page
}) => {
	await page.goto(`${world.base}/browse`);
	// The source may be in RECENT too: the row walked is the first one listing it.
	const row = page.locator('.pin-row', { hasText: SOURCE.name }).first();
	await row.locator('a.row').focus();
	// A real key, as the remote sends: → from the row's link is its own PIN cell.
	await page.keyboard.press('ArrowRight');
	await expect(row.getByRole('button', { name: `Pin ${SOURCE.name}` })).toBeFocused();
	await page.keyboard.press('Enter');
	// Pinned: 02 — PINNED leads the sources, and the remote is still on that PIN.
	await expect(page.locator('.label').nth(1)).toContainText('02 — PINNED');
	const pinned = page.getByRole('button', { name: `Pinned ${SOURCE.name}` });
	await expect(pinned.first()).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
		.toBe(`Pinned ${SOURCE.name}`);
	// And OK on PINNED unpins it.
	await pinned.first().focus();
	await page.keyboard.press('Enter');
	await expect(pinned).toHaveCount(0);
	await expect(page.getByText('02 — PINNED')).toHaveCount(0);
});
