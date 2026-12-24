import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Json } from '$lib/settings/catalog';
import type { Stamped } from '$lib/settings/stamped';

/**
 * This device's settings in its browser (settings/local.ts): each
 * change stamped, the record sent, what's newer taken back, and what the
 * player kept unstamped handed over once.
 */

class Memory {
	m = new Map<string, string>();
	get length() {
		return this.m.size;
	}
	key = (i: number) => [...this.m.keys()][i] ?? null;
	getItem = (k: string) => this.m.get(k) ?? null;
	setItem = (k: string, v: string) => void this.m.set(k, v);
	removeItem = (k: string) => void this.m.delete(k);
}
const storage = new Memory();
vi.stubGlobal('localStorage', storage);
vi.stubGlobal('screen', { width: 800 });
vi.stubGlobal('innerWidth', 800);
vi.stubGlobal('matchMedia', () => ({ matches: true }));

const local = await import('$lib/settings/local');

describe('a device’s own settings', () => {
	beforeEach(() => storage.m.clear());

	it('stamps a change to a device key, and only those', () => {
		local.writeLocal('tsundoku.reader.fit', 'width', 100);
		local.writeLocal('tsundoku.series.sort', 'desc', 100);
		expect(local.localStamped()).toEqual({ 'tsundoku.reader.fit': { v: 'width', at: 100 } });
		expect(local.readLocal('tsundoku.series.sort', null)).toBe('desc');
	});

	it('keeps a reset as a stamped removal, so it reaches the workstation', () => {
		local.writeLocal('tsundoku.reader.crop', true, 100);
		local.writeLocal('tsundoku.reader.crop', undefined, 200);
		expect(storage.getItem('tsundoku.reader.crop')).toBeNull();
		expect(local.localStamped()).toEqual({ 'tsundoku.reader.crop': { v: null, at: 200 } });
	});

	it('sends a value kept unstamped at stamp 0, so anything set elsewhere wins', () => {
		storage.setItem('tsundoku.reader.sides', '20');
		expect(local.localStamped()).toEqual({ 'tsundoku.reader.sides': { v: 20, at: 0 } });
	});

	it('takes what is newer with its stamp, and tells whoever listens', () => {
		const heard: string[] = [];
		const stop = local.onLocalChange((k) => heard.push(k));
		local.applyNewer({
			'tsundoku.reader.fit': { v: 'height', at: 300 },
			'not.a.key': { v: 1, at: 1 }
		});
		stop();
		expect(local.readLocal('tsundoku.reader.fit', null)).toBe('height');
		expect(local.localStamped()['tsundoku.reader.fit']).toEqual({ v: 'height', at: 300 });
		expect(heard).toEqual(['tsundoku.reader.fit']);
	});

	it('checks in, takes back the newer, and hands the player’s old choices over once', async () => {
		storage.setItem('tsundoku:anime:12:audio', '"EN"');
		storage.setItem('tsundoku:anime:dim', '0.2');
		local.writeLocal('tsundoku.reader.fit', 'width', 100);
		const sent: unknown[] = [];
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			sent.push(JSON.parse(String(init.body)));
			return new Response(
				JSON.stringify({ newer: { 'tsundoku.reader.crop': { v: true, at: 500 } } })
			);
		});
		expect(await local.syncDevice()).toBe(true);
		expect(sent[0]).toMatchObject({
			kind: 'tablet',
			settings: { 'tsundoku.reader.fit': { v: 'width', at: 100 } },
			legacy: { 'tsundoku:anime:12:audio': 'EN' }
		});
		expect(local.readLocal('tsundoku.reader.crop', false)).toBe(true);
		expect(storage.getItem('tsundoku:anime:12:audio')).toBeNull();
		// A device setting, not a choice: it stays, and goes as one.
		expect(storage.getItem('tsundoku:anime:dim')).toBe('0.2');
		// The same id every time.
		const id = local.deviceId();
		expect(local.deviceId()).toBe(id);
	});

	it('says so when the workstation doesn’t answer, and keeps everything', async () => {
		storage.setItem('tsundoku:anime:12:audio', '"EN"');
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('offline');
		});
		expect(await local.syncDevice()).toBe(false);
		expect(storage.getItem('tsundoku:anime:12:audio')).toBe('"EN"');
	});

	it('calls this device a TV only when the app’s user agent says so', () => {
		const original = globalThis.navigator;
		try {
			vi.stubGlobal('navigator', {
				userAgent: 'Mozilla/5.0 (Linux; Android 9) Chrome/94 TsundokuTV/1.0.0'
			});
			expect(local.thisKind()).toBe('tv');
		} finally {
			vi.stubGlobal('navigator', original);
		}
		// The same 800px, coarse screen it read before: a screen alone is not a TV.
		expect(local.thisKind()).toBe('tablet');
	});
});

/**
 * A device an older build carried the cursor for (`CURSOR_CARRIED_KEY`), with
 * no player's key: `settings/local.ts` writes the player's ON when it loads,
 * so SETTINGS, MORE and the check-in read what the player plays. Each case
 * loads the module afresh, as a page load does, over the workstation's own
 * merge rule.
 */
describe('the old cursor carry, settled when the module loads', () => {
	const OWN = 'tsundoku:anime:cursor';
	const SHARED = 'tsundoku.reader.cursor';
	const STAMPS = 'tsundoku.device.stamps';
	const flagged = () => {
		storage.setItem('tsundoku:anime:cursor.carried', 'true');
		storage.setItem(SHARED, 'false');
	};
	/** A page load: the module read again, as the browser does. */
	async function load() {
		vi.resetModules();
		return await import('$lib/settings/local');
	}
	/** The workstation's record of this device, and `POST /api/devices/sync` over it (server/devices.ts). */
	async function workstation(kept: Stamped) {
		const { mergeStamped, newerIn } = await import('$lib/settings/stamped');
		const asked: Stamped[] = [];
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			const sent = (JSON.parse(String(init.body)) as { settings: Stamped }).settings;
			asked.push(sent);
			const merged = mergeStamped(kept, sent);
			Object.assign(kept, merged);
			return new Response(JSON.stringify({ newer: newerIn(sent, merged) }));
		});
		return asked;
	}
	beforeEach(() => storage.m.clear());
	afterEach(() => {
		vi.useRealTimers();
		vi.stubGlobal('window', undefined);
	});

	it('writes the player’s ON at stamp 0, so a choice made for this device elsewhere wins over it', async () => {
		flagged();
		const local = await load();
		expect(local.readLocal(OWN, null)).toBe(true);
		// OFF set for this device on another device's SETTINGS a minute ago (`setDeviceKey`).
		const chosen = { v: false, at: Date.now() - 60_000 };
		const kept: Stamped = { [OWN]: chosen };
		const asked = await workstation(kept);
		expect(await local.syncDevice()).toBe(true);
		expect(local.readLocal(OWN, null)).toBe(false);
		expect(kept[OWN]).toEqual(chosen);
		// It went as a value kept before any check-in: stamp 0.
		expect(asked[0][OWN]).toEqual({ v: true, at: 0 });
		// And what this device sends from now on beats nothing.
		expect(local.localStamped()[OWN]).toEqual(chosen);
		expect(await local.syncDevice()).toBe(true);
		expect(kept[OWN]).toEqual(chosen);
		expect(local.readLocal(OWN, null)).toBe(false);
	});

	it('reaches the workstation at the load’s check-in, so another device’s SHOW reads ON too', async () => {
		flagged();
		const local = await load();
		const kept: Stamped = {};
		await workstation(kept);
		expect(await local.syncDevice()).toBe(true);
		expect(kept[OWN]).toEqual({ v: true, at: 0 });
		expect(kept[SHARED]).toEqual({ v: false, at: 0 });
	});

	it('settles nothing where the flag is missing, or the player’s key is already there', async () => {
		storage.setItem(SHARED, 'false');
		let local = await load();
		expect(storage.getItem(OWN)).toBeNull();
		expect(local.localStamped()[OWN]).toBeUndefined();

		storage.m.clear();
		flagged();
		storage.setItem(OWN, 'false');
		storage.setItem(STAMPS, JSON.stringify({ [OWN]: 400 }));
		local = await load();
		expect(local.localStamped()[OWN]).toEqual({ v: false, at: 400 });
	});

	it('leaves a removal this device holds stamped, so it reaches the workstation and the player’s first open writes ON', async () => {
		flagged();
		// An older build's RESET a minute ago, not yet checked in, over an OFF the workstation kept an hour ago.
		const reset = Date.now() - 60_000;
		storage.setItem(STAMPS, JSON.stringify({ [OWN]: reset }));
		const local = await load();
		const { playerCursorOn } = await import('$lib/reader/cursor');
		const kept: Stamped = { [OWN]: { v: false, at: Date.now() - 3_600_000 } };
		await workstation(kept);
		expect(await local.syncDevice()).toBe(true);
		expect(kept[OWN]).toEqual({ v: null, at: reset });
		expect(storage.getItem(OWN)).toBeNull();
		expect(playerCursorOn()).toBe(true);
		expect(await local.syncDevice()).toBe(true);
		expect(kept[OWN].v).toBe(true);
		expect(kept[OWN].at).toBeGreaterThan(reset);
	});

	it('settles once per load: a removal the workstation hands back is not written over, nor sent again, in that load or the next', async () => {
		vi.useFakeTimers();
		// syncSoon's check-in runs only in a page.
		vi.stubGlobal('window', globalThis);
		flagged();
		const local = await load();
		const { readValue } = await import('$lib/settings/stamped');
		// An older build's RESET removed the player's key and stamped it (before resets wrote the default out).
		const removal = { v: null, at: Date.now() - 60_000 };
		const kept: Stamped = { [OWN]: removal };
		const asked = await workstation(kept);
		let ownWrites = 0;
		const setItem = storage.setItem;
		storage.setItem = (k: string, v: string) => {
			if (k === OWN) ownWrites++;
			setItem(k, v);
		};
		// SETTINGS' listener reads its store again on every change.
		const heard: string[] = [];
		const stop = local.onLocalChange((k) => {
			heard.push(k);
			local.readLocal(OWN, null);
		});
		try {
			expect(await local.syncDevice()).toBe(true);
			expect(heard).toEqual([OWN]);
			expect(storage.getItem(OWN)).toBeNull();
			// Back to the readers' answer, as before the settle, until the player's first open.
			const { DEVICE_KEYS } = await import('$lib/settings/catalog');
			const store = Object.fromEntries(
				DEVICE_KEYS.flatMap((k) => {
					const v = local.readLocal<Json | undefined>(k, undefined);
					return v === undefined ? [] : [[k, v]];
				})
			);
			expect(readValue('anime.cursor', store)).toBe(false);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(asked).toHaveLength(1);
			expect(ownWrites).toBe(0);
			expect(storage.getItem(OWN)).toBeNull();
		} finally {
			stop();
			storage.setItem = setItem;
		}
		// The next load finds the removal's stamp held: nothing to settle, and nothing sent that beats it.
		const next = await load();
		expect(next.readLocal(OWN, null)).toBeNull();
		const sent = await workstation(kept);
		expect(await next.syncDevice()).toBe(true);
		expect(sent[0][OWN]).toEqual(removal);
		expect(storage.getItem(OWN)).toBeNull();
		expect(kept[OWN]).toEqual(removal);
	});

	it('the player’s first open over a removal handed back writes ON stamped now, which the workstation keeps', async () => {
		flagged();
		const local = await load();
		const { playerCursorOn } = await import('$lib/reader/cursor');
		const removal = { v: null, at: Date.now() - 60_000 };
		const kept: Stamped = { [OWN]: removal };
		await workstation(kept);
		expect(await local.syncDevice()).toBe(true);
		expect(storage.getItem(OWN)).toBeNull();
		expect(playerCursorOn()).toBe(true);
		expect(await local.syncDevice()).toBe(true);
		expect(kept[OWN].v).toBe(true);
		expect(kept[OWN].at).toBeGreaterThan(removal.at);
		expect(storage.getItem(OWN)).toBe('true');
	});
});
