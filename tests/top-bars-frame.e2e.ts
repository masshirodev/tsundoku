/**
 * Every screen's top bar stays at the window's top while the screen scrolls,
 * on every device (doc/LIBRARY.md, "It stays"), and the long lists have BACK
 * TO TOP with its own room under the last row. The library's is pinned in
 * `library-top-scroll.e2e.ts`, BROWSE's in `browse-top.e2e.ts`.
 */
import { expect, test } from './fixtures';

const SCREENS: [path: string, toTop: boolean][] = [
	['/history', true],
	['/highlights', true],
	['/search?q=a', true],
	['/import/log', true],
	['/words', false],
	['/help', false]
];

for (const [path, has] of SCREENS) {
	test(`${path}: the bar stays${has ? ', with BACK TO TOP' : ''}`, async ({ page }) => {
		await page.goto(path);
		const bar = page.locator('header.bar').first();
		await expect(bar).toBeVisible();
		await page.waitForLoadState('networkidle');
		// Long enough to scroll, whatever the seed has: a tall row under the bar.
		await bar.evaluate((e) => {
			const row = document.createElement('div');
			row.style.cssText = 'height: 4000px; flex-shrink: 0';
			e.after(row);
		});
		await page.evaluate(() => scrollTo({ top: innerHeight * 1.5, behavior: 'instant' }));
		await expect.poll(() => page.evaluate(() => scrollY > innerHeight)).toBe(true);
		expect(
			await bar.evaluate((h) => {
				const r = h.getBoundingClientRect();
				return {
					top: Math.round(r.top),
					over: h.contains(document.elementFromPoint(r.left + 10, r.top + r.height / 2))
				};
			})
		).toEqual({ top: 0, over: true });

		const top = page.getByRole('button', { name: 'BACK TO TOP ↑' });
		if (!has || test.info().project.name === 'tv') {
			await expect(top).toHaveCount(0);
			return;
		}
		await expect(top).toBeVisible();
		// At the page's end, the last row is clear of it: the cell stands over its own room.
		await page.evaluate(() =>
			scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
		);
		const end = await page.evaluate(() => {
			const r = document.querySelector('.room')!.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom, window: innerHeight };
		});
		expect(end.bottom).toBeCloseTo(end.window, 0);
		expect(end.top).toBeLessThanOrEqual((await top.boundingBox())!.y);
	});
}
