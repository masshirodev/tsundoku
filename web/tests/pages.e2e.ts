/**
 * A comic's pages where the server is in the tab, through the sharp stand-in
 * (web/sharp.js, doc/WEB-EDITION.md, "The stand-ins"), in Chromium and
 * Firefox:
 *
 * - HIGHLIGHT on one page and on a spread (BOTH AS ONE): the page's copy is
 *   made in the tab (src/lib/server/highlights/pages.ts, `pageCopy`), drawn in
 *   HIGHLIGHTS, and carried by SAVE THIS LIBRARY's file with its picture;
 * - CROP BORDERS: a page drawn on white paper is measured in the tab
 *   (src/lib/server/pages/crops.ts) and its border found.
 *
 * The comic is copied in by OPEN FILES. Its title is invented and its pages are
 * drawn here: a coloured panel on white paper, a different panel each page.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { zip } from '../../tests/helpers/zip-writer';
import { fromBlob } from '../../src/lib/library-file/container.ts';
import { openLibraryFile } from '../../src/lib/library-file/read.ts';

mkdirSync(join(process.cwd(), 'temp'), { recursive: true });
const scratch = mkdtempSync(join(process.cwd(), 'temp', 'web-pages-e2e-'));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A page: 400 x 600 of white paper, a panel 40 px in from each side and 60 from top and bottom. */
const PAGE = { width: 400, height: 600, x: 40, y: 60 };
async function drawn(n: number): Promise<Buffer> {
	const panel = await sharp({
		create: {
			width: PAGE.width - 2 * PAGE.x,
			height: PAGE.height - 2 * PAGE.y,
			channels: 3,
			background: { r: 40 + n * 30, g: 90, b: 200 - n * 30 }
		}
	})
		.png()
		.toBuffer();
	return sharp({
		create: {
			width: PAGE.width,
			height: PAGE.height,
			channels: 3,
			background: { r: 255, g: 255, b: 255 }
		}
	})
		.composite([{ input: panel, left: PAGE.x, top: PAGE.y }])
		.png()
		.toBuffer();
}
const TITLE = 'Lantern Ward';
async function comic(): Promise<string> {
	const pages = await Promise.all([1, 2, 3, 4, 5].map(drawn));
	const file = join(scratch, `${TITLE} Ch. 1.cbz`);
	writeFileSync(
		file,
		zip(pages.map((data, i) => ({ name: `${String(i + 1).padStart(3, '0')}.png`, data })))
	);
	return file;
}

async function ready(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** The comic copied into the tab's library: the chapter's entry id. */
async function inTheLibrary(page: Page): Promise<number> {
	await page.goto('/');
	await ready(page);
	await page.locator('[data-open-files]').setInputFiles(await comic());
	await expect(page.getByText(/✓ 1 SERIES/)).toBeVisible({ timeout: 120_000 });
	await page.goto('/?shelf=all');
	await ready(page);
	await page.locator('.grid .tile:visible', { hasText: TITLE }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	const href = await page.locator('a[href^="/read/"]:visible').first().getAttribute('href');
	return Number(/\/read\/(\d+)/.exec(href!)![1]);
}

const banner = (page: Page) => page.getByRole('banner', { name: 'Reader' });
const cell = (page: Page) => page.locator('footer[aria-label="Reader controls"] .cell.hl');
/** The reader at page `p` (1-based), its controls up. */
async function readAt(page: Page, entry: number, p: number) {
	await page.goto(`/read/${entry}?p=${p}`);
	await ready(page);
	await expect(page.locator('.reader')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
	const vp = page.viewportSize()!;
	await page.mouse.move(vp.width / 2, vp.height / 2);
	await expect(async () => {
		if (!(await banner(page).count())) await page.keyboard.press('Escape');
		await expect(banner(page)).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 30_000 });
}

test.describe.configure({ timeout: 300_000 });

test('HIGHLIGHT on a page and on a spread: kept in the tab, in HIGHLIGHTS, and in the library’s file', async ({
	page
}) => {
	const entry = await inTheLibrary(page);

	// One page.
	await readAt(page, entry, 2);
	await cell(page).click();
	await expect(cell(page)).toHaveText('✓ HIGHLIGHTED', { timeout: 30_000 });

	// A spread, both pages as one.
	await page.evaluate(() => localStorage.setItem('tsundoku.reader.spreads', 'true'));
	await readAt(page, entry, 4);
	await expect(page.locator('.stage .screen:not([aria-hidden]) [data-page]')).toHaveCount(2);
	await cell(page).click();
	const ask = page.getByRole('dialog', { name: 'Highlight which page' });
	await ask.getByRole('button', { name: /BOTH/ }).click();
	await expect(cell(page)).toHaveText('✓ HIGHLIGHTED', { timeout: 30_000 });

	// Both in HIGHLIGHTS, each with its copy drawn.
	await page.goto('/highlights');
	await ready(page);
	const items = page.locator('[data-highlight] .art img');
	await expect(items).toHaveCount(2, { timeout: 30_000 });
	for (const img of await items.all())
		await expect
			.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 30_000 })
			.toBeGreaterThan(0);

	// SAVE THIS LIBRARY: the file carries both, each with its copy.
	await page.goto('/settings');
	await ready(page);
	await page.locator('[data-row="save"]').getByRole('link').click();
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('button', { name: /^SAVE( TO A FILE)? →$/ }).click()
	]);
	const bytes = readFileSync(await download.path());
	const records: { t: string; v: Record<string, unknown> }[] = [];
	const pictures: Buffer[] = [];
	await (
		await openLibraryFile(fromBlob(new Blob([new Uint8Array(bytes)])), {})
	).checked((item) => {
		if ('bytes' in item) pictures.push(Buffer.from(item.bytes));
		else records.push({ t: item.t, v: item.v as Record<string, unknown> });
	});
	const kept = records.filter((r) => r.t === 'highlight' && r.v.kind === 'page');
	expect(kept.map((r) => [r.v.page, r.v.pageEnd ?? null]).sort()).toEqual(
		[
			[1, null],
			[3, 4]
		].sort()
	);
	// Each followed by its copy, a WebP: one page's size, and two side by side.
	const copies = records.filter((r) => r.t === 'picture' && r.v.what === 'copy');
	expect(copies.map((r) => r.v.type)).toEqual(['webp', 'webp']);
	const sizes = await Promise.all(
		pictures.length >= 2
			? pictures.map(async (p) => {
					const m = await sharp(p).metadata();
					return [m.format, m.width, m.height];
				})
			: []
	);
	expect(sizes.sort()).toEqual(
		[
			['webp', PAGE.width, PAGE.height],
			['webp', 2 * PAGE.width, PAGE.height]
		].sort()
	);
});

test('CROP BORDERS finds a page’s white paper in the tab', async ({ page }) => {
	const entry = await inTheLibrary(page);
	await readAt(page, entry, 1);
	const crops = await page.evaluate(async (id) => {
		const r = await fetch(`/api/entries/${id}/crops`);
		return { status: r.status, body: (await r.json()) as { crops: number[][] } };
	}, entry);
	expect(crops.status).toBe(200);
	expect(crops.body.crops).toHaveLength(5);
	// top, right, bottom, left, as shares of the page: 60/600 and 40/400, measured
	// on a copy 300 px wide, so to a pixel of it.
	for (const [top, right, bottom, left] of crops.body.crops) {
		expect(top).toBeCloseTo(PAGE.y / PAGE.height, 1);
		expect(bottom).toBeCloseTo(PAGE.y / PAGE.height, 1);
		expect(left).toBeCloseTo(PAGE.x / PAGE.width, 1);
		expect(right).toBeCloseTo(PAGE.x / PAGE.width, 1);
	}
});
