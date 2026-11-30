// Spike (c1190, doc/ANDROID-EDITION.md): the Android app's native side, when
// this build runs inside the app. The app injects `tsundokuNative` (a web
// message listener) into its own origin only; elsewhere there is none and
// this is null. Calls are numbered so several can be in flight at once, which
// one `onmessage` per call could not do.

/** @typedef {{ call: (op: string, data?: Record<string, unknown>) => Promise<string> }} AppBridge */

/** @param {any} [win] @returns {AppBridge | null} */
export function appBridge(win = globalThis) {
	const port = win.tsundokuNative;
	if (!port) return null;
	/** @type {Map<number, (answer: string) => void>} */
	const pending = new Map();
	let next = 1;
	port.onmessage = (/** @type {{ data: string }} */ event) => {
		const { id, answer } = JSON.parse(event.data);
		pending.get(id)?.(String(answer));
		pending.delete(id);
	};
	return {
		call(op, data = {}) {
			return new Promise((resolve) => {
				const id = next++;
				pending.set(id, resolve);
				port.postMessage(JSON.stringify({ id, op, ...data }));
			});
		}
	};
}
