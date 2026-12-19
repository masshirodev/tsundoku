/**
 * Where the web edition's time goes on the way to a chapter's first page
 * (doc/WEB-EDITION.md, "Where a call's time goes"): a source's POPULAR, a
 * series with its chapter list, and one chapter's page list and first page,
 * walked twice with the timing log on, cold and then warm. Each call into the
 * engine is split into Java, the network and scripts (web/engine-profile.js),
 * and the engine's start into its steps; the records and a table of them are
 * attached to the test, in Chromium and Firefox, and so is time to first page:
 * from the press that opens the chapter to its first page's image decoded.
 *
 * Every document load starts an engine of its own (web/boot.js), and the log
 * is the document's, so the starts go: 1, `ready` (the app's first visit, the
 * one start that is cold in every way); 2 and 3, installWebtoons' two pages,
 * which convert the extension and keep it under /files/engine; then the
 * service worker's kept jar is deleted, from a static file of the origin that
 * runs no engine, so nothing asks for the jar again before 4, the cold walk's
 * own document: the build's first start in this browser by the `start`
 * record's rule (web/engine-start.js), the jar fetched and kept anew, while
 * the converted extension and CheerpJ's runtime in the browser's HTTP cache
 * are still warm; and 5, the warm walk's document, everything kept. So the two
 * walks compare an engine whose jar was not yet kept with one whose jar was,
 * the extension converted for both: a reader's first visit after installing,
 * against every visit after it.
 *
 * It asserts the records' shape, never a duration: a test that times the
 * machine is a flake waiting for load. The numbers are for reading.
 *
 * It needs the engine's jar, since what it measures is Java in CheerpJ, so it
 * skips without one, as read.e2e.ts does. The extension and its made-up site
 * are browse.e2e.ts's (web/tests/extension.ts): nothing reaches the real
 * webtoons.com.
 */
import { expect, test, type Page } from '@playwright/test';
import { fakeWebtoons, fetcherBrowser, installWebtoons, ready, startRepo } from './extension';

test.skip(
	process.env.TSUNDOKU_ENGINE_JAR === undefined,
	'needs the engine: build the web edition with TSUNDOKU_ENGINE_JAR (doc/TESTING.md, "The web edition")'
);

let repo: Awaited<ReturnType<typeof startRepo>>;
test.beforeAll(async () => {
	repo = await startRepo();
});
test.afterAll(() => repo?.close());

type JarReads = { reads: number; bytes: number; ms: number };
type Call = {
	kind: 'call';
	path: string;
	at: number;
	waited: number;
	ran: number;
	concurrent?: true;
	fetching?: number;
	fetches?: number;
	scripting?: number;
	scripts?: number;
	java?: number;
	jar?: JarReads;
};
type Start = {
	kind: 'start';
	at: number;
	state: string;
	runtime?: number;
	library?: number;
	started?: number;
	cold: boolean;
	jar: JarReads;
};
type Timing = { kind: string; at: number; [k: string]: unknown };

/** A step of the walk: the log's clock (ms since the tab started) when it began and ended. */
type Step = { name: string; from: number; to: number };

/** The leading tab's log (web/timing.js). */
const log = (page: Page) =>
	page.evaluate(
		() => (globalThis as { __tsundokuTimings?: unknown[] }).__tsundokuTimings ?? []
	) as Promise<Timing[]>;

/** The tab's clock, the one the log's `at` is on. */
const clock = (page: Page) => page.evaluate(() => performance.now());

/**
 * The walk, from BROWSE to the first page of a chapter: what each step took
 * on the log's clock, and time to first page as the tab measured it.
 */
async function walk(page: Page): Promise<{ steps: Step[]; firstPage: number }> {
	const steps: Step[] = [];
	const step = async (name: string, act: () => Promise<void>) => {
		const from = await clock(page);
		await act();
		steps.push({ name, from, to: await clock(page) });
	};
	await page.goto('/browse');
	await expect(page.locator('html')).toHaveAttribute('data-web-engine', 'ready', {
		timeout: 180_000
	});
	const tile = page.locator('a[href^="/downloads/source/"]', { hasText: 'Fake Strip One' });
	await step('popular', async () => {
		await page
			.getByRole('link', { name: /Webtoons\.com/ })
			.first()
			.click();
		await expect(tile).toBeVisible({ timeout: 180_000 });
	});
	const cta = page.locator('.cta-go .cta');
	await step('series and its chapters', async () => {
		await tile.click();
		// ▶ READ on a first visit; ▶ CONTINUE once a chapter was opened.
		await expect(cta).toContainText('▶', { timeout: 180_000 });
	});
	await page.evaluate(() => {
		sessionStorage.removeItem('profile-pressed');
		sessionStorage.removeItem('profile-first-page');
	});
	await step('pages and the first', async () => {
		await cta.click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 180_000 });
		await expect
			.poll(() => page.evaluate(() => sessionStorage.getItem('profile-first-page')), {
				timeout: 180_000
			})
			.not.toBeNull();
	});
	const firstPage = await page.evaluate(
		() =>
			Number(sessionStorage.getItem('profile-first-page')) -
			Number(sessionStorage.getItem('profile-pressed'))
	);
	return { steps, firstPage };
}

/** The records' shape: the split adds up, and nothing in it is below nothing. */
function checkCalls(calls: Call[]) {
	for (const c of calls) {
		expect(c.waited, c.path).toBeGreaterThanOrEqual(0);
		expect(c.ran, c.path).toBeGreaterThanOrEqual(0);
		if (c.concurrent) continue;
		for (const k of ['fetching', 'fetches', 'scripting', 'scripts', 'java'] as const)
			expect(c[k], `${c.path} ${k}`).toBeGreaterThanOrEqual(0);
		// Each part is rounded on its own: a millisecond either way.
		expect(c.java! + c.fetching! + c.scripting!, c.path).toBeLessThanOrEqual(c.ran + 2);
		expect(c.jar, c.path).toMatchObject({
			reads: expect.any(Number),
			bytes: expect.any(Number),
			ms: expect.any(Number)
		});
	}
}

/** The calls that answered during a step. */
const during = (calls: Call[], s: Step) => calls.filter((c) => c.at >= s.from && c.at <= s.to);

/** A table to read: one row a call, by step, and the start's. */
function table(name: string, starts: Start[], calls: Call[], steps: Step[], firstPage: number) {
	const rows = [
		`${name}: time to first page ${firstPage} ms`,
		...starts.map(
			(s) =>
				`start (${s.cold ? 'cold' : 'warm'}, ${s.state}) at ${s.at}: runtime ${s.runtime} library ${s.library} started ${s.started}; jar ${s.jar.reads} reads ${s.jar.bytes} B ${s.jar.ms} ms`
		),
		'step | path | waited | ran | java | fetching (n) | scripting (n) | jar reads | jar B | jar ms'
	];
	for (const s of steps)
		for (const c of during(calls, s))
			rows.push(
				c.concurrent
					? `${s.name} | ${c.path} | ${c.waited} | ${c.ran} | concurrent`
					: `${s.name} | ${c.path} | ${c.waited} | ${c.ran} | ${c.java} | ${c.fetching} (${c.fetches}) | ${c.scripting} (${c.scripts}) | ${c.jar!.reads} | ${c.jar!.bytes} | ${c.jar!.ms}`
			);
	return rows.join('\n');
}

test('the way to a chapter’s first page, cold and warm: each call split into Java, the network and scripts, and the engine’s start', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(900_000);
	const site = await fakeWebtoons();
	const browser = await fetcherBrowser(baseURL, 'profile', browserName, site);
	try {
		const { page, context } = browser;
		page.setDefaultTimeout(180_000);
		// The log is on from the first visit, so the first start is in it, and
		// time to first page is taken in the tab, over the reader's own load.
		await context.addInitScript(() => {
			localStorage.setItem('tsundoku-timing', '1');
			addEventListener(
				'click',
				(e) => {
					if ((e.target as Element | null)?.closest?.('.cta-go .cta'))
						sessionStorage.setItem('profile-pressed', String(Date.now()));
				},
				true
			);
			document.addEventListener(
				'load',
				(e) => {
					const img = e.target;
					if (
						!(img instanceof HTMLImageElement) ||
						img.alt !== 'Page 1' ||
						!sessionStorage.getItem('profile-pressed') ||
						sessionStorage.getItem('profile-first-page')
					)
						return;
					void img
						.decode()
						.catch(() => {})
						.then(() => sessionStorage.setItem('profile-first-page', String(Date.now())));
				},
				true
			);
		});
		await ready(page);
		await installWebtoons(page, repo.base);
		// The jar forgotten, from a document that runs no engine: the next
		// start is the build's first in this browser again. Every document's
		// boot asks the service worker to keep the shell (web/boot.js,
		// MSG.precache), the jar in it, so the jar is waited for before it is
		// deleted: a copy put back after the delete would make the cold walk warm.
		await page.goto('/engine-worker.js');
		const kept = () =>
			page.evaluate(async () => {
				let n = 0;
				for (const name of await caches.keys()) {
					const cache = await caches.open(name);
					for (const req of await cache.keys())
						if (new URL(req.url).pathname.startsWith('/engine/')) n++;
				}
				return n;
			});
		await expect
			.poll(kept, { timeout: 60_000, message: 'the shell never held the jar' })
			.toBeGreaterThan(0);
		const forgotten = await page.evaluate(async () => {
			let n = 0;
			for (const name of await caches.keys()) {
				const cache = await caches.open(name);
				for (const req of await cache.keys())
					if (new URL(req.url).pathname.startsWith('/engine/') && (await cache.delete(req))) n++;
			}
			return n;
		});
		// And gone for good: nothing late has put it back.
		expect(await kept(), 'the jar came back after it was deleted').toBe(0);
		expect(forgotten, 'the service worker kept the jar').toBeGreaterThan(0);

		const runs: { name: string; starts: Start[]; calls: Call[] }[] = [];
		for (const name of ['cold', 'warm']) {
			// Each walk opens BROWSE as a document of its own: one engine start each.
			const { steps, firstPage } = await walk(page);
			const records = await log(page);
			const starts = records.filter((r): r is Start => r.kind === 'start');
			const calls = records.filter((r): r is Call => r.kind === 'call');
			await test.info().attach(`${browserName}-${name}-records.json`, {
				body: JSON.stringify({ steps, firstPage, records }, null, 1),
				contentType: 'application/json'
			});
			await test.info().attach(`${browserName}-${name}-table.txt`, {
				body: table(`${browserName} ${name}`, starts, calls, steps, firstPage),
				contentType: 'text/plain'
			});
			runs.push({ name, starts, calls });

			// One start a visit, ready, and the first visit's the build's first.
			expect(starts).toHaveLength(1);
			expect(starts[0]).toMatchObject({ state: 'ready', cold: name === 'cold' });
			expect(starts[0].started).toBeGreaterThanOrEqual(starts[0].library!);
			expect(starts[0].library).toBeGreaterThanOrEqual(starts[0].runtime!);
			checkCalls(calls);
			expect(firstPage).toBeGreaterThan(0);
			// The walk asked the site through the engine, and the network's wait
			// was taken out of Java. Cold, every step did; warm, a screen can be
			// drawn from what the source said before and its call answer after
			// the step, so only the walk as a whole is held to it.
			if (name === 'cold')
				for (const s of steps)
					expect(
						during(calls, s).some((c) => (c.fetches ?? 0) > 0),
						`a call of "${s.name}" fetched`
					).toBe(true);
			else expect(calls.some((c) => (c.fetches ?? 0) > 0)).toBe(true);
		}
		// Classes are loaded from the jar as the engine starts.
		expect(runs[0].starts[0].jar.reads).toBeGreaterThan(0);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		site.close();
	}
});
