/**
 * GET STARTED's library step in the web edition, drawn for a build that offers
 * no cloud service, some, or all (doc/WEB-CLOUD.md, "Configuration"). The web
 * suite's one build carries every service's id, so neither the folder alone
 * (StartList.svelte) nor a row with no SIGN IN → (CloudStart.svelte) is ever
 * drawn there; here the components are rendered as the server renders them,
 * each time with the ids the case names.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { StartFacts } from '$lib/library/start';
import type { CloudConfig } from '$lib/web/cloud/services';

const ids = vi.hoisted(() => ({ now: null as CloudConfig | null }));
vi.mock('$lib/web/cloud/services', async (original) => {
	const real = await original<typeof import('$lib/web/cloud/services')>();
	// With no ids named, the build's own answer: vitest.config.ts sets every one
	// to '', as a build with none of the variables does.
	return { ...real, cloudConfig: () => ids.now ?? real.cloudConfig() };
});

// start-trail's, for a press; it reads `$app/state`, which only a Kit build has.
vi.mock('$lib/refresh', () => ({}));

const { startView } = await import('$lib/library/start');
const { NO_CONFIG, SERVICES } = await import('$lib/web/cloud/services');
const { default: StartList } = await import('$lib/components/start/StartList.svelte');
const { default: CloudStart } = await import('$lib/components/web/CloudStart.svelte');

const ALL: CloudConfig = {
	googleClientId: 'made-up-client',
	googlePickerKey: 'made-up-picker',
	googleProjectNumber: '000000000000',
	dropboxAppKey: 'made-up-app',
	onedriveClientId: 'made-up-client'
};

const FACTS: StartFacts = {
	repositories: 0,
	installed: 0,
	series: 0,
	servers: 0,
	phones: 0,
	records: 0,
	added: 0,
	queued: 0,
	downloaded: 0
};

/** The web edition's GET STARTED with nothing done. Its first step, the library, is the open one. */
function getStarted(): string {
	const view = startView(FACTS, [], 'web');
	return render(StartList, { props: { view, libraryRoot: '' } }).body;
}
const count = (html: string, what: string) => html.split(what).length - 1;
/** The services the HTML gives a row, then those whose row has a SIGN IN →. */
const rows = (html: string) => [...html.matchAll(/data-cloud-service="(\w+)"/g)].map((m) => m[1]);
const signIns = (html: string) =>
	[...html.matchAll(/data-cloud-sign-in="(\w+)"/g)].map((m) => m[1]);

beforeEach(() => void (ids.now = null));

describe('GET STARTED in a build that offers no cloud service', () => {
	it('draws the folder alone: no cloud block, no row, no SIGN IN →, no numbered ways', () => {
		const html = getStarted();
		expect(count(html, 'data-open-folder="kept"')).toBe(1);
		expect(count(html, 'OPEN A FOLDER →')).toBe(1);
		expect(html).not.toContain('data-cloud-start');
		expect(rows(html)).toEqual([]);
		expect(signIns(html)).toEqual([]);
		expect(html).not.toMatch(/class="(ways|fw)\b/);
	});

	it('a service missing one of its ids is as good as none', () => {
		ids.now = { ...NO_CONFIG, googleClientId: 'made-up-client', googlePickerKey: 'made-up-picker' };
		const html = getStarted();
		expect(html).not.toContain('data-cloud-start');
		expect(count(html, 'data-open-folder="kept"')).toBe(1);
	});
});

describe('GET STARTED in a build that offers the cloud', () => {
	it('every service: both ways, and a SIGN IN → for each', () => {
		ids.now = ALL;
		const html = getStarted();
		expect(count(html, 'data-cloud-start')).toBe(1);
		expect(html).toMatch(/class="ways\b/);
		expect(count(html, 'data-open-folder="kept"')).toBe(1);
		expect(signIns(html)).toEqual(SERVICES);
		expect(html).not.toContain('NOT OFFERED IN THIS BUILD');
	});

	it('one service: the others keep their row, say so, and have no SIGN IN →', () => {
		ids.now = { ...NO_CONFIG, dropboxAppKey: 'made-up-app' };
		const html = getStarted();
		expect(rows(html)).toEqual(SERVICES);
		expect(signIns(html)).toEqual(['dropbox']);
		expect(count(html, 'NOT OFFERED IN THIS BUILD')).toBe(SERVICES.length - 1);
	});
});

describe("SETTINGS' row of one service", () => {
	it('not offered: the row says so, with no SIGN IN →', () => {
		const html = render(CloudStart, { props: { only: 'onedrive' } }).body;
		expect(rows(html)).toEqual(['onedrive']);
		expect(signIns(html)).toEqual([]);
		expect(html).toContain('NOT OFFERED IN THIS BUILD');
	});
});
