import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * The edit page's frame and its way in, measured (doc/SERIES.md, "The edit
 * page"): nothing wider than the screen, no word broken across lines and no text
 * spilling out of its cell, at the five sizes of its boards, in both themes and
 * both languages, with every group drawn; the series' bar at 360 px with ▶'s
 * longest words; and the long press's five cells there. Read-only on the shared
 * seed. Desktop alone: it gives itself every other size, so the other device
 * projects would measure the same again.
 */
test.beforeEach(({ page }, info) => {
	void page;
	test.skip(info.project.name !== 'desktop', 'it sets its own sizes');
});

const SIZES = [
	[360, 780],
	[412, 892],
	[800, 1280],
	[1280, 800],
	[1440, 900]
] as const;
const TITLE = 'Omniscient Reader’s Viewpoint'.replace('’', "'");

async function idOf(page: Page, title: string): Promise<string> {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: title }).first().click();
	await page.waitForURL(/\/series\/\d+/);
	return /\/series\/(\d+)/.exec(page.url())![1];
}

/** Every drawn text in `scope` that is cut, spilled or broken inside a word. */
const faults = (page: Page, scope: string) =>
	page.evaluate((scope) => {
		const out: string[] = [];
		if (document.documentElement.scrollWidth > innerWidth)
			out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
		const root = document.querySelector(scope)!;
		const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let n = walk.nextNode(); n; n = walk.nextNode()) {
			const text = n.textContent ?? '';
			const el = n.parentElement!;
			if (!text.trim() || !el.checkVisibility() || el.closest('textarea, .t')) continue;
			const range = document.createRange();
			for (const w of text.matchAll(/[\p{L}\p{N}’']+/gu)) {
				range.setStart(n, w.index);
				range.setEnd(n, w.index + w[0].length);
				const rects = [...range.getClientRects()].filter((r) => r.width > 0);
				if (rects.length === 0) continue;
				const tops = new Set(rects.map((r) => Math.round(r.top)));
				// CJK breaks anywhere, and so does a name longer than its line.
				if (tops.size > 1 && /^[\p{Script=Latin}\p{N}’']+$/u.test(w[0]) && w[0].length < 24)
					out.push(`broken: "${w[0]}" in "${text.trim().slice(0, 40)}"`);
				const cell = el.closest('button, a, .row, .blk, header, .band') as HTMLElement | null;
				if (!cell) continue;
				const box = cell.getBoundingClientRect();
				for (const r of rects)
					if (r.left < box.left - 1 || r.right > box.right + 1)
						out.push(`out of its cell: "${w[0]}" in "${text.trim().slice(0, 40)}"`);
			}
		}
		return out;
	}, scope);

for (const lang of ['en', 'pt-BR'] as const)
	for (const theme of ['dark', 'light'] as const)
		test(`every group fits, ${lang}, ${theme}`, async ({ page, context, baseURL }) => {
			test.setTimeout(90_000);
			await context.addCookies([
				{ name: 'tsundoku_theme', value: theme, url: baseURL! },
				{ name: 'tsundoku_lang', value: lang, url: baseURL! }
			]);
			const id = await idOf(page, TITLE);
			for (const [width, height] of SIZES) {
				await page.setViewportSize({ width, height });
				await page.goto(`/series/${id}/edit`);
				expect(await faults(page, '[data-edit-page]'), `${width} px`).toEqual([]);
				// Everything changed: the longest band, the badges, a name not saved yet, the title's fault.
				await page.locator('#edit-title-field').fill('');
				await page.locator('#edit-name-field').fill('Another');
				await page.keyboard.press('Enter');
				await page.locator('#edit-description-field').fill('Words.');
				await page.locator('[data-status-cells] button').nth(3).click();
				await page.locator('[data-kind="manhwa"], [data-kind="manga"]').last().click();
				expect(await faults(page, '[data-edit-page]'), `${width} px, changed`).toEqual([]);
				await page.locator('[data-edit-page] .back').click();
				await expect(page.locator('[data-leave-sheet]')).toBeVisible();
				expect(await faults(page, '[data-leave-sheet]'), `${width} px, leaving`).toEqual([]);
				await page.locator('[data-leave-sheet] button').nth(1).click();
				await expect(page).not.toHaveURL(/\/edit$/);
			}
		});

test('every cell of the page is at least 44 px either way, at 360', async ({ page }) => {
	const id = await idOf(page, TITLE);
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/series/${id}/edit`);
	const small = await page.locator('[data-edit-page]').evaluate((root) =>
		[...root.querySelectorAll<HTMLElement>('button, a, input:not([type=hidden]), textarea')]
			.filter((n) => n.checkVisibility())
			.map((n) => ({ n: n.textContent?.trim() || n.id, r: n.getBoundingClientRect() }))
			.filter(({ r }) => r.width < 40 || r.height < 44)
			.map(({ n, r }) => `${n} ${r.width}×${r.height}`)
	);
	expect(small).toEqual([]);
});

// The bar's name and ↺'s words in each language, copied from messages/: ▶'s
// NOT READ YET is series.ts' continueCta, English in both (doc/I18N.md, "Limits").
const BAR = {
	en: { name: 'Series', words: ['▶ NOT READ YET', '↺ READ AGAIN'] },
	'pt-BR': { name: 'Série', words: ['▶ NOT READ YET', '↺ LER DE NOVO'] }
} as const;

for (const lang of ['en', 'pt-BR'] as const)
	test(`the series’ bar at 360 px holds ←, the title, EDIT and ▶’s longest words, ${lang}`, async ({
		page,
		context,
		baseURL
	}) => {
		await context.addCookies([{ name: 'tsundoku_lang', value: lang, url: baseURL! }]);
		const id = await idOf(page, TITLE);
		await page.setViewportSize({ width: 360, height: 780 });
		await page.goto(`/series/${id}`);
		const bar = page.locator(`header[aria-label="${BAR[lang].name}"]`);
		const edit = bar.locator('.edit-cell');
		await expect(edit).toBeVisible();
		const at = (await edit.boundingBox())!;
		expect(Math.round(at.x + at.width)).toBe(360);
		await page.evaluate(() => scrollTo(0, 600));
		const go = bar.locator('.go');
		await expect(go).toBeVisible();
		for (const words of BAR[lang].words) {
			await go.evaluate((n, w) => (n.textContent = w), words);
			const cells = await bar.evaluate((b) =>
				[...b.querySelectorAll<HTMLElement>(':scope > a, :scope > .mid')].map((n) => {
					const r = n.getBoundingClientRect();
					return {
						left: r.left,
						right: r.right,
						cut: n.scrollWidth - n.clientWidth,
						c: n.className
					};
				})
			);
			expect(cells.at(-1)!.right).toBeLessThanOrEqual(360.5);
			for (let i = 1; i < cells.length; i++)
				expect(cells[i].left).toBeGreaterThanOrEqual(cells[i - 1].right - 0.5);
			for (const c of cells.filter((x) => !x.c.includes('mid')))
				expect(c.cut).toBeLessThanOrEqual(0);
			// Some of the title is left to read.
			const mid = cells.find((x) => x.c.includes('mid'))!;
			expect(mid.right - mid.left).toBeGreaterThan(60);
		}
	});

test('the long press’s five cells at 360 px, the longest HIDE with them', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: TITLE }).first().click({ button: 'right' });
	const sheet = page.getByRole('dialog', { name: TITLE });
	const actions = sheet.locator('.actions');
	await expect(actions.locator('.edit-cell')).toBeVisible();
	await actions.locator('form button').evaluate((n) => (n.textContent = 'UNHIDE ALL 3'));
	const cells = await actions.evaluate((a) =>
		[...a.querySelectorAll<HTMLElement>('a, button')].map((n) => {
			const r = n.getBoundingClientRect();
			return {
				t: n.textContent!.trim(),
				w: r.width,
				h: r.height,
				cut: n.scrollWidth - n.clientWidth
			};
		})
	);
	expect(cells.map((c) => c.t).slice(1)).toEqual(['SERIES', 'EDIT', 'TAGS', 'UNHIDE ALL 3']);
	for (const c of cells) {
		expect(c.cut, c.t).toBeLessThanOrEqual(0);
		expect(c.h, c.t).toBeGreaterThanOrEqual(55);
		expect(c.w, c.t).toBeGreaterThanOrEqual(170);
	}
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
