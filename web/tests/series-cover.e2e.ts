/**
 * A cover of the reader's own where the server is in the tab (doc/COVERS.md, "The
 * four ways"): a picture brought in pieces, cut, saved, drawn, kept through a
 * reload and undone, in Chromium and Firefox and on THIS PHONE; a photo stood
 * upright; what is refused by its bytes; and an address this browser may not read,
 * in its own words.
 *
 * The app is stood in for in the page, as web/app-bridge.js sees it. No phone has
 * drawn this. Every series is invented, and no real site is asked.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { backup } from '../../tests/helpers/mihon-fixture';

test.describe.configure({ timeout: 300_000 });
const SOON = { timeout: 60_000 };
const TITLE = 'Paper Lantern';
const RED = [224, 32, 32];
const GREEN = [32, 192, 64];
const BLUE = [32, 64, 224];

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
		timeout: 120_000
	});
	await expect(page.locator('#svelte-announcer')).toBeAttached(SOON);
}

async function library(context: BrowserContext, page: Page, baseURL: string) {
	const { origin } = new URL(baseURL);
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);
	const lantern = [
		[1, 2131019126180322627n],
		[2, '/series/lantern'],
		[3, TITLE],
		[8, 1],
		[
			16,
			[
				[1, '/chapters/lantern-1'],
				[2, 'Chapter 1'],
				[9, { f32: 1 }]
			]
		],
		[100, true]
	];
	await open(page, '/import');
	await page.getByLabel('The backup file').setInputFiles({
		name: 'app.mihon_2026-11-02_03-14.tachibk',
		mimeType: 'application/octet-stream',
		buffer: gzipSync(backup([], [lantern] as never))
	});
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 120_000 });
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 120_000
	});
	await open(page, '/?sort=title');
	await page.locator('.grid .tile', { hasText: TITLE }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/, SOON);
	return Number(/\/series\/(\d+)/.exec(page.url())![1]);
}

/** Bands along the longer side, with noise enough that a file of it takes several pieces. */
function bands(w: number, h: number, colours: number[][]) {
	const raw = Buffer.alloc(w * h * 3);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const c = colours[Math.floor((w >= h ? x / w : y / h) * colours.length)];
			const n = ((x * 7919 + y * 104_729) % 17) - 8;
			raw.set(
				c.map((v) => Math.max(0, Math.min(255, v + n))),
				(y * w + x) * 3
			);
		}
	return sharp(raw, { raw: { width: w, height: h, channels: 3 } });
}

/** The colour the app itself serves as the tile, at its middle. */
const served = (page: Page, id: number) =>
	page.evaluate(async (id) => {
		const r = await fetch(`/api/series/${id}/cover?now=${Math.random()}`);
		if (!r.ok) return String(r.status);
		const bitmap = await createImageBitmap(await r.blob());
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(bitmap, 0, 0);
		const [red, green, blue] = ctx.getImageData(bitmap.width / 2, bitmap.height / 2, 1, 1).data;
		const shape = (bitmap.height / bitmap.width).toFixed(2);
		return `${red > green && red > blue ? 'red' : green > blue ? 'green' : 'blue'} ${shape}`;
	}, id);

const picker = (page: Page) => page.locator('[data-cover-picker]');
const file = (buffer: Buffer, name: string) => ({ name, mimeType: 'image/png', buffer });

async function sets(page: Page, id: number) {
	await open(page, `/series/${id}/edit`);
	await page.locator('[data-cover-change]').click(SOON);
	const input = picker(page).locator('input[type=file]');

	await input.setInputFiles(
		file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'fake.png')
	);
	await expect(picker(page).locator('.err')).toContainText('FAKE.PNG IS NOT A PICTURE', SOON);
	const whole = await bands(900, 900, [RED]).png().toBuffer();
	await input.setInputFiles(file(whole.subarray(0, whole.length / 2), 'half.png'));
	await expect(picker(page).locator('.err')).toContainText('HALF.PNG IS CUT SHORT', SOON);

	await picker(page).locator('[data-way="address"]').click();
	await picker(page).getByLabel('ADDRESS').fill('https://pics.example/a.png');
	await picker(page).getByRole('button', { name: 'FETCH' }).click();
	await expect(picker(page).locator('.err')).toContainText('IT NEEDS THE TSUNDOKU FETCHER', SOON);
	await picker(page).getByLabel('ADDRESS').fill('http://192.168.1.20/a.png');
	await picker(page).getByRole('button', { name: 'FETCH' }).click();
	await expect(picker(page).locator('.err')).toContainText('ISN’T ON THE INTERNET', SOON);

	await picker(page).locator('[data-way="picture"]').click();
	// Stored on its side: upright it is tall, green above blue.
	const photo = await bands(1400, 700, [GREEN, BLUE])
		.withMetadata({ orientation: 6 })
		.jpeg({ quality: 100 })
		.toBuffer();
	expect(photo.length).toBeGreaterThan(300 * 1024);
	await input.setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
	await expect(picker(page)).toContainText('JPEG · 700 × 1400', SOON);
	const frame = picker(page).getByRole('slider');
	await expect(frame).toHaveAttribute('aria-orientation', 'vertical');
	await frame.focus();
	for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
	await expect(frame).toHaveAttribute('aria-valuenow', '100');
	await picker(page).getByRole('button', { name: 'USE THIS COVER' }).click();
	await page.getByRole('button', { name: /^SAVE( \d)?$/ }).click();
	await expect(page).toHaveURL(new RegExp(`/series/${id}(\\?.*)?$`), SOON);
	await expect(page.locator('.band', { hasText: 'EDITED · COVER' })).toBeVisible(SOON);
	expect(await served(page, id)).toBe('blue 1.45');
}

test('a picture of yours is cut, kept through a reload, and undone', async ({
	page,
	context,
	baseURL
}) => {
	const id = await library(context, page, baseURL!);
	await sets(page, id);
	await page.locator('.band').getByRole('button', { name: 'UNDO' }).click();
	await expect(page.locator('.band', { hasText: 'PUT BACK · THE COVER' })).toBeVisible(SOON);
	expect(await served(page, id)).toBe('404');
	await sets(page, id);
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
		timeout: 120_000
	});
	await expect.poll(() => served(page, id), SOON).toBe('blue 1.45');
	await open(page, `/series/${id}/edit`);
	await expect(page.locator('[data-cover-lines]')).toContainText('NOW A PICTURE OF YOURS', SOON);
});

test.describe('on THIS PHONE', () => {
	// The app is Android's WebView: Chromium, never Firefox.
	test.skip(({ browserName }) => browserName !== 'chromium', 'the app is a Chromium WebView');
	test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });

	test('the same, at 360 px', async ({ context, page, baseURL }) => {
		await context.addInitScript(() => {
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const [id] = text.split('\u0001');
					setTimeout(() => port.onmessage?.({ data: `${id}\u0001ERR nothing in this test` }));
				}
			};
			Object.assign(window, {
				tsundokuNative: port,
				TsundokuTV: {
					servers: () => '[]',
					welcome: () => undefined,
					open: () => undefined,
					holds: () => undefined,
					named: () => undefined
				}
			});
		});
		// The import's own button is covered at this width, so the library is filled at a computer's.
		await page.setViewportSize({ width: 1280, height: 800 });
		const id = await library(context, page, baseURL!);
		await page.setViewportSize({ width: 360, height: 780 });
		await sets(page, id);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360
		);
	});
});
