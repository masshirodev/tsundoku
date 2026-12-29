/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { build, files, prerendered, version } from '$service-worker';
import { byteRange } from '$lib/cache/policy';
import { ENTRIES } from '$lib/cache/buckets/entries';
import { EPISODES } from '$lib/cache/buckets/episodes';
import { SCREENS, storable } from '$lib/cache/buckets/screens';
import {
	IMMUTABLE,
	isDocument,
	isShell,
	namedChunks,
	pickKept,
	shellsToKeep,
	type Kept,
	type Shell
} from '$lib/cache/kept-shells';
import { builds as buildsOf, shellName, stale } from '$lib/web/builds';
import { MESSAGES, postedForm, relay } from '$lib/web/relay';

/**
 * Offline (doc/OFFLINE.md). The app shell for this build (its scripts,
 * styles and fonts), and three buckets, each named by its own module
 * (`$lib/cache/buckets/`):
 *
 * - `ENTRIES`: chapters the reader or ↓ CACHE put there, served first, so a
 *   cached chapter opens with no network at all;
 * - `EPISODES`: an anime's downloaded episodes, kept by the player;
 * - `SCREENS`: the last copy of each screen, used only when the workstation
 *   can't be reached. The only one this worker writes (`storable`).
 *
 * Nothing rendered while reveal is on is kept: the server marks those
 * responses `no-store` (src/hooks.server.ts), and a `no-store` response is
 * never written here. Only same-origin GETs are handled; writes always go to
 * the network.
 *
 * The web edition (doc/WEB-EDITION.md) builds this same worker with
 * `__WEB_EDITION__`. Its server is not on the network but in one open tab,
 * so where this worker would fetch from the server it asks that tab instead
 * (`$lib/web/relay`), and every request the server answers is answered
 * here, since nothing else could: writes, `/api/*`, a screen's data. Its
 * navigations get the app's shell, which then loads its data the same way.
 */
const sw = self as unknown as ServiceWorkerGlobalScope;

const web = __WEB_EDITION__ ? relay(sw.clients) : null;
/** The web edition's builds: which one to serve, which ones' files to keep (c1138). */
const builds = __WEB_EDITION__ ? buildsOf(version) : null;

/** The app's server: the network, or in the web edition the leading tab. */
const server = (req: Request): Promise<Response> => (web ? web.send(req) : fetch(req));

/**
 * The web edition's own files beside the client's: its shell, `boot.js` and
 * the server worker's code. Plain network files, like the client's.
 */
const webFile = (path: string) =>
	path === '/index.html' ||
	path === '/boot.js' ||
	path === '/engine-worker.js' ||
	path.startsWith('/server/') ||
	path.startsWith('/engine/');

/**
 * A file of the web edition's shell, from the build being served (c1138):
 * the leader's while its server runs an older one, so a tab opened meanwhile
 * runs that build too. A file named by its content (`/_app/immutable/`, a
 * server chunk) is the same file in any build that has it, so any kept build
 * answers it; a fixed name (`/index.html`, `/boot.js`, `/server/worker.js`)
 * comes from the served build only, or the network.
 */
async function webShellFile(req: Request | string, path: string): Promise<Response> {
	const served = shellName(builds?.serving() ?? version);
	for (const name of new Set([served, SHELL])) {
		const hit = await (await caches.open(name)).match(req);
		if (hit) return hit;
	}
	const named = path.startsWith('/_app/immutable/') || isServerChunk(path);
	return (named && (await caches.match(req))) || fetch(req);
}
const isServerChunk = (path: string) =>
	path.startsWith('/server/') && path !== '/server/worker.js' && path !== '/server/files.json';

/** Every file the build puts on the network, kept or not (the dictionary is
 * one): in the web edition, the requests that are not the server's. */
const STATIC = new Set([...build, ...files, ...prerendered]);

const SHELL = shellName(version);
// kuromoji's dictionary (~18MB, static/dict) is fetched when a lookup first
// needs it (doc/JAPANESE.md), never precached with the app shell.
const ASSETS = new Set([...build, ...files.filter((f) => !f.startsWith('/dict/'))]);

/** The app shell, kept for this build. The web edition keeps its own files too, listed by its build. */
async function precache(): Promise<void> {
	const own: string[] = __WEB_EDITION__
		? await fetch('/server/files.json').then((r) => r.json() as Promise<string[]>)
		: [];
	// Only what this build's cache lacks, a batch at a time. A build's files
	// never change under its name, and the web edition asks again at every
	// start: copying them all each time is a burst Chromium fails the tab's
	// own requests in (past some thousand files), and a rewrite that moves
	// what the browser counts as used while downloads are measured against it.
	const cache = await caches.open(SHELL);
	const have = new Set((await cache.keys()).map((r) => r.url));
	const want = [...ASSETS, ...own].filter((f) => !have.has(new URL(f, sw.location.href).href));
	for (let i = 0; i < want.length; i += PRECACHE_BATCH)
		await cache.addAll(want.slice(i, i + PRECACHE_BATCH));
}
/** How many files the shell is kept by at once (precache). */
const PRECACHE_BATCH = 100;

sw.addEventListener('install', (event) => {
	// The web edition's tab cannot start until this worker controls it, and
	// keeping the whole app first would hold every first visit for it: its
	// tab asks for the copy once it runs (MESSAGES.precache) instead.
	if (__WEB_EDITION__) event.waitUntil(sw.skipWaiting());
	else event.waitUntil(precache().then(() => sw.skipWaiting()));
});

sw.addEventListener('message', (event) => {
	if (!web || !builds) return;
	const data = event.data as { type?: string; build?: unknown } | null;
	// The leader, while an answer is open: the message itself is the event that
	// keeps this worker up, and it is held until nothing is open (relay.ts).
	if (data?.type === MESSAGES.awake) return void event.waitUntil(web.quiet());
	const from = event.source as { id?: unknown } | null;
	const id = typeof from?.id === 'string' ? from.id : null;
	// A tab's build, said on its own (every tab, at its start and when asked)
	// or with its leading: kept while it is open, and the leader's served.
	const build = typeof data?.build === 'string' ? data.build : null;
	if (data?.type === MESSAGES.leader) builds.leader(build);
	if ((data?.type === MESSAGES.leader || data?.type === MESSAGES.build) && id && build) {
		builds.report(id, build);
		event.waitUntil(prune());
	}
	if (web.onMessage(event) || data?.type === MESSAGES.build) return;
	if (data?.type === MESSAGES.precache) event.waitUntil(precache());
	else if (data?.type === MESSAGES.workerBuild) event.ports[0]?.postMessage(version);
	else if (data?.type === MESSAGES.moving) {
		// One tab is going to the new build: every other goes with it, so no
		// tab is left talking to a server of another build.
		builds.move();
		event.ports[0]?.postMessage(true);
		event.waitUntil(
			sw.clients.matchAll({ type: 'window' }).then((all) => {
				for (const w of all) if (w.id !== id) w.postMessage({ type: MESSAGES.reload });
			})
		);
	}
});

/**
 * The web edition deletes a build's files only once no open tab runs it: a
 * tab's server loads its route chunks lazily, and a deploy takes the old ones
 * off the host (c1138). Asked of every open tab when it is not known.
 */
async function prune(): Promise<void> {
	if (!builds) return;
	const open = await sw.clients.matchAll({ type: 'window' });
	const keep = builds.keep(open.map((c) => c.id));
	if (keep) {
		await Promise.all(stale(await caches.keys(), keep).map((k) => caches.delete(k)));
		return;
	}
	// Asked once each: a tab too old to answer must not have every other
	// tab's answer ask again, round and round. Its build stays until it closes.
	for (const w of open)
		if (!askedBuild.has(w.id)) {
			askedBuild.add(w.id);
			w.postMessage({ type: MESSAGES.whichBuild });
		}
}
/** The tabs already asked which build they run, by this worker. */
const askedBuild = new Set<string>();

sw.addEventListener('activate', (event) => {
	// The web edition keeps older builds' files while a tab runs them (prune).
	if (__WEB_EDITION__) {
		event.waitUntil(sw.clients.claim().then(prune));
		return;
	}
	event.waitUntil(
		settleShells()
			.catch((e: unknown) =>
				// Every older shell stays: a kept screen that needs one still runs.
				console.warn('tsundoku: the update kept every older shell, its check failed:', e)
			)
			.then(() => sw.clients.claim())
	);
});

/**
 * After an update: keep each older build's shell while a kept document still
 * names its files, so a screen kept under that build still runs offline, and
 * drop the rest (src/lib/cache/kept-shells.ts; doc/OFFLINE.md). The documents
 * are the screens this worker keeps and the reader pages the device cache
 * keeps. A screen whose files are in no shell at all can never run again, so
 * it is deleted, and the library offers no CONTINUE row to it; a reader page
 * is the device cache's, which replaces it the next time its chapter opens
 * online. One line in the worker's console says what was kept.
 */
async function settleShells(): Promise<void> {
	const started = Date.now();
	const names = await caches.keys();
	const shells: Shell[] = await Promise.all(
		names.filter(isShell).map(async (name) => {
			const paths = new Set(
				(await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)
			);
			return { name, has: (p: string) => paths.has(p) };
		})
	);
	const kept = [
		...(names.includes(SCREENS) ? await documentsIn(SCREENS, () => true) : []),
		...(names.includes(ENTRIES) ? await documentsIn(ENTRIES, (p) => /^\/read\/\d+$/.test(p)) : [])
	];
	const { keep, unservable } = shellsToKeep(kept, shells, SHELL);
	const dropped = shells.map((s) => s.name).filter((n) => !keep.has(n));
	await Promise.all(dropped.map((n) => caches.delete(n)));
	const dead = kept.filter((d) => d.cache === SCREENS && unservable.includes(d.key));
	if (dead.length) {
		const screens = await caches.open(SCREENS);
		await Promise.all(dead.map((d) => screens.delete(d.request)));
	}
	console.info(
		`tsundoku: build ${version} keeps ${[...keep].join(', ')}; dropped ${dropped.length} older ` +
			`shell(s); ${kept.length} kept document(s), ${unservable.length} unservable, ` +
			`${dead.length} deleted from ${SCREENS}; ${Date.now() - started} ms`
	);
}

/** The documents kept in one cache whose path `wanted` takes, with the files each names. */
async function documentsIn(
	name: string,
	wanted: (path: string) => boolean
): Promise<(Kept & { cache: string; request: Request })[]> {
	const cache = await caches.open(name);
	const found = [];
	for (const request of await cache.keys()) {
		if (!wanted(new URL(request.url).pathname)) continue;
		const res = await cache.match(request);
		if (!res || !isDocument(res.headers.get('content-type'))) continue;
		const chunks = namedChunks(await res.text(), request.url);
		found.push({ key: request.url, chunks, cache: name, request });
	}
	return found;
}

/**
 * The shell caches holding each of `paths`, by path (absent: in none). A kept
 * page names some two hundred files, its modulepreload tags among them, so
 * each shell's keys are read once, as `settleShells` reads them, rather than
 * one `match` per path per shell on every offline navigation.
 */
async function shellsHolding(paths: readonly string[]): Promise<Map<string, string>> {
	const held = new Map<string, string>();
	if (!paths.length) return held;
	for (const name of (await caches.keys()).filter(isShell)) {
		const cache = await caches.open(name);
		const has = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
		for (const path of paths) if (!held.has(path) && has.has(path)) held.set(path, name);
		if (held.size === paths.length) break;
	}
	return held;
}

/** The network, and a copy kept for when it's gone. */
async function networkFirst(
	req: Request,
	fallbackCaches: string[],
	keepIn?: string
): Promise<Response> {
	try {
		const res = await server(req);
		if (keepIn && storable(res)) {
			const copy = res.clone();
			void caches.open(keepIn).then((c) => c.put(req, copy));
		}
		return res;
	} catch (e) {
		const kept: { from: string; res: Response }[] = [];
		for (const name of fallbackCaches) {
			const hit = await (await caches.open(name)).match(req, { ignoreSearch: true });
			if (hit) kept.push({ from: name, res: hit });
		}
		if (req.mode === 'navigate') {
			// Nothing kept for this screen that runs: the library, if it was ever seen.
			const home = await (await caches.open(SCREENS)).match('/');
			if (home) kept.push({ from: `${SCREENS} (the library's copy)`, res: home });
		}
		// A document kept under an older build runs only while a shell holds
		// its files (kept-shells.ts); one that cannot would draw and then
		// stand on SvelteKit's bare error page.
		const candidates = await Promise.all(
			kept.map(async ({ res }) =>
				isDocument(res.headers.get('content-type'))
					? { document: true, chunks: namedChunks(await res.clone().text(), req.url) }
					: { document: false, chunks: [] }
			)
		);
		const held = await shellsHolding([...new Set(candidates.flatMap((c) => c.chunks))]);
		const { pick, refused } = pickKept(candidates, (p) => held.has(p));
		if (req.mode === 'navigate') {
			// The fetch never reached the server, so this is the only line
			// anyone has of it (doc/SERVING.md, "A deploy reaches the tablet").
			const why = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
			const skipped = refused.map((i) => kept[i].from).join(', ');
			const answer =
				pick === null
					? '503 offline'
					: `the copy kept in ${kept[pick].from}` +
						(candidates[pick].chunks.length
							? `, its files in ${[...new Set(candidates[pick].chunks.map((p) => held.get(p)))].join(', ')}`
							: '');
			console.warn(
				`tsundoku: ${req.url} could not be fetched (${why}); answered with ${answer}` +
					(skipped ? `; refused, its files in no cache: ${skipped}` : '')
			);
		}
		if (pick !== null) return kept[pick].res;
		return new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } });
	}
}

/** A kept episode's file, whole or the range asked for; the network when it isn't kept. */
async function episodeFile(req: Request): Promise<Response> {
	const hit = await (await caches.open(EPISODES)).match(req.url);
	if (!hit) return server(req);
	return sliced(hit, req.headers.get('range'), 'video/x-matroska');
}

/**
 * The web edition's engine jar (doc/WEB-EDITION.md, "The engine"). CheerpJ
 * reads a jar by byte ranges, and the browser's HTTP cache keeps no ranged
 * answer, so every visit would fetch the whole jar again in pieces. The jar
 * is kept whole, with the shell's copy (a new build, a new jar), and each
 * range is cut from it here.
 */
async function engineFile(req: Request): Promise<Response> {
	const shell = await caches.open(shellName(builds?.serving() ?? version));
	let whole = await shell.match(req.url);
	if (!whole) {
		const res = await fetch(req.url);
		// A static host may answer a missing file with the app's page; that is
		// not a jar, and must never be kept as one.
		if (!res.ok || !(res.headers.get('content-type') ?? '').includes('java-archive'))
			return new Response('no engine in this build', { status: 404 });
		await shell.put(req.url, res.clone());
		whole = res;
	}
	return sliced(whole, req.headers.get('range'), 'application/java-archive');
}

/** A kept file, whole, or the range asked for (206), or 416 when it is past the end. */
async function sliced(hit: Response, range: string | null, type: string): Promise<Response> {
	if (!range) return hit;
	const blob = await hit.blob();
	const r = byteRange(range, blob.size);
	if (!r)
		return new Response(null, {
			status: 416,
			headers: { 'content-range': `bytes */${blob.size}` }
		});
	return new Response(blob.slice(r.start, r.end + 1), {
		status: 206,
		headers: {
			'content-type': hit.headers.get('content-type') ?? type,
			'content-length': String(r.end - r.start + 1),
			'content-range': `bytes ${r.start}-${r.end}/${blob.size}`,
			'accept-ranges': 'bytes'
		}
	});
}

sw.addEventListener('fetch', (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (url.origin !== sw.location.origin) return;
	const path = url.pathname;
	if (req.method !== 'GET') {
		if (!web) return;
		// A write is the server's. A form posted without script is a
		// navigation, whose answer the shell must be able to show.
		if (req.mode === 'navigate')
			event.respondWith(web.send(req).then((r) => postedForm(r, req.url)));
		else event.respondWith(web.send(req));
		return;
	}

	if (web && path.startsWith('/engine/')) {
		event.respondWith(engineFile(req));
		return;
	}
	// The build's version, always from the host: the app compares it with its
	// own to learn a deploy happened (vite.config.ts). The server in the tab
	// knows only the build it runs.
	if (web && path === '/_app/version.json') return;
	if (web && (webFile(path) || path.startsWith('/_app/immutable/'))) {
		event.respondWith(webShellFile(req, path));
		return;
	}
	// A file named by its content is the same in any build that has it: an
	// older build's, kept for a screen still kept under it (activate), runs
	// that screen offline, or a tab left open across the update (the web
	// edition answered these above).
	if (ASSETS.has(path) || path.startsWith(IMMUTABLE)) {
		event.respondWith(caches.match(req).then((hit) => hit ?? fetch(req)));
		return;
	}
	if (web && STATIC.has(path)) return;
	if (web && req.mode === 'navigate' && !path.startsWith('/api/')) {
		// Every screen is the shell, which then asks the server for its data.
		// An /api/ address navigated to is a file, not a screen: a `download`
		// link (SAVE A REPORT, a backup, a clip) arrives as a navigation in
		// Chromium and Firefox alike, and the shell would be saved in its place.
		event.respondWith(webShellFile('/index.html', '/index.html'));
		return;
	}
	// A page image: the cached copy first -- a turn back, or a chapter read
	// offline, never waits on the network.
	if (/^\/api\/entries\/\d+\/pages\/\d+$/.test(path)) {
		event.respondWith(
			caches
				.open(ENTRIES)
				.then((c) => c.match(req, { ignoreSearch: true }))
				.then((hit) => hit ?? server(req))
		);
		return;
	}
	// A novel's EPUB, whole (doc/TEXT-READER.md): the kept copy first, by its
	// exact versioned URL. Only the reader writes it (src/lib/cache/device.ts),
	// never this worker, so incognito and hidden books leave nothing behind.
	if (/^\/api\/series\/\d+\/epub$/.test(path)) {
		event.respondWith(
			caches
				.open(ENTRIES)
				.then((c) => c.match(req))
				.then((hit) => hit ?? server(req))
		);
		return;
	}
	// A downloaded episode kept on the device (doc/ANIME.md, "Offline"): the
	// kept copy first, sliced for the player's Range requests, since a video
	// seeks. Only the player writes it, never this worker.
	if (/^\/api\/anime\/file\/\d+$/.test(path)) {
		event.respondWith(episodeFile(req));
		return;
	}
	// Its subtitles and the answer naming its file: fresh when online, kept when not.
	if (/^\/api\/anime\/(file\/\d+\/subtitle\/\d+|episode\/\d+\/videos)$/.test(path)) {
		event.respondWith(networkFirst(req, [EPISODES]));
		return;
	}
	// A cached chapter's manifest, OCR'd text and reader page: fresh when online.
	if (
		/^\/api\/entries\/\d+\/(pages|text)$/.test(path) ||
		/^\/read\/\d+(\/__data\.json)?$/.test(path)
	) {
		event.respondWith(networkFirst(req, [ENTRIES, EPISODES, SCREENS]));
		return;
	}
	if (path.startsWith('/api/')) {
		if (web) event.respondWith(web.send(req));
		return;
	}
	// Screens and their data: the network, with the last copy kept. The web
	// edition's server is in the tab and never out of reach, so it keeps none.
	if (req.mode === 'navigate' || path.endsWith('/__data.json')) {
		event.respondWith(networkFirst(req, [SCREENS], web ? undefined : SCREENS));
		return;
	}
	// Anything else of this origin is the server's too (a route's own file,
	// an endpoint outside /api/): the self-hosted app's goes to the network.
	if (web) event.respondWith(web.send(req));
});

// Every request the handler above sent to the tab's server is held open until
// its body has been passed on: `respondWith` keeps the worker only until the
// head, and a streamed body can take a minute (a source that is slow to
// answer). With the leader's `awake` messages, Firefox does not end the
// worker mid-answer (doc/WEB-EDITION.md, "Kept awake while it answers").
sw.addEventListener('fetch', (event) => {
	if (web?.busy()) event.waitUntil(web.quiet());
});
