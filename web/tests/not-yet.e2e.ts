/**
 * What the web edition can't do, said as a fact with a link to the app that
 * can (doc/WEB-EDITION.md, "The thin path"; handoff `web-edition-states`,
 * NotYetDownload and PhoneNotYet). A case per kind, so a kind that starts
 * working takes its own case with it:
 *
 * - an EPUB of the reader's own, which is read: no state, its text.
 *
 * Watching and reading work, and are anime.e2e.ts' and novels.e2e.ts';
 * downloading a manga's or a novel's chapter works, and is downloads.e2e.ts';
 * keeping an episode works, and is anime.e2e.ts'.
 *
 * Titles are invented.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleEpub } from '../../src/lib/server/pages/sample-epub';

// Each worker's own, so one worker's clean-up never takes another's files. Made
// again for each case: the clean-up runs after every case a worker is given.
const scratch = join(process.cwd(), 'temp', `web-not-yet-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The app up and running its own script. */
async function booted(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await booted(page);
}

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
