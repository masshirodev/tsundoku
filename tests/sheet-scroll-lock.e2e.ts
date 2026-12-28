import { expect, readerReady, test } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * The page holds still under an open sheet (src/lib/scroll-lock.ts): nothing
 * scrolls the library behind MORE on a phone. Every
 * sheet is the one Sheet component, so MORE stands for all of them. The
 * overlays that draw their own scrim take the same lock: FILTER stands
 * for the panels, READING over the strip for the readers' sheets. Read-only:
 * each cover is only opened and closed, the reader in incognito.
 */

const pageTop = (page: Page) => page.evaluate(() => window.scrollY);

/**
 * The strip's page under the middle of the screen, looked for through
 * whatever covers it (READING's sheet), as `stripSlotAt` finds the place
 * being read: its entry, its index, and its top on screen. On the strip,
 * `scrollY` is not the place: the chapter above arrives late and `keepPlace`
 * scrolls the window by its height so that nothing on screen moves.
 */
const pageUnderMiddle = (page: Page) =>
	page.evaluate(() => {
		for (const e of document.elementsFromPoint(innerWidth / 2, innerHeight / 2)) {
			const p = e.closest<HTMLElement>('[data-role="page"]');
			if (p?.closest('[data-role="strip"]'))
				return {
					entry: p.dataset.entry ?? '',
					index: p.dataset.index ?? '',
					top: p.getBoundingClientRect().top
				};
		}
		return null;
	});

/**
 * Until the strip is still: no `↓ LOADING` band left in it, and no kept
 * place (`tsundoku:kept-place`) for 500 ms. The kept places are counted from
 * an init script, so one that landed before this was asked is seen too.
 */
async function stripSettled(page: Page) {
	await expect(page.locator('[data-role="strip"]', { hasText: '↓ LOADING' })).toHaveCount(0);
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const at = (window as unknown as { keptAt?: number }).keptAt ?? 0;
					return performance.now() - at;
				}),
			{ timeout: 15_000 }
		)
		.toBeGreaterThan(500);
}
const rootOverflow = (page: Page) =>
	page.evaluate(() => getComputedStyle(document.documentElement).overflowY);

test('the library does not scroll under MORE, and scrolls again once it closes', async ({
	page
}, info) => {
	test.skip(info.project.name === 'desktop', 'The desktop has the sidebar: no MORE cell');
	const width = page.viewportSize()!.width;
	await page.setViewportSize({ width, height: 600 });
	await page.goto('/');
	await expect(page.locator('.grid .tile').first()).toBeVisible();

	await page.locator('[data-focus-id="library-more"]').click();
	const sheet = page.getByRole('dialog', { name: 'More' });
	await expect(sheet).toBeVisible();
	const before = await pageTop(page);

	// Over the scrim, above the sheet: where a finger would be.
	await page.mouse.move(width / 2, 40);
	await page.mouse.wheel(0, 600);
	// The lock itself, since a wheel alone can't speak for a touch drag on the phone.
	expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe(
		'hidden'
	);
	await page.waitForTimeout(150);
	expect(await pageTop(page)).toBe(before);

	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toBeHidden();
	expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('');
	await page.mouse.wheel(0, 600);
	await expect.poll(() => pageTop(page)).toBeGreaterThan(before);
});

test('the library does not scroll under FILTER, whose panel fits the screen and scrolls itself', async ({
	page
}) => {
	const width = page.viewportSize()!.width;
	await page.setViewportSize({ width, height: 600 });
	await page.goto('/');
	await expect(page.locator('.grid .tile').first()).toBeVisible();

	// Whichever FILTER this device draws: the KIND band's, or the desktop's top bar.
	const filter = page.locator('details.filter:visible').first();
	await filter.locator('summary').click();
	await expect(filter).toHaveAttribute('open', '');
	const panel = filter.getByRole('group', { name: 'Filters' });
	await expect(panel).toBeVisible();
	// Waited for, as the close below is: the lock follows the <details> through
	// the toggle task, which comes after the panel is drawn.
	await expect.poll(() => rootOverflow(page)).toBe('hidden');

	// Locked, the page can't bring the panel's foot into view, so the panel must
	// end on the screen and reach its foot by its own scroll.
	const box = (await panel.boundingBox())!;
	// A pixel's grace: opened low, the panel is brought into view to its foot,
	// which lands on a fraction (600.39 measured on the phone).
	expect(box.y + box.height).toBeLessThanOrEqual(601);
	const before = await pageTop(page);
	await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
	await page.mouse.wheel(0, 2000);
	await page.waitForTimeout(150);
	expect(await pageTop(page)).toBe(before);
	await expect(panel.getByText('✕ CLEAR ALL')).toBeInViewport();

	await filter.locator('summary').click();
	await expect(filter).not.toHaveAttribute('open', '');
	// Waited for, not read once: the panel follows its <details> through the
	// toggle event, which the browser queues as a task after the attribute
	// changes, and lets go of the page in the effect that follows. Read at
	// once, it was still "hidden" in 4 of 8 runs.
	await expect.poll(() => page.evaluate(() => document.documentElement.style.overflow)).toBe('');
	await page.mouse.wheel(0, 600);
	await expect.poll(() => pageTop(page)).toBeGreaterThan(before);
});

test('the top bar’s FILTER, left open as the window narrows past it, lets go of the page', async ({
	page
}, info) => {
	test.skip(info.project.name !== 'desktop', 'Only the desktop draws FILTER in the top bar');
	await page.goto('/');
	await expect(page.locator('.grid .tile').first()).toBeVisible();
	const desk = page.locator('.filter-desk details.filter');
	await desk.locator('summary').click();
	await expect(desk).toHaveAttribute('open', '');
	// Waited for, as in FILTER's case above: the lock comes after the toggle task.
	await expect.poll(() => rootOverflow(page)).toBe('hidden');

	// Below 1024px the top bar's cell and panel are hidden, still open: the
	// page is covered by nothing, so it must scroll.
	await page.setViewportSize({ width: 900, height: 900 });
	await expect(desk).toBeHidden();
	await expect.poll(() => rootOverflow(page)).not.toBe('hidden');

	// Wide again, the open panel is drawn again, and holds the page again.
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(desk).toBeVisible();
	await expect.poll(() => rootOverflow(page)).toBe('hidden');
});

test('the strip does not scroll under READING, and scrolls again once it closes', async ({
	page
}) => {
	test.setTimeout(60_000);
	await page.addInitScript(() =>
		addEventListener('tsundoku:kept-place', () => {
			(window as unknown as { keptAt?: number }).keptAt = performance.now();
		})
	);
	await page
		.context()
		.addCookies([{ name: 'tsundoku_incognito', value: '1', url: 'http://localhost' }]);
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: 'Sousou no Frieren' }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page.getByRole('link', { name: /▶/ }).first().click();
	await readerReady(page);

	// The strip (session state), from READING: the one mode that scrolls the page.
	await page.keyboard.press('Escape');
	await page.locator('footer[aria-label="Reader controls"] .cell.grow').click();
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	const vertical = sheet.getByRole('radio', { name: 'VERTICAL' });
	await vertical.click();
	await expect(vertical).toHaveAttribute('aria-checked', 'true');
	await expect(page.locator('.reader')).toHaveClass(/vertical/);
	await expect(sheet).toBeVisible();
	expect(await rootOverflow(page)).toBe('hidden');

	// What the case means is the page on screen, not `scrollY`: the chapter
	// above arrives after VERTICAL, and keeping the place scrolls the window by
	// its height while nothing on screen moves. Measuring the page under the
	// middle is the fix. Waiting for the strip to settle first only makes a keep
	// there rarer: with the check read from `scrollY` instead, a kept chapter
	// still landed between the wheel and the check on three of four devices.
	await stripSettled(page);
	const before = (await pageUnderMiddle(page))!;
	expect(before, 'a page under the middle').not.toBeNull();
	await page.mouse.move(page.viewportSize()!.width / 2, 20);
	await page.mouse.wheel(0, 600);
	await page.waitForTimeout(150);
	const held = (await pageUnderMiddle(page))!;
	expect([held.entry, held.index]).toEqual([before.entry, before.index]);
	expect(Math.abs(held.top - before.top), 'the page on screen moved').toBeLessThanOrEqual(1);

	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('');
	await page.mouse.wheel(0, 600);
	// The wheel moves the strip again: the page rises, or another is under the middle.
	await expect
		.poll(async () => {
			const now = await pageUnderMiddle(page);
			return (
				!!now &&
				(now.entry !== before.entry || now.index !== before.index || now.top < before.top - 100)
			);
		})
		.toBe(true);
});
