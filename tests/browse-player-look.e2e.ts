import Database from 'better-sqlite3';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Locator, type Page } from '@playwright/test';
import { lineClear, TODAYS_LOOK } from '../src/lib/library/player';
import { expect, test } from './fixtures';

/**
 * The subtitle look (doc/ANIME.md, "Subtitles"): SUBTITLES' LOOK cell opens
 * SUBTITLES › LOOK in the playback sheet, every press redraws the line held on
 * screen while the picture is paused, and the look is the library's, kept on
 * the workstation. On the browse server's "Tsukiakari no Ryokōsha", whose clip
 * has English lines from 0.5 s to 3 s and from 3.5 s to 6 s. The look is one
 * value for the whole library, so every case puts today's back when it ends:
 * the other specs on this server draw the line in it.
 */

/**
 * The second line, 3.5 s to 6 s: past the opening (1 s to 3 s), whose SKIP
 * INTRO the line would rightly clear, and before the ending.
 */
const CUE = 'Neither of us has seen it.';

async function openEpisode(page: Page) {
	await page.goto('/');
	await page.getByRole('link', { name: /^ANIME/ }).click();
	await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
	await page
		.getByRole('region', { name: 'Episodes' })
		.locator('.entry', { hasText: 'A Letter from Hollin' })
		.locator('.entry-btn')
		.click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await holdAtLine(page);
}

/** Paused on the second line: the clip is 8 s and its end plays the next episode. */
async function holdAtLine(page: Page) {
	await page.waitForFunction(
		() => {
			const v = document.querySelector('video');
			return !!v && Number.isFinite(v.duration) && v.duration > 0;
		},
		undefined,
		{ timeout: 20_000 }
	);
	await page.evaluate(() => {
		const v = document.querySelector('video')!;
		v.pause();
		v.currentTime = 4.5;
	});
	await expect(page.locator('.player .subs .line')).toHaveText(CUE);
}

/**
 * A finger where the device has one: the LOOK page names the screen by how it
 * was reached, and a tablet driven by Playwright's mouse is, to the player, a
 * window with a mouse in it.
 */
async function poke(page: Page, target: Locator) {
	if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await target.tap();
	else await target.click();
}

async function openSheet(page: Page) {
	// Held upright the stream is the row under the band's last cell.
	const upright = page.locator('.pcells .small');
	const grow = page.locator('.player .cells .grow');
	if (await upright.isVisible()) await poke(page, upright);
	else if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
		// A tap in the middle third brings the controls back; it seeks nothing.
		if (!(await grow.isVisible())) {
			const box = (await page.locator('.player .stage').boundingBox())!;
			await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
		}
		await grow.tap();
	} else {
		await page.mouse.move(120, 120);
		await page.mouse.move(640, 300 + Math.random() * 10);
		await grow.click();
	}
	const sheet = page.getByRole('dialog', { name: 'Playback settings' });
	await expect(sheet).toBeVisible();
	return sheet;
}

async function openLook(page: Page) {
	const sheet = await openSheet(page);
	await poke(page, sheet.locator('.lookcell'));
	await expect(sheet.locator('.shead')).toContainText('SUBTITLES › LOOK');
	return sheet.getByRole('group', { name: 'Subtitle look' });
}

/** A press, and the workstation's answer to the look it posted. */
async function press(page: Page, cell: Locator) {
	const kept = page.waitForResponse((r) => r.url().endsWith('/api/anime/look'));
	await poke(page, cell);
	const r = await kept;
	expect(r.ok()).toBe(true);
	return (await r.json()) as { kept: boolean };
}

const cell = (look: Locator, group: string, name: string) =>
	look.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true });

/** Where `lineClear` puts the line's edge in this picture, with nothing up over it. */
const edgeFor = (page: Page, pos: 'bottom' | 'raised' | 'top') =>
	page
		.locator('.player .stage')
		.evaluate((s) => s.getBoundingClientRect().height)
		.then((h) => `${lineClear(pos, { picture: h }).px}px`);

async function todaysLook(page: Page) {
	const r = await page.request.post('/api/anime/look', { data: { look: TODAYS_LOOK } });
	expect(r.ok()).toBe(true);
}

test.describe('the subtitle look on a tablet held sideways', () => {
	// A 1280 × 800 tablet: the handoff's 30px at 100%.
	test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });

	test('LOOK opens its page in the sheet, and each press redraws the line held while paused', async ({
		page
	}) => {
		test.setTimeout(120_000);
		await openEpisode(page);
		try {
			const sheet = await openSheet(page);
			const lookCell = sheet.locator('.lookcell');
			await expect(lookCell).toHaveText(/LOOK\s*100% · WHITE · BOX 60% →/);
			await poke(page, lookCell);
			const look = sheet.getByRole('group', { name: 'Subtitle look' });
			await expect(sheet.locator('.shead')).toContainText('SUBTITLES › LOOK');
			await expect(cell(look, 'Size', 'Larger')).toBeFocused();

			// Today's look, the default: 30px, white, a 60% box, no outline, at the bottom.
			const line = page.locator('.player .subs .line');
			await expect(line).toHaveCSS('font-size', '30px');
			await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
			await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
			await expect(line).toHaveCSS('text-shadow', 'none');
			await expect(page.locator('.player .subs')).toHaveCSS(
				'bottom',
				await edgeFor(page, 'bottom')
			);
			await expect(look.locator('.lnow')).toContainText('100%');
			await expect(look.locator('.lnow')).toContainText('30 PX ON THIS SCREEN');
			// RESET has nothing to put back yet.
			await expect(look.locator('.lreset')).toBeDisabled();

			// Between the lines, the last one shown stays while the page is open.
			await page.evaluate(() => (document.querySelector('video')!.currentTime = 3.2));
			await expect(line).toHaveText(CUE);
			await expect(line).toHaveClass(/held/);

			// SIZE: one step up from 100% is 110%, 33px.
			expect(await press(page, cell(look, 'Size', 'Larger'))).toEqual({ kept: true });
			await expect(line).toHaveCSS('font-size', '33px');
			await expect(look.locator('.lnow')).toContainText('110%');
			// COLOUR.
			await press(page, cell(look, 'Colour', 'YELLOW'));
			await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');
			// BACKGROUND.
			await press(page, cell(look, 'BACKGROUND', 'SOLID'));
			await expect(line).toHaveCSS('background-color', 'rgb(0, 0, 0)');
			// OUTLINE: a black ring round every letter.
			await press(page, cell(look, 'OUTLINE', 'THICK'));
			await expect(line).not.toHaveCSS('text-shadow', 'none');
			await expect(line).toHaveCSS('text-shadow', /rgb\(0, 0, 0\)/);
			// POSITION: the edge is lineClear's, the controls hidden while the sheet is open.
			await press(page, cell(look, 'POSITION', 'RAISED'));
			await expect(page.locator('.player .subs')).toHaveCSS(
				'bottom',
				await edgeFor(page, 'raised')
			);
			await press(page, cell(look, 'POSITION', 'TOP'));
			await expect(page.locator('.player .subs')).toHaveClass(/top/);
			await expect(page.locator('.player .subs')).toHaveCSS('top', await edgeFor(page, 'top'));

			// ← back to the sheet's rows: the cell names the look, and focus is on it.
			await poke(page, sheet.getByRole('button', { name: 'Back to subtitles' }));
			await expect(lookCell).toBeFocused();
			await expect(lookCell).toHaveText(/110% · YELLOW · SOLID BOX · THICK · TOP →/);

			// RESET · TODAY'S LOOK.
			await poke(page, lookCell);
			await press(page, look.locator('.lreset'));
			await expect(line).toHaveCSS('font-size', '30px');
			await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
			await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
			await expect(line).toHaveCSS('text-shadow', 'none');
			await expect(page.locator('.player .subs')).not.toHaveClass(/top/);
			await expect(look.locator('.lreset')).toBeDisabled();
		} finally {
			await todaysLook(page);
		}
	});

	test('NONE with no outline moves it to THIN and says so, and UNDO puts the box back', async ({
		page
	}) => {
		test.setTimeout(90_000);
		await openEpisode(page);
		try {
			const look = await openLook(page);
			const line = page.locator('.player .subs .line');
			// With a box, NONE and SHADOW are outlines to choose.
			await expect(cell(look, 'OUTLINE', 'NONE')).toBeEnabled();
			await press(page, cell(look, 'BACKGROUND', 'NONE'));
			const band = look.locator('.lband');
			await expect(band).toContainText('OUTLINE NONE → THIN');
			await expect(band).toContainText('A LINE WITH NO BOX NEEDS AN OUTLINE');
			await expect(cell(look, 'OUTLINE', 'THIN')).toHaveAttribute('aria-pressed', 'true');
			await expect(cell(look, 'OUTLINE', 'NONE')).toBeDisabled();
			await expect(cell(look, 'OUTLINE', 'SHADOW')).toBeDisabled();
			await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(line).toHaveCSS('text-shadow', /rgb\(0, 0, 0\)/);

			await press(page, band.getByRole('button', { name: 'UNDO' }));
			await expect(band).toHaveCount(0);
			await expect(cell(look, 'BACKGROUND', '60%')).toHaveAttribute('aria-pressed', 'true');
			await expect(cell(look, 'OUTLINE', 'NONE')).toHaveAttribute('aria-pressed', 'true');
			await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
			await expect(line).toHaveCSS('text-shadow', 'none');

			// BACK (Escape) climbs out of the page before the sheet closes.
			await page.keyboard.press('Escape');
			await expect(page.locator('.player .lookcell')).toBeFocused();
			await expect(page.getByRole('dialog', { name: 'Playback settings' })).toBeVisible();
		} finally {
			await todaysLook(page);
		}
	});

	test('the look is the library’s: the workstation keeps it across a reload, and the next episode starts in it', async ({
		page
	}) => {
		test.setTimeout(120_000);
		await openEpisode(page);
		try {
			const look = await openLook(page);
			await press(page, cell(look, 'Colour', 'CYAN'));
			await press(page, cell(look, 'Size', 'Smaller'));
			await page.reload();
			await holdAtLine(page);
			const line = page.locator('.player .subs .line');
			// Drawn in it from the page's data, before anything is pressed.
			await expect(line).toHaveCSS('color', 'rgb(138, 230, 240)');
			await expect(line).toHaveCSS('font-size', '27px');
			await expect(line).toHaveAttribute('data-look', '90% · CYAN · BOX 60%');
			// Not a choice of this series: its choice keeps the track alone.
			const back = await page.locator('a[href*="/series/"]').first().getAttribute('href');
			const seriesId = Number(/\/series\/(\d+)/.exec(back!)![1]);
			const choice = await page.request.get(`/api/anime/series/${seriesId}/choice`);
			if (choice.ok()) expect(JSON.stringify(await choice.json())).not.toMatch(/cyan|look/i);
			// Another episode starts in the same look.
			await page.goBack();
			await page
				.getByRole('region', { name: 'Episodes' })
				.locator('.entry')
				.filter({ has: page.locator('.num', { hasText: /^10$/ }) })
				.locator('.entry-btn')
				.click();
			await expect(page).toHaveURL(/\/read\/\d+/);
			await holdAtLine(page);
			await expect(line).toHaveCSS('color', 'rgb(138, 230, 240)');
		} finally {
			await todaysLook(page);
		}
	});

	test('in incognito the look lasts the visit and is kept by nobody, until KEEP IT', async ({
		page,
		baseURL
	}) => {
		test.setTimeout(120_000);
		await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
		await openEpisode(page);
		try {
			const look = await openLook(page);
			const band = look.locator('.lband.incog');
			await expect(band).toContainText('INCOGNITO · THIS LOOK IS FOR NOW');
			await expect(band).toHaveCSS('border-top-style', 'dashed');
			// A press posts nothing: the line changes, the workstation does not.
			let posted = 0;
			page.on('request', (r) => {
				if (r.url().endsWith('/api/anime/look')) posted++;
			});
			await cell(look, 'Colour', 'YELLOW').click();
			const line = page.locator('.player .subs .line');
			await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');
			expect(posted).toBe(0);
			// It lasts the visit: a reload in incognito still draws it.
			await page.reload();
			await holdAtLine(page);
			await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');

			// KEEP IT makes it the library's, on purpose.
			const kept = await openLook(page);
			expect(
				await press(page, kept.locator('.lband.incog').getByRole('button', { name: 'KEEP IT' }))
			).toEqual({
				kept: true
			});
			await expect(kept.locator('.lband.incog')).toHaveCount(0);
			// Out of incognito, the workstation's look is the yellow one.
			await page.context().clearCookies({ name: 'tsundoku_incognito' });
			await page.reload();
			await holdAtLine(page);
			await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');
		} finally {
			await page.context().clearCookies({ name: 'tsundoku_incognito' });
			await todaysLook(page);
		}
	});

	test('in incognito a look never pressed KEEP IT is gone once incognito ends', async ({
		page,
		baseURL
	}) => {
		test.setTimeout(90_000);
		await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
		await openEpisode(page);
		try {
			const look = await openLook(page);
			await cell(look, 'Colour', 'SOFT').click();
			const line = page.locator('.player .subs .line');
			await expect(line).toHaveCSS('color', 'rgb(214, 214, 210)');
			await page.context().clearCookies({ name: 'tsundoku_incognito' });
			await page.reload();
			await holdAtLine(page);
			await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
			// And the next incognito visit starts from the library's again.
			await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
			await page.reload();
			await holdAtLine(page);
			await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
		} finally {
			await page.context().clearCookies({ name: 'tsundoku_incognito' });
			await todaysLook(page);
		}
	});

	test('with the workstation away, the page shows the last look with its cells dimmed', async ({
		page,
		context
	}) => {
		test.setTimeout(90_000);
		await openEpisode(page);
		const look = await openLook(page);
		await context.setOffline(true);
		try {
			await expect(
				page.getByRole('dialog', { name: 'Playback settings' }).locator('.sfoot')
			).toContainText('○ NEEDS THE WORKSTATION');
			await expect(cell(look, 'Size', 'Larger')).toBeDisabled();
			await expect(cell(look, 'Colour', 'YELLOW')).toBeDisabled();
			await expect(page.locator('.player .subs .line')).toHaveCSS('color', 'rgb(255, 255, 255)');
		} finally {
			await context.setOffline(false);
		}
	});
});

test.describe('the subtitle look’s size on a desktop window', () => {
	// The handoff's 3.15% of a 16:9 picture: 26px in a 1440 × 900 window.
	test.use({
		viewport: { width: 1440, height: 900 },
		userAgent: devices['Desktop Chrome'].userAgent,
		hasTouch: false,
		isMobile: false,
		deviceScaleFactor: 1,
		serviceWorkers: 'block'
	});

	test('100% is 26px in a 1440 × 900 window, and 140% is 36', async ({ page }) => {
		test.setTimeout(90_000);
		await openEpisode(page);
		const line = page.locator('.player .subs .line');
		await expect(line).toHaveCSS('font-size', '26px');
		try {
			const look = await openLook(page);
			await expect(look.locator('.lnow')).toContainText('26 PX ON THIS WINDOW');
			// Three steps to the end: + dims there, and focus is on −.
			for (let i = 0; i < 3; i++) await press(page, cell(look, 'Size', 'Larger'));
			await expect(look.locator('.lnow')).toContainText('140%');
			await expect(line).toHaveCSS('font-size', '36px');
			await expect(cell(look, 'Size', 'Larger')).toBeDisabled();
			await expect(cell(look, 'Size', 'Smaller')).toBeFocused();
		} finally {
			await todaysLook(page);
		}
	});
});

test.describe('the subtitle look’s size on a phone', () => {
	test.use({
		userAgent: devices['Pixel 7'].userAgent,
		hasTouch: true,
		isMobile: true,
		serviceWorkers: 'block'
	});

	test('held upright the line is 14 at 100% in the band, and TOP sits 8px under its top', async ({
		page
	}) => {
		test.setTimeout(90_000);
		await page.setViewportSize({ width: 390, height: 844 });
		await openEpisode(page);
		const line = page.locator('.player .subs .line');
		await expect(line).toHaveCSS('font-size', '14px');
		await expect(page.locator('.player .subs')).toHaveCSS('bottom', '8px');
		try {
			const look = await openLook(page);
			await expect(look.locator('.lnow')).toContainText('14 PX UPRIGHT · 20 TURNED');
			await press(page, cell(look, 'POSITION', 'TOP'));
			await expect(page.locator('.player .subs')).toHaveCSS('top', '8px');
			// 140% upright is 20 (14 × 1.4 = 19.6).
			for (let i = 0; i < 3; i++) await press(page, cell(look, 'Size', 'Larger'));
			await expect(line).toHaveCSS('font-size', '20px');
		} finally {
			await todaysLook(page);
		}
	});

	test('turned, the line is 20 at 100%', async ({ page }) => {
		test.setTimeout(90_000);
		await page.setViewportSize({ width: 844, height: 390 });
		await openEpisode(page);
		await expect(page.locator('.player .subs .line')).toHaveCSS('font-size', '20px');
	});
});

/**
 * SAVE CLIP's MP4 says the look the track is burned in (doc/HIGHLIGHTS.md,
 * "The MP4"): the library's look of the day, read when the sheet asks. A clip
 * kept of S2 EP. 5, the episode browse-player-clip.e2e.ts cuts, and taken out
 * of its database again, row and job, so that spec starts from no clip.
 */
test.describe('the burned-in clip', () => {
	test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });

	const dbPath = () => {
		const dir = process.env.TMPDIR!;
		const file = readdirSync(dir).find((f) => /^tsundoku-e2e-browse-.*\.sqlite$/.test(f));
		if (!file) throw new Error(`no browse database in ${dir}`);
		return join(dir, file);
	};
	const episode = () => {
		const db = new Database(dbPath(), { readonly: true });
		try {
			return (
				db
					.prepare(
						`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
						WHERE s.title = 'Tsukiakari no Ryokōsha' AND e.season = 2 AND e.episode_number = 5`
					)
					.get() as { id: number }
			).id;
		} finally {
			db.close();
		}
	};

	test('SAVE CLIP names the look an MP4’s track is burned in', async ({ page }) => {
		const entry = episode();
		try {
			const set = await page.request.post('/api/anime/look', {
				data: { look: { ...TODAYS_LOOK, size: 125, color: 'yellow', bg: 80, pos: 'top' } }
			});
			expect(set.ok()).toBe(true);
			const kept = await page.request.post('/api/highlights/clips', {
				data: { entry, from: 1, to: 3 }
			});
			expect(kept.ok()).toBe(true);
			let id = 0;
			await expect
				.poll(
					async () => {
						const jobs = (await (
							await page.request.get(`/api/highlights/clips?entry=${entry}`)
						).json()) as { step: string; highlightId: number | null }[];
						id = jobs.find((j) => j.step === 'made')?.highlightId ?? 0;
						return id;
					},
					{ timeout: 60_000 }
				)
				.toBeGreaterThan(0);

			await page.goto(`/highlights?open=${id}`);
			await page.getByRole('button', { name: 'SAVE CLIP' }).click();
			const sheet = page.getByRole('dialog', { name: 'Save clip' });
			await sheet.getByRole('radio', { name: /MP4 · SUBTITLES BURNED IN/ }).click();
			const burn = sheet.getByRole('radiogroup', { name: 'Burn in' });
			await burn.getByRole('radio', { name: 'EN' }).click();
			await expect(sheet).toContainText('BURNED IN AT 125% · YELLOW · BOX 80% · TOP');
			// NONE burns nothing, so there is no look to name.
			await burn.getByRole('radio', { name: 'NONE' }).click();
			await expect(sheet).not.toContainText('BURNED IN AT');
		} finally {
			await todaysLook(page);
			const left = (await (
				await page.request.get(`/api/highlights/clips?entry=${entry}`)
			).json()) as { id: string }[];
			for (const j of left) await page.request.delete(`/api/highlights/clips/${j.id}`);
			const db = new Database(dbPath());
			try {
				db.prepare(`DELETE FROM highlights WHERE kind = 'clip' AND entry_id = ?`).run(entry);
			} finally {
				db.close();
			}
		}
	});
});
