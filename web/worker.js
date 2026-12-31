// The web edition's server: SvelteKit's own Server, built for the self-hosted
// app's routes, running in a dedicated Worker of the page (doc/WEB-EDITION.md).
// The service worker hands it the page's requests through the page (boot.js);
// it answers with exactly what the Node server would have.
import './process.js';
import { keepCookies, setCookiesOf, withCookie } from './cookies.js';
import { enginePort } from './engine-port.js';
import { siteFetch } from './site-fetch.js';
import { pluginHost } from './plugin-host.js';
import { readFileSync, tidyFiles, usePhone } from './fs.js';
import { bridge, findFolder, onFolderMessage } from './folder-worker.js';
import { cloudBridge, findClouds, onCloudMessage } from './cloud-worker.js';
import { ready } from './sqlite.js';
import { laneOf, requestLanes } from './request-lanes.js';
import { Server } from 'tsundoku-web:server';
import { manifest } from 'tsundoku-web:manifest';

// Before any server code makes a response: the cookies it sets are kept
// (web/cookies.js), though the browser drops them from a script-made one.
keepCookies();

// The tab shows each step as it really finishes (web/start.js, STEPS): the
// server's code is loaded once this module runs at all; then the library
// opens (SQLite and its pool); then the server starts, which on a first visit
// climbs every migration.
self.postMessage({ type: 'tsundoku-step', step: 'server' });

/** What this browser lacks for the library, as the could-not-start screen names it. */
function missing() {
	const handle = /** @type {any} */ (globalThis).FileSystemFileHandle;
	return handle && 'createSyncAccessHandle' in handle.prototype ? [] : ['SYNCHRONOUS FILE ACCESS'];
}

/** Whether this is the phone app's own library, whose sites the app's client asks. */
const local = globalThis.process.env.TSUNDOKU_EDITION === 'local';
/** The app's side of it, there only. @type {ReturnType<typeof usePhone> | null} */
let phone = null;

const started = (async () => {
	const lacking = missing();
	if (lacking.length > 0)
		throw Object.assign(new Error(`missing: ${lacking.join(', ')}`), { missing: lacking });
	await ready();
	// The pool is this worker's alone now, so no other tab's worker is still
	// writing: what one left half done goes (web/kept-files.js).
	await tidyFiles().catch((e) => console.error('the kept files could not be looked through', e));
	if (local) {
		phone = usePhone((message) => self.postMessage(message));
		// The app's queue and files, as the server code asks for them
		// (src/lib/server/engine/worker.ts, `phoneBridge`).
		/** @type {any} */ (globalThis).__tsundokuPhone = phone;
		// Before the first page is answered: the app opened on a chapter asks for
		// its pages at once, and until the app has said what it keeps that
		// chapter would read NOT DOWNLOADED. An app that doesn't say holds the
		// library for this long and no longer; it is asked again (engine/run.ts).
		await Promise.race([
			phone.refresh().catch((e) => console.warn(`tsundoku: ${e?.message ?? e}`)),
			new Promise((resolve) => setTimeout(resolve, 5_000))
		]);
	}
	self.postMessage({ type: 'tsundoku-step', step: 'library' });
	const server = new Server(manifest);
	await server.init({
		env: globalThis.process.env,
		read: (file) => fetch(`/${file}`).then((r) => r.body)
	});
	return server;
})();

// The picked folder, as the server code asks after it (import/folder.ts),
// and found again by this worker itself once the library is open: a tab
// taking the lead reads the same IndexedDB record (doc/WEB-FOLDER.md).
/** @type {any} */ (globalThis).__tsundokuFolder = bridge;
started.then(() => findFolder()).catch((e) => console.error('the folder could not be found', e));
// The cloud services the browser keeps, the same way (doc/WEB-CLOUD.md).
/** @type {any} */ (globalThis).__tsundokuCloud = cloudBridge;
started.then(() => findClouds()).catch((e) => console.error('the cloud could not be found', e));

/**
 * An answer's headers. On THIS PHONE a page of this library's may be framed by
 * this library alone: the app opens strangers' pages too, to pass a site's
 * browser check (doc/ANDROID.md), and the service worker would answer a frame.
 */
const headersOf = (/** @type {Response} */ response) => {
	const said = [...response.headers];
	if (local && response.headers.get('content-type')?.startsWith('text/html'))
		said.push(['x-frame-options', 'SAMEORIGIN']);
	return said;
};

// Before any server code runs a request: its calls to ENGINE_URL go to the
// engine's worker, another site's through the tab's fetcher, this origin's
// to the browser.
const sites = siteFetch({
	native: globalThis.fetch.bind(globalThis),
	origin: self.location.origin,
	post: (message) => self.postMessage(message),
	local
});
// The novel plugins' host, as the server code asks for it (novels/host.ts,
// pluginBridge). What a plugin runs on is loaded with the first one asked.
/** @type {any} */ (globalThis).__tsundokuPlugins = pluginHost({
	open: (port) => self.postMessage({ type: 'tsundoku-plugin-box' }, [port]),
	runtime: () => import('tsundoku-web:plugin-runtime').then((m) => m.default),
	read: (file) => String(readFileSync(file, 'utf8')),
	fetch: sites.fetchForPlugin,
	local
});
const engine = enginePort(sites.fetch);
// The tab's first word comes a moment after this worker is ready (it looks for
// the engine's jar and the fetcher), so a source opened right after the page
// loads would find an engine that is off. Held until that word instead.
engine.set({ state: 'starting', why: 'the tab has not said whether it has an engine' });
globalThis.fetch = engine.fetch;

// A page's data before the pictures already waiting (web/request-lanes.js).
const lanes = requestLanes();

/**
 * The test build's switch (doc/TESTING.md, "The web edition"): a POST to
 * `/__tsundoku-test/refuse-saves`, an address no route has, arms it, and
 * every form action this server is asked is then answered 500, which the
 * page tells as NOT SAVED, until a POST to `/__tsundoku-test/accept-saves`
 * disarms it. Until, not once: every navigation sends each failed save again
 * (`saves.nudge`), so a refusal that let the next one through would take
 * the band down on the first click, where a workstation that refuses keeps
 * refusing. `__WEB_TEST_SEAMS__` is true only in the web suite's own build
 * (vite.config.ts), so a plain build folds every use of it away, the
 * addresses with it. It lives in this worker, so in one tab, until the tab
 * starts again.
 */
let refusingSaves = false;

self.onmessage = async ({ data, ports }) => {
	// The tab's word on the engine (web/boot.js): a port when it starts one,
	// then each change of state.
	if (data?.type === 'tsundoku-engine') return engine.set(data, ports[0]);
	if (data?.type === 'tsundoku-site-fetched') return sites.answered(data);
	if (data?.type === 'tsundoku-app-answer') return phone?.answered(data);
	if (data?.type === 'tsundoku-folder')
		return void onFolderMessage(data, (m) => self.postMessage(m));
	if (data?.type === 'tsundoku-cloud') return void onCloudMessage(data, (m) => self.postMessage(m));
	if (data?.type !== 'tsundoku-request') return;
	const { id, url, method, headers, body, cookie, destination } = data;
	const lane = laneOf({ url, method, destination });
	const { done, waited } = await lanes.admit(lane);
	try {
		if (__WEB_TEST_SEAMS__) {
			const at = new URL(url);
			const seam = /^\/__tsundoku-test\/(refuse|accept)-saves$/.exec(at.pathname);
			if (method === 'POST' && seam) {
				refusingSaves = seam[1] === 'refuse';
				self.postMessage({ type: 'tsundoku-response', id, status: 204, headers: [], body: null });
				return;
			}
			// A form action, as `send` and `use:enhance` post one.
			const action =
				method === 'POST' &&
				at.search.startsWith('?/') &&
				new Headers(headers).get('x-sveltekit-action') === 'true';
			if (refusingSaves && action) {
				self.postMessage({ type: 'tsundoku-response', id, status: 500, headers: [], body: null });
				return;
			}
		}
		const server = await started;
		const request = withCookie(
			new Request(url, { method, headers, body: body ?? undefined }),
			cookie ?? ''
		);
		const response = await server.respond(request, { getClientAddress: () => '127.0.0.1' });
		// The head at once, then the body as the server makes it: SvelteKit
		// streams a load's promises (a source's series, a search's results),
		// and a page draws what it has while the rest is on its way
		// (src/lib/web/relay.ts, RELAY_CHUNK).
		const head = {
			type: 'tsundoku-response',
			id,
			status: response.status,
			statusText: response.statusText,
			headers: headersOf(response),
			setCookies: setCookiesOf(response.headers),
			// How long the picture lane held it, for the timing log (web/timing.js).
			...(waited > 0 ? { waited } : {})
		};
		// A page's own answer is out: it no longer needs to go first.
		if (lane === 'page') done();
		if (!response.body) {
			self.postMessage({ ...head, body: null });
			return;
		}
		self.postMessage({ ...head, body: null, stream: true });
		const reader = response.body.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				// Its own copy, so the transfer never takes a buffer the server still holds.
				const chunk = value.slice().buffer;
				self.postMessage({ type: 'tsundoku-chunk', id, chunk }, [chunk]);
			}
			self.postMessage({ type: 'tsundoku-end', id });
		} catch (e) {
			self.postMessage({ type: 'tsundoku-end', id, error: String(e?.message ?? e) });
		}
	} catch (e) {
		const text = new TextEncoder().encode(`web edition server error: ${e?.stack ?? e}`).buffer;
		self.postMessage(
			{
				type: 'tsundoku-response',
				id,
				status: 500,
				statusText: 'Server error',
				headers: [['content-type', 'text/plain']],
				body: text
			},
			[text]
		);
	} finally {
		done();
	}
};

started.then(
	() => self.postMessage({ type: 'tsundoku-ready' }),
	// The name and what is missing travel beside the text: the tab tells a
	// refused storage and a browser too old apart by them (web/start.js, classify).
	(e) =>
		self.postMessage({
			type: 'tsundoku-failed',
			// Firefox's stack leaves the message out; Chrome's starts with it.
			error:
				e?.stack && String(e.stack).includes(String(e?.message))
					? String(e.stack)
					: [String(e), e?.stack].filter(Boolean).join('\n'),
			name: typeof e?.name === 'string' ? e.name : '',
			missing: Array.isArray(e?.missing) ? e.missing : []
		})
);
