/**
 * What the web edition can't do, said as a fact with a link to the app that
 * can (doc/WEB-EDITION.md, "The thin path"; handoff `web-edition-states`,
 * NotYetDownload and PhoneNotYet). A case per kind, so a kind that starts
 * working takes its own case with it:
 *
 * - downloading an episode, at every door that would queue one;
 * - and an EPUB of the reader's own, which is read: no state, its text.
 *
 * Watching and reading work, and are anime.e2e.ts' and novels.e2e.ts';
 * downloading a manga's or a novel's chapter works, and is downloads.e2e.ts'.
 *
 * The anime source and the engine are stand-ins (video/world.ts), so no jar and
 * no network is needed. The fetcher is the real development build
 * (`yarn run build:fetcher --dev`). Titles are invented.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleEpub } from '../../src/lib/server/pages/sample-epub';
import { fetcherBrowser } from './extension';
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
	// Asked until the page has been laid out at its new width: read at once, it
	// was still 19 px wider in Chromium and 7 in Firefox, and none a moment later.
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
		.toBeLessThanOrEqual(0);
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
