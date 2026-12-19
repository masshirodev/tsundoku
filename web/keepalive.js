// The page's fetch, minus `keepalive` and `cache: 'no-store'` for its own
// address (doc/WEB-EDITION.md, "One service worker").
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
// is in the tab. Such a request is sent with the browser's default instead: a
// POST is never taken from the HTTP cache, and every request to this address
// is the service worker's to answer, from the server in the tab, not the HTTP
// cache's.
//
// Other addresses keep both: a request to another site is not the app's.

/**
 * @param {typeof fetch} fetch the page's own
 * @param {string} origin the page's origin
 * @returns {typeof fetch}
 */
export function withoutKeepaliveOrNoStore(fetch, origin) {
	return function (input, init) {
		const request = input instanceof Request ? input : null;
		const noStore = (init?.cache ?? request?.cache) === 'no-store';
		const keepalive = init?.keepalive ?? request?.keepalive ?? false;
		if (!keepalive && !noStore) return fetch(input, init);
		let url;
		try {
			url = new URL(request ? request.url : String(input), origin);
		} catch {
			return fetch(input, init);
		}
		if (url.origin !== origin) return fetch(input, init);
		// Over a Request, these fields are read before its own.
		/** @type {RequestInit} */
		const own = { ...init };
		if (keepalive) own.keepalive = false;
		if (noStore) own.cache = 'default';
		return fetch(input, own);
	};
}
