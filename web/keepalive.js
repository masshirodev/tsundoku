// The page's fetch, minus `keepalive`, and minus `cache: 'no-store'` on a
// write or on one of the reads listed below, for its own address
// (doc/WEB-EDITION.md, "One service worker").
//
// The web edition's server answers through the app's service worker, and
// Firefox does not send a keepalive request through a service worker: it goes
// to the network, where a static host answers it with the app's page, 200.
// Every reading event, device check-in and choice the app sends with
// `keepalive: true` was lost that way in Firefox, each looking saved
// (c1123, 2026-11-26). Keepalive buys nothing here anyway: what it keeps
// alive is a request to a server that runs in this same tab.
//
// Firefox also refuses a `cache: 'no-store'` request while it is offline,
// before the service worker is asked (a NetworkError), and SvelteKit posts
// every form that way (`enhance`, `fetch(action, { cache: 'no-store', … })`).
// So with the network off nothing could be saved in Firefox, though the server
// is in the tab. Such a write is sent with the browser's default instead,
// which changes nothing else: a POST is never taken from the HTTP cache.
//
// A read keeps its `no-store`, but for the few the server in the tab answers
// that a screen asks with it (`OWN_READS`). Some reads go to the host and not
// to the server in the tab (`/_app/version.json`, the build's own version, which
// the service worker leaves to the network), and the default would let the
// HTTP cache answer with an old one, the network off included; so a read is
// listed by its address, never by a rule over all of them, and nothing under
// `/_app/` ever is. A listed read is answered by the service worker, which the
// HTTP cache does not stand in front of, so the default changes nothing else.
//
// Other addresses keep both: a request to another site is not the app's.

/**
 * The reads, GET or HEAD, sent with the default cache mode in place of
 * `no-store`, by their path alone (a query does not matter). Each is a route of
 * the server in the tab, which the service worker hands to it (`web.send`):
 *
 * - SAVE THIS LIBRARY's progress, `/api/library-file/<id>?got=`
 *   (`saving.svelte.ts`), asked twice a second while a save runs, which a save
 *   in a tab does offline too; the id is the save's own (`SAVE_ID`, 32 hex).
 * - SETTINGS' TV code, `/settings/tv`, and UPDATE's loop, `/api/updates`
 *   (`src/lib/updates.ts`): neither is asked in a tab or on THIS PHONE today
 *   (no TV block without a tailnet ORIGIN, no updates without
 *   TSUNDOKU_UPDATES), listed so that the day one is, it is answered offline.
 */
const OWN_READS = [/^\/api\/library-file\/[0-9a-f]{32}$/, /^\/settings\/tv$/, /^\/api\/updates$/];

/**
 * @param {typeof fetch} fetch the page's own
 * @param {string} origin the page's origin
 * @returns {typeof fetch}
 */
export function withoutKeepaliveOrNoStore(fetch, origin) {
	return function (input, init) {
		const request = input instanceof Request ? input : null;
		const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
		const read = method === 'GET' || method === 'HEAD';
		const askedNoStore = (init?.cache ?? request?.cache) === 'no-store';
		const keepalive = init?.keepalive ?? request?.keepalive ?? false;
		if (!keepalive && !askedNoStore) return fetch(input, init);
		let url;
		try {
			url = new URL(request ? request.url : String(input), origin);
		} catch {
			return fetch(input, init);
		}
		if (url.origin !== origin) return fetch(input, init);
		const path = url.pathname;
		const noStore = askedNoStore && (!read || OWN_READS.some((r) => r.test(path)));
		if (!keepalive && !noStore) return fetch(input, init);
		// Over a Request, these fields are read before its own.
		/** @type {RequestInit} */
		const own = { ...init };
		if (keepalive) own.keepalive = false;
		if (noStore) own.cache = 'default';
		return fetch(input, own);
	};
}
