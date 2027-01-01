/**
 * The device's outbox (doc/OFFLINE.md, "Writes that wait"): every write that
 * can't reach the workstation waits here, survives the app being closed, and
 * is sent at the next connection with no further press. The app's layout
 * starts the send, so it doesn't depend on the screen that made the write
 * being open. "Can't reach the workstation" is more than the device being
 * offline: a request that comes back with nothing, in time or at all, waits
 * here too.
 *
 * One mechanism for every kind of write on it, each kind adding only what is
 * its own:
 * - **an item** names its own address and body, its key and its kind
 *   (`reading`, `highlight`, `save`). One item per key: a later write under
 *   the key replaces the waiting one, so two presses are one item.
 * - **one store**: this browser's IndexedDB (`QueueStore`).
 * - **one classifier** of answers (`arrival`), one table for every kind.
 * - **one sender** (`flushOutbox`): oldest first, one at a time in this tab
 *   by a flag and across tabs by a lock (`navigator.locks`), where the browser
 *   has one.
 * - **one timer** that runs only while anything waits (`keepTrying`), and a
 *   return-to-the-tab listener beside it.
 * - **one channel** to the other tabs (`BroadcastChannel`), so a write one tab
 *   made and another sent is drawn as sent in both.
 * - **one chain per key** (`serial`, a line of `$lib/in-line`'s own), so two
 *   changes to one item never race.
 *
 * **It sends once** by two things together: one item per key here, and a
 * workstation that answers the same write asked again with the one already
 * made (one highlight per page, one reading per event id, a rating set rather
 * than added). That is what makes a resend safe: a tab that dies between the
 * POST and the removal, a reload mid-send, or two tabs sending at once all
 * reach it twice and leave one.
 *
 * **Nothing a reader must not leave behind is in here.** No item holds a
 * title, and a hidden series, reveal and incognito never queue (`mayQueue`).
 */

import { ANSWER_MS, answerTimeout } from '$lib/net/send';
import { editionHere } from '$lib/web/room';
import { mayLeave, type PrivacyFacts } from './privacy';
import { makeLine } from '$lib/in-line';

export { ANSWER_MS, answerTimeout };

export type RefusedWhy = 'gone' | 'source' | 'refused';
export type OutboxKind = 'reading' | 'highlight' | 'save';

/** What every item on the outbox has; each kind adds its own fields. */
export interface OutboxItem {
	/** One item per key: `reading:<id>`, a highlight's `keepKey`/`quoteKey`, a save's `rating:<series>`. */
	key: string;
	/** Absent on an item kept before the outbox had kinds: those were all highlights. */
	kind?: OutboxKind;
	/** Where it goes and what it says, as the online write would have sent it. */
	url: string;
	body: unknown;
	at: number;
	tries: number;
	/** Not tried again before this (ms): a highlight's source that failed. */
	after?: number;
	/** Set when the workstation refused it: kept only until the reader has been told. */
	refused: RefusedWhy | null;
}

export const kindOf = (item: Pick<OutboxItem, 'kind'>): OutboxKind => item.kind ?? 'highlight';

/** The little of IndexedDB the outbox uses, so its rules can be tested without one. */
export interface QueueStore<T extends OutboxItem = OutboxItem> {
	all(): Promise<T[]>;
	get(key: string): Promise<T | undefined>;
	put(item: T): Promise<void>;
	remove(key: string): Promise<void>;
}

/** How often a waiting item is tried: a workstation waking fires no event. */
export const RETRY_MS = 15_000;
/** A highlight's source that didn't send the page is asked again this many times, then told. */
export const SOURCE_TRIES = 3;

/**
 * What an answer means for the item and the ones behind it, for every kind
 * (doc/OFFLINE.md, "What an answer means"):
 * - `sent`: a 2xx. Done, remove it.
 * - `stop`: nothing can get through now; it and the rest wait for the next
 *   connection. No answer, a redirect (a page answering for the address), a
 *   5xx, and four 4xx that say something about this browser or this moment
 *   and nothing of the item: 401 (signed out), 403 (incognito is on now), 408
 *   (a proxy's time limit) and 429 (slow down). A proxy's 429 used to refuse
 *   a highlight for good and lose its words.
 * - `later`: a highlight's 502, its source that failed: it waits, the rest go
 *   on, and after `SOURCE_TRIES` it is refused (`sourceTries`).
 * - `refused`: it will never go: 404 and 410 are `gone` (the series or
 *   chapter was deleted, or hidden since), any other 4xx `refused`. Kept to
 *   be told, and the rest go on.
 */
export type Arrival =
	{ do: 'sent' } | { do: 'stop' } | { do: 'later' } | { do: 'refused'; why: RefusedWhy };

const FOR_NOW = [401, 403, 408, 429];

export function arrival(status: number | null, tries: number, sourceTries = true): Arrival {
	if (status === null || FOR_NOW.includes(status)) return { do: 'stop' };
	if (status >= 200 && status < 300) return { do: 'sent' };
	if (status === 502 && sourceTries)
		return tries + 1 >= SOURCE_TRIES ? { do: 'refused', why: 'source' } : { do: 'later' };
	if (status === 404 || status === 410) return { do: 'refused', why: 'gone' };
	if (status >= 400 && status < 500) return { do: 'refused', why: 'refused' };
	return { do: 'stop' };
}

/**
 * Whether a write may wait on this device at all. Never for a hidden series,
 * while reveal is on, or in incognito: the outbox is something left on the
 * tablet, and those leave nothing. The device cache asks the same
 * (`$lib/cache/device`'s keep functions): one rule, two users.
 */
export type { PrivacyFacts };
export const mayQueue: (f: PrivacyFacts) => boolean = mayLeave;

/**
 * The database keeps the name it had when only highlights waited in it, and
 * so do the lock and the channel, so a device updated with highlights waiting
 * finds them where they were. It is opened at version 2 because it holds more
 * than highlights now: a build from before the outbox opens it at version 1
 * and reads every item as a highlight, so it would post a reading event or a
 * save in a highlight's shape, have it refused and wipe it. At version 2 that
 * open fails (`VersionError`): an old build's tab (one left open through an
 * update, or a screen kept under an older build) can't list or send anything
 * here, never sees a reading event or a save, and its own highlight press
 * fails as a store that won't open, which it already says. The upgrade keeps
 * the store, and the highlights waiting in it.
 */
export const DB = 'tsundoku.highlights-queue';
const VERSION = 2;
const STORE = 'items';

function open(): Promise<IDBDatabase> {
	return new Promise((ok, no) => {
		const r = indexedDB.open(DB, VERSION);
		r.onupgradeneeded = () => {
			// From version 1: the highlights' store, kept with what waits in it.
			if (!r.result.objectStoreNames.contains(STORE))
				r.result.createObjectStore(STORE, { keyPath: 'key' });
		};
		// An old tab's connection holds the upgrade only to the end of its
		// transaction (it closes after each), so this one just waits for it.
		r.onblocked = () => undefined;
		r.onsuccess = () => {
			// A later version asking: this connection steps aside at once.
			r.result.onversionchange = () => r.result.close();
			ok(r.result);
		};
		r.onerror = () => no(r.error);
	});
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
	const db = await open();
	try {
		return await new Promise<T>((ok, no) => {
			const t = db.transaction(STORE, mode);
			const r = run(t.objectStore(STORE));
			// The transaction's end, not the request's: a write isn't kept until then.
			t.oncomplete = () => ok(r.result);
			t.onabort = t.onerror = () => no(t.error);
		});
	} finally {
		db.close();
	}
}

const indexedStore: QueueStore = {
	all: () => tx('readonly', (s) => s.getAll() as IDBRequest<OutboxItem[]>),
	get: (key) => tx('readonly', (s) => s.get(key) as IDBRequest<OutboxItem | undefined>),
	put: async (item) => void (await tx('readwrite', (s) => s.put(item))),
	remove: async (key) => void (await tx('readwrite', (s) => s.delete(key)))
};

let store: QueueStore = indexedStore;
/** The outbox's store: a kind reads and writes its items through it. */
export const outboxStore = (): QueueStore => store;

/** Every item, oldest first; none when the store can't be read. */
export async function everything(): Promise<OutboxItem[]> {
	try {
		return (await store.all()).sort((a, b) => a.at - b.at);
	} catch {
		return [];
	}
}

// ---- telling: this tab's listeners and the other tabs ------------------------------------------

/** What a change names of an item: all another tab hears. */
export type ItemRef = { key: string; kind?: OutboxKind; entry?: number };
export type OutboxChange = {
	/** The workstation's answer to each item it just took (what another tab hears of it, there). */
	sent: { item: ItemRef; answer: unknown }[];
	/** Refused by this pass: told once, where what was refused before is told on opening. */
	refused: ItemRef[];
	/**
	 * This tab's pass ended where the browser has no BroadcastChannel: what
	 * another tab sent meanwhile is named nowhere, and may have gone too. Never
	 * crosses to another tab.
	 */
	anyKey?: true;
};
const listeners = new Set<(c: OutboxChange) => void>();

/**
 * Told after anything changes; [sent] are the ones the workstation just took.
 * A pass in another tab of this app is told too, where the browser can say so.
 */
export function onOutboxChange(fn: (c: OutboxChange) => void): () => void {
	otherTabs();
	listeners.add(fn);
	return () => listeners.delete(fn);
}
/**
 * Something changed that this tab's screens re-read: an item put, taken back
 * or sent. Only [sent] and [refused] say what went; a put or a take-back names
 * nothing. [anyKey]: `OutboxChange`'s.
 */
export const changed = (sent: OutboxChange['sent'] = [], refused: ItemRef[] = [], anyKey = false) =>
	listeners.forEach((fn) => fn(anyKey ? { sent, refused, anyKey } : { sent, refused }));

/**
 * The other tabs of this app on this device. One tab's pass sends for all of
 * them (one sender, by the lock), and the outbox is the device's, so a tab
 * whose write another tab sent would otherwise say it waits until reloaded.
 * Null where the browser has no BroadcastChannel; those tabs re-read what
 * waits at each of their own passes instead (`flushOutbox`).
 */
let channel: BroadcastChannel | null | undefined;
function otherTabs(): BroadcastChannel | null {
	if (channel !== undefined) return channel;
	channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(DB);
	channel?.addEventListener('message', (e: MessageEvent<OutboxChange>) =>
		changed(e.data.sent, e.data.refused)
	);
	return channel;
}

/**
 * A pass's sent and refused, here and in the other tabs. [shared] is what the
 * other tabs hear of each sent item's answer: a kind whose answer names
 * something only this tab drew sends none.
 */
export function told(
	sent: OutboxChange['sent'],
	refused: ItemRef[] = [],
	shared: (s: OutboxChange['sent'][number]) => unknown = (s) => s.answer
) {
	changed(sent, refused);
	// A pass's closing word with nothing in it is for this tab's own screens.
	if (!sent.length && !refused.length) return;
	// A highlight's goes as it always went, by key and entry: no kind is a highlight.
	const ref = (i: ItemRef): ItemRef =>
		kindOf(i) === 'highlight'
			? { key: i.key, entry: i.entry }
			: { key: i.key, kind: i.kind, entry: i.entry };
	otherTabs()?.postMessage({
		sent: sent.map((s) => ({ item: ref(s.item), answer: shared(s) })),
		refused: refused.map(ref)
	} satisfies OutboxChange);
}

// ---- trying while anything waits ---------------------------------------------------------------

let retry: ReturnType<typeof setTimeout> | undefined;
let listening = false;
/** Bumped by a write, so a pass ending with nothing left can't stop that write's timer. */
let writes = 0;

function onReturn() {
	if (document.visibilityState === 'visible') void flushOutbox();
}
/** A workstation waking fires no event: while anything waits, it is asked again. */
export function keepTrying() {
	retry ??= setTimeout(() => {
		retry = undefined;
		// A pass already out restarts this timer as it ends: no second pass behind it.
		if (!sending) void flushOutbox();
	}, RETRY_MS);
	if (!listening && typeof document !== 'undefined') {
		document.addEventListener('visibilitychange', onReturn);
		listening = true;
	}
}
function stopTrying() {
	clearTimeout(retry);
	retry = undefined;
	if (listening) document.removeEventListener('visibilitychange', onReturn);
	listening = false;
}
/** A write went on the outbox: the trying starts, and a pass ending now leaves it going. */
export function wrote() {
	writes++;
	keepTrying();
}

/**
 * One store mutation at a time per key: a kind that takes an item back and
 * writes the one replacing it in the same tick, without awaiting the first,
 * must not find the item it is replacing, write nothing, and then be removed.
 * Nothing is held across a send, whose answer still reads the store while the
 * next write waits.
 */
let keyed = makeLine();
export function serial<T>(key: string, run: () => Promise<T>): Promise<T> {
	return keyed.run(key, run);
}

// ---- the kinds -------------------------------------------------------------------------------

/** What one item's send came to, for the items behind it. */
export type Went = 'moved' | 'stop' | 'skip';

/** One pass's sender for a kind: each of its items in turn, then `end`. */
export type KindPass = {
	send(item: OutboxItem): Promise<Went>;
	end?(): Promise<void> | void;
};
export type Kind = {
	/** Called before the store is listed, under the lock: what waits elsewhere comes in. */
	intake?(): Promise<void>;
	/** A pass's sender; [here]: the server runs in this very browser. */
	pass(here: boolean): KindPass;
	/** Whether anything of this kind still waits outside the store (`intake`'s doorstep). */
	waitsOutside?(): boolean;
};
const kinds = new Map<OutboxKind, Kind>();
/** A kind's module puts itself on the outbox as it loads; the layout loads every kind. */
export function registerKind(kind: OutboxKind, k: Kind): void {
	kinds.set(kind, k);
}

/** Keys a write is sending itself right now: a pass leaves them to it. */
const sendingNow = new Set<string>();
export function sendingItself(key: string, on: boolean): void {
	if (on) sendingNow.add(key);
	else sendingNow.delete(key);
}

const deviceOffline = () =>
	(globalThis.navigator as { onLine?: boolean } | undefined)?.onLine === false;
export { deviceOffline };

/**
 * [here]: the server runs in this very browser (a tab, THIS PHONE), so having
 * no network keeps nothing from it, and one item the server fails on says
 * nothing of the rest. A workstation that fails is not ready for any, so on a
 * computer the first `stop` ends the pass.
 */
async function sendAll(here: boolean): Promise<void> {
	for (const k of kinds.values()) await k.intake?.().catch(() => undefined);
	const passes = new Map<OutboxKind, KindPass>();
	for (const [kind, k] of kinds) passes.set(kind, k.pass(here));
	try {
		for (const item of await everything()) {
			if (item.refused || sendingNow.has(item.key)) continue;
			// An item of a kind this page didn't load waits for one that did.
			const p = passes.get(kindOf(item));
			if (!p) continue;
			const went = await p.send(item);
			if (went === 'stop' && !here) break;
		}
	} finally {
		for (const p of passes.values()) await p.end?.();
	}
}

type Locks = {
	request(
		name: string,
		o: { ifAvailable: boolean },
		f: (lock: unknown) => Promise<void>
	): Promise<void>;
};
let sending = false;
/** A flush asked for during a pass: it may have found what that pass's list didn't. */
let again = false;

async function pass(): Promise<void> {
	const device = globalThis.navigator as { locks?: Locks } | undefined;
	const here = editionHere() !== 'self';
	// Said to be offline: asking would only fail, and the timer is still there.
	if (!here && deviceOffline()) return;
	try {
		if (device?.locks)
			await device.locks.request(DB, { ifAvailable: true }, async (lock) => {
				// Another tab is sending: this one's timer comes back to it.
				if (lock) await sendAll(here);
			});
		else await sendAll(here);
	} catch {
		// Tried again by the timer, the next connection or the next open.
	}
}

/**
 * Send what waits, oldest first, one sender at a time: in this tab by a flag,
 * and across tabs by a lock where the browser has one (a plain-http address
 * doesn't, which is how a phone reads a computer's app; there the
 * workstation's own repeat rules still hold, and the lock only spares the
 * traffic). Whatever is left when it ends keeps the trying going, and nothing
 * left ends it.
 *
 * `again: false` is a nudge (a reader whose own event was just answered): it
 * starts a pass when none is out, and asks nothing of one that is, so a
 * workstation that stalls one write isn't asked twice for it.
 */
export async function flushOutbox({ again: ask = true } = {}): Promise<void> {
	if (sending) {
		// A press, or the connection back, may have found what this pass's list
		// didn't: one more pass after it. A nudge (`again: false`) adds nothing to
		// a pass already out.
		if (ask) again = true;
		return;
	}
	sending = true;
	try {
		do {
			again = false;
			await pass();
		} while (again);
	} finally {
		sending = false;
	}
	// No word from the other tabs here: what one of them sent is found by
	// re-reading the device, at this tab's own pass (its timer runs while its
	// write waits), and nothing names it.
	if (!otherTabs()) changed([], [], true);
	const wrote = writes;
	const waiting = (await everything()).some((i) => !i.refused);
	const outside = [...kinds.values()].some((k) => k.waitsOutside?.());
	if (waiting || outside) keepTrying();
	else if (wrote === writes) stopTrying();
}

// The browser back online: a nudge, since the layout's own flush on the same
// event asks for the pass after one that is out (`+layout.svelte`); this one
// covers a page with no layout of the app's. A task later, so the layout's
// goes first whichever module was loaded first: started before it, this one's
// pass would have the layout's ask for a second pass straight behind it.
if (typeof window !== 'undefined')
	addEventListener('online', () => setTimeout(() => void flushOutbox({ again: false })));

/**
 * Tests only: the rules without a browser's IndexedDB, and none of the last
 * case's trying. A kind's own `useQueueStore` clears its own state too.
 */
export function useOutboxStore(s: QueueStore) {
	store = s;
	stopTrying();
	sending = false;
	again = false;
	keyed = makeLine();
	sendingNow.clear();
}

/** Tests only: what has a timer or a listener running. */
export const trying = () => retry !== undefined;
