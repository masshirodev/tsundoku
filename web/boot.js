// Runs before SvelteKit's client in the web edition's shell (the adapter
// rewrites index.html to call it), in every tab (doc/WEB-EDITION.md):
//
// 1. The app's service worker must control the tab: every request the app
//    makes for data is the server's, and only that worker can send it there.
// 2. One tab leads: it holds the `tsundoku-server` Web Lock, starts the server
//    worker and answers the service worker's requests with it. SQLite's OPFS
//    pool lets one connection hold the database, so a second tab must not
//    open its own; it asks for the lock too and waits, and whichever tab is
//    first in line takes over when the leader closes.
// 3. Then the app starts. A leader starts it once its server is ready, so a
//    failure to start is shown; a tab that does not lead starts it at once,
//    and its requests wait in the service worker until a leader is ready.
//
// The message names are `MESSAGES` in src/lib/web/relay.ts.
//
// While it does, the tab shows the starting screen the shell painted
// (web/start.js): the header's rule fills one step at a time as each step
// really finishes, and a start that fails says why in its place.
import { connectFetcher } from '$lib/web/fetcher-client';
import { forDocument } from './cookies.js';
import { ENGINE_ORIGIN } from './engine-port.js';
import { ENGINE_JAR, engineStarter, relay as relayToSite } from './engine-start.js';
import { engineBoard } from '$lib/web/engine-state';
import { NO_FETCHER, fetcherConnection } from './site-fetch.js';
import { appBridge, appEngine } from './app-bridge.js';
import { pathOf, timingOn, timings } from './timing.js';
import { withoutKeepaliveOrNoStore } from './keepalive.js';
import { answerCallback } from '$lib/web/cloud/callback';
import { copyText } from '$lib/clipboard';
import { LANGUAGES_HEADER, tabLocale } from '$lib/i18n/locale';

/** The Android app's native side, inside the app (doc/ANDROID-EDITION.md); else null. */
const app = appBridge(window);
// @ts-expect-error the spike's measurements reach it from the app
window.__tsundokuApp = app;

/** The server worker's name inside the app: LOCAL, THIS PHONE's own library (web/process.js). */
const LOCAL_WORKER = 'tsundoku-local';

/** This tab's fetcher, shared by the engine and the server's site requests. */
const fetcherLink = fetcherConnection(() => connectFetcher());

/**
 * A site request of the server's (web/site-fetch.js), sent through the
 * fetcher; without one, the server worker falls back to the browser's fetch.
 * @param {Worker} worker
 * @param {{ id: number, head: string, body: string }} data
 */
async function answerSite(worker, data) {
	// Inside the app, the app's own HTTP client is the fetcher.
	if (app) {
		const answer = await app.call('fetch', data.head, data.body);
		worker.postMessage({ type: 'tsundoku-site-fetched', id: data.id, answer });
		return;
	}
	const connection = await fetcherLink.get();
	const answer =
		connection.state === 'ready' && connection.fetcher
			? await relayToSite(connection.fetcher, data.head, data.body)
			: NO_FETCHER;
	worker.postMessage({ type: 'tsundoku-site-fetched', id: data.id, answer });
}

/** What the server worker may ask of the app by name: its own downloads (web/phone-files.js). */
const APP_OPS = new Set(['queue', 'queue-control', 'files', 'file-read', 'file-remove']);

/**
 * A call of the server worker's to the app, which hears this page alone.
 * @param {Worker} worker
 * @param {{ id: number, op: string, args: string[] }} data
 */
async function answerApp(worker, data) {
	const answer =
		app && APP_OPS.has(data.op) ? await app.call(data.op, ...data.args) : 'ERR not in the app';
	worker.postMessage({ type: 'tsundoku-app-answer', id: data.id, answer });
}
import {
	OPENED_KEY,
	REVEAL_MS,
	START_KEY,
	classify,
	drawFailure,
	drawStart,
	failScreen,
	startView,
	startWordsFor,
	wordsIn
} from './start.js';

// Before the app runs a single request: its own keepalive requests would
// skip the service worker in Firefox, and with it the server, and its forms'
// no-store posts be refused offline (web/keepalive.js).
window.fetch = withoutKeepaliveOrNoStore(window.fetch.bind(window), location.origin);

const LOCK = 'tsundoku-server';
const MSG = {
	request: 'tsundoku-request',
	leader: 'tsundoku-leader',
	whoLeads: 'tsundoku-who-leads',
	precache: 'tsundoku-precache',
	build: 'tsundoku-build',
	whichBuild: 'tsundoku-which-build',
	reload: 'tsundoku-reload',
	awake: 'tsundoku-awake'
};
/** How often the leader says `awake` while an answer is open (relay.ts, `AWAKE_EVERY_MS`). */
const AWAKE_EVERY_MS = 10_000;

/** The build this tab runs (the adapter writes it into the shell): said to the
 * service worker, which keeps its files while the tab is open (c1138). */
const BUILD = document.getElementById('web-start')?.dataset.build ?? '';
// Kept on <html> too, where it stays once the starting screen is gone: the
// tests read it, and so can anyone asking which build a tab runs.
document.documentElement.dataset.webBuild = BUILD;

/** Where the start is, for the tests (`data-web-boot`) and for the unknown failure's report. */
let stage = 'registering';
/** @param {string} text */
const status = (text) => {
	stage = text;
	document.documentElement.dataset.webBoot = text;
};

/** Where this start is, carried over the first visit's reload (web/start.js). */
const view = startView(window, Date.now());

/**
 * The starting screens' words in this tab's language, as the shell carries
 * them (web/start.js, `paintTheStart`), picked by the rule the app follows:
 * the shell's first script picked the same with its copy of it. None carried
 * is English. At the module's top, so the pick must never throw
 * (`startWordsFor`): an undecodable cookie would leave the tab on STARTING.
 */
const WORDS = startWordsFor(wordsIn(document), document.cookie, navigator.languages);

/** @param {() => void} attempt */
const quietly = (attempt) => {
	try {
		attempt();
	} catch {
		// Storage refused: the start still runs, it only forgets its place.
	}
};

/** A step finished: the rule moves on, and the place is kept for a reload. */
function reached(/** @type {number} */ done) {
	view.done = Math.max(view.done, done);
	quietly(() =>
		sessionStorage.setItem(
			START_KEY,
			JSON.stringify({ first: view.first, done: view.done, since: view.since })
		)
	);
	drawStart(document, view, WORDS);
}

// A first visit says what this is once it has taken a moment (handoff
// `web-edition-start`, s1); a reload in between keeps the same moment.
if (view.first && !view.revealed)
	setTimeout(
		() => {
			view.revealed = true;
			drawStart(document, view, WORDS);
		},
		Math.max(0, REVEAL_MS - (Date.now() - view.since))
	);

/** @type {Worker | null} the server worker, once this tab leads and it is ready */
let server = null;

// Where the time goes, when this browser asked (web/timing.js): a test or a
// console reads window.__tsundokuTimings.
const timing = timings({ on: timingOn(), into: (globalThis.__tsundokuTimings = []) });

/** Settles once this tab knows whether it leads: a word sent before then would go to no one. */
let routed = () => {};
const folderRouted = new Promise((resolve) => (routed = () => resolve(undefined)));

/**
 * The page's words to the server worker on what it reads besides the library:
 * the picked folder (`tsundoku-folder`, doc/WEB-FOLDER.md, src/lib/web/folder.ts)
 * and the cloud services (`tsundoku-cloud`, doc/WEB-CLOUD.md,
 * src/lib/web/cloud/page.ts). Each goes to the server worker, which lives in
 * the tab that leads: this tab's own, or another's over a BroadcastChannel (a
 * handle and Files both travel by structured clone). Each message is
 * answered once (`<type>-done`), or given up on.
 * @param {string} type
 */
function workerWords(type) {
	const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(type) : null;
	/** @type {Map<string, (answer: any) => void>} */
	const waiting = new Map();
	/** Long enough for a large folder's walk or a chapter's download; past it, the answer is that none came. */
	const WAIT_MS = 300_000;

	/**
	 * One word to the server worker, answered once. The bound covers the whole
	 * wait, the start of this tab included: a tab that never learns whether it
	 * leads (a start that failed) answers that no one did.
	 * @param {Record<string, unknown>} message
	 */
	function op(message) {
		const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		return new Promise((resolve) => {
			waiting.set(id, resolve);
			setTimeout(() => {
				if (waiting.delete(id))
					resolve({ ok: false, error: 'the tab that holds the library did not answer' });
			}, WAIT_MS);
			void folderRouted.then(() => {
				if (!waiting.has(id)) return;
				const m = { ...message, type, id };
				if (server && relayTo) server.postMessage(m);
				else channel?.postMessage(m);
			});
		});
	}

	/** An answer from the server worker: this tab's, or another tab's to send on. @param {any} data */
	function answered(data) {
		const resolve = waiting.get(data.id);
		if (resolve) {
			waiting.delete(data.id);
			resolve(data);
		} else channel?.postMessage(data);
	}

	if (channel)
		channel.onmessage = ({ data }) => {
			// Another tab's message, for this tab's server when it leads.
			if (data?.type === type && server && relayTo) server.postMessage(data);
			else if (data?.type === `${type}-done` && waiting.has(data.id)) answered(data);
		};
	return { op, answered };
}

const folderWords = workerWords('tsundoku-folder');
const cloudWords = workerWords('tsundoku-cloud');
/** @type {any} */ (window).__tsundokuFolder = folderWords.op;
/** @type {any} */ (window).__tsundokuCloud = cloudWords.op;

/**
 * The engine's state in every tab (src/lib/web/engine-state.ts): the leader
 * says it, and the screens of each tab read `window.__tsundokuEngine`.
 */
const engineNews = engineBoard({
	channel:
		typeof BroadcastChannel === 'function' ? new BroadcastChannel('tsundoku-engine-state') : null,
	show: (news) => {
		/** @type {any} */ (window).__tsundokuEngine = news;
		window.dispatchEvent(new Event('tsundoku:engine'));
	}
});

/** Tells the service worker this tab's server takes the requests. */
function announce() {
	navigator.serviceWorker.controller?.postMessage({ type: MSG.leader, build: BUILD });
}

/** Tells the service worker which build this tab runs. */
function sayBuild() {
	navigator.serviceWorker.controller?.postMessage({ type: MSG.build, build: BUILD });
}

/** @type {HTMLIFrameElement | null} */
let pluginBox = null;

/**
 * The box LNReader plugins run in (web/plugin-frame.html; doc/NOVELS.md, "The
 * browser host"), made when the server worker first needs one and again when
 * the last stopped answering. This tab only makes the frame and hands it the
 * server worker's port: the two speak to each other, never to this page.
 * `allow-same-origin` must never join the sandbox: with it the frame would be
 * this origin, its library and its cookies included.
 * @param {MessagePort} port
 */
function openPluginBox(port) {
	pluginBox?.remove();
	const frame = document.createElement('iframe');
	pluginBox = frame;
	frame.setAttribute('sandbox', 'allow-scripts');
	frame.style.display = 'none';
	frame.addEventListener('load', () => frame.contentWindow?.postMessage(null, '*', [port]), {
		once: true
	});
	frame.src = '/plugin-frame.html';
	document.body.append(frame);
}

/** Starts the server worker; resolves once it is ready to answer. */
function startServer() {
	status('starting the server');
	// Inside the app this server is LOCAL, and its name says so before any of
	// its code runs (web/process.js; src/lib/server/edition.ts).
	const worker = new Worker('/server/worker.js', {
		type: 'module',
		...(app ? { name: LOCAL_WORKER } : {})
	});
	/** @type {Map<number, MessagePort>} */
	const pending = new Map();
	/** @type {Map<number, { path: string, sent: number, head?: number, status?: number, waited?: number }>} when each request left (and its head came back), for the timing log */
	const sentAt = new Map();
	let next = 1;
	/**
	 * While an answer is open the service worker passing it on is told every
	 * few seconds: Firefox ends a worker 30 s after its last event, mid-body,
	 * and the page's answer then just stops (src/lib/web/relay.ts, `awake`).
	 * @type {ReturnType<typeof setInterval> | null}
	 */
	let awake = null;
	const keepAwake = () => {
		if (pending.size > 0) {
			awake ??= setInterval(
				() => navigator.serviceWorker.controller?.postMessage({ type: MSG.awake }),
				AWAKE_EVERY_MS
			);
		} else if (awake) {
			clearInterval(awake);
			awake = null;
		}
	};
	/** @type {(message: any, ports: readonly MessagePort[]) => void} */
	const relay = (data, ports) => {
		const id = next++;
		pending.set(id, ports[0]);
		keepAwake();
		if (timing.on) sentAt.set(id, { path: pathOf(String(data.url)), sent: performance.now() });
		// The browser's cookies go with the request, read now, so a cookie set
		// by the answer before this one is in it (web/cookies.js).
		// The tab's languages too, so the server decides the language from
		// what the tab decided from (src/lib/i18n/locale.ts, `tabLocale`).
		const headers = [
			.../** @type {[string, string][]} */ (data.headers ?? []).filter(
				([k]) => k.toLowerCase() !== LANGUAGES_HEADER
			),
			[LANGUAGES_HEADER, navigator.languages.join(',')]
		];
		worker.postMessage(
			{ ...data, headers, id, cookie: document.cookie },
			data.body ? [data.body] : []
		);
	};
	/** A request answered whole: its port let go, and its time logged (web/timing.js). @param {number} id @param {number} [status] */
	const finish = (id, status) => {
		pending.delete(id);
		keepAwake();
		const sent = sentAt.get(id);
		if (!sent) return;
		sentAt.delete(id);
		const now = performance.now();
		timing.record({
			kind: 'request',
			path: sent.path,
			ms: Math.round(now - sent.sent),
			// A streamed answer's head, when the page could start drawing.
			...(sent.head ? { head: Math.round(sent.head - sent.sent) } : {}),
			// Held in the server worker's picture lane (web/request-lanes.js).
			...(sent.waited ? { waited: sent.waited } : {}),
			status: status ?? sent.status
		});
	};
	return new Promise((resolve, reject) => {
		worker.onmessage = ({ data, ports }) => {
			if (data.type === 'tsundoku-ready') resolve(relay);
			else if (data.type === 'tsundoku-step') reached(data.step === 'server' ? 2 : 3);
			else if (data.type === 'tsundoku-failed')
				reject(
					Object.assign(new Error(data.error), {
						name: data.name || 'Error',
						missing: data.missing
					})
				);
			else if (data.type === 'tsundoku-site-fetch') void answerSite(worker, data);
			else if (data.type === 'tsundoku-app') void answerApp(worker, data);
			else if (data.type === 'tsundoku-plugin-box') openPluginBox(ports[0]);
			else if (data.type === 'tsundoku-folder-done') folderWords.answered(data);
			else if (data.type === 'tsundoku-cloud-done') cloudWords.answered(data);
			else if (data.type === 'tsundoku-response') {
				// What the server set goes into the browser's own jar before the
				// answer is passed on, so the next request carries it.
				for (const c of data.setCookies ?? []) document.cookie = forDocument(c);
				pending.get(data.id)?.postMessage(data, data.body ? [data.body] : []);
				const sent = sentAt.get(data.id);
				if (sent && data.waited) sent.waited = data.waited;
				// A streamed body follows in pieces, passed on as they come.
				if (data.stream) {
					if (sent) Object.assign(sent, { head: performance.now(), status: data.status });
				} else finish(data.id, data.status);
			} else if (data.type === 'tsundoku-chunk') {
				pending.get(data.id)?.postMessage(data, [data.chunk]);
			} else if (data.type === 'tsundoku-end') {
				pending.get(data.id)?.postMessage(data);
				finish(data.id);
			}
		};
		worker.onerror = (e) => reject(new Error(e.message || 'the server worker failed to load'));
		server = worker;
	});
}

/** @type {((message: any, ports: readonly MessagePort[]) => void) | null} */
let relayTo = null;

/**
 * Asks for the lead, and keeps it for as long as this tab is open: the lock
 * is held by a promise that never settles, and the browser lets it go with
 * the tab. A server that fails to start gives the lock up, so another tab
 * can try.
 *
 * @param {{ ifAvailable?: boolean }} options `ifAvailable` asks without queueing
 * @returns {{ got: Promise<boolean>, serving: Promise<void> }} whether this
 *   tab got the lock, once that is decided; and its server being ready
 */
function lead(options) {
	/** @type {(got: boolean) => void} */ let decide = () => {};
	/** @type {(e: unknown) => void} */ let refuse = () => {};
	/** @type {() => void} */ let ready = () => {};
	/** @type {(e: unknown) => void} */ let fail = () => {};
	const got = new Promise((resolve, reject) => ((decide = resolve), (refuse = reject)));
	const serving = new Promise((resolve, reject) => ((ready = () => resolve()), (fail = reject)));
	navigator.locks
		.request(LOCK, options, async (lock) => {
			if (!lock) return decide(false);
			decide(true);
			// Whatever the last leader said of its engine went with it.
			engineNews.lead();
			relayTo = await startServer();
			reached(4);
			status('ready');
			announce();
			ready();
			startEngine();
			return new Promise(() => {});
		})
		.catch((e) => {
			refuse(e);
			fail(e);
		});
	return { got, serving };
}

/**
 * The extension engine, once this tab's server is up (doc/WEB-EDITION.md,
 * "The engine"): started in its own worker, only when a fetcher answers, and
 * tried again when the tab is focused (a fetcher installed meanwhile).
 */
function startEngine() {
	if (!server) return;
	// Inside the app the engine is the app's own, ready as the app is.
	if (app) {
		appEngine(app, server);
		document.documentElement.dataset.webEngine = 'ready';
		engineNews.say({ state: 'ready' });
		return;
	}
	const starter = engineStarter({
		server,
		connect: () => fetcherLink.get(),
		makeWorker: () => new Worker('/engine-worker.js'),
		// A static host may answer a missing file with the app's page: only a
		// jar is a jar.
		hasJar: () =>
			fetch(ENGINE_JAR, { headers: { range: 'bytes=0-0' } }).then(
				(r) => r.ok && (r.headers.get('content-type') ?? '').includes('java-archive'),
				() => false
			),
		origin: ENGINE_ORIGIN,
		timing,
		onNews: (news) => {
			document.documentElement.dataset.webEngine = news.state;
			engineNews.say(news);
		}
	});
	void starter.attempt();
	// A fetcher installed or granted meanwhile is noticed when the tab is
	// focused again, by the engine and the site requests alike.
	window.addEventListener('focus', () => void fetcherLink.retry().then(() => starter.attempt()));
}

/** Whether `new Worker(url, { type: 'module' })` is understood: a browser
 * that does not know module workers never reads the option. */
function moduleWorkers() {
	let read = false;
	const url = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));
	try {
		new Worker(url, {
			get type() {
				read = true;
				return /** @type {const} */ ('module');
			}
		}).terminate();
	} catch {
		// Refused after reading the option still counts as understood.
	} finally {
		URL.revokeObjectURL(url);
	}
	return read;
}

/** What the browser offers, looked at before anything starts (web/start.js, Probe). */
const probe = {
	// A plain-http address takes the parts below away: that is its own screen.
	secure: self.isSecureContext !== false,
	serviceWorker: !!navigator.serviceWorker,
	moduleWorkers: typeof Worker === 'function' && moduleWorkers(),
	locks: !!navigator.locks,
	storageDirectory: typeof navigator.storage?.getDirectory === 'function'
};

/**
 * The app has drawn its first screen: the starting screen goes in the same
 * frame, so the app opens in place, its bar and wordmark where these were.
 * An app that fails before it draws anything is a failure to start.
 */
function handOver() {
	const screen = document.getElementById('web-start');
	const target = document.querySelector('body > div[style="display: contents"]');
	if (!screen || !target) return;
	const drawn = () => [...target.children].some((c) => c.tagName !== 'SCRIPT');
	/** @param {ErrorEvent | PromiseRejectionEvent} e */
	const broke = (e) => fail('reason' in e ? e.reason : (e.error ?? e.message));
	const done = () => {
		observer.disconnect();
		removeEventListener('error', broke);
		removeEventListener('unhandledrejection', broke);
		requestAnimationFrame(() => screen.remove());
	};
	const observer = new MutationObserver(() => drawn() && done());
	observer.observe(target, { childList: true });
	addEventListener('error', broke);
	addEventListener('unhandledrejection', broke);
}

async function boot() {
	status('registering');
	if (!probe.serviceWorker || !probe.moduleWorkers || !probe.locks || !probe.storageDirectory)
		throw new Error('the browser lacks a part the web edition needs');
	// Storage refused shows here first, before anything is registered: OPFS
	// refuses with a SecurityError when the site may not keep data.
	await navigator.storage.getDirectory();
	await navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
	await navigator.serviceWorker.ready;
	if (!navigator.serviceWorker.controller) {
		// A first visit is not controlled until it loads again.
		// The reload is not a step: the page after it carries the same picture
		// on (the step reached is kept for it).
		reached(1);
		status('reloading');
		location.reload();
		return;
	}
	reached(1);

	navigator.serviceWorker.onmessage = ({ data, ports }) => {
		if (data?.type === MSG.request && relayTo) relayTo(data, ports);
		// The service worker was stopped and forgot who leads: say so again.
		else if (data?.type === MSG.whoLeads && relayTo) announce();
		else if (data?.type === MSG.whichBuild) sayBuild();
		// Another tab is going to a new build: every tab goes, so none is left
		// talking to a server of another build (doc/WEB-EDITION.md, "A new build").
		else if (data?.type === MSG.reload) location.reload();
	};
	sayBuild();

	const first = lead({ ifAvailable: true });
	if (await first.got) await first.serving.finally(routed);
	else {
		routed();
		engineNews.ask();
		// Another tab's server answers this one: nothing more of its own to start.
		reached(4);
		status('ready');
		// First in line for when the leader closes. A failure then is logged:
		// the app is already running, and the next tab in line takes over.
		const later = lead({});
		later.got.catch(() => {});
		later.serving.catch((e) => console.error('the web edition could not take over', e));
	}
	// Keep the app for offline use, now that this tab has what it needs.
	navigator.serviceWorker.controller?.postMessage({ type: MSG.precache });
	// The library has opened here: the next visit is a later one, and a
	// reload of this one starts again rather than carrying a finished start.
	quietly(() => localStorage.setItem(OPENED_KEY, '1'));
	quietly(() => sessionStorage.removeItem(START_KEY));
	handOver();
	// The shell was built once for every reader: the language is this tab's
	// to decide, by the order its server follows, before the client reads it
	// off <html lang> (src/hooks.client.ts, doc/I18N.md). The shell's first
	// script set the same from its copy of the rule; this is the rule itself.
	document.documentElement.lang = tabLocale(document.cookie, navigator.languages);
	window.__tsundokuStart();
}

let failed = false;
/** Shows why the tab could not start, in place of the starting line. */
function fail(/** @type {unknown} */ e) {
	if (failed) return;
	failed = true;
	const at = stage;
	status('failed');
	server?.terminate();
	quietly(() => sessionStorage.removeItem(START_KEY));
	const f = classify({ error: e, at, probe, userAgent: navigator.userAgent });
	const build = document.getElementById('web-start')?.dataset.build ?? '';
	drawFailure(
		document,
		f.kind,
		failScreen(f, { host: location.host, userAgent: navigator.userAgent, build }, WORDS),
		{
			primary: () => location.reload(),
			// Every COPY's rule (`copyText`), the hidden text area on a plain-http
			// address included. The screen says COPIED only for a copy that took.
			copy: async (text) => {
				if (!(await copyText(text))) throw new Error('nothing was copied');
			}
		},
		WORDS
	);
	console.error(e);
}

// A cloud service's sign-in coming back (doc/WEB-CLOUD.md, "Signing in"): this
// tab holds only the answer, so nothing of the app starts here.
if (!answerCallback(/** @type {any} */ (window))) boot().catch(fail);
