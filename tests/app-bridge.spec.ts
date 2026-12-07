import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appBridgeStub, type BridgeShape } from './app-bridge-stub';

/**
 * The page's one client of the Android app's bridge (src/lib/app/bridge.ts),
 * driven by the same stand-in the e2e files install (tests/app-bridge-stub.ts),
 * in both shapes and with none. Vitest runs in Node, so a `window` is stood
 * up on `globalThis` for each case, and the module is loaded fresh each time:
 * it keeps its waiting calls and its one listener in module state.
 */

type Win = Record<string, unknown> & {
	TsundokuTV?: unknown;
	tsundokuProbe?: (o: string, ok: boolean) => void;
	tsundokuAppUpdate?: (s: unknown) => void;
	__tvMessages?: string[];
	__tvProbe?: (o: string, ok: boolean) => void;
	__tvUpdate?: (s: unknown) => void;
	__tvMethods?: Record<string, unknown>;
};

let w: Win;

async function client() {
	vi.resetModules();
	return import('../src/lib/app/bridge');
}

/** A bridge of [methods] in [shape], through the e2e stand-in. */
function standUp(shape: BridgeShape, methods: Record<string, unknown>, late = 0) {
	// A fresh bridge, not one a previous stand-in left defined over the old one.
	delete w.TsundokuTV;
	w.TsundokuTV = methods;
	appBridgeStub({ shape, late });
}

beforeEach(() => {
	vi.useFakeTimers();
	w = {};
	vi.stubGlobal('window', w);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('no bridge (a browser)', () => {
	it('answers every call null at once, sends nothing and hears nothing', async () => {
		const b = await client();
		expect(b.hasBridge()).toBe(false);
		await expect(b.call('servers')).resolves.toBeNull();
		expect(() => b.send('open', 'http://x:1')).not.toThrow();
		const off = b.onPush('probe', () => undefined);
		expect(w.tsundokuProbe).toBeUndefined();
		off();
	});

	it('is no bridge in a server-side render either (no window at all)', async () => {
		vi.unstubAllGlobals();
		const had = 'window' in globalThis;
		expect(had).toBe(false);
		const b = await client();
		expect(b.hasBridge()).toBe(false);
		await expect(b.call('servers')).resolves.toBeNull();
	});
});

describe('the message transport', () => {
	it('sends {id, method, args} and lands two replies answered out of order on their own callers', async () => {
		standUp('message', { servers: () => '[1]', tvAddress: () => '192.168.1.31' });
		const b = await client();
		expect(b.hasBridge()).toBe(true);
		const first = b.call('servers');
		const second = b.call('tvAddress');
		const order: string[] = [];
		void first.then(() => order.push('servers'));
		void second.then(() => order.push('tvAddress'));
		await vi.advanceTimersByTimeAsync(100);
		await expect(first).resolves.toBe('[1]');
		await expect(second).resolves.toBe('192.168.1.31');
		// The stand-in answers the second first (60 ms, then 30 ms).
		expect(order).toEqual(['tvAddress', 'servers']);
		expect(w.__tvMessages!.map((m) => JSON.parse(m))).toEqual([
			{ id: 1, method: 'servers', args: [] },
			{ id: 2, method: 'tvAddress', args: [] }
		]);
	});

	it('drops a reply whose id nobody waits for, and it settles nobody else', async () => {
		standUp('message', { servers: () => new Promise(() => undefined) });
		const b = await client();
		const asked = b.call('servers');
		let settled = false;
		void asked.then(() => (settled = true));
		// What the app would send a navigated page, or a forged reply.
		for (const raw of [
			JSON.stringify({ id: 99, value: 'x' }),
			'{',
			'42',
			JSON.stringify({ kind: 'nope' })
		])
			deliverRaw(raw);
		await vi.advanceTimersByTimeAsync(1000);
		expect(settled).toBe(false);
	});

	it('answers null after the bound when no reply comes, and a reply after that is dropped', async () => {
		let answer: (v: string) => void = () => undefined;
		standUp('message', { servers: () => new Promise<string>((r) => (answer = r)) });
		const b = await client();
		const asked = b.call('servers');
		let got: string | null | undefined;
		void asked.then((v) => (got = v));
		await vi.advanceTimersByTimeAsync(b.CALL_TIMEOUT_MS - 1);
		expect(got).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(got).toBeNull();
		// The late answer reaches nobody, and the next call is its own.
		answer('[late]');
		await vi.advanceTimersByTimeAsync(100);
		expect(got).toBeNull();
		(w.__tvMethods as Record<string, unknown>).servers = () => '[now]';
		const next = b.call('servers');
		await vi.advanceTimersByTimeAsync(100);
		await expect(next).resolves.toBe('[now]');
	});

	it('callWithin waits its own bound: a KEEP that reads a plan outlasts the 10 s', async () => {
		let answer: (v: string) => void = () => undefined;
		standUp('message', { keep: () => new Promise<string>((r) => (answer = r)) });
		const b = await client();
		const asked = b.callWithin(30_000, 'keep', 'http://x:1', '3', 'all');
		let got: string | null | undefined;
		void asked.then((v) => (got = v));
		await vi.advanceTimersByTimeAsync(b.CALL_TIMEOUT_MS + 5_000);
		expect(got).toBeUndefined();
		answer('1');
		await vi.advanceTimersByTimeAsync(100);
		expect(got).toBe('1');
		// And it is still a bound: one that never answers is null at 30 s.
		standUp('message', { keep: () => new Promise<string>(() => undefined) });
		const never = b.callWithin(30_000, 'keep');
		let late: string | null | undefined;
		void never.then((v) => (late = v));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(late).toBeNull();
	});

	it('bounds the wait at 10 s: no shorter than a probe, which is a push and never waited for', async () => {
		const b = await client();
		expect(b.CALL_TIMEOUT_MS).toBe(10_000);
	});

	it('reads an answer that is not a string as none, and an unknown method as null', async () => {
		standUp('message', { defaultPort: () => 42143 });
		const b = await client();
		const port = b.call('defaultPort');
		const none = b.call('nothingLikeThis');
		await vi.advanceTimersByTimeAsync(100);
		// The stand-in, as the app, sends every value as a string.
		await expect(port).resolves.toBe('42143');
		await expect(none).resolves.toBeNull();
	});

	it('sends a write with no id, and expects no answer', async () => {
		const opened: string[] = [];
		standUp('message', { open: (o: string) => opened.push(o) });
		const b = await client();
		b.send('open', 'http://192.168.1.23:42143');
		expect(opened).toEqual(['http://192.168.1.23:42143']);
		expect(JSON.parse(w.__tvMessages![0])).toEqual({
			method: 'open',
			args: ['http://192.168.1.23:42143']
		});
	});

	it('keeps the order the page asked in: a forget then an open land in that order', async () => {
		const did: string[] = [];
		standUp('message', {
			forgetServer: (o: string) => (did.push('forget ' + o), '[]'),
			welcome: () => did.push('welcome')
		});
		const b = await client();
		const answer = b.call('forgetServer', 'http://a:1');
		b.send('welcome');
		expect(did).toEqual(['forget http://a:1', 'welcome']);
		await vi.advanceTimersByTimeAsync(100);
		await expect(answer).resolves.toBe('[]');
	});

	it('hears pushes by kind, and nothing once the last listener is gone', async () => {
		standUp('message', {});
		const b = await client();
		const probes: [string, boolean][] = [];
		const states: unknown[] = [];
		const offProbe = b.onPush('probe', (p) => probes.push([p.origin, p.ok]));
		const offUpdate = b.onPush('update', (p) => states.push(p.state));
		w.__tvProbe!('http://a:1', true);
		w.__tvUpdate!({ running: '1', phase: 'idle' });
		expect(probes).toEqual([['http://a:1', true]]);
		expect(states).toEqual([{ running: '1', phase: 'idle' }]);
		// Not the old interface's hooks: on this transport the app evaluates nothing.
		expect(w.tsundokuProbe).toBeUndefined();
		offProbe();
		offUpdate();
		w.__tvProbe!('http://a:1', false);
		w.__tvUpdate!({ running: '1', phase: 'checking' });
		expect(probes).toHaveLength(1);
		expect(states).toHaveLength(1);
	});

	it('drops a push that is not one: a wrong kind, a probe with no origin, an update with no state', async () => {
		standUp('message', {});
		const b = await client();
		const heard: unknown[] = [];
		b.onPush('probe', (p) => heard.push(p));
		b.onPush('update', (p) => heard.push(p));
		for (const raw of [
			{ kind: 'probe', ok: true },
			{ kind: 'probe', origin: 'http://a:1' },
			{ kind: 'update' },
			{ kind: 'update', state: 'idle' },
			{ kind: 'other' }
		])
			deliverRaw(JSON.stringify(raw));
		expect(heard).toEqual([]);
	});
});

describe('the old JavaScript interface (an older APK, or the fallback WebView)', () => {
	it('answers at once, in a promise, and null for a method it does not have', async () => {
		standUp('legacy', { servers: () => '[2]', defaultPort: () => 42143 });
		const b = await client();
		expect(b.hasBridge()).toBe(true);
		await expect(b.call('servers')).resolves.toBe('[2]');
		await expect(b.call('defaultPort')).resolves.toBe('42143');
		await expect(b.call('forgetServer', 'http://a:1')).resolves.toBeNull();
	});

	it('reads a throw as null, waits for a Promise, and bounds one that never settles', async () => {
		standUp('legacy', {
			servers: () => {
				throw new Error('boom');
			},
			tvAddress: () => Promise.resolve('10.0.0.2'),
			prefix: () => new Promise(() => undefined)
		});
		const b = await client();
		await expect(b.call('servers')).resolves.toBeNull();
		await expect(b.call('tvAddress')).resolves.toBe('10.0.0.2');
		const never = b.call('prefix');
		let got: string | null | undefined;
		void never.then((v) => (got = v));
		await vi.advanceTimersByTimeAsync(b.CALL_TIMEOUT_MS);
		expect(got).toBeNull();
	});

	it('calls a write now, and a method it lacks or that throws is nothing', async () => {
		const opened: string[] = [];
		standUp('legacy', {
			open: (o: string) => opened.push(o),
			edge: () => {
				throw new Error('boom');
			}
		});
		const b = await client();
		b.send('open', 'http://a:1');
		expect(opened).toEqual(['http://a:1']);
		expect(() => b.send('edge', true)).not.toThrow();
		expect(() => b.send('surface', 'rgb(0, 0, 0)')).not.toThrow();
	});

	it('installs tsundokuProbe and tsundokuAppUpdate while listened to, and removes only its own', async () => {
		standUp('legacy', {});
		const b = await client();
		const probes: [string, boolean][] = [];
		const states: unknown[] = [];
		const offProbe = b.onPush('probe', (p) => probes.push([p.origin, p.ok]));
		const offUpdate = b.onPush('update', (p) => states.push(p.state));
		expect(typeof w.tsundokuProbe).toBe('function');
		expect(typeof w.tsundokuAppUpdate).toBe('function');
		// How the APK says them: evaluated into the page (MainActivity's old path).
		w.tsundokuProbe!('http://a:1', true);
		w.tsundokuAppUpdate!({ running: '1', phase: 'available' });
		w.tsundokuAppUpdate!('not a state');
		expect(probes).toEqual([['http://a:1', true]]);
		expect(states).toEqual([{ running: '1', phase: 'available' }]);
		offProbe();
		offUpdate();
		expect(w.tsundokuProbe).toBeUndefined();
		expect(w.tsundokuAppUpdate).toBeUndefined();
		// Somebody else's hook is left where it is.
		const theirs = () => undefined;
		const off = b.onPush('probe', () => undefined);
		w.tsundokuProbe = theirs;
		off();
		expect(w.tsundokuProbe).toBe(theirs);
	});
});

describe('a new APK on an older server: its pages test for methods the message object has not', () => {
	/*
	 * The reads as a5ffbbfe's pages make them, copied: MoreSheet's `read()`,
	 * the updater's `connect()` test, and the library's `readTvServers` guard.
	 * Each asks `typeof TsundokuTV.<method> === 'function'`, which is false on
	 * the injected message object, so such a server's pages draw as a plain
	 * browser on a new APK (doc/ANDROID.md, "Limits"): no SERVERS row, no cell,
	 * no update band, until that computer updates.
	 */
	const oldMoreSheetRead = (b: Record<string, unknown> | null) => {
		if (!b || typeof b.servers !== 'function') return null;
		return 'a list';
	};
	const oldConnect = (b: Record<string, unknown> | null) =>
		typeof b?.appUpdate !== 'function' ? 'nothing drawn' : 'connected';
	const oldLibrary = (b: Record<string, unknown> | null) =>
		!b || typeof b.servers !== 'function' ? null : 'a list';

	it('reads no list and no updater on the message shape, as it did on the old interface', () => {
		standUp('message', { servers: () => '[]', appUpdate: () => '' });
		const b = w.TsundokuTV as Record<string, unknown>;
		expect(oldMoreSheetRead(b)).toBeNull();
		expect(oldConnect(b)).toBe('nothing drawn');
		expect(oldLibrary(b)).toBeNull();
		// The same reads on the old shape find the methods: the skew is one way.
		standUp('legacy', { servers: () => '[]', appUpdate: () => '' });
		const legacy = w.TsundokuTV as Record<string, unknown>;
		expect(oldMoreSheetRead(legacy)).toBe('a list');
		expect(oldConnect(legacy)).toBe('connected');
		expect(oldLibrary(legacy)).toBe('a list');
	});
});

describe('the updater over the client (update.svelte.ts)', () => {
	const state = (phase: string, more: object = {}) => ({
		running: '2026.11.05',
		phase,
		checkedAt: 5,
		...more
	});

	async function updater() {
		vi.resetModules();
		return (await import('../src/lib/app/update.svelte')).appUpdater;
	}

	for (const shape of ['message', 'legacy'] as const) {
		it(`${shape}: connect awaits appUpdate, and a push after the undo is dropped`, async () => {
			standUp(shape, {
				appUpdate: () => JSON.stringify(state('available', { version: '2026.11.06' }))
			});
			const u = await updater();
			const undo = u.connect();
			await vi.advanceTimersByTimeAsync(100);
			expect(u.state?.phase).toBe('available');
			w.__tvUpdate!(state('downloading', { version: '2026.11.06', got: 1 }));
			expect(u.state?.phase).toBe('downloading');
			undo();
			w.__tvUpdate!(state('error', { version: '2026.11.06' }));
			expect(u.state?.phase).toBe('downloading');
		});
	}

	it('message: a read answered after the undo is dropped too', async () => {
		standUp('message', { appUpdate: () => JSON.stringify(state('available', { version: '2' })) });
		const u = await updater();
		const undo = u.connect();
		undo();
		await vi.advanceTimersByTimeAsync(100);
		expect(u.state).toBeNull();
	});

	it('message: a push heard before the read lands wins over it', async () => {
		standUp('message', { appUpdate: () => JSON.stringify(state('available', { version: '2' })) });
		const u = await updater();
		u.connect();
		w.__tvUpdate!(state('downloading', { version: '2', got: 3 }));
		await vi.advanceTimersByTimeAsync(100);
		expect(u.state?.phase).toBe('downloading');
	});

	it('"" (no updater, or a page the guard refused) and no answer are both no updater', async () => {
		standUp('message', { appUpdate: () => '' });
		let u = await updater();
		u.connect();
		await vi.advanceTimersByTimeAsync(100);
		expect(u.state).toBeNull();
		standUp('message', { appUpdate: () => new Promise(() => undefined) });
		u = await updater();
		u.connect();
		await vi.advanceTimersByTimeAsync(10_100);
		expect(u.state).toBeNull();
	});

	it('CHECK and UPDATE are sends: appCheck and appDownload, with no id', async () => {
		const asked: string[] = [];
		standUp('message', {
			appCheck: () => asked.push('check'),
			appDownload: () => asked.push('download')
		});
		const u = await updater();
		u.check();
		u.start();
		expect(asked).toEqual(['check', 'download']);
		expect(w.__tvMessages!.map((m) => JSON.parse(m))).toEqual([
			{ method: 'appCheck', args: [] },
			{ method: 'appDownload', args: [] }
		]);
	});

	it('no bridge: connect does nothing and asks nothing', async () => {
		const u = await updater();
		const undo = u.connect();
		undo();
		expect(u.state).toBeNull();
	});
});

/** A raw message from the app, as the injected object's listeners get it. */
function deliverRaw(data: string) {
	(w as unknown as { __tvRaw: (d: string) => void }).__tvRaw(data);
}
