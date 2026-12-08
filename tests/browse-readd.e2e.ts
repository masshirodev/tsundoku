import type { Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures';
import { resetEngine, SOURCES } from './browse-world';
import { RUN_DIR } from './helpers/run-dir';

/**
 * ADD after DELETE (doc/DELETING.md, "Adding it back"), on BROWSE's preview:
 * a series added, deleted, and added again comes back, rather than being
 * refused as deleted or as another series'; and one read online after its
 * delete is a record that ADD makes the library's. And the same title added
 * from three sources is three series (doc/BROWSE.md, "One series per
 * source"). Each test's series is its own address, which no other spec opens.
 */

test.beforeEach(async () => {
	await resetEngine();
});

const previewOf = (path: string, source = SOURCES.open.id) =>
	`/downloads/source/${source}~${Buffer.from(path).toString('base64url')}?from=${encodeURIComponent(`/browse/${source}`)}`;

/** Two mirrors of the open source, for the three-sources test only: the world is shared. */
const MIRRORS = [
	{ id: '901', pkg: 'e2e.mirror.one', name: 'Mirror One' },
	{ id: '902', pkg: 'e2e.mirror.two', name: 'Mirror Two' }
];

/** The browse world's database, the one its preview serves. */
function browseDb() {
	const file = readdirSync(RUN_DIR).find((f) => /^tsundoku-e2e-browse-\d+\.sqlite$/.test(f));
	if (!file) throw new Error('no browse database under the run’s directory');
	return new Database(join(RUN_DIR, file));
}

/** The preview's + ADD TO LIBRARY: it lands on the new series. */
async function add(page: Page, preview: string) {
	await page.goto(preview);
	await page
		.getByRole('button', { name: /ADD TO LIBRARY/ })
		.first()
		.click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	await expect(page.getByRole('heading', { name: 'Open Book Online' })).toBeVisible();
	return new URL(page.url()).pathname;
}

/** DELETE on the series screen, confirmed. */
async function remove(page: Page, series: string) {
	await page.goto(series);
	await page.getByRole('button', { name: 'DELETE', exact: true }).click();
	const ask = page.getByRole('dialog', { name: 'DELETE OPEN BOOK ONLINE?' });
	await ask.getByRole('button', { name: 'DELETE', exact: true }).click();
	await expect(page).not.toHaveURL(new RegExp(`${series}$`));
	expect((await page.request.get(series)).status()).toBe(404);
}

test('a series added, deleted and added again from its preview comes back', async ({ page }) => {
	const preview = previewOf('/manga/readd-walk');
	const first = await add(page, preview);
	await remove(page, first);

	await page.goto(preview);
	await expect(page.getByRole('button', { name: /ADD TO LIBRARY/ }).first()).toBeVisible();
	await add(page, preview);
	await expect(page.locator('body')).not.toContainText('another series here');
	await expect(page.locator('body')).not.toContainText('deleted here once');
	const list = page.getByRole('region', { name: /Chapters/ });
	await expect(list.locator('.entry')).toHaveCount(3);
});

test('read online after its delete, it is a record, and ADD makes it the library’s', async ({
	page
}) => {
	test.setTimeout(60_000);
	const preview = previewOf('/manga/readd-online');
	await remove(page, await add(page, preview));

	await page.goto(preview);
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
		timeout: 20_000
	});
	await page.goto(preview);
	await expect(page.locator('.row.record')).toContainText('Not in library');

	await add(page, preview);
	await expect(page.getByRole('region', { name: /Chapters/ }).locator('.entry')).toHaveCount(3);
});

test('the same title added from three sources is three series, each its own', async ({ page }) => {
	const db = browseDb();
	try {
		for (const m of MIRRORS) {
			db.prepare(
				`INSERT OR REPLACE INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
				VALUES (?, ?, 'manga', 1, '1.0', '1.4', ?, 0, 0, '')`
			).run(m.pkg, m.name, m.pkg.padEnd(64, '0'));
			db.prepare(
				`INSERT OR REPLACE INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
			).run(m.id, m.pkg, m.name);
		}
		// The same path at each: the fake answers the same title and chapters.
		const added = [];
		for (const source of [SOURCES.open.id, ...MIRRORS.map((m) => m.id)])
			added.push(await add(page, previewOf('/manga/readd-thrice', source)));
		expect(new Set(added).size).toBe(3);
		for (const series of added) {
			await page.goto(series);
			await expect(page.getByRole('region', { name: /Chapters/ }).locator('.entry')).toHaveCount(3);
		}
	} finally {
		// Shared world: the mirrors and their series go again.
		for (const m of MIRRORS) {
			db.prepare(`DELETE FROM series WHERE origin_key LIKE ?`).run(`mihon:${m.id}:%`);
			db.prepare(`DELETE FROM engine_sources WHERE pkg = ?`).run(m.pkg);
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = ?`).run(m.pkg);
		}
		db.close();
	}
});
