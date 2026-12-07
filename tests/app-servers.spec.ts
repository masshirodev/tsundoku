import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appBridgeStub, type BridgeShape } from './app-bridge-stub';

/**
 * The Android app's list as the web app reads it (src/lib/app/servers.ts;
 * doc/ANDROID.md, "Servers" and "This phone's own library"): LOCAL apart
 * from the computers, its name, its lines, MORE's row, and the read that
 * still works against an APK from before LOCAL.
 */

const LOCAL = 'https://local.tsundoku.invalid';
const ZEN = 'https://zen.tailnet.ts.net:8443';
const HOME = 'http://192.168.1.23:42143';

const local = (over: Record<string, unknown> = {}) => ({
	origin: LOCAL,
	name: '',
	tvName: '',
	shown: '',
	opened: 0,
	inUse: false,
	local: true,
	series: 14,
	bytes: 3_400_000_000,
	free: 41_000_000_000,
	...over
});
const computer = (origin: string, shown: string, inUse = false) => ({
	origin,
	name: shown,
	tvName: '',
	shown,
	opened: 1,
	inUse
});

/** The module, fresh; `lang` switches the language of the same fresh module graph it reads. */
async function servers() {
	vi.resetModules();
	const mod = await import('../src/lib/app/servers');
	const { overwriteGetLocale } = await import('$lib/paraglide/runtime');
	return { ...mod, lang: (l: 'en' | 'pt-BR') => overwriteGetLocale(() => l) };
}

type Win = Record<string, unknown> & { TsundokuTV?: unknown; __tvMessages?: string[] };
let w: Win;

function standUp(shape: BridgeShape, methods: Record<string, unknown>) {
	delete w.TsundokuTV;
	w.TsundokuTV = methods;
	appBridgeStub({ shape });
}

beforeEach(() => {
	w = {};
	vi.stubGlobal('window', w);
	vi.stubGlobal('screen', { width: 412, height: 915 });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('parseServers', () => {
	it('reads LOCAL with what it holds, and a computer as before', async () => {
		const s = await servers();
		const list = s.parseServers(JSON.stringify([local(), computer(ZEN, 'ZEN', true)]));
		expect(list).toHaveLength(2);
		expect(list![0]).toMatchObject({
			origin: LOCAL,
			local: true,
			series: 14,
			free: 41_000_000_000
		});
		expect(list![1]).toEqual(computer(ZEN, 'ZEN', true));
		expect('local' in list![1]).toBe(false);
	});

	it('reads anything that is not a list of servers as none', async () => {
		const s = await servers();
		expect(s.parseServers(null)).toBeNull();
		expect(s.parseServers('')).toBeNull();
		expect(s.parseServers('{}')).toBeNull();
		expect(s.parseServers('[{"origin":1}]')).toBeNull();
		expect(s.parseServers(JSON.stringify([computer(ZEN, 'ZEN'), null]))).toBeNull();
		expect(s.parseServers('[]')).toEqual([]);
	});

	it('takes a LOCAL whose counts are missing as one that has not said', async () => {
		const s = await servers();
		const [here] = s.parseServers(
			JSON.stringify([{ origin: LOCAL, shown: '', inUse: true, local: true }])
		)!;
		expect(here).toMatchObject({ series: -1, bytes: -1, free: -1, tvName: '', opened: 0 });
	});
});

describe('names and lines', () => {
	it('names LOCAL by the device and the language, or by its rename', async () => {
		const s = await servers();
		const here = s.parseServers(JSON.stringify([local()]))![0];
		expect(s.shownOf(here, false)).toBe('THIS PHONE');
		expect(s.shownOf(here, true)).toBe('THIS TABLET');
		s.lang('pt-BR');
		expect(s.shownOf(here, false)).toBe('ESTE CELULAR');
		expect(s.shownOf(here, true)).toBe('ESTE TABLET');
		expect(s.shownOf({ ...here, tvName: ' Pocket ' }, false)).toBe('Pocket');
		// A computer is named by the app, as always.
		expect(s.shownOf(computer(HOME, 'HOME') as never, false)).toBe('HOME');
	});

	it('reads a tablet from the screen’s short side, so a phone on its side stays a phone', async () => {
		const s = await servers();
		vi.stubGlobal('screen', { width: 915, height: 412 });
		expect(s.isTablet()).toBe(false);
		vi.stubGlobal('screen', { width: 1280, height: 800 });
		expect(s.isTablet()).toBe(true);
	});

	it('says what LOCAL holds, and where to begin when it holds nothing', async () => {
		const s = await servers();
		const [here] = s.parseServers(JSON.stringify([local()]))!;
		expect(s.localMeta(here)).toBe('14 SERIES · 3.4 GB');
		expect(s.localMeta({ ...here, bytes: -1 })).toBe('14 SERIES');
		expect(s.localMeta({ ...here, series: 0 })).toBe('NOTHING HERE YET');
		expect(s.localMeta({ ...here, series: -1 })).toBe('NOT OPENED YET');
		expect(s.localSpace(here)).toBe('3.4 GB');
		expect(s.localSpace({ ...here, bytes: -1 })).toBe('NOTHING YET');
		expect(s.localFree(here, false)).toBe('41.0 GB FREE ON THE PHONE');
		expect(s.localFree(here, true)).toBe('41.0 GB FREE ON THE TABLET');
		expect(s.localFree({ ...here, free: -1 }, false)).toBe('');
		s.lang('pt-BR');
		expect(s.localMeta({ ...here, series: 1, bytes: -1 })).toBe('1 SÉRIE');
	});

	it('MORE’s row: ADD A COMPUTER with LOCAL alone, then every row counted, LOCAL included', async () => {
		const s = await servers();
		const alone = s.parseServers(JSON.stringify([local({ inUse: true })]))!;
		expect(s.serversLine(alone, false)).toBe('1 · ADD A COMPUTER');
		const onLocal = s.parseServers(JSON.stringify([local({ inUse: true }), computer(ZEN, 'ZEN')]))!;
		expect(s.serversLine(onLocal, false)).toBe('2 · THIS PHONE IN USE');
		const onZen = s.parseServers(
			JSON.stringify([local(), computer(ZEN, 'ZEN', true), computer(HOME, 'HOME')])
		)!;
		expect(s.serversLine(onZen, false)).toBe('3 · ZEN IN USE');
		// A TV's list has no LOCAL and keeps its own words.
		const tv = s.parseServers(JSON.stringify([computer(HOME, 'HOME', true)]))!;
		expect(s.serversLine(tv, false)).toBe('1 · ADD ANOTHER');
	});
});

describe('readServers and forgetServer', () => {
	it('ask for LOCAL on the message transport', async () => {
		standUp('message', {
			servers: (which?: string) => JSON.stringify(which === 'local' ? [local()] : []),
			forgetServer: (_o: string, which?: string) => (which === 'local' ? '[1]' : '[2]')
		});
		const s = await servers();
		expect(await s.readServers()).toBe(JSON.stringify([local()]));
		expect(await s.forgetServer(ZEN)).toBe('[1]');
		expect(w.__tvMessages!.map((m) => JSON.parse(m).args)).toEqual([['local'], [ZEN, 'local']]);
	});

	it('fall back to the plain call where an older APK’s JavaScript interface refuses the argument', async () => {
		// Java's bridge matches a method by its arguments: one it does not take throws.
		const old = {
			servers(...args: unknown[]) {
				if (args.length) throw new Error('Method not found');
				return JSON.stringify([computer(HOME, 'HOME', true)]);
			},
			forgetServer(...args: unknown[]) {
				if (args.length !== 1) throw new Error('Method not found');
				return '[]';
			}
		};
		standUp('legacy', old);
		const s = await servers();
		expect(s.parseServers(await s.readServers())).toEqual([computer(HOME, 'HOME', true)]);
		expect(await s.forgetServer(HOME)).toBe('[]');
	});

	it('answer null with no bridge, and never ask twice on the message transport', async () => {
		const s = await servers();
		expect(await s.readServers()).toBeNull();
		standUp('message', { servers: () => null });
		const again = await servers();
		expect(await again.readServers()).toBeNull();
		expect(w.__tvMessages).toHaveLength(1);
	});
});
