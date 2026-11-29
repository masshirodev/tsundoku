import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, hydrated, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';

/**
 * The library with Works, in a real browser.
 *
 * Generated from the design's mock, and
 * checked in deliberately. These assert the frame and the measurements — the
 * part visual review reliably misses. The numbers are hand-set in the mock and
 * do not round to a spacing ladder, so a later pass that tidies them would
 * silently redraw the screen. That is what this is here to stop; it is not
 * pedantry.
 *
 * Regenerating overwrites the measurements: the preamble that serves the seed
 * and finds its Work, and the hand-written notes at its end, must be added back
 * (doc/WORKS.md).
 */

/**
 * The seed's Work (`WORK_NAME` in src/lib/server/fixtures.ts): three manga
 * parts, the second in progress, so the Work is CONTINUE's fourth row on a
 * fresh seed. CONTINUE draws only four rows, by last read, and on the shared
 * preview the flow specs read other series while this file runs, which pushes
 * the Work's row off the four. So the file serves a fresh seed of its own on
 * its own port, and writes nothing to it (`tests/ranobe-flow.e2e.ts`'s
 * arrangement); it makes no Work, since the seed has one. This preamble is
 * hand-written; regenerating the assertions below drops it (doc/WORKS.md,
 * "The frames").
 */
const WORK = 'Kamome Tetsudou';
const pinnedPort = Number(process.env.PLAYWRIGHT_WORKS_PORT);
const PORT =
	Number.isInteger(pinnedPort) && pinnedPort > 0 && pinnedPort <= 65535
		? pinnedPort
		: // Nothing outside this file needs the number: it seeds its own database
			// and serves it here. `PLAYWRIGHT_WORKS_PORT` pins the port when the
			// gate assigns one; unset, the OS hands out a free one, so the repo's
			// own `npx playwright test` can run the file (doc/WORKS.md, "The
			// frames"). A literal default is what two concurrent runs collide on.
			await new Promise<number>((resolve, reject) => {
				const probe = createServer();
				probe.once('error', reject);
				probe.listen(0, '127.0.0.1', () => {
					const { port } = probe.address() as AddressInfo;
					probe.close(() => resolve(port));
				});
			});
const base = `http://localhost:${PORT}`;
const dbPath = join(tmpdir(), `tsundoku-e2e-works-${process.pid}.sqlite`);
let server: ChildProcess | null = null;

// Every page here talks to this file's own preview.
test.use({ baseURL: base });

test.beforeAll(async () => {
	// The hook seeds and waits up to 60 s for its own preview to answer: past
	// the default 30 s on a loaded box, where `work-end-frame`'s hook ran out.
	// In a hook, test.setTimeout sets the hook's own budget (Playwright's
	// test.d.ts, "Changing timeout for a beforeAll").
	test.setTimeout(90_000);
	rmSync(dbPath, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off',
			LIBRARY_ROOT: join(tmpdir(), `tsundoku-e2e-works-empty-${process.pid}`),
			TSUNDOKU_HOME: join(tmpdir(), `tsundoku-e2e-works-home-${process.pid}`)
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
	if (!up) throw new Error('the works preview never answered');
});

test.afterAll(() => {
	server?.kill();
	server = null;
	rmSync(dbPath, { force: true });
});

/** The seed's Work's id, read off the library: its tile opens /work/N. */
async function seededWorkId(page: Page): Promise<number> {
	await page.goto('/');
	await hydrated(page);
	await page.locator('.grid .tile.work', { hasText: WORK }).click();
	await page.waitForURL(/\/work\/\d+/);
	return Number(/\/work\/(\d+)/.exec(page.url())?.[1]);
}

const SEL = {
	tile: '.grid .tile.work',
	foot: '.grid .tile.work .ft',
	footLabel: '.grid .tile.work .ft .long',
	continueRow: '.cont .row.work',
	continueText: '.cont .row.work .text'
};

test('The library with Works: tile matches the design', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(SEL.tile).first()).toBeVisible();

	const tileStyle = await page
		.locator(SEL.tile)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingTop: cs.paddingTop,
				paddingRight: cs.paddingRight,
				paddingBottom: cs.paddingBottom,
				paddingLeft: cs.paddingLeft
			};
		});
	expect(tileStyle.display).toBe('flex');
	expect(tileStyle.flexDirection).toBe('column');
	expect(tileStyle.rowGap).toBe('8px');
	expect(tileStyle.columnGap).toBe('8px');
	expect(tileStyle.paddingTop).toBe('10px');
	expect(tileStyle.paddingRight).toBe('10px');
	expect(tileStyle.paddingBottom).toBe('10px');
	expect(tileStyle.paddingLeft).toBe('10px');
});

test('The library with Works: foot matches the design', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(SEL.foot).first()).toBeVisible();

	const footStyle = await page
		.locator(SEL.foot)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight,
				letterSpacing: cs.letterSpacing
			};
		});
	expect(footStyle.display).toBe('flex');
	expect(footStyle.alignItems).toBe('center');
	expect(footStyle.rowGap).toBe('6px');
	expect(footStyle.columnGap).toBe('6px');
	expect(footStyle.fontSize).toBe('11px');
	expect(footStyle.fontWeight).toBe('500');
	expect(footStyle.letterSpacing).toBe('0.44px');
});

test('The library with Works: footLabel matches the design', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(SEL.footLabel).first()).toBeVisible();

	const footLabelStyle = await page
		.locator(SEL.footLabel)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display
			};
		});
	expect(footLabelStyle.display).toBe('block');
});

test('A Work’s CONTINUE row opens its Work, as its tile does', async ({ page }) => {
	const workId = await seededWorkId(page);
	expect(workId).toBeGreaterThan(0);
	await page.goto('/');
	const band = page.locator('.cont .row.work', { hasText: WORK }).locator('a.band');
	await expect(band).toHaveAttribute('href', `/work/${workId}`);
	await band.click();
	await page.waitForURL(`**/work/${workId}`);
});

test('The library with Works: continueRow matches the design', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(SEL.continueRow).first()).toBeVisible();

	const continueRowStyle = await page
		.locator(SEL.continueRow)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingTop: cs.paddingTop,
				paddingRight: cs.paddingRight,
				paddingBottom: cs.paddingBottom,
				paddingLeft: cs.paddingLeft,
				borderBottomWidth: cs.borderBottomWidth
			};
		});
	expect(continueRowStyle.display).toBe('flex');
	expect(continueRowStyle.alignItems).toBe('center');
	expect(continueRowStyle.rowGap).toBe('16px');
	expect(continueRowStyle.columnGap).toBe('16px');
	expect(continueRowStyle.paddingTop).toBe('12px');
	expect(continueRowStyle.paddingRight).toBe('24px');
	expect(continueRowStyle.paddingBottom).toBe('12px');
	expect(continueRowStyle.paddingLeft).toBe('24px');
	expect(continueRowStyle.borderBottomWidth).toBe('1px');
});

test('The library with Works: continueText matches the design', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator(SEL.continueText).first()).toBeVisible();

	const continueTextStyle = await page
		.locator(SEL.continueText)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap
			};
		});
	expect(continueTextStyle.display).toBe('flex');
	expect(continueTextStyle.flexDirection).toBe('column');
	expect(continueTextStyle.rowGap).toBe('6px');
	expect(continueTextStyle.columnGap).toBe('6px');
});

/**
 * Hand-written: the generator pins no box shadows, and the two hairline frames
 * behind a Work's cover are the tile's whole "more than one". They are the
 * cover's own box-shadow, at 5px and 10px.
 */
test('The library with Works: the tile stands two hairline frames behind the cover', async ({
	page
}) => {
	await page.goto('/');
	const shadow = await page
		.locator('.grid .tile.work .frames')
		.first()
		.evaluate((node) => getComputedStyle(node).boxShadow);
	expect(shadow).toContain('5px -5px');
	expect(shadow).toContain('10px -10px');
});
