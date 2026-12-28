import { resolve } from '$app/paths';
import { send, type Sent } from '$lib/net/send';
import {
	arrival,
	flushOutbox,
	keepTrying,
	outboxStore,
	registerKind,
	sendingItself,
	serial,
	type OutboxItem
} from './outbox';

/**
 * Reading done offline (doc/OFFLINE.md, "Reading offline doesn't lose stats"):
 * the reading kind of the device's outbox (`./outbox`, "Writes that wait").
 * Every progress event is kept on the device, with the time it happened,
 * before it is sent, and let go once the workstation has it. What is left is
 * sent by the outbox's one sender: on opening the app, every few seconds while
 * anything waits, on coming back to the tab and when the browser comes back
 * online. The server logs each at its own time, never lets one move progress
 * backwards, and records an event it already has only once (each carries the
 * device's own id, `eventId`).
 *
 * **The doorstep.** An event is first written to `localStorage`
 * (`tsundoku.pending`), synchronously, and the outbox takes what is there into
 * its store at each pass: read, put, then remove. A page going away
 * (`pagehide`) can write nothing else in time: an IndexedDB write started
 * there is not promised to finish, and `localStorage` is written before the
 * call returns. So every event goes in by the doorstep, and none is ever only
 * in memory; one sent and answered before the next pass never reaches the
 * store at all. A device updated with events already waiting there loses none:
 * the first pass takes them in. Where the store can't be opened (storage
 * refused), the events are sent from the doorstep itself, as they were before
 * the outbox, and are never lost to it.
 */
const KEY = 'tsundoku.pending';
/**
 * What the doorstep holds at most: only what no pass could take in yet (a
 * store refused, or a page that never came back online). At the bound a new
 * event is not kept, except a FINISH, which takes the place of the newest
 * event that isn't one: a finished chapter outweighs one more page's time.
 */
const MAX = 2000;

function read(): string[] {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
	} catch {
		return [];
	}
}

function write(items: string[]): void {
	try {
		if (items.length) localStorage.setItem(KEY, JSON.stringify(items));
		else localStorage.removeItem(KEY);
	} catch {
		// Storage refused: this event is lost, as it would have been before.
	}
}

const isFinish = (body: string) => /"kind":"finish"/.test(body);

/** Kept on the doorstep, synchronously: what a page going away can still do. */
export function queuePending(body: string): void {
	const items = read();
	if (items.length >= MAX) {
		if (!isFinish(body)) return;
		const last = items.findLastIndex((b) => !isFinish(b));
		if (last < 0) return;
		items.splice(last, 1);
	}
	write([...items, body]);
}

/**
 * A reading event's id, made on the device when the event is built and sent
 * inside its body (`id`), so the workstation records it once however many times
 * it arrives (doc/READING-LOG.md). 32 hex digits: `crypto.randomUUID` is not
 * there on plain http, which is how a phone reads a computer's app.
 */
export const eventId = (): string =>
	[...crypto.getRandomValues(new Uint8Array(16))]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');

/**
 * An event's key on the outbox: `reading:<id>`. An event kept before events
 * had ids is keyed by its whole body, which is as unique: the same event
 * taken in twice is the one item.
 */
function keyOf(body: string): string {
	const id = (parse(body) as { id?: unknown } | null)?.id;
	return typeof id === 'string' && id ? `reading:${id}` : `reading:${body}`;
}

function parse(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

/** One kept event let go from the doorstep, the first copy of it: the server has it. */
function letGo(body: string): void {
	const items = read();
	const at = items.indexOf(body);
	if (at < 0) return;
	items.splice(at, 1);
	write(items);
}

/** The event let go wherever it waits: the doorstep, and the store if a pass took it in. */
async function settled(body: string): Promise<void> {
	letGo(body);
	const key = keyOf(body);
	await serial(key, () => outboxStore().remove(key)).catch(() => undefined);
}

/** The server's own answer to a reading event: JSON, never a page served in its place. */
const taken = (a: Sent) =>
	a.ok && /application\/json/.test(a.res?.headers.get('content-type') ?? '');

/** Events sent and not yet answered: a pass leaves them to their own send. */
const sending = new Set<string>();

const READING = () => resolve('/api/reading');

/**
 * Sends one reading event, and answers the server's response, or null when
 * the server wasn't reached or didn't answer in time (`send`'s limit).
 *
 * The event is kept *first*, on every edition, and let go only once the
 * server has it. In the web edition the server runs in the leading tab
 * (doc/WEB-EDITION.md), so a tab closed right after a chapter's last page takes
 * the FINISH on its way with it; on a computer the answer can stall (a
 * workstation asleep, a tunnel that dropped the connection without closing
 * it), and a page closed meanwhile took the event with it. Either way the next
 * start, or the outbox's own timer, sends what is left. An event the server
 * took whose answer never came is sent again, and recorded once.
 */
export async function postReading(body: string, web = __WEB_EDITION__): Promise<Response | null> {
	queuePending(body);
	sending.add(body);
	const key = keyOf(body);
	sendingItself(key, true);
	try {
		const a = await send(READING(), {
			method: 'POST',
			body,
			headers: { 'content-type': 'application/json' },
			// In the web edition the server is this tab: nothing to keep alive,
			// and Firefox sends a keepalive request past the service worker
			// (web/keepalive.js).
			keepalive: !web
		});
		// Only the server's own answer lets go of it: a page served in its
		// place (a request that missed the service worker) took nothing.
		if (taken(a) || refusedForGood(a.redirected ? null : a.status)) await settled(body);
		// Offline, or no answer in time: kept on the device with its own time,
		// and sent when the workstation answers again (doc/OFFLINE.md).
		else keepTrying();
		return a.status === null ? null : a.res;
	} finally {
		sending.delete(body);
		sendingItself(key, false);
	}
}

/**
 * The reader closing (`pagehide`): a beacon, which outlives the page. In the
 * web edition the server goes with the page, so the event is kept for the
 * next start instead; a beacon as well could be taken twice.
 */
export function closeReading(body: string, online: boolean, web = __WEB_EDITION__): void {
	if (web) return queuePending(body);
	const sent =
		online &&
		navigator.sendBeacon?.(resolve('/api/reading'), new Blob([body], { type: 'application/json' }));
	if (!sent) queuePending(body);
}

/** What a reader or the player says of where it is; `sendProgress` adds the rest. */
export type ProgressFields = {
	seriesId: number;
	entryId: number;
	/** A page, a text's paragraph, or an episode's second. */
	page: number;
	/**
	 * Text: the character in the paragraph, and how many paragraphs there are.
	 * The vertical strip: how far down the page the reading line is, in
	 * ten-thousandths, with the page in it (`storedPlace`, strip-place.ts);
	 * `total` is the text's alone.
	 */
	offset?: number;
	total?: number;
	/** An episode's length in seconds, once the player knows it. */
	length?: number;
	durationMs: number;
};

/**
 * The one progress send of the image reader, the text reader and the player,
 * on every edition (doc/OFFLINE.md, "Reading offline doesn't lose stats"). It
 * adds the moment and the event's id, and answers the server's response, or
 * null when it wasn't reached, didn't answer in time, or `leaving`.
 *
 * `leaving` is the page itself going (`pagehide`, or a navigation that unloads
 * it): the event goes by `closeReading`, which outlives the page. Any other
 * event, a close on an in-app move included, is posted and kept until the
 * workstation has it.
 */
export async function sendProgress(
	kind: 'open' | 'page' | 'finish' | 'close',
	fields: ProgressFields,
	{ leaving = false } = {}
): Promise<Response | null> {
	const { seriesId, entryId, ...rest } = fields;
	const body = JSON.stringify({ id: eventId(), seriesId, entryId, kind, ...rest, at: Date.now() });
	if (leaving) {
		closeReading(
			body,
			(globalThis.navigator as { onLine?: boolean } | undefined)?.onLine !== false
		);
		return null;
	}
	return postReading(body);
}

/**
 * Whether an answer means this event will never be taken, so it is dropped
 * rather than left to block the rest behind it: the outbox's one classifier
 * (`arrival`) calling it refused. A 4xx about the event itself (an entry
 * since removed, a series hidden again, a body the server can't read) is;
 * a 5xx, no answer, and a 401, 403, 408 or 429, which say something about
 * this browser or this moment and not about the event, are not.
 */
export function refusedForGood(status: number | null): boolean {
	return arrival(status, 0, false).do === 'refused';
}

/** One kept event sent, within its time: whether the server took it, and whether it was new to it. */
async function sendOne(body: string): Promise<'new' | 'repeat' | 'refused' | 'stop'> {
	const a = await send(READING(), {
		method: 'POST',
		body,
		headers: { 'content-type': 'application/json' }
	});
	if (taken(a)) return (a.body as { repeat?: boolean } | null)?.repeat ? 'repeat' : 'new';
	return refusedForGood(a.redirected ? null : a.status) ? 'refused' : 'stop';
}

/** How many events the server took that it didn't already have, over every pass in this tab. */
let tookNew = 0;
/** Set by a pass whose store refused a put: its events are sent from the doorstep. */
let storeRefused = false;

/** What waits on the doorstep comes into the store: read, put, then remove. */
async function intake(): Promise<void> {
	storeRefused = false;
	const store = outboxStore();
	const now = Date.now();
	for (const [i, body] of read().entries()) {
		// One being sent by its own `postReading`: its answer decides it.
		if (sending.has(body)) continue;
		const key = keyOf(body);
		const at = Number((parse(body) as { at?: unknown } | null)?.at);
		try {
			await serial(key, () =>
				store.put({
					key,
					kind: 'reading',
					url: READING(),
					body,
					// When it happened, so it goes in its place among every kind's writes.
					at: Number.isFinite(at) ? at : now + i / 1000,
					tries: 0,
					refused: null
				})
			);
		} catch {
			storeRefused = true;
			return;
		}
		letGo(body);
	}
}

/** The events on the doorstep sent from there, oldest first, stopping at the first that doesn't go. */
async function sendDoorstep(): Promise<void> {
	for (;;) {
		const next = read().find((b) => !sending.has(b));
		if (next === undefined) return;
		const got = await sendOne(next);
		if (got === 'stop') return;
		letGo(next);
		// A repeat changed nothing on the server, so nothing on screen waits on it.
		if (got === 'new') tookNew++;
	}
}

registerKind('reading', {
	intake,
	waitsOutside: () => read().length > 0,
	pass: () => {
		let stopped = false;
		return {
			async send(item: OutboxItem) {
				if (sending.has(item.body as string)) return 'skip';
				const got = await sendOne(item.body as string);
				if (got === 'stop') {
					stopped = true;
					return 'stop';
				}
				await serial(item.key, () => outboxStore().remove(item.key)).catch(() => undefined);
				if (got === 'new') tookNew++;
				return 'moved';
			},
			async end() {
				// The store refused what the doorstep holds: sent from there, as before
				// the outbox. Never lost to a store that won't open.
				if (storeRefused && !stopped) await sendDoorstep();
			}
		};
	}
});

/**
 * Send what was kept: the outbox's one pass, every kind on it. Answers how
 * many reading events the server took that it didn't already have, so the
 * caller can refresh only then. An event still on its way in `postReading`
 * is left to it. While a pass is out it adds nothing (as it never did), unless
 * [again]: the layout's, for the connection back, asks for one more pass.
 *
 * One sender at a time: in this tab by a flag, and across tabs by a lock where
 * the browser has one. A plain-http address (a phone reading a computer's app)
 * has no `navigator.locks`, which needs a secure context, so two tabs there can
 * send one event at once; the workstation records it once all the same (its
 * id), and the lock only spares the traffic.
 */
export async function flushPending({ again = false } = {}): Promise<number> {
	const before = tookNew;
	await flushOutbox({ again });
	return tookNew - before;
}
