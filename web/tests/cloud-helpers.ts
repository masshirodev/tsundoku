/**
 * What the cloud cases share (cloud.e2e.ts and one file per other
 * service): invented CBZs with real PNG pages, the account
 * every stand-in signs in as, the headers that let the page and the server
 * worker read another site, and the waits and measurements the cases use.
 */
import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { zip } from '../../tests/helpers/zip-writer';

export const png = await sharp({
	create: { width: 40, height: 60, channels: 3, background: { r: 120, g: 120, b: 120 } }
})
	.png()
	.toBuffer();
export const cbz = (pages: number) =>
	zip(
		Array.from({ length: pages }, (_, i) => ({
			name: `${String(i + 1).padStart(3, '0')}.png`,
			data: png
		}))
	);

export const ACCOUNT = 'reader@example.com';

/** Every stand-in answers the page and the worker across sites, as the services do. */
export const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': 'authorization, range, content-type, dropbox-api-arg',
	'access-control-allow-methods': 'GET, POST, OPTIONS',
	'access-control-expose-headers': 'content-range, content-length'
};

/** The app booted in the tab, and SvelteKit started. */
export async function ready(page: Page) {
	if (process.env.CLOUD_DEBUG && !(page as unknown as { _dbg?: boolean })._dbg) {
		(page as unknown as { _dbg?: boolean })._dbg = true;
		page.on('console', (m) => console.log('[page]', m.text().slice(0, 400)));
		page.on('worker', (w) =>
			w.on('console', (m) => console.log('[worker]', m.text().slice(0, 400)))
		);
	}
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** A chapter's first page, once its image has really drawn. */
export async function drawn(page: Page) {
	const img = page.getByRole('img', { name: 'Page 1', exact: true }).first();
	await expect(img).toBeVisible({ timeout: 30_000 });
	await expect
		.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 30_000 })
		.toBe(40);
}

/*
 * A box's laid-out size, not its bounding box. A screen arriving slides in
 * sideways and a sheet rises (src/lib/styles/motion.css), each on `translate`,
 * and a bounding box read mid-move is mapped through it in floats: a 52px cell
 * reads 51.999996185302734. `offsetWidth` and `offsetHeight` are the layout
 * box, which for a box in flow no transform moves. Every box the cases measure
 * is in flow (none is `position: fixed`), which is why their sizes need no wait
 * for the screen to come to rest. A fixed element inside the screen is laid out
 * against the sliding screen, its containing block while it has a translate
 * (motion.css), so its size would wait. They are whole pixels: a box laid out
 * 67.78px tall reads 68, so a size here is asserted to the pixel and no finer.
 */
export const height = (page: Page, selector: string) =>
	page
		.locator(selector)
		.first()
		.evaluate((e: HTMLElement) => e.offsetHeight);
export const width = (page: Page, selector: string) =>
	page
		.locator(selector)
		.first()
		.evaluate((e: HTMLElement) => e.offsetWidth);

export const minHeight = (page: Page, selector: string) =>
	page
		.locator(selector)
		.first()
		.evaluate((e) => getComputedStyle(e).minHeight);

/** Opens a series from ALL by its invented title. */
export async function openSeries(page: Page, title: string) {
	await page.goto('/?shelf=all');
	await ready(page);
	await page.locator('.grid .tile:visible', { hasText: title }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/);
}

/** A series' CHAPTERS list, one button per chapter. */
export const chapterRows = (page: Page) =>
	page.getByRole('region', { name: 'Chapters' }).getByRole('button', { name: /^\d+ Chapter / });
