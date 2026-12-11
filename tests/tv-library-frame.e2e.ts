// The shared `page.goto` waits for hydration (tests/fixtures.ts); the
// generator's own import clicks server-rendered markup and, under the tv
// project's parallelism, lands before SvelteKit has answered.
import { expect, test } from './fixtures';

/**
 * Library on a TV, in a real browser.
 *
 * Generated from the design's mock, and
 * checked in deliberately. These assert the frame and the measurements — the
 * part visual review reliably misses. The numbers are hand-set in the mock and
 * do not round to a spacing ladder, so a later pass that tidies them would
 * silently redraw the screen. That is what this is here to stop; it is not
 * pedantry.
 *
 * Regenerating overwrites this file. Hand edits belong in a sibling spec.
 */

const base = process.env.PLAYWRIGHT_BASE_URL ?? '';

const SEL = {
	frame: 'body',
	searchCell: '.search-hint',
	continueGrid: '.cont',
	shelfTab: '.tabs nav .tab:nth-child(1)',
	coverGrid: '.grid'
};

test('Library on a TV: frame matches the design', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.frame)).toBeVisible();

	const frameStyle = await page.locator(SEL.frame).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display
		};
	});
	expect(frameStyle.display).toBe('block');
});

test('Library on a TV: searchCell matches the design', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.searchCell)).toBeVisible();

	const searchCellStyle = await page.locator(SEL.searchCell).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display,
			alignItems: cs.alignItems,
			justifyContent: cs.justifyContent,
			rowGap: cs.rowGap,
			columnGap: cs.columnGap,
			borderLeftWidth: cs.borderLeftWidth,
			fontWeight: cs.fontWeight,
			letterSpacing: cs.letterSpacing
		};
	});
	expect(searchCellStyle.display).toBe('flex');
	expect(searchCellStyle.alignItems).toBe('center');
	expect(searchCellStyle.justifyContent).toBe('flex-start');
	expect(searchCellStyle.rowGap).toBe('10px');
	expect(searchCellStyle.columnGap).toBe('10px');
	expect(searchCellStyle.borderLeftWidth).toBe('0px');
	expect(searchCellStyle.fontWeight).toBe('400');
	expect(searchCellStyle.letterSpacing).toBe('0.32px');
});

test('Library on a TV: continueGrid matches the design', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.continueGrid)).toBeVisible();

	// grid-template-columns: repeat(3, minmax(0px, 1fr)) — needs a hand-written assertion (repeat/minmax).

	const continueGridStyle = await page.locator(SEL.continueGrid).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display,
			rowGap: cs.rowGap,
			columnGap: cs.columnGap,
			borderTopWidth: cs.borderTopWidth,
			borderRightWidth: cs.borderRightWidth,
			borderBottomWidth: cs.borderBottomWidth,
			borderLeftWidth: cs.borderLeftWidth
		};
	});
	expect(continueGridStyle.display).toBe('grid');
	expect(continueGridStyle.rowGap).toBe('1px');
	expect(continueGridStyle.columnGap).toBe('1px');
	expect(continueGridStyle.borderTopWidth).toBe('1px');
	expect(continueGridStyle.borderRightWidth).toBe('1px');
	expect(continueGridStyle.borderBottomWidth).toBe('1px');
	expect(continueGridStyle.borderLeftWidth).toBe('1px');
});

test('Library on a TV: shelfTab matches the design', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.shelfTab)).toBeVisible();

	const shelfTabStyle = await page.locator(SEL.shelfTab).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display,
			alignItems: cs.alignItems,
			rowGap: cs.rowGap,
			columnGap: cs.columnGap
		};
	});
	expect(shelfTabStyle.display).toBe('flex');
	expect(shelfTabStyle.alignItems).toBe('center');
	expect(shelfTabStyle.rowGap).toBe('8px');
	expect(shelfTabStyle.columnGap).toBe('8px');
});

test('Library on a TV: coverGrid matches the design', async ({ page }) => {
	await page.goto(`${base}/`);
	await expect(page.locator(SEL.coverGrid)).toBeVisible();

	// authored as: 142.828px 142.828px 142.828px 142.844px 142.828px 142.828px
	const coverGridTracks = (
		(await page
			.locator(SEL.coverGrid)
			.evaluate((node) => getComputedStyle(node).gridTemplateColumns)) as string
	).split(' ');
	expect(coverGridTracks).toHaveLength(6);
	expect(Math.round(parseFloat(coverGridTracks[0]))).toBe(143);
	expect(Math.round(parseFloat(coverGridTracks[1]))).toBe(143);
	expect(Math.round(parseFloat(coverGridTracks[2]))).toBe(143);
	expect(Math.round(parseFloat(coverGridTracks[3]))).toBe(143);
	expect(Math.round(parseFloat(coverGridTracks[4]))).toBe(143);
	expect(Math.round(parseFloat(coverGridTracks[5]))).toBe(143);

	const coverGridStyle = await page.locator(SEL.coverGrid).evaluate((node) => {
		const cs = getComputedStyle(node);
		return {
			display: cs.display,
			rowGap: cs.rowGap,
			columnGap: cs.columnGap,
			borderTopWidth: cs.borderTopWidth,
			borderRightWidth: cs.borderRightWidth,
			borderBottomWidth: cs.borderBottomWidth,
			borderLeftWidth: cs.borderLeftWidth
		};
	});
	expect(coverGridStyle.display).toBe('grid');
	expect(coverGridStyle.rowGap).toBe('1px');
	expect(coverGridStyle.columnGap).toBe('1px');
	expect(coverGridStyle.borderTopWidth).toBe('1px');
	expect(coverGridStyle.borderRightWidth).toBe('1px');
	expect(coverGridStyle.borderBottomWidth).toBe('1px');
	expect(coverGridStyle.borderLeftWidth).toBe('1px');
});

/**
 * Hand-written beside the generated cases: the CONTINUE label's
 * OPEN · HISTORY → cell on a TV, where the rows under it are inset by the
 * safe margin and framed. The cell stops at the safe line, over the frame's
 * right side, and closes its end there (doc/design/README.md, "Cell" and
 * "Departures"), read off the rects and the borders as drawn.
 */
test('Library on a TV: the HISTORY cell ends on the CONTINUE frame, closed', async ({ page }) => {
	await page.goto(`${base}/`);
	const cell = page.getByRole('link', { name: /OPEN · HISTORY →/ });
	await expect(cell).toBeVisible();
	const got = await cell.evaluate((n) => {
		const probe = document.createElement('i');
		probe.style.color = 'var(--line-1)';
		n.appendChild(probe);
		const line1 = getComputedStyle(probe).color;
		probe.remove();
		const cs = getComputedStyle(n);
		const cont = document.querySelector('.cont-section > .cont')!;
		return {
			line1,
			left: [cs.borderLeftWidth, cs.borderLeftColor],
			right: [cs.borderRightWidth, cs.borderRightColor],
			cell: n.getBoundingClientRect().toJSON(),
			cont: cont.getBoundingClientRect().toJSON()
		};
	});
	expect(Math.abs(got.cell.right - got.cont.right)).toBeLessThan(0.05);
	expect(Math.abs(got.cell.bottom - got.cont.top)).toBeLessThan(0.05);
	expect(got.left).toEqual(['1px', got.line1]);
	expect(got.right).toEqual(['1px', got.line1]);
});
