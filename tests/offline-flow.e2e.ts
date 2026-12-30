import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { sampleEpub } from '../src/lib/server/pages/sample-epub';
import { Zip } from '../src/lib/epub/unzip';
import { zip } from '../src/lib/server/zip-write';
import { startPreview } from './highlights-preview';
import { expect, readerReady, test } from './helpers/hydrated';
import { revealOn } from './helpers/reveal';

/**
 * The device cache and offline reading (doc/OFFLINE.md), with the service
 * worker of the production build. Serial, tablet-portrait only. This file
 * owns Drawing: Saikyou Mangaka (paged R→L, with chapters ahead) and its reading.
 * The case that hides Drawing does it on a seeded preview of its own, so
 * nothing on the shared database is hidden by this file: `japanese-flow` and
 * others read Drawing there at the same time. The text reader's SCROLL
 * crossings offline read Honzuki no Gekokujou on a seeded preview of their
 * own too (`seededWorld`): every seeded novel is read by other files, and a
 * crossing writes a finish and a place.
 */
test.describe.configure({ mode: 'serial' });

const TITLE = 'Drawing: Saikyou Mangaka wa Oekaki Skill de Isekai Musou Suru';

/**
 * The reading events waiting on the device, as the app keeps them
 * (src/lib/cache/pending.ts): on the doorstep (`tsundoku.pending`), where every
 * event goes first, and in the outbox's store, which a pass takes them into.
 */
const keptReading = (page: Page) =>
	page.evaluate(async () => {
		const door = JSON.parse(localStorage.getItem('tsundoku.pending') ?? '[]') as string[];
		const items = await new Promise<{ kind?: string; body: unknown }[]>((ok) => {
			const r = indexedDB.open('tsundoku.highlights-queue', 2);
			r.onupgradeneeded = () =>
				r.result.objectStoreNames.contains('items') ||
				r.result.createObjectStore('items', { keyPath: 'key' });
			r.onerror = () => ok([]);
			r.onsuccess = () => {
				const q = r.result.transaction('items').objectStore('items').getAll();
				q.onsuccess = () => {
					r.result.close();
					ok(q.result);
				};
				q.onerror = () => {
					r.result.close();
					ok([]);
				};
			};
		});
		return [...door, ...items.filter((i) => i.kind === 'reading').map((i) => String(i.body))];
	});

async function seriesUrl(page: Page) {
	await page.goto('/?sort=title');
	await page.locator('.grid .tile', { hasText: TITLE }).click();
	await page.waitForURL(/\/series\/\d+/);
	await page.waitForLoadState('networkidle');
	return page.url().replace(/\?.*$/, '');
}

async function controlled(page: Page) {
	// The service worker has to be in charge before anything is cached. It
	// precaches the whole build first (about 1,400 files), from the preview
	// every other test's context is also precaching from. Measured: 10-16 s
	// with six fresh contexts
	// and nothing else at a load average of 25, and past 30 s in two of three
	// whole loaded runs. The step is slow, not stuck, so it gets 90 s.
	await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, {
		timeout: 90_000
	});
}

test('opening a chapter keeps it and the next two on the tablet, and they read offline', async ({
	page,
	context
}) => {
	// 90 s for the worker, 60 s for three chapters' pages, and the reading.
	test.setTimeout(180_000);
	const series = await seriesUrl(page);
	await controlled(page);
	await page.getByRole('link', { name: /▶/ }).first().click();
	await readerReady(page);
	const entry = Number(page.url().match(/\/read\/(\d+)/)![1]);

	// While the chapter is open, it and the next two are cached; each is
	// marked only once all its pages (and its OCR text) are in. Three whole
	// chapters take a while under the full parallel run.
	await expect
		.poll(
			() =>
				page.evaluate(async () => {
					const keys = await (await caches.open('tsundoku-entries')).keys();
					return keys.filter((k) => k.url.includes('/__cache/')).length;
				}),
			{ timeout: 60000 }
		)
		.toBe(3);
	// And the series screen's ↓ column shows them.
	await page.goto(series);
	await expect(page.locator('.entry .cache', { hasText: '↓' })).toHaveCount(3);

	// Offline: the next chapter still opens, from the tablet.
	await context.setOffline(true);
	await page.goto(`/read/${entry + 1}?p=2`);
	await readerReady(page);
	await expect(page.locator('img[alt="Page 2"]')).toBeVisible();
	await expect
		.poll(() => page.locator('img[alt="Page 2"]').evaluate((i: HTMLImageElement) => i.naturalWidth))
		.toBeGreaterThan(0);

	// Reading offline: the open, and the page turned to once it settles,
	// are both kept on the tablet. Waited for by P. 3's own record, not a
	// count: under the full run, the open and P. 2's settle made two before
	// the turn had settled, and the replay left the chapter on P. 2.
	await page.mouse.click(40, 640);
	await expect
		.poll(async () =>
			(await keptReading(page)).map((b) => {
				const r = JSON.parse(b) as { kind: string; page: number };
				return `${r.kind}:${r.page}`;
			})
		)
		.toEqual(expect.arrayContaining(['open:1', 'page:2']));

	// Back online: it reaches the workstation, at its own time.
	await context.setOffline(false);
	await page.evaluate(() => dispatchEvent(new Event('online')));
	await expect.poll(() => keptReading(page), { timeout: 15000 }).toEqual([]);
	await page.goto(`/read/${entry + 1}`);
	await readerReady(page);
	await page.mouse.click(400, 640, { button: 'middle' });
	await expect(page.locator('header[aria-label="Reader"] .meta')).toContainText('P. 3 OF');
});

test('↓ CACHE and REMOVE CACHE act on the selection, with counts', async ({ page }) => {
	// Each test has its own browser, so its own empty cache.
	await seriesUrl(page);
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	const rows = page.locator('.entry .entry-btn');
	await rows.nth(0).click();
	await rows.nth(1).click();
	await expect(page.getByRole('button', { name: /↓ CACHE/ })).toContainText('2');
	await page.getByRole('button', { name: /↓ CACHE/ }).click();
	await expect(page.locator('.entry .cache', { hasText: '↓' })).toHaveCount(2, { timeout: 20000 });
	await expect(page.getByRole('button', { name: /REMOVE CACHE/ })).toContainText('2');
	await page.getByRole('button', { name: /REMOVE CACHE/ }).click();
	await expect(page.locator('.entry .cache', { hasText: '↓' })).toHaveCount(0);
});

/**
 * A describe's own server: a fresh seed on a preview on an OS port, as
 * `continue-row.e2e.ts`' `ownWorld` does, so what its cases write (a hide, a
 * finish, a place) reaches no other spec. The describe's `baseURL` is the
 * world's. Made in `beforeAll`, not at load: `playwright test --list` loads
 * this file too.
 */
function seededWorld(name: string) {
	const work = join(tmpdir(), `tsundoku-e2e-offline-${name}-${process.pid}`);
	const world = { base: '' };
	let server: ChildProcess | null = null;

	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.use({ baseURL: async ({}, use) => use(world.base) });

	test.beforeAll(async () => {
		test.setTimeout(120_000);
		const port = await new Promise<number>((resolve, reject) => {
			const probe = createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => resolve(port));
			});
		});
		world.base = `http://localhost:${port}`;
		rmSync(work, { recursive: true, force: true });
		mkdirSync(join(work, 'library'), { recursive: true });
		const env = {
			...process.env,
			DATABASE_PATH: join(work, 'library.sqlite'),
			TSUNDOKU_HOME: join(work, 'home'),
			LIBRARY_ROOT: join(work, 'library')
		};
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...env, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		server = await startPreview(
			() =>
				spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
					env: { ...env, TSUNDOKU_TOKEN: E2E_TOKEN, TSUNDOKU_ANILIST: 'off' },
					stdio: 'ignore'
				}),
			world.base,
			`the ${name} world’s preview`
		);
	});

	test.afterAll(() => {
		server?.kill();
		server = null;
		rmSync(work, { recursive: true, force: true });
	});

	return world;
}

/**
 * The hide case's own server (`seededWorld`). On the shared database Drawing
 * is read by other flow files at the same moment, and a hidden Drawing is a
 * series screen that answers 404 and a tile that is not there for them.
 */
test.describe('hiding, on a seed of its own', () => {
	const world = seededWorld('hide');

	test('hiding a series takes what the tablet kept of it off the tablet', async ({ page }) => {
		// 90 s for the worker, then two chapters and the sweep.
		test.setTimeout(180_000);
		const series = await seriesUrl(page);
		expect(new URL(series).origin).toBe(world.base);
		const id = Number(series.match(/\/series\/(\d+)/)![1]);
		const origin = new URL(series).origin;
		await controlled(page);
		// The service worker keeps this screen's copy once it is in charge.
		await page.goto(series);
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		const rows = page.locator('.entry .entry-btn');
		await rows.nth(0).click();
		await rows.nth(1).click();
		await page.getByRole('button', { name: /↓ CACHE/ }).click();
		await expect(page.locator('.entry .cache', { hasText: '↓' })).toHaveCount(2, {
			timeout: 20000
		});

		const held = () =>
			page.evaluate(async (id) => {
				const of = async (name: string) =>
					(await caches.has(name))
						? (await (await caches.open(name)).keys()).map((k) => new URL(k.url).pathname)
						: [];
				const entries = await of('tsundoku-entries');
				return {
					markers: entries.filter((p) => p.startsWith(`/__cache/series/${id}/`)).length,
					pages: entries.filter((p) => /^\/api\/entries\/\d+\/pages\/\d+$/.test(p)).length,
					screen: (await of('tsundoku-screens')).some((p) => p.startsWith(`/series/${id}`))
				};
			}, id);
		expect(await held()).toMatchObject({ markers: 2, screen: true });
		expect((await held()).pages).toBeGreaterThan(0);

		// Hidden for good: nothing puts it back, since the world goes with this describe.
		const hide = await page.request.post(`${series}?/hide`, {
			headers: { origin, 'x-sveltekit-action': 'true' },
			form: { on: '1' }
		});
		expect(hide.ok()).toBe(true);
		// The library, as the series screen's own HIDE ends with reveal off.
		await page.goto('/');
		await expect.poll(held, { timeout: 15000 }).toEqual({ markers: 0, pages: 0, screen: false });
	});
});

test('nothing is kept while reveal is on', async ({ page, request }) => {
	await revealOn(page.context());
	const res = await page.request.get('/');
	expect(res.headers()['cache-control']).toBe('no-store');
	const plain = await request.get('/api/entries/999999/pages');
	expect(plain.status()).toBe(404);
});

// Every screen's modulepreload links are in its <head>; as a `link` header too
// they outgrew the 16 KB a Node client reads once the readers' words became
// message modules (this file's requests failed with "Header overflow").
test('no screen sends its modulepreload links as a header: its head carries them', async ({
	page
}) => {
	const series = await seriesUrl(page);
	const reader = await page.getByRole('link', { name: /▶/ }).first().getAttribute('href');
	expect(reader).toMatch(/^\/read\/\d+/);
	for (const url of ['/', series, reader!]) {
		const res = await page.request.get(url);
		expect(res.status(), url).toBe(200);
		expect(res.headers()['link'], url).toBeUndefined();
		const hrefs = [
			...(await res.text()).matchAll(/<link rel="modulepreload" href="([^"]+)">/g)
		].map((h) => h[1]);
		// The entry the page starts from, and every module it preloads, is there to fetch.
		expect(
			hrefs.some((h) => /\/entry\/start\.[\w-]+\.js$/.test(h)),
			url
		).toBe(true);
		for (const h of hrefs)
			expect((await page.request.get(new URL(h, new URL(url, page.url())).href)).status(), h).toBe(
				200
			);
	}
	// And the reader runs from them: it draws its page.
	await page.goto(reader!);
	await expect(page.locator('img[alt^="Page "]').first()).toBeVisible();
});

// ---- A copy kept before migration 83 ---------------------------------------
//
// The reader's data said `ocr: { japanese }` before the OCR setting was per
// pack (doc/LANGUAGES.md, "OCR"); a chapter kept then still holds that copy
// of `/read/<id>/__data.json`. These cases write it into Cache Storage by hand.

/**
 * Opens a chapter of the series with OCR'd blocks on its first page, online,
 * and waits until the device keeps it. The seed reads Drawing's chapters up to
 * the one in progress, and this file's first case reads on past it, so the
 * chapter is looked for back from CONTINUE's.
 */
async function keepOpened(page: Page) {
	const series = await seriesUrl(page);
	const seriesId = Number(series.match(/\/series\/(\d+)/)![1]);
	await controlled(page);
	const href = await page.getByRole('link', { name: /▶/ }).first().getAttribute('href');
	const blocks = async (id: number) => {
		const r = await page.request.get(`/api/entries/${id}/text`);
		if (!r.ok()) return 0;
		return ((await r.json()) as { pages: (unknown[] | null)[] }).pages[0]?.length ?? 0;
	};
	let entry = Number(href!.match(/\/read\/(\d+)/)![1]);
	for (let i = 0; i < 5 && !(await blocks(entry)); i++) entry--;
	expect(await blocks(entry)).toBeGreaterThan(0);
	await page.goto(`/read/${entry}?p=1`);
	await readerReady(page);
	// The marker is written last, after the reader's page and data.
	await expect
		.poll(
			() =>
				page.evaluate(
					async (m) => !!(await (await caches.open('tsundoku-entries')).match(m)),
					`/__cache/series/${seriesId}/entries/${entry}`
				),
			{ timeout: 60000 }
		)
		.toBe(true);
	return entry;
}

/**
 * The kept reader's `ocr`, rewritten to the shape before migration 83: `pack`
 * becomes `japanese: true`, in `__data.json` (a client-side open reads it) and
 * in the page (a load reads the copy written into it). `__data.json` is
 * devalue's: every value is an index into the node's `data`, so `true` is
 * appended and pointed at.
 */
function makeOld(page: Page, entry: number) {
	return page.evaluate(async (url) => {
		const cache = await caches.open('tsundoku-entries');
		const res = (await cache.match(url))!;
		const body = (await res.json()) as { nodes: ({ data?: unknown[] } | null)[] };
		let rewrote = 0;
		for (const node of body.nodes) {
			const data = node?.data;
			if (!data) continue;
			for (const v of data) {
				if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
				const o = v as Record<string, number>;
				if (!('pack' in o && 'done' in o && 'total' in o)) continue;
				delete o.pack;
				o.japanese = data.push(true) - 1;
				rewrote++;
			}
		}
		await cache.put(url, new Response(JSON.stringify(body), { headers: res.headers }));
		// And the page itself, whose data is written into it as JavaScript.
		const pageUrl = url.replace(/\/__data\.json$/, '');
		const html = (await cache.match(pageUrl))!;
		let inPage = 0;
		const old = (await html.text()).replace(/\bocr:\{pack:"[a-z]+"/g, () => {
			inPage++;
			return 'ocr:{japanese:true';
		});
		await cache.put(pageUrl, new Response(old, { headers: html.headers }));
		return { data: rewrote, page: inPage };
	}, `/read/${entry}/__data.json`);
}

/** Whether the kept `__data.json` and page still say `japanese` (the old shape). */
const keptOld = (page: Page, entry: number) =>
	page.evaluate(async (entry) => {
		const cache = await caches.open('tsundoku-entries');
		const says = async (url: string, old: RegExp) => {
			const res = await cache.match(url);
			return res ? old.test(await res.text()) : null;
		};
		return {
			data: await says(`/read/${entry}/__data.json`, /"japanese"/),
			page: await says(`/read/${entry}`, /\bocr:\{japanese:/)
		};
	}, entry);

/** The sweep's mark for the old-copy pass (src/lib/cache/sweep.ts). */
const OLD_READERS_MARK = 'tsundoku.reader-copies';

/** Waits until this build's sweep has run its old-copy pass and found nothing old. */
const swept = (page: Page) =>
	expect
		.poll(() => page.evaluate((k) => localStorage.getItem(k), OLD_READERS_MARK), {
			timeout: 60000
		})
		.not.toBeNull();

/** The device as an update leaves it: the mark is an older build's, so the next sweep runs the pass. */
const updated = (page: Page) =>
	page.evaluate((k) => localStorage.setItem(k, 'an older build'), OLD_READERS_MARK);

/**
 * Read from the kept copy (`readerPackId`): the blocks outlined with the
 * controls, and a tap on one opens the lookup.
 */
async function looksUp(page: Page) {
	await expect(page.locator('img[alt="Page 1"]')).toBeVisible();
	const vp = page.viewportSize()!;
	await page.touchscreen.tap(vp.width / 2, vp.height / 2);
	await expect(page.getByRole('banner', { name: 'Reader' })).toBeVisible();
	const ring = page.locator('.ring').first();
	await expect(ring).toBeVisible();
	const at = (await ring.boundingBox())!;
	await page.touchscreen.tap(vp.width / 2, vp.height / 2);
	await expect(page.locator('.ring')).toHaveCount(0);
	await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
	const panel = page.getByRole('region', { name: 'Lookup' });
	await expect(panel).toContainText('LOOKUP · P. 1 · BLOCK 1');
	await panel.getByRole('button', { name: 'Close lookup' }).click();
}

test('a chapter kept before the OCR setting was per pack is refreshed by the next online open, from any screen, and then opens offline with its blocks', async ({
	page,
	context
}) => {
	test.setTimeout(180_000);
	const entry = await keepOpened(page);
	await swept(page);
	expect(await makeOld(page, entry)).toEqual({ data: 1, page: 1 });
	expect(await keptOld(page, entry)).toEqual({ data: true, page: true });
	// Updated, and opened online at the library: no reader, so no keep pass;
	// the sweep's pass brings the copy to today's shape.
	await updated(page);
	await page.goto('/');
	await expect
		.poll(() => keptOld(page, entry), { timeout: 60000 })
		.toEqual({ data: false, page: false });
	await swept(page);

	// Offline, from the next chapter (kept, today's shape), a link to it: the
	// client asks for `__data.json`, then a reload reads the page's own copy.
	await context.setOffline(true);
	await page.goto(`/read/${entry + 1}?p=1`);
	await readerReady(page);
	await page.evaluate((href) => {
		const a = Object.assign(document.createElement('a'), { href });
		document.body.append(a);
		a.click();
	}, `/read/${entry}?p=1`);
	await page.waitForURL(new RegExp(`/read/${entry}\\?`));
	await looksUp(page);
	await page.reload();
	await readerReady(page);
	await looksUp(page);
	await context.setOffline(false);
});

test('a keep pass online replaces a copy kept before the OCR setting was per pack', async ({
	page
}) => {
	test.setTimeout(180_000);
	const entry = await keepOpened(page);
	// This build's sweep has run, so what replaces the copy below is the keep pass.
	await swept(page);
	expect(await makeOld(page, entry)).toEqual({ data: 1, page: 1 });
	expect(await keptOld(page, entry)).toEqual({ data: true, page: true });
	// Opened again online: the keep pass runs for it, at the same version.
	await page.goto(`/read/${entry}?p=1`);
	await readerReady(page);
	await expect
		.poll(() => keptOld(page, entry), { timeout: 60000 })
		.toEqual({ data: false, page: false });
});

// ---- What a keep pass will not keep ------------------------------------------
//
// The kept reader data is replaced on every keep pass (`cacheEntry`), but only
// by this chapter's own: SvelteKit answers a redirect, or a load's error, for
// `__data.json` as a 200 that `fetch` neither follows nor flags. The service
// worker is blocked here, so `page.route` sees the pass's own requests; the
// Cache Storage it writes is the page's, read directly.
test.describe('a keep pass and a reader data answer that is not the chapter’s', () => {
	test.use({ serviceWorkers: 'block' });

	const keptData = (page: Page, entry: number) =>
		page.evaluate(async (url) => {
			const res = await (await caches.open('tsundoku-entries')).match(url);
			return res ? res.text() : null;
		}, `/read/${entry}/__data.json`);

	test('a redirect, or a load’s error, leaves the kept copy as it was', async ({ page }) => {
		test.setTimeout(180_000);
		const series = await seriesUrl(page);
		const seriesId = Number(series.match(/\/series\/(\d+)/)![1]);
		// CONTINUE's chapter: unread, so the pass keeps it first, then the ones after.
		const href = await page.getByRole('link', { name: /▶/ }).first().getAttribute('href');
		const entry = Number(href!.match(/\/read\/(\d+)/)![1]);
		await page.goto(`/read/${entry}?p=1`);
		await readerReady(page);
		await expect
			.poll(
				() =>
					page.evaluate(
						async (m) => !!(await (await caches.open('tsundoku-entries')).match(m)),
						`/__cache/series/${seriesId}/entries/${entry}`
					),
				{ timeout: 60000 }
			)
			.toBe(true);
		const kept = await keptData(page, entry);
		expect(JSON.parse(kept!.split('\n', 1)[0])).toMatchObject({ type: 'data' });

		const answers = {
			// What `redirect()` in the hook or the load becomes for a data request.
			redirect: { type: 'redirect', location: '/' },
			// What `error(404)` in the load becomes: the page's node says so.
			error: {
				type: 'data',
				nodes: [null, { type: 'error', error: { message: 'Not Found' }, status: 404 }]
			}
		};
		for (const [name, body] of Object.entries(answers)) {
			let answered = false;
			await page.route(
				(u) => u.pathname === `/read/${entry}/__data.json`,
				(r) => {
					answered = true;
					return r.fulfill({ json: body });
				}
			);
			// The pass is one chapter after another: the next chapter's manifest
			// asked after that answer means this chapter's copy is settled.
			const next = page.waitForRequest((r) => {
				const m = new URL(r.url()).pathname.match(/^\/api\/entries\/(\d+)\/pages$/);
				return answered && !!m && Number(m[1]) !== entry;
			});
			await page.goto(`/read/${entry}?p=1`);
			await readerReady(page);
			await next;
			expect(answered, name).toBe(true);
			expect(await keptData(page, entry), name).toBe(kept);
			await page.unrouteAll({ behavior: 'wait' });
		}
	});

	test('a copy kept before the OCR setting was per pack that can’t be refreshed is let go, its pages kept', async ({
		page
	}) => {
		test.setTimeout(180_000);
		const series = await seriesUrl(page);
		const seriesId = Number(series.match(/\/series\/(\d+)/)![1]);
		const href = await page.getByRole('link', { name: /▶/ }).first().getAttribute('href');
		const entry = Number(href!.match(/\/read\/(\d+)/)![1]);
		const marker = `/__cache/series/${seriesId}/entries/${entry}`;
		const held = () =>
			page.evaluate(async () =>
				(await (await caches.open('tsundoku-entries')).keys()).map((r) => new URL(r.url).pathname)
			);
		await page.goto(`/read/${entry}?p=1`);
		await readerReady(page);
		await expect.poll(async () => (await held()).includes(marker), { timeout: 60000 }).toBe(true);
		await swept(page);
		expect((await makeOld(page, entry)).data).toBe(1);
		// The chapter deleted on the workstation since: its page the load's 404,
		// its data the load's error.
		await page.route(
			(u) => u.pathname === `/read/${entry}`,
			(r) => r.fulfill({ status: 404, body: 'Not Found' })
		);
		await page.route(
			(u) => u.pathname === `/read/${entry}/__data.json`,
			(r) =>
				r.fulfill({
					json: {
						type: 'data',
						nodes: [null, { type: 'error', error: { message: 'Not Found' }, status: 404 }]
					}
				})
		);
		await updated(page);
		await page.goto('/');
		await expect
			.poll(async () => (await held()).filter((p) => p.startsWith(`/read/${entry}`)), {
				timeout: 60000
			})
			.toEqual([]);
		const after = await held();
		expect(after).toContain(marker);
		expect(after.some((p) => p.startsWith(`/api/entries/${entry}/pages/`))).toBe(true);
		await swept(page);
		await page.unrouteAll({ behavior: 'wait' });
	});
});

// ---- A keep pass cut off mid-way ---------------------------------------------
//
// The service worker serves a kept reader page whenever the workstation can't
// be reached, so a chapter kept for the first time gets its reader copies only
// after its pages, just before its marker (`cacheEntry`): a pass cut off at a
// page leaves no copy to open a reader whose pages fail. The worker is blocked
// here, as above, so `page.route` sees the pass's own requests.
test.describe('a keep pass cut off mid-way', () => {
	test.use({ serviceWorkers: 'block' });

	test('a first keep cut off at a page leaves no reader copy for the worker to serve offline', async ({
		page
	}) => {
		test.setTimeout(180_000);
		const series = await seriesUrl(page);
		const seriesId = Number(series.match(/\/series\/(\d+)/)![1]);
		const href = await page.getByRole('link', { name: /▶/ }).first().getAttribute('href');
		const entry = Number(href!.match(/\/read\/(\d+)/)![1]);
		// The pass keeps CONTINUE's chapter and the two after it, or the three
		// after it once it is read: the next two are in it either way.
		const cut = entry + 1;
		const after = entry + 2;
		// Every page image of the chapter to cut, whatever its `?v=`, never its
		// manifest: the pass reaches its pages and fails there.
		let hits = 0;
		await page.route(
			(u) => new RegExp(`^/api/entries/${cut}/pages/\\d+$`).test(u.pathname),
			(r) => {
				hits++;
				return r.abort();
			}
		);
		const held = () =>
			page.evaluate(async () =>
				(await (await caches.open('tsundoku-entries')).keys()).map((r) => new URL(r.url).pathname)
			);
		await page.goto(`/read/${entry}?p=1`);
		await readerReady(page);
		// The pass is one chapter after another: the one after the cut kept
		// whole means the cut chapter's attempt is over.
		const markerOf = (id: number) => `/__cache/series/${seriesId}/entries/${id}`;
		await expect
			.poll(async () => (await held()).includes(markerOf(after)), { timeout: 60000 })
			.toBe(true);
		expect(hits).toBeGreaterThan(0);
		const kept = await held();
		expect(kept).not.toContain(markerOf(cut));
		expect(kept).not.toContain(`/read/${cut}`);
		expect(kept).not.toContain(`/read/${cut}/__data.json`);
		// A first keep that finishes still writes its copies.
		expect(kept).toContain(`/read/${after}`);
		expect(kept).toContain(`/read/${after}/__data.json`);
		await page.unrouteAll({ behavior: 'wait' });
	});
});

// ---- A screen kept under an older build -------------------------------------
//
// A kept copy is HTML naming its build's files; after an update the server no
// longer has them, and a copy whose files are in no cache would draw and then
// stand on SvelteKit's bare error page (src/lib/cache/kept-shells.ts). Build
// files no build has are made up here: `Gone` is in no cache, `Kept` only in
// an older shell made for the case.

test('a kept screen whose files no cache holds is never the answer, and an update keeps only the shells kept screens name', async ({
	page,
	context
}) => {
	test.setTimeout(180_000);
	const lines: string[] = [];
	context.on('console', (m) => {
		if (m.worker() && m.text().startsWith('tsundoku:')) lines.push(m.text());
	});
	const series = await seriesUrl(page);
	const path = new URL(series).pathname;
	await controlled(page);
	// The library and the series screen are kept, online, by the worker.
	await page.goto('/');
	await page.goto(series);
	const keptPaths = () =>
		page.evaluate(async () =>
			(await (await caches.open('tsundoku-screens')).keys()).map((k) => new URL(k.url).pathname)
		);
	await expect.poll(keptPaths).toEqual(expect.arrayContaining(['/', path]));

	// The series' copy, rewritten to name a `start` no cache has.
	const rewritten = await page.evaluate(async (path) => {
		const cache = await caches.open('tsundoku-screens');
		let n = 0;
		for (const k of await cache.keys()) {
			if (new URL(k.url).pathname !== path) continue;
			const res = (await cache.match(k))!;
			const html = (await res.text()).replace(
				/entry\/start\.[\w-]+\.js/g,
				'entry/start.Gone0000.js'
			);
			await cache.put(k, new Response(html, { headers: res.headers }));
			n++;
		}
		return n;
	}, path);
	expect(rewritten).toBeGreaterThan(0);

	// Offline, the series screen: not its copy. Nor the library's, whose
	// `./_app/…` under `/series/<id>` names files no cache holds: the 503.
	await context.setOffline(true);
	const answer = await page.mainFrame().goto(series);
	expect(answer?.status()).toBe(503);
	expect(await answer?.text()).toBe('offline');
	await expect
		.poll(() => lines.find((l) => l.includes(path) && l.includes('could not be fetched')))
		.toMatch(
			/answered with 503 offline; refused, its files in no cache: tsundoku-screens, tsundoku-screens \(the library's copy\)$/
		);
	// A screen one level down that was never kept: the library's copy, which runs there.
	await page.mainFrame().goto('/search');
	await expect(page.locator('#svelte-announcer')).toBeAttached();
	await expect(page.locator('a.search-hint')).toBeVisible();
	await expect(page.getByText('Internal Error')).toHaveCount(0);
	await expect
		.poll(() => lines.find((l) => l.includes('/search could not be fetched')))
		.toMatch(
			/answered with the copy kept in tsundoku-screens \(the library's copy\), its files in tsundoku-shell-\w+$/
		);
	await context.setOffline(false);

	// An update: a shell an older build left, named by a kept screen, and one
	// named by none. The worker installed again (another script URL is
	// another worker) activates, and settles them.
	await page.evaluate(async () => {
		const html = (start: string) =>
			new Response(`<!doctype html><script>import("./_app/immutable/entry/${start}")</script>`, {
				headers: { 'content-type': 'text/html' }
			});
		const js = () => new Response('export {}', { headers: { 'content-type': 'text/javascript' } });
		await (
			await caches.open('tsundoku-shell-older-kept')
		).put('/_app/immutable/entry/start.Kept0000.js', js());
		await (
			await caches.open('tsundoku-shell-older-named-by-none')
		).put('/_app/immutable/entry/start.None0000.js', js());
		await (
			await caches.open('tsundoku-screens')
		).put('/kept-under-an-older-build', html('start.Kept0000.js'));
	});
	const activated = page.evaluate(async () => {
		const reg = await navigator.serviceWorker.register('/service-worker.js?installed-again');
		const sw = reg.installing ?? reg.waiting ?? reg.active!;
		if (sw.state !== 'activated')
			await new Promise<void>((done) =>
				sw.addEventListener('statechange', () => sw.state === 'activated' && done())
			);
	});
	await activated;
	const after = await page.evaluate(async () => ({
		shells: (await caches.keys()).filter((k) => k.startsWith('tsundoku-shell-')).sort(),
		screens: (await (await caches.open('tsundoku-screens')).keys()).map(
			(k) => new URL(k.url).pathname
		)
	}));
	expect(after.shells).toContain('tsundoku-shell-older-kept');
	expect(after.shells).not.toContain('tsundoku-shell-older-named-by-none');
	expect(after.shells).toHaveLength(2);
	expect(after.screens).toContain('/kept-under-an-older-build');
	expect(after.screens).toContain('/');
	// The older build's file is answered from its shell, with no network.
	await context.setOffline(true);
	expect(
		await page.evaluate(async () => {
			const res = await fetch('/_app/immutable/entry/start.Kept0000.js');
			return `${res.status} ${await res.text()}`;
		})
	).toBe('200 export {}');
	await context.setOffline(false);
	// The series' copy can never run again: it is gone, so the library offers no CONTINUE to it.
	expect(after.screens).not.toContain(path);
	await expect
		// The second install's line: the first was the case's own first visit.
		.poll(() => lines.filter((l) => l.includes(' keeps ')).at(-1))
		.toMatch(/dropped 1 older shell\(s\); \d+ kept document\(s\), 1 unservable, 1 deleted/);

	// What this case made goes, so nothing after it meets it.
	await page.evaluate(async () => {
		await caches.delete('tsundoku-shell-older-kept');
		await (await caches.open('tsundoku-screens')).delete('/kept-under-an-older-build');
	});
});

/**
 * The text reader in SCROLL, offline, in a book whose whole download never
 * arrived (doc/TEXT-READER.md, "Failure"). A novel is kept whole, as its
 * EPUB; until that has arrived the reader reads it member by member, keeping
 * each member it got in memory for the session (`RemoteZip`). So the chapter
 * after the open one reads offline, its members already asked, and the one
 * after that does not. The book is served here from one made from the
 * seed's, as text-reader-flow's `serveBook` does, and its whole download is
 * held: aborted, counted, and never kept.
 */
test.describe('SCROLL offline, a book whose whole download never arrived', () => {
	seededWorld('scroll');
	// `page.route` sees no request the service worker answers, and nothing
	// here needs the worker: the members live in the page.
	test.use({ serviceWorkers: 'block' });

	const NOVEL = 'Honzuki no Gekokujou';
	const NOT_ON_TABLET = 'THIS CHAPTER IS NOT ON THE TABLET';

	/** The seed's book of 33 chapters, made as the server makes it; with [oneLine], that chapter is its heading alone. */
	async function madeBook(oneLine?: number): Promise<Buffer> {
		const label = (i: number) => `Vol. ${i}`;
		const base = new Zip(
			new Uint8Array(
				sampleEpub({
					title: NOVEL,
					hue: 0,
					chapters: Array.from({ length: 33 }, (_, i) => label(i + 1))
				})
			)
		);
		const files: { name: string; data: Buffer | string; deflate?: boolean }[] = [];
		for (const name of base.names) {
			const bytes = Buffer.from(await base.bytesOf(name));
			const one = oneLine !== undefined && name === `OEBPS/ch${oneLine}.xhtml`;
			if (one) expect(bytes.toString()).toContain(`<h1>${label(oneLine)}</h1>`);
			files.push({
				name,
				data: one
					? bytes
							.toString()
							.replace(/<body>[\s\S]*<\/body>/, `<body>\n<h1>${label(oneLine)}</h1>\n</body>`)
					: bytes,
				deflate: name !== 'mimetype'
			});
		}
		return zip(files);
	}

	/**
	 * Answer the reader's asks file by file from [epub], and hold its whole
	 * download (`/api/series/<id>/epub?v=…`) by aborting it. Counts the aborts,
	 * and every ask for a member, with the ones that failed and the ones
	 * answered. `offline()` takes the context offline, and from then on a member
	 * is refused as `fetch` is offline: `setOffline` stops nothing a route
	 * answers (measured: the next chapter's member was answered from here after
	 * it). `online()` brings both back.
	 */
	async function serveHeld(page: Page, epub: Buffer) {
		const book = new Zip(new Uint8Array(epub));
		const files = await Promise.all(
			book.names.map(async (name) => ({ name, size: (await book.bytesOf(name)).length }))
		);
		let out = false;
		const held = new Map<string, Promise<void>>();
		const seen = {
			whole: 0,
			asked: [] as string[],
			failed: [] as string[],
			answered: [] as string[],
			offline: async () => {
				out = true;
				await page.context().setOffline(true);
			},
			online: async () => {
				out = false;
				await page.context().setOffline(false);
			},
			/** Hold every ask for member [name] until the returned call, which fails them. */
			hold: (name: string) => {
				let release = () => {};
				held.set(name, new Promise<void>((r) => (release = r)));
				return release;
			}
		};
		await page.route('**/api/series/*/epub/files?*', (r) => r.fulfill({ json: { files } }));
		await page.route(
			(u) => /^\/api\/series\/\d+\/epub$/.test(u.pathname),
			(r) => {
				seen.whole++;
				return r.abort();
			}
		);
		await page.route('**/api/series/*/epub/file?*', async (r) => {
			const name = new URL(r.request().url()).searchParams.get('p') ?? '';
			if (out) return r.abort('internetdisconnected');
			const hold = held.get(name);
			if (hold) return hold.then(() => r.abort('failed'));
			if (!book.has(name)) return r.fulfill({ status: 404, body: 'not found' });
			await r.fulfill({ body: Buffer.from(await book.bytesOf(name)) });
		});
		const member = (url: string) =>
			/\/epub\/file\?/.test(url) ? (new URL(url).searchParams.get('p') ?? '') : null;
		page.on('request', (q) => {
			const name = member(q.url());
			if (name) seen.asked.push(name);
		});
		page.on('requestfailed', (q) => {
			const name = member(q.url());
			if (name) seen.failed.push(name);
		});
		page.on('requestfinished', async (q) => {
			const name = member(q.url());
			if (name && (await q.response())?.ok()) seen.answered.push(name);
		});
		return seen;
	}

	/** The top margin: always the controls, never a word. */
	const middle = async (page: Page) => {
		const v = page.viewportSize()!;
		await page.mouse.click(v.width / 2, 30);
	};

	/** The novel opened, in SCROLL, at [label] from CONTENTS, with the chapter after it standing under END. */
	async function openInScroll(page: Page, label: string, next: string) {
		await openScroll(page);
		await fromContents(page, label);
		await expect(page.locator('.blocks.next > *').first()).toHaveText(next);
	}

	/** The novel opened where the series screen opens it, then switched to SCROLL. */
	async function openScroll(page: Page) {
		await page.goto('/');
		await page.locator('.grid .tile', { hasText: NOVEL }).click();
		await page.waitForURL(/\/series\//);
		await page
			.getByRole('link', { name: /READ AGAIN|CONTINUE|START/ })
			.first()
			.click();
		await page.waitForURL(/\/read\//);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15000 });
		await middle(page);
		await page.getByRole('button', { name: /^PAGED · / }).click();
		await page.getByRole('radio', { name: 'SCROLL' }).click();
		await page.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(page.locator('.text-reader')).toHaveClass(/scroll/);
	}

	/** Chapter [label] opened from CONTENTS, at its start, as a reader does. */
	async function fromContents(page: Page, label: string) {
		await middle(page);
		await page.getByRole('button', { name: 'CONTENTS' }).click();
		const sheet = page.locator('.contents');
		await expect(sheet.getByText('CONTENTS', { exact: true })).toBeVisible();
		const earlier = sheet.getByRole('button', { name: /↑ 1 – / });
		if (await earlier.count()) await earlier.click();
		await sheet
			.locator('.entry-btn')
			.filter({ has: page.locator('.t').getByText(label, { exact: true }) })
			.click();
		await expect(sheet).toHaveCount(0);
		await expect(page.locator('.blocks:not(.next) > *').first()).toHaveText(label);
	}

	/**
	 * The next chapter's first block a few px short of the middle, then one
	 * small scroll over it, which is the reader's own crossing (text-reader-flow's
	 * `crossOnce`). Where that block stood before and after, and the heading
	 * the chapter shown starts with then.
	 */
	async function crossOnce(page: Page, short = 5) {
		return page.locator('.page').evaluate(async (n, short) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			const mid = n.clientHeight / 2;
			const first = n.querySelector<HTMLElement>('.blocks.next > *')!;
			const was = n.querySelector<HTMLElement>('.blocks:not(.next) > *')!.textContent;
			n.scrollTop += first.getBoundingClientRect().top - (mid + short);
			await frame();
			await frame();
			const firstBefore = first.getBoundingClientRect().top;
			n.scrollTop += 10;
			const head = () => n.querySelector<HTMLElement>('.blocks:not(.next) > *');
			for (let i = 0; i < 240 && head()?.textContent === was; i++) await frame();
			await frame();
			await frame();
			return {
				firstBefore,
				firstAfter: head()!.getBoundingClientRect().top,
				heading: head()!.textContent ?? ''
			};
		}, short);
	}

	/** What stands under END: the chapter it names, what `.blocks.next` holds, and the next start band. */
	const underEnd = (page: Page) =>
		page.locator('.page').evaluate((n) => {
			const next = n.querySelector<HTMLElement>('.blocks.next');
			return {
				names: n.querySelector('.flow > .sband .nx .t')?.textContent ?? null,
				blocks: next?.children.length ?? null,
				first: next?.firstElementChild?.textContent?.slice(0, 40) ?? null,
				startBand: n.querySelectorAll('.flow > .sband + .cstart').length,
				height: Math.round(next?.getBoundingClientRect().height ?? -1)
			};
		});

	/** On to the bottom of the page, the reader's own way, and what the reader shows then. */
	const scrollToBottom = (page: Page) =>
		page.locator('.page').evaluate(async (n) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			for (let i = 0; i < 20; i++) {
				n.scrollTop = n.scrollHeight;
				await frame();
			}
			// A crossing waits on nothing but the chapter's read: a second or so.
			for (let i = 0; i < 60; i++) await frame();
			return {
				heading: n.querySelector('.blocks:not(.next) > *')?.textContent ?? null,
				atBottom: Math.abs(n.scrollTop + n.clientHeight - n.scrollHeight) <= 1
			};
		});

	/** No EPUB of any series is in any cache on the device. */
	const keptBooks = (page: Page) =>
		page.evaluate(async () => {
			const found: string[] = [];
			for (const name of await caches.keys())
				for (const req of await (await caches.open(name)).keys())
					if (
						/\/api\/series\/\d+\/epub(\?|$)/.test(
							new URL(req.url).pathname + new URL(req.url).search
						)
					)
						found.push(req.url);
			return found;
		});

	const note = (type: string, value: unknown) =>
		test.info().annotations.push({ type, description: JSON.stringify(value) });

	test('crossed offline into a chapter whose next cannot be read, nothing stands under END, and no second crossing comes', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const held = await serveHeld(page, await madeBook());
		await openInScroll(page, 'Vol. 2', 'Vol. 3');
		const crossed = new URL(page.url()).pathname;

		await held.offline();
		const out = await crossOnce(page);
		expect(out.heading).toBe('Vol. 3');
		note('crossing', out);
		await expect.poll(() => new URL(page.url()).pathname).not.toBe(crossed);
		const into = new URL(page.url()).pathname;
		// The chapter after it was asked for, offline, and the ask failed.
		await expect
			.poll(() => held.failed.filter((n) => n === 'OEBPS/ch4.xhtml').length)
			.toBeGreaterThan(0);
		// Nothing of the crossed chapter is left under END once that ask has failed.
		await expect.soft(page.locator('.blocks.next > *')).toHaveCount(0);
		const under = await underEnd(page);
		note('under END', under);
		expect.soft(under).toMatchObject({ names: 'Vol. 4', blocks: 0, startBand: 0 });

		const bottom = await scrollToBottom(page);
		note('at the bottom', { ...bottom, url: new URL(page.url()).pathname });
		expect(bottom.atBottom).toBe(true);
		await expect(page.getByText(NOT_ON_TABLET)).toHaveCount(0);
		expect(bottom.heading).toBe('Vol. 3');
		expect(new URL(page.url()).pathname).toBe(into);

		// The whole book was held all along, and is kept nowhere on the device.
		expect(held.whole).toBeGreaterThan(0);
		expect(await keptBooks(page)).toEqual([]);
		note('asks', { whole: held.whole, failed: held.failed });
	});

	test('crossed offline into a chapter whose next cannot be read, the bottom of the page asks for it again once back online, and the crossing into it comes', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const held = await serveHeld(page, await madeBook());
		await openInScroll(page, 'Vol. 2', 'Vol. 3');

		await held.offline();
		const out = await crossOnce(page);
		expect(out.heading).toBe('Vol. 3');
		await expect
			.poll(() => held.failed.filter((n) => n === 'OEBPS/ch4.xhtml').length)
			.toBeGreaterThan(0);
		await expect(page.locator('.blocks.next > *')).toHaveCount(0);
		const into = new URL(page.url()).pathname;

		await held.online();
		// Down to the bottom once, and left there: a scroll on would cross into
		// the chapter as soon as it stands under END.
		await page.locator('.page').evaluate(async (n) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			n.scrollTop = n.scrollHeight;
			for (let i = 0; i < 3; i++) await frame();
		});
		await expect
			.poll(() => held.answered.filter((n) => n === 'OEBPS/ch4.xhtml').length)
			.toBeGreaterThan(0);
		await expect(page.locator('.blocks.next > *').first()).toHaveText('Vol. 4');
		const under = await underEnd(page);
		// Its start on the screen, under the middle: what came is in view, and
		// it is crossed into by reading on, not at once with its line above the top.
		const start = await page.locator('.page').evaluate(async (n) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			for (let i = 0; i < 10; i++) await frame();
			const first = n.querySelector<HTMLElement>('.blocks.next > *');
			return {
				top: Math.round((first?.getBoundingClientRect().top ?? -1) - n.getBoundingClientRect().top),
				client: n.clientHeight,
				heading: n.querySelector('.blocks:not(.next) > *')?.textContent ?? null
			};
		});
		note('under END, back online at the bottom', { ...under, ...start });
		expect(under).toMatchObject({ names: 'Vol. 4', startBand: 1, first: 'Vol. 4' });
		expect(start.heading).toBe('Vol. 3');
		expect(start.top).toBeGreaterThan(start.client / 2);
		expect(start.top).toBeLessThan(start.client);
		expect(new URL(page.url()).pathname).toBe(into);

		const on = await crossOnce(page);
		note('the crossing into it', on);
		expect(on.heading).toBe('Vol. 4');
		await expect.poll(() => new URL(page.url()).pathname).not.toBe(into);
		await expect(page.getByText(NOT_ON_TABLET)).toHaveCount(0);
		note('asks', { failed: held.failed, answered: held.answered.filter((n) => /ch4/.test(n)) });
	});

	test('crossed offline into a one-line chapter whose next cannot be read, its line stays where the crossing put it', async ({
		page
	}) => {
		test.setTimeout(120_000);
		// Taller than the project's screen: under a line crossed at the middle of
		// 1800 px stands more than END and the margin, so a page that ends at END
		// would clamp the scroll and drop the line (text-reader-flow's room case).
		await page.setViewportSize({ width: page.viewportSize()!.width, height: 1800 });
		const held = await serveHeld(page, await madeBook(3));
		await openInScroll(page, 'Vol. 2', 'Vol. 3');

		await held.offline();
		const out = await crossOnce(page);
		expect(out.heading).toBe('Vol. 3');
		note('crossing', out);
		expect(Math.abs(out.firstAfter - (out.firstBefore - 10))).toBeLessThanOrEqual(3);
		await expect
			.poll(() => held.failed.filter((n) => n === 'OEBPS/ch4.xhtml').length)
			.toBeGreaterThan(0);
		await expect.soft(page.locator('.blocks.next > *')).toHaveCount(0);
		// Once the next chapter's ask has failed: where the line is now, a few frames on.
		const line = await page.locator('.page').evaluate(async (n) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			for (let i = 0; i < 10; i++) await frame();
			return n.querySelector<HTMLElement>('.blocks:not(.next) > *')!.getBoundingClientRect().top;
		});
		const under = await underEnd(page);
		note('after the failed ask', { line, ...under });
		expect.soft(under).toMatchObject({ names: 'Vol. 4', blocks: 0, startBand: 0 });
		expect(Math.abs(line - out.firstAfter)).toBeLessThanOrEqual(3);

		const bottom = await scrollToBottom(page);
		note('at the bottom', bottom);
		await expect(page.getByText(NOT_ON_TABLET)).toHaveCount(0);
		expect(bottom.heading).toBe('Vol. 3');
		expect(held.whole).toBeGreaterThan(0);
	});

	test('a chapter left before its next one came, whose ask then fails, leaves the next of the chapter opened since', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const held = await serveHeld(page, await madeBook());
		// Online: a member the workstation fails is the same road as one offline.
		const release = held.hold('OEBPS/ch3.xhtml');
		await openScroll(page);
		await fromContents(page, 'Vol. 2');
		await expect.poll(() => held.asked.includes('OEBPS/ch3.xhtml')).toBe(true);
		// Gone on before Vol. 2's next came: Vol. 5 opens, and Vol. 6 under it.
		await fromContents(page, 'Vol. 5');
		await expect(page.locator('.blocks.next > *').first()).toHaveText('Vol. 6');
		release();
		await expect.poll(() => held.failed.includes('OEBPS/ch3.xhtml')).toBe(true);
		// Vol. 2's ask failing says nothing of Vol. 5's next: it stays, frame after frame.
		const kept = await page.locator('.page').evaluate(async (n) => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
			const seen: number[] = [];
			for (let i = 0; i < 30; i++) {
				seen.push(n.querySelectorAll('.blocks.next > *').length);
				await frame();
			}
			return { least: Math.min(...seen), first: n.querySelector('.blocks.next > *')?.textContent };
		});
		note('after the failed ask', kept);
		expect(kept.least).toBeGreaterThan(0);
		expect(kept.first).toBe('Vol. 6');
	});
});
