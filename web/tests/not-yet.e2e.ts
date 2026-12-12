/**
 * What the web edition can't do, said as a fact with a link to the app that
 * can (doc/WEB-EDITION.md, "The thin path"; handoff `web-edition-states`,
 * NotYetDownload and PhoneNotYet). A case per kind, so a kind that starts
 * working takes its own case with it:
 *
 * - a novel source, whose LNReader plugin runs in a child process: its install
 *   cell, an installed plugin's row, its page, its preview;
 * - an anime episode, where the player would be;
 * - downloading, at every door that would queue;
 * - and an EPUB of the reader's own, which is read: no state, its text.
 *
 * The engine is a stand-in: the tab's `new Worker('/engine-worker.js')` is
 * answered here, with answers in the shapes tests/browse-setup.ts gives, so
 * no jar and no network is needed. It differs from the real one in that it is
 * ready at once, keeps no extension and runs none. The fetcher is the real
 * development build (`yarn run build:fetcher --dev`). Titles are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { decodeHead, encodeAnswer, fromBase64 } from '../engine-frame.js';
import { sampleEpub } from '../../src/lib/server/pages/sample-epub';
import {
	KEIYOUSHI,
	extensionRow,
	fetcherBrowser,
	installWebtoons,
	startRepo,
	type FakeSite
} from './extension';

// Each worker's own, so one worker's clean-up never takes another's files. Made
// again for each case: the clean-up runs after every case a worker is given.
const scratch = join(process.cwd(), 'temp', `web-not-yet-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SELF_HOSTED = 'https://tsundoku.masshiro.pro';

/** The app up and running its own script. */
async function booted(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await booted(page);
}

/** One not-yet row, its words and its link. */
async function says(page: Page, label: string, line: string) {
	const row = page.locator(`[data-not-yet="${label}"]:visible`);
	await expect(row).toHaveCount(1, { timeout: 60_000 });
	await expect(row).toContainText(line);
	await expect(row.getByRole('link')).toHaveAttribute('href', SELF_HOSTED);
}

/** What the app prints when one of Node's own calls is reached in a tab. */
const STUB = /IS NOT IN THE WEB EDITION|FAILED TO LOAD|CHILD_PROCESS/i;

type Call = { method: string; mangaData?: { url: string } };

/** Every picture the stand-in engine serves: a page, so a chapter read online ends. */
const PNG = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#777' } })
	.png()
	.toBuffer();

/** The engine's worker, answered by `answer`; the calls it was sent, by method. */
async function standInEngine(
	context: BrowserContext,
	answer: (method: string, mangaUrl: string) => unknown
): Promise<string[]> {
	const asked: string[] = [];
	await context.exposeBinding('__standInEngine', (_source, head: string, body: string) => {
		const path = new URL(decodeHead(head).url, 'http://x').pathname;
		if (path.startsWith('/image/')) return encodeAnswer(200, [['content-type', 'image/png']], PNG);
		const call =
			path === '/dalvik'
				? (JSON.parse(new TextDecoder().decode(fromBase64(body))) as Call)
				: { method: path };
		const { method } = call;
		asked.push(method);
		const said =
			path === '/challenges'
				? { solving: {}, solved: {} }
				: answer(method, call.mangaData?.url ?? '');
		return encodeAnswer(
			200,
			[['content-type', 'application/json']],
			new TextEncoder().encode(JSON.stringify(said ?? null))
		);
	});
	await context.addInitScript(() => {
		const ask = (head: string, body: string) =>
			(
				window as unknown as { __standInEngine: (h: string, b: string) => Promise<string> }
			).__standInEngine(head, body);
		const RealWorker = window.Worker;
		class EngineWorker {
			onmessage: ((e: { data: unknown }) => void) | null = null;
			terminate() {}
			postMessage(message: { type?: string }, [port]: MessagePort[] = []) {
				if (message.type !== 'engine-start') return;
				port.onmessage = async ({ data }) =>
					port.postMessage({ id: data.id, answer: await ask(data.head, data.body ?? '') });
				for (const said of [{ state: 'starting', step: 'runtime' }, { state: 'ready' }])
					queueMicrotask(() => this.onmessage?.({ data: { type: 'engine-state', ...said } }));
			}
		}
		window.Worker = new Proxy(RealWorker, {
			construct: (real, args) =>
				String(args[0]).endsWith('/engine-worker.js')
					? new EngineWorker()
					: Reflect.construct(real, args)
		});
		// The tab starts an engine only where the build has its jar.
		const realFetch = window.fetch.bind(window);
		window.fetch = (input, init) =>
			input === '/engine/engine-browser.jar'
				? Promise.resolve(
						new Response('x', {
							status: 206,
							headers: { 'content-type': 'application/java-archive' }
						})
					)
				: realFetch(input, init);
	});
	return asked;
}

const engineUp = (page: Page) =>
	expect(page.locator('html')).toHaveAttribute('data-web-engine', 'ready', { timeout: 60_000 });

async function listening(server: ReturnType<typeof createServer>): Promise<number> {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return (server.address() as AddressInfo).port;
}

// ---- novels -----------------------------------------------------------------

/**
 * An LNReader repository of one plugin. LNReader's are served over https
 * only, so Firefox reaches a server with a certificate made for this run, and
 * Chromium the same answers through Playwright's routing.
 */
async function novelRepo(): Promise<FakeSite & { address: string }> {
	const dir = mkdtempSync(join(scratch, 'tls-'));
	const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
	const subject = ['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'];
	execFileSync(
		'openssl',
		`req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ${key} -out ${cert}`
			.split(' ')
			.concat(subject),
		{ stdio: 'ignore' }
	);
	let base = '';
	const answer = (path: string) =>
		path === '/plugins.min.json'
			? JSON.stringify([
					{
						id: 'lanternnovels',
						name: 'Lantern Novels',
						site: 'https://example.org/',
						lang: 'English',
						version: '1.0.0',
						url: `${base}/lanternnovels.js`,
						iconUrl: ''
					}
				])
			: path === '/lanternnovels.js'
				? 'exports.default = { id: "lanternnovels", name: "Lantern Novels", version: "1.0.0" };'
				: null;
	const server = createHttpsServer(
		{ key: readFileSync(key), cert: readFileSync(cert) },
		(req: IncomingMessage, res: ServerResponse) => {
			const body = answer(req.url ?? '/');
			res.writeHead(body === null ? 404 : 200, { 'content-type': 'text/plain' }).end(body ?? '');
		}
	);
	base = `https://127.0.0.1:${await listening(server)}`;
	return {
		address: `${base}/plugins.min.json`,
		asked: [],
		firefoxPrefs: {},
		route: (context) =>
			context.route(`${base}/**`, (route) => {
				const body = answer(new URL(route.request().url()).pathname);
				return route.fulfill({ status: body === null ? 404 : 200, body: body ?? '' });
			}),
		close: () => void server.close()
	};
}

test('a novel source: its install cell, its row, its page and its preview say where novels are read', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const repo = await novelRepo();
	const browser = await fetcherBrowser(baseURL, 'not-yet-novel', browserName, repo);
	try {
		const { page } = browser;
		await open(page, '/');
		// Asked again if the tab missed the fetcher's hello: Firefox's temporary
		// add-on can be late to a page that loads beside others, and the app
		// remembers it as missing until the next load.
		await expect(async () => {
			await open(page, `/browse/extensions?tab=repos&add=${encodeURIComponent(repo.address)}`);
			await expect(page.locator('.found')).toContainText('1 NOVEL PLUGIN', { timeout: 15_000 });
		}).toPass({ timeout: 150_000 });
		await page.getByRole('button', { name: /^ADD / }).click();
		await expect(extensionRow(page, '127.0.0.1')).toBeVisible();

		// The door: no INSTALL, which would keep a plugin that can't load.
		await open(page, '/browse/extensions?tab=available&kind=novels');
		const listed = extensionRow(page, 'Lantern Novels');
		await expect(listed).toBeVisible();
		await says(page, 'novels', 'READING NOVELS FROM A SOURCE');
		await expect(page.getByRole('button', { name: 'INSTALL' })).toHaveCount(0);
		await expect(listed.getByRole('link')).toHaveAttribute('href', SELF_HOSTED);

		// A library an earlier build installed one in: the action that build's
		// button posted, which is still there.
		const posted = await page.evaluate(() =>
			fetch('/browse/extensions?/install', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'x-sveltekit-action': 'true'
				},
				body: 'pkg=ln%3Alanternnovels'
			}).then((r) => r.json())
		);
		expect(posted.type).toBe('success');
		await open(page, '/browse/extensions');
		const row = extensionRow(page, 'Lantern Novels');
		await expect(row).toContainText('READ IN THE SELF-HOSTED APP');
		await expect(row).not.toContainText(STUB);
		await expect(page.getByText('NEEDS A HAND')).toHaveCount(0);
		await expect(row.getByRole('button', { name: 'TRY AGAIN' })).toHaveCount(0);
		await expect(row.getByRole('link', { name: 'REMOVE…' })).toBeVisible();

		await open(page, '/browse/ln:lanternnovels');
		await says(page, 'novels', 'READING NOVELS FROM A SOURCE');
		await expect(page.locator('.screen')).not.toContainText(STUB);
		await expect(page.locator('.screen')).not.toContainText('EXTENSIONS');

		const novel = Buffer.from('/novel/paper-comet').toString('base64url');
		await open(page, `/downloads/source/ln:lanternnovels~${novel}`);
		await says(page, 'novels', 'READING NOVELS FROM A SOURCE');
		await expect(page.locator('.preview')).not.toContainText('DID NOT ANSWER');
		// Nothing was asked: a failure nobody waits for ends a start under way.
		expect(browser.report()).not.toMatch(/pageerror|No installed plugin/);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		repo.close();
	}
});

// ---- anime ------------------------------------------------------------------

const ANIME_PKG = 'eu.kanade.tachiyomi.animeextension.en.lanternshows';
const ANIME_SOURCE = {
	id: '77',
	name: 'Lantern Shows',
	lang: 'en',
	baseUrl: 'https://example.org'
};

/** An Aniyomi repository of one extension: its package name is what makes it anime. */
async function animeRepo() {
	const files: Record<string, string | Buffer> = {
		'/repo.json': JSON.stringify({
			meta: { name: 'Anime Repo', signingKeyFingerprint: KEIYOUSHI }
		}),
		'/index.min.json': JSON.stringify([
			{
				name: ANIME_SOURCE.name,
				pkg: ANIME_PKG,
				apk: 'shows.apk',
				lang: 'en',
				code: 2,
				version: '14.2',
				nsfw: 0,
				sources: [ANIME_SOURCE]
			}
		]),
		// Any APK the repository's key signed: the stand-in engine never reads it.
		'/apk/shows.apk': readFileSync('tests/fixtures/apk/tachiyomi-all.webtoons-v1.6.2.apk')
	};
	const server = createServer((req, res) => {
		const file = files[new URL(req.url ?? '/', 'http://x').pathname];
		res.writeHead(file ? 200 : 404).end(file ?? '');
	});
	return {
		address: `http://127.0.0.1:${await listening(server)}/index.min.json`,
		close: () => void server.close()
	};
}

const animeAnswers = (method: string): unknown =>
	({
		extensionInfo: { name: ANIME_SOURCE.name, versionName: '14.2', sources: [ANIME_SOURCE] },
		supportLatestAnime: false,
		filterSchemaAnime: [],
		preferencesAnime: [],
		getPopularAnime: {
			animes: [{ url: '/show/comet', title: 'Paper Comet', status: 2 }],
			hasNextPage: false
		},
		getDetailsAnime: { url: '/show/comet', title: 'Paper Comet', genre: 'Fantasy', status: 2 },
		getEpisodeList: [
			{ url: '/ep/2', name: 'Episode 2', episode_number: 2 },
			{ url: '/ep/1', name: 'Episode 1', episode_number: 1 }
		],
		getVideoList: []
	})[method];

test('an anime source still browses; its episode says where it plays, and its source is asked for no video', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const repo = await animeRepo();
	const browser = await fetcherBrowser(baseURL, 'not-yet-anime', browserName);
	try {
		const { page, context } = browser;
		const asked = await standInEngine(context, animeAnswers);
		await open(page, '/');
		await engineUp(page);
		await open(page, `/browse/extensions?tab=repos&add=${encodeURIComponent(repo.address)}`);
		await page.getByRole('button', { name: 'ADD Anime Repo' }).click({ timeout: 60_000 });
		await expect(extensionRow(page, 'Anime Repo')).toBeVisible();
		await open(page, '/browse/extensions?tab=available&kind=anime');
		const row = extensionRow(page, ANIME_SOURCE.name);
		await row.getByRole('button', { name: 'INSTALL' }).click();
		await expect(row).toContainText('INSTALLED ✓', { timeout: 60_000 });

		// The source: the row, over a list that is still drawn.
		await open(page, `/browse/${ANIME_SOURCE.id}`);
		await says(page, 'anime', 'WATCHING EPISODES');
		const tile = page.locator('a[href^="/downloads/source/"]', { hasText: 'Paper Comet' });
		await expect(tile).toBeVisible({ timeout: 60_000 });

		await tile.click();
		await expect(page.getByRole('heading', { name: 'Paper Comet' })).toBeVisible();
		await says(page, 'anime', 'WATCHING EPISODES');
		await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');

		// The episode: the row in the player's place, and no server asked for.
		await page.locator('.cta-go .cta').click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 60_000 });
		await says(page, 'anime', 'WATCHING EPISODES');
		await expect(page.getByRole('heading', { name: 'Paper Comet' })).toBeVisible();
		await expect(page.locator('video')).toHaveCount(0);
		// A whole load of the same address draws the same, and the link back is there.
		await page.reload();
		await booted(page);
		await says(page, 'anime', 'WATCHING EPISODES');
		expect(asked).toContain('getEpisodeList');
		expect(asked).not.toContain('getVideoList');
		await page.locator('a.back').click();
		await expect(page).not.toHaveURL(/\/read\//);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		repo.close();
	}
});

// ---- downloading ------------------------------------------------------------

const mangaAnswers = (method: string, url: string): unknown =>
	({
		extensionInfo: {
			name: 'Webtoons.com',
			versionName: '1.6.2',
			sources: [{ id: '1', name: 'Webtoons.com', lang: 'en', baseUrl: 'https://example.org' }]
		},
		supportLatestManga: false,
		filterSchemaManga: [],
		preferencesManga: [],
		getPopularManga: {
			mangas: [
				{ url: '/lantern', title: 'Lantern Bay', status: 1 },
				{ url: '/moths', title: 'Paper Moths', status: 1 }
			],
			hasNextPage: false
		},
		getDetailsManga: { url, title: url === '/moths' ? 'Paper Moths' : 'Lantern Bay', status: 1 },
		getPageList: [{ index: 0, url: '', imageUrl: 'http://127.0.0.1:8080/image/page0' }],
		// More than NEXT 10's ten, so a row that still queued would say ALL 12 too.
		getChapterList: Array.from({ length: 12 }, (_, i) => ({
			url: `${url}/${12 - i}`,
			name: `Chapter ${12 - i}`,
			chapter_number: 12 - i
		}))
	})[method];

test('downloading: every door says where it is, and reading online and REFRESH stay', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const repo = await startRepo();
	const browser = await fetcherBrowser(baseURL, 'not-yet-download', browserName);
	try {
		const { page, context } = browser;
		await standInEngine(context, mangaAnswers);
		// A step that cannot happen fails in a minute, not at the test's end.
		page.setDefaultTimeout(60_000);
		await open(page, '/');
		await engineUp(page);
		await installWebtoons(page, repo.base);

		// BROWSE's SELECT: ADD TO LIBRARY alone.
		await open(page, '/browse/1');
		const tile = page.locator('a[href^="/downloads/source/"]', { hasText: 'Lantern Bay' });
		await expect(tile).toBeVisible({ timeout: 60_000 });
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		const bar = page.getByRole('toolbar', { name: 'Add the selection' });
		await expect(bar.getByRole('button')).toHaveCount(1);
		await expect(bar.getByRole('button')).toContainText('ADD TO LIBRARY');
		await expect(bar.getByRole('link')).toHaveAttribute('href', SELF_HOSTED);
		await page.keyboard.press('Escape');

		// The preview: the board itself.
		await tile.click();
		await expect(page.getByRole('heading', { name: 'Lantern Bay' })).toBeVisible();
		await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');
		await expect(page.locator('[data-not-yet="download"]')).toContainText(
			'READ ONLINE ABOVE · NOTHING IS KEPT HERE'
		);
		const queues = page.getByRole('button', { name: /^(FIRST|NEXT|ALL|DOWNLOAD)\b/ });
		await expect(queues).toHaveCount(0);

		// On a phone the link is the short one, and the row is no wider than the screen.
		await page.setViewportSize({ width: 390, height: 844 });
		const link = page.locator('[data-not-yet="download"]').getByRole('link');
		await expect(link.getByText('SELF-HOSTED ↗', { exact: true })).toBeVisible();
		await expect(link.getByText('IN THE SELF-HOSTED APP ↗')).toBeHidden();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
		).toBeLessThanOrEqual(0);
		await page.setViewportSize({ width: 1440, height: 900 });

		// The series: REFRESH stays, FOLLOW and the queue's cells go, and its
		// chapters still open online.
		await page.getByRole('button', { name: /^\+ ADD/ }).click();
		await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
		await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');
		const panel = page.locator('.panel-col');
		await expect(panel.getByRole('button', { name: 'REFRESH' })).toBeVisible();
		await expect(
			panel.getByRole('button', { name: /^FOLLOW/ }).locator('visible=true')
		).toHaveCount(0);
		await expect(queues.locator('visible=true')).toHaveCount(0);
		await expect(page.locator('a[href^="/read/"]:visible').first()).toBeVisible();

		// ALL's question by its address, and the bulk bar.
		const series = new URL(page.url()).pathname;
		await open(page, `${series}?download=all`);
		await expect(page.getByRole('button', { name: 'REFRESH' }).first()).toBeVisible();
		await expect(page.getByRole('button', { name: /^DOWNLOAD \d/ })).toHaveCount(0);
		await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
		const bulk = page.locator('form.bulk');
		await expect(bulk.getByRole('button', { name: /^MARK READ/ })).toBeVisible();
		await expect(bulk.getByRole('button', { name: /^DOWNLOAD/ })).toHaveCount(0);

		// A book's own page: the source's KIND makes the next series one of books.
		await open(page, '/browse/1/settings');
		const doujin = page.getByRole('radio', { name: 'DOUJIN' });
		await doujin.click();
		await expect(doujin).toBeChecked();
		await open(page, '/browse/1');
		await page.locator('a[href^="/downloads/source/"]', { hasText: 'Paper Moths' }).click();
		await page.getByRole('button', { name: /^\+ ADD/ }).click({ timeout: 60_000 });
		await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
		const books = new URL(page.url()).pathname;
		const idOf = (path: string) => path.split('/')[2];
		const book = new URL(
			(await page.locator('a.cta').first().getAttribute('href'))!,
			page.url()
		).pathname.split('/')[2];
		await open(page, `${books}?book=${book}`);
		const offer = page.locator('.book-offer');
		await expect(offer.getByRole('link', { name: '▶ READ ONLINE' })).toBeVisible();
		await expect(offer.getByRole('button')).toHaveCount(0);

		// The end page, where a Work leads on to a part with no file: the two
		// made one by the action GROUP's sheet posts.
		const made = await page.evaluate(
			(body) =>
				fetch('/?/work', {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						'x-sveltekit-action': 'true'
					},
					body
				}).then((r) => r.json()),
			`series=${idOf(series)}&series=${idOf(books)}&name=The+Run`
		);
		expect(made.type).toBe('success');
		await open(page, series);
		await page.getByRole('button', { name: /Chapter 12\b/ }).click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 60_000 });
		await open(page, `${new URL(page.url()).pathname}?p=last`);
		const next = page.locator('[data-end-page] .nextw');
		await expect(page.locator('img').first()).toBeVisible({ timeout: 60_000 });
		for (let i = 0; i < 12 && !(await next.isVisible()); i++) {
			await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'PageDown');
			await page.waitForTimeout(500);
		}
		await expect(next).toContainText('Paper Moths');
		await expect(next.getByRole('link', { name: /READ ONLINE/ })).toBeVisible();
		await expect(next.getByRole('link', { name: 'WORK →' })).toBeVisible();
		await expect(next.getByRole('button')).toHaveCount(0);

		await open(page, '/downloads');
		await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');
		await expect(page.getByText('Nothing is downloading.')).toHaveCount(0);
	} finally {
		if (test.info().status !== test.info().expectedStatus) console.log(browser.report());
		await browser.close();
		repo.close();
	}
});

// ---- an EPUB ----------------------------------------------------------------

test('an EPUB in the reader’s own folder is read: its text is drawn, and no not-yet row', async ({
	page,
	browserName
}) => {
	test.setTimeout(300_000);
	const folder = join(mkdtempSync(join(scratch, 'pick-')), 'Books');
	mkdirSync(join(folder, 'Light novels'), { recursive: true });
	writeFileSync(
		join(folder, 'Light novels', 'Paper Comet.epub'),
		sampleEpub({ title: 'Paper Comet', hue: 90, chapters: ['Chapter 1', 'Chapter 2'] })
	);
	// Chromium's own picker can't be driven; without it, it walks Safari's path.
	if (browserName === 'chromium')
		await page.addInitScript(() => {
			delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
		});
	await open(page, '/');
	await page.locator('[data-open-folder="pick"]').waitFor();
	// Firefox under load can have the files and never answer the call (folder.e2e.ts).
	page
		.locator('[data-open-folder-input]')
		.setInputFiles(folder)
		.catch(() => {});
	const choice = page.locator('[data-folder-choice]');
	await choice.getByRole('button', { name: 'READ FROM THE FOLDER' }).click({ timeout: 120_000 });
	// By the app's own links: a whole load would let go of the folder's files.
	await page.locator('.sidebar a[href="/?shelf=all"]').click();
	await page.locator('.grid .tile:visible', { hasText: 'Paper Comet' }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	await page.locator('a[href^="/read/"]:visible').first().click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.getByText('he asked. (1.1)').first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('[data-not-yet]')).toHaveCount(0);
});
