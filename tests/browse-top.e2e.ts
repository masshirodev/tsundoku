/**
 * BROWSE's bars on a desktop (doc/BROWSE.md, "A source's page"): they stay at
 * the window's top while the list scrolls, as the library's does, and a
 * source's page has BACK TO TOP a screen down, but not while selecting or with
 * FILTER open, whose own buttons have that corner.
 */
import { devices, type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { SOURCES } from './browse-world';

// Low, so the fake source's few series are more than a screen.
test.use({ ...devices['Desktop Chrome'], viewport: { width: 1200, height: 600 } });

const toTop = (page: Page) => page.getByRole('button', { name: 'BACK TO TOP ↑' });

/** Scrolls down with room to: the fake source's one page of series may not fill two screens. */
async function down(page: Page, to: string) {
	await page.evaluate((sel) => {
		document.querySelector<HTMLElement>(sel)!.style.minHeight = '3000px';
		scrollTo({ top: 1000, behavior: 'instant' });
	}, to);
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(1000);
}

const barAtTop = (page: Page, label: string) =>
	page.locator(`header[aria-label="${label}"]`).evaluate((h) => {
		const r = h.getBoundingClientRect();
		return {
			top: Math.round(r.top),
			over: h.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
		};
	});

test('a source’s bar stays on a desktop, and BACK TO TOP takes the page back', async ({ page }) => {
	await page.goto(`/browse/${SOURCES.open.id}`);
	await expect(page.getByRole('button', { name: 'SELECT' })).toBeVisible();
	await expect(toTop(page)).toHaveCount(0);
	await down(page, '.screen');
	expect(await barAtTop(page, `${SOURCES.open.name} in BROWSE`)).toEqual({ top: 0, over: true });

	await expect(toTop(page)).toBeVisible();
	const cell = (await toTop(page).boundingBox())!;
	expect(Math.round(cell.y + cell.height)).toBe(600);
	await toTop(page).click();
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
	await expect(toTop(page)).toHaveCount(0);
	// The keyboard's focus went up to the bar with the page.
	expect(
		await page.evaluate(() => !!document.activeElement?.closest('header[aria-label$="in BROWSE"]'))
	).toBe(true);

	// Selecting: the bar that replaces it stays, and the corner is the bulk bar's.
	await page.getByRole('button', { name: 'SELECT' }).click();
	await down(page, '.screen');
	expect(await barAtTop(page, 'Selection')).toEqual({ top: 0, over: true });
	await expect(toTop(page)).toHaveCount(0);
});

test('BACK TO TOP is not drawn while FILTER is open', async ({ page }) => {
	await page.goto(`/browse/${SOURCES.open.id}?panel=1`);
	await expect(page.getByRole('button', { name: 'SELECT' })).toBeVisible();
	await down(page, '.screen');
	await expect(toTop(page)).toHaveCount(0);
});

test('BROWSE’s own bar stays on a desktop, with KIND right under it', async ({ page }) => {
	await page.goto('/browse');
	await expect(page.locator('header[aria-label="BROWSE"]')).toBeVisible();
	await down(page, '.screen');
	expect(await barAtTop(page, 'BROWSE')).toEqual({ top: 0, over: true });
	// No gap between them for the rows to show through.
	const gap = await page.evaluate(
		() =>
			document.querySelector('.kinds')!.getBoundingClientRect().top -
			document.querySelector('header[aria-label="BROWSE"]')!.getBoundingClientRect().bottom
	);
	expect(Math.abs(gap)).toBeLessThanOrEqual(1);
	await expect(toTop(page)).toBeVisible();
});

test('EXTENSIONS’ bar stays on a desktop, with BACK TO TOP', async ({ page }) => {
	await page.goto('/browse/extensions');
	await expect(page.locator('header[aria-label="EXTENSIONS"]')).toBeVisible();
	await down(page, '.screen');
	expect(await barAtTop(page, 'EXTENSIONS')).toEqual({ top: 0, over: true });
	await toTop(page).click();
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});
