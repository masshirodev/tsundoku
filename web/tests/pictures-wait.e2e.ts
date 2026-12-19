/**
 * A page's data before pictures (doc/WEB-EDITION.md, "Pages before
 * pictures"): BROWSE › EXTENSIONS › AVAILABLE with forty extensions whose
 * icons are this test's, held unanswered. The server worker lets at most
 * four icons run at once (web/request-lanes.js), so the fetcher is asked
 * for no more than four, a navigation is answered while they hang, and the
 * rest are asked for once the four are let go.
 *
 * Needs the development fetcher but no engine: the list and its icons are the
 * server worker's own requests. The icons' host is www.webtoons.com, which the
 * test browser resolves to this machine (extension.ts, FAKED_HOSTS): a host
 * other than the repository's, as a real index often names, from which the
 * server fetches an icon only when it is on the internet (from the typed
 * repository's own origin it may be local: own-network.e2e.ts). Chromium only: Firefox resolves that name to whichever loopback
 * it likes, and the lanes are the same script in both.
 *
 * Chromium sends that name to a proxy named in the environment (`HTTP_PROXY`)
 * rather than through its resolver rules, so behind one no icon reaches this
 * test's site and the case is red: run it with the proxy unset.
 */
import { expect, test } from '@playwright/test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { KEIYOUSHI, extensionRow, fetcherBrowser } from './extension';

const COUNT = 40;
const pkgOf = (i: number) =>
	`eu.kanade.tachiyomi.extension.all.lanetest${String(i).padStart(2, '0')}`;
const nameOf = (i: number) => `Lane Test ${String(i).padStart(2, '0')}`;

/** The repository (on 127.0.0.1) and its icons (asked for as www.webtoons.com), from one server. */
async function startLaneRepo() {
	const png = await sharp({
		create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 40, b: 90 } }
	})
		.png()
		.toBuffer();
	const asked = new Set<string>();
	const held: ServerResponse[] = [];
	let inFlight = 0;
	let most = 0;
	let holding = true;
	const answerIcon = (res: ServerResponse) => {
		inFlight--;
		res.writeHead(200, { 'content-type': 'image/png' }).end(png);
	};
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const path = new URL(req.url ?? '/', 'http://x').pathname;
		if (path.startsWith('/icon/')) {
			asked.add(path);
			inFlight++;
			most = Math.max(most, inFlight);
			if (holding) held.push(res);
			else answerIcon(res);
			return;
		}
		const json = (body: unknown) =>
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
		if (path === '/lanes/repo.json')
			return json({ meta: { name: 'Lane Repo', signingKeyFingerprint: KEIYOUSHI } });
		if (path === '/lanes/index.json')
			return json({
				signingKey: KEIYOUSHI,
				extensionList: {
					extensions: Array.from({ length: COUNT }, (_, i) => ({
						packageName: pkgOf(i),
						name: nameOf(i),
						versionCode: 1,
						versionName: '1.6.1',
						extensionLib: '1.6',
						resources: {
							apkUrl: `${base}/lanes/apk/${pkgOf(i)}.apk`,
							iconUrl: `http://www.webtoons.com:${port}/icon/${pkgOf(i)}.png`
						},
						sources: [
							{
								id: String(i + 1),
								name: nameOf(i),
								language: 'all',
								homeUrl: 'https://example.org'
							}
						]
					}))
				}
			});
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as AddressInfo).port;
	const base = `http://127.0.0.1:${port}`;
	return {
		base,
		asked,
		get inFlight() {
			return inFlight;
		},
		get most() {
			return most;
		},
		/** Answers every held icon, and every one asked for from now on. */
		letGo() {
			holding = false;
			for (const res of held.splice(0)) answerIcon(res);
		},
		close: () => {
			server.closeAllConnections();
			server.close();
		}
	};
}

let repo: Awaited<ReturnType<typeof startLaneRepo>>;
test.beforeAll(async () => {
	repo = await startLaneRepo();
});
test.afterAll(() => repo?.close());

test('a screen of icons held unanswered: four asked for at a time, and a navigation answered meanwhile', async ({
	baseURL,
	browserName
}) => {
	test.skip(
		browserName !== 'chromium',
		'the icons’ made-up host resolves to 127.0.0.1 in Chromium only'
	);
	test.setTimeout(240_000);
	const browser = await fetcherBrowser(baseURL, 'pictures-wait', browserName);
	try {
		const { page } = browser;
		await page.goto(
			`/browse/extensions?tab=repos&add=${encodeURIComponent(`${repo.base}/lanes/index.json`)}`
		);
		await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
			timeout: 60_000
		});
		await expect(page.locator('.found')).toContainText('FOUND · Lane Repo', { timeout: 60_000 });
		await page.getByRole('button', { name: 'ADD Lane Repo' }).click();
		await expect(extensionRow(page, 'Lane Repo')).toBeVisible();

		await page.locator('a.tab', { hasText: 'AVAILABLE' }).click();
		await expect(extensionRow(page, nameOf(0))).toBeVisible({ timeout: 30_000 });
		// The rows on screen ask for well over four icons; four reach the site.
		await expect.poll(() => repo.inFlight, { timeout: 60_000 }).toBe(4);
		await page.waitForTimeout(1_500);
		expect(repo.most).toBe(4);
		expect(repo.asked.size).toBe(4);

		// The page's own data is not behind them: REPOSITORIES opens while all
		// four still hang.
		const started = Date.now();
		await page.locator('a.tab', { hasText: 'REPOSITORIES' }).click();
		await expect(extensionRow(page, 'Lane Repo')).toBeVisible({ timeout: 15_000 });
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(repo.inFlight).toBe(4);

		// Let go, the rest come, still four at most at once.
		repo.letGo();
		await page.locator('a.tab', { hasText: 'AVAILABLE' }).click();
		await expect.poll(() => repo.asked.size, { timeout: 60_000 }).toBeGreaterThan(8);
		expect(repo.most).toBe(4);
	} catch (e) {
		// Said here: in `finally` the test is not marked failed yet, so a check
		// of its status there never printed this. A proxy taken from the
		// environment shows here as icons the site was never asked for.
		console.log(`${browser.report()}\nicons asked: ${repo.asked.size}`);
		throw e;
	} finally {
		await browser.close();
	}
});
