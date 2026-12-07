import { type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { withAppBridge } from './app-bridge-stub';

/**
 * KEEP ON PHONE's screens in the phone app (doc/OFFLINE.md, "Kept on the
 * phone"): the series' PHONE row and its cells, ALL's sheet, the ↓ marks,
 * the library's KEPT shelf and its ↓N tiles, SETTINGS › 09 — THIS PHONE,
 * and ON THIS PHONE. The app's half (the queue, the copying, the service)
 * is KeepQueueTest.kt's; here the bridge is stood up answering as
 * PhoneKeeper does (tests/app-bridge-stub.ts), with what a page asked kept
 * for the case to read back. Plans are the preview's own
 * (`/api/keep/series/<id>`), so sizes are the seeded files'. Nothing here
 * writes to the shared database.
 *
 * Phone only (PHONE_ONLY): every case sets the one viewport it means.
 */

const GB = 1_000_000_000;
const MB = 1_000_000;

type Kept = {
	kept: number;
	bytes: number;
	read?: number;
	queued?: number;
	done?: number;
	items?: Record<string, { s: string; p?: number }>;
};
type Stub = {
	limit?: number;
	data?: string;
	free?: number;
	kept?: number;
	queue?: Record<string, unknown>;
	series?: Record<string, Kept>;
	list?: Record<string, unknown>[];
};

declare global {
	interface Window {
		__keep?: unknown[][];
	}
}

/** The phone app's keeper, answering from [stub] for this page's computer. */
async function keeper(page: Page, stub: Stub) {
	await page.addInitScript((stub: Stub) => {
		const asked: unknown[][] = [];
		window.__keep = asked;
		const meter = () => ({
			limit: stub.limit ?? 16_000_000_000,
			reserve: 2_000_000_000,
			kept: stub.kept ?? 0,
			free: stub.free ?? 41_000_000_000,
			data: stub.data ?? 'no',
			queue: { items: 0, done: 0, network: 'wifi', ...(stub.queue ?? {}) }
		});
		const log =
			(name: string, answer: string | (() => string)) =>
			(...a: unknown[]) => {
				asked.push([name, ...a]);
				return typeof answer === 'function' ? answer() : answer;
			};
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			keepState: () => JSON.stringify({ ...meter(), series: stub.series ?? {} }),
			keepList: () => JSON.stringify({ ...meter(), series: stub.list ?? [] }),
			keep: log('keep', '1'),
			unkeep: log('unkeep', '1'),
			keepControl: log('keepControl', ''),
			keepSet: log('keepSet', ''),
			keepSweep: log('keepSweep', '0'),
			holds: () => undefined,
			named: () => undefined
		};
	}, stub);
	await withAppBridge(page);
}

const asked = (page: Page) => page.evaluate(() => window.__keep ?? []);

/**
 * A visible manga of the seeded library with at least [n] chapters the
 * phone can keep, read from this run's database; no title is named.
 */
function mangaWith(n: number): number {
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
	try {
		return db
			.prepare(
				`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
				 WHERE s.kind = 'manga' AND s.hidden = 0 AND r.hidden = 0
				   AND (SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.available = 1) >= ?
				 ORDER BY s.id LIMIT 1`
			)
			.pluck()
			.get(n) as number;
	} finally {
		db.close();
	}
}

async function hydrated(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('#svelte-announcer')).toBeAttached();
}

/** A series screen, with DETAILS open: on a phone FILE and PHONE are folded behind it. */
async function series(page: Page, id: number) {
	await hydrated(page, `/series/${id}`);
	const line = page.locator('[data-row="details"]');
	if ((await line.getAttribute('aria-expanded')) === 'false') await line.click();
}

test.use({ viewport: { width: 412, height: 915 } });

test.describe('the series screen', () => {
	test('nothing kept: PHONE offers NEXT, ALL and SELECT with sizes, and NEXT keeps', async ({
		page
	}) => {
		const id = mangaWith(3);
		const plan = (await (await page.request.get(`/api/keep/series/${id}`)).json()) as {
			items: { id: number }[];
		};
		await keeper(page, {});
		await series(page, id);
		const row = page.locator('[data-phone-row]');
		await expect(row).toBeVisible();
		await expect(row.locator('[data-phone-text]')).toHaveText('Nothing kept on this phone');
		await expect(row.locator('[data-phone-act]')).toHaveCount(3);
		await expect(row.locator('[data-phone-act="all"]')).toContainText(`ALL ${plan.items.length}`);
		await row.locator('[data-phone-act="next"]').click();
		await expect.poll(async () => (await asked(page)).find((a) => a[0] === 'keep')).toBeTruthy();
		const keep = (await asked(page)).find((a) => a[0] === 'keep')!;
		expect(keep[2]).toBe(String(id));
		expect(JSON.parse(keep[3] as string).length).toBeGreaterThan(0);
	});

	test('SELECT says each chapter’s size before anything is pressed, and KEEP keeps the picked', async ({
		page
	}) => {
		const id = mangaWith(3);
		await keeper(page, {});
		await series(page, id);
		await page.locator('[data-phone-act="select"]').click();
		await expect(
			page.locator('.entry', { hasText: /· \d+(\.\d)? (B|KB|MB)/ }).first()
		).toBeVisible();
		await page.locator('.entry .entry-btn').last().click();
		await expect(page.locator('[data-keep-line]')).toContainText('KEEP ADDS');
		await page.locator('[data-keep-select]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'keep').length)
			.toBe(1);
	});

	test('ALL asks first, and its sheet keeps the series whole', async ({ page }) => {
		const id = mangaWith(3);
		await keeper(page, {});
		await series(page, id);
		await page.locator('[data-phone-act="all"]').click();
		const sheet = page.getByRole('dialog');
		await expect(sheet.locator('[data-keep-option]').first()).toBeVisible();
		await sheet.locator('[data-keep-go]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'keep').map((a) => a[3]))
			.toEqual(['all']);
	});

	test('kept: FILE counts it, the entries carry the filled ↓, and REMOVE ALL removes', async ({
		page
	}) => {
		const id = mangaWith(3);
		const plan = (await (await page.request.get(`/api/keep/series/${id}`)).json()) as {
			items: { id: number }[];
		};
		const items = Object.fromEntries(
			plan.items.slice(-2).map((i) => [String(i.id), { s: 'kept' }])
		);
		await keeper(page, {
			kept: 40 * MB,
			series: { [id]: { kept: 2, bytes: 40 * MB, queued: 2, done: 2, items } }
		});
		await series(page, id);
		await expect(page.locator('[data-phone-text]')).toHaveText(/2 kept · 40\.0 MB/i);
		await expect(page.locator('.keep-mark.kept')).toHaveCount(2);
		await page.locator('[data-phone-act="remove-all"]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'unkeep'))
			.toEqual([['unkeep', new URL(page.url()).origin, String(id), 'all']]);
	});

	test('HIDE says what goes with it when chapters are kept', async ({ page }) => {
		const id = mangaWith(3);
		await keeper(page, {
			kept: 40 * MB,
			series: { [id]: { kept: 2, bytes: 40 * MB, queued: 2, done: 2 } }
		});
		await series(page, id);
		await page.locator('[data-hide-kept]').first().click();
		const sheet = page.getByRole('dialog');
		await expect(sheet).toContainText('ITS 2 KEPT ON THIS PHONE (40.0 MB) ARE REMOVED');
		// CANCEL hides nothing.
		await sheet.locator('[data-keep-left]').click();
		await expect(sheet).toBeHidden();
	});

	test('in a browser there is no PHONE row, and SELECT keeps ↓ CACHE', async ({ page }) => {
		await hydrated(page, `/series/${mangaWith(3)}`);
		await expect(page.locator('[data-phone-row]')).toHaveCount(0);
	});
});

test.describe('the library', () => {
	test('KEPT is a shelf after ALL whenever anything is kept, and tiles carry ↓N', async ({
		page
	}) => {
		const id = mangaWith(3);
		await keeper(page, {
			kept: 40 * MB,
			series: { [id]: { kept: 2, bytes: 40 * MB, queued: 2, done: 2 } }
		});
		await hydrated(page, '/');
		const tab = page.locator('[data-focus-id="shelf-kept"]');
		await expect(tab).toBeVisible();
		await tab.click();
		await page.waitForURL(/shelf=kept/);
		await expect(page.locator('.grid .tile')).toHaveCount(1);
		await expect(page.locator('.grid .tile').first()).toContainText('↓ 2');
	});

	test('the queue’s band: waiting at the limit offers RAISE THE LIMIT', async ({ page }) => {
		await keeper(page, { queue: { items: 10, done: 4, waiting: 'limit', series: 1 } });
		await hydrated(page, '/');
		await expect(page.getByRole('status').filter({ hasText: 'REACHED · 6 WAIT' })).toBeVisible();
		await expect(page.locator('[data-keep-band="raise"]')).toHaveAttribute(
			'href',
			/\/settings#s-phone$/
		);
	});
});

test.describe('SETTINGS › 09 — THIS PHONE', () => {
	test('drawn in the app: KEPT, LIMIT, DATA, and REMOVE asks', async ({ page }) => {
		await keeper(page, {
			kept: 6.4 * GB,
			list: [{ origin: 'http://a:1', id: 1, title: 'A', kind: 'manga', kept: 3, bytes: 6.4 * GB }]
		});
		await hydrated(page, '/settings');
		const section = page.locator('#s-phone');
		await expect(section).toBeVisible();
		await expect(section.locator('h2')).toHaveText('09 — THIS PHONE');
		await expect(section.locator('[data-row="phone-kept"]')).toContainText('6.4 GB · 1 series');
		await expect(section.locator('[data-limit][aria-pressed="true"]')).toHaveText('16.0 GB');
		await section.locator('[data-limit="32000000000"]').click();
		await section.locator('[data-data="chapters"]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'keepSet'))
			.toEqual([
				['keepSet', 'limit', '32000000000'],
				['keepSet', 'data', 'chapters']
			]);
		await section.locator('[data-phone-remove]').click();
		await page.getByRole('dialog').locator('[data-keep-go]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'unkeep'))
			.toEqual([['unkeep', '', '', 'all']]);
	});

	test('not drawn in a browser', async ({ page }) => {
		await hydrated(page, '/settings');
		await expect(page.locator('#s-devices')).toBeVisible();
		await expect(page.locator('#s-phone')).toHaveCount(0);
	});
});

test.describe('ON THIS PHONE', () => {
	const list = [
		{
			origin: 'http://a:1',
			server: 'A',
			id: 1,
			title: 'Small one',
			kind: 'manga',
			kept: 3,
			bytes: 30 * MB,
			read: 1
		},
		{
			origin: 'http://b:1',
			server: 'B',
			id: 2,
			title: 'Large one',
			kind: 'anime',
			unit: 'episode',
			kept: 2,
			bytes: 2 * GB
		},
		{
			origin: 'http://a:1',
			server: 'A',
			id: 3,
			title: 'Copying one',
			kind: 'manga',
			kept: 0,
			queued: 10,
			done: 4,
			qBytes: 100 * MB,
			qDone: 40 * MB
		}
	];

	test('the meter, COPYING, and every kept series largest first', async ({ page }) => {
		await keeper(page, { kept: 2.03 * GB, list });
		await hydrated(page, '/settings/phone');
		await expect(page.locator('[data-phone-meter]')).toContainText('2.0 GB');
		await expect(page.locator('[data-phone-meter]')).toContainText('KEPT · LIMIT 16.0 GB');
		await expect(page.locator('[data-phone-copying] li')).toHaveCount(1);
		await expect(page.locator('[data-phone-copying] li')).toContainText('4 OF 10');
		await expect(page.locator('[data-phone-kept] .t')).toHaveText(['Large one', 'Small one']);
		await expect(page.locator('[data-phone-kept] li').first()).toContainText(
			'ANIME · 2 EP. · 2.0 GB'
		);
		// The page asked the computers what they now hide, deeply.
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'keepSweep'))
			.toContainEqual(['keepSweep', '', 'deep']);
	});

	test('SELECT removes the picked, and REMOVE READ the read ones', async ({ page }) => {
		await keeper(page, { kept: 2.03 * GB, list });
		await hydrated(page, '/settings/phone');
		await page.locator('[data-phone-remove-read]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'unkeep'))
			.toEqual([['unkeep', 'http://a:1', '1', 'read']]);
		await page.locator('[data-phone-select]').click();
		await page.locator('[data-phone-pick="2"]').click();
		await page.locator('[data-phone-remove-picked]').click();
		await expect
			.poll(async () => (await asked(page)).filter((a) => a[0] === 'unkeep').length)
			.toBe(2);
		expect((await asked(page)).filter((a) => a[0] === 'unkeep')[1]).toEqual([
			'unkeep',
			'http://b:1',
			'2',
			'all'
		]);
	});

	test('nothing kept says so, and a browser says only the app keeps', async ({ page }) => {
		await keeper(page, {});
		await hydrated(page, '/settings/phone');
		await expect(page.locator('[data-phone-empty]')).toBeVisible();
		const other = await page.context().newPage();
		await hydrated(other, '/settings/phone');
		await expect(other.locator('[data-phone-none]')).toHaveText(
			'Only the tsundoku app on a phone or a tablet keeps chapters.'
		);
	});
});
