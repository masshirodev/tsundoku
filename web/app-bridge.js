// The Android app's native side, when this build runs inside the app
// (doc/ANDROID-EDITION.md). The app injects `tsundokuNative` (a web message
// listener) into its own origin only; elsewhere there is none and this is
// null. Calls are numbered so several can be in flight at once.
//
// A call is plain text, never JSON, since a body is up to megabytes of
// base64 and escaping it would cost more than sending it:
//
//   page → app:  "<id>\u0001<op>\u0001<arg>\u0001<arg>…"
//   app → page:  "<id>\u0001<answer>"

export const SEP = '\u0001';

/** @typedef {{ call: (op: string, ...args: string[]) => Promise<string> }} AppBridge */

/** @param {any} [win] @returns {AppBridge | null} */
export function appBridge(win = globalThis) {
	const port = win.tsundokuNative;
	if (!port) return null;
	/** @type {Map<number, (answer: string) => void>} */
	const pending = new Map();
	let next = 1;
	port.onmessage = (/** @type {{ data: string }} */ event) => {
		const text = String(event.data);
		const cut = text.indexOf(SEP);
		const id = Number(text.slice(0, cut));
		pending.get(id)?.(text.slice(cut + 1));
		pending.delete(id);
	};
	return {
		call(op, ...args) {
			return new Promise((resolve) => {
				const id = next++;
				pending.set(id, resolve);
				port.postMessage([String(id), op, ...args].join(SEP));
			});
		}
	};
}

/**
 * The engine inside the app: a port the server worker sends its ENGINE_URL
 * requests over (web/engine-port.js), whose other end is the app's own
 * engine (tsundoku-engine's Android target), so nothing starts in the tab.
 * @param {AppBridge} app
 * @param {{ postMessage: (message: unknown, transfer: Transferable[]) => void }} server
 * @param {() => MessageChannel} [channel]
 */
export function appEngine(app, server, channel = () => new MessageChannel()) {
	const { port1, port2 } = channel();
	port2.onmessage = ({ data }) => {
		void app
			.call('engine', String(data.head), String(data.body ?? ''))
			.then((answer) => port2.postMessage({ id: data.id, answer }));
	};
	server.postMessage({ type: 'tsundoku-engine', state: 'ready' }, [port1]);
}
