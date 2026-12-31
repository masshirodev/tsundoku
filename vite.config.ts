import adapter from '@sveltejs/adapter-node';
import webAdapter from './web/adapter.js';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { paraglide } from './paraglide.config.js';
import { trackerAppsFrom } from './src/lib/library/tracking.ts';

// The web edition is a second build of the same app (doc/WEB-EDITION.md).
const web = process.env.TSUNDOKU_WEB === '1';

// The cloud services' public OAuth values (doc/WEB-CLOUD.md, "Configuration"):
// the checkout's `.env` for a local build, GitHub repository variables for
// web.yml's. Read here, never in src/, and only into the web edition: none is
// a secret (each ships in the page by design), and the self-hosted build has
// no use for them. A value left out turns that service off in the build.
const cloudEnv = web ? loadEnv('production', process.cwd(), 'TSUNDOKU_') : {};
const cloud = {
	googleClientId: cloudEnv.TSUNDOKU_GOOGLE_CLIENT_ID ?? '',
	googlePickerKey: cloudEnv.TSUNDOKU_GOOGLE_PICKER_API_KEY ?? '',
	googleProjectNumber: cloudEnv.TSUNDOKU_GOOGLE_PROJECT_NUMBER ?? '',
	dropboxAppKey: cloudEnv.TSUNDOKU_DROPBOX_APP_KEY ?? '',
	onedriveClientId: cloudEnv.TSUNDOKU_ONEDRIVE_CLIENT_ID ?? ''
};

// AniList's and MyAnimeList's public client ids (doc/TRACKING.md, "In the web
// edition"), the same way: the web build only, public by design. The
// self-hosted build gets empty strings and signs in with its environment's
// app and secret, as before.
const trackers = trackerAppsFrom(cloudEnv, web);

// The web suite's own build alone turns this on (doc/TESTING.md, "The web
// edition"): with it the tab's server can be told to refuse saves
// (web/worker.js), so a case raises a real failed save's band, which no
// `page.route` can, since the page reaches that server through its service
// worker. Read from the process's environment and nothing else: never
// through `loadEnv`, which also reads the checkout's `.env` and takes every
// TSUNDOKU_ variable a release build is handed. Only
// playwright.web.config.ts's build command sets it, so no build that ships
// carries the switch, and a plain build folds every use of it away.
const testSeams = web && process.env.TSUNDOKU_WEB_TEST_SEAMS === '1';

const define = {
	__WEB_EDITION__: JSON.stringify(web),
	__CLOUD_CONFIG__: JSON.stringify(cloud),
	__TRACKER_APPS__: JSON.stringify(trackers),
	__WEB_TEST_SEAMS__: JSON.stringify(testSeams)
};

export default defineConfig({
	// A constant, never an environment variable: in the self-hosted build it is
	// the literal false, so no setting on a server can turn the web edition's
	// rules (no sign-in) on there.
	define,
	plugins: [
		paraglideVitePlugin(paraglide),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: web ? webAdapter({ define }) : adapter(),
			// The web edition registers the app's service worker itself, from
			// web/boot.js: the tab must wait for it before the app starts, since
			// every request for data goes through it (doc/WEB-EDITION.md).
			serviceWorker: { register: !web },
			// SvelteKit refuses a cross-site form post by its Origin header. The
			// web edition's server has no network address: only this origin's
			// own pages reach it, through its service worker, and a Request made
			// in a browser cannot carry an Origin header at all. The self-hosted
			// build keeps the check.
			...(web ? { csrf: { trustedOrigins: ['*'] } } : {}),
			// A deploy reaches the installed app (doc/SERVING.md, "A deploy reaches the
			// tablet"): it asks for the build's version every five minutes.
			// A release names the build after itself (doc/RELEASE.md); otherwise
			// kit's own default, the build's time.
			version: {
				pollInterval: 5 * 60_000,
				...(process.env.TSUNDOKU_VERSION ? { name: process.env.TSUNDOKU_VERSION } : {})
			}
		})
	]
});
