/**
 * What every device cache bucket shares (doc/OFFLINE.md, "How an entry is
 * cached"): opening one, its markers, and the checks an answer passes before
 * it is put. Each bucket's own module (`entries.ts`, `episodes.ts`,
 * `screens.ts`) owns its name, its "already kept" test and which of these it
 * uses.
 *
 * Worker-safe: the service worker imports the bucket modules, so nothing here
 * reaches `$app`, runes or `$lib/offline.svelte`.
 */

/** A bucket, or null where the browser keeps no Cache Storage (plain http, a private window). */
export async function openBucket(name: string): Promise<Cache | null> {
	if (!('caches' in globalThis)) return null;
	try {
		return await caches.open(name);
	} catch {
		return null;
	}
}

/** A bucket only if it is there already: reading one must not create it. */
export async function existingBucket(name: string): Promise<Cache | null> {
	if (!('caches' in globalThis)) return null;
	try {
		return (await caches.has(name)) ? await caches.open(name) : null;
	} catch {
		return null;
	}
}

/** A marker as the bucket keeps it: JSON under its own path (policy.ts). */
export const markerAnswer = (m: unknown) =>
	new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } });

/** The marker kept under `path`, or null. */
export async function readMarker<T>(cache: Cache, path: string): Promise<T | null> {
	const res = await cache.match(path);
	return res ? ((await res.json()) as T) : null;
}

/**
 * An API answer that may be kept: the hook answers `/api/` signed out with a
 * 401, never a redirect, so `ok` and not `redirected` is the whole check. A
 * reader page is `readerCopy`'s.
 */
export const apiCopy = (res: Response | null): res is Response => !!res?.ok && !res.redirected;

/**
 * Rendered while reveal is on: the hook marks every answer `no-store` then
 * (src/hooks.server.ts), and it may show hidden titles, so nothing of it is
 * kept (doc/OFFLINE.md). Only a page tells: SvelteKit marks every
 * `__data.json` `private, no-store` itself (`data/index.js` in the kit's
 * runtime), reveal or not.
 */
export const revealed = (res: Response) => /no-store/.test(res.headers.get('cache-control') ?? '');

/**
 * Whether a fetched copy of the reader may replace the kept one: only this
 * chapter's reader does, and anything else leaves the old copy, which still
 * opens offline. Signed out, the manifest asked before this answers 401 (the
 * hook's rule for `/api/`) and the pass ends first; what these checks hold is
 * what a signed-in pass can still meet.
 *
 * - Not `ok`: a failure, or the load's own 404 for the page.
 * - `redirected`: the page asked as a page is redirected (the hook's sign-in,
 *   or the load sending a folded book or a shadowed chapter to the entry that
 *   stands for it), and `fetch` follows it to another page's 200.
 * - For `__data.json`, SvelteKit answers neither as a page: a redirect is a
 *   200 JSON `{ type: 'redirect' }` that `fetch` does not follow
 *   (`redirect_json_response` in the kit's `runtime/server/data/index.js` and
 *   `respond.js`), and a load's error is a 200 whose node says
 *   `{ type: 'error' }`. So its first line is read, from a clone, and only
 *   `{ type: 'data' }` with no error node is kept. A redirect is not followed
 *   into the cache either: what it points to is another entry, kept (or not)
 *   under its own name.
 * - A page marked `no-store` was rendered while reveal is on (`revealed`).
 *
 * The one check before any reader page or its data is put, by a chapter, a
 * book and an episode alike, in the entries bucket and the episodes bucket.
 * The service worker writes no reader copy: it keeps only screens
 * (`screens.ts`, `storable`).
 */
export async function readerCopy(res: Response | null, data: boolean): Promise<boolean> {
	if (!res?.ok || res.redirected) return false;
	if (!data) return !revealed(res);
	try {
		// The first line is the whole answer, or its head when promises stream after it.
		const [head] = (await res.clone().text()).split('\n', 1);
		const body = JSON.parse(head) as { type?: unknown; nodes?: unknown };
		return (
			body.type === 'data' &&
			Array.isArray(body.nodes) &&
			!body.nodes.some((n) => (n as { type?: unknown } | null)?.type === 'error')
		);
	} catch {
		return false;
	}
}
