// The extension engine in the web edition (doc/WEB-EDITION.md, "The engine"):
// tsundoku-engine's classes in CheerpJ, a JVM compiled to WebAssembly, in a
// dedicated worker of the leading tab, so its start-up and its calls never
// hold the page's main thread. Built as a classic worker (web/adapter.js),
// since CheerpJ's loader is a classic script.
//
//   the tab (web/boot.js)  --start, a port-->  here
//   the server worker      --port: {id, head, body}-->  here --> BrowserEngine.handle
//   BrowserTransport.fetchNative --> {engine-fetch}--> the tab --> the fetcher extension
//
// The frame on both crossings is web/engine-frame.js's.

import { engineProfile } from './engine-profile.js';
import { engineQueue } from './engine-queue.js';
import { scriptSandbox } from './script-sandbox.js';

/** CheerpJ's runtime, from its CDN: the free licence requires both that and a credit. */
export const CHEERPJ_LOADER = 'https://cjrtnc.leaningtech.com/5.0/loader.js';

/** @typedef {{ handle(head: string, body: string): Promise<string>, start(dir: string, origin: string): Promise<string> }} BrowserEngine */

/** @type {Map<number, (answer: string) => void>} */
const fetching = new Map();
let nextFetch = 1;

/**
 * Java's way out to the web: the engine's OkHttp ends every request here
 * (tsundoku-engine's browser transport). The tab sends it through the fetcher.
 * @param {unknown} _lib
 * @param {string} head
 * @param {string} body
 */
async function Java_tsundoku_browser_BrowserTransport_fetchNative(_lib, head, body) {
	const id = nextFetch++;
	return new Promise((resolve) => {
		fetching.set(id, resolve);
		self.postMessage({ type: 'engine-fetch', id, head, body });
	});
}

const sandbox = scriptSandbox();

/**
 * Java's way to an extension's JavaScript (tsundoku-engine's BrowserScripts):
 * run by the browser, in a sandbox with an opaque origin (web/script-sandbox.js).
 * @param {unknown} _lib
 * @param {string} script
 */
function Java_tsundoku_browser_BrowserScripts_evaluateNative(_lib, script) {
	return sandbox.evaluate(String(script));
}

/** @param {'starting' | 'ready' | 'failed'} state @param {Record<string, unknown>} [more] */
const say = (state, more = {}) => self.postMessage({ type: 'engine-state', state, ...more });

/**
 * @param {string} jar the slim engine jar's path on this origin
 * @param {string} origin the origin the server worker reaches the engine by
 * @param {MessagePort} port the server worker's line to the engine
 * @param {boolean} timing whether the tab keeps the timing log (web/timing.js)
 */
async function start(jar, origin, port, timing) {
	// Where the time goes, only when the log is on: off, the natives go to
	// CheerpJ bare, nothing observes, and nothing is posted (web/engine-profile.js).
	const profile = timing ? profiled(jar) : null;
	/** Whether this build's jar was kept already: read before CheerpJ asks for it, and before the clock starts. */
	const kept = profile ? await jarKept(jar) : false;
	const t0 = performance.now();
	const ms = () => Math.round(performance.now() - t0);
	/** @type {Record<string, number>} */
	const steps = {};
	/** @param {Record<string, unknown>} more */
	const startTiming = (more) =>
		profile &&
		self.postMessage({
			type: 'engine-timing',
			timing: { kind: 'start', ...steps, cold: !kept, jar: profile.started(t0), ...more }
		});
	try {
		say('starting', { step: 'runtime' });
		// @ts-expect-error -- importScripts exists in a classic worker
		importScripts(CHEERPJ_LOADER);
		// @ts-expect-error -- set by CheerpJ's loader
		await cheerpjInit({
			version: 21,
			natives: {
				Java_tsundoku_browser_BrowserTransport_fetchNative: profile
					? profile.natives.fetch(Java_tsundoku_browser_BrowserTransport_fetchNative)
					: Java_tsundoku_browser_BrowserTransport_fetchNative,
				Java_tsundoku_browser_BrowserScripts_evaluateNative: profile
					? profile.natives.script(Java_tsundoku_browser_BrowserScripts_evaluateNative)
					: Java_tsundoku_browser_BrowserScripts_evaluateNative
			}
		});
		steps.runtime = ms();
		say('starting', { step: 'engine' });
		// /app/ is CheerpJ's name for this origin's files.
		// @ts-expect-error -- set by CheerpJ's loader
		const lib = await cheerpjRunLibrary(`/app${jar}`);
		/** @type {BrowserEngine} */
		const engine = await lib.tsundoku.browser.BrowserEngine;
		steps.library = ms();
		// /files/ is CheerpJ's persistent storage: converted extensions stay.
		const started = JSON.parse(await engine.start('/files/engine', origin));
		if (started.error) throw new Error(started.error);
		steps.started = ms();
		// One call into Java at a time, pages before covers (web/engine-queue.js).
		const call = engineQueue((head, body) => engine.handle(head, body), {
			// Only when the tab asked for the log (web/timing.js).
			onTiming: timing ? (t) => self.postMessage({ type: 'engine-timing', timing: t }) : undefined,
			profile: profile ?? undefined
		});
		port.onmessage = async ({ data }) => {
			const answer = await call(String(data.head), String(data.body ?? ''));
			port.postMessage({ id: data.id, answer });
		};
		startTiming({ state: 'ready' });
		say('ready', { steps });
	} catch (e) {
		// A Java exception is not a JavaScript one: String() on it can throw.
		let why = 'the engine failed to start';
		try {
			why = e instanceof Error ? e.message : String(e);
		} catch {
			/* keep the plain words */
		}
		startTiming({ state: 'failed' });
		say('failed', { why, steps });
	}
}

/**
 * A profile of the engine's calls, with the jar's range reads observed from now
 * on, however many: the worker's Resource Timing buffer keeps 250, and CheerpJ
 * reads the jar in many more ranges than that.
 * @param {string} jar
 */
function profiled(jar) {
	/** @type {PerformanceObserver | null} */
	let observer = null;
	const profile = engineProfile({ jar, pending: () => observer?.takeRecords() ?? [] });
	try {
		observer = new PerformanceObserver((list) => profile.observed(list.getEntries()));
		observer.observe({ type: 'resource', buffered: true });
	} catch {
		// No Resource Timing in this worker: the split stands, with no jar reads.
	}
	return profile;
}

/**
 * Whether the service worker already kept this build's jar (src/service-worker.ts,
 * `engineFile`), so the engine started here before on this build: a warm start.
 * CheerpJ's runtime comes from its CDN, whose answers carry no sizes to a page
 * (no Timing-Allow-Origin), so whether the browser's cache had it is not known.
 * @param {string} jar
 */
async function jarKept(jar) {
	try {
		return (await caches.match(new URL(jar, self.location.origin).href)) !== undefined;
	} catch {
		return false;
	}
}

self.onmessage = ({ data, ports }) => {
	if (data?.type === 'engine-start')
		void start(data.jar, data.origin, ports[0], data.timing === true);
	else if (data?.type === 'engine-fetched') {
		const settle = fetching.get(data.id);
		fetching.delete(data.id);
		settle?.(String(data.answer));
	}
};
