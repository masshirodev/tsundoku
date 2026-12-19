import { parseDocument } from 'htmlparser2';
import type { ChildNode, Element } from 'domhandler';
import { formatOf, type BookFile, type Stream } from './formats.ts';

/**
 * An OPDS feed, 1.2 (Atom XML) or 2.0 (JSON), read into one shape
 * (doc/OPDS.md, "Reading a feed"). The screens never ask which version a
 * server speaks; a feed is navigation (rows of links), books (a cover grid),
 * or, in 2.0, groups of either.
 *
 * Every address in the result is absolute, resolved against the feed's own.
 * Whether a link leads to navigation or to books is never trusted from its
 * type: Komga labels a series' book feed `kind=navigation` and Calibre-Web
 * names no kind, so the screens read the feed they get back.
 */

export type OpdsVersion = '1.2' | '2.0';

export type NavItem = {
	title: string;
	href: string;
	/** How many it holds, when the feed says (`thr:count`, `numberOfItems`). */
	count: number | null;
	summary: string;
};

export type SeriesRef = { title: string; href: string | null; position: number | null };

export type Book = {
	/** The entry's own id (`urn:uuid:…`, a server's id), else its first file's address. */
	id: string;
	title: string;
	/** The series the server says it belongs to, when it says. */
	series: SeriesRef | null;
	authors: string[];
	summary: string;
	cover: string | null;
	thumbnail: string | null;
	/** Epoch ms, from `updated`/`modified`, else `published`. */
	updated: number | null;
	files: BookFile[];
	stream: Stream | null;
};

export type SearchLink =
	/** An address with the words in it: `{searchTerms}` (1.2) or `{?query}` (2.0). */
	| { kind: 'template'; template: string }
	/** An OpenSearch description, which names the template (1.2). */
	| { kind: 'description'; href: string };

export type Group = {
	title: string;
	/** Its own feed, for ALL →, when the group links one. */
	href: string | null;
	count: number | null;
	nav: NavItem[];
	books: Book[];
};

export type Feed = {
	version: OpdsVersion;
	title: string;
	/** The feed's own address, as fetched. */
	url: string;
	nav: NavItem[];
	books: Book[];
	groups: Group[];
	next: string | null;
	start: string | null;
	search: SearchLink | null;
	/** How many the whole feed holds across its pages, when it says. */
	total: number | null;
};

// Fields are declared, not parameter properties: Node's type stripping, which
// the repo's scripts run under, refuses those.
export class NotOpds extends Error {
	/** A web page's own title, when it was one (`<title>`), for NOT A CATALOG's sentence. */
	readonly pageTitle: string | null;
	constructor(message: string, pageTitle: string | null = null) {
		super(message);
		this.pageTitle = pageTitle;
		this.name = 'NotOpds';
	}
}

const ATOM_TYPE = /application\/atom\+xml/i;
const OPDS2_TYPE = /application\/opds\+json/i;
const ACQUISITION =
	/^http:\/\/opds-spec\.org\/acquisition(\/open-access)?$|^(acquisition|download)$/;
const PSE_STREAM = 'http://vaemendis.net/opds-pse/stream';
const IMAGE = 'http://opds-spec.org/image';
const THUMBNAIL = 'http://opds-spec.org/image/thumbnail';

/**
 * The body as a feed, by what it is rather than what it claims: JSON with
 * `metadata` is 2.0, XML whose root is `feed` is 1.2. An HTML page throws
 * `NotOpds` with its title; anything else throws `NotOpds` too.
 */
export function parseFeed(body: string, url: string, contentType = ''): Feed {
	const text = body.replace(/^\uFEFF/, '').trimStart();
	if (text.startsWith('{') || OPDS2_TYPE.test(contentType)) {
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			throw new NotOpds('the answer is not JSON');
		}
		return parseOpds2(json, url);
	}
	if (text.startsWith('<')) return parseAtom(text, url);
	throw new NotOpds('the answer is neither XML nor JSON');
}

// ---------------------------------------------------------------- 1.2: Atom

const local = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase();
const elements = (nodes: ChildNode[]): Element[] =>
	nodes.filter((n): n is Element => n.type === 'tag');
const children = (el: Element, name: string) =>
	elements(el.children).filter((c) => local(c.name) === name);
const child = (el: Element, name: string) => children(el, name)[0];
function text(el: Element | undefined): string {
	if (!el) return '';
	let out = '';
	const walk = (nodes: ChildNode[]) => {
		for (const n of nodes) {
			if (n.type === 'text' || n.type === 'cdata') out += 'data' in n ? n.data : '';
			if ('children' in n) walk(n.children as ChildNode[]);
		}
	};
	walk(el.children);
	return out.replace(/\s+/g, ' ').trim();
}
/** An attribute by its local name, whatever prefix the feed gave its namespace (`pse:count`, `p:count`). */
function attr(el: Element, name: string): string | undefined {
	for (const [k, v] of Object.entries(el.attribs)) if (local(k) === name.toLowerCase()) return v;
	return undefined;
}
const num = (v: string | undefined | null): number | null => {
	if (v === undefined || v === null || v.trim() === '') return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};
const when = (v: string): number | null => {
	if (!v) return null;
	const t = Date.parse(v);
	return Number.isNaN(t) ? null : t;
};
function resolveIn(base: string, href: string | undefined): string | null {
	if (!href) return null;
	try {
		// `{pageNumber}` and `{searchTerms}` survive: braces are not escaped by URL.
		return new URL(href, base).href.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
	} catch {
		return null;
	}
}
const rels = (rel: string | undefined) => (rel ?? '').split(/\s+/).filter(Boolean);

type AtomLink = { el: Element; href: string; rel: string[]; type: string; title: string };
function linksOf(el: Element, base: string): AtomLink[] {
	return children(el, 'link').flatMap((l) => {
		const href = resolveIn(base, l.attribs.href);
		if (!href) return [];
		return [
			{
				el: l,
				href,
				rel: rels(l.attribs.rel),
				type: l.attribs.type ?? '',
				title: l.attribs.title ?? ''
			}
		];
	});
}

function htmlTitle(xml: string): string | null {
	const m = /<title[^>]*>([^<]*)<\/title>/i.exec(xml);
	return m ? m[1].replace(/\s+/g, ' ').trim() || null : null;
}

export function parseAtom(xml: string, url: string): Feed {
	if (/^<!doctype html|^<html[\s>]/i.test(xml.replace(/^<\?xml[^>]*>\s*/i, '')))
		throw new NotOpds('the answer is a web page', htmlTitle(xml));
	const doc = parseDocument(xml, { xmlMode: true });
	const root = elements(doc.children).find((e) => local(e.name) === 'feed');
	if (!root) {
		const html = elements(doc.children).some((e) => local(e.name) === 'html');
		throw new NotOpds(
			html ? 'the answer is a web page' : 'the answer is not a feed',
			html ? htmlTitle(xml) : null
		);
	}
	const links = linksOf(root, url);
	const nav: NavItem[] = [];
	const books: Book[] = [];
	for (const entry of children(root, 'entry')) {
		const book = atomBook(entry, url);
		if (book) {
			books.push(book);
			continue;
		}
		const item = atomNav(entry, url);
		if (item) nav.push(item);
	}
	return {
		version: '1.2',
		title: text(child(root, 'title')),
		url,
		nav,
		books,
		groups: [],
		next: links.find((l) => l.rel.includes('next'))?.href ?? null,
		start: links.find((l) => l.rel.includes('start'))?.href ?? null,
		search: atomSearch(links),
		total: num(text(child(root, 'totalresults')))
	};
}

function atomSearch(links: AtomLink[]): SearchLink | null {
	const searches = links.filter((l) => l.rel.includes('search'));
	// A template the feed hands over directly (Calibre-Web's) needs no second request.
	const template = searches.find(
		(l) => /\{searchTerms\??\}/.test(l.href) && !/opensearch/i.test(l.type)
	);
	if (template) return { kind: 'template', template: template.href };
	const description = searches.find((l) => /opensearchdescription/i.test(l.type) || !l.type);
	return description ? { kind: 'description', href: description.href } : null;
}

function atomNav(entry: Element, base: string): NavItem | null {
	const links = linksOf(entry, base);
	// A link to another feed: a subsection, a sort, a facet, or one with no
	// rel; never an image or the entry's alternate page.
	const to =
		links.find((l) => ATOM_TYPE.test(l.type) || OPDS2_TYPE.test(l.type)) ??
		links.find((l) => l.rel.includes('subsection'));
	if (!to) return null;
	const count = num(attr(to.el, 'count'));
	return {
		title: text(child(entry, 'title')) || to.title,
		href: to.href,
		count,
		summary: text(child(entry, 'summary')) || text(child(entry, 'content'))
	};
}

function atomBook(entry: Element, base: string): Book | null {
	const links = linksOf(entry, base);
	const files: BookFile[] = links
		.filter((l) => l.rel.some((r) => ACQUISITION.test(r)))
		.map((l) => ({
			href: l.href,
			type: l.type,
			format: formatOf(l.type, l.href, l.title),
			size: num(attr(l.el, 'length'))
		}));
	const pse = links.find((l) => l.rel.includes(PSE_STREAM));
	const count = pse ? num(attr(pse.el, 'count')) : null;
	const stream: Stream | null =
		pse && count !== null && count > 0
			? { kind: 'pse', href: pse.href, count, lastRead: num(attr(pse.el, 'lastRead')) }
			: null;
	if (!files.length && !stream) return null;
	const title = text(child(entry, 'title'));
	const updated = when(text(child(entry, 'updated'))) ?? when(text(child(entry, 'published')));
	return {
		id: text(child(entry, 'id')) || files[0]?.href || stream?.href || title,
		title,
		series: atomSeries(entry, links),
		authors: children(entry, 'author')
			.map((a) => text(child(a, 'name')))
			.filter(Boolean),
		summary: text(child(entry, 'summary')) || text(child(entry, 'content')),
		cover: links.find((l) => l.rel.includes(IMAGE))?.href ?? null,
		thumbnail: links.find((l) => l.rel.includes(THUMBNAIL))?.href ?? null,
		updated,
		files,
		stream
	};
}

/**
 * The series a 1.2 book names, if any: a link back to a feed of its series
 * (`rel="related"` or `up` to a feed), and the series' name from Calibre's
 * own `calibre:series` / `calibre:series_index` where the server writes them.
 */
function atomSeries(entry: Element, links: AtomLink[]): SeriesRef | null {
	const back = links.find(
		(l) =>
			(l.rel.includes('related') || l.rel.includes('up')) &&
			(ATOM_TYPE.test(l.type) || OPDS2_TYPE.test(l.type))
	);
	const name = text(elements(entry.children).find((c) => local(c.name) === 'series'));
	const position = num(
		text(elements(entry.children).find((c) => local(c.name) === 'series_index'))
	);
	if (!back && !name) return null;
	return { title: name || back?.title || '', href: back?.href ?? null, position };
}

/** An OpenSearch description's template for an OPDS answer (`{searchTerms}`), or null. */
export function parseOpenSearch(xml: string, url: string): string | null {
	const doc = parseDocument(xml, { xmlMode: true });
	const root = elements(doc.children).find((e) => local(e.name) === 'opensearchdescription');
	if (!root) return null;
	const urls = children(root, 'url').filter((u) => u.attribs.template);
	const best =
		urls.find((u) => /atom\+xml/i.test(u.attribs.type ?? '')) ??
		urls.find((u) => /opds\+json/i.test(u.attribs.type ?? '')) ??
		urls[0];
	return best ? resolveIn(url, best.attribs.template) : null;
}

// ---------------------------------------------------------------- 2.0: JSON

type J = Record<string, unknown>;
const obj = (v: unknown): J | null =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null;
const list = (v: unknown): unknown[] =>
	Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

type JsonLink = {
	href: string;
	rel: string[];
	type: string;
	title: string;
	templated: boolean;
	raw: J;
};
function jsonLinks(v: unknown, base: string): JsonLink[] {
	return list(v).flatMap((x) => {
		const l = obj(x);
		if (!l) return [];
		const templated = l.templated === true;
		// A template is kept as written: resolving it would escape `{?query}`.
		const href = templated ? resolveIn(base, str(l.href)) : resolveIn(base, str(l.href));
		if (!href) return [];
		return [
			{
				href,
				rel: list(l.rel).map(str).flatMap(rels),
				type: str(l.type),
				title: str(l.title),
				templated,
				raw: l
			}
		];
	});
}

export function parseOpds2(json: unknown, url: string): Feed {
	const feed = obj(json);
	const meta = obj(feed?.metadata);
	if (!feed || !meta || !('title' in meta))
		throw new NotOpds('the answer is JSON, not an OPDS 2.0 feed');
	const links = jsonLinks(feed.links, url);
	const search = links.find((l) => l.rel.includes('search'));
	return {
		version: '2.0',
		title: str(meta.title),
		url,
		nav: jsonNav(feed.navigation, url),
		books: jsonBooks(feed.publications, url),
		groups: list(feed.groups).flatMap((g) => {
			const group = obj(g);
			if (!group) return [];
			const gm = obj(group.metadata);
			const own = jsonLinks(group.links, url).find((l) => l.rel.includes('self'));
			return [
				{
					title: str(gm?.title),
					href: own?.href ?? null,
					count: num(str(gm?.numberOfItems)),
					nav: jsonNav(group.navigation, url),
					books: jsonBooks(group.publications, url)
				}
			];
		}),
		next: links.find((l) => l.rel.includes('next'))?.href ?? null,
		start: links.find((l) => l.rel.includes('start'))?.href ?? null,
		search: search
			? /opensearch/i.test(search.type)
				? { kind: 'description', href: search.href }
				: { kind: 'template', template: search.href }
			: null,
		total: num(str(meta.numberOfItems))
	};
}

function jsonNav(v: unknown, base: string): NavItem[] {
	return jsonLinks(v, base).map((l) => {
		const props = obj(l.raw.properties);
		return {
			title: l.title,
			href: l.href,
			count: num(str(props?.numberOfItems)),
			summary: ''
		};
	});
}

function names(v: unknown): string[] {
	return list(v)
		.map((a) => (typeof a === 'string' ? a : str(obj(a)?.name)))
		.filter(Boolean);
}

function jsonBooks(v: unknown, base: string): Book[] {
	return list(v).flatMap((p) => {
		const pub = obj(p);
		const meta = obj(pub?.metadata);
		if (!pub || !meta) return [];
		const links = jsonLinks(pub.links, base);
		const files: BookFile[] = links
			.filter((l) => l.rel.some((r) => ACQUISITION.test(r)))
			.map((l) => {
				const props = obj(l.raw.properties);
				return {
					href: l.href,
					type: l.type,
					format: formatOf(l.type, l.href, l.title),
					size: num(str(props?.size ?? props?.length ?? l.raw.length))
				};
			});
		const pages = num(str(meta.numberOfPages));
		const pse = links.find((l) => l.rel.includes(PSE_STREAM));
		const divina = links.find((l) => /application\/divina\+json/i.test(l.type));
		const stream: Stream | null = pse
			? pse.raw.properties && num(str(obj(pse.raw.properties)?.numberOfItems))
				? {
						kind: 'pse',
						href: pse.href,
						count: num(str(obj(pse.raw.properties)?.numberOfItems))!,
						lastRead: null
					}
				: pages
					? { kind: 'pse', href: pse.href, count: pages, lastRead: null }
					: null
			: divina
				? { kind: 'manifest', href: divina.href, count: pages }
				: null;
		if (!files.length && !stream) return [];
		const images = jsonLinks(pub.images, base);
		const belongs = obj(meta.belongsTo);
		const s =
			obj(list(belongs?.series)[0]) ??
			(typeof list(belongs?.series)[0] === 'string' ? { name: list(belongs?.series)[0] } : null);
		const seriesLink = s
			? jsonLinks(s.links, base).find(
					(l) => OPDS2_TYPE.test(l.type) || ATOM_TYPE.test(l.type) || !l.type
				)
			: undefined;
		const title = str(meta.title);
		return [
			{
				id: str(meta.identifier) || files[0]?.href || stream?.href || title,
				title,
				series: s
					? { title: str(s.name), href: seriesLink?.href ?? null, position: num(str(s.position)) }
					: null,
				authors: names(meta.author),
				summary: str(meta.description),
				cover: images[0]?.href ?? null,
				// The smallest that is still a picture: a grid tile, not a page.
				thumbnail:
					[...images].sort((a, b) => (Number(a.raw.width) || 1e9) - (Number(b.raw.width) || 1e9))[0]
						?.href ?? null,
				updated: when(str(meta.modified)) ?? when(str(meta.published)),
				files,
				stream
			}
		];
	});
}

/**
 * The pages of a 2.0 book's manifest, in reading order. Each is an image
 * address; a manifest that lists something else (a text EPUB's chapters) has
 * no pages to give.
 */
export function manifestPages(json: unknown, url: string): string[] {
	const m = obj(json);
	return list(m?.readingOrder).flatMap((x) => {
		const l = obj(x);
		const href = l ? resolveIn(url, str(l.href)) : null;
		if (!href || !/^image\//i.test(str(l?.type) || 'image/')) return [];
		return [href];
	});
}

// ---------------------------------------------------------------- addresses

/** A search's address for these words: `{searchTerms}` (1.2) or `{?query}`/`{query}` (2.0, RFC 6570 level 1 and 3). */
export function searchAddress(template: string, words: string): string {
	const q = encodeURIComponent(words.trim());
	return template
		.replace(/\{\?query\}/g, `?query=${q}`)
		.replace(/\{&query\}/g, `&query=${q}`)
		.replace(/\{query\}/g, q)
		.replace(/\{searchTerms\??\}/g, q)
		.replace(/\{[^}]*\}/g, '');
}

/**
 * Page `index` (from 0) of a PSE book: `{pageNumber}` counts from 0 in the
 * specification (OPDS-PSE 1.0, 1.1, 1.2), and `{maxWidth}` is given a width
 * no tablet's screen needs more of.
 *
 * Kavita takes a page asked for as a page read, and moves the reader's place
 * to it, unless it is told not to. Pages are asked ahead, kept offline and
 * read incognito here, so it always is: where the reader is goes back on its
 * own (src/lib/server/opds/progress.ts).
 */
export function pseAddress(template: string, index: number, maxWidth = 2400): string {
	const page = template
		.replace(/\{pageNumber\}/g, String(index))
		.replace(/\{maxWidth\}/g, String(maxWidth));
	return KAVITA_PAGE.test(page) && !/[?&]saveProgress=/i.test(page)
		? `${page}&saveProgress=false`
		: page;
}

/** Kavita's page stream: `/api/opds/{its key}/image?…&chapterId=…`. */
const KAVITA_PAGE = /\/api\/opds\/[^/?#]+\/image\?[^#]*\bchapterId=/i;
