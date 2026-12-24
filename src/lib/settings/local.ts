import { DEVICE_KEYS, deviceKind, valueDef, type DeviceKind, type Json } from './catalog.ts';
import type { Stamped } from './stamped.ts';

/**
 * This device's settings, in its browser (doc/SETTINGS.md, "Devices").
 * Every reader reads and writes them here, so each change is stamped
 * and the workstation's copy follows: the readers keep working offline, and
 * the SETTINGS page can show and change another device's. Storage can be
 * refused (a private window): a setting then lasts the visit, as before.
 */

const ID_KEY = 'tsundoku.device';
const STAMPS_KEY = 'tsundoku.device.stamps';
/**
 * What a browser kept under the older, unstamped keys, for the workstation
 * to take once (anime/choices.ts).
 */
const LEGACY = /^tsundoku:anime:(?:\d+:)?(audio|subs|subsize)$/;

function get(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function put(key: string, v: string | null): void {
	try {
		if (v === null) localStorage.removeItem(key);
		else localStorage.setItem(key, v);
	} catch {
		// Refused storage: the visit's only.
	}
}

/**
 * Set by older builds once they had carried the readers' cursor answer over to
 * the player, whether there was one or not (src/lib/reader/cursor.ts). Not a
 * setting: no row shows it and the check-in never sends it.
 */
export const CURSOR_CARRIED_KEY = 'tsundoku:anime:cursor.carried';

/**
 * A device an older build carried for, with no player's key, plays ON
 * (`playerCursorOn`), while the player's key, absent, would read the readers'
 * (`fallbackKey`): their OFF there made SETTINGS' row, MORE's count and every
 * other device's view of this one say OFF. So the ON is written here, once per
 * load, when this module is first read: before SETTINGS, MORE, the player or
 * the check-in reads a store (doc/SETTINGS.md, "03"). Stamp 0, as a value kept
 * before the first check-in: it is nobody's choice, so a choice made for this
 * device elsewhere wins over it. Written straight to storage, without a
 * check-in of its own (the load's check-in carries it) and before anyone can
 * be listening.
 *
 * Only a key with no stamp at all is settled. An absent key with a stamp is a
 * removal (an older build's RESET, or one the workstation handed back), and a
 * removal is somebody's choice: stamp 0 written over it would lose to an older
 * value the workstation holds. It is left to the check-in, which sends it or
 * takes the workstation's, and the row reads the readers' key until the
 * player's first open writes ON stamped now, which outlives the removal. Nor is
 * ON written under the removal's own stamp: the workstation keeps its removal
 * on that tie and hands nothing back, so this device alone would read ON.
 */
function settleCursorCarry(): void {
	const key = valueDef('anime.cursor').key;
	// Read as `playerCursorOn` reads them, so the two decide this one way.
	if (!readLocal<boolean>(CURSOR_CARRIED_KEY, false)) return;
	if (readLocal<boolean | null>(key, null) !== null) return;
	if (stamps()[key] !== undefined) return;
	put(key, 'true');
	put(STAMPS_KEY, JSON.stringify({ ...stamps(), [key]: 0 }));
}

export function readLocal<T>(key: string, fallback: T): T {
	const v = get(key);
	if (v === null) return fallback;
	try {
		return JSON.parse(v) as T;
	} catch {
		return fallback;
	}
}

function stamps(): Record<string, number> {
	return readLocal<Record<string, number>>(STAMPS_KEY, {});
}

settleCursorCarry();

type Listener = (key: string) => void;
const listeners = new Set<Listener>();
/** A key changed here or from the workstation: the SETTINGS page redraws its row. */
export function onLocalChange(fn: Listener): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/**
 * A device setting changed: stored, stamped now, and sent to the workstation
 * soon. Undefined resets it, which is kept as a stamped removal so the reset
 * reaches the workstation too.
 */
export function writeLocal(key: string, value: Json | undefined, now = Date.now()): void {
	put(key, value === undefined || value === null ? null : JSON.stringify(value));
	if (DEVICE_KEYS.includes(key)) {
		put(STAMPS_KEY, JSON.stringify({ ...stamps(), [key]: now }));
		syncSoon();
	}
	for (const fn of listeners) fn(key);
}

/** This browser's id, made on first use: a device is its browser, there are no accounts. */
export function deviceId(): string {
	let id = get(ID_KEY);
	if (!id) {
		id =
			typeof crypto !== 'undefined' && 'randomUUID' in crypto
				? crypto.randomUUID()
				: Array.from({ length: 4 }, () => Math.random().toString(16).slice(2, 10)).join('-');
		put(ID_KEY, id);
	}
	return id;
}

export function thisKind(): DeviceKind {
	return deviceKind({
		width: Math.min(screen.width, innerWidth || screen.width),
		coarse: matchMedia('(pointer: coarse)').matches,
		// The app's own user agent is the one sure sign of a TV (doc/ANDROID.md):
		// the screen alone can't tell one from a pointerless desktop.
		ua: typeof navigator === 'undefined' ? '' : navigator.userAgent
	});
}

/** Every device key as stored here, with its stamp; an unstamped value has stamp 0. */
export function localStamped(): Stamped {
	const at = stamps();
	const out: Stamped = {};
	for (const k of DEVICE_KEYS) {
		const raw = get(k);
		if (raw === null && at[k] === undefined) continue;
		let v: Json;
		try {
			v = raw === null ? null : (JSON.parse(raw) as Json);
		} catch {
			continue;
		}
		out[k] = { v, at: at[k] ?? 0 };
	}
	return out;
}

/** Take what the workstation has newer: stored with its stamp, so it isn't sent back as new. */
export function applyNewer(newer: Stamped): string[] {
	const at = stamps();
	const changed: string[] = [];
	for (const [k, e] of Object.entries(newer)) {
		if (!DEVICE_KEYS.includes(k)) continue;
		put(k, e.v === null ? null : JSON.stringify(e.v));
		at[k] = e.at;
		changed.push(k);
	}
	if (changed.length) put(STAMPS_KEY, JSON.stringify(at));
	for (const k of changed) for (const fn of listeners) fn(k);
	return changed;
}

function legacyKeys(): Record<string, Json> {
	const out: Record<string, Json> = {};
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const k = localStorage.key(i);
			if (k && LEGACY.test(k)) out[k] = readLocal<Json>(k, null);
		}
	} catch {
		// Refused storage: nothing kept to hand over.
	}
	return out;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let syncing: Promise<boolean> | null = null;

function syncSoon() {
	if (typeof window === 'undefined') return;
	if (timer) clearTimeout(timer);
	timer = setTimeout(() => void syncDevice(), 1500);
}

/**
 * Check in with the workstation: send this device's record, take what's
 * newer there. Offline, or the workstation not answering, it waits for the
 * next change, the next load, or the network coming back. Resolves whether
 * it reached the workstation.
 */
export function syncDevice(o: { register?: boolean } = {}): Promise<boolean> {
	if (syncing && !o.register) return syncing;
	syncing = (async () => {
		try {
			const legacy = legacyKeys();
			const res = await fetch('/api/devices/sync', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				keepalive: true,
				body: JSON.stringify({
					id: deviceId(),
					kind: thisKind(),
					settings: localStamped(),
					legacy,
					// SETTINGS lists this device even with nothing changed yet.
					register: !!o.register
				})
			});
			if (!res.ok) return false;
			const body = (await res.json()) as { newer: Stamped };
			applyNewer(body.newer);
			// Handed over: the workstation keeps them now (anime/choices.ts).
			for (const k of Object.keys(legacy)) put(k, null);
			return true;
		} catch {
			return false;
		} finally {
			syncing = null;
		}
	})();
	return syncing;
}
