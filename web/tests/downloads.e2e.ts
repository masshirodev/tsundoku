/**
 * Chapters downloaded in a browser tab (doc/DOWNLOADS.md, "In a tab"): from the
 * series screen into the browser's own storage, read with the network off, and
 * taken back off. And what a tab adds to that: it is closed midway, another
 * takes over, the storage fills, and the reader shares the one line to the
 * engine with the queue.
 *
 * The engine is a stand-in behind the real queue (web/engine-queue.js), as
 * video/world.ts stands one in: the real one takes seconds a page. It differs
 * in that it runs no extension and is ready at once; like the real one it takes
 * one call at a time and forgets its pages' tokens with each start. The last
 * case is the real jar, on a made-up webtoons.com. Titles are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { decodeHead, encodeAnswer, fromBase64 } from '../engine-frame.js';
import {
	fakeWebtoons,
	fetcherBrowser,
	installWebtoons,
	ready as readyWithJar,
	startRepo
} from './extension';
import { inATab, up, type AnimeEngine } from './video/world';

const PAGES = 4;
const CHAPTERS = 3;

/**
 * A chapter's pages: noise, which nothing compresses, so each is about 2 MB and
 * a chapter is what one weighs. Each page is as wide as its number says, so a
 * page drawn is the page asked for.
 */
const widthOf = (chapter: number, page: number) => 800 + chapter * 10 + page;
const pictures = new Map<string, Buffer>();
test.beforeAll(async () => {
	for (let c = 1; c <= CHAPTERS; c++)
		for (let p = 1; p <= PAGES; p++) {
			const [width, height] = [widthOf(c, p), 800];
			pictures.set(
				`${c}-${p}`,
				await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
					.png({ compressionLevel: 0 })
					.toBuffer()
			);
		}
});
/** A little less than any chapter weighs. */
const CHAPTER_BYTES = 800 * 810 * 3 * PAGES;

type Call = {
	method: string;
	mangaData?: { url: string };
	chapterData?: { url: string };
};

type MangaEngine = AnimeEngine & {
	/** Every call the engine ran, in order: a method, or `page 2-3`. */
	ran: string[];
	/** Pages wait here while it is set: a slow site, until it settles. */
	hold: Promise<void> | null;
};

/** A source of two made-up series, its pages handed out by token as the engine does. */
function mangaEngine(): MangaEngine {
	const tokens = new Map<string, string>();
	let starts = 0;
	const source = (call: Call): unknown => {
		const url = call.mangaData?.url ?? '';
		switch (call.method) {
			case 'extensionInfo':
				return {
					name: 'Webtoons.com',
					versionName: '1.6.2',
					sources: [{ id: '1', name: 'Webtoons.com', lang: 'en', baseUrl: 'https://example.org' }]
				};
			case 'supportLatestManga':
				return false;
			case 'filterSchemaManga':
			case 'preferencesManga':
				return [];
			case 'getPopularManga':
				return {
					mangas: [
						{ url: '/lantern', title: 'Lantern Bay', status: 1 },
						{ url: '/moths', title: 'Paper Moths', status: 1 }
					],
					hasNextPage: false
				};
			case 'getDetailsManga':
				return { url, title: url === '/moths' ? 'Paper Moths' : 'Lantern Bay', status: 1 };
			case 'getChapterList':
				return Array.from({ length: CHAPTERS }, (_, i) => ({
					url: `${url}/${CHAPTERS - i}`,
					name: `Chapter ${CHAPTERS - i}`,
					chapter_number: CHAPTERS - i
				}));
			case 'getPageList': {
				const chapter = call.chapterData!.url.split('/').at(-1);
				return Array.from({ length: PAGES }, (_, i) => {
					const token = `s${starts}c${chapter}p${i + 1}`;
					tokens.set(token, `${chapter}-${i + 1}`);
					return { index: i, url: '', imageUrl: `http://engine.tsundoku.invalid/image/${token}` };
				});
			}
			default:
				return null;
		}
	};
	const engine: MangaEngine = {
		ran: [],
		hold: null,
		resolved: [],
		videos: [],
		delay: 0,
		starting: Promise.resolve(),
		host: () => Buffer.alloc(0),
		forget() {
			tokens.clear();
			starts++;
		},
		async handle(head, body) {
			const { url, headers } = decodeHead(head);
			const path = new URL(url, 'http://x').pathname;
			// The mark is the queue's to read and to take off.
			expect(headers.map(([k]) => k.toLowerCase())).not.toContain('x-tsundoku-download');
			if (path.startsWith('/image/')) {
				const page = tokens.get(path.slice('/image/'.length));
				engine.ran.push(`page ${page ?? 'forgotten'}`);
				if (engine.hold) await engine.hold;
				return page
					? encodeAnswer(200, [['content-type', 'image/png']], pictures.get(page)!)
					: encodeAnswer(404, [], Buffer.from('Image not found'));
			}
			const call =
				path === '/dalvik'
					? (JSON.parse(new TextDecoder().decode(fromBase64(body))) as Call)
					: { method: path };
			engine.ran.push(call.method);
			const said = path === '/challenges' ? { solving: {}, solved: {} } : source(call);
			return encodeAnswer(
				200,
				[['content-type', 'application/json']],
				Buffer.from(JSON.stringify(said))
			);
		}
	};
	return engine;
}

/** Holds every page of the engine's until the answer is called. */
function holding(engine: MangaEngine): () => void {
	let go = () => {};
	engine.hold = new Promise((r) => (go = r));
	return () => {
		engine.hold = null;
		go();
	};
}

/** A browser with the source installed and `titles` added: each series' address. */
async function world(
	run: (w: {
		page: Page;
		context: BrowserContext;
		engine: MangaEngine;
		series: Record<string, string>;
	}) => Promise<void>,
	{
		baseURL,
		browserName,
		name,
		titles = ['Lantern Bay']
	}: { baseURL: string | undefined; browserName: string; name: string; titles?: string[] }
): Promise<void> {
	const repo = await startRepo();
	const browser = await fetcherBrowser(baseURL, name, browserName);
	const engine = mangaEngine();
	try {
		const { page, context } = browser;
		page.setDefaultTimeout(60_000);
		await inATab(context, engine);
		await page.goto('/');
		await up(page);
		await installWebtoons(page, repo.base);
		const series: Record<string, string> = {};
		for (const title of titles) {
			await page.goto('/browse/1');
			await page.locator('a[href^="/downloads/source/"]', { hasText: title }).click();
			await page.getByRole('button', { name: /^\+ ADD/ }).click();
			await expect(page).toHaveURL(/\/series\/\d+/);
			series[title] = new URL(page.url()).pathname;
		}
		await run({ page, context, engine, series });
	} catch (e) {
		// Said here: the test is not marked failed until this has thrown.
		console.log(`${browser.report()}\nthe engine ran: ${engine.ran.slice(-40).join(', ')}`);
		throw e;
	} finally {
		await browser.close();
		repo.close();
	}
}

const open = async (page: Page, path: string) => {
	await page.goto(path);
	await up(page);
};
/** A chapter's row on the series screen. */
const row = (page: Page, n: number) =>
	page.locator('.entry', { hasText: new RegExp(`Chapter ${n}\\b`) });
/** Its file is here: nothing left to ask of it. */
const isHere = (page: Page, n: number) =>
	expect(row(page, n)).toHaveClass(/\bdl-have\b/, { timeout: 90_000 });

/** Chapters ticked in SELECT, and a cell of its bar pressed. */
async function select(page: Page, chapters: number[], cell: RegExp) {
	await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
	for (const n of chapters) await row(page, n).locator('.entry-btn').click();
	const button = page.locator('form.bulk').getByRole('button', { name: cell });
	await expect(button).toContainText(String(chapters.length));
	await button.click();
}

/** What the browser says this site keeps. */
const usage = (page: Page) =>
	page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);

/** Every file kept outside the table, by size: the browser's own list, not the app's. */
const kept = (page: Page) =>
	page.evaluate(async () => {
		const top = await navigator.storage.getDirectory();
		const dir = (await top
			.getDirectoryHandle('tsundoku-kept')
			.catch(() => null)) as unknown as AsyncIterable<[string, FileSystemFileHandle]> | null;
		const out: number[] = [];
		// One that goes while this reads them is not kept.
		if (dir)
			for await (const [, f] of dir) {
				const file = await f.getFile().catch(() => null);
				if (file) out.push(file.size);
			}
		return out;
	});

/** Forgets what reading put aside (`tsundoku-entries`), so only a kept file can answer. */
const forgetCache = (page: Page) => page.evaluate(() => caches.delete('tsundoku-entries'));

/** The app's own files are all kept: a first visit asks for them once it runs, and late. */
const keptForOffline = (page: Page) =>
	expect
		.poll(
			() =>
				page.evaluate(async () => {
					const own = (await (await fetch('/server/files.json')).json()) as string[];
					for (const name of await caches.keys()) {
						if (!name.startsWith('tsundoku-shell-')) continue;
						const there = new Set(
							(await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)
						);
						if (own.every((f) => there.has(f))) return true;
					}
					return false;
				}),
			{ timeout: 120_000 }
		)
		.toBe(true);

/** A page of a chapter, drawn: as wide as that page of that chapter is. */
const draws = (page: Page, chapter: number, n: number) =>
	expect
		.poll(
			() =>
				page
					.getByRole('img', { name: `Page ${n}`, exact: true })
					.evaluateAll(
						(all, w) => all.some((i) => (i as HTMLImageElement).naturalWidth === w),
						widthOf(chapter, n)
					),
			{ timeout: 60_000 }
		)
		.toBe(true);

test('a chapter downloads across a reload, reads with the network off, and gives its space back', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	await world(
		async ({ page, context, engine, series }) => {
			const path = series['Lantern Bay'];
			// The door, and what it says before anything is here.
			await expect(page.locator('[data-not-yet]')).toHaveCount(0);
			const before = await usage(page);

			const release = holding(engine);
			await page.getByRole('button', { name: `FIRST ${CHAPTERS}` }).click();
			await expect(row(page, 1)).toHaveClass(/dl-downloading/, { timeout: 60_000 });
			await expect(row(page, 2)).toHaveClass(/dl-queued/);

			// A reload in the middle: the queue goes on at the next visit.
			await page.reload();
			await up(page);
			release();
			await isHere(page, 1);
			await isHere(page, 2);
			await isHere(page, 3);
			// One file a chapter, whole, and nothing left half written.
			const files = await kept(page);
			expect(files).toHaveLength(CHAPTERS);
			for (const size of files) expect(size).toBeGreaterThan(CHAPTER_BYTES);
			// The browser's estimate is rounded and catches up with a write a moment
			// late (doc/DOWNLOADS.md, "A full device waits"): once in four it still
			// said 50.6 MB where 51.4 were written. What it promises is to come to it.
			await expect
				.poll(() => usage(page), { timeout: 30_000 })
				.toBeGreaterThan(before + CHAPTERS * CHAPTER_BYTES * 0.9);
			// Still this series' own chapters: no second series was made of the files.
			await open(page, '/?shelf=all');
			await expect(page.locator('.grid .tile:visible')).toHaveCount(1);

			// Offline, with the reader's own cache emptied: the kept file or nothing.
			await open(page, path);
			await isHere(page, 1);
			await keptForOffline(page);
			await forgetCache(page);
			await context.setOffline(true);
			engine.ran.length = 0;
			await row(page, 1).locator('.entry-btn').click();
			await expect(page).toHaveURL(/\/read\/\d+/);
			for (let p = 1; p <= PAGES; p++) {
				await draws(page, 1, p);
				await page.keyboard.press('PageDown');
			}
			// And on into the next one, which is here too.
			await expect(async () => {
				await page.keyboard.press('PageDown');
				const next = await page
					.getByRole('img', { name: 'Page 1', exact: true })
					.evaluateAll(
						(all, w) => all.some((i) => (i as HTMLImageElement).naturalWidth === w),
						widthOf(2, 1)
					);
				expect(next).toBe(true);
			}).toPass({ timeout: 60_000 });
			expect(engine.ran.filter((c) => c.startsWith('page'))).toEqual([]);
			await context.setOffline(false);

			// Taken back off: the space returns, and the chapter reads online again.
			await open(page, path);
			const full = await usage(page);
			await select(page, [1, 2], /^REMOVE FILE/);
			await expect(row(page, 1)).not.toHaveClass(/dl-have/);
			await expect(row(page, 1)).toHaveClass(/dl-none/);
			await expect(row(page, 3)).toHaveClass(/dl-have/);
			expect(await kept(page)).toHaveLength(1);
			await expect
				.poll(() => usage(page), { timeout: 30_000 })
				.toBeLessThan(full - 2 * CHAPTER_BYTES * 0.9);
			await page.reload();
			await up(page);
			await expect(row(page, 1)).toHaveClass(/dl-none/);
		},
		{ baseURL, browserName, name: 'downloads-walk' }
	);
});

test('a tab closed in the middle: the next one finishes it, alone or already open, once each', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	await world(
		async ({ page, context, engine, series }) => {
			const path = series['Lantern Bay'];
			// A second tab, open and not leading, when the first closes.
			const second = await context.newPage();
			second.setDefaultTimeout(60_000);
			await second.goto(path);
			await expect(second.locator('html')).toHaveAttribute('data-web-boot', 'ready', {
				timeout: 60_000
			});

			let release = holding(engine);
			await page.getByRole('button', { name: `FIRST ${CHAPTERS}` }).click();
			await expect.poll(() => engine.ran.includes('page 1-1'), { timeout: 60_000 }).toBe(true);
			await page.close();
			release();
			await isHere(second, 1);

			// Now with no other tab: the browser keeps the queue, and nothing runs.
			await expect.poll(() => engine.ran.includes('page 2-1'), { timeout: 60_000 }).toBe(true);
			release = holding(engine);
			const blank = await context.newPage();
			await second.close();
			release();
			const asked = engine.ran.length;
			await blank.waitForTimeout(8_000);
			expect(engine.ran.length - asked).toBeLessThanOrEqual(1);

			const third = await context.newPage();
			third.setDefaultTimeout(60_000);
			await open(third, path);
			for (const n of [1, 2, 3]) await isHere(third, n);
			// Nothing doubled and nothing left half written, whichever tab wrote it.
			const files = await kept(third);
			expect(files).toHaveLength(CHAPTERS);
			for (const size of files) expect(size).toBeGreaterThan(CHAPTER_BYTES);
			// Chapter 1 was begun by the first tab and fetched whole by the second, no more.
			expect(engine.ran.filter((c) => c === 'page 1-4')).toHaveLength(1);
			await open(third, '/downloads');
			await expect(third.getByText('Nothing is downloading.')).toBeVisible();
		},
		{ baseURL, browserName, name: 'downloads-closed' }
	);
});

test('no room for a second chapter: it waits, says so, and goes on when the first is removed', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	await world(
		async ({ page, context, engine, series }) => {
			const path = series['Lantern Bay'];
			await row(page, 1)
				.getByRole('button', { name: /^Download/ })
				.click();
			await isHere(page, 1);

			/**
			 * Room for half a chapter more, past the tenth kept back. Chromium's quota
			 * is made small for real. Firefox has no switch for one origin in a
			 * running browser, so there the server worker's `estimate` is stood in,
			 * as it would answer at the start of each visit, and no write is really
			 * refused.
			 */
			let halfMore = async () => {};
			const row2 = row(page, 2).getByRole('button', { name: /^Download/ });
			if (browserName === 'chromium') {
				const cdp = await context.newCDPSession(page);
				const origin = new URL(page.url()).origin;
				const quota = (quotaSize: number) =>
					cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
				// The quota goes while a page is on its way, so the write itself is refused.
				// Chromium counts the room it set aside for an open file until it is closed,
				// so what is used is asked of a visit that has only just begun.
				await open(page, path);
				const one = await usage(page);
				const release = holding(engine);
				await row2.click();
				await expect.poll(() => engine.ran.includes('page 2-1'), { timeout: 60_000 }).toBe(true);
				await quota(one);
				release();
				await expect(row(page, 2)).toHaveClass(/dl-queued/, { timeout: 60_000 });
				// What was written of it went, and the library still answers.
				await expect.poll(() => kept(page), { timeout: 30_000 }).toHaveLength(1);
				halfMore = async () => {
					await quota(Math.round(((await usage(page)) + CHAPTER_BYTES / 2) / 0.9));
				};
			} else {
				await context.addInitScript((room) => {
					const Real = window.Worker;
					window.Worker = new Proxy(Real, {
						construct(real, [at, options]) {
							if (!String(at).endsWith('/server/worker.js'))
								return Reflect.construct(real, [at, options]);
							// Its own script, run once the question is stood in. Its address is
							// then a blob's, so what it asks of this origin is given the origin.
							const script = `
								const ask = navigator.storage.estimate.bind(navigator.storage);
								let quota = 0;
								navigator.storage.estimate = async () => {
									const { usage } = await ask();
									quota ||= Math.round((usage + ${room}) / 0.9);
									return { usage, quota };
								};
								const get = fetch.bind(globalThis);
								globalThis.fetch = (what, init) =>
									get(typeof what === 'string' && what.startsWith('/') ? '${location.origin}' + what : what, init);
								await import('${location.origin}/server/worker.js');`;
							const blob = new Blob([script], { type: 'text/javascript' });
							return Reflect.construct(real, [URL.createObjectURL(blob), options]);
						}
					});
				}, CHAPTER_BYTES / 2);
				await open(page, path);
				await row2.click();
			}
			await expect(row(page, 2)).toHaveClass(/dl-queued/, { timeout: 60_000 });
			await row(page, 3)
				.getByRole('button', { name: /^Download/ })
				.click();
			await expect(row(page, 3)).toHaveClass(/dl-queued/);

			await open(page, '/downloads');
			const band = page.getByRole('status').filter({ hasText: 'NO ROOM LEFT' });
			await expect(band).toContainText('NO ROOM LEFT · 2 WAIT', { timeout: 60_000 });
			await expect(band).toContainText(/ABOUT .+ USED · .+ LEFT/);
			// A visit may try once, and be refused by the browser itself. Then it waits:
			// no chapter failed, and the source is asked nothing more.
			await page.waitForTimeout(12_000);
			const asked = engine.ran.length;
			await page.waitForTimeout(10_000);
			expect(engine.ran.slice(asked).filter((c) => /^page|getPageList/.test(c))).toEqual([]);
			await expect(page.getByText(/FAILED/)).toHaveCount(0);
			await expect(band).toBeVisible();

			// The first gives its space back, and the second goes on by itself.
			await open(page, path);
			await halfMore();
			await select(page, [1], /^REMOVE FILE/);
			await isHere(page, 2);
			await expect(row(page, 3)).toHaveClass(/dl-queued/);
			expect(await kept(page)).toHaveLength(1);
		},
		{ baseURL, browserName, name: 'downloads-full' }
	);
});

test('a hidden series downloads, and with reveal off nothing says so', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	await world(
		async ({ page, engine, series }) => {
			const release = holding(engine);
			await page.getByRole('button', { name: `FIRST ${CHAPTERS}` }).click();
			await expect(row(page, 1)).toHaveClass(/dl-downloading/, { timeout: 60_000 });
			const hidden = await page.evaluate(async (id) => {
				const body = new FormData();
				body.set('id', id);
				const r = await fetch('/?/hide', {
					method: 'POST',
					headers: { 'x-sveltekit-action': 'true' },
					body
				});
				return r.text();
			}, series['Lantern Bay'].split('/')[2]);
			expect(hidden).toContain('success');
			await open(page, '/downloads');
			await expect(page.getByText('Nothing is downloading.')).toBeVisible();
			await expect(page.locator('body')).not.toContainText('Lantern Bay');
			await expect(page.locator('body')).not.toContainText(/DOWNLOADING ·|\d QUEUED|NO ROOM/);
			// The space is the whole site's, and names nothing.
			await expect(page.locator('.recent-row')).toContainText(/ABOUT .+ USED · .+ LEFT/);
			release();
			await expect.poll(() => kept(page), { timeout: 90_000 }).toHaveLength(CHAPTERS);
			await expect(page.locator('.recent-row')).toContainText('0 DOWNLOADED IN 24 H');
		},
		{ baseURL, browserName, name: 'downloads-hidden' }
	);
});

test('a page turned to goes before the chapter being downloaded', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(420_000);
	await world(
		async ({ page, engine, series }) => {
			// Moths is read online while all of Lantern Bay is queued.
			await open(page, series['Paper Moths']);
			await row(page, 1).locator('.entry-btn').click();
			await expect(page).toHaveURL(/\/read\/\d+/);
			await draws(page, 1, 1);
			const release = holding(engine);
			const queued = await page.evaluate(
				(at) =>
					fetch(`${at}?/download`, {
						method: 'POST',
						headers: {
							'content-type': 'application/x-www-form-urlencoded',
							'x-sveltekit-action': 'true'
						},
						body: 'which=all'
					}).then((r) => r.json()),
				series['Lantern Bay']
			);
			expect(queued.type).toBe('success');
			await expect
				.poll(() => engine.ran.filter((c) => c === 'page 1-1').length, { timeout: 60_000 })
				.toBeGreaterThan(1);
			// A download's page is in the engine. The reader asks for a far page: it is next.
			const at = engine.ran.length;
			await page.evaluate((entry) => {
				void fetch(`/api/entries/${entry}/pages/3`);
			}, new URL(page.url()).pathname.split('/')[2]);
			await page.waitForTimeout(1_000);
			release();
			await expect.poll(() => engine.ran.length, { timeout: 30_000 }).toBeGreaterThan(at + 1);
			expect(engine.ran[at]).toBe('page 1-4');
		},
		{
			baseURL,
			browserName,
			name: 'downloads-turn',
			titles: ['Lantern Bay', 'Paper Moths']
		}
	);
});

test('through the real engine: a chapter’s pages come from the jar and are kept', async ({
	baseURL,
	browserName
}) => {
	test.skip(
		process.env.TSUNDOKU_ENGINE_JAR === undefined,
		'needs the engine: build the web edition with TSUNDOKU_ENGINE_JAR (doc/TESTING.md, "The web edition")'
	);
	test.setTimeout(900_000);
	const repo = await startRepo();
	const site = await fakeWebtoons();
	const browser = await fetcherBrowser(baseURL, 'downloads-jar', browserName, site);
	try {
		const { page } = browser;
		page.setDefaultTimeout(180_000);
		await readyWithJar(page);
		await installWebtoons(page, repo.base);
		await page.goto('/browse');
		await page
			.getByRole('link', { name: /Webtoons\.com/ })
			.first()
			.click();
		await page
			.locator('a[href^="/downloads/source/"]', { hasText: 'Fake Strip One' })
			.click({ timeout: 180_000 });
		// ADD AND DOWNLOAD, from the preview.
		await page.getByRole('button', { name: 'FIRST 3', exact: true }).click({ timeout: 180_000 });
		await page.getByRole('button', { name: 'ADD AND DOWNLOAD' }).click();
		await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 180_000 });
		const first = page.locator('.entry', { hasText: /Chapter 1\b/ });
		await expect(first).toHaveClass(/dl-have/, { timeout: 300_000 });
		expect(site.asked.some((a) => a.endsWith('/page-1-1.png'))).toBe(true);
		const had = site.asked.length;
		await forgetCache(page);
		await first.locator('.entry-btn').click();
		const image = page.getByRole('img', { name: 'Page 1', exact: true }).first();
		await expect
			.poll(() => image.evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 60_000 })
			.toBe(400);
		expect(site.asked.slice(had).filter((a) => /page-1-/.test(a))).toEqual([]);
	} catch (e) {
		console.log(browser.report());
		throw e;
	} finally {
		await browser.close();
		repo.close();
		site.close();
	}
});
