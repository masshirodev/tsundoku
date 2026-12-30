import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttp, type Server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { focusedControlNow } from './helpers/focused';

/**
 * MOVE from a remote (doc/MOVE.md). The screens are not built on the focus
 * layer: this pins that a D-pad reaches them, and that BACK
 * climbs the comparison before it leaves the page.
 *
 * It reads and never moves anything -- `tests/browse-move.e2e.ts` owns the move
 * itself, on its own series ("Movenberg Heir"), so this one walks
 * "Lindenborough Heir" to the comparison and stops there. The browse world's
 * server, because the fake engine is what has a candidate to offer.
 *
 * Its last describe needs sources that find nothing and fail, which the
 * browse world has none of, so it brings a world of its own, as
 * `browse-move-pick.e2e.ts` does: a fake engine, a seeded database and a
 * preview of the same build, each on a port the OS hands out.
 */

const BROWSE = `http://localhost:${process.env.PLAYWRIGHT_BROWSE_PORT ?? '4194'}`;
const TITLE = 'Lindenborough Heir';

test.use({ baseURL: BROWSE });

/** The focused control's words (failing on no control) and its class. */
const focused = async (page: import('@playwright/test').Page) => ({
	text: await focusedControlNow(page),
	cls: await page.evaluate(() => document.activeElement?.className ?? '')
});

async function openMove(page: import('@playwright/test').Page): Promise<void> {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: TITLE }).click();
	await page.waitForURL(/\/series\/\d+/);
	// SOURCE is in MORE's panel on a TV: the header's MORE, then OK.
	await page.locator('[data-more]').focus();
	await page.keyboard.press('Enter');
	const more = page.getByRole('dialog', { name: 'MORE', exact: true });
	await expect(more).toBeVisible();
	// The SOURCE row's way out is a ruled cell of the panel, and a stop.
	await more.getByRole('link', { name: 'MOVE →' }).focus();
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/series\/\d+\/move/);
}

test('the SOURCE row opens the move page, and arrows walk its candidates', async ({ page }) => {
	await openMove(page);
	await expect(page.getByText('MOVE TO ANOTHER SOURCE')).toBeVisible();

	// Nothing focused: the first arrow takes the page's top-left, the top bar's ←.
	await page.keyboard.press('ArrowDown');
	expect((await focused(page)).text).toContain('SERIES');
	// ↓ to the search field, ↓ to the candidate the source answered with.
	await page.keyboard.press('ArrowDown');
	expect((await focused(page)).cls).toContain('svelte');
	await page.keyboard.press('ArrowDown');
	expect((await focused(page)).cls).toContain('cand');
});

test('a candidate opens the comparison, and BACK climbs before it leaves', async ({ page }) => {
	await openMove(page);
	const candidate = page.locator('a.cand').first();
	await expect(candidate).toBeVisible();
	await candidate.focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/to=/);

	// The comparison is a screen of ruled blocks: the fold, then the MOVE bar.
	const move = page.getByRole('button', { name: /MOVE TO .+ →/ });
	await expect(move).toBeVisible();
	await move.focus();
	expect((await focused(page)).text).toContain('MOVE TO');

	// The comparison is longer than the screen: reaching the MOVE bar scrolled
	// the page, while the top bar's ← stays on screen above it.
	expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

	// BACK climbs to the top of the screen first (doc/FOCUS.md), the top bar's
	// ← and the page's top, and does not leave the page.
	const at = page.url();
	await page.keyboard.press('Escape');
	expect(page.url()).toBe(at);
	expect(await page.evaluate(() => document.activeElement?.matches('header.bar a.back'))).toBe(
		true
	);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	// At the top there is nothing left for the page to take: the app leaves.
	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
});

/** Whether the focused element matches `selector`. */
const focusedIs = (page: import('@playwright/test').Page, selector: string) =>
	page.evaluate((s) => !!document.activeElement?.matches(s), selector);

/** The comparison of MOVE's first candidate, as a remote opens it. */
async function openComparison(page: import('@playwright/test').Page): Promise<void> {
	await openMove(page);
	const candidate = page.locator('a.cand').first();
	await expect(candidate).toBeVisible();
	await candidate.focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/to=/);
	await expect(page.locator('form.confirm button.go')).toBeVisible();
}

test('↑ back to ← in the bar that stays, on a scrolled comparison: BACK takes the page to its top before it leaves', async ({
	page
}) => {
	await openComparison(page);
	// Down the comparison to its MOVE bar by keys, as a remote walks it: the
	// first ↓ takes the page's start, the top bar's ←, and the rest scroll.
	for (let i = 0; i < 12 && !(await focusedIs(page, 'form.confirm button.go')); i++) {
		await page.keyboard.press('ArrowDown');
	}
	expect(await focusedIs(page, 'form.confirm button.go')).toBe(true);
	// And up to ←, which never left the screen, so the page is not scrolled back for it.
	for (let i = 0; i < 12 && !(await focusedIs(page, 'header.bar a.back')); i++) {
		await page.keyboard.press('ArrowUp');
	}
	expect(await focusedIs(page, 'header.bar a.back')).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1);

	// The pad is already on the start, but the screen is not at its top: BACK
	// takes the page there and keeps the press.
	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	expect(await focusedIs(page, 'header.bar a.back')).toBe(true);
	// Now at the top, the next BACK is the app's.
	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
});

test('a page left within a pixel of its top is at its top: BACK from under ← is left to the app at once', async ({
	page
}) => {
	await openComparison(page);
	await page.keyboard.press('ArrowDown'); // the page's start, the top bar's ←
	expect(await focusedIs(page, 'header.bar a.back')).toBe(true);
	await page.keyboard.press('ArrowDown'); // the next stop down, which scrolls the page to it
	expect(await focusedIs(page, 'header.bar a.back')).toBe(false);
	const stop = await page.evaluateHandle(() => document.activeElement);

	// Back to a fraction of a pixel from the top, where reveal's rect-delta
	// scrolls can leave a page (a TV's WebView runs at twice the scale). This
	// Chromium reads 0.5 back as 1, which is still within the slack ↑'s own
	// test for the top allows (`SCROLL_SLACK`).
	await page.evaluate(() => window.scrollTo({ top: 0.5, behavior: 'instant' }));
	const y = await page.evaluate(() => window.scrollY);
	expect(y).toBeGreaterThan(0);
	expect(y).toBeLessThanOrEqual(1);

	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
	expect(await page.evaluate((s) => document.activeElement === s, stop)).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(y);
});

test('at the top of MOVE, with ← in full view in its bar, BACK is left to the app at once', async ({
	page
}) => {
	await openMove(page);
	const candidate = page.locator('a.cand').first();
	await expect(candidate).toBeVisible();
	await candidate.focus();
	// The page has not scrolled: ← in the bar that stays is the top, not only in sight.
	expect(await page.evaluate(() => window.scrollY)).toBe(0);

	expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
	expect((await focused(page)).cls).toContain('cand');
});

// ---- a world with a failing source ----------------------------------------------------

test.describe('MOVE’s folds on a TV', () => {
	test.describe.configure({ mode: 'serial' });

	const SERIES = 'Foldwell Heir';
	const SOURCES = [
		{ id: '201', name: 'Answer Scans', mode: 'hits' },
		{ id: '202', name: 'Quiet Scans', mode: 'none' },
		{ id: '203', name: 'Down Scans', mode: 'fail' }
	] as const;
	const searches: string[] = [];
	let work = '';
	let base = '';
	let seriesId = 0;
	let engine: Server | null = null;
	let preview: ChildProcess | null = null;

	const freePort = () =>
		new Promise<number>((ok, no) => {
			const probe = createServer();
			probe.once('error', no);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => ok(port));
			});
		});

	function startEngine(port: number): Promise<Server> {
		const server = createHttp((req, res) => {
			const json = (status: number, v: unknown) =>
				res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			if (req.url === '/challenges') return json(200, { solving: {}, solved: {} });
			let raw = '';
			req.on('data', (c) => (raw += c));
			req.on('end', () => {
				const b = JSON.parse(raw || '{}') as {
					method: string;
					sourceId: string;
					mangaData?: { url: string };
				};
				const mode = SOURCES.find((x) => x.id === b.sourceId)?.mode ?? 'none';
				const url = b.mangaData?.url ?? '';
				switch (b.method) {
					case 'getSearchManga':
						searches.push(b.sourceId);
						if (mode === 'fail') return json(500, { error: 'the site is down' });
						return json(200, {
							mangas:
								mode === 'hits'
									? [{ url: '/m/fold', title: `${SERIES} (Elsewhere)`, status: 1 }]
									: [],
							hasNextPage: false
						});
					case 'getDetailsManga':
						return json(200, { url, title: `${SERIES} (Elsewhere)`, status: 1 });
					case 'getChapterList':
						return json(
							200,
							[2, 1].map((n) => ({
								url: `${url}/c${n}`,
								name: `Chapter ${n}`,
								scanlator: null,
								chapter_number: n
							}))
						);
					case 'supportLatestManga':
						return json(200, false);
					default:
						return json(404, { error: 'unknown' });
				}
			});
		});
		return new Promise<Server>((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
	}

	function seed(dbPath: string): number {
		rmSync(dbPath, { force: true });
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		const db = new Database(dbPath);
		try {
			const root = (
				db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number }
			).id;
			const now = Date.UTC(2026, 10, 5, 12);
			const series = (title: string, key: string) =>
				Number(
					db
						.prepare(
							`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
							VALUES (?, ?, 'manga', 'mihon', 210, ?, ?, ?, 1)`
						)
						.run(root, title, now, now, key).lastInsertRowid
				);
			for (const x of SOURCES) {
				const pkg = `e2e.fold.${x.id}`;
				db.prepare(
					`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
					VALUES (?, ?, 'manga', 1, '1', '1', ?, 0, 0, '')`
				).run(pkg, x.name, pkg.padEnd(64, '0'));
				db.prepare(
					`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', ?)`
				).run(x.id, pkg, x.name, `https://s${x.id}.example`);
				// A series from each, so MOVE's search asks every one (sourcesToSearch).
				if (x.id !== '201') series(`Kept From ${x.id}`, `mihon:${x.id}:/manga/kept`);
			}
			const id = series(SERIES, 'mihon:201:/manga/foldwell');
			for (const n of [1, 2])
				db.prepare(
					`INSERT INTO entries (series_id, position, label, added_at, file, bytes, page_count, available, source_url)
					VALUES (?, ?, ?, ?, '', 0, 0, 0, ?)`
				).run(id, n, `Ch. ${n}`, now, `/manga/foldwell/c${n}`);
			return id;
		} finally {
			db.close();
		}
	}

	test.beforeAll(async () => {
		test.setTimeout(120_000);
		work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-tvfold-'));
		const dbPath = join(work, 'library.sqlite');
		seriesId = seed(dbPath);
		const enginePort = await freePort();
		engine = await startEngine(enginePort);
		const port = await freePort();
		base = `http://localhost:${port}`;
		preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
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
			stdio: 'ignore'
		});
		let up = false;
		for (let i = 0; i < 120 && !up; i++) {
			try {
				up = (await fetch(base, { redirect: 'manual' })).status > 0;
			} catch {
				await new Promise((r) => setTimeout(r, 500));
			}
		}
		if (!up) throw new Error('the TV fold preview never answered');
	});

	test.afterAll(async () => {
		preview?.kill();
		engine?.closeAllConnections();
		if (engine) await new Promise((ok) => engine!.close(ok));
		if (work) rmSync(work, { recursive: true, force: true });
	});

	/** Where focus is: the element's own words, and which fold holds it, if any. */
	const at = (page: import('@playwright/test').Page) =>
		page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			const fold = el?.closest('details.fold');
			return {
				text: el?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
				summary: el?.tagName === 'SUMMARY',
				fold: fold ? (fold.classList.contains('nothing') ? 'nothing' : 'unanswered') : null
			};
		});

	test('FOUND NOTHING and DID NOT ANSWER are one stop each, and TRY AGAIN inside the opened fold is a stop', async ({
		page
	}) => {
		await page.goto(`${base}/series/${seriesId}/move`);
		const nothing = page.locator('details.fold.nothing');
		const failed = page.locator('details.fold.unanswered');
		await expect(nothing.locator('summary')).toContainText('1 FOUND NOTHING');
		await expect(failed.locator('summary')).toContainText('1 DID NOT ANSWER');
		await expect(page.locator('.scroll .asking')).toHaveCount(0);

		// ↓ until focus stops moving: every stop on the way, from the top.
		const stops: Awaited<ReturnType<typeof at>>[] = [];
		for (let i = 0; i < 30; i++) {
			await page.keyboard.press('ArrowDown');
			const now = await at(page);
			const last = stops.at(-1);
			if (last && last.text === now.text && last.fold === now.fold) break;
			stops.push(now);
		}
		const inFold = (f: 'nothing' | 'unanswered') => stops.filter((x) => x.fold === f);
		// Closed, each fold is its summary alone: one stop, nothing inside it.
		expect(inFold('nothing'), JSON.stringify(stops)).toEqual([
			expect.objectContaining({ summary: true, text: expect.stringContaining('1 FOUND NOTHING') })
		]);
		expect(inFold('unanswered'), JSON.stringify(stops)).toEqual([
			expect.objectContaining({ summary: true, text: expect.stringContaining('1 DID NOT ANSWER') })
		]);

		// OK opens DID NOT ANSWER where it is; ↓ then walks into it, TRY ALL AGAIN first.
		await failed.locator('summary').focus();
		await page.keyboard.press('Enter');
		await expect(failed).toHaveAttribute('open', '');
		await page.keyboard.press('ArrowDown');
		expect(await at(page)).toMatchObject({ fold: 'unanswered', text: 'TRY ALL AGAIN' });
		await page.keyboard.press('ArrowDown');
		expect(await at(page)).toMatchObject({ fold: 'unanswered', text: 'TRY AGAIN' });
		// And OK on it asks that source again, in place.
		const before = searches.filter((x) => x === '203').length;
		await page.keyboard.press('Enter');
		await expect.poll(() => searches.filter((x) => x === '203').length).toBe(before + 1);
		await expect(failed.locator('summary')).toContainText('1 DID NOT ANSWER');
		expect(page.url()).toBe(`${base}/series/${seriesId}/move`);
	});
});
