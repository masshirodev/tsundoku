import type { Feed, Group, NavItem } from './feed.ts';

/**
 * A server's page reads as a source's (doc/OPDS.md, "A server's page"; the
 * handoff's note n3): the root feed's well-known links become the tabs, as
 * POPULAR and LATEST are on a source's page, and HOME draws the rest.
 *
 * Which link is which is read from its title, in the words Komga, Kavita and
 * Calibre-Web use ("Keep Reading", "On Deck", "Latest books", "Recently
 * Added", "All series", "Series"). A server with none of them has HOME alone.
 */

export type TabId = 'keep' | 'deck' | 'latest' | 'series';

export type Tab = { id: TabId; href: string; title: string };

const WELL_KNOWN: { id: TabId; words: RegExp[] }[] = [
	{ id: 'keep', words: [/^keep reading$/i, /^continue reading$/i] },
	{ id: 'deck', words: [/^on deck$/i] },
	// Books before series: LATEST is a feed of books, the cover grid.
	{
		id: 'latest',
		words: [
			/^latest books$/i,
			/^recently added( books)?$/i,
			/^latest$/i,
			/^new$/i,
			/^latest series$/i
		]
	},
	{ id: 'series', words: [/^all series$/i, /^series$/i, /^browse$/i] }
];

/** The links a root feed offers, its groups' own links included (2.0 groups name their feed). */
function offered(root: Feed): NavItem[] {
	const fromGroups = root.groups.flatMap((g: Group) =>
		g.href ? [{ title: g.title, href: g.href, count: g.count, summary: '' }] : []
	);
	return [...root.nav, ...fromGroups];
}

/** The tabs a root feed offers, in the bar's order, each at most once. */
export function tabsOf(root: Feed): Tab[] {
	const links = offered(root);
	const used = new Set<string>();
	const tabs: Tab[] = [];
	for (const { id, words } of WELL_KNOWN) {
		for (const w of words) {
			const hit = links.find((l) => w.test(l.title.trim()) && !used.has(l.href));
			if (hit) {
				used.add(hit.href);
				tabs.push({ id, href: hit.href, title: hit.title });
				break;
			}
		}
	}
	return tabs;
}

/** The root's links HOME draws as rows: every one the tabs did not take. */
export function homeRows(root: Feed, tabs: Tab[]): NavItem[] {
	const taken = new Set(tabs.map((t) => t.href));
	return root.nav.filter((n) => !taken.has(n.href));
}

/** The tab whose feed this is, if any, so the bar marks it while a tab's pages are walked. */
export function tabAt(tabs: Tab[], href: string): TabId | null {
	return tabs.find((t) => t.href === href)?.id ?? null;
}
