import { resolve } from '$app/paths';
import { answerTimeout, RETRY_MS } from './pending-highlights';

/**
 * Reading done offline (doc/OFFLINE.md, "Reading offline doesn't lose stats").
 * Every progress event is kept in this browser's storage, with the time it
 * happened, before it is sent, and let go once the workstation has it. What is
 * left is sent on opening the app, every few seconds while anything waits, on
 * coming back to the tab and when the browser comes back online. The server
 * logs each at its own time, never lets one move progress backwards, and
 * records an event it already has only once (each carries the device's own id,
 * `eventId`).
 */
const KEY = 'tsundoku.pending';
const MAX = 2000;
/** One tab sends the queue at a time (`flushPending`). */
const LOCK = 'tsundoku.pending';

function read(): string[] {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
	} catch {
		return [];
	}
}

function write(items: string[]): void {
	try {
		if (items.length) localStorage.setItem(KEY, JSON.stringify(items.slice(-MAX)));
		else localStorage.removeItem(KEY);
	} catch {
		// Storage refused: this event is lost, as it would have been before.
	}
}

export function queuePending(body: string): void {
	write([...read(), body]);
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

/** One kept event let go, the first copy of it: the server has it. */
function letGo(body: string): void {
	const items = read();
	const at = items.indexOf(body);
	if (at < 0) return;
	items.splice(at, 1);
	write(items);
}

/** The server's own answer to a reading event: JSON, never a page served in its place. */
const taken = (res: Response) =>
	res.ok && (res.headers.get('content-type') ?? '').includes('application/json');

/** Events sent and not yet answered: a flush leaves them to their own send. */
const sending = new Set<string>();

/**
 * Sends one reading event, and answers the server's response, or null when
 * the server wasn't reached or didn't answer in time.
 *
 * The event is kept *first*, on every edition, and let go only once the
 * server has it. In the web edition the server runs in the leading tab
 * (doc/WEB-EDITION.md), so a tab closed right after a chapter's last page takes
 * the FINISH on its way with it; on a computer the answer can stall (a
 * workstation asleep, a tunnel that dropped the connection without closing
 * it), and a page closed meanwhile took the event with it. Either way the next
 * start, or this tab's own timer, sends what is left. An event the server took
 * whose answer never came is sent again, and recorded once.
 */
export async function postReading(body: string, web = __WEB_EDITION__): Promise<Response | null> {
	queuePending(body);
	sending.add(body);
	const wait = answerTimeout();
	try {
		const res = await fetch(resolve('/api/reading'), {
			method: 'POST',
			body,
			headers: { 'content-type': 'application/json' },
			// In the web edition the server is this tab: nothing to keep alive,
			// and Firefox sends a keepalive request past the service worker
			// (web/keepalive.js).
			keepalive: !web,
			signal: wait.signal
		});
		// Only the server's own answer lets go of it: a page served in its
		// place (a request that missed the service worker) took nothing.
		if (taken(res) || refusedForGood(res.status)) letGo(body);
		else keepTrying();
		return res;
	} catch {
		// Offline, or no answer in time: kept on the device with its own time,
		// and sent when the workstation answers again (doc/OFFLINE.md).
		keepTrying();
		return null;
	} finally {
		wait.clear();
		sending.delete(body);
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
	/** Text: the character in the paragraph, and how many paragraphs there are. */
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
 * rather than left to block the rest behind it: a 4xx about the event itself
 * (an entry since removed, a series hidden again, a body the server can't
 * read). Everything else keeps the queue for the next try: a 5xx or no answer
 * is the workstation not ready yet, which is the very case the queue exists
 * for, and a 401, 403, 408 or 429 says something about this browser or this
 * moment, not about the event.
 */
export function refusedForGood(status: number): boolean {
	return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
}

let retry: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function onReturn() {
	if (document.visibilityState === 'visible') void flushPending();
}
/** A workstation waking fires no event: while anything waits, it is asked again. */
function keepTrying() {
	retry ??= setTimeout(() => {
		retry = undefined;
		void flushPending();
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

type Locks = {
	request(
		name: string,
		o: { ifAvailable: boolean },
		f: (lock: unknown) => Promise<void>
	): Promise<void>;
};

const deviceOffline = () =>
	(globalThis.navigator as { onLine?: boolean } | undefined)?.onLine === false;

/** One kept event sent, within its time: whether the server took it, and whether it was new to it. */
async function sendOne(body: string): Promise<'new' | 'repeat' | 'refused' | 'stop'> {
	const wait = answerTimeout();
	try {
		const res = await fetch(resolve('/api/reading'), {
			method: 'POST',
			body,
			headers: { 'content-type': 'application/json' },
			signal: wait.signal
		});
		if (taken(res)) {
			const answer = (await res.json().catch(() => null)) as { repeat?: boolean } | null;
			return answer?.repeat ? 'repeat' : 'new';
		}
		return refusedForGood(res.status) ? 'refused' : 'stop';
	} catch {
		return 'stop';
	} finally {
		wait.clear();
	}
}

/** Send what was kept, oldest first; stop at the first that doesn't go through. */
async function sendAll(): Promise<number> {
	let count = 0;
	for (;;) {
		const next = read().find((b) => !sending.has(b));
		if (next === undefined) return count;
		const got = await sendOne(next);
		if (got === 'stop') return count;
		letGo(next);
		// A repeat changed nothing on the server, so nothing on screen waits on it.
		if (got === 'new') count++;
	}
}

let flushing = false;

/**
 * Send what was kept. Answers how many events the server took that it didn't
 * already have. An event still on its way in `postReading` is left to it.
 *
 * One sender at a time: in this tab by a flag, and across tabs by a lock where
 * the browser has one. A plain-http address (a phone reading a computer's app)
 * has no `navigator.locks`, which needs a secure context, so two tabs there can
 * send one event at once; the workstation records it once all the same (its
 * id), and the lock only spares the traffic. Whatever is left when it ends
 * keeps the trying going, and nothing left ends it.
 */
export async function flushPending(): Promise<number> {
	if (flushing) return 0;
	flushing = true;
	let count = 0;
	try {
		// Said to be offline on a computer: asking would only fail, and the
		// timer and the `online` event are still there. The web edition's
		// server is this browser, so it is always asked.
		if (!__WEB_EDITION__ && deviceOffline()) return 0;
		const device = globalThis.navigator as { locks?: Locks } | undefined;
		if (device?.locks)
			await device.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
				// Another tab is sending: this one's timer comes back to it.
				if (lock) count = await sendAll();
			});
		else count = await sendAll();
		return count;
	} catch {
		return count;
	} finally {
		flushing = false;
		if (read().length) keepTrying();
		else stopTrying();
	}
}

if (typeof window !== 'undefined') addEventListener('online', () => void flushPending());
