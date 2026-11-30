/**
 * The one stand-in for the Android app's bridge (`window.TsundokuTV`;
 * doc/ANDROID.md, "The bridge and its guard"), in either of the two shapes a
 * page meets. Every e2e file that stands a bridge up installs it, and
 * `tests/app-bridge.spec.ts` drives `src/lib/app/bridge.ts` with it in Node,
 * so the page client and the asset page's copy of it are held to one protocol.
 *
 * A test still writes its bridge as a plain object of methods
 * (`window.TsundokuTV = { servers: () => '[…]', probe: … }`), before or after
 * this runs: the property is taken over, and whatever is assigned to it becomes
 * the table the stand-in answers from (`window.__tvMethods`).
 *
 * - `'message'` is the transport `WebViewCompat.addWebMessageListener`
 *   injects: an object with `postMessage`, `onmessage` and
 *   `addEventListener('message')` and nothing else, so a page testing
 *   `typeof TsundokuTV.servers === 'function'` (an older server's) sees no
 *   bridge, as it would on a real device. Each message is the JSON
 *   `{id?, method, args}`; the method runs at once, in the order the page
 *   asked, and a message with an id is answered `{id, value}` **late and out
 *   of order**, on purpose: the delays cycle 60, 30, 5 ms (plus `late`), so
 *   three calls in a row are answered last first, as a busy UI thread may.
 *   A method that answers a Promise is replied to when it settles, and one
 *   that never settles is never replied to. An unknown method is answered
 *   null, as the app's dispatch answers it.
 * - `'legacy'` is the old JavaScript interface (an APK from before the
 *   transport, or one on a WebView without the listener): the plain object
 *   itself, answering at once.
 *
 * What the app says unasked goes through `window.__tvProbe(origin, ok)` and
 * `window.__tvUpdate(state)`: a push `{kind, …}` on the message shape, and
 * `window.tsundokuProbe` / `window.tsundokuAppUpdate` on the old one, which is
 * how the APK evaluates them into the page. Every message the page posted is
 * kept, raw, on `window.__tvMessages`, and `window.__tvRaw(data)` (message
 * shape) delivers a string as the app would, for a reply nobody asked for.
 *
 * Install it with `withAppBridge(page, shape)` (an init script, so before the
 * page's own): the function is serialised into the page, so it uses nothing
 * outside itself.
 */
import type { Page } from '@playwright/test';

export type BridgeShape = 'message' | 'legacy';

export type BridgeStubOptions = {
	shape: BridgeShape;
	/** Added to every reply's delay, in ms. */
	late?: number;
};

declare global {
	interface Window {
		__tvMethods?: Record<string, unknown>;
		__tvMessages?: string[];
		__tvShape?: BridgeShape;
		__tvProbe?: (origin: string, ok: boolean) => void;
		__tvUpdate?: (state: unknown) => void;
		/** Message shape only: a raw string as the app would post it (a forged or stale reply). */
		__tvRaw?: (data: string) => void;
	}
}

export function appBridgeStub({ shape, late = 0 }: BridgeStubOptions): void {
	type Listener = (event: { data: unknown }) => void;
	type Hooks = {
		TsundokuTV?: unknown;
		tsundokuProbe?: (origin: string, ok: boolean) => void;
		tsundokuAppUpdate?: (state: unknown) => void;
		__tvMethods?: Record<string, unknown>;
		__tvMessages?: string[];
		__tvShape?: BridgeShape;
		__tvProbe?: (origin: string, ok: boolean) => void;
		__tvUpdate?: (state: unknown) => void;
		__tvRaw?: (data: string) => void;
	};
	const w = (typeof window === 'undefined' ? globalThis : window) as unknown as Hooks;
	const existing = w.TsundokuTV;
	let methods: Record<string, unknown> =
		existing && typeof existing === 'object' ? (existing as Record<string, unknown>) : {};
	w.__tvShape = shape;
	w.__tvMessages = [];
	Object.defineProperty(w, '__tvMethods', {
		configurable: true,
		get: () => methods
	});

	if (shape === 'legacy') {
		Object.defineProperty(w, 'TsundokuTV', {
			configurable: true,
			get: () => methods,
			set: (v: unknown) => {
				methods = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
			}
		});
		w.__tvProbe = (origin, ok) => w.tsundokuProbe?.(origin, ok);
		w.__tvUpdate = (state) => w.tsundokuAppUpdate?.(state);
		return;
	}

	const listeners = new Set<Listener>();
	let onmessage: Listener | null = null;
	const deliver = (data: string) => {
		const event = { data };
		for (const l of [...listeners]) l(event);
		onmessage?.(event);
	};
	const DELAYS = [60, 30, 5];
	let asked = 0;
	const own = {
		postMessage(raw: unknown) {
			if (typeof raw !== 'string') throw new TypeError('postMessage takes a string');
			w.__tvMessages!.push(raw);
			const msg = JSON.parse(raw) as { id?: unknown; method?: unknown; args?: unknown };
			const fn = typeof msg.method === 'string' ? methods[msg.method] : undefined;
			const args = Array.isArray(msg.args) ? msg.args : [];
			let value: unknown = null;
			let threw = false;
			try {
				value = typeof fn === 'function' ? (fn as (...a: unknown[]) => unknown)(...args) : null;
			} catch {
				threw = true;
			}
			if (typeof msg.id !== 'number') return;
			const id = msg.id;
			const after = DELAYS[asked++ % DELAYS.length] + late;
			// A bridge that threw answers nothing, as a call the app dropped.
			if (threw) return;
			void Promise.resolve(value).then(
				(v) =>
					setTimeout(
						() =>
							deliver(
								JSON.stringify({
									id,
									value: v === undefined || v === null ? null : String(v)
								})
							),
						after
					),
				() => undefined
			);
		},
		addEventListener(type: string, l: Listener) {
			if (type === 'message') listeners.add(l);
		},
		removeEventListener(type: string, l: Listener) {
			if (type === 'message') listeners.delete(l);
		}
	};
	const injected = new Proxy(own, {
		get(target, prop) {
			if (prop === 'onmessage') return onmessage;
			if (prop in target) return target[prop as keyof typeof target];
			return undefined;
		},
		set(_target, prop, value) {
			if (prop === 'onmessage') onmessage = typeof value === 'function' ? value : null;
			// A test adding a method after the fact adds it to the table.
			else if (typeof prop === 'string') methods[prop] = value;
			return true;
		},
		has(target, prop) {
			return prop === 'onmessage' || prop in target;
		}
	});
	Object.defineProperty(w, 'TsundokuTV', {
		configurable: true,
		get: () => injected,
		set: (v: unknown) => {
			methods = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
		}
	});
	w.__tvProbe = (origin, ok) => deliver(JSON.stringify({ kind: 'probe', origin, ok }));
	w.__tvUpdate = (state) => deliver(JSON.stringify({ kind: 'update', state }));
	w.__tvRaw = deliver;
}

/** Stand the bridge up in [page], in [shape], before any of its scripts run. */
export async function withAppBridge(page: Page, shape: BridgeShape = 'message'): Promise<void> {
	await page.addInitScript(appBridgeStub, { shape });
}
