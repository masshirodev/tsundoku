import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { resetEngine, SOURCES } from './browse-world';

/**
 * A series just added shows its cover on the screen ADD leads to, with no reload
 * (doc/COVERS.md, "Right after ADD"): it is fetched off the request, a moment
 * after the series is written. The fake source has a cover for these two alone.
 */

test.beforeEach(async () => {
	await resetEngine();
});

const previewOf = (path: string) =>
	`/downloads/source/${SOURCES.open.id}~${Buffer.from(path).toString('base64url')}`;

async function add(page: Page, path: string) {
	await page.goto(previewOf(path));
	await page
		.getByRole('button', { name: /ADD TO LIBRARY/ })
		.first()
		.click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	return new URL(page.url()).pathname.split('/').pop()!;
}

const cover = (page: Page) => page.locator('a.cover, button.cover, .cover').first();

for (const speed of ['quick', 'slow'] as const)
	test(`a ${speed} cover arrives on the new series’ screen by itself`, async ({ page }) => {
		let loads = 0;
		page.on('request', (r) => (loads += /__data\.json/.test(r.url()) ? 1 : 0));
		const id = await add(page, `/manga/covered-${speed}`);
		await expect(cover(page)).toHaveAttribute(
			'style',
			new RegExp(`/api/series/${id}/cover\\?v=\\d+`),
			{ timeout: 10_000 }
		);
		// Once it is there, the screen stops looking.
		const then = loads;
		await page.waitForTimeout(1500);
		expect(loads).toBe(then);
		// And the library has it on its tile.
		await page.goto('/?sort=added');
		await expect(page.locator(`[style*="/api/series/${id}/cover"]`).first()).toBeAttached();
	});
