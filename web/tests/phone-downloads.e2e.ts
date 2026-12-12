/**
 * Chapters THIS PHONE downloads for itself (doc/OFFLINE.md, "Downloaded on this
 * phone"): asked for in LOCAL's library, fetched and kept by the app, which goes
 * on with LOCAL closed, and read by LOCAL with no network.
 *
 * LOCAL is the web edition inside the phone app, made here as
 * local-start.e2e.ts makes it: the app's `tsundokuNative` stands in the page,
 * answered from Node, so what the app keeps outlives the page as the real one's
 * process does. It differs from the real app (PhoneKeeper.kt, KeepQueue.kt) in
 * that a chapter is copied when a case says so, with no foreign service, no
 * network rules and no retries of its own; its files are in memory; and its
 * engine runs no extension. Like the real one it asks the engine for a
 * chapter's pages itself, with the very call LOCAL handed over, answers `queue`
 * with what it was never told, and says its own PAUSE and LIMIT.
 *
 * Chromium only: the app's WebView is one.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { zip } from '../../src/lib/server/zip-write';
import { decodeAnswer, decodeHead, encodeAnswer, fromBase64, toBase64 } from '../engine-frame.js';
import { installWebtoons, startRepo } from './extension';

test.skip(({ browserName }) => browserName !== 'chromium', "the phone app's WebView is a Chromium");
test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

const PAGES = 3;
const CHAPTERS = 3;
const widthOf = (chapter: number, page: number) => 400 + chapter * 10 + page;
const pictures = new Map<string, Buffer>();
test.beforeAll(async () => {
	for (let c = 1; c <= CHAPTERS; c++)
		for (let p = 1; p <= PAGES; p++) {
			const [width, height] = [widthOf(c, p), 600];
			pictures.set(
				`${c}-${p}`,
				await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
					.png({ compressionLevel: 0 })
					.toBuffer()
			);
		}
});

type Call = { method: string; mangaData?: { url: string }; chapterData?: { url: string } };
type Item = {
	id: number;
	path: string;
	head: string;
	body: string;
	info: string;
	stamp: string;
	tries: number;
};

/** The app's process: its engine, its queue and its files. */
function theApp() {
	const answerOf = (call: Call): unknown => {
		const url = call.mangaData?.url ?? '/lantern';
		return {
			extensionInfo: {
				name: 'Webtoons.com',
				versionName: '1.6.2',
				sources: [{ id: '1', name: 'Webtoons.com', lang: 'en', baseUrl: 'https://example.org' }]
			},
			supportLatestManga: false,
			filterSchemaManga: [],
			preferencesManga: [],
			getPopularManga: {
				mangas: [{ url: '/lantern', title: 'Lantern Bay', status: 1 }],
				hasNextPage: false
			},
			getDetailsManga: { url, title: 'Lantern Bay', status: 1 },
			getChapterList: Array.from({ length: CHAPTERS }, (_, i) => ({
				url: `${url}/${CHAPTERS - i}`,
				name: `Chapter ${CHAPTERS - i}`,
				chapter_number: CHAPTERS - i
			})),
			getPageList: Array.from({ length: PAGES }, (_, i) => ({
				index: i,
				url: '',
				imageUrl: `http://engine.tsundoku.invalid/image/${call.chapterData?.url.split('/').at(-1)}-${i + 1}`
			}))
		}[call.method];
	};
	const app = {
		files: new Map<string, Buffer>(),
		queue: [] as Item[],
		paused: false,
		waiting: null as string | null,
		/** The phone has no network: neither the engine nor the app's client gets anywhere. */
		offline: false,
		/** What the engine ran, and what the page asked of the app. */
		ran: [] as string[],
		asked: [] as string[],
		engine(head: string, body: string): string {
			const path = new URL(decodeHead(head).url, 'http://x').pathname;
			const json = (said: unknown) =>
				encodeAnswer(
					200,
					[['content-type', 'application/json']],
					Buffer.from(JSON.stringify(said ?? null))
				);
			if (path === '/challenges') return json({ solving: {}, solved: {} });
			if (path.startsWith('/image/')) {
				const page = path.slice('/image/'.length);
				app.ran.push(`page ${page}`);
				if (app.offline) return 'ERR no network';
				return encodeAnswer(200, [['content-type', 'image/png']], pictures.get(page)!);
			}
			if (path !== '/dalvik') return json(null);
			const call = JSON.parse(new TextDecoder().decode(fromBase64(body))) as Call;
			app.ran.push(call.method);
			return app.offline ? encodeAnswer(500, [], Buffer.from('no network')) : json(answerOf(call));
		},
		/** The first chapter in line, copied whole: KeepQueue's `fetched`. */
		copy(): void {
			if (app.paused || app.waiting) return;
			const item = app.queue[0];
			const listed = decodeAnswer(app.engine(item.head, item.body));
			if ('error' in listed) throw new Error(listed.error);
			const pages = JSON.parse(new TextDecoder().decode(listed.body)) as { imageUrl: string }[];
			const members = pages.map((p, i) => {
				const got = decodeAnswer(app.engine(`GET\n${p.imageUrl}\n`, ''));
				if ('error' in got) throw new Error(got.error);
				return { name: `${String(i + 1).padStart(3, '0')}.png`, data: Buffer.from(got.body) };
			});
			app.files.set(
				item.path,
				zip([...members, { name: 'ComicInfo.xml', data: item.info, deflate: true }])
			);
			app.queue = app.queue.filter((i) => i !== item);
		},
		async answer(op: string, args: string[]): Promise<string> {
			if (op === 'engine') return app.engine(args[0], args[1] ?? '');
			if (op === 'fetch') {
				if (app.offline) return 'ERR no network';
				const { method, url, headers } = decodeHead(args[0]);
				try {
					const res = await fetch(url, {
						method,
						headers,
						body: args[1] ? Buffer.from(args[1], 'base64') : undefined
					});
					return encodeAnswer(
						res.status,
						[...res.headers],
						new Uint8Array(await res.arrayBuffer())
					);
				} catch (e) {
					return `ERR ${(e as Error).message}`;
				}
			}
			app.asked.push(op);
			switch (op) {
				case 'files':
					return JSON.stringify(
						[...app.files].map(([path, b]) => ({ path, size: b.length, at: 1 }))
					);
				case 'file-read': {
					const file = app.files.get(args[0]);
					return file ? toBase64(file.subarray(Number(args[1]), Number(args[2]))) : 'ERR gone';
				}
				case 'file-remove':
					return app.files.delete(args[0]) ? '1' : 'ERR not removed';
				case 'queue-control':
					if (args[0] === 'pause' || args[0] === 'resume') app.paused = args[0] === 'pause';
					return '{}';
				case 'queue': {
					const { order, add } = JSON.parse(args[0]) as { order: number[]; add: Item[] };
					for (const a of add)
						if (!app.queue.some((i) => i.id === a.id)) app.queue.push({ ...a, tries: 0 });
					app.queue = order.flatMap((id) => app.queue.find((i) => i.id === id) ?? []);
					const kept = [...app.files.values()].reduce((n, b) => n + b.length, 0);
					return JSON.stringify({
						items: app.queue.map((i) => ({
							id: i.id,
							s: 'waiting',
							tries: i.tries,
							nextAt: 0,
							reason: null,
							done: 0,
							pages: 0,
							stamp: i.stamp
						})),
						paused: app.paused,
						waiting: app.paused ? 'paused' : app.waiting,
						limit: 4_000_000_000,
						reserve: 2_000_000_000,
						free: 41_000_000_000,
						kept,
						unknown: order.filter((id) => !app.queue.some((i) => i.id === id))
					});
				}
				default:
					return '';
			}
		}
	};
	return app;
}
type App = ReturnType<typeof theApp>;

/** LOCAL's page, its app `app`. */
async function inTheApp(context: BrowserContext, app: App) {
	await context.exposeBinding('__appAnswer', (_s, op: string, args: string[]) =>
		app.answer(op, args)
	);
	await context.addInitScript(() => {
		const w = window as unknown as Record<string, unknown> & {
			__appAnswer: (op: string, args: string[]) => Promise<string>;
		};
		const SEP = '\u0001';
		const port = {
			onmessage: null as ((e: { data: string }) => void) | null,
			postMessage(text: string) {
				const [id, op, ...args] = text.split(SEP);
				void w.__appAnswer(op, args).then((a) => port.onmessage?.({ data: id + SEP + a }));
			}
		};
		w.tsundokuNative = port;
		const here = { origin: location.origin, name: '', tvName: '', shown: '', opened: 1 };
		w.TsundokuTV = {
			servers: (which?: string) =>
				JSON.stringify(
					which === 'local'
						? [{ ...here, inUse: true, local: true, series: 0, bytes: 0, free: 41_000_000_000 }]
						: []
				),
			welcome: () => undefined,
			open: () => undefined,
			holds: () => undefined,
			named: () => undefined
		};
	});
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}
const row = (page: Page, n: number) =>
	page.locator('.entry', { hasText: new RegExp(`Chapter ${n}\\b`) });
const isHere = (page: Page, n: number) =>
	expect(row(page, n)).toHaveClass(/\bdl-have\b/, { timeout: 60_000 });

/** Every chapter asked for, by each row's own ↓: on a phone the DOWNLOAD row is folded away. */
async function press(page: Page) {
	for (let n = 1; n <= CHAPTERS; n++) {
		await page.getByRole('button', { name: `Download Chapter ${n}` }).click();
		await expect(row(page, n)).toHaveClass(/dl-(queued|downloading)/);
	}
}

/** A library with the source and its series in it: the series' address. */
async function library(page: Page): Promise<string> {
	const repo = await startRepo();
	page.setDefaultTimeout(60_000);
	try {
		await open(page, '/');
		await installWebtoons(page, repo.base);
		await open(page, '/browse/1');
		await page.locator('a[href^="/downloads/source/"]', { hasText: 'Lantern Bay' }).click();
		await page.getByRole('button', { name: /^\+ ADD/ }).click({ timeout: 60_000 });
		await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
		return new URL(page.url()).pathname;
	} finally {
		repo.close();
	}
}

test('the app fetches them, with LOCAL closed too, and LOCAL reads them with no network', async ({
	context,
	page
}) => {
	test.setTimeout(300_000);
	const app = theApp();
	await inTheApp(context, app);
	const series = await library(page);
	await expect(page.locator('[data-not-yet]')).toHaveCount(0);

	await press(page);
	await expect.poll(() => app.queue.length, { timeout: 60_000 }).toBe(CHAPTERS);
	expect(app.queue.map((i) => i.path)).toEqual(
		[1, 2, 3].map((n) =>
			expect.stringMatching(new RegExp(`^Webtoons.com \\(EN\\)/Lantern Bay/.*${n}.*\\.cbz$`))
		)
	);
	// The page fetched nothing itself: it handed over the call.
	expect(app.ran.filter((c) => /page|getPageList/.test(c))).toEqual([]);
	app.copy();
	await isHere(page, 1);

	// LOCAL closed, and the app goes on.
	await page.close();
	app.copy();
	expect(app.files.size).toBe(2);
	const back = await context.newPage();
	await open(back, series);
	await isHere(back, 2);
	await expect(row(back, 3)).toHaveClass(/dl-queued/);
	// Its own chapters still, not a second series made of the files.
	await open(back, '/?shelf=all');
	await expect(back.locator('.grid .tile:visible')).toHaveCount(1);

	// No network anywhere, and nothing the reader put aside: the files, or nothing.
	await open(back, series);
	await back.evaluate(() => caches.delete('tsundoku-entries'));
	app.offline = true;
	await context.setOffline(true);
	app.ran.length = 0;
	app.asked.length = 0;
	await row(back, 1).locator('.entry-btn').click();
	await expect(back).toHaveURL(/\/read\/\d+/);
	for (let p = 1; p <= PAGES; p++) {
		await expect
			.poll(
				() =>
					back
						.getByRole('img', { name: `Page ${p}`, exact: true })
						.evaluateAll(
							(all, w) => all.some((i) => (i as HTMLImageElement).naturalWidth === w),
							widthOf(1, p)
						),
				{ timeout: 60_000 }
			)
			.toBe(true);
		await back.keyboard.press('PageDown');
	}
	expect(app.ran.filter((c) => c.startsWith('page'))).toEqual([]);
	expect(app.asked).toContain('file-read');

	// The app opened straight on a chapter: its pages wait for the app's list,
	// rather than reading NOT DOWNLOADED until it has come.
	const real = app.answer;
	app.answer = async (op, args) => {
		if (op === 'files') await new Promise((r) => setTimeout(r, 1_500));
		return real.call(app, op, args);
	};
	await back.reload();
	await expect(back.getByRole('img', { name: /^Page \d$/ }).first()).toBeVisible({
		timeout: 60_000
	});
	await expect(back.getByText('IS NOT DOWNLOADED')).toHaveCount(0);
});

test('DOWNLOADS says what the app says, and REMOVE FILE is the app’s to do', async ({
	context,
	page
}) => {
	test.setTimeout(300_000);
	const app = theApp();
	await inTheApp(context, app);
	const series = await library(page);
	await press(page);
	await expect.poll(() => app.queue.length, { timeout: 60_000 }).toBe(CHAPTERS);
	app.copy();
	await isHere(page, 1);

	// The LIMIT, in the app's own words for it; then room again.
	app.waiting = 'limit';
	await open(page, '/downloads');
	const band = page.getByRole('status');
	await expect(band.filter({ hasText: 'REACHED' })).toContainText('4.0 GB REACHED · 2 WAIT', {
		timeout: 60_000
	});
	await expect(band.filter({ hasText: 'REACHED' })).toContainText(/ABOUT .+ USED · 4\.0 GB LEFT/);
	app.waiting = null;
	await expect(band.filter({ hasText: 'REACHED' })).toHaveCount(0, { timeout: 60_000 });

	// PAUSE pressed on the notification is PAUSED here, and RESUME here is the app's.
	app.paused = true;
	await expect(band.filter({ hasText: 'PAUSED' })).toContainText('2 QUEUED', { timeout: 60_000 });
	await page.getByRole('button', { name: 'RESUME' }).click();
	await expect.poll(() => app.paused).toBe(false);
	await expect(page.getByRole('button', { name: 'PAUSE' })).toBeVisible();

	// CANCEL: the app has none of it.
	await page.getByRole('link', { name: 'MORE ↓' }).click();
	await page.getByRole('button', { name: 'CANCEL 2' }).click();
	await expect.poll(() => app.queue.length).toBe(0);

	// SELECT › REMOVE FILE.
	await open(page, series);
	await isHere(page, 1);
	await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
	await row(page, 1).locator('.entry-btn').click();
	await page
		.locator('form.bulk')
		.getByRole('button', { name: /^REMOVE FILE/ })
		.click();
	await expect(row(page, 1)).toHaveClass(/dl-none/, { timeout: 30_000 });
	expect(app.files.size).toBe(0);
	// And after a start it is still gone.
	await open(page, series);
	await expect(row(page, 1)).toHaveClass(/dl-none/);
});

test('an app that doesn’t say what it keeps marks nothing gone', async ({ context, page }) => {
	test.setTimeout(300_000);
	const app = theApp();
	await inTheApp(context, app);
	const series = await library(page);
	await press(page);
	await expect.poll(() => app.queue.length, { timeout: 60_000 }).toBe(CHAPTERS);
	app.copy();
	await isHere(page, 1);

	const real = app.answer;
	let silent = true;
	app.answer = async (op, args) =>
		op === 'files' && silent ? 'ERR IOException' : real.call(app, op, args);
	await open(page, series);
	await page.waitForTimeout(5_000);
	await expect(row(page, 1)).toHaveClass(/dl-have/);
	// It answers at last, and the queue goes on.
	silent = false;
	app.copy();
	await isHere(page, 2);
});
