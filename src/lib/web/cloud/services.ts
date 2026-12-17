/**
 * The web edition's cloud storage (doc/WEB-CLOUD.md): the three services a
 * reader may sign in to, and what the build knows of each. Pure: what it
 * says is read from the build's own public configuration, and the words
 * the screens draw are in cloud-view.ts.
 */

export type CloudService = 'drive' | 'dropbox' | 'onedrive';

/** In the order the screens list them (handoff `web-edition-cloud`, Main). */
export const SERVICES: CloudService[] = ['drive', 'dropbox', 'onedrive'];

/**
 * The build's public values for the three OAuth apps (doc/WEB-CLOUD.md,
 * "Configuration"): read by vite.config.ts from `TSUNDOKU_GOOGLE_CLIENT_ID`,
 * `TSUNDOKU_GOOGLE_PICKER_API_KEY`, `TSUNDOKU_GOOGLE_PROJECT_NUMBER`,
 * `TSUNDOKU_DROPBOX_APP_KEY` and `TSUNDOKU_ONEDRIVE_CLIENT_ID` at build time
 * and set into the page as one constant. None is a secret: a browser-only
 * app has no secret to keep, and each of these ships in the page by design.
 */
export type CloudConfig = {
	googleClientId: string;
	googlePickerKey: string;
	googleProjectNumber: string;
	dropboxAppKey: string;
	onedriveClientId: string;
};

export const NO_CONFIG: CloudConfig = {
	googleClientId: '',
	googlePickerKey: '',
	googleProjectNumber: '',
	dropboxAppKey: '',
	onedriveClientId: ''
};

/** The build's configuration; empty outside the web edition and in the specs. */
export function cloudConfig(): CloudConfig {
	const built = typeof __CLOUD_CONFIG__ === 'undefined' ? null : __CLOUD_CONFIG__;
	return { ...NO_CONFIG, ...(built ?? {}) };
}

/**
 * Whether the build can offer the service at all: the OAuth app's public
 * values are all there. A service the build lacks is not offered: its row
 * keeps its name, dimmed, says so, and has no SIGN IN →, since a sign-in
 * that cannot work is not offered on the first screen (doc/WEB-CLOUD.md,
 * "Configuration").
 */
export function offered(service: CloudService, c: CloudConfig): boolean {
	switch (service) {
		case 'drive':
			return !!c.googleClientId && !!c.googlePickerKey && !!c.googleProjectNumber;
		case 'dropbox':
			return !!c.dropboxAppKey;
		case 'onedrive':
			return !!c.onedriveClientId;
	}
}

/**
 * The services the build offers, in the screens' order. None means GET
 * STARTED draws no cloud way at all, and part one is the folder alone
 * (StartList.svelte, CloudStart.svelte ask this same question). The build's
 * configuration is a constant, so the first paint is already right.
 */
export const offeredServices = (c: CloudConfig): CloudService[] =>
	SERVICES.filter((s) => offered(s, c));

/** The service's own name, as it writes it: set in text, never in its colours (note n1). */
export const SERVICE_NAME: Record<CloudService, string> = {
	drive: 'Google Drive',
	dropbox: 'Dropbox',
	onedrive: 'OneDrive'
};

/** Whose window the sign-in opens in: `GOOGLE’S WINDOW`, `DROPBOX’S WINDOW`. */
export const COMPANY: Record<CloudService, string> = {
	drive: 'Google',
	dropbox: 'Dropbox',
	onedrive: 'Microsoft'
};

/**
 * How long a sign-in lasts (note n5): Google's browser-only sign-in is an
 * hour at a time and renewed while the reader is signed in to Google in this
 * browser; Dropbox's refresh token keeps until removed; Microsoft's single-page
 * refresh token lasts a day and is renewed by a quick visit to its sign-in.
 */
export const RENEWS: Record<CloudService, 'hourly' | 'kept' | 'daily'> = {
	drive: 'hourly',
	dropbox: 'kept',
	onedrive: 'daily'
};

/** How the reader picks: in Google's own picker, or browsed in tsundoku's look (owner's answers 1 and 2). */
export const PICKS: Record<CloudService, 'picker' | 'browse'> = {
	drive: 'picker',
	dropbox: 'browse',
	onedrive: 'browse'
};

/** Where a service's files appear in the web edition's fs (web/cloud-mount.js, the same). */
export const CLOUD_ROOT = '/cloud';
export const rootOf = (service: CloudService): string => `${CLOUD_ROOT}/${service}`;

/** The service whose mount a path is under, or null. */
export function serviceOfPath(path: string): CloudService | null {
	for (const s of SERVICES) {
		const root = rootOf(s);
		if (path === root || path.startsWith(`${root}/`)) return s;
	}
	return null;
}

export const isService = (s: unknown): s is CloudService =>
	typeof s === 'string' && (SERVICES as string[]).includes(s);

/**
 * The one address every service sends the reader back to, registered with
 * each OAuth app: `https://tsundoku.lt/oauth/callback`, and the local web
 * edition's `http://localhost:42160/oauth/callback`. Answered by web/boot.js
 * before the app starts (doc/WEB-CLOUD.md, "Signing in").
 */
export const CALLBACK_PATH = '/oauth/callback';
export const redirectUri = (origin: string): string => `${origin}${CALLBACK_PATH}`;
