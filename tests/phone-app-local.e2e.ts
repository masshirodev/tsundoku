import { type Page } from '@playwright/test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from './fixtures';
import { withAppBridge } from './app-bridge-stub';

/**
 * LOCAL, THIS PHONE (c1195; doc/ANDROID.md, "This phone's own library"),
 * on a phone at 360 and 412 and on a tablet: the first row of SERVERS, its
 * options and RENAME, MORE's row, the library bar's cell in LOCAL's library
 * and in a computer's, and the not-answering screen offering it.
 *
 * The web app's half runs on the shared preview, with the app's bridge
 * stood up as the phone app answers it (Servers.kt's toJson with LOCAL,
 * behind the shared stand-in, tests/app-bridge-stub.ts). Which library the
 * page is "in" is its own origin, as on a device (`inUseOf`): an entry
 * written `HERE` takes the preview's origin, so the same page is LOCAL's in
 * one case and ZEN's in another. The app's own page's half opens the file
 * the APK ships, with the phone app's user agent, as phone-app-pair.e2e.ts
 * does. Nothing here writes to the shared database.
 *
 * Every case sets its own viewport, so the file says the same thing in the
 * one project that runs it (the phone project: PHONE_ONLY).
 */

const LOCAL = 'https://local.tsundoku.invalid';
const ZEN = 'https://zen.tailnet.ts.net:8443';
const HOME = 'http://192.168.1.23:42143';
const HERE = 'HERE';

type Entry = {
	origin: string;
	name?: string;
	tvName?: string;
	opened: number;
	local?: boolean;
	series?: number;
	bytes?: number;
	free?: number;
};
type Calls = { opened: string[]; renamed: string[]; probes: string[]; forgot: string[] };

declare global {
	interface Window {
		__local?: Calls;
	}
}

/** The phone app's bridge: the list with LOCAL for a page that asks for it, as PairingBridge answers. */
async function phoneBridge(page: Page, list: Entry[]) {
	await page.addInitScript((list: Entry[]) => {
		const calls: Calls = { opened: [], renamed: [], probes: [], forgot: [] };
		window.__local = calls;
		let state = list.map((e) => ({
			name: '',
			tvName: '',
			...e,
			origin: e.origin === 'HERE' ? location.origin : e.origin
		}));
		const json = (which?: string) => {
			const newest = [...state].sort((a, b) => b.opened - a.opened)[0]?.origin;
			const rows = state
				.filter((s) => which === 'local' || !s.local)
				.map((s) => ({
					...s,
					shown: s.local ? s.tvName : s.tvName || s.name || s.origin.replace(/^https?:\/\//, ''),
					inUse: s.origin === newest
				}));
			// LOCAL first, always; the computers by when each was last opened.
			return JSON.stringify([
				...rows.filter((s) => s.local),
				...rows.filter((s) => !s.local).sort((a, b) => b.opened - a.opened)
			]);
		};
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			servers: json,
			open: (o: string) => calls.opened.push(o),
			probe: (o: string) => {
				calls.probes.push(o);
				setTimeout(() => window.__tvProbe?.(o, o.includes('zen')), 40);
			},
			renameServer: (o: string) => calls.renamed.push(o),
			forgetServer: (o: string, which?: string) => {
				calls.forgot.push(o);
				state = state.filter((s) => s.origin !== o);
				return json(which);
			},
			holds: () => undefined,
			named: () => undefined
		};
	}, list);
	await withAppBridge(page);
}

const calls = (page: Page) => page.evaluate(() => window.__local!);
const now = Date.now();
const local = (o: Partial<Entry> = {}): Entry => ({
	origin: LOCAL,
	local: true,
	opened: now - 60_000,
	series: 14,
	bytes: 3_400_000_000,
	free: 41_000_000_000,
	...o
});

/** The library, hydrated, with the bridge's list read (the cell or MORE's row follow it). */
async function library(page: Page) {
	await page.goto('/');
	await expect(page.locator('#svelte-announcer')).toBeAttached();
}

async function openMore(page: Page) {
	await page.locator('[data-focus-id="library-more"]').click();
	const sheet = page.getByRole('dialog', { name: 'More' });
	await expect(sheet).toBeVisible();
	return sheet;
}

const width = (page: Page, selector: string) =>
	page.locator(selector).evaluate((el) => el.getBoundingClientRect().width);

for (const size of [
	{ width: 360, height: 780 },
	{ width: 412, height: 915 }
]) {
	test.describe(`on a phone, ${size.width} wide`, () => {
		test.use({ viewport: size });

		test('LOCAL alone: no cell, and MORE ends on SERVERS · 1 · ADD A COMPUTER', async ({
			page
		}) => {
			await phoneBridge(page, [local({ origin: HERE })]);
			await library(page);
			const sheet = await openMore(page);
			await expect(sheet.locator('[data-more-servers]')).toHaveText(
				/SERVERS →\s*1 · ADD A COMPUTER/
			);
			// One library: the bar is as it was.
			await expect(page.locator('.server-cell')).toHaveCount(0);
			await expect(sheet.locator('[data-more-select]')).toHaveCount(0);
			await expect(
				page.getByRole('banner', { name: 'Library' }).getByRole('button', { name: 'SELECT' })
			).toBeVisible();

			await sheet.locator('[data-more-servers]').click();
			const row = sheet.locator('[data-server]');
			await expect(row).toHaveCount(1);
			await expect(row.locator('.n > span').first()).toHaveText('THIS PHONE');
			await expect(row.locator('.g')).toHaveText('✓');
			await expect(row.locator('.st')).toHaveText('IN USE');
			await expect(row.locator('.meta')).toHaveText('14 SERIES · 3.4 GB');
			// No probe: LOCAL is in the app, and a phone's panel names no keys.
			expect((await calls(page)).probes).toEqual([]);
			await expect(sheet.locator('.hints')).toHaveText('TAP OPENS · HOLD FOR ITS OPTIONS');
			await expect(sheet.locator('.key')).toHaveCount(0);
		});

		test('in LOCAL with a computer: the cell is THIS PHONE alone, and SERVERS opens from it', async ({
			page
		}) => {
			await phoneBridge(page, [
				local({ origin: HERE, opened: now }),
				{ origin: ZEN, name: 'ZEN', opened: now - 3_600_000 }
			]);
			await library(page);
			const cell = page.locator('.server-cell');
			await expect(cell).toHaveText('THIS PHONE');
			// The name alone on a phone: no ON, 14 px a side, the name at most 112 px.
			await expect(cell.locator('.srv-on')).toHaveCount(0);
			expect(await cell.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('14px');
			expect(await width(page, '.srv-name')).toBeLessThanOrEqual(112);
			// The bar's cells side by side, inside the screen. Under 420 px
			// SELECT has no room beside the cell and is MORE's first row.
			const bar = page.getByRole('banner', { name: 'Library' });
			const select = bar.getByRole('button', { name: 'SELECT' });
			const narrow = size.width < 420;
			if (narrow) await expect(select).toBeHidden();
			const cells = [
				bar.getByRole('link', { name: 'Library' }),
				cell,
				bar.getByRole('link', { name: 'Search' }),
				...(narrow ? [] : [select]),
				bar.getByRole('button', { name: 'MORE' })
			];
			let right = 0;
			for (const c of cells) {
				const r = (await c.boundingBox())!;
				expect(r, String(c)).not.toBeNull();
				// Neighbours share a 1 px rule.
				expect(r.x, String(c)).toBeGreaterThanOrEqual(right - 1);
				expect(r.width, String(c)).toBeGreaterThan(20);
				right = r.x + r.width;
			}
			expect(right).toBeLessThanOrEqual(size.width + 0.5);
			expect(await bar.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(size.width);
			const more = await openMore(page);
			const selectRow = more.locator('[data-more-select]');
			if (narrow) {
				await expect(more.locator('.row').first()).toHaveAttribute('data-more-select', '');
				await selectRow.click();
				await expect(more).toBeHidden();
				// SELECT's own mode: its bar, with ✕ to leave it.
				await expect(page.getByRole('banner', { name: 'Selection' })).toBeVisible();
				await page.getByRole('button', { name: 'Stop selecting' }).click();
				await expect(page.getByRole('banner', { name: 'Library' })).toBeVisible();
			} else {
				await expect(selectRow).toBeHidden();
				await page.keyboard.press('Escape');
				await expect(more).toBeHidden();
			}

			await cell.click();
			const sheet = page.getByRole('dialog', { name: 'More' });
			await expect(sheet.locator('.p-head')).toHaveText(/SERVERS\s*2/);
			await expect(cell).toHaveAttribute('aria-expanded', 'true');
			const rows = sheet.locator('[data-server]');
			await expect(rows.nth(0).locator('.n > span').first()).toHaveText('THIS PHONE');
			await expect(rows.nth(0).locator('.st')).toHaveText('IN USE');
			await expect(rows.nth(1).locator('.n > span').first()).toHaveText('ZEN');
			await expect(rows.nth(1).locator('.st')).toHaveText('ANSWERS');
			await expect(rows.nth(1).locator('.meta')).toHaveText('zen.tailnet.ts.net:8443');
			expect((await calls(page)).probes).toEqual([ZEN]);
			// A tap on ZEN opens ZEN's library.
			await rows.nth(1).click();
			await expect.poll(async () => (await calls(page)).opened).toEqual([ZEN]);
		});

		test("in a computer's library: the cell names it, LOCAL is first with what it holds, and a tap opens it", async ({
			page
		}) => {
			await phoneBridge(page, [
				local({ opened: now - 3_600_000 }),
				{ origin: HERE, name: 'ZEN', opened: now },
				{ origin: HOME, name: 'LIVING ROOM', opened: now - 7_200_000 }
			]);
			await library(page);
			await expect(page.locator('.server-cell')).toHaveText('ZEN');
			const sheet = await openMore(page);
			await expect(sheet.locator('[data-more-servers]')).toHaveText(/3 · ZEN IN USE/);
			await sheet.locator('[data-more-servers]').click();
			const first = sheet.locator('[data-server]').first();
			await expect(first.locator('.n > span').first()).toHaveText('THIS PHONE');
			await expect(first.locator('.g')).toHaveText('');
			await expect(first.locator('.st')).toHaveText('');
			await expect(first.locator('.meta')).toHaveText('14 SERIES · 3.4 GB');
			await expect(sheet.locator('[data-server]').nth(1).locator('.st')).toHaveText('IN USE');
			// The computers are probed, the one in use too; LOCAL never.
			await expect
				.poll(async () => (await calls(page)).probes.sort())
				.toEqual([HOME, HERE_ORIGIN(page)].sort());
			await first.click();
			await expect.poll(async () => (await calls(page)).opened).toEqual([LOCAL]);
		});

		test("LOCAL's options: what it holds, RENAME, FREE SPACE not yet, and no FORGET", async ({
			page
		}) => {
			await phoneBridge(page, [
				local({ origin: HERE, opened: now }),
				{ origin: ZEN, name: 'ZEN', opened: now - 3_600_000 }
			]);
			await library(page);
			await page.locator('.server-cell').click();
			const sheet = page.getByRole('dialog', { name: 'More' });
			// A hold is the options, as a long press is on the phone.
			await sheet.locator('[data-server]').first().dispatchEvent('contextmenu');
			await expect(sheet.locator('.p-head')).toHaveText(/THIS PHONE\s*OPTIONS/);
			const rows = sheet.locator('.p-row');
			await expect(rows).toHaveText([
				/WHERE\s*ON THIS PHONE/,
				/ITS NAME\s*NOT RENAMED/,
				/ITS OWN\s*14 SERIES · 3.4 GB/,
				/SPACE\s*3.4 GB/
			]);
			await expect(sheet.locator('[data-free]')).toHaveText('41.0 GB FREE ON THE PHONE');
			await expect(sheet.locator('[data-act="free"]')).toBeDisabled();
			await expect(sheet.locator('[data-act="free"]')).toHaveText(/FREE SPACE\s*NOT YET/);
			await expect(sheet.locator('[data-act="forget"]')).toHaveCount(0);
			await expect(sheet.locator('[data-no-forget]')).toHaveText(
				'NO FORGET: THIS PHONE’S OWN LIBRARY IS ALWAYS HERE'
			);
			// RENAME is the app's own screen, for LOCAL's origin.
			await sheet.locator('[data-act="rename"]').click();
			await expect.poll(async () => (await calls(page)).renamed).toEqual([HERE_ORIGIN(page)]);
		});

		test('LOCAL renamed: the cell and the row say the rename', async ({ page }) => {
			await phoneBridge(page, [
				local({ origin: HERE, opened: now, tvName: 'Pocket' }),
				{ origin: ZEN, name: 'ZEN', opened: now - 3_600_000 }
			]);
			await library(page);
			await expect(page.locator('.server-cell')).toHaveText('POCKET');
			await page.locator('.server-cell').click();
			const sheet = page.getByRole('dialog', { name: 'More' });
			await expect(sheet.locator('[data-server]').first().locator('.n > span').first()).toHaveText(
				'Pocket'
			);
		});

		test('forgetting the computer the phone is in goes to LOCAL, which always answers', async ({
			page
		}) => {
			await phoneBridge(page, [
				local({ opened: now - 3_600_000 }),
				{ origin: HERE, name: 'ZEN', opened: now }
			]);
			await library(page);
			await page.locator('.server-cell').click();
			const sheet = page.getByRole('dialog', { name: 'More' });
			await sheet.locator('[data-server]').nth(1).dispatchEvent('contextmenu');
			await sheet.locator('[data-act="forget"]').click();
			// FORGET is not pressable for its first 0.6 s.
			await page.waitForTimeout(700);
			await sheet.locator('[data-act="confirm"]').click();
			await expect.poll(async () => (await calls(page)).opened).toEqual([LOCAL]);
		});
	});
}

/** The preview's origin, as `HERE` became in the bridge. */
function HERE_ORIGIN(page: Page): string {
	return new URL(page.url()).origin;
}

test.describe('on a tablet, 800 x 1280', () => {
	test.use({ viewport: { width: 800, height: 1280 } });

	test('the cell is ON THIS TABLET, and LOCAL is THIS TABLET in SERVERS and its options', async ({
		page
	}) => {
		await phoneBridge(page, [
			local({ origin: HERE, opened: now }),
			{ origin: ZEN, name: 'ZEN', opened: now - 3_600_000 }
		]);
		await library(page);
		const cell = page.locator('.server-cell');
		await expect(cell.locator('.srv-on')).toHaveText('ON');
		await expect(cell.locator('.srv-name')).toHaveText('THIS TABLET');
		expect(await cell.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('22px');
		await cell.click();
		const sheet = page.getByRole('dialog', { name: 'More' });
		await expect(sheet.locator('[data-server]').first().locator('.n > span').first()).toHaveText(
			'THIS TABLET'
		);
		await sheet.locator('[data-server]').first().dispatchEvent('contextmenu');
		await expect(sheet.locator('.p-row').first()).toHaveText(/WHERE\s*ON THIS TABLET/);
		await expect(sheet.locator('[data-no-forget]')).toHaveText(
			'NO FORGET: THIS TABLET’S OWN LIBRARY IS ALWAYS HERE'
		);
	});

	test("in a computer's library the cell is ON ZEN", async ({ page }) => {
		await phoneBridge(page, [
			local({ opened: now - 3_600_000 }),
			{ origin: HERE, name: 'ZEN', opened: now }
		]);
		await library(page);
		await expect(page.locator('.server-cell .srv-on')).toHaveText('ON');
		await expect(page.locator('.server-cell .srv-name')).toHaveText('ZEN');
	});
});

// ---- the app's own page: the not-answering screen and RENAME ----

const page9 = pathToFileURL(
	join(process.cwd(), 'android/app/src/main/assets/pair/index.html')
).href;

type PairCalls = { opened: string[]; renamed: [string, string][]; remembered: string[] };
declare global {
	interface Window {
		__pair?: PairCalls;
	}
}

/** The app's page's bridge on a phone: LOCAL only for `servers('local')`, as PairingBridge answers. */
async function pairBridge(
	page: Page,
	o: { series?: number; tvName?: string; local?: boolean } = {}
) {
	await page.addInitScript(
		({ series, tvName, withLocal }) => {
			const calls: PairCalls = { opened: [], renamed: [], remembered: [] };
			window.__pair = calls;
			const zen = {
				origin: 'http://192.168.1.23:42143',
				name: 'ZEN',
				tvName: '',
				shown: 'ZEN',
				opened: 2,
				inUse: true
			};
			const here = {
				origin: 'https://local.tsundoku.invalid',
				name: '',
				tvName,
				shown: tvName,
				opened: 1,
				inUse: false,
				local: true,
				series,
				bytes: 1_000,
				free: 1_000
			};
			(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
				network: () => 'home',
				tvAddress: () => '192.168.1.40',
				prefix: () => '192.168.1.',
				defaultPort: () => 42143,
				servers: (which?: string) =>
					JSON.stringify(which === 'local' && withLocal ? [here, zen] : [zen]),
				open: (at: string) => calls.opened.push(at),
				rename: (at: string, name: string) => calls.renamed.push([at, name]),
				probe: (at: string) => setTimeout(() => window.__tvProbe?.(at, false), 50),
				remember: (at: string) => calls.remembered.push(at),
				surface: () => undefined
			};
		},
		{ series: o.series ?? 14, tvName: o.tvName ?? '', withLocal: o.local ?? true }
	);
	await withAppBridge(page);
}

test.describe("the app's own page on a phone", () => {
	test.use({
		viewport: { width: 360, height: 780 },
		userAgent:
			'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 TsundokuApp/2026.12.07'
	});

	const lost = page9 + '#lost=' + encodeURIComponent('http://192.168.1.23:42143');

	async function open9(page: Page, url: string) {
		await page.goto(url);
		await expect(page.locator('html[data-routed]')).toHaveCount(1);
	}

	test('a computer that does not answer offers THIS PHONE first, and never opens it by itself', async ({
		page
	}) => {
		await pairBridge(page);
		await open9(page, lost);
		await expect(page.locator('#lost-title')).toHaveText("○ ZEN DOESN'T ANSWER");
		await expect(page.locator('#local-label')).toHaveText(/READ ON THIS PHONE/);
		await expect(page.locator('#local-name')).toHaveText('THIS PHONE');
		await expect(page.locator('#local-meta')).toHaveText('14 SERIES');
		// Above MOST LIKELY, in the column's order.
		const local = await page.locator('#local-box').boundingBox();
		const reasons = await page.locator('.lost-label').boundingBox();
		expect(local!.y + local!.height).toBeLessThanOrEqual(reasons!.y + 0.5);
		// TRY AGAIN stays the primary action, and nothing was opened by itself.
		await expect(page.locator('#retry')).toHaveClass(/pri/);
		await page.waitForTimeout(300);
		expect((await page.evaluate(() => window.__pair!)).opened).toEqual([]);
		await page.locator('#local-open').click();
		await expect
			.poll(async () => (await page.evaluate(() => window.__pair!)).opened)
			.toEqual(['https://local.tsundoku.invalid']);
	});

	test('an empty LOCAL says where to begin, and a renamed one its name', async ({ page }) => {
		await pairBridge(page, { series: -1, tvName: 'Pocket' });
		await open9(page, lost);
		await expect(page.locator('#local-name')).toHaveText('POCKET');
		await expect(page.locator('#local-meta')).toHaveText('NOTHING HERE YET · GET STARTED THERE');
	});

	test('an APK list with no LOCAL keeps the screen as it was', async ({ page }) => {
		await pairBridge(page, { local: false });
		await open9(page, lost);
		await expect(page.locator('#lost-title')).toHaveText(/^○ NOTHING ANSWERS AT ZEN/);
		await expect(page.locator('#local-box')).toBeHidden();
		await expect(page.locator('#local-label')).toBeHidden();
	});

	test("#welcome from LOCAL's PAIR →: this phone's library stays, and BACK goes to it", async ({
		page
	}) => {
		await pairBridge(page);
		await open9(page, page9);
		await expect(page.locator('#welcome')).toBeVisible();
		await expect(page.locator('#welcome-title')).toHaveText('Read a computer’s library too');
		await expect(page.locator('#welcome-prose')).toHaveText(
			'This phone opens the library on your computer as well, over your home Wi-Fi or Tailscale. The computer gives you an address and six digits; you type them here. This phone’s own library stays as it is.'
		);
		const back = page.locator('#welcome-back');
		await expect(back).toHaveText('BACK · THIS PHONE’S LIBRARY, NOTHING CHANGED');
		// Under START →, the phone's column read from the top.
		const start = await page.locator('#start').boundingBox();
		const line = await back.boundingBox();
		expect(line!.y).toBeGreaterThanOrEqual(start!.y + start!.height - 0.5);

		// START → is pairing; BACK there is #welcome again, nothing stored.
		await page.locator('#start').click();
		await expect(page.locator('#address')).toBeVisible();
		expect(await page.evaluate(() => window.tsundokuBack!())).toBe(true);
		await expect(page.locator('#welcome')).toBeVisible();
		// BACK on #welcome is THIS PHONE's own library, opened by the app.
		expect(await page.evaluate(() => window.tsundokuBack!())).toBe(true);
		const calls = await page.evaluate(() => window.__pair!);
		expect(calls.opened).toEqual(['https://local.tsundoku.invalid']);
		expect(calls.remembered).toEqual([]);
	});

	test('#welcome with no LOCAL (an older APK) keeps the words it had', async ({ page }) => {
		await pairBridge(page, { local: false });
		await open9(page, page9);
		await expect(page.locator('#welcome-title')).toHaveText('Read in the app');
		await expect(page.locator('#welcome-back')).toBeHidden();
		expect(await page.evaluate(() => window.tsundokuBack!())).toBe(false);
	});

	test('RENAME of THIS PHONE: its own words, and emptied it is THIS PHONE again', async ({
		page
	}) => {
		await pairBridge(page);
		await open9(page, page9 + '#rename=' + encodeURIComponent('https://local.tsundoku.invalid'));
		await expect(page.locator('#step')).toHaveText('RENAME');
		await expect(page.locator('#rename-label')).toHaveText(
			"01 — THIS PHONE'S OWN LIBRARY · ITS NAME"
		);
		await expect(page.locator('#rename-meta')).toHaveText(
			"KEPT ON THIS PHONE ONLY · EMPTIED, IT IS THIS PHONE AGAIN · SHOWN IN SERVERS AND THE LIBRARY'S BAR"
		);
		await page.locator('#rename-field').fill('Pocket');
		await page.locator('#rename-field').press('Enter');
		await expect
			.poll(async () => (await page.evaluate(() => window.__pair!)).renamed)
			.toEqual([['https://local.tsundoku.invalid', 'Pocket']]);
	});
});

test.describe("the app's own page on a tablet", () => {
	test.use({
		viewport: { width: 800, height: 1280 },
		userAgent:
			'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 TsundokuApp/2026.12.07'
	});

	test('the not-answering screen offers THIS TABLET', async ({ page }) => {
		await pairBridge(page);
		await page.goto(page9 + '#lost=' + encodeURIComponent('http://192.168.1.23:42143'));
		await expect(page.locator('html[data-routed]')).toHaveCount(1);
		await expect(page.locator('#local-label')).toHaveText(/READ ON THIS TABLET/);
		await expect(page.locator('#local-name')).toHaveText('THIS TABLET');
	});
});
