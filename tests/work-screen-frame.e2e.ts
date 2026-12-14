import type { Page } from '@playwright/test';
import { expect, hydrated, test } from './fixtures';

/**
 * The Work screen, in a real browser.
 *
 * Generated from the design's mock, and
 * checked in deliberately. These assert the frame and the measurements — the
 * part visual review reliably misses. The numbers are hand-set in the mock and
 * do not round to a spacing ladder, so a later pass that tidies them would
 * silently redraw the screen. That is what this is here to stop; it is not
 * pedantry.
 *
 * Regenerating overwrites the measurements: the lookup of the seed's Work, and
 * the hand-written notes at its end, must be added back (doc/WORKS.md).
 */

/**
 * The seed's Work (`WORK_NAME` in src/lib/server/fixtures.ts), on the shared
 * preview every project reads: three manga parts, read through, in progress
 * and unstarted. Nothing here writes (UNGROUP is measured, never
 * pressed), so the file needs no database of its own. This lookup is
 * hand-written; regenerating the assertions below drops it (doc/WORKS.md,
 * "The frames").
 */
const WORK = 'Kamome Tetsudou';

/** Opens the seed's Work from its library tile, as a reader would. */
async function openSeededWork(page: Page): Promise<void> {
	await page.goto('/');
	await hydrated(page);
	await page.locator('.grid .tile.work', { hasText: WORK }).click();
	await page.waitForURL(/\/work\/\d+/);
	await expect(page.locator('.ident h1')).toHaveText(WORK);
}

const SEL = {
	bar: '.bar',
	panel: '.panel',
	ident: '.ident',
	names: '.names',
	cta: '.panel .cta',
	prow: '.panel .prow',
	lhead: '.lhead',
	part: '.run .part',
	partNo: '.run .part .no',
	partBody: '.run .part .body',
	partText: '.run .part .tx',
	partStatus: '.run .part .st',
	partGo: '.run .part .go'
};

// No node at div > nav — the design changed shape; re-extract.

test('The Work screen: panel matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.panel).first()).toBeVisible();

	const panelStyle = await page
		.locator(SEL.panel)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				borderRightWidth: cs.borderRightWidth
			};
		});
	expect(panelStyle.display).toBe('flex');
	expect(panelStyle.flexDirection).toBe('column');
	expect(panelStyle.borderRightWidth).toBe('1px');
});

test('The Work screen: ident matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.ident).first()).toBeVisible();

	const identStyle = await page
		.locator(SEL.ident)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingTop: cs.paddingTop,
				paddingRight: cs.paddingRight,
				paddingBottom: cs.paddingBottom,
				paddingLeft: cs.paddingLeft
			};
		});
	expect(identStyle.display).toBe('flex');
	expect(identStyle.rowGap).toBe('24px');
	expect(identStyle.columnGap).toBe('24px');
	expect(identStyle.paddingTop).toBe('24px');
	expect(identStyle.paddingRight).toBe('24px');
	expect(identStyle.paddingBottom).toBe('24px');
	expect(identStyle.paddingLeft).toBe('24px');
});

test('The Work screen: names matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.names).first()).toBeVisible();

	const namesStyle = await page
		.locator(SEL.names)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap
			};
		});
	expect(namesStyle.display).toBe('flex');
	expect(namesStyle.flexDirection).toBe('column');
	expect(namesStyle.rowGap).toBe('10px');
	expect(namesStyle.columnGap).toBe('10px');
});

test('The Work screen: cta matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.cta).first()).toBeVisible();

	const ctaStyle = await page
		.locator(SEL.cta)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				justifyContent: cs.justifyContent,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingRight: cs.paddingRight,
				paddingLeft: cs.paddingLeft,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight,
				letterSpacing: cs.letterSpacing
			};
		});
	expect(ctaStyle.display).toBe('flex');
	expect(ctaStyle.alignItems).toBe('center');
	expect(ctaStyle.justifyContent).toBe('space-between');
	expect(ctaStyle.rowGap).toBe('12px');
	expect(ctaStyle.columnGap).toBe('12px');
	expect(ctaStyle.paddingRight).toBe('24px');
	expect(ctaStyle.paddingLeft).toBe('24px');
	expect(ctaStyle.fontSize).toBe('15px');
	expect(ctaStyle.fontWeight).toBe('500');
	expect(ctaStyle.letterSpacing).toBe('0.6px');
});

test('The Work screen: prow matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.prow).first()).toBeVisible();

	const prowStyle = await page
		.locator(SEL.prow)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				borderBottomWidth: cs.borderBottomWidth,
				minHeight: cs.minHeight
			};
		});
	expect(prowStyle.display).toBe('flex');
	expect(prowStyle.alignItems).toBe('stretch');
	expect(prowStyle.borderBottomWidth).toBe('1px');
	expect(prowStyle.minHeight).toBe('64px');
});

test('The Work screen: lhead matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.lhead).first()).toBeVisible();

	const lheadStyle = await page
		.locator(SEL.lhead)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				justifyContent: cs.justifyContent,
				borderBottomWidth: cs.borderBottomWidth,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight,
				letterSpacing: cs.letterSpacing
			};
		});
	expect(lheadStyle.display).toBe('flex');
	expect(lheadStyle.alignItems).toBe('stretch');
	expect(lheadStyle.justifyContent).toBe('space-between');
	expect(lheadStyle.borderBottomWidth).toBe('1px');
	expect(lheadStyle.fontSize).toBe('13px');
	expect(lheadStyle.fontWeight).toBe('500');
	expect(lheadStyle.letterSpacing).toBe('0.78px');
});

test('The Work screen: part matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.part).first()).toBeVisible();

	const partStyle = await page
		.locator(SEL.part)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				borderBottomWidth: cs.borderBottomWidth,
				minHeight: cs.minHeight
			};
		});
	expect(partStyle.display).toBe('flex');
	expect(partStyle.alignItems).toBe('stretch');
	expect(partStyle.borderBottomWidth).toBe('1px');
	expect(partStyle.minHeight).toBe('128px');
});

test('The Work screen: partNo matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.partNo).first()).toBeVisible();

	const partNoStyle = await page
		.locator(SEL.partNo)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				alignItems: cs.alignItems,
				justifyContent: cs.justifyContent,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				borderRightWidth: cs.borderRightWidth,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight
			};
		});
	expect(partNoStyle.display).toBe('flex');
	expect(partNoStyle.flexDirection).toBe('column');
	expect(partNoStyle.alignItems).toBe('center');
	expect(partNoStyle.justifyContent).toBe('center');
	expect(partNoStyle.rowGap).toBe('4px');
	expect(partNoStyle.columnGap).toBe('4px');
	expect(partNoStyle.borderRightWidth).toBe('1px');
	expect(partNoStyle.fontSize).toBe('18px');
	expect(partNoStyle.fontWeight).toBe('500');
});

test('The Work screen: partBody matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.partBody).first()).toBeVisible();

	const partBodyStyle = await page
		.locator(SEL.partBody)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingTop: cs.paddingTop,
				paddingRight: cs.paddingRight,
				paddingBottom: cs.paddingBottom,
				paddingLeft: cs.paddingLeft
			};
		});
	expect(partBodyStyle.display).toBe('flex');
	expect(partBodyStyle.alignItems).toBe('center');
	expect(partBodyStyle.rowGap).toBe('18px');
	expect(partBodyStyle.columnGap).toBe('18px');
	expect(partBodyStyle.paddingTop).toBe('14px');
	expect(partBodyStyle.paddingRight).toBe('20px');
	expect(partBodyStyle.paddingBottom).toBe('14px');
	expect(partBodyStyle.paddingLeft).toBe('20px');
});

test('The Work screen: partText matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.partText).first()).toBeVisible();

	const partTextStyle = await page
		.locator(SEL.partText)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap
			};
		});
	expect(partTextStyle.display).toBe('flex');
	expect(partTextStyle.flexDirection).toBe('column');
	expect(partTextStyle.rowGap).toBe('7px');
	expect(partTextStyle.columnGap).toBe('7px');
});

test('The Work screen: partStatus matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.partStatus).first()).toBeVisible();

	const partStatusStyle = await page
		.locator(SEL.partStatus)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				flexDirection: cs.flexDirection,
				alignItems: cs.alignItems,
				justifyContent: cs.justifyContent,
				rowGap: cs.rowGap,
				columnGap: cs.columnGap,
				paddingRight: cs.paddingRight,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight,
				letterSpacing: cs.letterSpacing
			};
		});
	expect(partStatusStyle.display).toBe('flex');
	expect(partStatusStyle.flexDirection).toBe('column');
	expect(partStatusStyle.alignItems).toBe('flex-end');
	expect(partStatusStyle.justifyContent).toBe('center');
	expect(partStatusStyle.rowGap).toBe('6px');
	expect(partStatusStyle.columnGap).toBe('6px');
	expect(partStatusStyle.paddingRight).toBe('20px');
	expect(partStatusStyle.fontSize).toBe('13px');
	expect(partStatusStyle.fontWeight).toBe('500');
	expect(partStatusStyle.letterSpacing).toBe('0.52px');
});

test('The Work screen: partGo matches the design', async ({ page }) => {
	await openSeededWork(page);
	await expect(page.locator(SEL.partGo).first()).toBeVisible();

	const partGoStyle = await page
		.locator(SEL.partGo)
		.first()
		.evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				alignItems: cs.alignItems,
				justifyContent: cs.justifyContent,
				borderLeftWidth: cs.borderLeftWidth,
				fontWeight: cs.fontWeight
			};
		});
	expect(partGoStyle.display).toBe('flex');
	expect(partGoStyle.alignItems).toBe('center');
	expect(partGoStyle.justifyContent).toBe('center');
	expect(partGoStyle.borderLeftWidth).toBe('1px');
	expect(partGoStyle.fontWeight).toBe('500');
});

/**
 * Hand-written: the generator asserts no width, and the 440px panel beside the
 * run is the series screen's frame (Work-Screen; the same frame as
 * src/routes/series/[id]/+page.svelte). This is the number that makes the
 * screen the series screen rather than a wide page.
 */
test("The Work screen: the panel is the series screen's 440px", async ({ page }) => {
	await openSeededWork(page);
	const width = await page
		.locator('.panel')
		.evaluate((node) => Math.round(node.getBoundingClientRect().width));
	expect(width).toBe(440);
	// The run sits beside it, not under it, once there is room.
	await expect(page.locator('.work > .body')).toHaveCSS('flex-direction', 'row');
});

/**
 * Hand-written: the FILE row's UNGROUP is an `.lc` cell of one `.prow` in the
 * design's FILE row. It sits in a `<form>`, and a block form stretched by the row
 * left its button at the text's own height, pinned to the row's top; `.prow form
 * { display: flex }` is what lets it fill the cell. Height is what that bug
 * breaks, so the cell must be the row's height inside its bottom hairline (64px at
 * this viewport, 63 above the hairline) and start where it starts.
 */
test('The Work screen: UNGROUP fills the FILE row', async ({ page }) => {
	await openSeededWork(page);
	const ungroup = page.getByRole('button', { name: 'UNGROUP', exact: true });
	await expect(ungroup).toBeVisible();
	await expect(page.getByRole('button', { name: 'RENAME', exact: true })).toHaveCount(0);

	const box = (node: Element) => {
		const r = node.getBoundingClientRect();
		return { top: r.top, height: r.height, inner: node.clientHeight };
	};
	const row = await page
		.locator('.panel .prow')
		.filter({ has: page.locator('.lb', { hasText: /^FILE$/ }) })
		.evaluate(box);
	const ungroupBox = await ungroup.evaluate(box);

	expect(row.height).toBeCloseTo(64, 0);
	expect(ungroupBox.height).toBeCloseTo(row.inner, 0);
	expect(ungroupBox.top).toBeCloseTo(row.top, 0);
});

for (const lang of ['en', 'pt-BR'] as const)
	test(`The Work screen’s bar at 360 px holds ←, a long name and EDIT, ${lang}`, async ({
		page,
		context
	}) => {
		await openSeededWork(page);
		await context.addCookies([{ name: 'tsundoku_lang', value: lang, url: page.url() }]);
		await page.setViewportSize({ width: 360, height: 780 });
		await page.reload();
		const bar = page.locator('header[aria-label="Work"]');
		await bar
			.locator('.t')
			.evaluate((n) => (n.textContent = 'A Rather Long Name For A Run Of Many Parts, Complete'));
		const cells = await bar.evaluate((b) =>
			[...b.children].map((n) => {
				const r = n.getBoundingClientRect();
				return { left: r.left, right: r.right, cut: n.scrollWidth - n.clientWidth, h: r.height };
			})
		);
		expect(cells).toHaveLength(3);
		expect(cells[2].right).toBeCloseTo(360, 0);
		expect(cells[2].cut).toBeLessThanOrEqual(0);
		expect(cells[2].h).toBeGreaterThanOrEqual(44);
		expect(cells[0].cut).toBeLessThanOrEqual(0);
		for (const i of [1, 2]) expect(cells[i].left).toBeGreaterThanOrEqual(cells[i - 1].right - 0.5);
		// Some of the name is left to read.
		expect(cells[1].right - cells[1].left).toBeGreaterThan(110);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
	});
