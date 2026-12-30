import type { Page } from '@playwright/test';
import { expect } from '../fixtures';

/**
 * What has focus, read as its words, for the specs that walk a screen by the
 * pad and ask where it went: tv-series-sections, tv-tags, tv-servers,
 * tv-browse-recent, tv-series, tv-reader and tv-move (doc/TESTING.md, "Read
 * the focused thing's words through one helper").
 */

/**
 * The focused control's words, or null while focus is on no control of its
 * own: `<body>`'s text holds every row's, and so does a focused column or
 * sheet, so a poll on their words would pass with the pad on nothing. A
 * control is a link, a button, a field, a widget's role or a focus id (a list
 * row's button carries `entry-<id>`). A bare `[role]` is not one: that takes
 * dialogs and regions. The words are `innerText`, spaces collapsed: what is
 * drawn, not a hidden copy.
 */
export const focusedControl = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		const control = [
			'a[href]',
			'button',
			'input',
			'select',
			'textarea',
			'[data-focus-id]',
			...[
				'button',
				'link',
				'menuitem',
				'menuitemcheckbox',
				'menuitemradio',
				'option',
				'tab',
				'checkbox',
				'radio',
				'switch',
				'slider',
				'spinbutton',
				'treeitem',
				'gridcell'
			].map((r) => `[role="${r}"]`)
		].join(', ');
		if (!a || a === document.body || !a.matches(control)) return null;
		return a.innerText.trim().replace(/\s+/g, ' ');
	});

/**
 * `focusedControl`, taken to compare with a later read, or to read as words:
 * it fails here, as a null would equal a null there. A poll keeps the
 * nullable one, which waits for a control to come.
 */
export async function focusedControlNow(page: Page): Promise<string> {
	const words = await focusedControl(page);
	expect(words, 'the pad is on a control').not.toBeNull();
	return words!;
}
