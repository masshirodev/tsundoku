import { catalogTries, schemesOf, type Address } from './address.ts';
import { authHeaders, NO_SIGN_IN, type SignIn } from './auth.ts';
import { NotOpds, parseFeed, type Feed } from './feed.ts';
import { tabsOf, type Tab } from './tabs.ts';

/**
 * CHECK: finding a server's catalog from what the reader typed (doc/OPDS.md,
 * "Adding a server"; the handoff's note n2, steps 02 and 03).
 *
 * Reach the host, https first, then http; then ask the usual places for a
 * catalog, OPDS 2.0 first. A 401 is the server asking for a sign-in, and is
 * the only time a sign-in is asked for. Pure but for the fetch it is given,
 * so the server's own fetch (the fetcher's, in the web edition) and a spec's
 * fake are the same to it.
 */

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

/** Which server this is, as far as its address and title say, for the name it is given and the words around its sign-in. */
export type ServerKind = 'komga' | 'kavita' | 'calibre-web' | null;

export function serverKind(url: string, title = ''): ServerKind {
	const path = (() => {
		try {
			return new URL(url).pathname;
		} catch {
			return url;
		}
	})();
	if (/\/opds\/v(1\.2|2)\//.test(path) || /komga/i.test(title)) return 'komga';
	if (/\/api\/opds\//.test(path) || /kavita/i.test(title)) return 'kavita';
	if (/calibre/i.test(title) || /\/opds\/?$/.test(path)) return 'calibre-web';
	return null;
}

const KIND_NAMES: Record<Exclude<ServerKind, null>, string> = {
	komga: 'Komga',
	kavita: 'Kavita',
	'calibre-web': 'Calibre-Web'
};

/** The name a server is given unless the reader changes it: the server's own, else the catalog's title, else its host. */
export function defaultName(url: string, title: string): string {
	const kind = serverKind(url, title);
	if (kind) return KIND_NAMES[kind];
	if (title.trim()) return title.trim().slice(0, 60);
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

export type Found = {
	kind: 'found';
	/** The catalog's address, as it answered. */
	catalog: string;
	scheme: 'https' | 'http';
	version: Feed['version'];
	title: string;
	server: ServerKind;
	name: string;
	tabs: Tab[];
	search: boolean;
	/** Whether books are streamed page by page, as far as one book of it says; null when no book was seen. */
	pages: boolean | null;
	libraries: number | null;
	series: number | null;
	/** Which versions answered here, for REACH's line (`OPDS 2.0 AND 1.2`). */
	versions: Feed['version'][];
};

export type CheckResult =
	| Found
	/** The server answered 401: a sign-in is needed (`refused` when one was sent and turned down). */
	| {
			kind: 'sign-in';
			catalog: string;
			scheme: 'https' | 'http';
			server: ServerKind;
			refused: boolean;
	  }
	/** Reached, but nothing there is a catalog. `pageTitle` names the web page it answered, when it did. */
	| { kind: 'not-opds'; scheme: 'https' | 'http'; pageTitle: string | null }
	/** No answer at all on any scheme. */
	| { kind: 'no-answer'; message: string }
	/** The fetcher refused the host: it is on the reader's own network and not allowed. */
	| { kind: 'refused'; message: string };

const REFUSED = /^refused: /;

/** Whether an error is the fetcher refusing the reader's own network (doc/WEB-EDITION.md, "Where tsundoku meets a refusal"). */
export const isRefusal = (e: unknown) => REFUSED.test(e instanceof Error ? e.message : String(e));

const ACCEPT =
	'application/opds+json, application/atom+xml;profile=opds-catalog, application/atom+xml, application/json;q=0.8, */*;q=0.5';

export async function checkServer(
	address: Address,
	fetch: Fetch,
	signIn: SignIn = NO_SIGN_IN
): Promise<CheckResult> {
	const headers = { Accept: ACCEPT, ...authHeaders(signIn) };
	let lastError = '';
	for (const scheme of schemesOf(address)) {
		const tries = catalogTries(address, scheme);
		let reached = false;
		let pageTitle: string | null = null;
		const answered: { url: string; feed: Feed }[] = [];
		for (const url of tries) {
			let res: Response;
			try {
				res = await fetch(url, { headers });
			} catch (e) {
				if (isRefusal(e)) return { kind: 'refused', message: (e as Error).message };
				lastError = e instanceof Error ? e.message : String(e);
				// The host doesn't answer on this scheme: the other places on it won't either.
				if (!reached) break;
				continue;
			}
			reached = true;
			if (res.status === 401 || res.status === 403) {
				// A server that refused this sign-in, or asks for one: either way the
				// catalog is here, and the next places would only ask the same.
				await res.body?.cancel().catch(() => {});
				return {
					kind: 'sign-in',
					catalog: res.url || url,
					scheme,
					server: serverKind(res.url || url),
					refused: signIn.kind !== 'none'
				};
			}
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				continue;
			}
			const body = await res.text();
			try {
				answered.push({
					url: res.url || url,
					feed: parseFeed(body, res.url || url, res.headers.get('content-type') ?? '')
				});
				// The first catalog is the one: OPDS 2.0 is tried first. One more
				// place is asked only to say which versions the server speaks.
				if (answered.length === 2 || answered[0].feed.version === '1.2') break;
			} catch (e) {
				if (e instanceof NotOpds) pageTitle ??= e.pageTitle;
			}
		}
		if (answered.length) {
			const { url, feed } = answered[0];
			return found(
				url,
				scheme,
				feed,
				answered.map((a) => a.feed.version),
				fetch,
				headers
			);
		}
		if (reached) return { kind: 'not-opds', scheme, pageTitle };
	}
	return { kind: 'no-answer', message: lastError };
}

/**
 * FOUND's line: what the catalog holds, as far as it says. Never a number
 * the feed doesn't give: libraries are counted when the root links them,
 * series when the series feed says its total, and pages from one book seen.
 * Each look is one request, and a failed one leaves its number out.
 */
async function found(
	catalog: string,
	scheme: 'https' | 'http',
	root: Feed,
	versions: Feed['version'][],
	fetch: Fetch,
	headers: Record<string, string>
): Promise<Found> {
	const tabs = tabsOf(root);
	const look = async (href: string | undefined | null): Promise<Feed | null> => {
		if (!href) return null;
		try {
			const res = await fetch(href, { headers });
			if (!res.ok) return null;
			return parseFeed(await res.text(), res.url || href, res.headers.get('content-type') ?? '');
		} catch {
			return null;
		}
	};
	const librariesLink = root.nav.find((n) => /librar/i.test(n.title));
	const libraries = librariesLink
		? (librariesLink.count ?? (await look(librariesLink.href))?.nav.length ?? null)
		: null;
	const seriesTab = tabs.find((t) => t.id === 'series');
	const seriesFeed = await look(seriesTab?.href);
	const books = [...root.books, ...root.groups.flatMap((g) => g.books)];
	let pages: boolean | null = books.length ? books.some((b) => b.stream !== null) : null;
	if (pages === null) {
		const latest = tabs.find((t) => t.id === 'latest' || t.id === 'keep' || t.id === 'deck');
		const feed = await look(latest?.href);
		if (feed?.books.length) pages = feed.books.some((b) => b.stream !== null);
	}
	const server = serverKind(catalog, root.title);
	return {
		kind: 'found',
		catalog,
		scheme,
		version: root.version,
		title: root.title,
		server,
		name: defaultName(catalog, root.title),
		tabs,
		search: root.search !== null,
		pages,
		libraries,
		series: seriesFeed?.total ?? null,
		versions: [...new Set(versions)]
	};
}
