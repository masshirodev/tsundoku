/**
 * What the web edition can't do, said as a fact with a link to the app that
 * can (doc/WEB-EDITION.md, "The thin path"; handoff `web-edition-states`,
 * NotYetDownload and PhoneNotYet). A case per kind, so a kind that starts
 * working takes its own case with it:
 *
 * - downloading an episode, and a novel's chapter, at every door that would
 *   queue one;
 * - and an EPUB of the reader's own, which is read: no state, its text.
 *
 * Watching and reading work, and are anime.e2e.ts' and novels.e2e.ts';
 * downloading a manga's chapter works, and is downloads.e2e.ts'.
 *
 * The anime source and the engine are stand-ins (video/world.ts), so no jar and
 * no network is needed; the novel plugin is a real one, run by the real host,
 * that answers from itself. The fetcher is the real development build
 * (`yarn run build:fetcher --dev`). Titles are invented.
 */
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleEpub } from '../../src/lib/server/pages/sample-epub';
import { extensionRow, fetcherBrowser, type FakeSite } from './extension';
import {
	animeEngine,
	animeRepo,
	inATab,
	installAnime,
	SHOWS,
	SOURCE as ANIME
} from './video/world';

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

/** A novel plugin that answers from itself, so no site is needed: two novels of two chapters. */
const NOVELS = `
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
var novels = { "/comet": "Paper Comet", "/lamp": "Night Lamp" };
exports.default = {
	id: "shelf", name: "Shelf Novels", site: "https://shelf.example/", version: "1.0.0",
	popularNovels: async function (page) {
		return page > 1 ? [] : Object.keys(novels).map(function (p) { return { name: novels[p], path: p } });
	},
	searchNovels: async function () { return []; },
	parseNovel: async function (path) {
		return { path: path, name: novels[path], status: "Ongoing", chapters: [1, 2].map(function (n) {
			return { name: "Chapter " + n, path: path + "/" + n, chapterNumber: n };
		}) };
	},
	parseChapter: async function (path) { return "<p>The lamp went out. (" + path + ")</p>"; }
};`;

/**
 * The plugin's repository, over https as the app asks of one, with a certificate
 * made for this run. Chromium's requests for it are answered by Playwright, and
 * Firefox, whose extension requests Playwright can't answer, takes the
 * certificate as it is.
 */
async function novelRepo(): Promise<FakeSite & { address: string }> {
	const dir = mkdtempSync(join(scratch, 'tls-'));
	const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
	execFileSync(
		'openssl',
		[
			...'req -x509 -newkey rsa:2048 -nodes -days 1 -keyout'.split(' '),
			key,
			'-out',
			cert,
			...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1']
		],
		{ stdio: 'ignore' }
	);
	let base = '';
	const asked: string[] = [];
	const answer = (path: string) => {
		asked.push(path);
		const body =
			path === '/shelf.js'
				? NOVELS
				: path === '/plugins.min.json'
					? JSON.stringify([
							{
								id: 'shelf',
								name: 'Shelf Novels',
								site: 'https://shelf.example/',
								lang: 'English',
								version: '1.0.0',
								url: `${base}/shelf.js`,
								iconUrl: ''
							}
						])
					: null;
		// Any page may read it, as GitHub's raw files allow.
		return {
			status: body ? 200 : 404,
			headers: { 'access-control-allow-origin': '*' },
			body: body ?? ''
		};
	};
	const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
		const a = answer(req.url ?? '');
		res.writeHead(a.status, a.headers).end(a.body);
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	base = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		address: `${base}/plugins.min.json`,
		asked,
		route: (context) =>
			context.route(`${base}/**`, (route) =>
				route.fulfill(answer(new URL(route.request().url()).pathname))
			),
		firefoxPrefs: {},
		close: () => void server.close()
	};
}

// ---- downloading ------------------------------------------------------------

/** Every cell that would queue something, on any screen. */
const queues = (page: Page) =>
	page.getByRole('button', { name: /^(FIRST|NEXT|ALL|DOWNLOAD)\b/ }).locator('visible=true');

/**
 * A source's series, at every door that would queue it: BROWSE's SELECT, the
 * preview, the series once added, ALL's question by its address and the bulk
 * bar. Answers the series' address.
 */
async function nothingIsKept(
	page: Page,
	{ source, title, online }: { source: string; title: string; online: string }
): Promise<string> {
	// BROWSE's SELECT: with one ticked, ADD TO LIBRARY alone.
	await open(page, `/browse/${source}`);
	const tile = page.locator('a[href^="/downloads/source/"]', { hasText: title });
	await expect(tile).toBeVisible({ timeout: 60_000 });
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	const bar = page.getByRole('toolbar', { name: 'Add the selection' });
	await page.locator('.tile', { hasText: title }).first().click();
	await expect(bar.getByRole('button')).toHaveCount(1);
	await expect(bar.getByRole('button')).toContainText('ADD TO LIBRARY');
	await expect(bar.getByRole('link')).toHaveAttribute('href', SELF_HOSTED);
	await page.keyboard.press('Escape');

	// The preview: the board itself.
	await open(page, `/browse/${source}`);
	await tile.click();
	await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 60_000 });
	await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');
	await expect(page.locator('[data-not-yet="download"]')).toContainText(
		`${online} ABOVE · NOTHING IS KEPT HERE`
	);
	await expect(queues(page)).toHaveCount(0);

	// On a phone the link is the short one, and the row is no wider than the screen.
	await page.setViewportSize({ width: 390, height: 844 });
	const link = page.locator('[data-not-yet="download"]').getByRole('link');
	await expect(link.getByText('SELF-HOSTED ↗', { exact: true })).toBeVisible();
	await expect(link.getByText('IN THE SELF-HOSTED APP ↗')).toBeHidden();
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
	).toBeLessThanOrEqual(0);
	await page.setViewportSize({ width: 1440, height: 900 });

	// The series: REFRESH stays, FOLLOW and the queue's cells go.
	await page.getByRole('button', { name: /^\+ ADD/ }).click();
	await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
	const series = new URL(page.url()).pathname;
	await says(page, 'download', 'DOWNLOADING TO THIS DEVICE');
	const panel = page.locator('.panel-col');
	await expect(panel.getByRole('button', { name: 'REFRESH' })).toBeVisible();
	await expect(panel.getByRole('button', { name: /^FOLLOW/ }).locator('visible=true')).toHaveCount(
		0
	);
	await expect(queues(page)).toHaveCount(0);

	// ALL's question by its address, and the action behind every door.
	await open(page, `${series}?download=all`);
	await expect(page.getByRole('button', { name: 'REFRESH' }).first()).toBeVisible();
	await expect(page.getByRole('button', { name: /^DOWNLOAD \d/ })).toHaveCount(0);
	const asked = await page.evaluate(
		(at) =>
			fetch(`${at}?/download`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'x-sveltekit-action': 'true'
				},
				body: 'which=all'
			}).then((r) => r.text()),
		series
	);
	expect(asked).toContain('success');
	await open(page, '/downloads');
	await expect(page.getByText('Nothing is downloading.')).toBeVisible();
	await expect(page.locator('[data-not-yet]')).toHaveCount(0);
	await open(page, series);
	return series;
}

test('downloading an episode: every door says where it is, and watching and REFRESH stay', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const repo = await animeRepo();
	const browser = await fetcherBrowser(baseURL, 'not-yet-episodes', browserName);
	try {
		const { page, context } = browser;
		await inATab(context, animeEngine());
		// A step that cannot happen fails in a minute, not at the test's end.
		page.setDefaultTimeout(60_000);
		await installAnime(page, repo.address);
		await nothingIsKept(page, {
			source: ANIME.id,
			title: SHOWS.mp4,
			online: 'WATCH ONLINE'
		});
		await expect(page.locator('a[href^="/read/"]:visible').first()).toBeVisible();
	} catch (e) {
		console.log(browser.report());
		throw e;
	} finally {
		await browser.close();
		repo.close();
	}
});

test('downloading a novel: every door says where it is, the end page’s too, and reading stays', async ({
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	const repo = await novelRepo();
	const browser = await fetcherBrowser(baseURL, 'not-yet-novel', browserName, repo);
	try {
		const { page, context } = browser;
		await inATab(context, animeEngine());
		page.setDefaultTimeout(60_000);
		await expect(async () => {
			await open(page, `/browse/extensions?tab=repos&add=${encodeURIComponent(repo.address)}`);
			await expect(page.locator('.found')).toContainText('NOVEL PLUGIN', { timeout: 15_000 });
		}).toPass({ timeout: 150_000 });
		await page.getByRole('button', { name: /^ADD / }).click();
		await expect(extensionRow(page, '127.0.0.1')).toBeVisible();
		await open(page, '/browse/extensions?tab=available&kind=novels');
		const row = extensionRow(page, 'Shelf Novels');
		await row.getByRole('button', { name: 'INSTALL' }).click();
		await expect(row).toContainText('INSTALLED ✓');

		const source = 'ln:shelf';
		const first = await nothingIsKept(page, {
			source,
			title: 'Paper Comet',
			online: 'READ ONLINE'
		});
		// SELECT's bar marks, and neither downloads nor removes.
		await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
		const bulk = page.locator('form.bulk');
		await expect(bulk.getByRole('button', { name: /^MARK READ/ })).toBeVisible();
		await expect(bulk.getByRole('button', { name: /^(DOWNLOAD|REMOVE FILE)/ })).toHaveCount(0);
		const second = await nothingIsKept(page, {
			source,
			title: 'Night Lamp',
			online: 'READ ONLINE'
		});

		// The end page, where a Work leads on to a part with no file: the two
		// made one by the action GROUP's sheet posts.
		const idOf = (path: string) => path.split('/')[2];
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
			`series=${idOf(first)}&series=${idOf(second)}&name=The+Run`
		);
		expect(made.type).toBe('success');
		await open(page, first);
		await page.locator('.entry').nth(1).locator('.entry-btn').click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		await expect(page.getByText('The lamp went out.').first()).toBeVisible();
		const next = page.locator('[data-end-page] .nextw');
		for (let i = 0; i < 20 && !(await next.isVisible()); i++) {
			await page.keyboard.press('PageDown');
			await page.waitForTimeout(500);
		}
		await expect(next).toContainText('Night Lamp');
		await expect(next).toContainText('NOT DOWNLOADED');
		await expect(next.getByRole('link', { name: 'WORK →' })).toBeVisible();
		await expect(next.getByRole('button')).toHaveCount(0);
	} catch (e) {
		console.log(browser.report());
		throw e;
	} finally {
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
