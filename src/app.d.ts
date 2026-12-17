// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	/** True only in the web edition's build (vite.config.ts, doc/WEB-EDITION.md). */
	const __WEB_EDITION__: boolean;
	/**
	 * The web edition's public OAuth values for the cloud services
	 * (vite.config.ts, doc/WEB-CLOUD.md "Configuration"): empty strings where
	 * the build was given none, and in the self-hosted build.
	 */
	const __CLOUD_CONFIG__: import('$lib/web/cloud/services').CloudConfig;
	/**
	 * The web edition's public AniList and MyAnimeList client ids
	 * (vite.config.ts, doc/TRACKING.md "In the web edition"): empty strings
	 * where the build was given none, and in the self-hosted build. Read
	 * behind a `typeof` guard: a bundle built without it has none at all.
	 */
	const __TRACKER_APPS__: import('$lib/library/tracking').TrackerApps;
	namespace App {
		interface Locals {
			authed: boolean;
			/** Which listener it came in by: `lan` only over Wi-Fi (doc/WIFI.md). */
			via: 'local' | 'lan';
			/** The phone paired over Wi-Fi this request is from, if it is one. */
			paired: import('$lib/server/pairing').Paired | null;
		}
	}
}

export {};
