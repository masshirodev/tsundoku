// The page's side of the fetcher extension (doc/WEB-EDITION.md, "The
// fetcher"): find it, check that it speaks this page's protocol, and send it
// requests. A fetcher on another protocol version is refused with the reason,
// so the page can say which side to update instead of failing mid-request.

import {
	FETCHER_CHANNEL,
	FETCHER_PROTOCOL,
	isFetcherMessage,
	type FetcherRequest,
	type FetcherResponse,
	type AllowRefusal,
	type PageMessage,
	type Refusal,
	type SiteAccess
} from '../fetcher/protocol.ts';
import type { MessageWindow } from '../fetcher/relay.ts';

/**
 * A fetch the fetcher refused because it reached the reader's own network
 * (src/lib/fetcher/reach.ts): the sentence, and what was refused as data.
 */
export class FetcherRefused extends Error {
	readonly refused: Refusal;

	constructor(message: string, refused: Refusal) {
		super(message);
		this.name = 'FetcherRefused';
		this.refused = refused;
	}
}

export interface Fetcher {
	protocol: number;
	/** The extension's version, for the page to show. */
	version: string;
	/** How the extension moves bodies inside itself in this browser. */
	transport: 'binary' | 'base64';
	/**
	 * `all`, or `some` when the visitor narrowed it to some sites: a fetch to
	 * a site outside them fails as a network error.
	 */
	access: Exclude<SiteAccess, 'none'>;
	fetch(request: FetcherRequest): Promise<FetcherResponse>;
	/**
	 * Asks the reader, in the fetcher's own window, to allow [host] on
	 * [port], or on every port without one (a proxy's address). Call it from
	 * a press: the fetcher refuses an ask with no press behind it. It answers
	 * only what the reader chose, never the list.
	 */
	allow(host: string, port?: string): Promise<AllowAnswer>;
	/** Stops listening; requests still pending are rejected. */
	close(): void;
}

/** What the reader chose, or why they were never asked. */
export type AllowAnswer = { allowed: true } | { allowed: false; why: AllowRefusal };

export type FetcherConnection =
	| { state: 'ready'; fetcher: Fetcher }
	/**
	 * No fetcher answered in time: not installed, not allowed on this origin,
	 * or still on its way. `late` (there only when the wait was this module's
	 * own) settles with its hello if one comes after all, or with null.
	 */
	| { state: 'missing'; late?: Promise<FetcherConnection | null> }
	/**
	 * Installed, but with no site access: Firefox makes it opt-in. The visitor
	 * grants it in the browser's add-on settings; connect again afterwards
	 * (on focus, say), no reload needed.
	 */
	| { state: 'no-access'; version: string }
	/** The extension speaks an older protocol than this page: update the extension. */
	| { state: 'too-old'; protocol: number; version: string }
	/** The extension is newer than this page: reload the page for the new app. */
	| { state: 'too-new'; protocol: number; version: string };

/** Set while a fetcher is known to answer in this browser, on this origin. */
export const ANSWERED_KEY = 'tsundoku:fetcher-answered';
/** How long a browser that never had a fetcher waits for one: every reader without it pays this. */
export const FIRST_WAIT_MS = 1500;
/** How long a fetcher that has answered here before is waited for, and how long a late hello still counts. */
export const KNOWN_WAIT_MS = 10_000;

/** The part of `Storage` the mark uses, so a spec passes a map. */
export interface AnsweredStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface ConnectOptions {
	/** How long to wait for the fetcher's hello: a wait of the caller's own, which neither reads nor keeps the mark. */
	timeoutMs?: number;
	/** Where the mark is kept; localStorage, where there is one. */
	store?: AnsweredStore | null;
	firstWaitMs?: number;
	knownWaitMs?: number;
}

/** localStorage, or null where the browser has none or refuses it (reading it can throw). */
function browserStore(): AnsweredStore | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

/**
 * Asks for the fetcher and waits for its hello.
 *
 * The content script answers only once the extension's background has, through
 * the browser's own process, and while the app starts that process is busy:
 * Firefox took 0.8 to 2.1 s over it, with the fetcher awake and the page's
 * main thread free. A wait short enough for a reader with no fetcher is
 * therefore too short for one who has it, so a fetcher that has answered on
 * this origin before is waited for longer. If it then stays silent it is gone,
 * and forgotten, so an uninstalled fetcher costs one long wait.
 */
export function connectFetcher(
	win: MessageWindow = window,
	{
		timeoutMs,
		store = browserStore(),
		firstWaitMs = FIRST_WAIT_MS,
		knownWaitMs = KNOWN_WAIT_MS
	}: ConnectOptions = {}
): Promise<FetcherConnection> {
	const marks = timeoutMs === undefined ? store : null;
	/** @returns what [use] gives, or undefined where storage is refused. */
	const mark = <T>(use: (store: AnsweredStore) => T): T | undefined => {
		try {
			return marks ? use(marks) : undefined;
		} catch {
			return undefined;
		}
	};
	const known = !!mark((s) => s.getItem(ANSWERED_KEY));
	const wait = timeoutMs ?? (known ? knownWaitMs : firstWaitMs);
	// A hello after the wait is still heard until the long one would be over.
	const lateFor = timeoutMs === undefined ? Math.max(0, knownWaitMs - wait) : 0;
	const origin = win.location.origin;
	const post = (message: PageMessage) => win.postMessage(message, origin);
	// Unique per client: two clients on one page see each other's answers.
	const prefix = crypto.randomUUID();
	const nonce = crypto.randomUUID();
	let next = 0;
	const pending = new Map<
		string,
		{ resolve(response: FetcherResponse): void; reject(error: Error): void }
	>();
	const asks = new Map<string, (answer: AllowAnswer) => void>();

	return new Promise((answer) => {
		let connected = false;
		/** Where the hello goes: the caller, or, after `missing`, its `late`. */
		let resolve: (connection: FetcherConnection) => void = answer;
		const listener = (event: MessageEvent) => {
			if (event.source !== win || event.origin !== origin) return;
			const message = event.data;
			if (!isFetcherMessage(message)) return;
			if (message.kind === 'hello') {
				if (connected || message.to !== nonce) return;
				connected = true;
				clearTimeout(timer);
				mark((s) => s.setItem(ANSWERED_KEY, '1'));
				const { protocol, version, transport, access } = message;
				if (protocol !== FETCHER_PROTOCOL) {
					win.removeEventListener('message', listener);
					resolve({
						state: protocol < FETCHER_PROTOCOL ? 'too-old' : 'too-new',
						protocol,
						version
					});
					return;
				}
				if (access !== 'all' && access !== 'some') {
					win.removeEventListener('message', listener);
					resolve({ state: 'no-access', version });
					return;
				}
				resolve({ state: 'ready', fetcher: fetcher(protocol, version, transport, access) });
				return;
			}
			if (message.kind === 'allowed') {
				const answer = asks.get(message.id);
				if (!answer) return;
				asks.delete(message.id);
				answer(
					message.allowed ? { allowed: true } : { allowed: false, why: message.why ?? 'cancelled' }
				);
				return;
			}
			const waiting = pending.get(message.id);
			if (!waiting) return;
			pending.delete(message.id);
			if (message.kind === 'response') waiting.resolve(message.response);
			else if (message.kind === 'error') {
				waiting.reject(
					message.refused
						? new FetcherRefused(message.message, message.refused)
						: new Error(message.message)
				);
			}
		};

		const fetcher = (
			protocol: number,
			version: string,
			transport: Fetcher['transport'],
			access: Fetcher['access']
		): Fetcher => ({
			protocol,
			version,
			transport,
			access,
			fetch(request) {
				const id = `${prefix}:${next++}`;
				return new Promise((resolve, reject) => {
					pending.set(id, { resolve, reject });
					post({ channel: FETCHER_CHANNEL, from: 'page', kind: 'request', id, request });
				});
			},
			allow(host, port) {
				const id = `${prefix}:${next++}`;
				return new Promise((resolve) => {
					asks.set(id, resolve);
					post({
						channel: FETCHER_CHANNEL,
						from: 'page',
						kind: 'allow',
						id,
						host,
						...(port === undefined ? {} : { port })
					});
				});
			},
			close() {
				win.removeEventListener('message', listener);
				for (const waiting of pending.values()) waiting.reject(new Error('the fetcher was closed'));
				pending.clear();
				for (const answer of asks.values()) answer({ allowed: false, why: 'cancelled' });
				asks.clear();
			}
		});

		const giveUp = () => {
			win.removeEventListener('message', listener);
			// Only what this wait itself relied on: a fetcher installed while an
			// unmarked wait ran has answered another connection since.
			if (known) mark((s) => s.removeItem(ANSWERED_KEY));
		};
		let timer = setTimeout(() => {
			if (!lateFor) {
				giveUp();
				return answer({ state: 'missing' });
			}
			const late = new Promise<FetcherConnection | null>((settle) => {
				resolve = settle;
				timer = setTimeout(() => {
					giveUp();
					settle(null);
				}, lateFor);
			});
			answer({ state: 'missing', late });
		}, wait);
		win.addEventListener('message', listener);
		post({ channel: FETCHER_CHANNEL, from: 'page', kind: 'ping', nonce });
	});
}
