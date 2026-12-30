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
 * The website in a browser (`yarn run site:test`, after the unit tests). It
 * builds from site/test/fixtures/latest.json, a real latest.json saved from
 * the download host: signed by the release key, so the build opens it exactly
 * as it opens the live one, and the run needs no network.
 */
const port = Number(process.env.SITE_TEST_PORT ?? 42151);

export default defineConfig({
	testDir: 'test',
	testMatch: 'site.e2e.ts',
	fullyParallel: true,
	reporter: process.env.CI ? 'github' : 'list',
	use: { baseURL: `http://localhost:${port}` },
	webServer: {
		command:
			`node --experimental-strip-types build.ts --manifest test/fixtures/latest.json --offline && ` +
			`node --experimental-strip-types serve.ts ${port}`,
		port,
		reuseExistingServer: false,
		timeout: 60_000
	},
	projects: [
		{ name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
		{
			name: 'phone',
			use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
		}
	]
});
