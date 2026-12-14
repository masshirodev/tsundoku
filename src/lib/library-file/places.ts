import { sourceOfKey } from '../library/downloads.ts';

/**
 * Where a series' chapters come from, told by its keys (doc/LIBRARY-FILE.md,
 * "What opens here"). Never by its kind: a novel can be a source's, a folder's
 * or a server's.
 */
export type Place =
	/** A source an extension or a plugin provides. Its id is BROWSE's. */
	| { at: 'source'; id: string }
	/** A book server: the address of the feed it was added from. */
	| { at: 'server'; feed: string }
	| { at: 'cloud'; service: Cloud }
	/** A folder picked in a browser, by its name. */
	| { at: 'folder'; name: string }
	/** A computer's library folder: what a scan there found. */
	| { at: 'computer' };

type Cloud = 'drive' | 'dropbox' | 'onedrive';
const CLOUD = /^(?:folder:cloud:|epub:cloud\/)(drive|dropbox|onedrive)(?:\/|$)/;

/** A picked folder's EPUB is keyed from the folder; a computer's from its library folder, whose books are in these. */
const EPUB_FOLDER = /^epub:(?!(?:Library|Books|devices)\/)([^/]+)\//;

function placeOfKey(key: string | null): Place | null {
	if (!key) return null;
	const id = sourceOfKey(key);
	if (id) return { at: 'source', id };
	if (key.startsWith('opds:')) return { at: 'server', feed: key.slice(5).split('#')[0] };
	const cloud = CLOUD.exec(key);
	if (cloud) return { at: 'cloud', service: cloud[1] as Cloud };
	const folder = /^folder:([^/]+)/.exec(key) ?? EPUB_FOLDER.exec(key);
	return folder ? { at: 'folder', name: folder[1] } : null;
}

/**
 * A series' own key first, then its seasons' and its grouped books': a series
 * the reader grouped has none of its own. With none that says, its files were
 * a computer's: Hentoid's, an EPUB's, a download folder's.
 */
export const placeOf = (keys: readonly (string | null)[]): Place =>
	keys.map(placeOfKey).find((p) => p !== null) ?? { at: 'computer' };

/** One place, as a name two series of it share. */
export const placeName = (p: Place): string =>
	p.at === 'source'
		? `source ${p.id}`
		: p.at === 'server'
			? `server ${p.feed}`
			: p.at === 'cloud'
				? `cloud ${p.service}`
				: p.at === 'folder'
					? `folder ${p.name}`
					: 'computer';

/**
 * Which of a file's servers holds a feed, as `serverFor` (server/opds/servers.ts)
 * answers it for the servers added here: the same scheme, host and port, and of
 * those the catalog whose path shares the most.
 */
export function serverOfFeed<T extends { catalog: string }>(
	feed: string,
	servers: readonly T[]
): T | null {
	const url = (v: string) => {
		try {
			return new URL(v);
		} catch {
			return null;
		}
	};
	const at = url(feed);
	if (!at) return null;
	let best: { s: T; shared: number } | null = null;
	for (const s of servers) {
		const c = url(s.catalog);
		if (c?.origin !== at.origin) continue;
		let shared = 0;
		while (
			shared < c.pathname.length &&
			shared < at.pathname.length &&
			c.pathname[shared] === at.pathname[shared]
		)
			shared++;
		if (!best || shared > best.shared) best = { s, shared };
	}
	return best?.s ?? null;
}

/**
 * What this edition can open at all, once the reader has done their part
 * (doc/PARITY.md, "Where things come from"). `clouds` is which services the
 * build can sign in to: none on a computer, and none on THIS PHONE, where a
 * sign-in has nowhere to come back to.
 */
export type CanOpen = { folders: boolean; computer: boolean; clouds: readonly string[] };

export function canOpen(edition: 'self' | 'web' | 'local', offered: readonly string[]): CanOpen {
	return {
		// A scan of a computer's library folder reads no plain folder of comics, so
		// a picked one's series would not be found again there.
		folders: edition === 'web',
		// Hentoid's and EPUBs, by a scan on a computer and from a picked folder in a tab.
		computer: edition !== 'local',
		clouds: edition === 'web' ? offered : []
	};
}

export const opensHere = (p: Place, can: CanOpen): boolean =>
	p.at === 'source' || p.at === 'server'
		? true
		: p.at === 'cloud'
			? can.clouds.includes(p.service)
			: p.at === 'folder'
				? can.folders
				: can.computer;
