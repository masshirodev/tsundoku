import { getDb } from '../db.ts';
import { VISIBLE_SQL } from '../visibility.ts';
import { howRead, formatName, sizeName, type ReadWay } from '../../opds/formats.ts';
import { tabsOf, homeRows, tabAt, type Tab, type TabId } from '../../opds/tabs.ts';
import type { Book, Feed, NavItem } from '../../opds/feed.ts';
import {
	feedOf,
	feedPages,
	searchHref,
	ServerAway,
	SignInRefused,
	NotThisServer
} from './client.ts';
import { keptAddress, keyOf, listServers, shownCatalog, type Server } from './servers.ts';
import { isOwnNetwork } from '../../fetcher/reach.ts';
import { endsIn, hostPort, parseAddress } from '../../opds/address.ts';
import { signInLine } from '../../opds/auth.ts';
import {
	entriesOfBooks,
	labelOf,
	sameTitleElsewhere,
	seriesHere,
	seriesKey,
	seriesOfFeed
} from './library.ts';
import { keepState, type KeepState } from './keep.ts';

/**
 * What a server's BROWSE pages draw (doc/OPDS.md, "A server reads as a
 * source"; the handoff's note n3), built from its feeds: tabs from the root's
 * well-known links, HOME from the rest, a feed of books as the cover grid, a
 * feed of links as ruled rows, and a series with its books and how each is
 * read. Every address that leaves for the page is the kept one (`{key}` for
 * Kavita's key), so no key is ever in a URL the browser shows.
 */

export type Tile = {
	id: string;
	title: string;
	/** The volume the series numbers it, when it does. */
	vol: string | null;
	format: string | null;
	notRead: boolean;
	cover: string | null;
	/** The series page this book belongs to: its series' feed, or this feed with the book alone. */
	feed: string;
	book: string | null;
	inLibrary: boolean;
};

export type Row = { title: string; href: string; count: number | null };

export type Section = {
	title: string;
	href: string | null;
	count: number | null;
	tiles: Tile[];
	rows: Row[];
};

/** Why a server's page waits: away (TRY AGAIN), its sign-in refused (CHANGE SIGN-IN), or not an address of it. */
export type Trouble = { kind: 'away' | 'sign-in' | 'elsewhere'; message: string; refused: boolean };

export function troubleOf(e: unknown): Trouble {
	if (e instanceof SignInRefused) return { kind: 'sign-in', message: e.message, refused: false };
	if (e instanceof NotThisServer) return { kind: 'elsewhere', message: e.message, refused: false };
	if (e instanceof ServerAway) return { kind: 'away', message: e.message, refused: e.refused };
	return { kind: 'away', message: e instanceof Error ? e.message : String(e), refused: false };
}

const imageOf = (s: Server, href: string | null) =>
	href ? `/api/opds/${s.id}/image?href=${encodeURIComponent(keptAddress(s, href))}` : null;

/** A series in the library, by its key, as the viewer may see it: hidden means not named outside reveal. */
function shownInLibrary(keys: string[], reveal: boolean): Set<string> {
	if (!keys.length) return new Set();
	const rows = getDb()
		.prepare(
			`SELECT s.origin_key FROM series s JOIN roots r ON r.id = s.root_id WHERE s.in_library = 1 AND s.origin_key IN (${keys.map(() => '?').join(',')})
			AND (? OR ${VISIBLE_SQL})`
		)
		.all(...keys, reveal ? 1 : 0) as { origin_key: string }[];
	return new Set(rows.map((r) => r.origin_key));
}

function tilesOf(s: Server, feed: Pick<Feed, 'url'>, books: Book[], reveal: boolean): Tile[] {
	const at = keptAddress(s, feed.url);
	const shaped = books.map((b) => {
		const seriesFeed = b.series?.href ? keptAddress(s, b.series.href) : null;
		const key = seriesFeed ? seriesKey(s, seriesFeed) : seriesKey(s, at, b.id);
		return { b, seriesFeed, key };
	});
	const held = shownInLibrary([...new Set(shaped.map((x) => x.key))], reveal);
	return shaped.map(({ b, seriesFeed, key }, i) => {
		return {
			id: b.id,
			title: b.title,
			vol: b.series?.position ? labelOf(b, i) : null,
			format: b.files[0] ? formatName(b.files[0].format) : null,
			notRead: howRead(b).way === 'none',
			cover: imageOf(s, b.thumbnail ?? b.cover),
			feed: seriesFeed ?? at,
			book: seriesFeed ? null : b.id,
			inLibrary: held.has(key)
		};
	});
}

const rowsOf = (s: Server, nav: NavItem[]): Row[] =>
	nav.map((n) => ({ title: n.title, href: keptAddress(s, n.href), count: n.count }));

export type ServerPage = {
	tabs: { id: TabId; title: string; href: string }[];
	search: boolean;
	/** HOME, a tab, a feed (links or books), or a search's answer. */
	mode: 'home' | 'tab' | 'feed' | 'search';
	tab: TabId | null;
	title: string;
	sections: Section[];
	tiles: Tile[];
	rows: Row[];
	more: boolean;
	pages: number;
	/** A feed of books only, reached from a row: it is a series, and the page goes there. */
	seriesFeed: string | null;
};

const SHOWN = 8;

/** HOME: the root's groups (2.0), or its first tab's books (1.2), then its other links as rows. */
async function home(s: Server, root: Feed, tabs: Tab[], reveal: boolean): Promise<Section[]> {
	const sections: Section[] = [];
	for (const g of root.groups) {
		sections.push({
			title: g.title,
			href: g.href ? keptAddress(s, g.href) : null,
			count: g.count,
			tiles: tilesOf(s, root, g.books, reveal).slice(0, SHOWN),
			rows: rowsOf(s, g.nav)
		});
	}
	if (!root.groups.length && tabs[0]) {
		try {
			const first = await feedOf(s, tabs[0].href);
			if (first.books.length)
				sections.push({
					title: tabs[0].title,
					href: keptAddress(s, tabs[0].href),
					count: first.total ?? first.books.length,
					tiles: tilesOf(s, first, first.books, reveal).slice(0, SHOWN),
					rows: []
				});
		} catch {
			// HOME draws what it has; the tab itself says why it waits.
		}
	}
	const rows = homeRows(root, tabs);
	if (rows.length)
		sections.push({
			title: root.title || 'LINKS',
			href: null,
			count: rows.length,
			tiles: [],
			rows: rowsOf(s, rows)
		});
	if (root.books.length)
		sections.push({
			title: root.title,
			href: null,
			count: null,
			tiles: tilesOf(s, root, root.books, reveal),
			rows: []
		});
	return sections;
}

export async function serverPage(
	s: Server,
	ask: {
		tab: string | null;
		feed: string | null;
		q: string | null;
		pages: number;
		fromRow: boolean;
	},
	reveal: boolean
): Promise<ServerPage> {
	const root = await feedOf(s, s.catalog);
	const tabs = tabsOf(root);
	const base = {
		tabs: tabs.map((t) => ({ id: t.id, title: t.title, href: keptAddress(s, t.href) })),
		search: root.search !== null,
		sections: [] as Section[],
		tiles: [] as Tile[],
		rows: [] as Row[],
		more: false,
		pages: ask.pages,
		seriesFeed: null as string | null
	};
	if (ask.q?.trim()) {
		const href = await searchHref(s, root, ask.q);
		if (!href) return { ...base, mode: 'search', tab: null, title: ask.q };
		const { feed, more } = await feedPages(s, href, ask.pages);
		return {
			...base,
			mode: 'search',
			tab: null,
			title: ask.q,
			tiles: tilesOf(s, feed, feed.books, reveal),
			rows: rowsOf(s, feed.nav),
			more
		};
	}
	const tab = tabs.find((t) => t.id === ask.tab) ?? null;
	const href = tab ? tab.href : ask.feed;
	if (!href)
		return {
			...base,
			mode: 'home',
			tab: null,
			title: root.title,
			sections: await home(s, root, tabs, reveal)
		};
	const { feed, more } = await feedPages(s, href, ask.pages);
	// A feed of books only, reached from a row (a series in a library's list): the series page.
	if (ask.fromRow && !tab && feed.books.length && !feed.nav.length && !feed.groups.length)
		return {
			...base,
			mode: 'feed',
			tab: null,
			title: feed.title,
			seriesFeed: keptAddress(s, href)
		};
	return {
		...base,
		mode: tab ? 'tab' : 'feed',
		tab: tab?.id ?? tabAt(tabs, href),
		title: tab?.title ?? feed.title,
		tiles: tilesOf(s, feed, feed.books, reveal),
		rows: rowsOf(s, feed.nav),
		more
	};
}

export type BookRow = {
	id: string;
	title: string;
	label: string;
	formats: string[];
	size: string | null;
	/** How it is read here (the handoff's note n4), for the row's line. */
	how: ReadWay;
	/** Its entry in the library, once the series is (ADD, or READ before ADD). */
	entry: {
		id: number;
		readAt: number | null;
		position: number | null;
		pages: number;
		available: boolean;
	} | null;
	keep: KeepState | null;
};

export type SeriesView = {
	title: string;
	feed: string;
	book: string | null;
	cover: string | null;
	summary: string;
	count: number;
	pages: boolean;
	inLibrary: { id: number; inLibrary: boolean } | null;
	sameTitle: string | null;
	books: BookRow[];
};

export async function seriesView(
	s: Server,
	ask: { feed: string; book: string | null },
	reveal: boolean
): Promise<SeriesView> {
	const feed = await feedOf(s, ask.feed);
	const books = ask.book ? feed.books.filter((b) => b.id === ask.book) : feed.books;
	const title = ask.book ? (books[0]?.series?.title ?? books[0]?.title ?? feed.title) : feed.title;
	const key = seriesKey(s, ask.feed, ask.book);
	const held = seriesOfFeed(s, ask.feed, ask.book);
	const visible = held ? shownInLibrary([key], reveal).size > 0 || !held.inLibrary : false;
	const entries = held ? entriesOfBooks(held.id, key) : new Map();
	const cover = books.find((b) => b.cover || b.thumbnail);
	return {
		title,
		feed: keptAddress(s, ask.feed),
		book: ask.book,
		cover: cover ? imageOf(s, cover.cover ?? cover.thumbnail) : null,
		summary: books[0]?.summary ?? '',
		count: books.length,
		pages: books.some((b) => b.stream !== null),
		inLibrary: held && visible ? held : null,
		sameTitle: sameTitleElsewhere(key, title, reveal)?.from ?? null,
		books: books.map((b, i) => {
			const e = held && visible ? (entries.get(b.id) ?? null) : null;
			return {
				id: b.id,
				title: b.title,
				label: labelOf(b, i),
				formats: [...new Set(b.files.map((f) => formatName(f.format)))],
				size: b.files[0]?.size ? sizeName(b.files[0].size) : null,
				how: howRead(b),
				entry: e,
				keep: e ? keepState(e.id) : null
			};
		})
	};
}

/** A server as BROWSE's rows and SETTINGS › 05 — LIBRARY draw it: never a password, a key by its last four. */
export type ServerRow = {
	id: number;
	name: string;
	catalog: string;
	where: string;
	ownNetwork: boolean;
	seriesHere: number;
	answeredAt: number | null;
	failedAt: number | null;
	pages: boolean | null;
	signIn: { kind: 'none' | 'basic' | 'key'; who: string };
	/** Kavita's key in the address: ends in, for KEY IN THE ADDRESS. */
	keyEnds: string | null;
};

export function serverRows(reveal: boolean): ServerRow[] {
	const here = seriesHere(reveal);
	return listServers().map((s) => {
		const shown = shownCatalog(s);
		const a = parseAddress(shown);
		const key = keyOf(s);
		let own = false;
		try {
			own = isOwnNetwork(new URL(s.catalog));
		} catch {
			// An address that no longer reads is not the reader's network.
		}
		return {
			id: s.id,
			name: s.name,
			catalog: shown,
			where: typeof a === 'string' ? '' : hostPort(a),
			ownNetwork: own,
			seriesHere: here.get(s.id) ?? 0,
			answeredAt: s.answeredAt,
			failedAt: s.failedAt,
			pages: s.pages,
			signIn: signInLine(s.signIn),
			keyEnds: key ? endsIn(key) : null
		};
	});
}
