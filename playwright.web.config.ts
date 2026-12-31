// The web edition's browser test (doc/WEB-EDITION.md, "Testing";
// doc/TESTING.md, "The web edition"): `yarn run test:web`.
//
// Its own config, not a project of playwright.config.ts: it builds and serves
// another build (`build-web/`, static files whose server runs in the tab),
// needs Firefox beside Chromium, and none of the main suite's seeded
// database, token or engine. Its specs are web/tests/*.e2e.ts, outside the
// main suite's `tests/`, so neither runner collects the other's.
import { defineConfig, devices } from '@playwright/test';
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

// No proxy for anything this suite starts, as in playwright.config.ts: every
// site and service the specs reach is on loopback or behind a
// --host-resolver-rules name, and a proxy taken from the environment never
// resolves such a name (web/tests/pictures-wait.e2e.ts was red through one).
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
	delete process.env[name];
	delete process.env[name.toLowerCase()];
}

const port = Number.parseInt(process.env.PLAYWRIGHT_WEB_PORT ?? '4185', 10);

// The cloud services' public OAuth values, made up: the build offers all
// three, and web/tests/cloud.e2e.ts stands in for each service's sign-in and
// API, so no request ever reaches one (doc/WEB-CLOUD.md, "Testing"). A real
// value is never written here.
export const CLOUD_TEST_ENV: Record<string, string> = {
	TSUNDOKU_GOOGLE_CLIENT_ID: 'e2e-google-client',
	TSUNDOKU_GOOGLE_PICKER_API_KEY: 'e2e-google-picker',
	TSUNDOKU_GOOGLE_PROJECT_NUMBER: '000000000000',
	TSUNDOKU_DROPBOX_APP_KEY: 'e2e-dropbox-app',
	TSUNDOKU_ONEDRIVE_CLIENT_ID: 'e2e-onedrive-client'
};
const cloudEnv = Object.entries(CLOUD_TEST_ENV)
	.map(([k, v]) => `${k}=${v}`)
	.join(' ');

export default defineConfig({
	testDir: 'web/tests',
	testMatch: '**/*.e2e.ts',
	// The development fetcher, built for every run: the specs that load it
	// failed at once in a worktree that had never built it.
	globalSetup: './web/tests/global-setup.ts',
	// Each test is its own browser context, so its own OPFS and service
	// worker: they can run side by side.
	fullyParallel: true,
	workers: '50%',
	// Every test is a first visit (a service worker installed, one reload,
	// every migration climbed), about 5 s alone and several times that beside
	// the other workers; the takeover test opens three. Measured: 27 s for it
	// alone, past the default 30 s once four ran side by side.
	timeout: 120_000,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: [['list']],
	use: {
		baseURL: `http://localhost:${port}`,
		trace: 'retain-on-failure',
		// The specs read English (doc/I18N.md): AUTO follows the browser, so the
		// browser is told what to say rather than inheriting the machine's.
		locale: 'en-US'
	},
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }
		},
		{
			name: 'firefox',
			use: {
				...devices['Desktop Firefox'],
				viewport: { width: 1440, height: 900 },
				launchOptions: {
					// Firefox asks the visitor before it keeps a site's storage
					// (navigator.storage.persist()), and a headless run has nobody to
					// answer it. Firefox's own testing switches answer yes.
					firefoxUserPrefs: {
						'dom.storageManager.prompt.testing': true,
						'dom.storageManager.prompt.testing.allow': true
					}
				}
			}
		}
	],
	webServer: process.env.PLAYWRIGHT_NO_SERVER
		? undefined
		: {
				// The web build writes `.svelte-kit/output` on its way to
				// `build-web/`, like the self-hosted one, so it takes the same
				// lock: never two builds at once, never one under a running preview
				// (scripts/build-lock.mjs).
				//
				// The dictionary first, as in playwright.config.ts: `build:web`
				// refuses to build without static/dict, which git ignores and only
				// an install fills, so a fresh worktree would stop here.
				//
				// `TSUNDOKU_WEB_TEST_SEAMS=1` is the test build's switch: the tab's
				// server can then be told to refuse saves (web/worker.js;
				// doc/TESTING.md, "The web edition"). This build alone sets it; a
				// server reused from a build without it never refuses.
				command:
					`node scripts/build-lock.mjs --port ${port} ` +
					`--prepare "node node_modules/kotoba/scripts/sync-dict.js static/dict" ` +
					`--build "${cloudEnv} TSUNDOKU_WEB_TEST_SEAMS=1 yarn run build:web" ` +
					`--serve "PORT=${port} yarn run serve:web"`,
				port,
				reuseExistingServer: !process.env.CI,
				timeout: 300_000
			}
});
