import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * MORE on a TV (TV-Series' bar; doc/TV.md, "The series screen"): the series'
 * rows the block under CONTINUE leaves out are one stop away, in the header,
 * not a DETAILS fold down the column. OK opens a 420px panel with ABOUT and
 * the rows in the fold's order; BACK closes it onto MORE; it is never
 * remembered. Runs in the `tv` project (960x540, no pointer), on Boku no
 * Kokoro no Yabai Yatsu, which no flow file writes; nothing here writes (DELETE's
 * sheet is opened and closed). MORE's mark is tv-series-lists'.
 */

const TITLE = 'Boku no Kokoro no Yabai Yatsu';

async function open(page: Page) {
	await page.goto('/?sort=title');
	// A tile tapped before the library has hydrated does nothing: tap again until the URL moves.
	await expect(async () => {
		await page.locator('.grid .tile', { hasText: TITLE }).first().click();
		await page.waitForURL(/\/series\/\d+/, { timeout: 2_000 });
	}).toPass({ timeout: 20_000 });
	await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
	await page.waitForLoadState('networkidle');
}

/** The header's MORE. Its name carries a mark when there is one, so it is found by its attribute. */
const more = (page: Page) => page.locator('header[aria-label="Series"] [data-more]');
const panel = (page: Page) => page.getByRole('dialog', { name: 'MORE', exact: true });
const onMore = (page: Page) =>
	page.evaluate(() => document.activeElement?.matches('[data-more]') ?? false);
const where = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		return {
			inPanel: !!a?.closest('section.panel'),
			inDetails: !!a?.closest('.details'),
			inSheet: !!a?.closest('[role="dialog"]'),
			text: a?.innerText?.trim().slice(0, 24) ?? ''
		};
	});
/** A panel rises from the right: measure it once its motion has ended. */
const settled = (page: Page) =>
	panel(page).evaluate((n) =>
		Promise.all(n.getAnimations({ subtree: true }).map((a) => a.finished))
	);

/** The rows' labels inside MORE's panel, top to bottom (LISTS' is its strip on a TV). */
const labels = (page: Page) =>
	panel(page).evaluate((n) =>
		[...n.querySelectorAll<HTMLElement>('.label, [data-row="lists"] .strip-l')]
			.filter((l) => l.getBoundingClientRect().height > 0)
			.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
			.map((l) => l.textContent?.replace(/\?/g, '').trim() ?? '')
	);

test.beforeEach(({ page }, info) => {
	void page;
	test.skip(info.project.name !== 'tv', 'the TV’s header');
});

test('MORE is in the header at its right end; no DETAILS line, and nothing in the rows in place is a stop', async ({
	page
}) => {
	await open(page);
	await expect(more(page)).toBeVisible();
	await expect(more(page)).toHaveText('MORE');
	const cell = (await more(page).boundingBox())!;
	const bar = (await page.locator('header[aria-label="Series"]').boundingBox())!;
	expect(Math.round(cell.x + cell.width)).toBe(Math.round(bar.x + bar.width));
	await expect(page.locator('[data-row="details"]')).toBeHidden();
	await expect(page.locator('.panel [data-details]')).toBeHidden();
	// ↓ from the top of the column to its end: every stop is the column's own, none in the rows in place.
	const path: string[] = [];
	for (let i = 0; i < 20; i++) {
		await page.keyboard.press('ArrowDown');
		const w = await where(page);
		expect(w.inDetails, `a stop in the rows in place: ${w.text}`).toBe(false);
		if (path.at(-1) === w.text) break;
		path.push(w.text);
	}
	expect(path.length).toBeGreaterThan(2);
});

test('OK on MORE opens a 420px panel, ABOUT then the rows in the fold’s order; BACK closes it onto MORE', async ({
	page
}) => {
	await open(page);
	await more(page).focus();
	await page.keyboard.press('Enter');
	await expect(panel(page)).toBeVisible();
	await settled(page);
	expect(Math.round((await panel(page).boundingBox())!.width)).toBe(420);
	await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
	// Focus is inside, on the panel's first stop.
	await expect.poll(async () => (await where(page)).inSheet).toBe(true);
	const got = await labels(page);
	// ABOUT first, then the fold's order; DOWNLOAD and SHELVES are the block's panels.
	const ORDER = [
		'ABOUT',
		'LANGUAGE',
		'KIND',
		'DIRECTION',
		'LAYOUT',
		'OCR',
		'WORDS',
		'SCANLATOR',
		'LISTS',
		'SEASONS',
		'COVER',
		'SOURCE',
		'TAGS',
		'EDITIONS',
		'FOLDED',
		'FILE',
		'PHONE'
	];
	expect(got[0]).toBe('ABOUT');
	for (const l of ['DIRECTION', 'LISTS', 'TAGS', 'FILE']) expect(got).toContain(l);
	expect(
		got.filter((l) => !ORDER.includes(l)),
		JSON.stringify(got)
	).toEqual([]);
	const at = got.map((l) => ORDER.indexOf(l));
	expect(at, JSON.stringify(got)).toEqual([...at].sort((a, b) => a - b));
	// Every row inside the panel's box, none cut.
	const out = await panel(page).evaluate((n) => {
		const box = n.getBoundingClientRect();
		const bad: string[] = [];
		for (const el of n.querySelectorAll<HTMLElement>(
			'.row, .lc, .label, .edit, [data-row="lists"] .c'
		)) {
			const r = el.getBoundingClientRect();
			if (r.width === 0) continue;
			const name = `${el.className} "${el.textContent?.trim().slice(0, 20)}"`;
			if (r.left < box.left - 1 || r.right > box.right + 1) bad.push(`outside: ${name}`);
			if (r.right > 960 - 48 + 1) bad.push(`past the safe margin: ${name}`);
			if (el.classList.contains('label') && el.scrollWidth > el.clientWidth + 1)
				bad.push(`cut: ${name}`);
		}
		return bad;
	});
	expect(out).toEqual([]);

	await page.keyboard.press('Escape');
	await expect(panel(page)).toHaveCount(0);
	await expect.poll(() => onMore(page)).toBe(true);
	await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
});

test('a row inside works from the pad: DELETE opens its sheet, BACK closes it and nothing is written', async ({
	page
}) => {
	await open(page);
	await more(page).focus();
	await page.keyboard.press('Enter');
	await expect(panel(page)).toBeVisible();
	const del = panel(page).getByRole('button', { name: 'DELETE', exact: true });
	// ↓ through the panel's stops to FILE's cells, then along them, as a remote does.
	for (let i = 0; i < 40; i++) {
		if (await page.evaluate(() => !!document.activeElement?.closest('.file-row'))) break;
		await page.keyboard.press('ArrowDown');
	}
	for (let i = 0; i < 4; i++) {
		if (await del.evaluate((n) => n === document.activeElement)) break;
		await page.keyboard.press('ArrowRight');
	}
	await expect(del).toBeFocused();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: /^DELETE/ });
	await expect(sheet).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
});

test('a TV has no way to the edit page: not in the bar, the panel or the rows', async ({
	page
}) => {
	await open(page);
	const way = page.locator('a[href$="/edit"]');
	await expect(way).toHaveCount(1);
	await expect(way).toBeHidden();
	await more(page).focus();
	await page.keyboard.press('Enter');
	await expect(panel(page)).toBeVisible();
	await expect(panel(page).getByRole('button', { name: 'RENAME' })).toHaveCount(0);
	await expect(panel(page).locator('a[href$="/edit"]')).toHaveCount(0);
});

test('the pad reaches MORE: → from ← LIBRARY, and ↑ from the list’s first row', async ({
	page
}) => {
	await open(page);
	await page.locator('header[aria-label="Series"] .back').focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => onMore(page)).toBe(true);
	// From the list: ↑ off its first row is the bar above the list, MORE at its right.
	await page.locator('.list-col .entry-btn').first().focus();
	for (let i = 0; i < 6 && !(await onMore(page)); i++) await page.keyboard.press('ArrowUp');
	expect(await onMore(page)).toBe(true);
});

test('a reload opens MORE closed', async ({ page }) => {
	await open(page);
	await more(page).focus();
	await page.keyboard.press('Enter');
	await expect(panel(page)).toBeVisible();
	await page.reload();
	await expect(more(page)).toBeVisible();
	await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
	await expect(panel(page)).toHaveCount(0);
});
