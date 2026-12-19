/**
 * A server of your own in the web edition (doc/OPDS.md, "Editions"), through
 * the real development fetcher (`yarn run build:fetcher --dev`), in Chromium
 * and Firefox: ADD A SERVER from its address, the sign-in once it asks, FOUND
 * and ADD THE SERVER, its page, a series, and READ page by page, each page
 * asked of the server with its sign-in, and the server told where the reader is.
 *
 * Against the fake Komga (tests/helpers/opds-server.ts), never a real one,
 * with its invented titles. It listens on 127.0.0.1, which the development
 * fetcher may always reach (src/lib/fetcher/reach.ts, `builtInAllowed`), so
 * the fetcher's window does not open: asking the reader is own-network.e2e.ts'.
 * Needs no engine: the server pages are the server worker's own.
 */
import { expect, test, type Page } from '@playwright/test';
import { fetcherBrowser } from './extension';
import {
	OPDS_PASSWORD,
	OPDS_USER,
	startOpdsServer,
	type OpdsServer
} from '../../tests/helpers/opds-server';

let komga: OpdsServer;
test.beforeAll(async () => {
	komga = await startOpdsServer({ flavour: 'komga' });
});
test.afterAll(() => komga?.close());

async function booted(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** The reader's requests for one book's pages, by page number. */
const pagesAsked = (book: string) =>
	komga.requests
		.map((r) => new RegExp(`/books/${book}/pages/(\\d+)`).exec(r.url))
		.filter((m) => m !== null)
		.map((m) => Number(m[1]));

test('a server of your own in a tab: added through the fetcher, browsed, and read page by page', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const browser = await fetcherBrowser(baseURL, 'opds', browserName);
	try {
		const { page } = browser;
		page.setDefaultTimeout(60_000);
		await page.goto('/browse/server/add');
		await booted(page);
		// The web edition's three steps: the fetcher's, then reach and read.
		await expect(page.locator('.step')).toHaveCount(3);
		await page.getByLabel('ADDRESS').fill(new URL(komga.url).host);
		await expect(page.locator('[data-where="own"]')).toBeVisible();
		await page.getByRole('button', { name: 'ALLOW AND CHECK →' }).click();
		// It answered 401 through the fetcher: the sign-in, never before.
		await expect(page.getByText('Komga asks for a sign-in.')).toBeVisible();
		await page.getByLabel('NAME', { exact: true }).fill(OPDS_USER);
		await page.getByLabel('PASSWORD').fill(OPDS_PASSWORD);
		await page.getByRole('button', { name: 'SIGN IN AND CHECK →' }).click();
		const found = page.getByRole('region', { name: 'FOUND' });
		await expect(found).toContainText(`SIGNED IN AS ${OPDS_USER}`);
		await expect(found).toContainText('2 LIBRARIES · 3 SERIES · SEARCH');
		await expect(page.locator('body')).not.toContainText(OPDS_PASSWORD);
		await found.getByRole('button', { name: 'ADD THE SERVER →' }).click();
		await expect(page).toHaveURL(/\/browse\/server\/\d+\?added=1/);

		// Its page: the root's groups, and a series from them.
		await expect(page.getByText('01 — KEEP READING')).toBeVisible();
		await page
			.getByRole('link', { name: /Lantern Harbor Vol\. 01/ })
			.first()
			.click();
		await expect(page.getByRole('heading', { name: 'Lantern Harbor' })).toBeVisible();
		await expect(page.getByText('PAGES FROM THE SERVER').first()).toBeVisible();
		await page.getByRole('button', { name: '+ ADD TO LIBRARY' }).click();
		await expect(page.getByText('ADDED TO THE LIBRARY · FROM Komga')).toBeVisible();

		// READ, page by page.
		const before = komga.requests.length;
		await page.getByRole('button', { name: '▶ READ' }).first().click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		await expect(page.getByRole('img', { name: 'Page 1', exact: true }).first()).toBeVisible();
		for (let n = 2; n <= 4; n++) {
			await page.keyboard.press('PageDown');
			await expect(page.getByRole('img', { name: `Page ${n}`, exact: true }).first()).toBeVisible();
		}
		// Each page its own request, the sign-in on every one, and the book's whole
		// file never asked. (The reader asks ahead, so that all four were asked
		// says nothing of the turns: the pages drawn above do.)
		await expect.poll(() => new Set(pagesAsked('b11')).size).toBe(4);
		const asked = komga.requests.slice(before).filter((r) => /\/books\/b11\//.test(r.url));
		expect(asked.filter((r) => /\/books\/b11\/file\//.test(r.url))).toEqual([]);
		expect(asked.every((r) => r.headers.authorization)).toBe(true);

		// Its last page finishes it, and the server is told so through the fetcher.
		// The fake has no such route (404), and reading goes on all the same.
		const told = () => komga.requests.filter((r) => r.url === '/api/v1/books/b11/read-progress');
		await expect.poll(() => told().length, { timeout: 30_000 }).toBeGreaterThan(0);
		expect(told().every((r) => r.method === 'PATCH')).toBe(true);
		expect(told().every((r) => r.headers.authorization?.startsWith('Basic '))).toBe(true);
		expect(told()[0].headers['content-type']).toBe('application/json');
		await expect(page.getByRole('img', { name: 'Page 4', exact: true }).first()).toBeVisible();
	} catch (e) {
		console.log(
			`${browser.report()}\nthe server was asked: ${komga.requests.map((r) => r.url).join(', ')}`
		);
		throw e;
	} finally {
		await browser.close();
	}
});
