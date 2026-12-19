import { test, expect } from './fixtures';

/**
 * A deploy reaches the installed app (doc/SERVING.md): an app left open
 * runs the build it loaded, so once the server's version moves, the next tap
 * loads the screen whole, from the new build. Read-only; a new deployment is
 * faked by answering the version check with another version. A page whose
 * own scripts fail to load (an older build's kept screen) reloads once, and
 * never twice.
 */
const marker = (page: import('@playwright/test').Page) =>
	page.evaluate(() => (window as unknown as { marker?: number }).marker);

test('after a deploy, the next tap loads the new build whole', async ({ page }) => {
	// The check at mount answers first, from this build, so the deploy below is
	// learnt from the app coming back to the front.
	const mounted = page.waitForResponse('**/_app/version.json');
	await page.goto('/');
	await mounted;
	await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1));
	await page.route('**/_app/version.json', (r) =>
		r.fulfill({ contentType: 'application/json', body: JSON.stringify({ version: 'a-new-build' }) })
	);
	// The app comes back to the front: it asks, and learns of the deploy.
	const asked = page.waitForResponse('**/_app/version.json');
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await asked;
	await page.locator('a.search-hint').click();
	await page.waitForURL(/\/search/);
	await expect.poll(() => marker(page)).toBeUndefined();
});

test('without a deploy, a tap stays a client-side navigation', async ({ page }) => {
	await page.goto('/');
	await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1));
	await page.locator('a.search-hint').click();
	await page.waitForURL(/\/search/);
	expect(await marker(page)).toBe(1);
});

/**
 * The check at mount: a screen kept by an older build that starts offline and
 * runs on once the network is back knows of the deploy before its first tap.
 * The answers are routed before the page loads, so only the mount can have
 * asked; nothing here brings the app back to the front.
 */
test.describe('the build is asked for once at mount', () => {
	const answer = (page: import('@playwright/test').Page, version: () => string) =>
		page.route('**/_app/version.json', (r) =>
			r.fulfill({ contentType: 'application/json', body: JSON.stringify({ version: version() }) })
		);

	test('a deploy before the page loaded: the first tap loads the new build whole', async ({
		page
	}) => {
		await answer(page, () => 'a-new-build');
		const asked = page.waitForResponse('**/_app/version.json');
		await page.goto('/');
		await asked;
		await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1));
		await page.locator('a.search-hint').click();
		await page.waitForURL(/\/search/);
		await expect.poll(() => marker(page)).toBeUndefined();
	});

	test('the build’s own version at mount: the tap stays client-side', async ({ page }) => {
		const own = String(
			((await (await page.request.get('/_app/version.json')).json()) as { version: string }).version
		);
		await answer(page, () => own);
		const asked = page.waitForResponse('**/_app/version.json');
		await page.goto('/');
		await asked;
		await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1));
		await page.locator('a.search-hint').click();
		await page.waitForURL(/\/search/);
		expect(await marker(page)).toBe(1);
	});

	test('offline at mount nothing is asked, and a failed check says nothing', async ({ page }) => {
		const errors: string[] = [];
		page.on('console', (m) => {
			if (m.type() === 'error') errors.push(m.text());
		});
		page.on('pageerror', (e) => errors.push(e.message));
		let asked = 0;
		await page.route('**/_app/version.json', (r) => {
			asked++;
			return r.abort('internetdisconnected');
		});
		// The browser says it is offline while the page itself still loads.
		await page.addInitScript(() =>
			Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false })
		);
		await page.goto('/');
		await expect(page.locator('a.search-hint')).toBeVisible();
		// The app at the front again, with the browser still offline: nothing either.
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		expect(asked).toBe(0);
		// Online, a check that cannot reach the server fails without a word, and
		// the next tap stays client-side.
		await page.evaluate(() => {
			Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true });
			(window as unknown as { marker: number }).marker = 1;
		});
		const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('version.json'));
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		await failed;
		await page.locator('a.search-hint').click();
		await page.waitForURL(/\/search/);
		expect(await marker(page)).toBe(1);
		expect(asked).toBe(1);
		expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
	});
});

/**
 * A page that cannot load its own scripts (src/app.html, doc/SERVING.md): a
 * screen kept from an older build names chunks the server no longer has, and
 * SvelteKit's client, unable to start, draws its bare `500 | Internal Error`.
 * The page reloads once, from the network, and never twice. The worker is
 * blocked: it answers out of `page.route`'s sight, and these cases count
 * documents.
 */
test.describe('a page whose own scripts fail to load', () => {
	test.use({ serviceWorkers: 'block' });

	/** The page's document loads so far: asked for, and committed (the old one gone). */
	function documents(page: import('@playwright/test').Page) {
		const loads = { count: 0, committed: 0 };
		page.on('request', (r) => {
			if (r.resourceType() === 'document' && r.frame() === page.mainFrame()) loads.count++;
		});
		// Not `framenavigated`, which the client's own replaceState fires too.
		page.on('domcontentloaded', () => loads.committed++);
		return loads;
	}

	/** A chunk answers 404 while `gone()` says so, and is served otherwise. */
	async function missing(page: import('@playwright/test').Page, glob: string, gone: () => boolean) {
		await page.route(glob, (r) =>
			gone() ? r.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }) : r.continue()
		);
	}

	test('the root layout’s chunk missing once: one reload, then the library', async ({ page }) => {
		const loads = documents(page);
		// An earlier build's reload in this tab does not stop this build's.
		await page.addInitScript(() => sessionStorage.setItem('tsundoku.reloaded:AnOlderBuild', '1'));
		await missing(page, '**/_app/immutable/nodes/0.*.js', () => loads.count === 1);
		// The frame's own goto: the fixture's waits for a hydration the first
		// document never reaches.
		await page.mainFrame().goto('/');
		await expect(page.locator('#svelte-announcer')).toBeAttached();
		await expect(page.locator('a.search-hint')).toBeVisible();
		expect(loads.count).toBe(2);
		await expect(page.getByText('Internal Error')).toHaveCount(0);
	});

	test('the root layout’s chunk missing every time: one reload and no second', async ({ page }) => {
		const loads = documents(page);
		await missing(page, '**/_app/immutable/nodes/0.*.js', () => true);
		// The second document's start fails as the first did: its unhandled
		// rejection comes after the error page is drawn and after the guard
		// has decided, so it marks the moment a reload would have begun. Only
		// once that document is in: the first one's errors can still arrive
		// while its reload is on the way.
		const failed = new Promise<void>((done) =>
			page.on('pageerror', () => loads.committed === 2 && done())
		);
		await page.mainFrame().goto('/');
		await failed;
		await expect(page.getByText('Internal Error')).toBeVisible();
		// A round trip through the page: a reload begun before it would have
		// reported its document request by now.
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
		expect(loads.count).toBe(2);
	});

	test('the client’s start missing once: one reload, then the library', async ({ page }) => {
		const loads = documents(page);
		await missing(page, '**/_app/immutable/entry/start.*.js', () => loads.count === 1);
		await page.mainFrame().goto('/');
		await expect(page.locator('#svelte-announcer')).toBeAttached();
		await expect(page.locator('a.search-hint')).toBeVisible();
		expect(loads.count).toBe(2);
	});

	test('with no storage to remember a reload by, it does not reload', async ({ page }) => {
		const loads = documents(page);
		await page.addInitScript(() =>
			Object.defineProperty(window, 'sessionStorage', {
				get() {
					throw new DOMException('refused', 'SecurityError');
				}
			})
		);
		const said = page.waitForEvent('console', (m) => m.text().includes('no storage'));
		await missing(page, '**/_app/immutable/nodes/0.*.js', () => true);
		await page.mainFrame().goto('/');
		await said;
		await expect(page.getByText('Internal Error')).toBeVisible();
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
		expect(loads.count).toBe(1);
	});

	/**
	 * Firefox, which the main config has no project for: launched by the case,
	 * in one project only. There SvelteKit's `load_root_error_page` often loads
	 * the address once more after the guard's reload (a native navigation, not
	 * ours), so documents are counted apart from the guard's own line.
	 */
	test('in Firefox too: the root layout’s chunk missing once, then every time: one reload, never a second', async ({
		playwright,
		baseURL,
		storageState,
		locale
	}, testInfo) => {
		test.skip(testInfo.project.name !== 'desktop', 'one Firefox run is enough');
		const firefox = await playwright.firefox.launch();
		try {
			for (const every of [false, true]) {
				const context = await firefox.newContext({
					baseURL,
					storageState,
					locale,
					serviceWorkers: 'block'
				});
				const page = await context.newPage();
				const loads = documents(page);
				const reloads: string[] = [];
				const stood: string[] = [];
				page.on('console', (m) => {
					if (m.text().includes('reloading once')) reloads.push(m.text());
					if (m.text().includes('not reloading')) stood.push(m.text());
				});
				await missing(page, '**/_app/immutable/nodes/0.*.js', () => every || loads.count === 1);
				await page.goto('/', { waitUntil: 'commit' });
				if (every) {
					// The reloaded document fails as the first did, and the guard stands.
					await expect.poll(() => stood.length, { timeout: 30_000 }).toBeGreaterThan(0);
					await expect(page.getByText('Internal Error')).toBeVisible();
				} else {
					await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 30_000 });
					await expect(page.locator('a.search-hint')).toBeVisible();
				}
				// Settled: nothing more loads in a while, so there is no loop.
				const settled = loads.count;
				await page.waitForTimeout(3_000);
				expect(loads.count, 'a document loaded after the page settled').toBe(settled);
				expect(reloads, `${every ? 'every time' : 'once'}: the guard's reloads`).toHaveLength(1);
				// Ours, and at most SvelteKit's one more.
				expect(loads.count).toBeGreaterThanOrEqual(2);
				expect(loads.count).toBeLessThanOrEqual(3);
				testInfo.annotations.push({
					type: 'firefox documents',
					description: `${every ? 'every time' : 'once'}: ${loads.count}`
				});
				await context.close();
			}
		} finally {
			await firefox.close();
		}
	});

	test('a route’s chunk missing once the app runs: no reload of the page being left', async ({
		page
	}) => {
		const loads = documents(page);
		await page.mainFrame().goto('/');
		await expect(page.locator('#svelte-announcer')).toBeAttached();
		let gone = false;
		const asked = page.waitForRequest('**/_app/immutable/nodes/*.js');
		await missing(page, '**/_app/immutable/nodes/*.js', () => gone);
		gone = true;
		await page.locator('a.search-hint').click();
		await asked;
		// SvelteKit's own handling: the address moves on, with the app's error screen.
		await page.waitForURL(/\/search/);
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
		expect(loads.count).toBe(1);
	});
});
