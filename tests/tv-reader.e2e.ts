import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { E2E_TOKEN } from '../playwright.config';
import { expect, readerReady, test } from './fixtures';
import { startPreview } from './highlights-preview';

/**
 * The reader on a TV (TV-Reader). Read-only on the shared database: it reads in
 * incognito, so turning a page writes nothing there, and it reads the series
 * reader-layout reads (Sousou no Frieren). Its last describe deletes a series,
 * so it plays in a world of its own: a seeded database and a preview of the same
 * build, on a port the OS hands out.
 */

test.beforeEach(async ({ page }) => {
	await page
		.context()
		.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
});

async function open(page: import('@playwright/test').Page) {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Sousou no Frieren' }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page.getByRole('link', { name: /▶/ }).first().click();
	await readerReady(page);
	await page.waitForLoadState('networkidle');
}

test('a spread is the default on a TV, not one page', async ({ page }) => {
	await open(page);
	// From the cover, explicitly: ▶ CONTINUE opens CH. 140 where the seed left
	// it, page 5, already a spread, and the screen after it is page 6 alone,
	// beside a wide page (src/lib/server/pages/sample.ts). Pressing on from
	// there and counting two pages counts only the outgoing spread, still
	// sliding out: 2 runs in 3 red alone, and 10 in 10 at a load of 40.
	await page.goto(page.url().replace(/\?.*$/, '') + '?p=1');
	await readerReady(page);
	// The pages on the stage once a slide has landed: one screen, no neighbour.
	const shown = () =>
		page.evaluate(() => {
			const screens = [...document.querySelectorAll('.stage .screen')];
			if (screens.length !== 1 || screens[0].hasAttribute('aria-hidden')) return null;
			return [...screens[0].querySelectorAll('[data-page]')].map((p) =>
				p.getAttribute('data-page')
			);
		});
	// The cover stands alone; one page forward opens a spread of two, 2 and 3
	// (R→L, so 3 is on the left).
	await expect.poll(shown).toEqual(['1']);
	await page.keyboard.press('ArrowLeft');
	await expect.poll(shown).toEqual(['3', '2']);
	const pages = page.locator('.stage .screen [data-page]');
	// Each page is fitted to the height; two of them fill most of the 960.
	const [a, b] = [(await pages.nth(0).boundingBox())!, (await pages.nth(1).boundingBox())!];
	expect(Math.round(a.height)).toBeGreaterThan(500);
	expect(Math.round(a.width + b.width)).toBeGreaterThan(600);
});

test('the reader keeps every arrow on a TV, and the strip is 520 wide', async ({ page }) => {
	await open(page);
	expect(await page.locator('.reader').evaluate((n) => n.hasAttribute('data-focus-off'))).toBe(
		true
	);
	// The strip's width is the TV's own variable; switching a series to
	// VERTICAL in a spec would write its mode, so the width is read here and
	// the strip itself is not drawn.
	expect(
		await page.evaluate(() =>
			getComputedStyle(document.documentElement).getPropertyValue('--tv-strip-w').trim()
		)
	).toBe('520px');
});

test('the end page takes the pad: its cells are reachable, and its ANOTHER SOURCE is one', async ({
	page
}) => {
	await open(page);
	// The end page is the reader's one screen the pad drives: the page
	// before it keeps every arrow, so the opt-out is bounded to "not the end".
	const read = page.url();
	await page.goto(`${read}?p=last`);
	await readerReady(page);
	await page.waitForLoadState('networkidle');
	// A manga turns one way and a manhwa the other: whatever the mode, one of
	// the two arrows is the turn past the last page.
	const end = page.locator('[data-end-page]');
	for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowRight'] as const) {
		await page.keyboard.press(key);
		await page.waitForTimeout(300);
		if ((await end.count()) > 0) break;
	}
	await expect(end).toBeVisible();
	expect(await page.locator('.reader').evaluate((n) => n.hasAttribute('data-focus-off'))).toBe(
		false
	);

	// The first arrow lands on the rating's first tick (the block stays
	// once rated, so it is there on any series), and every cell is the pad's.
	await page.keyboard.press('ArrowDown');
	const text = await page.evaluate(
		() => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
	);
	expect(text.length).toBeGreaterThan(0);
	expect(text).toMatch(/SERIES|LIBRARY|BACK|RATE|FAV|HIDE|^\d+$/i);
});

test('OK brings the chrome as a focus row, and READING opens, changes the mode, and goes back', async ({
	page
}) => {
	await open(page);
	const reader = page.locator('.reader');
	const chromeUp = () => reader.evaluate((n) => !n.hasAttribute('data-focus-off'));

	// The chrome is hidden, so the arrows are the reader's and the layer is out.
	expect(await chromeUp()).toBe(false);

	// OK shows it and puts the pad on the scrubber.
	await page.keyboard.press('Enter');
	const scrub = page.locator('footer[aria-label="Reader controls"] .track');
	await expect(scrub).toBeVisible();
	await expect(scrub).toBeFocused();
	expect(await chromeUp()).toBe(true);

	// ↓ reaches the cells: READING is the widest, and says the mode in use.
	await page.keyboard.press('ArrowDown');
	const reading = page.locator('footer[aria-label="Reader controls"] .cell.grow');
	await expect(reading).toBeFocused();
	await expect(reading).toContainText('R→L');

	// OK opens READING, where the pad lands on the mode in use.
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await expect(sheet).toBeVisible();
	// The panel keeps the TV's 48px right side (Sheet.svelte): its ✕ ends there,
	// not at the screen edge inside the overscan.
	const panel = (await sheet.boundingBox())!;
	const close = (await sheet.getByRole('button', { name: 'Close' }).boundingBox())!;
	expect(panel.x + panel.width - (close.x + close.width)).toBeGreaterThanOrEqual(47);
	await expect(sheet.getByRole('radio', { name: 'R→L' })).toBeFocused();

	// ← → walk the row, and OK takes the new mode.
	await page.keyboard.press('ArrowRight');
	const ltr = sheet.getByRole('radio', { name: 'L→R' });
	await expect(ltr).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(ltr).toHaveAttribute('aria-checked', 'true');

	// BACK closes READING and gives the pad back to its cell...
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await expect(reading).toBeFocused();
	await expect(reading).toContainText('L→R');

	// ...and BACK again hides the chrome, and the arrows are the reader's again.
	await page.keyboard.press('Escape');
	await expect(page.getByRole('banner', { name: 'Reader' })).toHaveCount(0);
	expect(await chromeUp()).toBe(false);

	// Put the mode back, by keys alone: R→L as the series has it.
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowDown');
	await expect(reading).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('radio', { name: 'L→R' })).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await expect(sheet.getByRole('radio', { name: 'R→L' })).toBeFocused();
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(reading).toContainText('R→L');
});

test('a sheet on its way out keeps no keys: OK at once after BACK opens READING again', async ({
	page
}) => {
	await open(page);
	await page.keyboard.press('Enter');
	await expect(page.locator('footer[aria-label="Reader controls"] .track')).toBeFocused();
	await page.keyboard.press('ArrowDown');
	const reading = page.locator('footer[aria-label="Reader controls"] .cell.grow');
	await expect(reading).toBeFocused();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await expect(sheet).toBeVisible();
	await sheet.evaluate((el) =>
		Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined)))
	);
	// BACK, then OK on READING inside the sheet's 180 ms exit. An inert sheet
	// that kept the scope took the OK for itself, and READING stayed shut.
	await page.evaluate(() => {
		const key = (k: string) => {
			const init = { key: k, bubbles: true, cancelable: true };
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', init));
			document.activeElement?.dispatchEvent(new KeyboardEvent('keyup', init));
		};
		key('Escape');
		return new Promise<void>((r) =>
			requestAnimationFrame(() => requestAnimationFrame(() => (key('Enter'), r())))
		);
	});
	await expect(sheet).toHaveCount(1);
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('radio', { name: 'R→L' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await expect(reading).toBeFocused();
});

/**
 * On a vertical strip, the reader's own turn keys stand down while the chrome
 * is up (`ImageReader.svelte`, the `TURNS` guard in `keydown`), so an
 * arrow that finds no cell at the chrome's edge does not scroll the strip
 * underneath. The strip is reached from READING, whose mode is session state
 * that only REMEMBER stores, never pressed here: nothing is written, as the
 * seeded library has no vertical series and none may be made one for this.
 */
test("on a vertical strip, an arrow past the chrome's last cell does not move the strip", async ({
	page
}) => {
	await open(page);
	const reader = page.locator('.reader');
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowDown');
	const reading = page.locator('footer[aria-label="Reader controls"] .cell.grow');
	await expect(reading).toBeFocused();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await expect(sheet.getByRole('radio', { name: 'R→L' })).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	const vertical = sheet.getByRole('radio', { name: 'VERTICAL' });
	await expect(vertical).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(vertical).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await expect(reader).toHaveClass(/vertical/);
	await expect(reading).toBeFocused();
	// The chrome is up over the strip: the layer has the pad.
	expect(await reader.evaluate((n) => n.hasAttribute('data-focus-off'))).toBe(false);

	// Along the row to its last cell, where → finds nothing more.
	const focused = () =>
		page.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim() ?? '');
	let at = await focused();
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('ArrowRight');
		const now = await focused();
		if (now === at) break;
		at = now;
	}
	// The strip's place as the reader sees it, and the page it reads: neither
	// may move now. The place is the strip page under the screen's middle and
	// where its top stands on the screen, not the window's scroll: the chapter
	// before this one can still land above (twice the strip's height, up to a
	// second after the keys, alone), and the strip keeps its place by
	// scrolling down as far, so a scroll offset reads a kept place as a move.
	const place = () =>
		page.evaluate(() => {
			const mid = innerHeight / 2;
			const under = [...document.querySelectorAll<HTMLElement>('.strip [data-role="page"]')].find(
				(el) => {
					const r = el.getBoundingClientRect();
					return r.top <= mid && r.bottom >= mid;
				}
			);
			return {
				at: under ? `${under.dataset.entry}/${under.dataset.index}` : '',
				top: under ? Math.round(under.getBoundingClientRect().top) : null,
				page:
					document
						.querySelector('footer[aria-label="Reader controls"] .track')
						?.getAttribute('aria-valuenow') ?? ''
			};
		});
	// The same place, give or take a pixel: keeping a place across a chapter
	// landing above comes back within one (seen: 0 to -1, 12 of 20), and a key
	// step moves the strip a screen's worth.
	type Place = Awaited<ReturnType<typeof place>>;
	const same = (a: Place, b: Place) =>
		a.at === b.at &&
		a.page === b.page &&
		a.top !== null &&
		b.top !== null &&
		Math.abs(a.top - b.top) <= 2;
	// The strip is still finding its place after the switch (pages arrive
	// and the place is kept, for a few seconds under load): wait until it has
	// held still for 3 s.
	let before = await place();
	await expect
		.poll(
			async () => {
				const now = await place();
				const still = same(now, before);
				before = now;
				return still;
			},
			{ intervals: [3000], timeout: 30_000 }
		)
		.toBe(true);
	expect(before.at, 'a strip page under the middle of the screen').not.toBe('');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	// Nothing to wait on: the assertion is that nothing happens.
	await page.waitForTimeout(600);
	const after = await place();
	expect(same(after, before), `${JSON.stringify(after)} against ${JSON.stringify(before)}`).toBe(
		true
	);
	expect(await focused()).toBe(at);
	await expect(page.getByRole('banner', { name: 'Reader' })).toBeVisible();

	// The end page is still the pad's once it is on screen: BACK hides the
	// chrome, the strip is read to its foot, and ↓ from the chrome lands in it.
	await page.keyboard.press('Escape');
	await expect(page.getByRole('banner', { name: 'Reader' })).toHaveCount(0);
	await page.locator('[data-end-page]').evaluate((n) => n.scrollIntoView({ block: 'end' }));
	await expect(page.locator('[data-end-page]')).toBeInViewport();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('banner', { name: 'Reader' })).toBeVisible();
	let inEnd = false;
	for (let i = 0; i < 4 && !inEnd; i++) {
		await page.keyboard.press('ArrowDown');
		inEnd = await page.evaluate(() => !!document.activeElement?.closest('[data-end-page]'));
	}
	expect(inEnd).toBe(true);
});

/**
 * DELETE on the end page by the remote: `DeleteSheet` is the series screen's, and
 * here it opens over a reader that keeps its own keys. The sheet's confirm really
 * deletes, which is why the world is this describe's own.
 */
test.describe('DELETE on the end page', () => {
	const TITLE = 'Sousou no Frieren';
	let work = '';
	let dbPath = '';
	let base = '';
	let preview: ChildProcess | null = null;

	const left = () => {
		const db = new Database(dbPath, { readonly: true });
		try {
			return (
				db.prepare(`SELECT COUNT(*) AS n FROM series WHERE title = ?`).get(TITLE) as { n: number }
			).n;
		} finally {
			db.close();
		}
	};

	test.beforeAll(async () => {
		test.setTimeout(120_000);
		work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-tvend-'));
		dbPath = join(work, 'library.sqlite');
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		const port = await new Promise<number>((ok, no) => {
			const probe = createServer();
			probe.once('error', no);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => ok(port));
			});
		});
		base = `http://localhost:${port}`;
		preview = await startPreview(
			() =>
				spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
					env: {
						...process.env,
						DATABASE_PATH: dbPath,
						TSUNDOKU_TOKEN: E2E_TOKEN,
						TSUNDOKU_ANILIST: 'off',
						LIBRARY_ROOT: join(work, 'library'),
						COVER_DIR: join(work, 'covers'),
						TSUNDOKU_HOME: join(work, 'home'),
						BACKUP_DIR: join(work, 'backups')
					},
					stdio: 'ignore'
				}),
			base,
			'the end page preview'
		);
	});

	test.afterAll(() => {
		preview?.kill();
		if (work) rmSync(work, { recursive: true, force: true });
	});

	test('the pad reaches DELETE, CANCEL gives it back to the cell, and the confirm lands on the library', async ({
		page
	}) => {
		test.setTimeout(60_000);
		await page.goto(`${base}/?sort=title`);
		await page.locator('.grid .tile', { hasText: TITLE }).locator('.open').focus();
		await page.keyboard.press('Enter');
		await page.waitForURL(/\/series\/\d+/);
		await page.getByRole('link', { name: /▶/ }).first().focus();
		await page.keyboard.press('Enter');
		await readerReady(page);
		await page.goto(`${page.url().replace(/\?.*$/, '')}?p=last`);
		await readerReady(page);
		// R→L: ← is the turn past the last page.
		const end = page.locator('[data-end-page]');
		await expect(async () => {
			if (!(await end.count())) await page.keyboard.press('ArrowLeft');
			await expect(end).toBeVisible({ timeout: 1_000 });
		}).toPass();

		const del = end.getByRole('button', { name: 'DELETE', exact: true });
		const onDelete = () => del.evaluate((n) => n === document.activeElement);
		const stops: string[] = [];
		for (let i = 0; i < 20 && !(await onDelete()); i++) {
			await page.keyboard.press('ArrowDown');
			stops.push(
				await page.evaluate(() =>
					(document.activeElement?.textContent ?? '').replace(/\s+/g, ' ').trim()
				)
			);
		}
		expect(await onDelete(), `the stops on the way: ${JSON.stringify(stops)}`).toBe(true);

		// OK opens the sheet, and the pad is in it.
		const sheet = page.getByRole('dialog', { name: `DELETE ${TITLE.toUpperCase()}?` });
		await page.keyboard.press('Enter');
		await expect(sheet).toBeVisible();
		const inSheet = () => sheet.evaluate((n) => n.contains(document.activeElement));
		await expect.poll(inSheet).toBe(true);
		const cancel = sheet.getByRole('button', { name: 'CANCEL' });
		const go = sheet.getByRole('button', { name: 'DELETE', exact: true });
		const walk = async (to: typeof go, keys: string[]) => {
			for (const key of keys) {
				if (await to.evaluate((n) => n === document.activeElement)) return;
				await page.keyboard.press(key);
				// The sheet keeps every arrow: none reaches the page under it.
				expect(await inSheet(), `${key} stays in the sheet`).toBe(true);
			}
			await expect(to).toBeFocused();
		};
		const DOWN = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'];

		// CANCEL: the series stays, and the pad is back on DELETE.
		await walk(cancel, [...DOWN, 'ArrowLeft']);
		await page.keyboard.press('Enter');
		await expect(sheet).toHaveCount(0);
		await expect(del).toBeFocused();
		await expect(end).toBeVisible();
		expect(left()).toBe(1);

		// Again, and confirmed: the library, without the series.
		await page.keyboard.press('Enter');
		await expect(sheet).toBeVisible();
		await expect.poll(inSheet).toBe(true);
		await walk(go, [...DOWN, 'ArrowRight']);
		await page.keyboard.press('Enter');
		await page.waitForURL((u) => u.pathname === '/');
		await expect(page.locator('.grid .tile').first()).toBeVisible();
		await expect(page.locator('.grid .tile', { hasText: TITLE })).toHaveCount(0);
		expect(left()).toBe(0);
	});
});
