/**
 * THIS PHONE's GET STARTED (doc/ONBOARDING.md, "This phone's own library";
 * the handoff `android-local`, board 4): the web edition inside the phone
 * app is LOCAL, and its empty library is two steps, what reads here, and a
 * computer to pair.
 *
 * The app is stood in for in the page, before its own scripts run, as the
 * phone app gives it to LOCAL's origin: `tsundokuNative` (web/app-bridge.js),
 * whose `fetch` this test answers from Node as the app's own HTTP client
 * would and whose engine answers nothing, and `window.TsundokuTV`, the
 * pairing bridge, answering SERVERS with LOCAL alone, as a new install's
 * does. With `tsundokuNative` there, the tab names its server worker
 * `tsundoku-local` and the server is LOCAL (src/lib/server/edition.ts).
 *
 * Chromium only: the app's WebView is a Chromium, and the phone app never
 * runs in Firefox.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { extensionRow, startRepo } from './extension';

test.skip(({ browserName }) => browserName !== 'chromium', "the phone app's WebView is a Chromium");

test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

type Calls = { welcome: number; opened: string[] };
declare global {
	interface Window {
		__app?: Calls;
		__appFetch?: (head: string, body: string) => Promise<string>;
	}
}

/** The app's side of a site request: Node's fetch, answered in the engine's text frame. */
async function nodeFetch(head: string, body: string): Promise<string> {
	const [method = 'GET', url = '', ...lines] = head.split('\n');
	const headers: [string, string][] = lines
		.filter((l) => l.includes(':'))
		.map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]);
	try {
		const res = await fetch(url, {
			method,
			headers,
			body: body ? Buffer.from(body, 'base64') : undefined
		});
		const bytes = Buffer.from(await res.arrayBuffer());
		const out = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
		return `${res.status}\n${out}\n\n${bytes.toString('base64')}`;
	} catch (e) {
		return `ERR ${(e as Error).message}`;
	}
}

/** The phone app, as LOCAL's origin sees it. */
async function asTheApp(context: BrowserContext) {
	await context.exposeFunction('__appFetch', nodeFetch);
	await context.addInitScript(() => {
		const calls: Calls = { welcome: 0, opened: [] };
		window.__app = calls;
		const SEP = '\u0001';
		const port: {
			onmessage: ((e: { data: string }) => void) | null;
			postMessage: (t: string) => void;
		} = {
			onmessage: null,
			postMessage(text: string) {
				const [id, op, ...args] = text.split(SEP);
				const reply = (answer: string) => port.onmessage?.({ data: id + SEP + answer });
				if (op === 'fetch') void window.__appFetch!(args[0], args[1] ?? '').then(reply);
				else reply('ERR no engine in this test');
			}
		};
		(window as unknown as { tsundokuNative: unknown }).tsundokuNative = port;
		const here = {
			origin: location.origin,
			name: '',
			tvName: '',
			shown: '',
			opened: 1,
			inUse: true,
			local: true,
			series: 0,
			bytes: 0,
			free: 41_000_000_000
		};
		(window as unknown as { TsundokuTV: Record<string, unknown> }).TsundokuTV = {
			servers: (which?: string) => JSON.stringify(which === 'local' ? [here] : []),
			welcome: () => void calls.welcome++,
			open: (o: string) => void calls.opened.push(o),
			holds: () => undefined,
			named: () => undefined
		};
	});
}

/** The tab's server is up (web/boot.js); the engine is not waited for, as a tab with no fetcher has none. */
async function ready(page: Page, path = '/') {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
}

const section = (page: Page) => page.getByRole('region', { name: "This phone's own library" });

test('a new install opens THIS PHONE’s GET STARTED: two steps, what reads here, and PAIR →', async ({
	context,
	page
}) => {
	await asTheApp(context);
	await ready(page);
	const ls = section(page);
	await expect(ls).toBeVisible({ timeout: 60_000 });
	await expect(ls.getByText('01 — GET STARTED')).toBeVisible();
	await expect(ls.getByText('0 OF 2')).toBeVisible();
	await expect(ls.getByRole('heading', { level: 1 })).toHaveText('A library on this phone.');
	await expect(ls).toContainText(
		'Series you add are kept here and read here, with no computer. Nothing is uploaded.'
	);

	// 01 open, with the screen's one primary action; 02 waits on it.
	const repo = ls.locator('[data-step="repo"]');
	await expect(repo).toHaveClass(/open/);
	await expect(repo.getByRole('link', { name: 'ADD A REPOSITORY →' })).toHaveAttribute(
		'href',
		'/browse/extensions?tab=repos'
	);
	const ext = ls.locator('[data-step="ext"]');
	await expect(ext).toHaveClass(/blocked/);
	await expect(ext).toContainText('After 01 · no repository, so nothing to install', {
		ignoreCase: true
	});
	// No SKIP, no library folder, no READ ON YOUR PHONE, and not the tab's own list.
	await expect(ls.getByRole('button', { name: 'SKIP' })).toHaveCount(0);
	await expect(page.getByText('Open your own files')).toHaveCount(0);
	await expect(page.getByText('Read on your phone')).toHaveCount(0);

	// WHAT READS HERE: manga and novels read, anime plays.
	await expect(ls.getByText('WHAT READS HERE')).toBeVisible();
	await expect(ls.locator('.cell')).toHaveText([
		'MANGA · MANHWA · DOUJINREAD',
		'NOVELSREAD',
		'ANIME · VIDEOPLAYS'
	]);
	// Nothing left to come, so no line under the box, and each cell is one line.
	await expect(ls.locator('.reads')).not.toContainText('LATER');
	expect(
		await ls.locator('.cell').evaluateAll((cells) => cells.map((c) => c.clientHeight < 60))
	).toEqual([true, true, true]);

	// 02 — A LIBRARY YOU SAVED: OPEN → to the pick screen (library-open.e2e.ts presses it).
	await expect(ls.getByText('02 — A LIBRARY YOU SAVED')).toBeVisible();
	await expect(ls.getByRole('link', { name: 'OPEN →' })).toHaveAttribute('href', '/import');
	// 03 — A COMPUTER'S LIBRARY, OPTIONAL: PAIR → asks the app for its pairing screens.
	await expect(ls.getByText('03 — A COMPUTER’S LIBRARY')).toBeVisible();
	await expect(ls.getByText('OPTIONAL')).toHaveCount(2);
	await ls.getByRole('button', { name: /Pair a computer/ }).click();
	await expect.poll(() => page.evaluate(() => window.__app!.welcome)).toBe(1);

	// Nothing on the page is wider than the phone.
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);
});

test('MORE counts the phone’s two steps, and /start is the same list', async ({
	context,
	page
}) => {
	await asTheApp(context);
	await ready(page);
	await page.locator('[data-focus-id="library-more"]').click();
	await expect(page.getByRole('link', { name: /GET STARTED/ })).toContainText('0 / 2');
	await page.goto('/start');
	await expect(section(page)).toBeVisible({ timeout: 60_000 });
	await expect(section(page).locator('[data-step]')).toHaveCount(2);
});

test('a repository added through it ticks 01, and 02 opens', async ({ context, page }) => {
	const repo = await startRepo();
	try {
		await asTheApp(context);
		await ready(page);
		await section(page).getByRole('link', { name: 'ADD A REPOSITORY →' }).click();
		await expect(page).toHaveURL(/\/browse\/extensions\?tab=repos/);
		// The way back's band numbers the phone's own steps.
		await expect(page.locator('nav.trail')).toContainText('01 OF 02');
		await page.goto(
			`/browse/extensions?tab=repos&add=${encodeURIComponent(`${repo.base}/good/index.min.json`)}`
		);
		await expect(page.locator('.found')).toContainText('FOUND · Fake Repo', { timeout: 60_000 });
		await page.getByRole('button', { name: 'ADD Fake Repo' }).click();
		await expect(extensionRow(page, 'Fake Repo')).toBeVisible();
		// The band says the step ticked, on the screen it sent the phone to.
		await expect(page.locator('nav.trail')).toContainText('✓ 01 DONE');
		await page.goto('/');
		const ls = section(page);
		// A load of its own: the tab starts its server again before it draws.
		await expect(ls.locator('[data-step="repo"]')).toHaveClass(/done/, { timeout: 60_000 });
		await expect(ls.getByText('1 OF 2')).toBeVisible();
		const ext = ls.locator('[data-step="ext"]');
		await expect(ext).toHaveClass(/open/);
		await expect(ext.getByRole('link', { name: 'AVAILABLE EXTENSIONS →' })).toHaveAttribute(
			'href',
			'/browse/extensions?tab=available'
		);
	} finally {
		repo.close();
	}
});

test('in a browser tab, with no app, the web edition’s own list is unchanged', async ({ page }) => {
	await ready(page);
	await expect(page.getByText('Your own comics and books, read here.')).toBeVisible({
		timeout: 60_000
	});
	await expect(section(page)).toHaveCount(0);
});
