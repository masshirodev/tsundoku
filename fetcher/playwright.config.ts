import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The browsers' folder of this repository's own, as in playwright.config.ts
// (doc/TESTING.md, "E2E specs"): the same path, set the same way.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && !process.env.CI) {
	process.env.PLAYWRIGHT_BROWSERS_PATH = join(homedir(), '.cache', 'tsundoku', 'ms-playwright');
}
// Said once, by the runner: each worker loads this file again.
if (
	process.env.PLAYWRIGHT_BROWSERS_PATH &&
	!process.env.TEST_WORKER_INDEX &&
	!existsSync(process.env.PLAYWRIGHT_BROWSERS_PATH)
) {
	console.warn(
		`No browsers at ${process.env.PLAYWRIGHT_BROWSERS_PATH}: run \`yarn run test:e2e:install\`, ` +
			'not a bare `npx playwright install`, which installs to the shared folder.'
	);
}

/**
 * The fetcher extension in Chromium and Firefox (`yarn run test:fetcher`,
 * which builds it first). Each test starts its own server and browser, so the
 * two run at once. doc/TESTING.md, "The fetcher extension".
 */
export default defineConfig({
	testDir: 'test',
	testMatch: 'browsers.e2e.ts',
	outputDir: '../test-results/fetcher',
	fullyParallel: true,
	workers: 2,
	timeout: 120_000,
	reporter: process.env.CI ? 'github' : 'list'
});
