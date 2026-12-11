/**
 * The web edition under its Content-Security-Policy (doc/WEB-EDITION.md, "The
 * Content-Security-Policy"): the build served by a host of this test's own,
 * on a port from the OS, sending the policy on every answer as tsundoku.lt's
 * Caddy site block does (web/tests/csp-server.ts), enforcing, with every
 * violation the browser reports kept.
 *
 * The start, the server worker and its database, a write and a reload all
 * run under it with nothing reported; the script sandbox's `data:` worker
 * still runs a script under the engine worker's policy, with an opaque
 * origin, and is refused under the page's; and the document quotes both
 * policies the test sends. Chromium and Firefox, as every web spec.
 *
 * What it cannot reach here: the engine (CheerpJ from its CDN) needs the jar,
 * which test:web's build has not got, so the engine's part was measured by
 * running the whole web suite with the jar against this host (the document's
 * "How the policy was fitted"); and Google's, Dropbox's and Microsoft's real
 * addresses, which the cloud specs stand in for.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SANDBOX_SOURCE } from '../script-sandbox.js';
import {
	ENGINE_POLICY,
	ENGINE_PROBE_PATH,
	POLICY,
	startCspServer,
	type CspReport,
	type CspServer
} from './csp-server';

let host: CspServer;
test.beforeAll(async () => {
	host = await startCspServer();
});
test.afterAll(() => host?.close());

/** Violations the page saw itself, beside the reports the browser posts. */
async function watchViolations(page: Page) {
	await page.addInitScript(() => {
		const seen: string[] = [];
		(window as unknown as { __violations: string[] }).__violations = seen;
		document.addEventListener('securitypolicyviolation', (e) =>
			seen.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)
		);
	});
}
const violations = (page: Page) =>
	page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);

async function started(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 30_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 30_000 });
}

/** The reports this test's own pages caused: the host is shared by the file's cases. */
const reportsSince = (n: number) => host.reports.slice(n);

/** The marker a page asks for, refused on purpose (`img-src` has no other host), to know its refusals are all in. */
const MARK = 'http://csp-mark.invalid/mark.png';

/**
 * Every refusal since `before`, once all are in: the page's own
 * `securitypolicyviolation` events, and the reports the browser posted to the
 * host. Both come late, so the page asks for the marker, a picture from a host
 * the policy does not name, and waits for its refusal; the marker is left out.
 *
 * Firefox posts a report from every document and worker. Chromium posts none
 * from a page the service worker controls (measured; it still refuses, and
 * still fires the event), so there the page's events are what is read.
 */
async function settledRefusals(page: Page, before: number, browserName: string) {
	await page.evaluate((mark) => {
		const img = new Image();
		img.src = mark;
		document.body.append(img);
	}, MARK);
	await expect
		.poll(() => violations(page), { timeout: 15_000 })
		.toContainEqual(expect.stringContaining(MARK));
	const isMark = (r: CspReport) => (r['blocked-uri'] ?? '').startsWith(MARK);
	if (browserName === 'firefox')
		await expect.poll(() => reportsSince(before).some(isMark), { timeout: 15_000 }).toBe(true);
	return {
		page: (await violations(page)).filter((v) => !v.includes(MARK)),
		reports: reportsSince(before).filter((r) => !isMark(r))
	};
}

test('the edition starts, writes and reloads under the policy, and nothing is refused', async ({
	page,
	browserName
}) => {
	const before = host.reports.length;
	await watchViolations(page);
	await page.goto(`${host.base}/`);
	await started(page);
	await expect(page.getByText('GET STARTED').first()).toBeVisible();

	// The server worker answered, from a database it opened in this browser.
	await page.getByRole('link', { name: '+ NEW SHELF' }).click();
	const field = page.getByRole('textbox', { name: 'New shelf name' });
	await field.fill('Invented Shelf');
	await field.press('Enter');
	await expect(page).toHaveURL(/[?&]shelf=/);
	await page.reload();
	await started(page);
	await expect(page.getByRole('link', { name: /Invented Shelf/i }).first()).toBeVisible();

	// The host sends the page's policy with everything but the engine worker,
	// and the engine worker's with it. Asked of the host itself: the service
	// worker answers some of these addresses from its copy or the in-tab server.
	const sent = async (path: string) =>
		(await page.request.get(`${host.base}${path}`)).headers()['content-security-policy'];
	for (const path of [
		'/',
		'/index.html',
		'/series/1',
		'/boot.js',
		'/service-worker.js',
		'/server/worker.js'
	])
		expect(await sent(path), path).toBe(`${POLICY}; report-uri /__csp-report`);
	expect(await sent('/engine-worker.js')).toBe(`${ENGINE_POLICY}; report-uri /__csp-report`);
	// The tab is controlled by the service worker, and the page it shows came
	// from its copy; the marker in settledRefusals is refused, so that copy
	// carries the policy.
	expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

	expect(await settledRefusals(page, before, browserName)).toEqual({ page: [], reports: [] });
});

test.describe('the script sandbox', () => {
	// The probe worker is the host's own, not a file of the build, so no
	// service worker may answer its address with the in-tab server's 404.
	test.use({ serviceWorkers: 'block' });

	test('runs a script under the engine worker’s policy, in a worker with no origin of its own', async ({
		page,
		browserName
	}) => {
		const before = host.reports.length;
		await watchViolations(page);
		await page.goto(`${host.base}/`);
		// Made as the engine worker makes it (web/script-sandbox.js), from a
		// worker served with the engine worker's policy: a data: worker takes
		// its maker's.
		const answers = await page.evaluate(
			async ({ probe, source }) => {
				const w = new Worker(probe);
				const ask = (script: string) =>
					new Promise<string>((resolve) => {
						w.onmessage = ({ data }) => resolve(String(data));
						w.postMessage({ source, script });
					});
				const sum = await ask('[1, 2, 3].reduce((a, b) => a + b)');
				const origin = await ask('self.origin');
				w.terminate();
				return { sum, origin };
			},
			{ probe: ENGINE_PROBE_PATH, source: SANDBOX_SOURCE }
		);
		expect(answers).toEqual({ sum: '{"value":6}', origin: '{"value":"null"}' });
		expect(await settledRefusals(page, before, browserName)).toEqual({ page: [], reports: [] });
	});

	test('is refused under the page’s policy, which allows no eval and no data: worker', async ({
		page
	}) => {
		const before = host.reports.length;
		await watchViolations(page);
		await page.goto(`${host.base}/`);
		// Firefox checks the policy after the worker is made, so the worker is
		// left to fail rather than ended at once (which would cancel the check).
		const answer = await page.evaluate(
			(source) =>
				new Promise<string>((resolve) => {
					const w = new Worker('data:text/javascript,' + encodeURIComponent(source));
					w.onmessage = ({ data }) => resolve(`ran: ${data}`);
					w.onerror = (e) => {
						e.preventDefault();
						resolve('refused');
					};
					w.postMessage('1 + 1');
				}),
			SANDBOX_SOURCE
		);
		expect(answer).toBe('refused');
		await expect
			.poll(() => violations(page))
			.toContainEqual(expect.stringMatching(/^worker-src data/));
		// And the browser reported it to the host: the cases that find no
		// report would see one.
		await expect
			.poll(() =>
				reportsSince(before).map((r) => r['effective-directive'] ?? r['violated-directive'])
			)
			.toContainEqual(expect.stringMatching(/^worker-src/));
	});
});

/** A one-pixel PNG, for a catalogue's picture answered here. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
	'base64'
);

test('a catalogue’s pictures drawn straight from its host are not refused', async ({
	context,
	page,
	browserName
}) => {
	// The links screen draws AniList's covers as AniList gives them
	// (src/lib/server/catalogue.ts, coverUrl), and a film's stage draws TMDB's
	// backdrop (src/lib/server/tmdb.ts). Answered here, so nothing reaches
	// either; the policy is checked before the request is made, so the answer
	// does not hide a refusal.
	const hosts = ['https://s4.anilist.co', 'https://image.tmdb.org'];
	for (const h of hosts)
		await context.route(`${h}/**`, (route) =>
			route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
		);
	const before = host.reports.length;
	await watchViolations(page);
	await page.goto(`${host.base}/`);
	await started(page);
	const drawn = await page.evaluate(
		(urls) =>
			Promise.all(
				urls.map(
					(url) =>
						new Promise<string>((resolve) => {
							const img = new Image();
							img.onload = () => resolve(`${url} ${img.naturalWidth}`);
							img.onerror = () => resolve(`${url} refused`);
							img.src = url;
							document.body.append(img);
						})
				)
			),
		[
			'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/invented.png',
			'https://image.tmdb.org/t/p/w1280/invented.png'
		]
	);
	expect(drawn).toEqual([
		'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/invented.png 1',
		'https://image.tmdb.org/t/p/w1280/invented.png 1'
	]);
	expect(await settledRefusals(page, before, browserName)).toEqual({ page: [], reports: [] });
});

test('the document quotes the policy tsundoku.lt is to send', () => {
	const doc = readFileSync('doc/WEB-EDITION.md', 'utf8');
	expect(doc).toContain(`Content-Security-Policy "${POLICY}"`);
	expect(doc).toContain(`Content-Security-Policy "${ENGINE_POLICY}"`);
});
