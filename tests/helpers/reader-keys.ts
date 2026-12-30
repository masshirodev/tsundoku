import type { Page } from '@playwright/test';
import { expect } from '../fixtures';

/**
 * A reader's chrome walked by keys, as a computer's keyboard walks it: the
 * way a sheet is opened by a key, so the focus layer hands it focus
 * (`handOff`, doc/FOCUS.md). `tests/focus-hjkl.e2e.ts` opens each reader's
 * settings and the text reader's CONTENTS this way, and
 * `tests/text-reader-flow.e2e.ts` reads every frame of CONTENTS rising so
 * opened.
 */

/**
 * Escape brings the chrome; Tab until `name` has focus. Escape is a toggle,
 * and a pointer at the screen's top or bottom edge brings the chrome up by
 * itself (`hoverAction`, src/lib/reader/reader.ts). Playwright's mouse rests
 * at 0,0, which the browser reports as a move of its own, so a reader
 * listening by then has the chrome up already, and Escape would put it away.
 * The pointer goes to the middle first, which puts away what it brought up,
 * and Escape starts from the chrome down.
 */
export async function tabTo(page: Page, name: RegExp) {
	const view = page.viewportSize()!;
	await page.mouse.move(view.width / 2, view.height / 2);
	await expect(page.locator('footer.bottom')).toBeHidden();
	await page.keyboard.press('Escape');
	await expect(page.locator('footer.bottom')).toBeVisible();
	for (let i = 0; i < 20; i++) {
		const label = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			if (!el || el === document.body) return '';
			return el.getAttribute('aria-label') ?? el.textContent ?? '';
		});
		if (name.test(label.replace(/\s+/g, ' ').trim())) break;
		await page.keyboard.press('Tab');
	}
	await expect(page.locator(':focus')).toHaveText(name);
}

/** `tabTo`, then Enter on it. */
export async function enterOn(page: Page, name: RegExp) {
	await tabTo(page, name);
	await page.keyboard.press('Enter');
}
