import { parseFeed, parseOpenSearch, searchAddress, type Feed } from '../../opds/feed.ts';
import { isRefusal } from '../../opds/check.ts';
import {
	headersFor,
	keptAddress,
	liveAddress,
	noteAnswer,
	notePages,
	type Server
} from './servers.ts';

/**
 * Asking a server (doc/OPDS.md, "Reading a server"). Every request is the
 * server's own fetch: on a computer, Node's, straight to the server, since
 * the reader typed its address themselves (it is not a source's say-so,
 * which net-guard.ts keeps off the reader's network); in the web edition,
 * the server worker's, which goes through the fetcher (web/site-fetch.js).
 *
 * **A sign-in goes only to its own server.** An address on another scheme,
 * host or port than the catalog's is refused rather than asked with the
 * server's headers: a feed is the server's say-so, and a link in it must not
 * carry the reader's password elsewhere.
 */

// Fields are declared, not parameter properties: Node's type stripping, which
// the repo's scripts run under, refuses those.
export class ServerAway extends Error {
	/** The fetcher refused it: the reader's own network, not allowed in the fetcher. */
	readonly refused: boolean;
	/**
	 * The server took longer than it was given (`within`): the server's doing,
	 * where any other `ServerAway` from `askServer` is a fetch that threw before
	 * it answered, which in a tab says nothing of the server (covers.ts). A
	 * field, not a name: the name is what logs print, and readers ask `instanceof`.
	 */
	readonly timedOut: boolean;
	constructor(message: string, refused = false, timedOut = false) {
		super(message);
		this.refused = refused;
		this.timedOut = timedOut;
		this.name = 'ServerAway';
	}
}

export class SignInRefused extends Error {
	constructor() {
		super('the server refused the sign-in');
		this.name = 'SignInRefused';
	}
}

export class NotThisServer extends Error {
	constructor(href: string) {
		super(`not an address of this server: ${href}`);
		this.name = 'NotThisServer';
	}
}

/** How long a feed is waited for: a server away from home never answers, and the screen says so. */
const FEED_MS = 20_000;
/** A feed is read again after this: a server's catalog changes as books are added. */
const KEEP_MS = 2 * 60_000;
const MAX_KEPT = 100;
const feeds = new Map<string, { at: number; feed: Feed }>();
const searches = new Map<number, string>();

const ACCEPT =
	'application/opds+json, application/atom+xml;profile=opds-catalog, application/atom+xml, application/json;q=0.8, */*;q=0.5';

function sameServer(s: Server, live: string): boolean {
	try {
		return new URL(live).origin === new URL(s.catalog).origin;
	} catch {
		return false;
	}
}

function within<T>(ms: number, work: Promise<T>, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	return Promise.race([
		work,
		new Promise<T>((_, reject) => {
			timer = setTimeout(
				() => reject(new ServerAway(`${what} did not answer in ${ms / 1000} s`, false, true)),
				ms
			);
		})
	]).finally(() => clearTimeout(timer));
}

/**
 * One request to the server, with its sign-in. A kept address (`{key}` in
 * it) is made live first. Throws `ServerAway` when nothing answers (the
 * fetcher's refusal included, marked), `SignInRefused` on 401 or 403.
 */
export async function askServer(
	s: Server,
	href: string,
	opts: {
		accept?: string;
		range?: [number, number];
		timeoutMs?: number;
		/** A write to the server's own API (progress.ts): its method, a JSON body, and headers of its own. */
		method?: 'GET' | 'POST' | 'PATCH';
		json?: unknown;
		headers?: Record<string, string>;
	} = {}
): Promise<Response> {
	const live = liveAddress(s, href);
	if (!sameServer(s, live)) throw new NotThisServer(keptAddress(s, live));
	const headers: Record<string, string> = {
		Accept: opts.accept ?? ACCEPT,
		...headersFor(s),
		...opts.headers
	};
	if (opts.range) headers.Range = `bytes=${opts.range[0]}-${opts.range[1]}`;
	const init: RequestInit = { headers, method: opts.method ?? 'GET' };
	if (opts.json !== undefined) {
		headers['Content-Type'] = 'application/json';
		init.body = JSON.stringify(opts.json);
	}
	let res: Response;
	try {
		res = await within(opts.timeoutMs ?? FEED_MS, fetch(live, init), s.name);
	} catch (e) {
		noteAnswer(s.id, false);
		if (e instanceof ServerAway) throw e;
		throw new ServerAway(e instanceof Error ? e.message : String(e), isRefusal(e));
	}
	if (res.status === 401 || res.status === 403) {
		await res.body?.cancel().catch(() => {});
		noteAnswer(s.id, true);
		throw new SignInRefused();
	}
	noteAnswer(s.id, true);
	return res;
}

/** A feed of the server's, read and kept for two minutes. */
export async function feedOf(s: Server, href: string, fresh = false): Promise<Feed> {
	const kept = keptAddress(s, liveAddress(s, href));
	const key = `${s.id} ${kept}`;
	const hit = feeds.get(key);
	if (!fresh && hit && Date.now() - hit.at < KEEP_MS) return hit.feed;
	const res = await askServer(s, kept);
	if (!res.ok) {
		await res.body?.cancel().catch(() => {});
		throw new ServerAway(`${s.name} answered ${res.status}`);
	}
	const live = liveAddress(s, kept);
	const feed = parseFeed(await res.text(), res.url || live, res.headers.get('content-type') ?? '');
	const books = [...feed.books, ...feed.groups.flatMap((g) => g.books)];
	if (books.length)
		notePages(
			s.id,
			books.some((b) => b.stream !== null)
		);
	feeds.delete(key);
	feeds.set(key, { at: Date.now(), feed });
	if (feeds.size > MAX_KEPT) feeds.delete(feeds.keys().next().value!);
	return feed;
}

/**
 * A feed and the pages after it: MORE ↓ asks for `pages` of them, as a
 * source's page does, and counts what is loaded, never a total the feed
 * doesn't give.
 */
export async function feedPages(
	s: Server,
	href: string,
	pages: number
): Promise<{ feed: Feed; more: boolean }> {
	const first = await feedOf(s, href);
	let feed = first;
	let next = first.next;
	for (let i = 1; i < pages && next; i++) {
		const more = await feedOf(s, keptAddress(s, next));
		feed = { ...feed, nav: [...feed.nav, ...more.nav], books: [...feed.books, ...more.books] };
		next = more.next;
	}
	return { feed: { ...feed, next }, more: next !== null };
}

/** The address a search for these words asks, when the catalog offers one: its OpenSearch description is read once. */
export async function searchHref(s: Server, root: Feed, words: string): Promise<string | null> {
	if (!root.search || !words.trim()) return null;
	if (root.search.kind === 'template')
		return keptAddress(s, searchAddress(root.search.template, words));
	let template = searches.get(s.id);
	if (!template) {
		const res = await askServer(s, keptAddress(s, root.search.href), {
			accept: 'application/opensearchdescription+xml, application/xml;q=0.9, */*;q=0.5'
		});
		if (!res.ok) return null;
		template = parseOpenSearch(await res.text(), res.url || liveAddress(s, root.search.href)) ?? '';
		searches.set(s.id, template);
	}
	return template ? keptAddress(s, searchAddress(template, words)) : null;
}

/** Forget what was kept of a server: after its sign-in or address changed, or it was removed. */
export function forgetServer(id: number): void {
	for (const k of [...feeds.keys()]) if (k.startsWith(`${id} `)) feeds.delete(k);
	searches.delete(id);
}
