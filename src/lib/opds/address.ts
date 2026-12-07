/**
 * The address a reader types for their server, and where tsundoku looks for
 * its catalog (doc/OPDS.md, "Adding a server"; the handoff's note n2).
 *
 * Enough is a host and a port: tsundoku tries the places servers keep their
 * catalog itself, https first and then http. A whole address (Kavita's, with
 * its key in it) is tried as it is first. Pure, with no imports, so the page
 * and the server read an address the same way.
 */

/** Where Komga, Kavita and Calibre-Web keep their catalog, newest first: OPDS 2.0 is preferred. */
export const CATALOG_PATHS = ['/opds/v2/catalog', '/opds/v1.2/catalog', '/api/opds', '/opds'];

export type Address = {
	/** The host as a URL writes it (`nas.lan`, `192.168.1.20`, `[fd00::1]`). */
	host: string;
	/** The port as typed, '' for the scheme's own. */
	port: string;
	/** The scheme typed, or null when only a host was given (https is tried first). */
	scheme: 'https' | 'http' | null;
	/** The path typed, without a trailing slash; '' for none. */
	path: string;
	/** The query typed (Kavita's `?apiKey=`), with its `?`, or ''. */
	query: string;
	/** Kavita's key, when the address carries one in its path or query. */
	key: string | null;
};

export type AddressRefusal = 'empty' | 'scheme' | 'credentials' | 'unreadable';

/**
 * The typed text as an address, or why not: another scheme than http(s), or
 * a name and password written into it (the sign-in is asked for separately,
 * and kept apart from the address).
 */
export function parseAddress(text: string): Address | AddressRefusal {
	const t = text.trim();
	if (!t) return 'empty';
	const typed = /^([a-z][a-z0-9+.-]*):\/\//i.exec(t)?.[1]?.toLowerCase() ?? null;
	if (typed !== null && typed !== 'http' && typed !== 'https') return 'scheme';
	if (typed === null && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) return 'scheme';
	let url: URL;
	try {
		url = new URL(typed ? t : `https://${t}`);
	} catch {
		return 'unreadable';
	}
	if (url.username || url.password) return 'credentials';
	if (!url.hostname) return 'unreadable';
	const path = url.pathname.replace(/\/+$/, '');
	return {
		host: url.hostname,
		port: url.port,
		scheme: typed as Address['scheme'],
		path,
		query: url.search,
		key: kavitaKey(path, url.searchParams)
	};
}

/** Kavita's key: the part after `/api/opds/` in its OPDS address, or its `apiKey` parameter. */
export function kavitaKey(path: string, params?: URLSearchParams): string | null {
	const m = /\/api\/opds\/([A-Za-z0-9_-]{8,})(?:\/|$)/.exec(path);
	return m?.[1] ?? params?.get('apiKey') ?? null;
}

/** The address as a host and port, as the fetcher's ALLOW asks for it (`nas.lan:25600`). */
export const hostPort = (a: Pick<Address, 'host' | 'port'>) =>
	a.port ? `${a.host}:${a.port}` : a.host;

/** The schemes to reach the host by, in order: the one typed, else https then http. */
export const schemesOf = (a: Address): ('https' | 'http')[] =>
	a.scheme ? [a.scheme] : ['https', 'http'];

/**
 * The addresses to ask for a catalog on one scheme, in order: what was typed
 * when it has a path (as typed, then the usual places under it, for a server
 * behind a path of its own), else the usual places.
 */
export function catalogTries(a: Address, scheme: 'https' | 'http'): string[] {
	const origin = `${scheme}://${hostPort(a)}`;
	const typed = a.path ? [`${origin}${a.path}${a.query}`] : [];
	// A whole catalog address (Kavita's, `/opds` itself) is the place: the
	// usual places beneath it are not catalogs.
	if (a.path && CATALOG_PATHS.some((p) => a.path.endsWith(p) || a.path.includes(`${p}/`)))
		return typed;
	if (a.key) return typed;
	return [...typed, ...CATALOG_PATHS.map((p) => `${origin}${a.path}${p}`)];
}

/**
 * An address with a key in it, as the screens show it: the key by its last
 * four (`…/api/opds/••••9c1e`), never whole again.
 */
export function maskKey(address: string, key: string | null): string {
	if (!key || key.length < 5) return address;
	return address.split(key).join(`••••${key.slice(-4)}`);
}

/** The last four characters of a key or token, as SETTINGS names a saved one. */
export const endsIn = (secret: string) => secret.slice(-4);
