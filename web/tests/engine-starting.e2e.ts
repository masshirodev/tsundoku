/**
 * The web edition's engine starts on every visit, and what waits for it says
 * so (doc/BROWSE.md, "While the engine starts"; handoff `web-edition-states`,
 * the Engine boards): a source's page, SEARCH THE SOURCES, a preview; what a
 * source said on an earlier visit, drawn until it answers; BROWSE, which does
 * not wait; another tab of the same browser; and a start that fails.
 *
 * The start is held by the test. The tab's `new Worker('/engine-worker.js')`
 * is answered here by a stand-in that says `runtime`, `engine` and `ready`
 * when the test lets it, so no jar and no network is needed. It differs from
 * the real engine in that its steps take no time of their own, and it keeps
 * and runs no extension; the last case holds the real one, where the build has
 * its jar. The fetcher is the real development build.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { decodeHead, encodeAnswer, fromBase64 } from '../engine-frame.js';
import { fakeWebtoons, fetcherBrowser, installWebtoons, ready, startRepo } from './extension';

const SOURCE = { id: '1', name: 'Webtoons.com', lang: 'en', baseUrl: 'https://example.org' };
/** A second source of the same extension, for a case that needs two. */
const OTHER = { id: '2', name: 'Lantern Comics', lang: 'en', baseUrl: 'https://example.net' };

/** What the stand-in engine does next, set by a case between two visits. */
type Engine = {
	/** A start waits here until let go: before the tab's first word on it, before `engine`, before `ready`. */
	hold: { word: boolean; engine: boolean; ready: boolean };
	fail: boolean;
	/** Calls wait here once the engine is ready: the first call's own time. */
	holdCalls: boolean;
	popular: string[];
	asked: string[];
	/** What the extension says it holds, read when it is installed. */
	sources: (typeof SOURCE)[];
};

async function standInEngine(context: BrowserContext): Promise<Engine> {
	const engine: Engine = {
		hold: { word: false, engine: false, ready: false },
		fail: false,
		holdCalls: false,
		popular: ['Lantern Bay', 'Paper Moths'],
		asked: [],
		sources: [SOURCE]
	};
	const until = async (held: () => boolean) => {
		while (held()) await new Promise((r) => setTimeout(r, 50));
	};
	const url = (title: string) => `/${title.toLowerCase().replaceAll(' ', '-')}`;
	const answer = (method: string, b: { mangaData?: { url?: string } }): unknown => {
		const title = engine.popular.find((t) => url(t) === b.mangaData?.url) ?? engine.popular[0];
		switch (method) {
			case 'extensionInfo':
				return { name: SOURCE.name, versionName: '1.6.2', sources: engine.sources };
			case 'supportLatestManga':
				return true;
			case 'getPopularManga':
				return {
					mangas: engine.popular.map((t) => ({ url: url(t), title: t, status: 1 })),
					hasNextPage: false
				};
			case 'getLatestManga':
			case 'getSearchManga':
				return { mangas: [{ url: '/found', title: 'Glass Orchard' }], hasNextPage: false };
			case 'getDetailsManga':
				return { url: url(title), title, status: 1 };
			case 'getChapterList':
				return [{ url: `${url(title)}/1`, name: 'Chapter 1', chapter_number: 1 }];
			default:
				return [];
		}
	};
	await context.exposeBinding(
		'__standInStep',
		async (_source, step: 'word' | 'engine' | 'ready') => {
			await until(() => engine.hold[step]);
			return engine.fail ? 'failed' : step;
		}
	);
	await context.exposeBinding('__standInEngine', async (_source, head: string, body: string) => {
		const path = new URL(decodeHead(head).url, 'http://x').pathname;
		if (path !== '/dalvik')
			return encodeAnswer(
				path === '/challenges' ? 200 : 404,
				[['content-type', 'application/json']],
				new TextEncoder().encode('{}')
			);
		const b = JSON.parse(new TextDecoder().decode(fromBase64(body)));
		await until(() => engine.holdCalls);
		engine.asked.push(b.method);
		return encodeAnswer(
			200,
			[['content-type', 'application/json']],
			new TextEncoder().encode(JSON.stringify(answer(b.method, b)))
		);
	});
	await context.addInitScript(() => {
		const w = window as unknown as {
			__standInEngine: (head: string, body: string) => Promise<string>;
			__standInStep: (step: string) => Promise<string>;
		};
		const RealWorker = window.Worker;
		class EngineWorker {
			onmessage: ((e: { data: unknown }) => void) | null = null;
			terminate() {}
			async postMessage(message: { type?: string }, [port]: MessagePort[] = []) {
				if (message.type !== 'engine-start') return;
				const say = (more: object) => this.onmessage?.({ data: { type: 'engine-state', ...more } });
				port.onmessage = async ({ data }) =>
					port.postMessage({
						id: data.id,
						answer: await w.__standInEngine(data.head, data.body ?? '')
					});
				// The real worker says `runtime` again, after the tab has.
				say({ state: 'starting', step: 'runtime' });
				if ((await w.__standInStep('engine')) === 'failed')
					return say({ state: 'failed', why: 'held to fail' });
				say({ state: 'starting', step: 'engine' });
				await w.__standInStep('ready');
				say({ state: 'ready' });
			}
		}
		window.Worker = new Proxy(RealWorker, {
			construct: (real, args) =>
				String(args[0]).endsWith('/engine-worker.js')
					? new EngineWorker()
					: Reflect.construct(real, args)
		});
		const realFetch = window.fetch.bind(window);
		window.fetch = (input, init) =>
			input === '/engine/engine-browser.jar'
				? w.__standInStep('word').then(
						() =>
							new Response('x', {
								status: 206,
								headers: { 'content-type': 'application/java-archive' }
							})
					)
				: realFetch(input, init);
	});
	return engine;
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

const engineIs = (page: Page, state: string) =>
	expect(page.locator('html')).toHaveAttribute('data-web-engine', state, { timeout: 60_000 });
const starting = (page: Page) => page.locator('[data-engine-starting]');
const step = (page: Page, n: number) =>
	expect(starting(page)).toHaveAttribute('data-engine-starting', String(n), { timeout: 30_000 });
const tile = (page: Page, title: string) =>
	page.locator('a[href^="/downloads/source/"]', { hasText: title });

let repo: Awaited<ReturnType<typeof startRepo>>;
test.beforeAll(async () => {
	repo = await startRepo();
});
test.afterAll(() => repo?.close());

/** A browser with the stand-in engine and one source installed through it. */
async function withSource(
	baseURL: string | undefined,
	browserName: string,
	run: (page: Page, engine: Engine, context: BrowserContext) => Promise<void>,
	sources = [SOURCE]
) {
	test.setTimeout(300_000);
	const browser = await fetcherBrowser(baseURL, 'engine-starting', browserName);
	const engine = await standInEngine(browser.context);
	engine.sources = sources;
	try {
		await open(browser.page, '/');
		await engineIs(browser.page, 'ready');
		await installWebtoons(browser.page, repo.base);
		await run(browser.page, engine, browser.context);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		Object.assign(engine, { hold: { word: false, engine: false, ready: false }, holdCalls: false });
		await browser.close();
	}
}

test('a source opened at once draws the three steps, then its list; the next visit draws what it said last time, then what it says now', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine) => {
		// Before the tab has said it has an engine: what a page says everywhere,
		// and not that the engine is down.
		engine.hold = { word: true, engine: true, ready: true };
		await open(page, '/browse/1');
		await expect(page.locator('.label .r')).toHaveText('ASKING WEBTOONS.COM');
		await page.waitForTimeout(1_500);
		await expect(page.getByText(/NOT ANSWERING/)).toHaveCount(0);
		await expect(starting(page)).toHaveCount(0);
		await expect(page.locator('.label .r')).toHaveText('ASKING WEBTOONS.COM');

		engine.hold.word = false;
		await step(page, 1);
		await expect(starting(page)).toContainText('THE ENGINE IS STARTING IN THIS TAB');
		await expect(starting(page)).toContainText('1 OF 3 · LOADING THE ENGINE');
		await expect(starting(page)).toContainText(/ · [1-9]\d* S SO FAR · ABOUT 20 S EACH VISIT/);
		await expect(page.locator('.label .r')).toHaveText('WAITING FOR THE ENGINE');
		// Nothing was said on an earlier visit, so nothing is drawn as if it had been.
		await expect(page.locator('[data-kept-list]')).toHaveCount(0);

		engine.hold = { word: false, engine: false, ready: true };
		await step(page, 2);
		await expect(starting(page)).toContainText("2 OF 3 · THE EXTENSION'S CLASSES");
		// Past the time "STILL ASKING" is drawn at: the engine is still what it waits for.
		await page.waitForTimeout(10_500);
		await expect(page.getByText(/STILL ASKING/)).toHaveCount(0);
		await step(page, 2);

		engine.holdCalls = true;
		engine.hold = { word: false, engine: false, ready: false };
		await step(page, 3);
		await expect(starting(page)).toContainText('3 OF 3 · THE FIRST CALL');
		engine.holdCalls = false;
		await expect(tile(page, 'Lantern Bay')).toBeVisible({ timeout: 60_000 });
		await expect(starting(page)).toHaveCount(0);
		await expect(page.locator('.label .r')).toHaveText('2 IN ALL');

		// A list asked for with the engine ready waits as it always has.
		engine.holdCalls = true;
		await page.getByRole('link', { name: 'LATEST' }).click();
		await expect(page.locator('.label .r')).toHaveText('ASKING WEBTOONS.COM');
		await expect(starting(page)).toHaveCount(0);
		engine.holdCalls = false;
		await expect(tile(page, 'Glass Orchard')).toBeVisible();

		// The next visit: what it said, marked as such, until it says it again.
		engine.popular = ['Lantern Bay', 'Tin Harbour'];
		engine.hold = { word: false, engine: false, ready: true };
		await open(page, '/browse/1');
		const kept = page.locator('[data-kept-list]');
		await expect(kept.locator('a', { hasText: 'Paper Moths' })).toBeVisible({ timeout: 30_000 });
		await expect(page.locator('.label .r')).toContainText('FROM YOUR LAST VISIT');
		// Not this visit's answer: nothing to scroll on to, and nothing to tick.
		await expect(page.getByRole('link', { name: 'MORE ↓' })).toHaveCount(0);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await expect(kept).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(kept).toHaveCount(1);

		engine.hold = { word: false, engine: false, ready: false };
		await expect(tile(page, 'Tin Harbour')).toBeVisible({ timeout: 60_000 });
		await expect(tile(page, 'Paper Moths')).toHaveCount(0);
		await expect(kept).toHaveCount(0);
		await expect(starting(page)).toHaveCount(0);

		// LATEST keeps its own.
		engine.hold = { word: false, engine: false, ready: true };
		await open(page, '/browse/1?tab=latest');
		await expect(kept.locator('a')).toHaveText([/Glass Orchard/], { timeout: 30_000 });
	});
});

test('what is kept obeys what is hidden now, and incognito keeps nothing', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine) => {
		// Incognito's visit leaves nothing for the next one to draw.
		await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
		await open(page, '/browse/1');
		await expect(tile(page, 'Lantern Bay')).toBeVisible({ timeout: 60_000 });
		engine.hold.ready = true;
		await open(page, '/browse/1');
		await step(page, 2);
		await expect(page.locator('[data-kept-list]')).toHaveCount(0);
		engine.hold.ready = false;
		await expect(tile(page, 'Lantern Bay')).toBeVisible({ timeout: 60_000 });
		await page.context().clearCookies({ name: 'tsundoku_incognito' });

		// A visit that keeps, then a series of the list added and hidden. Two are
		// added, since a source whose every series is hidden is not found at all.
		for (const title of ['Lantern Bay', 'Paper Moths']) {
			await open(page, '/browse/1');
			await tile(page, title).click();
			await page.getByRole('button', { name: /^\+ ADD/ }).click({ timeout: 60_000 });
			await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
		}
		await page.getByRole('button', { name: 'HIDE', exact: true }).first().click();
		await expect(page).not.toHaveURL(/\/series\/\d+/, { timeout: 60_000 });

		engine.hold.ready = true;
		await open(page, '/browse/1');
		const kept = page.locator('[data-kept-list]');
		await expect(kept.locator('a')).toHaveText([/Lantern Bay/], { timeout: 30_000 });
	});
});

test('a kept list with nothing in it is not drawn as the last visit', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine) => {
		// The source said nothing last visit: an empty list is kept, and replaces an older one.
		engine.popular = [];
		await open(page, '/browse/1');
		await expect(page.getByText('NOTHING HERE')).toBeVisible({ timeout: 60_000 });

		engine.hold.ready = true;
		await open(page, '/browse/1');
		await step(page, 2);
		await expect(page.locator('.label .r')).toHaveText('WAITING FOR THE ENGINE');
		await expect(page.locator('[data-kept-list]')).toHaveCount(0);
	});
});

test('a search of the sources draws each one waiting; a preview its title from the last visit; BROWSE does not wait', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine) => {
		// Seen once, so its title is kept.
		await open(page, '/browse/1');
		await tile(page, 'Paper Moths').click();
		await expect(page.getByRole('heading', { name: 'Paper Moths' })).toBeVisible();
		const seen = page.url();

		engine.hold.ready = true;
		await open(page, seen);
		await step(page, 2);
		await expect(page.getByRole('heading', { name: 'Paper Moths' })).toBeVisible();
		await expect(page.locator('.list .head')).toContainText(
			'WAITING FOR THE ENGINE · THE TITLE IS FROM YOUR LAST VISIT'
		);
		await expect(page.getByRole('button', { name: /ADD|READ|START/ })).toHaveCount(0);
		// Beside the panel the list is narrow: the short words, whole.
		for (const width of [1180, 1024, 390]) {
			await page.setViewportSize({ width, height: 844 });
			const said = page.locator('.list .head .wait-n');
			await expect.poll(() => said.innerText()).toBe("LAST VISIT'S TITLE");
			expect(await said.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
		}
		await page.setViewportSize({ width: 1440, height: 900 });

		// BROWSE, by its link: drawn with the engine still held, so it asked it nothing.
		// The address first: the preview's own ← names the source's page too.
		await page.locator('.sidebar a[href="/browse"]').click();
		await expect(page).toHaveURL(/\/browse$/, { timeout: 5_000 });
		await expect(page.locator('a[href="/browse/1"]').first()).toBeVisible();
		await expect(page).toHaveTitle(/^browse/i);
		await engineIs(page, 'starting');

		await open(page, '/downloads/search?q=glass&all=1');
		await step(page, 2);
		const waits = page.locator('[data-waiting-source="1"]');
		await expect(waits).toContainText('01 — WEBTOONS.COM');
		await expect(waits).toContainText('WAITING FOR THE ENGINE');
		await expect(page.getByText(/STILL ASKING/)).toHaveCount(0);

		engine.hold.ready = false;
		await expect(page.getByText('Glass Orchard')).toBeVisible({ timeout: 60_000 });
		await expect(starting(page)).toHaveCount(0);
		await expect(waits).toHaveCount(0);
	});
});

test('SEARCH THE SOURCES with ASK THEM pressed numbers the second section’s waiting sources on from the first’s', async ({
	baseURL,
	browserName
}) => {
	await withSource(
		baseURL,
		browserName,
		async (page, engine) => {
			// Browsed last, so a search asks it first, and the other only on ASK THEM.
			await open(page, '/browse/1');
			await expect(tile(page, 'Lantern Bay')).toBeVisible({ timeout: 60_000 });

			engine.hold.ready = true;
			await open(page, '/downloads/search?q=glass&all=1');
			await step(page, 2);
			await expect(page.locator('[data-waiting-source="1"]')).toContainText('01 — WEBTOONS.COM');
			await expect(page.locator('.rest-label')).toContainText('02 — THE OTHER 1');
			await expect(page.locator('[data-waiting-source="2"]')).toContainText('02 — LANTERN COMICS');
		},
		[SOURCE, OTHER]
	);
});

test('another tab of the browser says it too, and a start that fails gives way to the not-answering line', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine, context) => {
		engine.hold.ready = true;
		await open(page, '/');
		await engineIs(page, 'starting');
		const second = await context.newPage();
		await open(second, '/browse/1');
		await step(second, 2);
		// Its own engine was never started: the leader's word reached it.
		await expect(second.locator('html')).not.toHaveAttribute('data-web-engine', /./);
		engine.hold.ready = false;
		await expect(tile(second, 'Lantern Bay')).toBeVisible({ timeout: 60_000 });

		// The leader closes: the tab left takes over, and its new engine is said.
		engine.hold.ready = true;
		await page.close();
		await engineIs(second, 'starting');
		await second.getByRole('link', { name: 'LATEST' }).click();
		await step(second, 2);
		engine.hold.ready = false;
		await expect(tile(second, 'Glass Orchard')).toBeVisible({ timeout: 60_000 });

		// A start that fails: the failure is what shows, not the list kept before it.
		engine.hold.engine = true;
		await open(second, '/browse/1');
		await step(second, 1);
		await expect(second.locator('[data-kept-list]')).toHaveCount(1);
		Object.assign(engine, { fail: true, hold: { word: false, engine: false, ready: false } });
		await expect(
			second.getByText('○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB')
		).toBeVisible({ timeout: 60_000 });
		await expect(starting(second)).toHaveCount(0);
		await expect(second.locator('[data-kept-list]')).toHaveCount(0);
	});
});

test('back to a list while the engine starts holds its place, and draws no title until it answers', async ({
	baseURL,
	browserName
}) => {
	await withSource(baseURL, browserName, async (page, engine) => {
		engine.popular = Array.from({ length: 60 }, (_, i) => `Lantern ${i + 1}`);
		await open(page, '/browse/1');
		await tile(page, 'Lantern 60').scrollIntoViewIfNeeded({ timeout: 60_000 });
		const y = await page.evaluate(() => scrollY);
		expect(y).toBeGreaterThan(300);
		await tile(page, 'Lantern 60').click();
		await expect(page.getByRole('heading', { name: 'Lantern 60' })).toBeVisible();
		// A whole load of the preview starts the engine again; ← is then a step back.
		engine.hold.ready = true;
		await page.reload();
		await step(page, 2);
		await page.locator('a.back').click();
		await expect(page).toHaveURL(/\/browse\/1$/);
		await step(page, 2);
		const place = () => page.evaluate(() => scrollY);
		await expect.poll(place).toBeGreaterThan(y - 5);
		await expect(page.getByText(/^Lantern \d+$/)).toHaveCount(0);
		await expect(page.locator('[data-kept-list]')).toHaveCount(0);
		// Past the two seconds the place is set for: the band's going is not one of them.
		await page.waitForTimeout(3_000);
		engine.hold.ready = false;
		await expect(tile(page, 'Lantern 60')).toBeVisible({ timeout: 60_000 });
		await expect(starting(page)).toHaveCount(0);
		await page.waitForTimeout(500);
		const moved = Math.abs((await place()) - y);
		expect(moved, 'the list moved under the reader').toBeLessThanOrEqual(5);
		await expect(tile(page, 'Lantern 60')).toBeInViewport();
	});
});

test('the real engine: a source opened at once draws the state, then its list', async ({
	baseURL,
	browserName
}) => {
	test.skip(
		process.env.TSUNDOKU_ENGINE_JAR === undefined,
		'needs the engine: build the web edition with TSUNDOKU_ENGINE_JAR (doc/TESTING.md, "The web edition")'
	);
	test.setTimeout(900_000);
	const site = await fakeWebtoons();
	const browser = await fetcherBrowser(baseURL, 'engine-starting-real', browserName, site);
	try {
		const { page } = browser;
		await ready(page);
		await installWebtoons(page, repo.base);
		await open(page, '/browse');
		const source = page.getByRole('link', { name: /Webtoons\.com/ }).first();
		const href = (await source.getAttribute('href'))!;
		await source.click();
		await expect(tile(page, 'Fake Strip One')).toBeVisible({ timeout: 180_000 });

		// The next visit, right after the page loads: the state and the kept
		// list, then the source's own.
		const began = Date.now();
		await page.goto(href);
		await expect(starting(page)).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('[data-kept-list]')).toContainText('Fake Strip One');
		await engineIs(page, 'ready');
		const up = Date.now() - began;
		await expect(starting(page)).toHaveCount(0, { timeout: 180_000 });
		await expect(page.locator('[data-kept-list]')).toHaveCount(0);
		await expect(tile(page, 'Fake Strip One')).toBeVisible();
		console.log(
			`${browserName}: engine ready ${up} ms after the load, its first list ${Date.now() - began} ms`
		);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		site.close();
	}
});
