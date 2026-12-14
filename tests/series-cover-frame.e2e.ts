import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { expect, test } from './fixtures';
import { revealOn } from './helpers/reveal';

/**
 * The cover picker and the edit page's COVER group, measured (doc/COVERS.md, "The
 * four ways"): nothing wider than the screen, no word broken, no text out of its
 * cell or under another, the cut and its tile whole, at the five sizes of the
 * boards, in both themes and both languages. Read-only on the shared seed: what a
 * way would bring is answered here, so nothing is kept. Desktop alone: it gives
 * itself every other size, so the other device projects would measure the same.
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

async function idOf(page: Page, title: string, exact = false): Promise<string> {
	await page.goto('/?sort=title');
	const tiles = page.locator('.grid .tile');
	await (
		exact
			? tiles.filter({ has: page.getByText(title, { exact: true }) })
			: tiles.filter({ hasText: title })
	)
		.first()
		.click();
	await page.waitForURL(/\/series\/\d+/);
	return /\/series\/(\d+)/.exec(page.url())![1];
}

const NAME = `${'c'.repeat(40)}.webp`;
/** Answers for what the picker brings: a wide picture, and one of each other way. */
async function standIn(page: Page) {
	const picture = (w: number, h: number) =>
		sharp({ create: { width: w, height: h, channels: 3, background: '#7a5c9e' } })
			.webp()
			.toBuffer();
	const wide = await picture(1920, 1080);
	const tall = await picture(400, 580);
	const image = (body: Buffer) => ({ status: 200, contentType: 'image/webp', body });
	await page.route('**/cover/picture/*', (r) => r.fulfill(image(wide)));
	await page.route('**/cover/has/*', (r) => r.fulfill(image(tall)));
	await page.route('**/cover/pick?*', (r) => {
		const q = new URL(r.request().url()).searchParams;
		if (r.request().method() === 'POST')
			return r.fulfill({
				json: {
					state: 'kept',
					host: 'pictures.a-long-host-name.example',
					picture: {
						name: NAME,
						width: 1920,
						height: 1080,
						came: { type: 'jpeg', width: 12_000, height: 6_750, bytes: 18_874_368 }
					}
				}
			});
		if (q.get('way') === 'has')
			return r.fulfill({
				json: {
					options: [
						{ key: 'source', from: 'source:ASURA SCANS UNOFFICIAL', now: true },
						{ key: 'link', from: 'link:ANILIST', now: false },
						...[1, 2, 3, 10].map((n) => ({ key: `epub-${n}`, from: `epub:VOL. ${n}`, now: false })),
						{ key: 'first', from: 'first:CH. 1', now: false }
					]
				}
			});
		return r.continue();
	});
}

/** Every drawn text in `scope` that is cut, spilled, broken inside a word, or drawn over another's. */
const faults = (page: Page, scope: string) =>
	page.evaluate((scope) => {
		const out: string[] = [];
		if (document.documentElement.scrollWidth > innerWidth)
			out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
		const root = document.querySelector(scope)!;
		const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const drawn: { el: Element; r: DOMRect; text: string }[] = [];
		for (let n = walk.nextNode(); n; n = walk.nextNode()) {
			const text = n.textContent ?? '';
			const el = n.parentElement!;
			if (!text.trim() || !el.checkVisibility() || el.closest('textarea, select, .t, .hand'))
				continue;
			const range = document.createRange();
			range.selectNodeContents(n);
			for (const r of range.getClientRects()) drawn.push({ el, r, text: text.trim().slice(0, 30) });
			for (const w of text.matchAll(/[\p{L}\p{N}’']+/gu)) {
				range.setStart(n, w.index);
				range.setEnd(n, w.index + w[0].length);
				const rects = [...range.getClientRects()].filter((r) => r.width > 0);
				if (rects.length === 0) continue;
				const tops = new Set(rects.map((r) => Math.round(r.top)));
				if (tops.size > 1 && /^[\p{Script=Latin}\p{N}’']+$/u.test(w[0]) && w[0].length < 24)
					out.push(`broken: "${w[0]}" in "${text.trim().slice(0, 40)}"`);
				const cell = el.closest(
					'button, a, .row, .blk, header, .band, .head'
				) as HTMLElement | null;
				if (!cell) continue;
				const box = cell.getBoundingClientRect();
				for (const r of rects)
					if (r.left < box.left - 1 || r.right > box.right + 1 || r.bottom > box.bottom + 1)
						out.push(`out of its cell: "${w[0]}" in "${text.trim().slice(0, 40)}"`);
			}
		}
		for (let i = 0; i < drawn.length; i++)
			for (let j = i + 1; j < drawn.length; j++) {
				const [a, b] = [drawn[i], drawn[j]];
				if (a.el === b.el) continue;
				const across = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
				const down = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
				// What scrolls under the pinned foot and head is not drawn over them.
				const fixed = (e: Element) => !!e.closest('.foot, .head, .ways, header, .band');
				if (across > 2 && down > 4 && fixed(a.el) === fixed(b.el))
					out.push(`"${a.text}" over "${b.text}"`);
			}
		return out;
	}, scope);

const PICKER = '[data-cover-picker]';
for (const lang of ['en', 'pt-BR'] as const)
	for (const theme of ['dark', 'light'] as const)
		test(`the picker and its cut fit, each way, ${lang}, ${theme}`, async ({
			page,
			context,
			baseURL
		}, info) => {
			test.setTimeout(180_000);
			await context.addCookies([
				{ name: 'tsundoku_theme', value: theme, url: baseURL! },
				{ name: 'tsundoku_lang', value: lang, url: baseURL! }
			]);
			// The seed's series of books is a hidden one.
			await revealOn(context);
			await standIn(page);
			const ids = {
				manga: await idOf(page, 'Omniscient Reader'),
				novel: await idOf(page, 'Mushoku Tensei'),
				books: await idOf(page, 'Kaori Mama', true)
			};
			const shot = (name: string) =>
				page.screenshot({ path: info.outputPath(`${name}-${lang}-${theme}.png`) });
			for (const [width, height] of SIZES) {
				await page.setViewportSize({ width, height });
				const open = async (id: string) => {
					await page.goto(`/series/${id}/edit`);
					await expect(page.locator('[data-cover-change]')).toBeEnabled();
					await page.locator('#edit-cover').scrollIntoViewIfNeeded();
				};
				const fits = async (what: string) => {
					expect(await faults(page, PICKER), `${width} px, ${what}`).toEqual([]);
					await shot(`${width}-${what}`);
				};
				const way = (name: string) => page.locator(`${PICKER} [data-way="${name}"]`).click();
				const picked = async (what: string) => {
					const frame = page.locator(`${PICKER} [role="slider"]`);
					await expect(frame).toBeVisible();
					await frame.scrollIntoViewIfNeeded();
					await fits(what);
					const tile = (await page.locator(`${PICKER} [data-cover-tile]`).boundingBox())!;
					expect(tile.height / tile.width).toBeCloseTo(1.45, 1);
				};

				await open(ids.manga);
				expect(await faults(page, '#edit-cover'), `${width} px`).toEqual([]);
				await page.locator('[data-cover-change]').click();
				await expect(page.locator(PICKER)).toBeVisible();
				await fits('picture');
				await page.locator(`${PICKER} input[type=file]`).setInputFiles({
					name: 'a_rather_long_name_for_a_scan_of_the_first_volume_2026.jpg',
					mimeType: 'image/jpeg',
					buffer: Buffer.from('x')
				});
				await picked('picture-cut');
				await way('address');
				await page.locator('#cover-address').fill('https://example.org/covers/hwasan-vol1.jpg');
				await page.keyboard.press('Enter');
				await picked('address');
				await way('has');
				await page.locator(`${PICKER} [data-option]`).nth(1).click();
				await expect(page.locator(`${PICKER} .p.sel`)).toBeVisible();
				await fits('has');
				await way('page');
				await page.locator(`${PICKER} [data-page-cell]`).nth(2).click();
				await fits('page');
				await page.locator(`${PICKER} .foot .use`).click();
				await expect(page.locator(PICKER)).toHaveCount(0);
				await page.locator('#edit-cover').scrollIntoViewIfNeeded();
				expect(await faults(page, '[data-edit-page]'), `${width} px, picked`).toEqual([]);
				await shot(`${width}-group`);

				await open(ids.books);
				await page.locator('[data-cover-which] button').nth(1).click();
				await page.locator('#edit-cover').scrollIntoViewIfNeeded();
				expect(await faults(page, '#edit-cover'), `${width} px, which`).toEqual([]);
				await shot(`${width}-which`);

				await open(ids.novel);
				await page.locator('[data-cover-change]').click();
				await fits('novel');
				// Leaves with nothing to ask about.
				await page.keyboard.press('Escape');
				await expect(page.locator(PICKER)).toHaveCount(0);
			}
		});

test('every control of the picker is at least 44 px high, at 360', async ({ page }) => {
	await standIn(page);
	const id = await idOf(page, 'Omniscient Reader');
	await page.setViewportSize({ width: 360, height: 780 });
	await page.goto(`/series/${id}/edit`);
	await page.locator('[data-cover-change]').click();
	for (const way of ['picture', 'address', 'has', 'page']) {
		await page.locator(`${PICKER} [data-way="${way}"]`).click();
		const small = await page.locator(PICKER).evaluate((root) =>
			[...root.querySelectorAll<HTMLElement>('button, select, input:not([type=file])')]
				.filter((n) => n.checkVisibility())
				.map((n) => ({ n: n.textContent?.trim() || n.id, r: n.getBoundingClientRect() }))
				.filter(({ r }) => r.width < 40 || r.height < 44)
				.map(({ n, r }) => `${n} ${r.width}×${r.height}`)
		);
		expect(small, way).toEqual([]);
	}
});
