/**
 * The one place a page reaches tsundoku's Android app (`window.TsundokuTV`;
 * doc/ANDROID.md, "The bridge and its guard"). Every caller in `src/` goes
 * through here, and gets a promise whatever the app underneath speaks:
 *
 * - **The message transport** (an APK whose WebView has
 *   `WebViewCompat.addWebMessageListener`). The injected object has
 *   `postMessage` and dispatches `message` events. A call is the JSON string
 *   `{"id": n, "method": "servers", "args": []}`; its reply is
 *   `{"id": n, "value": "…"}` (a string, or null), matched by id, so two
 *   calls answered out of order each land on their own caller, and a reply
 *   whose id is not waited for is dropped. A call made with `send` carries no
 *   id and is answered with nothing. What the app says unasked (a probe's
 *   answer, the updater's state) has no id and a `kind`: a push.
 * - **The old JavaScript interface** (an APK from before the transport, or
 *   one on a WebView without the listener, which falls back to it). Its
 *   methods answer at once, and the answer is handed back in a promise. Its
 *   pushes arrive as `window.tsundokuProbe(origin, ok)` and
 *   `window.tsundokuAppUpdate(state)`, which this module installs while
 *   anything listens. A friend's TV can run such an APK against a computer
 *   serving these pages, and the update band drawn from `appUpdate` is the
 *   way that APK gets updated, so this shape is not optional.
 * - **No bridge** (a browser): every call is null at once.
 *
 * A call nobody answers (refused from a frame, lost to a navigation, a
 * bridge that hangs) is null after `CALL_TIMEOUT_MS`, so nothing waits on it
 * for ever. The app's own page (`android/app/src/main/assets/pair/`) cannot
 * import this, so it carries a copy; both are driven by the same stand-in,
 * `tests/app-bridge-stub.ts`, which is what keeps them one protocol.
 */

/**
 * How long a call waits for its reply before it is read as no answer: 10 s.
 * A read the app answers does so on its UI thread in milliseconds, and the
 * old interface's guard waits at most 2 s for the page's URL; a probe's
 * answer (up to 6 s) is a push, never a reply, so it is not bounded here.
 * Long enough for a busy TV, short enough that MORE › SERVERS or the
 * library's cell is never held by a refused or lost message.
 */
export const CALL_TIMEOUT_MS = 10_000;

/** What the app says unasked. */
export type Push =
	{ kind: 'probe'; origin: string; ok: boolean } | { kind: 'update'; state: unknown };

type Channel = {
	postMessage: (message: string) => void;
	addEventListener?: (type: 'message', listener: (event: { data: unknown }) => void) => void;
	onmessage?: ((event: { data: unknown }) => void) | null;
};

type Legacy = Record<string, unknown>;

type Shape = { kind: 'message'; channel: Channel } | { kind: 'legacy'; object: Legacy } | null;

type Hooks = {
	TsundokuTV?: unknown;
	tsundokuProbe?: (origin: string, ok: boolean) => void;
	tsundokuAppUpdate?: (state: unknown) => void;
};

const win = (): Hooks | null =>
	typeof window === 'undefined' ? null : (window as unknown as Hooks);

/** Which bridge this page has, read each time: the init order of a page is not ours. */
function shape(): Shape {
	const b = win()?.TsundokuTV;
	if (!b || (typeof b !== 'object' && typeof b !== 'function')) return null;
	const o = b as Partial<Channel> & Legacy;
	if (typeof o.postMessage === 'function') return { kind: 'message', channel: o as Channel };
	return { kind: 'legacy', object: o };
}

/** True when the page is inside the app, whichever shape its bridge has. */
export const hasBridge = (): boolean => shape() !== null;

/**
 * Which shape the bridge has: the message transport, the old JavaScript
 * interface, or none. A caller needs it only where the two differ in what
 * an older APK answers (`readServers`, src/lib/app/servers.ts).
 */
export const bridgeKind = (): 'message' | 'legacy' | null => shape()?.kind ?? null;

/** The answers still awaited, by id; one listener per channel. */
const waiting = new Map<number, (value: string | null) => void>();
let nextId = 1;
let heard: Channel | null = null;

const listeners: { [K in Push['kind']]: Set<(push: Extract<Push, { kind: K }>) => void> } = {
	probe: new Set(),
	update: new Set()
};

function deliver(push: Push) {
	for (const fn of [...listeners[push.kind]]) (fn as (p: Push) => void)(push);
}

/** A message from the app: a reply by its id, or a push by its kind. */
function received(data: unknown) {
	if (typeof data !== 'string') return;
	let m: unknown;
	try {
		m = JSON.parse(data);
	} catch {
		return;
	}
	if (!m || typeof m !== 'object') return;
	const msg = m as {
		id?: unknown;
		value?: unknown;
		kind?: unknown;
		origin?: unknown;
		ok?: unknown;
		state?: unknown;
	};
	if (typeof msg.id === 'number') {
		const done = waiting.get(msg.id);
		if (!done) return;
		waiting.delete(msg.id);
		done(typeof msg.value === 'string' ? msg.value : null);
		return;
	}
	if (msg.kind === 'probe' && typeof msg.origin === 'string' && typeof msg.ok === 'boolean')
		deliver({ kind: 'probe', origin: msg.origin, ok: msg.ok });
	else if (msg.kind === 'update' && msg.state && typeof msg.state === 'object')
		deliver({ kind: 'update', state: msg.state });
}

/** Listen on the channel once, however many callers there are. */
function listen(channel: Channel) {
	if (heard === channel) return;
	heard = channel;
	const on = (event: { data: unknown }) => {
		if (heard === channel) received(event?.data);
	};
	if (typeof channel.addEventListener === 'function') channel.addEventListener('message', on);
	else channel.onmessage = on;
}

/** A promise that is null after the bound if [answer] has not settled by then. */
function bounded(
	answer: Promise<string | null>,
	onTimeout?: () => void,
	ms = CALL_TIMEOUT_MS
): Promise<string | null> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			onTimeout?.();
			resolve(null);
		}, ms);
		answer.then(
			(v) => {
				clearTimeout(timer);
				resolve(v);
			},
			() => {
				clearTimeout(timer);
				resolve(null);
			}
		);
	});
}

/** The old interface's answer, read as the transport's: a string, or null. */
const asValue = (v: unknown): string | null =>
	v === undefined || v === null ? null : typeof v === 'string' ? v : String(v);

/**
 * Ask the app and wait for its answer: a string, or null for no bridge, no
 * such method, an error, or no answer within `CALL_TIMEOUT_MS`.
 */
export function call(method: string, ...args: unknown[]): Promise<string | null> {
	return callWithin(CALL_TIMEOUT_MS, method, ...args);
}

/**
 * [call] with its own bound, for a call the app answers only once it has
 * been to the network (KEEP ON PHONE's `keep` and `keepSweep`, which read a
 * computer's plan first): 10 s is a read's bound, not a download's.
 */
export function callWithin(ms: number, method: string, ...args: unknown[]): Promise<string | null> {
	const s = shape();
	if (!s) return Promise.resolve(null);
	if (s.kind === 'legacy') {
		const fn = s.object[method];
		if (typeof fn !== 'function') return Promise.resolve(null);
		try {
			// Called now, so its effect lands in the order the page asked.
			const v: unknown = (fn as (...a: unknown[]) => unknown).apply(s.object, args);
			return bounded(Promise.resolve(v).then(asValue), undefined, ms);
		} catch {
			return Promise.resolve(null);
		}
	}
	listen(s.channel);
	const id = nextId++;
	const answer = new Promise<string | null>((resolve) => waiting.set(id, resolve));
	try {
		s.channel.postMessage(JSON.stringify({ id, method, args }));
	} catch {
		waiting.delete(id);
		return Promise.resolve(null);
	}
	return bounded(answer, () => waiting.delete(id), ms);
}

/** Tell the app, wanting no answer: a write, a probe, a screen to open. */
export function send(method: string, ...args: unknown[]): void {
	const s = shape();
	if (!s) return;
	try {
		if (s.kind === 'legacy') {
			const fn = s.object[method];
			if (typeof fn === 'function') (fn as (...a: unknown[]) => unknown).apply(s.object, args);
			return;
		}
		s.channel.postMessage(JSON.stringify({ method, args }));
	} catch {
		// A bridge that throws did nothing; the page goes on as without it.
	}
}

/**
 * Hear what the app says unasked; returns the undo. On the old interface the
 * app evaluates `window.tsundokuProbe` or `window.tsundokuAppUpdate` into the
 * page, so those are installed while a listener of their kind is here and
 * removed with the last one.
 */
export function onPush<K extends Push['kind']>(
	kind: K,
	fn: (push: Extract<Push, { kind: K }>) => void
): () => void {
	const set = listeners[kind] as Set<typeof fn>;
	set.add(fn);
	const s = shape();
	const w = win();
	if (s?.kind === 'message') listen(s.channel);
	else if (s?.kind === 'legacy' && w) installHook(w, kind);
	return () => {
		set.delete(fn);
		if (set.size || !w) return;
		// Only the hook this module put there: nothing else's is taken away.
		if (kind === 'probe' && w.tsundokuProbe === hooks.probe) delete w.tsundokuProbe;
		if (kind === 'update' && w.tsundokuAppUpdate === hooks.update) delete w.tsundokuAppUpdate;
	};
}

/** The old interface's push hooks, as this module installs them. */
const hooks = {
	probe: (origin: string, ok: boolean) => {
		if (typeof origin === 'string') deliver({ kind: 'probe', origin, ok: !!ok });
	},
	update: (state: unknown) => {
		if (state && typeof state === 'object') deliver({ kind: 'update', state });
	}
};

function installHook(w: Hooks, kind: Push['kind']) {
	if (kind === 'probe') w.tsundokuProbe = hooks.probe;
	else w.tsundokuAppUpdate = hooks.update;
}
