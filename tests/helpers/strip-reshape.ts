/**
 * The steps of the c1207 case, shared by `tests/browse-strip-reshape.e2e.ts`
 * (Chromium) and `tests/browse-strip-reshape-firefox.e2e.ts`: why the case
 * exists is in their header.
 */
import { type BrowserContext, type Page } from '@playwright/test';
import { expect, readerReady, test } from '../fixtures';
import { BROWSE_PORT, manhwaChapters, resetEngine, SOURCES } from '../browse-world';
import sharp from 'sharp';

const BROWSE = `http://localhost:${BROWSE_PORT}`;
const image = (w: number, h: number) =>
	sharp({ create: { width: w, height: h, channels: 3, background: { r: 40, g: 50, b: 70 } } })
		.png()
		.toBuffer();

/**
 * Asura's shapes: page 0 a banner, the rest tall strips. The first page of
 * chapter [held] waits for the returned release.
 */
async function asuraPages(page: Page, held: () => number | null) {
	const banner = await image(1200, 800);
	const strip = await image(800, 15000);
	let release = () => {};
	const gate = new Promise<void>((r) => (release = r));
	await page.route('**/api/entries/*/pages/*', async (route) => {
		const m = /\/api\/entries\/(\d+)\/pages\/(\d+)/.exec(new URL(route.request().url()).pathname);
		const entry = m ? Number(m[1]) : 0;
		const n = m ? Number(m[2]) : 0;
		if (n === 0 && entry === held()) await gate;
		await route
			.fulfill({
				status: 200,
				headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store' },
				body: n === 0 ? banner : strip
			})
			.catch(() => undefined);
	});
	return () => release();
}

async function vertical(page: Page) {
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: /R→L ·/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
	await sheet.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(page.locator('.strip')).toBeVisible();
	const banner = page.getByRole('banner', { name: 'Reader' });
	if (await banner.count()) await page.keyboard.press('Escape');
	await expect(banner).toHaveCount(0);
}

const middlePage = (page: Page) =>
	page.evaluate(() => {
		const el = document
			.elementsFromPoint(innerWidth / 2, innerHeight / 2)
			.map((e) => e.closest<HTMLElement>('[data-role="page"]'))
			.find(Boolean);
		return el ? { entry: Number(el.dataset.entry), index: Number(el.dataset.index) } : null;
	});

async function still(page: Page) {
	let last = -1;
	let unchanged = 0;
	for (let i = 0; i < 100 && unchanged < 5; i++) {
		await page.waitForTimeout(100);
		const now = await page.evaluate(() => Math.round(scrollY));
		unchanged = now === last ? unchanged + 1 : 0;
		last = now;
	}
}

/** The window and world the case needs, in either browser. */
export const reshapeUse = {
	baseURL: BROWSE,
	serviceWorkers: 'block' as const,
	isMobile: false,
	hasTouch: false,
	viewport: { width: 1600, height: 900 },
	deviceScaleFactor: 1,
	userAgent: undefined
};

/** Each case's start: a fresh engine, chapters of four pages, incognito. */
export async function reshapeSetup(context: BrowserContext) {
	await resetEngine();
	await manhwaChapters(4);
	await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: BROWSE }]);
}

/**
 * The case: the reader reopened mid-chapter on Asura's shapes, ↓ pressed,
 * and the next chapter's banner let go inside the glide.
 */
export async function reshapeCase(page: Page) {
	test.setTimeout(120_000);

	let held: number | null = null;
	const release = await asuraPages(page, () => held);
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
	await page.locator('.cta-go .cta').click();
	await readerReady(page);
	// The source's chapters count down: the next chapter is the id below.
	const first = Number(new URL(page.url()).pathname.split('/').pop());
	const here = first - 1;
	held = here - 1;
	// Opened again in the middle of the next chapter, as the owner did:
	// its first pages and the whole chapter before are above, never
	// loaded, and still guessing.
	// Not the fixture's goto, which waits for a quiet network: the held
	// banner is asked for as the chapter opens and never answers until let go.
	await page.evaluate((url) => location.assign(url), `/read/${here}?p=3`);
	await page.waitForURL(new RegExp(`/read/${here}\\?p=3$`));
	await readerReady(page);
	await vertical(page);
	const last = page.locator(`.strip [data-role="page"][data-entry="${here}"][data-index="3"]`);
	// Its pages learned the strip's shape, so every guess is a strip.
	await expect(last.locator('img')).toBeVisible({ timeout: 20_000 });
	await page.evaluate(
		([entry]) => {
			const el = document.querySelector<HTMLElement>(
				`.strip [data-role="page"][data-entry="${entry}"][data-index="3"]`
			)!;
			window.scrollTo(0, el.getBoundingClientRect().top + scrollY + 2000);
		},
		[here]
	);
	await still(page);
	expect(await middlePage(page)).toEqual({ entry: here, index: 3 });

	// ↓, and the next chapter's banner lands inside the glide.
	await page.keyboard.press('ArrowDown');
	await page.waitForTimeout(40);
	release();
	await still(page);
	// One screen on, in the same page: never the next chapter's last.
	expect(await middlePage(page)).toEqual({ entry: here, index: 3 });
}
