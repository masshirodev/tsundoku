/**
 * The page and the fetcher shake hands and talk (src/lib/web/fetcher-client.ts
 * and src/lib/fetcher/relay.ts): the real client, the real relay and the real
 * background service, on a fake window and a fake browser, with the runtime
 * message crossing done as each browser does it (a structured clone in
 * Firefox, JSON in Chromium).
 */
import { describe, expect, it } from 'vitest';
import { FETCHER_CHANNEL, FETCHER_PROTOCOL, type SiteAccess } from '../src/lib/fetcher/protocol.ts';
import { startRelay, type MessageWindow } from '../src/lib/fetcher/relay.ts';
import { parseSuffixList } from '../src/lib/fetcher/psl.ts';
import { createFetcherService, type RuntimeReply } from '../src/lib/fetcher/service.ts';
import { ANSWERED_KEY, connectFetcher, FetcherRefused } from '../src/lib/web/fetcher-client.ts';

type Listener = (event: MessageEvent) => void;

/** A window whose postMessage reaches its own listeners later, cloned, as a browser's does. */
function fakeWindow(origin = 'https://tsundoku.lt') {
	const listeners = new Set<Listener>();
	const posted: unknown[] = [];
	const win: MessageWindow & { posted: unknown[]; listeners: Set<Listener> } = {
		location: { origin },
		posted,
		listeners,
		postMessage(message, targetOrigin, transfer = []) {
			expect(targetOrigin).toBe(origin);
			posted.push(message);
			const data = structuredClone(message, { transfer });
			setTimeout(() => {
				for (const listener of [...listeners]) {
					listener({ data, source: win, origin } as unknown as MessageEvent);
				}
			}, 0);
		},
		addEventListener: (_, listener) => listeners.add(listener),
		removeEventListener: (_, listener) => listeners.delete(listener)
	};
	return win;
}

/** Delivers a message to the window's listeners as if from someone else. */
function deliver(win: ReturnType<typeof fakeWindow>, data: unknown, from = {}) {
	for (const listener of [...win.listeners]) {
		listener({
			data,
			source: win,
			origin: win.location.origin,
			...from
		} as unknown as MessageEvent);
	}
}

/** The nonce of the last ping the client posted, which its hello must echo. */
function nonceOf(win: ReturnType<typeof fakeWindow>): string {
	const pings = win.posted.filter((m) => (m as { kind: string }).kind === 'ping');
	return (pings.at(-1) as { nonce: string }).nonce;
}

const crossings = {
	firefox: <T>(value: T): T => structuredClone(value),
	chromium: <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)))
};

/** The extension on a fake browser whose network answers with what it was sent. */
function extension(
	browser: keyof typeof crossings,
	win = fakeWindow(),
	access: { now: SiteAccess } = { now: 'all' },
	/** The reader: whether they are pressing, and what they answer in the fetcher's window. */
	reader: { pressing: boolean; allows: boolean } = { pressing: true, allows: true }
) {
	const cross = crossings[browser];
	const service = createFetcherService({
		extensionId: 'ext',
		edition: 'store',
		siteAccess: async () => access.now,
		suffixes: () => parseSuffixList('example'),
		getCookies: async () => [],
		addRule: async () => undefined,
		removeRule: async () => undefined,
		clearRules: async () => undefined,
		replaceRules: async () => undefined,
		allowedHosts: async () => [],
		saveAllowedHosts: async () => undefined,
		ownBase: 'chrome-extension://ext/',
		async openAsk(id) {
			const ownWindow = {
				id: 'ext',
				tab: { id: 50 },
				url: `chrome-extension://ext/confirm.html?ask=${id}`
			};
			setTimeout(
				() => void service.answer({ kind: 'ask-answer', id, allowed: reader.allows }, ownWindow),
				0
			);
			return 1;
		},
		focusWindow: async () => undefined,
		closeWindow: async () => undefined,
		async fetch(url, init) {
			if (url.includes('down'))
				throw new TypeError('NetworkError when attempting to fetch resource.');
			const body = init.body ? new Uint8Array(init.body as Uint8Array) : new Uint8Array([7, 8, 9]);
			return new Response(body, { status: 200, headers: { 'x-url': url } });
		}
	});
	const sender = { id: 'ext', tab: { id: 3 }, frameId: 0, url: `${win.location.origin}/library` };
	const relay = startRelay({
		win,
		version: '0.1.0',
		edition: 'store',
		pressed: () => reader.pressing,
		send: async (message) => cross(await service.answer(cross(message), sender)!)
	});
	return { win, relay };
}

describe('the handshake', () => {
	it.each(['firefox', 'chromium'] as const)(
		'connects in %s and learns how bytes cross there',
		async (browser) => {
			const { win } = extension(browser);
			const connection = await connectFetcher(win);
			expect(connection.state).toBe('ready');
			if (connection.state !== 'ready') return;
			expect(connection.fetcher).toMatchObject({
				protocol: 3,
				version: '0.1.0',
				transport: browser === 'firefox' ? 'binary' : 'base64',
				access: 'all'
			});
			connection.fetcher.close();
		}
	);

	it('says missing when nothing answers', async () => {
		const connection = await connectFetcher(fakeWindow(), { timeoutMs: 20 });
		expect(connection).toEqual({ state: 'missing' });
	});

	it('says missing on an origin the fetcher does not serve', async () => {
		const win = fakeWindow('https://example.com');
		const { relay } = extension('firefox', win);
		expect(relay).toBeNull();
		expect(await connectFetcher(win, { timeoutMs: 20 })).toEqual({ state: 'missing' });
		expect(win.posted.every((m) => (m as { from: string }).from === 'page')).toBe(true);
	});

	it('says no-access when the visitor has not granted site access, and ready once granted, without a reload', async () => {
		const access: { now: SiteAccess } = { now: 'none' };
		const { win } = extension('firefox', fakeWindow(), access);
		expect(await connectFetcher(win)).toEqual({ state: 'no-access', version: '0.1.0' });
		access.now = 'all';
		const again = await connectFetcher(win);
		expect(again.state === 'ready' && again.fetcher.access).toBe('all');
	});

	it('is ready with access to some sites, and says so', async () => {
		const { win } = extension('chromium', fakeWindow(), { now: 'some' });
		const connection = await connectFetcher(win);
		expect(connection.state === 'ready' && connection.fetcher.access).toBe('some');
	});

	it('says missing when the background does not answer at all', async () => {
		const win = fakeWindow();
		startRelay({
			win,
			version: '0.1.0',
			edition: 'store',
			pressed: () => true,
			send: () => Promise.reject(new Error('Receiving end does not exist.'))
		});
		expect(await connectFetcher(win, { timeoutMs: 30 })).toEqual({ state: 'missing' });
	});

	it('says missing when the background answers the probe with something else', async () => {
		const win = fakeWindow();
		startRelay({
			win,
			version: '0.1.0',
			edition: 'store',
			pressed: () => true,
			send: async () => undefined
		});
		expect(await connectFetcher(win, { timeoutMs: 30 })).toEqual({ state: 'missing' });
	});

	it('says missing on a loopback page in the store build', async () => {
		const win = fakeWindow('http://localhost:5173');
		expect(
			startRelay({
				win,
				version: '0.1.0',
				edition: 'store',
				pressed: () => true,
				send: async () => undefined
			})
		).toBeNull();
		expect(await connectFetcher(win, { timeoutMs: 20 })).toEqual({ state: 'missing' });
	});

	it.each([
		[1, 'too-old'],
		[2, 'too-old'],
		[4, 'too-new']
	])('refuses a fetcher on protocol %i as %s', async (protocol, state) => {
		const win = fakeWindow();
		const pending = connectFetcher(win);
		deliver(win, {
			channel: FETCHER_CHANNEL,
			from: 'fetcher',
			kind: 'hello',
			to: nonceOf(win),
			protocol,
			version: '9.9.9',
			transport: 'base64'
		});
		expect(await pending).toEqual({ state, protocol, version: '9.9.9' });
		expect(win.listeners.size).toBe(0);
	});

	it('hears only hellos from its own window and origin, and only the first', async () => {
		const win = fakeWindow();
		const pending = connectFetcher(win);
		const hello = (version: string, to = nonceOf(win)) => ({
			channel: FETCHER_CHANNEL,
			from: 'fetcher',
			kind: 'hello',
			to,
			protocol: 3,
			version,
			transport: 'binary',
			access: 'all'
		});
		deliver(win, hello('from a frame'), { source: {} });
		deliver(win, hello('from elsewhere'), { origin: 'https://example.com' });
		deliver(win, { channel: 'another', from: 'fetcher', kind: 'hello' });
		deliver(win, hello('for another client', 'another-nonce'));
		deliver(win, hello('the one'));
		deliver(win, hello('a second'));
		const connection = await pending;
		expect(connection.state === 'ready' && connection.fetcher.version).toBe('the one');
	});

	it('answers a page that connects after the fetcher started', async () => {
		const { win } = extension('firefox');
		await new Promise((r) => setTimeout(r, 10));
		expect((await connectFetcher(win)).state).toBe('ready');
	});
});

describe('how long a fetcher is waited for', () => {
	const stored = (marked: boolean) => {
		const map = new Map(marked ? [[ANSWERED_KEY, '1']] : []);
		return {
			map,
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => void map.set(k, v),
			removeItem: (k: string) => void map.delete(k)
		};
	};
	const waits = { firstWaitMs: 20, knownWaitMs: 300 };
	/** A fetcher that answers [after] ms past the ping, as a busy browser carries it. */
	function slow(after: number) {
		const win = fakeWindow();
		startRelay({
			win,
			version: '0.1.0',
			edition: 'store',
			pressed: () => true,
			send: async (message) => {
				await new Promise((r) => setTimeout(r, after));
				return message.kind === 'probe'
					? { kind: 'probe', bytes: message.bytes, access: 'all' }
					: undefined;
			}
		});
		return win;
	}

	it('one that has answered here before is waited for past the first wait', async () => {
		const store = stored(true);
		const connection = await connectFetcher(slow(80), { store, ...waits });
		expect(connection.state).toBe('ready');
		expect(store.map.has(ANSWERED_KEY)).toBe(true);
	});

	it('a browser that never had one waits no longer than the first wait', async () => {
		const store = stored(false);
		const started = performance.now();
		const connection = await connectFetcher(fakeWindow(), { store, firstWaitMs: 20 });
		expect(connection.state).toBe('missing');
		expect(performance.now() - started).toBeLessThan(1000);
		expect(store.map.size).toBe(0);
	});

	it('a first hello that comes late still counts, and is remembered for the next visit', async () => {
		const store = stored(false);
		const connection = await connectFetcher(slow(80), { store, ...waits });
		if (connection.state !== 'missing') throw new Error(connection.state);
		expect((await connection.late)?.state).toBe('ready');
		expect(store.map.has(ANSWERED_KEY)).toBe(true);
		expect((await connectFetcher(slow(80), { store, ...waits })).state).toBe('ready');
	});

	it('one gone silent costs one long wait, and is forgotten', async () => {
		const store = stored(true);
		const win = fakeWindow();
		expect((await connectFetcher(win, { store, ...waits })).state).toBe('missing');
		expect(store.map.size).toBe(0);
		expect(win.listeners.size).toBe(0);
	});

	it('a wait no hello ever ends stops listening, and forgets nothing it did not rely on', async () => {
		const store = stored(false);
		const win = fakeWindow();
		const connection = await connectFetcher(win, { store, ...waits });
		// Installed meanwhile: another connection of this page has had its hello.
		store.map.set(ANSWERED_KEY, '1');
		expect(connection.state === 'missing' && (await connection.late)).toBeNull();
		expect(win.listeners.size).toBe(0);
		expect(store.map.has(ANSWERED_KEY)).toBe(true);
	});

	it('a fetcher with no site access, or on another protocol, is there all the same', async () => {
		const store = stored(false);
		const { win } = extension('firefox', fakeWindow(), { now: 'none' });
		expect((await connectFetcher(win, { store })).state).toBe('no-access');
		expect(store.map.has(ANSWERED_KEY)).toBe(true);
	});

	it('a wait of the caller’s own leaves the mark alone', async () => {
		const store = stored(true);
		const connection = await connectFetcher(fakeWindow(), { store, timeoutMs: 20 });
		expect(connection).toEqual({ state: 'missing' });
		expect(store.map.has(ANSWERED_KEY)).toBe(true);
	});

	it('storage that refuses is a browser that never had one', async () => {
		const refuse = () => {
			throw new Error('denied');
		};
		const store = { getItem: refuse, setItem: refuse, removeItem: refuse };
		const { win } = extension('chromium');
		expect((await connectFetcher(win, { store, ...waits })).state).toBe('ready');
		expect((await connectFetcher(fakeWindow(), { store, ...waits })).state).toBe('missing');
	});
});

describe('requests', () => {
	it.each(['firefox', 'chromium'] as const)(
		'carry bytes both ways intact in %s',
		async (browser) => {
			const { win } = extension(browser);
			const connection = await connectFetcher(win);
			if (connection.state !== 'ready') throw new Error(connection.state);
			const every = Uint8Array.from({ length: 256 }, (_, i) => i);
			const [posted, plain] = await Promise.all([
				connection.fetcher.fetch({ url: 'https://source.example/up', method: 'PUT', body: every }),
				connection.fetcher.fetch({ url: 'https://source.example/plain', headers: [] })
			]);
			expect(posted.status).toBe(200);
			expect(posted.headers).toEqual([['x-url', 'https://source.example/up']]);
			expect(posted.body).toEqual(every);
			// The page's own array is not taken from it.
			expect(every.length).toBe(256);
			expect(plain.body).toEqual(new Uint8Array([7, 8, 9]));
		}
	);

	it('reject with the fetcher’s words', async () => {
		const { win } = extension('chromium');
		const connection = await connectFetcher(win);
		if (connection.state !== 'ready') throw new Error(connection.state);
		await expect(connection.fetcher.fetch({ url: 'https://source.example/down' })).rejects.toThrow(
			'network error: NetworkError when attempting to fetch resource.'
		);
		await expect(connection.fetcher.fetch({ url: 'ftp://source.example/' })).rejects.toThrow(
			'only http and https are fetched, not ftp:'
		);
	});

	it('are rejected when the client closes', async () => {
		const win = fakeWindow();
		const pending = connectFetcher(win);
		deliver(win, {
			channel: FETCHER_CHANNEL,
			from: 'fetcher',
			kind: 'hello',
			to: nonceOf(win),
			protocol: 3,
			version: '0.1.0',
			transport: 'binary',
			access: 'all'
		});
		const connection = await pending;
		if (connection.state !== 'ready') throw new Error(connection.state);
		const request = connection.fetcher.fetch({ url: 'https://source.example/' });
		connection.fetcher.close();
		await expect(request).rejects.toThrow('the fetcher was closed');
		expect(win.listeners.size).toBe(0);
	});

	it('ignore answers to other clients’ requests', async () => {
		const { win } = extension('firefox');
		const connection = await connectFetcher(win);
		if (connection.state !== 'ready') throw new Error(connection.state);
		deliver(win, {
			channel: FETCHER_CHANNEL,
			from: 'fetcher',
			kind: 'error',
			id: 'someone-else:0',
			message: 'not yours'
		});
		const response = await connection.fetcher.fetch({ url: 'https://source.example/' });
		expect(response.status).toBe(200);
	});
});

describe('the reader’s own network (c1156)', () => {
	it.each(['firefox', 'chromium'] as const)(
		'delivers a refusal with what it refused, in %s',
		async (browser) => {
			const { win } = extension(browser);
			const connection = await connectFetcher(win);
			if (connection.state !== 'ready') throw new Error(connection.state);
			const error = await connection.fetcher
				.fetch({ url: 'http://nas.lan:8080/index.min.json' })
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(FetcherRefused);
			expect((error as FetcherRefused).refused).toEqual({
				host: 'nas.lan',
				port: '8080',
				asked: true
			});
			expect((error as FetcherRefused).message).toMatch(
				/^refused: nas\.lan is on your own network/
			);
		}
	);

	it.each(['firefox', 'chromium'] as const)(
		'asks the reader, and the page hears only what they chose, in %s',
		async (browser) => {
			const reader = { pressing: true, allows: true };
			const { win } = extension(browser, fakeWindow(), { now: 'all' }, reader);
			const connection = await connectFetcher(win);
			if (connection.state !== 'ready') throw new Error(connection.state);
			expect(await connection.fetcher.allow('nas.lan', '8080')).toEqual({ allowed: true });
			// Allowed and in force: the retry is fetched.
			expect((await connection.fetcher.fetch({ url: 'http://nas.lan:8080/x' })).status).toBe(200);
			reader.allows = false;
			expect(await connection.fetcher.allow('printer.lan', '631')).toEqual({
				allowed: false,
				why: 'cancelled'
			});
		}
	);

	it('forwards no ask without a press of the reader’s behind it', async () => {
		const reader = { pressing: false, allows: true };
		const { win } = extension('chromium', fakeWindow(), { now: 'all' }, reader);
		const connection = await connectFetcher(win);
		if (connection.state !== 'ready') throw new Error(connection.state);
		expect(await connection.fetcher.allow('nas.lan', '8080')).toEqual({
			allowed: false,
			why: 'no-press'
		});
		await expect(connection.fetcher.fetch({ url: 'http://nas.lan:8080/x' })).rejects.toBeInstanceOf(
			FetcherRefused
		);
	});

	it('answers an ask still open when the client closes as cancelled', async () => {
		const win = fakeWindow();
		const pending = connectFetcher(win);
		deliver(win, {
			channel: FETCHER_CHANNEL,
			from: 'fetcher',
			kind: 'hello',
			to: nonceOf(win),
			protocol: FETCHER_PROTOCOL,
			version: '0.1.0',
			transport: 'binary',
			access: 'all'
		});
		const connection = await pending;
		if (connection.state !== 'ready') throw new Error(connection.state);
		const answer = connection.fetcher.allow('nas.lan', '80');
		connection.fetcher.close();
		expect(await answer).toEqual({ allowed: false, why: 'cancelled' });
	});
});

describe('the relay', () => {
	/** A relay whose background answers probes properly and fetches with `send`. */
	function relayWith(send: (message: unknown) => Promise<RuntimeReply | undefined>) {
		const win = fakeWindow();
		const relay = startRelay({
			win,
			version: '0.1.0',
			edition: 'store',
			pressed: () => true,
			send: (message) =>
				message.kind === 'probe'
					? Promise.resolve({ kind: 'probe', bytes: message.bytes, access: 'all' })
					: send(message)
		});
		return { win, relay: relay! };
	}

	it('falls back to base64 when the background does not answer the probe', async () => {
		const relay = startRelay({
			win: fakeWindow(),
			version: '0.1.0',
			edition: 'store',
			pressed: () => true,
			send: () => Promise.reject(new Error('Receiving end does not exist.'))
		});
		expect(await relay!.transport).toBe('base64');
	});

	it('tells the page when the background gives no answer', async () => {
		const { win } = relayWith(async () => undefined);
		const connection = await connectFetcher(win);
		if (connection.state !== 'ready') throw new Error(connection.state);
		await expect(connection.fetcher.fetch({ url: 'https://source.example/' })).rejects.toThrow(
			'the fetcher gave no answer'
		);
	});

	it('passes on a failure that is not an Error', async () => {
		const { win } = relayWith(async () => {
			throw 'gone';
		});
		const connection = await connectFetcher(win);
		if (connection.state !== 'ready') throw new Error(connection.state);
		await expect(connection.fetcher.fetch({ url: 'https://source.example/' })).rejects.toThrow(
			'gone'
		);
	});

	it('ignores a request it cannot read, and stops when told', async () => {
		const sent: unknown[] = [];
		const { win, relay } = relayWith(async (message) => {
			sent.push(message);
			return undefined;
		});
		deliver(win, { channel: FETCHER_CHANNEL, from: 'page', kind: 'request', request: {} });
		deliver(win, { channel: FETCHER_CHANNEL, from: 'page', kind: 'request', id: 'x' });
		deliver(
			win,
			{ channel: FETCHER_CHANNEL, from: 'page', kind: 'ping', nonce: 'n' },
			{ source: {} }
		);
		deliver(win, { channel: FETCHER_CHANNEL, from: 'page', kind: 'ping' });
		await new Promise((r) => setTimeout(r, 10));
		// Neither request was sent, and neither ping answered.
		expect(sent).toEqual([]);
		expect(win.posted.filter((m) => (m as { from: string }).from === 'fetcher')).toEqual([]);
		relay.stop();
		expect(win.listeners.size).toBe(0);
	});
});
