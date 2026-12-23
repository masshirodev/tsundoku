import type { Page } from '@playwright/test';

/**
 * Every finite animation in the document done: the screen's own arrival
 * slides it in (`[data-arrive]`, motion.css), and a box read mid-slide is
 * off by the slide (the disk line read 65px high, once in six on the desktop).
 *
 * Wider than `screenSettled` (`tests/fixtures.ts`), which waits on the route
 * view alone: the layout draws the save band's stack, a sheet's scrim and the
 * press layer's marks outside it. An endless animation (a spinner) is left
 * out, or the wait would never end.
 */
export async function animationsDone(page: Page): Promise<void> {
	await page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
				.map((a) => a.finished.catch(() => undefined))
		)
	);
}
