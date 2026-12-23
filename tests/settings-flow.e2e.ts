import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * SETTINGS, one page (doc/SETTINGS.md). The
 * e2e server is shared by parallel workers, so this sets only what no other
 * spec reads: WATCHING's defaults, DOWNLOADING, and this browser's own
 * values (each context has its own storage). MODE's per-kind defaults would
 * change how other specs' series open; settings-db.spec.ts covers them.
 */

const row = (page: Page, label: string) =>
	page.locator('.row', { has: page.locator('.label', { hasText: new RegExp(`^${label}$`) }) });
const section = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(name) });

test('every section in the design’s order, each row saying where it’s kept', async ({ page }) => {
	await page.goto('/settings');
	await expect(page.locator('section .sec-head h2')).toHaveText([
		'01 — READING · MANGA AND MANHWA',
		'02 — READING · NOVELS',
		'03 — WATCHING',
		'04 — DOWNLOADING',
		'05 — LIBRARY',
		'06 — CATALOGUES',
		'08 — DEVICES'
	]);
	await expect(page.locator('.legend .lg-a')).toHaveText(['ALL DEVICES', 'THIS TABLET', 'DEFAULT']);
	await expect(row(page, 'FIT').locator('.scope .sa')).toHaveText('THIS TABLET');
	await expect(row(page, 'ZOOM').locator('.scope .sa')).toHaveText('THIS TABLET · PER SCREEN');
	await expect(row(page, 'MODE').locator('.scope .sa')).toHaveText('DEFAULT · EVERY DEVICE');
	await expect(row(page, 'EPISODES AT').locator('.scope .sa')).toHaveText('ALL DEVICES');
	await expect(row(page, 'SPEED').locator('.scope .sa')).toHaveText('EACH EPISODE');
	// What only the reader sets is shown with its value, and no control.
	await expect(row(page, 'DIM').first().locator('.info')).toHaveText('0%');
	await expect(row(page, 'DIM').first().locator('button')).toHaveCount(0);
	// The web edition's KEPT and CLEARED BY (doc/WEB-EDITION.md, "Keeping the
	// library") are not the self-hosted app's: its library is a file on the computer.
	await expect(page.locator('[data-row="kept"], [data-row="cleared"]')).toHaveCount(0);
	// Nor its CheerpJ credit (c1135): here the engine is a JVM on the computer.
	await expect(page.getByText('BUILT WITH CHEERPJ')).toHaveCount(0);
});

test('a device value: the rule and RESET, kept in this browser, and RESET SECTION with UNDO', async ({
	page
}) => {
	await page.goto('/settings');
	const fit = row(page, 'FIT');
	await expect(fit).not.toHaveClass(/changed/);
	await fit.getByRole('button', { name: 'HEIGHT' }).click();
	await expect(fit.getByRole('button', { name: 'HEIGHT' })).toHaveAttribute('aria-pressed', 'true');
	await expect(fit).toHaveClass(/changed/);
	await expect(fit).toHaveCSS('box-shadow', /inset/);
	expect(await page.evaluate(() => localStorage.getItem('tsundoku.reader.fit'))).toBe('"height"');
	// The reader starts from it: it's the same key.
	await row(page, 'CROP BORDERS').getByRole('button', { name: 'ON' }).click();
	await row(page, 'ZOOM')
		.locator('.zoom', { hasText: 'PAGED · WIDER' })
		.getByLabel('Larger')
		.click();
	const images = section(page, '01 — READING');
	await expect(images.locator('.sec-right')).toContainText('3 CHANGED');
	await expect(page.locator('.index')).toHaveCount(0);

	await images.getByRole('button', { name: 'RESET SECTION' }).click();
	const band = images.locator('.secband');
	await expect(band).toContainText('SECTION RESET · 3 SETTINGS');
	await expect(band).toContainText(
		'FIT HEIGHT → SCREEN · ZOOM 125% → 100% · CROP BORDERS ON → OFF'
	);
	await expect(fit.getByRole('button', { name: 'SCREEN' })).toHaveAttribute('aria-pressed', 'true');
	expect(await page.evaluate(() => localStorage.getItem('tsundoku.reader.fit'))).toBeNull();
	await band.getByRole('button', { name: 'UNDO' }).click();
	await expect(fit.getByRole('button', { name: 'HEIGHT' })).toHaveAttribute('aria-pressed', 'true');
	await expect(images.locator('.secband')).toHaveCount(0);

	// A single row's RESET says what it goes back to, and its band is the row's.
	await row(page, 'ZOOM').getByRole('button', { name: 'RESET TO 100%' }).click();
	await expect(images.locator('.secband')).toContainText('ZOOM RESET');
	await row(page, 'FIT').getByRole('button', { name: 'RESET', exact: true }).click();
	await row(page, 'CROP BORDERS').getByRole('button', { name: 'RESET', exact: true }).click();
	await expect(images.locator('.sec-right')).not.toContainText('CHANGED');
});

test('WATCHING follows the player until a default is set, and says what that means', async ({
	page
}) => {
	await page.goto('/settings');
	const audio = row(page, 'AUDIO');
	await expect(audio.getByRole('button', { name: 'FOLLOW THE PLAYER' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(audio.locator('.meta')).toHaveText("NONE SET · THE SOURCE'S ORIGINAL PLAYS FIRST");
	await audio.getByRole('button', { name: 'JA', exact: true }).click();
	await expect(audio.locator('.meta')).toHaveText(
		'EVERY ANIME STARTS IN JAPANESE, UNLESS A SERIES DIFFERS'
	);
	await expect(audio).toHaveClass(/changed/);
	// Kept on the workstation: another visit sees it.
	await page.reload();
	await expect(row(page, 'AUDIO').getByRole('button', { name: 'JA', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await row(page, 'AUDIO').getByRole('button', { name: 'RESET · FOLLOW' }).click();
	await expect(row(page, 'AUDIO').locator('.meta')).toHaveText(
		"NONE SET · THE SOURCE'S ORIGINAL PLAYS FIRST"
	);
});

test('LOOK: one look for every device, its preview redrawn on each press, RESET and UNDO', async ({
	page
}) => {
	await page.goto('/settings?section=watching');
	const look = row(page, 'LOOK');
	const line = look.locator('[data-look-preview="dark"]');
	const kept = () =>
		page.waitForResponse(
			(r) => r.url().includes('/settings?/set') && r.request().method() === 'POST'
		);
	try {
		// SUBTITLES says the track alone, and that the look is the next row.
		await expect(row(page, 'SUBTITLES').locator('.meta')).toContainText(
			'HOW IT LOOKS IS THE NEXT ROW'
		);
		await expect(row(page, 'SUBTITLES').getByRole('group', { name: 'SIZE' })).toHaveCount(0);
		await expect(look.locator('.scope .sa')).toHaveText('ALL DEVICES');
		await expect(look).not.toHaveClass(/changed/);
		await expect(look.locator('.lnow')).toContainText('100%');
		await expect(look.locator('.lnow')).toContainText('30 PX ON THIS TABLET · 26 ON THE TV');
		await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
		await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');

		// A press is kept, and the preview is redrawn in it.
		let k = kept();
		await look
			.getByRole('group', { name: 'Colour' })
			.getByRole('button', { name: 'YELLOW' })
			.click();
		await k;
		await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');
		await expect(look.locator('[data-look-preview="bright"]')).toHaveCSS(
			'color',
			'rgb(255, 228, 92)'
		);
		k = kept();
		await look.getByRole('button', { name: 'Larger' }).click();
		await k;
		await expect(look.locator('.lnow')).toContainText('110%');
		await expect(look.locator('.lnow')).toContainText('33 PX ON THIS TABLET · 29 ON THE TV');
		await expect(look).toHaveClass(/changed/);
		// Kept on the workstation: another visit sees it.
		await page.reload();
		await expect(row(page, 'LOOK').locator('[data-look-preview="dark"]')).toHaveCSS(
			'color',
			'rgb(255, 228, 92)'
		);

		// NONE with no outline: THIN, and the band says so with UNDO.
		k = kept();
		await look
			.getByRole('group', { name: 'BACKGROUND' })
			.getByRole('button', { name: 'NONE' })
			.click();
		await k;
		const band = page.locator('.secband', { hasText: 'OUTLINE NONE → THIN' });
		await expect(band).toContainText('A LINE WITH NO BOX NEEDS AN OUTLINE');
		const outline = look.getByRole('group', { name: 'OUTLINE' });
		await expect(outline.getByRole('button', { name: 'THIN' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await expect(outline.getByRole('button', { name: 'NONE' })).toBeDisabled();
		await expect(outline.getByRole('button', { name: 'SHADOW' })).toBeDisabled();
		await expect(line).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		k = kept();
		await band.getByRole('button', { name: 'UNDO' }).click();
		await k;
		await expect(band).toHaveCount(0);
		await expect(
			look.getByRole('group', { name: 'BACKGROUND' }).getByRole('button', { name: '60%' })
		).toHaveAttribute('aria-pressed', 'true');
		await expect(outline.getByRole('button', { name: 'NONE' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);

		// RESET · TODAY'S LOOK, with the band's UNDO.
		k = kept();
		await look.getByRole('button', { name: "RESET · TODAY'S LOOK" }).click();
		await k;
		await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)');
		await expect(look).not.toHaveClass(/changed/);
		const reset = page.locator('.secband', { hasText: 'LOOK RESET' });
		await expect(reset).toContainText('110% · YELLOW · BOX 60% → 100% · WHITE · BOX 60%');
		k = kept();
		await reset.getByRole('button', { name: 'UNDO' }).click();
		await k;
		await expect(line).toHaveCSS('color', 'rgb(255, 228, 92)');
		await expect(look.locator('.lnow')).toContainText('110%');
	} finally {
		const r = await page.request.post('/api/anime/look', {
			data: { look: { size: 100, color: 'white', bg: 60, outline: 'none', pos: 'bottom' } }
		});
		expect(r.ok()).toBe(true);
	}
});

test('AUDIO KEPT: the original always, a choice of the rest, and back to all', async ({ page }) => {
	await page.goto('/settings');
	const kept = row(page, 'AUDIO KEPT');
	await expect(kept.getByRole('button', { name: '✓ ORIGINAL · ALWAYS' })).toBeDisabled();
	await expect(kept.locator('.meta')).toContainText('EVERY TRACK THE SOURCE HAS');
	for (const l of ['ES', 'PT', 'FR', 'DE', 'IT', 'AR']) {
		await kept.getByRole('button', { name: `✓ ${l}` }).click();
		await expect(kept.getByRole('button', { name: l, exact: true })).toHaveAttribute(
			'aria-pressed',
			'false'
		);
	}
	await expect(kept.getByRole('button', { name: '✓ EN' })).toHaveAttribute('aria-pressed', 'true');
	await expect(kept.locator('.meta')).toHaveText(
		'A DOWNLOAD KEEPS THE ORIGINAL AND THESE · NEW DOWNLOADS ONLY'
	);
	// The last one off is the original alone, not every track again.
	await kept.getByRole('button', { name: '✓ EN' }).click();
	await expect(kept.getByRole('button', { name: 'EN', exact: true })).toHaveAttribute(
		'aria-pressed',
		'false'
	);
	await expect(kept.locator('.meta')).toHaveText(
		'A DOWNLOAD KEEPS THE ORIGINAL ALONE · NEW DOWNLOADS ONLY'
	);
	await page.reload();
	await expect(
		row(page, 'AUDIO KEPT').getByRole('button', { name: 'ES', exact: true })
	).toHaveAttribute('aria-pressed', 'false');
	await kept.getByRole('button', { name: 'RESET · ALL KEPT' }).click();
	await expect(kept.getByRole('button', { name: '✓ AR' })).toHaveAttribute('aria-pressed', 'true');
	// SUBTITLES KEPT starts on ALL (question 4).
	await expect(
		row(page, 'SUBTITLES KEPT').getByRole('button', { name: 'ALL', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
});

test('DEVICES lists this one once it has checked in, kept on the workstation', async ({ page }) => {
	await page.goto('/settings');
	const devices = section(page, '08 — DEVICES');
	await expect(devices.locator('.row.device .label').first()).toHaveText('THIS');
	await expect(devices.locator('.row.device').first()).toContainText('OPEN NOW');
	await expect(
		devices.locator('.row.device').first().getByRole('button', { name: 'SHOWING' })
	).toBeVisible();
	await expect(devices.locator('.row.device .scope').first()).toHaveText('KEPT ON THE WORKSTATION');
});

test('05 — LIBRARY: OPEN A FILE, for a library file or a backup', async ({ page }) => {
	await page.goto('/settings');
	const r = row(page, 'OPEN A FILE');
	// The shared seed has never imported a backup.
	await expect(r).toContainText('NO IMPORT YET');
	await expect(r).toContainText(
		'TELLS WHICH IT IS BY ITSELF · NOTHING IS WRITTEN UNTIL YOU’VE SEEN WHAT IT HOLDS'
	);
	await r.getByRole('link', { name: 'CHOOSE A FILE →' }).click();
	await expect(page).toHaveURL(/\/import$/);
});

test('/settings?section=watching lands on its section', async ({ page }) => {
	await page.goto('/settings?section=watching');
	await expect(section(page, '03 — WATCHING')).toBeInViewport();
});

test.describe('landscape', () => {
	test.use({ viewport: { width: 1280, height: 800 } });
	test('a 260px index of the sections, counting what changed', async ({ page }) => {
		await page.goto('/settings');
		const index = page.getByRole('navigation', { name: 'Sections' });
		await expect(index).toHaveCSS('width', '260px');
		await expect(index.locator('a').first()).toContainText('01 READING · IMAGES');
		await expect(page.locator('.legend')).toHaveCount(0);
	});
});

test.describe('the phone', () => {
	test.use({ viewport: { width: 360, height: 780 } });
	test('the scope drops under the control, segments shorten, RESET SECTION is RESET', async ({
		page
	}) => {
		await page.goto('/settings');
		await expect(page.locator('section .sec-head h2').first()).toHaveText('01 — READING · IMAGES');
		await expect(row(page, 'FIT').locator('.scope.inline')).toBeVisible();
		await expect(row(page, 'AUDIO').getByRole('button', { name: 'PLAYER' })).toBeVisible();
		await expect(row(page, 'FIT').locator('.label')).toHaveCSS('width', '84px'); // LOOK's groups put their label on a line above the cells.
		const look = row(page, 'LOOK');
		const k = await look.locator('.lgrp .k', { hasText: 'BACKGROUND' }).boundingBox();
		const cells = await look.getByRole('group', { name: 'BACKGROUND' }).boundingBox();
		expect(cells!.y).toBeGreaterThanOrEqual(k!.y + k!.height - 1);
		await expect(look.locator('.meta')).toHaveText(
			"ONE LOOK FOR THE LIBRARY, THE TV TOO · NOT THIS PHONE'S"
		);
		await expect(look.locator('.lnow')).toContainText('20 PX TURNED · 14 UPRIGHT');
	});

	test('nothing scrolls sideways: TYPEFACE wraps a label, and a device with two actions puts them under its name', async ({
		page
	}) => {
		// Changed settings on another device, none here: its row offers START FROM beside SHOW.
		const res = await page.request.post('/api/devices/sync', {
			data: {
				id: '2b7e1c9d-3f4a-4b5c-8d6e-7f8091a2b3c4',
				kind: 'desktop',
				settings: { 'tsundoku.reader.fit': { v: 'height', at: Date.now() } }
			},
			headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Firefox/131.0' }
		});
		expect(res.ok()).toBe(true);
		await page.goto('/settings');
		await expect(row(page, 'TYPEFACE').getByRole('button', { name: 'OPENDYSLEXIC' })).toBeVisible();
		const device = section(page, '08 — DEVICES').locator('.row.device', {
			hasText: 'Windows desktop · Firefox'
		});
		const start = device.getByRole('button', { name: 'START FROM' });
		await expect(start).toBeVisible();
		const name = (await device.locator('.who').boundingBox())!;
		expect((await start.boundingBox())!.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
		// No label's word crosses into its control: SUBTITLES is SUBS here.
		await expect(row(page, 'SUBTITLES').locator('.label')).toHaveCSS('width', '84px');
		const over = await page
			.locator('.row .label')
			.evaluateAll((ls) =>
				ls
					.filter((l) => l.getBoundingClientRect().width > 0 && l.scrollWidth > l.clientWidth)
					.map((l) => l.textContent?.trim())
			);
		expect(over).toEqual([]);
	});
});

test('another device’s settings, shown and changed from here', async ({ page }) => {
	const desk = '7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f';
	await page.goto('/settings');
	const res = await page.request.post('/api/devices/sync', {
		data: {
			id: desk,
			kind: 'desktop',
			settings: { 'tsundoku.reader.fit': { v: 'height', at: Date.now() } }
		},
		headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Firefox/131.0' }
	});
	expect(res.ok()).toBe(true);
	await page.reload();
	const devices = section(page, '08 — DEVICES');
	const deskRow = devices.locator('.row.device', { hasText: 'Linux desktop · Firefox' });
	await expect(deskRow).toContainText('1 SETTING CHANGED');
	await deskRow.getByRole('button', { name: 'SHOW' }).click();
	await expect(page.locator('.bar .dev')).toHaveText('SHOWING: DESKTOP');
	const band = page.locator('.topband');
	await expect(band).toContainText("SHOWING THE DESKTOP'S SETTINGS");
	// Far down the page, where SHOW is, the band is at the window's top, over the rows.
	const atTop = () =>
		band.evaluate((e) => {
			const b = e.getBoundingClientRect();
			return { top: b.top, over: e.contains(document.elementFromPoint(b.left + 40, b.top + 20)) };
		});
	expect(await page.evaluate(() => scrollY)).toBeGreaterThan(500);
	expect(await atTop()).toEqual({ top: 0, over: true });
	// A section scrolled to starts under it, not behind it.
	const clear = await page.evaluate(() => {
		document.getElementById('s-devices')!.scrollIntoView();
		return (
			document.getElementById('s-devices')!.getBoundingClientRect().top -
			document.querySelector('.topband')!.getBoundingClientRect().bottom
		);
	});
	expect(clear).toBeGreaterThanOrEqual(-1);
	await expect(row(page, 'FIT').getByRole('button', { name: 'HEIGHT' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(row(page, 'FIT').locator('.scope .sa')).toHaveText('THE DESKTOP');
	// Changed here, kept for the desktop to take when it next opens; this tablet keeps its own.
	await row(page, 'SIDES').getByRole('button', { name: '20%' }).click();
	await expect(row(page, 'SIDES').getByRole('button', { name: '20%' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	expect(await page.evaluate(() => localStorage.getItem('tsundoku.reader.sides'))).toBeNull();
	const back = await page.request.post('/api/devices/sync', {
		data: { id: desk, kind: 'desktop', settings: {} }
	});
	expect((await back.json()).newer['tsundoku.reader.sides']).toMatchObject({ v: 20 });
	await page.getByRole('button', { name: 'BACK TO THIS TABLET' }).click();
	await expect(page.locator('.bar .dev')).toHaveText('THIS TABLET');
	await expect(row(page, 'SIDES').getByRole('button', { name: 'NONE' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
});

test('offline: every row still changes; what the workstation keeps says it waits here', async ({
	page,
	context
}) => {
	await page.goto('/settings');
	// Hydrated and checked in, so the page is listening when the network goes.
	await expect(section(page, '08 — DEVICES').locator('.row.device .label').first()).toHaveText(
		'THIS'
	);
	await context.setOffline(true);
	try {
		await expect(page.locator('.topband')).toContainText('○ OFFLINE');
		await expect(page.locator('.topband')).toContainText(
			"'S ROWS STILL CHANGE: WHAT THE WORKSTATION KEEPS WAITS ON THIS DEVICE UNTIL IT'S BACK"
		);
		// A row the workstation keeps no longer dims: its value waits on the device.
		await expect(row(page, 'EPISODES AT')).not.toHaveClass(/dim/);
		await expect(row(page, 'EPISODES AT').locator('.scope .sa')).toHaveText(
			'○ ALL DEVICES · WAITS HERE FOR THE WORKSTATION'
		);
		await expect(row(page, 'AUDIO').locator('.scope .sa')).toHaveText(
			'○ DEFAULT · WAITS HERE FOR THE WORKSTATION'
		);
		await expect(row(page, 'EPISODES AT').getByRole('button', { name: '720P' })).toBeEnabled();
		await row(page, 'SPREADS').getByRole('button', { name: 'ON' }).click();
		expect(await page.evaluate(() => localStorage.getItem('tsundoku.reader.spreads'))).toBe('true');
	} finally {
		await context.setOffline(false);
	}
});

test('/settings in search is offered as a result, and opens the page at a section', async ({
	page
}) => {
	await page.goto('/search');
	await page.getByRole('searchbox').fill('/settings watching');
	const cmd = page.locator('.page-cmd');
	await expect(cmd).toHaveText(/SETTINGS · WATCHING\s*ENTER →/);
	await page.getByRole('searchbox').press('Enter');
	await expect(page).toHaveURL(/\/settings\?section=watching/);
	await expect(section(page, '03 — WATCHING')).toBeInViewport();
});

test('MORE in the library’s bar: the sidebar’s foot as a sheet', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'MORE' }).click();
	const sheet = page.getByRole('dialog', { name: 'More' });
	// The seeded library has no repository, so GET STARTED isn't finished and leads (doc/ONBOARDING.md).
	await expect(sheet.locator('.row')).toHaveText([
		/GET STARTED\s*\d \/ 7 →/,
		// TO LINK while anything waits (doc/LIBRARY.md): the seed queues
		// Mount Hua and Yofukashi no Uta, and links-flow decides them one at a
		// time and undoes each, so the count moves but never reaches nothing.
		/TO LINK →\s*\d+/,
		/HISTORY →/,
		/DOWNLOADS →/,
		// The sidebar's RESCAN, asked through the same question: no
		// arrow, since it asks rather than goes.
		/^RESCAN$/,
		// A link to the log, dated once a backup has come in.
		/IMPORT LOG →/,
		/HELP →\s*7 TOPICS/,
		/SETTINGS →/
	]);
	await expect(sheet.getByRole('link', { name: /IMPORT LOG →/ })).toHaveAttribute(
		'href',
		'/import/log'
	);
	await sheet.getByRole('link', { name: /SETTINGS →/ }).click();
	await expect(page).toHaveURL(/\/settings$/);
});

test.describe('MORE on the phone', () => {
	test.use({ viewport: { width: 360, height: 780 } });
	test('fits beside / and SELECT at 360px, with nothing scrolling sideways', async ({ page }) => {
		await page.goto('/');
		await expect(page.getByRole('button', { name: 'MORE' })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
		// The phone bar: the brand, /, SELECT and MORE; the word goes, the name stays.
		await expect(page.locator('.search-hint .word')).toBeHidden();
		await expect(page.getByRole('link', { name: 'Search' })).toBeVisible();
		const hint = await page
			.locator('.search-hint')
			.evaluate((el) => el.scrollWidth <= el.clientWidth);
		expect(hint).toBe(true);
	});
});
